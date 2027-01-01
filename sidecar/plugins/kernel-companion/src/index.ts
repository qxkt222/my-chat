/**
 * @mychat/kernel-companion — `companion` Remote namespace (00-FREEZE §5.2 #28; owner W6-F).
 *
 * Owns the `mychat_companion` storage domain (per-record: `companions`, `diaries`, `mood_logs`, `proactive`
 * + global; the FREEZE `moodLogs` table is stored as `mood_logs`, see ./spec.ts) and is its only writer.
 * Surfaces:
 *   - Remote CRUD on ns `companion`: companions / diaries / mood logs / proactive greetings + settings,
 *     emotion + affinity updates, chat binding (`chatConfig`), health status, injection preview;
 *   - relationship & emotion: `setEmotion`, `addAffinity` (+ daily soft cap and gentle healthy-use hints,
 *     `buildHealthHint`), `moodLog` (stores a MoodLog, the companion replies and mirrors the mood, and the
 *     cordis event `companion.mood_logged` is emitted for workflow triggers / FC-07);
 *   - long-term memory through W5-C `@mychat/kernel-memory` (`memory.save` = the `memory_write` path):
 *     `remember` / `recall` / `extractMemory`; after each `mychat-companion` turn the kernel extracts key
 *     points from the human message(s) and writes them with the tag `companion:<id>` (when the companion's
 *     `memoryAutoExtract` is on); the pre-step snapshot retrieves memories by that tag;
 *   - proactive greetings via DSH's own `schedule` service (`ctx.get('schedule')`, same interface
 *     kernel-workflows uses): `proactiveCreate/List/Update/Delete` create/pause/delete a schedule task
 *     delivering the greeting text into the bound session (or a new `mychat-companion` session); deliveries
 *     observed on `session/event` (`user/message` with `source.kind === 'schedule'`, framing parsed back to
 *     `scheduleId`) are recorded on the proactive record (`lastDeliveredAt`, `deliveryCount`);
 *   - diary: `diaryGenerate` + automatic upsert of today's diary after each companion turn (moods + today's
 *     buffered turns + today's memories), gated by `diaryEnabled` / `settings.diaryAutoEnabled`;
 *   - TTS: `ttsSpeak` → the stdio host pipe `host.call('tts.speak', {text, rate, volume, voice})`
 *     (Rust `host_tts_speak`, Windows SAPI); `engine: 'none'` is a no-op;
 *   - agent tools `companion_status` / `companion_mood` / `companion_remember` / `companion_say` /
 *     `companion_diaries` on `ctx.tools`;
 *   - `agent/pre-step` (FR-AGENT-3): for `mychat-companion` sessions, appends ONE snapshot user message
 *     (persona + emotion + affinity/level + health hint + retrieved memories), hard-capped at 8KB UTF-8,
 *     with `source.kind = 'mychat-companion'` and the receipt in `source.injections`.
 *
 * Nothing here logs memory, mood or message content, reads `~/.dsh` or writes files directly: persistence
 * goes through `ctx.storageDomain`, memory through the `memory` service, TTS through `mychatHost`.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { markRemoteMethods } from './remote-marker'
import { COMPANION_TABLES, companionDomainSpec } from './spec'
import {
  AGENT_PRESET,
  AUTO_TURN_AFFINITY_GAIN,
  COMPANION_NS,
  INJECTION_MAX_BYTES,
  MOOD_LOGGED_EVENT,
  PACKAGE,
  PROACTIVE_KINDS,
  addSessionBinding,
  applyAffinityGain,
  bindSession,
  buildCompanionInjectedSource,
  buildCompanionInjection,
  buildDiaryRecord,
  buildDiarySummaryMd,
  buildHealthHint,
  buildProactiveTiming,
  buildTtsParams,
  bumpInteractions,
  clampAffinity,
  clampInt,
  clone,
  companionTag,
  defaultProactiveText,
  derivePersonaFromCard,
  diaryIdFor,
  emotionResponseToMood,
  extractMemoryCandidates,
  greetingForCompanion,
  hasClaimedUserMessage,
  humanUserText,
  isDateString,
  isLateNight,
  isProactiveKind,
  levelForAffinity,
  localDateString,
  memoryTagsForCompanion,
  messageText,
  moodLogId,
  moodReplyFor,
  newId,
  normalizeCompanionInput,
  normalizeEmotionInput,
  normalizeForDedupe,
  normalizeGlobal,
  normalizeMoodLogInput,
  normalizeSettings,
  normalizeVoice,
  parseScheduleIdFromReminder,
  proactiveTitle,
  recordKey,
  rollDaily,
  scheduleTargetFor,
  toCompanionView,
  truncateChars,
} from './core'
import type {
  AffinityGainResult,
  CompanionDiary,
  CompanionEmotion,
  CompanionGlobal,
  CompanionInjection,
  CompanionProactive,
  CompanionRecord,
  CompanionSettings,
  CompanionView,
  CompanionVoice,
  DailyAffinityState,
  MoodLog,
  NormalizedMoodInput,
  ProactiveKind,
  TtsParams,
} from './core'

// ── error helpers (same conventions as kernel-memory) ─────────────────────────────────────────────

function remoteError(code: string, message: string, details: Record<string, unknown> = {}): RemoteError {
  return new RemoteError(code, message, details as any)
}

function isRemoteFailure(error: unknown): error is RemoteError {
  const candidate = error as any
  return candidate !== null && typeof candidate === 'object' && candidate.isDSHRemoteError === true && typeof candidate.code === 'string'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function wrapFailure(code: string, error: unknown): RemoteError {
  if (isRemoteFailure(error)) return error
  return remoteError(code, errorMessage(error))
}

interface CompanionConfig {
  inject?: { enabled?: boolean; maxBytes?: number; memoryTopK?: number }
  /** Clock override for tests. */
  now?: () => Date | string
  /** Deterministic id factory for tests: `(prefix) => id`. */
  idFactory?: (prefix: string) => string
  /** Extra observer for emitted events (tests / embedding hosts). */
  onEvent?: (name: string, payload: any) => void
  /** Auto +N affinity for each completed companion turn (default true, subject to the daily soft cap). */
  autoTurnAffinity?: boolean
  /** Automatic memory extraction after each companion turn (default true; per-companion flag still gates it). */
  autoMemoryExtract?: boolean
  /** Automatic diary upsert after each companion turn (default true; per-companion + settings still gate it). */
  autoDiary?: boolean
  ttsTimeoutMs?: number
}

interface InjectionConfig {
  enabled: boolean
  maxBytes: number
  memoryTopK: number
}

interface SessionMessage {
  role: 'user' | 'assistant'
  text: string
  date: string
  at: string
  turn?: number
  /** Human messages: true once auto memory extraction consumed them. */
  extracted?: boolean
}

const MAX_HISTORY_PER_SESSION = 200
const DEFAULT_TTS_TIMEOUT_MS = 180_000
const DEFAULT_HOST_TIMEOUT_MS = 30_000

