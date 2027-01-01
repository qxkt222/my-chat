// @mychat/kernel-rp — unit tests for the dependency-free role-play engine (lib/pure.js), ported from
// v0.5.0 src/lib/rp-prompt/* + stores/tavern/{assembly,prompt}.ts plus the 0.6.0 DSH injection assembly.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const core = await import(pathToFileURL(path.join(here, '..', 'lib', 'pure.js')).href)
const {
  swapVars,
  resolveVarMacros,
  compileRegex,
  deterministicHit,
  collectLorebookTextWithTimed,
  collectLorebookText,
  assembleRoster,
  buildRpSystemParts,
  buildRpSystemPrompt,
  buildGroupSystemParts,
  injectDepthPrompt,
  injectAuthorNote,
  assembleApiMessages,
  resolveConversationVars,
  mergeTimedLore,
  buildAttachmentBlock,
  collectLorebooks,
  capSections,
  truncateUtf8,
  fnv1aHex,
  buildRpInjection,
  nextGroupQueue,
  buildInjectionMetaEvent,
  buildInjectedSource,
  messageText,
  claimedInputText,
  RP_INJECTION_MAX_BYTES,
  RP_INJECTION_SOURCE_KIND,
} = core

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

function persona(overrides = {}) {
  return { id: 'p1', name: '旅人', description: '自称路过的旅人', ...overrides }
}

test('rp: swapVars replaces macros iteratively (nested references) and bounds self-reference', () => {
  assert.equal(swapVars('{{char}} 与 {{user}}', { char: '艾琳', user: '旅人' }), '艾琳 与 旅人')
  // description references {{user}} which appears later in the var map: iteration resolves it
  const vars = { char: '艾琳', user: '旅人', description: '{{char}} 对 {{user}} 说' }
  assert.equal(swapVars('{{description}}', vars), '艾琳 对 旅人 说')
  // self-referential value must terminate (max 5 passes)
  const loop = swapVars('{{a}}', { a: '{{a}}x' })
  assert.equal(loop, '{{a}}xxxxx')
  assert.equal(swapVars('no macros', { a: 'b' }), 'no macros')
})

test('rp: resolveVarMacros supports {{var::x}} / {{getvar::x}} and blanks undefined variables', () => {
  assert.equal(resolveVarMacros('好感={{var::affinity}} 地点={{getvar::place}} 缺={{var::none}}', { affinity: '7', place: '酒馆' }), '好感=7 地点=酒馆 缺=')
  assert.equal(resolveVarMacros('x', undefined), 'x')
  assert.equal(resolveVarMacros('x', {}), 'x')
  assert.equal(resolveVarMacros('{{var:: }}', { '': 'z' }), '')
  assert.equal(resolveVarMacros('{{var::}}', { '': 'z' }), '{{var::}}') // empty name does not match the macro grammar
})

test('rp: collectLorebookTextWithTimed activates constant/keyword entries by insertion_order within budget', () => {
  const book = {
    entries: [
      { keys: ['龙'], content: '龙之设定', insertion_order: 20 },
      { keys: ['不会出现'], content: '不该出现' },
      { keys: [], content: '常驻设定', constant: true, insertion_order: 10 },
      { keys: ['龙'], content: '禁用的龙', enabled: false },
      { keys: ['龙'], content: '超预算条目', insertion_order: 30 },
    ],
    token_budget: 10,
  }
  const result = collectLorebookTextWithTimed([book], [{ role: 'user', content: '我看见了龙' }], '继续前进')
  assert.equal(result.text, '【世界书 / 世界观设定】\n常驻设定\n\n龙之设定')
  assert.equal(collectLorebookText([book], [{ role: 'user', content: '龙' }], ''), result.text)
})

