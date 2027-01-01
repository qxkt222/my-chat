// @mychat/kernel-companion unit tests: pure core (lib/core.js — affinity/levels + daily soft cap + health
// hints, emotion presets/response, mood logs, diary markdown, proactive timing mapping, memory-extraction
// heuristics, TTS param assembly, companion normalisation, ≤8KB injection packing) and the cordis service
// (lib/index.js over the real DSH storage-domain stack with recording fakes for memory / schedule /
// mychatHost / characters): CRUD, mood event, soft cap, diary, proactive schedule sync + delivery receipts,
// TTS via host.call('tts.speak'), pre-step injection and the turn-end auto pipeline (memory + diary + affinity).
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(PKG, '..', '..', '..')
const KERNEL_NM = path.join(REPO, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')
const LIB = path.join(PKG, 'lib', 'index.js')
const CORE_LIB = path.join(PKG, 'lib', 'core.js')
const CORDIS = path.join(KERNEL_NM, '@deepseek-ai', 'cordis', 'lib', 'index.js')
const skipPure = existsSync(CORE_LIB) ? false : 'lib/core.js missing (run `node sidecar/build.mjs kernel-companion`)'
const skipService = existsSync(LIB) && existsSync(CORDIS) ? false : 'plugin lib or assembled kernel missing (run sidecar/build.mjs + scripts/assemble-kernel.mjs)'

const imp = p => import(pathToFileURL(p).href)
const P = skipPure ? null : await imp(CORE_LIB)
let mod = null
let Context = null
let Storage = null
let storageJson = null
let storageDomain = null
if (!skipService) {
  mod = await imp(LIB)
  Context = (await imp(CORDIS)).Context
  Storage = (await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage', 'lib', 'index.js'))).default
  storageJson = await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage-json', 'lib', 'index.js'))
  storageDomain = await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage-domain', 'lib', 'index.js'))
}

// Local wall-clock 2027-01-01 10:00:00 (not late night; local date 2027-01-01).
const NOW = new Date(2027, 0, 1, 10, 0, 0)
const NOW_ISO = NOW.toISOString()

// ── fakes for the optional kernel services ──────────────────────────────────────────────────────

function bigrams(text) {
  const chars = Array.from(String(text).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, ''))
  const out = new Set()
  for (let i = 0; i + 1 < chars.length; i += 1) out.add(chars[i] + chars[i + 1])
  return out
}

function fakeMemory(createdAt = NOW_ISO) {
  const records = new Map()
  const calls = { save: [], search: [], list: 0 }
  let seq = 0
  return {
    records,
    calls,
    async save(memory) {
      calls.save.push(JSON.parse(JSON.stringify(memory)))
      const id = typeof memory.id === 'string' && memory.id !== '' ? memory.id : `mem-${++seq}`
      const rec = { id, content: memory.content, tags: [...(memory.tags ?? [])], enabled: true, weight: 1, createdAt, updatedAt: createdAt }
      records.set(id, rec)
      return { memory: { ...rec, hasEmbedding: true }, created: true }
    },
    async search(query, options = {}) {
      calls.search.push({ query, options: JSON.parse(JSON.stringify(options)) })
      const tags = options.tags ?? []
      const qb = bigrams(query)
      const qn = P.normalizeForDedupe(query)
      const results = []
      for (const r of records.values()) {
        if (tags.length > 0 && !r.tags.some(t => tags.includes(t))) continue
        const exact = P.normalizeForDedupe(r.content) === qn
        const rb = bigrams(r.content)
        let shared = 0
        for (const g of qb) if (rb.has(g)) shared += 1
        if (!exact && shared === 0) continue
        const score = exact ? 1 : shared / Math.max(1, qb.size)
        results.push({ id: r.id, content: r.content, tags: r.tags, weight: r.weight, updatedAt: r.updatedAt, similarity: score, score })
      }
      results.sort((a, b) => b.score - a.score)
      const topK = options.topK ?? 10
      return { query, results: results.slice(0, topK), total: results.length }
    },
    async list() {
      calls.list += 1
      return { memories: [...records.values()].map(r => ({ ...r, hasEmbedding: true })), total: records.size }
    },
  }
}

function fakeSchedule() {
  const tasks = new Map()
  const calls = { create: [], edit: [] }
  let seq = 0
  return {
    tasks,
    calls,
    async create(request) {
      calls.create.push(JSON.parse(JSON.stringify(request)))
      const id = `schedule-fake-${++seq}`
      const entry = { id, record: { id, title: request.title, prompt: request.prompt, timing: request.timing, scheduledAt: '2027-01-02T00:08:00.000Z' }, status: 'active', target: request.target }
      tasks.set(id, entry)
      return entry
    },
    async edit(request) {
      calls.edit.push(JSON.parse(JSON.stringify(request)))
      const entry = tasks.get(request.id)
      if (!entry) return { id: request.id, code: 'schedule_not_found' }
      if (request.action === 'delete') {
        tasks.delete(request.id)
        return { id: request.id, deleted: true }
      }
      const patch = request.patch ?? {}
      if (patch.title !== undefined) entry.record.title = patch.title
      if (patch.prompt !== undefined) entry.record.prompt = patch.prompt
      if (patch.timing !== undefined) entry.record.timing = patch.timing
      if (patch.active === false) entry.status = 'paused'
      if (patch.active === true) {
        if (entry.record.timing?.kind === 'at' && entry.record.timing.at < NOW_ISO) {
          const error = new Error('This task has no future occurrence. Set a future schedule before resuming it.')
          error.name = 'ScheduleInputError'
          error.code = 'not_future'
          throw error
        }
        entry.status = 'active'
      }
      return entry
    },
    async list() {
      return { items: [...tasks.values()], shown: tasks.size, total: tasks.size, limit: 100, offset: 0 }
    },
    async view(request) {
      return tasks.get(request.id) ?? { id: request.id, code: 'schedule_not_found' }
    },
  }
}

function fakeHost({ failTts = null } = {}) {
  const calls = []
  return {
    calls,
    closed: false,
    async request(method, params, options) {
      calls.push(JSON.parse(JSON.stringify({ method, params, timeoutMs: options?.timeoutMs })))
      if (method === 'host.call') {
        if (params.fn === 'tts.speak') {
          if (failTts !== null && params.params.text === failTts) {
            const error = new Error('sapi boom')
            error.code = 'host/failed'
            throw error
          }
          return null
        }
        const error = new Error(`host.call 不在白名单: ${params.fn}`)
        error.code = 'host/forbidden'
        throw error
      }
      throw new Error(`unexpected host method ${method}`)
    },
  }
}

/** Build a real cordis Context mounting storage + storage-json + storage-domain + recording fakes + the plugin. */
async function boot({ config = {}, memory, schedule, host, characters } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6f-companion-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: path.join(dir, 'data') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const tools = []
  ctx.provide('tools', { register(tool) { tools.push(tool); return () => {} } })
  if (memory !== undefined) ctx.provide('memory', memory)
  if (schedule !== undefined) ctx.provide('schedule', schedule)
  if (host !== undefined) ctx.provide('mychatHost', host)
  if (characters !== undefined) ctx.provide('characters', characters)
  await ctx.plugin(mod.default, { now: () => new Date(NOW.getTime()), ...config })
  const kernel = ctx.get('companion')
  return {
    dir,
    ctx,
    kernel,
    tools,
    async cleanup() {
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* best effort */
      }
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort on Windows locks */
      }
    },
  }
}

const human = text => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })

async function companionError(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code)
    return true
  })
}

// ── pure core ────────────────────────────────────────────────────────────────────────────────────

test('pure: levelForAffinity thresholds, clamping and progress', { skip: skipPure }, () => {
  const levels = [0, 9.99, 10, 25, 45, 65, 85, 100, 150, -5].map(v => P.levelForAffinity(v).level)
  assert.deepEqual(levels, [0, 0, 1, 2, 3, 4, 5, 5, 5, 0])
  assert.equal(P.levelForAffinity(0).label, '初识')
  assert.equal(P.levelForAffinity(10).label, '熟悉')
  assert.equal(P.levelForAffinity(45).label, '挚友')
  assert.equal(P.levelForAffinity(100).nextThreshold, null)
  assert.equal(P.levelForAffinity(100).progress, 1)
  assert.equal(P.levelForAffinity(17.5).progress, 0.5)
  assert.equal(P.levelForAffinity(17.5).nextThreshold, 25)
  assert.equal(P.clampAffinity(150), 100)
  assert.equal(P.clampAffinity(-3), 0)
  assert.equal(P.clampAffinity('nope'), 0)
  assert.equal(P.AFFINITY_LEVELS.length, 6)
})