export class CompanionKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain', 'tools']
  private domainPromise: Promise<any> | null = null
  private ownedDomain: any = null
  private readonly injectConfig: InjectionConfig
  private readonly nowFn: () => Date | string
  private readonly idFactory?: (prefix: string) => string
  private readonly onEventCb?: (name: string, payload: any) => void
  private readonly autoTurnAffinity: boolean
  private readonly autoMemoryExtract: boolean
  private readonly autoDiary: boolean
  private readonly ttsTimeoutMs: number
  private readonly history = new Map<string, SessionMessage[]>()
  private readonly pending = new Set<Promise<void>>()

  constructor(ctx: Context, config: CompanionConfig = {}) {
    super(ctx, COMPANION_NS)
    const inject = config && typeof config === 'object' && config.inject && typeof config.inject === 'object' ? config.inject : {}
    const topK = Number.isFinite(inject.memoryTopK as number) ? Math.trunc(inject.memoryTopK as number) : 5
    const maxBytes = Number.isFinite(inject.maxBytes as number) ? Math.trunc(inject.maxBytes as number) : INJECTION_MAX_BYTES
    this.injectConfig = {
      enabled: inject.enabled !== false,
      maxBytes: Math.min(Math.max(maxBytes, 256), INJECTION_MAX_BYTES),
      memoryTopK: Math.min(Math.max(topK, 1), 20),
    }
    this.nowFn = typeof config?.now === 'function' ? config.now : () => new Date()
    this.idFactory = typeof config?.idFactory === 'function' ? config.idFactory : undefined
    this.onEventCb = typeof config?.onEvent === 'function' ? config.onEvent : undefined
    this.autoTurnAffinity = config?.autoTurnAffinity !== false
    this.autoMemoryExtract = config?.autoMemoryExtract !== false
    this.autoDiary = config?.autoDiary !== false
    this.ttsTimeoutMs = Number.isFinite(config?.ttsTimeoutMs as number) ? Math.trunc(config.ttsTimeoutMs as number) : DEFAULT_TTS_TIMEOUT_MS
  }

  async [Service.init]() {
    const ctx: any = this.ctx
    // Warm the domain at boot (non-fatal: a corrupt store surfaces per RPC instead of killing the kernel).
    try {
      await this.openDomain()
    } catch (error) {
      ctx.logger?.warn?.(`kernel-companion: mychat_companion domain did not open at boot: ${errorMessage(error)}`)
    }
    if (ctx.tools && typeof ctx.tools.register === 'function') {
      try {
        this.registerTools(ctx)
      } catch (error) {
        ctx.logger?.warn?.(`kernel-companion: tool registration failed: ${errorMessage(error)}`)
      }
    }
    ctx.on('agent/pre-step', (payload: any, next: any) => this.onPreStep(payload, next))
    ctx.on('session/event', (session: any, event: any) => this.onSessionEvent(session, event))
  }

  // ── clock / service access ───────────────────────────────────────────────────────────────────

  private nowDate(): Date {
    const raw = this.nowFn()
    const d = raw instanceof Date ? raw : new Date(raw)
    return Number.isNaN(d.getTime()) ? new Date() : d
  }

  private nowIso(): string {
    return this.nowDate().toISOString()
  }

  private nextId(prefix: string): string {
    return newId(prefix, this.idFactory)
  }

  private safeGet(name: string): any {
    try {
      const ctx: any = this.ctx
      return ctx && typeof ctx.get === 'function' ? ctx.get(name) : undefined
    } catch {
      return undefined
    }
  }

  private hostPipe(): any {
    return this.safeGet('mychatHost')
  }

  private memoryService(): any {
    const service = this.safeGet('memory')
    return service && typeof service.save === 'function' ? service : null
  }

  private scheduleService(): any {
    const service = this.safeGet('schedule')
    return service && typeof service.create === 'function' ? service : null
  }

  private emitEvent(name: string, payload: any): void {
    const ctx: any = this.ctx
    try {
      const bus = this.safeGet('mychatEvents')
      if (bus && typeof bus.emit === 'function') bus.emit(name, payload)
    } catch {
      /* best effort */
    }
    try {
      if (ctx && typeof ctx.emit === 'function') ctx.emit(name, payload)
    } catch (error) {
      ctx?.logger?.warn?.(`kernel-companion: listener for ${name} failed: ${errorMessage(error)}`)
    }
    try {
      if (typeof this.onEventCb === 'function') this.onEventCb(name, payload)
    } catch {
      /* best effort */
    }
  }

  // ── domain plumbing ──────────────────────────────────────────────────────────────────────────

  private openDomain(): Promise<any> {
    if (this.domainPromise) return this.domainPromise
    const ctx: any = this.ctx
    const pending = (async () => {
      const facility = ctx.storageDomain
      if (!facility || typeof facility.open !== 'function') throw remoteError('companion/storage-unavailable', 'mychat_companion storage is unavailable')
      const existing = typeof facility.get === 'function' ? facility.get('mychat_companion') : undefined
      if (existing) return existing
      const domain = await facility.open(companionDomainSpec)
      this.ownedDomain = domain
      try {
        ctx.effect(
          () => async () => {
            try {
              await domain.close()
            } catch {
              /* best effort on teardown */
            }
          },
          'kernel-companion.domainClose',
        )
      } catch {
        /* effect registration is best-effort outside a live fiber */
      }
      return domain
    })()
    this.domainPromise = pending
    pending.catch(() => {
      if (this.domainPromise === pending) this.domainPromise = null
    })
    return pending
  }

  private async table(name: string): Promise<any> {
    const domain = await this.openDomain()
    return domain.table(name)
  }

  private records(table: any): any[] {
    const out: any[] = []
    for (const [, value] of table.entries()) out.push(value)
    return out
  }

  /** Resolve the stored key for an id (usually `recordKey(id)`; records may sit under a legacy key). */
  private findKey(table: any, id: string): string | null {
    const direct = recordKey(id)
    if (table.get(direct) !== undefined) return direct
    for (const [key, value] of table.entries()) {
      if ((value as any)?.id === id) return key
    }
    return null
  }

  private async readById(table: any, id: string): Promise<any | null> {
    const key = this.findKey(table, id)
    return key === null ? null : table.get(key)
  }

  private async removeById(table: any, id: string): Promise<boolean> {
    const key = this.findKey(table, id)
    if (key === null) return false
    const removed = await table.delete(key)
    return removed !== false
  }

  private async readGlobal(): Promise<CompanionGlobal> {
    const domain = await this.openDomain()
    return normalizeGlobal(domain.global.get())
  }

  private async writeGlobal(next: CompanionGlobal): Promise<void> {
    const domain = await this.openDomain()
    await domain.global.set(next)
  }

  // ── Remote: companions CRUD ──────────────────────────────────────────────────────────────────

  /** Liveness probe (W3 S1 contract). */
  ping() {
    return { pong: true, namespace: COMPANION_NS, package: PACKAGE, stub: false }
  }

  async list() {
    try {
      const table = await this.table(COMPANION_TABLES.companions)
      const companions = this.records(table)
        .map(record => toCompanionView(record as CompanionRecord))
        .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.createdAt < b.createdAt ? -1 : 1))
      return { companions, total: companions.length }
    } catch (error) {
      throw wrapFailure('companion/list-failed', error)
    }
  }

  async get(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('companion/invalid-argument', 'id 必须是非空字符串')
    try {
      const table = await this.table(COMPANION_TABLES.companions)
      const record = await this.readById(table, id)
      return { companion: record ? toCompanionView(record as CompanionRecord) : null }
    } catch (error) {
      throw wrapFailure('companion/get-failed', error)
    }
  }

  /**
   * Create a companion. `companion = {id?, name, characterId?, avatarPath?, emotionAvatars?, personaPrompt?,
   * speechStyle?, voice?, greetingStyle?, affinity?, memoryAutoExtract?, proactive?, diaryEnabled?, sessionId?}`.
   * With `characterId` and no `personaPrompt`/`name`, the character card (`characters` service, then the
   * `$MYCHAT_DATA_ROOT/files/characters/<id>.json` read-only fallback) supplies them.
   */
  async create(companion: any) {
    try {
      if (!companion || typeof companion !== 'object' || Array.isArray(companion)) throw remoteError('companion/invalid-argument', 'companion 必须是对象')
      const table = await this.table(COMPANION_TABLES.companions)
      const input: any = { ...companion }
      if (typeof input.characterId === 'string' && input.characterId.trim() !== '') {
        const card = await this.lookupCharacterCard(input.characterId.trim())
        if (card) {
          const derived = derivePersonaFromCard(card)
          if ((typeof input.personaPrompt !== 'string' || input.personaPrompt.trim() === '') && derived !== '') input.personaPrompt = derived
          if ((typeof input.name !== 'string' || input.name.trim() === '') && typeof card.name === 'string' && card.name.trim() !== '') input.name = card.name
        }
      }
      let record: CompanionRecord
      try {
        record = normalizeCompanionInput(input, null, this.nowIso(), this.idFactory)
      } catch (error) {
        throw remoteError('companion/invalid-argument', errorMessage(error))
      }
      if (this.findKey(table, record.id) !== null) throw remoteError('companion/already-exists', `伙伴 ${record.id} 已存在`, { id: record.id })
      await table.put(recordKey(record.id), record)
      const g = await this.readGlobal()
      if (g.activeCompanionId === null) await this.writeGlobal({ ...g, activeCompanionId: record.id })
      return { companion: toCompanionView(record), created: true }
    } catch (error) {
      throw wrapFailure('companion/create-failed', error)
    }
  }

  /**
   * Update a companion's profile: `patch = {id, name?, characterId?, avatarPath?, emotionAvatars?,
   * personaPrompt?, speechStyle?, voice?, greetingStyle?, memoryAutoExtract?, proactive?, diaryEnabled?,
   * sessionId?}`. Affinity / level / emotion / createdAt are owned by `addAffinity`, `setEmotion`,
   * `moodLog` and cannot be changed here.
   */
  async update(patch: any) {
    try {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw remoteError('companion/invalid-argument', 'patch 必须是对象')
      const id = typeof patch.id === 'string' ? patch.id.trim() : ''
      if (id === '') throw remoteError('companion/invalid-argument', 'patch.id 必须是非空字符串')
      const table = await this.table(COMPANION_TABLES.companions)
      const existingKey = this.findKey(table, id)
      if (existingKey === null) throw remoteError('companion/not-found', `伙伴 ${id} 不存在`, { id })
      const existing = table.get(existingKey) as CompanionRecord
      let record: CompanionRecord
      try {
        record = normalizeCompanionInput(patch, existing, this.nowIso(), this.idFactory)
      } catch (error) {
        throw remoteError('companion/invalid-argument', errorMessage(error))
      }
      record.id = existing.id
      await table.put(existingKey, record)
      return { companion: toCompanionView(record) }
    } catch (error) {
      throw wrapFailure('companion/update-failed', error)
    }
  }

  /** Delete a companion and cascade its diaries, mood logs and proactive greetings (schedules removed best-effort). */
  async delete(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('companion/invalid-argument', 'id 必须是非空字符串')
    try {
      const table = await this.table(COMPANION_TABLES.companions)
      const key = this.findKey(table, id)
      if (key === null) return { deleted: false, removed: { diaries: 0, moodLogs: 0, proactive: 0, schedules: 0 } }
      const record = table.get(key) as CompanionRecord
      await table.delete(key)
      const removed = { diaries: 0, moodLogs: 0, proactive: 0, schedules: 0 }
      const targets: Array<[string, 'diaries' | 'moodLogs' | 'proactive']> = [
        [COMPANION_TABLES.diaries, 'diaries'],
        [COMPANION_TABLES.moodLogs, 'moodLogs'],
        [COMPANION_TABLES.proactive, 'proactive'],
      ]
      for (const [tableName, bucket] of targets) {
        const t = await this.table(tableName)
        const ids = this.records(t)
          .filter(row => row?.companionId === record.id)
          .map(row => String(row.id))
        for (const rid of ids) {
          if (bucket === 'proactive') {
            const pro = await this.readById(t, rid)
            if (pro && typeof pro.scheduleId === 'string' && pro.scheduleId !== '' && (await this.removeScheduleTask(pro.scheduleId))) removed.schedules += 1
          }
          if (await this.removeById(t, rid)) removed[bucket] += 1
        }
      }
      const g = await this.readGlobal()
      if (g.activeCompanionId === record.id) {
        const rest = this.records(table).sort((a, b) => (String(a.createdAt) < String(b.createdAt) ? -1 : 1))
        await this.writeGlobal({ ...g, activeCompanionId: rest.length > 0 ? String(rest[0].id) : null })
      }
      return { deleted: true, removed }
    } catch (error) {
      throw wrapFailure('companion/delete-failed', error)
    }
  }

  private async lookupCharacterCard(characterId: string): Promise<any | null> {
    const characters = this.safeGet('characters')
    if (characters && typeof characters.get === 'function') {
      try {
        const card = await characters.get(characterId)
        if (card && typeof card === 'object') return card
      } catch {
        /* fall through to the read-only file fallback */
      }
    }
    try {
      const root = process.env.MYCHAT_DATA_ROOT
      if (typeof root !== 'string' || root === '') return null
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(characterId)) return null
      const dir = path.resolve(root, 'files', 'characters')
      const file = path.resolve(dir, `${characterId}.json`)
      if (path.dirname(file) !== dir) return null
      const parsed = JSON.parse(await readFile(file, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }

  // ── Remote: emotion / affinity / chat binding ────────────────────────────────────────────────

  /** Update the companion's current emotion: `emotion = {label?, valence?, arousal?}`. */
  async setEmotion(id: string, emotion: any) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('companion/invalid-argument', 'id 必须是非空字符串')
    if (emotion === null || typeof emotion !== 'object' || Array.isArray(emotion)) throw remoteError('companion/invalid-argument', 'emotion 必须是对象 {label?, valence?, arousal?}')
    try {
      const table = await this.table(COMPANION_TABLES.companions)
      const key = this.findKey(table, id)
      if (key === null) throw remoteError('companion/not-found', `伙伴 ${id} 不存在`, { id })
      const existing = table.get(key) as CompanionRecord
      const nowIso = this.nowIso()
      let next: CompanionEmotion
      try {
        next = normalizeEmotionInput(emotion, existing.emotion, nowIso)
      } catch (error) {
        throw remoteError('companion/invalid-argument', errorMessage(error))
      }
      const record: CompanionRecord = { ...existing, emotion: next, updatedAt: nowIso }
      await table.put(key, record)
      return { companion: toCompanionView(record), emotion: next }
    } catch (error) {
      throw wrapFailure('companion/setEmotion-failed', error)
    }
  }

  /**
   * Change affinity by `delta` under the daily soft cap (`settings.dailyAffinityCap`, 0 = uncapped):
   * `{companion, requested, gained, capped, capReached, levelBefore, levelAfter, levelUp, milestone,
   * healthHint, dailyGained, dailyCap, interactionsToday}`.
   */
  async addAffinity(id: string, delta: number, reason: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('companion/invalid-argument', 'id 必须是非空字符串')
    try {
      const table = await this.table(COMPANION_TABLES.companions)
      const key = this.findKey(table, id)
      if (key === null) throw remoteError('companion/not-found', `伙伴 ${id} 不存在`, { id })
      const existing = table.get(key) as CompanionRecord
      const g = await this.readGlobal()
      const nowDate = this.nowDate()
      const nowIso = nowDate.toISOString()
      let result: AffinityGainResult
      try {
        result = applyAffinityGain(existing, g.daily, delta, g.settings, nowIso, nowDate)
      } catch (error) {
        throw remoteError('companion/invalid-argument', errorMessage(error))
      }
      if (result.gained !== 0 || result.levelUp) await table.put(key, result.companion)
      await this.writeGlobal({ ...g, daily: result.daily })
      return {
        companion: toCompanionView(result.companion),
        requested: result.requested,
        gained: result.gained,
        capped: result.capped,
        capReached: result.capReached,
        levelBefore: result.levelBefore,
        levelAfter: result.levelAfter,
        levelUp: result.levelUp,
        milestone: result.milestone,
        healthHint: result.healthHint,
        dailyGained: result.daily.gained,
        dailyCap: g.settings.dailyAffinityCap,
        interactionsToday: result.daily.interactions,
        reason: typeof reason === 'string' ? reason : '',
      }
    } catch (error) {
      throw wrapFailure('companion/addAffinity-failed', error)
    }
  }

  /**
   * Chat binding + bootstrap for the companion panel: `request = {companionId, sessionId?, query?}`.
   * Binds the DSH session (preset `mychat-companion`) when given, marks the companion active and returns the
   * greeting, voice and injection budget the panel needs.
   */
  async chatConfig(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const id = typeof req.companionId === 'string' ? req.companionId.trim() : ''
      if (id === '') throw remoteError('companion/invalid-argument', 'companionId 必须是非空字符串')
      const table = await this.table(COMPANION_TABLES.companions)
      const key = this.findKey(table, id)
      if (key === null) throw remoteError('companion/not-found', `伙伴 ${id} 不存在`, { id })
      let record = table.get(key) as CompanionRecord
      if (typeof req.sessionId === 'string' && req.sessionId.trim() !== '') {
        record = clone(record)
        bindSession(record, req.sessionId.trim())
        record.updatedAt = this.nowIso()
        await table.put(key, record)
      }
      const g = await this.readGlobal()
      if (g.activeCompanionId !== record.id) await this.writeGlobal({ ...g, activeCompanionId: record.id })
      const now = this.nowDate()
      let healthHint: string | null = null
      try {
        healthHint = (await this.composeInjectionFor(record, typeof req.query === 'string' ? req.query.trim() : '', now)).healthHint
      } catch {
        healthHint = null
      }
      return {
        companion: toCompanionView(record),
        agentPreset: AGENT_PRESET,
        sessionId: record.sessionId ?? null,
        greeting: greetingForCompanion(record, now),
        voice: record.voice,
        memoryAutoExtract: record.memoryAutoExtract,
        diaryEnabled: record.diaryEnabled,
        proactive: record.proactive,
        injectionMaxBytes: this.injectConfig.maxBytes,
        healthHint,
      }
    } catch (error) {
      throw wrapFailure('companion/chatConfig-failed', error)
    }
  }

  // ── Remote: mood logs ────────────────────────────────────────────────────────────────────────

  /**
   * Store a mood log (`request = {companionId, label, score?, note?, date?, id?}`), let the companion
   * reply, mirror the mood in its emotion and emit `companion.mood_logged`.
   */
  async moodLog(request: any) {
    try {
      const recorded = await this.recordMood(request)
      return { moodLog: recorded.moodLog, reply: recorded.reply, companion: recorded.companion }
    } catch (error) {
      throw wrapFailure('companion/moodLog-failed', error)
    }
  }

  private async recordMood(request: any): Promise<{ moodLog: MoodLog; reply: string; companion: CompanionView }> {
    const nowIso = this.nowIso()
    let input: NormalizedMoodInput
    try {
      input = normalizeMoodLogInput(request, nowIso)
    } catch (error) {
      throw remoteError('companion/invalid-argument', errorMessage(error))
    }
    const companions = await this.table(COMPANION_TABLES.companions)
    const ckey = this.findKey(companions, input.companionId)
    if (ckey === null) throw remoteError('companion/not-found', `伙伴 ${input.companionId} 不存在`, { id: input.companionId })
    const companion = companions.get(ckey) as CompanionRecord
    const table = await this.table(COMPANION_TABLES.moodLogs)
    const id = typeof request?.id === 'string' && request.id.trim() !== '' ? truncateChars(request.id.trim(), 128) : moodLogId(this.idFactory)
    const existingKey = this.findKey(table, id)
    const existing = existingKey === null ? null : (table.get(existingKey) as MoodLog | undefined)
    const record: MoodLog = { id, companionId: input.companionId, date: input.date, label: input.label, score: input.score, createdAt: existing?.createdAt ?? nowIso }
    if (input.note !== undefined) record.note = input.note
    await table.put(recordKey(id), record)
    if (existingKey !== null && existingKey !== recordKey(id)) await table.delete(existingKey)
    // The companion mirrors the user's mood and replies.
    const reply = moodReplyFor(record.score)
    const emotion = emotionResponseToMood(record.score, nowIso)
    const nextCompanion: CompanionRecord = { ...companion, emotion, updatedAt: nowIso }
    await companions.put(ckey, nextCompanion)
    this.emitEvent(MOOD_LOGGED_EVENT, {
      companionId: companion.id,
      companionName: companion.name,
      moodLogId: id,
      date: record.date,
      label: record.label,
      score: record.score,
      at: nowIso,
      reply,
    })
    return { moodLog: record, reply, companion: toCompanionView(nextCompanion) }
  }

  /** `request = {companionId?, from?, to?, limit?}` → `{moodLogs, total}` (newest date first). */
  async listMoodLogs(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const table = await this.table(COMPANION_TABLES.moodLogs)
      const companionId = typeof req.companionId === 'string' && req.companionId.trim() !== '' ? req.companionId.trim() : null
      const from = isDateString(req.from) ? req.from : null
      const to = isDateString(req.to) ? req.to : null
      const limit = clampInt(req.limit, 1, 500, 100)
      const list = this.records(table)
        .filter((r: MoodLog) => (companionId === null || r.companionId === companionId) && (from === null || r.date >= from) && (to === null || r.date <= to))
        .sort((a: MoodLog, b: MoodLog) => {
          if (a.date !== b.date) return a.date < b.date ? 1 : -1
          if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
        })
      return { moodLogs: list.slice(0, limit), total: list.length }
    } catch (error) {
      throw wrapFailure('companion/listMoodLogs-failed', error)
    }
  }

  async deleteMoodLog(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('companion/invalid-argument', 'id 必须是非空字符串')
    try {
      const table = await this.table(COMPANION_TABLES.moodLogs)
      return { deleted: await this.removeById(table, id) }
    } catch (error) {
      throw wrapFailure('companion/deleteMoodLog-failed', error)
    }
  }

  // ── Remote: diaries ──────────────────────────────────────────────────────────────────────────

  /**
   * Generate (or replace) one diary: `request = {companionId, date?, summaryMd?, sessionId?, auto?}`.
   * Without `summaryMd` the deterministic summary is built from that day's mood logs, buffered
   * conversation turns and that day's `companion:<id>` memories. Id is `diary-<k(companionId)>-<date>`.
   */
  async diaryGenerate(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const companionId = typeof req.companionId === 'string' ? req.companionId.trim() : ''
      if (companionId === '') throw remoteError('companion/invalid-argument', 'companionId 必须是非空字符串')
      return await this.generateDiary({
        companionId,
        date: isDateString(req.date) ? req.date : undefined,
        summaryMd: typeof req.summaryMd === 'string' ? req.summaryMd : undefined,
        sessionId: typeof req.sessionId === 'string' && req.sessionId.trim() !== '' ? req.sessionId.trim() : undefined,
        auto: req.auto === true,
      })
    } catch (error) {
      throw wrapFailure('companion/diaryGenerate-failed', error)
    }
  }

  private async generateDiary(request: { companionId: string; date?: string; summaryMd?: string; sessionId?: string; auto?: boolean }): Promise<{ diary: CompanionDiary; created: boolean }> {
    const companions = await this.table(COMPANION_TABLES.companions)
    const ckey = this.findKey(companions, request.companionId)
    if (ckey === null) throw remoteError('companion/not-found', `伙伴 ${request.companionId} 不存在`, { id: request.companionId })
    const companion = companions.get(ckey) as CompanionRecord
    const nowDate = this.nowDate()
    const nowIso = nowDate.toISOString()
    const date = isDateString(request.date) ? request.date : localDateString(nowDate)
    let summaryMd = typeof request.summaryMd === 'string' ? request.summaryMd.trim() : ''
    if (summaryMd !== '') summaryMd = truncateChars(summaryMd, 8000)
    else {
      const sessionId = typeof request.sessionId === 'string' && request.sessionId.trim() !== '' ? request.sessionId.trim() : companion.sessionId ?? ''
      summaryMd = await this.buildAutoDiarySummary(companion, date, sessionId, request.auto === true)
    }
    const table = await this.table(COMPANION_TABLES.diaries)
    const id = diaryIdFor(request.companionId, date)
    const existingKey = this.findKey(table, id)
    const existing = existingKey === null ? null : (table.get(existingKey) as CompanionDiary)
    const record = buildDiaryRecord({ companionId: request.companionId, date, summaryMd, sessionId: request.sessionId, nowIso, existing, auto: request.auto === true })
    await table.put(recordKey(id), record)
    if (existingKey !== null && existingKey !== recordKey(id)) await table.delete(existingKey)
    return { diary: record, created: existing === null }
  }

  private async buildAutoDiarySummary(companion: CompanionRecord, date: string, sessionId: string, auto: boolean): Promise<string> {
    const moodTable = await this.table(COMPANION_TABLES.moodLogs)
    const moods = this.records(moodTable)
      .filter((m: MoodLog) => m.companionId === companion.id && m.date === date)
      .sort((a: MoodLog, b: MoodLog) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
      .map((m: MoodLog) => ({ label: m.label, score: m.score, ...(m.note !== undefined ? { note: m.note } : {}) }))
    const turns: Array<{ role: string; text: string }> = []
    const seen = new Set<string>()
    for (const sid of [sessionId, companion.sessionId ?? '', ...(companion.sessionIds ?? [])]) {
      if (typeof sid !== 'string' || sid === '' || seen.has(sid)) continue
      seen.add(sid)
      for (const m of this.history.get(sid) ?? []) if (m.date === date) turns.push({ role: m.role, text: m.text })
    }
    let memories: Array<{ content: string }> = []
    const memory = this.memoryService()
    if (memory && typeof memory.list === 'function') {
      try {
        const res = await memory.list()
        const tag = companionTag(companion.id)
        memories = (Array.isArray(res?.memories) ? res.memories : [])
          .filter((m: any) => Array.isArray(m?.tags) && m.tags.includes(tag) && typeof m.createdAt === 'string' && localDateString(m.createdAt) === date)
          .slice(0, 12)
          .map((m: any) => ({ content: String(m.content ?? '') }))
      } catch {
        memories = []
      }
    }
    return buildDiarySummaryMd({ companionName: companion.name, date, moods, turns, memories, auto })
  }

  /** `request = {companionId?, from?, to?, limit?}` → `{diaries, total}` (newest date first). */
  async listDiaries(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const table = await this.table(COMPANION_TABLES.diaries)
      const companionId = typeof req.companionId === 'string' && req.companionId.trim() !== '' ? req.companionId.trim() : null
      const from = isDateString(req.from) ? req.from : null
      const to = isDateString(req.to) ? req.to : null
      const limit = clampInt(req.limit, 1, 500, 50)
      const list = this.records(table)
        .filter((r: CompanionDiary) => (companionId === null || r.companionId === companionId) && (from === null || r.date >= from) && (to === null || r.date <= to))
        .sort((a: CompanionDiary, b: CompanionDiary) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.id < b.id ? -1 : 1))
      return { diaries: list.slice(0, limit), total: list.length }
    } catch (error) {
      throw wrapFailure('companion/listDiaries-failed', error)
    }
  }

  async getDiary(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('companion/invalid-argument', 'id 必须是非空字符串')
    try {
      const table = await this.table(COMPANION_TABLES.diaries)
      const record = await this.readById(table, id)
      return { diary: record ? (record as CompanionDiary) : null }
    } catch (error) {
      throw wrapFailure('companion/getDiary-failed', error)
    }
  }

  async deleteDiary(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('companion/invalid-argument', 'id 必须是非空字符串')
    try {
      const table = await this.table(COMPANION_TABLES.diaries)
      return { deleted: await this.removeById(table, id) }
    } catch (error) {
      throw wrapFailure('companion/deleteDiary-failed', error)
    }
  }

  // ── Remote: proactive greetings (DSH schedule service) ───────────────────────────────────────

  /**
   * Create a proactive greeting: `request = {companionId, kind, text?, title?, time?, timeZone?, timing?,
   * enabled?, sessionId?}`. Registers a DSH schedule task (delivering `text` as the reminder prompt) and
   * stores the `CompanionProactive` record with its `scheduleId`.
   */
  async proactiveCreate(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const companionId = typeof req.companionId === 'string' ? req.companionId.trim() : ''
      if (companionId === '') throw remoteError('companion/invalid-argument', 'companionId 必须是非空字符串')
      const companions = await this.table(COMPANION_TABLES.companions)
      const ckey = this.findKey(companions, companionId)
      if (ckey === null) throw remoteError('companion/not-found', `伙伴 ${companionId} 不存在`, { id: companionId })
      const companion = companions.get(ckey) as CompanionRecord
      if (!isProactiveKind(req.kind)) throw remoteError('companion/invalid-argument', `kind 必须是 ${PROACTIVE_KINDS.join('|')}`)
      const kind = req.kind as ProactiveKind
      let text = typeof req.text === 'string' ? req.text.trim() : ''
      if (text === '') text = defaultProactiveText(kind, companion.name)
      if (text === '') throw remoteError('companion/invalid-argument', `${kind} 需要非空的 text`)
      text = truncateChars(text, 2000)
      let timing: Record<string, any>
      try {
        timing = buildProactiveTiming({ kind, time: req.time, timeZone: req.timeZone, timing: req.timing })
      } catch (error) {
        throw remoteError('companion/invalid-argument', errorMessage(error))
      }
      const title = typeof req.title === 'string' && req.title.trim() !== '' ? truncateChars(req.title.trim(), 120) : proactiveTitle(kind, companion.name)
      const sessionId = typeof req.sessionId === 'string' && req.sessionId.trim() !== '' ? req.sessionId.trim() : companion.sessionId ?? null
      const enabled = req.enabled !== false
      const scheduleId = await this.createScheduleTask({ title, prompt: text, timing, target: scheduleTargetFor(sessionId), paused: !enabled })
      const nowIso = this.nowIso()
      const id = typeof req.id === 'string' && req.id.trim() !== '' ? truncateChars(req.id.trim(), 128) : this.nextId('pro')
      const record: CompanionProactive = { id, companionId, scheduleId, kind, text, enabled, title, timing, sessionId, createdAt: nowIso, updatedAt: nowIso, deliveryCount: 0 }
      const table = await this.table(COMPANION_TABLES.proactive)
      const existingKey = this.findKey(table, id)
      await table.put(recordKey(id), record)
      if (existingKey !== null && existingKey !== recordKey(id)) await table.delete(existingKey)
      return { proactive: record, scheduled: true, scheduleId }
    } catch (error) {
      throw wrapFailure('companion/proactiveCreate-failed', error)
    }
  }

  /** `request = {companionId?}` → `{proactive, total}`. */
  async listProactive(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const table = await this.table(COMPANION_TABLES.proactive)
      const companionId = typeof req.companionId === 'string' && req.companionId.trim() !== '' ? req.companionId.trim() : null
      const list = this.records(table)
        .filter((r: CompanionProactive) => companionId === null || r.companionId === companionId)
        .sort((a: CompanionProactive, b: CompanionProactive) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1))
      return { proactive: list, total: list.length }
    } catch (error) {
      throw wrapFailure('companion/listProactive-failed', error)
    }
  }

  /**
   * Update one proactive greeting: `request = {id, patch?: {kind?, text?, title?, timing? | time? | timeZone?,
   * enabled?, sessionId?}}` (or the patch fields directly on `request`). Keeps the DSH schedule task in sync
   * (timing/text/title → `schedule.edit` update, `enabled` → pause/resume, missing task → recreate).
   */
  async updateProactive(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const id = typeof req.id === 'string' ? req.id.trim() : ''
      if (id === '') throw remoteError('companion/invalid-argument', 'id 必须是非空字符串')
      const table = await this.table(COMPANION_TABLES.proactive)
      const key = this.findKey(table, id)
      if (key === null) throw remoteError('companion/not-found', `主动问候 ${id} 不存在`, { id })
      const existing = table.get(key) as CompanionProactive
      const patch: any = req.patch && typeof req.patch === 'object' && !Array.isArray(req.patch) ? req.patch : req
      const companions = await this.table(COMPANION_TABLES.companions)
      const companion = (await this.readById(companions, existing.companionId)) as CompanionRecord | null
      const next: CompanionProactive = clone(existing)
      const schedulePatch: Record<string, any> = {}
      if (patch.kind !== undefined) {
        if (!isProactiveKind(patch.kind)) throw remoteError('companion/invalid-argument', `kind 必须是 ${PROACTIVE_KINDS.join('|')}`)
        next.kind = patch.kind
      }
      if (typeof patch.text === 'string' && patch.text.trim() !== '') {
        next.text = truncateChars(patch.text.trim(), 2000)
        schedulePatch.prompt = next.text
      }
      if (typeof patch.title === 'string' && patch.title.trim() !== '') {
        next.title = truncateChars(patch.title.trim(), 120)
        schedulePatch.title = next.title
      }
      if (patch.timing !== undefined || patch.time !== undefined || patch.timeZone !== undefined || patch.kind !== undefined) {
        try {
          next.timing = buildProactiveTiming({ kind: next.kind, time: patch.time, timeZone: patch.timeZone, timing: patch.timing })
        } catch (error) {
          throw remoteError('companion/invalid-argument', errorMessage(error))
        }
        schedulePatch.timing = next.timing
      }
      if (patch.enabled !== undefined) {
        next.enabled = patch.enabled === true
        schedulePatch.active = next.enabled
      }
      if (patch.sessionId !== undefined) next.sessionId = typeof patch.sessionId === 'string' && patch.sessionId.trim() !== '' ? patch.sessionId.trim() : null
      const schedule = this.scheduleService()
      let scheduleUpdated = false
      if (schedule !== null) {
        const wantsChange = Object.keys(schedulePatch).length > 0 || (next.scheduleId === '' && next.enabled)
        if (next.scheduleId !== '' && wantsChange && typeof schedule.edit === 'function') {
          let result: any
          try {
            result = await schedule.edit({ id: next.scheduleId, action: 'update', patch: schedulePatch })
          } catch (error) {
            throw this.scheduleFailure(error)
          }
          if (result && result.code === 'schedule_not_found') {
            if (next.enabled) {
              next.scheduleId = await this.createScheduleTask({ title: next.title ?? proactiveTitle(next.kind, companion?.name ?? '伙伴'), prompt: next.text, timing: next.timing ?? buildProactiveTiming({ kind: next.kind }), target: scheduleTargetFor(next.sessionId), paused: false })
            } else {
              next.scheduleId = ''
            }
            scheduleUpdated = true
          } else {
            scheduleUpdated = true
          }
        } else if (next.scheduleId === '' && next.enabled) {
          next.scheduleId = await this.createScheduleTask({ title: next.title ?? proactiveTitle(next.kind, companion?.name ?? '伙伴'), prompt: next.text, timing: next.timing ?? buildProactiveTiming({ kind: next.kind }), target: scheduleTargetFor(next.sessionId), paused: false })
          scheduleUpdated = true
        }
      }
      next.updatedAt = this.nowIso()
      await table.put(key, next)
      return { proactive: next, scheduleUpdated }
    } catch (error) {
      throw wrapFailure('companion/updateProactive-failed', error)
    }
  }

  async deleteProactive(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('companion/invalid-argument', 'id 必须是非空字符串')
    try {
      const table = await this.table(COMPANION_TABLES.proactive)
      const key = this.findKey(table, id)
      if (key === null) return { deleted: false, scheduleRemoved: false }
      const record = table.get(key) as CompanionProactive
      await table.delete(key)
      const scheduleRemoved = typeof record.scheduleId === 'string' && record.scheduleId !== '' ? await this.removeScheduleTask(record.scheduleId) : false
      return { deleted: true, scheduleRemoved }
    } catch (error) {
      throw wrapFailure('companion/deleteProactive-failed', error)
    }
  }

  private async createScheduleTask(input: { title: string; prompt: string; timing: Record<string, any>; target: Record<string, any>; paused?: boolean }): Promise<string> {
    const schedule = this.scheduleService()
    if (!schedule) throw remoteError('companion/schedule-unavailable', 'DSH schedule 服务不可用（ctx.get("schedule") 缺失）')
    let entry: any
    try {
      entry = await schedule.create({ title: input.title, prompt: input.prompt, timing: input.timing, target: input.target })
    } catch (error) {
      throw this.scheduleFailure(error)
    }
    const scheduleId = typeof entry?.record?.id === 'string' ? entry.record.id : typeof entry?.id === 'string' ? entry.id : ''
    if (scheduleId === '') throw remoteError('companion/schedule-failed', 'schedule.create 未返回任务 id')
    if (input.paused === true && typeof schedule.edit === 'function') {
      try {
        await schedule.edit({ id: scheduleId, action: 'update', patch: { active: false } })
      } catch (error) {
        throw this.scheduleFailure(error)
      }
    }
    return scheduleId
  }

  private scheduleFailure(error: unknown): RemoteError {
    if (isRemoteFailure(error)) return error
    const name = (error as any)?.name
    const code = (error as any)?.code
    const message = errorMessage(error)
    if (name === 'ScheduleInputError' || (typeof code === 'string' && code.startsWith('schedule/'))) {
      return remoteError('schedule/input-invalid', message, { code: typeof code === 'string' ? code : 'invalid_rule' })
    }
    return remoteError('companion/schedule-failed', message)
  }

  private async removeScheduleTask(scheduleId: string): Promise<boolean> {
    const schedule = this.scheduleService()
    if (!schedule || typeof schedule.edit !== 'function') return false
    try {
      const result = await schedule.edit({ id: scheduleId, action: 'delete' })
      return result?.deleted === true || result?.code === 'schedule_not_found'
    } catch {
      return false
    }
  }

  /** Record a schedule-delivered reminder (`source.kind === 'schedule'`) on the proactive item it belongs to. */
  private async recordScheduleDelivery(sessionId: string, text: string): Promise<void> {
    const scheduleId = parseScheduleIdFromReminder(text)
    if (scheduleId === null) return
    const table = await this.table(COMPANION_TABLES.proactive)
    let key: string | null = null
    for (const [k, value] of table.entries()) if ((value as CompanionProactive)?.scheduleId === scheduleId) { key = k; break }
    if (key === null) return
    const record = table.get(key) as CompanionProactive
    const nowIso = this.nowIso()
    const next: CompanionProactive = { ...record, lastDeliveredAt: nowIso, deliveryCount: (record.deliveryCount ?? 0) + 1, updatedAt: nowIso, lastSessionId: sessionId }
    await table.put(key, next)
  }

  // ── Remote: memory (kernel-memory `memory_write` path, tags companion:<id>) ──────────────────

  private async searchMemories(companionId: string, query: string, topK: number, allCompanions = false): Promise<any[]> {
    const memory = this.memoryService()
    if (!memory || typeof memory.search !== 'function') return []
    try {
      const options: any = { topK }
      if (!allCompanions) options.tags = [companionTag(companionId)]
      const res = await memory.search(query, options)
      return (Array.isArray(res?.results) ? res.results : []).slice(0, topK)
    } catch {
      return []
    }
  }

  private async writeCompanionMemory(companionId: string, content: string, extraTags?: unknown): Promise<{ memory: any; created: boolean; tags: string[] }> {
    const memory = this.memoryService()
    if (!memory) throw remoteError('companion/memory-unavailable', 'memory 服务不可用（kernel-memory 未挂载）')
    const tags = memoryTagsForCompanion(companionId, extraTags)
    try {
      const saved = await memory.save({ content, tags })
      const memoryView = saved?.memory ?? null
      return { memory: memoryView, created: saved?.created === true, tags: Array.isArray(memoryView?.tags) ? memoryView.tags : tags }
    } catch (error) {
      throw wrapFailure('companion/memory-write-failed', error)
    }
  }

  /** Save one memory for a companion (`request = {companionId, content, tags?}`), tagged `companion:<id>`. */
  async remember(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const companionId = typeof req.companionId === 'string' ? req.companionId.trim() : ''
      if (companionId === '') throw remoteError('companion/invalid-argument', 'companionId 必须是非空字符串')
      const companions = await this.table(COMPANION_TABLES.companions)
      if (this.findKey(companions, companionId) === null) throw remoteError('companion/not-found', `伙伴 ${companionId} 不存在`, { id: companionId })
      const content = typeof req.content === 'string' ? req.content.trim() : ''
      if (content === '') throw remoteError('companion/invalid-argument', 'content 必须是非空字符串')
      const saved = await this.writeCompanionMemory(companionId, truncateChars(content, 1000), req.tags)
      return { memory: saved.memory, created: saved.created, tags: saved.tags }
    } catch (error) {
      throw wrapFailure('companion/remember-failed', error)
    }
  }

  /** Vector + tag retrieval restricted to one companion: `request = {companionId, query, topK?, allCompanions?}`. */
  async recall(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const companionId = typeof req.companionId === 'string' ? req.companionId.trim() : ''
      if (companionId === '') throw remoteError('companion/invalid-argument', 'companionId 必须是非空字符串')
      const query = typeof req.query === 'string' ? req.query.trim() : ''
      if (query === '') throw remoteError('companion/invalid-argument', 'query 必须是非空字符串')
      const topK = clampInt(req.topK, 1, 50, 5)
      const results = await this.searchMemories(companionId, query, topK, req.allCompanions === true)
      return { query, results, total: results.length }
    } catch (error) {
      throw wrapFailure('companion/recall-failed', error)
    }
  }

  /**
   * Extract key points and write them to memory: `request = {companionId, text?, sessionId?, date?}`.
   * Uses `text` when given, otherwise the un-extracted human messages buffered for the session (companion's
   * bound session by default). Returns `{candidates, written, skipped}`.
   */
  async extractMemory(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const companionId = typeof req.companionId === 'string' ? req.companionId.trim() : ''
      if (companionId === '') throw remoteError('companion/invalid-argument', 'companionId 必须是非空字符串')
      const companions = await this.table(COMPANION_TABLES.companions)
      const ckey = this.findKey(companions, companionId)
      if (ckey === null) throw remoteError('companion/not-found', `伙伴 ${companionId} 不存在`, { id: companionId })
      const companion = companions.get(ckey) as CompanionRecord
      let text = typeof req.text === 'string' ? req.text : ''
      if (text.trim() === '') {
        const sessionId = typeof req.sessionId === 'string' && req.sessionId.trim() !== '' ? req.sessionId.trim() : companion.sessionId ?? null
        if (sessionId !== null) text = this.pendingUserText(sessionId)
      }
      return await this.extractAndWriteMemories(companion.id, text)
    } catch (error) {
      throw wrapFailure('companion/extractMemory-failed', error)
    }
  }

  private pendingUserText(sessionId: string): string {
    const list = this.history.get(sessionId) ?? []
    return list
      .filter(m => m.role === 'user' && m.extracted !== true)
      .map(m => m.text)
      .join('\n')
  }

  private async extractAndWriteMemories(companionId: string, text: string): Promise<{ candidates: string[]; written: Array<{ id: string; content: string }>; skipped: string[] }> {
    const candidates = extractMemoryCandidates(text)
    const written: Array<{ id: string; content: string }> = []
    const skipped: string[] = []
    if (candidates.length === 0) return { candidates, written, skipped }
    const memory = this.memoryService()
    if (!memory) throw remoteError('companion/memory-unavailable', 'memory 服务不可用（kernel-memory 未挂载）')
    const tag = companionTag(companionId)
    for (const candidate of candidates) {
      let duplicate = false
      if (typeof memory.search === 'function') {
        try {
          const res = await memory.search(candidate, { topK: 5, tags: [tag] })
          const norm = normalizeForDedupe(candidate)
          duplicate = (Array.isArray(res?.results) ? res.results : []).some((r: any) => normalizeForDedupe(r?.content) === norm)
        } catch {
          duplicate = false
        }
      }
      if (duplicate) {
        skipped.push(candidate)
        continue
      }
      try {
        const saved = await memory.save({ content: candidate, tags: [tag] })
        written.push({ id: typeof saved?.memory?.id === 'string' ? saved.memory.id : '', content: candidate })
      } catch {
        skipped.push(candidate)
      }
    }
    return { candidates, written, skipped }
  }

  // ── Remote: settings / health / injection preview ────────────────────────────────────────────

  async getSettings() {
    try {
      const g = await this.readGlobal()
      return { settings: g.settings }
    } catch (error) {
      throw wrapFailure('companion/getSettings-failed', error)
    }
  }

  /** Patch health/automation settings: `{healthHintsEnabled?, dailyAffinityCap?, lateNightStartHour?, longSessionTurns?, diaryAutoEnabled?, memoryAutoEnabled?}`. */
  async updateSettings(patch: any) {
    try {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw remoteError('companion/invalid-argument', 'patch 必须是对象')
      const g = await this.readGlobal()
      const settings = normalizeSettings(patch, g.settings)
      await this.writeGlobal({ ...g, settings })
      return { settings }
    } catch (error) {
      throw wrapFailure('companion/updateSettings-failed', error)
    }
  }

  /** Today's relationship / healthy-use state for one companion: `request = {companionId}`. */
  async healthStatus(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const companionId = typeof req.companionId === 'string' ? req.companionId.trim() : ''
      if (companionId === '') throw remoteError('companion/invalid-argument', 'companionId 必须是非空字符串')
      const companions = await this.table(COMPANION_TABLES.companions)
      const key = this.findKey(companions, companionId)
      if (key === null) throw remoteError('companion/not-found', `伙伴 ${companionId} 不存在`, { id: companionId })
      const companion = companions.get(key) as CompanionRecord
      const g = await this.readGlobal()
      return this.healthView(companion, g, this.nowDate())
    } catch (error) {
      throw wrapFailure('companion/healthStatus-failed', error)
    }
  }

  private healthView(companion: CompanionRecord, g: CompanionGlobal, now: Date): Record<string, any> {
    const today = localDateString(now)
    const daily = rollDaily(g.daily, today)
    const settings = g.settings
    const capped = settings.dailyAffinityCap > 0 && daily.gained >= settings.dailyAffinityCap
    const lateNight = isLateNight(now, settings.lateNightStartHour)
    const longSession = settings.longSessionTurns > 0 && daily.interactions >= settings.longSessionTurns
    const healthHint = buildHealthHint({
      enabled: settings.healthHintsEnabled,
      interactionsToday: daily.interactions,
      gained: daily.gained,
      cap: settings.dailyAffinityCap,
      longSessionTurns: settings.longSessionTurns,
      lateNight,
      capped,
    })
    const level = levelForAffinity(companion.affinity)
    return {
      companionId: companion.id,
      name: companion.name,
      affinity: clampAffinity(companion.affinity),
      level: level.level,
      levelLabel: level.label,
      nextThreshold: level.nextThreshold,
      progress: level.progress,
      emotion: companion.emotion,
      dailyDate: today,
      dailyGained: daily.gained,
      dailyCap: settings.dailyAffinityCap,
      capped,
      interactionsToday: daily.interactions,
      lateNight,
      longSession,
      healthHint,
    }
  }

  /** Preview the exact pre-step snapshot for a companion: `request = {companionId, query?}` → `{injection, healthHint}`. */
  async previewInjection(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      const companionId = typeof req.companionId === 'string' ? req.companionId.trim() : ''
      if (companionId === '') throw remoteError('companion/invalid-argument', 'companionId 必须是非空字符串')
      const companions = await this.table(COMPANION_TABLES.companions)
      const key = this.findKey(companions, companionId)
      if (key === null) throw remoteError('companion/not-found', `伙伴 ${companionId} 不存在`, { id: companionId })
      const companion = companions.get(key) as CompanionRecord
      const composed = await this.composeInjectionFor(companion, typeof req.query === 'string' ? req.query.trim() : '', this.nowDate())
      return { injection: composed.injection, healthHint: composed.healthHint }
    } catch (error) {
      throw wrapFailure('companion/previewInjection-failed', error)
    }
  }

  // ── Remote: TTS (host.call('tts.speak') over the stdio host pipe) ────────────────────────────

  /**
   * Speak text through Rust `host_tts_speak` (Windows SAPI): `request = {companionId?, text, rate?, volume?,
   * voice?}`. Uses the companion's voice settings when `companionId` is given; `engine: 'none'` is a no-op.
   * Returns `{spoken, engine, reason?, params, companionId}` — `params` is the exact assembled payload.
   */
  async ttsSpeak(request: any) {
    try {
      const req = request && typeof request === 'object' ? request : {}
      let voice: CompanionVoice | null = null
      let companionId: string | null = null
      if (typeof req.companionId === 'string' && req.companionId.trim() !== '') {
        const table = await this.table(COMPANION_TABLES.companions)
        const key = this.findKey(table, req.companionId.trim())
        if (key === null) throw remoteError('companion/not-found', `伙伴 ${req.companionId} 不存在`, { id: req.companionId })
        const companion = table.get(key) as CompanionRecord
        voice = normalizeVoice(companion.voice)
        companionId = companion.id
      }
      if (voice !== null && voice.engine === 'none') return { spoken: false, engine: 'none', reason: 'voice-disabled', params: null, companionId }
      if (voice !== null && voice.engine === 'sherpa') return { spoken: false, engine: 'sherpa', reason: 'engine-unsupported', params: null, companionId }
      let params: TtsParams
      try {
        params = buildTtsParams({
          text: req.text,
          rate: req.rate !== undefined && req.rate !== null ? req.rate : voice?.rate,
          volume: req.volume !== undefined && req.volume !== null ? req.volume : voice?.volume,
          voice: typeof req.voice === 'string' && req.voice.trim() !== '' ? req.voice : voice?.voiceId,
        })
      } catch (error) {
        throw remoteError('companion/invalid-argument', errorMessage(error))
      }
      await this.hostCall('tts.speak', params, this.ttsTimeoutMs)
      return { spoken: true, engine: 'sapi', params, companionId }
    } catch (error) {
      throw wrapFailure('companion/tts-failed', error)
    }
  }

  private async hostCall(fn: string, params: Record<string, unknown>, timeoutMs?: number): Promise<any> {
    const pipe = this.hostPipe()
    if (!pipe) throw remoteError('host/unavailable', '宿主管道不可用（mychatHost 服务缺失）')
    if (pipe.closed === true) throw remoteError('host/closed', '宿主管道已关闭')
    try {
      return await pipe.request('host.call', { fn, params }, { timeoutMs: timeoutMs ?? DEFAULT_HOST_TIMEOUT_MS })
    } catch (error) {
      if (isRemoteFailure(error)) throw error
      const code = typeof (error as any)?.code === 'string' && (error as any).code.length > 0 ? (error as any).code : 'host/failed'
      throw remoteError(code, errorMessage(error) || `host.call ${fn} failed`)
    }
  }

  // ── agent tools (companion_*) ────────────────────────────────────────────────────────────────

  private registerTools(ctx: any): void {
    ctx.tools.register(
      defineTool({
        name: 'companion_status',
        host: 'independent',
        description: "Show the current state of a my-chat AI companion: relationship level and affinity, current emotion and today's healthy-use status.",
        parameters: {
          companionId: { type: 'string', description: 'Companion id. Omit to use the active companion.' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              companionId: { type: 'string', required: true },
              name: { type: 'string', required: true },
              affinity: { type: 'number', required: true },
              level: { type: 'integer', required: true },
              levelLabel: { type: 'string', required: true },
              emotionLabel: { type: 'string', required: true },
              emotionValence: { type: 'number', required: true },
              emotionArousal: { type: 'number', required: true },
              dailyGained: { type: 'number', required: true },
              dailyCap: { type: 'number', required: true },
              capped: { type: 'boolean', required: true },
              interactionsToday: { type: 'integer', required: true },
              healthHint: { type: 'string', required: true },
            },
          },
          render: (_args: any, value: any) => [
            {
              type: 'text',
              text: `伙伴「${value.name}」（${value.companionId}）：亲密度 ${value.affinity}/100，Lv.${value.level}「${value.levelLabel}」；当前情绪：${value.emotionLabel}；今日亲密度 +${value.dailyGained}/${value.dailyCap}${value.capped ? '（已达上限）' : ''}。`,
            },
          ],
        },
        execute: async (args: any) => {
          const companion = await this.resolveToolCompanion(args?.companionId)
          const g = await this.readGlobal()
          const view = this.healthView(companion, g, this.nowDate())
          return {
            companionId: companion.id,
            name: companion.name,
            affinity: view.affinity,
            level: view.level,
            levelLabel: view.levelLabel,
            emotionLabel: companion.emotion.label,
            emotionValence: companion.emotion.valence,
            emotionArousal: companion.emotion.arousal,
            dailyGained: view.dailyGained,
            dailyCap: view.dailyCap,
            capped: view.capped === true,
            interactionsToday: view.interactionsToday,
            healthHint: typeof view.healthHint === 'string' ? view.healthHint : '',
          }
        },
        presentCall: (args: any) => ({ card: 'generic', title: 'Companion status', kind: 'read', rawInput: args?.companionId ?? '' }),
      }),
    )

    ctx.tools.register(
      defineTool({
        name: 'companion_mood',
        host: 'independent',
        description: "Log the user's mood with a my-chat AI companion (score -2..2) and get the companion's short reply.",
        parameters: {
          companionId: { type: 'string', required: true, description: 'Companion id.' },
          label: { type: 'string', required: true, description: 'Mood label, e.g. 开心 / 平静 / 有点低落.' },
          score: { type: 'integer', description: 'Mood score from -2 (very low) to 2 (very happy); derived from the label when omitted.' },
          note: { type: 'string', description: 'Optional short note.' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              moodLogId: { type: 'string', required: true },
              date: { type: 'string', required: true },
              label: { type: 'string', required: true },
              score: { type: 'integer', required: true },
              reply: { type: 'string', required: true },
            },
          },
          render: (_args: any, value: any) => [{ type: 'text', text: `已记录心情「${value.label}」（${value.score > 0 ? '+' : ''}${value.score}）。伙伴回应：${value.reply}` }],
        },
        execute: async (args: any) => {
          const recorded = await this.recordMood({ companionId: args?.companionId, label: args?.label, score: args?.score, note: args?.note })
          return { moodLogId: recorded.moodLog.id, date: recorded.moodLog.date, label: recorded.moodLog.label, score: recorded.moodLog.score, reply: recorded.reply }
        },
        presentCall: (args: any) => ({ card: 'generic', title: 'Log companion mood', kind: 'other', rawInput: args?.label }),
      }),
    )

    ctx.tools.register(
      defineTool({
        name: 'companion_remember',
        host: 'independent',
        description: "Save one durable fact about the user to a companion's long-term memory (tagged companion:<id>) so the companion recalls it later.",
        parameters: {
          companionId: { type: 'string', required: true, description: 'Companion id.' },
          content: { type: 'string', required: true, description: 'The memory text (one self-contained fact).' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional extra tags.' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              memoryId: { type: 'string', required: true },
              content: { type: 'string', required: true },
              tags: { type: 'array', required: true, items: { type: 'string' } },
            },
          },
          render: (_args: any, value: any) => [{ type: 'text', text: `Saved companion memory ${value.memoryId}: ${value.content}` }],
        },
        execute: async (args: any) => {
          const companionId = typeof args?.companionId === 'string' ? args.companionId.trim() : ''
          if (companionId === '') throw new Error('companion_remember: companionId 必须是非空字符串')
          const companions = await this.table(COMPANION_TABLES.companions)
          if (this.findKey(companions, companionId) === null) throw new Error(`companion_remember: 伙伴 ${companionId} 不存在`)
          const content = typeof args?.content === 'string' ? args.content.trim() : ''
          if (content === '') throw new Error('companion_remember: content 必须是非空字符串')
          const saved = await this.writeCompanionMemory(companionId, truncateChars(content, 1000), args?.tags)
          return { memoryId: typeof saved.memory?.id === 'string' ? saved.memory.id : '', content: typeof saved.memory?.content === 'string' ? saved.memory.content : content, tags: saved.tags }
        },
        presentCall: (args: any) => ({ card: 'generic', title: 'Remember for companion', kind: 'other', rawInput: args?.content }),
      }),
    )

    ctx.tools.register(
      defineTool({
        name: 'companion_say',
        host: 'independent',
        description: "Speak a short line aloud with the companion's voice (Windows SAPI via the host TTS bridge).",
        parameters: {
          companionId: { type: 'string', required: true, description: 'Companion id (uses its voice settings).' },
          text: { type: 'string', required: true, description: 'What to say.' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              spoken: { type: 'boolean', required: true },
              engine: { type: 'string', required: true },
              reason: { type: 'string', required: true },
            },
          },
          render: (_args: any, value: any) => [{ type: 'text', text: value.spoken ? `Spoken with ${value.engine}.` : `Not spoken (${value.reason || value.engine}).` }],
        },
        execute: async (args: any) => {
          const result = await this.ttsSpeak({ companionId: args?.companionId, text: args?.text })
          return { spoken: result.spoken === true, engine: typeof result.engine === 'string' ? result.engine : 'sapi', reason: typeof result.reason === 'string' ? result.reason : '' }
        },
        presentCall: (args: any) => ({ card: 'generic', title: 'Companion speaks', kind: 'other', rawInput: args?.text }),
      }),
    )

    ctx.tools.register(
      defineTool({
        name: 'companion_diaries',
        host: 'independent',
        description: "List a companion's recent diaries (what you talked about on each day).",
        parameters: {
          companionId: { type: 'string', required: true, description: 'Companion id.' },
          limit: { type: 'integer', description: 'Maximum number of diaries (default 5, max 50).' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              count: { type: 'integer', required: true },
              diaries: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string', required: true },
                    date: { type: 'string', required: true },
                    summaryMd: { type: 'string', required: true },
                  },
                },
              },
            },
          },
          render: (_args: any, value: any) => [{ type: 'text', text: value.count === 0 ? 'No diaries yet.' : value.diaries.map((d: any) => `[${d.date}] ${d.id}`).join('\n') }],
        },
        execute: async (args: any) => {
          const companionId = typeof args?.companionId === 'string' ? args.companionId.trim() : ''
          if (companionId === '') throw new Error('companion_diaries: companionId 必须是非空字符串')
          const table = await this.table(COMPANION_TABLES.diaries)
          const limit = clampInt(args?.limit, 1, 50, 5)
          const list = this.records(table)
            .filter((d: CompanionDiary) => d.companionId === companionId)
            .sort((a: CompanionDiary, b: CompanionDiary) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.id < b.id ? -1 : 1))
            .slice(0, limit)
            .map((d: CompanionDiary) => ({ id: d.id, date: d.date, summaryMd: truncateChars(String(d.summaryMd ?? ''), 1500) }))
          return { count: list.length, diaries: list }
        },
        presentCall: (args: any) => ({ card: 'generic', title: 'Companion diaries', kind: 'read', rawInput: args?.companionId }),
      }),
    )
  }

  private resolveToolCompanion(companionId: unknown): Promise<CompanionRecord> {
    return (async () => {
      const table = await this.table(COMPANION_TABLES.companions)
      const all = this.records(table) as CompanionRecord[]
      const id = typeof companionId === 'string' ? companionId.trim() : ''
      if (id !== '') {
        const hit = all.find(c => c.id === id)
        if (!hit) throw new Error(`companion_status: 伙伴 ${id} 不存在`)
        return hit
      }
      const g = await this.readGlobal()
      const active = g.activeCompanionId !== null ? all.find(c => c.id === g.activeCompanionId) : undefined
      if (active) return active
      if (all.length === 1) return all[0]!
      throw new Error('companion_status: 没有可用的伙伴（请先创建伙伴或传入 companionId）')
    })()
  }

  // ── agent/pre-step injection (FR-AGENT-3, ≤8KB) ──────────────────────────────────────────────

  /**
   * Waterfall listener: for `mychat-companion` sessions appends ONE companion snapshot when the step claims
   * user input (human prompt or schedule reminder). Never blocks a turn and never throws.
   */
  async onPreStep(payload: any, next: () => Promise<any>): Promise<any> {
    const decision = await next()
    try {
      if (!this.injectConfig.enabled) return decision
      if (!decision || decision.kind === 'reject') return decision
      if (payload?.signal?.aborted) return decision
      if (payload?.step !== undefined && payload.step !== 1) return decision
      const session = payload?.agent?.session
      if (session?.header?.agentPreset !== AGENT_PRESET) return decision
      if (!hasClaimedUserMessage(decision.messages)) return decision
      const sessionId = typeof session?.id === 'string' ? session.id : ''
      const companion = await this.resolveCompanionForSession(sessionId)
      if (!companion) return decision
      const query = humanUserText(decision.messages)
      const composed = await this.composeInjectionFor(companion, query, this.nowDate())
      if (!composed.injection) return decision
      const message = createUserMessage({
        content: [{ type: 'text', text: composed.injection.text }],
        source: buildCompanionInjectedSource(composed.injection.receipt, composed.injection.text) as any,
      })
      return { ...decision, messages: [...decision.messages, message] }
    } catch (error) {
      const ctx: any = this.ctx
      ctx?.logger?.warn?.(`kernel-companion: pre-step injection skipped: ${errorMessage(error)}`)
      return decision
    }
  }

  private async composeInjectionFor(companion: CompanionRecord, query: string, now: Date): Promise<{ injection: CompanionInjection | null; healthHint: string | null; memories: any[] }> {
    const memories = query !== '' ? await this.searchMemories(companion.id, query, this.injectConfig.memoryTopK) : []
    const g = await this.readGlobal()
    const today = localDateString(now)
    const daily = rollDaily(g.daily, today)
    const settings = g.settings
    const capped = settings.dailyAffinityCap > 0 && daily.gained >= settings.dailyAffinityCap
    const healthHint = buildHealthHint({
      enabled: settings.healthHintsEnabled,
      interactionsToday: daily.interactions,
      gained: daily.gained,
      cap: settings.dailyAffinityCap,
      longSessionTurns: settings.longSessionTurns,
      lateNight: isLateNight(now, settings.lateNightStartHour),
      capped,
    })
    const injection = buildCompanionInjection({
      companion,
      memories: memories.map(m => ({ id: typeof m?.id === 'string' ? m.id : undefined, content: String(m?.content ?? '') })),
      healthHint,
      now,
      maxBytes: this.injectConfig.maxBytes,
    })
    return { injection, healthHint, memories }
  }

  /** Resolve the companion owning a DSH session: bound sessionIds → active companion → sole companion (lazy bind). */
  private async resolveCompanionForSession(sessionId: string): Promise<CompanionRecord | null> {
    const table = await this.table(COMPANION_TABLES.companions)
    const all = this.records(table) as CompanionRecord[]
    if (sessionId !== '') {
      const bound = all.find(c => c.sessionId === sessionId || (Array.isArray(c.sessionIds) && c.sessionIds.includes(sessionId)))
      if (bound) return bound
    }
    const g = await this.readGlobal()
    let candidate: CompanionRecord | null = null
    if (g.activeCompanionId !== null) candidate = all.find(c => c.id === g.activeCompanionId) ?? null
    if (candidate === null && all.length === 1) candidate = all[0]!
    if (candidate === null) return null
    if (sessionId !== '') {
      const record = clone(candidate)
      if (!record.sessionId) bindSession(record, sessionId)
      else addSessionBinding(record, sessionId)
      record.updatedAt = this.nowIso()
      await table.put(recordKey(record.id), record)
      return record
    }
    return candidate
  }

  // ── session/event: auto memory extraction, auto diary, affinity per turn, schedule delivery receipts ──

  private pushHistory(sessionId: string, entry: SessionMessage): void {
    const list = this.history.get(sessionId) ?? []
    list.push(entry)
    if (list.length > MAX_HISTORY_PER_SESSION) list.splice(0, list.length - MAX_HISTORY_PER_SESSION)
    this.history.set(sessionId, list)
  }

  private enqueue(fn: () => Promise<unknown>): void {
    const task: Promise<void> = Promise.resolve()
      .then(fn)
      .then(
        () => undefined,
        error => {
          const ctx: any = this.ctx
          ctx?.logger?.warn?.(`kernel-companion: background task failed: ${errorMessage(error)}`)
        },
      )
    this.pending.add(task)
    const release = () => {
      this.pending.delete(task)
    }
    task.then(release, release)
  }

  /** Wait for queued background work (turn-end extraction, diary, delivery receipts). Test helper. */
  async flushPending(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending])
  }

  private onSessionEvent(session: any, event: any): void {
    try {
      if (!session || typeof session.id !== 'string' || !event || typeof event.type !== 'string') return
      const sessionId: string = session.id
      const type: string = event.type
      if (type === 'user/message') {
        const source = event.data?.source
        const text = messageText(event.data)
        if (source?.kind === 'schedule') {
          // DSH schedule delivery (proactive greeting / reminder): record the receipt on the matching proactive item.
          this.enqueue(() => this.recordScheduleDelivery(sessionId, text))
          return
        }
        if (session.header?.agentPreset !== AGENT_PRESET) return
        if (source?.kind !== undefined && source.kind !== 'user') return
        const trimmed = text.trim()
        if (trimmed === '') return
        this.pushHistory(sessionId, { role: 'user', text: trimmed, date: localDateString(this.nowDate()), at: this.nowIso(), extracted: false })
        return
      }
      if (session.header?.agentPreset !== AGENT_PRESET) return
      if (type === 'assistant/message') {
        const text = messageText(event.data?.message).trim()
        if (text === '') return
        this.pushHistory(sessionId, { role: 'assistant', text, date: localDateString(this.nowDate()), at: this.nowIso(), extracted: true })
        return
      }
      if (type === 'turn/end') {
        const turn = typeof event.data?.turn === 'number' ? event.data.turn : undefined
        this.enqueue(() => this.onCompanionTurnEnd(sessionId, turn))
      }
    } catch (error) {
      const ctx: any = this.ctx
      ctx?.logger?.warn?.(`kernel-companion: session event handling failed: ${errorMessage(error)}`)
    }
  }

  private async onCompanionTurnEnd(sessionId: string, _turn?: number): Promise<void> {
    const companion = await this.resolveCompanionForSession(sessionId)
    if (!companion) return
    const nowDate = this.nowDate()
    const nowIso = nowDate.toISOString()
    const today = localDateString(nowDate)
    const g = await this.readGlobal()
    const settings = g.settings
    let current = companion
    let nextDaily: DailyAffinityState
    if (this.autoTurnAffinity) {
      // +AUTO_TURN_AFFINITY_GAIN under the daily soft cap; interactions += 1 (also drives the long-session hint).
      const gain = applyAffinityGain(current, g.daily, AUTO_TURN_AFFINITY_GAIN, settings, nowIso, nowDate)
      current = gain.companion
      nextDaily = gain.daily
    } else {
      nextDaily = bumpInteractions(g.daily, today, 1)
    }
    await (await this.table(COMPANION_TABLES.companions)).put(recordKey(current.id), current)
    await this.writeGlobal({ ...g, daily: nextDaily })
    const history = this.history.get(sessionId) ?? []
    // Auto memory extraction: this turn's human messages → mychat_memory tagged companion:<id>.
    if (current.memoryAutoExtract && settings.memoryAutoEnabled && this.autoMemoryExtract) {
      const pending = history.filter(m => m.role === 'user' && m.extracted !== true)
      for (const m of pending) m.extracted = true
      const text = pending.map(m => m.text).join('\n')
      if (text.trim() !== '') {
        try {
          await this.extractAndWriteMemories(current.id, text)
        } catch (error) {
          const ctx: any = this.ctx
          ctx?.logger?.warn?.(`kernel-companion: auto memory extraction skipped: ${errorMessage(error)}`)
        }
      }
    }
    // Auto diary: upsert today's diary from moods + today's turns + today's memories.
    if (current.diaryEnabled && settings.diaryAutoEnabled && this.autoDiary) {
      try {
        await this.generateDiary({ companionId: current.id, date: today, sessionId, auto: true })
      } catch (error) {
        const ctx: any = this.ctx
        ctx?.logger?.warn?.(`kernel-companion: auto diary skipped: ${errorMessage(error)}`)
      }
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'list', invocation: { kind: 'direct' } },
      { method: 'get', invocation: { kind: 'direct' } },
      { method: 'create', invocation: { kind: 'direct' } },
      { method: 'update', invocation: { kind: 'direct' } },
      { method: 'delete', invocation: { kind: 'direct' } },
      { method: 'setEmotion', invocation: { kind: 'direct' } },
      { method: 'addAffinity', invocation: { kind: 'direct' } },
      { method: 'chatConfig', invocation: { kind: 'direct' } },
      { method: 'moodLog', invocation: { kind: 'direct' } },
      { method: 'listMoodLogs', invocation: { kind: 'direct' } },
      { method: 'deleteMoodLog', invocation: { kind: 'direct' } },
      { method: 'diaryGenerate', invocation: { kind: 'direct' } },
      { method: 'listDiaries', invocation: { kind: 'direct' } },
      { method: 'getDiary', invocation: { kind: 'direct' } },
      { method: 'deleteDiary', invocation: { kind: 'direct' } },
      { method: 'proactiveCreate', invocation: { kind: 'direct' } },
      { method: 'listProactive', invocation: { kind: 'direct' } },
      { method: 'updateProactive', invocation: { kind: 'direct' } },
      { method: 'deleteProactive', invocation: { kind: 'direct' } },
      { method: 'ttsSpeak', invocation: { kind: 'direct' } },
      { method: 'remember', invocation: { kind: 'direct' } },
      { method: 'recall', invocation: { kind: 'direct' } },
      { method: 'extractMemory', invocation: { kind: 'direct' } },
      { method: 'getSettings', invocation: { kind: 'direct' } },
      { method: 'updateSettings', invocation: { kind: 'direct' } },
      { method: 'healthStatus', invocation: { kind: 'direct' } },
      { method: 'previewInjection', invocation: { kind: 'direct' } },
    ])
  }
}

export default CompanionKernel

// Pure core surface re-exported for unit tests and diagnostics (not part of the Remote contract).
export * from './core'
