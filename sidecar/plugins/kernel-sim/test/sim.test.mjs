// @mychat/kernel-sim — unit tests for the dependency-free simulation engine (lib/pure.js), ported from
// v0.5.0 src/lib/sim-prompt.ts + stores/useSimulationStore/{after,constants,defaults}.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const core = await import(pathToFileURL(path.join(here, '..', 'lib', 'pure.js')).href)
const {
  normalizeSimDefaults,
  DEFAULT_SIM_DEFAULTS,
  pacingRule,
  typeRule,
  stateUpdateRule,
  buildStateBlock,
  buildSimSystemParts,
  buildSimSystemPrompt,
  parseTimelineLines,
  parseStateText,
  parseStateTable,
  parseTimeLabel,
  rollDice,
  extractJsonObject,
  applyStateSyncJson,
  applyInlinePostTurn,
  planAfterTurn,
  buildSimInjection,
  buildSimInjectedSource,
  timeStepPrompt,
  planAutoRounds,
  buildSimTranscript,
  simMessageText,
  STATE_SYNC_SYSTEM_PROMPT,
  CONTINUE_PROMPT,
  LAZY_SYNC_INTERVAL,
  SUMMARIZE_THRESHOLD,
  ANCHOR_INTERVAL,
  SIM_INJECTION_MAX_BYTES,
  SIM_INJECTION_SOURCE_KIND,
} = core

function conv(overrides = {}) {
  return {
    id: 'sim-1',
    type: 'story',
    stateMode: 'text',
    pacing: 'turn',
    stateUpdate: 'every',
    autoRounds: 3,
    setup: '剑与魔法的世界',
    worldState: '',
    stateTable: {},
    timeLabel: '',
    timeline: [],
    ...overrides,
  }
}

test('sim: normalizeSimDefaults picks safe enums, clamps autoRounds to 1..10 and falls back on junk', () => {
  assert.deepEqual(normalizeSimDefaults(null), DEFAULT_SIM_DEFAULTS)
  assert.deepEqual(normalizeSimDefaults({ type: 'tactical', stateMode: 'table', pacing: 'time', stateUpdate: 'inline', autoRounds: '7', setup: 's' }), {
    type: 'tactical',
    stateMode: 'table',
    pacing: 'time',
    stateUpdate: 'inline',
    autoRounds: 7,
    setup: 's',
  })
  assert.equal(normalizeSimDefaults({ autoRounds: 99 }).autoRounds, 10)
  assert.equal(normalizeSimDefaults({ autoRounds: 0 }).autoRounds, 3)
  assert.equal(normalizeSimDefaults({ autoRounds: 'x' }).autoRounds, 3)
  assert.equal(normalizeSimDefaults({ type: 'chess', pacing: 'teleport' }).type, 'story')
  assert.equal(normalizeSimDefaults({ pacing: 'teleport' }).pacing, 'turn')
  assert.equal(normalizeSimDefaults({ setup: 123 }).setup, '')
})

test('sim: typeRule / pacingRule / stateUpdateRule cover every mode and fall back safely', () => {
  assert.ok(typeRule('story').includes('【剧情推演】'))
  assert.ok(typeRule('sandbox').includes('【世界沙盒】'))
  assert.ok(typeRule('tactical').includes('【战术行动】'))
  assert.equal(typeRule('unknown'), typeRule('story'))
  assert.ok(pacingRule('turn').includes('回合制'))
  assert.ok(pacingRule('time').includes('时间步进'))
  assert.ok(pacingRule('auto').includes('自动连续推演'))
  assert.equal(pacingRule('x'), pacingRule('turn'))
  assert.ok(stateUpdateRule('inline', 'table').includes('【状态表】'))
  assert.ok(stateUpdateRule('inline', 'text').includes('【状态】段'))
  assert.equal(stateUpdateRule('every', 'text'), '')
  assert.equal(stateUpdateRule('lazy', 'table'), '')
  assert.equal(stateUpdateRule('inline', 'none'), stateUpdateRule('inline', 'text'))
})

