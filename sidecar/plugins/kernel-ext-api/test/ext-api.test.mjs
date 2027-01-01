// @mychat/kernel-ext-api unit tests (FC-09 / 03 §6.3): pure core (tokens, scopes, config, origins,
// rate limiter, idempotency, run buffer, route table, OpenAPI, session projection) + the real HTTP
// server over 127.0.0.1:0 with an in-memory store and a fake backend (no DSH, no network beyond loopback).
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const core = await import(pathToFileURL(path.join(PKG, 'lib', 'core.js')).href)
const serverMod = await import(pathToFileURL(path.join(PKG, 'lib', 'server.js')).href)
const { createExtApiServer, ExtApiServer } = serverMod
const {
  CodedError, DEFAULT_RATE_LIMIT_PER_MIN, EventBus, IdempotencyStore, MAX_BODY_BYTES, MemoryExtStore, ROUTES, RateLimiter, RunRegistry,
  SCOPES, corsDecision, defaultConfig, errorEnvelope, escapeKey, generateToken, hashToken, isLoopbackAddress, openapiDocument, parseBearer, projectMessages,
  publicToken, runSignalsFromEvents, lastAssistantText, matchRoute, allowedMethods, normalizeConfig, normalizeScopes,
} = core

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function request(port, { method = 'GET', path: urlPath = '/', headers = {}, body, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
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
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout ${method} ${urlPath}`)))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function openSse(port, { method = 'GET', path: urlPath, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { Accept: 'text/event-stream', ...headers, ...(payload ? { 'Content-Length': payload.length, 'Content-Type': 'application/json' } : {}) }, agent: false }, (res) => {
      const state = { status: res.statusCode, headers: res.headers, text: '', ended: false }
      res.setEncoding('utf8')
      res.on('data', chunk => { state.text += chunk })
      res.on('end', () => { state.ended = true })
      res.on('close', () => { state.ended = true })
      resolve({ state, res, req })
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function parseSse(text) {
  const frames = []
  for (const block of text.split(/\n\n/)) {
    const lines = block.split('\n')
    let id, event = 'message'
    const dataLines = []
    for (const line of lines) {
      if (line.startsWith(':') || line.trim() === '') continue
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

async function waitFor(predicate, timeoutMs = 5000, label = 'condition') {
  const start = Date.now()
  for (;;) {
    if (predicate()) return
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor(${label}) timed out after ${timeoutMs} ms`)
    await sleep(15)
  }
}

function connectPort(port) {
  return new Promise((resolve) => {
    const socket = http.request({ host: '127.0.0.1', port, path: '/ext/v1/health', agent: false, timeout: 800 }, () => resolve(true))
    socket.on('error', () => resolve(false))
    socket.on('timeout', () => { socket.destroy(); resolve(false) })
    socket.end()
  })
}

/** Minimal RFC 6455 client for the /events WebSocket endpoint. */
function wsClient(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64')
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13', ...headers } })
    req.on('upgrade', (res, socket, head) => {
      const client = { res, socket, buffer: Buffer.alloc(0), messages: [], waiters: [], closed: false, closeCode: undefined, rawWrite: (frame) => socket.write(frame) }
      const deliver = (payload) => {
        let parsed
        try { parsed = JSON.parse(payload.toString('utf8')) } catch { parsed = { raw: payload.toString('utf8') } }
        const waiter = client.waiters.shift()
        if (waiter) waiter(parsed)
        else client.messages.push(parsed)
      }
      const onData = (chunk) => {
        client.buffer = Buffer.concat([client.buffer, chunk])
        for (;;) {
          if (client.buffer.length < 2) return
          const opcode = client.buffer[0] & 0x0f
          let len = client.buffer[1] & 0x7f
          let off = 2
          if (len === 126) { if (client.buffer.length < 4) return; len = client.buffer.readUInt16BE(2); off = 4 }
          else if (len === 127) { if (client.buffer.length < 10) return; len = Number(client.buffer.readBigUInt64BE(2)); off = 10 }
          if (client.buffer.length < off + len) return
          const payload = client.buffer.subarray(off, off + len)
          client.buffer = client.buffer.subarray(off + len)
          if (opcode === 0x1) deliver(payload)
          else if (opcode === 0x8) { client.closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1000; client.closed = true }
        }
      }
      socket.on('data', onData)
      socket.on('close', () => { client.closed = true })
      if (head && head.length > 0) onData(head)
      client.sendText = (text) => {
        const payload = Buffer.from(text, 'utf8')
        const mask = randomBytes(4)
        const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]))
        let header
        if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length])
        else { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(payload.length, 2) }
        socket.write(Buffer.concat([header, mask, masked]))
      }
      client.next = (timeoutMs = 3000) => {
        if (client.messages.length > 0) return Promise.resolve(client.messages.shift())
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('ws message timeout')), timeoutMs)
          client.waiters.push((msg) => { clearTimeout(timer); resolve(msg) })
        })
      }
      client.close = () => socket.destroy()
      resolve(client)
    })
    req.on('response', (res) => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ refused: true, status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', (error) => resolve({ refused: true, error: error.message }))
    req.end()
  })
}