test('rp: lorebook selective/secondary keys, min_activations, whole words and case sensitivity', () => {
  const book = {
    entries: [
      { keys: ['火'], keyssecondary: ['魔法'], selective: true, content: '火焰魔法' },
      { keys: ['火'], selective: true, content: '普通火' },
      { keys: ['龙'], min_activations: 3, content: '三龙聚首' },
      { keys: ['Dragon'], match_whole_words: true, content: '巨龙降临' },
      { keys: ['Secret'], case_sensitive: true, content: '大写秘闻' },
    ],
  }
  const both = collectLorebookTextWithTimed([book], [], '火 魔法').text
  assert.ok(both.includes('火焰魔法'))
  assert.ok(both.includes('普通火'))
  const fireOnly = collectLorebookTextWithTimed([book], [], '只有火').text
  assert.ok(!fireOnly.includes('火焰魔法'))
  assert.ok(fireOnly.includes('普通火'))
  assert.ok(!collectLorebookTextWithTimed([book], [], '龙 龙').text.includes('三龙聚首'))
  assert.ok(collectLorebookTextWithTimed([book], [], '龙 龙 龙').text.includes('三龙聚首'))
  assert.ok(collectLorebookTextWithTimed([book], [], 'a Dragon appears').text.includes('巨龙降临'))
  assert.ok(!collectLorebookTextWithTimed([book], [], 'dragons everywhere').text.includes('巨龙降临'))
  assert.ok(!collectLorebookTextWithTimed([book], [], 'the secret').text.includes('大写秘闻'))
  assert.ok(collectLorebookTextWithTimed([book], [], 'the Secret').text.includes('大写秘闻'))
})

test('rp: lorebook regex keywords compile safely and bad patterns fall back to literal matching', () => {
  assert.equal(compileRegex('[', 'i'), null)
  assert.ok(compileRegex('dr(a|o)gon', 'i') instanceof RegExp)
  assert.equal(compileRegex('x'.repeat(501), ''), null)
  const book = {
    entries: [
      { keys: ['dra(gon|ke)'], regex: true, content: '正则命中' },
      { keys: ['[bad'], regex: true, content: '坏正则字面量命中' },
    ],
  }
  const hit = collectLorebookTextWithTimed([book], [], 'a DRAGON flies').text
  assert.ok(hit.includes('正则命中'))
  const literal = collectLorebookTextWithTimed([book], [], 'text with [bad inside').text
  assert.ok(literal.includes('坏正则字面量命中'))
})

test('rp: lorebook recursion pulls chained entries (max 2 rounds) and probability is deterministic', () => {
  const book = {
    entries: [
      { keys: ['起点'], content: '甲', recursive: true },
      { keys: ['甲'], content: '乙', recursive: true },
      { keys: ['乙'], content: '丙', recursive: true },
    ],
  }
  const text = collectLorebookTextWithTimed([book], [], '起点').text
  assert.ok(text.includes('甲'))
  assert.ok(text.includes('乙'))
  assert.ok(!text.includes('丙'))
  assert.equal(deterministicHit('same', 100), true)
  assert.equal(deterministicHit('same', 0), false)
  assert.equal(deterministicHit('same', 50), deterministicHit('same', 50))
  const probed = collectLorebookTextWithTimed([{ entries: [{ keys: ['骰子'], content: '零概率', probability: 0 }] }], [], '骰子').text
  assert.equal(probed, '')
})

