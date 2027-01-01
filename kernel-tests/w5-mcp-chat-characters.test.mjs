/**
 * W5-D assembled-kernel black-box tests: `@mychat/kernel-mcp` (ns mcpPolicy), `@mychat/kernel-chat`
 * (ns chat + chat.tavern.* / chat.sim.*), `@mychat/kernel-characters` (ns characters), plus spike S8
 * (00-FREEZE §13: `dsh-mcp-manager` accepts a home overlay `config.servers` injection, verified with a
 * local stdio stub MCP server; no network).
 *
 * Each test spawns its own kernel from `src-tauri/resources/kernel` with a throw-away DSH_HOME under
 * os.tmpdir() (never ~/.dsh, never %APPDATA%\com.my-chat). A test-side "Rust peer" answers `mychat-req`
 * vault.* lines for the vault round-trip of MCP env secrets.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { KernelHarness, KERNEL_DIR, KERNEL_NODE, isAssembled } from './lib/kernel.mjs'

const assembled = isAssembled()
const kernelDir = process.env.MYCHAT_KERNEL_DIR ?? KERNEL_DIR

async function rpcOk(kernel, ns, method, args) {
  const result = await kernel.rpc(ns, method, args)
  assert.equal(result.ok, true, `${ns}/${method} failed: ${JSON.stringify(result.error ?? result).slice(0, 400)}`)
  return result.value
}

/** Kernel harness with an in-process fake Rust vault peer answering `mychat-req` lines. */
class PeerHarness extends KernelHarness {
  constructor(options = {}) {
    super(options)
    this.vaultCalls = []
    this.vaultStore = new Map()
    this.peerErrors = []
  }

  respond(id, ok, result, error) {
    const line = ok ? `mychat-res ${JSON.stringify({ id, ok: true, result })}\n` : `mychat-res ${JSON.stringify({ id, ok: false, error })}\n`
    try {
      this.child.stdin.write(line)
    } catch {
      /* stdin closed */
    }
  }

  handleVault(method, params) {
    switch (method) {
      case 'vault.resolve':
        return { value: this.vaultStore.get(params.ref) ?? null }
      case 'vault.describe':
        return { configured: this.vaultStore.has(params.ref), masked: '••••0000' }
      case 'vault.set':
        this.vaultStore.set(params.ref, params.value)
        return {}
      case 'vault.unset':
        this.vaultStore.delete(params.ref)
        return {}
      case 'vault.list':
        return [...this.vaultStore.keys()].map(ref => ({ ref, k: 'mcp-env' }))
      case 'vault.record.get':
        return { value: this.vaultStore.has(params.key) ? this.vaultStore.get(params.key) : null }
      case 'vault.record.list':
        return [...this.vaultStore.keys()].filter(key => !key.startsWith('MYCHAT_MCP_')).map(key => ({ key }))
      case 'vault.record.put':
        this.vaultStore.set(params.key, params.value)
        return {}
      case 'vault.record.delete':
        this.vaultStore.delete(params.key)
        return {}
      default: {
        const error = new Error(`unexpected method ${method}`)
        error.code = 'host/forbidden'
        throw error
      }
    }
  }

  onStdoutLine(line) {
    if (line.startsWith('mychat-req ')) {
      let msg
      try {
        msg = JSON.parse(line.slice('mychat-req '.length))
      } catch {
        return
      }
      this.vaultCalls.push(msg)
      try {
        const result = this.handleVault(msg.method, msg.params ?? {})
        this.respond(msg.id, true, result)
      } catch (error) {
        this.peerErrors.push(String(error?.message ?? error))
        this.respond(msg.id, false, null, { code: error?.code ?? 'peer/error', message: String(error?.message ?? error) })
      }
      return
    }
    super.onStdoutLine(line)
  }
}

