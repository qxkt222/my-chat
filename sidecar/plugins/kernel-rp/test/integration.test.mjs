// @mychat/kernel-rp — integration tests for the cordis wiring in lib/index.js (`apply` / agent/pre-step).
// The built bundle imports only `zod` externally; we load it from a temp package dir that resolves zod
// from the assembled kernel's node_modules (skipped when the kernel has not been assembled yet).
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
  tempDir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5e-rp-'))
  const nm = path.join(tempDir, 'node_modules')
  mkdirSync(path.join(nm, '@mychat', 'kernel-rp', 'lib'), { recursive: true })
  symlinkSync(path.join(KERNEL_NM, 'zod'), path.join(nm, 'zod'), 'junction')
  const pkgSrc = path.join(here, '..')
  copyFileSync(path.join(pkgSrc, 'package.json'), path.join(nm, '@mychat', 'kernel-rp', 'package.json'))
  for (const file of readdirSync(path.join(pkgSrc, 'lib'))) copyFileSync(path.join(pkgSrc, 'lib', file), path.join(nm, '@mychat', 'kernel-rp', 'lib', file))
  mod = await import(pathToFileURL(path.join(nm, '@mychat', 'kernel-rp', 'lib', 'index.js')).href)
  // `createUserMessage` lives in the bundled dsh-llm which is external-free; nothing else to link.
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

function card(overrides = {}) {
  return {
    id: 'c1',
    name: '艾琳',
    description: '森林里的游侠',
    personality: '冷静',
    scenario: '林间小屋',
    mes_example: '',
    first_mes: '你好',
    system_prompt: '',
    post_history_instructions: '',
    ...overrides,
  }
}

function makeFakeCtx({ chat, characters, state = { messages: [] }, warn = [] } = {}) {
  const handlers = {}
  let projection = null
  const services = { chat, characters }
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

function fakeChat({ conv = null, lorebooks = [], personas = [], global = null } = {}) {
  const patches = []
  return {
    patches,
    'tavern.getConversation': async (sessionId) => (typeof conv === 'function' ? conv(sessionId) : conv),
    'tavern.listLorebooks': async () => lorebooks,
    'tavern.listPersonas': async () => personas,
    'tavern.getGlobal': async () => global,
    'tavern.patchConversation': async (sessionId, patch) => {
      patches.push({ sessionId, patch })
      return {}
    },
  }
}

function payload(overrides = {}) {
  return {
    agent: { session: { id: 'mc-tavern-1', header: { agentPreset: 'mychat-tavern' } } },
    turn: 1,
    step: 1,
    signal: { aborted: false },
    messages: [{ role: 'user', content: [{ type: 'text', text: '我推开门' }], source: { kind: 'user' } }],
    ...overrides,
  }
}

const enterDecision = () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: 'claimed' }], source: { kind: 'user' } }] })
const next = async () => enterDecision()

test('rp integration: apply() registers the history projection and an agent/pre-step listener', { skip }, () => {
  const { ctx, handlers, getProjection } = makeFakeCtx({ chat: fakeChat() })
  mod.apply(ctx)
  assert.equal(typeof handlers['agent/pre-step'], 'function')
  const def = getProjection()
  assert.equal(def.key, 'mychatRpHistory')
  assert.equal(def.stateVersion, 1)
  assert.deepEqual(def.init(), { messages: [] })
})

test('rp integration: history projection folds user/assistant text, skips runtime-context and own injections, caps at 64', { skip }, () => {
  const { ctx, getProjection } = makeFakeCtx({ chat: fakeChat() })
  mod.apply(ctx)
  const def = getProjection()
  let state = def.init()
  state = def.apply(state, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } } })
  state = def.apply(state, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'runtime' }], source: { kind: 'runtime-context' } } })
  state = def.apply(state, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'rp injection' }], source: { kind: 'mychat-rp' } } })
  state = def.apply(state, { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'hmm' }, { type: 'text', text: '欢迎' }] } } })
  state = def.apply(state, { type: 'turn/start', data: { turn: 2 } })
  assert.deepEqual(state.messages, [{ role: 'user', content: '你好' }, { role: 'assistant', content: '欢迎' }])
  for (let i = 0; i < 80; i++) {
    state = def.apply(state, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: `m${i}` }], source: { kind: 'user' } } })
  }
  assert.equal(state.messages.length, 64)
  assert.equal(state.messages.at(-1).content, 'm79')
  assert.equal(state.messages[0].content, 'm16')
})