function makeBackend() {
  const nowIso = () => new Date().toISOString()
  const conversations = new Map()
  const messages = new Map()
  const notes = new Map()
  const tasks = new Map()
  const workflows = new Map([['wf-1', { id: 'wf-1', name: 'Daily digest', enabled: true }]])
  const calls = { createConversation: 0, startRun: 0, cancelRun: 0, listConversations: 0, notesCreate: 0 }
  let seq = 0
  const backend = {
    calls,
    conversations,
    messages,
    notes,
    tasks,
    runMode: 'ok',
    runDelayMs: 20,
    missing: new Set(),
    async listModels() {
      return {
        default: { provider: 'stub-route', model: 'stub-model-a' },
        providers: [
          { id: 'stub-route', name: 'Stub Route', models: [{ id: 'stub-model-a', name: 'Stub Model A', contextWindow: 128000 }, { id: 'stub-model-b' }] },
          { id: 'empty-route', models: [] },
        ],
      }
    },
    async listConversations({ limit, cursor }) {
      calls.listConversations += 1
      const all = [...conversations.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      const offset = cursor === null ? 0 : Number(Buffer.from(cursor, 'base64url').toString('utf8').slice(4))
      const items = all.slice(offset, offset + limit)
      return { items, nextCursor: offset + limit < all.length ? Buffer.from(`off:${offset + limit}`).toString('base64url') : null }
    },
    async createConversation(input) {
      calls.createConversation += 1
      if (backend.createError) throw backend.createError
      const id = `conv-${++seq}`
      const iso = nowIso()
      const conversation = { id, title: input.title ?? '', preset: input.preset ?? 'mychat-work', cwd: input.cwd ?? '/stub/workspace', createdAt: iso, updatedAt: iso, running: false, ...(input.metadata ? { metadata: input.metadata } : {}), ...(input.model ? { model: input.model } : {}) }
      conversations.set(id, conversation)
      messages.set(id, [])
      return conversation
    },
    async getConversation(id) {
      const conversation = conversations.get(id)
      if (conversation === undefined) return null
      return { conversation, messages: messages.get(id) ?? [] }
    },
    async startRun({ conversationId, runId, text, requestId, hooks }) {
      calls.startRun += 1
      if (!conversations.has(conversationId)) throw Object.assign(new Error('conversation not found'), { code: 'conversation_not_found' })
      if (backend.startError) throw backend.startError
      const list = messages.get(conversationId)
      list.push({ id: 'um_1', role: 'user', text, seq: list.length, time: Date.now(), type: 'user/message' })
      const delay = backend.runDelayMs
      setTimeout(() => {
        if (hooks.signal.aborted) return
        if (backend.runMode === 'slow') {
          let n = 0
          const timer = setInterval(() => {
            if (hooks.signal.aborted) { clearInterval(timer); return }
            n += 1
            hooks.emit('delta', { text: `p${n}`, messageId: 'am_1', seq: 10 + n })
            if (n >= 3) { clearInterval(timer); hooks.finish('completed', {}) }
          }, delay)
          return
        }
        hooks.emit('delta', { text: 'Hel', messageId: 'am_1', seq: 10 })
        hooks.emit('tool', { phase: 'call', callId: 'call-1', name: 'notes_list', arguments: { q: 'x' }, seq: 11 })
        hooks.emit('delta', { text: 'lo from stub', messageId: 'am_1', seq: 12 })
        if (backend.runMode === 'fail') {
          hooks.emit('error', { error: { code: 'stub_failure', message: 'stub model failed' } })
          hooks.finish('failed', { error: { code: 'stub_failure', message: 'stub model failed' } })
        } else if (backend.runMode === 'hang') {
          /* never finishes: wait timeout / cancel tests */
        } else {
          list.push({ id: 'am_1', role: 'assistant', text: 'Hello from stub', seq: 12, time: Date.now(), type: 'assistant/message' })
          hooks.finish('completed', {})
        }
      }, delay)
      return { messageId: 'um_1' }
    },
    async cancelRun(conversationId) {
      calls.cancelRun += 1
      return { cancelled: conversations.has(conversationId) }
    },
    async diagnosticsStatus() {
      return { status: 'ok', version: '0.6.0', panelErrorCount: 2 }
    },
  }
  const resource = (map, prefix) => ({
    async list(query) {
      const rows = [...map.values()].filter(row => (query.q === undefined ? true : JSON.stringify(row).includes(String(query.q))))
      return { items: rows, total: rows.length }
    },
    async get(id) { return map.get(id) ?? null },
    async create(body) {
      if (prefix === 'n') calls.notesCreate += 1
      const record = { id: `${prefix}-${++seq}`, ...body, createdAt: nowIso() }
      map.set(record.id, record)
      return record
    },
    async update(id, patch) {
      const cur = map.get(id)
      if (cur === undefined) return null
      const next = { ...cur, ...patch, id }
      map.set(id, next)
      return next
    },
    async remove(id) { return map.delete(id) },
  })
  backend.notes = resource(notes, 'n')
  backend.tasks = { ...resource(tasks, 't'), async complete(id, body) { const cur = tasks.get(id); if (cur === undefined) return null; const next = { ...cur, completed: true, ...body, id }; tasks.set(id, next); return next } }
  backend.workflows = {
    async list() { return { workflows: [...workflows.values()], total: workflows.size } },
    async run(id, body) { if (!workflows.has(id)) return null; return { id: 'run-1', workflowId: id, status: 'succeeded', trigger: { kind: 'api', payload: body.payload ?? null }, steps: [] } },
  }
  return backend
}

async function boot(options = {}) {
  const store = options.store ?? new MemoryExtStore()
  const backend = options.backend ?? makeBackend()
  const dshVersion = '0.4.0-rc.2'
  let now = options.startNow ?? 1_800_000_000_000
  const clock = options.clock ?? (() => now)
  const srv = createExtApiServer({ backend, store, clock, dshVersion, ...(options.maxBodyBytes ? { maxBodyBytes: options.maxBodyBytes } : {}), onError: () => {} })
  await srv.init()
  return { srv, store, backend, setNow: (v) => { now = v }, getNow: () => now }
}

// ── 1. pure core ─────────────────────────────────────────────────────────────────────────────────

test('core: token format mcx_ + 43 base64url, only sha256 stored, public record never exposes the secret', () => {
  const generated = generateToken()
  assert.match(generated.token, /^mcx_[A-Za-z0-9_-]{43}$/)
  assert.equal(generated.token.length, 4 + 43)
  assert.equal(generated.hash, createHash('sha256').update(generated.token, 'utf8').digest('hex'))
  assert.equal(generated.hash.length, 64)
  assert.equal(generated.prefix.length, 6)
  assert.ok(generated.token.startsWith('mcx_' + generated.prefix))
  assert.equal(generateToken().token === generated.token, false, 'tokens must be random')
  const record = { id: 'tok_1', label: 'l', scopes: ['read'], hash: generated.hash, prefix: generated.prefix, createdAt: '2027-01-01T00:00:00.000Z', lastUsedAt: null, requestCount: 0, revokedAt: null }
  const pub = publicToken(record)
  assert.equal(JSON.stringify(pub).includes(generated.token), false)
  assert.equal('hash' in pub, false)
  assert.equal(pub.prefix, 'mcx_' + generated.prefix + '…')
  assert.equal(pub.revoked, false)
  assert.deepEqual(parseBearer('Bearer ' + generated.token), generated.token)
  assert.deepEqual(parseBearer('bearer   ' + generated.token + '  '), generated.token)
  assert.equal(parseBearer('Basic abc'), null)
  assert.equal(parseBearer(undefined), null)
  assert.equal(hashToken(generated.token), generated.hash)
})

test('core: scopes vocabulary read|write|chat|admin (canonical, deduped, non-empty) and config/origin validation', () => {
  assert.deepEqual(normalizeScopes(['chat', 'read', 'chat']), ['read', 'chat'])
  assert.deepEqual(normalizeScopes('write, admin'), ['write', 'admin'])
  assert.deepEqual([...SCOPES], ['read', 'write', 'chat', 'admin'])
  for (const bad of [[], 'nope', ['read', 'root'], [1], null, undefined]) {
    assert.throws(() => normalizeScopes(bad), (error) => error instanceof CodedError && error.code === 'invalid_argument')
  }
  assert.deepEqual(defaultConfig(), { enabled: false, port: null, allowOrigins: [], rateLimitPerMin: DEFAULT_RATE_LIMIT_PER_MIN })
  const merged = normalizeConfig({ enabled: true, allowOrigins: ['HTTP://Localhost:1420', 'http://localhost:1420'], rateLimitPerMin: 120 }, { enabled: false, port: 5000 })
  assert.deepEqual(merged, { enabled: true, port: 5000, allowOrigins: ['http://localhost:1420'], rateLimitPerMin: 120 })
  assert.equal(normalizeConfig(undefined, { enabled: true, port: 4321 }).port, 4321, 'base port is kept when not patched')
  assert.equal(normalizeConfig({ port: 1 }, { port: 4321 }).port, 4321, 'port is server-owned: a patch never changes it')
  assert.throws(() => normalizeConfig({ enabled: 'yes' }), (e) => e.code === 'invalid_argument')
  assert.throws(() => normalizeConfig({ rateLimitPerMin: 0 }), (e) => e.code === 'invalid_argument')
  assert.throws(() => normalizeConfig({ rateLimitPerMin: 6001 }), (e) => e.code === 'invalid_argument')
  assert.throws(() => normalizeConfig({ allowOrigins: ['javascript:alert(1)'] }), (e) => e.code === 'invalid_argument')
  assert.throws(() => normalizeConfig({ allowOrigins: ['http://a.example/path'] }), (e) => e.code === 'invalid_argument')
  assert.throws(() => normalizeConfig({ allowOrigins: 'http://a.example' }), (e) => e.code === 'invalid_argument')
  assert.throws(() => normalizeConfig({ bogus: 1 }), (e) => e.code === 'invalid_argument')
  const cfg = { ...defaultConfig(), allowOrigins: ['http://tauri.localhost'] }
  assert.deepEqual(corsDecision(undefined, cfg, null), { allowed: true, cors: false })
  assert.equal(corsDecision('http://evil.example', cfg, ['admin']).allowed, false)
  assert.equal(corsDecision('http://tauri.localhost', cfg, ['read']).allowed, false, 'allowOrigins alone is not enough: token must be admin')
  assert.deepEqual(corsDecision('http://tauri.localhost', cfg, ['read', 'admin']), { allowed: true, cors: true })
})

test('core: loopback detection, route table matching, escapeKey and error envelope', () => {
  for (const ok of ['127.0.0.1', '127.0.0.2', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) assert.equal(isLoopbackAddress(ok), true, ok)
  for (const bad of ['10.0.0.1', '192.168.1.2', '::', '0.0.0.0', '127.0.0.1.5', '', undefined, null, '::ffff:10.0.0.1']) assert.equal(isLoopbackAddress(bad), false, String(bad))
  assert.equal(MAX_BODY_BYTES, 10 * 1024 * 1024)
  assert.deepEqual(matchRoute('GET', '/ext/v1/health'), { route: { method: 'GET', pattern: '/ext/v1/health', scope: 'none', op: 'health' }, params: {} })
  const msg = matchRoute('POST', '/ext/v1/conversations/conv-1/messages')
  assert.equal(msg.route.op, 'postMessage')
  assert.equal(msg.params.id, 'conv-1')
  assert.equal(matchRoute('POST', '/ext/v1/conversations/conv%2F1/messages'), null, 'percent-encoded slashes are not accepted in path params')
  assert.equal(matchRoute('GET', '/ext/v1/health/').route.op, 'health', 'trailing slash is tolerated')
  assert.equal(matchRoute('GET', '/ext/v1/nope'), null)
  assert.equal(matchRoute('PUT', '/ext/v1/health'), null)
  assert.deepEqual(allowedMethods('/ext/v1/notes/n-1').sort(), ['DELETE', 'GET', 'PATCH', 'PUT'])
  assert.equal(allowedMethods('/ext/v1/nope').length, 0)
  assert.equal(escapeKey('tok_abc-1'), 'tok_005Fabc-1')
  assert.equal(escapeKey('a_b#c'), 'a_005Fb_0023c')
  const env = errorEnvelope('unauthorized', 'bad token', 'req_1', { hint: 'x' })
  assert.deepEqual(env, { error: { code: 'unauthorized', message: 'bad token', requestId: 'req_1', details: { hint: 'x' } } })
  // every frozen endpoint (FC-09 / 03 §6.3 table) is present in the route table
  const ops = new Set(ROUTES.map(r => r.op))
  for (const op of ['health', 'models', 'listConversations', 'createConversation', 'getConversation', 'postMessage', 'runEvents', 'cancelConversation', 'listNotes', 'createNote', 'getNote', 'updateNote', 'deleteNote', 'listTasks', 'createTask', 'getTask', 'updateTask', 'completeTask', 'deleteTask', 'listWorkflows', 'runWorkflow', 'events', 'openapi', 'adminStatus', 'adminListTokens', 'adminCreateToken', 'adminRevokeToken']) {
    assert.ok(ops.has(op), `missing route op ${op}`)
  }
})

test('core: rate limiter sliding window, idempotency store TTL, run registry replay + event bus', async () => {
  const limiter = new RateLimiter(3, 60_000)
  const t0 = 1_000_000
  assert.equal(limiter.check('a', t0).allowed, true)
  assert.equal(limiter.check('a', t0 + 1).remaining, 1)
  assert.equal(limiter.check('a', t0 + 2).allowed, true)
  const denied = limiter.check('a', t0 + 3)
  assert.equal(denied.allowed, false)
  assert.equal(denied.remaining, 0)
  assert.equal(denied.retryAfterSec, 60)
  assert.equal(limiter.check('b', t0 + 3).allowed, true, 'limits are per token')
  assert.equal(limiter.check('a', t0 + 60_001).allowed, true, 'window slides')
  limiter.setLimit(1)
  assert.equal(limiter.check('c', t0).allowed, true)
  assert.equal(limiter.check('c', t0 + 1).allowed, false)

  const idem = new IdempotencyStore(1000)
  assert.equal(idem.get('k', 0), undefined)
  idem.set('k', 200, { ok: 1 }, 0)
  assert.deepEqual(idem.get('k', 999), { status: 200, body: { ok: 1 }, createdAt: 0 })
  assert.equal(idem.get('k', 1000), undefined, 'entries expire after the TTL')
  idem.set('x', 200, {}, 5000)
  idem.set('y', 200, {}, 5001)
  idem.prune(6000)
  assert.equal(idem.size, 1)

  const runs = new RunRegistry(1000)
  const run = runs.create({ conversationId: 'c1', now: 100 })
  assert.equal(run.status, 'running')
  const seen = []
  const sub = runs.subscribe(run.id, ev => seen.push(ev.event))
  runs.publish(run.id, 'delta', { text: 'a' }, 101)
  runs.publish(run.id, 'delta', { text: 'b' }, 102)
  runs.publish(run.id, 'tool', { phase: 'call', name: 't' }, 103)
  assert.equal(runs.finish(run.id, 'completed', {}, 104).event, 'done')
  assert.equal(run.text, 'ab')
  assert.deepEqual(seen, ['delta', 'delta', 'tool', 'done'])
  assert.equal(runs.publish(run.id, 'delta', { text: 'late' }, 105), undefined, 'no events after done')
  const late = runs.subscribe(run.id, () => {})
  assert.deepEqual(late.replay.map(ev => ev.event), ['delta', 'delta', 'tool', 'done'])
  assert.equal(late.replay[0].data.runId, run.id)
  late.unsubscribe()
  assert.ok(runs.get(run.id, 104 + 999))
  assert.equal(runs.get(run.id, 104 + 1000), undefined, 'buffer expires 10 minutes after finish')
  assert.equal(runs.finish('missing', 'failed', {}, 1), undefined)

  const bus = new EventBus()
  const got = []
  const unsub = bus.subscribe(ev => got.push(ev))
  const ev = bus.publish('task.completed', { taskId: 't1' }, 500)
  assert.deepEqual(ev, { name: 'task.completed', payload: { taskId: 't1' }, ts: 500, seq: 1 })
  bus.publish('weird', 'scalar', 501)
  assert.deepEqual(got[1].payload, { value: 'scalar' })
  unsub()
  bus.publish('task.created', {}, 502)
  assert.equal(got.length, 2)
})

test('core: session-log projection & run signals (assistant/message → delta, tool/call + tool/result → tool)', () => {
  const records = [
    { event: { seq: 0, type: 'user/message', time: 1, data: { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }] } } },
    { event: { seq: 1, type: 'turn/start', time: 2, data: {} } },
    { event: { seq: 2, type: 'assistant/message', time: 3, data: { turn: 0, step: 0, stream: [], message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }] } } } },
    { event: { seq: 3, type: 'tool/call', time: 4, data: { callId: 'c1', name: 'notes_list', arguments: { q: 'x' } } } },
    { event: { seq: 4, type: 'tool/result', time: 5, data: { message: { id: 'tr1', role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'result text' }] } } } },
    { event: { seq: 5, type: 'assistant/message', time: 6, data: { turn: 0, step: 1, stream: [], message: { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'done' }] } } } },
    { event: { seq: 6, type: 'turn/end', time: 7, data: {} } },
  ]
  const messages = projectMessages(records)
  assert.deepEqual(messages.map(m => [m.role, m.text, m.id]), [['user', 'hi', 'u1'], ['assistant', 'Hello world', 'a1'], ['tool', 'result text', 'tr1'], ['assistant', 'done', 'a2']])
  assert.equal(messages[2].toolCallId, 'c1')
  const { signals, lastSeq, sawTurnEnd } = runSignalsFromEvents(records, 1)
  assert.equal(lastSeq, 6)
  assert.equal(sawTurnEnd, true)
  assert.deepEqual(signals.map(s => s.event), ['delta', 'tool', 'tool', 'delta'])
  assert.deepEqual(signals[0].data, { text: 'Hello world', messageId: 'a1', seq: 2, turn: 0, step: 0 })
  assert.equal(signals[1].data.phase, 'call')
  assert.equal(signals[1].data.name, 'notes_list')
  assert.deepEqual(signals[1].data.arguments, { q: 'x' })
  assert.equal(signals[2].data.phase, 'result')
  assert.equal(signals[2].data.text, 'result text')
  assert.equal(runSignalsFromEvents(records, 6).signals.length, 0, 'events at or before afterSeq are skipped')
  assert.deepEqual(lastAssistantText(records, 2), { text: 'done', messageId: 'a2', lastSeq: 6 }, 'only events after afterSeq are collected; keeps the latest message id')
  assert.deepEqual(lastAssistantText(records, 1), { text: 'Hello worlddone', messageId: 'a2', lastSeq: 6 })
  assert.equal(projectMessages('nope').length, 0)
})