/** Legacy (2025-era) stdio MCP stub server source: newline-delimited JSON-RPC, one tool `echo`. */
function stubMcpSource() {
  return `// W5-D S8 stdio stub MCP server (materialised into the test temp dir; no network).
import { appendFileSync } from 'node:fs'
const LOG = process.argv[2]
const log = (obj) => { try { appendFileSync(LOG, JSON.stringify(obj) + '\\n') } catch {} }
let buf = ''
process.stdin.setEncoding('utf8')
const send = (msg) => { process.stdout.write(JSON.stringify(msg) + '\\n') }
process.stdin.on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (line !== '') handle(line)
  }
})
const bye = () => process.exit(0)
process.stdin.on('end', bye)
process.stdin.on('close', bye)
function handle(line) {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  log({ method: msg.method ?? null, id: msg.id ?? null })
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'w5d-stub-mcp', version: '1.0.0' } } })
    return
  }
  if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Echo text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } })
    return
  }
  if (msg.method === 'tools/call') {
    const text = String((msg.params && msg.params.arguments && msg.params.arguments.text) || '')
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + text }], isError: false } })
    return
  }
  if (msg.method === 'ping') { send({ jsonrpc: '2.0', id: msg.id, result: {} }); return }
  if (msg.id === undefined) return // notifications (e.g. notifications/initialized) need no reply
  // modern server/discover probe and anything unknown → method not found → client falls back to legacy initialize
  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found: ' + msg.method } })
}
`
}

