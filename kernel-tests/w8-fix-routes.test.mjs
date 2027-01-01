/**
 * W8-fix-routes (W8 acceptance P1-2): migrated sessions (old model id `mc-…` / old model name)
 * must be able to continue a turn under the 0.6.0 model system (chat / roleplay / simulate all
 * prompt the same DSH session), and `session/selectModel` on a migrated session must take effect.
 *
 * Real assembled kernel, throw-away DSH_HOME under os.tmpdir(), local loopback OpenAI-compatible
 * stub (no vendor contacted; vault mocked over the stdio pipe exactly like kernel-tests/w5-models).
 *
 *   A. legacy bridge + chat reselect:
 *      seed `mychat_models.models` = migrated legacy records + `routes` = {stub-route} (the W8
 *      acceptance sandbox state) + a kernel-migrate-built v4 session log pinned to
 *      `{provider:'mc-deepseek-b99ac4', model:'DeepSeek 主力'}` →
 *        · boot registers the legacy model ids as `llm` providers (bridge);
 *        · session/prompt on the migrated session completes and the stub receives
 *          `model=stub-model-a` (current default) — no NO_ADAPTER;
 *        · `providers/routes.importLegacy` creates deepseek/ollama/openai (not `mc-*`) and the
 *          migrated session still reaches the stub (default is a user route);
 *        · `session/selectModel` on the migrated session → stub-route/stub-model-b: the session
 *          records a second `model/selection` and the next prompt reaches the stub with
 *          `model=stub-model-b` (the B2d "改选不生效" was a probe-script bug: `p.v` on an option);
 *        · selecting the legacy fallback option (mc-deepseek-b99ac4 / DeepSeek 主力) is accepted.
 *   B. first-boot auto-import + imported-route forwarding:
 *      seed legacy models only (routes/defaults empty) with a legacy record whose endpoint is the
 *      local stub → boot auto-imports the FR-MODEL-1 plan into `routes` + default and emits
 *      `kernel.configChanged {reason:'providers'}` once; recompiling the overlay + restarting
 *      (the Rust reaction) serves `custom-relay-model`; prompting the migrated session pinned to
 *      `mc-relay-0a1b2c` forwards to the imported route and the stub receives
 *      `model=relay-vendor-model` with the migrated credential ref resolved from the vault.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { KERNEL_DIR, KERNEL_NODE, KernelHarness, isAssembled, kernelEnv } from './lib/kernel.mjs'
import { makeHarness } from '../sidecar/plugins/kernel-migrate/test/_harness.mjs'

const assembled = isAssembled()
const OVERLAY_CLI = path.join(KERNEL_DIR, 'app', 'node_modules', '@mychat', 'kernel-overlay', 'lib', 'cli.js')
const VAULT_KEY = 'sk-w8fix-vault-canary-7h3k9m'
const STUB_TEXT = 'W8-FIX STUB REPLY: 迁移会话续一轮成功。'

function modelsDoc(tables) {
  return { unit: { name: 'mychat_models', version: 1 }, global: { schemaVersion: 1 }, tables }
}
function writeUnit(home, name, document) {
  mkdirSync(path.join(home, 'data'), { recursive: true })
  writeFileSync(path.join(home, 'data', `${name}.json`), JSON.stringify(document, null, 2))
}
function readUnit(home, name) {
  return JSON.parse(readFileSync(path.join(home, 'data', `${name}.json`), 'utf8'))
}
function runOverlayCli(home, dataRoot) {
  const res = spawnSync(KERNEL_NODE, [OVERLAY_CLI, '--home', home, '--data-root', dataRoot], {
    encoding: 'utf8', cwd: dataRoot, timeout: 30_000, windowsHide: true,
    env: kernelEnv({ dshHome: home, dataRoot }),
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

// ── local loopback stub (OpenAI-completions SSE) ────────────────────────────────────────────────
const stub = { server: null, port: 0, chat: [] }
const sse = (o) => `data: ${JSON.stringify(o)}\n\n`
function chatStreamBody(model, text) {
  const base = { id: 'chatcmpl-w8fix', object: 'chat.completion.chunk', created: 1700000000, model }
  let out = sse({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text.slice(0, 4) }, finish_reason: null }] })
  out += sse({ ...base, choices: [{ index: 0, delta: { content: text.slice(4) }, finish_reason: null }] })
  out += sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } })
  out += 'data: [DONE]\n\n'
  return out
}
function readBody(req) {
  return new Promise((resolve) => { const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))) })
}
async function startStub() {
  stub.server = http.createServer(async (req, res) => {
    const url = (req.url ?? '').split('?')[0]
    if (req.method === 'GET' && url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-model-a', name: 'Stub Model A' }, { id: 'stub-model-b', name: 'Stub Model B' }] }))
      return
    }
    if (req.method === 'POST' && url === '/v1/chat/completions') {
      const raw = await readBody(req)
      let body = null
      try { body = JSON.parse(raw) } catch { body = null }
      const model = body?.model ?? '?'
      stub.chat.push({ t: Date.now(), model, auth: req.headers.authorization ?? '', tools: Array.isArray(body?.tools) ? body.tools.length : 0 })
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(chatStreamBody(model, STUB_TEXT))
      return
    }
    res.writeHead(404); res.end()
  })
  await new Promise((resolve) => stub.server.listen(0, '127.0.0.1', resolve))
  stub.port = stub.server.address().port
}
async function stopStub() {
  if (stub.server !== null) await new Promise((resolve) => stub.server.close(resolve))
  stub.server = null
}
const stubBase = () => `http://127.0.0.1:${stub.port}`

// ── kernel harness with a fake Rust vault peer (same protocol as w5-models.test.mjs) ─────────────
class PeerHarness extends KernelHarness {
  constructor(options = {}) {
    super(options)
    this.vaultCalls = []
    this.events = []
    this.vaultStore = new Map()
    this.peerErrors = []
  }
  respond(id, ok, result, error) {
    const line = ok ? `mychat-res ${JSON.stringify({ id, ok: true, result })}\n` : `mychat-res ${JSON.stringify({ id, ok: false, error })}\n`
    try { this.child.stdin.write(line) } catch { /* stdin closed */ }
  }
  handleVault(method, params) {
    switch (method) {
      case 'vault.resolve': return { value: VAULT_KEY }
      case 'vault.describe': return { configured: true, masked: '••••1234' }
      case 'vault.set': this.vaultStore.set(params.ref, params.value); return {}
      case 'vault.unset': this.vaultStore.delete(params.ref); return {}
      case 'vault.list': return [...this.vaultStore.keys()].map((ref) => ({ ref, k: 'model-key' }))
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
      this.vaultCalls.push(msg)
      try { this.respond(msg.id, true, this.handleVault(msg.method, msg.params ?? {})) } catch (error) {
        this.peerErrors.push(String(error?.message ?? error))
        this.respond(msg.id, false, null, { code: error?.code ?? 'peer/error', message: String(error?.message ?? error) })
      }
      return
    }
    if (line.startsWith('mychat-event ')) {
      try { this.events.push(JSON.parse(line.slice('mychat-event '.length))) } catch { /* ignore */ }
    }
    super.onStdoutLine(line)
  }
  async waitForEvent(name, predicate = () => true, timeoutMs = 5000) {
    const started = Date.now()
    for (;;) {
      const hit = this.events.find((event) => event?.name === name && predicate(event?.payload))
      if (hit !== undefined) return hit
      if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for mychat-event ${name}; saw ${JSON.stringify(this.events)}`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
}

async function restartOnSameHome(previous, generation) {
  const next = new PeerHarness({ label: previous.label + 'r', generation, readyTimeoutMs: 30_000 })
  try { rmSync(next.tempRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  next.tempRoot = previous.tempRoot
  next.dshHome = previous.dshHome
  next.workspace = previous.workspace
  await next.boot()
  return next
}

// ── migrated v4 session log (kernel-migrate buildSessionEvents → DSH jsonl persistence) ──────────
let mig = null
let U = null
let Persistence = null
let Context = null
async function ensureMigHarness() {
  if (mig !== null) return
  mig = makeHarness(['kernel-migrate'])
  U = await import(pathToFileURL(mig.internal).href)
  Persistence = await import(pathToFileURL(path.join(mig.nm, '@deepseek-ai', 'dsh-session-persistence-jsonl', 'lib', 'index.js')).href)
  Context = (await import(pathToFileURL(path.join(mig.nm, '@deepseek-ai', 'cordis', 'lib', 'index.js')).href)).Context
}
/** Write one migrated work session pinned to legacy provider id / legacy model name; returns { sessionId, selection }. */
async function seedMigratedSession(dshHome, cwd, { legacyId, sessionId, modelName, legacyProvider }) {
  await ensureMigHarness()
  const conv = {
    id: legacyId, title: '迁移会话（旧模型）', model_name: modelName, system_prompt: '你是助手。',
    created_at: '2026-03-01T00:00:00.000Z', updated_at: '2026-03-01T00:01:00.000Z',
    character_id: '', persona_id: '', summary: '', summary_msg_count: 0, work_mode: 'work',
  }
  const rawMessages = [
    { id: 'u1', conv_id: legacyId, role: 'user', content: '你好，帮我总结一下。', timestamp: '2026-03-01T00:00:01.000Z', token_count: 5, model: '', reasoning: '', seq: 1, error: '', error_kind: '', bookmarked: false },
    { id: 'a1', conv_id: legacyId, role: 'assistant', content: '好的，总结如下：迁移必须无损。', timestamp: '2026-03-01T00:00:02.000Z', token_count: 12, model: modelName, reasoning: '', seq: 2, error: '', error_kind: '', bookmarked: false },
  ]
  const prepared = U.prepareMessages('work', rawMessages, sessionId)
  const built = U.buildSessionEvents({
    kind: 'work', legacyId, sessionId, cwd, conversation: conv, messages: prepared.messages,
    resolveRoute: (name) => (name === modelName ? legacyProvider : null), nowMs: 1772352000000,
  })
  const builtSelection = built.events.find((e) => e.type === 'model/selection')?.data ?? null
  assert.deepEqual(builtSelection, { provider: legacyProvider, model: modelName }, 'migrated session pins the legacy model id + old model name')
  const ctx = new Context()
  await ctx.plugin(Persistence, { root: path.join(dshHome, 'sessions'), compression: 'zstd' })
  const handle = await ctx.sessionPersistence.create(built.header)
  if (built.events.length > 0) await handle.append(built.events)
  await handle.flush()
  await handle.close()
  return { sessionId, selection: builtSelection }
}

// helpers on a booted harness
async function eventsOf(kernel, sessionId) {
  const page = await kernel.rpc('session', 'events', { request: { address: { kind: 'session', sessionId } } })
  return page.ok === true ? (page.value?.records ?? []).map((r) => r.event) : []
}
async function promptAndWait(kernel, sessionId, text, tag) {
  const beforeChat = stub.chat.length
  const beforeEvents = (await eventsOf(kernel, sessionId)).length
  const prompted = await kernel.rpcValue('session', 'prompt', {
    request: { requestId: `w8fix-${tag}-${Date.now().toString(36)}`, sessionId, mode: 'queue', content: [{ type: 'text', text }] },
  })
  assert.equal(prompted.accepted, true)
  let tail = []
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 120))
    tail = (await eventsOf(kernel, sessionId)).slice(beforeEvents)
    if (tail.some((e) => e.type === 'turn/end')) break
  }
  const turnEnd = [...tail].reverse().find((e) => e.type === 'turn/end')?.data ?? null
  const assistant = [...tail].reverse().find((e) => e.type === 'assistant/message')?.data ?? null
  const header = [...tail].reverse().find((e) => e.type === 'request/header')?.data?.header?.config ?? null
  return { turnEnd, assistant, header, newChats: stub.chat.slice(beforeChat), newEvents: tail }
}

const LEGACY_MODELS = () => ({
  'mc-deepseek-b99ac4': { id: 'mc-deepseek-b99ac4', legacyName: 'DeepSeek 主力', displayName: 'DeepSeek 主力', provider: 'deepseek', api_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', bridge: 'pi-ai-route', route: { api: 'openai-completions', baseURL: 'https://api.deepseek.com/v1', models: [{ id: 'deepseek-chat' }] }, credentialRef: 'MYCHAT_MODEL_MC_DEEPSEEK_B99AC4', credentialState: 'ok', params: null, paramMapping: {}, legacyUnmappedParams: [], createdAt: null, updatedAt: null },
  'mc-local-ollama-c1fee7': { id: 'mc-local-ollama-c1fee7', legacyName: 'Local Ollama', displayName: 'Local Ollama', provider: 'ollama', api_url: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', bridge: 'pi-ai-route', route: { api: 'openai-completions', baseURL: 'http://127.0.0.1:11434/v1', models: [{ id: 'qwen2.5:7b' }] }, credentialRef: null, credentialState: 'none', params: null, paramMapping: {}, legacyUnmappedParams: [], createdAt: null, updatedAt: null },
  'mc-locked-key-model-e01a50': { id: 'mc-locked-key-model-e01a50', legacyName: 'Locked Key Model', displayName: 'Locked Key Model', provider: 'openai', api_url: 'https://locked.example.invalid/v1', model: 'locked-model', bridge: 'needs-review', route: { api: 'openai-completions', baseURL: 'https://locked.example.invalid/v1', models: [{ id: 'locked-model' }] }, credentialRef: 'MYCHAT_MODEL_MC_LOCKED_KEY_MODEL_E01A50', credentialState: 'locked', params: null, paramMapping: {}, legacyUnmappedParams: [], createdAt: null, updatedAt: null },
  'mc-openai-83a19c': { id: 'mc-openai-83a19c', legacyName: 'OpenAI 兼容', displayName: 'OpenAI 兼容', provider: 'openai', api_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', bridge: 'pi-ai-route', route: { api: 'openai-completions', baseURL: 'https://api.openai.com/v1', models: [{ id: 'gpt-4o-mini' }] }, credentialRef: 'MYCHAT_MODEL_MC_OPENAI_83A19C', credentialState: 'ok', params: null, paramMapping: {}, legacyUnmappedParams: [], createdAt: null, updatedAt: null },
})
const stubRoute = (base) => ({
  routeId: 'stub-route', presetId: null, displayName: 'W8 Fix Stub Route', api: 'openai-completions', baseURL: `${base}/v1`,
  models: [{ id: 'stub-model-a', name: 'Stub Model A' }, { id: 'stub-model-b', name: 'Stub Model B' }],
  credentialRef: 'MYCHAT_MODEL_STUB_ROUTE', builtin: false, enabled: true, source: 'custom', createdAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-01T00:00:00.000Z',
})

describe('W8-fix-routes: migrated sessions continue through the legacy-model bridge', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  let kernel = null
  before(async () => { await startStub() })
  after(async () => {
    if (kernel !== null && kernel !== undefined) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
    await stopStub()
    try { mig?.cleanup() } catch { /* ignore */ }
  })

  test('A. legacy pin reaches the default stub; importLegacy keeps it; session/selectModel switches the model used by the next prompt', async () => {
    kernel = new PeerHarness({ label: 'w8fixa', generation: '1', readyTimeoutMs: 30_000 })
    writeUnit(kernel.dshHome, 'mychat_models', modelsDoc({
      models: LEGACY_MODELS(),
      legacy_adapters: {},
      routes: { 'stub-route': stubRoute(stubBase()) },
      defaults: { default: { key: 'default', defaultRoute: 'stub-route', defaultModel: 'stub-model-a', updatedAt: '2027-01-01T00:00:00.000Z' } },
      auxiliary: {},
      runtime: {},
    }))
    const migrated = await seedMigratedSession(kernel.dshHome, kernel.workspace, {
      legacyId: 'conv-fix-a', sessionId: 'mc-work-conv-fix-a', modelName: 'DeepSeek 主力', legacyProvider: 'mc-deepseek-b99ac4',
    })
    const compiled = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(compiled.status, 0, compiled.stderr)
    await kernel.boot()
    await kernel.authenticate()

    // Bridge: every migrated legacy model id (not owned by pi-ai / template) is registered on llm.
    const providers = await kernel.rpcValue('llm', 'listProviders', {})
    const ids = providers.map((p) => p.id)
    for (const id of ['stub-route', 'mc-deepseek-b99ac4', 'mc-local-ollama-c1fee7', 'mc-locked-key-model-e01a50', 'mc-openai-83a19c']) {
      assert.ok(ids.includes(id), `llm/listProviders lacks ${id}: ${JSON.stringify(ids)}`)
    }
    // routes table untouched at boot (stub-route already existed → no first-boot auto-import)
    const routesBefore = await kernel.rpcValue('providers', 'routes.list', {})
    assert.deepEqual(routesBefore.routes.map((r) => r.routeId), ['stub-route'])

    // 1) migrated session prompt (provider = legacy model id) → default stub, no NO_ADAPTER
    const p1 = await promptAndWait(kernel, migrated.sessionId, '（续一轮-1）请回复一句确认。', 'a1')
    assert.equal(p1.turnEnd?.reason?.kind, 'completed', `turn failed: ${JSON.stringify(p1.turnEnd?.reason)}`)
    assert.equal(p1.newChats.length, 1, 'migrated session turn reached the local stub')
    assert.equal(p1.newChats[0].model, 'stub-model-a', 'legacy model id forwards to the current default model')
    assert.equal(p1.newChats[0].auth, `Bearer ${VAULT_KEY}`, 'stub route credential resolved through the vault pipe')
    assert.ok(p1.newChats[0].tools > 0, 'tools are forwarded to pi-ai (agent session)')
    assert.ok(JSON.stringify(p1.assistant).includes(STUB_TEXT), 'assistant/message carries the stub reply')
    assert.deepEqual(p1.header, { provider: 'mc-deepseek-b99ac4', model: 'DeepSeek 主力' }, 'session keeps its recorded selection (bridged internally)')

    // 2) user clicks 「导入旧模型配置」 → routes deepseek/ollama/openai (never mc-*), locked record skipped
    kernel.events.length = 0
    const imported = await kernel.rpcValue('providers', 'routes.importLegacy', { request: {} })
    assert.deepEqual(imported.createdRouteIds, ['deepseek', 'ollama', 'openai'])
    assert.deepEqual(imported.skipped, [{ id: 'mc-locked-key-model-e01a50', reason: 'credential-locked' }])
    await kernel.waitForEvent('kernel.configChanged', (payload) => payload?.reason === 'providers')
    // the user-configured default (stub-route, source custom) keeps winning over imported legacy routes
    const p2 = await promptAndWait(kernel, migrated.sessionId, '（续一轮-2）请回复一句确认。', 'a2')
    assert.equal(p2.turnEnd?.reason?.kind, 'completed', `turn failed: ${JSON.stringify(p2.turnEnd?.reason)}`)
    assert.equal(p2.newChats.length, 1)
    assert.equal(p2.newChats[0].model, 'stub-model-a', 'user default still receives the migrated session after importLegacy')

    // 3) chat picker: session/selectModel on the migrated session → next prompt uses the new model
    const selected = await kernel.rpcValue('session', 'selectModel', { request: { sessionId: migrated.sessionId, provider: 'stub-route', model: 'stub-model-b' } })
    assert.deepEqual(selected.selected, { provider: 'stub-route', model: 'stub-model-b' })
    const p3 = await promptAndWait(kernel, migrated.sessionId, '（续一轮-3）请回复一句确认。', 'a3')
    assert.equal(p3.turnEnd?.reason?.kind, 'completed', `turn failed: ${JSON.stringify(p3.turnEnd?.reason)}`)
    assert.equal(p3.newChats.length, 1)
    assert.equal(p3.newChats[0].model, 'stub-model-b', 'prompt after selectModel uses the newly selected model')
    assert.deepEqual(p3.header, { provider: 'stub-route', model: 'stub-model-b' })
    const selections = (await eventsOf(kernel, migrated.sessionId)).filter((e) => e.type === 'model/selection').map((e) => e.data)
    assert.deepEqual(selections, [
      { provider: 'mc-deepseek-b99ac4', model: 'DeepSeek 主力' },
      { provider: 'stub-route', model: 'stub-model-b' },
    ], 'session log records the new durable model/selection')

    // 4) the legacy fallback option stays selectable (bridge advertises the old model name)
    const back = await kernel.rpcValue('session', 'selectModel', { request: { sessionId: migrated.sessionId, provider: 'mc-deepseek-b99ac4', model: 'DeepSeek 主力' } })
    assert.deepEqual(back.selected, { provider: 'mc-deepseek-b99ac4', model: 'DeepSeek 主力' })
    const p4 = await promptAndWait(kernel, migrated.sessionId, '（续一轮-4）请回复一句确认。', 'a4')
    assert.equal(p4.turnEnd?.reason?.kind, 'completed', `turn failed: ${JSON.stringify(p4.turnEnd?.reason)}`)
    assert.equal(p4.newChats.at(-1)?.model, 'stub-model-a', 're-selecting the legacy option forwards to the default again')

    assert.deepEqual(kernel.peerErrors, [])
    const allOut = kernel.stdoutLines.join('\n') + kernel.stderr
    assert.ok(!allOut.includes(VAULT_KEY), 'vault value never appears on stdout/stderr')
    const stopped = await kernel.stop()
    assert.equal(stopped.graceful, true)
    kernel.cleanup()
    kernel = null
  })

  test('B. first boot with legacy models only auto-imports routes + default once; migrated session forwards to its imported route', async () => {
    kernel = new PeerHarness({ label: 'w8fixb', generation: '1', readyTimeoutMs: 30_000 })
    const relay = {
      id: 'mc-relay-0a1b2c', legacyName: 'Relay Model', displayName: 'Relay Model', provider: 'my-relay', api_url: `${stubBase()}/v1`, model: 'relay-vendor-model',
      bridge: 'pi-ai-route', route: { api: 'openai-completions', baseURL: `${stubBase()}/v1`, models: [{ id: 'relay-vendor-model' }] },
      credentialRef: 'MYCHAT_MODEL_MC_RELAY_0A1B2C', credentialState: 'ok', params: null, paramMapping: {}, legacyUnmappedParams: [], createdAt: null, updatedAt: null,
    }
    writeUnit(kernel.dshHome, 'mychat_models', modelsDoc({ models: { 'mc-relay-0a1b2c': relay }, legacy_adapters: {}, routes: {}, defaults: {}, auxiliary: {}, runtime: {} }))
    const migrated = await seedMigratedSession(kernel.dshHome, kernel.workspace, {
      legacyId: 'conv-fix-b', sessionId: 'mc-work-conv-fix-b', modelName: 'Relay Model', legacyProvider: 'mc-relay-0a1b2c',
    })
    // overlay compiled BEFORE boot: no routes → no pi-ai providers yet
    const compiled0 = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(compiled0.status, 0, compiled0.stderr)
    assert.deepEqual(JSON.parse(compiled0.stdout.trim()).summary.providers, [])

    await kernel.boot()
    await kernel.authenticate()

    // first-boot auto-import: FR-MODEL-1 plan written into routes + default, one configChanged
    const ev = await kernel.waitForEvent('kernel.configChanged', (payload) => payload?.reason === 'providers')
    assert.deepEqual(ev.payload, { reason: 'providers' })
    const routes = await kernel.rpcValue('providers', 'routes.list', {})
    assert.deepEqual(routes.routes.map((r) => r.routeId), ['custom-relay-model'])
    const route = routes.routes[0]
    assert.equal(route.source, 'legacy-import')
    assert.equal(route.baseURL, `${stubBase()}/v1`)
    assert.equal(route.credentialRef, 'MYCHAT_MODEL_MC_RELAY_0A1B2C', 'migrated vault ref preserved (R18)')
    assert.deepEqual(route.models.map((m) => m.id), ['relay-vendor-model'])
    assert.deepEqual(route.legacyModelIds, ['mc-relay-0a1b2c'])
    const defaults = await kernel.rpcValue('providers', 'defaults.get', {})
    assert.equal(defaults.defaults.defaultRoute, 'custom-relay-model')
    assert.equal(defaults.defaults.defaultModel, 'relay-vendor-model')
    const unit = readUnit(kernel.dshHome, 'mychat_models')
    assert.deepEqual(Object.keys(unit.tables).sort(), ['auxiliary', 'defaults', 'legacy_adapters', 'models', 'routes', 'runtime'])
    assert.ok(unit.tables.models['mc-relay-0a1b2c'], 'models table preserved by auto-import')

    // Rust reaction: recompile overlay + restart (generation 2, same DSH_HOME)
    const recompiled = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(recompiled.status, 0, recompiled.stderr)
    assert.deepEqual(JSON.parse(recompiled.stdout.trim()).summary.providers, ['custom-relay-model'])
    const first = kernel
    const stopped = await first.stop()
    assert.equal(stopped.graceful, true)
    kernel = await restartOnSameHome(first, '2')
    await kernel.authenticate()
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(kernel.events.some((e) => e?.name === 'kernel.configChanged'), false, 'no second auto-import once routes exist')

    const providers2 = await kernel.rpcValue('llm', 'listProviders', {})
    const ids2 = providers2.map((p) => p.id)
    assert.ok(ids2.includes('custom-relay-model'), `imported route not served: ${JSON.stringify(ids2)}`)
    assert.ok(ids2.includes('mc-relay-0a1b2c'), `legacy bridge provider not served: ${JSON.stringify(ids2)}`)

    // migrated session pinned to mc-relay-0a1b2c / Relay Model → forwards to its own imported route
    const p1 = await promptAndWait(kernel, migrated.sessionId, '（续一轮-B1）请回复一句确认。', 'b1')
    assert.equal(p1.turnEnd?.reason?.kind, 'completed', `turn failed: ${JSON.stringify(p1.turnEnd?.reason)}`)
    assert.equal(p1.newChats.length, 1, 'migrated session turn reached the local stub')
    assert.equal(p1.newChats[0].model, 'relay-vendor-model', 'legacy binding forwards to the imported route model (not the old display name)')
    assert.equal(p1.newChats[0].auth, `Bearer ${VAULT_KEY}`, 'migrated credentialRef resolved through the vault pipe')
    assert.ok(JSON.stringify(p1.assistant).includes(STUB_TEXT))
    assert.deepEqual(p1.header, { provider: 'mc-relay-0a1b2c', model: 'Relay Model' })

    // second turn on the same migrated session: history authored through the bridge (legacy provider
    // id + pi-ai replayState) is forwarded again → replay state survives the nested dispatch
    const p2 = await promptAndWait(kernel, migrated.sessionId, '（续一轮-B2）再来一句。', 'b2')
    assert.equal(p2.turnEnd?.reason?.kind, 'completed', `second turn failed: ${JSON.stringify(p2.turnEnd?.reason)}`)
    assert.equal(p2.newChats.length, 1, 'second turn reached the local stub')
    assert.equal(p2.newChats[0].model, 'relay-vendor-model')
    assert.equal(p2.newChats[0].auth, `Bearer ${VAULT_KEY}`)
    assert.ok(JSON.stringify(p2.assistant).includes(STUB_TEXT))

    assert.deepEqual(kernel.peerErrors, [])
    const allOut = kernel.stdoutLines.join('\n') + kernel.stderr
    assert.ok(!allOut.includes(VAULT_KEY), 'vault value never appears on stdout/stderr')
    const stopped2 = await kernel.stop()
    assert.equal(stopped2.graceful, true)
    kernel.cleanup()
    kernel = null
  })

  test('C. legacy model with nothing to route to (no default, not importable) fails with NO_MODEL + actionable message (panels show the models CTA)', async () => {
    kernel = new PeerHarness({ label: 'w8fixc', generation: '1', readyTimeoutMs: 30_000 })
    const legacyOnly = {
      id: 'mc-old-4f2a1b', legacyName: 'Old Model', displayName: 'Old Model', provider: 'unknown', api_url: '', model: 'old-vendor-model',
      bridge: 'legacy-only', route: null, credentialRef: null, credentialState: 'none', params: null, paramMapping: {}, legacyUnmappedParams: [], createdAt: null, updatedAt: null,
    }
    writeUnit(kernel.dshHome, 'mychat_models', modelsDoc({ models: { 'mc-old-4f2a1b': legacyOnly }, legacy_adapters: {}, routes: {}, defaults: {}, auxiliary: {}, runtime: {} }))
    const migrated = await seedMigratedSession(kernel.dshHome, kernel.workspace, {
      legacyId: 'conv-fix-c', sessionId: 'mc-work-conv-fix-c', modelName: 'Old Model', legacyProvider: 'mc-old-4f2a1b',
    })
    const compiled = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(compiled.status, 0, compiled.stderr)
    await kernel.boot()
    await kernel.authenticate()
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(kernel.events.some((e) => e?.name === 'kernel.configChanged'), false, 'nothing importable → no auto-import event')
    const routes = await kernel.rpcValue('providers', 'routes.list', {})
    assert.deepEqual(routes.routes, [])
    const defaults = await kernel.rpcValue('providers', 'defaults.get', {})
    assert.equal(defaults.defaults.defaultRoute ?? null, null)
    const providers = (await kernel.rpcValue('llm', 'listProviders', {})).map((p) => p.id)
    assert.ok(providers.includes('mc-old-4f2a1b'), `legacy bridge provider not registered: ${JSON.stringify(providers)}`)

    const p1 = await promptAndWait(kernel, migrated.sessionId, '（续一轮-C1）请回复一句确认。', 'c1')
    assert.equal(p1.turnEnd?.reason?.kind, 'error')
    assert.equal(p1.turnEnd?.reason?.error?.code, 'NO_MODEL')
    assert.match(String(p1.turnEnd?.reason?.error?.message ?? ''), /旧模型.*没有可用的路由/)
    assert.match(String(p1.turnEnd?.reason?.error?.message ?? ''), /导入旧模型配置/)
    assert.equal(p1.newChats.length, 0, 'no provider request was made')

    assert.deepEqual(kernel.peerErrors, [])
    const stopped = await kernel.stop()
    assert.equal(stopped.graceful, true)
    kernel.cleanup()
    kernel = null
  })
})