test('pure: applyAffinityGain — daily soft cap, rollover, loss path, level-up milestone, unlimited cap', { skip: skipPure }, () => {
  const companion = { ...P.normalizeCompanionInput({ id: 'c1', name: '小樱' }, null, NOW_ISO), affinity: 8, level: 0 }
  const settings = { ...P.DEFAULT_SETTINGS, dailyAffinityCap: 30, healthHintsEnabled: true }
  const daily = { date: '2027-01-01', gained: 27, perCompanion: { c1: 27 }, interactions: 5 }
  // +5 with only 3 left in today's budget → gained 3, capped; 8 → 11 crosses the Lv.1 threshold (10).
  const first = P.applyAffinityGain(companion, daily, 5, settings, NOW_ISO, NOW)
  assert.equal(first.requested, 5)
  assert.equal(first.gained, 3)
  assert.equal(first.capped, true)
  assert.equal(first.capReached, true)
  assert.equal(first.companion.affinity, 11)
  assert.equal(first.levelBefore, 0)
  assert.equal(first.levelAfter, 1)
  assert.equal(first.levelUp, true)
  assert.equal(first.milestone, '关系升级：熟悉（Lv.1）')
  assert.equal(first.companion.level, 1)
  assert.equal(first.daily.gained, 30)
  assert.equal(first.daily.perCompanion.c1, 30)
  assert.equal(first.daily.interactions, 6)
  assert.match(first.healthHint, /每日上限（30）/)
  assert.equal(first.companion.milestones.length, 1)
  // Further gains today are fully capped (no affinity change, no level-up).
  const second = P.applyAffinityGain(first.companion, first.daily, 2, settings, NOW_ISO, NOW)
  assert.equal(second.gained, 0)
  assert.equal(second.capped, true)
  assert.equal(second.companion.affinity, 11)
  assert.equal(second.levelUp, false)
  assert.equal(second.milestone, null)
  assert.equal(second.companion.updatedAt, first.companion.updatedAt, 'a fully capped gain does not touch updatedAt')
  // Relationship loss applies immediately and never consumes the budget.
  const loss = P.applyAffinityGain(first.companion, first.daily, -4, settings, NOW_ISO, NOW)
  assert.equal(loss.gained, -4)
  assert.equal(loss.capped, false)
  assert.equal(loss.companion.affinity, 7)
  assert.equal(loss.levelAfter, 0)
  assert.equal(loss.daily.gained, 30, 'negative deltas leave the daily budget untouched')
  // Next local day → daily counters roll over.
  const nextDay = new Date(2027, 0, 2, 9, 0, 0)
  const rolled = P.applyAffinityGain(companion, daily, 4, settings, nextDay.toISOString(), nextDay)
  assert.equal(rolled.daily.date, '2027-01-02')
  assert.equal(rolled.gained, 4)
  assert.equal(rolled.capped, false)
  assert.equal(rolled.daily.gained, 4)
  assert.equal(rolled.daily.interactions, 1)
  // dailyAffinityCap 0 disables the cap.
  const unlimited = P.applyAffinityGain(companion, daily, 50, { ...settings, dailyAffinityCap: 0 }, NOW_ISO, NOW)
  assert.equal(unlimited.gained, 50)
  assert.equal(unlimited.capped, false)
  assert.equal(unlimited.companion.affinity, 58)
  // Non-finite delta is rejected.
  assert.throws(() => P.applyAffinityGain(companion, daily, 'abc', settings, NOW_ISO, NOW), /delta/)
})

test('pure: buildHealthHint — baseline always, capped / long-session / late-night lines, disabled → null', { skip: skipPure }, () => {
  const base = P.buildHealthHint({})
  assert.ok(base.startsWith('【健康使用提示】'))
  assert.ok(!base.includes('每日上限'))
  assert.match(P.buildHealthHint({ capped: true, cap: 30 }), /每日上限（30）/)
  assert.match(P.buildHealthHint({ cap: 10, gained: 10 }), /每日上限（10）/, 'gained >= cap counts as capped')
  assert.match(P.buildHealthHint({ interactionsToday: 15, longSessionTurns: 12 }), /已经聊了 15 轮/)
  assert.ok(!P.buildHealthHint({ interactionsToday: 3, longSessionTurns: 12 }).includes('已经聊了'))
  assert.match(P.buildHealthHint({ lateNight: true }), /夜深了/)
  assert.equal(P.buildHealthHint({ enabled: false, capped: true, lateNight: true }), null)
  assert.equal(P.isLateNight(new Date(2027, 0, 1, 23, 30)), true)
  assert.equal(P.isLateNight(new Date(2027, 0, 1, 2, 0)), true)
  assert.equal(P.isLateNight(new Date(2027, 0, 1, 6, 0)), false)
  assert.equal(P.isLateNight(new Date(2027, 0, 1, 12, 0), 14), false)
  assert.equal(P.isLateNight(new Date(2027, 0, 1, 14, 0), 14), true)
})

test('pure: emotion presets, normalisation, empathy response and prompt description', { skip: skipPure }, () => {
  const preset = P.normalizeEmotionInput({ label: 'Happy' }, null, NOW_ISO)
  assert.deepEqual({ label: preset.label, valence: preset.valence, arousal: preset.arousal, updatedAt: preset.updatedAt }, { label: 'happy', valence: 0.65, arousal: 0.55, updatedAt: NOW_ISO })
  // Explicit numbers win and are clamped; unknown labels keep their name.
  const custom = P.normalizeEmotionInput({ label: 'Custom Mood', valence: 9, arousal: -3 }, null, NOW_ISO)
  assert.equal(custom.label, 'custom mood')
  assert.equal(custom.valence, 1)
  assert.equal(custom.arousal, 0)
  // Missing label keeps the previous emotion; a label-only change pulls the preset values.
  const kept = P.normalizeEmotionInput({}, preset, '2027-01-01T11:00:00.000Z')
  assert.equal(kept.label, 'happy')
  assert.equal(kept.valence, 0.65)
  const tired = P.normalizeEmotionInput({ label: 'tired' }, preset, NOW_ISO)
  assert.equal(tired.label, 'tired')
  assert.equal(tired.valence, -0.3)
  assert.equal(tired.arousal, 0.15)
  // The companion's mood mirrors the user's logged score.
  assert.deepEqual({ ...P.emotionResponseToMood(2, NOW_ISO) }, { label: 'happy', valence: 0.8, arousal: 0.6, updatedAt: NOW_ISO })
  assert.equal(P.emotionResponseToMood(-1, NOW_ISO).label, 'worried')
  assert.equal(P.emotionResponseToMood(-2, NOW_ISO).label, 'sad')
  assert.equal(P.emotionResponseToMood(0, NOW_ISO).label, 'calm')
  const described = P.describeEmotionForPrompt(preset)
  assert.ok(described.includes('「开心」'))
  assert.ok(described.includes('valence +0.65'))
  assert.equal(P.emotionLabelZh('sad'), '难过')
  assert.equal(P.emotionLabelZh('custom mood'), 'custom mood')
})

test('pure: mood log normalisation, label→score mapping and companion replies', { skip: skipPure }, () => {
  const positive = P.normalizeMoodLogInput({ companionId: 'c1', label: '开心' }, NOW_ISO)
  assert.equal(positive.score, 2)
  assert.equal(positive.label, '开心')
  assert.equal(positive.date, '2027-01-01')
  assert.equal(P.normalizeMoodLogInput({ companionId: 'c1', label: '有点低落' }, NOW_ISO).score, -1)
  assert.equal(P.normalizeMoodLogInput({ companionId: 'c1', label: '平静' }, NOW_ISO).score, 0)
  assert.equal(P.normalizeMoodLogInput({ companionId: 'c1', label: '还不错' }, NOW_ISO).score, 1)
  // Explicit score wins and clamps; a missing label is derived from the score.
  const clamped = P.normalizeMoodLogInput({ companionId: ' c1 ', score: 9, date: '2027-01-03', note: 'x'.repeat(300) }, NOW_ISO)
  assert.equal(clamped.companionId, 'c1')
  assert.equal(clamped.score, 2)
  assert.equal(clamped.label, '很开心')
  assert.equal(clamped.date, '2027-01-03')
  assert.equal(Array.from(clamped.note).length, 200)
  assert.equal(P.normalizeMoodLogInput({ companionId: 'c1', score: -9 }, NOW_ISO).score, -2)
  assert.equal(P.normalizeMoodLogInput({ companionId: 'c1', score: -1 }, NOW_ISO).label, '有点低落')
  // Invalid payloads throw TypeError; an invalid date falls back to today.
  assert.throws(() => P.normalizeMoodLogInput(null, NOW_ISO), TypeError)
  assert.throws(() => P.normalizeMoodLogInput({ label: '开心' }, NOW_ISO), /companionId/)
  assert.equal(P.normalizeMoodLogInput({ companionId: 'c1', label: 'x', date: '2027-02-30' }, NOW_ISO).date, '2027-01-01')
  assert.equal(P.scoreFromLabel('unknown-label'), 0)
  // Replies: deterministic, distinct per score, gentle at the extremes.
  assert.match(P.moodReplyFor(2), /开心/)
  assert.match(P.moodReplyFor(-2), /抱抱你/)
  assert.match(P.moodReplyFor(-1), /我在呢/)
  assert.equal(P.moodReplyFor(99), P.moodReplyFor(2))
})

test('pure: companion normalisation — defaults, update keeps owned fields, session binding cap, card persona', { skip: skipPure }, () => {
  const created = P.normalizeCompanionInput({ name: ' 小樱 ', personaPrompt: ' 温柔的伙伴 ', voice: { engine: 'sapi', voiceId: 'Microsoft Huihui Desktop', rate: 2 } }, null, NOW_ISO)
  assert.equal(created.name, '小樱')
  assert.equal(created.personaPrompt, '温柔的伙伴')
  assert.deepEqual(created.voice, { engine: 'sapi', voiceId: 'Microsoft Huihui Desktop', rate: 2, pitch: 0, volume: 100 })
  assert.equal(created.emotion.label, 'calm')
  assert.equal(created.affinity, 0)
  assert.equal(created.level, 0)
  assert.equal(created.memoryAutoExtract, true)
  assert.equal(created.proactive, true)
  assert.equal(created.diaryEnabled, true)
  assert.equal(created.sessionId, null)
  assert.deepEqual(created.sessionIds, [])
  assert.equal(created.createdAt, NOW_ISO)
  assert.throws(() => P.normalizeCompanionInput({ name: '   ' }, null, NOW_ISO), /name/)
  // Update: affinity / emotion / createdAt are owned by dedicated operations and cannot be patched here.
  const existing = { ...created, affinity: 12, level: 1, emotion: P.normalizeEmotionInput({ label: 'happy' }, null, NOW_ISO), createdAt: '2026-12-01T00:00:00.000Z' }
  const updated = P.normalizeCompanionInput({ id: created.id, name: '小樱二号', affinity: 99, emotion: { label: 'angry' }, memoryAutoExtract: false, voice: { rate: 99 } }, existing, '2027-01-01T12:00:00.000Z')
  assert.equal(updated.id, existing.id)
  assert.equal(updated.name, '小樱二号')
  assert.equal(updated.affinity, 12)
  assert.equal(updated.level, 1)
  assert.equal(updated.emotion.label, 'happy')
  assert.equal(updated.createdAt, '2026-12-01T00:00:00.000Z')
  assert.equal(updated.updatedAt, '2027-01-01T12:00:00.000Z')
  assert.equal(updated.memoryAutoExtract, false)
  assert.equal(updated.voice.rate, 10, 'voice rate clamps to SAPI range')
  assert.equal(updated.personaPrompt, '温柔的伙伴')
  // Session bindings dedupe, set the primary and cap at 50 (most recent kept).
  const bound = P.clone(created)
  P.bindSession(bound, 'sess-1')
  P.bindSession(bound, 'sess-1')
  assert.equal(bound.sessionId, 'sess-1')
  assert.deepEqual(bound.sessionIds, ['sess-1'])
  for (let i = 2; i <= 60; i += 1) P.addSessionBinding(bound, `sess-${i}`)
  assert.equal(bound.sessionIds.length, 50)
  assert.equal(bound.sessionIds.at(-1), 'sess-60')
  assert.equal(bound.sessionIds.includes('sess-1'), false)
  // Character cards: system_prompt wins, otherwise the composed persona.
  assert.equal(P.derivePersonaFromCard({ system_prompt: '你是艾琳', name: 'x' }), '你是艾琳')
  const composed = P.derivePersonaFromCard({ name: '艾琳', personality: '冷静', description: '森林里的游侠', scenario: '林间小屋' })
  assert.equal(composed, '角色名：艾琳\n性格：冷静\n设定：森林里的游侠\n场景：林间小屋')
  assert.equal(P.derivePersonaFromCard(null), '')
  // Views carry the derived level label; greetings vary by hour.
  const view = P.toCompanionView({ ...created, affinity: 30 })
  assert.equal(view.level, 2)
  assert.equal(view.levelLabel, '朋友')
  assert.match(P.greetingForCompanion(created, new Date(2027, 0, 1, 8, 0)), /早上好/)
  assert.match(P.greetingForCompanion(created, new Date(2027, 0, 1, 20, 0)), /晚上好/)
  assert.equal(P.greetingForCompanion({ ...created, greetingStyle: '嗨，又见面啦' }, NOW), '嗨，又见面啦')
})