test('core: OpenAPI 3.1 document parses and covers every frozen /ext/v1 endpoint + security scheme', () => {
  const doc = openapiDocument({ version: '0.6.0', dshVersion: '0.4.0-rc.2' })
  const round = JSON.parse(JSON.stringify(doc))
  assert.equal(round.openapi, '3.1.0')
  assert.equal(round.info.version, '0.6.0')
  assert.equal(round.components.securitySchemes.bearerAuth.scheme, 'bearer')
  for (const p of ['/health', '/models', '/conversations', '/conversations/{id}', '/conversations/{id}/messages', '/conversations/{id}/cancel', '/runs/{runId}/events', '/notes', '/notes/{id}', '/tasks', '/tasks/{id}', '/tasks/{id}/complete', '/workflows', '/workflows/{id}/run', '/events', '/openapi.json', '/admin/status', '/admin/tokens', '/admin/tokens/{id}']) {
    assert.ok(round.paths[p], `openapi missing path ${p}`)
  }
  assert.equal(round.paths['/conversations/{id}/messages'].post['x-required-scope'], 'chat')
  assert.equal(round.paths['/tasks/{id}/complete'].post['x-required-scope'], 'write')
  assert.equal(round.paths['/admin/tokens'].post['x-required-scope'], 'admin')
  assert.equal(round.paths['/health'].get['x-required-scope'], undefined)
  let operations = 0
  for (const item of Object.values(round.paths)) for (const op of Object.keys(item)) if (['get', 'post', 'patch', 'put', 'delete'].includes(op)) operations += 1
  assert.equal(operations, 27)
})

// ── 2. server lifecycle: default off, enable → listen on 127.0.0.1 random port, disable → closed ──

test('server: default disabled creates no listener; enabling listens on 127.0.0.1:<random>; disabling closes the port', async () => {
  const { srv, store, setNow } = await boot()
  try {
    const initial = srv.getState()
    assert.equal(initial.enabled, false)
    assert.equal(initial.listening, false)
    assert.equal(initial.port, null)
    assert.equal(initial.baseUrl, null)
    assert.equal(initial.tokenCount, 0)
    assert.equal(initial.version, '0.6.0')
    assert.equal(initial.dshVersion, '0.4.0-rc.2')
    assert.equal(store.writes.config, 0, 'init does not persist anything when disabled')

    const enabled = await srv.applyConfig({ enabled: true })
    assert.equal(enabled.enabled, true)
    assert.equal(enabled.listening, true)
    assert.equal(typeof enabled.port, 'number')
    assert.ok(enabled.port > 0 && enabled.port < 65536)
    assert.equal(enabled.baseUrl, `http://127.0.0.1:${enabled.port}`)
    assert.equal(store.config.port, enabled.port, 'OS-assigned port is persisted to mychat_ext.config.port')
    assert.equal(store.config.enabled, true)
    assert.equal(await connectPort(enabled.port), true)

    const created = await srv.createToken({ label: 'lifecycle', scopes: ['read'] })
    assert.equal(created.record.revoked, false)
    const health = await request(enabled.port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${created.token}` } })
    assert.equal(health.status, 200)
  } finally {
    await srv.close()
  }
})

test('server: enable/disable round-trip persists config.port, survives restart with the same store, and closed port refuses connections', async () => {
  const store = new MemoryExtStore()
  const first = await boot({ store })
  const state = await first.srv.applyConfig({ enabled: true, rateLimitPerMin: 90, allowOrigins: ['http://localhost:1420'] })
  assert.equal(state.listening, true)
  assert.equal(state.rateLimitPerMin, 90)
  assert.deepEqual(state.allowOrigins, ['http://localhost:1420'])
  const created = await first.srv.createToken({ label: 'restart', scopes: ['read', 'chat'] })
  const port = state.port
  const health1 = await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${created.token}` } })
  assert.equal(health1.status, 200)
  assert.equal(health1.json.status, 'ok')
  assert.equal(health1.json.version, '0.6.0')
  assert.equal(health1.json.dshVersion, '0.4.0-rc.2')
  assert.equal(health1.json.service, '@mychat/kernel-ext-api')
  assert.equal(typeof health1.json.uptimeMs, 'number')

  // persisted domain shape: config.port + token record with sha256 hash only
  assert.equal(store.config.port, port)
  const stored = [...store.tokens.values()][0]
  assert.equal(stored.hash, hashToken(created.token))
  assert.equal(JSON.stringify(stored).includes(created.token), false, 'plaintext token must never be persisted')
  assert.equal(stored.prefix, created.token.slice(4, 10))

  // disable → listener closed, port no longer accepts connections; persisted config.port cleared
  const stopped = await first.srv.applyConfig({ enabled: false })
  assert.equal(stopped.listening, false)
  assert.equal(stopped.port, null)
  assert.equal(store.config.port, null)
  await sleep(60)
  assert.equal(await connectPort(port), false, 'disabled server must not accept connections')
  await first.srv.close()

  // restart on the same store: token survives (hash only), listener starts because enabled was persisted? (it was disabled)
  const second = await boot({ store })
  try {
    assert.equal(second.srv.getState().listening, false)
    const again = await second.srv.applyConfig({ enabled: true })
    assert.equal(again.listening, true)
    const tokens = second.srv.listTokens()
    assert.equal(tokens.total, 1)
    assert.equal(tokens.tokens[0].label, 'restart')
    assert.equal(JSON.stringify(tokens).includes(created.token), false)
    const health2 = await request(again.port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${created.token}` } })
    assert.equal(health2.status, 200, 'token created before restart still authenticates')
    const reloaded = [...store.tokens.values()][0]
    assert.ok(reloaded.lastUsedAt !== null && reloaded.requestCount >= 1, 'lastUsedAt/requestCount are updated on use')
  } finally {
    await second.srv.close()
  }
})

// ── 3. auth, scopes, errors ──────────────────────────────────────────────────────────────────────

test('HTTP auth: missing/malformed/wrong/revoked tokens → 401 envelope with requestId; X-Request-Id echoed', async () => {
  const { srv, store } = await boot()
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const read = await srv.createToken({ label: 'r', scopes: ['read'] })
  try {
    const missing = await request(port, { path: '/ext/v1/health' })
    assert.equal(missing.status, 401)
    assert.match(missing.headers['www-authenticate'] ?? '', /^Bearer/)
    assert.equal(missing.json.error.code, 'unauthorized')
    assert.match(missing.json.error.requestId, /^req_[0-9a-f]{16}$/)
    assert.equal(missing.headers['x-request-id'], missing.json.error.requestId)
    assert.deepEqual(Object.keys(missing.error ?? missing.json), ['error'])
    assert.deepEqual(Object.keys(missing.json.error).sort(), ['code', 'message', 'requestId'])

    const malformed = await request(port, { path: '/ext/v1/health', headers: { Authorization: 'Bearer not-a-token' } })
    assert.equal(malformed.status, 401)
    const basic = await request(port, { path: '/ext/v1/health', headers: { Authorization: 'Basic dXNlcjpwYXNz' } })
    assert.equal(basic.status, 401)
    const wrong = await request(port, { path: '/ext/v1/health', headers: { Authorization: 'Bearer ' + generateToken().token } })
    assert.equal(wrong.status, 401)
    const wrongHash = await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${read.token.slice(0, -1)}${read.token.endsWith('A') ? 'B' : 'A'}` } })
    assert.equal(wrongHash.status, 401)

    const good = await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${read.token}`, 'X-Request-Id': 'client-req-42' } })
    assert.equal(good.status, 200)
    assert.equal(good.headers['x-request-id'], 'client-req-42', 'X-Request-Id is echoed')
    assert.match(good.headers['content-type'], /^application\/json; charset=utf-8/i)

    // revoke → immediately 401; revoking again is idempotent; unknown id → code token_not_found
    const revoked = await srv.revokeToken(read.record.id)
    assert.equal(revoked.revoked, true)
    const afterRevoke = await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${read.token}` } })
    assert.equal(afterRevoke.status, 401)
    assert.equal(afterRevoke.json.error.code, 'unauthorized')
    const again = await srv.revokeToken(read.record.id)
    assert.deepEqual(again, { revoked: true, id: read.record.id, alreadyRevoked: true })
    await assert.rejects(() => srv.revokeToken('tok_missing'), (e) => e.code === 'token_not_found')
    assert.equal(store.tokens.get(read.record.id).revokedAt !== null, true)

    // token hygiene: plaintext never appears in state/list output
    assert.equal(JSON.stringify(srv.getState()).includes(read.token), false)
    assert.equal(JSON.stringify(srv.listTokens()).includes(read.token), false)
  } finally {
    await srv.close()
  }
})

test('HTTP scopes: read/write/chat/admin are separated; wrong method 405 + Allow; unknown route 404', async () => {
  const { srv, backend } = await boot()
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const read = await srv.createToken({ label: 'read', scopes: ['read'] })
  const write = await srv.createToken({ label: 'write', scopes: ['write'] })
  const chat = await srv.createToken({ label: 'chat', scopes: ['chat'] })
  const admin = await srv.createToken({ label: 'admin', scopes: ['admin'] })
  const auth = t => ({ Authorization: `Bearer ${t.token}` })
  try {
    // read
    assert.equal((await request(port, { path: '/ext/v1/models', headers: auth(read) })).status, 200)
    const models = await request(port, { path: '/ext/v1/models', headers: auth(read) })
    assert.deepEqual(models.json.default, { provider: 'stub-route', model: 'stub-model-a' })
    assert.equal(models.json.providers.length, 2)
    assert.equal(models.json.providers[0].models[0].contextWindow, 128000)
    const deniedWrite = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: { ...auth(read), 'Content-Type': 'application/json' }, body: { title: 'x' } })
    assert.equal(deniedWrite.status, 403)
    assert.equal(deniedWrite.json.error.code, 'insufficient_scope')
    assert.match(deniedWrite.headers['www-authenticate'] ?? '', /insufficient_scope.*write/)
    assert.equal((await request(port, { method: 'POST', path: '/ext/v1/conversations/nope/messages', headers: auth(read), body: { text: 'x' } })).status, 403)
    assert.equal((await request(port, { path: '/ext/v1/admin/tokens', headers: auth(read) })).status, 403)
    // write
    const created = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: auth(write), body: { title: 'From write token', preset: 'mychat-work' } })
    assert.equal(created.status, 201)
    assert.match(created.json.conversationId, /^conv-/)
    assert.equal(backend.calls.createConversation, 1)
    assert.equal((await request(port, { path: '/ext/v1/conversations', headers: auth(write) })).status, 403, 'write does not imply read')
    // chat
    const deniedChat = await request(port, { method: 'POST', path: `/ext/v1/conversations/${created.json.conversationId}/messages`, headers: auth(write), body: { text: 'hi', wait: 'none' } })
    assert.equal(deniedChat.status, 403)
    const chatOk = await request(port, { method: 'POST', path: `/ext/v1/conversations/${created.json.conversationId}/messages`, headers: auth(chat), body: { text: 'hi', wait: 'none' } })
    assert.equal(chatOk.status, 200)
    assert.equal(chatOk.json.status, 'accepted')
    // admin
    assert.equal((await request(port, { path: '/ext/v1/conversations', headers: auth(admin) })).status, 403, 'admin does not imply read')
    const adminList = await request(port, { path: '/ext/v1/admin/tokens', headers: auth(admin) })
    assert.equal(adminList.status, 200)
    assert.equal(adminList.json.total, 4)
    assert.equal(JSON.stringify(adminList.json).includes(read.token), false)

    // 405 / 404
    const wrongMethod = await request(port, { method: 'DELETE', path: '/ext/v1/health', headers: auth(read) })
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.json.error.code, 'method_not_allowed')
    assert.match(wrongMethod.headers.allow ?? '', /GET/)
    const unknown = await request(port, { path: '/ext/v1/does-not-exist', headers: auth(read) })
    assert.equal(unknown.status, 404)
    assert.equal(unknown.json.error.code, 'not_found')
    const outside = await request(port, { path: '/api/session/list', headers: auth(read) })
    assert.equal(outside.status, 404)
  } finally {
    await srv.close()
  }
})