test('rp: timed lore — sticky entries persist, cooldowns tick down and suppress entries while cooling', () => {
  const book = {
    entries: [
      { keys: ['契约'], content: '契约之光', sticky: true, cooldown: 2 },
      { keys: ['风暴'], content: '风暴将至' },
    ],
  }
  const first = collectLorebookTextWithTimed([book], [], '契约 风暴')
  assert.deepEqual(first.stickyHits, ['契约之光'])
  assert.deepEqual(first.cooldownHits, { '契约之光': 2 })
  assert.ok(first.text.includes('契约之光'))
  assert.ok(first.text.includes('风暴将至'))
  const timed = mergeTimedLore(undefined, first)
  assert.deepEqual(timed, { stickyContents: ['契约之光'], cooldownLeft: { '契约之光': 2 } })
  // next turn: sticky entry stays (constant), the original keyword entry is suppressed by cooldown → only once
  const second = collectLorebookTextWithTimed([book], [], '契约')
  const merged = mergeTimedLore(timed, second)
  const third = collectLorebookTextWithTimed([book], [], '契约', merged)
  // after two decrements the cooldown is gone and the keyword entry hits again alongside the sticky copy (deduped by content)
  assert.ok(third.text.includes('契约之光'))
  assert.equal(third.text.split('契约之光').length - 1, 1)
})

test('rp: scan_depth 0 scans only the current input (never the history)', () => {
  const book = { scan_depth: 0, entries: [{ keys: ['旧事'], content: '历史命中' }, { keys: ['现在'], content: '当下命中' }] }
  const result = collectLorebookTextWithTimed([book], [{ role: 'user', content: '旧事' }], '现在')
  assert.ok(result.text.includes('当下命中'))
  assert.ok(!result.text.includes('历史命中'))
})

test('rp: assembleRoster uses only enabled===true entries ordered by group → order → id, independent of input order', () => {
  const presets = [
    { id: 'b2', template: 'B2', enabled: true, group: 'packB', order: 2 },
    { id: 'a2', template: 'A2', enabled: true, group: 'packA', order: 2 },
    { id: 'a1', template: 'A1', enabled: true, group: 'packA', order: 1 },
    { id: 'b1', template: 'B1', enabled: true, group: 'packB', order: 1 },
    { id: 'off', template: 'OFF', enabled: false, group: 'packA', order: 0 },
    { id: 'legacy', template: 'LEGACY', group: 'packA', order: 0 },
    { id: 'u', template: 'U', enabled: true },
    { id: 'z', template: 'Z', enabled: true, group: 'packC', order: 1 },
    { id: 'y', template: 'Y', enabled: true, group: 'packC', order: 1 },
  ]
  const index = { groupOrder: ['packB', 'packA'], entryOrder: {} }
  assert.equal(assembleRoster(presets, index), 'B1\n\nB2\n\nA1\n\nA2\n\nY\n\nZ\n\nU')
  assert.equal(assembleRoster([...presets].reverse(), index), 'B1\n\nB2\n\nA1\n\nA2\n\nY\n\nZ\n\nU')
  assert.equal(assembleRoster([{ id: 'x', template: 'X' }], index), '')
})

test('rp: buildRpSystemParts priority — card system_prompt > roster > single preset > fallback, with persona/post-history/base appended', () => {
  const withCard = buildRpSystemParts({
    card: card({ system_prompt: '你是{{char}},面对{{user}}。', post_history_instructions: '保持{{char}}口吻' }),
    persona: persona(),
    preset: [{ id: 'a', template: 'ROSTER', enabled: true }],
    baseSystemPrompt: '基础提示',
    lorebooks: [],
    recentMessages: [],
    currentInput: '你好',
    now: new Date(0),
  })
  assert.ok(withCard.stableSystem.startsWith('你是艾琳,面对旅人。'))
  assert.ok(withCard.stableSystem.includes('【我的身份】\nYou are 旅人. 自称路过的旅人'))
  assert.ok(withCard.stableSystem.includes('保持艾琳口吻'))
  assert.ok(withCard.stableSystem.endsWith('基础提示'))
  assert.ok(!withCard.stableSystem.includes('ROSTER'))

  const roster = buildRpSystemParts({ card: card(), persona: null, preset: [{ id: 'a', template: 'R1 {{char}}', enabled: true, group: 'g', order: 1 }], rosterIndex: { groupOrder: ['g'], entryOrder: {} }, baseSystemPrompt: 'BASE', lorebooks: [], recentMessages: [], currentInput: '' })
  assert.equal(roster.stableSystem, 'R1 艾琳\n\nBASE')
  assert.equal(roster.depthPrompt, undefined)

  const single = buildRpSystemParts({ card: card(), persona: null, preset: { id: 's', template: 'SINGLE {{user}}' }, lorebooks: [], recentMessages: [], currentInput: '' })
  assert.equal(single.stableSystem, 'SINGLE User')

  const fallback = buildRpSystemParts({ card: card(), persona: null, lorebooks: [], recentMessages: [], currentInput: '' })
  assert.ok(fallback.stableSystem.startsWith('你扮演 艾琳。森林里的游侠 冷静 林间小屋 与 User 对话'))
})