test('sim: buildStateBlock renders time + worldState (text), filtered stateTable (table) or time only (none)', () => {
  assert.equal(buildStateBlock(conv({ timeLabel: '第 3 天', worldState: ' 战争爆发 ', stateMode: 'text' })), '【当前时间】第 3 天\n\n【世界状态】\n战争爆发')
  assert.equal(buildStateBlock(conv({ stateMode: 'table', stateTable: { 兵力: '5000', 士气: '高昂', 空: '  ' } })), '【状态表】\n兵力: 5000\n士气: 高昂')
  assert.equal(buildStateBlock(conv({ stateMode: 'table', stateTable: { 空: '' } })), '')
  assert.equal(buildStateBlock(conv({ stateMode: 'none', timeLabel: '秋', worldState: 'ignored', stateTable: { a: 'b' } })), '【当前时间】秋')
  assert.equal(buildStateBlock(conv()), '')
})

test('sim: buildSimSystemParts expands {{time}}/{{world_state}}/{{setup}} macros in setup and appends pinned/anchor/pacing/observer/format', () => {
  const parts = buildSimSystemParts({
    conv: conv({
      type: 'sandbox',
      stateMode: 'table',
      stateTable: { 人口: '100' },
      timeLabel: '第 1 年',
      setup: '世界:{{time}} 局面:{{world_state}}',
      pinned: '主角不会死',
      anchor: '王国已覆灭',
      pacing: 'time',
      observerMode: true,
      stateUpdate: 'inline',
      summary: '  摘要  ',
      note: '简短',
    }),
  })
  assert.ok(parts.stableSystem.includes('【世界设定】\n世界:第 1 年 局面:【当前时间】第 1 年\n\n【状态表】\n人口: 100'))
  assert.ok(!parts.stableSystem.includes('{{'))
  assert.ok(parts.stableSystem.includes('【钉住】\n主角不会死'))
  assert.ok(parts.stableSystem.includes('【既定事实锚点】\n王国已覆灭'))
  assert.ok(parts.stableSystem.includes('节奏:时间步进'))
  assert.ok(parts.stableSystem.includes('旁观模式'))
  assert.ok(parts.stableSystem.includes('【输出格式要求】'))
  assert.equal(parts.stateBlock, '【当前时间】第 1 年\n\n【状态表】\n人口: 100')
  assert.equal(parts.summary, '摘要')
  assert.equal(parts.note, '简短')
  // order: type rule → setup → pinned → anchor → pacing → observer → update rule
  const order = ['【世界沙盒】', '【世界设定】', '【钉住】', '【既定事实锚点】', '节奏:时间步进', '旁观模式', '【输出格式要求】']
  let last = -1
  for (const marker of order) {
    const at = parts.stableSystem.indexOf(marker)
    assert.ok(at > last, `marker ${marker} out of order`)
    last = at
  }
  const empty = buildSimSystemParts({ conv: conv({ setup: '', updateRule: undefined }) })
  assert.ok(empty.stableSystem.includes('(未填写,请基于玩家后续输入自然建立世界观)'))
  assert.equal(empty.note, '')
})

test('sim: buildSimSystemPrompt concatenates stable + state block + summary', () => {
  const prompt = buildSimSystemPrompt({ conv: conv({ timeLabel: '第 2 天', worldState: '平静', summary: '历史梗概' }) })
  assert.ok(prompt.startsWith(typeRule('story')))
  assert.ok(prompt.includes('【当前时间】第 2 天\n\n【世界状态】\n平静'))
  assert.ok(prompt.endsWith('【对话摘要】\n历史梗概'))
})

test('sim: parseTimelineLines recognizes [时间线]/[时间]/[事件]/[里程碑]/[日志] and bullet forms', () => {
  const text = [
    '正文段落。',
    '[时间线] 第 2 天:城堡陷落',
    '[里程碑] 第 3 天：国王加冕',
    '[日志] 第 4 天:粮草耗尽',
    '- 事件: 商队抵达',
    '[事件] 无时间的孤立事件',
    '时间: 第 5 天:边境冲突',
  ].join('\n')
  const lines = parseTimelineLines(text, '初始')
  assert.deepEqual(lines, [
    { time: '第 2 天', event: '城堡陷落' },
    { time: '第 3 天', event: '国王加冕', kind: 'milestone' },
    { time: '第 4 天', event: '粮草耗尽', kind: 'log' },
    { time: '初始', event: '商队抵达' },
    { time: '初始', event: '无时间的孤立事件' },
    { time: '第 5 天', event: '边境冲突' },
  ])
  assert.deepEqual(parseTimelineLines('没有时间线', 'X'), [])
})