test('HTTP Origin: foreign Origin → 403; allowOrigins + admin token → CORS allowed; OPTIONS preflight 204', async () => {
  const { srv } = await boot()
  await srv.applyConfig({ enabled: true, allowOrigins: ['http://localhost:1420'] })
  const port = srv.getState().port
  const read = await srv.createToken({ scopes: ['read'] })
  const admin = await srv.createToken({ scopes: ['read', 'admin'] })
  try {
    const foreign = await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${admin.token}`, Origin: 'http://evil.example' } })
    assert.equal(foreign.status, 403)
    assert.equal(foreign.json.error.code, 'forbidden_origin')
    const listedButNotAdmin = await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${read.token}`, Origin: 'http://localhost:1420' } })
    assert.equal(listedButNotAdmin.status, 403)
    const listedAdmin = await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${admin.token}`, Origin: 'http://localhost:1420' } })
    assert.equal(listedAdmin.status, 200)
    assert.equal(listedAdmin.headers['access-control-allow-origin'], 'http://localhost:1420')
    assert.match(listedAdmin.headers.vary ?? '', /Origin/)
    const preflight = await request(port, { method: 'OPTIONS', path: '/ext/v1/health', headers: { Origin: 'http://localhost:1420' } })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers['access-control-allow-origin'], 'http://localhost:1420')
    assert.match(preflight.headers['access-control-allow-headers'] ?? '', /Authorization/)
    const badPreflight = await request(port, { method: 'OPTIONS', path: '/ext/v1/health', headers: { Origin: 'http://evil.example' } })
    assert.equal(badPreflight.status, 403)
  } finally {
    await srv.close()
  }
})

test('HTTP rate limit: 60/min default, per-token sliding window → 429 + Retry-After, resets after the window', async () => {
  const { srv, setNow, getNow } = await boot()
  await srv.applyConfig({ enabled: true, rateLimitPerMin: 3 })
  const port = srv.getState().port
  const a = await srv.createToken({ label: 'a', scopes: ['read'] })
  const b = await srv.createToken({ label: 'b', scopes: ['read'] })
  try {
    for (let i = 0; i < 3; i += 1) {
      const res = await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${a.token}` } })
      assert.equal(res.status, 200)
      assert.equal(res.headers['x-ratelimit-limit'], '3')
      assert.equal(res.headers['x-ratelimit-remaining'], String(2 - i))
    }
    const limited = await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${a.token}` } })
    assert.equal(limited.status, 429)
    assert.equal(limited.json.error.code, 'rate_limited')
    assert.ok(Number(limited.headers['retry-after']) >= 1)
    assert.equal((await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${b.token}` } })).status, 200, 'other tokens are not affected')
    const badToken = await request(port, { path: '/ext/v1/health', headers: { Authorization: 'Bearer mcx_' + 'x'.repeat(43) } })
    assert.equal(badToken.status, 401, 'failed auth does not consume the token limit')
    setNow(getNow() + 60_001)
    assert.equal((await request(port, { path: '/ext/v1/health', headers: { Authorization: `Bearer ${a.token}` } })).status, 200)
  } finally {
    await srv.close()
  }
})

test('HTTP body: 10 MB default cap, configurable limit → 413, malformed JSON → 400 invalid_json, non-object → 400', async () => {
  assert.equal(MAX_BODY_BYTES, 10 * 1024 * 1024)
  const { srv } = await boot({ maxBodyBytes: 1024 })
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const write = await srv.createToken({ scopes: ['write'] })
  const auth = { Authorization: `Bearer ${write.token}` }
  try {
    const tooBig = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: auth, body: { title: 'x'.repeat(2048) } })
    assert.equal(tooBig.status, 413)
    assert.equal(tooBig.json.error.code, 'payload_too_large')
    const badJson = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: auth, body: '{not json' })
    assert.equal(badJson.status, 400)
    assert.equal(badJson.json.error.code, 'invalid_json')
    const arrayBody = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: auth, body: '[1,2,3]' })
    assert.equal(arrayBody.status, 400)
    assert.equal(arrayBody.json.error.code, 'invalid_argument')
    const emptyOk = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: auth })
    assert.equal(emptyOk.status, 201, 'empty body is treated as {}')
  } finally {
    await srv.close()
  }
})

test('HTTP Idempotency-Key (POST, 24 h per token): replays the first response without calling the backend again', async () => {
  const { backend, srv, setNow, getNow } = await boot()
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const write = await srv.createToken({ scopes: ['write'] })
  const write2 = await srv.createToken({ scopes: ['write'] })
  const headers = { Authorization: `Bearer ${write.token}`, 'Idempotency-Key': 'create-1' }
  try {
    const first = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers, body: { title: 'once' } })
    assert.equal(first.status, 201)
    const second = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers, body: { title: 'once' } })
    assert.equal(second.status, 201)
    assert.equal(second.json.conversationId, first.json.conversationId)
    assert.equal(second.headers['idempotent-replayed'], 'true')
    assert.equal(backend.calls.createConversation, 1, 'backend is called exactly once for the same key')
    // different key → new conversation; other token with the same key → new conversation
    const otherKey = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: { ...headers, 'Idempotency-Key': 'create-2' }, body: { title: 'twice' } })
    assert.notEqual(otherKey.json.conversationId, first.json.conversationId)
    const otherToken = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: { Authorization: `Bearer ${write2.token}`, 'Idempotency-Key': 'create-1' }, body: { title: 'once' } })
    assert.notEqual(otherToken.json.conversationId, first.json.conversationId)
    assert.equal(backend.calls.createConversation, 3)
    // GET ignores Idempotency-Key
    const list1 = await request(port, { path: '/ext/v1/conversations', headers: { Authorization: `Bearer ${write.token}`, 'Idempotency-Key': 'create-1' } })
    assert.equal(list1.status, 403)
    // after 24 h the key is expired
    setNow(getNow() + 24 * 60 * 60_000 + 1)
    const expired = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers, body: { title: 'once' } })
    assert.notEqual(expired.json.conversationId, first.json.conversationId)
    assert.equal(backend.calls.createConversation, 4)
  } finally {
    await srv.close()
  }
})

// ── 4. conversations, messages, runs (JSON + SSE), cancel ───────────────────────────────────────

test('conversations: create/list/get with cursor pagination, validation errors, 404', async () => {
  const { srv } = await boot()
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const write = await srv.createToken({ scopes: ['write'] })
  const read = await srv.createToken({ scopes: ['read'] })
  const w = { Authorization: `Bearer ${write.token}` }
  const r = { Authorization: `Bearer ${read.token}` }
  try {
    const created = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: w, body: { title: 'Plans', preset: 'mychat-code', model: { provider: 'stub-route', model: 'stub-model-b' }, cwd: '/stub/work', metadata: { tag: 'x' } } })
    assert.equal(created.status, 201)
    assert.equal(created.json.conversation.title, 'Plans')
    assert.equal(created.json.conversation.preset, 'mychat-code')
    assert.deepEqual(created.json.conversation.model, { provider: 'stub-route', model: 'stub-model-b' })
    for (const bad of [{ title: 'x'.repeat(201) }, { preset: 'Bad Preset' }, { model: { provider: 'p' } }, { model: { provider: 'p', model: 'm', extra: 1 } }, { metadata: { blob: 'y'.repeat(5000) } }, { title: 5 }, { cwd: 'a\u0000b' }]) {
      const res = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: w, body: bad })
      assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 60))
      assert.equal(res.json.error.code, 'invalid_argument')
    }
    for (let i = 0; i < 4; i += 1) {
      const res = await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: w, body: { title: `conv ${i}` } })
      assert.equal(res.status, 201)
    }
    const page1 = await request(port, { path: '/ext/v1/conversations?limit=2', headers: r })
    assert.equal(page1.status, 200)
    assert.equal(page1.json.items.length, 2)
    assert.equal(typeof page1.json.nextCursor, 'string')
    const page2 = await request(port, { path: `/ext/v1/conversations?limit=2&cursor=${encodeURIComponent(page1.json.nextCursor)}`, headers: r })
    assert.equal(page2.json.items.length, 2)
    assert.equal(typeof page2.json.nextCursor, 'string')
    const page3 = await request(port, { path: `/ext/v1/conversations?limit=2&cursor=${encodeURIComponent(page2.json.nextCursor)}`, headers: r })
    assert.equal(page3.json.items.length, 1)
    assert.equal(page3.json.nextCursor, null)
    const ids = new Set([...page1.json.items, ...page2.json.items, ...page3.json.items].map(c => c.id))
    assert.equal(ids.size, 5, 'pages do not overlap and cover all 5 conversations')
    const badLimit = await request(port, { path: '/ext/v1/conversations?limit=0', headers: r })
    assert.equal(badLimit.status, 400)
    const badCursor = await request(port, { path: '/ext/v1/conversations?cursor=zzz', headers: r })
    assert.equal(badCursor.status, 400)

    const detail = await request(port, { path: '/ext/v1/conversations/conv-1', headers: r })
    assert.equal(detail.status, 200)
    assert.equal(detail.json.conversation.id, 'conv-1')
    assert.deepEqual(detail.json.messages, [])
    const missing = await request(port, { path: '/ext/v1/conversations/conv-missing', headers: r })
    assert.equal(missing.status, 404)
    assert.equal(missing.json.error.code, 'conversation_not_found')
  } finally {
    await srv.close()
  }
})

