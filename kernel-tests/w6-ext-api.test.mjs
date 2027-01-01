/**
 * W6-B kernel contract test: `@mychat/kernel-ext-api` (`extTokens` + `/ext/v1`) and `@mychat/kernel-diagnostics`
 * (`diagnostics`) against the real assembled kernel, all network traffic faked by local loopback stubs.
 *
 *   A. diagnostics: ping/pingStream contract kept; kernelStatus (services/storage/pid); reports dir read
 *      (migration report.json) + diag-* write/get/delete (migration reports are not deletable); log tail
 *      (v6/logs); panel-error round-trip persisted into the migrated `mychat_meta.global` (fields preserved).
 *   B. extTokens: default DISABLED → no listener (netstat: kernel pid only listens on the DSH port);
 *      create tokens (only sha256 persisted), enable → 127.0.0.1:<OS port> listener + `mychat_ext.config.port`;
 *      GET /ext/v1/health 200, wrong token 401, foreign Origin 403, scopes enforced, `openapi.json` parses,
 *      revoke → immediately 401; admin status reports the diagnostics kernel status.
 *   C. chat through a stub OpenAI-compatible model (overlay seeded like w5-models): POST /conversations →
 *      POST messages (wait=done → assistant text), SSE stream (delta…done), run replay, getConversation
 *      messages; then the Python SDK (`sdk/python/mychat_sdk.py`) chats successfully against the live server.
 *   D. disable → the port stops listening (connection refused) and `mychat_ext.config.port` is cleared;
 *      tokens survive (hash only) and work again after re-enabling; final state disabled, no listener.
 *
 * Never touches ~/.dsh or real user data (throw-away DSH_HOME under os.tmpdir(); MYCHAT_DATA_ROOT=tempRoot).
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { after, before, describe, test } from 'node:test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXPECTED_KERNEL_VERSION, KERNEL_DIR, KERNEL_NODE, KernelHarness, isAssembled, kernelEnv, netstatTcp } from './lib/kernel.mjs'

const assembled = isAssembled()
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OVERLAY_CLI = path.join(KERNEL_DIR, 'app', 'node_modules', '@mychat', 'kernel-overlay', 'lib', 'cli.js')
const PYTHON_SDK = path.join(REPO_ROOT, 'sdk', 'python')
const VAULT_KEY = 'sk-w6b-vault-canary-5m2n7p'
const VAULT_REF = 'MYCHAT_MODEL_STUB_ROUTE'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// ── local loopback stub: OpenAI-completions endpoint (streams "Hello from the stub") ─────────────

const stub = { server: null, port: 0, chatRequests: [], modelsRequests: [] }
const stubBase = () => `http://127.0.0.1:${stub.port}`
const sseChunk = payload => `data: ${JSON.stringify(payload)}\n\n`
function chatStreamBody(model, pieces) {
  const base = { id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1700000000, model }
  let out = sseChunk({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: pieces[0] }, finish_reason: null }] })
  for (const piece of pieces.slice(1)) out += sseChunk({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
  out += sseChunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: pieces.length, total_tokens: 12 + pieces.length } })
  out += 'data: [DONE]\n\n'
  return out
}
async function startStub() {
  stub.server = http.createServer((req, res) => {
    const url = (req.url ?? '').split('?')[0]
    if (req.method === 'GET' && url === '/v1/models') {
      stub.modelsRequests.push({ auth: req.headers.authorization ?? '' })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-model-a', name: 'Stub Model A', context_window: 128000, max_tokens: 4096 }, { id: 'stub-model-b', name: 'Stub Model B' }] }))
      return
    }
    if (req.method === 'POST' && url === '/v1/chat/completions') {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let body = null
        try { body = JSON.parse(raw) } catch { body = null }
        stub.chatRequests.push({ auth: req.headers.authorization ?? '', body, raw })
        const model = body?.model ?? 'unknown'
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.end(chatStreamBody(model, ['Hello ', 'from ', 'the stub']))
      })
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{"error":"not found"}')
  })
  await new Promise(resolve => stub.server.listen(0, '127.0.0.1', resolve))
  stub.port = stub.server.address().port
}
async function stopStub() {
  if (stub.server !== null) await new Promise(resolve => stub.server.close(resolve))
  stub.server = null
}

// ── kernel harness with a fake Rust vault peer (same protocol as w4-kernel-credentials / w5-models) ──

class PeerHarness extends KernelHarness {
  constructor(options = {}) {
    super(options)
    this.vaultCalls = []
    this.events = []
    this.vaultStore = new Map()
  }
  respond(id, ok, result, error) {
    const line = ok ? `mychat-res ${JSON.stringify({ id, ok: true, result })}\n` : `mychat-res ${JSON.stringify({ id, ok: false, error })}\n`
    try { this.child.stdin.write(line) } catch { /* stdin closed */ }
  }
  handleVault(method, params) {
    switch (method) {
      case 'vault.resolve': return { value: params.ref === VAULT_REF ? VAULT_KEY : (this.vaultStore.has(params.ref) ? this.vaultStore.get(params.ref) : null) }
      case 'vault.describe': return { configured: params.ref === VAULT_REF || this.vaultStore.has(params.ref), masked: '••••1234' }
      case 'vault.set': this.vaultStore.set(params.ref, params.value); return {}
      case 'vault.unset': this.vaultStore.delete(params.ref); return {}
      case 'vault.list': return [...this.vaultStore.keys()].map(ref => ({ ref, k: 'model-key' }))
      case 'vault.record.get': return { value: null }
      case 'vault.record.list': return []
      case 'vault.record.put': return {}
      case 'vault.record.delete': return {}
      default: { const error = new Error(`unexpected host method ${method}`); error.code = 'rpc/method-not-found'; throw error }
    }
  }
  onStdoutLine(line) {
    if (line.startsWith('mychat-req ')) {
      let msg
      try { msg = JSON.parse(line.slice('mychat-req '.length)) } catch { return }
      this.vaultCalls.push(msg.method)
      try { this.respond(msg.id, true, this.handleVault(msg.method, msg.params ?? {})) } catch (error) { this.respond(msg.id, false, null, { code: error?.code ?? 'peer/error', message: String(error?.message ?? error) }) }
      return
    }
    if (line.startsWith('mychat-event ')) {
      try { this.events.push(JSON.parse(line.slice('mychat-event '.length))) } catch { /* ignore */ }
    }
    super.onStdoutLine(line)
  }
}