async function waitUntil(fn, timeoutMs = 20_000, stepMs = 150) {
  const deadline = Date.now() + timeoutMs
  let last
  for (;;) {
    try {
      last = await fn()
      if (last) return last
    } catch (error) {
      last = error
    }
    if (Date.now() > deadline) return null
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
}

describe('W5-D kernel plugins on the assembled kernel', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  let kernel = null
  after(async () => {
    if (kernel !== null) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
  })

  it('chat + chat.tavern.* + chat.sim.* + characters namespaces round-trip over HTTP; domains land on disk; wire arg names are strict', async () => {
    kernel = await KernelHarness.start({ label: 'w5d-ns' })
    try {
      await kernel.authenticate()

      // ── pings (W3 wire contract shape kept) ─────────────────────────────────
      for (const ns of ['chat', 'mcpPolicy', 'characters']) {
        const pong = await rpcOk(kernel, ns, 'ping', {})
        assert.equal(pong.pong, true)
        assert.equal(pong.namespace, ns)
        assert.equal(pong.stub, false)
      }

      // ── mychat_chat metadata over the chat ns ───────────────────────────────
      const created = await rpcOk(kernel, 'chat', 'putConversation', { record: { id: 'mc-work-kt-1', title: '内核测试会话' } })
      assert.equal(created.id, 'mc-work-kt-1')
      assert.equal(created.agentPreset, 'mychat-work')
      assert.equal(created.workMode, 'work')
      assert.equal(created.legacyId, undefined, 'new 0.6.0 sessions carry no legacyId')
      const patched = await rpcOk(kernel, 'chat', 'patchConversation', { sessionId: 'mc-work-kt-1', patch: { title: '改名', messageCount: 3 } })
      assert.equal(patched.title, '改名')
      assert.equal(patched.messageCount, 3)
      assert.equal((await rpcOk(kernel, 'chat', 'getConversation', { sessionId: 'mc-work-kt-1' })).title, '改名')
      assert.equal(await rpcOk(kernel, 'chat', 'getConversation', { sessionId: 'ghost' }), null)
      await rpcOk(kernel, 'chat', 'pinConversation', { sessionId: 'mc-work-kt-1', pinned: true })
      await rpcOk(kernel, 'chat', 'archiveConversation', { sessionId: 'mc-work-kt-1', archived: true })
      const global1 = await rpcOk(kernel, 'chat', 'getGlobal', {})
      assert.deepEqual(global1.pinnedOrder, ['mc-work-kt-1'])
      assert.deepEqual(global1.archivedOrder, ['mc-work-kt-1'])
      await rpcOk(kernel, 'chat', 'setConversationProject', { sessionId: 'mc-work-kt-1', project: 'proj-a' })
      const projects = await rpcOk(kernel, 'chat', 'listProjects', {})
      assert.deepEqual(projects.map(p => [p.name, p.members]), [['proj-a', ['mc-work-kt-1']]])
      await rpcOk(kernel, 'chat', 'setConversationKb', { sessionId: 'mc-work-kt-1', kbIds: ['kb1', 'kb2'] })
      assert.deepEqual((await rpcOk(kernel, 'chat', 'getConversationKb', { sessionId: 'mc-work-kt-1' })).kbIds, ['kb1', 'kb2'])
      await rpcOk(kernel, 'chat', 'setBookmark', { messageId: 'msg-1', sessionId: 'mc-work-kt-1', bookmarked: true })
      assert.deepEqual(await rpcOk(kernel, 'chat', 'listBookmarksBySession', { sessionId: 'mc-work-kt-1' }), ['msg-1'])
      await rpcOk(kernel, 'chat', 'putQuickReply', { reply: { id: 'qr-1', title: '你好', content: '你好呀' } })
      await rpcOk(kernel, 'chat', 'putPromptChain', { chain: { id: 'pc-1', name: '链', steps: [] } })
      assert.equal((await rpcOk(kernel, 'chat', 'listQuickReplies', {})).length, 1)
      assert.equal((await rpcOk(kernel, 'chat', 'listPromptChains', {})).length, 1)
      assert.deepEqual((await rpcOk(kernel, 'chat', 'setActiveConversation', { mode: 'work', sessionId: 'mc-work-kt-1' })).active, { work: 'mc-work-kt-1', chat: null })

      // business error codes travel as server-response error.code (RemoteError)
      const bad = await kernel.rpc('chat', 'patchConversation', { sessionId: 'ghost', patch: { title: 'x' } })
      assert.equal(bad.ok, false)
      assert.equal(bad.error.code, 'chat/not-found')
      // SRC-mode wire arg names are strict
      const extra = await kernel.rpc('chat', 'getConversation', { sessionId: 'mc-work-kt-1', extra: 1 })
      assert.equal(extra.ok, false)
      assert.equal(extra.error.code, 'gateway/arguments-invalid')
      // optional parameter may be omitted (src-json acceptsMissing)
      assert.equal((await rpcOk(kernel, 'mcpPolicy', 'listAudit', {})).length, 0)

      // ── chat.tavern.* / chat.sim.* (W8-B/C data plane; dotted method names over HTTP) ────────
      const tavernPut = await rpcOk(kernel, 'chat', 'tavern.putConversation', { record: { sessionId: 'mc-tavern-kt-1', id: 'kt-1', character_id: 'char-1', title: '酒馆', variables: { mood: 'calm' } } })
      assert.equal(tavernPut.sessionId, 'mc-tavern-kt-1')
      assert.equal(tavernPut.id, 'kt-1')
      const tavernPatched = await rpcOk(kernel, 'chat', 'tavern.patchConversation', { sessionId: 'mc-tavern-kt-1', patch: { summary: '摘要', pinned: '伏笔' } })
      assert.equal(tavernPatched.summary, '摘要')
      assert.equal(tavernPatched.character_id, 'char-1')
      assert.deepEqual((await rpcOk(kernel, 'chat', 'tavern.getConversation', { sessionId: 'mc-tavern-kt-1' })).variables, { mood: 'calm' })
      assert.equal((await rpcOk(kernel, 'chat', 'tavern.listConversations', {})).length, 1)
      assert.equal((await kernel.rpc('chat', 'tavern.patchConversation', { sessionId: 'ghost', patch: {} })).error.code, 'chat/not-found')
      await rpcOk(kernel, 'chat', 'tavern.putLorebook', { record: { id: 'lb-1', name: '世界书', entries: [] } })
      await rpcOk(kernel, 'chat', 'tavern.putPersona', { record: { id: 'p-1', name: '我', description: '用户' } })
      assert.equal((await rpcOk(kernel, 'chat', 'tavern.listLorebooks', {})).length, 1)
      assert.equal((await rpcOk(kernel, 'chat', 'tavern.listPersonas', {})).length, 1)
      assert.deepEqual(await rpcOk(kernel, 'chat', 'tavern.getGlobal', {}), { schemaVersion: 1, activePersonaId: null, enabledLorebookIds: [], globalLorebook: null })
      const tg = await rpcOk(kernel, 'chat', 'tavern.patchGlobal', { patch: { activePersonaId: 'p-1', enabledLorebookIds: ['lb-1'] } })
      assert.deepEqual([tg.activePersonaId, tg.enabledLorebookIds], ['p-1', ['lb-1']])

      await rpcOk(kernel, 'chat', 'sim.putConversation', { record: { sessionId: 'mc-sim-kt-1', id: 'kt-1', type: 'world', worldState: { day: 1 } } })
      const simPatched = await rpcOk(kernel, 'chat', 'sim.patchConversation', { sessionId: 'mc-sim-kt-1', patch: { timeLabel: '第2天' } })
      assert.equal(simPatched.timeLabel, '第2天')
      assert.deepEqual(simPatched.worldState, { day: 1 })
      assert.equal((await rpcOk(kernel, 'chat', 'sim.listConversations', {})).length, 1)
      assert.deepEqual(await rpcOk(kernel, 'chat', 'sim.getGlobal', {}), { schemaVersion: 1, defaults: null })
      assert.deepEqual((await rpcOk(kernel, 'chat', 'sim.patchGlobal', { patch: { defaults: { rounds: 2 } } })).defaults, { rounds: 2 })

      // ── characters ns: index domain + card files under <v6>/files/characters ─────────────────
      const cardsDir = path.join(kernel.tempRoot, 'files', 'characters')
      const saved = await rpcOk(kernel, 'characters', 'save', { card: { id: 'kt-c1', name: '阿狸', description: '狐狸', first_mes: '你好' } })
      assert.equal(saved.id, 'kt-c1')
      assert.equal(saved.favorite, false)
      assert.equal(existsSync(path.join(cardsDir, 'kt-c1.json')), true, 'card file written under v6/files/characters')
      await rpcOk(kernel, 'characters', 'save', { card: { id: 'kt-c2', name: '贝拉' } })
      assert.deepEqual((await rpcOk(kernel, 'characters', 'list', {})).map(c => c.id), ['kt-c1', 'kt-c2'])
      const fav = await rpcOk(kernel, 'characters', 'setFavorite', { id: 'kt-c2', favorite: true })
      assert.equal(fav.favorite, true)
      assert.equal((await rpcOk(kernel, 'characters', 'get', { id: 'kt-c2' })).favorite, true)
      assert.deepEqual((await rpcOk(kernel, 'characters', 'reorder', { ids: ['kt-c2', 'kt-c1'] })).map(e => [e.id, e.order]), [['kt-c2', 0], ['kt-c1', 1]])
      assert.deepEqual((await rpcOk(kernel, 'characters', 'list', {})).map(c => c.id), ['kt-c2', 'kt-c1'])
      const scan = await rpcOk(kernel, 'characters', 'scan', {})
      assert.equal(scan.cards.length, 2)
      assert.deepEqual(scan.invalid, [])
      assert.deepEqual(await rpcOk(kernel, 'characters', 'remove', { id: 'kt-c1' }), { deleted: true })
      assert.equal(existsSync(path.join(cardsDir, 'kt-c1.json')), false)
      assert.equal(await rpcOk(kernel, 'characters', 'get', { id: 'kt-c1' }), null)
      assert.equal((await kernel.rpc('characters', 'get', { id: '../evil' })).error.code, 'characters/invalid-argument')

      // ── persisted domain layouts under <DSH_HOME>/data (W4 migrate layout compatible) ────────
      const data = path.join(kernel.dshHome, 'data')
      assert.equal(existsSync(path.join(data, 'mychat_chat', 'conversations', 'mc-work-kt-1.json')), true)
      assert.equal(existsSync(path.join(data, 'mychat_chat', 'bookmarks', 'msg-1.json')), true)
      assert.equal(existsSync(path.join(data, 'mychat_chat', 'conv_kb', 'mc-work-kt-1.json')), true)
      assert.equal(existsSync(path.join(data, 'mychat_chat', 'projects', 'proj-a.json')), true)
      assert.equal(existsSync(path.join(data, 'mychat_tavern', 'conversations', 'mc-tavern-kt-1.json')), true)
      assert.equal(existsSync(path.join(data, 'mychat_sim', 'conversations', 'mc-sim-kt-1.json')), true)
      const charDoc = JSON.parse(readFileSync(path.join(data, 'mychat_characters.json'), 'utf8'))
      assert.deepEqual(charDoc.unit, { name: 'mychat_characters', version: 1 })
      assert.equal(charDoc.tables.index['kt-c2'].order, 0)
      assert.equal(charDoc.tables.index['kt-c2'].favorite, true)
      assert.deepEqual(Object.keys(charDoc.tables.index), ['kt-c2'], 'removed card is gone from the index')
      const tavernRecord = JSON.parse(readFileSync(path.join(data, 'mychat_tavern', 'conversations', 'mc-tavern-kt-1.json'), 'utf8'))
      assert.equal(tavernRecord.version, 1)
      assert.equal(tavernRecord.record.id, 'kt-1')
      assert.equal(tavernRecord.record.summary, '摘要')

      // ── graceful stop ─────────────────────────────────────────────────────────────────────
      const stop = await kernel.stop()
      kernel = null
      assert.equal(stop.graceful, true)
      assert.equal(stop.code, 0)
    } finally {
      if (kernel !== null) {
        await kernel.stop().catch(() => {})
        kernel.cleanup()
        kernel = null
      }
    }
  })

  it('mcpPolicy: R24 surface — server CRUD → vault via pipe → configChanged event, policies/grants/lite/audit/overlay projection, evaluateTool', async () => {
    const CANARY = 'canary-mcp-env-secret-7d1f3a'
    const peer = new PeerHarness({ label: 'w5d-mcp' })
    kernel = peer
    try {
      await peer.boot()
      await peer.authenticate()

      // ── putServer: plaintext env → ctx.credentials.set(ref, value) over the vault pipe; marker stored ──
      const server = await rpcOk(peer, 'mcpPolicy', 'putServer', { server: { name: 'Stub Server', command: peer.dshHome, args: ['--mcp'], env: { TOKEN: CANARY, EMPTY: '' }, enabled: true } })
      assert.match(server.id, /^mcp-[0-9a-f]{8}$/)
      assert.equal(server.serverName, 'Stub-Server')
      const ref = `MYCHAT_MCP_${server.id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_TOKEN`
      assert.equal(server.env.TOKEN, `@@secret:${ref}`)
      assert.equal(server.env.EMPTY, '')
      assert.ok(!JSON.stringify(server).includes(CANARY), 'plaintext secret never returned or stored')
      assert.equal(peer.vaultStore.get(ref), CANARY, 'secret stored in the vault through the host pipe')
      assert.ok(peer.vaultCalls.some(c => c.method === 'vault.set' && c.params.ref === ref && c.params.value === CANARY))
      assert.deepEqual(peer.peerErrors, [])
      // kernel.configChanged {reason:'mcp'} emitted as a mychat-event line (Rust recompiles overlay + restarts)
      const events = peer.stdoutLines.filter(line => line.startsWith('mychat-event ')).map(line => JSON.parse(line.slice('mychat-event '.length)))
      assert.ok(events.some(e => e.name === 'kernel.configChanged' && e.payload?.reason === 'mcp'), `expected kernel.configChanged{mcp}, got ${JSON.stringify(events)}`)

      // overlay input projection: enabled servers in mcp-manager.config.servers shape, marker → template
      const overlay = await rpcOk(peer, 'mcpPolicy', 'overlayServers', {})
      assert.deepEqual(overlay, { 'Stub-Server': { transport: 'stdio', command: peer.dshHome, args: ['--mcp'], env: { TOKEN: `\${credential:${ref}}`, EMPTY: '' } } })

      // on-disk domain file carries the marker, never the plaintext
      const mcpDocPath = path.join(peer.dshHome, 'data', 'mychat_mcp.json')
      const mcpText = readFileSync(mcpDocPath, 'utf8')
      assert.ok(mcpText.includes(`@@secret:${ref}`))
      assert.ok(!mcpText.includes(CANARY), 'plaintext secret must not reach the domain file')
      assert.deepEqual(JSON.parse(mcpText).unit, { name: 'mychat_mcp', version: 1 })
      // the secret never appears on stdout/stderr either
      assert.ok(!peer.stdoutLines.join('\n').includes(CANARY), 'secret must not leak to stdout')
      assert.ok(!peer.stderr.includes(CANARY), 'secret must not leak to stderr')

      // ── policies / evaluateTool (three states) ──────────────────────────────────────────────
      const toolName = 'mcp__Stub-Server__echo'
      let ev = await rpcOk(peer, 'mcpPolicy', 'evaluateTool', { toolName })
      assert.deepEqual([ev.isMcp, ev.serverId, ev.tool, ev.decision], [true, server.id, 'echo', 'ask'])
      await rpcOk(peer, 'mcpPolicy', 'setPolicy', { serverId: server.id, tool: 'echo', action: 'allow' })
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'evaluateTool', { toolName })).decision, 'allow')
      await rpcOk(peer, 'mcpPolicy', 'setPolicy', { serverId: server.id, tool: 'echo', action: 'deny' })
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'evaluateTool', { toolName })).decision, 'deny')
      await rpcOk(peer, 'mcpPolicy', 'setPolicy', { serverId: server.id, tool: 'echo', action: 'clear' })
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'evaluateTool', { toolName })).decision, 'ask')
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'listPolicies', {})).length, 0)
      const badAction = await peer.rpc('mcpPolicy', 'setPolicy', { serverId: server.id, tool: 'echo', action: 'alow' })
      assert.equal(badAction.ok, false)
      assert.equal(badAction.error.code, 'mcp/invalid-argument')

      // ── grants: temporary / permanent / one-time / revoke ───────────────────────────────────
      const grant = await rpcOk(peer, 'mcpPolicy', 'grantTool', { serverId: server.id, tool: 'echo', grantMinutes: 30 })
      assert.ok(grant.expiresAt > Math.floor(Date.now() / 1000) + 29 * 60)
      ev = await rpcOk(peer, 'mcpPolicy', 'evaluateTool', { toolName })
      assert.deepEqual([ev.decision, ev.viaGrant], ['allow', true])
      const permanent = await rpcOk(peer, 'mcpPolicy', 'grantTool', { serverId: server.id, tool: '*', grantMinutes: 0 })
      assert.equal(permanent.expiresAt, 0)
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'listGrants', {})).length, 2)
      assert.deepEqual(await rpcOk(peer, 'mcpPolicy', 'revokeTool', { serverId: server.id, tool: 'echo' }), { revoked: true })
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'evaluateTool', { toolName })).decision, 'allow', 'permanent * grant still allows')
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'revokeTool', { serverId: server.id, tool: '*' })).revoked, true)
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'evaluateTool', { toolName })).decision, 'ask')
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'grantOnce', { serverId: server.id, tool: 'echo' })).oneTime, true)
      assert.equal((await rpcOk(peer, 'mcpPolicy', 'evaluateTool', { toolName })).viaGrant, true)

      // ── lite whitelist ──────────────────────────────────────────────────────────────────────
      let lite = await rpcOk(peer, 'mcpPolicy', 'setLiteTool', { serverId: server.id, tool: 'echo', allowed: true })
      assert.deepEqual(lite.allows, [{ serverId: server.id, tool: 'echo' }])
      lite = await rpcOk(peer, 'mcpPolicy', 'setLiteTool', { serverId: server.id, tool: '*', allowed: true })
      lite = await rpcOk(peer, 'mcpPolicy', 'setLiteTool', { serverId: server.id, tool: 'echo', allowed: false })
      assert.deepEqual(lite.excludes, [{ serverId: server.id, tool: 'echo' }], 'exclude tombstone under wildcard')
      lite = await rpcOk(peer, 'mcpPolicy', 'setLiteTool', { serverId: server.id, tool: '*', allowed: false })
      assert.deepEqual(lite.excludes, [])
      assert.deepEqual(lite.allows, [])

      // ── manager passthrough with no servers configured in the bundle ───────────────────────
      const managers = await rpcOk(peer, 'mcpPolicy', 'managerList', {})
      assert.equal(managers.available, true, 'dsh-mcp-manager is mounted in the bundle')
      assert.deepEqual(managers.servers, [])

      // ── enable/disable + delete cascades + conflict errors ──────────────────────────────────
      const off = await rpcOk(peer, 'mcpPolicy', 'setServerEnabled', { id: server.id, enabled: false })
      assert.equal(off.enabled, false)
      assert.deepEqual(await rpcOk(peer, 'mcpPolicy', 'overlayServers', {}), {})
      const conflict = await peer.rpc('mcpPolicy', 'putServer', { server: { name: 'Other', serverName: 'Stub-Server', command: 'node' } })
      assert.equal(conflict.error.code, 'mcp/conflict')
      const blocked = await peer.rpc('mcpPolicy', 'putServer', { server: { name: 'Bad', command: 'node', env: { PATH: 'x' } } })
      assert.equal(blocked.error.code, 'mcp/invalid-argument')
      await rpcOk(peer, 'mcpPolicy', 'setPolicy', { serverId: server.id, tool: 'echo', action: 'allow' })
      assert.deepEqual(await rpcOk(peer, 'mcpPolicy', 'deleteServer', { id: server.id }), { deleted: true })
      assert.deepEqual(await rpcOk(peer, 'mcpPolicy', 'listServers', {}), [])
      assert.deepEqual(await rpcOk(peer, 'mcpPolicy', 'listPolicies', {}), [])
      assert.deepEqual(await rpcOk(peer, 'mcpPolicy', 'listGrants', {}), [])
      assert.deepEqual(await rpcOk(peer, 'mcpPolicy', 'listLiteTools', {}), { allows: [], excludes: [] })

      const stop = await peer.stop()
      kernel = null
      assert.equal(stop.graceful, true)
      assert.equal(stop.code, 0)
    } finally {
      if (kernel !== null) {
        await kernel.stop().catch(() => {})
        kernel.cleanup()
        kernel = null
      }
    }
  })

  it('S8 spike: dsh-mcp-manager accepts home overlay `config.servers` injection and connects a local stdio stub MCP server', async () => {
    kernel = new KernelHarness({ label: 'w5d-s8', readyTimeoutMs: 30_000 })
    const fixtureDir = path.join(kernel.tempRoot, 's8')
    mkdirSync(fixtureDir, { recursive: true })
    const stubPath = path.join(fixtureDir, 'w5d-stub-mcp.mjs')
    const logPath = path.join(fixtureDir, 'stub-mcp.log')
    writeFileSync(stubPath, stubMcpSource(), 'utf8')

    // Hand-written home overlay in the exact shape the pre-boot overlay compiler (kernel-overlay, §3.1) emits:
    // `- id: mcp-manager` + `config: { servers: { <serverName>: { transport, command, args, env, expandTemplates } } }`.
    const quote = value => `'${String(value).replace(/'/g, "''")}'`
    const overlayYaml = [
      '# W5-D S8 test overlay (mimics @mychat/kernel-overlay output)',
      '- id: mcp-manager',
      '  config:',
      '    servers:',
      '      w5dstub:',
      '        transport: stdio',
      `        command: ${quote(KERNEL_NODE)}`,
      '        args:',
      `          - ${quote(stubPath)}`,
      `          - ${quote(logPath)}`,
      '        env: {}',
      '        expandTemplates: true',
      '',
    ].join('\n')
    writeFileSync(path.join(kernel.dshHome, 'cordis.patch.yml'), overlayYaml, 'utf8')

    try {
      await kernel.boot()
      await kernel.authenticate()

      // The manager reconciles configured servers after boot: poll the passthrough list() until connected.
      const connected = await waitUntil(async () => {
        const list = await rpcOk(kernel, 'mcpPolicy', 'managerList', {})
        const entry = (list.servers ?? []).find(s => s.name === 'w5dstub')
        return entry && entry.status?.state === 'connected' ? entry : null
      }, 25_000)
      assert.ok(connected, `overlay-injected MCP server did not reach state=connected; managerList=${JSON.stringify(await kernel.rpc('mcpPolicy', 'managerList', {}))}; stderr tail=${kernel.stderr.slice(-600)}`)
      assert.equal(connected.configured, true, 'server came from overlay config.servers')
      assert.equal(connected.status.toolCount, 1, 'stub tools/list (one tool: echo) was registered into the DSH tool registry')

      // the stub proves the legacy MCP handshake ran (initialize → notifications/initialized → tools/list)
      const stubLog = readFileSync(logPath, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line))
      const methods = stubLog.map(entry => entry.method)
      assert.ok(methods.includes('initialize'), `stub should receive initialize: ${JSON.stringify(methods)}`)
      assert.ok(methods.includes('tools/list'), `stub should receive tools/list: ${JSON.stringify(methods)}`)
      assert.ok(stubLog.some(entry => entry.method === 'tools/list' && entry.id !== null))

      // native DSH mcpManager watch stream lists the same server (the passthrough is not inventing state)
      const ws = await kernel.ws()
      try {
        ws.sendJson({ type: 'open', streamId: 'mcp-watch', endpoint: 'mcpManager/watch', payload: { args: {} } })
        let listed = null
        for (let i = 0; i < 40 && listed === null; i += 1) {
          const frame = await ws.next(5000)
          if (frame.type === 'item' && frame.streamId === 'mcp-watch' && Array.isArray(frame.value)) {
            const entry = frame.value.find(s => s.name === 'w5dstub')
            if (entry) listed = entry
          }
        }
        assert.ok(listed, 'mcpManager/watch stream (native Remote) lists w5dstub')
        assert.equal(listed.configured, true)
      } finally {
        ws.close()
      }

      // probe-from-client passthrough lists the stub's tool
      const probe = await rpcOk(kernel, 'mcpPolicy', 'managerProbe', { name: 'w5dstub' })
      assert.equal(probe.available, true, JSON.stringify(probe))
      assert.ok(probe.result !== undefined || probe.error !== undefined)
      const probeText = JSON.stringify(probe)
      assert.ok(probeText.includes('echo'), `probe result should mention the stub tool: ${probeText.slice(0, 400)}`)

      // restart passthrough: server reconnects to state=connected again
      const restarted = await rpcOk(kernel, 'mcpPolicy', 'managerRestart', { name: 'w5dstub' })
      assert.equal(restarted.ok, true, JSON.stringify(restarted))
      const reconnected = await waitUntil(async () => {
        const list = await rpcOk(kernel, 'mcpPolicy', 'managerList', {})
        const entry = (list.servers ?? []).find(s => s.name === 'w5dstub')
        return entry && entry.status?.state === 'connected' ? entry : null
      }, 25_000)
      assert.ok(reconnected, 'server reconnects after managerRestart')

      // no credentials file was written anywhere under the throw-away DSH_HOME
      assert.equal(existsSync(path.join(kernel.dshHome, '.credentials.yaml')), false)

      const stop = await kernel.stop()
      kernel = null
      assert.equal(stop.graceful, true)
      assert.equal(stop.code, 0)
    } finally {
      if (kernel !== null) {
        await kernel.stop().catch(() => {})
        kernel.cleanup()
        kernel = null
      }
    }
  })
})

void kernelDir