test('messages: JSON wait=done/none, SSE delta/tool/done, run replay + 10 min expiry, failed run, cancel', async () => {
  const { srv, backend } = await boot()
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const write = await srv.createToken({ scopes: ['write'] })
  const chat = await srv.createToken({ scopes: ['chat'] })
  const read = await srv.createToken({ scopes: ['read'] })
  const w = { Authorization: `Bearer ${write.token}` }
  const c = { Authorization: `Bearer ${chat.token}` }
  const r = { Authorization: `Bearer ${read.token}` }
  try {
    const conv = (await request(port, { method: 'POST', path: '/ext/v1/conversations', headers: w, body: { title: 'Chat' } })).json.conversationId

    // validation
    for (const bad of [{}, { text: '   ' }, { text: 'x'.repeat(200_001) }, { text: 'x', wait: 'later' }, { text: 'x', timeoutMs: 10 }, { text: 'x', attachments: [{ name: 'a.txt' }] }, { text: 'x', attachments: 'nope' }]) {
      const res = await request(port, { method: 'POST', path: `/ext/v1/conversations/${conv}/messages`, headers: c, body: bad })
      assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 50))
      assert.equal(res.json.error.code, 'invalid_argument')
    }
    assert.equal((await request(port, { method: 'POST', path: '/ext/v1/conversations/conv-missing/messages', headers: c, body: { text: 'hi' } })).status, 404)

    // wait:done (default) → completed with concatenated text
    const done = await request(port, { method: 'POST', path: `/ext/v1/conversations/${conv}/messages`, headers: c, body: { text: 'Hello?' } })
    assert.equal(done.status, 200)
    assert.equal(done.json.status, 'completed')
    assert.equal(done.json.text, 'Hello from stub')
    assert.equal(done.json.messageId, 'um_1')
    assert.equal(done.json.replyMessageId, 'am_1')
    assert.match(done.json.runId, /^run_[A-Za-z0-9_-]{12}$/)

    // run buffer replay: delta/tool/delta/done with SSE ids and runId in every payload
    const replay = await openSse(port, { path: `/ext/v1/runs/${done.json.runId}/events`, headers: c })
    await waitFor(() => replay.state.ended, 3000, 'run replay end')
    assert.equal(replay.state.status, 200)
    assert.match(replay.state.headers['content-type'], /^text\/event-stream/)
    const frames = parseSse(replay.state.text)
    assert.deepEqual(frames.map(f => f.event), ['delta', 'tool', 'delta', 'done'])
    assert.deepEqual(frames.map(f => f.id), [0, 1, 2, 3])
    assert.equal(frames[0].data.text, 'Hel')
    assert.equal(frames[0].data.runId, done.json.runId)
    assert.equal(frames[1].data.phase, 'call')
    assert.equal(frames[1].data.name, 'notes_list')
    assert.equal(frames[2].data.text, 'lo from stub')
    assert.equal(frames[3].data.status, 'completed')
    assert.equal(frames[3].data.text, 'Hello from stub')

    // wait:none → accepted immediately
    const quick = await request(port, { method: 'POST', path: `/ext/v1/conversations/${conv}/messages`, headers: c, body: { text: 'quick', wait: 'none' } })
    assert.equal(quick.status, 200)
    assert.equal(quick.json.status, 'accepted')
    await sleep(60)

    // SSE on POST: stream starts, events arrive, ends after done
    const sse = await openSse(port, { method: 'POST', path: `/ext/v1/conversations/${conv}/messages`, headers: c, body: { text: 'stream me' } })
    await waitFor(() => sse.state.ended, 3000, 'sse post end')
    assert.equal(sse.state.status, 200)
    const sseFrames = parseSse(sse.state.text)
    assert.deepEqual(sseFrames.map(f => f.event), ['delta', 'tool', 'delta', 'done'])
    assert.equal(sseFrames.at(-1).data.text, 'Hello from stub')

    // failed run → error + done(status failed) in replay; JSON wait=done reports failed + error
    backend.runMode = 'fail'
    const failed = await request(port, { method: 'POST', path: `/ext/v1/conversations/${conv}/messages`, headers: c, body: { text: 'fail please' } })
    assert.equal(failed.status, 200)
    assert.equal(failed.json.status, 'failed')
    assert.equal(failed.json.error.code, 'stub_failure')
    const failReplay = await openSse(port, { path: `/ext/v1/runs/${failed.json.runId}/events`, headers: c })
    await waitFor(() => failReplay.state.ended, 3000, 'failed replay end')
    assert.deepEqual(parseSse(failReplay.state.text).map(f => f.event), ['delta', 'tool', 'delta', 'error', 'done'])
    backend.runMode = 'ok'

    // cancel a hanging run → done(cancelled)
    backend.runMode = 'hang'
    const hanging = await request(port, { method: 'POST', path: `/ext/v1/conversations/${conv}/messages`, headers: c, body: { text: 'hang', wait: 'none' } })
    const cancel = await request(port, { method: 'POST', path: `/ext/v1/conversations/${conv}/cancel`, headers: c, body: {} })
    assert.equal(cancel.status, 200)
    assert.equal(cancel.json.cancelled, true)
    assert.ok(backend.calls.cancelRun >= 1)
    const cancelReplay = await openSse(port, { path: `/ext/v1/runs/${hanging.json.runId}/events`, headers: c })
    await waitFor(() => cancelReplay.state.ended, 3000, 'cancel replay end')
    const cancelFrames = parseSse(cancelReplay.state.text)
    assert.equal(cancelFrames.at(-1).event, 'done')
    assert.equal(cancelFrames.at(-1).data.status, 'cancelled')
    backend.runMode = 'ok'

    // wait=done with a short timeout on a hanging run returns status running (then 504? no: 200 running)
    backend.runMode = 'hang'
    const timed = await request(port, { method: 'POST', path: `/ext/v1/conversations/${conv}/messages`, headers: c, body: { text: 'slow', timeoutMs: 1000 } })
    assert.equal(timed.status, 200)
    assert.equal(timed.json.status, 'running')
    await request(port, { method: 'POST', path: `/ext/v1/conversations/${conv}/cancel`, headers: c, body: {} })
    backend.runMode = 'ok'

    // unknown run → 404 run_not_found; nonexistent conversation detail still lists messages recorded so far
    const noRun = await request(port, { path: '/ext/v1/runs/run_missing/events', headers: c })
    assert.equal(noRun.status, 404)
    assert.equal(noRun.json.error.code, 'run_not_found')
    const detail = await request(port, { path: `/ext/v1/conversations/${conv}`, headers: r })
    assert.equal(detail.status, 200)
    assert.ok(detail.json.messages.length >= 2)
    assert.equal(detail.json.messages[0].role, 'user')
    assert.equal(detail.json.messages[0].text, 'Hello?')
    assert.equal(detail.json.messages[1].role, 'assistant')
    assert.equal(detail.json.messages[1].text, 'Hello from stub')
  } finally {
    await srv.close()
  }
})

// ── 5. /events (WebSocket + SSE) and app event bus ──────────────────────────────────────────────

test('events: WebSocket upgrade (auth/scope/Origin), ready frame, publishEvent fan-out, ping/pong, subscribe filter; SSE variant', async () => {
  const { srv } = await boot()
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const read = await srv.createToken({ scopes: ['read'] })
  const write = await srv.createToken({ scopes: ['write'] })
  try {
    // refused upgrades
    const noAuth = await wsClient(port, '/ext/v1/events')
    assert.equal(noAuth.refused, true)
    assert.equal(noAuth.status, 401)
    const wrongScope = await wsClient(port, '/ext/v1/events', { Authorization: `Bearer ${write.token}` })
    assert.equal(wrongScope.status, 403)
    const foreignOrigin = await wsClient(port, '/ext/v1/events', { Authorization: `Bearer ${read.token}`, Origin: 'http://evil.example' })
    assert.equal(foreignOrigin.status, 403)
    const badPath = await wsClient(port, '/ext/v1/nope', { Authorization: `Bearer ${read.token}` })
    assert.equal(badPath.status, 404)

    const ws = await wsClient(port, '/ext/v1/events', { Authorization: `Bearer ${read.token}` })
    assert.equal(ws.refused, undefined)
    assert.equal(ws.res.statusCode, 101)
    assert.equal(ws.res.headers.upgrade, 'websocket')
    const ready = await ws.next()
    assert.equal(ready.type, 'ready')
    assert.equal(ready.version, '0.6.0')
    srv.publishEvent('task.completed', { taskId: 't-1' })
    const ev = await ws.next()
    assert.equal(ev.type, 'event')
    assert.equal(ev.event, 'task.completed')
    assert.deepEqual(ev.payload, { taskId: 't-1' })
    assert.equal(typeof ev.ts, 'number')
    ws.sendText(JSON.stringify({ type: 'ping' }))
    assert.equal((await ws.next()).type, 'pong')
    ws.sendText(JSON.stringify({ type: 'subscribe', events: ['note.saved'] }))
    assert.deepEqual((await ws.next()).events, ['note.saved'])
    srv.publishEvent('task.created', { taskId: 't-2' })
    srv.publishEvent('note.saved', { noteId: 'n-1' })
    const filtered = await ws.next()
    assert.equal(filtered.event, 'note.saved', 'unsubscribed event names are filtered out')
    ws.sendText('not json')
    ws.close()

    // SSE variant: Accept: text/event-stream
    const sse = await openSse(port, { path: '/ext/v1/events', headers: { Authorization: `Bearer ${read.token}` } })
    await waitFor(() => parseSse(sse.state.text).length >= 1, 3000, 'sse ready')
    srv.publishEvent('session.finished', { sessionId: 's-1', status: 'completed' })
    await waitFor(() => parseSse(sse.state.text).some(f => f.event === 'session.finished'), 3000, 'sse event')
    const frames = parseSse(sse.state.text)
    assert.equal(frames[0].event, 'ready')
    const finished = frames.find(f => f.event === 'session.finished')
    assert.deepEqual(finished.data.payload, { sessionId: 's-1', status: 'completed' })
    sse.req.destroy()

    // plain GET without Upgrade/Accept → 426 upgrade_required
    const plain = await request(port, { path: '/ext/v1/events', headers: { Authorization: `Bearer ${read.token}` } })
    assert.equal(plain.status, 426)
    assert.equal(plain.json.error.code, 'upgrade_required')
  } finally {
    await srv.close()
  }
})

// ── 6. notes / tasks / workflows / admin / openapi ───────────────────────────────────────────────

test('resources: notes/tasks/workflows CRUD through the backend contract, 501 when a service is absent', async () => {
  const { srv, backend } = await boot()
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const read = await srv.createToken({ scopes: ['read', 'write'] })
  const h = { Authorization: `Bearer ${read.token}` }
  try {
    // notes
    const note = await request(port, { method: 'POST', path: '/ext/v1/notes', headers: h, body: { title: 'Hello', content: 'body' } })
    assert.equal(note.status, 201)
    assert.equal(note.json.title, 'Hello')
    assert.equal((await request(port, { path: '/ext/v1/notes', headers: h })).json.items.length, 1)
    const searched = await request(port, { path: '/ext/v1/notes?q=Hello', headers: h })
    assert.equal(searched.json.items.length, 1)
    const patched = await request(port, { method: 'PATCH', path: `/ext/v1/notes/${note.json.id}`, headers: h, body: { content: 'new body' } })
    assert.equal(patched.status, 200)
    assert.equal(patched.json.content, 'new body')
    assert.equal((await request(port, { path: `/ext/v1/notes/${note.json.id}`, headers: h })).json.content, 'new body')
    assert.equal((await request(port, { path: '/ext/v1/notes/n-missing', headers: h })).status, 404)
    assert.equal((await request(port, { method: 'DELETE', path: `/ext/v1/notes/${note.json.id}`, headers: h })).json.deleted, true)
    assert.equal((await request(port, { method: 'DELETE', path: `/ext/v1/notes/${note.json.id}`, headers: h })).status, 404)

    // tasks
    const task = await request(port, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: 'Do it' } })
    assert.equal(task.status, 201)
    const done = await request(port, { method: 'POST', path: `/ext/v1/tasks/${task.json.id}/complete`, headers: h, body: {} })
    assert.equal(done.status, 200)
    assert.equal(done.json.completed, true)
    assert.equal((await request(port, { method: 'PUT', path: `/ext/v1/tasks/${task.json.id}`, headers: h, body: { title: 'Do it now' } })).json.title, 'Do it now')
    assert.equal((await request(port, { path: '/ext/v1/tasks', headers: h })).json.items.length, 1)
    assert.equal((await request(port, { method: 'DELETE', path: `/ext/v1/tasks/${task.json.id}`, headers: h })).json.deleted, true)
    assert.equal((await request(port, { path: `/ext/v1/tasks/${task.json.id}`, headers: h })).status, 404)

    // workflows
    const workflows = await request(port, { path: '/ext/v1/workflows', headers: h })
    assert.equal(workflows.status, 200)
    assert.equal(workflows.json.total, 1)
    assert.equal(workflows.json.workflows[0].id, 'wf-1')
    const ran = await request(port, { method: 'POST', path: '/ext/v1/workflows/wf-1/run', headers: h, body: { payload: { x: 1 } } })
    assert.equal(ran.status, 200)
    assert.equal(ran.json.run.status, 'succeeded')
    assert.deepEqual(ran.json.run.trigger, { kind: 'api', payload: { x: 1 } })
    const wfMissing = await request(port, { method: 'POST', path: '/ext/v1/workflows/wf-missing/run', headers: h, body: {} })
    assert.equal(wfMissing.status, 404)
    assert.equal(wfMissing.json.error.code, 'workflow_not_found')

    // absent backend services → 501 not_available
    delete backend.notes
    delete backend.tasks
    delete backend.workflows
    const noNotes = await request(port, { path: '/ext/v1/notes', headers: h })
    assert.equal(noNotes.status, 501)
    assert.equal(noNotes.json.error.code, 'not_available')
    assert.equal((await request(port, { path: '/ext/v1/tasks', headers: h })).status, 501)
    assert.equal((await request(port, { path: '/ext/v1/workflows', headers: h })).status, 501)

    // backend throw → 502 upstream_error (message bounded)
    backend.listModels = async () => { throw new Error('stub exploded') }
    const upstream = await request(port, { path: '/ext/v1/models', headers: h })
    assert.equal(upstream.status, 502)
    assert.equal(upstream.json.error.code, 'upstream_error')
    assert.match(upstream.json.error.message, /stub exploded/)
  } finally {
    await srv.close()
  }
})