function writeUnit(home, name, document) {
  mkdirSync(path.join(home, 'data'), { recursive: true })
  writeFileSync(path.join(home, 'data', `${name}.json`), JSON.stringify(document, null, 2))
}
function readUnit(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}
function runOverlayCli(home, dataRoot) {
  const res = spawnSync(KERNEL_NODE, [OVERLAY_CLI, '--home', home, '--data-root', dataRoot], { encoding: 'utf8', cwd: dataRoot, timeout: 30_000, windowsHide: true, env: kernelEnv({ dshHome: home, dataRoot }) })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

const modelsDoc = tables => ({ unit: { name: 'mychat_models', version: 1 }, global: { schemaVersion: 1 }, tables })
const seedModels = base => ({
  routes: {
    'stub-route': {
      routeId: 'stub-route', presetId: null, displayName: 'Stub Route', api: 'openai-completions', baseURL: `${base}/v1`,
      models: [{ id: 'stub-model-a', name: 'Stub Model A' }, { id: 'stub-model-b', name: 'Stub Model B' }],
      credentialRef: VAULT_REF, builtin: false, enabled: true, source: 'custom',
    },
  },
  defaults: { default: { key: 'default', defaultRoute: 'stub-route', defaultModel: 'stub-model-a' } },
  auxiliary: { 'session-title': { slot: 'session-title', mode: 'auto' }, translation: { slot: 'translation', mode: 'primary' }, 'timeline-report': { slot: 'timeline-report', mode: 'primary' } },
  runtime: { llama: { key: 'llama', llamaPort: 8123 } },
})

const migratedMeta = {
  schemaVersion: 1,
  createdAt: '2026-12-31T00:00:00.000Z',
  source: { app: 'my-chat', version: '0.5.0', sledSchema: 3, appMode: 'work' },
  migrationRunId: 'mig-w6b-fixture',
  completedAt: '2027-01-01T00:00:00.000Z',
  counts: { conversations: { src: 1, dst: 1 }, messages: { src: 2, dst: 2 } },
  retiredModules: ['rag', 'rust-mcp'],
}

// ── HTTP helpers (no deps) ───────────────────────────────────────────────────────────────────────

function httpRequest(port, { method = 'GET', path: urlPath = '/', headers = {}, body, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { ...headers, ...(payload ? { 'Content-Length': payload.length } : {}) }, agent: false }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json
        try { json = JSON.parse(text) } catch { json = undefined }
        resolve({ status: res.statusCode, headers: res.headers, body: text, json })
      })
    })
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`http ${method} ${urlPath} timeout after ${timeoutMs} ms`)))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function parseSse(text) {
  const frames = []
  for (const block of text.split(/\n\n/)) {
    let event = 'message'
    let id
    const dataLines = []
    for (const line of block.split('\n')) {
      if (line === '' || line.startsWith(':')) continue
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
      else if (line.startsWith('id:')) id = Number(line.slice(3).trim())
    }
    if (dataLines.length === 0) continue
    let data
    try { data = JSON.parse(dataLines.join('\n')) } catch { data = dataLines.join('\n') }
    frames.push({ id, event, data })
  }
  return frames
}

/** Open an SSE GET/POST and collect the body until the server ends it (or timeout). */
function openSseAndCollect(port, { method = 'GET', path: urlPath, headers = {}, body, timeoutMs = 60_000 }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { Accept: 'text/event-stream', ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}), ...headers }, agent: false }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }))
    })
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`sse ${urlPath} timeout after ${timeoutMs} ms`)))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function connectPort(port) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/ext/v1/health', agent: false, timeout: 800 }, () => resolve(true))
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
    req.end()
  })
}

/** TCP LISTENING rows of the kernel pid on loopback. */
function listeningForPid(pid) {
  return netstatTcp().filter(row => row.pid === pid && row.state === 'LISTENING').map(row => row.local).sort()
}

function runPython(script, args, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    const child = spawn('python', [script, ...args], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    const timer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, timeoutMs)
    child.on('close', code => { clearTimeout(timer); resolve({ status: code, stdout, stderr }) })
    child.on('error', error => { clearTimeout(timer); resolve({ status: -1, stdout, stderr: String(error) }) })
  })
}

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')
const k = raw => { let out = ''; for (let i = 0; i < raw.length; i += 1) { const code = raw.charCodeAt(i); const ch = raw[i]; if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === '-') out += ch; else out += '_' + code.toString(16).toUpperCase().padStart(4, '0') } return out }