test('rp integration: pre-step injects one mychat-rp snapshot built from the tavern record, card, persona and lorebook', { skip }, async () => {
  const conv = {
    id: 'conv-1',
    character_id: 'c1',
    persona_id: 'p1',
    summary: '之前的摘要',
    pinned: '钉住',
    lorebookIds: ['lb-conv'],
    variables: { mood: '紧张' },
  }
  const chat = fakeChat({
    conv,
    lorebooks: [{ id: 'lb-conv', entries: [{ keys: ['月亮'], content: '月亮是银色的' }] }],
    personas: [{ id: 'p1', name: '旅人', description: '路过的旅人' }],
    global: { schemaVersion: 1, activePersonaId: null, enabledLorebookIds: [], globalLorebook: null },
  })
  const characters = { 'characters.get': async (id) => (id === 'c1' ? card({ system_prompt: '扮演{{char}},面对{{user}}。' }) : null) }
  const state = { messages: [{ role: 'user', content: '月亮升起来了' }, { role: 'assistant', content: '嗯' }] }
  const { ctx, handlers, warn } = makeFakeCtx({ chat, characters, state })
  mod.apply(ctx)
  const decision = await handlers['agent/pre-step'](payload(), next)
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 2)
  const injected = decision.messages[1]
  assert.equal(injected.role, 'user')
  assert.equal(injected.source.kind, 'mychat-rp')
  assert.equal(injected.source.form, 'snapshot')
  assert.equal(injected.source.sections[0].name, 'mychat-rp')
  const text = injected.content[0].text
  assert.ok(text.includes('扮演艾琳,面对旅人。'))
  assert.ok(text.includes('【我的身份】\nYou are 旅人. 路过的旅人'))
  assert.ok(text.includes('【钉住】\n钉住'))
  assert.ok(text.includes('月亮是银色的'))
  assert.ok(text.includes('【对话摘要】\n之前的摘要'))
  assert.equal(injected.source.sections[0].text, text)
  const receipt = injected.source.injections[0]
  assert.equal(receipt.plugin, 'kernel-rp')
  assert.equal(receipt.kind, 'rp')
  assert.ok(receipt.bytes <= 8192)
  assert.equal(receipt.bytes, new TextEncoder().encode(text).length)
  assert.equal(receipt.truncated, false)
  assert.equal(chat.patches.length, 0, 'no conversation patch when nothing timed changed')
  assert.deepEqual(warn, [])
})

test('rp integration: group chat advances the auto speaker queue and patches the conversation', { skip }, async () => {
  const conv = {
    id: 'group-1',
    character_id: 'c1',
    groupCharIds: ['c1', 'c2'],
    activeCharId: 'c1',
    autoRespond: true,
    queueIndex: 0,
    persona_id: '',
  }
  const chat = fakeChat({ conv })
  const characters = {
    'characters.get': async (id) => (id === 'c1' ? card({ id: 'c1', name: '甲' }) : id === 'c2' ? card({ id: 'c2', name: '乙' }) : null),
  }
  const { ctx, handlers } = makeFakeCtx({ chat, characters, state: { messages: [] } })
  mod.apply(ctx)
  const agent = { session: { id: 'mc-tavern-group', header: { agentPreset: 'mychat-tavern' } } }
  const decision = await handlers['agent/pre-step'](payload({ agent }), next)
  const injected = decision.messages[1]
  assert.ok(injected.content[0].text.includes('### 甲'))
  assert.ok(injected.content[0].text.includes('### 乙'))
  assert.ok(injected.content[0].text.includes('这一轮轮到 甲 发言'))
  assert.equal(injected.source.injections[0].kind, 'group')
  assert.equal(injected.source.injections[0].speaker, '甲')
  assert.deepEqual(chat.patches, [{ sessionId: 'mc-tavern-group', patch: { queueIndex: 1, activeCharId: 'c2' } }])
})

test('rp integration: sessions outside preset mychat-tavern (or later steps / rejected decisions) pass through untouched', { skip }, async () => {
  const chat = fakeChat({ conv: { character_id: 'c1' } })
  const { ctx, handlers } = makeFakeCtx({ chat, characters: { 'characters.get': async () => card() } })
  mod.apply(ctx)
  const workPayload = payload({ agent: { session: { id: 'mc-work-1', header: { agentPreset: 'mychat-work' } } } })
  assert.deepEqual(await handlers['agent/pre-step'](workPayload, next), enterDecision())
  const step2 = await handlers['agent/pre-step'](payload({ step: 2 }), next)
  assert.equal(step2.messages.length, 1)
  const rejectNext = async () => ({ kind: 'reject' })
  assert.deepEqual(await handlers['agent/pre-step'](payload(), rejectNext), { kind: 'reject' })
  // session id prefix fallback: mc-tavern-* counts as tavern even without a header preset
  const legacy = payload({ agent: { session: { id: 'mc-tavern-legacy', header: {} } } })
  const injected = await handlers['agent/pre-step'](legacy, next)
  assert.equal(injected.messages.length, 2)
  assert.equal(injected.messages[1].source.kind, 'mychat-rp')
})