test('pure: buildCompanionInjection — sections in order, receipt, 8KB UTF-8 hard cap, null without persona', { skip: skipPure }, () => {
  const companion = {
    ...P.normalizeCompanionInput({ id: 'c1', name: '小樱', personaPrompt: '你是小樱，一位温柔细心的伙伴。', speechStyle: '温柔、慢条斯理' }, null, NOW_ISO),
    affinity: 30,
    level: 2,
    emotion: P.normalizeEmotionInput({ label: 'affectionate' }, null, NOW_ISO),
  }
  const healthHint = P.buildHealthHint({ enabled: true })
  const memory = { id: 'mem-1', content: '用户喜欢弹吉他' }
  const full = P.buildCompanionInjection({ companion, memories: [memory], healthHint, now: NOW })
  assert.ok(full !== null)
  assert.deepEqual(full.sections, ['persona', 'emotion', 'affinity', 'health', 'memories'])
  assert.deepEqual(full.dropped, [])
  assert.equal(full.truncated, false)
  assert.ok(full.text.startsWith('【伙伴设定】\n你是「小樱」'))
  assert.ok(full.text.includes('说话风格：温柔、慢条斯理'))
  assert.ok(full.text.includes('【当前情绪】') && full.text.includes('「亲昵」'))
  assert.ok(full.text.includes('【你们的关系】') && full.text.includes('Lv.2「朋友」（30/100）'))
  assert.ok(full.text.includes('【健康使用提示】'))
  assert.ok(full.text.includes('【关于用户的记忆】\n- 用户喜欢弹吉他'))
  assert.equal(full.bytes, Buffer.byteLength(full.text, 'utf8'))
  assert.ok(full.bytes <= 8192)
  assert.deepEqual(full.memoryIds, ['mem-1'])
  assert.deepEqual(full.receipt, {
    plugin: 'kernel-companion',
    kind: 'companion',
    companionId: 'c1',
    bytes: full.bytes,
    chars: Array.from(full.text).length,
    hash: full.receipt.hash,
    sections: ['persona', 'emotion', 'affinity', 'health', 'memories'],
    dropped: [],
    truncated: false,
    memoryIds: ['mem-1'],
    emotion: 'affectionate',
    level: 2,
    healthHint: true,
  })
  assert.equal(full.receipt.hash, P.fnv1aHex(full.text))
  const source = P.buildCompanionInjectedSource(full.receipt, full.text)
  assert.equal(source.kind, 'mychat-companion')
  assert.equal(source.form, 'snapshot')
  assert.deepEqual(source.sections, [{ name: 'mychat-companion', text: full.text }])
  assert.deepEqual(source.injections, [full.receipt])
  // 300 long memories far exceed 8KB → hard cap holds, lowest-priority section truncated in place.
  const many = Array.from({ length: 300 }, (_, i) => ({ id: `m${i}`, content: `第${i}条记忆：` + '很长的中文记忆内容'.repeat(60) }))
  const capped = P.buildCompanionInjection({ companion, memories: many, healthHint, now: NOW })
  assert.ok(capped.bytes <= 8192)
  assert.equal(capped.bytes, Buffer.byteLength(capped.text, 'utf8'))
  assert.equal(capped.truncated, true)
  assert.ok(capped.sections.includes('persona') && capped.sections.includes('emotion') && capped.sections.includes('affinity') && capped.sections.includes('memories'))
  assert.equal(capped.receipt.truncated, true)
  assert.ok(capped.memoryIds.length >= 1 && capped.memoryIds.length < 8, 'only memories whose full line survived count in the receipt')
  assert.equal(capped.text.includes('- 第7条记忆：'), false, 'memories beyond the 8KB cap are not listed')
  // Truncating the persona itself is allowed; later sections are then dropped.
  const tiny = P.buildCompanionInjection({ companion, memories: [], healthHint, now: NOW, maxBytes: 200 })
  assert.ok(tiny !== null && tiny.bytes <= 200 && tiny.truncated === true)
  assert.ok(tiny.text.startsWith('【伙伴设定】'))
  assert.deepEqual(tiny.sections, ['persona'])
  assert.ok(tiny.dropped.includes('emotion') && tiny.dropped.includes('affinity') && tiny.dropped.includes('health'))
  // Low-level packing: too little room for a section drops it; a missing companion yields null.
  const packed = P.packSections([{ name: 'a', text: 'x'.repeat(100) }, { name: 'b', text: 'y'.repeat(10) }], 20)
  assert.deepEqual(packed, { text: '', bytes: 0, included: [], dropped: ['a', 'b'], truncated: true })
  assert.equal(P.buildCompanionInjection(null), null)
  assert.equal(P.buildCompanionInjection({ companion: null }), null)
})

test('pure: memory extraction heuristics — questions/fillers dropped, dedupe, caps, tags', { skip: skipPure }, () => {
  const text = '我最近在学吉他，每天早上都会练半小时。你喜欢听什么音乐？你好！嗯嗯。今天天气不错'
  assert.deepEqual(P.extractMemoryCandidates(text), ['我最近在学吉他，每天早上都会练半小时。', '今天天气不错'])
  assert.deepEqual(P.extractMemoryCandidates('你好！'), [])
  assert.deepEqual(P.extractMemoryCandidates('   '), [])
  assert.deepEqual(P.extractMemoryCandidates('好的。谢谢！晚安～'), [])
  assert.deepEqual(P.extractMemoryCandidates('我家猫叫团子，它特别粘人。我家猫叫团子，它特别粘人。'), ['我家猫叫团子，它特别粘人。'], 'duplicate sentences collapse')
  assert.equal(P.extractMemoryCandidates('我喜欢红色。我喜欢蓝色。我喜欢绿色。我喜欢白色。', { maxItems: 2 }).length, 2)
  assert.equal(P.extractMemoryCandidates('我住在上海。', { minChars: 6 })[0], '我住在上海。')
  assert.equal(P.extractMemoryCandidates('我住在上海', { minChars: 5 }).length, 1)
  assert.equal(P.extractMemoryCandidates('天气不错', { minChars: 6 }).length, 0)
  assert.equal(P.extractMemoryCandidates('今天天气不错', { minChars: 7 }).length, 0)
  const long = P.extractMemoryCandidates('我' + '很'.repeat(400), { maxChars: 20 })[0]
  assert.equal(Array.from(long).length, 20)
  assert.ok(long.endsWith('…'))
  // An English question is dropped; a declarative sentence survives.
  assert.deepEqual(P.extractMemoryCandidates('Do you like tea? I drink green tea every morning.'), ['I drink green tea every morning.'])
  // Tags & dedupe normalisation.
  assert.equal(P.companionTag('c1'), 'companion:c1')
  assert.deepEqual(P.memoryTagsForCompanion('c1', ['偏好', 'companion:c1', '  ', '工作']), ['companion:c1', '偏好', '工作'])
  assert.deepEqual(P.memoryTagsForCompanion('c1'), ['companion:c1'])
  assert.equal(P.normalizeForDedupe(' 你好，世界！ '), P.normalizeForDedupe('你好世界'))
  assert.equal(P.recordKey('mem:旧 1'), 'mem_003A_65E7_00201')
})

