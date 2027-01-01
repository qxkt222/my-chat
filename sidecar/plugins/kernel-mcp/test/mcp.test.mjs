// @mychat/kernel-mcp — R24 unit + integration tests (00-FREEZE R24 / FR-MCP-1).
// Pure tests import lib/pure.js (no DSH modules needed). Integration tests mount the real cordis
// Context + dsh-storage-domain + dsh-tools pipeline + the built plugin lib/index.js over throw-away
// temp directories (assembled kernel node_modules linked by ./_harness.mjs).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { dshModulesAvailable, waitForKernel, makeHarness, loadDsh, mountStorage, fakeHostPipe, makeEchoTool } from './_harness.mjs'

const pure = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'lib', 'pure.js')).href)
// A concurrent `assemble-kernel.mjs` run may be rewriting resources/kernel right now: wait for it.
if (!dshModulesAvailable()) await waitForKernel(120_000)
const SKIP = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
if (!SKIP) await waitForKernel(120_000)

// ─────────────────────────────────────────────────────────────────────────────
// Pure tests (no DSH modules)
// ─────────────────────────────────────────────────────────────────────────────

test('pure: parseMcpToolName / resolveMcpToolName split `mcp__<serverName>__<tool>` (longest server prefix wins)', () => {
  assert.deepEqual(pure.parseMcpToolName('mcp__stub__echo'), { serverName: 'stub', tool: 'echo' })
  assert.deepEqual(pure.parseMcpToolName('mcp__srv__a__b'), { serverName: 'srv', tool: 'a__b' })
  assert.equal(pure.parseMcpToolName('bash'), null)
  assert.equal(pure.parseMcpToolName('mcp__onlyone'), null)
  assert.equal(pure.parseMcpToolName('mcp____tool'), null)
  assert.equal(pure.parseMcpToolName(undefined), null)
  // server names may contain `__`: the configured longest name wins
  assert.deepEqual(pure.resolveMcpToolName('mcp__a__b__tool', ['a', 'a__b']), { serverName: 'a__b', tool: 'tool' })
  assert.deepEqual(pure.resolveMcpToolName('mcp__a__tool', ['a', 'a__b']), { serverName: 'a', tool: 'tool' })
  // unknown server falls back to the first `__` split
  assert.deepEqual(pure.resolveMcpToolName('mcp__ghost__t', ['stub']), { serverName: 'ghost', tool: 't' })
  assert.equal(pure.resolveMcpToolName('plain__tool', ['stub']), null)
})

test('pure: decidePermission implements the legacy priority table (deny > tool allow/ask > * allow/ask > grant > ask)', () => {
  const now = 1_000_000
  const P = (tool, action, serverId = 'srv') => ({ serverId, tool, action })
  const d = (policies, grants, tool) => pure.decidePermission(policies, grants, 'srv', tool, now)
  // no policy → ask (never silent allow)
  assert.equal(d([], [], 'echo'), 'ask')
  // tool-level deny wins over everything (even a grant)
  assert.equal(d([P('*', 'allow'), P('echo', 'allow'), P('echo', 'deny')], [{ serverId: 'srv', tool: 'echo', expiresAt: 0 }], 'echo'), 'deny')
  // server-level `*` deny wins over tool allow
  assert.equal(d([P('*', 'deny'), P('echo', 'allow')], [], 'echo'), 'deny')
  // tool allow beats server-level `*` ask
  assert.equal(d([P('*', 'ask'), P('echo', 'allow')], [], 'echo'), 'allow')
  // tool ask beats server-level `*` allow (more specific wins)
  assert.equal(d([P('*', 'allow'), P('echo', 'ask')], [], 'echo'), 'ask')
  // other tools still fall to `*` allow
  assert.equal(d([P('*', 'allow'), P('echo', 'ask')], [], 'other'), 'allow')
  // `*` ask → ask
  assert.equal(d([P('*', 'ask')], [], 'echo'), 'ask')
  // grant applies only when no policy above it decided
  assert.equal(d([P('*', 'ask')], [{ serverId: 'srv', tool: 'echo', expiresAt: 0 }], 'echo'), 'ask', 'policy ask wins over grant')
  assert.equal(d([], [{ serverId: 'srv', tool: 'echo', expiresAt: 0 }], 'echo'), 'allow')
  // other server's policy/grant never leaks
  assert.equal(d([P('echo', 'allow', 'other')], [{ serverId: 'other', tool: 'echo', expiresAt: 0 }], 'echo'), 'ask')
})