test('admin + openapi over HTTP: token create through the API works immediately, revoke, status includes diagnostics, openapi parses', async () => {
  const { srv } = await boot()
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const admin = await srv.createToken({ label: 'admin', scopes: ['admin', 'read'] })
  const h = { Authorization: `Bearer ${admin.token}` }
  try {
    const status = await request(port, { path: '/ext/v1/admin/status', headers: h })
    assert.equal(status.status, 200)
    assert.equal(status.json.listening, true)
    assert.equal(status.json.port, port)
    assert.equal(status.json.backend.panelErrorCount, 2)
    assert.equal(JSON.stringify(status.json).includes(admin.token), false)

    const created = await request(port, { method: 'POST', path: '/ext/v1/admin/tokens', headers: h, body: { label: 'ci', scopes: ['read', 'chat'] } })
    assert.equal(created.status, 201)
    assert.match(created.json.token, /^mcx_[A-Za-z0-9_-]{43}$/)
    assert.deepEqual(created.json.record.scopes, ['read', 'chat'])
    assert.equal(created.json.record.revoked, false)
    const newToken = created.json.token
    assert.equal((await request(port, { path: '/ext/v1/admin/status', headers: { Authorization: `Bearer ${newToken}` } })).status, 403)
    assert.equal((await request(port, { path: '/ext/v1/openapi.json', headers: { Authorization: `Bearer ${newToken}` } })).status, 200)
    const revoked = await request(port, { method: 'DELETE', path: `/ext/v1/admin/tokens/${created.json.record.id}`, headers: h })
    assert.equal(revoked.status, 200)
    assert.equal(revoked.json.revoked, true)
    assert.equal((await request(port, { path: '/ext/v1/openapi.json', headers: { Authorization: `Bearer ${newToken}` } })).status, 401)
    const missing = await request(port, { method: 'DELETE', path: '/ext/v1/admin/tokens/tok_missing', headers: h })
    assert.equal(missing.status, 404)
    assert.equal(missing.json.error.code, 'token_not_found')

    const spec = await request(port, { path: '/ext/v1/openapi.json', headers: h })
    assert.equal(spec.status, 200)
    const doc = JSON.parse(spec.body)
    assert.equal(doc.openapi, '3.1.0')
    assert.ok(doc.paths['/conversations/{id}/messages'].post)
    assert.equal(doc.info.version, '0.6.0')
    assert.ok(doc.components.securitySchemes.bearerAuth)
  } finally {
    await srv.close()
  }
})

test('ws codec: RFC 6455 accept key vector; server stop closes active SSE/WS clients', async () => {
  const { acceptKey, encodeFrame } = serverMod
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=', 'RFC 6455 §1.3 accept-key vector')
  const frame = encodeFrame(0x1, Buffer.from('hi'))
  assert.deepEqual([...frame], [0x81, 2, 0x68, 0x69], 'unmasked FIN text frame')
  const big = encodeFrame(0x1, Buffer.alloc(200, 0x61))
  assert.equal(big[0], 0x81)
  assert.equal(big[1], 126)
  assert.equal(big.readUInt16BE(2), 200)
  assert.equal(big.length, 4 + 200)
  const { srv } = await boot()
  const state = await srv.applyConfig({ enabled: true })
  const port = state.port
  const read = await srv.createToken({ scopes: ['read'] })
  const wsConn = await wsClient(port, '/ext/v1/events', { Authorization: `Bearer ${read.token}` })
  assert.equal((await wsConn.next()).type, 'ready')
  const sse = await openSse(port, { path: '/ext/v1/events', headers: { Authorization: `Bearer ${read.token}` } })
  await waitFor(() => parseSse(sse.state.text).length >= 1, 3000, 'sse ready')
  const mode = await srv.applyConfig({ enabled: false })
  assert.equal(mode.listening, false)
  await waitFor(() => wsConn.closed === true, 3000, 'ws closed on stop')
  await waitFor(() => sse.state.ended === true, 3000, 'sse ended on stop')
  assert.equal(wsConn.closeCode, 1001)
  await srv.close()
})

test('server class is exported and constructible with the same defaults (MAX_BODY 10MB, rate 60)', async () => {
  const srv = new ExtApiServer({ backend: makeBackend(), store: new MemoryExtStore() })
  await srv.init()
  const st = srv.getState()
  assert.equal(st.listening, false)
  assert.equal(st.rateLimitPerMin, 60)
  assert.equal(st.tokenCount, 0)
  assert.equal(srv.listTokens().total, 0)
  // createToken validation surfaces CodedError codes (RPC maps them to extTokens/<kebab>)
  await assert.rejects(() => srv.createToken({ scopes: [] }), (e) => e.code === 'invalid_argument')
  await assert.rejects(() => srv.createToken({ label: 'x'.repeat(81), scopes: ['read'] }), (e) => e.code === 'invalid_argument')
  await assert.rejects(() => srv.createToken({ label: 'a\u0000b', scopes: ['read'] }), (e) => e.code === 'invalid_argument')
  await assert.rejects(() => srv.applyConfig({ enabled: 'yes' }), (e) => e.code === 'invalid_argument')
  await srv.close()
})

// ── 7. DSH backend adapter: kernel-notes / kernel-todo option mapping + wrapper unwrapping ────────
// These fakes mirror the real service contracts in docs/kernel-namespaces.md §notes / §todo:
//   notes.list({folderId?, tag?, includeDeleted?}) → {notes:[summary], total}
//   notes.search(query, {folderId?, tag?, limit?, includeDeleted?}) → {query, results, total, tookMs}
//   notes.get(id) → {note, links, backlinks};  notes.update(id, {title?, contentMd?, folderId?, tags?, pinned?, favorite?}) → {note, revisionId}
//   notes.create({title?, contentMd?|content?, folderId?|folder?, tags?, …}) → {note};  notes.delete(id, permanent?) → {deleted, permanent}
//   todo.list({status?: string|string[], projectId?, tag?, hideDone?, from?, to?}) → {tasks, total}
//   todo.get(id) → {task};  todo.create/update → {task};  todo.complete(id, {now?}) → {task, nextTask|null, alreadyDone?};  todo.delete(id) → {deleted}
// The fake services are strict on purpose: notes.update rejects `content` (only `contentMd`), notes.create
// rejects a missing `contentMd` unless mapped, and list() only honours the real option names — so a
// regression in backend.ts's alias mapping / unwrapping fails these tests.

function makeKernelNotesService() {
  let seq = 0
  const notes = new Map()
  const folders = new Map([
    ['fld-1', { id: 'fld-1', name: 'Work', parentId: null, order: 0 }],
    ['fld-2', { id: 'fld-2', name: 'Inbox', parentId: null, order: 1 }],
  ])
  const revisions = []
  const calls = { list: [], search: [], get: [], create: [], update: [], delete: [], listFolders: 0 }
  const nowIso = () => new Date().toISOString()
  const notFound = id => Object.assign(new Error(`note ${id} not found`), { code: 'notes/not-found' })
  const invalid = message => Object.assign(new Error(message), { code: 'notes/invalid-argument' })
  const folderNotFound = message => Object.assign(new Error(message), { code: 'notes/folder-not-found' })
  const linksOf = note => {
    const out = []
    for (const match of String(note.contentMd).matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) out.push(match[1].trim())
    return [...new Set(out)]
  }
  const svc = {
    calls, notes, folders,
    view(note) { return JSON.parse(JSON.stringify(note)) },
    summary(note) {
      const { contentMd, ...rest } = note
      return { ...rest, excerpt: String(contentMd).slice(0, 80), size: String(contentMd).length }
    },
    async list(options) {
      calls.list.push(options)
      const o = options ?? {}
      const includeDeleted = o.includeDeleted === true
      const filterFolder = o.folderId !== undefined && o.folderId !== null
      const tag = typeof o.tag === 'string' && o.tag.trim() !== '' ? o.tag.trim() : null
      const rows = [...notes.values()].filter(note => {
        const deleted = typeof note.deletedAt === 'string' && note.deletedAt !== ''
        if (deleted && !includeDeleted) return false
        if (filterFolder && (note.folderId ?? null) !== o.folderId) return false
        if (tag !== null && !note.tags.includes(tag)) return false
        return true
      })
      rows.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
      return { notes: rows.map(svc.summary), total: rows.length }
    },
    async search(query, options) {
      calls.search.push({ query, options })
      const o = options ?? {}
      const includeDeleted = o.includeDeleted === true
      const tag = typeof o.tag === 'string' && o.tag.trim() !== '' ? o.tag.trim() : null
      const needle = String(query).toLowerCase()
      const rows = [...notes.values()].filter(note => {
        const deleted = typeof note.deletedAt === 'string' && note.deletedAt !== ''
        if (deleted && !includeDeleted) return false
        if (o.folderId !== undefined && o.folderId !== null && (note.folderId ?? null) !== o.folderId) return false
        if (tag !== null && !note.tags.includes(tag)) return false
        return note.title.toLowerCase().includes(needle) || note.contentMd.toLowerCase().includes(needle)
      })
      const limit = Math.min(100, typeof o.limit === 'number' && o.limit > 0 ? o.limit : 20)
      return {
        query: String(query),
        results: rows.slice(0, limit).map(note => ({ id: note.id, title: note.title, folderId: note.folderId, tags: [...note.tags], pinned: note.pinned, updatedAt: note.updatedAt, score: 1.5, snippet: String(note.contentMd).slice(0, 40) })),
        total: rows.length,
        tookMs: 1,
      }
    },
    async get(id) {
      calls.get.push(id)
      // kernel-notes.get uses requireNote: soft-deleted notes are still returned (with deletedAt set).
      const note = notes.get(id)
      if (note === undefined) throw notFound(id)
      const live = [...notes.values()].filter(other => other.id !== id && !(typeof other.deletedAt === 'string' && other.deletedAt !== ''))
      return { note: svc.view(note), links: linksOf(note), backlinks: live.filter(other => linksOf(other).includes(note.title)).map(other => other.title) }
    },
    async create(input) {
      calls.create.push(input)
      const o = input ?? {}
      if (o.contentMd === undefined && o.content !== undefined) throw invalid('contentMd must be a string (content alias not mapped)')
      const contentMd = typeof o.contentMd === 'string' ? o.contentMd : ''
      let folderId = o.folderId ?? null
      if (o.folderId !== undefined && o.folderId !== null && !folders.has(o.folderId)) throw folderNotFound(`folder ${o.folderId} not found`)
      if (o.folder !== undefined && typeof o.folder === 'string') {
        const hit = [...folders.values()].find(folder => folder.name === o.folder)
        if (hit === undefined) throw folderNotFound(`folder ${o.folder} not found`)
        folderId = hit.id
      }
      const id = typeof o.id === 'string' ? o.id : `note-${++seq}`
      const ts = nowIso()
      const note = { id, title: typeof o.title === 'string' && o.title.length > 0 ? o.title : '未命名笔记', contentMd, excerpt: '', size: 0, folderId, tags: Array.isArray(o.tags) ? [...o.tags] : [], pinned: o.pinned === true, favorite: o.favorite === true, createdAt: ts, updatedAt: ts, deletedAt: null }
      notes.set(id, note)
      return { note: svc.view(note) }
    },
    async update(id, patch) {
      calls.update.push({ id, patch })
      const note = notes.get(id)
      if (note === undefined || (typeof note.deletedAt === 'string' && note.deletedAt !== '')) throw notFound(id)
      const p = patch ?? {}
      if (p.content !== undefined) throw invalid('contentMd must be a string (content alias not mapped)')
      const next = { ...note }
      if (typeof p.title === 'string') next.title = p.title
      if (typeof p.contentMd === 'string') next.contentMd = p.contentMd
      if (p.folder !== undefined) throw invalid('unknown patch field folder (folderId expected)')
      if (p.folderId !== undefined) {
        if (p.folderId !== null && !folders.has(p.folderId)) throw folderNotFound(`folder ${p.folderId} not found`)
        next.folderId = p.folderId
      }
      if (Array.isArray(p.tags)) next.tags = [...p.tags]
      if (typeof p.pinned === 'boolean') next.pinned = p.pinned
      if (typeof p.favorite === 'boolean') next.favorite = p.favorite
      next.updatedAt = nowIso()
      notes.set(id, next)
      const revisionId = `rev-${revisions.length + 1}`
      revisions.push({ id: revisionId, noteId: id })
      return { note: svc.view(next), revisionId }
    },
    async delete(id, permanent) {
      calls.delete.push({ id, permanent })
      const note = notes.get(id)
      if (note === undefined) throw notFound(id)
      if (permanent === true) {
        notes.delete(id)
        return { deleted: true, permanent: true }
      }
      if (typeof note.deletedAt === 'string' && note.deletedAt !== '') return { deleted: true, permanent: false, alreadyDeleted: true }
      note.deletedAt = nowIso()
      note.updatedAt = nowIso()
      return { deleted: true, permanent: false }
    },
    async listFolders() {
      calls.listFolders += 1
      return { folders: [...folders.values()] }
    },
  }
  return svc
}