test('sim: parseStateText / parseStateTable extract bracketed blocks with tolerant separators', () => {
  const reply = '一段叙事。\n【状态】\n世界陷入混乱。\n各方蠢蠢欲动。\n【状态表】\n兵力: 500\n士气：高昂\n粮草 = 充足\n空值 = \n\n[时间线] 第 1 天:开局'
  assert.equal(parseStateText(reply), '世界陷入混乱。\n各方蠢蠢欲动。')
  assert.equal(parseStateText(reply.replace('【状态表】', '【其他】')), '世界陷入混乱。\n各方蠢蠢欲动。')
  assert.equal(parseStateText('没有状态'), null)
  assert.deepEqual(parseStateTable(reply), { 兵力: '500', 士气: '高昂', 粮草: '充足' })
  assert.equal(parseStateTable('【状态表】\n没有可解析的行'), null)
  assert.equal(parseStateTable('没有状态表'), null)
})

test('sim: parseTimeLabel prefers 【当前时间】 then the first fresh timeline entry then the fallback', () => {
  assert.equal(parseTimeLabel('【当前时间】第 7 天\n[时间线] 第 6 天:x', '第 5 天'), '第 7 天')
  assert.equal(parseTimeLabel('[时间线] 第 9 天:大事', '第 5 天'), '第 9 天')
  assert.equal(parseTimeLabel('[时间线] 第 5 天:同一天', '第 5 天'), '第 5 天')
  assert.equal(parseTimeLabel('无信息', '第 5 天'), '第 5 天')
})

test('sim: rollDice is deterministic with an injected rng and formats pass/fail by threshold', () => {
  const hit = rollDice('D100', 65, () => 0.64)
  assert.deepEqual(hit, { dice: 'D100', roll: 65, threshold: 65, pass: true, text: '🎲 [D100] 65 ≥ 65 → 成功' })
  const miss = rollDice('d20', 15, () => 0)
  assert.deepEqual(miss, { dice: 'D20', roll: 1, threshold: 15, pass: false, text: '🎲 [D20] 1 < 15 → 失败' })
  const open = rollDice('D6', null, () => 0.9999999)
  assert.deepEqual(open, { dice: 'D6', roll: 6, threshold: null, pass: null, text: '🎲 [D6] 6' })
  assert.equal(rollDice('weird', undefined, () => 0).dice, 'WEIRD')
  assert.equal(rollDice('', undefined, () => 0.5).dice, '') // no digits → 20 sides
  assert.equal(rollDice('', undefined, () => 0.999).roll, 20)
})

test('sim: extractJsonObject strips ```json fences and surrounding prose; rejects arrays/garbage', () => {
  assert.deepEqual(extractJsonObject('```json\n{"world_state":"平静","table":{"兵":"1"},"time":"第2天","event":"停战"}\n```'), {
    world_state: '平静',
    table: { 兵: '1' },
    time: '第2天',
    event: '停战',
  })
  assert.deepEqual(extractJsonObject('前缀说明 {"a":1} 后缀'), { a: 1 })
  assert.equal(extractJsonObject('no json here'), null)
  assert.equal(extractJsonObject('[1,2,3]'), null)
  assert.equal(extractJsonObject('{broken'), null)
  assert.equal(extractJsonObject(''), null)
})

test('sim: applyStateSyncJson merges world_state/table/time/event and returns null when nothing usable', () => {
  const before = conv({ timeline: [{ time: '第 1 天', event: '开局' }], timeLabel: '第 1 天' })
  const patch = applyStateSyncJson(before, { world_state: ' 紧张 ', table: { 兵力: 500, 状态: { a: 1 }, 空: '' }, time: '第 3 天', event: '决战' })
  assert.deepEqual(patch, {
    stateSyncCount: 0,
    worldState: '紧张',
    stateTable: { 兵力: '500', 状态: '{"a":1}' },
    timeLabel: '第 3 天',
    timeline: [{ time: '第 1 天', event: '开局' }, { time: '第 3 天', event: '决战' }],
  })
  assert.equal(applyStateSyncJson(before, null), null)
  assert.equal(applyStateSyncJson(before, {}), null)
  assert.equal(applyStateSyncJson(before, { world_state: '   ', table: {} }), null)
  const eventOnly = applyStateSyncJson(before, { event: '小事' })
  assert.deepEqual(eventOnly, { stateSyncCount: 0, timeline: [{ time: '第 1 天', event: '开局' }, { time: '第 1 天', event: '小事' }] })
})