test('pure: grants — permanent (0) / temporary (future) active, expired ignored, wildcard grant covers all tools', () => {
  const now = 5_000
  assert.equal(pure.isGrantActive({ expiresAt: 0 }, now), true)
  assert.equal(pure.isGrantActive({ expiresAt: now + 1 }, now), true)
  assert.equal(pure.isGrantActive({ expiresAt: now }, now), false)
  assert.equal(pure.isGrantActive({ expiresAt: now - 1 }, now), false)
  assert.equal(pure.isGrantActive({ expiresAt: Number.NaN }, now), false)
  const direct = [
    { serverId: 'srv', tool: 'old', expiresAt: now - 10 },
    { serverId: 'srv', tool: 'temp', expiresAt: now + 60 },
    { serverId: 'srv', tool: 'forever', expiresAt: 0 },
    { serverId: 'srv', tool: 'once', expiresAt: 0, oneTime: true },
  ]
  assert.equal(pure.decidePermission([], direct, 'srv', 'old', now), 'ask', 'expired grant is ignored')
  assert.equal(pure.decidePermission([], direct, 'srv', 'temp', now), 'allow')
  assert.equal(pure.decidePermission([], direct, 'srv', 'forever', now), 'allow')
  assert.equal(pure.decidePermission([], direct, 'srv', 'once', now), 'allow')
  assert.equal(pure.decidePermission([], direct, 'srv', 'anything', now), 'ask')
  assert.equal(pure.decidePermission([], direct, 'other', 'temp', now), 'ask')
  // a server-wide `*` grant (temporary or permanent) authorizes every tool of that server only
  const star = [{ serverId: 'srv', tool: '*', expiresAt: now + 60 }]
  assert.equal(pure.decidePermission([], star, 'srv', 'anything', now), 'allow')
  assert.equal(pure.decidePermission([], star, 'other', 'anything', now), 'ask')
  assert.equal(pure.decidePermission([], [{ serverId: 'srv', tool: '*', expiresAt: now - 1 }], 'srv', 'anything', now), 'ask')
  assert.equal(pure.decidePermission([], [{ serverId: 'srv', tool: '*', expiresAt: 0 }], 'srv', 'anything', now), 'allow')
  const grants = [...direct, ...star]
  // one-time grants are the only consumable ones
  assert.deepEqual(pure.consumableOneTimeGrants(grants, 'srv', 'once', now).map(g => g.tool), ['once'])
  assert.deepEqual(pure.consumableOneTimeGrants(grants, 'srv', 'temp', now), [])
  assert.deepEqual(pure.consumableOneTimeGrants(grants, 'srv', 'anything', now), [], 'only one-time grants are consumable; the `*` grant here is temporary')
  assert.deepEqual(pure.consumableOneTimeGrants([...grants, { serverId: 'srv', tool: '*', expiresAt: 0, oneTime: true }], 'srv', 'anything', now).map(g => g.tool), ['*'])
  assert.deepEqual(pure.consumableOneTimeGrants([{ serverId: 'srv', tool: 'once', expiresAt: now - 1, oneTime: true }], 'srv', 'once', now), [])
})

test('pure: computeGrantExpiry — 0 = permanent, minutes → now+60m, rejects negative / over-cap / non-integer / overflow', () => {
  assert.equal(pure.computeGrantExpiry(1_000, 0), 0)
  assert.equal(pure.computeGrantExpiry(1_000, 1), 1_060)
  assert.equal(pure.computeGrantExpiry(1_000, 60), 4_600)
  assert.equal(pure.computeGrantExpiry(1_000, pure.MAX_GRANT_MINUTES), 1_000 + pure.MAX_GRANT_MINUTES * 60)
  assert.throws(() => pure.computeGrantExpiry(1_000, -1), RangeError)
  assert.throws(() => pure.computeGrantExpiry(1_000, pure.MAX_GRANT_MINUTES + 1), RangeError)
  assert.throws(() => pure.computeGrantExpiry(1_000, 1.5), RangeError)
  assert.throws(() => pure.computeGrantExpiry(1_000, Number.NaN), RangeError)
  assert.throws(() => pure.computeGrantExpiry(Number.MAX_SAFE_INTEGER - 1, 60), RangeError)
})

test('pure: lite whitelist — exact/wildcard allow, exclusion beats wildcard, applyLiteSet tombstones follow legacy rules', () => {
  const E = (tool, on, serverId = 'srv') => ({ serverId, tool, on })
  assert.equal(pure.isLiteAllowed([], 'srv', 'echo'), false, 'empty whitelist admits nothing')
  assert.equal(pure.isLiteAllowed([E('echo', true)], 'srv', 'echo'), true)
  assert.equal(pure.isLiteAllowed([E('echo', true)], 'srv', 'other'), false)
  assert.equal(pure.isLiteAllowed([E('*', true)], 'srv', 'other'), true)
  assert.equal(pure.isLiteAllowed([E('*', true), E('echo', false)], 'srv', 'echo'), false, 'explicit exclusion beats wildcard')
  assert.equal(pure.isLiteAllowed([E('*', true), E('echo', false)], 'srv', 'other'), true)
  assert.equal(pure.isLiteAllowed([E('echo', true)], 'other-server', 'echo'), false)

  // allow a tool
  let lite = pure.applyLiteSet([], 'srv', 'echo', true)
  assert.deepEqual(lite, [E('echo', true)])
  // allow the wildcard
  lite = pure.applyLiteSet(lite, 'srv', '*', true)
  assert.deepEqual(lite.map(e => [e.tool, e.on]).sort(), [['*', true], ['echo', true]])
  // disallowing one tool under wildcard keeps an explicit exclusion tombstone
  lite = pure.applyLiteSet(lite, 'srv', 'echo', false)
  assert.deepEqual(lite.find(e => e.tool === 'echo'), E('echo', false))
  assert.equal(pure.isLiteAllowed(lite, 'srv', 'echo'), false)
  // re-allowing overwrites the tombstone
  lite = pure.applyLiteSet(lite, 'srv', 'echo', true)
  assert.deepEqual(lite.find(e => e.tool === 'echo'), E('echo', true))
  // disallowing a tool without wildcard simply removes it
  let noWild = pure.applyLiteSet([E('echo', true)], 'srv', 'echo', false)
  assert.deepEqual(noWild, [])
  // removing the wildcard clears old exclusion tombstones
  lite = pure.applyLiteSet([E('*', true), E('echo', false), E('x', true)], 'srv', '*', false)
  assert.deepEqual(lite, [E('x', true)])
  // liteLists splits allows / excludes (sorted, tombstones not listed as allows)
  const lists = pure.liteLists([E('b', true), E('a', true), E('*', true), E('c', false)])
  assert.deepEqual(lists.allows, [{ serverId: 'srv', tool: '*' }, { serverId: 'srv', tool: 'a' }, { serverId: 'srv', tool: 'b' }])
  assert.deepEqual(lists.excludes, [{ serverId: 'srv', tool: 'c' }])
})