test('pure: proactive timing mapping, titles, targets and reminder parsing', { skip: skipPure }, () => {
  const tz = P.defaultTimeZone()
  assert.ok(typeof tz === 'string' && tz.length > 0)
  assert.deepEqual(P.buildProactiveTiming({ kind: 'morning' }), { kind: 'daily', daily: { time: '08:00:00', time_zone: tz } })
  assert.deepEqual(P.buildProactiveTiming({ kind: 'night', timeZone: 'UTC' }), { kind: 'daily', daily: { time: '22:30:00', time_zone: 'UTC' } })
  assert.deepEqual(P.buildProactiveTiming({ kind: 'anniversary', time: '7:05' }), { kind: 'daily', daily: { time: '07:05:00', time_zone: tz } })
  assert.deepEqual(P.buildProactiveTiming({ kind: 'remind', time: '09:00', timeZone: 'Asia/Shanghai' }), { kind: 'daily', daily: { time: '09:00:00', time_zone: 'Asia/Shanghai' } })
  assert.throws(() => P.buildProactiveTiming({ kind: 'custom' }), /timing 或 time/)
  assert.throws(() => P.buildProactiveTiming({ kind: 'unknown' }), /未知/)
  // Explicit DSH schedule timing wins and is normalised to exactly kind + selector.
  assert.deepEqual(
    P.buildProactiveTiming({ kind: 'remind', timing: { kind: 'cron', cron: { expression: '0 9 * * 1', time_zone: 'UTC' }, extra: 1 } }),
    { kind: 'cron', cron: { expression: '0 9 * * 1', time_zone: 'UTC' } },
  )
  assert.deepEqual(P.buildProactiveTiming({ kind: 'remind', timing: { kind: 'at', at: ' 2027-01-02T00:00:00Z ' } }), { kind: 'at', at: '2027-01-02T00:00:00Z' })
  assert.deepEqual(P.buildProactiveTiming({ kind: 'remind', timing: { kind: 'every', every_seconds: 90 } }), { kind: 'every', every_seconds: 90 })
  assert.deepEqual(P.buildProactiveTiming({ kind: 'remind', timing: { kind: 'after', after_seconds: 60 } }), { kind: 'after', after_seconds: 60 })
  assert.deepEqual(P.buildProactiveTiming({ kind: 'custom', timing: { kind: 'weekly', weekly: { time: '08:00', time_zone: 'UTC', weekdays: [5, 1, 5, 8] } } }), { kind: 'weekly', weekly: { time: '08:00:00', time_zone: 'UTC', weekdays: [1, 5] } })
  assert.throws(() => P.buildProactiveTiming({ kind: 'remind', timing: { kind: 'every', every_seconds: 30 } }), /≥ 60/)
  assert.throws(() => P.buildProactiveTiming({ kind: 'remind', timing: { kind: 'after', after_seconds: 0 } }), /正数/)
  assert.throws(() => P.buildProactiveTiming({ kind: 'remind', timing: { kind: 'weekly', weekly: { time: '08:00', weekdays: [] } } }), /weekdays/)
  assert.throws(() => P.buildProactiveTiming({ kind: 'remind', time: '25:00' }), /无效/)
  assert.throws(() => P.normalizeTimeString('9:5'), /无效的时间格式/)
  assert.equal(P.normalizeTimeString('9:05'), '09:05:00')
  assert.equal(P.normalizeTimeString('09:05:07'), '09:05:07')
  assert.match(P.defaultProactiveText('morning', '小樱'), /^小樱来道早安啦/)
  assert.match(P.defaultProactiveText('night', '小樱'), /晚安/)
  assert.match(P.defaultProactiveText('anniversary', '小樱'), /特别的日子/)
  assert.equal(P.defaultProactiveText('remind', '小樱'), '')
  assert.equal(P.proactiveTitle('morning', '小樱'), '早安问候 · 小樱')
  assert.deepEqual(P.scheduleTargetFor('sess-9'), { kind: 'session', sessionId: 'sess-9' })
  assert.deepEqual(P.scheduleTargetFor(null), { kind: 'new_once', create: { agentPreset: 'mychat-companion' } })
  assert.equal(P.parseScheduleIdFromReminder('[SCHEDULE REMINDER]\nschedule_id_json: "schedule-123"\noccurrence_at: x'), 'schedule-123')
  assert.equal(P.parseScheduleIdFromReminder('plain text'), null)
  assert.equal(P.parseScheduleIdFromReminder('schedule_id_json: "bad\\"'), null)
})

test('pure: TTS parameter assembly (host_tts_speak shape) and voice normalisation', { skip: skipPure }, () => {
  assert.deepEqual(P.buildTtsParams({ text: ' 早安 ', rate: 99, volume: -5, voice: ' Microsoft Huihui Desktop ' }), { text: '早安', rate: 10, volume: 0, voice: 'Microsoft Huihui Desktop' })
  assert.deepEqual(P.buildTtsParams({ text: 'hi' }), { text: 'hi', rate: 0, volume: 100 })
  assert.deepEqual(P.buildTtsParams({ text: 'hi', rate: -99, volume: 250, voice: '  ' }), { text: 'hi', rate: -10, volume: 100 })
  assert.deepEqual(P.buildTtsParams({ text: 'hi', voice: 'evil\u0000voice\u001f' }), { text: 'hi', rate: 0, volume: 100, voice: 'evilvoice' })
  assert.throws(() => P.buildTtsParams({ text: '   ' }), /非空/)
  assert.throws(() => P.buildTtsParams({}), /非空/)
  assert.equal(Array.from(P.buildTtsParams({ text: '字'.repeat(6000) }).text).length, 5000, 'SAPI text capped at Rust MAX_TTS_CHARS')
  assert.equal(P.buildTtsParams({ text: 'hi', rate: 2.6 }).rate, 3, 'rate is rounded to an integer')
  assert.deepEqual(P.normalizeVoice({ engine: 'sapi', rate: 'abc', pitch: 50, voiceId: 'v1' }), { engine: 'sapi', rate: 0, pitch: 10, volume: 100, voiceId: 'v1' })
  assert.equal(P.normalizeVoice({ engine: 'bogus' }).engine, 'sapi')
  assert.equal(P.normalizeVoice({ engine: 'none' }).engine, 'none')
  assert.equal(P.normalizeVoice(null, { engine: 'sherpa', rate: 1, pitch: 1, volume: 50, voiceId: 'x' }).voiceId, 'x')
})

test('pure: message helpers — humanUserText / hasClaimedUserMessage exclude injections and reminders', { skip: skipPure }, () => {
  const messages = [
    { role: 'user', source: { kind: 'time-context', form: 'snapshot' }, content: [{ type: 'text', text: 'clock' }] },
    { role: 'user', source: { kind: 'mychat-companion', form: 'snapshot' }, content: [{ type: 'text', text: '【伙伴设定】' }] },
    human('我喜欢弹吉他'),
    assistant('听起来很棒'),
  ]
  assert.equal(P.humanUserText(messages), '我喜欢弹吉他')
  assert.equal(P.humanUserText([{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: '[SCHEDULE REMINDER]' }] }]), '', 'schedule reminders are not human text')
  assert.equal(P.humanUserText([]), '')
  assert.equal(P.hasClaimedUserMessage([messages[0], messages[1]]), false)
  assert.equal(P.hasClaimedUserMessage([messages[0], human('x')]), true)
  assert.equal(P.hasClaimedUserMessage([{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: 'g' }] }]), true)
  assert.equal(P.hasClaimedUserMessage([assistant('x')]), false)
  assert.equal(P.messageText({ content: 'plain' }), 'plain')
  assert.equal(P.messageText({ content: [{ type: 'reasoning', text: 'r' }, { type: 'text', text: 'a' }] }), 'a')
})

// ── service over real cordis + storage-domain ────────────────────────────────────────────────────

test('service: ping + companion CRUD round-trip, per-record persistence (k() keys), structured errors', { skip: skipService }, async () => {
  const k = await boot()
  try {
    assert.deepEqual(k.kernel.ping(), { pong: true, namespace: 'companion', package: '@mychat/kernel-companion', stub: false })
    const created = await k.kernel.create({ id: 'c1', name: '小樱', personaPrompt: '你是小樱，一位温柔的伙伴。', voice: { engine: 'sapi', voiceId: 'Microsoft Huihui Desktop', rate: 1 } })
    assert.equal(created.created, true)
    assert.equal(created.companion.id, 'c1')
    assert.equal(created.companion.levelLabel, '初识')
    assert.equal(created.companion.level, 0)
    // Per-record file under <data>/mychat_companion/companions/<key>.json.
    const file = path.join(k.dir, 'data', 'mychat_companion', 'companions', 'c1.json')
    assert.equal(existsSync(file), true, `expected per-record file ${file}`)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).record.name, '小樱')
    assert.ok(readdirSync(path.join(k.dir, 'data', 'mychat_companion')).some(name => name.endsWith('.json')), 'global file written')
    // Already exists → companion/already-exists.
    await companionError(k.kernel.create({ id: 'c1', name: '重复' }), 'companion/already-exists')
    // Weird id lives at its k()-escaped key.
    const weirdId = '陪 伴:1'
    const weird = await k.kernel.create({ id: weirdId, name: '旧键形伙伴' })
    assert.equal(weird.created, true)
    assert.equal(existsSync(path.join(k.dir, 'data', 'mychat_companion', 'companions', `${P.recordKey(weirdId)}.json`)), true)
    assert.equal((await k.kernel.get(weirdId)).companion.name, '旧键形伙伴')
    // Read / list / update.
    const listed = await k.kernel.list()
    assert.equal(listed.total, 2)
    const updated = await k.kernel.update({ id: 'c1', name: '小樱二号', speechStyle: '温柔', proactive: false })
    assert.equal(updated.companion.name, '小樱二号')
    assert.equal(updated.companion.speechStyle, '温柔')
    assert.equal(updated.companion.proactive, false)
    assert.equal(updated.companion.personaPrompt, '你是小樱，一位温柔的伙伴。', 'absent patch fields keep their stored values')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).record.name, '小樱二号')
    assert.equal((await k.kernel.get('missing')).companion, null)
    // Errors carry stable RemoteError codes.
    await companionError(k.kernel.get(''), 'companion/invalid-argument')
    await companionError(k.kernel.create({ name: '   ' }), 'companion/invalid-argument')
    await companionError(k.kernel.create(null), 'companion/invalid-argument')
    await companionError(k.kernel.update({ id: 'nope', name: 'x' }), 'companion/not-found')
    await companionError(k.kernel.update({ name: 'x' }), 'companion/invalid-argument')
    // Delete cascades diaries / mood logs / proactive rows.
    await k.kernel.addAffinity('c1', 5, 'test')
    const mood = await k.kernel.moodLog({ companionId: 'c1', label: '开心' })
    const diary = await k.kernel.diaryGenerate({ companionId: 'c1', summaryMd: '## 手写日记' })
    assert.ok(mood.moodLog.id && diary.diary.id)
    const del = await k.kernel.delete('c1')
    assert.deepEqual(del, { deleted: true, removed: { diaries: 1, moodLogs: 1, proactive: 0, schedules: 0 } })
    assert.equal((await k.kernel.list()).total, 1)
    assert.equal((await k.kernel.listDiaries({})).total, 0)
    assert.equal((await k.kernel.listMoodLogs({})).total, 0)
    assert.equal((await k.kernel.delete('c1')).deleted, false)
    // Deleting the active companion moves "active" to the remaining one.
    const g = k.ctx.storageDomain.get('mychat_companion').global.get()
    assert.equal(g.activeCompanionId, weirdId)
  } finally {
    await k.cleanup()
  }
})