function makeKernelTodoService() {
  let seq = 0
  const tasks = new Map()
  const projects = new Map([['proj-1', { id: 'proj-1', name: 'Proj', color: null, order: 0 }]])
  const calls = { list: [], get: [], create: [], update: [], complete: [], delete: [] }
  const nowIso = () => new Date().toISOString()
  const notFound = id => Object.assign(new Error(`task ${id} not found`), { code: 'todo/not-found' })
  const invalid = message => Object.assign(new Error(message), { code: 'todo/invalid-argument' })
  const projectNotFound = message => Object.assign(new Error(message), { code: 'todo/project-not-found' })
  const svc = {
    calls, tasks, projects,
    view(task) { return JSON.parse(JSON.stringify(task)) },
    async list(options) {
      calls.list.push(options)
      const o = options ?? {}
      const statuses = o.status !== undefined && o.status !== null ? (Array.isArray(o.status) ? o.status : [o.status]).filter(s => typeof s === 'string') : null
      const projectId = typeof o.projectId === 'string' ? o.projectId : null
      const tag = typeof o.tag === 'string' && o.tag.trim() !== '' ? o.tag.trim() : null
      const hideDone = o.hideDone === true
      const fromMs = typeof o.from === 'string' && Number.isFinite(Date.parse(o.from)) ? Date.parse(o.from) : null
      const toMs = typeof o.to === 'string' && Number.isFinite(Date.parse(o.to)) ? Date.parse(o.to) : null
      const rows = [...tasks.values()].filter(task => {
        if (statuses !== null && statuses.length > 0 && !statuses.includes(task.status)) return false
        if (hideDone && (task.status === 'done' || task.status === 'cancelled')) return false
        if (projectId !== null && (task.projectId ?? null) !== projectId) return false
        if (tag !== null && !task.tags.includes(tag)) return false
        if (fromMs !== null || toMs !== null) {
          const due = task.dueAt ? Date.parse(task.dueAt) : NaN
          if (!Number.isFinite(due)) return false
          if (fromMs !== null && due < fromMs) return false
          if (toMs !== null && due > toMs) return false
        }
        return true
      })
      rows.sort((a, b) => {
        const da = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY
        const db = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY
        if (da !== db) return da - db
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      })
      return { tasks: rows.map(svc.view), total: rows.length }
    },
    async get(id) {
      calls.get.push(id)
      const task = tasks.get(id)
      if (task === undefined) throw notFound(id)
      return { task: svc.view(task) }
    },
    async create(input) {
      calls.create.push(input)
      const o = input ?? {}
      if (typeof o.title !== 'string' || o.title.trim() === '') throw invalid('title required')
      if (o.projectId !== undefined && o.projectId !== null && !projects.has(o.projectId)) throw projectNotFound(`project ${o.projectId} not found`)
      const ts = nowIso()
      const id = typeof o.id === 'string' ? o.id : `task-${++seq}`
      const task = {
        id, title: o.title, notesMd: typeof o.notesMd === 'string' ? o.notesMd : '', checklist: [], dueAt: typeof o.dueAt === 'string' ? o.dueAt : null, tz: 'UTC', remindBeforeMin: null,
        rrule: typeof o.rrule === 'string' ? o.rrule : null, priority: typeof o.priority === 'number' ? o.priority : 0, status: typeof o.status === 'string' ? o.status : 'todo',
        tags: Array.isArray(o.tags) ? [...o.tags] : [], projectId: o.projectId ?? null, createdAt: ts, updatedAt: ts, completedAt: null, order: 0,
      }
      tasks.set(id, task)
      return { task: svc.view(task) }
    },
    async update(id, patch) {
      calls.update.push({ id, patch })
      const task = tasks.get(id)
      if (task === undefined) throw notFound(id)
      const p = patch ?? {}
      if (p.projectId !== undefined && p.projectId !== null && p.projectId !== '' && !projects.has(p.projectId)) throw projectNotFound(`project ${p.projectId} not found`)
      const next = { ...task }
      if (typeof p.title === 'string') next.title = p.title
      if (p.projectId !== undefined) next.projectId = p.projectId === '' ? null : p.projectId
      if (typeof p.status === 'string') next.status = p.status
      if (Array.isArray(p.tags)) next.tags = [...p.tags]
      next.updatedAt = nowIso()
      tasks.set(id, next)
      return { task: svc.view(next) }
    },
    async complete(id, options) {
      calls.complete.push({ id, options })
      const task = tasks.get(id)
      if (task === undefined) throw notFound(id)
      if (task.status === 'done') return { task: svc.view(task), nextTask: null, alreadyDone: true }
      const ts = nowIso()
      const done = { ...task, status: 'done', completedAt: ts, updatedAt: ts }
      let nextTask = null
      if (typeof task.rrule === 'string' && task.rrule !== '') {
        const nextId = `task-${++seq}`
        const baseMs = task.dueAt ? Date.parse(task.dueAt) : Date.parse(ts)
        nextTask = { ...task, id: nextId, status: 'todo', completedAt: null, dueAt: new Date(baseMs + 86_400_000).toISOString(), createdAt: ts, updatedAt: ts }
        tasks.set(nextId, nextTask)
      }
      tasks.set(id, done)
      return { task: svc.view(done), nextTask: nextTask === null ? null : svc.view(nextTask) }
    },
    async delete(id) {
      calls.delete.push(id)
      if (!tasks.has(id)) throw notFound(id)
      tasks.delete(id)
      return { deleted: true }
    },
    async createProject(input) {
      const id = typeof input?.id === 'string' ? input.id : `proj-${projects.size + 1}`
      const project = { id, name: typeof input?.name === 'string' ? input.name : 'Project', color: null, order: 0 }
      projects.set(id, project)
      return { project }
    },
    async listProjects() {
      return { projects: [...projects.values()] }
    },
  }
  return svc
}