test('rp integration: missing kernel-chat or throwing services skip the injection and never block the turn', { skip }, async () => {
  // no chat service at all
  const a = makeFakeCtx({ chat: undefined })
  mod.apply(a.ctx)
  assert.deepEqual(await a.handlers['agent/pre-step'](payload(), next), enterDecision())
  // chat service without the agreed methods (W3 stub shape)
  const b = makeFakeCtx({ chat: { ping: () => ({ pong: true }) } })
  mod.apply(b.ctx)
  assert.deepEqual(await b.handlers['agent/pre-step'](payload(), next), enterDecision())
  // chat.getConversation throws → warning + untouched decision
  const throwing = makeFakeCtx({ chat: { 'tavern.getConversation': async () => { throw new Error('chat/storage-unavailable') } } })
  mod.apply(throwing.ctx)
  assert.deepEqual(await throwing.handlers['agent/pre-step'](payload(), next), enterDecision())
  assert.equal(throwing.warn.length, 1)
  assert.ok(throwing.warn[0].includes('kernel-rp: pre-step injection skipped'))
  // conversation exists but the card is missing → nothing injected, no warning
  const noCard = makeFakeCtx({ chat: fakeChat({ conv: { character_id: 'ghost' } }), characters: { 'characters.get': async () => null } })
  mod.apply(noCard.ctx)
  assert.deepEqual(await noCard.handlers['agent/pre-step'](payload(), next), enterDecision())
  assert.deepEqual(noCard.warn, [])
})

test('rp integration: timed lore state is written back through chat.tavern.patchConversation', { skip }, async () => {
  const conv = { id: 'conv-t', character_id: 'c1', persona_id: '', lorebookIds: ['lb'], timedLore: { stickyContents: [], cooldownLeft: {} } }
  const chat = fakeChat({ conv, lorebooks: [{ id: 'lb', entries: [{ keys: ['契约'], content: '契约之光', sticky: true, cooldown: 2 }] }] })
  const { ctx, handlers } = makeFakeCtx({ chat, characters: { 'characters.get': async () => card() } })
  mod.apply(ctx)
  const decision = await handlers['agent/pre-step'](payload({ messages: [{ role: 'user', content: [{ type: 'text', text: '契约' }], source: { kind: 'user' } }] }), next)
  assert.ok(decision.messages[1].content[0].text.includes('契约之光'))
  assert.equal(chat.patches.length, 1)
  assert.equal(chat.patches[0].sessionId, 'mc-tavern-1')
  assert.deepEqual(chat.patches[0].patch.timedLore, { stickyContents: ['契约之光'], cooldownLeft: { '契约之光': 2 } })
})

test('rp integration: lookupCharacter falls back to $MYCHAT_DATA_ROOT/files/characters/<id>.json and rejects traversal', { skip }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5e-rpdata-'))
  const prev = process.env.MYCHAT_DATA_ROOT
  try {
    mkdirSync(path.join(root, 'files', 'characters'), { recursive: true })
    writeFileSync(path.join(root, 'files', 'characters', 'c-file.json'), JSON.stringify({ id: 'c-file', name: '文件角色', description: '来自磁盘' }))
    mkdirSync(path.join(root, 'files', 'presets'), { recursive: true })
    writeFileSync(path.join(root, 'files', 'presets', 'p1.json'), JSON.stringify({ id: 'p1', name: '预设1', template: 'T1 {{char}}', enabled: true }))
    writeFileSync(path.join(root, 'files', 'presets', 'p2.json'), JSON.stringify({ id: 'p2', name: '预设2', template: 'T2', enabled: false }))
    writeFileSync(path.join(root, 'files', 'presets', 'roster-index.json'), JSON.stringify({ groupOrder: ['g'], entryOrder: {} }))
    process.env.MYCHAT_DATA_ROOT = root
    const loaded = await mod.lookupCharacter({ get: () => undefined }, 'c-file')
    assert.equal(loaded.name, '文件角色')
    assert.equal(loaded.system_prompt, '')
    assert.equal(loaded.personality, '')
    assert.equal(await mod.lookupCharacter({ get: () => undefined }, 'missing'), null)
    assert.equal(await mod.lookupCharacter({ get: () => undefined }, '../c-file'), null)
    assert.equal(await mod.lookupCharacter({ get: () => undefined }, 'a/b'), null)
    const presets = mod.loadPresetFiles(root)
    assert.deepEqual(presets.presets.map((p) => p.id), ['p1', 'p2'])
    assert.deepEqual(presets.rosterIndex, { groupOrder: ['g'], entryOrder: {} })
    assert.deepEqual(mod.loadPresetFiles(undefined), { presets: [], rosterIndex: null })
    assert.deepEqual(mod.loadPresetFiles(path.join(root, 'nope')), { presets: [], rosterIndex: null })
  } finally {
    if (prev === undefined) delete process.env.MYCHAT_DATA_ROOT
    else process.env.MYCHAT_DATA_ROOT = prev
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})
