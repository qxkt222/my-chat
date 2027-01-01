/**
 * W3-A wire-protocol argument-name contract (00-FREEZE F7, §8.3, §13 S1).
 *
 * Every endpoint my-chat calls over the DSH API gateway has a contract here: the wire `args` keys of
 * `POST /api/<ns>/<method>` (payload.args) must be exactly the DSH Host method parameter names — the
 * gateway rejects missing/extra fields with `gateway/arguments-invalid`. Each entry is exercised by a
 * real call against an assembled kernel (unary via HTTP, `stream: true` via the WS mux).
 *
 * `PROTOCOL_CALLS` is also parsed by scripts/audit.mjs (W3-D): keep one entry per line, key order
 * ns → method → argNames → optional flags (stream / expectOk / expectCode), no nested objects here.
 * `argNames` is order-sensitive and must deep-equal src/kernel/remote/registry.ts REMOTE_METHODS entries.
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { KernelHarness, isAssembled } from './lib/kernel.mjs'

export const PROTOCOL_CALLS = [
  { ns: 'permissionPresets', method: 'catalog', argNames: [] },
  { ns: 'agentPresets', method: 'list', argNames: [] },
  { ns: 'agentPresets', method: 'read', argNames: ['agentPreset'] },
  { ns: 'session', method: 'list', argNames: ['_request'] },
  { ns: 'session', method: 'create', argNames: ['request'] },
  { ns: 'session', method: 'rename', argNames: ['request'] },
  { ns: 'schedule', method: 'list', argNames: ['request'] },
  { ns: 'chat', method: 'ping', argNames: [] },
  { ns: 'presets', method: 'ping', argNames: [] },
  { ns: 'skillStore', method: 'ping', argNames: [] },
  { ns: 'teams', method: 'ping', argNames: [] },
  { ns: 'games', method: 'ping', argNames: [] },
  { ns: 'prefs', method: 'ping', argNames: [] },
  { ns: 'plugins', method: 'ping', argNames: [] },
  { ns: 'market', method: 'ping', argNames: [] },
  { ns: 'mcpPolicy', method: 'ping', argNames: [] },
  { ns: 'characters', method: 'ping', argNames: [] },
  { ns: 'providers', method: 'ping', argNames: [] },
  { ns: 'knowledge', method: 'ping', argNames: [] },
  { ns: 'memory', method: 'ping', argNames: [] },
  { ns: 'workflows', method: 'ping', argNames: [] },
  { ns: 'scripts', method: 'ping', argNames: [] },
  { ns: 'media', method: 'ping', argNames: [] },
  { ns: 'runtimes', method: 'ping', argNames: [] },
  { ns: 'translate', method: 'ping', argNames: [] },
  { ns: 'searchWeb', method: 'ping', argNames: [] },
  { ns: 'extTokens', method: 'ping', argNames: [] },
  { ns: 'diagnostics', method: 'ping', argNames: [] },
  { ns: 'notes', method: 'ping', argNames: [] },
  { ns: 'todo', method: 'ping', argNames: [] },
  { ns: 'rss', method: 'ping', argNames: [] },
  { ns: 'music', method: 'ping', argNames: [] },
  { ns: 'video', method: 'ping', argNames: [] },
  { ns: 'gallery', method: 'ping', argNames: [] },
  { ns: 'companion', method: 'ping', argNames: [] },
  { ns: 'diagnostics', method: 'pingStream', argNames: ['count'], stream: true },
]

/** Real request args per endpoint: keys are exactly the wire arg names. Placeholders are filled at run time. */
export const SAMPLE_ARGS = {
  'permissionPresets/catalog': {},
  'agentPresets/list': {},
  'agentPresets/read': { agentPreset: 'chat' },
  'session/list': { _request: {} },
  'session/create': { request: { cwd: '__WORKSPACE__', agentPreset: 'mychat-work' } },
  'session/rename': { request: { sessionId: '__CREATED_SESSION__', title: 'w3-protocol-args' } },
  'schedule/list': { request: {} },
  'diagnostics/pingStream': { count: 2 },
  // every `<ns>/ping` stub takes no arguments → {}
}

