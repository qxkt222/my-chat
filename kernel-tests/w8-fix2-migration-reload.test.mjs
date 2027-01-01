/**
 * W8-fix2 (W8 accept-3 §5-1): migration completed while the kernel is ALREADY running (real-window
 * order: Rust supervisor starts gen=1 at app init → v6_run/v6_verify write `mychat_models.json`
 * afterwards) must not require an app restart:
 *
 *   A. real-window timeline — boot with NO `mychat_models.json` (providers domain open, routes/models
 *      empty) → migration writes the unit (models non-empty, routes empty) → closure action
 *      `providers/reload` closes and reopens the domain from disk + runs the legacy bootstrap →
 *      FR-MODEL-1 auto-import into `routes`+`defaults` → `kernel.configChanged {reason:'providers'}`
 *      → recompile overlay + restart (generation 2) → imported route served, legacy bridge
 *      registered, migrated session continues through the bridge to the local stub. A second
 *      `providers/reload` in gen2 is a no-op (no import, no configChanged).
 *   B. stale-snapshot write guard — right after the migration file lands (before any reload call),
 *      a providers write (`routes.put`, `defaults.set`) detects that the unit file changed on disk
 *      and reopens the domain from disk first, so the migrated `models` records in
 *      `mychat_models.json` are NEVER overwritten by the pre-migration empty snapshot.
 *   C. idempotent reload without legacy data — reload with nothing to import emits no configChanged.
 *
 * Real assembled kernel, throw-away DSH_HOME under os.tmpdir(), local loopback stub (no vendor
 * contacted; vault mocked over the stdio pipe exactly like kernel-tests/w8-fix-routes).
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
const VAULT_KEY = 'sk-w8fix2-vault-canary-5p2q8w'
const STUB_TEXT = 'W8-FIX2 STUB REPLY: 迁移后同会话重载续轮成功。'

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
  const base = { id: 'chatcmpl-w8fix2', object: 'chat.completion.chunk', created: 1700000000, model }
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

// ── kernel harness with a fake Rust vault peer (same protocol as w8-fix-routes.test.mjs) ────────
class PeerHarness extends KernelHarness {
  constructor(options = {}) {
    super(options)
    this.vaultCalls = []
    this.events = []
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
      case 'vault.set': return {}
      case 'vault.unset': return {}
      case 'vault.list': return []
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

const harnesses = []
function track(harness) {
  harnesses.push(harness)
  return harness
}

async function restartOnSameHome(previous, generation) {
  const next = track(new PeerHarness({ label: previous.label + 'r', generation, readyTimeoutMs: 30_000 }))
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
  const ctx = new Context()
  await ctx.plugin(Persistence, { root: path.join(dshHome, 'sessions'), compression: 'zstd' })
  const handle = await ctx.sessionPersistence.create(built.header)
  if (built.events.length > 0) await handle.append(built.events)
  await handle.flush()
  await handle.close()
  return { sessionId }
}

async function eventsOf(kernel, sessionId) {
  const page = await kernel.rpc('session', 'events', { request: { address: { kind: 'session', sessionId } } })
  return page.ok === true ? (page.value?.records ?? []).map((r) => r.event) : []
}
async function promptAndWait(kernel, sessionId, text, tag) {
  const beforeChat = stub.chat.length
  const beforeEvents = (await eventsOf(kernel, sessionId)).length
  const prompted = await kernel.rpcValue('session', 'prompt', {
    request: { requestId: `w8fix2-${tag}-${Date.now().toString(36)}`, sessionId, mode: 'queue', content: [{ type: 'text', text }] },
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

// One migrated legacy model record whose endpoint is the local stub (credential ref resolved by vault).
const relayRecord = () => ({
  id: 'mc-relay-0a1b2c', legacyName: 'Relay Model', displayName: 'Relay Model', provider: 'my-relay', api_url: `${stubBase()}/v1`, model: 'relay-vendor-model',
  bridge: 'pi-ai-route', route: { api: 'openai-completions', baseURL: `${stubBase()}/v1`, models: [{ id: 'relay-vendor-model' }] },
  credentialRef: 'MYCHAT_MODEL_MC_RELAY_0A1B2C', credentialState: 'ok', params: null, paramMapping: {}, legacyUnmappedParams: [], createdAt: null, updatedAt: null,
})
/** What kernel-migrate writes into `mychat_models.json`: models/legacy_adapters only; routes/defaults empty. */
const migratedUnit = (models = { 'mc-relay-0a1b2c': relayRecord() }) =>
  modelsDoc({ models, legacy_adapters: {}, routes: {}, defaults: {}, auxiliary: {}, runtime: {} })