describe('W6-B kernel: ext-api (extTokens + /ext/v1) + diagnostics + SDKs', { skip: assembled ? false : 'kernel not assembled (run `scripts/assemble-kernel.mjs`)' }, () => {
  /** @type {PeerHarness} */
  let kernel
  let baseUrl = ''
  let extPort = 0
  let readToken = ''
  let readTokenId = ''
  let chatToken = ''
  let adminToken = ''
  let createdConversationId = ''
  let lastRunId = ''

  before(async () => {
    await startStub()
    kernel = new PeerHarness({ label: 'w6b', readyTimeoutMs: 30_000 })
    writeUnit(kernel.dshHome, 'mychat_models', modelsDoc(seedModels(stubBase())))
    writeUnit(kernel.dshHome, 'mychat_meta', { unit: { name: 'mychat_meta', version: 1 }, global: migratedMeta, tables: {} })
    const compiled = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(compiled.status, 0, compiled.stderr)
    await kernel.boot()
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== undefined) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
    await stopStub()
  })

  test('diagnostics: ping contract, kernelStatus, reports (read migration + write diag-*), log tail, panel errors → mychat_meta', async () => {
    const ping = await kernel.rpcValue('diagnostics', 'ping', {})
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'diagnostics')
    assert.equal(ping.package, '@mychat/kernel-diagnostics')
    assert.equal(ping.stub, false)
    assert.equal(ping.implemented, true)

    const status = await kernel.rpcValue('diagnostics', 'kernelStatus', {})
    assert.equal(status.status, 'ok')
    assert.equal(status.package, '@mychat/kernel-diagnostics')
    assert.equal(status.version, '0.6.0')
    assert.equal(status.dshVersion, EXPECTED_KERNEL_VERSION)
    assert.equal(status.pid, kernel.child.pid)
    assert.equal(status.generation, '1')
    assert.equal(status.storage.dataRootAvailable, true)
    assert.equal(status.services.chat, true)
    assert.equal(status.services.sessionController, true)
    assert.equal(status.services.diagnostics, true)
    assert.equal(status.services.extTokens, true)
    assert.equal(status.panelErrorCount, 0)

    // v6/reports + v6/logs under MYCHAT_DATA_ROOT (= kernel.tempRoot)
    const reportsDir = path.join(kernel.tempRoot, 'reports')
    const logsDir = path.join(kernel.tempRoot, 'logs')
    mkdirSync(reportsDir, { recursive: true })
    mkdirSync(logsDir, { recursive: true })
    writeFileSync(path.join(reportsDir, 'migration-report.json'), JSON.stringify({ ok: true, counts: { conversations: 1 } }))
    writeFileSync(path.join(reportsDir, 'report.exe'), 'ignored')
    writeFileSync(path.join(logsDir, 'sidecar.log'), 'line-1\nline-2\nline-3\n')
    writeFileSync(path.join(logsDir, 'old.txt'), 'old\n')
    const old = new Date(Date.now() - 3600_000)
    const fs = await import('node:fs')
    fs.utimesSync(path.join(logsDir, 'old.txt'), old, old)

    const listed0 = await kernel.rpcValue('diagnostics', 'listReports', {})
    assert.equal(listed0.dir, reportsDir)
    assert.deepEqual(listed0.reports.map(r => [r.name, r.kind]), [['migration-report.json', 'migration']])
    const mig = await kernel.rpcValue('diagnostics', 'getReport', { name: 'migration-report.json' })
    assert.equal(mig.format, 'json')
    assert.equal(mig.content.ok, true)
    assert.equal(mig.content.counts.conversations, 1)

    const saved = await kernel.rpcValue('diagnostics', 'saveReport', { request: { title: 'W6-B kernel', body: { ok: true, services: 2 } } })
    assert.match(saved.name, /^diag-.*\.json$/)
    assert.equal(existsSync(path.join(reportsDir, saved.name)), true)
    assert.deepEqual(fs.readdirSync(reportsDir).filter(name => name.endsWith('.tmp')), [])
    const listed1 = await kernel.rpcValue('diagnostics', 'listReports', {})
    assert.deepEqual(listed1.reports.map(r => r.name).sort(), ['migration-report.json', saved.name].sort())
    const got = await kernel.rpcValue('diagnostics', 'getReport', { name: saved.name })
    assert.equal(got.kind, 'diagnostics')
    assert.equal(got.content.title, 'W6-B kernel')
    assert.equal(got.content.body.ok, true)
    assert.equal(got.content.app.version, '0.6.0')

    // migration reports are protected; only diag-* can be deleted; traversal rejected
    const protect = await kernel.rpc('diagnostics', 'deleteReport', { name: 'migration-report.json' })
    assert.equal(protect.ok, false)
    assert.equal(protect.error.code, 'diagnostics/report-not-deletable')
    const traversal = await kernel.rpc('diagnostics', 'getReport', { name: '../mychat_ext.json' })
    assert.equal(traversal.ok, false)
    assert.equal(traversal.error.code, 'diagnostics/invalid-argument')
    const deleted = await kernel.rpcValue('diagnostics', 'deleteReport', { name: saved.name })
    assert.equal(deleted.deleted, true)
    assert.equal(existsSync(path.join(reportsDir, saved.name)), false)

    const files = await kernel.rpcValue('diagnostics', 'listLogFiles', {})
    assert.deepEqual(files.files.map(f => f.name).sort(), ['old.txt', 'sidecar.log'])
    const tail = await kernel.rpcValue('diagnostics', 'tailLogs', { request: { lines: 2 } })
    assert.equal(tail.name, 'sidecar.log', 'newest log file by default')
    assert.deepEqual(tail.lines, ['line-2', 'line-3'])
    assert.equal(tail.truncated, true)
    const tailOld = await kernel.rpcValue('diagnostics', 'tailLogs', { request: { name: 'old.txt' } })
    assert.deepEqual(tailOld.lines, ['old'])

    // panel-error round trip persisted into the migrated mychat_meta.global (fields preserved verbatim)
    const reported = await kernel.rpcValue('diagnostics', 'reportPanelError', { request: { panelId: 'chat', message: 'TypeError: boom', stack: 'at chat.tsx:1:1', context: { route: '#/chat' }, source: 'error-boundary', appVersion: '0.6.0' } })
    assert.match(reported.id, /^pe_[0-9a-f]{16}$/)
    assert.equal(reported.total, 1)
    const errors = await kernel.rpcValue('diagnostics', 'listPanelErrors', { request: {} })
    assert.equal(errors.total, 1)
    assert.equal(errors.errors[0].panelId, 'chat')
    assert.equal(errors.errors[0].message, 'TypeError: boom')
    assert.equal(errors.errors[0].source, 'error-boundary')
    const metaFile = path.join(kernel.dshHome, 'data', 'mychat_meta.json')
    const meta = readUnit(metaFile)
    assert.equal(meta.unit.name, 'mychat_meta')
    assert.equal(meta.global.migrationRunId, migratedMeta.migrationRunId)
    assert.deepEqual(meta.global.counts, migratedMeta.counts)
    assert.deepEqual(meta.global.retiredModules, migratedMeta.retiredModules)
    assert.equal(meta.global.source.version, '0.5.0')
    assert.equal(meta.global.diagnostics.panelErrors.length, 1)
    assert.equal(meta.global.diagnostics.panelErrors[0].message, 'TypeError: boom')
    const status2 = await kernel.rpcValue('diagnostics', 'kernelStatus', {})
    assert.equal(status2.panelErrorCount, 1)
    const cleared = await kernel.rpcValue('diagnostics', 'clearPanelErrors', { request: {} })
    assert.deepEqual(cleared, { cleared: 1, remaining: 0 })
    assert.equal((await kernel.rpcValue('diagnostics', 'listPanelErrors', { request: {} })).total, 0)
    assert.equal(readUnit(metaFile).global.diagnostics.panelErrors.length, 0)
    const badReport = await kernel.rpc('diagnostics', 'reportPanelError', { request: { panelId: 'bad id', message: 'x' } })
    assert.equal(badReport.ok, false)
    assert.equal(badReport.error.code, 'diagnostics/invalid-argument')
  })

  test('extTokens: default disabled (no listener); tokens stored as sha256; enable → 127.0.0.1:<port>; health 200 / wrong token 401 / Origin 403 / scopes; openapi parses; revoke → 401', async () => {
    // A. default: disabled, no extra listener on the kernel pid
    const initial = await kernel.rpcValue('extTokens', 'getState', {})
    assert.equal(initial.enabled, false)
    assert.equal(initial.listening, false)
    assert.equal(initial.port, null)
    assert.equal(initial.baseUrl, null)
    assert.equal(initial.version, '0.6.0')
    assert.equal(initial.dshVersion, EXPECTED_KERNEL_VERSION)
    assert.equal(initial.tokenCount, 0)
    const beforePorts = listeningForPid(kernel.child.pid)
    assert.deepEqual(beforePorts, [`127.0.0.1:${kernel.port}`], 'only the DSH gateway port is listening while the external API is disabled')

    // RPC validation errors are namespaced
    for (const [method, args, code] of [
      ['setConfig', { patch: { enabled: 'yes' } }, 'extTokens/invalid-argument'],
      ['setConfig', { patch: { bogus: 1 } }, 'extTokens/invalid-argument'],
      ['createToken', { request: { scopes: [] } }, 'extTokens/invalid-argument'],
      ['createToken', { request: { scopes: ['root'] } }, 'extTokens/invalid-argument'],
      ['revokeToken', { id: 'tok_missing' }, 'extTokens/token-not-found'],
    ]) {
      const res = await kernel.rpc('extTokens', method, args)
      assert.equal(res.ok, false, `${method}: ${JSON.stringify(res)}`)
      assert.equal(res.error.code, code)
    }

    // B. create tokens (plaintext only in the create response)
    const readCreated = await kernel.rpcValue('extTokens', 'createToken', { request: { label: 'read-only', scopes: ['read'] } })
    readToken = readCreated.token
    readTokenId = readCreated.record.id
    assert.match(readToken, /^mcx_[A-Za-z0-9_-]{43}$/)
    assert.equal(readCreated.record.label, 'read-only')
    assert.deepEqual(readCreated.record.scopes, ['read'])
    assert.equal(readCreated.record.revoked, false)
    assert.equal('hash' in readCreated.record, false)
    assert.equal(JSON.stringify(readCreated.record).includes(readToken), false)
    const chatCreated = await kernel.rpcValue('extTokens', 'createToken', { request: { label: 'chat', scopes: ['chat', 'read', 'write'] } })
    chatToken = chatCreated.token
    assert.deepEqual(chatCreated.record.scopes, ['read', 'write', 'chat'])
    const adminCreated = await kernel.rpcValue('extTokens', 'createToken', { request: { label: 'admin', scopes: ['admin', 'read'] } })
    adminToken = adminCreated.token
    const list = await kernel.rpcValue('extTokens', 'listTokens', {})
    assert.equal(list.total, 3)
    assert.equal(JSON.stringify(list).includes(readToken) || JSON.stringify(list).includes(chatToken), false)
    assert.equal(list.tokens.some(t => 'hash' in t), false)
    // default-off: the tokens alone do not start a listener
    assert.equal((await kernel.rpcValue('extTokens', 'getState', {})).listening, false)

    // C. enable → listener on 127.0.0.1:<OS port>, persisted in mychat_ext.config.port
    const enabled = await kernel.rpcValue('extTokens', 'setConfig', { patch: { enabled: true } })
    assert.equal(enabled.enabled, true)
    assert.equal(enabled.listening, true)
    extPort = enabled.port
    baseUrl = enabled.baseUrl
    assert.ok(Number.isInteger(extPort) && extPort > 0 && extPort !== kernel.port)
    assert.equal(baseUrl, `http://127.0.0.1:${extPort}`)
    assert.ok(listeningForPid(kernel.child.pid).includes(`127.0.0.1:${extPort}`), 'ext port listens on loopback')
    assert.ok(listeningForPid(kernel.child.pid).every(addr => addr.startsWith('127.0.0.1:')))

    // domain file: config.port + token records with sha256 only (keys escaped with k())
    const extFile = path.join(kernel.dshHome, 'data', 'mychat_ext.json')
    const extDoc = readUnit(extFile)
    assert.equal(extDoc.unit.name, 'mychat_ext')
    assert.ok(extDoc.global === null || extDoc.global.schemaVersion === 1, 'global slot is the initial schemaVersion 1 (or not yet persisted)')
    const config = extDoc.tables.config.config
    assert.equal(config.enabled, true)
    assert.equal(config.port, extPort)
    assert.equal(config.rateLimitPerMin, 60)
    const tokenRow = extDoc.tables.tokens[k(readTokenId)]
    assert.equal(tokenRow.id, readTokenId)
    assert.equal(tokenRow.hash, sha256(readToken))
    assert.equal(tokenRow.label, 'read-only')
    const extText = readFileSync(extFile, 'utf8')
    for (const plaintext of [readToken, chatToken, adminToken]) assert.equal(extText.includes(plaintext), false, 'plaintext tokens must never be persisted')

    // D. HTTP checks
    const h = token => ({ Authorization: `Bearer ${token}` })
    const health = await httpRequest(extPort, { path: '/ext/v1/health', headers: { ...h(readToken), 'X-Request-Id': 'w6b-health' } })
    assert.equal(health.status, 200)
    assert.equal(health.json.status, 'ok')
    assert.equal(health.json.version, '0.6.0')
    assert.equal(health.json.dshVersion, EXPECTED_KERNEL_VERSION)
    assert.equal(health.json.service, '@mychat/kernel-ext-api')
    assert.equal(typeof health.json.uptimeMs, 'number')
    assert.equal(health.headers['x-request-id'], 'w6b-health')

    const noToken = await httpRequest(extPort, { path: '/ext/v1/health' })
    assert.equal(noToken.status, 401)
    assert.equal(noToken.json.error.code, 'unauthorized')
    assert.equal(typeof noToken.json.error.requestId, 'string')
    const wrongToken = await httpRequest(extPort, { path: '/ext/v1/health', headers: h('mcx_' + 'A'.repeat(43)) })
    assert.equal(wrongToken.status, 401)
    assert.equal(wrongToken.json.error.code, 'unauthorized')
    const foreignOrigin = await httpRequest(extPort, { path: '/ext/v1/health', headers: { ...h(readToken), Origin: 'http://evil.example' } })
    assert.equal(foreignOrigin.status, 403)
    assert.equal(foreignOrigin.json.error.code, 'forbidden_origin')
    const readOnlyPost = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/conversations', headers: h(readToken), body: { title: 'x' } })
    assert.equal(readOnlyPost.status, 403)
    assert.equal(readOnlyPost.json.error.code, 'insufficient_scope')

    const models = await httpRequest(extPort, { path: '/ext/v1/models', headers: h(readToken) })
    assert.equal(models.status, 200)
    assert.deepEqual(models.json.default, { provider: 'stub-route', model: 'stub-model-a' })
    assert.ok(models.json.providers.some(p => p.id === 'stub-route'), `providers: ${JSON.stringify(models.json.providers)}`)
    assert.equal(JSON.stringify(models.json).includes(VAULT_KEY), false, 'models list never exposes keys')

    const spec = await httpRequest(extPort, { path: '/ext/v1/openapi.json', headers: h(readToken) })
    assert.equal(spec.status, 200)
    const doc = JSON.parse(spec.body)
    assert.equal(doc.openapi, '3.1.0')
    assert.equal(doc.info.version, '0.6.0')
    assert.ok(doc.paths['/health'] && doc.paths['/conversations/{id}/messages'] && doc.paths['/events'] && doc.paths['/admin/tokens/{id}'])
    assert.equal(doc.components.securitySchemes.bearerAuth.scheme, 'bearer')

    // admin status reaches the diagnostics kernelStatus through the ext-api backend
    const adminStatus = await httpRequest(extPort, { path: '/ext/v1/admin/status', headers: h(adminToken) })
    assert.equal(adminStatus.status, 200)
    assert.equal(adminStatus.json.listening, true)
    assert.equal(adminStatus.json.port, extPort)
    assert.equal(adminStatus.json.backend.status, 'ok')
    assert.equal(adminStatus.json.backend.package, '@mychat/kernel-diagnostics')
    assert.equal(adminStatus.json.backend.pid, kernel.child.pid)
    assert.equal((await httpRequest(extPort, { path: '/ext/v1/admin/status', headers: h(readToken) })).status, 403)

    // E. revoke → immediately 401 (token hash removed from the auth map; tombstone persisted)
    const revoked = await kernel.rpcValue('extTokens', 'revokeToken', { id: readTokenId })
    assert.equal(revoked.revoked, true)
    const afterRevoke = await httpRequest(extPort, { path: '/ext/v1/health', headers: h(readToken) })
    assert.equal(afterRevoke.status, 401)
    assert.equal(afterRevoke.json.error.code, 'unauthorized')
    assert.equal((await httpRequest(extPort, { path: '/ext/v1/models', headers: h(chatToken) })).status, 200, 'other tokens keep working')
    const revokedRow = readUnit(extFile).tables.tokens[k(readTokenId)]
    assert.equal(typeof revokedRow.revokedAt, 'string')
  })

  test('chat: POST conversations → messages (wait=done) → SSE stream → run replay → detail; Python SDK chats against the live server (stub model)', async () => {
    assert.ok(extPort > 0, 'ext api must be enabled by the previous test')
    const h = { Authorization: `Bearer ${chatToken}` }
    const created = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/conversations', headers: h, body: { title: 'W6-B ext', preset: 'mychat-work', metadata: { via: 'w6b-kernel-test' } } })
    assert.equal(created.status, 201)
    createdConversationId = created.json.conversationId
    assert.equal(typeof createdConversationId, 'string')
    assert.ok(createdConversationId.length > 0)
    assert.equal(created.json.conversation.title, 'W6-B ext')
    assert.equal(created.json.conversation.preset, 'mychat-work')

    // list shows the conversation (merged DSH session list + chat metadata title)
    const list = await httpRequest(extPort, { path: '/ext/v1/conversations?limit=10', headers: h })
    assert.equal(list.status, 200)
    const row = list.json.items.find(item => item.id === createdConversationId)
    assert.ok(row !== undefined, `conversation missing from list: ${JSON.stringify(list.json.items).slice(0, 400)}`)
    assert.equal(row.title, 'W6-B ext')

    // non-streaming turn (wait=done) through the stub OpenAI-compatible endpoint
    const stubBefore = stub.chatRequests.length
    const sent = await httpRequest(extPort, { method: 'POST', path: `/ext/v1/conversations/${createdConversationId}/messages`, headers: h, body: { text: 'Say hello from the ext api', wait: 'done', timeoutMs: 60_000 } })
    assert.equal(sent.status, 200, sent.body.slice(0, 400))
    assert.equal(typeof sent.json.runId, 'string')
    assert.match(sent.json.runId, /^run_/)
    lastRunId = sent.json.runId
    assert.equal(sent.json.status, 'completed', `run result: ${JSON.stringify(sent.json).slice(0, 400)}`)
    assert.ok(String(sent.json.text).includes('Hello from the stub'), `assistant text: ${JSON.stringify(sent.json)}`)
    assert.equal(typeof sent.json.replyMessageId, 'string')
    assert.equal(typeof sent.json.messageId, 'string', 'user message id is reported once the admitted user/message is visible')
    assert.match(sent.json.text, /^Hello from the stub/)
    assert.ok(stub.chatRequests.length > stubBefore, 'the turn reached the stub LLM endpoint')
    const mainReq = stub.chatRequests.slice(stubBefore).find(r => JSON.stringify(r.body?.messages ?? '').includes('Say hello from the ext api'))
    assert.ok(mainReq, 'prompt text reached the provider request')
    assert.equal(mainReq.auth, `Bearer ${VAULT_KEY}`, 'vault key resolved through the pipe for the stub route')
    assert.equal(mainReq.body?.model, 'stub-model-a')

    // run buffer replay: SSE from the run's start, ends with done
    const replay = await openSseAndCollect(extPort, { path: `/ext/v1/runs/${lastRunId}/events`, headers: h })
    assert.equal(replay.status, 200)
    const replayFrames = parseSse(replay.text)
    assert.ok(replayFrames.length >= 2, `replay frames: ${replay.text.slice(0, 300)}`)
    assert.equal(replayFrames.at(-1).event, 'done')
    assert.equal(replayFrames.at(-1).data.status, 'completed')
    assert.ok(replayFrames.some(f => f.event === 'delta' && String(f.data.text).includes('Hello from the stub')))
    const replayedText = replayFrames.filter(f => f.event === 'delta').map(f => f.data.text).join('')
    assert.ok(replayedText.includes('Hello from the stub'))

    // SSE on POST: live stream delta…done
    const sse = await openSseAndCollect(extPort, { method: 'POST', path: `/ext/v1/conversations/${createdConversationId}/messages`, headers: h, body: { text: 'Stream this turn please' } })
    assert.equal(sse.status, 200)
    const sseFrames = parseSse(sse.text)
    assert.equal(sseFrames.at(-1).event, 'done')
    assert.equal(sseFrames.at(-1).data.status, 'completed')
    const sseText = sseFrames.filter(f => f.event === 'delta').map(f => f.data.text).join('')
    assert.ok(sseText.includes('Hello from the stub'), `sse text: ${JSON.stringify(sseText)}`)

    // conversation detail projects the session log (user + assistant messages)
    const detail = await httpRequest(extPort, { path: `/ext/v1/conversations/${createdConversationId}`, headers: h })
    assert.equal(detail.status, 200)
    assert.equal(detail.json.conversation.id, createdConversationId)
    const roles = detail.json.messages.map(m => m.role)
    assert.ok(roles.includes('user') && roles.includes('assistant'), `roles: ${JSON.stringify(roles)}`)
    assert.ok(detail.json.messages.some(m => m.role === 'user' && m.text === 'Say hello from the ext api'))
    assert.ok(detail.json.messages.some(m => m.role === 'assistant' && m.text.includes('Hello from the stub')))
    assert.equal((await httpRequest(extPort, { path: '/ext/v1/conversations/conv-does-not-exist', headers: h })).status, 404)
    assert.equal((await httpRequest(extPort, { path: '/ext/v1/runs/run_missing/events', headers: h })).status, 404)

    // Python SDK smoke: sdk/python/mychat_sdk.py (stdlib only) against this live server + stub model
    const pyDir = path.join(kernel.tempRoot, 'py-smoke')
    mkdirSync(pyDir, { recursive: true })
    const pyScript = path.join(pyDir, 'smoke.py')
    writeFileSync(pyScript, [
      'import json, sys',
      'sys.dont_write_bytecode = True',
      `sys.path.insert(0, ${JSON.stringify(PYTHON_SDK)})`,
      'from mychat_sdk import MychatClient, MychatError',
      'base, token = sys.argv[1], sys.argv[2]',
      'client = MychatClient(base, token, timeout=60.0, stream_timeout=120.0)',
      'health = client.health()',
      "assert health['status'] == 'ok' and health['version'] == '0.6.0', health",
      "created = client.create_conversation(title='Python SDK smoke')",
      "cid = created['conversationId']",
      "result = client.chat(cid, 'hello from the python sdk')",
      "assert result['status'] == 'completed', result",
      "assert 'Hello from the stub' in result['text'], result",
      "text = client.chat_text(cid, 'second python turn')",
      "assert 'Hello from the stub' in text, text",
      "detail = client.get_conversation(cid)",
      "assert any(m['role'] == 'assistant' and 'Hello from the stub' in m['text'] for m in detail['messages']), detail",
      'events = []',
      "for ev in client.stream(cid, 'stream from python'):",
      "    events.append(ev['event'])",
      "    if ev['event'] == 'done':",
      "        assert ev['data']['status'] == 'completed', ev",
      "assert events[-1] == 'done' and 'delta' in events, events",
      'try:',
      "    MychatClient(base, 'mcx_' + 'A' * 43).health()",
      "    raise SystemExit('expected 401 for a wrong token')",
      'except MychatError as exc:',
      "    assert exc.code == 'unauthorized' and exc.status == 401, (exc.code, exc.status)",
      "print(json.dumps({'ok': True, 'conversationId': cid, 'reply': result['text']}))",
    ].join('\n') + '\n')
    const stubBeforePy = stub.chatRequests.length
    const py = await runPython(pyScript, [baseUrl, chatToken])
    assert.equal(py.status, 0, `python SDK smoke failed:\nstdout: ${py.stdout}\nstderr: ${py.stderr}`)
    const pyOut = JSON.parse(py.stdout.trim().split(/\r?\n/).pop())
    assert.equal(pyOut.ok, true)
    assert.ok(String(pyOut.reply).includes('Hello from the stub'))
    assert.ok(stub.chatRequests.length > stubBeforePy, 'the python SDK turns reached the stub LLM endpoint')
    assert.ok(stub.chatRequests.slice(stubBeforePy).some(r => JSON.stringify(r.body?.messages ?? '').includes('hello from the python sdk')))

    // python CLI entry point: `mychat_sdk.py health`
    const cli = await runPython(path.join(PYTHON_SDK, 'mychat_sdk.py'), ['--base-url', baseUrl, '--token', chatToken, 'health'])
    assert.equal(cli.status, 0, cli.stderr)
    assert.equal(JSON.parse(cli.stdout).status, 'ok')
  })

  test('notes/tasks over /ext/v1: query aliases map to kernel-notes/kernel-todo options and wrappers unwrap to the primary object', async () => {
    assert.ok(extPort > 0, 'ext api must be enabled by the earlier test')
    // This case issues ~60 requests on one token; raise the per-token limit (still the same listener/config path).
    const bumped = await kernel.rpcValue('extTokens', 'setConfig', { patch: { rateLimitPerMin: 600 } })
    assert.equal(bumped.rateLimitPerMin, 600)
    assert.equal(bumped.listening, true)
    const h = { Authorization: `Bearer ${chatToken}` }
    const ids = items => items.map(item => item.id)

    // ── notes (real kernel-notes service) ──────────────────────────────────────────────────────
    const folder = (await kernel.rpcValue('notes', 'createFolder', { input: { name: 'ExtFolder' } })).folder
    assert.equal(typeof folder.id, 'string')
    const n1 = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/notes', headers: h, body: { title: 'Ext Alpha', content: 'hello ext notes body', folderId: folder.id, tags: ['ext-tag'] } })
    assert.equal(n1.status, 201, n1.body.slice(0, 300))
    assert.equal(n1.json.title, 'Ext Alpha')
    assert.equal(n1.json.contentMd, 'hello ext notes body', 'ext-api `content` maps to kernel-notes `contentMd`')
    assert.equal(n1.json.folderId, folder.id)
    assert.equal('note' in n1.json, false, 'create returns the note object, not the {note} wrapper')
    const n2 = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/notes', headers: h, body: { title: 'Ext Beta', contentMd: 'beta body links [[Ext Alpha]]', tags: ['other'] } })
    assert.equal(n2.status, 201, n2.body.slice(0, 300))
    assert.equal('note' in n2.json, false)
    const n3 = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/notes', headers: h, body: { title: 'Ext Gamma', content: 'gamma' } })
    assert.equal(n3.status, 201)
    const n1Id = n1.json.id
    const n2Id = n2.json.id
    const n3Id = n3.json.id

    // list filters: folder → kernel-notes list({folderId}); tag; q → kernel-notes search(query, options)
    const inFolder = await httpRequest(extPort, { path: `/ext/v1/notes?folder=${encodeURIComponent(folder.id)}`, headers: h })
    assert.equal(inFolder.status, 200)
    assert.deepEqual(ids(inFolder.json.items), [n1Id], 'folder=<id> filters through notes.list({folderId})')
    assert.equal('contentMd' in inFolder.json.items[0], false, 'list returns summaries (no body)')
    assert.deepEqual(ids((await httpRequest(extPort, { path: `/ext/v1/notes?folderId=${encodeURIComponent(folder.id)}&tag=ext-tag`, headers: h })).json.items), [n1Id])
    assert.deepEqual(ids((await httpRequest(extPort, { path: '/ext/v1/notes?tag=ext-tag', headers: h })).json.items), [n1Id])
    const noneInFolder = await httpRequest(extPort, { path: '/ext/v1/notes?folder=folder-does-not-exist', headers: h })
    assert.equal(noneInFolder.status, 200)
    assert.equal(noneInFolder.json.total, 0)
    const searched = await httpRequest(extPort, { path: `/ext/v1/notes?q=${encodeURIComponent('hello ext')}`, headers: h })
    assert.equal(searched.status, 200, searched.body.slice(0, 300))
    assert.equal(searched.json.q, 'hello ext')
    assert.ok(ids(searched.json.items).includes(n1Id), `full-text search hits Ext Alpha: ${JSON.stringify(searched.json).slice(0, 300)}`)
    assert.equal(typeof searched.json.items[0].score, 'number')
    assert.equal(typeof searched.json.items[0].snippet, 'string')

    // list pagination (limit/cursor applied by ext-api over notes.list)
    const seenNoteIds = []
    let cursor = null
    let pages = 0
    let reportedTotal = 0
    for (;;) {
      const res = await httpRequest(extPort, { path: `/ext/v1/notes?limit=2${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`, headers: h })
      assert.equal(res.status, 200)
      pages += 1
      assert.ok(res.json.items.length <= 2)
      reportedTotal = res.json.total
      seenNoteIds.push(...ids(res.json.items))
      cursor = res.json.nextCursor
      if (cursor === null || pages >= 8) break
    }
    assert.ok(pages >= 2, `pagination produced ${pages} page(s)`)
    assert.equal(new Set(seenNoteIds).size, seenNoteIds.length, 'pages do not overlap')
    assert.equal(seenNoteIds.length, reportedTotal, 'pages cover every note')
    assert.ok(reportedTotal >= 4, `welcome note + 3 created notes, got total ${reportedTotal}`)
    for (const id of [n1Id, n2Id, n3Id]) assert.ok(seenNoteIds.includes(id), `note ${id} in pages`)

    // get: kernel-notes {note, links, backlinks} → {...note, links, backlinks}
    const gotN2 = await httpRequest(extPort, { path: `/ext/v1/notes/${n2Id}`, headers: h })
    assert.equal(gotN2.status, 200, gotN2.body.slice(0, 300))
    assert.equal(gotN2.json.id, n2Id)
    assert.equal(gotN2.json.title, 'Ext Beta')
    assert.equal('note' in gotN2.json, false, 'get unwraps {note, links, backlinks}')
    assert.ok(Array.isArray(gotN2.json.links), 'links attached')
    assert.equal(gotN2.json.links[0].target, 'Ext Alpha')
    assert.equal(gotN2.json.links[0].id, n1Id)
    assert.equal(gotN2.json.links[0].missing, false)
    assert.ok(Array.isArray(gotN2.json.backlinks))
    const gotN1 = await httpRequest(extPort, { path: `/ext/v1/notes/${n1Id}`, headers: h })
    assert.equal('note' in gotN1.json, false)
    assert.ok(gotN1.json.backlinks.some(entry => entry.id === n2Id), 'Ext Beta is a backlink of Ext Alpha')

    // update: `content` alias → contentMd; {note, revisionId} → {...note, revisionId}; `folder` name → folderId
    const patched = await httpRequest(extPort, { method: 'PATCH', path: `/ext/v1/notes/${n1Id}`, headers: h, body: { content: 'updated ext body' } })
    assert.equal(patched.status, 200, patched.body.slice(0, 300))
    assert.equal(patched.json.id, n1Id)
    assert.equal(patched.json.contentMd, 'updated ext body', 'PATCH content → contentMd (kernel-notes.update reads contentMd only)')
    assert.equal('note' in patched.json, false, 'update unwraps {note, revisionId}')
    assert.equal(typeof patched.json.revisionId, 'string')
    assert.equal((await httpRequest(extPort, { path: `/ext/v1/notes/${n1Id}`, headers: h })).json.contentMd, 'updated ext body')
    const moved = await httpRequest(extPort, { method: 'PATCH', path: `/ext/v1/notes/${n2Id}`, headers: h, body: { folder: 'ExtFolder' } })
    assert.equal(moved.status, 200, moved.body.slice(0, 300))
    assert.equal(moved.json.folderId, folder.id, 'PATCH folder=<name> resolves to folderId through notes.listFolders')
    assert.deepEqual(ids((await httpRequest(extPort, { path: `/ext/v1/notes?folder=${encodeURIComponent(folder.id)}`, headers: h })).json.items).sort(), [n1Id, n2Id].sort())
    const badFolder = await httpRequest(extPort, { method: 'PATCH', path: `/ext/v1/notes/${n2Id}`, headers: h, body: { folder: 'NoSuchFolder' } })
    assert.equal(badFolder.status, 400, `PATCH folder=<unknown name> → 400 invalid_argument: ${badFolder.body.slice(0, 200)}`)
    assert.equal(badFolder.json.error.code, 'invalid_argument')
    // kernel-notes.create auto-creates a folder referenced by name (documented contract); the folder id comes back on the note
    const autoFolder = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/notes', headers: h, body: { title: 'Ext Delta', content: 'delta', folder: 'AutoFolderByExt' } })
    assert.equal(autoFolder.status, 201, autoFolder.body.slice(0, 300))
    assert.equal(typeof autoFolder.json.folderId, 'string')
    assert.equal('note' in autoFolder.json, false)
    assert.equal((await httpRequest(extPort, { method: 'DELETE', path: `/ext/v1/notes/${autoFolder.json.id}?permanent=true`, headers: h })).status, 200)

    // delete: soft by default (hidden from list, visible with includeDeleted=true; kernel-notes get still returns the trashed note with deletedAt); ?permanent=true removes it
    assert.equal((await httpRequest(extPort, { method: 'DELETE', path: `/ext/v1/notes/${n3Id}`, headers: h })).status, 200)
    const trashed = await httpRequest(extPort, { path: `/ext/v1/notes/${n3Id}`, headers: h })
    assert.equal(trashed.status, 200, 'kernel-notes.get returns soft-deleted notes with deletedAt set')
    assert.equal(typeof trashed.json.deletedAt, 'string')
    assert.equal('note' in trashed.json, false)
    assert.equal(ids((await httpRequest(extPort, { path: '/ext/v1/notes?includeDeleted=true', headers: h })).json.items).includes(n3Id), true, 'includeDeleted=true reaches notes.list')
    assert.equal(ids((await httpRequest(extPort, { path: '/ext/v1/notes', headers: h })).json.items).includes(n3Id), false)
    const hard = await httpRequest(extPort, { method: 'DELETE', path: `/ext/v1/notes/${n3Id}?permanent=true`, headers: h })
    assert.equal(hard.status, 200, hard.body.slice(0, 300))
    assert.equal(ids((await httpRequest(extPort, { path: '/ext/v1/notes?includeDeleted=true', headers: h })).json.items).includes(n3Id), false, 'permanent delete removes the soft-deleted note')
    assert.equal((await httpRequest(extPort, { path: `/ext/v1/notes/${n3Id}`, headers: h })).status, 404)
    assert.equal((await httpRequest(extPort, { method: 'DELETE', path: `/ext/v1/notes/${n3Id}`, headers: h })).status, 404)

    // ── tasks (real kernel-todo service) ───────────────────────────────────────────────────────
    const project = (await kernel.rpcValue('todo', 'createProject', { input: { name: 'ExtProj' } })).project
    assert.equal(typeof project.id, 'string')
    const tA = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: 'Ext Task A', projectId: project.id, dueAt: '2027-03-01T00:00:00.000Z', status: 'todo', tags: ['ext'] } })
    assert.equal(tA.status, 201, tA.body.slice(0, 300))
    assert.equal(tA.json.title, 'Ext Task A')
    assert.equal(tA.json.projectId, project.id)
    assert.equal('task' in tA.json, false, 'create returns the task object, not the {task} wrapper')
    const tB = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: 'Ext Task B', project: project.id, dueAt: '2027-03-05T00:00:00.000Z', tags: ['ext'] } })
    assert.equal(tB.status, 201, tB.body.slice(0, 300))
    assert.equal(tB.json.projectId, project.id, 'create `project` alias → projectId')
    const tC = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: 'Ext Task C' } })
    assert.equal(tC.status, 201)
    assert.equal(tC.json.projectId, null)
    const tAId = tA.json.id
    const tBId = tB.json.id
    const tCId = tC.json.id

    // list filters → kernel-todo list({projectId, status, tag, hideDone, from, to})
    assert.deepEqual(ids((await httpRequest(extPort, { path: `/ext/v1/tasks?project=${encodeURIComponent(project.id)}`, headers: h })).json.items).sort(), [tAId, tBId].sort(), 'project=<id> filters through todo.list({projectId})')
    assert.deepEqual(ids((await httpRequest(extPort, { path: `/ext/v1/tasks?projectId=${encodeURIComponent(project.id)}`, headers: h })).json.items).sort(), [tAId, tBId].sort())
    assert.deepEqual(ids((await httpRequest(extPort, { path: '/ext/v1/tasks?tag=ext', headers: h })).json.items).sort(), [tAId, tBId].sort())
    assert.deepEqual(ids((await httpRequest(extPort, { path: `/ext/v1/tasks?status=todo&project=${encodeURIComponent(project.id)}`, headers: h })).json.items).sort(), [tAId, tBId].sort())
    const byRange = await httpRequest(extPort, { path: `/ext/v1/tasks?from=${encodeURIComponent('2027-03-02T00:00:00.000Z')}&to=${encodeURIComponent('2027-03-10T00:00:00.000Z')}`, headers: h })
    assert.equal(byRange.status, 200)
    assert.deepEqual(ids(byRange.json.items), [tBId], 'from/to dueAt range reaches todo.list')
    const allOpen = await httpRequest(extPort, { path: '/ext/v1/tasks?hideDone=true', headers: h })
    assert.deepEqual(ids(allOpen.json.items).sort(), [tAId, tBId, tCId].sort(), 'hideDone=true before any completion')
    assert.equal(allOpen.json.total, 3)

    // list pagination (limit/cursor applied by ext-api over todo.list)
    const tPage1 = await httpRequest(extPort, { path: '/ext/v1/tasks?limit=1', headers: h })
    assert.equal(tPage1.json.items.length, 1)
    assert.equal(tPage1.json.total, 3)
    assert.equal(typeof tPage1.json.nextCursor, 'string')
    const tPage2 = await httpRequest(extPort, { path: `/ext/v1/tasks?limit=1&cursor=${encodeURIComponent(tPage1.json.nextCursor)}`, headers: h })
    assert.equal(tPage2.json.items.length, 1)
    assert.notEqual(tPage2.json.items[0].id, tPage1.json.items[0].id)
    const tPage3 = await httpRequest(extPort, { path: `/ext/v1/tasks?limit=1&cursor=${encodeURIComponent(tPage2.json.nextCursor)}`, headers: h })
    assert.equal(tPage3.json.items.length, 1)
    assert.equal(tPage3.json.nextCursor, null)
    assert.equal(new Set([tPage1.json.items[0].id, tPage2.json.items[0].id, tPage3.json.items[0].id]).size, 3)

    // get: {task} → task
    const gotTask = await httpRequest(extPort, { path: `/ext/v1/tasks/${tBId}`, headers: h })
    assert.equal(gotTask.status, 200)
    assert.equal(gotTask.json.id, tBId)
    assert.equal('task' in gotTask.json, false)

    // update: {task} → task; `project` alias → projectId
    const tPatched = await httpRequest(extPort, { method: 'PATCH', path: `/ext/v1/tasks/${tCId}`, headers: h, body: { title: 'Ext Task C2', project: project.id } })
    assert.equal(tPatched.status, 200, tPatched.body.slice(0, 300))
    assert.equal(tPatched.json.id, tCId)
    assert.equal(tPatched.json.title, 'Ext Task C2')
    assert.equal(tPatched.json.projectId, project.id, 'PATCH `project` alias → projectId')
    assert.equal('task' in tPatched.json, false)

    // complete: {task, nextTask|null, alreadyDone?} → {...task, nextTask, alreadyDone?}
    const completed = await httpRequest(extPort, { method: 'POST', path: `/ext/v1/tasks/${tAId}/complete`, headers: h, body: {} })
    assert.equal(completed.status, 200, completed.body.slice(0, 300))
    assert.equal(completed.json.id, tAId)
    assert.equal(completed.json.status, 'done')
    assert.equal(typeof completed.json.completedAt, 'string')
    assert.equal('task' in completed.json, false, 'complete unwraps {task, nextTask, alreadyDone}')
    assert.equal(completed.json.nextTask, null)
    assert.equal(completed.json.alreadyDone, undefined)
    const completedAgain = await httpRequest(extPort, { method: 'POST', path: `/ext/v1/tasks/${tAId}/complete`, headers: h, body: {} })
    assert.equal(completedAgain.status, 200)
    assert.equal(completedAgain.json.id, tAId)
    assert.equal(completedAgain.json.alreadyDone, true)
    assert.equal('task' in completedAgain.json, false)

    // recurring task: complete still unwraps and attaches nextTask
    const recurring = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: 'Ext Recurring', rrule: 'FREQ=DAILY', dueAt: '2027-04-01T00:00:00.000Z' } })
    assert.equal(recurring.status, 201, recurring.body.slice(0, 300))
    const recurringDone = await httpRequest(extPort, { method: 'POST', path: `/ext/v1/tasks/${recurring.json.id}/complete`, headers: h, body: {} })
    assert.equal(recurringDone.status, 200, recurringDone.body.slice(0, 300))
    assert.equal(recurringDone.json.id, recurring.json.id)
    assert.equal(recurringDone.json.status, 'done')
    assert.equal('task' in recurringDone.json, false)
    assert.ok(recurringDone.json.nextTask !== null && typeof recurringDone.json.nextTask === 'object', 'nextTask attached for recurring tasks')
    assert.equal(recurringDone.json.nextTask.status, 'todo')
    assert.notEqual(recurringDone.json.nextTask.id, recurring.json.id)

    // done/inbox filtering after completion
    const hiddenDone = await httpRequest(extPort, { path: '/ext/v1/tasks?hideDone=true', headers: h })
    assert.equal(ids(hiddenDone.json.items).includes(tAId), false, 'hideDone=true excludes the completed task')
    assert.equal(ids(hiddenDone.json.items).includes(tBId), true)
    const doneOnly = await httpRequest(extPort, { path: '/ext/v1/tasks?status=done', headers: h })
    assert.equal(ids(doneOnly.json.items).includes(tAId), true, 'status=done reaches todo.list')
    assert.equal(ids(doneOnly.json.items).includes(tBId), false)
    const multiStatus = await httpRequest(extPort, { path: '/ext/v1/tasks?status=todo,done', headers: h })
    assert.equal(multiStatus.status, 200)
    assert.ok(ids(multiStatus.json.items).includes(tAId) && ids(multiStatus.json.items).includes(tBId), 'comma status → string[] (todo + done)')

    // delete + error mapping
    assert.equal((await httpRequest(extPort, { method: 'DELETE', path: `/ext/v1/tasks/${tBId}`, headers: h })).status, 200)
    assert.equal((await httpRequest(extPort, { path: `/ext/v1/tasks/${tBId}`, headers: h })).status, 404)
    assert.equal((await httpRequest(extPort, { method: 'DELETE', path: `/ext/v1/tasks/${tBId}`, headers: h })).status, 404)
    const badTask = await httpRequest(extPort, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: '   ' } })
    assert.equal(badTask.status, 400, `todo/invalid-argument → 400: ${badTask.body.slice(0, 200)}`)
    assert.equal(badTask.json.error.code, 'invalid_argument')
  })

  test('disable → port closed (no listener), config.port cleared; tokens persist and work after re-enable; final state disabled', async () => {
    assert.ok(extPort > 0)
    const extFile = path.join(kernel.dshHome, 'data', 'mychat_ext.json')
    const disabled = await kernel.rpcValue('extTokens', 'setConfig', { patch: { enabled: false } })
    assert.equal(disabled.enabled, false)
    assert.equal(disabled.listening, false)
    assert.equal(disabled.port, null)
    assert.equal(disabled.baseUrl, null)
    await sleep(150)
    assert.equal(await connectPort(extPort), false, 'disabled external API must not accept connections on the old port')
    const pidPorts = listeningForPid(kernel.child.pid)
    assert.deepEqual(pidPorts, [`127.0.0.1:${kernel.port}`], `only the DSH port may stay open, got ${JSON.stringify(pidPorts)}`)
    const doc = readUnit(extFile)
    assert.equal(doc.tables.config.config.enabled, false)
    assert.equal(doc.tables.config.config.port, null)
    assert.equal(doc.tables.tokens[k(readTokenId)].hash, sha256(readToken), 'revoked token tombstone stays (sha256 only)')
    assert.equal(JSON.stringify(doc).includes(chatToken), false)

    // re-enable: a fresh OS port is assigned; persisted tokens (hash only) authenticate again
    const again = await kernel.rpcValue('extTokens', 'setConfig', { patch: { enabled: true } })
    assert.equal(again.listening, true)
    assert.notEqual(again.port, extPort, 'OS assigns a new port')
    const health = await httpRequest(again.port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${chatToken}` } })
    assert.equal(health.status, 200)
    const revokedStillDead = await httpRequest(again.port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${readToken}` } })
    assert.equal(revokedStillDead.status, 401)
    const newPort = again.port
    extPort = newPort
    baseUrl = again.baseUrl

    // final: disabled again → not listening
    const off = await kernel.rpcValue('extTokens', 'setConfig', { patch: { enabled: false } })
    assert.equal(off.listening, false)
    assert.equal(off.port, null)
    await sleep(150)
    assert.equal(await connectPort(newPort), false)
    assert.deepEqual(listeningForPid(kernel.child.pid), [`127.0.0.1:${kernel.port}`])
  })

  test('secret hygiene: tokens and vault keys never reach kernel stdout/stderr or .credentials.yaml', () => {
    assert.equal(existsSync(kernel.homeFile('.credentials.yaml')), false)
    for (const secret of [VAULT_KEY, readToken, chatToken, adminToken]) {
      assert.ok(secret.length > 0)
      assert.equal(kernel.stderr.includes(secret), false, 'secret leaked to stderr')
    }
    for (const line of kernel.stdoutLines) {
      if (line.startsWith('mychat-req ')) {
        let msg
        try { msg = JSON.parse(line.slice('mychat-req '.length)) } catch { continue }
        if (msg.method === 'vault.set') continue
      }
      for (const secret of [VAULT_KEY, readToken, chatToken, adminToken]) assert.equal(line.includes(secret), false, `secret leaked in stdout line: ${line.slice(0, 80)}`)
    }
    // vault peer only ever saw resolve/describe calls for the model route
    assert.ok(kernel.vaultCalls.every(method => String(method).startsWith('vault.')))
  })
})
