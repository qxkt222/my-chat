/**
 * W6-F companion kernel test (04-waves §5 W6-F; owner W6-F): the real assembled kernel serves
 * `@mychat/kernel-companion` (ns `companion`) together with the real W5-C `memory` service and the DSH-native
 * `schedule` service, over the HTTP `/api/<ns>/<method>` gateway with a test-side "Rust peer" answering the
 * host pipe (`vault.*`, `host.call('tts.speak')` — parameter assembly only, nothing is spoken).
 *
 * Part 1 — peer host pipe (no LLM):
 *   - ping is implemented (stub:false); companions CRUD round-trip + per-record files under
 *     DSH_HOME/data/mychat_companion (k()-escaped keys); wire arg-name contract + structured errors;
 *   - emotion / moodLog / diaryGenerate / listDiaries / settings (diary from mood + turns + memory);
 *   - memory: extractMemory / remember / recall write real `mychat_memory` records tagged `companion:<id>`
 *     through kernel-memory's `memory_write` (save) path; re-extraction dedupes;
 *   - proactive greetings create DSH schedule tasks (visible on native `schedule/list`), pause/resume/delete
 *     stay in sync, companion delete cascades + removes its schedule tasks;
 *   - TTS via `host.call('tts.speak')` (Rust host_tts_speak params), engine none = no-op, host errors pass through;
 *   - daily soft cap / health hints + settings persisted in the domain global;
 *   - restart persistence: a second kernel over the same DSH_HOME reads everything back.
 * Part 2 — local stub LLM (loopback http, no external network):
 *   - a `mychat-companion` session turn receives the ≤8KB pre-step snapshot (persona + emotion + affinity +
 *     health hint + retrieved companion memories) at the model request; after the turn the kernel extracts
 *     memories automatically, upserts today's diary and grants +1 affinity; a schedule-delivered proactive
 *     greeting records a delivery receipt (`lastDeliveredAt` / `deliveryCount`) on the proactive item.
 *
 * Everything lives in the harness' throw-away DSH_HOME (os.tmpdir); `~/.dsh`, `%APPDATA%\com.my-chat` and
 * `.credentials.yaml` are never touched (asserted below). The vault canary is not a real key and is never logged.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { EXPECTED_KERNEL_VERSION, KERNEL_DIR, KERNEL_NODE, KernelHarness, isAssembled, kernelEnv } from './lib/kernel.mjs'

const assembled = isAssembled()
const skip = assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)'
const OVERLAY_CLI = path.join(KERNEL_DIR, 'app', 'node_modules', '@mychat', 'kernel-overlay', 'lib', 'cli.js')
const VAULT_KEY = 'w6f-stub-canary-7h3k9m' // not a real key; only ever travels vault.resolve → pi-ai Authorization header
const VAULT_REFS = new Set(['MYCHAT_MODEL_STUB_ROUTE'])

function localToday() {
  const d = new Date()
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Harness with a test-side "Rust peer" answering the stdio host pipe (same protocol as w5-* tests). */
class PeerHarness extends KernelHarness {
  constructor(options = {}) {
    super(options)
    this.vaultStore = new Map()
    this.hostCalls = []
    this.vaultCalls = []
    this.events = []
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

  handleRequest(method, params) {
    if (method.startsWith('vault.')) {
      switch (method) {
        case 'vault.resolve':
          return { value: VAULT_REFS.has(params.ref) ? VAULT_KEY : null }
        case 'vault.describe':
          return VAULT_REFS.has(params.ref) ? { configured: true, masked: '••••9m' } : { configured: false }
        case 'vault.set':
          this.vaultStore.set(params.ref, params.value)
          return {}
        case 'vault.unset':
          this.vaultStore.delete(params.ref)
          return {}
        case 'vault.list':
          return [...VAULT_REFS].map(ref => ({ ref, k: 'model-key' }))
        case 'vault.record.get':
          return { value: this.vaultStore.has(params.key) ? this.vaultStore.get(params.key) : null }
        case 'vault.record.list':
          return [...this.vaultStore.keys()].map(key => ({ key }))
        case 'vault.record.put':
          this.vaultStore.set(params.key, params.value)
          return {}
        case 'vault.record.delete':
          this.vaultStore.delete(params.key)
          return {}
        default: {
          const error = new Error(`unexpected vault method ${method}`)
          error.code = 'rpc/method-not-found'
          throw error
        }
      }
    }
    if (method === 'host.call') {
      const fn = params?.fn
      const inner = params?.params ?? {}
      this.hostCalls.push({ fn, params: inner })
      switch (fn) {
        case 'tts.speak':
          // Parameter assembly only: never really speak. A magic text simulates a SAPI failure.
          if (inner.text === 'fail-tts') {
            const error = new Error('sapi boom')
            error.code = 'host/failed'
            throw error
          }
          return null
        case 'notify':
          return null
        default: {
          const error = new Error(`host.call 不在白名单: ${fn}`)
          error.code = 'host/forbidden'
          throw error
        }
      }
    }
    const error = new Error(`unexpected method ${method}`)
    error.code = 'rpc/method-not-found'
    throw error
  }

  onStdoutLine(line) {
    if (line.startsWith('mychat-req ')) {
      let msg
      try {
        msg = JSON.parse(line.slice('mychat-req '.length))
      } catch {
        return
      }
      if (String(msg.method ?? '').startsWith('vault.')) this.vaultCalls.push(msg.method)
      try {
        this.respond(msg.id, true, this.handleRequest(msg.method, msg.params ?? {}))
      } catch (error) {
        this.peerErrors.push(String(error?.message ?? error))
        this.respond(msg.id, false, null, { code: error?.code ?? 'peer/error', message: String(error?.message ?? error) })
      }
      return
    }
    if (line.startsWith('mychat-event ')) {
      try {
        this.events.push(JSON.parse(line.slice('mychat-event '.length)))
      } catch {
        /* ignore */
      }
    }
    super.onStdoutLine(line)
  }
}

async function poll(fn, predicate, timeoutMs = 8000, label = 'condition') {
  const started = Date.now()
  for (;;) {
    const value = await fn()
    if (predicate(value)) return value
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label} after ${timeoutMs} ms (last: ${JSON.stringify(value)?.slice(0, 300)})`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** Read a per-record storage document (`{version, record}`). */
function readDoc(file) {
  return JSON.parse(readFileSync(file, 'utf8')).record
}

describe('W6-F companion kernel: CRUD / memory / schedule / TTS / soft cap / restart', { skip }, () => {
  /** @type {PeerHarness} */
  let kernel = null

  before(async () => {
    kernel = new PeerHarness({ label: 'w6f', generation: '1', readyTimeoutMs: 30_000 })
    const ready = await kernel.boot()
    assert.equal(ready.protocol, 1)
    assert.equal(ready.kernel, EXPECTED_KERNEL_VERSION)
    assert.equal(ready.profile, 'mychat')
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== null) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
  })

  it('boots: companion ping is the implemented namespace (stub:false)', async () => {
    const value = await kernel.rpcValue('companion', 'ping', {})
    assert.deepEqual(value, { pong: true, namespace: 'companion', package: '@mychat/kernel-companion', stub: false })
  })

  it('companions CRUD round-trip over HTTP; per-record files under DSH_HOME/data/mychat_companion; wire args & errors', async () => {
    const created = await kernel.rpcValue('companion', 'create', {
      companion: {
        id: 'c1',
        name: '小樱',
        personaPrompt: '你是小樱，一位温柔细心的伙伴，喜欢听人分享日常。',
        speechStyle: '温柔、慢条斯理',
        voice: { engine: 'sapi', voiceId: 'Microsoft Huihui Desktop', rate: 1, volume: 80 },
      },
    })
    assert.equal(created.created, true)
    assert.equal(created.companion.id, 'c1')
    assert.equal(created.companion.levelLabel, '初识')
    assert.equal(created.companion.affinity, 0)
    assert.deepEqual(created.companion.voice, { engine: 'sapi', voiceId: 'Microsoft Huihui Desktop', rate: 1, pitch: 0, volume: 80 })
    // Per-record persistence: <DSH_HOME>/data/mychat_companion/companions/c1.json = {version, record}.
    const file = kernel.homeFile('data', 'mychat_companion', 'companions', 'c1.json')
    assert.equal(existsSync(file), true, `expected per-record file ${file}`)
    assert.equal(readDoc(file).name, '小樱')
    assert.equal(readDoc(file).voice.engine, 'sapi')
    // Per-record keys must match ^[a-zA-Z0-9_-]+$: a weird id lives under its k()-escaped key.
    const weirdId = '陪 伴:1'
    const weird = await kernel.rpcValue('companion', 'create', { companion: { id: weirdId, name: '旧键形伙伴' } })
    assert.equal(weird.created, true)
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_companion', 'companions', `${weirdId}.json`)), false)
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_companion', 'companions', '_966A_0020_4F34_003A1.json')), true, 'k() escaping: 陪→_966A, space→_0020, 伴→_4F34, :→_003A')
    assert.equal((await kernel.rpcValue('companion', 'get', { id: weirdId })).companion.name, '旧键形伙伴')
    // Read / list / update.
    assert.equal((await kernel.rpcValue('companion', 'list', {})).total, 2)
    const updated = await kernel.rpcValue('companion', 'update', { patch: { id: 'c1', greetingStyle: '嗨，今天也辛苦啦。', memoryAutoExtract: true } })
    assert.equal(updated.companion.greetingStyle, '嗨，今天也辛苦啦。')
    assert.equal(updated.companion.name, '小樱')
    assert.equal(updated.companion.personaPrompt, '你是小樱，一位温柔细心的伙伴，喜欢听人分享日常。')
    assert.equal(readDoc(file).greetingStyle, '嗨，今天也辛苦啦。')
    assert.equal((await kernel.rpcValue('companion', 'get', { id: 'missing' })).companion, null)
    // Wire arg names are the method parameters: unexpected fields are rejected by the gateway, and a
    // missing field arrives as `undefined` (SRC json codec) where the plugin's own validation answers.
    const extra = await kernel.rpc('companion', 'list', { bogus: 1 })
    assert.equal(extra.ok, false)
    assert.equal(extra.error.code, 'gateway/arguments-invalid')
    const missing = await kernel.rpc('companion', 'get', {})
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'companion/invalid-argument')
    const partial = await kernel.rpc('companion', 'setEmotion', { id: 'c1' })
    assert.equal(partial.ok, false)
    assert.equal(partial.error.code, 'companion/invalid-argument')
    const wrongArg = await kernel.rpc('companion', 'get', { companionId: 'c1' })
    assert.equal(wrongArg.ok, false)
    assert.equal(wrongArg.error.code, 'gateway/arguments-invalid')
    // Structured business errors keep their RemoteError codes.
    const emptyName = await kernel.rpc('companion', 'create', { companion: { name: '   ' } })
    assert.equal(emptyName.ok, false)
    assert.equal(emptyName.error.code, 'companion/invalid-argument')
    const dup = await kernel.rpc('companion', 'create', { companion: { id: 'c1', name: '重复' } })
    assert.equal(dup.ok, false)
    assert.equal(dup.error.code, 'companion/already-exists')
    const missingUpdate = await kernel.rpc('companion', 'update', { patch: { id: 'nope', name: 'x' } })
    assert.equal(missingUpdate.ok, false)
    assert.equal(missingUpdate.error.code, 'companion/not-found')
    // Deleting the extra companion cleans up; c1 stays the active one.
    const del = await kernel.rpcValue('companion', 'delete', { id: weirdId })
    assert.equal(del.deleted, true)
    assert.equal((await kernel.rpcValue('companion', 'list', {})).total, 1)
  })

  it('emotion / moodLog / diary / settings round-trip (mood_logs + diaries tables, daily diary from moods)', async () => {
    const today = localToday()
    const emo = await kernel.rpcValue('companion', 'setEmotion', { id: 'c1', emotion: { label: 'affectionate' } })
    assert.equal(emo.emotion.label, 'affectionate')
    assert.equal(emo.emotion.valence, 0.75)
    assert.equal(emo.companion.emotion.label, 'affectionate')
    const logged = await kernel.rpcValue('companion', 'moodLog', { request: { companionId: 'c1', label: '开心', note: '今天天气很好' } })
    assert.equal(logged.moodLog.date, today)
    assert.equal(logged.moodLog.score, 2)
    assert.match(logged.reply, /开心/)
    assert.equal(logged.companion.emotion.label, 'happy', 'the companion mirrors the mood')
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_companion', 'mood_logs', `${logged.moodLog.id}.json`)), true, 'mood log stored in the mood_logs table')
    const low = await kernel.rpcValue('companion', 'moodLog', { request: { companionId: 'c1', label: '有点低落', date: '2026-12-31' } })
    assert.equal(low.moodLog.score, -1)
    assert.equal(low.companion.emotion.label, 'worried')
    const moods = await kernel.rpcValue('companion', 'listMoodLogs', { request: { companionId: 'c1' } })
    assert.equal(moods.total, 2)
    assert.deepEqual(moods.moodLogs.map(m => m.date), [today, '2026-12-31'].sort().reverse())
    assert.equal((await kernel.rpcValue('companion', 'listMoodLogs', { request: { companionId: 'c1', from: today } })).total, 1)
    const badMood = await kernel.rpc('companion', 'moodLog', { request: { companionId: 'nope', label: '开心' } })
    assert.equal(badMood.ok, false)
    assert.equal(badMood.error.code, 'companion/not-found')
    // Diary generated for today from the mood logs.
    const diary = await kernel.rpcValue('companion', 'diaryGenerate', { request: { companionId: 'c1' } })
    assert.equal(diary.created, true)
    assert.equal(diary.diary.id, `diary-c1-${today}`)
    assert.equal(diary.diary.date, today)
    assert.ok(diary.diary.summaryMd.startsWith(`# ${today} · 和小樱的一天`))
    assert.ok(diary.diary.summaryMd.includes('- 开心（+2）：今天天气很好'))
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_companion', 'diaries', `diary-c1-${today}.json`)), true)
    const again = await kernel.rpcValue('companion', 'diaryGenerate', { request: { companionId: 'c1', summaryMd: '## 手写日记\n今天很特别。' } })
    assert.equal(again.created, false)
    assert.equal(again.diary.createdAt, diary.diary.createdAt)
    assert.equal(again.diary.summaryMd, '## 手写日记\n今天很特别。')
    assert.equal((await kernel.rpcValue('companion', 'getDiary', { id: `diary-c1-${today}` })).diary.summaryMd, '## 手写日记\n今天很特别。')
    const old = await kernel.rpcValue('companion', 'diaryGenerate', { request: { companionId: 'c1', date: '2026-12-31' } })
    assert.ok(old.diary.summaryMd.includes('- 有点低落（-1）'))
    assert.equal((await kernel.rpcValue('companion', 'listDiaries', { request: { companionId: 'c1' } })).total, 2)
    assert.equal((await kernel.rpcValue('companion', 'deleteDiary', { id: old.diary.id })).deleted, true)
    assert.equal((await kernel.rpcValue('companion', 'listDiaries', { request: { companionId: 'c1' } })).total, 1)
    // Settings defaults.
    const settings = await kernel.rpcValue('companion', 'getSettings', {})
    assert.equal(settings.settings.dailyAffinityCap, 30)
    assert.equal(settings.settings.healthHintsEnabled, true)
  })

  it('memory: extractMemory / remember / recall write real mychat_memory records tagged companion:c1 (kernel-memory memory_write path)', async () => {
    const extracted = await kernel.rpcValue('companion', 'extractMemory', { request: { companionId: 'c1', text: '我最近在学吉他，每天早上都会练半小时。你喜欢听什么音乐？' } })
    assert.deepEqual(extracted.candidates, ['我最近在学吉他，每天早上都会练半小时。'])
    assert.equal(extracted.written.length, 1)
    assert.deepEqual(extracted.skipped, [])
    const memoryId = extracted.written[0].id
    assert.ok(memoryId.length > 0)
    // Written through the real W5-C kernel-memory service: list + per-record file + tag.
    const listed = await kernel.rpcValue('memory', 'list', {})
    const record = listed.memories.find(m => m.id === memoryId)
    assert.ok(record, `memory/list lacks the extracted memory ${memoryId}`)
    assert.equal(record.content, '我最近在学吉他，每天早上都会练半小时。')
    assert.deepEqual(record.tags, ['companion:c1'])
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_memory', 'memories', `${memoryId}.json`)), true)
    // Searchable by tag and by the companion recall RPC.
    const found = await kernel.rpcValue('memory', 'search', { query: '吉他', options: { topK: 5, tags: ['companion:c1'] } })
    assert.ok(found.results.some(r => r.id === memoryId))
    const recall = await kernel.rpcValue('companion', 'recall', { request: { companionId: 'c1', query: '练吉他', topK: 5 } })
    assert.ok(recall.results.some(r => r.id === memoryId))
    assert.equal(recall.total >= 1, true)
    // Re-extraction deduplicates against the existing tagged memory.
    const again = await kernel.rpcValue('companion', 'extractMemory', { request: { companionId: 'c1', text: '我最近在学吉他，每天早上都会练半小时。' } })
    assert.equal(again.written.length, 0)
    assert.deepEqual(again.skipped, ['我最近在学吉他，每天早上都会练半小时。'])
    // remember: explicit write with an extra tag; still tagged companion:<id>.
    const remembered = await kernel.rpcValue('companion', 'remember', { request: { companionId: 'c1', content: '用户养了一只叫团子的猫。', tags: ['宠物'] } })
    assert.equal(remembered.created, true)
    assert.deepEqual(remembered.tags, ['companion:c1', '宠物'])
    assert.equal(remembered.memory.content, '用户养了一只叫团子的猫。')
    assert.equal((await kernel.rpcValue('memory', 'list', {})).total, 2)
    // Nothing extractable → empty outcome; invalid input → structured error.
    assert.deepEqual(await kernel.rpcValue('companion', 'extractMemory', { request: { companionId: 'c1', text: '你好！' } }), { candidates: [], written: [], skipped: [] })
    const noCompanion = await kernel.rpc('companion', 'remember', { request: { companionId: 'nope', content: 'x' } })
    assert.equal(noCompanion.ok, false)
    assert.equal(noCompanion.error.code, 'companion/not-found')
    const emptyContent = await kernel.rpc('companion', 'remember', { request: { companionId: 'c1', content: '  ' } })
    assert.equal(emptyContent.ok, false)
    assert.equal(emptyContent.error.code, 'companion/invalid-argument')
  })

  it('proactive greetings: DSH schedule tasks created/paused/resumed/deleted in sync (native schedule/list); companion delete cascades', async () => {
    const createdSession = await kernel.rpcValue('session', 'create', { request: { cwd: kernel.workspace, agentPreset: 'mychat-companion' } })
    assert.equal(createdSession.agentPreset, 'mychat-companion')
    const sessionId = createdSession.sessionId
    const cfg = await kernel.rpcValue('companion', 'chatConfig', { request: { companionId: 'c1', sessionId } })
    assert.equal(cfg.sessionId, sessionId)
    assert.equal(cfg.agentPreset, 'mychat-companion')
    assert.ok(cfg.greeting.length > 0)
    assert.equal(cfg.voice.engine, 'sapi')
    assert.equal(cfg.injectionMaxBytes, 8192)
    // Default morning greeting → daily 08:00 in the local zone, delivered into the bound session.
    const morning = await kernel.rpcValue('companion', 'proactiveCreate', { request: { companionId: 'c1', kind: 'morning' } })
    assert.equal(morning.scheduled, true)
    assert.match(morning.scheduleId, /^schedule-/)
    assert.equal(morning.proactive.title, '早安问候 · 小樱')
    assert.match(morning.proactive.text, /^小樱来道早安啦/)
    assert.deepEqual(morning.proactive.timing, { kind: 'daily', daily: { time: '08:00:00', time_zone: morning.proactive.timing.daily.time_zone } })
    // Explicit DSH timing passes through.
    const remind = await kernel.rpcValue('companion', 'proactiveCreate', { request: { companionId: 'c1', kind: 'remind', text: '该喝水啦～', timing: { kind: 'after', after_seconds: 3600 } } })
    assert.equal(remind.proactive.text, '该喝水啦～')
    // Native DSH schedule/list shows both tasks with the expected targets/prompts (entries are flat:
    // `{...record, target, status, createdAt, updatedAt}`).
    const findTask = (page, id) => page.items.find(t => t.id === id)
    let page = await kernel.rpcValue('schedule', 'list', { request: {} })
    let item1 = findTask(page, morning.scheduleId)
    let item2 = findTask(page, remind.scheduleId)
    assert.ok(item1, `schedule/list lacks ${morning.scheduleId}: ${JSON.stringify(page.items.map(t => t.id))}`)
    assert.ok(item2, `schedule/list lacks ${remind.scheduleId}`)
    assert.equal(item1.title, '早安问候 · 小樱')
    assert.equal(item1.prompt, morning.proactive.text)
    assert.equal(item1.kind, 'daily')
    assert.equal(item1.time, '08:00:00.000')
    assert.deepEqual(item1.target, { kind: 'session', sessionId })
    assert.equal(item1.status, 'active')
    assert.equal(item2.kind, 'after')
    assert.equal(item2.prompt, '该喝水啦～')
    assert.equal(item2.afterSeconds, 3600)
    // Pause → schedule task status paused.
    const paused = await kernel.rpcValue('companion', 'updateProactive', { request: { id: morning.proactive.id, patch: { enabled: false } } })
    assert.equal(paused.proactive.enabled, false)
    assert.equal(paused.scheduleUpdated, true)
    page = await kernel.rpcValue('schedule', 'list', { request: {} })
    item1 = findTask(page, morning.scheduleId)
    assert.equal(item1.status, 'paused')
    // Resume + retime + new text → schedule task active with the new timing/prompt.
    const resumed = await kernel.rpcValue('companion', 'updateProactive', { request: { id: morning.proactive.id, patch: { enabled: true, time: '07:30', text: '早安，今天也要加油！' } } })
    assert.equal(resumed.proactive.enabled, true)
    assert.equal(resumed.proactive.text, '早安，今天也要加油！')
    assert.equal(resumed.proactive.timing.daily.time, '07:30:00')
    page = await kernel.rpcValue('schedule', 'list', { request: {} })
    item1 = findTask(page, morning.scheduleId)
    assert.equal(item1.status, 'active')
    assert.equal(item1.prompt, '早安，今天也要加油！')
    assert.equal(item1.time, '07:30:00.000')
    // listProactive shows both records.
    assert.equal((await kernel.rpcValue('companion', 'listProactive', { request: { companionId: 'c1' } })).total, 2)
    // Delete → schedule task removed from the native schedule list.
    const removed = await kernel.rpcValue('companion', 'deleteProactive', { id: remind.proactive.id })
    assert.deepEqual(removed, { deleted: true, scheduleRemoved: true })
    page = await kernel.rpcValue('schedule', 'list', { request: {} })
    assert.equal(findTask(page, remind.scheduleId), undefined)
    assert.ok(findTask(page, morning.scheduleId))
    // Invalid input / missing companion / schedule validation.
    const badKind = await kernel.rpc('companion', 'proactiveCreate', { request: { companionId: 'c1', kind: 'bogus', text: 'x' } })
    assert.equal(badKind.ok, false)
    assert.equal(badKind.error.code, 'companion/invalid-argument')
    const needText = await kernel.rpc('companion', 'proactiveCreate', { request: { companionId: 'c1', kind: 'remind' } })
    assert.equal(needText.ok, false)
    assert.equal(needText.error.code, 'companion/invalid-argument')
    // Companion delete cascades proactive rows and removes their schedule tasks.
    const tmp = await kernel.rpcValue('companion', 'create', { companion: { id: 'c-tmp', name: '临时伙伴' } })
    assert.equal(tmp.companion.id, 'c-tmp')
    const night = await kernel.rpcValue('companion', 'proactiveCreate', { request: { companionId: 'c-tmp', kind: 'night' } })
    assert.match(night.proactive.timing.daily.time, /^22:30:00$/)
    const deleted = await kernel.rpcValue('companion', 'delete', { id: 'c-tmp' })
    assert.equal(deleted.deleted, true)
    assert.equal(deleted.removed.proactive, 1)
    assert.equal(deleted.removed.schedules, 1)
    page = await kernel.rpcValue('schedule', 'list', { request: {} })
    assert.equal(findTask(page, night.scheduleId), undefined)
  })

  it('TTS: ttsSpeak assembles host.call("tts.speak") SAPI params from the companion voice; nothing is spoken', async () => {
    const before = kernel.hostCalls.length
    const spoken = await kernel.rpcValue('companion', 'ttsSpeak', { request: { companionId: 'c1', text: '早安呀' } })
    assert.equal(spoken.spoken, true)
    assert.equal(spoken.engine, 'sapi')
    assert.equal(spoken.companionId, 'c1')
    assert.deepEqual(spoken.params, { text: '早安呀', rate: 1, volume: 80, voice: 'Microsoft Huihui Desktop' })
    assert.equal(kernel.hostCalls.length, before + 1)
    assert.deepEqual(kernel.hostCalls.at(-1), { fn: 'tts.speak', params: { text: '早安呀', rate: 1, volume: 80, voice: 'Microsoft Huihui Desktop' } })
    // Explicit overrides win; values clamp to the Rust host_tts_speak ranges.
    const overridden = await kernel.rpcValue('companion', 'ttsSpeak', { request: { companionId: 'c1', text: ' 换个声音 ', rate: 99, voice: 'Other Voice' } })
    assert.deepEqual(overridden.params, { text: '换个声音', rate: 10, volume: 80, voice: 'Other Voice' })
    // Without companionId only explicit params are sent.
    const adHoc = await kernel.rpcValue('companion', 'ttsSpeak', { request: { text: '无伙伴朗读', rate: -3, volume: 50 } })
    assert.deepEqual(adHoc.params, { text: '无伙伴朗读', rate: -3, volume: 50 })
    assert.deepEqual(kernel.hostCalls.at(-1), { fn: 'tts.speak', params: { text: '无伙伴朗读', rate: -3, volume: 50 } })
    // engine 'none' → no-op (no host.call); engine 'sherpa' → unsupported in 0.6.0 (SAPI only, R13).
    await kernel.rpcValue('companion', 'update', { patch: { id: 'c1', voice: { engine: 'none' } } })
    const count = kernel.hostCalls.length
    const silent = await kernel.rpcValue('companion', 'ttsSpeak', { request: { companionId: 'c1', text: '不会出声' } })
    assert.equal(silent.spoken, false)
    assert.equal(silent.reason, 'voice-disabled')
    assert.equal(kernel.hostCalls.length, count, 'engine none never touches the host pipe')
    await kernel.rpcValue('companion', 'update', { patch: { id: 'c1', voice: { engine: 'sherpa' } } })
    const unsupported = await kernel.rpcValue('companion', 'ttsSpeak', { request: { companionId: 'c1', text: '雪帕' } })
    assert.equal(unsupported.spoken, false)
    assert.equal(unsupported.reason, 'engine-unsupported')
    // Host failure keeps its code + message; client-side validation is companion/invalid-argument.
    await kernel.rpcValue('companion', 'update', { patch: { id: 'c1', voice: { engine: 'sapi', voiceId: 'Microsoft Huihui Desktop', rate: 1, volume: 80 } } })
    const failed = await kernel.rpc('companion', 'ttsSpeak', { request: { companionId: 'c1', text: 'fail-tts' } })
    assert.equal(failed.ok, false)
    assert.equal(failed.error.code, 'host/failed')
    assert.match(failed.error.message, /sapi boom/)
    const emptyText = await kernel.rpc('companion', 'ttsSpeak', { request: { companionId: 'c1', text: '   ' } })
    assert.equal(emptyText.ok, false)
    assert.equal(emptyText.error.code, 'companion/invalid-argument')
    const noSuch = await kernel.rpc('companion', 'ttsSpeak', { request: { companionId: 'nope', text: 'x' } })
    assert.equal(noSuch.ok, false)
    assert.equal(noSuch.error.code, 'companion/not-found')
  })

  it('daily soft cap: addAffinity is capped by settings, healthStatus renders the health hint, settings persist in global.json', async () => {
    await kernel.rpcValue('companion', 'create', { companion: { id: 'cap-1', name: '阿澄' } })
    const patched = await kernel.rpcValue('companion', 'updateSettings', { patch: { dailyAffinityCap: 5, longSessionTurns: 3 } })
    assert.equal(patched.settings.dailyAffinityCap, 5)
    assert.equal(patched.settings.longSessionTurns, 3)
    const a = await kernel.rpcValue('companion', 'addAffinity', { id: 'cap-1', delta: 3, reason: '聊天' })
    assert.equal(a.gained, 3)
    assert.equal(a.capped, false)
    assert.equal(a.companion.affinity, 3)
    assert.equal(a.reason, '聊天')
    const b = await kernel.rpcValue('companion', 'addAffinity', { id: 'cap-1', delta: 3, reason: '聊天' })
    assert.equal(b.requested, 3)
    assert.equal(b.gained, 2, 'only 2 points remain in today\'s soft budget')
    assert.equal(b.capped, true)
    assert.equal(b.capReached, true)
    assert.equal(b.companion.affinity, 5)
    assert.equal(b.dailyGained, 5)
    assert.equal(b.dailyCap, 5)
    assert.match(b.healthHint, /每日上限（5）/)
    const c = await kernel.rpcValue('companion', 'addAffinity', { id: 'cap-1', delta: 4, reason: '继续' })
    assert.equal(c.gained, 0)
    assert.equal(c.capped, true)
    assert.equal(c.companion.affinity, 5)
    const health = await kernel.rpcValue('companion', 'healthStatus', { request: { companionId: 'cap-1' } })
    assert.equal(health.dailyDate, localToday())
    assert.equal(health.dailyGained, 5)
    assert.equal(health.dailyCap, 5)
    assert.equal(health.capped, true)
    assert.equal(health.interactionsToday, 3)
    assert.equal(health.longSession, true)
    assert.match(health.healthHint, /每日上限（5）/)
    assert.match(health.healthHint, /已经聊了 3 轮/)
    // Negative deltas apply immediately and leave today's budget untouched.
    const loss = await kernel.rpcValue('companion', 'addAffinity', { id: 'cap-1', delta: -2, reason: '小争执' })
    assert.equal(loss.gained, -2)
    assert.equal(loss.capped, false)
    assert.equal(loss.companion.affinity, 3)
    assert.equal(loss.dailyGained, 5)
    // Settings live in the domain global file (<data>/mychat_companion/global.json = {version, record}).
    const globalDoc = readDoc(kernel.homeFile('data', 'mychat_companion', 'global.json'))
    assert.equal(globalDoc.schemaVersion, 1)
    assert.equal(globalDoc.settings.dailyAffinityCap, 5)
    assert.equal(globalDoc.daily.gained, 5)
    // Raise the cap for the post-restart check (persisted value is asserted after reopen).
    const raised = await kernel.rpcValue('companion', 'updateSettings', { patch: { dailyAffinityCap: 45, longSessionTurns: 12 } })
    assert.equal(raised.settings.dailyAffinityCap, 45)
    const invalid = await kernel.rpc('companion', 'addAffinity', { id: 'cap-1', delta: 'abc', reason: '' })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error.code, 'companion/invalid-argument')
    const badPatch = await kernel.rpc('companion', 'updateSettings', { patch: null })
    assert.equal(badPatch.ok, false)
    assert.equal(badPatch.error.code, 'companion/invalid-argument')
  })

  it('restart persistence: a second kernel over the same DSH_HOME reads back companions / moods / diaries / proactive / settings / memories', async () => {
    const today = localToday()
    const first = kernel
    const stopped = await first.stop()
    assert.equal(stopped.graceful, true, JSON.stringify(stopped))
    assert.equal(stopped.code, 0)
    assert.equal(existsSync(first.homeFile('.credentials.yaml')), false, 'no .credentials.yaml under DSH_HOME')
    const second = new PeerHarness({ label: 'w6f-reopen', generation: '2', readyTimeoutMs: 30_000 })
    try {
      rmSync(second.tempRoot, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    second.tempRoot = first.tempRoot
    second.dshHome = first.dshHome
    second.workspace = first.workspace
    try {
      await second.boot()
      await second.authenticate()
      assert.deepEqual(await second.rpcValue('companion', 'ping', {}), { pong: true, namespace: 'companion', package: '@mychat/kernel-companion', stub: false })
      // Companion fields survived.
      const c1 = (await second.rpcValue('companion', 'get', { id: 'c1' })).companion
      assert.equal(c1.name, '小樱')
      assert.equal(c1.greetingStyle, '嗨，今天也辛苦啦。')
      assert.equal(c1.speechStyle, '温柔、慢条斯理')
      assert.equal(c1.voice.engine, 'sapi')
      assert.equal(c1.voice.voiceId, 'Microsoft Huihui Desktop')
      assert.equal(c1.sessionId, c1.sessionIds[0])
      const cap = (await second.rpcValue('companion', 'get', { id: 'cap-1' })).companion
      assert.equal(cap.affinity, 3)
      assert.equal(cap.level, 0)
      // Moods, diaries, proactive greetings.
      assert.equal((await second.rpcValue('companion', 'listMoodLogs', { request: { companionId: 'c1' } })).total, 2)
      const diaries = await second.rpcValue('companion', 'listDiaries', { request: { companionId: 'c1' } })
      assert.equal(diaries.total, 1)
      assert.equal(diaries.diaries[0].id, `diary-c1-${today}`)
      assert.equal(diaries.diaries[0].summaryMd, '## 手写日记\n今天很特别。')
      const proactive = await second.rpcValue('companion', 'listProactive', { request: { companionId: 'c1' } })
      assert.equal(proactive.total, 1)
      assert.equal(proactive.proactive[0].kind, 'morning')
      assert.equal(proactive.proactive[0].enabled, true)
      assert.equal(proactive.proactive[0].timing.daily.time, '07:30:00')
      // The schedule task itself persisted in the DSH schedule domain.
      const page = await second.rpcValue('schedule', 'list', { request: {} })
      assert.equal(page.items.some(t => t.id === proactive.proactive[0].scheduleId), true, 'schedule task survives restart')
      // Settings + daily counters.
      const settings = await second.rpcValue('companion', 'getSettings', {})
      assert.equal(settings.settings.dailyAffinityCap, 45)
      const health = await second.rpcValue('companion', 'healthStatus', { request: { companionId: 'cap-1' } })
      assert.equal(health.dailyGained, 5, 'today\'s soft-cap counter survives restart')
      // Memories written through kernel-memory persisted and still carry companion:c1.
      const memories = await second.rpcValue('memory', 'list', {})
      assert.equal(memories.total, 2)
      assert.ok(memories.memories.every(m => m.tags.includes('companion:c1')))
      const hit = await second.rpcValue('memory', 'search', { query: '吉他', options: { topK: 5, tags: ['companion:c1'] } })
      assert.ok(hit.results.some(r => r.content.includes('吉他')))
      const recall = await second.rpcValue('companion', 'recall', { request: { companionId: 'c1', query: '团子', topK: 5 } })
      assert.ok(recall.results.some(r => r.content.includes('团子')))
      // Preview still builds the ≤8KB snapshot from the persisted companion + memories.
      const preview = await second.rpcValue('companion', 'previewInjection', { request: { companionId: 'c1', query: '吉他' } })
      assert.ok(preview.injection.text.includes('【伙伴设定】') && preview.injection.text.includes('【关于用户的记忆】'))
      assert.ok(preview.injection.bytes <= 8192)
      const stop2 = await second.stop()
      assert.equal(stop2.graceful, true)
      assert.equal(stop2.code, 0)
    } finally {
      await second.stop().catch(() => {})
      second.cleanup()
    }
  })
})

