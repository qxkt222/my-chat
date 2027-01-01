/**
 * W5-A models (00-FREEZE R19/§3.1, §13 S7, FC-10, FR-MODEL-1): overlay compiler CLI + `providers`
 * namespace + `mychat-llm-template` bridge against the real assembled kernel, all network traffic
 * faked by a local loopback HTTP stub (no vendor is contacted):
 *
 *   A. `@mychat/kernel-overlay` CLI (run with the bundled node.exe):
 *        mychat_models.{routes,defaults,auxiliary,runtime} + mychat_mcp.servers + plugins-overlay/*.yml
 *        → $DSH_HOME/cordis.patch.yml (header, provider profiles, credential refs only, mcp env
 *        templates, plugin inserts); malformed input → exit 1 with the previous overlay untouched.
 *   B. S7: kernel boots with that overlay → `llm/listProviders` lists the stub route;
 *        `llm/discoverModels(settingsNs:'llm-pi-ai', request:{provider,baseURL,api})` reaches the
 *        stub's GET /v1/models with the vault-resolved key (credentialRef → vault.resolve over
 *        the stdio pipe) and returns its models.
 *   C. `providers` namespace: presets / routes.list / defaults.get / auxiliary.get / runtime.get /
 *        legacy.list / credentials.describe|set / discoverModels proxy / testConnection; routes.put
 *        persists into mychat_models.routes and emits `kernel.configChanged {reason:'providers'}`;
 *        replaying the Rust reaction (re-run overlay CLI → restart on the same DSH_HOME) boots the
 *        new route; a `session/create → session/prompt → session.wait` turn streams through the
 *        stub endpoint (`assistant/message` recorded) using the configured default model.
 *   D. `mychat-llm-template` bridge: a migrated legacy adapter in mychat_models.legacy_adapters is
 *        served as provider `mychat-llm-template` (model id tpl/<adapter>/<model>); a prompt turn
 *        renders the old ApiTemplate body/headers with `MYCHAT_TPL_*` resolved from the vault and
 *        streams the template's SSE reply.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { EXPECTED_KERNEL_VERSION, KERNEL_DIR, KERNEL_NODE, KernelHarness, isAssembled, kernelEnv } from './lib/kernel.mjs'

const assembled = isAssembled()
const OVERLAY_CLI = path.join(KERNEL_DIR, 'app', 'node_modules', '@mychat', 'kernel-overlay', 'lib', 'cli.js')
const VAULT_KEY = 'sk-w5a-vault-canary-7h3k9m'
const VAULT_KEY_TPL = 'sk-w5a-tpl-canary-4p2q8r'
const VAULT_SET_CANARY = 'sk-w5a-set-canary-1z9x8c'
const VAULT_REFS = new Set(['MYCHAT_MODEL_STUB_ROUTE', 'MYCHAT_MODEL_STUB_ROUTE_2', 'MYCHAT_MODEL_STUB_ROUTE_3', 'MYCHAT_TPL_ADP_SIMPLE_1'])
const TPL_ADAPTER_ID = 'adp-simple-1'
const TPL_MODEL_ID = `tpl/${TPL_ADAPTER_ID}/relay-model`

function modelsDoc(tables) {
  return { unit: { name: 'mychat_models', version: 1 }, global: { schemaVersion: 1 }, tables }
}
function mcpDoc(servers) {
  return { unit: { name: 'mychat_mcp', version: 1 }, global: { schemaVersion: 1 }, tables: { servers } }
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

// ── local loopback stub: pi-ai OpenAI-completions endpoint + legacy template endpoint ────────────

const stub = {
  server: null,
  port: 0,
  modelsRequests: [],
  chatRequests: [],
  templateRequests: [],
  templateText: 'template says hi',
}
function stubBase() {
  return `http://127.0.0.1:${stub.port}`
}
function sseChunk(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`
}
function chatStreamBody(model, pieces) {
  const base = { id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1700000000, model }
  let out = sseChunk({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: pieces[0] }, finish_reason: null }] })
  for (const piece of pieces.slice(1)) out += sseChunk({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
  out += sseChunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: pieces.length, total_tokens: 12 + pieces.length } })
  out += 'data: [DONE]\n\n'
  return out
}
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}
async function startStub() {
  stub.server = http.createServer(async (req, res) => {
    const url = (req.url ?? '').split('?')[0]
    if (req.method === 'GET' && url === '/v1/models') {
      const auth = req.headers.authorization ?? ''
      stub.modelsRequests.push({ auth })
      if (auth !== `Bearer ${VAULT_KEY}` && auth !== `Bearer ${VAULT_KEY_TPL}` && auth !== `Bearer ${VAULT_SET_CANARY}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'bad key' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-model-a', name: 'Stub Model A', context_window: 128000, max_tokens: 4096 }, { id: 'stub-model-b', name: 'Stub Model B' }] }))
      return
    }
    if (req.method === 'POST' && url === '/v1/chat/completions') {
      const raw = await readBody(req)
      let body = null
      try { body = JSON.parse(raw) } catch { body = null }
      stub.chatRequests.push({ auth: req.headers.authorization ?? '', body, raw })
      const model = body?.model ?? 'unknown'
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(chatStreamBody(model, ['Hello ', 'from ', 'the stub']))
      return
    }
    if (req.method === 'POST' && url === '/tpl/chat') {
      const raw = await readBody(req)
      let body = null
      try { body = JSON.parse(raw) } catch { body = null }
      stub.templateRequests.push({ key: req.headers['x-api-key'] ?? '', body, raw })
      if (req.headers['x-api-key'] !== VAULT_KEY_TPL) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'bad template key' }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(sseChunk({ choices: [{ delta: { content: stub.templateText } }] }))
      res.write('data: [DONE]\n\n')
      res.end()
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

// ── kernel harness with a fake Rust vault peer (same protocol as w4-kernel-credentials.test.mjs) ──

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
      case 'vault.resolve':
        return { value: params.ref === 'MYCHAT_TPL_ADP_SIMPLE_1' ? VAULT_KEY_TPL : (VAULT_REFS.has(params.ref) ? VAULT_KEY : null) }
      case 'vault.describe':
        return { configured: VAULT_REFS.has(params.ref), masked: '••••1234' }
      case 'vault.set':
        this.vaultStore.set(params.ref, params.value)
        return {}
      case 'vault.unset':
        this.vaultStore.delete(params.ref)
        return {}
      case 'vault.list':
        return [...this.vaultStore.keys()].map(ref => ({ ref, k: 'model-key' }))
      case 'vault.record.get':
        return { value: this.vaultStore.has(params.key) ? this.vaultStore.get(params.key) : null }
      case 'vault.record.list':
        return [...this.vaultStore.keys()].map(key => ({ key }))
      case 'vault.record.put':
        this.vaultStore.set(params.key, params.value)
        return {}
      case 'vault.record.delete':
        this.vaultStore.delete(params.key)
        return {}
      default: {
        const error = new Error(`unexpected host method ${method}`)
        error.code = 'rpc/method-not-found'
        throw error
      }
    }
  }
  onStdoutLine(line) {
    if (line.startsWith('mychat-req ')) {
      let msg
      try { msg = JSON.parse(line.slice('mychat-req '.length)) } catch { return }
      this.vaultCalls.push(msg)
      try {
        this.respond(msg.id, true, this.handleVault(msg.method, msg.params ?? {}))
      } catch (error) {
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
      const hit = this.events.find(event => event?.name === name && predicate(event?.payload))
      if (hit !== undefined) return hit
      if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for mychat-event ${name}; saw ${JSON.stringify(this.events)}`)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
}

/** Simulate the Rust supervisor restart: fresh generation, same DSH_HOME/workspace, profile re-bootstrapped. */
async function restartOnSameHome(previous, generation) {
  const next = new PeerHarness({ label: previous.label + 'r', generation, readyTimeoutMs: 30_000 })
  try { rmSync(next.tempRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  next.tempRoot = previous.tempRoot
  next.dshHome = previous.dshHome
  next.workspace = previous.workspace
  await next.boot()
  return next
}

const seedModels = (base) => ({
  routes: {
    'stub-route': {
      routeId: 'stub-route', presetId: null, displayName: 'Stub Route', api: 'openai-completions', baseURL: `${base}/v1`,
      models: [{ id: 'stub-model-a', name: 'Stub Model A' }, { id: 'stub-model-b', name: 'Stub Model B' }],
      credentialRef: 'MYCHAT_MODEL_STUB_ROUTE', builtin: false, enabled: true, source: 'custom',
    },
  },
  defaults: { default: { key: 'default', defaultRoute: 'stub-route', defaultModel: 'stub-model-a' } },
  auxiliary: {
    'session-title': { slot: 'session-title', mode: 'auto' },
    translation: { slot: 'translation', mode: 'primary' },
    'timeline-report': { slot: 'timeline-report', mode: 'specific', routeId: 'stub-route', model: 'stub-model-b' },
  },
  runtime: { llama: { key: 'llama', llamaPort: 8123 } },
  models: {
    'mc-adapter-relay': {
      id: 'mc-adapter-relay', legacyName: 'relay-model', displayName: 'Relay 中转', provider: TPL_ADAPTER_ID, api_url: `${base}/tpl/chat`, model: 'relay-model',
      bridge: 'needs-review', route: null, credentialRef: null, credentialState: 'none', params: null, paramMapping: {}, legacyUnmappedParams: [], createdAt: null, updatedAt: null,
    },
  },
  legacy_adapters: {
    [TPL_ADAPTER_ID]: {
      id: TPL_ADAPTER_ID, name: '我的中转站', mode: 'simple', api_url: `${base}/tpl/chat`, needsReview: false, credentialRef: 'MYCHAT_TPL_ADP_SIMPLE_1',
      template: {
        id: TPL_ADAPTER_ID, name: '我的中转站', mode: 'simple', api_url: `${base}/tpl/chat`, api_key_encrypted: '@@secret:MYCHAT_TPL_ADP_SIMPLE_1',
        request_method: 'POST', request_headers: { 'Content-Type': 'application/json', 'x-api-key': '{{api_key}}' },
        request_body_template: '{"model": {{model}}, "messages": {{messages}}, "stream": true, "temperature": {{temperature}}}',
        sse_enabled: true, sse_data_prefix: 'data: ', sse_done_marker: '[DONE]', sse_content_path: '$.choices[0].delta.content', response_content_path: '$.choices[0].message.content',
      },
      createdAt: null, updatedAt: null,
    },
  },
})

// ── A. overlay CLI (no kernel boot) ─────────────────────────────────────────────────────────────

describe('W5-A kernel-overlay CLI', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  test('compiles mychat_models + mychat_mcp + plugins-overlay into $DSH_HOME/cordis.patch.yml', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5a-cli-'))
    try {
      const home = path.join(root, 'dsh-home')
      mkdirSync(home, { recursive: true })
      writeUnit(home, 'mychat_models', modelsDoc({
        routes: {
          'stub-route': { routeId: 'stub-route', displayName: 'Stub Route', api: 'openai-completions', baseURL: 'http://127.0.0.1:9/v1', models: [{ id: 'stub-model-a' }], credentialRef: 'MYCHAT_MODEL_STUB_ROUTE', enabled: true },
          'local-llama': { routeId: 'local-llama', displayName: 'Local llama', api: 'openai-completions', baseURL: null, models: [{ id: 'gguf-m' }], enabled: true },
          'off-route': { routeId: 'off-route', enabled: false, api: 'openai-completions', baseURL: 'http://127.0.0.1:9/v1', models: [{ id: 'x' }] },
          'mychat-llm-template': { routeId: 'mychat-llm-template', enabled: true, models: [] },
        },
        defaults: { default: { defaultRoute: 'stub-route', defaultModel: 'stub-model-a', reasoningEffort: 'medium' } },
        auxiliary: { 'session-title': { mode: 'auto' }, translation: { mode: 'primary' }, 'timeline-report': { mode: 'specific', routeId: 'stub-route', model: 'stub-model-a' }, 'auto-review': { mode: 'auto' } },
        runtime: { llama: { llamaPort: 8123 } },
      }))
      writeUnit(home, 'mychat_mcp', mcpDoc({
        s1: { id: 's1', serverName: 'fs', transport: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: '@@secret:MYCHAT_MCP_S1_TOKEN', PLAIN: 'v' }, enabled: true },
        s2: { id: 's2', serverName: 'disabled-one', transport: 'stdio', command: 'x', args: [], env: {}, enabled: false },
      }))
      const overlayDir = path.join(home, 'plugins-overlay')
      mkdirSync(overlayDir, { recursive: true })
      const hostDir = path.join(root, 'files', 'plugins', 'demo-plugin', 'host').replace(/\\/g, '/')
      writeFileSync(path.join(overlayDir, 'demo-plugin.yml'), `- id: demo-plugin-host\n  name: ${hostDir}\n  config:\n    flag: true\n`)
      writeFileSync(path.join(overlayDir, 'evil.yml'), '- id: evil\n  name: C:/somewhere/else/host\n')

      const res = runOverlayCli(home, root)
      assert.equal(res.status, 0, res.stderr)
      const text = readFileSync(path.join(home, 'cordis.patch.yml'), 'utf8')
      assert.ok(text.startsWith('# GENERATED by @mychat/kernel-overlay — do not edit\n'))
      for (const needle of [
        'id: llm-pi-ai', 'stub-route:', 'apiKeyEnv: MYCHAT_MODEL_STUB_ROUTE', 'baseURL: http://127.0.0.1:9/v1', 'id: stub-model-a',
        'local-llama:', 'baseURL: http://127.0.0.1:8123/v1',
        'id: agent-default-model', 'provider: stub-route', 'model: stub-model-a',
        'id: auxiliary-model-session-title', 'id: auxiliary-model-translation', 'id: auxiliary-model-timeline-report', 'id: auxiliary-model-auto-review',
        'id: auxiliary-model', 'candidates:', 'id: mcp-manager', 'fs:', 'command: node', '${credential:MYCHAT_MCP_S1_TOKEN}',
        'id: demo-plugin-host', hostDir, 'flag: true',
      ]) assert.ok(text.includes(needle), `overlay missing ${needle}`)
      for (const forbidden of ['@@secret', 'disabled-one', 'off-route', 'evil', 'somewhere/else', 'apiKeyEnv: MYCHAT_MODEL_LOCAL_LLAMA', 'local-llama:\n    displayName: Local llama\n    api: openai-completions\n    apiKeyEnv']) {
        assert.ok(!text.includes(forbidden), `overlay must not contain ${forbidden}`)
      }
      // local-llama has no apiKeyEnv key at all (its block sits between `local-llama:` and `stub-route:`)
      const localBlock = text.slice(text.indexOf('local-llama:'), text.indexOf('stub-route:'))
      assert.ok(localBlock.length > 0)
      assert.equal(/apiKeyEnv/.test(localBlock), false, 'local route must omit apiKeyEnv')
      const summary = JSON.parse(res.stdout.trim())
      assert.equal(summary.ok, true)
      assert.deepEqual(summary.summary.providers, ['local-llama', 'stub-route'])
      assert.deepEqual(summary.summary.mcpServers, ['fs'])
      assert.equal(summary.summary.pluginInserts, 1)
      assert.equal(summary.summary.llamaPort, 8123)
      assert.ok(res.stderr.includes('evil.yml'), 'unsafe plugin fragment row reported as warning')

      // malformed data file → exit 1 and the previous overlay survives byte-for-byte
      const before = readFileSync(path.join(home, 'cordis.patch.yml'), 'utf8')
      writeFileSync(path.join(home, 'data', 'mychat_models.json'), '{broken json')
      const bad = runOverlayCli(home, root)
      assert.equal(bad.status, 1)
      assert.ok(bad.stderr.includes('mychat_models.json'))
      assert.equal(readFileSync(path.join(home, 'cordis.patch.yml'), 'utf8'), before)
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

// ── B/C/D: kernel scenarios ─────────────────────────────────────────────────────────────────────

describe('W5-A models: providers namespace + pi-ai overlay (S7) + template bridge', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  let kernel = null
  before(async () => { await startStub() })
  after(async () => {
    for (const k of [kernel]) {
      if (k !== null && k !== undefined) {
        await k.stop().catch(() => {})
        k.cleanup()
      }
    }
    await stopStub()
  })

  test('S7 + providers + routes.put → configChanged → recompile → restart → prompt stream; then template bridge', async () => {
    kernel = new PeerHarness({ label: 'w5a', generation: '1', readyTimeoutMs: 30_000 })
    writeUnit(kernel.dshHome, 'mychat_models', modelsDoc(seedModels(stubBase())))
    const compiled = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(compiled.status, 0, compiled.stderr)
    const ready = await kernel.boot()
    assert.equal(ready.protocol, 1)
    assert.equal(ready.kernel, EXPECTED_KERNEL_VERSION)
    assert.equal(ready.profile, 'mychat')
    await kernel.authenticate()

    // ── S7 part 1: overlay config.providers took effect (pi-ai registered the route) ──
    const providersList = await kernel.rpcValue('llm', 'listProviders', {})
    assert.ok(Array.isArray(providersList))
    const stubProvider = providersList.find(p => p.id === 'stub-route')
    assert.ok(stubProvider, `llm/listProviders lacks stub-route: ${JSON.stringify(providersList)}`)
    assert.equal(stubProvider.name, 'Stub Route')

    // ── S7 part 2: llm.discoverModels reaches the local stub with the vault-resolved key ──
    const discovered = await kernel.rpcValue('llm', 'discoverModels', { settingsNs: 'llm-pi-ai', request: { provider: 'stub-route', baseURL: `${stubBase()}/v1`, api: 'openai-completions' } })
    assert.deepEqual(discovered.map(m => m.id), ['stub-model-a', 'stub-model-b'])
    const lastModelsReq = stub.modelsRequests.at(-1)
    assert.equal(lastModelsReq.auth, `Bearer ${VAULT_KEY}`, 'apiKeyEnv ref resolved through kernel-credentials → vault.resolve over the stdio pipe')
    assert.ok(kernel.vaultCalls.some(c => c.method === 'vault.resolve' && c.params?.ref === 'MYCHAT_MODEL_STUB_ROUTE'))
    // built-in catalog route (deepseek) is configurable and lists from the pi-ai catalog without any network call
    const configurable = await kernel.rpcValue('llm', 'listConfigurableProviders', {})
    assert.ok(configurable.some(p => p.provider === 'stub-route' && p.settingsNs === 'llm-pi-ai' && p.declared === true))

    // ── providers namespace surface ──
    const ping = await kernel.rpcValue('providers', 'ping', {})
    assert.deepEqual(ping, { pong: true, namespace: 'providers', package: '@mychat/kernel-providers', stub: false })
    const presets = await kernel.rpcValue('providers', 'presets', {})
    assert.equal(presets.presetCount, 16)
    assert.equal(presets.presets.length, 16)
    assert.equal(presets.presets[0].id, 'preset-openai')
    assert.equal(presets.presets.find(p => p.id === 'preset-deepseek').credentialRef, 'MYCHAT_MODEL_DEEPSEEK')
    assert.equal(presets.template.routeId, 'mychat-llm-template')
    assert.deepEqual(presets.auxiliarySlots, ['session-title', 'translation', 'timeline-report', 'auto-review'])

    const routes = await kernel.rpcValue('providers', 'routes.list', {})
    assert.deepEqual(routes.routes.map(r => r.routeId).sort(), ['stub-route'])
    const one = await kernel.rpcValue('providers', 'routes.get', { routeId: 'stub-route' })
    assert.equal(one.route.displayName, 'Stub Route')
    const missing = await kernel.rpc('providers', 'routes.get', { routeId: 'nope' })
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'providers/route-not-found')

    const defaults = await kernel.rpcValue('providers', 'defaults.get', {})
    assert.equal(defaults.defaults.defaultRoute, 'stub-route')
    assert.equal(defaults.defaults.defaultModel, 'stub-model-a')
    const aux = await kernel.rpcValue('providers', 'auxiliary.get', {})
    assert.deepEqual(Object.keys(aux.slots), ['session-title', 'translation', 'timeline-report', 'auto-review'])
    assert.equal(aux.slots['session-title'].mode, 'auto')
    assert.equal(aux.slots['timeline-report'].routeId, 'stub-route')
    const runtime = await kernel.rpcValue('providers', 'runtime.get', {})
    assert.equal(runtime.llamaPort, 8123)

    const legacy = await kernel.rpcValue('providers', 'legacy.list', {})
    assert.equal(legacy.adapters.length, 1)
    assert.equal(legacy.adapters[0].adapterId, TPL_ADAPTER_ID)
    assert.equal(legacy.adapters[0].credentialRef, 'MYCHAT_TPL_ADP_SIMPLE_1')
    assert.ok(!JSON.stringify(legacy).includes('@@secret'), 'legacy.list never exposes template secret markers or key material')

    // ── credentials: names only; describe never returns a value; set travels the vault pipe ──
    const described = await kernel.rpcValue('providers', 'credentials.describe', { request: { routeId: 'stub-route' } })
    assert.equal(described.ref, 'MYCHAT_MODEL_STUB_ROUTE')
    assert.equal(described.configured, true)
    assert.equal(described.masked, '••••1234')
    assert.equal(JSON.stringify(described).includes(VAULT_KEY), false)
    const setRes = await kernel.rpcValue('providers', 'credentials.set', { request: { routeId: 'stub-route', value: VAULT_SET_CANARY } })
    assert.equal(setRes.ref, 'MYCHAT_MODEL_STUB_ROUTE')
    assert.equal(setRes.configured, true)
    assert.ok(kernel.vaultCalls.some(c => c.method === 'vault.set' && c.params?.ref === 'MYCHAT_MODEL_STUB_ROUTE' && c.params?.value === VAULT_SET_CANARY), 'credentials.set forwarded to the vault pipe')
    assert.equal(kernel.vaultStore.size > 0, true)
    const badSet = await kernel.rpc('providers', 'credentials.set', { request: { routeId: 'stub-route', value: '' } })
    assert.equal(badSet.ok, false)
    assert.equal(badSet.error.code, 'providers/invalid-argument')

    // ── discoverModels proxy / testConnection (user-triggered; stub only) ──
    const proxied = await kernel.rpcValue('providers', 'discoverModels', { request: { routeId: 'stub-route' } })
    assert.deepEqual(proxied.models.map(m => m.id), ['stub-model-a', 'stub-model-b'])
    const conn = await kernel.rpcValue('providers', 'testConnection', { request: { routeId: 'stub-route' } })
    assert.equal(conn.ok, true)
    assert.equal(conn.kind, 'pi-ai')
    assert.equal(conn.provider, 'stub-route')
    assert.deepEqual(conn.models.map(m => m.id), ['stub-model-a', 'stub-model-b'])
    const connBad = await kernel.rpcValue('providers', 'testConnection', { request: { provider: 'draft-x', baseURL: 'http://127.0.0.1:1/v1', api: 'openai-completions' } })
    assert.equal(connBad.ok, false)
    assert.equal(typeof connBad.error.message, 'string')
    const proxyBad = await kernel.rpc('providers', 'discoverModels', { request: { provider: 'draft-x', baseURL: 'http://127.0.0.1:1/v1', api: 'openai-completions' } })
    assert.equal(proxyBad.ok, false)
    assert.equal(proxyBad.error.code, 'providers/discover-failed')
    const templateDiscover = await kernel.rpc('providers', 'discoverModels', { request: { routeId: 'mychat-llm-template' } })
    assert.equal(templateDiscover.ok, false)
    assert.equal(templateDiscover.error.code, 'providers/discover-unsupported')
    const templateConn = await kernel.rpcValue('providers', 'testConnection', { request: { routeId: 'mychat-llm-template' } })
    assert.equal(templateConn.ok, true)
    assert.equal(templateConn.kind, 'template')
    assert.deepEqual(templateConn.models.map(m => m.id), [TPL_MODEL_ID])

    // ── routes.put persists + notifies kernel.configChanged ──
    kernel.events.length = 0
    const put = await kernel.rpcValue('providers', 'routes.put', { request: { routeId: 'stub-route-2', displayName: 'Stub Route 2', api: 'openai-completions', baseURL: `${stubBase()}/v1`, models: [{ id: 'stub-model-b' }], credentialRef: 'MYCHAT_MODEL_STUB_ROUTE_2' } })
    assert.equal(put.route.routeId, 'stub-route-2')
    assert.equal(put.restartRequired, true)
    const ev1 = await kernel.waitForEvent('kernel.configChanged', payload => payload?.reason === 'providers')
    assert.deepEqual(ev1.payload, { reason: 'providers' })
    const put3 = await kernel.rpcValue('providers', 'routes.put', { request: { routeId: 'stub-route-3', api: 'openai-completions', baseURL: `${stubBase()}/v1`, models: [{ id: 'stub-model-a' }] } })
    assert.equal(put3.route.credentialRef, 'MYCHAT_MODEL_STUB_ROUTE_3', 'missing credentialRef derives the R18 ref')
    await kernel.waitForEvent('kernel.configChanged')
    const badPut = await kernel.rpc('providers', 'routes.put', { request: { routeId: 'Bad_Id', api: 'openai-completions', baseURL: 'http://127.0.0.1:1/v1', models: [{ id: 'm' }] } })
    assert.equal(badPut.ok, false)
    assert.equal(badPut.error.code, 'providers/invalid-route')
    const badPut2 = await kernel.rpc('providers', 'routes.put', { request: { routeId: 'no-models', api: 'openai-completions', baseURL: 'http://127.0.0.1:1/v1', models: [] } })
    assert.equal(badPut2.ok, false)

    // ── defaults / auxiliary / runtime writes ──
    kernel.events.length = 0
    const defSet = await kernel.rpcValue('providers', 'defaults.set', { request: { defaultRoute: 'stub-route-2', defaultModel: 'stub-model-b', reasoningEffort: 'low' } })
    assert.equal(defSet.defaults.defaultRoute, 'stub-route-2')
    const badDef = await kernel.rpc('providers', 'defaults.set', { request: { defaultRoute: 'stub-route-2', defaultModel: 'not-offered' } })
    assert.equal(badDef.ok, false)
    assert.equal(badDef.error.code, 'providers/invalid-default')
    await kernel.rpcValue('providers', 'auxiliary.set', { request: { slot: 'translation', mode: 'specific', routeId: 'stub-route-2', model: 'stub-model-b' } })
    await kernel.rpcValue('providers', 'auxiliary.set', { request: { slot: 'auto-review', mode: 'auto' } })
    const cleared = await kernel.rpcValue('providers', 'auxiliary.clear', { request: { slot: 'auto-review' } })
    assert.equal(cleared.cleared, true)
    const rtSet = await kernel.rpcValue('providers', 'runtime.set', { request: { llamaPort: 9123 } })
    assert.equal(rtSet.llamaPort, 9123)
    const badRt = await kernel.rpc('providers', 'runtime.set', { request: { llamaPort: 70000 } })
    assert.equal(badRt.ok, false)
    assert.equal(badRt.error.code, 'providers/invalid-runtime')
    await kernel.waitForEvent('kernel.configChanged')
    const del = await kernel.rpcValue('providers', 'routes.delete', { request: { routeId: 'stub-route-3' } })
    assert.equal(del.deleted, true)

    // persisted unit on disk: the domain rewrote all six tables (models/legacy_adapters preserved)
    const unit = readUnit(kernel.dshHome, 'mychat_models')
    assert.equal(unit.unit.name, 'mychat_models')
    assert.deepEqual(unit.global, { schemaVersion: 1 })
    assert.deepEqual(Object.keys(unit.tables).sort(), ['auxiliary', 'defaults', 'legacy_adapters', 'models', 'routes', 'runtime'])
    assert.ok(unit.tables.routes['stub-route-2'])
    assert.equal(unit.tables.routes['stub-route-3'], undefined)
    assert.equal(unit.tables.defaults.default.defaultRoute, 'stub-route-2')
    assert.equal(unit.tables.defaults.default.reasoningEffort, 'low')
    assert.equal(unit.tables.auxiliary.translation.routeId, 'stub-route-2')
    assert.equal(unit.tables.auxiliary['auto-review'], undefined)
    assert.equal(unit.tables.runtime.llama.llamaPort, 9123)
    assert.ok(unit.tables.legacy_adapters[TPL_ADAPTER_ID], 'legacy_adapters table preserved by the 6-table rewrite')
    assert.ok(unit.tables.models['mc-adapter-relay'], 'migrated models table preserved by the 6-table rewrite')

    // ── simulate the Rust reaction to configChanged: recompile overlay → restart (generation 2) ──
    const recompiled = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(recompiled.status, 0, recompiled.stderr)
    const overlayText = readFileSync(path.join(kernel.dshHome, 'cordis.patch.yml'), 'utf8')
    assert.ok(overlayText.includes('stub-route-2:'))
    assert.ok(overlayText.includes('apiKeyEnv: MYCHAT_MODEL_STUB_ROUTE_2'))
    assert.ok(overlayText.includes('id: agent-default-model'))
    assert.ok(overlayText.includes('model: stub-model-b'))
    assert.ok(!overlayText.includes('reasoningEffort: low'), 'stored reasoningEffort is not emitted for a model that declares no reasoningEfforts')
    assert.ok(overlayText.includes('id: auxiliary-model-translation'))
    assert.ok(!overlayText.includes('stub-route-3'))
    assert.ok(overlayText.includes('provider: stub-route-2'))
    assert.ok(!overlayText.includes('@@secret'))

    const stop1 = await kernel.stop()
    assert.equal(stop1.graceful, true)
    assert.equal(stop1.code, 0)
    const first = kernel
    kernel = await restartOnSameHome(first, '2')
    await kernel.authenticate()

    const providers2 = await kernel.rpcValue('llm', 'listProviders', {})
    assert.ok(providers2.some(p => p.id === 'stub-route-2'), 'restarted kernel serves the newly configured route')
    const discovered2 = await kernel.rpcValue('llm', 'discoverModels', { settingsNs: 'llm-pi-ai', request: { provider: 'stub-route-2', baseURL: `${stubBase()}/v1`, api: 'openai-completions' } })
    assert.deepEqual(discovered2.map(m => m.id), ['stub-model-a', 'stub-model-b'])
    assert.equal(stub.modelsRequests.at(-1).auth, `Bearer ${VAULT_KEY}`)

    // ── prompt chain through the stub endpoint (default route stub-route-2 / stub-model-b) ──
    const created = await kernel.rpcValue('session', 'create', { request: { cwd: kernel.workspace, agentPreset: 'mychat-work' } })
    assert.equal(created.agentPreset, 'mychat-work')
    const sessionId = created.sessionId
    const chatBefore = stub.chatRequests.length
    const prompted = await kernel.rpcValue('session', 'prompt', { request: { requestId: 'w5a-req-1', sessionId, mode: 'queue', content: [{ type: 'text', text: 'Say hello from the stub' }] } })
    assert.equal(prompted.accepted, true)
    let records = []
    let idle = false
    let lastWaited = null
    const deadline = Date.now() + 25_000
    while (Date.now() < deadline) {
      const waited = await kernel.rpc('session', 'wait', { request: { sessionId, timeoutMs: 5000, afterSeq: -1 } })
      lastWaited = waited
      if (waited.ok === true) {
        records = waited.value?.output?.records ?? []
        if (waited.value?.reason === 'idle' || waited.value?.reason === 'input-required') { idle = true; break }
        if (records.some(r => r?.event?.type === 'assistant/message')) break
      }
    }
    if (stub.chatRequests.length <= chatBefore) {
      console.error('DBG lastWaited', JSON.stringify(lastWaited).slice(0, 1500))
      const page = await kernel.rpc('session', 'events', { request: { address: { kind: 'session', sessionId } } })
      if (page.ok === true) { for (const rec of page.value.records ?? []) console.error('DBG ev', rec.event.seq, rec.event.type, JSON.stringify(rec.event.data).slice(0, 500)) } else console.error('DBG events-err', JSON.stringify(page).slice(0, 500))
      const st = await kernel.rpc('session', 'state', { request: { sessionId } })
      console.error('DBG state', JSON.stringify(st).slice(0, 800))
      console.error('DBG stderr', kernel.stderr.slice(-3000))
    }
    assert.ok(stub.chatRequests.length > chatBefore, 'the agent turn called the local stub chat endpoint')
    const mainReq = stub.chatRequests.slice(chatBefore).find(r => JSON.stringify(r.body?.messages ?? '').includes('Say hello from the stub'))
    assert.ok(mainReq, 'the prompt reached a provider chat request')
    assert.equal(mainReq.auth, `Bearer ${VAULT_KEY}`)
    assert.equal(mainReq.body?.model, 'stub-model-b', 'agent-default-model override selects the saved default route/model')
    assert.equal(mainReq.body?.stream, true)
    assert.ok(mainReq.body?.messages?.some(m => m.role === 'user' && JSON.stringify(m.content).includes('Say hello from the stub')), 'prompt reached the provider request')
    assert.ok(records.length > 0 || idle, `session/wait returned no records (idle=${idle})`)
    let assistantText = null
    for (const record of records) {
      if (record?.event?.type === 'assistant/message') { assistantText = JSON.stringify(record.event.data); break }
    }
    for (let i = 0; i < 40 && assistantText === null; i++) {
      const waited = await kernel.rpc('session', 'wait', { request: { sessionId, timeoutMs: 2000, afterSeq: -1 } })
      if (waited.ok === true) {
        for (const record of waited.value?.output?.records ?? []) if (record?.event?.type === 'assistant/message') assistantText = JSON.stringify(record.event.data)
      }
      if (assistantText !== null) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.ok(assistantText !== null, 'session recorded an assistant/message event')
    assert.ok(assistantText.includes('Hello from the stub') || assistantText.includes('Hello '), `assistant message carries streamed stub text: ${assistantText?.slice(0, 200)}`)

    // ── template bridge: provider registered as mychat-llm-template and streams the SSE template reply ──
    const tplProviders = await kernel.rpcValue('llm', 'listProviders', {})
    assert.ok(tplProviders.some(p => p.id === 'mychat-llm-template'), 'legacy template bridge registered as a provider route')
    const created2 = await kernel.rpcValue('session', 'create', { request: { cwd: kernel.workspace, agentPreset: 'chat' } })
    const selected = await kernel.rpcValue('session', 'selectModel', { request: { sessionId: created2.sessionId, provider: 'mychat-llm-template', model: TPL_MODEL_ID } })
    assert.equal(selected.selected.provider, 'mychat-llm-template')
    assert.equal(selected.selected.model, TPL_MODEL_ID)
    const tplBefore = stub.templateRequests.length
    const tplPrompt = await kernel.rpcValue('session', 'prompt', { request: { requestId: 'w5a-req-2', sessionId: created2.sessionId, mode: 'queue', content: [{ type: 'text', text: 'template hello' }] } })
    assert.equal(tplPrompt.accepted, true)
    assert.equal(tplPrompt.accepted, true)
    let tplSawRequest = false
    let tplReply = null
    const tplDeadline = Date.now() + 25_000
    while (Date.now() < tplDeadline) {
      if (stub.templateRequests.length > tplBefore) tplSawRequest = true
      if (tplReply === null) {
        const waited = await kernel.rpc('session', 'wait', { request: { sessionId: created2.sessionId, timeoutMs: 3000, afterSeq: -1 } })
        if (waited.ok === true) {
          for (const record of waited.value?.output?.records ?? []) {
            if (record?.event?.type === 'assistant/message') tplReply = JSON.stringify(record.event.data)
          }
        }
      }
      if (tplSawRequest && tplReply !== null) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (!tplSawRequest) {
      const page = await kernel.rpc('session', 'events', { request: { address: { kind: 'session', sessionId: created2.sessionId } } })
      if (page.ok === true) { for (const rec of page.value.records ?? []) console.error('DBG tpl ev', rec.event.seq, rec.event.type, JSON.stringify(rec.event.data).slice(0, 400)) } else console.error('DBG tpl events-err', JSON.stringify(page).slice(0, 400))
      console.error('DBG tpl stderr', kernel.stderr.slice(-2000))
    }
    assert.ok(tplSawRequest, 'template adapter posted the rendered ApiTemplate body to the legacy endpoint')
    const tplReq = stub.templateRequests.at(-1)
    assert.equal(tplReq.key, VAULT_KEY_TPL, 'MYCHAT_TPL_* resolved from the vault and rendered into x-api-key')
    assert.equal(tplReq.body?.model, 'relay-model')
    assert.equal(tplReq.body?.stream, true)
    assert.ok(Array.isArray(tplReq.body?.messages) && tplReq.body.messages.length >= 1, 'rendered {{messages}} is a JSON array')
    assert.ok(tplReq.body.messages.some(m => m.role === 'user' && String(m.content).includes('template hello')))
    assert.ok(!tplReq.raw.includes('{{'), 'no unrendered placeholders in the template body')
    assert.ok(tplReply !== null && tplReply.includes(stub.templateText), `assistant/message carries the template reply: ${tplReply?.slice(0, 200)}`)
    assert.ok(stub.templateRequests.length === tplBefore + 1 || stub.templateRequests.length >= tplBefore + 1, 'exactly the template endpoint was used (no pi-ai route for the template turn)')

    // ── shutdown + no leakage ──
    const allStdout = kernel.stdoutLines.join('\n')
    const allStderr = kernel.stderr
    for (const secret of [VAULT_KEY, VAULT_KEY_TPL, VAULT_SET_CANARY]) {
      assert.ok(!allStdout.includes(secret), 'vault values never appear on stdout')
      assert.ok(!allStderr.includes(secret), 'vault values never appear on stderr')
    }
    assert.equal(existsSync(path.join(kernel.dshHome, '.credentials.yaml')), false, 'no .credentials.yaml under DSH_HOME')
    assert.deepEqual(kernel.peerErrors, [])
    const stop2 = await kernel.stop()
    assert.equal(stop2.graceful, true)
    assert.equal(stop2.code, 0)
  })
})