test('service: moodLog stores, replies, mirrors emotion and emits companion.mood_logged; setEmotion + list/delete', { skip: skipService }, async () => {
  const k = await boot()
  const events = []
  k.ctx.on('companion.mood_logged', payload => events.push(payload))
  try {
    await k.kernel.create({ id: 'c1', name: '小樱' })
    const logged = await k.kernel.moodLog({ companionId: 'c1', label: '开心', note: '考完试啦' })
    assert.equal(logged.moodLog.score, 2)
    assert.equal(logged.moodLog.label, '开心')
    assert.equal(logged.moodLog.date, '2027-01-01')
    assert.equal(logged.moodLog.note, '考完试啦')
    assert.match(logged.reply, /开心/)
    assert.equal(logged.companion.emotion.label, 'happy')
    assert.equal(logged.companion.emotion.valence, 0.8)
    assert.equal(logged.companion.emotion.arousal, 0.6)
    assert.equal(events.length, 1)
    assert.equal(events[0].companionId, 'c1')
    assert.equal(events[0].moodLogId, logged.moodLog.id)
    assert.equal(events[0].score, 2)
    assert.equal(events[0].label, '开心')
    assert.equal(events[0].date, '2027-01-01')
    assert.equal(events[0].reply, logged.reply)
    // A second log on another day; listing filters by companion and date range.
    const low = await k.kernel.moodLog({ companionId: 'c1', label: '有点低落', date: '2027-01-03' })
    assert.equal(low.moodLog.score, -1)
    assert.equal(low.companion.emotion.label, 'worried')
    assert.equal(events.length, 2)
    const all = await k.kernel.listMoodLogs({ companionId: 'c1' })
    assert.equal(all.total, 2)
    assert.deepEqual(all.moodLogs.map(m => m.date), ['2027-01-03', '2027-01-01'])
    assert.equal((await k.kernel.listMoodLogs({ companionId: 'c1', from: '2027-01-02' })).total, 1)
    assert.equal((await k.kernel.listMoodLogs({ companionId: 'other' })).total, 0)
    assert.equal((await k.kernel.deleteMoodLog(low.moodLog.id)).deleted, true)
    assert.equal((await k.kernel.listMoodLogs({})).total, 1)
    // Errors.
    await companionError(k.kernel.moodLog({ companionId: 'nope', label: '开心' }), 'companion/not-found')
    await companionError(k.kernel.moodLog({ label: '开心' }), 'companion/invalid-argument')
    await companionError(k.kernel.moodLog({ companionId: 'c1', label: 'x', score: 'abc' }), 'companion/invalid-argument')
    // setEmotion: label preset, explicit numbers clamped, missing companion.
    const emotional = await k.kernel.setEmotion('c1', { label: 'tired' })
    assert.equal(emotional.companion.emotion.label, 'tired')
    assert.equal(emotional.companion.emotion.valence, -0.3)
    const forced = await k.kernel.setEmotion('c1', { label: 'custom', valence: 5, arousal: 9 })
    assert.equal(forced.emotion.valence, 1)
    assert.equal(forced.emotion.arousal, 1)
    await companionError(k.kernel.setEmotion('nope', { label: 'x' }), 'companion/not-found')
  } finally {
    await k.cleanup()
  }
})

test('service: addAffinity daily soft cap + settings + healthStatus + level-up milestone', { skip: skipService }, async () => {
  const k = await boot()
  try {
    await k.kernel.create({ id: 'c1', name: '小樱' })
    const defaults = await k.kernel.getSettings()
    assert.equal(defaults.settings.dailyAffinityCap, 30)
    assert.equal(defaults.settings.healthHintsEnabled, true)
    // Lower the soft cap to 5 for the test.
    const patched = await k.kernel.updateSettings({ dailyAffinityCap: 5, longSessionTurns: 3 })
    assert.equal(patched.settings.dailyAffinityCap, 5)
    assert.equal(patched.settings.longSessionTurns, 3)
    const a = await k.kernel.addAffinity('c1', 3, '聊天')
    assert.equal(a.gained, 3)
    assert.equal(a.capped, false)
    assert.equal(a.companion.affinity, 3)
    assert.equal(a.dailyGained, 3)
    assert.equal(a.dailyCap, 5)
    assert.equal(a.reason, '聊天')
    const b = await k.kernel.addAffinity('c1', 3, '聊天')
    assert.equal(b.requested, 3)
    assert.equal(b.gained, 2, 'only 2 points remain in today\'s budget')
    assert.equal(b.capped, true)
    assert.equal(b.capReached, true)
    assert.equal(b.companion.affinity, 5)
    assert.match(b.healthHint, /每日上限（5）/)
    const c = await k.kernel.addAffinity('c1', 4, '继续')
    assert.equal(c.gained, 0)
    assert.equal(c.capped, true)
    assert.equal(c.companion.affinity, 5)
    const health = await k.kernel.healthStatus({ companionId: 'c1' })
    assert.equal(health.dailyGained, 5)
    assert.equal(health.dailyCap, 5)
    assert.equal(health.capped, true)
    assert.equal(health.interactionsToday, 3)
    assert.equal(health.longSession, true, '3 interactions reach longSessionTurns=3')
    assert.match(health.healthHint, /每日上限（5）/)
    assert.match(health.healthHint, /已经聊了 3 轮/)
    assert.equal(health.levelLabel, '初识')
    // Raising the cap lets affinity grow again; crossing 10 yields the Lv.1 milestone.
    await k.kernel.updateSettings({ dailyAffinityCap: 100 })
    const d = await k.kernel.addAffinity('c1', 8, '一起完成了一件事')
    assert.equal(d.gained, 8)
    assert.equal(d.companion.affinity, 13)
    assert.equal(d.levelBefore, 0)
    assert.equal(d.levelAfter, 1)
    assert.equal(d.levelUp, true)
    assert.equal(d.milestone, '关系升级：熟悉（Lv.1）')
    assert.equal(d.companion.levelLabel, '熟悉')
    // Loss applies immediately without touching the daily budget.
    const before = (await k.kernel.get('c1')).companion.affinity
    const loss = await k.kernel.addAffinity('c1', -4, '争吵')
    assert.equal(loss.gained, -4)
    assert.equal(loss.companion.affinity, before - 4)
    assert.equal(loss.dailyGained, 13)
    // Disabling health hints removes the hint text.
    await k.kernel.updateSettings({ healthHintsEnabled: false })
    assert.equal((await k.kernel.healthStatus({ companionId: 'c1' })).healthHint, null)
    await companionError(k.kernel.addAffinity('c1', 'abc', ''), 'companion/invalid-argument')
    await companionError(k.kernel.addAffinity('nope', 1, ''), 'companion/not-found')
    await companionError(k.kernel.healthStatus({ companionId: 'nope' }), 'companion/not-found')
    await companionError(k.kernel.updateSettings(null), 'companion/invalid-argument')
  } finally {
    await k.cleanup()
  }
})

test('service: memory via kernel-memory interface — remember / recall / extractMemory (companion:<id> tags, dedupe)', { skip: skipService }, async () => {
  const memory = fakeMemory()
  const k = await boot({ memory })
  try {
    await k.kernel.create({ id: 'c1', name: '小樱' })
    const remembered = await k.kernel.remember({ companionId: 'c1', content: '用户喜欢喝美式咖啡，不加糖。', tags: ['偏好'] })
    assert.equal(remembered.created, true)
    assert.deepEqual(remembered.tags, ['companion:c1', '偏好'])
    assert.equal(memory.calls.save.at(-1).content, '用户喜欢喝美式咖啡，不加糖。')
    assert.deepEqual(memory.calls.save.at(-1).tags, ['companion:c1', '偏好'])
    const recalled = await k.kernel.recall({ companionId: 'c1', query: '美式咖啡', topK: 3 })
    assert.equal(recalled.total, 1)
    assert.equal(recalled.results[0].content, '用户喜欢喝美式咖啡，不加糖。')
    assert.deepEqual(memory.calls.search.at(-1).options, { topK: 3, tags: ['companion:c1'] })
    // Extraction: declarative sentence kept, question dropped; second run deduplicates via memory.search.
    const text = '我最近在学吉他，每天早上都会练半小时。你喜欢听什么音乐？'
    const first = await k.kernel.extractMemory({ companionId: 'c1', text })
    assert.deepEqual(first.candidates, ['我最近在学吉他，每天早上都会练半小时。'])
    assert.equal(first.written.length, 1)
    assert.equal(first.written[0].content, '我最近在学吉他，每天早上都会练半小时。')
    assert.deepEqual(first.skipped, [])
    assert.deepEqual(memory.calls.save.at(-1).tags, ['companion:c1'])
    const again = await k.kernel.extractMemory({ companionId: 'c1', text })
    assert.equal(again.written.length, 0)
    assert.deepEqual(again.skipped, ['我最近在学吉他，每天早上都会练半小时。'])
    // Nothing extractable → no writes; missing text/session → empty outcome.
    const empty = await k.kernel.extractMemory({ companionId: 'c1', text: '你好！' })
    assert.deepEqual(empty, { candidates: [], written: [], skipped: [] })
    assert.deepEqual(await k.kernel.extractMemory({ companionId: 'c1' }), { candidates: [], written: [], skipped: [] })
    // Input validation.
    await companionError(k.kernel.remember({ companionId: 'c1', content: '  ' }), 'companion/invalid-argument')
    await companionError(k.kernel.remember({ companionId: 'nope', content: 'x' }), 'companion/not-found')
    await companionError(k.kernel.recall({ companionId: 'c1', query: '' }), 'companion/invalid-argument')
    await companionError(k.kernel.extractMemory({ companionId: 'nope', text: 'x' }), 'companion/not-found')
  } finally {
    await k.cleanup()
  }
  // Without kernel-memory mounted, memory RPCs fail with companion/memory-unavailable.
  const bare = await boot()
  try {
    await bare.kernel.create({ id: 'c1', name: '小樱' })
    await companionError(bare.kernel.remember({ companionId: 'c1', content: 'x' }), 'companion/memory-unavailable')
    await companionError(bare.kernel.extractMemory({ companionId: 'c1', text: '我喜欢弹吉他很久了。' }), 'companion/memory-unavailable')
    assert.deepEqual(await bare.kernel.recall({ companionId: 'c1', query: '吉他' }), { query: '吉他', results: [], total: 0 })
  } finally {
    await bare.cleanup()
  }
})