test('pure: audit redaction — sensitive keys, secret-looking values, nested arrays, truncation at 200 chars', () => {
  const args = {
    apiKey: 'sk-live-1234567890abcd',
    Token: 'abc',
    password: 'hunter2',
    authorization: 'Bearer xyz',
    client_secret: 's3cr3t',
    nested: { db_password: 'pw', safe: 'keep' },
    items: [{ refresh_token: 'rt' }],
    path: '/tmp/safe',
  }
  const preview = pure.redactArgsPreview(args, 1000)
  for (const secret of ['sk-live-1234567890abcd', 'hunter2', 's3cr3t', 'Bearer xyz', '"rt"']) {
    assert.ok(!preview.includes(secret), `must redact ${secret}: ${preview}`)
  }
  assert.ok(preview.includes('***'))
  assert.ok(preview.includes('/tmp/safe'))
  assert.ok(preview.includes('keep'))

  // value-level heuristics without sensitive key names
  for (const value of [
    'Bearer sk-live-abcdef1234567890',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'https://alice:hunter2@example.com/x',
    'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2',
    'key is sk-abcdefgh9',
  ]) {
    assert.equal(pure.looksLikeSecret(value), true, value)
    assert.ok(!pure.redactArgsPreview({ input: value }, 2000).includes(value.split(' ').at(-1)))
  }
  assert.equal(pure.looksLikeSecret('hello world'), false)
  assert.equal(pure.redactArgsPreview({ text: 'ok' }, 2000), '{"text":"ok"}')
  // truncated to 200 characters by default
  assert.equal([...pure.redactArgsPreview({ payload: 'hello world '.repeat(100) })].length, 200)
  // unserializable input never throws
  const cyclic = {}
  cyclic.self = cyclic
  assert.equal(typeof pure.redactArgsPreview(cyclic), 'string')
})

test('pure: audit keys are fixed-width k()-escaped chronological keys; trim keeps the newest 500', () => {
  const older = pure.auditKey(1_700_000_000, 5, 't')
  const newer = pure.auditKey(1_700_000_001, 0, 't')
  assert.ok(older < newer, 'earlier timestamp sorts first')
  const a = pure.auditKey(1_700_000_000, 0, 'same_tool')
  const b = pure.auditKey(1_700_000_000, 1, 'same_tool')
  assert.ok(a < b, 'sequence breaks same-second ties')
  assert.match(a, /^[A-Za-z0-9_-]+$/)
  assert.equal(new Set([pure.auditKey(1, 0, 't'), pure.auditKey(1, 1, 't'), pure.auditKey(1, 2, 't')]).size, 3)
  // seq wraps at 1e6
  assert.equal(pure.auditKey(1, 1_000_005, 't'), pure.auditKey(1, 5, 't'))
  const keys = Array.from({ length: 505 }, (_, i) => pure.auditKey(1_700_000_000 + i, 0, 't')).sort()
  const trim = pure.auditKeysToTrim(keys, 500)
  assert.equal(trim.length, 5)
  assert.deepEqual(trim, keys.slice(0, 5))
  assert.deepEqual(pure.auditKeysToTrim(keys.slice(0, 500), 500), [])
})