test('DSH backend adapter: notes/todo query aliases map to real option names; multi-key wrappers unwrap to the primary object (+ extras)', async () => {
  const { createDshBackend } = await import(pathToFileURL(path.join(PKG, 'lib', 'backend.js')).href)
  const notesSvc = makeKernelNotesService()
  const todoSvc = makeKernelTodoService()
  const workflowsSvc = { list: async () => ({ workflows: [], total: 0 }), run: async () => null }
  const ctx = { get: name => ({ notes: notesSvc, todo: todoSvc, workflows: workflowsSvc })[name] }
  const backend = createDshBackend({ ctx, env: {}, now: () => Date.now(), log: () => {} })
  const { srv } = await boot({ backend })
  await srv.applyConfig({ enabled: true })
  const port = srv.getState().port
  const token = await srv.createToken({ scopes: ['read', 'write'] })
  const h = { Authorization: `Bearer ${token.token}` }
  try {
    // ── notes ────────────────────────────────────────────────────────────────────────────────
    // create: `content` alias is mapped to contentMd; `folder` (name) is resolved by kernel-notes; {note} unwrapped
    const alpha = await request(port, { method: 'POST', path: '/ext/v1/notes', headers: h, body: { title: 'Alpha', content: 'hello folder world', folder: 'Work', tags: ['t1'] } })
    assert.equal(alpha.status, 201, alpha.body)
    assert.equal(alpha.json.title, 'Alpha')
    assert.equal(alpha.json.contentMd, 'hello folder world', 'content → contentMd mapping on create')
    assert.equal(alpha.json.folderId, 'fld-1')
    assert.equal('note' in alpha.json, false, 'create returns the note object, not the {note} wrapper')
    const beta = await request(port, { method: 'POST', path: '/ext/v1/notes', headers: h, body: { title: 'Beta', contentMd: 'second note [[Alpha]]', folderId: 'fld-2', tags: ['t2'] } })
    assert.equal(beta.status, 201)
    assert.equal(beta.json.folderId, 'fld-2')
    assert.equal('note' in beta.json, false)

    // list: folder / folderId / tag / includeDeleted map to kernel-notes option names
    const byFolder = await request(port, { path: '/ext/v1/notes?folder=fld-1', headers: h })
    assert.equal(byFolder.status, 200)
    assert.deepEqual(byFolder.json.items.map(n => n.id), [alpha.json.id], 'folder=fld-1 filters via notes.list({folderId})')
    assert.equal(notesSvc.calls.list.at(-1).folderId, 'fld-1')
    assert.equal('contentMd' in byFolder.json.items[0], false, 'list returns summaries (no body)')
    assert.equal(notesSvc.calls.list.at(-1).folder, undefined)
    const byFolderId = await request(port, { path: '/ext/v1/notes?folderId=fld-2', headers: h })
    assert.deepEqual(byFolderId.json.items.map(n => n.id), [beta.json.id])
    const byTag = await request(port, { path: '/ext/v1/notes?tag=t2', headers: h })
    assert.deepEqual(byTag.json.items.map(n => n.id), [beta.json.id])
    assert.equal(notesSvc.calls.list.at(-1).tag, 't2')
    assert.equal((await request(port, { path: '/ext/v1/notes', headers: h })).json.total, 2)

    // list pagination is applied by ext-api (limit/cursor) over notes.list results
    const page1 = await request(port, { path: '/ext/v1/notes?limit=1', headers: h })
    assert.equal(page1.json.items.length, 1)
    assert.equal(page1.json.total, 2)
    assert.equal(typeof page1.json.nextCursor, 'string')
    const page2 = await request(port, { path: `/ext/v1/notes?limit=1&cursor=${encodeURIComponent(page1.json.nextCursor)}`, headers: h })
    assert.equal(page2.json.items.length, 1)
    assert.equal(page2.json.nextCursor, null)
    assert.notEqual(page2.json.items[0].id, page1.json.items[0].id)

    // q → kernel-notes full-text search (notes.search(query, options)), folder/tag forwarded
    const searched = await request(port, { path: '/ext/v1/notes?q=hello&folder=fld-1', headers: h })
    assert.equal(searched.status, 200)
    assert.equal(searched.json.q, 'hello')
    assert.equal(searched.json.total, 1)
    assert.equal(searched.json.items[0].id, alpha.json.id)
    assert.equal(typeof searched.json.items[0].score, 'number')
    assert.equal(typeof searched.json.items[0].snippet, 'string')
    const searchCall = notesSvc.calls.search.at(-1)
    assert.equal(searchCall.query, 'hello')
    assert.equal(searchCall.options.folderId, 'fld-1')
    assert.equal(typeof searchCall.options.limit, 'number')
    assert.equal((await request(port, { path: '/ext/v1/notes?q=second', headers: h })).json.items[0].id, beta.json.id)

    // get: {note, links, backlinks} → {...note, links, backlinks}
    const got = await request(port, { path: `/ext/v1/notes/${alpha.json.id}`, headers: h })
    assert.equal(got.status, 200, got.body)
    assert.equal(got.json.id, alpha.json.id)
    assert.equal(got.json.title, 'Alpha')
    assert.equal('note' in got.json, false, 'get unwraps {note, links, backlinks} into the note object')
    assert.deepEqual(got.json.backlinks, ['Beta'], 'backlinks are attached as an extra field')
    assert.deepEqual(got.json.links, [])
    const betaGot = await request(port, { path: `/ext/v1/notes/${beta.json.id}`, headers: h })
    assert.deepEqual(betaGot.json.links, ['Alpha'])

    // update: `content` alias → contentMd; `folder` name → folderId via listFolders; {note, revisionId} unwrapped
    const patched = await request(port, { method: 'PATCH', path: `/ext/v1/notes/${alpha.json.id}`, headers: h, body: { content: 'updated body' } })
    assert.equal(patched.status, 200, patched.body)
    assert.equal(patched.json.contentMd, 'updated body')
    assert.equal('note' in patched.json, false, 'update unwraps {note, revisionId}')
    assert.match(patched.json.revisionId, /^rev-/)
    assert.equal(notesSvc.calls.update.at(-1).patch.content, undefined)
    const moved = await request(port, { method: 'PATCH', path: `/ext/v1/notes/${alpha.json.id}`, headers: h, body: { folder: 'Inbox' } })
    assert.equal(moved.status, 200, moved.body)
    assert.equal(moved.json.folderId, 'fld-2', 'folder name resolved to folderId through listFolders')
    assert.equal(notesSvc.calls.listFolders >= 1, true)
    const badFolder = await request(port, { method: 'PATCH', path: `/ext/v1/notes/${alpha.json.id}`, headers: h, body: { folder: 'Nope' } })
    assert.equal(badFolder.status, 400)
    assert.equal(badFolder.json.error.code, 'invalid_argument')

    // delete: soft delete hides from default list, includeDeleted=true shows it; ?permanent=true hard-deletes
    const soft = await request(port, { method: 'DELETE', path: `/ext/v1/notes/${alpha.json.id}`, headers: h })
    assert.equal(soft.status, 200)
    assert.equal(notesSvc.calls.delete.at(-1).permanent, undefined)
    assert.deepEqual((await request(port, { path: '/ext/v1/notes', headers: h })).json.items.map(n => n.id), [beta.json.id])
    const withDeleted = await request(port, { path: '/ext/v1/notes?includeDeleted=true', headers: h })
    assert.equal(notesSvc.calls.list.at(-1).includeDeleted, true)
    assert.equal(withDeleted.json.total, 2)
    const trashed = await request(port, { path: `/ext/v1/notes/${alpha.json.id}`, headers: h })
    assert.equal(trashed.status, 200, 'kernel-notes.get still returns the soft-deleted note')
    assert.equal(typeof trashed.json.deletedAt, 'string')
    assert.equal('note' in trashed.json, false)
    assert.equal((await request(port, { method: 'PATCH', path: `/ext/v1/notes/${alpha.json.id}`, headers: h, body: { title: 'nope' } })).status, 404, 'a note in the trash cannot be updated (liveNote)')
    const hard = await request(port, { method: 'DELETE', path: `/ext/v1/notes/${beta.json.id}?permanent=true`, headers: h })
    assert.equal(hard.status, 200)
    assert.equal(notesSvc.calls.delete.at(-1).permanent, true)
    assert.equal((await request(port, { path: '/ext/v1/notes?includeDeleted=true', headers: h })).json.items.some(n => n.id === beta.json.id), false)
    assert.equal((await request(port, { method: 'DELETE', path: `/ext/v1/notes/${beta.json.id}`, headers: h })).status, 404)
    const badNote = await request(port, { method: 'POST', path: '/ext/v1/notes', headers: h, body: { title: 'x', folder: 'Nope' } })
    assert.equal(badNote.status, 400, 'notes/folder-not-found → 400 invalid_argument')
    assert.equal(badNote.json.error.code, 'invalid_argument')

    // ── tasks ────────────────────────────────────────────────────────────────────────────────
    const taskA = await request(port, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: 'Task A', projectId: 'proj-1', dueAt: '2027-03-01T00:00:00.000Z', status: 'todo', tags: ['x'] } })
    assert.equal(taskA.status, 201, taskA.body)
    assert.equal(taskA.json.title, 'Task A')
    assert.equal('task' in taskA.json, false, 'create returns the task object, not the {task} wrapper')
    const taskB = await request(port, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: 'Task B', project: 'proj-1', dueAt: '2027-03-05T00:00:00.000Z', tags: ['x'] } })
    assert.equal(taskB.status, 201, taskB.body)
    assert.equal(taskB.json.projectId, 'proj-1', 'project alias → projectId on create')
    const taskC = await request(port, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: 'Task C' } })
    assert.equal(taskC.status, 201)
    assert.equal(taskC.json.projectId, null)
    const badTask = await request(port, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: '  ' } })
    assert.equal(badTask.status, 400, 'todo/invalid-argument → 400 invalid_argument')
    assert.equal(badTask.json.error.code, 'invalid_argument')

    // list filters map onto todo.list({projectId, status, tag, hideDone, from, to})
    const byProject = await request(port, { path: '/ext/v1/tasks?project=proj-1', headers: h })
    assert.deepEqual(byProject.json.items.map(t => t.title), ['Task A', 'Task B'], 'project=proj-1 filters via todo.list({projectId})')
    assert.equal(todoSvc.calls.list.at(-1).projectId, 'proj-1')
    assert.equal(todoSvc.calls.list.at(-1).project, undefined)
    assert.deepEqual((await request(port, { path: '/ext/v1/tasks?projectId=proj-1', headers: h })).json.items.map(t => t.title), ['Task A', 'Task B'])
    await request(port, { path: '/ext/v1/tasks?status=todo,done', headers: h })
    assert.deepEqual(todoSvc.calls.list.at(-1).status, ['todo', 'done'], 'comma status → string[]')
    await request(port, { path: '/ext/v1/tasks?status=todo', headers: h })
    assert.equal(todoSvc.calls.list.at(-1).status, 'todo')
    const byRange = await request(port, { path: '/ext/v1/tasks?from=2027-03-02T00:00:00.000Z&to=2027-03-10T00:00:00.000Z', headers: h })
    assert.deepEqual(byRange.json.items.map(t => t.title), ['Task B'], 'from/to dueAt range reaches todo.list')
    assert.equal(todoSvc.calls.list.at(-1).from, '2027-03-02T00:00:00.000Z')
    assert.equal(todoSvc.calls.list.at(-1).to, '2027-03-10T00:00:00.000Z')
    const tagged = await request(port, { path: '/ext/v1/tasks?tag=x&hideDone=true', headers: h })
    assert.deepEqual(tagged.json.items.map(t => t.title), ['Task A', 'Task B'])
    assert.equal(todoSvc.calls.list.at(-1).tag, 'x')
    assert.equal(todoSvc.calls.list.at(-1).hideDone, true)
    assert.equal((await request(port, { path: '/ext/v1/tasks', headers: h })).json.total, 3)

    // list pagination applied by ext-api (limit/cursor)
    const tPage1 = await request(port, { path: '/ext/v1/tasks?limit=2', headers: h })
    assert.equal(tPage1.json.items.length, 2)
    assert.equal(tPage1.json.total, 3)
    assert.equal(typeof tPage1.json.nextCursor, 'string')
    const tPage2 = await request(port, { path: `/ext/v1/tasks?limit=2&cursor=${encodeURIComponent(tPage1.json.nextCursor)}`, headers: h })
    assert.equal(tPage2.json.items.length, 1)
    assert.equal(tPage2.json.nextCursor, null)

    // get: {task} → task
    const taskGot = await request(port, { path: `/ext/v1/tasks/${taskA.json.id}`, headers: h })
    assert.equal(taskGot.status, 200)
    assert.equal(taskGot.json.id, taskA.json.id)
    assert.equal('task' in taskGot.json, false)

    // update: {task} → task; project alias → projectId (null clears)
    const taskPatched = await request(port, { method: 'PATCH', path: `/ext/v1/tasks/${taskC.json.id}`, headers: h, body: { title: 'Task C2', project: null } })
    assert.equal(taskPatched.status, 200)
    assert.equal(taskPatched.json.title, 'Task C2')
    assert.equal('task' in taskPatched.json, false)
    assert.equal(todoSvc.calls.update.at(-1).patch.project, undefined)

    // complete: {task, nextTask, alreadyDone?} → {...task, nextTask, alreadyDone?}
    const completed = await request(port, { method: 'POST', path: `/ext/v1/tasks/${taskA.json.id}/complete`, headers: h, body: {} })
    assert.equal(completed.status, 200, completed.body)
    assert.equal(completed.json.id, taskA.json.id)
    assert.equal(completed.json.status, 'done')
    assert.equal(typeof completed.json.completedAt, 'string')
    assert.equal('task' in completed.json, false, 'complete unwraps {task, nextTask} into the task object')
    assert.equal(completed.json.nextTask, null)
    assert.equal(completed.json.alreadyDone, undefined, 'alreadyDone is absent on the first completion')
    const completedAgain = await request(port, { method: 'POST', path: `/ext/v1/tasks/${taskA.json.id}/complete`, headers: h, body: {} })
    assert.equal(completedAgain.json.alreadyDone, true)
    assert.equal(completedAgain.json.id, taskA.json.id)
    // recurring task: complete carries nextTask as an attached extra field
    const recurring = await request(port, { method: 'POST', path: '/ext/v1/tasks', headers: h, body: { title: 'Recurring', rrule: 'FREQ=DAILY', dueAt: '2027-03-01T00:00:00.000Z' } })
    const recDone = await request(port, { method: 'POST', path: `/ext/v1/tasks/${recurring.json.id}/complete`, headers: h, body: {} })
    assert.equal(recDone.json.status, 'done')
    assert.equal('task' in recDone.json, false)
    assert.ok(recDone.json.nextTask !== null && typeof recDone.json.nextTask === 'object', 'nextTask attached for recurring tasks')
    assert.equal(recDone.json.nextTask.status, 'todo')
    assert.notEqual(recDone.json.nextTask.id, recurring.json.id)
    // hideDone now excludes completed tasks
    const hidden = await request(port, { path: '/ext/v1/tasks?hideDone=true', headers: h })
    assert.ok(hidden.json.items.every(t => t.status !== 'done'))
    assert.ok(!hidden.json.items.some(t => t.id === taskA.json.id || t.id === recurring.json.id))
    // delete
    assert.equal((await request(port, { method: 'DELETE', path: `/ext/v1/tasks/${taskB.json.id}`, headers: h })).status, 200)
    assert.equal((await request(port, { path: `/ext/v1/tasks/${taskB.json.id}`, headers: h })).status, 404)
    assert.equal((await request(port, { method: 'DELETE', path: `/ext/v1/tasks/${taskB.json.id}`, headers: h })).status, 404)
  } finally {
    await srv.close()
  }
})
