// @mychat/kernel-sim — integration tests for the cordis wiring in lib/index.js (`apply`: agent/pre-step
// injection + agent/turn-stopping post-turn patch) against fake chat/agents. Skips until the kernel is assembled
// (the bundle's only external import, `zod`, is linked from the assembled kernel node_modules).
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..')
const KERNEL_NM = path.join(REPO_ROOT, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')
const available = existsSync(path.join(KERNEL_NM, 'zod', 'package.json'))
const skip = available ? false : 'assembled kernel node_modules (zod) missing — run `node scripts/assemble-kernel.mjs`'

let mod = null
let tempDir = null
if (!skip) {
  tempDir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5e-sim-'))
  const nm = path.join(tempDir, 'node_modules')
  mkdirSync(path.join(nm, '@mychat', 'kernel-sim', 'lib'), { recursive: true })
  symlinkSync(path.join(KERNEL_NM, 'zod'), path.join(nm, 'zod'), 'junction')
  const pkgSrc = path.join(here, '..')
  copyFileSync(path.join(pkgSrc, 'package.json'), path.join(nm, '@mychat', 'kernel-sim', 'package.json'))
  for (const file of readdirSync(path.join(pkgSrc, 'lib'))) copyFileSync(path.join(pkgSrc, 'lib', file), path.join(nm, '@mychat', 'kernel-sim', 'lib', file))
  mod = await import(pathToFileURL(path.join(nm, '@mychat', 'kernel-sim', 'lib', 'index.js')).href)
}
test.after(() => {
  if (tempDir !== null) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

function conv(overrides = {}) {
  return {
    id: 'sim-1',
    type: 'story',
    stateMode: 'text',
    pacing: 'turn',
    stateUpdate: 'every',
    autoRounds: 3,
    setup: '剑与魔法的世界',
    worldState: '风雨欲来',
    stateTable: {},
    timeLabel: '第 3 天',
    timeline: [],
    ...overrides,
  }
}

function makeFakeCtx({ chat, state = { count: 0, messages: [], lastAssistant: '' }, warn = [] } = {}) {
  const handlers = {}
  let projection = null
  const services = { chat }
  const ctx = {
    logger: { warn: (...args) => warn.push(args.join(' ')) },
    sessionProjections: {
      register(def) {
        projection = def
        const handle = { stateOf: () => state }
        return { then: (onFulfilled, onRejected) => Promise.resolve(handle).then(onFulfilled, onRejected) }
      },
    },
    on(name, fn) {
      handlers[name] = fn
      return () => {}
    },
    get(key) {
      return services[key]
    },
  }
  return { ctx, handlers, getProjection: () => projection, warn }
}

function fakeSimChat({ conv = null } = {}) {
  const patches = []
  const getters = []
  return {
    patches,
    getters,
    'sim.getConversation': async (sessionId) => {
      getters.push(sessionId)
      return typeof conv === 'function' ? conv(sessionId) : conv
    },
    'sim.patchConversation': async (sessionId, patch) => {
      patches.push({ sessionId, patch })
      return {}
    },
  }
}

const enterDecision = () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: 'claimed' }], source: { kind: 'user' } }] })
const next = async () => enterDecision()
const simAgent = { session: { id: 'mc-sim-1', header: { agentPreset: 'mychat-sim' } } }
const prePayload = (overrides = {}) => ({ agent: simAgent, turn: 1, step: 1, signal: { aborted: false }, messages: [], ...overrides })

test('sim integration: apply() registers the sim history projection and both listeners', { skip }, () => {
  const { ctx, handlers, getProjection } = makeFakeCtx({ chat: fakeSimChat() })
  mod.apply(ctx)
  assert.equal(typeof handlers['agent/pre-step'], 'function')
  assert.equal(typeof handlers['agent/turn-stopping'], 'function')
  const def = getProjection()
  assert.equal(def.key, 'mychatSimHistory')
  assert.equal(def.stateVersion, 1)
  assert.deepEqual(def.init(), { count: 0, messages: [], lastAssistant: '' })
})

test('sim integration: history projection counts user/assistant turns, tracks the last reply and skips own injections', { skip }, () => {
  const { ctx, getProjection } = makeFakeCtx({ chat: fakeSimChat() })
  mod.apply(ctx)
  const def = getProjection()
  let state = def.init()
  state = def.apply(state, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '我出发' }], source: { kind: 'user' } } })
  state = def.apply(state, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'runtime' }], source: { kind: 'runtime-context' } } })
  state = def.apply(state, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'sim inject' }], source: { kind: 'mychat-sim' } } })
  state = def.apply(state, { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'r' }, { type: 'text', text: '【状态】\n安然。\n[时间线] 第 4 天:启程' }] } } })
  state = def.apply(state, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(state.count, 2)
  assert.equal(state.lastAssistant, '【状态】\n安然。\n[时间线] 第 4 天:启程')
  assert.deepEqual(state.messages, [{ role: 'user', content: '我出发' }, { role: 'assistant', content: '【状态】\n安然。\n[时间线] 第 4 天:启程' }])
})