test('rp: depth prompt is active only once history reaches its depth and is macro-expanded', () => {
  const parts = buildRpSystemParts({
    card: card({ depth_prompt: { depth: 2, prompt: '提醒{{char}}' } }),
    lorebooks: [],
    recentMessages: [],
    currentInput: '',
  })
  assert.deepEqual(parts.depthPrompt, { depth: 2, prompt: '提醒艾琳' })
  const prompt = buildRpSystemPrompt({ card: card(), lorebooks: [], recentMessages: [], currentInput: '' })
  assert.ok(!prompt.includes('【深度提示词】'))
  const injected = injectDepthPrompt([{ role: 'system', content: 's' }, { role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' }], { depth: 1, prompt: 'P' }, 3)
  assert.deepEqual(injected.map((m) => m.role), ['system', 'user', 'system', 'assistant'])
  assert.equal(injected[2].content, '【深度提示词】\nP')
  assert.equal(injectDepthPrompt([{ role: 'system', content: 's' }], { depth: 5, prompt: 'P' }, 2).length, 1)
})

test('rp: author note and attachment block placement (prompt tail vs in_chat depth)', () => {
  const msgs = [{ role: 'system', content: 's' }, { role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' }, { role: 'user', content: 'u2' }]
  const tail = injectAuthorNote(msgs, { text: '别抢话' })
  assert.equal(tail.length, 5)
  assert.deepEqual(tail[3], { role: 'system', content: '【作者注】\n别抢话' })
  assert.equal(tail[4].content, 'u2')
  const inChat = injectAuthorNote(msgs, { text: '旁白', position: 'in_chat', depth: 1, role: 'user' })
  assert.deepEqual(inChat[2], { role: 'user', content: '旁白' })
  assert.equal(injectAuthorNote(msgs, { text: '   ' }).length, 4)
  assert.equal(injectAuthorNote(msgs, undefined), msgs)
  assert.equal(buildAttachmentBlock([{ name: '  ', content: 'x' }, { name: '设定集', content: '内容' }]), '【数据银行 / 聊天附件】\n--- 设定集 ---\n内容')
  assert.equal(buildAttachmentBlock([]), '')
})

test('rp: assembleApiMessages keeps the cache-friendly order; conversation vars only touch a copy', () => {
  const api = assembleApiMessages({
    stableSystem: 'SYS',
    pinned: '伏笔',
    history: [{ role: 'user', content: 'hi' }],
    lorebook: 'LORE',
    summary: 'SUM',
    attachmentBlock: 'ATT',
    userContent: '现在',
  })
  assert.deepEqual(api, [
    { role: 'system', content: 'SYS' },
    { role: 'system', content: '【钉住】\n伏笔' },
    { role: 'user', content: 'hi' },
    { role: 'system', content: 'LORE' },
    { role: 'system', content: '【对话摘要】\nSUM' },
    { role: 'system', content: 'ATT' },
    { role: 'user', content: '现在' },
  ])
  const original = [{ role: 'user', content: '好感 {{var::a}}' }]
  assert.equal(resolveConversationVars(original, { a: '3' })[0].content, '好感 3')
  assert.equal(original[0].content, '好感 {{var::a}}')
  assert.equal(resolveConversationVars(original, {})[0].content, '好感 {{var::a}}')
})

test('rp: collectLorebooks merges global, embedded and id-referenced books in the fixed order without duplicates', () => {
  const globalBook = { name: 'global', entries: [{ keys: [], content: 'g', constant: true }] }
  const embedded = { name: 'embedded', entries: [{ keys: [], content: 'e', constant: true }] }
  const b1 = { name: 'b1', entries: [] }
  const b2 = { name: 'b2', entries: [] }
  const list = collectLorebooks({
    globalLorebook: globalBook,
    card: { character_book: embedded, lorebookIds: ['b2'] },
    enabledIds: ['b1'],
    personaIds: ['b2'],
    convIds: [],
    byId: { b1, b2 },
  })
  assert.deepEqual(list.map((b) => b.name), ['global', 'embedded', 'b1', 'b2'])
})

test('rp: group build renders all member cards, merges member-embedded lorebooks and the speaker-queue hint', () => {
  const cards = [
    card({ id: 'a', name: '甲', description: '剑士', character_book: { entries: [{ keys: ['剑'], content: '剑社' }] } }),
    card({ id: 'b', name: '乙', description: '法师' }),
  ]
  const parts = buildGroupSystemParts({
    cards,
    persona: persona({ name: '向导', description: '带路的人' }),
    lorebooks: [],
    recentMessages: [],
    currentInput: '剑',
    summary: '摘要',
    queueCharName: '乙',
  })
  assert.ok(parts.stableSystem.includes('### 甲'))
  assert.ok(parts.stableSystem.includes('### 乙'))
  assert.ok(parts.stableSystem.includes('【我的身份】\nYou are 向导. 带路的人'))
  assert.ok(parts.stableSystem.includes('5. 这一轮轮到 乙 发言'))
  assert.ok(parts.stableSystem.includes('你是 向导 的对话对象'))
  assert.ok(parts.lorebook.includes('剑社'))
  assert.equal(parts.summary, '摘要')
})

test('rp: buildRpInjection folds every section into one ≤8KB snapshot with a receipt, in priority order', () => {
  const result = buildRpInjection({
    kind: 'single',
    card: card({ system_prompt: '卡片系统提示 {{char}}', depth_prompt: { depth: 1, prompt: '深度提醒' } }),
    persona: persona(),
    lorebooks: [{ entries: [{ keys: ['月亮'], content: '月亮是银色的' }] }],
    recentMessages: [{ role: 'user', content: '月亮' }],
    currentInput: '继续',
    conversation: {
      pinned: '钉住内容',
      summary: '之前发生过的事',
      note: '保持简洁',
      attachments: [{ name: '附件A', content: '资料内容' }],
      variables: { mood: '紧张' },
      timedLore: { stickyContents: [], cooldownLeft: {} },
    },
    now: new Date(0),
  })
  assert.ok(result.bytes <= RP_INJECTION_MAX_BYTES)
  assert.equal(result.truncated, false)
  const order = ['卡片系统提示 艾琳', '【钉住】\n钉住内容', '【深度提示词】\n深度提醒', '【世界书 / 世界观设定】', '月亮是银色的', '【对话摘要】\n之前发生过的事', '【数据银行 / 聊天附件】\n--- 附件A ---\n资料内容', '【作者注】\n保持简洁']
  let last = -1
  for (const marker of order) {
    const at = result.text.indexOf(marker)
    assert.ok(at > last, `section "${marker}" should appear in order`)
    last = at
  }
  assert.equal(result.receipt.plugin, 'kernel-rp')
  assert.equal(result.receipt.kind, 'rp')
  assert.deepEqual(result.receipt.sections, ['card-prompt', 'pinned', 'depth-prompt', 'lorebook', 'summary', 'attachments', 'note'])
  assert.equal(result.receipt.bytes, result.bytes)
  assert.equal(result.receipt.hash, fnv1aHex(result.text))
  assert.equal(result.receipt.truncated, false)
  assert.equal(result.receipt.lorebookHits, 1)
  assert.ok(result.nextTimedLore !== null)
})

test('rp: buildRpInjection hard-caps at 8KB (UTF-8), drops depth prompt before history is deep enough and expands var macros', () => {
  const huge = buildRpInjection({
    card: card({ system_prompt: '甲'.repeat(4000) + '{{char}}' }),
    lorebooks: [],
    recentMessages: [],
    currentInput: 'x',
    now: new Date(0),
  })
  assert.equal(huge.truncated, true)
  assert.ok(huge.bytes <= RP_INJECTION_MAX_BYTES)
  assert.ok(huge.text.endsWith('…[truncated]'))
  assert.equal(new TextEncoder().encode(huge.text).length <= RP_INJECTION_MAX_BYTES, true)
  assert.equal(huge.receipt.truncated, true)

  const shallow = buildRpInjection({
    card: card({ depth_prompt: { depth: 4, prompt: '太早出现' } }),
    lorebooks: [],
    recentMessages: [{ role: 'user', content: 'u1' }],
    currentInput: 'x',
    now: new Date(0),
  })
  assert.ok(!shallow.text.includes('深度提示词'))
  const deep = buildRpInjection({
    card: card({ depth_prompt: { depth: 2, prompt: '该出现了' } }),
    lorebooks: [],
    recentMessages: [{ role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' }, { role: 'user', content: 'u2' }],
    currentInput: 'x',
    now: new Date(0),
  })
  assert.ok(deep.text.includes('【深度提示词】\n该出现了'))

  const vars = buildRpInjection({
    card: card({ system_prompt: '心情={{var::mood}}' }),
    lorebooks: [],
    recentMessages: [],
    currentInput: 'x',
    conversation: { variables: { mood: '愉快' } },
    now: new Date(0),
  })
  assert.ok(vars.text.includes('心情=愉快'))

  const empty = buildRpInjection({ kind: 'single', card: null, lorebooks: [], recentMessages: [], currentInput: 'x' })
  assert.equal(empty.text, '')
  assert.equal(empty.bytes, 0)
  assert.equal(empty.receipt.bytes, 0)
})

test('rp: buildRpInjection group uses the speaker hint and buildRpInjection is deterministic for fixed now', () => {
  const input = {
    kind: 'group',
    cards: [card({ id: 'a', name: '甲' }), card({ id: 'b', name: '乙' })],
    speaker: '乙',
    lorebooks: [],
    recentMessages: [],
    currentInput: '开始',
    now: new Date(0),
  }
  const a = buildRpInjection(input)
  const b = buildRpInjection(input)
  assert.equal(a.text, b.text)
  assert.equal(a.receipt.hash, b.receipt.hash)
  assert.equal(a.receipt.kind, 'group')
  assert.equal(a.receipt.speaker, '乙')
  assert.deepEqual(a.receipt.sections, ['group'])
  assert.ok(a.text.includes('这一轮轮到 乙 发言'))
  const noCards = buildRpInjection({ kind: 'group', cards: [], lorebooks: [], recentMessages: [], currentInput: 'x' })
  assert.equal(noCards.text, '')
})

test('rp: nextGroupQueue rotates auto speakers with wrap-around and keeps the manual selection', () => {
  const ids = ['a', 'b', 'c']
  assert.deepEqual(nextGroupQueue({ groupCharIds: ids, autoRespond: true, queueIndex: 0 }), { speakerId: 'a', nextQueueIndex: 1, nextActiveCharId: 'b', speakerIndex: 0 })
  assert.deepEqual(nextGroupQueue({ groupCharIds: ids, autoRespond: true, queueIndex: 2 }), { speakerId: 'c', nextQueueIndex: 0, nextActiveCharId: 'a', speakerIndex: 2 })
  assert.deepEqual(nextGroupQueue({ groupCharIds: ids, autoRespond: true, queueIndex: -1 }), { speakerId: 'c', nextQueueIndex: 0, nextActiveCharId: 'a', speakerIndex: 2 })
  assert.deepEqual(nextGroupQueue({ groupCharIds: ids, autoRespond: false, activeCharId: 'b', queueIndex: 0 }), { speakerId: 'b', nextQueueIndex: 0, nextActiveCharId: 'b', speakerIndex: 1 })
  assert.deepEqual(nextGroupQueue({ groupCharIds: ids, autoRespond: false, activeCharId: 'ghost' }), { speakerId: 'a', nextQueueIndex: 0, nextActiveCharId: 'a', speakerIndex: 0 })
  assert.deepEqual(nextGroupQueue({ groupCharIds: [] }), { speakerId: null, nextQueueIndex: 0, nextActiveCharId: null, speakerIndex: -1 })
})

test('rp: receipt helpers — injected source shape, message-meta extraction, messageText and claimedInputText', () => {
  const built = buildRpInjection({ card: card({ system_prompt: 'SYS' }), lorebooks: [], recentMessages: [], currentInput: 'x', now: new Date(0) })
  const source = buildInjectedSource(built.receipt, built.text)
  assert.equal(source.kind, RP_INJECTION_SOURCE_KIND)
  assert.equal(source.form, 'snapshot')
  assert.deepEqual(source.sections, [{ name: RP_INJECTION_SOURCE_KIND, text: built.text }])
  assert.deepEqual(source.injections, [built.receipt])

  const meta = buildInjectionMetaEvent({ messageId: 'm1', kind: 'tavern', receipt: built.receipt, now: new Date(0), turn: 2, step: 1 })
  assert.equal(meta.v, 1)
  assert.equal(meta.kind, 'tavern')
  assert.equal(meta.messageId, 'm1')
  assert.equal(meta.tokenCount, 0)
  assert.equal(meta.timeParsed, true)
  assert.equal(meta.turn, 2)
  assert.equal(meta.legacyTimestamp, '1970-01-01T00:00:00.000Z')
  assert.deepEqual(meta.injections, [built.receipt])

  assert.equal(messageText({ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'b' }] }), 'ab')
  assert.equal(messageText({ content: 'plain' }), 'plain')
  assert.equal(messageText(null), '')
  const claimed = claimedInputText([
    { role: 'user', content: [{ type: 'text', text: '玩家输入' }], source: { kind: 'user' } },
    { role: 'user', content: [{ type: 'text', text: 'runtime' }], source: { kind: 'runtime-context' } },
    { role: 'user', content: [{ type: 'text', text: 'injected' }], source: { kind: 'mychat-rp' } },
    { role: 'assistant', content: [{ type: 'text', text: 'assistant' }] },
  ])
  assert.equal(claimed, '玩家输入')
  assert.equal(claimedInputText(undefined), '')
})

test('rp: capSections / truncateUtf8 never split surrogate pairs and enforce the byte budget', () => {
  const emoji = '🎮'
  assert.equal(truncateUtf8(emoji.repeat(3), 5).text, emoji) // 4-byte emoji + 4 would exceed 5
  assert.equal(truncateUtf8('abc', 5).truncated, false)
  assert.equal(truncateUtf8('abc', 0).text, '')
  const capped = capSections(
    [
      { kind: 'card-prompt', text: 'A'.repeat(60) },
      { kind: 'lorebook', text: 'B'.repeat(200) },
      { kind: 'summary', text: 'C'.repeat(50) },
    ],
    120
  )
  assert.equal(capped.truncated, true)
  assert.ok(capped.bytes <= 120)
  assert.deepEqual(capped.included, ['card-prompt', 'lorebook'])
  assert.ok(capped.text.includes('…[truncated]'))
  assert.equal(capped.text.includes('CCC'), false)
})