test('service: diaryGenerate (manual summary + auto synthesis from moods/turns/memories) and list/get/delete', { skip: skipService }, async () => {
  const memory = fakeMemory()
  const k = await boot({ memory })
  try {
    await k.kernel.create({ id: 'c1', name: '小樱' })
    await k.kernel.moodLog({ companionId: 'c1', label: '开心', note: '天气很好' })
    await k.kernel.remember({ companionId: 'c1', content: '用户喜欢弹吉他' })
    // Buffered conversation for today (via the session/event listener).
    k.kernel.onSessionEvent({ id: 's1', header: { agentPreset: 'mychat-companion' } }, { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我今天弹了一会儿吉他。' }] } })
    k.kernel.onSessionEvent({ id: 's1', header: { agentPreset: 'mychat-companion' } }, { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '听起来很惬意呢！' }] } } })
    const generated = await k.kernel.diaryGenerate({ companionId: 'c1', sessionId: 's1' })
    assert.equal(generated.created, true)
    assert.equal(generated.diary.id, 'diary-c1-2027-01-01')
    assert.equal(generated.diary.date, '2027-01-01')
    assert.equal(generated.diary.auto, false)
    assert.equal(generated.diary.sessionId, 's1')
    const md = generated.diary.summaryMd
    assert.ok(md.startsWith('# 2027-01-01 · 和小樱的一天'))
    assert.ok(md.includes('## 今日心情') && md.includes('- 开心（+2）：天气很好'))
    assert.ok(md.includes('## 聊过的话题') && md.includes('- 你：我今天弹了一会儿吉他。') && md.includes('- 小樱：听起来很惬意呢！'))
    assert.ok(md.includes('## 记住的事') && md.includes('- 用户喜欢弹吉他'))
    // Upsert: same id, createdAt kept, updatedAt bumped.
    const second = await k.kernel.diaryGenerate({ companionId: 'c1', sessionId: 's1', summaryMd: '## 手写日记\n今天很特别。' })
    assert.equal(second.created, false)
    assert.equal(second.diary.id, generated.diary.id)
    assert.equal(second.diary.createdAt, generated.diary.createdAt)
    assert.equal(second.diary.summaryMd, '## 手写日记\n今天很特别。')
    const listed = await k.kernel.listDiaries({ companionId: 'c1' })
    assert.equal(listed.total, 1)
    assert.equal((await k.kernel.listDiaries({ companionId: 'c1', from: '2027-01-02' })).total, 0)
    assert.equal((await k.kernel.getDiary(generated.diary.id)).diary.summaryMd, '## 手写日记\n今天很特别。')
    // Another day with nothing → minimal diary text.
    const blank = await k.kernel.diaryGenerate({ companionId: 'c1', date: '2026-12-25' })
    assert.ok(blank.diary.summaryMd.includes('今天没有留下特别的记录'))
    assert.equal((await k.kernel.listDiaries({ companionId: 'c1' })).total, 2)
    // Delete.
    assert.equal((await k.kernel.deleteDiary(blank.diary.id)).deleted, true)
    assert.equal((await k.kernel.getDiary(blank.diary.id)).diary, null)
    assert.equal((await k.kernel.deleteDiary(blank.diary.id)).deleted, false)
    await companionError(k.kernel.diaryGenerate({ companionId: 'nope' }), 'companion/not-found')
    await companionError(k.kernel.diaryGenerate({}), 'companion/invalid-argument')
  } finally {
    await k.cleanup()
  }
})

test('service: proactive greetings sync with the DSH schedule service; delivery receipts from session/event', { skip: skipService }, async () => {
  const schedule = fakeSchedule()
  const k = await boot({ schedule })
  try {
    await k.kernel.create({ id: 'c1', name: '小樱' })
    // morning → daily 08:00 default text; no bound session → new_once mychat-companion target.
    const morning = await k.kernel.proactiveCreate({ companionId: 'c1', kind: 'morning' })
    assert.equal(morning.scheduled, true)
    assert.equal(morning.scheduleId, 'schedule-fake-1')
    assert.equal(morning.proactive.kind, 'morning')
    assert.match(morning.proactive.text, /^小樱来道早安啦/)
    assert.deepEqual(morning.proactive.timing, { kind: 'daily', daily: { time: '08:00:00', time_zone: P.defaultTimeZone() } })
    const createCall = schedule.calls.create[0]
    assert.equal(createCall.title, '早安问候 · 小樱')
    assert.equal(createCall.prompt, morning.proactive.text)
    assert.deepEqual(createCall.target, { kind: 'new_once', create: { agentPreset: 'mychat-companion' } })
    assert.equal(schedule.tasks.get('schedule-fake-1').status, 'active')
    // Bind a session → next proactive targets it; explicit timing passes through; remind needs text.
    await k.kernel.chatConfig({ companionId: 'c1', sessionId: 'sess-1' })
    const remind = await k.kernel.proactiveCreate({ companionId: 'c1', kind: 'remind', text: '该喝水啦', timing: { kind: 'at', at: '2027-01-02T03:00:00.000Z' } })
    assert.equal(remind.proactive.scheduleId, 'schedule-fake-2')
    assert.deepEqual(schedule.calls.create[1].target, { kind: 'session', sessionId: 'sess-1' })
    assert.deepEqual(schedule.calls.create[1].timing, { kind: 'at', at: '2027-01-02T03:00:00.000Z' })
    assert.equal(schedule.calls.create[1].title, '提醒 · 小樱')
    await companionError(k.kernel.proactiveCreate({ companionId: 'c1', kind: 'remind' }), 'companion/invalid-argument')
    await companionError(k.kernel.proactiveCreate({ companionId: 'c1', kind: 'bogus', text: 'x' }), 'companion/invalid-argument')
    await companionError(k.kernel.proactiveCreate({ companionId: 'nope', kind: 'night' }), 'companion/not-found')
    assert.equal((await k.kernel.listProactive({ companionId: 'c1' })).total, 2)
    // Created disabled → schedule task paused right after creation.
    const paused = await k.kernel.proactiveCreate({ companionId: 'c1', kind: 'night', enabled: false })
    assert.equal(paused.proactive.enabled, false)
    assert.equal(schedule.tasks.get(paused.proactive.scheduleId).status, 'paused')
    // Update: pause / resume + retime go through schedule.edit; text/title mirror into the task.
    const off = await k.kernel.updateProactive({ id: morning.proactive.id, patch: { enabled: false } })
    assert.equal(off.proactive.enabled, false)
    assert.equal(off.scheduleUpdated, true)
    assert.deepEqual(schedule.calls.edit.at(-1), { id: 'schedule-fake-1', action: 'update', patch: { active: false } })
    assert.equal(schedule.tasks.get('schedule-fake-1').status, 'paused')
    const on = await k.kernel.updateProactive({ id: morning.proactive.id, patch: { enabled: true, time: '07:30', text: '早安，今天也要加油！' } })
    assert.equal(on.proactive.enabled, true)
    assert.deepEqual(schedule.calls.edit.at(-1).patch, { prompt: '早安，今天也要加油！', timing: { kind: 'daily', daily: { time: '07:30:00', time_zone: P.defaultTimeZone() } }, active: true })
    assert.equal(schedule.tasks.get('schedule-fake-1').status, 'active')
    assert.equal(schedule.tasks.get('schedule-fake-1').record.prompt, '早安，今天也要加油！')
    // Resuming an expired one-shot `at` surfaces the schedule input error as schedule/input-invalid.
    const expired = await k.kernel.proactiveCreate({ companionId: 'c1', kind: 'remind', text: '旧提醒', timing: { kind: 'at', at: '2026-12-31T00:00:00.000Z' }, enabled: false })
    await companionError(k.kernel.updateProactive({ id: expired.proactive.id, patch: { enabled: true } }), 'schedule/input-invalid')
    // Delivery receipt: DSH schedule delivers a `schedule` user message carrying schedule_id_json.
    const reminderText = `[SCHEDULE REMINDER]\nschedule_id_json: "schedule-fake-1"\noccurrence_at: 2027-01-02T00:08:00.000Z\nreminder_prompt_json: "早安，今天也要加油！"`
    k.kernel.onSessionEvent({ id: 'sess-1', header: { agentPreset: 'mychat-companion' } }, { type: 'user/message', data: { role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: reminderText }] } })
    await k.kernel.flushPending()
    const afterDelivery = (await k.kernel.listProactive({ companionId: 'c1' })).proactive.find(p => p.id === morning.proactive.id)
    assert.equal(afterDelivery.deliveryCount, 1)
    assert.equal(afterDelivery.lastDeliveredAt, NOW_ISO)
    assert.equal(afterDelivery.lastSessionId, 'sess-1')
    // Deliveries for unknown schedule ids are ignored; the human buffer is not polluted by schedule messages.
    k.kernel.onSessionEvent({ id: 'sess-1', header: { agentPreset: 'mychat-companion' } }, { type: 'user/message', data: { role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: 'schedule_id_json: "schedule-unknown"' }] } })
    await k.kernel.flushPending()
    // Delete removes the task from the schedule service; missing task counts as removed.
    const removed = await k.kernel.deleteProactive(morning.proactive.id)
    assert.deepEqual(removed, { deleted: true, scheduleRemoved: true })
    assert.equal(schedule.tasks.has('schedule-fake-1'), false)
    assert.equal((await k.kernel.deleteProactive(morning.proactive.id)).deleted, false)
    assert.equal((await k.kernel.listProactive({ companionId: 'c1' })).total, 3, 'remind, paused night and the expired reminder remain')
    await companionError(k.kernel.updateProactive({ id: 'nope', patch: { enabled: false } }), 'companion/not-found')
  } finally {
    await k.cleanup()
  }
  // Without the schedule service, proactive creation fails cleanly with companion/schedule-unavailable.
  const bare = await boot()
  try {
    await bare.kernel.create({ id: 'c1', name: '小樱' })
    await companionError(bare.kernel.proactiveCreate({ companionId: 'c1', kind: 'morning' }), 'companion/schedule-unavailable')
  } finally {
    await bare.cleanup()
  }
})