test('sim: applyInlinePostTurn updates time/worldState (text) or stateTable (table) + timeline only in inline mode', () => {
  const reply = '叙事。\n【状态】\n新世界局面。\n【状态表】\n兵力: 10\n[时间线] 第 2 天:战斗\n[里程碑] 第 3 天:胜利'
  const textPatch = applyInlinePostTurn(conv({ stateUpdate: 'inline', stateMode: 'text', timeLabel: '第 1 天' }), reply)
  assert.equal(textPatch.worldState, '新世界局面。')
  assert.equal(textPatch.timeLabel, '第 2 天')
  assert.deepEqual(textPatch.timeline, [{ time: '第 2 天', event: '战斗' }, { time: '第 3 天', event: '胜利', kind: 'milestone' }])
  assert.equal('stateTable' in textPatch, false)
  const tablePatch = applyInlinePostTurn(conv({ stateUpdate: 'inline', stateMode: 'table', timeLabel: '第 1 天' }), reply)
  assert.deepEqual(tablePatch.stateTable, { 兵力: '10' })
  assert.equal('worldState' in tablePatch, false)
  assert.equal(applyInlinePostTurn(conv({ stateUpdate: 'inline', stateMode: 'none' }), reply).worldState, undefined)
  assert.equal(applyInlinePostTurn(conv({ stateUpdate: 'every' }), reply), null)
  assert.equal(applyInlinePostTurn(conv({ stateUpdate: 'inline' }), ''), null)
  assert.equal(applyInlinePostTurn(conv({ stateUpdate: 'inline' }), '没有标记的回复'), null)
})

test('sim: planAfterTurn(' + "'every'" + ') raises stateSyncDue and threshold flags for anchor/summary', () => {
  const fresh = planAfterTurn(conv({ stateUpdate: 'every', anchor_msg_count: 0, summary_msg_count: 0 }), { messageCount: 4 })
  assert.deepEqual(fresh.patch, { stateSyncDue: true })
  assert.deepEqual(fresh.actions, ['state-sync-due'])
  const anchor = planAfterTurn(conv({ stateUpdate: 'every', anchor_msg_count: 0, summary_msg_count: 20 }), { messageCount: ANCHOR_INTERVAL })
  assert.equal(anchor.patch.anchorDue, true)
  assert.ok(anchor.actions.includes('anchor-due'))
  const summary = planAfterTurn(conv({ stateUpdate: 'every', anchor_msg_count: 0, summary_msg_count: 0 }), { messageCount: SUMMARIZE_THRESHOLD })
  assert.equal(summary.patch.summaryDue, true)
  assert.equal(summary.patch.anchorDue, true)
  assert.deepEqual(summary.actions, ['state-sync-due', 'anchor-due', 'summary-due'])
  const quiet = planAfterTurn(conv({ stateUpdate: 'inline', anchor_msg_count: 0, summary_msg_count: 0 }), { messageCount: 3, lastAssistantText: 'no markers' })
  assert.deepEqual(quiet.patch, {})
  assert.deepEqual(quiet.actions, [])
})

test('sim: planAfterTurn lazy counts turns and raises stateSyncDue every ' + LAZY_SYNC_INTERVAL + ' turns; inline parses the reply', () => {
  const c1 = planAfterTurn(conv({ stateUpdate: 'lazy', stateSyncCount: 0 }), { messageCount: 2 })
  assert.deepEqual(c1.patch, { stateSyncCount: 1 })
  const c3 = planAfterTurn(conv({ stateUpdate: 'lazy', stateSyncCount: 3 }), { messageCount: 2 })
  assert.deepEqual(c3.patch, { stateSyncCount: 4 })
  const c4 = planAfterTurn(conv({ stateUpdate: 'lazy', stateSyncCount: 4 }), { messageCount: 2 })
  assert.deepEqual(c4.patch, { stateSyncCount: 0, stateSyncDue: true })
  assert.deepEqual(c4.actions, ['state-sync-due'])
  const undef = planAfterTurn(conv({ stateUpdate: 'lazy', stateSyncCount: undefined }), { messageCount: 1 })
  assert.deepEqual(undef.patch, { stateSyncCount: 1 })
  const inline = planAfterTurn(conv({ stateUpdate: 'inline', stateMode: 'text', timeLabel: '第 1 天' }), { messageCount: 2, lastAssistantText: '【状态】\n安然。\n[时间线] 第 2 天:出发' })
  assert.deepEqual(inline.actions, ['inline-state'])
  assert.equal(inline.patch.worldState, '安然。')
  assert.equal(inline.patch.timeLabel, '第 2 天')
})