describe('W8-fix2: migration after kernel boot reloads the providers domain in-session', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  let kernel = null
  before(async () => { await startStub() })
  after(async () => {
    for (const harness of harnesses) {
      if (!harness.stopped) await harness.stop({ timeoutMs: 3000 }).catch(() => {})
      harness.cleanup()
    }
    await stopStub()
    try { mig?.cleanup() } catch { /* ignore */ }
  })

  test('A. kernel boots before migration → providers.reload imports legacy routes + emits configChanged → gen2 serves the imported route and the legacy bridge continues the migrated session', async () => {
    kernel = track(new PeerHarness({ label: 'w8fix2a', generation: '1', readyTimeoutMs: 30_000 }))
    const migrated = await seedMigratedSession(kernel.dshHome, kernel.workspace, {
      legacyId: 'conv-fix2-a', sessionId: 'mc-work-conv-fix2-a', modelName: 'Relay Model', legacyProvider: 'mc-relay-0a1b2c',
    })
    // Real-window order: no mychat_models.json yet when the kernel boots (gen=1) — migration writes it later.
    const compiled0 = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(compiled0.status, 0, compiled0.stderr)
    assert.deepEqual(JSON.parse(compiled0.stdout.trim()).summary.providers, [])

    await kernel.boot()
    await kernel.authenticate()

    // gen1 providers domain is open with an EMPTY snapshot (pre-migration), no auto-import / bridge.
    assert.deepEqual((await kernel.rpcValue('providers', 'routes.list', {})).routes, [])
    assert.deepEqual((await kernel.rpcValue('providers', 'legacy.list', {})).models, [])
    const idsBefore = (await kernel.rpcValue('llm', 'listProviders', {})).map((p) => p.id)
    assert.ok(!idsBefore.includes('mc-relay-0a1b2c'), 'bridge must not exist before the migration data is loaded')
    assert.ok(!idsBefore.includes('custom-relay-model'))

    // Migration (v6_run/v6_verify) writes the converted unit to disk while gen1 keeps running.
    writeUnit(kernel.dshHome, 'mychat_models', migratedUnit())

    // Migration completion closure action: reload the providers domain from disk (frontend calls
    // providers/reload at phase=complete; idempotent).
    kernel.events.length = 0
    const reloaded = await kernel.rpcValue('providers', 'reload', {})
    assert.equal(reloaded.reloaded, true)
    assert.deepEqual(reloaded.imported, ['custom-relay-model'], 'FR-MODEL-1 plan ran on the reloaded domain')
    assert.equal(reloaded.restartRequired, true)
    assert.equal(reloaded.models, 1)
    assert.equal(reloaded.routes, 1)
    assert.equal(reloaded.defaults, 1)
    assert.deepEqual((await kernel.rpcValue('providers', 'routes.list', {})).routes.map((r) => r.routeId), ['custom-relay-model'])
    const ev = await kernel.waitForEvent('kernel.configChanged', (payload) => payload?.reason === 'providers')
    assert.deepEqual(ev.payload, { reason: 'providers' }, 'Rust reaction: recompile overlay + planned restart')
    // The auto-import / reload lines reach the sidecar stderr log channel (Rust `[stderr] …` → kernel.log).
    const liveStderr = kernel.stderr
    assert.ok(liveStderr.includes('kernel-providers: legacy auto-import wrote 1 route(s) (custom-relay-model)'), `auto-import log line missing on stderr: ${liveStderr.slice(-600)}`)
    assert.ok(liveStderr.includes('kernel-providers: mychat_models reloaded from disk'), `reload log line missing on stderr: ${liveStderr.slice(-600)}`)

    // Disk unit: imported route + default written, migrated models record still intact.
    const unit = readUnit(kernel.dshHome, 'mychat_models')
    assert.ok(unit.tables.models['mc-relay-0a1b2c'], 'migrated models record preserved by the reload + import rewrite')
    const route = unit.tables.routes['custom-relay-model']
    assert.ok(route, `imported route missing: ${JSON.stringify(Object.keys(unit.tables.routes ?? {}))}`)
    assert.equal(route.source, 'legacy-import')
    assert.equal(route.baseURL, `${stubBase()}/v1`)
    assert.equal(route.credentialRef, 'MYCHAT_MODEL_MC_RELAY_0A1B2C', 'migrated vault ref preserved (R18)')
    assert.deepEqual(route.models.map((m) => m.id), ['relay-vendor-model'])
    assert.deepEqual(route.legacyModelIds, ['mc-relay-0a1b2c'])
    assert.equal(unit.tables.defaults.default.defaultRoute, 'custom-relay-model')
    assert.equal(unit.tables.defaults.default.defaultModel, 'relay-vendor-model')

    // Rust reaction: recompile overlay from the post-import unit → restart generation 2.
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

    // gen2: routes table + legacy bridge available; reload is a no-op now.
    const routes2 = (await kernel.rpcValue('providers', 'routes.list', {})).routes
    assert.deepEqual(routes2.map((r) => r.routeId), ['custom-relay-model'])
    const legacy2 = await kernel.rpcValue('providers', 'legacy.list', {})
    assert.deepEqual(legacy2.models.map((m) => m.key), ['mc-relay-0a1b2c'])
    const ids2 = (await kernel.rpcValue('llm', 'listProviders', {})).map((p) => p.id)
    assert.ok(ids2.includes('custom-relay-model'), `imported route not served: ${JSON.stringify(ids2)}`)
    assert.ok(ids2.includes('mc-relay-0a1b2c'), `legacy bridge provider not served: ${JSON.stringify(ids2)}`)
    kernel.events.length = 0
    const again = await kernel.rpcValue('providers', 'reload', {})
    assert.deepEqual(again.imported, [], 'idempotent: routes already exist')
    assert.equal(again.restartRequired, false)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(kernel.events.some((e) => e?.name === 'kernel.configChanged'), false, 'idempotent reload emits no configChanged')

    // Migrated session pinned to mc-relay-0a1b2c / Relay Model continues through the bridge.
    const p1 = await promptAndWait(kernel, migrated.sessionId, '（W8-fix2-A1）请回复一句确认。', 'a1')
    assert.equal(p1.turnEnd?.reason?.kind, 'completed', `turn failed: ${JSON.stringify(p1.turnEnd?.reason)}`)
    assert.equal(p1.newChats.length, 1, 'migrated session turn reached the local stub')
    assert.equal(p1.newChats[0].model, 'relay-vendor-model', 'legacy binding forwards to the imported route model')
    assert.equal(p1.newChats[0].auth, `Bearer ${VAULT_KEY}`, 'migrated credentialRef resolved through the vault pipe')
    assert.ok(JSON.stringify(p1.assistant).includes(STUB_TEXT))
    assert.deepEqual(p1.header, { provider: 'mc-relay-0a1b2c', model: 'Relay Model' })

    assert.deepEqual(kernel.peerErrors, [])
    const allOut = kernel.stdoutLines.join('\n') + kernel.stderr
    assert.ok(!allOut.includes(VAULT_KEY), 'vault value never appears on stdout/stderr')
    const stopped2 = await kernel.stop()
    assert.equal(stopped2.graceful, true)
    kernel.cleanup()
    kernel = null
  })

  test('B. a providers write right after the migration file lands reloads from disk first — migrated models records are never overwritten by the pre-migration empty snapshot', async () => {
    kernel = track(new PeerHarness({ label: 'w8fix2b', generation: '1', readyTimeoutMs: 30_000 }))
    await kernel.boot()
    await kernel.authenticate()
    assert.deepEqual((await kernel.rpcValue('providers', 'routes.list', {})).routes, [])
    assert.deepEqual((await kernel.rpcValue('providers', 'legacy.list', {})).models, [])

    // Migration writes the converted unit after boot (models non-empty, routes empty).
    writeUnit(kernel.dshHome, 'mychat_models', migratedUnit())

    // NO reload call: the user (or a panel) writes to the providers domain immediately. Before the
    // fix this published the stale empty in-memory snapshot and wiped the migrated `models` table.
    kernel.events.length = 0
    const put = await kernel.rpcValue('providers', 'routes.put', {
      request: { routeId: 'user-route', displayName: 'User Route', api: 'openai-completions', baseURL: `${stubBase()}/v1`, models: [{ id: 'stub-model-a' }], credentialRef: 'MYCHAT_MODEL_USER_ROUTE' },
    })
    assert.equal(put.route.routeId, 'user-route')
    const unitAfterPut = readUnit(kernel.dshHome, 'mychat_models')
    assert.ok(unitAfterPut.tables.models['mc-relay-0a1b2c'], 'migrated models record survived the first providers write')
    assert.ok(unitAfterPut.tables.routes['user-route'], 'user route persisted')
    const legacyAfterPut = await kernel.rpcValue('providers', 'legacy.list', {})
    assert.deepEqual(legacyAfterPut.models.map((m) => m.key), ['mc-relay-0a1b2c'], 'reloaded state exposes the migrated models')
    const idsAfterPut = (await kernel.rpcValue('llm', 'listProviders', {})).map((p) => p.id)
    assert.ok(idsAfterPut.includes('mc-relay-0a1b2c'), `legacy bridge registered for the reloaded models: ${JSON.stringify(idsAfterPut)}`)
    await kernel.waitForEvent('kernel.configChanged', (payload) => payload?.reason === 'providers')

    // A second write path (defaults.set) also keeps the migrated records on disk.
    const defSet = await kernel.rpcValue('providers', 'defaults.set', { request: { defaultRoute: 'user-route', defaultModel: 'stub-model-a' } })
    assert.equal(defSet.defaults.defaultRoute, 'user-route')
    const unitAfterDefault = readUnit(kernel.dshHome, 'mychat_models')
    assert.ok(unitAfterDefault.tables.models['mc-relay-0a1b2c'], 'migrated models record survived the second providers write')
    assert.equal(unitAfterDefault.tables.defaults.default.defaultRoute, 'user-route')

    // Explicit reload now sees a non-empty routes table → no auto-import, no restart request.
    kernel.events.length = 0
    const reloaded = await kernel.rpcValue('providers', 'reload', {})
    assert.deepEqual(reloaded.imported, [], 'user route already exists → auto-import stays off')
    assert.equal(reloaded.restartRequired, false)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(kernel.events.some((e) => e?.name === 'kernel.configChanged'), false)
    assert.ok(readUnit(kernel.dshHome, 'mychat_models').tables.models['mc-relay-0a1b2c'])

    assert.deepEqual(kernel.peerErrors, [])
    const stopped = await kernel.stop()
    assert.equal(stopped.graceful, true)
    kernel.cleanup()
    kernel = null
  })

  test('C. providers.reload with nothing to import (no legacy models) is a silent no-op', async () => {
    kernel = track(new PeerHarness({ label: 'w8fix2c', generation: '1', readyTimeoutMs: 30_000 }))
    writeUnit(kernel.dshHome, 'mychat_models', modelsDoc({ models: {}, legacy_adapters: {}, routes: {}, defaults: {}, auxiliary: {}, runtime: {} }))
    await kernel.boot()
    await kernel.authenticate()

    kernel.events.length = 0
    const reloaded = await kernel.rpcValue('providers', 'reload', {})
    assert.equal(reloaded.reloaded, true)
    assert.deepEqual(reloaded.imported, [])
    assert.equal(reloaded.restartRequired, false)
    assert.equal(reloaded.models, 0)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(kernel.events.some((e) => e?.name === 'kernel.configChanged'), false, 'nothing to import → no configChanged')

    assert.deepEqual(kernel.peerErrors, [])
    const stopped = await kernel.stop()
    assert.equal(stopped.graceful, true)
    kernel.cleanup()
    kernel = null
  })
})