// ── Part 2: local stub LLM (loopback only) — real mychat-companion turn ──────────────────────────

function modelsDoc(tables) {
  return { unit: { name: 'mychat_models', version: 1 }, global: { schemaVersion: 1 }, tables }
}
function writeUnit(home, name, document) {
  mkdirSync(path.join(home, 'data'), { recursive: true })
  writeFileSync(path.join(home, 'data', `${name}.json`), JSON.stringify(document, null, 2))
}
function runOverlayCli(home, dataRoot) {
  const res = spawnSync(KERNEL_NODE, [OVERLAY_CLI, '--home', home, '--data-root', dataRoot], {
    encoding: 'utf8', cwd: dataRoot, timeout: 30_000, windowsHide: true,
    env: kernelEnv({ dshHome: home, dataRoot }),
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}
function sseChunk(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`
}
function chatStreamBody(model, pieces) {
  const base = { id: 'chatcmpl-w6f-stub', object: 'chat.completion.chunk', created: 1700000000, model }
  let out = sseChunk({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: pieces[0] }, finish_reason: null }] })
  for (const piece of pieces.slice(1)) out += sseChunk({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
  out += sseChunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: pieces.length, total_tokens: 12 + pieces.length } })
  out += 'data: [DONE]\n\n'
  return out
}
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}
function messageTextOf(message) {
  if (typeof message?.content === 'string') return message.content
  if (Array.isArray(message?.content)) return message.content.map(block => (typeof block === 'string' ? block : typeof block?.text === 'string' ? block.text : '')).join('')
  return ''
}

describe('W6-F companion e2e: mychat-companion turn with a local stub LLM (pre-step snapshot, auto memory, auto diary, schedule delivery)', { skip }, () => {
  const stub = { server: null, port: 0, chatRequests: [] }
  const stubBase = () => `http://127.0.0.1:${stub.port}`
  /** @type {PeerHarness} */
  let kernel = null

  before(async () => {
    // Local loopback stub speaking the OpenAI-completions SSE protocol (no external network).
    stub.server = http.createServer(async (req, res) => {
      const url = (req.url ?? '').split('?')[0]
      if (req.method === 'POST' && url === '/v1/chat/completions') {
        const raw = await readBody(req)
        let body = null
        try {
          body = JSON.parse(raw)
        } catch {
          body = null
        }
        stub.chatRequests.push({ auth: req.headers.authorization ?? '', body, raw })
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.end(chatStreamBody(body?.model ?? 'unknown', ['Hello ', 'from ', 'the stub']))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not found"}')
    })
    await new Promise(resolve => stub.server.listen(0, '127.0.0.1', resolve))
    stub.port = stub.server.address().port
    kernel = new PeerHarness({ label: 'w6f-e2e', generation: '1', readyTimeoutMs: 30_000 })
    writeUnit(kernel.dshHome, 'mychat_models', modelsDoc({
      routes: {
        'stub-route': {
          routeId: 'stub-route', presetId: null, displayName: 'Stub Route', api: 'openai-completions', baseURL: `${stubBase()}/v1`,
          models: [{ id: 'stub-model-a', name: 'Stub Model A' }], credentialRef: 'MYCHAT_MODEL_STUB_ROUTE', builtin: false, enabled: true, source: 'custom',
        },
      },
      defaults: { default: { key: 'default', defaultRoute: 'stub-route', defaultModel: 'stub-model-a' } },
      auxiliary: { 'session-title': { slot: 'session-title', mode: 'auto' }, translation: { slot: 'translation', mode: 'primary' } },
      runtime: { llama: { key: 'llama', llamaPort: 8123 } },
      models: {},
      legacy_adapters: {},
    }))
    const compiled = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(compiled.status, 0, compiled.stderr)
    assert.ok(readFileSync(path.join(kernel.dshHome, 'cordis.patch.yml'), 'utf8').includes('stub-route:'))
    const ready = await kernel.boot()
    assert.equal(ready.kernel, EXPECTED_KERNEL_VERSION)
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== null) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
    if (stub.server !== null) await new Promise(resolve => stub.server.close(resolve))
  })

  it('a companion turn receives the ≤8KB snapshot; the kernel then extracts memories, upserts the diary and grants +1 affinity', async () => {
    const today = localToday()
    const created = await kernel.rpcValue('companion', 'create', {
      companion: {
        id: 'e1',
        name: '小樱',
        personaPrompt: '你是小樱，一位温柔细心的伙伴，喜欢听人分享日常。',
        speechStyle: '温柔、慢条斯理',
        voice: { engine: 'sapi', voiceId: 'Microsoft Huihui Desktop', rate: 1, volume: 80 },
      },
    })
    assert.equal(created.created, true)
    await kernel.rpcValue('companion', 'setEmotion', { id: 'e1', emotion: { label: 'affectionate' } })
    const gained = await kernel.rpcValue('companion', 'addAffinity', { id: 'e1', delta: 12, reason: '认识' })
    assert.equal(gained.companion.affinity, 12)
    assert.equal(gained.levelAfter, 1)
    const remembered = await kernel.rpcValue('companion', 'remember', { request: { companionId: 'e1', content: '用户喜欢弹吉他，每天晚上练半小时' } })
    assert.ok(remembered.memory.id.length > 0)
    // Create the mychat-companion session and bind it to the companion.
    const session = await kernel.rpcValue('session', 'create', { request: { cwd: kernel.workspace, agentPreset: 'mychat-companion' } })
    assert.equal(session.agentPreset, 'mychat-companion')
    const sessionId = session.sessionId
    const cfg = await kernel.rpcValue('companion', 'chatConfig', { request: { companionId: 'e1', sessionId } })
    assert.equal(cfg.sessionId, sessionId)
    assert.equal(cfg.agentPreset, 'mychat-companion')
    // Prompt the companion; the agent turn streams through the local stub.
    const HUMAN = '我最近又拿起吉他了，每天都会练一会儿。'
    const prompted = await kernel.rpcValue('session', 'prompt', { request: { requestId: 'w6f-req-1', sessionId, mode: 'queue', content: [{ type: 'text', text: HUMAN }] } })
    assert.equal(prompted.accepted, true)
    let assistantText = null
    const deadline = Date.now() + 25_000
    while (Date.now() < deadline) {
      const waited = await kernel.rpc('session', 'wait', { request: { sessionId, timeoutMs: 4000, afterSeq: -1 } })
      if (waited.ok === true) {
        for (const record of waited.value?.output?.records ?? []) {
          if (record?.event?.type === 'assistant/message') assistantText = JSON.stringify(record.event.data)
        }
        if (assistantText !== null) break
        if (waited.value?.reason === 'idle') break
      }
    }
    assert.ok(assistantText !== null, `session recorded no assistant/message (stderr tail: ${kernel.stderr.slice(-1200)})`)
    assert.ok(assistantText.includes('Hello '), 'assistant message carries the streamed stub text')
    // The model request carried the injected companion snapshot (role user, source snapshot text) before the reply.
    const mainReq = stub.chatRequests.find(r => JSON.stringify(r.body?.messages ?? '').includes(HUMAN))
    assert.ok(mainReq, 'the prompt reached the stub chat endpoint')
    assert.equal(mainReq.auth, `Bearer ${VAULT_KEY}`, 'pi-ai resolved the stub route key through the vault pipe')
    assert.equal(mainReq.body?.model, 'stub-model-a')
    const messages = Array.isArray(mainReq.body?.messages) ? mainReq.body.messages : []
    const snapshot = messages.find(m => m.role === 'user' && messageTextOf(m).includes('【伙伴设定】'))
    assert.ok(snapshot, `no companion snapshot in the model request: ${JSON.stringify(messages.map(m => [m.role, messageTextOf(m).slice(0, 40)])).slice(0, 800)}`)
    const snapshotText = messageTextOf(snapshot)
    assert.ok(snapshotText.includes('你是「小樱」，用户的 AI 伙伴'))
    assert.ok(snapshotText.includes('你是小樱，一位温柔细心的伙伴，喜欢听人分享日常。'))
    assert.ok(snapshotText.includes('说话风格：温柔、慢条斯理'))
    assert.ok(snapshotText.includes('【当前情绪】') && snapshotText.includes('「亲昵」'))
    assert.ok(snapshotText.includes('【你们的关系】') && snapshotText.includes('Lv.1「熟悉」（12/100）'))
    assert.ok(snapshotText.includes('【健康使用提示】') && snapshotText.includes('陪伴是为了让你更轻松'))
    assert.ok(snapshotText.includes('【关于用户的记忆】') && snapshotText.includes('用户喜欢弹吉他，每天晚上练半小时'), 'retrieved companion memory present in the snapshot')
    assert.ok(Buffer.byteLength(snapshotText, 'utf8') <= 8192, 'snapshot is hard-capped at 8KB UTF-8')
    assert.ok(messages.some(m => m.role === 'user' && messageTextOf(m).includes(HUMAN)), 'the human prompt reached the model')
    // After the turn: auto memory extraction wrote the declarative sentence, tagged companion:e1.
    const autoMemory = await poll(
      () => kernel.rpcValue('memory', 'list', {}),
      list => list.memories.some(m => m.tags.includes('companion:e1') && m.content.includes('我最近又拿起吉他了')),
      10_000,
      'auto-extracted companion memory',
    )
    const auto = autoMemory.memories.find(m => m.tags.includes('companion:e1') && m.content.includes('我最近又拿起吉他了'))
    assert.deepEqual(auto.tags, ['companion:e1'])
    assert.equal(autoMemory.total, 2, 'remember() + one auto-extracted memory')
    // Auto diary upsert for today (turns + memories; the journal is marked auto).
    const diaries = await poll(
      () => kernel.rpcValue('companion', 'listDiaries', { request: { companionId: 'e1' } }),
      list => list.total === 1 && list.diaries[0]?.auto === true && list.diaries[0].summaryMd.includes(HUMAN),
      10_000,
      'auto diary for today',
    )
    const diary = diaries.diaries[0]
    assert.equal(diary.id, `diary-e1-${today}`)
    assert.equal(diary.date, today)
    assert.equal(diary.auto, true)
    assert.equal(diary.sessionId, sessionId)
    assert.ok(diary.summaryMd.includes('## 聊过的话题'))
    assert.ok(diary.summaryMd.includes(`- 你：${HUMAN}`))
    assert.ok(diary.summaryMd.includes('- 小樱：Hello from the stub'), `diary carries the assistant reply: ${diary.summaryMd.slice(0, 400)}`)
    assert.ok(diary.summaryMd.includes('## 记住的事') && diary.summaryMd.includes('我最近又拿起吉他了'))
    // +1 affinity for the completed turn under the default soft cap.
    const after = (await kernel.rpcValue('companion', 'get', { id: 'e1' })).companion
    assert.equal(after.affinity, 13)
    assert.equal(after.levelLabel, '熟悉')
    // previewInjection mirrors the same snapshot shape (and stays ≤8KB).
    const preview = await kernel.rpcValue('companion', 'previewInjection', { request: { companionId: 'e1', query: '吉他' } })
    assert.ok(preview.injection.bytes <= 8192 && preview.injection.sections.includes('persona'))
    assert.ok(preview.injection.memoryIds.length >= 1)
  })

  it('a proactive greeting delivered by the DSH schedule service records a delivery receipt (lastDeliveredAt / deliveryCount)', async () => {
    const sessionId = (await kernel.rpcValue('companion', 'get', { id: 'e1' })).companion.sessionId
    assert.ok(typeof sessionId === 'string' && sessionId.length > 0)
    const created = await kernel.rpcValue('companion', 'proactiveCreate', { request: { companionId: 'e1', kind: 'remind', text: '到点提醒你喝水啦～', timing: { kind: 'after', after_seconds: 3600 } } })
    const scheduleId = created.scheduleId
    assert.match(scheduleId, /^schedule-/)
    assert.equal(created.proactive.deliveryCount, 0)
    // The schedule task exists in the native DSH schedule catalogue, targeted at the companion session.
    const page = await kernel.rpcValue('schedule', 'list', { request: {} })
    const task = page.items.find(t => t.id === scheduleId)
    assert.ok(task, 'schedule/list lacks the proactive greeting task')
    assert.deepEqual(task.target, { kind: 'session', sessionId })
    assert.equal(task.prompt, '到点提醒你喝水啦～')
    // Trigger the delivery now (same path as the timer): DSH appends a `schedule` user message to the session.
    const before = stub.chatRequests.length
    const run = await kernel.rpc('schedule', 'run', { request: { id: scheduleId } })
    if (run.ok === false) {
      // Some DSH builds name the argument differently; report the gateway's own diagnosis instead of hiding it.
      assert.fail(`schedule/run failed: ${JSON.stringify(run.error).slice(0, 400)}`)
    }
    const proactive = await poll(
      () => kernel.rpcValue('companion', 'listProactive', { request: { companionId: 'e1' } }),
      list => (list.proactive[0]?.deliveryCount ?? 0) >= 1 && typeof list.proactive[0]?.lastDeliveredAt === 'string',
      10_000,
      'proactive delivery receipt',
    )
    const item = proactive.proactive[0]
    assert.equal(item.id, created.proactive.id)
    assert.equal(item.scheduleId, scheduleId)
    assert.equal(item.deliveryCount, 1)
    assert.equal(item.lastSessionId, sessionId)
    assert.ok(!Number.isNaN(Date.parse(item.lastDeliveredAt)), 'lastDeliveredAt is an ISO timestamp')
    // The delivery drove a real companion turn with the reminder prompt: the stub saw it framed as a schedule message.
    await poll(() => stub.chatRequests.length, n => n > before, 10_000, 'stub request for the scheduled turn')
    const reminderReq = stub.chatRequests.slice(before).find(r => JSON.stringify(r.body?.messages ?? '').includes('到点提醒你喝水啦～'))
    assert.ok(reminderReq, 'the scheduled reminder reached the model')
    assert.ok(JSON.stringify(reminderReq.body.messages).includes('schedule_id_json'))
    const snapshot = reminderReq.body.messages.find(m => m.role === 'user' && messageTextOf(m).includes('【伙伴设定】'))
    assert.ok(snapshot, 'scheduled companion turns receive the snapshot too')
    // The turn from the reminder grants another +1 affinity (13 → 14) under the daily soft cap.
    const after = await poll(
      () => kernel.rpcValue('companion', 'get', { id: 'e1' }),
      value => value.companion.affinity >= 14,
      10_000,
      'affinity after the scheduled turn',
    )
    assert.equal(after.companion.affinity, 14)
    // No secrets leaked; no credentials file; peer saw no protocol errors.
    for (const secret of [VAULT_KEY]) {
      assert.ok(!kernel.stdoutLines.join('\n').includes(secret), 'vault value never appears on stdout')
      assert.ok(!kernel.stderr.includes(secret), 'vault value never appears on stderr')
    }
    assert.equal(existsSync(kernel.homeFile('.credentials.yaml')), false, 'no .credentials.yaml under DSH_HOME')
    assert.deepEqual(kernel.peerErrors, [])
    assert.ok(kernel.vaultCalls.includes('vault.resolve'))
    const stop = await kernel.stop()
    assert.equal(stop.graceful, true)
    assert.equal(stop.code, 0)
  })
})