const keyOf = call => `${call.ns}/${call.method}`
const argsFor = (call, context) => {
  const sample = SAMPLE_ARGS[keyOf(call)] ?? {}
  return JSON.parse(JSON.stringify(sample).replaceAll('__WORKSPACE__', context.workspace.replaceAll('\\', '\\\\')).replaceAll('__CREATED_SESSION__', context.sessionId ?? ''))
}

const assembled = isAssembled()

describe('W3 protocol arg-name contract', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  /** @type {KernelHarness} */
  let kernel
  const context = { workspace: undefined, sessionId: undefined }

  before(async () => {
    kernel = await KernelHarness.start({ label: 'args' })
    context.workspace = kernel.workspace
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== undefined) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
  })

  test('PROTOCOL_CALLS table is well-formed and sample args match argNames exactly', () => {
    const seen = new Set()
    for (const call of PROTOCOL_CALLS) {
      const id = keyOf(call)
      assert.ok(!seen.has(id), `duplicate PROTOCOL_CALLS entry ${id}`)
      seen.add(id)
      assert.ok(Array.isArray(call.argNames), `${id}: argNames must be an array`)
      assert.equal(new Set(call.argNames).size, call.argNames.length, `${id}: duplicate argNames`)
      const keys = Object.keys(SAMPLE_ARGS[id] ?? {})
      assert.deepEqual(keys, call.argNames, `${id}: SAMPLE_ARGS keys must equal argNames (order-sensitive)`)
    }
    // the DSH-native contract set (mirrored by src/kernel/remote/registry.ts in W3)
    for (const id of ['permissionPresets/catalog', 'agentPresets/list', 'agentPresets/read', 'session/list', 'session/create', 'session/rename', 'schedule/list']) {
      assert.ok(seen.has(id), `missing DSH-native contract entry ${id}`)
    }
  })

  test('every PROTOCOL_CALLS endpoint succeeds over HTTP with exactly its wire arg names', async () => {
    // ordering: session/create before session/rename; everything else independent
    const ordered = [...PROTOCOL_CALLS].sort((a, b) => (a.method === 'create' ? -1 : 0) - (b.method === 'create' ? -1 : 0))
    for (const call of ordered) {
      if (call.stream === true) continue
      const id = keyOf(call)
      const args = argsFor(call, context)
      const result = await kernel.rpc(call.ns, call.method, args)
      if (call.expectOk === false) {
        assert.equal(result.ok, false, `${id}: expected documented business error`)
        assert.equal(result.error.code, call.expectCode, `${id}: expected code ${call.expectCode}, got ${JSON.stringify(result.error)}`)
      } else {
        assert.equal(result.ok, true, `${id}: ${JSON.stringify(result.error ?? result).slice(0, 400)}`)
      }
      if (id === 'session/create') {
        context.sessionId = result.value.sessionId
        assert.equal(result.value.agentPreset, 'mychat-work')
      }
      if (call.method === 'ping') assert.equal(result.value.namespace, call.ns)
    }
  })

  test('stream endpoints open over the WS mux with exactly their wire arg names', async () => {
    const streams = PROTOCOL_CALLS.filter(call => call.stream === true)
    assert.ok(streams.length >= 1, 'expected at least one stream contract entry')
    const ws = await kernel.ws()
    try {
      for (const call of streams) {
        const streamId = `s-${call.ns}-${call.method}`
        ws.sendJson({ type: 'open', streamId, endpoint: keyOf(call), payload: { args: argsFor(call, context) } })
        const items = []
        for (;;) {
          const frame = await ws.next(5000)
          if (frame.streamId !== streamId) continue
          if (frame.type === 'item') items.push(frame.value)
          else if (frame.type === 'end') break
          else if (frame.type === 'error') assert.fail(`${keyOf(call)} stream error: ${JSON.stringify(frame.error)}`)
        }
        assert.equal(items.length, 2, `${keyOf(call)}: expected count=2 items`)
      }
    } finally {
      ws.close()
    }
  })

  test('SRC-mode wire contract: an unexpected arg field is rejected as gateway/arguments-invalid', async () => {
    const result = await kernel.rpc('diagnostics', 'ping', { unexpected: 1 })
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'gateway/arguments-invalid')
    // DSH-native strict endpoint keeps its own parameter names too
    const read = await kernel.rpc('agentPresets', 'read', { request: 'chat' })
    assert.equal(read.ok, false)
    assert.equal(read.error.code, 'gateway/arguments-invalid')
  })
})