test('sim integration: pre-step injects one mychat-sim snapshot with the world state, summary and note (≤8KB)', { skip }, async () => {
  const c = conv({ summary: '旧摘要', note: '保持黑暗基调', pinned: '钉', stateUpdate: 'inline' })
  const chat = fakeSimChat({ conv: c })
  const { ctx, handlers, warn } = makeFakeCtx({ chat })
  mod.apply(ctx)
  const decision = await handlers['agent/pre-step'](prePayload({ turn: 4 }), next)
  assert.equal(decision.messages.length, 2)
  const injected = decision.messages[1]
  assert.equal(injected.role, 'user')
  assert.equal(injected.source.kind, 'mychat-sim')
  assert.equal(injected.source.form, 'snapshot')
  const text = injected.content[0].text
  assert.ok(text.includes('【剧情推演】'))
  assert.ok(text.includes('【世界设定】\n剑与魔法的世界'))
  assert.ok(text.includes('【钉住】\n钉'))
  assert.ok(text.includes('【当前时间】第 3 天\n\n【世界状态】\n风雨欲来'))
  assert.ok(text.includes('【对话摘要】\n旧摘要'))
  assert.ok(text.includes('【作者注】\n保持黑暗基调'))
  assert.ok(text.endsWith('【作者注】\n保持黑暗基调'))
  const receipt = injected.source.injections[0]
  assert.equal(receipt.plugin, 'kernel-sim')
  assert.equal(receipt.kind, 'sim')
  assert.equal(receipt.turn, 4)
  assert.equal(receipt.stateUpdate, 'inline')
  assert.ok(receipt.bytes <= 8192)
  assert.equal(receipt.bytes, new TextEncoder().encode(text).length)
  assert.deepEqual(receipt.sections, ['instructions', 'state', 'summary', 'note'])
  assert.deepEqual(chat.patches, [])
  assert.deepEqual(warn, [])
})

test('sim integration: non-sim sessions, later steps, rejected decisions and missing chat pass through untouched', { skip }, async () => {
  const chat = fakeSimChat({ conv: conv() })
  const { ctx, handlers } = makeFakeCtx({ chat })
  mod.apply(ctx)
  const work = prePayload({ agent: { session: { id: 'mc-work-1', header: { agentPreset: 'mychat-work' } } } })
  assert.deepEqual(await handlers['agent/pre-step'](work, next), enterDecision())
  assert.deepEqual(await handlers['agent/pre-step'](prePayload({ step: 2 }), next), enterDecision())
  assert.deepEqual(await handlers['agent/pre-step'](prePayload(), async () => ({ kind: 'reject' })), { kind: 'reject' })
  // missing conversation (e.g. kernel-chat not mounted yet) → no injection, no error
  const noConv = makeFakeCtx({ chat: fakeSimChat({ conv: null }) })
  mod.apply(noConv.ctx)
  assert.deepEqual(await noConv.handlers['agent/pre-step'](prePayload(), next), enterDecision())
  // throwing service → warning + untouched
  const throwing = makeFakeCtx({ chat: { 'sim.getConversation': async () => { throw new Error('chat/storage-unavailable') } } })
  mod.apply(throwing.ctx)
  assert.deepEqual(await throwing.handlers['agent/pre-step'](prePayload(), next), enterDecision())
  assert.equal(throwing.warn.length, 1)
  assert.ok(throwing.warn[0].includes('kernel-sim: pre-step injection skipped'))
  // no chat service at all
  const bare = makeFakeCtx({ chat: undefined })
  mod.apply(bare.ctx)
  assert.deepEqual(await bare.handlers['agent/pre-step'](prePayload(), next), enterDecision())
  assert.deepEqual(bare.warn, [])
  // session id prefix fallback works for migrated sessions without a header preset
  const legacyAgent = { session: { id: 'mc-sim-legacy', header: {} } }
  const viaPrefix = makeFakeCtx({ chat: fakeSimChat({ conv: conv() }) })
  mod.apply(viaPrefix.ctx)
  const injected = await viaPrefix.handlers['agent/pre-step'](prePayload({ agent: legacyAgent }), next)
  assert.equal(injected.messages.length, 2)
  assert.equal(injected.messages[1].source.kind, 'mychat-sim')
})

test('sim integration: turn-stopping applies the inline parse and patches the conversation record', { skip }, async () => {
  const c = conv({ stateUpdate: 'inline', stateMode: 'text', timeLabel: '第 1 天', anchor_msg_count: 0, summary_msg_count: 0 })
  const chat = fakeSimChat({ conv: c })
  const state = { count: 2, messages: [], lastAssistant: '叙事。\n【状态】\n新世界局面。\n[时间线] 第 2 天:战斗\n[里程碑] 第 3 天:胜利' }
  const { ctx, handlers, warn } = makeFakeCtx({ chat, state })
  mod.apply(ctx)
  await handlers['agent/turn-stopping']({ agent: simAgent, turn: 1, signal: { aborted: false } })
  assert.equal(chat.patches.length, 1)
  assert.equal(chat.patches[0].sessionId, 'mc-sim-1')
  const patch = chat.patches[0].patch
  assert.equal(patch.worldState, '新世界局面。')
  assert.equal(patch.timeLabel, '第 2 天')
  assert.deepEqual(patch.timeline, [{ time: '第 2 天', event: '战斗' }, { time: '第 3 天', event: '胜利', kind: 'milestone' }])
  assert.equal('stateSyncDue' in patch, false)
  assert.deepEqual(warn, [])
})

