// Session converter tests (02 §5.2 grammar, C4; spike S9): build → validateSessionLog → write →
// read back → invert with toLegacy → compare with the normalised source.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeHarness, importFile, dshModulesAvailable } from './_harness.mjs'

const skip = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
const harness = skip ? null : makeHarness(['kernel-migrate'])
const U = harness ? (await importFile(harness.internal)) : null
let Context, JsonlPersistence, validateSessionLog
if (!skip) {
  Context = (await importFile(path.join(harness.nm, '@deepseek-ai', 'cordis', 'lib', 'index.js'))).Context
  JsonlPersistence = await importFile(path.join(harness.nm, '@deepseek-ai', 'dsh-session-persistence-jsonl', 'lib', 'index.js'))
  validateSessionLog = (await importFile(path.join(harness.nm, '@deepseek-ai', 'dsh-session-store', 'lib', 'index.js'))).validateSessionLog
}
const sessionsRoot = skip ? null : mkdtempSync(path.join(os.tmpdir(), 'w4b-sessions-'))
/** Standard app workspace (`<v6>/workspace`) recorded as every migrated session's header.cwd. */
const WORKSPACE = skip ? null : path.join(harness.dir, 'workspace')
let persistence = null
if (!skip) {
  const ctx = new Context()
  await ctx.plugin(JsonlPersistence, { root: sessionsRoot, compression: 'zstd' })
  persistence = ctx.sessionPersistence
}
test.after(() => {
  harness?.cleanup()
  if (sessionsRoot) {
    try {
      rmSync(sessionsRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

const NS = 1767225600000

function workConv(over = {}) {
  return {
    id: 'c1',
    title: '测试会话',
    model_name: 'local-echo',
    system_prompt: '你是助手。',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:01:00.000Z',
    character_id: '',
    persona_id: '',
    summary: '',
    summary_msg_count: 0,
    work_mode: 'work',
    ...over,
  }
}

function msg(over = {}) {
  return { id: 'm', conv_id: 'c1', role: 'user', content: '', timestamp: '2026-01-01T00:00:00.000Z', token_count: 0, model: '', reasoning: '', seq: 0, error: '', error_kind: '', bookmarked: false, ...over }
}

function workRecord(conv) {
  const n = U.normalizeWorkConversation(conv)
  return {
    id: U.sessionIdFor('work', n.id), legacyId: n.id, kind: 'work', title: n.title, workMode: n.work_mode, modelName: n.model_name,
    characterId: n.character_id, personaId: n.persona_id, summary: n.summary, summaryMsgCount: n.summary_msg_count,
    createdAt: n.created_at, updatedAt: n.updated_at, pinned: false, archived: false, project: null, messageCount: 0,
    agentPreset: 'mychat-work', legacy: conv,
  }
}

/** Build, validate, persist, read back, invert and compare one session; returns artefacts. */
let caseSeq = 0
async function roundtrip({ kind = 'work', legacyId, conv, rawMessages, titleOverride, record }) {
  if (legacyId === undefined) {
    legacyId = kind === 'work' ? 'c' + (++caseSeq) : legacyId
    conv = { ...conv, id: legacyId }
  }
  if (kind === 'work') rawMessages = rawMessages.map(m => ({ ...m, conv_id: legacyId }))
  const sessionId = U.sessionIdFor(kind, legacyId)
  const prepared = U.prepareMessages(kind, rawMessages, sessionId)
  const built = U.buildSessionEvents({
    kind,
    legacyId,
    sessionId,
    cwd: WORKSPACE,
    conversation: conv,
    messages: prepared.messages,
    resolveRoute: name => (name === 'local-echo' ? 'mc-local-echo-348922' : null),
    nowMs: NS,
  })
  assert.equal(built.header.version, 4)
  assert.equal(built.header.id, sessionId)
  assert.equal(built.header.isSeeded, false)
  assert.equal(built.header.cwd, WORKSPACE)
  assert.equal(built.header.agentPreset, U.AGENT_PRESET_BY_KIND[kind])
  validateSessionLog(built.header, built.events)
  // non-decreasing times, contiguous seq
  built.events.forEach((ev, i) => {
    assert.equal(ev.seq, i)
    if (i > 0) assert.ok(ev.time >= built.events[i - 1].time, `time must be non-decreasing at ${i}`)
  })

  const handle = await persistence.create(built.header)
  if (built.events.length > 0) await handle.append(built.events)
  await handle.flush()
  await handle.close()
  const reader = await persistence.open(sessionId, 'read')
  const read = Array.from((await reader.read()).events)
  const headerBack = reader.header
  await reader.close()
  assert.equal(headerBack.cwd, WORKSPACE, 'read-back header keeps the workspace cwd')
  assert.equal(U.eventsHash(read), U.eventsHash(built.events), 'read-back events must equal written events')
  validateSessionLog(headerBack, read)

  let convRecord = record
  if (convRecord === undefined) {
    convRecord = kind === 'work' ? workRecord(conv) : { ...U.normalizeTavernConversation(conv, legacyId) }
  }
  if (titleOverride !== undefined && kind === 'work') convRecord = { ...convRecord, title: titleOverride }
  const bookmarks = new Set(prepared.messages.filter(m => m.bookmarked).map(m => m.id))
  const legacy = U.toLegacy(read, { kind, legacyId, record: convRecord, bookmarks })

  if (kind === 'work') {
    assert.deepEqual(U.normalizeWorkConversation(legacy.conversation), U.normalizeWorkConversation(conv))
    const src = prepared.messages.map(m => U.normalizeWorkMessageForCompare(m, legacyId))
    const got = legacy.messages.map((m, i) => U.normalizeWorkMessageForCompare(U.normalizeMessage('work', m, i), legacyId))
    assert.deepEqual(got, src)
  } else {
    const gotConv = { ...legacy.conversation }
    delete gotConv.messages
    assert.deepEqual(gotConv, U.normalizeTavernConversation(conv, legacyId))
    const src = prepared.messages.map(m => U.normalizeTavernMessageForCompare(m))
    const got = legacy.messages.map((m, i) => U.normalizeTavernMessageForCompare(U.normalizeMessage(kind, m, i)))
    assert.deepEqual(got, src)
  }
  void titleOverride
  return { built, read, legacy, prepared }
}

test('single question, single answer: title, model/selection, node 0 system, reasoning block', { skip }, async () => {
  const conv = workConv()
  const r = await roundtrip({
    conv,
    rawMessages: [
      msg({ id: 'u1', role: 'user', content: '你好', timestamp: '2026-01-01T00:00:01.000Z', token_count: 3, seq: 1 }),
      msg({ id: 'a1', role: 'assistant', content: '你好！', reasoning: '想一想', model: 'local-echo', timestamp: '2026-01-01T00:00:02.000Z', token_count: 9, seq: 2, bookmarked: true }),
    ],
  })
  const types = r.built.events.map(e => e.type)
  // u1 carries non-default token_count/seq → a meta event follows it; ordinary user messages have none
  assert.deepEqual(types, ['turn/start', 'session/title', 'model/selection', 'step/start', 'system/message', 'user/message', 'mychat/message-meta', 'assistant/message', 'mychat/message-meta', 'step/end', 'turn/end'])
  const title = r.built.events[1].data
  assert.equal(title.title, '测试会话')
  assert.deepEqual(r.built.events[2].data, { provider: 'mc-local-echo-348922', model: 'local-echo' })
  const sys = r.built.events[4]
  assert.equal(sys.surfaceOp, 'append')
  assert.deepEqual(sys.data.message.content, [{ type: 'text', text: '你是助手。' }])
  assert.equal(sys.data.message.source.kind, 'system-prompt')
  assert.equal(r.built.events[6].data.messageId, 'u1')
  const asst = r.built.events[7]
  assert.deepEqual(asst.data.message.content, [{ type: 'reasoning', text: '想一想' }, { type: 'text', text: '你好！' }])
  assert.deepEqual(asst.data.message.source, { kind: 'model', provider: 'mc-local-echo-348922', model: 'local-echo' })
  assert.deepEqual(asst.data.stream, [])
  const meta = r.built.events[8]
  assert.equal(meta.ignorable, true)
  assert.equal(meta.surfaceOp, undefined)
  assert.equal(meta.data.v, 1)
  assert.equal(meta.data.kind, 'work')
  assert.equal(meta.data.tokenCount, 9)
  assert.equal(meta.data.legacyTimestamp, '2026-01-01T00:00:02.000Z')
  assert.equal(r.built.events[10].data.reason.kind, 'completed')
})

test('S9: one question with several assistant answers → one step per answer inside the same turn', { skip }, async () => {
  const conv = workConv()
  const r = await roundtrip({
    conv,
    rawMessages: [
      msg({ id: 'u1', content: '比较一下', seq: 1, timestamp: '2026-01-01T00:00:01.000Z' }),
      msg({ id: 'a1', role: 'assistant', content: '模型一回答', model: 'm1', seq: 2, timestamp: '2026-01-01T00:00:02.000Z' }),
      msg({ id: 'a2', role: 'assistant', content: '模型二回答', model: 'local-echo', seq: 3, timestamp: '2026-01-01T00:00:02.000Z' }),
      msg({ id: 'a3', role: 'assistant', content: '', error: 'rate limited', error_kind: 'rate_limit', model: 'm3', seq: 4, timestamp: '2026-01-01T00:00:03.000Z' }),
    ],
  })
  const steps = r.built.events.filter(e => e.type === 'step/start').map(e => e.data)
  assert.deepEqual(steps, [{ turn: 1, step: 1 }, { turn: 1, step: 2 }, { turn: 1, step: 3 }])
  const assistants = r.built.events.filter(e => e.type === 'assistant/message')
  assert.equal(assistants.length, 3)
  assert.deepEqual(assistants.map(a => a.data.step), [1, 2, 3])
  assert.equal(assistants[0].data.message.source.provider, 'mychat-legacy')
  assert.equal(assistants[1].data.message.source.provider, 'mc-local-echo-348922')
  // last assistant carries the error → turn/end error with the mapped code
  const end = r.built.events[r.built.events.length - 1]
  assert.deepEqual(end.data.reason, { kind: 'error', error: { code: 'RATE_LIMIT', message: 'rate limited' } })
  // empty content keeps a text block so the row still exists
  assert.deepEqual(assistants[2].data.message.content, [{ type: 'text', text: '' }])
})

test('leading assistant + leading system message (no system_prompt): the system message becomes node 0', { skip }, async () => {
  const conv = workConv({ system_prompt: '' })
  const r = await roundtrip({
    conv,
    rawMessages: [
      msg({ id: 's0', role: 'system', content: '开场系统消息', seq: 1, timestamp: '2026-01-01T00:00:00.000Z' }),
      msg({ id: 'a0', role: 'assistant', content: '前导助手', model: 'local-echo', seq: 2, timestamp: '2026-01-01T00:00:01.000Z' }),
      msg({ id: 'u1', role: 'user', content: '继续', seq: 3, timestamp: '2026-01-01T00:00:02.000Z' }),
      msg({ id: 'a1', role: 'assistant', content: '好的', model: 'local-echo', seq: 4, timestamp: '2026-01-01T00:00:03.000Z' }),
    ],
  })
  // synthetic leading turn 1 (no user) + real turn 2
  const turns = r.built.events.filter(e => e.type === 'turn/start').map(e => e.data.turn)
  assert.deepEqual(turns, [1, 2])
  const node0 = r.built.events.find(e => e.type === 'system/message')
  assert.deepEqual(node0.data.message.content, [{ type: 'text', text: '开场系统消息' }])
  assert.equal(node0.data.message.id, 's0')
  // node 0 is followed by a meta marking it a legacy system message
  const node0Index = r.built.events.indexOf(node0)
  assert.equal(r.built.events[node0Index + 1].type, 'mychat/message-meta')
  assert.equal(r.built.events[node0Index + 1].data.legacyRole, 'system')
  assert.equal(r.legacy.conversation.system_prompt, '')
  assert.deepEqual(r.legacy.messages.map(m => m.role), ['system', 'assistant', 'user', 'assistant'])
})

test('non-empty system_prompt wins node 0; a leading legacy system message moves to its own step', { skip }, async () => {
  const conv = workConv({ system_prompt: '提示词' })
  const r = await roundtrip({
    conv,
    rawMessages: [
      msg({ id: 's0', role: 'system', content: '旧系统', seq: 1, timestamp: '2026-01-01T00:00:00.000Z' }),
      msg({ id: 'u1', content: '问', seq: 2, timestamp: '2026-01-01T00:00:01.000Z' }),
      msg({ id: 'a1', role: 'assistant', content: '答', model: 'local-echo', seq: 3, timestamp: '2026-01-01T00:00:02.000Z' }),
    ],
  })
  const systems = r.built.events.filter(e => e.type === 'system/message')
  assert.equal(systems.length, 2)
  assert.deepEqual(systems[0].data.message.content, [{ type: 'text', text: '提示词' }])
  assert.notEqual(systems[0].data.message.id, 's0')
  assert.equal(systems[1].data.message.id, 's0')
  assert.equal(systems[1].data.step, 2)
  assert.deepEqual(r.built.events.filter(e => e.type === 'step/start').map(e => e.data), [{ turn: 1, step: 1 }, { turn: 1, step: 2 }, { turn: 2, step: 1 }])
  assert.deepEqual(r.legacy.messages.map(m => m.id), ['s0', 'u1', 'a1'])
})

test('mid-conversation system message, empty user content, error on a non-final assistant stays completed', { skip }, async () => {
  const conv = workConv({ system_prompt: '' })
  const r = await roundtrip({
    conv,
    rawMessages: [
      msg({ id: 'u1', content: '第一问', seq: 1, timestamp: '2026-01-01T00:00:01.000Z' }),
      msg({ id: 'a1', role: 'assistant', content: '回答', error: 'boom', error_kind: 'timeout', model: 'local-echo', seq: 2, timestamp: '2026-01-01T00:00:01.000Z' }),
      msg({ id: 'sys-mid', role: 'system', content: '中段系统', seq: 3, timestamp: '2026-01-01T00:00:02.000Z' }),
      msg({ id: 'u2', content: '', seq: 4, timestamp: '2026-01-01T00:00:03.000Z' }),
      msg({ id: 'a2', role: 'assistant', content: 'ok', model: 'local-echo', seq: 5, timestamp: '2026-01-01T00:00:04.000Z' }),
    ],
  })
  const ends = r.built.events.filter(e => e.type === 'turn/end')
  assert.equal(ends.length, 2)
  assert.deepEqual(ends[0].data.reason, { kind: 'error', error: { code: 'TIMEOUT', message: 'boom' } })
  assert.deepEqual(ends[1].data.reason, { kind: 'completed' })
  const emptyHead = r.built.events.filter(e => e.type === 'system/message')[0]
  assert.deepEqual(emptyHead.data.message.content, [])
  const mid = r.built.events.filter(e => e.type === 'system/message')[1]
  assert.equal(mid.data.message.id, 'sys-mid')
})

test('a user message without any reply closes the turn with MYCHAT_LEGACY_NO_REPLY', { skip }, async () => {
  const conv = workConv()
  const r = await roundtrip({ conv, rawMessages: [msg({ id: 'u1', content: '无人回答', seq: 1, timestamp: '2026-01-01T00:00:01.000Z' })] })
  const end = r.built.events[r.built.events.length - 1]
  assert.equal(end.data.reason.kind, 'error')
  assert.equal(end.data.reason.error.code, U.NO_REPLY_CODE)
})

test('timestamps: monotonic event times, unparsable timestamps keep the raw string via meta, out-of-order sorted by (time, seq)', { skip }, async () => {
  const conv = workConv()
  const r = await roundtrip({
    conv,
    rawMessages: [
      msg({ id: 'm-b', content: '晚但先写', seq: 5, timestamp: '2026-01-01T00:00:05.000Z' }),
      msg({ id: 'm-a', content: '早', seq: 1, timestamp: '2026-01-01T00:00:01.000Z' }),
      msg({ id: 'm-c', role: 'assistant', content: '坏时间', model: 'local-echo', seq: 0, timestamp: 'not-a-date' }),
      msg({ id: 'u3', content: '普通消息', seq: 0, timestamp: '2026-01-01T00:00:02.000Z' }),
    ],
  })
  // canonical order = RAW timestamp string asc (legacy Rust sort_by), seq asc, input order as tie-break:
  // an unparsable string like "not-a-date" sorts by its bytes (last), never first.
  assert.deepEqual(r.legacy.messages.map(m => m.id), ['m-a', 'u3', 'm-b', 'm-c'])
  const metaFor = id => r.built.events.find(e => e.type === 'mychat/message-meta' && e.data.messageId === id)?.data
  assert.equal(metaFor('m-c').timeParsed, false)
  assert.equal(metaFor('m-c').legacyTimestamp, 'not-a-date')
  const mcevent = r.built.events.find(e => e.type === 'assistant/message' && e.data.message.id === 'm-c')
  assert.ok(mcevent.time >= Date.parse('2026-01-01T00:00:05.000Z'), 'unparsable timestamp inherits the previous cursor')
  // u3 has default fields and a canonical ISO timestamp → no meta event, timestamp re-derived from event time
  assert.equal(metaFor('u3'), undefined)
  assert.equal(r.legacy.messages.find(m => m.id === 'u3').timestamp, '2026-01-01T00:00:02.000Z')
  // non-default seq forces a meta event that preserves the original string
  assert.equal(metaFor('m-a').legacyTimestamp, '2026-01-01T00:00:01.000Z')
  assert.equal(r.legacy.messages.find(m => m.id === 'm-a').timestamp, '2026-01-01T00:00:01.000Z')
  const u3event = r.built.events.find(e => e.type === 'user/message' && e.data.id === 'u3')
  assert.equal(u3event.time, Date.parse('2026-01-01T00:00:02.000Z'))
})

test('missing and duplicate message ids are repaired deterministically', { skip }, async () => {
  const conv = workConv()
  const r = await roundtrip({
    conv,
    rawMessages: [
      msg({ id: '', content: '缺 id', seq: 1, timestamp: '2026-01-01T00:00:01.000Z' }),
      msg({ id: 'dup', role: 'assistant', content: '一', model: 'local-echo', seq: 2, timestamp: '2026-01-01T00:00:02.000Z' }),
      msg({ id: 'dup', role: 'assistant', content: '二', model: 'local-echo', seq: 3, timestamp: '2026-01-01T00:00:03.000Z' }),
    ],
  })
  const sid = r.built.header.id
  const ids = r.legacy.messages.map(m => m.id)
  assert.equal(ids[0], U.uuidv5('mychat:message:' + sid + ':0'))
  assert.equal(ids[1], 'dup')
  assert.equal(ids[2], U.uuidv5('mychat:message:' + sid + ':2'))
  assert.equal(new Set(ids).size, 3)
})

test('long titles are truncated (UTF-8 bytes) in the log while the domain record keeps the full title', { skip }, async () => {
  const conv = workConv({ title: '超长标题'.repeat(20) })
  const r = await roundtrip({
    conv,
    rawMessages: [msg({ id: 'u1', content: 'x', seq: 1, timestamp: '2026-01-01T00:00:01.000Z' })],
    titleOverride: conv.title,
  })
  const titleEvent = r.built.events.find(e => e.type === 'session/title')
  assert.ok(Buffer.byteLength(titleEvent.data.title, 'utf8') <= 80)
  assert.equal(r.legacy.conversation.title, conv.title)
})

test('empty conversation with a system_prompt still keeps the prompt in a minimal log; without one the log is empty', { skip }, async () => {
  const withPrompt = await roundtrip({ legacyId: 'c-empty', conv: workConv({ id: 'c-empty', system_prompt: '仅系统' }), rawMessages: [] })
  assert.deepEqual(withPrompt.built.events.map(e => e.type), ['turn/start', 'session/title', 'model/selection', 'step/start', 'system/message', 'step/end', 'turn/end'])
  assert.equal(withPrompt.legacy.conversation.system_prompt, '仅系统')
  const bare = await roundtrip({ legacyId: 'c-bare', conv: workConv({ id: 'c-bare', system_prompt: '' }), rawMessages: [] })
  assert.equal(bare.built.events.length, 0)
  const reader = await persistence.open(U.sessionIdFor('work', 'c-bare'), 'read')
  assert.equal((await reader.read()).events.length, 0)
  await reader.close()
})

test('tavern: variants, variantIndex, contentDrift and translation survive the round trip', { skip }, async () => {
  const conv = {
    id: 'tv1',
    character_id: 'c1',
    character_name: '阿狸',
    title: '酒馆会',
    model_name: 'local-echo',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:01:00.000Z',
    variables: { mood: '开心' },
    messages: [
      { id: 't1', role: 'user', content: '嗨', timestamp: '2026-01-01T00:00:01.000Z' },
      { id: 't2', role: 'assistant', content: '版本B(漂移)', timestamp: '2026-01-01T00:00:02.000Z', model: '阿狸', variants: ['版本A', '版本B'], variantIndex: 1, translation: 'Version B' },
      { id: 't3', role: 'system', content: '提醒', timestamp: '2026-01-01T00:00:03.000Z' },
      { id: 't4', role: 'assistant', content: '', timestamp: '2026-01-01T00:00:04.000Z', error: '超时', errorKind: 'timeout' },
    ],
  }
  const r = await roundtrip({ kind: 'tavern', legacyId: 'tv1', conv, rawMessages: conv.messages })
  const metas = r.built.events.filter(e => e.type === 'mychat/message-meta').map(e => e.data)
  const t2 = metas.find(m => m.messageId === 't2')
  assert.equal(t2.kind, 'tavern')
  assert.deepEqual(t2.variants, ['版本A', '版本B'])
  assert.equal(t2.variantIndex, 1)
  assert.equal(t2.contentDrift, true)
  assert.equal(t2.translation, 'Version B')
  assert.equal(t2.model, '阿狸')
  const t4 = metas.find(m => m.messageId === 't4')
  assert.equal(t4.errorKind, 'timeout')
  const end = r.built.events[r.built.events.length - 1]
  assert.deepEqual(end.data.reason, { kind: 'error', error: { code: 'TIMEOUT', message: '超时' } })
  // user message in tavern has no model field → meta omits model
  const t1meta = metas.find(m => m.messageId === 't1')
  assert.equal(t1meta, undefined)
})

test('simulation: kind/preset and messages round-trip', { skip }, async () => {
  const conv = {
    id: 'sm1',
    title: '推演',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:01.000Z',
    type: 'story',
    stateMode: 'text',
    pacing: 'turn',
    stateUpdate: 'every',
    autoRounds: 2,
    setup: '世界',
    worldState: '平静',
    stateTable: { 势力: 'A' },
    timeLabel: '第1天',
    timeline: [],
    model_name: 'local-echo',
    messages: [
      { id: 's1', role: 'user', content: '开始', timestamp: '2026-01-01T00:00:01.000Z' },
      { id: 's2', role: 'assistant', content: '世界开始运转。', timestamp: '2026-01-01T00:00:02.000Z', model: 'local-echo' },
    ],
  }
  const r = await roundtrip({ kind: 'sim', legacyId: 'sm1', conv, rawMessages: conv.messages })
  assert.equal(r.built.header.agentPreset, 'mychat-sim')
  assert.equal(r.built.events.find(e => e.type === 'mychat/message-meta').data.kind, 'sim')
})

test('event grammar per turn stays inside the frozen envelope (no request/header, no tool events)', { skip }, async () => {
  const conv = workConv()
  const r = await roundtrip({
    conv,
    rawMessages: [
      msg({ id: 'u1', content: 'a', seq: 1, timestamp: '2026-01-01T00:00:01.000Z' }),
      msg({ id: 'a1', role: 'assistant', content: 'b', model: 'local-echo', seq: 2, timestamp: '2026-01-01T00:00:02.000Z' }),
      msg({ id: 'u2', content: 'c', seq: 3, timestamp: '2026-01-01T00:00:03.000Z' }),
      msg({ id: 'a2', role: 'assistant', content: 'd', model: 'local-echo', seq: 4, timestamp: '2026-01-01T00:00:04.000Z' }),
    ],
  })
  const forbidden = new Set(['request/header', 'request/context', 'assistant/attempt', 'tool/call', 'tool/result'])
  for (const ev of r.built.events) assert.ok(!forbidden.has(ev.type), ev.type)
  for (const ev of r.built.events) {
    if (ev.type === 'mychat/message-meta') assert.equal(ev.ignorable, true)
  }
})