test('service: ttsSpeak assembles host.call("tts.speak") params from the companion voice (no real speech)', { skip: skipService }, async () => {
  const host = fakeHost({ failTts: 'fail-tts' })
  const k = await boot({ host })
  try {
    await k.kernel.create({ id: 'c1', name: '小樱', voice: { engine: 'sapi', voiceId: 'Microsoft Huihui Desktop', rate: 2, pitch: 1, volume: 80 } })
    const spoken = await k.kernel.ttsSpeak({ companionId: 'c1', text: '早安呀' })
    assert.equal(spoken.spoken, true)
    assert.equal(spoken.engine, 'sapi')
    assert.equal(spoken.companionId, 'c1')
    assert.deepEqual(spoken.params, { text: '早安呀', rate: 2, volume: 80, voice: 'Microsoft Huihui Desktop' })
    assert.equal(host.calls.length, 1)
    assert.equal(host.calls[0].method, 'host.call')
    assert.deepEqual(host.calls[0].params, { fn: 'tts.speak', params: { text: '早安呀', rate: 2, volume: 80, voice: 'Microsoft Huihui Desktop' } })
    // Explicit overrides win; clamps apply.
    const overridden = await k.kernel.ttsSpeak({ companionId: 'c1', text: ' 换个声音 ', rate: 99, voice: 'Other Voice' })
    assert.deepEqual(overridden.params, { text: '换个声音', rate: 10, volume: 80, voice: 'Other Voice' })
    // engine 'none' → no-op, no host.call; engine 'sherpa' → unsupported in 0.6.0 (SAPI only, R13).
    await k.kernel.update({ id: 'c1', voice: { engine: 'none' } })
    const silent = await k.kernel.ttsSpeak({ companionId: 'c1', text: '不会出声' })
    assert.equal(silent.spoken, false)
    assert.equal(silent.reason, 'voice-disabled')
    assert.equal(host.calls.length, 2, 'engine none never touches the host pipe')
    await k.kernel.update({ id: 'c1', voice: { engine: 'sherpa' } })
    const unsupported = await k.kernel.ttsSpeak({ companionId: 'c1', text: '雪帕' })
    assert.equal(unsupported.spoken, false)
    assert.equal(unsupported.reason, 'engine-unsupported')
    // Host failure passes its code/message through; Rust-side validation errors keep their code.
    await k.kernel.update({ id: 'c1', voice: { engine: 'sapi' } })
    await companionError(k.kernel.ttsSpeak({ companionId: 'c1', text: 'fail-tts' }), 'host/failed')
    await companionError(k.kernel.ttsSpeak({ companionId: 'c1', text: '   ' }), 'companion/invalid-argument')
    await companionError(k.kernel.ttsSpeak({ companionId: 'nope', text: 'x' }), 'companion/not-found')
    // Without companionId the request speaks with explicit params only.
    const adHoc = await k.kernel.ttsSpeak({ text: '无伙伴朗读', rate: -3, volume: 50 })
    assert.deepEqual(adHoc.params, { text: '无伙伴朗读', rate: -3, volume: 50 })
  } finally {
    await k.cleanup()
  }
  // No host pipe (mychatHost missing) → host/unavailable.
  const bare = await boot()
  try {
    await bare.kernel.create({ id: 'c1', name: '小樱' })
    await companionError(bare.kernel.ttsSpeak({ companionId: 'c1', text: '你好' }), 'host/unavailable')
  } finally {
    await bare.cleanup()
  }
})

test('service: pre-step injection for mychat-companion sessions (persona+emotion+affinity+health+memory ≤8KB), skipped elsewhere', { skip: skipService }, async () => {
  const memory = fakeMemory()
  const k = await boot({ memory })
  try {
    await k.kernel.create({ id: 'c1', name: '小樱', personaPrompt: '你是小樱，一位温柔细心的伙伴，喜欢听人分享日常。', speechStyle: '温柔、慢条斯理' })
    await k.kernel.setEmotion('c1', { label: 'affectionate' })
    await k.kernel.addAffinity('c1', 12, '认识')
    const saved = await k.kernel.remember({ companionId: 'c1', content: '用户喜欢弹吉他，每天晚上练半小时' })
    const base = () => ({ kind: 'enter', messages: [human('我最近又拿起吉他了')] })
    const payload = { agent: { session: { id: 'sess-1', header: { agentPreset: 'mychat-companion' } } }, step: 1 }
    const injected = await k.ctx.waterfall('agent/pre-step', payload, base)
    assert.equal(injected.kind, 'enter')
    assert.equal(injected.messages.length, 2)
    const message = injected.messages[1]
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, 'mychat-companion')
    assert.equal(message.source.form, 'snapshot')
    const receipt = message.source.injections[0]
    assert.equal(receipt.plugin, 'kernel-companion')
    assert.equal(receipt.companionId, 'c1')
    assert.equal(receipt.emotion, 'affectionate')
    assert.equal(receipt.level, 1)
    assert.equal(receipt.healthHint, true)
    assert.deepEqual(receipt.sections, ['persona', 'emotion', 'affinity', 'health', 'memories'])
    assert.deepEqual(receipt.memoryIds, [saved.memory.id])
    assert.equal(receipt.hash, P.fnv1aHex(message.content[0].text))
    const text = message.content[0].text
    assert.ok(text.includes('【伙伴设定】') && text.includes('你是「小樱」') && text.includes('温柔细心的伙伴') && text.includes('说话风格：温柔、慢条斯理'))
    assert.ok(text.includes('【当前情绪】') && text.includes('「亲昵」'))
    assert.ok(text.includes('【你们的关系】') && text.includes('Lv.1「熟悉」（12/100）'))
    assert.ok(text.includes('【健康使用提示】'))
    assert.ok(text.includes('【关于用户的记忆】') && text.includes('用户喜欢弹吉他，每天晚上练半小时'))
    assert.ok(receipt.bytes <= 8192 && Buffer.byteLength(text, 'utf8') === receipt.bytes)
    assert.equal(Object.isFrozen(message), true, 'createUserMessage freezes the message')
    assert.deepEqual(memory.calls.search.at(-1).options, { topK: 5, tags: ['companion:c1'] })
    // The lazy session binding stuck: the session now resolves directly to c1.
    assert.ok((await k.kernel.get('c1')).companion.sessionIds.includes('sess-1'))
    // Skips: other presets, reject decisions, later steps, non-user steps.
    const otherPreset = await k.ctx.waterfall('agent/pre-step', { agent: { session: { id: 'sess-1', header: { agentPreset: 'mychat-work' } } }, step: 1 }, base)
    assert.equal(otherPreset.messages.length, 1)
    const rejected = await k.ctx.waterfall('agent/pre-step', payload, () => ({ kind: 'reject' }))
    assert.deepEqual(rejected, { kind: 'reject' })
    const step2 = await k.ctx.waterfall('agent/pre-step', { ...payload, step: 2 }, base)
    assert.equal(step2.messages.length, 1)
    const clockOnly = await k.ctx.waterfall('agent/pre-step', payload, () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'time-context', form: 'snapshot' }, content: [{ type: 'text', text: 'clock' }] }] }))
    assert.equal(clockOnly.messages.length, 1, 'plugin snapshots are not claimed user input')
    // A schedule-delivered reminder still receives the snapshot (no human query → no memory retrieval).
    const scheduleMsgs = await k.ctx.waterfall('agent/pre-step', payload, () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: '[SCHEDULE REMINDER]' }] }] }))
    assert.equal(scheduleMsgs.messages.length, 2)
    // previewInjection mirrors the snapshot.
    const preview = await k.kernel.previewInjection({ companionId: 'c1', query: '我最近又拿起吉他了' })
    assert.ok(preview.injection.text.includes('【伙伴设定】') && preview.injection.bytes <= 8192)
    assert.deepEqual(preview.injection.memoryIds, [saved.memory.id])
    await companionError(k.kernel.previewInjection({ companionId: 'nope' }), 'companion/not-found')
  } finally {
    await k.cleanup()
  }
  // Without kernel-memory the snapshot still contains persona/emotion/affinity/health (no memories).
  const bare = await boot()
  try {
    await bare.kernel.create({ id: 'c1', name: '小樱' })
    const injected = await bare.ctx.waterfall('agent/pre-step', { agent: { session: { id: 's1', header: { agentPreset: 'mychat-companion' } } }, step: 1 }, () => ({ kind: 'enter', messages: [human('在吗')] }))
    assert.equal(injected.messages.length, 2)
    const text = injected.messages[1].content[0].text
    assert.ok(text.includes('【伙伴设定】') && text.includes('【健康使用提示】'))
    assert.equal(text.includes('【关于用户的记忆】'), false)
    assert.deepEqual(injected.messages[1].source.injections[0].memoryIds, [])
  } finally {
    await bare.cleanup()
  }
})