test('sim integration: turn-stopping raises stateSyncDue for every/lazy and anchor/summary dues by message count', { skip }, async () => {
  // every: stateSyncDue every turn; message count 15 → anchorDue + summaryDue
  const everyChat = fakeSimChat({ conv: conv({ stateUpdate: 'every', anchor_msg_count: 0, summary_msg_count: 0 }) })
  const a = makeFakeCtx({ chat: everyChat, state: { count: 15, messages: [], lastAssistant: '' } })
  mod.apply(a.ctx)
  await a.handlers['agent/turn-stopping']({ agent: simAgent, turn: 1, signal: { aborted: false } })
  assert.deepEqual(everyChat.patches, [{ sessionId: 'mc-sim-1', patch: { stateSyncDue: true, anchorDue: true, summaryDue: true } }])

  // lazy: 4th unsynced turn raises stateSyncDue and resets the counter
  const lazyChat = fakeSimChat({ conv: conv({ stateUpdate: 'lazy', stateSyncCount: 4, anchor_msg_count: 0, summary_msg_count: 0 }) })
  const b = makeFakeCtx({ chat: lazyChat, state: { count: 3, messages: [], lastAssistant: '' } })
  mod.apply(b.ctx)
  await b.handlers['agent/turn-stopping']({ agent: simAgent, turn: 1, signal: { aborted: false } })
  assert.deepEqual(lazyChat.patches, [{ sessionId: 'mc-sim-1', patch: { stateSyncCount: 0, stateSyncDue: true } }])

  // lazy below threshold: only the counter moves
  const lazyChat2 = fakeSimChat({ conv: conv({ stateUpdate: 'lazy', stateSyncCount: 1, anchor_msg_count: 10, summary_msg_count: 10 }) })
  const c = makeFakeCtx({ chat: lazyChat2, state: { count: 3, messages: [], lastAssistant: '' } })
  mod.apply(c.ctx)
  await c.handlers['agent/turn-stopping']({ agent: simAgent, turn: 1, signal: { aborted: false } })
  assert.deepEqual(lazyChat2.patches, [{ sessionId: 'mc-sim-1', patch: { stateSyncCount: 2 } }])
})

test('sim integration: turn-stopping skips non-sim sessions, no-op plans and service failures without throwing', { skip }, async () => {
  // no patch → no write
  const quietChat = fakeSimChat({ conv: conv({ stateUpdate: 'inline', anchor_msg_count: 100, summary_msg_count: 100 }) })
  const quiet = makeFakeCtx({ chat: quietChat, state: { count: 2, messages: [], lastAssistant: '没有标记的回复' } })
  mod.apply(quiet.ctx)
  await quiet.handlers['agent/turn-stopping']({ agent: simAgent, turn: 1, signal: { aborted: false } })
  assert.deepEqual(quietChat.patches, [])

  // other presets and subagent sessions are ignored
  const workChat = fakeSimChat({ conv: conv() })
  const w = makeFakeCtx({ chat: workChat, state: { count: 99, messages: [], lastAssistant: '' } })
  mod.apply(w.ctx)
  await w.handlers['agent/turn-stopping']({ agent: { session: { id: 'x', header: { agentPreset: 'mychat-work' } } }, turn: 1, signal: { aborted: false } })
  assert.deepEqual(workChat.patches, [])

  // aborted turn → no write
  const abortChat = fakeSimChat({ conv: conv() })
  const ab = makeFakeCtx({ chat: abortChat, state: { count: 2, messages: [], lastAssistant: '' } })
  mod.apply(ab.ctx)
  await ab.handlers['agent/turn-stopping']({ agent: simAgent, turn: 1, signal: { aborted: true } })
  assert.deepEqual(abortChat.patches, [])

  // patching throws → warning, no rethrow
  const throwing = makeFakeCtx({ chat: { 'sim.getConversation': async () => conv(), 'sim.patchConversation': async () => { throw new Error('disk full') } }, state: { count: 1, messages: [], lastAssistant: '' } })
  mod.apply(throwing.ctx)
  await throwing.handlers['agent/turn-stopping']({ agent: simAgent, turn: 1, signal: { aborted: false } })
  assert.equal(throwing.warn.length, 1)
  assert.ok(throwing.warn[0].includes('kernel-sim: post-turn update skipped'))

  // missing conversation → no patch call
  const missing = makeFakeCtx({ chat: fakeSimChat({ conv: null }), state: { count: 3, messages: [], lastAssistant: '' } })
  mod.apply(missing.ctx)
  await missing.handlers['agent/turn-stopping']({ agent: simAgent, turn: 1, signal: { aborted: false } })
  assert.deepEqual(missing.warn, [])
  assert.deepEqual(missing.handlers['agent/turn-stopping'] !== undefined, true)
})