test('sim: buildSimInjection folds instructions + state + summary + note, is deterministic and caps at 8KB UTF-8', () => {
  const c = conv({ timeLabel: '第 3 天', worldState: '风雨欲来', summary: '旧摘要', note: '保持黑暗基调', pinned: '钉' })
  const result = buildSimInjection({ conv: c, turn: 2 })
  assert.equal(result.truncated, false)
  assert.ok(result.bytes <= SIM_INJECTION_MAX_BYTES)
  const order = ['【剧情推演】', '【世界设定】', '【钉住】', '节奏:回合制', '【当前时间】第 3 天', '【世界状态】\n风雨欲来', '【对话摘要】\n旧摘要', '【作者注】\n保持黑暗基调']
  let last = -1
  for (const marker of order) {
    const at = result.text.indexOf(marker)
    assert.ok(at > last, `marker ${marker} out of order`)
    last = at
  }
  assert.deepEqual(result.receipt.sections, ['instructions', 'state', 'summary', 'note'])
  assert.equal(result.receipt.plugin, 'kernel-sim')
  assert.equal(result.receipt.kind, 'sim')
  assert.equal(result.receipt.turn, 2)
  assert.equal(result.receipt.type, 'story')
  assert.equal(result.receipt.stateMode, 'text')
  assert.equal(result.receipt.pacing, 'turn')
  assert.equal(result.receipt.stateUpdate, 'every')
  assert.deepEqual(buildSimInjection({ conv: c, turn: 2 }), result)

  const huge = buildSimInjection({ conv: conv({ setup: '乙'.repeat(4000) }) })
  assert.equal(huge.truncated, true)
  assert.ok(huge.bytes <= SIM_INJECTION_MAX_BYTES)
  assert.ok(huge.text.endsWith('…[truncated]'))
  assert.ok(new TextEncoder().encode(huge.text).length <= SIM_INJECTION_MAX_BYTES)
  assert.equal(huge.receipt.truncated, true)
})

test('sim: round helpers — injected source, time-step/continue prompts, auto-round plan, transcript and message text', () => {
  const built = buildSimInjection({ conv: conv({ setup: 'S' }) })
  const source = buildSimInjectedSource(built.receipt, built.text)
  assert.equal(source.kind, SIM_INJECTION_SOURCE_KIND)
  assert.equal(source.form, 'snapshot')
  assert.deepEqual(source.injections, [built.receipt])
  assert.equal(timeStepPrompt(' 3 天 '), '【时间推进】经过 3 天,请推演此间发生的事件,并更新当前时间。')
  assert.ok(CONTINUE_PROMPT.startsWith('继续推演'))
  assert.equal(planAutoRounds({ autoRounds: 3 }, undefined), 3)
  assert.equal(planAutoRounds({ autoRounds: 3 }, 5), 5)
  assert.equal(planAutoRounds({ autoRounds: 3 }, 99), 10)
  assert.equal(planAutoRounds({ autoRounds: 0 }, null), 1)
  assert.equal(planAutoRounds(null, undefined), 1)
  assert.equal(planAutoRounds({ autoRounds: 2 }, Number.NaN), 1)
  const transcript = buildSimTranscript([{ role: 'user', content: '玩家行动' }, { role: 'assistant', content: '推演结果' }])
  assert.equal(transcript, '玩家：\n玩家行动\n\n---\n\n推演：\n推演结果')
  assert.equal(simMessageText({ content: [{ type: 'text', text: 'x' }, { type: 'reasoning', text: 'r' }, { type: 'text', text: 'y' }] }), 'xy')
  assert.equal(simMessageText({ content: 'plain' }), 'plain')
  assert.equal(simMessageText(undefined), '')
  assert.ok(STATE_SYNC_SYSTEM_PROMPT.includes('{"world_state"'))
})