test('service: companion_* tools execute over real storage; create from character card (characters service)', { skip: skipService }, async () => {
  const memory = fakeMemory()
  const host = fakeHost()
  const characters = {
    async get(id) {
      if (id === 'card-1') return { id: 'card-1', name: '艾琳', personality: '冷静', description: '森林里的游侠', scenario: '林间小屋' }
      if (id === 'card-2') return { id: 'card-2', name: '系统角色', system_prompt: '你是系统角色，说话简洁。' }
      return null
    },
  }
  const k = await boot({ memory, host, characters })
  try {
    assert.deepEqual(k.tools.map(t => t.name), ['companion_status', 'companion_mood', 'companion_remember', 'companion_say', 'companion_diaries'])
    // From a character card: name + composed persona.
    const fromCard = await k.kernel.create({ characterId: 'card-1' })
    assert.equal(fromCard.companion.name, '艾琳')
    assert.equal(fromCard.companion.characterId, 'card-1')
    assert.equal(fromCard.companion.personaPrompt, '角色名：艾琳\n性格：冷静\n设定：森林里的游侠\n场景：林间小屋')
    // system_prompt wins; explicit name/persona win over the card.
    const sysCard = await k.kernel.create({ characterId: 'card-2' })
    assert.equal(sysCard.companion.personaPrompt, '你是系统角色，说话简洁。')
    const explicit = await k.kernel.create({ characterId: 'card-1', id: 'c-explicit', name: '我的艾琳', personaPrompt: '我最喜欢的伙伴' })
    assert.equal(explicit.companion.name, '我的艾琳')
    assert.equal(explicit.companion.personaPrompt, '我最喜欢的伙伴')
    await companionError(k.kernel.create({ characterId: 'card-missing' }), 'companion/invalid-argument')
    // Tools: companion_status (active companion when no id), companion_mood, companion_remember, companion_say, companion_diaries.
    const status = await k.tools.find(t => t.name === 'companion_status').execute({})
    assert.equal(status.companionId, fromCard.companion.id)
    assert.equal(status.name, '艾琳')
    assert.equal(status.emotionLabel, 'calm')
    assert.equal(status.dailyCap, 30)
    const mood = await k.tools.find(t => t.name === 'companion_mood').execute({ companionId: fromCard.companion.id, label: '还不错' })
    assert.equal(mood.score, 1)
    assert.match(mood.reply, /还不错/)
    assert.ok(mood.moodLogId.length > 0)
    const remember = await k.tools.find(t => t.name === 'companion_remember').execute({ companionId: fromCard.companion.id, content: '用户养了一只叫团子的猫', tags: ['宠物'] })
    assert.deepEqual(remember.tags, [`companion:${fromCard.companion.id}`, '宠物'])
    assert.ok(remember.memoryId.length > 0)
    const say = await k.tools.find(t => t.name === 'companion_say').execute({ companionId: fromCard.companion.id, text: '你好呀' })
    assert.deepEqual(say, { spoken: true, engine: 'sapi', reason: '' })
    assert.equal(host.calls.at(-1).params.fn, 'tts.speak')
    await k.kernel.diaryGenerate({ companionId: fromCard.companion.id, summaryMd: '# 今天\n一起聊天了。' })
    const diaries = await k.tools.find(t => t.name === 'companion_diaries').execute({ companionId: fromCard.companion.id })
    assert.equal(diaries.count, 1)
    assert.ok(diaries.diaries[0].summaryMd.includes('一起聊天了。'))
    // Tool errors are plain errors (the tool pipeline records them).
    await assert.rejects(() => k.tools.find(t => t.name === 'companion_remember').execute({ companionId: 'nope', content: 'x' }), /不存在/)
    // chatConfig binds + reports the active companion; explicit session makes it the target.
    const cfg = await k.kernel.chatConfig({ companionId: fromCard.companion.id, sessionId: 'chat-sess-1' })
    assert.equal(cfg.agentPreset, 'mychat-companion')
    assert.equal(cfg.sessionId, 'chat-sess-1')
    assert.equal(cfg.voice.engine, 'sapi')
    assert.equal(cfg.injectionMaxBytes, 8192)
    assert.ok(cfg.greeting.length > 0)
    assert.ok(typeof cfg.healthHint === 'string' && cfg.healthHint.includes('【健康使用提示】'))
    await companionError(k.kernel.chatConfig({ companionId: 'nope' }), 'companion/not-found')
  } finally {
    await k.cleanup()
  }
})

test('service: turn-end pipeline via session/event — auto affinity +1, auto memory extraction, auto diary upsert', { skip: skipService }, async () => {
  const memory = fakeMemory()
  const schedule = fakeSchedule()
  const k = await boot({ memory, schedule })
  try {
    await k.kernel.create({ id: 'c1', name: '小樱', personaPrompt: '你是小樱。' })
    const cfg = await k.kernel.chatConfig({ companionId: 'c1', sessionId: 'sess-1' })
    assert.equal(cfg.sessionId, 'sess-1')
    const session = { id: 'sess-1', header: { agentPreset: 'mychat-companion' } }
    // Turn 1.
    k.kernel.onSessionEvent(session, { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我最近在学吉他，每天早上都会练半小时。你喜欢听什么音乐？' }] } })
    k.kernel.onSessionEvent(session, { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '听起来很棒！我也喜欢听轻音乐。' }] } } })
    assert.equal(k.kernel.history.get('sess-1').length, 2)
    k.kernel.onSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: 'completed' } })
    await k.kernel.flushPending()
    const afterTurn1 = (await k.kernel.get('c1')).companion
    assert.equal(afterTurn1.affinity, 1, 'a completed companion turn grants +1 affinity under the cap')
    // Auto memory extraction: only the declarative sentence, tagged companion:c1.
    const memories = [...memory.records.values()]
    assert.equal(memories.length, 1)
    assert.equal(memories[0].content, '我最近在学吉他，每天早上都会练半小时。')
    assert.deepEqual(memories[0].tags, ['companion:c1'])
    // Auto diary for today: moods + turns + memories.
    const diaries = (await k.kernel.listDiaries({ companionId: 'c1' })).diaries
    assert.equal(diaries.length, 1)
    assert.equal(diaries[0].date, '2027-01-01')
    assert.equal(diaries[0].auto, true)
    assert.equal(diaries[0].sessionId, 'sess-1')
    const summary1 = diaries[0].summaryMd
    assert.ok(summary1.includes('- 你：我最近在学吉他，每天早上都会练半小时。你喜欢听什么音乐？'))
    assert.ok(summary1.includes('- 小樱：听起来很棒！我也喜欢听轻音乐。'))
    assert.ok(summary1.includes('- 我最近在学吉他，每天早上都会练半小时。'))
    assert.ok(summary1.includes('这段日记由伙伴根据今天的相处自动整理'))
    // Turn 2: a second fact, diary upserted (same id, createdAt kept), affinity +1 again.
    k.kernel.onSessionEvent(session, { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '对了，我家猫叫团子，它特别粘人。' }] } })
    k.kernel.onSessionEvent(session, { type: 'assistant/message', data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '团子这个名字好可爱。' }] } } })
    k.kernel.onSessionEvent(session, { type: 'turn/end', data: { turn: 2, reason: 'completed' } })
    await k.kernel.flushPending()
    assert.equal((await k.kernel.get('c1')).companion.affinity, 2)
    assert.equal(memory.records.size, 2)
    assert.equal([...memory.records.values()][1].content, '对了，我家猫叫团子，它特别粘人。')
    const diaries2 = (await k.kernel.listDiaries({ companionId: 'c1' })).diaries
    assert.equal(diaries2.length, 1, 'the same day diary is upserted, not duplicated')
    assert.equal(diaries2[0].id, diaries[0].id)
    assert.equal(diaries2[0].createdAt, diaries[0].createdAt)
    assert.ok(diaries2[0].summaryMd.includes('团子这个名字好可爱。') && diaries2[0].summaryMd.includes('我最近在学吉他'))
    // Manual extractMemory on the bound session: nothing un-extracted remains → empty outcome.
    assert.deepEqual(await k.kernel.extractMemory({ companionId: 'c1' }), { candidates: [], written: [], skipped: [] })
    // Injected plugin snapshots and non-companion sessions never enter the buffer.
    k.kernel.onSessionEvent(session, { type: 'user/message', data: { role: 'user', source: { kind: 'mychat-companion', form: 'snapshot' }, content: [{ type: 'text', text: '【伙伴设定】' }] } })
    k.kernel.onSessionEvent({ id: 'sess-work', header: { agentPreset: 'mychat-work' } }, { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '工作消息' }] } })
    k.kernel.onSessionEvent({ id: 'sess-work', header: { agentPreset: 'mychat-work' } }, { type: 'turn/end', data: { turn: 1 } })
    await k.kernel.flushPending()
    assert.equal(k.kernel.history.get('sess-1').length, 4)
    assert.equal(k.kernel.history.has('sess-work'), false)
    assert.equal(memory.records.size, 2, 'no extraction from snapshots or other presets')
    // memoryAutoExtract off → no new memory writes on later turns; diaryEnabled off → no diary upsert.
    await k.kernel.update({ id: 'c1', memoryAutoExtract: false, diaryEnabled: false })
    k.kernel.onSessionEvent(session, { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我明天要去杭州出差三天。' }] } })
    k.kernel.onSessionEvent(session, { type: 'turn/end', data: { turn: 3 } })
    await k.kernel.flushPending()
    assert.equal(memory.records.size, 2, 'memoryAutoExtract=false stops automatic extraction')
    assert.equal((await k.kernel.get('c1')).companion.affinity, 3, 'affinity still grows per turn')
    assert.equal((await k.kernel.listDiaries({ companionId: 'c1' })).diaries[0].summaryMd.includes('杭州'), false)
    // The un-extracted message is picked up by a manual extractMemory on the bound session.
    const manual = await k.kernel.extractMemory({ companionId: 'c1' })
    assert.deepEqual(manual.written.map(w => w.content), ['我明天要去杭州出差三天。'])
  } finally {
    await k.cleanup()
  }
})