test('pure: reference naming, serverName normalisation, env classification and overlay projection', () => {
  assert.equal(pure.sanitizeUpper('my-server.id'), 'MY_SERVER_ID')
  assert.equal(pure.sanitizeUpper('  a__b  '), 'A_B')
  assert.equal(pure.mcpRef('3f2a', 'TOKEN'), 'MYCHAT_MCP_3F2A_TOKEN')
  assert.equal(pure.mcpRef('mcp-21c95ac9', 'api_key'), 'MYCHAT_MCP_MCP_21C95AC9_API_KEY')
  assert.equal(pure.mcpRef('', ''), 'MYCHAT_MCP_SERVER_VAR')
  const longRef = pure.mcpRef('server-id-with-a-very-long-name', 'A_VERY_LONG_ENVIRONMENT_VARIABLE_NAME_INDEED')
  assert.ok(longRef.length <= 64)
  assert.match(longRef, /^MYCHAT_MCP_[A-Z0-9_]+_[0-9A-F]{6}$/)
  assert.match(longRef, pure.MCP_REF_PATTERN)

  const taken = new Set()
  assert.equal(pure.normalizeServerName('My Server!', 'id1', taken), 'My-Server')
  const collided = pure.normalizeServerName('My Server!', 'id2', taken)
  assert.ok(collided.startsWith('My-Server-') && collided.length <= 32, `collision gets a hash suffix: ${collided}`)
  assert.notEqual(collided, 'My-Server')
  const nonAscii = `mcp-${createHash('sha1').update('abcdef0123456789').digest('hex').slice(0, 8)}`
  assert.equal(pure.normalizeServerName('我的服务器', 'abcdef0123456789', taken), nonAscii)
  const longName = pure.normalizeServerName('x'.repeat(50), 'id3', taken)
  assert.equal(longName.length, 32)
  // migrate parity: collision suffix keeps <=32 chars and stays unique
  const t2 = new Set(['dup'])
  const second = pure.normalizeServerName('dup', '3f2a99', t2)
  assert.ok(second.length <= 32 && second !== 'dup')
  assert.equal(pure.SERVER_NAME_PATTERN.test(second), true)

  assert.equal(pure.validateServerFields({ command: 'node' }), null)
  assert.match(pure.validateServerFields({ command: '   ' }), /command/)
  assert.match(pure.validateServerFields({ command: 'node', args: 'x' }), /args/)
  assert.match(pure.validateServerFields({ command: 'node', env: { path: 'C:/x' } }), /高危变量 path/)
  assert.match(pure.validateServerFields({ command: 'node', env: { DYLD_INSERT_LIBRARIES: 'x' } }), /高危变量/)
  assert.match(pure.validateServerFields({ command: 'node', env: { NODE_OPTIONS: '--x' } }), /高危变量/)
  assert.match(pure.validateServerFields({ command: 'node', env: { A: 1 } }), /env\.A/)

  assert.deepEqual(pure.classifyEnvValue('srv1', 'EMPTY', ''), { kind: 'empty' })
  assert.deepEqual(pure.classifyEnvValue('srv1', 'TOKEN', '@@secret:MYCHAT_MCP_SRV1_TOKEN'), { kind: 'marker', ref: 'MYCHAT_MCP_SRV1_TOKEN' })
  assert.deepEqual(pure.classifyEnvValue('srv1', 'TOKEN', '${credential:MYCHAT_MCP_OTHER_X}'), { kind: 'marker', ref: 'MYCHAT_MCP_OTHER_X' })
  assert.deepEqual(pure.classifyEnvValue('srv1', 'TOKEN', 'plain-secret'), { kind: 'plaintext', ref: 'MYCHAT_MCP_SRV1_TOKEN' })
  assert.throws(() => pure.classifyEnvValue('srv1', 'TOKEN', '@@secret:not-a-ref'), TypeError)
  assert.equal(pure.envValueToTemplate(''), '')
  assert.equal(pure.envValueToTemplate('@@secret:MYCHAT_MCP_SRV1_TOKEN'), '${credential:MYCHAT_MCP_SRV1_TOKEN}')
  assert.equal(pure.envValueToTemplate('plain'), 'plain')
  const entry = pure.toOverlayServerEntry({
    command: 'node',
    args: ['server.js'],
    env: { TOKEN: '@@secret:MYCHAT_MCP_SRV1_TOKEN', EMPTY: '', PLAIN: 'x' },
  })
  assert.deepEqual(entry, {
    transport: 'stdio',
    command: 'node',
    args: ['server.js'],
    env: { TOKEN: '${credential:MYCHAT_MCP_SRV1_TOKEN}', EMPTY: '', PLAIN: 'x' },
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Integration tests (real cordis + storage-domain + dsh-tools + built plugin)
// ─────────────────────────────────────────────────────────────────────────────

/** Boot a cordis context with storage, tools and the built kernel-mcp plugin. */
async function boot(harness, { approval, credentials, chat, manager } = {}) {
  const dsh = await loadDsh(harness)
  const dataRoot = path.join(harness.dir, `data-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(dataRoot, { recursive: true })
  const st = await mountStorage(dsh, dataRoot)
  const ctx = st.ctx
  const pipe = fakeHostPipe()
  ctx.provide('mychatHost', pipe)
  const credCalls = []
  ctx.provide('credentials', credentials ?? {
    async set(ref, value) {
      credCalls.push({ ref, value })
    },
    async resolve() {
      return undefined
    },
  })
  ctx.provide('systemPrompt', { tools() {}, section() { return () => {} }, getSectionOrder() { return 0 } })
  await ctx.plugin(dsh.Tools)
  await ctx.plugin(dsh.nativeRegistry)
  if (manager !== undefined) ctx.provide('mcpManager', manager)
  if (chat !== undefined) ctx.provide('chat', chat)
  const approvalState = { outcome: approval ?? 'allowed-once', requests: [], throwMessage: undefined }
  ctx.provide('approval', {
    async request(req) {
      approvalState.requests.push(req)
      if (approvalState.throwMessage !== undefined) throw new Error(approvalState.throwMessage)
      return approvalState.outcome
    },
  })
  const mod = await harness.load('@mychat/kernel-mcp/lib/index.js')
  await ctx.plugin(mod.default)
  const svc = ctx.get('mcpPolicy')
  const tools = ctx.get('tools')
  const log = []
  return {
    dsh, ctx, st, pipe, credCalls, svc, tools, log, approvalState, mod,
    async dispose() {
      await st.close()
    },
  }
}

function makeAgent(dsh, ctx, id, preset = 'mychat-work') {
  const agent = { id, session: { id, header: { agentPreset: preset } } }
  return { agent, attachScope() {
    let scoped
    return ctx.plugin({ name: `scope-owner-${id}`, inject: ['tools'], apply(c) { scoped = dsh.createScope(c, agent); agent.ctx = scoped.ctx } })
  } }
}

async function runTool(tools, agent, name, id = `call-${Math.random().toString(36).slice(2)}`) {
  const out = await tools.execute({ calls: [{ id, name, arguments: JSON.stringify({ text: 'hi' }) }], signal: new AbortController().signal, agent })
  return out.results[0].result
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return predicate()
}

test('mcp integration: server CRUD, env → vault markers, overlay projection, configChanged notify, error codes', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-mcp'])
  const env = await boot(harness)
  try {
    const { svc, pipe, credCalls } = env
    assert.deepEqual(svc.ping(), { pong: true, namespace: 'mcpPolicy', package: '@mychat/kernel-mcp', stub: false })
    assert.deepEqual(await svc.listServers(), [])
    assert.equal(await svc.getServer('nope'), null)

    // plaintext env value → ctx.credentials.set(mcpRef(id, var)) + '@@secret:REF' marker stored (never plaintext)
    const srv = await svc.putServer({ name: 'My Stub', command: 'node', args: ['server.js'], env: { TOKEN: 'super-secret-value', EMPTY: '' } })
    assert.match(srv.id, /^mcp-[0-9a-f]{8}$/)
    assert.equal(srv.serverName, 'My-Stub')
    assert.equal(srv.transport, 'stdio')
    assert.equal(srv.enabled, true)
    const ref = `MYCHAT_MCP_${pure.sanitizeUpper(srv.id)}_TOKEN`
    assert.deepEqual(credCalls, [{ ref, value: 'super-secret-value' }])
    assert.deepEqual(srv.env, { TOKEN: `@@secret:${ref}`, EMPTY: '' })
    assert.ok(!JSON.stringify(srv).includes('super-secret-value'), 'plaintext secret must not be stored')
    assert.deepEqual(pipe.notifies.at(-1), { name: 'kernel.configChanged', payload: { reason: 'mcp' } })

    // the on-disk domain record carries the marker, not the secret
    const stored = await svc.getServer(srv.id)
    assert.equal(stored.env.TOKEN, `@@secret:${ref}`)
    // overlay input projection: marker → ${credential:REF} template (FR-MCP-1)
    assert.deepEqual(await svc.overlayServers(), {
      'My-Stub': { transport: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: `\${credential:${ref}}`, EMPTY: '' } },
    })

    // round-tripping the marker / passing ${credential:REF} must not call the vault again
    const before = credCalls.length
    const again = await svc.putServer({ ...srv, env: { TOKEN: `@@secret:${ref}`, EMPTY: '', EXTRA: '${credential:MYCHAT_MCP_X_Y}' } })
    assert.equal(credCalls.length, before)
    assert.deepEqual(again.env, { TOKEN: `@@secret:${ref}`, EMPTY: '', EXTRA: '@@secret:MYCHAT_MCP_X_Y' })

    // disabling keeps the record but drops it from the overlay projection; emits configChanged
    const notifiesBefore = pipe.notifies.length
    const disabled = await svc.setServerEnabled(srv.id, false)
    assert.equal(disabled.enabled, false)
    assert.deepEqual(await svc.overlayServers(), {})
    assert.equal(pipe.notifies.length, notifiesBefore + 1)

    // duplicate serverName → conflict; blocked env key / bad action → invalid-argument; unknown → not-found
    await assert.rejects(svc.putServer({ name: 'Other', serverName: 'My-Stub', command: 'node' }), err => err.code === 'mcp/conflict')
    await assert.rejects(svc.putServer({ name: 'Bad', command: 'node', env: { PATH: 'x' } }), err => err.code === 'mcp/invalid-argument')
    await assert.rejects(svc.putServer({ name: 'Bad', command: '' }), err => err.code === 'mcp/invalid-argument')
    await assert.rejects(svc.setServerEnabled('ghost', true), err => err.code === 'mcp/not-found')
    await assert.rejects(svc.setPolicy(srv.id, 'echo', 'alow'), err => err.code === 'mcp/invalid-argument')

    // delete cascades to policy/grant/lite rows and notifies once more
    await svc.setPolicy(srv.id, 'echo', 'allow')
    await svc.grantTool(srv.id, 'echo', 10)
    await svc.setLiteTool(srv.id, 'echo', true)
    assert.equal((await svc.listPolicies()).length, 1)
    assert.equal((await svc.listGrants()).length, 1)
    assert.equal((await svc.listLiteTools()).allows.length, 1)
    const n = pipe.notifies.length
    assert.deepEqual(await svc.deleteServer(srv.id), { deleted: true })
    assert.equal(pipe.notifies.length, n + 1)
    assert.deepEqual(await svc.listPolicies(), [])
    assert.deepEqual(await svc.listGrants(), [])
    assert.deepEqual((await svc.listLiteTools()).allows, [])
    assert.deepEqual(await svc.deleteServer(srv.id), { deleted: false })
  } finally {
    await env.dispose()
    harness.cleanup()
  }
})

test('mcp integration: policies, grants and evaluateTool preview over the domain', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-mcp'])
  const env = await boot(harness)
  try {
    const { svc } = env
    const srv = await svc.putServer({ name: 'Srv One', command: 'node' })
    const toolName = `mcp__${srv.serverName}__echo`
    // default: no policy → ask
    let ev = await svc.evaluateTool(toolName)
    assert.deepEqual({ isMcp: ev.isMcp, serverId: ev.serverId, tool: ev.tool, decision: ev.decision, viaGrant: ev.viaGrant }, { isMcp: true, serverId: srv.id, tool: 'echo', decision: 'ask', viaGrant: false })
    assert.deepEqual(await svc.evaluateTool('bash'), { isMcp: false, decision: 'not-mcp' })

    // policy allow / deny / clear
    assert.deepEqual(await svc.setPolicy(srv.id, 'echo', 'allow'), { serverId: srv.id, tool: 'echo', action: 'allow' })
    assert.equal((await svc.evaluateTool(toolName)).decision, 'allow')
    await svc.setPolicy(srv.id, 'echo', 'deny')
    assert.equal((await svc.evaluateTool(toolName)).decision, 'deny')
    await svc.setPolicy(srv.id, '*', 'allow') // server wildcard allow
    assert.equal((await svc.evaluateTool(toolName)).decision, 'deny', 'tool-level deny still beats * allow')
    assert.equal(await svc.setPolicy(srv.id, 'echo', 'clear'), null)
    ev = await svc.evaluateTool(toolName)
    assert.deepEqual([ev.decision, ev.viaGrant], ['allow', false])
    await svc.setPolicy(srv.id, '*', 'clear')

    // grants: temporary, permanent, revoke, one-time
    const g = await svc.grantTool(srv.id, 'echo', 30)
    assert.ok(g.expiresAt > Math.floor(Date.now() / 1000) + 29 * 60)
    ev = await svc.evaluateTool(toolName)
    assert.deepEqual([ev.decision, ev.viaGrant], ['allow', true])
    assert.equal((await svc.listGrants()).length, 1)
    const perm = await svc.grantTool(srv.id, '*', 0)
    assert.equal(perm.expiresAt, 0)
    assert.equal((await svc.listGrants()).length, 2)
    await assert.rejects(svc.grantTool(srv.id, 'echo', -5), err => err.code === 'mcp/invalid-argument')
    await assert.rejects(svc.grantTool(srv.id, 'echo', pure.MAX_GRANT_MINUTES + 1), err => err.code === 'mcp/invalid-argument')
    assert.deepEqual(await svc.revokeTool(srv.id, 'echo'), { revoked: true })
    assert.deepEqual(await svc.revokeTool(srv.id, 'echo'), { revoked: false })
    // the wildcard permanent grant still authorizes
    assert.equal((await svc.evaluateTool(toolName)).decision, 'allow')
    assert.deepEqual(await svc.revokeTool(srv.id, '*'), { revoked: true })
    assert.equal((await svc.evaluateTool(toolName)).decision, 'ask')

    const once = await svc.grantOnce(srv.id, 'echo')
    assert.equal(once.oneTime, true)
    ev = await svc.evaluateTool(toolName)
    assert.deepEqual([ev.decision, ev.viaGrant], ['allow', true])
  } finally {
    await env.dispose()
    harness.cleanup()
  }
})

test('mcp integration: audit ring trims to the newest 500 entries; listAudit is newest-first with a limit', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-mcp'])
  const env = await boot(harness)
  try {
    const { svc } = env
    for (let i = 0; i < 515; i += 1) {
      const key = await svc.writeAudit('srv', 'Srv', `tool${i}`, { n: i, token: 'secret-value' }, i % 2 === 0)
      assert.ok(key !== null)
    }
    const all = await svc.listAudit(1000)
    assert.equal(all.length, 500, 'ring keeps at most 500 entries')
    assert.equal(all[0].tool, 'tool514')
    assert.equal(all.at(-1).tool, 'tool15', 'oldest 15 were trimmed')
    for (const entry of all) {
      assert.equal(entry.argsPreview.includes('secret-value'), false)
      assert.ok(entry.argsPreview.includes('***'))
    }
    const limited = await svc.listAudit(3)
    assert.deepEqual(limited.map(e => e.tool), ['tool514', 'tool513', 'tool512'])
    assert.equal((await svc.listAudit()).length, 100, 'default limit 100')
  } finally {
    await env.dispose()
    harness.cleanup()
  }
})

test('mcp integration: tools/pre-execute three-state gate — default ask → approval → allow, reject/unavailable denied, policy allow/deny', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-mcp'])
  const env = await boot(harness)
  try {
    const { svc, tools, log, approvalState, dsh, ctx } = env
    const srv = await svc.putServer({ name: 'Stub', command: 'node' })
    const echo = 'mcp__Stub__echo'
    const other = 'mcp__Stub__other'
    tools.register(makeEchoTool(dsh, echo, log))
    tools.register(makeEchoTool(dsh, other, log))
    tools.register(makeEchoTool(dsh, 'plain__tool', log))
    const { agent } = makeAgent(dsh, ctx, 'work-1')

    // ── default (no policy) = ask; approval allowed-once → tool runs; one-time grant consumed (none left)
    let result = await runTool(tools, agent, echo)
    assert.ok(!result.isError)
    assert.equal(log.length, 1)
    assert.equal(approvalState.requests.length, 1)
    assert.equal(approvalState.requests[0].toolName, echo)
    assert.match(approvalState.requests[0].reason, /requires your approval/)
    assert.deepEqual(await svc.listGrants(), [], 'one-time grant is written after approval and consumed by the call')

    // ── approval rejected → denied, tool never runs, audit ok=false
    approvalState.outcome = 'rejected'
    result = await runTool(tools, agent, echo)
    assert.equal(result.isError, true)
    assert.match(result.error.message, /not approved: the user rejected/)
    assert.equal(log.length, 1)
    approvalState.outcome = 'unavailable'
    result = await runTool(tools, agent, echo)
    assert.match(result.error.message, /no approval channel/)
    approvalState.outcome = 'cancelled'
    result = await runTool(tools, agent, echo)
    assert.match(result.error.message, /approval was cancelled/)
    approvalState.outcome = 'allowed-once'

    // ── policy deny → denied without approval
    const askedBefore = approvalState.requests.length
    await svc.setPolicy(srv.id, 'echo', 'deny')
    result = await runTool(tools, agent, echo)
    assert.equal(result.isError, true)
    assert.match(result.error.message, /denied by policy/)
    assert.equal(approvalState.requests.length, askedBefore)

    // ── policy allow → runs without approval
    await svc.setPolicy(srv.id, 'echo', 'allow')
    result = await runTool(tools, agent, echo)
    assert.ok(!result.isError)
    assert.equal(approvalState.requests.length, askedBefore)
    assert.equal(log.length, 2)

    // ── non-MCP tools bypass the gate entirely
    result = await runTool(tools, agent, 'plain__tool')
    assert.ok(!result.isError)
    assert.equal(approvalState.requests.length, askedBefore)

    // ── audit: newest-first shows allow(echo) / deny(echo) / rejections with ok flags
    const audit = await svc.listAudit(10)
    assert.equal(audit[0].tool, 'echo') // non-MCP tools are not audited; the newest entry is the policy allow
    assert.equal(audit[0].ok, true)
    assert.ok(audit.some(e => e.tool === 'echo' && e.ok === true))
    assert.ok(audit.some(e => e.tool === 'echo' && e.ok === false))
    assert.ok(!audit.some(e => e.tool === 'plain__tool'), 'non-MCP calls are not written to the MCP audit ring')
    for (const e of audit) {
      assert.equal(e.serverName, 'Stub')
      assert.equal(e.argsPreview, '{"text":"hi"}')
      assert.ok(!e.argsPreview.includes('"token"'))
    }
  } finally {
    await env.dispose()
    harness.cleanup()
  }
})

test('mcp integration: grants authorize without approval, one-time grant is consumed once, tool errors flip audit ok to false', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-mcp'])
  const env = await boot(harness)
  try {
    const { svc, tools, log, approvalState, dsh, ctx } = env
    const srv = await svc.putServer({ name: 'Stub', command: 'node' })
    const echo = 'mcp__Stub__echo'
    tools.register(makeEchoTool(dsh, echo, log))
    tools.register(
      dsh.defineTool({
        name: 'mcp__Stub__boom',
        description: 'throws',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_a, v) => v },
        async execute() {
          throw new Error('boom')
        },
      }),
    )
    const { agent } = makeAgent(dsh, ctx, 'work-2')

    // temporary grant (30 minutes) → allow without approval
    await svc.grantTool(srv.id, 'echo', 30)
    let result = await runTool(tools, agent, echo)
    assert.ok(!result.isError)
    assert.equal(approvalState.requests.length, 0)
    assert.equal(log.length, 1)

    // permanent grant for boom (0) → allow without approval; the tool throws; audit ok=false (via tools/result)
    await svc.grantTool(srv.id, 'boom', 0)
    result = await runTool(tools, agent, 'mcp__Stub__boom')
    assert.equal(result.isError, true)
    assert.equal(approvalState.requests.length, 0)
    // The tools/result observer rewrites the audit record asynchronously (storage publish = fsync'd
    // atomic write; latency depends on the disk). Poll until the audit shows boom with ok=false
    // instead of a fixed sleep, then keep the exact assertions below.
    assert.ok(
      await waitFor(async () => {
        const audit = await svc.listAudit(1)
        return audit.length >= 1 && audit[0].tool === 'boom' && audit[0].ok === false
      }),
      'execution failure reflected in audit',
    )
    assert.equal((await svc.listAudit(1))[0].tool, 'boom')
    assert.equal((await svc.listAudit(1))[0].ok, false, 'execution failure reflected in audit')

    // one-time grant: first call allowed, consumed; second call falls back to ask (no approval service answer → ask path)
    await svc.grantOnce(srv.id, 'echo')
    const askedBefore = approvalState.requests.length
    approvalState.outcome = 'rejected'
    result = await runTool(tools, agent, echo)
    assert.ok(!result.isError, 'one-time grant authorized the first call')
    assert.equal(approvalState.requests.length, askedBefore)
    result = await runTool(tools, agent, echo)
    assert.equal(result.isError, true, 'second call must ask again (grant consumed)')
    assert.match(result.error.message, /not approved/)
    assert.equal(approvalState.requests.length, askedBefore + 1)
    assert.equal((await svc.listGrants()).some(g => g.oneTime === true), false)


    // expired grant never authorizes: a permanent grant overwritten by an expired temporary one
    await svc.revokeTool(srv.id, 'echo')
    await svc.setPolicy(srv.id, 'echo', 'clear')
    approvalState.outcome = 'allowed-once'
    result = await runTool(tools, agent, echo)
    assert.ok(!result.isError)
    assert.equal(approvalState.requests.length, askedBefore + 2, 'back to approval after grants are gone (asked again)')
  } finally {
    await env.dispose()
    harness.cleanup()
  }
})

test('mcp integration: lite whitelist narrows a lite session via tools.restrict({allow}) and blocks others; work sessions unaffected', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-mcp'])
  let chatRecords = {}
  const chatLookups = []
  const env = await boot(harness, { chat: { async getConversation(sessionId) { chatLookups.push(sessionId); return chatRecords[sessionId] ?? null } } })
  try {
    const { svc, tools, log, approvalState, dsh, ctx, mod } = env
    const srv = await svc.putServer({ name: 'Stub', command: 'node' })
    const echo = 'mcp__Stub__echo'
    const other = 'mcp__Stub__other'
    const plain = 'plain__tool'
    for (const name of [echo, other, plain]) tools.register(makeEchoTool(dsh, name, log))
    await svc.setPolicy(srv.id, '*', 'allow') // policy allows everything; only the lite whitelist narrows

    // ── lite session: agentPreset 'chat'
    const { agent: lite, attachScope } = makeAgent(dsh, ctx, 'chat-1', 'chat')
    await attachScope()
    await svc.setLiteTool(srv.id, 'echo', true)
    await svc.setLiteTool(srv.id, 'other', false)
    // agent/created starts the async lite-scope setup
    await ctx.serial('agent/created', { agent: lite, source: 'startup' })
    assert.ok(await waitFor(() => svc.liteState.has(lite)), 'lite restriction installed on agent/created')
    const state = svc.liteState.get(lite)
    assert.deepEqual(JSON.parse(state.allowKey), [echo, plain], 'allow list keeps only whitelisted MCP tools + non-MCP tools')

    // allow-list decision and defense-in-depth pre-execute check agree
    assert.deepEqual((await svc.listLiteTools()).allows, [{ serverId: srv.id, tool: 'echo' }])
    let result = await runTool(tools, lite, other)
    assert.equal(result.isError, true)
    assert.match(result.error.message, /not on the conversation lite allowlist/)
    assert.equal(log.length, 0, 'non-whitelisted MCP tool never executed')
    result = await runTool(tools, lite, echo)
    assert.ok(!result.isError)
    assert.equal(log.length, 1, 'whitelisted MCP tool runs')
    result = await runTool(tools, lite, plain)
    assert.ok(!result.isError, 'non-MCP tools are not governed by the lite whitelist')
    assert.equal(log.length, 2)

    // changing the whitelist re-applies on the next agent/pre-step
    await svc.setLiteTool(srv.id, 'echo', false)
    await svc.setLiteTool(srv.id, 'other', true)
    const signal = new AbortController().signal
    await ctx.serial('agent/pre-step', { agent: lite, messages: [], step: 1, signal }, async () => ({ kind: 'continue', messages: [] }))
    assert.deepEqual(JSON.parse(svc.liteState.get(lite).allowKey), [other, plain])
    result = await runTool(tools, lite, other)
    assert.ok(!result.isError, 'newly whitelisted tool runs after re-restrict')
    result = await runTool(tools, lite, echo)
    assert.equal(result.isError, true, 'removed tool blocked again')

    // wildcard + explicit exclusion (legacy tombstone semantics)
    await svc.setLiteTool(srv.id, '*', true)
    await svc.setLiteTool(srv.id, 'echo', false)
    const lists = await svc.listLiteTools()
    assert.deepEqual(lists.allows.map(a => a.tool).sort(), ['*', 'other'])
    assert.deepEqual(lists.excludes.map(e => e.tool), ['echo'])
    await ctx.serial('agent/pre-step', { agent: lite, messages: [], step: 2, signal }, async () => ({ kind: 'continue', messages: [] }))
    assert.deepEqual(JSON.parse(svc.liteState.get(lite).allowKey), [other, plain], 'wildcard admits other, tombstone still excludes echo')
    assert.equal(pure.isLiteAllowed([{ serverId: srv.id, tool: '*', on: true }, { serverId: srv.id, tool: 'echo', on: false }], srv.id, 'echo'), false)
    // removing the wildcard clears tombstones
    await svc.setLiteTool(srv.id, '*', false)
    assert.deepEqual((await svc.listLiteTools()).excludes, [])

    // ── work session with preset mychat-work + workMode 'work' is NOT lite-scoped
    const { agent: work } = makeAgent(dsh, ctx, 'work-3', 'mychat-work')
    chatRecords['work-3'] = { id: 'work-3', workMode: 'work' }
    await ctx.serial('agent/created', { agent: work, source: 'startup' })
    // The agent/created listener is fire-and-forget (onAgentCreated → async refreshLiteScope). Wait until it
    // has actually looked up this session's record, then drain the microtask chain it resumes on
    // (scopeNeedsLite → dropLiteScope) before asserting the work session stays un-scoped.
    assert.ok(await waitFor(() => chatLookups.includes('work-3')), 'agent/created evaluated the work session')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(svc.liteScoped.has(work), false)
    result = await runTool(tools, work, echo)
    assert.ok(!result.isError, 'work session is governed by policies only')

    // ── a migrated 0.5.0 work session in 对话 mode (workMode 'chat') IS lite-scoped
    const { agent: legacyChat, attachScope: attach2 } = makeAgent(dsh, ctx, 'mc-work-legacy1', 'mychat-work')
    await attach2()
    chatRecords['mc-work-legacy1'] = { id: 'mc-work-legacy1', workMode: 'chat' }
    await ctx.serial('agent/created', { agent: legacyChat, source: 'startup' })
    assert.ok(await waitFor(() => svc.liteState.has(legacyChat)), 'workMode chat → lite scope')
    result = await runTool(tools, legacyChat, echo)
    assert.equal(result.isError, true, 'lite whitelist applies to chat-mode work sessions')
    assert.match(result.error.message, /lite allowlist/)

    // ── disposal drops the restriction state
    await ctx.serial('agent/disposed', { agent: lite })
    assert.equal(svc.liteState.has(lite), false)
    assert.equal(svc.liteScoped.has(lite), false)

    // decision table spot check through the exported pure helpers (same functions the plugin bundles)
    assert.equal(mod.decidePermission([{ serverId: srv.id, tool: 'x', action: 'ask' }], [], srv.id, 'x', 0), 'ask')
    void approvalState
  } finally {
    await env.dispose()
    harness.cleanup()
  }
})

test('mcp integration: mcpManager passthrough (list/restart/probe) and absent-manager fallback', { skip: SKIP }, async () => {
  const calls = []
  const manager = {
    list() {
      calls.push(['list'])
      return [{ name: 'stub', configured: true, status: { state: 'connected', toolCount: 1, connectedAt: 123 } }]
    },
    async restart(name) {
      calls.push(['restart', name])
    },
    async probeFromClient(name, signal) {
      calls.push(['probe', name, signal instanceof AbortSignal])
      return { ok: true, tools: [{ name: 'echo' }] }
    },
  }
  const harness = makeHarness(['kernel-mcp'])
  const env = await boot(harness, { manager })
  try {
    const { svc } = env
    const list = await svc.managerList()
    assert.equal(list.available, true)
    assert.deepEqual(list.servers, [{ name: 'stub', configured: true, status: { state: 'connected', toolCount: 1, connectedAt: 123 } }])
    assert.deepEqual(await svc.managerRestart('stub'), { available: true, ok: true })
    const probe = await svc.managerProbe('stub')
    assert.equal(probe.available, true)
    assert.deepEqual(probe.result, { ok: true, tools: [{ name: 'echo' }] })
    assert.deepEqual(calls, [['list'], ['restart', 'stub'], ['probe', 'stub', true]])
  } finally {
    await env.dispose()
    harness.cleanup()
  }
  // without an mcpManager service every passthrough reports unavailable instead of throwing
  const harness2 = makeHarness(['kernel-mcp'])
  const env2 = await boot(harness2)
  try {
    assert.deepEqual(await env2.svc.managerList(), { available: false, servers: [] })
    assert.equal((await env2.svc.managerRestart('stub')).available, false)
    assert.equal((await env2.svc.managerProbe('stub')).available, false)
  } finally {
    await env2.dispose()
    harness2.cleanup()
  }
})

test('mcp integration: a failing approval service fails closed (deny + audit ok=false)', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-mcp'])
  const env = await boot(harness)
  try {
    const { svc, tools, log, dsh, ctx, approvalState } = env
    const srv = await svc.putServer({ name: 'Stub', command: 'node' })
    tools.register(makeEchoTool(dsh, 'mcp__Stub__echo', log))
    const { agent } = makeAgent(dsh, ctx, 'work-err')
    approvalState.throwMessage = 'approval channel offline'
    const result = await runTool(tools, agent, 'mcp__Stub__echo')
    assert.equal(result.isError, true)
    assert.match(result.error.message, /approval for MCP tool "echo" failed: approval channel offline/)
    assert.equal(log.length, 0, 'fail closed: the tool must not run when approval throws')
    assert.equal((await svc.listAudit(1))[0].ok, false)
    void srv
  } finally {
    await env.dispose()
    harness.cleanup()
  }
})
