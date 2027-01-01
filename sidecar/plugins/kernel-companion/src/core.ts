/**
 * @mychat/kernel-companion — pure core (no DSH/IO imports; unit-testable on its own).
 *
 * Everything here is deterministic and side-effect free so the companion service (`src/index.ts`) stays a
 * thin adapter over DSH storage / tools / pre-step event / host pipe:
 *   - Companion record normalisation (00-FREEZE §5.2 #28; design 03 §4.8 entities, fields only added);
 *   - emotion presets + response to the user's mood log; affinity levels (`levelForAffinity`) and the
 *     daily soft cap (`applyAffinityGain`), healthy-use hints (`buildHealthHint`) — companion is a
 *     long-term companion, not an engagement trap;
 *   - mood-log normalisation + companion reply templates; diary markdown synthesis;
 *   - proactive greeting timing mapping onto the DSH `schedule` timing vocabulary (`buildProactiveTiming`),
 *     the schedule-task target for a companion session, and parsing the schedule-delivered reminder
 *     framing back to its `scheduleId` (delivery receipts);
 *   - automatic memory extraction heuristics (candidates → `mychat_memory` via kernel-memory's
 *     `memory_write`/save path, tagged `companion:<id>`);
 *   - SAPI TTS parameter assembly for `host.call('tts.speak')` (Rust `host_tts_speak`: text/rate/volume/voice);
 *   - the ≤8KB `agent/pre-step` snapshot (persona + emotion + affinity + health hint + retrieved memories)
 *     and its FR-AGENT-3 receipt (`source.injections`), mirroring kernel-rp / kernel-sim conventions.
 */
export type ProactiveKind = 'morning' | 'night' | 'remind' | 'anniversary' | 'custom'

export const PACKAGE = '@mychat/kernel-companion'
export const COMPANION_NS = 'companion'
/** The DSH agent preset whose sessions receive the companion injection (00-FREEZE §6.1). */
export const AGENT_PRESET = 'mychat-companion'
/** `UserMessage.source.kind` of the injected companion snapshot (never treated as human input). */
export const COMPANION_INJECTION_SOURCE_KIND = 'mychat-companion'
/** Memories written by/for a companion carry this tag prefix (task W6-F: `companion:<id>`). */
export const COMPANION_TAG_PREFIX = 'companion:'
/** Cordis event emitted after a mood log is stored (workflow event trigger, FC-07). */
export const MOOD_LOGGED_EVENT = 'companion.mood_logged'
export const INJECTION_MAX_BYTES = 8192
export const MAX_AFFINITY = 100
export const DEFAULT_DAILY_AFFINITY_CAP = 30
/** Affinity granted automatically per completed companion turn (subject to the daily soft cap). */
export const AUTO_TURN_AFFINITY_GAIN = 1
export const TTS_MAX_CHARS = 5000
export const MAX_NAME_LENGTH = 60
export const MAX_PERSONA_CHARS = 4000
export const MAX_SESSION_BINDINGS = 50

export type CompanionVoiceEngine = 'sapi' | 'sherpa' | 'none'

export interface CompanionVoice {
  engine: CompanionVoiceEngine
  voiceId?: string
  rate: number
  pitch: number
  volume: number
}

export interface CompanionEmotion {
  /** -1..1 */
  valence: number
  /** 0..1 */
  arousal: number
  label: string
  updatedAt: string
}

export interface CompanionMilestone {
  level: number
  label: string
  at: string
}

/** `mychat_companion.companions` record (design 03 §4.8 `Companion`; fields only added). */
export interface CompanionRecord {
  id: string
  name: string
  characterId?: string
  avatarPath?: string
  emotionAvatars?: Record<string, string>
  personaPrompt: string
  speechStyle?: string
  voice: CompanionVoice
  greetingStyle?: string
  affinity: number
  level: number
  emotion: CompanionEmotion
  memoryAutoExtract: boolean
  proactive: boolean
  diaryEnabled: boolean
  /** Primary chat session bound to this companion (DSH session with preset `mychat-companion`). */
  sessionId: string | null
  /** Every session ever bound (pre-step resolves a companion through this list). */
  sessionIds: string[]
  milestones?: CompanionMilestone[]
  createdAt: string
  updatedAt: string
}

export interface CompanionView extends CompanionRecord {
  levelLabel: string
}

export interface CompanionDiary {
  id: string
  companionId: string
  date: string
  summaryMd: string
  sessionId?: string
  createdAt: string
  updatedAt?: string
  auto?: boolean
}

export interface MoodLog {
  id: string
  companionId: string
  date: string
  label: string
  /** -2..2 */
  score: number
  note?: string
  createdAt: string
}

export interface CompanionProactive {
  id: string
  companionId: string
  scheduleId: string
  kind: ProactiveKind
  text: string
  enabled: boolean
  title?: string
  timing?: Record<string, unknown>
  sessionId?: string | null
  createdAt: string
  updatedAt: string
  lastDeliveredAt?: string
  deliveryCount?: number
  /** Session the last schedule delivery landed in. */
  lastSessionId?: string
}

export interface CompanionSettings {
  healthHintsEnabled: boolean
  /** Daily affinity soft cap; 0 disables the cap. */
  dailyAffinityCap: number
  lateNightStartHour: number
  longSessionTurns: number
  diaryAutoEnabled: boolean
  memoryAutoEnabled: boolean
}

export const DEFAULT_SETTINGS: CompanionSettings = Object.freeze({
  healthHintsEnabled: true,
  dailyAffinityCap: DEFAULT_DAILY_AFFINITY_CAP,
  lateNightStartHour: 23,
  longSessionTurns: 12,
  diaryAutoEnabled: true,
  memoryAutoEnabled: true,
})

export interface DailyAffinityState {
  /** Local `YYYY-MM-DD` the counters belong to. */
  date: string
  gained: number
  perCompanion: Record<string, number>
  /** Companion turns + affinity interactions counted today (drives the long-session hint). */
  interactions: number
}

export interface CompanionGlobal {
  schemaVersion: 1
  settings: CompanionSettings
  daily: DailyAffinityState
  activeCompanionId: string | null
}

// ── small helpers ────────────────────────────────────────────────────────────────────────────────

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function toDate(now: Date | string | number | undefined): Date {
  if (now instanceof Date) return now
  if (typeof now === 'number' && Number.isFinite(now)) return new Date(now)
  if (typeof now === 'string' && now !== '') {
    const parsed = new Date(now)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return new Date()
}

/** Local calendar date `YYYY-MM-DD` of a moment. */
export function localDateString(now: Date | string | number | undefined): string {
  const d = toDate(now)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function isDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false
  const check = new Date(y, mo - 1, d)
  return check.getFullYear() === y && check.getMonth() === mo - 1 && check.getDate() === d
}

export function roundTo(value: number, digits: number): number {
  const f = 10 ** digits
  return Math.round(value * f) / f
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** Truncate to at most `maxChars` code points (appends `…` when cut). */
export function truncateChars(text: string, maxChars: number): string {
  const chars = Array.from(String(text ?? ''))
  if (chars.length <= maxChars) return chars.join('')
  if (maxChars <= 1) return chars.slice(0, Math.max(0, maxChars)).join('')
  return chars.slice(0, maxChars - 1).join('') + '…'
}

/** Truncate a string to at most `maxBytes` UTF-8 bytes (never splits a surrogate pair). */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let out = ''
  let used = 0
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (used + size > maxBytes) break
    out += ch
    used += size
  }
  return out
}

export function newId(prefix: string, factory?: (prefix: string) => string): string {
  if (typeof factory === 'function') {
    const custom = factory(prefix)
    if (typeof custom === 'string' && custom.trim() !== '') return custom.trim()
  }
  const uuid = (globalThis as any).crypto?.randomUUID?.()
  if (typeof uuid === 'string') return `${prefix}-${uuid}`
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 02 C3 `k()` key escape shared with kernel-migrate/kernel-memory: per-record keys must match
 * `^[a-zA-Z0-9_-]+$`; every other UTF-16 code unit becomes `_XXXX` (uppercase hex).
 */
export function recordKey(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    const safe = (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-'
    out += safe ? ch : `_${code.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

/** FNV-1a 32-bit hex (content receipt for FR-AGENT-3 `injections`, not a security hash). */
export function fnv1aHex(text: string): string {
  let h = 0x811c9dc5
  for (const b of Buffer.from(String(text ?? ''), 'utf8')) {
    h ^= b
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

// ── emotion ──────────────────────────────────────────────────────────────────────────────────────

export interface EmotionPreset {
  zh: string
  valence: number
  arousal: number
}

export const EMOTION_PRESETS: Record<string, EmotionPreset> = {
  calm: { zh: '平静', valence: 0.1, arousal: 0.3 },
  neutral: { zh: '淡然', valence: 0, arousal: 0.25 },
  happy: { zh: '开心', valence: 0.65, arousal: 0.55 },
  excited: { zh: '兴奋', valence: 0.8, arousal: 0.85 },
  affectionate: { zh: '亲昵', valence: 0.75, arousal: 0.45 },
  shy: { zh: '害羞', valence: 0.35, arousal: 0.55 },
  grateful: { zh: '感激', valence: 0.6, arousal: 0.4 },
  sad: { zh: '难过', valence: -0.55, arousal: 0.3 },
  worried: { zh: '担心', valence: -0.35, arousal: 0.5 },
  lonely: { zh: '寂寞', valence: -0.45, arousal: 0.25 },
  tired: { zh: '疲惫', valence: -0.3, arousal: 0.15 },
  angry: { zh: '生气', valence: -0.6, arousal: 0.75 },
}

export function emotionLabelZh(label: string): string {
  const preset = EMOTION_PRESETS[String(label ?? '').toLowerCase()]
  return preset ? preset.zh : String(label ?? '')
}

export function clampValence(value: unknown, fallback: number): number {
  return roundTo(clampNumber(value, -1, 1, fallback), 3)
}

export function clampArousal(value: unknown, fallback: number): number {
  return roundTo(clampNumber(value, 0, 1, fallback), 3)
}

/** Normalise a `setEmotion` payload: explicit numbers win, otherwise the label preset, otherwise previous. */
export function normalizeEmotionInput(input: any, prev: CompanionEmotion | null | undefined, nowIso: string): CompanionEmotion {
  const src = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  let label = typeof src.label === 'string' ? src.label.trim().toLowerCase() : ''
  if (label === '') label = prev?.label ? String(prev.label) : 'calm'
  if (label === '') label = 'calm'
  label = truncateChars(label, 32)
  const preset = EMOTION_PRESETS[label]
  const labelChanged = prev !== undefined && prev !== null && prev.label !== label
  const hasValence = src.valence !== undefined && src.valence !== null
  const hasArousal = src.arousal !== undefined && src.arousal !== null
  const valenceFallback = preset && (prev === undefined || prev === null || labelChanged) ? preset.valence : prev ? prev.valence : preset ? preset.valence : 0
  const arousalFallback = preset && (prev === undefined || prev === null || labelChanged) ? preset.arousal : prev ? prev.arousal : preset ? preset.arousal : 0.3
  return {
    valence: hasValence ? clampValence(src.valence, valenceFallback) : roundTo(clampNumber(valenceFallback, -1, 1, 0), 3),
    arousal: hasArousal ? clampArousal(src.arousal, arousalFallback) : roundTo(clampNumber(arousalFallback, 0, 1, 0.3), 3),
    label,
    updatedAt: nowIso,
  }
}

/** How the companion's own mood shifts in empathy with the user's logged mood score (-2..2). */
export function emotionResponseToMood(score: number, nowIso: string): CompanionEmotion {
  const s = Math.max(-2, Math.min(2, Math.round(Number(score) || 0)))
  const table: Record<number, { label: string; valence: number; arousal: number }> = {
    2: { label: 'happy', valence: 0.8, arousal: 0.6 },
    1: { label: 'happy', valence: 0.55, arousal: 0.45 },
    0: { label: 'calm', valence: 0.15, arousal: 0.3 },
    [-1]: { label: 'worried', valence: -0.3, arousal: 0.45 },
    [-2]: { label: 'sad', valence: -0.5, arousal: 0.35 },
  }
  const hit = table[s]!
  return { label: hit.label, valence: hit.valence, arousal: hit.arousal, updatedAt: nowIso }
}

export function describeEmotionForPrompt(emotion: CompanionEmotion): string {
  const zh = emotionLabelZh(emotion.label)
  const v = emotion.valence
  const a = emotion.arousal
  const pleasure = v > 0.25 ? '心情不错' : v < -0.25 ? '心情偏低落' : '心情平和'
  const energy = a > 0.6 ? '精力充沛' : a < 0.3 ? '比较安静' : '精力适中'
  return `「${zh}」（valence ${v >= 0 ? '+' : ''}${v.toFixed(2)}，arousal ${a.toFixed(2)}；${pleasure}、${energy}）`
}

// ── affinity & relationship levels ───────────────────────────────────────────────────────────────

export interface AffinityLevel {
  level: number
  threshold: number
  label: string
}

export const AFFINITY_LEVELS: readonly AffinityLevel[] = Object.freeze([
  { level: 0, threshold: 0, label: '初识' },
  { level: 1, threshold: 10, label: '熟悉' },
  { level: 2, threshold: 25, label: '朋友' },
  { level: 3, threshold: 45, label: '挚友' },
  { level: 4, threshold: 65, label: '知己' },
  { level: 5, threshold: 85, label: '羁绊' },
])

export function clampAffinity(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 0
  return roundTo(Math.min(MAX_AFFINITY, Math.max(0, n)), 2)
}

export function levelForAffinity(affinity: unknown): { level: number; label: string; nextThreshold: number | null; progress: number } {
  const value = clampAffinity(affinity)
  let current = AFFINITY_LEVELS[0]!
  for (const entry of AFFINITY_LEVELS) if (value >= entry.threshold) current = entry
  const next = AFFINITY_LEVELS.find(entry => entry.level === current.level + 1) ?? null
  const span = next ? next.threshold - current.threshold : 0
  const progress = next ? roundTo(Math.min(1, Math.max(0, (value - current.threshold) / span)), 3) : 1
  return { level: current.level, label: current.label, nextThreshold: next ? next.threshold : null, progress }
}

export function normalizeSettings(input: any, prev?: CompanionSettings | null): CompanionSettings {
  const base = prev ?? DEFAULT_SETTINGS
  const src = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  return {
    healthHintsEnabled: typeof src.healthHintsEnabled === 'boolean' ? src.healthHintsEnabled : base.healthHintsEnabled,
    dailyAffinityCap: roundTo(clampNumber(src.dailyAffinityCap, 0, 200, base.dailyAffinityCap), 2),
    lateNightStartHour: clampInt(src.lateNightStartHour, 12, 23, base.lateNightStartHour),
    longSessionTurns: clampInt(src.longSessionTurns, 1, 100, base.longSessionTurns),
    diaryAutoEnabled: typeof src.diaryAutoEnabled === 'boolean' ? src.diaryAutoEnabled : base.diaryAutoEnabled,
    memoryAutoEnabled: typeof src.memoryAutoEnabled === 'boolean' ? src.memoryAutoEnabled : base.memoryAutoEnabled,
  }
}

export function emptyDaily(date = ''): DailyAffinityState {
  return { date, gained: 0, perCompanion: {}, interactions: 0 }
}

export function normalizeDaily(raw: any): DailyAffinityState {
  const src = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const perCompanion: Record<string, number> = {}
  if (src.perCompanion !== null && typeof src.perCompanion === 'object' && !Array.isArray(src.perCompanion)) {
    for (const [key, value] of Object.entries(src.perCompanion)) if (Number.isFinite(Number(value))) perCompanion[key] = Number(value)
  }
  return {
    date: typeof src.date === 'string' ? src.date : '',
    gained: Number.isFinite(Number(src.gained)) ? roundTo(Number(src.gained), 2) : 0,
    perCompanion,
    interactions: Number.isFinite(Number(src.interactions)) ? Math.max(0, Math.trunc(Number(src.interactions))) : 0,
  }
}

/** Roll the daily counters over at local midnight. */
export function rollDaily(daily: DailyAffinityState | null | undefined, date: string): DailyAffinityState {
  const normalized = normalizeDaily(daily)
  if (normalized.date === date) return normalized
  return { date, gained: 0, perCompanion: {}, interactions: 0 }
}

export function bumpInteractions(daily: DailyAffinityState | null | undefined, date: string, by = 1): DailyAffinityState {
  const rolled = rollDaily(daily, date)
  return { ...rolled, interactions: Math.max(0, rolled.interactions + Math.trunc(by)) }
}

export function normalizeGlobal(raw: any): CompanionGlobal {
  const src = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    schemaVersion: 1,
    settings: normalizeSettings(src.settings, DEFAULT_SETTINGS),
    daily: normalizeDaily(src.daily),
    activeCompanionId: typeof src.activeCompanionId === 'string' && src.activeCompanionId !== '' ? src.activeCompanionId : null,
  }
}

export function isLateNight(date: Date, startHour = DEFAULT_SETTINGS.lateNightStartHour): boolean {
  const h = date.getHours()
  if (h < 6) return true
  return h >= Math.max(0, Math.min(23, Math.trunc(startHour)))
}

export interface HealthHintInput {
  interactionsToday?: number
  gained?: number
  cap?: number
  enabled?: boolean
  lateNight?: boolean
  longSessionTurns?: number
  capped?: boolean
}

export const HEALTH_HINT_BASELINE = '【健康使用提示】陪伴是为了让你更轻松：聊久了记得休息、喝口水、活动一下、看看远处；现实里的朋友和家人同样重要。'

/** Gentle healthy-use text for the companion snapshot (null when health hints are disabled). */
export function buildHealthHint(input: HealthHintInput = {}): string | null {
  if (input.enabled === false) return null
  const parts: string[] = [HEALTH_HINT_BASELINE]
  const cap = Number.isFinite(Number(input.cap)) ? Number(input.cap) : DEFAULT_DAILY_AFFINITY_CAP
  const gained = Number.isFinite(Number(input.gained)) ? Number(input.gained) : 0
  const interactions = Number.isFinite(Number(input.interactionsToday)) ? Math.trunc(Number(input.interactionsToday)) : 0
  const longTurns = Number.isFinite(Number(input.longSessionTurns)) ? Math.trunc(Number(input.longSessionTurns)) : DEFAULT_SETTINGS.longSessionTurns
  const capped = input.capped === true || (cap > 0 && gained >= cap)
  if (capped) parts.push(`今天你们的互动已经很多了，亲密度增长达到了每日上限（${cap}）。接下来就随意聊聊吧，别让陪伴变成负担。`)
  if (longTurns > 0 && interactions >= longTurns) parts.push(`今天已经聊了 ${interactions} 轮了，记得让眼睛休息一下，起来走一走。`)
  if (input.lateNight === true) parts.push('夜深了，早点休息对身体更好，伙伴会一直在这里陪着你。')
  return parts.join('\n')
}

export interface AffinityGainResult {
  companion: CompanionRecord
  daily: DailyAffinityState
  requested: number
  gained: number
  capped: boolean
  capReached: boolean
  levelBefore: number
  levelAfter: number
  levelUp: boolean
  milestone: string | null
  healthHint: string | null
}

/**
 * Apply one affinity change under the daily soft cap.
 *  - positive deltas beyond the day's remaining budget are reduced and flagged `capped: true`;
 *    `settings.dailyAffinityCap === 0` disables the cap;
 *  - negative deltas (relationship loss) are applied immediately and never consume the budget;
 *  - the level is always derived from affinity; crossing a threshold yields `levelUp` + a milestone.
 */
export function applyAffinityGain(
  companion: CompanionRecord,
  dailyIn: DailyAffinityState | null | undefined,
  deltaIn: unknown,
  settingsIn: Partial<CompanionSettings> | null | undefined,
  nowIso: string,
  nowDate?: Date | string,
): AffinityGainResult {
  const requestedRaw = typeof deltaIn === 'number' ? deltaIn : Number(deltaIn)
  if (!Number.isFinite(requestedRaw)) throw new TypeError('delta 必须是有限数字')
  const requested = roundTo(requestedRaw, 2)
  const settings = normalizeSettings(settingsIn, DEFAULT_SETTINGS)
  const today = localDateString(nowDate ?? nowIso)
  const daily = rollDaily(dailyIn, today)
  const affinityBefore = clampAffinity(companion.affinity)
  let gained = 0
  let capped = false
  let nextDaily: DailyAffinityState = daily
  let affinityAfter = affinityBefore
  if (requested > 0) {
    const cap = settings.dailyAffinityCap
    const remaining = cap > 0 ? Math.max(0, roundTo(cap - daily.gained, 2)) : requested
    gained = roundTo(Math.min(requested, remaining), 2)
    capped = gained < requested
    affinityAfter = clampAffinity(affinityBefore + gained)
    const perCompanion = { ...daily.perCompanion, [companion.id]: roundTo((daily.perCompanion[companion.id] ?? 0) + gained, 2) }
    nextDaily = { ...daily, gained: roundTo(daily.gained + gained, 2), perCompanion, interactions: daily.interactions + 1 }
  } else if (requested < 0) {
    gained = requested
    affinityAfter = clampAffinity(affinityBefore + requested)
  }
  const before = levelForAffinity(affinityBefore)
  const after = levelForAffinity(affinityAfter)
  const levelUp = after.level > before.level
  const now = toDate(nowDate ?? nowIso)
  const capReached = settings.dailyAffinityCap > 0 && nextDaily.gained >= settings.dailyAffinityCap
  const milestone = levelUp ? `关系升级：${after.label}（Lv.${after.level}）` : null
  const healthHint = buildHealthHint({
    enabled: settings.healthHintsEnabled,
    interactionsToday: nextDaily.interactions,
    gained: nextDaily.gained,
    cap: settings.dailyAffinityCap,
    longSessionTurns: settings.longSessionTurns,
    lateNight: isLateNight(now, settings.lateNightStartHour),
    capped: capped || (capReached && requested > 0),
  })
  const next: CompanionRecord = { ...companion, affinity: affinityAfter, level: after.level, updatedAt: gained !== 0 || levelUp ? nowIso : companion.updatedAt }
  if (levelUp) {
    const milestones = Array.isArray(companion.milestones) ? [...companion.milestones] : []
    milestones.push({ level: after.level, label: after.label, at: nowIso })
    next.milestones = milestones.slice(-20)
  }
  return {
    companion: next,
    daily: nextDaily,
    requested,
    gained,
    capped,
    capReached,
    levelBefore: before.level,
    levelAfter: after.level,
    levelUp,
    milestone,
    healthHint,
  }
}

// ── mood logs ────────────────────────────────────────────────────────────────────────────────────

export const MOOD_SCORE_LABELS: Record<number, string> = {
  [-2]: '很难过',
  [-1]: '有点低落',
  [0]: '平静',
  [1]: '还不错',
  [2]: '很开心',
}

const MOOD_SCORE_PATTERNS: ReadonlyArray<[number, RegExp]> = [
  [-2, /^(?:很难过|非常难过|糟透了|崩溃|绝望|痛不欲生|terrible|awful|devastated|horrible)$/i],
  [-1, /^(?:有点低落|低落|难过|伤心|不开心|烦|烦躁|郁闷|累|疲惫|sad|down|bad|upset|tired|lonely)$/i],
  [0, /^(?:平静|一般|还好|普通|无聊|neutral|calm|ok|okay|fine|meh|normal)$/i],
  [1, /^(?:还不错|不错|挺好|很好|愉快|高兴|轻松|good|nice|happy|great)$/i],
  [2, /^(?:很开心|超开心|开心|快乐|幸福|兴奋|激动|太棒了|happy|excited|awesome|wonderful|amazing)$/i],
]

/** Map a free-form mood label to its -2..2 score (unknown labels → 0). */
export function scoreFromLabel(label: unknown): number {
  if (typeof label !== 'string') return 0
  const text = label.trim().toLowerCase()
  if (text === '') return 0
  for (const [score, pattern] of MOOD_SCORE_PATTERNS) if (pattern.test(text)) return score
  return 0
}

export interface NormalizedMoodInput {
  companionId: string
  date: string
  label: string
  score: number
  note?: string
}

export function normalizeMoodLogInput(input: any, nowIso: string): NormalizedMoodInput {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('moodLog 请求必须是对象')
  const companionId = typeof input.companionId === 'string' ? input.companionId.trim() : ''
  if (companionId === '') throw new TypeError('companionId 必须是非空字符串')
  const now = toDate(nowIso)
  const date = typeof input.date === 'string' && isDateString(input.date) ? input.date : localDateString(now)
  let score: number
  if (input.score !== undefined && input.score !== null && input.score !== '') {
    const n = Number(input.score)
    if (!Number.isFinite(n)) throw new TypeError('score 必须是 -2..2 的数字')
    score = Math.max(-2, Math.min(2, Math.round(n)))
  } else {
    score = scoreFromLabel(input.label)
  }
  let label = typeof input.label === 'string' ? input.label.trim() : ''
  if (label === '') label = MOOD_SCORE_LABELS[score] ?? '平静'
  label = truncateChars(label, 32)
  const out: NormalizedMoodInput = { companionId, date, label, score }
  if (typeof input.note === 'string' && input.note.trim() !== '') out.note = truncateChars(input.note.trim(), 200)
  return out
}

/** Deterministic companion reply to the user's mood (the "伙伴回应"). */
export function moodReplyFor(score: number): string {
  const s = Math.max(-2, Math.min(2, Math.round(Number(score) || 0)))
  switch (s) {
    case 2:
      return '看到你今天这么开心，我也跟着高兴起来了！愿意和我分享一下这份好心情吗？'
    case 1:
      return '今天还不错呀，听起来挺好的。要是有什么想细聊的，我都在。'
    case 0:
      return '平平淡淡也很好。我陪你安静地待一会儿，想说什么都可以。'
    case -1:
      return '听起来有点低落……我在呢。想说发生了什么吗？不想说也没关系，我陪着你。'
    default:
      return '抱抱你。难过的时候不用硬撑，我会一直在这里陪你。想哭就哭一会儿，想说说的话我认真听。'
  }
}

export function moodLogId(idFactory?: (prefix: string) => string): string {
  return newId('mood', idFactory)
}

// ── diaries ──────────────────────────────────────────────────────────────────────────────────────

export function diaryIdFor(companionId: string, date: string): string {
  return `diary-${recordKey(companionId)}-${date}`
}

function oneLine(text: string, maxChars: number): string {
  return truncateChars(String(text ?? '').replace(/\s+/gu, ' ').trim(), maxChars)
}

export interface DiarySummarySource {
  companionName: string
  date: string
  moods?: Array<{ label: string; score: number; note?: string }>
  turns?: Array<{ role: string; text: string }>
  memories?: Array<{ content: string }>
  auto?: boolean
}

/** Deterministic "今天聊了什么" markdown for the companion diary (moods + turns + memories). */
export function buildDiarySummaryMd(src: DiarySummarySource): string {
  const name = typeof src.companionName === 'string' && src.companionName.trim() !== '' ? src.companionName.trim() : '伙伴'
  const lines: string[] = [`# ${src.date} · 和${name}的一天`, '']
  const moods = Array.isArray(src.moods) ? src.moods : []
  const turns = (Array.isArray(src.turns) ? src.turns : []).filter(t => t && typeof t.text === 'string' && t.text.trim() !== '')
  const memories = (Array.isArray(src.memories) ? src.memories : []).map(m => oneLine(String(m?.content ?? ''), 120)).filter(Boolean).slice(0, 8)
  if (moods.length > 0) {
    lines.push('## 今日心情', '')
    for (const m of moods.slice(-8)) lines.push(`- ${oneLine(String(m.label ?? ''), 32)}（${m.score > 0 ? '+' : ''}${m.score}）${typeof m.note === 'string' && m.note.trim() !== '' ? `：${oneLine(m.note, 80)}` : ''}`)
    lines.push('')
  }
  if (turns.length > 0) {
    lines.push('## 聊过的话题', '')
    const shown = turns.slice(-8)
    if (turns.length > shown.length) lines.push(`- （更早还有 ${turns.length - shown.length} 条消息）`)
    for (const t of shown) lines.push(`- ${t.role === 'user' ? '你' : name}：${oneLine(t.text, 80)}`)
    lines.push('')
  }
  if (memories.length > 0) {
    lines.push('## 记住的事', '')
    for (const m of memories) lines.push(`- ${m}`)
    lines.push('')
  }
  if (moods.length === 0 && turns.length === 0 && memories.length === 0) lines.push('今天没有留下特别的记录，但伙伴一直都在。', '')
  lines.push('---', `*${src.auto === false ? '这段日记由伙伴整理。' : '这段日记由伙伴根据今天的相处自动整理。'}*`, '')
  return lines.join('\n')
}

export interface DiaryRecordInput {
  companionId: string
  date: string
  summaryMd: string
  sessionId?: string
  nowIso: string
  existing?: CompanionDiary | null
  auto?: boolean
}

export function buildDiaryRecord(input: DiaryRecordInput): CompanionDiary {
  const record: CompanionDiary = {
    id: diaryIdFor(input.companionId, input.date),
    companionId: input.companionId,
    date: input.date,
    summaryMd: input.summaryMd,
    createdAt: input.existing?.createdAt ?? input.nowIso,
    updatedAt: input.nowIso,
    auto: input.auto === true,
  }
  if (typeof input.sessionId === 'string' && input.sessionId !== '') record.sessionId = input.sessionId
  return record
}

// ── memory extraction ────────────────────────────────────────────────────────────────────────────

export function companionTag(companionId: string): string {
  return `${COMPANION_TAG_PREFIX}${companionId}`
}

/** Tags for a companion memory: `companion:<id>` first, then caller tags (deduped, trimmed). */
export function memoryTagsForCompanion(companionId: string, extra?: unknown): string[] {
  const out: string[] = [companionTag(companionId)]
  if (Array.isArray(extra)) {
    for (const raw of extra) {
      if (typeof raw !== 'string') continue
      const tag = raw.trim()
      if (tag === '' || out.includes(tag)) continue
      out.push(tag)
    }
  }
  return out
}

/** Case/punctuation/whitespace-insensitive form used for exact-duplicate detection. */
export function normalizeForDedupe(text: unknown): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

const FILLER_RE = /^(?:你好|您好|嗨|哈喽|哈啰|hi|hello|hey|早安|早上好|午安|晚安|晚上好|在吗|在不在|谢谢|多谢|好的|好吧|嗯+|哦+|噢+|啊+|哈+|嘿+|ok|okay|thanks|thank you|bye|再见|拜拜)[\s!！。.~～…,，、]*$/iu
const QUESTION_MARK_RE = /[?？]\s*$/u
const QUESTION_PARTICLE_RE = /(?:吗|呢|么)[。！!~～…\s]*$/u
const SENTENCE_RE = /[^。！？!?；;\n]+[。！？!?；;\n]*/gu

export interface MemoryExtractOptions {
  maxItems?: number
  minChars?: number
  maxChars?: number
}

/**
 * Deterministic key-point extraction from one human message: split into sentences, drop questions,
 * greetings/fillers and fragments shorter than `minChars`, cap each candidate at `maxChars` and keep at
 * most `maxItems`. Declarative self-disclosure ("我最近在学吉他…") survives; "你好！" / "你喜欢什么？" do not.
 */
export function extractMemoryCandidates(text: unknown, options: MemoryExtractOptions = {}): string[] {
  const maxItems = Number.isFinite(options.maxItems as number) ? Math.max(1, Math.trunc(options.maxItems as number)) : 3
  const minChars = Number.isFinite(options.minChars as number) ? Math.max(2, Math.trunc(options.minChars as number)) : 6
  const maxChars = Number.isFinite(options.maxChars as number) ? Math.max(8, Math.trunc(options.maxChars as number)) : 160
  if (typeof text !== 'string' || text.trim() === '') return []
  const source = text.replace(/\r\n?/g, '\n')
  const out: string[] = []
  const seen = new Set<string>()
  for (const match of source.match(SENTENCE_RE) ?? []) {
    let piece = match.trim()
    if (piece === '') continue
    const isQuestion = QUESTION_MARK_RE.test(piece) || QUESTION_PARTICLE_RE.test(piece)
    piece = piece.replace(/[；;]+$/u, '').trim()
    if (isQuestion) continue
    if (FILLER_RE.test(piece)) continue
    if (Array.from(piece).length < minChars) continue
    const candidate = truncateChars(piece, maxChars)
    const key = normalizeForDedupe(candidate)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    out.push(candidate)
    if (out.length >= maxItems) break
  }
  return out
}

// ── proactive greetings (DSH schedule timing mapping) ────────────────────────────────────────────

export const PROACTIVE_KINDS: readonly ProactiveKind[] = Object.freeze(['morning', 'night', 'remind', 'anniversary', 'custom'])

export const PROACTIVE_KIND_LABELS: Record<ProactiveKind, string> = {
  morning: '早安问候',
  night: '晚安问候',
  remind: '提醒',
  anniversary: '纪念日',
  custom: '自定义',
}

export function isProactiveKind(value: unknown): value is ProactiveKind {
  return typeof value === 'string' && (PROACTIVE_KINDS as readonly string[]).includes(value)
}

export function defaultTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    return typeof tz === 'string' && tz.length > 0 ? tz : 'UTC'
  } catch {
    return 'UTC'
  }
}

/** `HH:mm` / `H:mm:ss` → `HH:mm:ss` (strict, 24h). */
export function normalizeTimeString(value: unknown): string {
  if (typeof value !== 'string') throw new TypeError('time 必须是 HH:mm 或 HH:mm:ss 字符串')
  const m = value.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (!m) throw new TypeError(`无效的时间格式 ${JSON.stringify(value)}（应为 HH:mm 或 HH:mm:ss）`)
  const hh = Number(m[1])
  const mm = Number(m[2])
  const ss = m[3] === undefined ? 0 : Number(m[3])
  if (hh > 23 || mm > 59 || ss > 59) throw new TypeError(`无效的时间 ${JSON.stringify(value)}`)
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`
}

const SCHEDULE_TIMING_SELECTORS: Record<string, string> = {
  after: 'after_seconds',
  at: 'at',
  every: 'every_seconds',
  daily: 'daily',
  weekly: 'weekly',
  cron: 'cron',
  rrule: 'rrule',
}

/** Validate an explicit DSH schedule timing payload, returning a clean `{kind, <selector>}` copy. */
export function normalizeTimingObject(timing: any): Record<string, any> {
  if (timing === null || typeof timing !== 'object' || Array.isArray(timing)) throw new TypeError('timing 必须是对象')
  const kind = timing.kind
  const selector = typeof kind === 'string' ? SCHEDULE_TIMING_SELECTORS[kind] : undefined
  if (selector === undefined) throw new TypeError(`不支持的 timing.kind ${JSON.stringify(kind)}`)
  const value = timing[selector]
  switch (kind) {
    case 'after': {
      const s = Number(value)
      if (!Number.isFinite(s) || s <= 0) throw new TypeError('timing.after_seconds 必须是正数')
      return { kind: 'after', after_seconds: s }
    }
    case 'at': {
      if (typeof value !== 'string' || value.trim() === '') throw new TypeError('timing.at 必须是 ISO 时间字符串')
      return { kind: 'at', at: value.trim() }
    }
    case 'every': {
      const s = Number(value)
      if (!Number.isFinite(s) || s < 60) throw new TypeError('timing.every_seconds 必须 ≥ 60')
      return { kind: 'every', every_seconds: Math.trunc(s) }
    }
    case 'daily': {
      const d = value !== null && typeof value === 'object' ? value : {}
      return { kind: 'daily', daily: { time: normalizeTimeString(d.time), time_zone: typeof d.time_zone === 'string' && d.time_zone.trim() !== '' ? d.time_zone.trim() : defaultTimeZone() } }
    }
    case 'weekly': {
      const w = value !== null && typeof value === 'object' ? value : {}
      const weekdays: number[] = Array.isArray(w.weekdays)
        ? [...new Set<number>(w.weekdays.map((n: unknown) => Math.trunc(Number(n))).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 7))].sort((a, b) => a - b)
        : []
      if (weekdays.length === 0) throw new TypeError('timing.weekly.weekdays 必须是 1..7 的非空数组')
      return { kind: 'weekly', weekly: { time: normalizeTimeString(w.time), time_zone: typeof w.time_zone === 'string' && w.time_zone.trim() !== '' ? w.time_zone.trim() : defaultTimeZone(), weekdays } }
    }
    case 'cron': {
      const c = value !== null && typeof value === 'object' ? value : {}
      if (typeof c.expression !== 'string' || c.expression.trim() === '') throw new TypeError('timing.cron.expression 必须是非空字符串')
      return { kind: 'cron', cron: { expression: c.expression.trim(), time_zone: typeof c.time_zone === 'string' && c.time_zone.trim() !== '' ? c.time_zone.trim() : defaultTimeZone() } }
    }
    default: {
      if (value === undefined || value === null) throw new TypeError('timing.rrule 缺失')
      const rrule = typeof value === 'string' ? value : clone(value)
      return { kind: 'rrule', rrule }
    }
  }
}

/**
 * Map a companion proactive-greeting request onto a DSH `schedule.create` timing:
 *   explicit `timing` wins; otherwise `kind` picks a daily wall-clock default
 *   (morning 08:00, night 22:30, anniversary 09:00); `remind` / `custom` need `timing` or `time`.
 */
export function buildProactiveTiming(input: any): Record<string, any> {
  const req = input !== null && typeof input === 'object' ? input : {}
  if (req.timing !== undefined && req.timing !== null) return normalizeTimingObject(req.timing)
  const kind = req.kind
  const tz = typeof req.timeZone === 'string' && req.timeZone.trim() !== '' ? req.timeZone.trim() : defaultTimeZone()
  const time = req.time !== undefined && req.time !== null && req.time !== '' ? normalizeTimeString(req.time) : undefined
  switch (kind) {
    case 'morning':
      return { kind: 'daily', daily: { time: time ?? '08:00:00', time_zone: tz } }
    case 'night':
      return { kind: 'daily', daily: { time: time ?? '22:30:00', time_zone: tz } }
    case 'anniversary':
      return { kind: 'daily', daily: { time: time ?? '09:00:00', time_zone: tz } }
    case 'remind':
    case 'custom':
      if (time === undefined) throw new TypeError(`${kind} 需要 timing 或 time`)
      return { kind: 'daily', daily: { time, time_zone: tz } }
    default:
      throw new TypeError(`未知的主动问候类型 ${JSON.stringify(kind)}`)
  }
}

/** Default greeting text for kinds that do not require an explicit `text`. */
export function defaultProactiveText(kind: ProactiveKind, companionName: string): string {
  const name = typeof companionName === 'string' && companionName.trim() !== '' ? companionName.trim() : '伙伴'
  switch (kind) {
    case 'morning':
      return `${name}来道早安啦～新的一天也要好好照顾自己。今天有什么打算吗？`
    case 'night':
      return `夜深了，${name}来跟你说晚安。今天辛苦了，早点休息，做个好梦。`
    case 'anniversary':
      return `今天是特别的日子，${name}想对你说：谢谢你一直以来的陪伴。`
    default:
      return ''
  }
}

export function proactiveTitle(kind: ProactiveKind, companionName: string): string {
  const name = typeof companionName === 'string' && companionName.trim() !== '' ? companionName.trim() : '伙伴'
  return `${PROACTIVE_KIND_LABELS[kind] ?? '主动问候'} · ${name}`
}

/** Delivery target: the bound companion session when known, otherwise a fresh `mychat-companion` session. */
export function scheduleTargetFor(sessionId?: string | null): Record<string, any> {
  if (typeof sessionId === 'string' && sessionId.trim() !== '') return { kind: 'session', sessionId: sessionId.trim() }
  return { kind: 'new_once', create: { agentPreset: AGENT_PRESET } }
}

/**
 * Parse the DSH schedule reminder framing delivered as a `schedule` user message:
 * `schedule_id_json: "<id>"` → the schedule task id (delivery receipts on proactive records).
 */
export function parseScheduleIdFromReminder(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const m = text.match(/schedule_id_json:\s*("(?:[^"\\]|\\.)*")/)
  if (!m) return null
  try {
    const parsed = JSON.parse(m[1]!)
    return typeof parsed === 'string' && parsed !== '' ? parsed : null
  } catch {
    return null
  }
}

// ── TTS (host.call('tts.speak') parameter assembly) ──────────────────────────────────────────────

export function normalizeVoice(input: any, prev?: CompanionVoice | null): CompanionVoice {
  const base: CompanionVoice = prev ?? { engine: 'sapi', rate: 0, pitch: 0, volume: 100 }
  const src = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const engineRaw = src.engine !== undefined ? src.engine : base.engine
  const engine: CompanionVoiceEngine = engineRaw === 'sapi' || engineRaw === 'sherpa' || engineRaw === 'none' ? engineRaw : 'sapi'
  const voice: CompanionVoice = {
    engine,
    rate: clampInt(src.rate !== undefined ? src.rate : base.rate, -10, 10, 0),
    pitch: clampInt(src.pitch !== undefined ? src.pitch : base.pitch, -10, 10, 0),
    volume: clampInt(src.volume !== undefined ? src.volume : base.volume, 0, 100, 100),
  }
  const voiceIdRaw = src.voiceId !== undefined ? src.voiceId : base.voiceId
  if (typeof voiceIdRaw === 'string' && voiceIdRaw.trim() !== '') voice.voiceId = truncateChars(voiceIdRaw.trim(), 128)
  return voice
}

export interface TtsParams {
  text: string
  rate: number
  volume: number
  voice?: string
}

/**
 * Assemble the exact `host.call('tts.speak', params)` payload for Rust `host_tts_speak(text, rate?, volume?,
 * voice?)`: text (≤5000 chars), integer rate clamped -10..10, integer volume clamped 0..100, optional voice.
 */
export function buildTtsParams(input: any): TtsParams {
  const req = input !== null && typeof input === 'object' ? input : {}
  const rawText = typeof req.text === 'string' ? req.text.trim() : ''
  if (rawText === '') throw new TypeError('tts text 必须是非空字符串')
  const params: TtsParams = {
    text: truncateChars(rawText, TTS_MAX_CHARS),
    rate: clampInt(req.rate, -10, 10, 0),
    volume: clampInt(req.volume, 0, 100, 100),
  }
  if (typeof req.voice === 'string') {
    const cleaned = req.voice.replace(/[\u0000-\u001f\u007f]/g, '').trim()
    if (cleaned !== '') params.voice = truncateChars(cleaned, 128)
  }
  return params
}

// ── companion records ────────────────────────────────────────────────────────────────────────────

export function addSessionBinding(record: CompanionRecord, sessionId: string): void {
  const id = String(sessionId ?? '').trim()
  if (id === '') return
  const list = Array.isArray(record.sessionIds) ? record.sessionIds.filter(s => s !== id) : []
  list.push(id)
  record.sessionIds = list.slice(-MAX_SESSION_BINDINGS)
}

/** Bind the primary session (first binding wins unless a new one is given explicitly). */
export function bindSession(record: CompanionRecord, sessionId: string): void {
  const id = String(sessionId ?? '').trim()
  if (id === '') return
  record.sessionId = id
  addSessionBinding(record, id)
}

/** Persona text derived from a legacy character card when the companion did not bring its own. */
export function derivePersonaFromCard(card: any): string {
  if (card === null || typeof card !== 'object') return ''
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const sys = text(card.system_prompt ?? card.systemPrompt)
  if (sys !== '') return truncateChars(sys, MAX_PERSONA_CHARS)
  const parts: string[] = []
  const name = text(card.name)
  const personality = text(card.personality)
  const description = text(card.description)
  const scenario = text(card.scenario)
  if (name !== '') parts.push(`角色名：${name}`)
  if (personality !== '') parts.push(`性格：${personality}`)
  if (description !== '') parts.push(`设定：${description}`)
  if (scenario !== '') parts.push(`场景：${scenario}`)
  return truncateChars(parts.join('\n'), MAX_PERSONA_CHARS)
}

export function normalizeCompanionInput(input: any, existing: CompanionRecord | null, nowIso: string, idFactory?: (prefix: string) => string): CompanionRecord {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('companion 必须是对象')
  const id = existing ? existing.id : typeof input.id === 'string' && input.id.trim() !== '' ? truncateChars(input.id.trim(), 128) : newId('comp', idFactory)
  let record: CompanionRecord
  if (existing) {
    record = clone(existing)
  } else {
    record = {
      id,
      name: '',
      personaPrompt: '',
      voice: normalizeVoice(null),
      affinity: 0,
      level: 0,
      emotion: normalizeEmotionInput({ label: 'calm' }, null, nowIso),
      memoryAutoExtract: true,
      proactive: true,
      diaryEnabled: true,
      sessionId: null,
      sessionIds: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    }
  }
  record.id = id
  const nameRaw = input.name !== undefined ? (typeof input.name === 'string' ? input.name.trim() : '') : record.name
  if (nameRaw === '') throw new TypeError('companion.name 必须是非空字符串')
  record.name = truncateChars(nameRaw, MAX_NAME_LENGTH)
  if (input.characterId !== undefined) {
    if (typeof input.characterId === 'string' && input.characterId.trim() !== '') record.characterId = truncateChars(input.characterId.trim(), 128)
    else if (input.characterId === null) delete record.characterId
  }
  if (input.avatarPath !== undefined) {
    if (typeof input.avatarPath === 'string' && input.avatarPath.trim() !== '') record.avatarPath = input.avatarPath.trim()
    else if (input.avatarPath === null) delete record.avatarPath
  }
  if (input.emotionAvatars !== undefined) {
    if (input.emotionAvatars !== null && typeof input.emotionAvatars === 'object' && !Array.isArray(input.emotionAvatars)) {
      const map: Record<string, string> = {}
      for (const [key, value] of Object.entries(input.emotionAvatars)) if (typeof value === 'string' && value.trim() !== '') map[String(key)] = value
      record.emotionAvatars = map
    } else if (input.emotionAvatars === null) {
      delete record.emotionAvatars
    }
  }
  if (input.personaPrompt !== undefined) record.personaPrompt = typeof input.personaPrompt === 'string' ? truncateChars(input.personaPrompt.trim(), MAX_PERSONA_CHARS) : ''
  if (input.speechStyle !== undefined) {
    if (typeof input.speechStyle === 'string' && input.speechStyle.trim() !== '') record.speechStyle = truncateChars(input.speechStyle.trim(), 400)
    else delete record.speechStyle
  }
  if (input.greetingStyle !== undefined) {
    if (typeof input.greetingStyle === 'string' && input.greetingStyle.trim() !== '') record.greetingStyle = truncateChars(input.greetingStyle.trim(), 400)
    else delete record.greetingStyle
  }
  if (input.voice !== undefined) record.voice = normalizeVoice(input.voice, record.voice)
  if (input.memoryAutoExtract !== undefined) record.memoryAutoExtract = input.memoryAutoExtract === true
  if (input.proactive !== undefined) record.proactive = input.proactive === true
  if (input.diaryEnabled !== undefined) record.diaryEnabled = input.diaryEnabled === true
  if (input.sessionId !== undefined) {
    if (typeof input.sessionId === 'string' && input.sessionId.trim() !== '') bindSession(record, input.sessionId)
    else if (input.sessionId === null) record.sessionId = null
  }
  if (Array.isArray(input.sessionIds)) for (const s of input.sessionIds) if (typeof s === 'string' && s.trim() !== '') addSessionBinding(record, s.trim())
  if (existing) {
    // affinity / level / emotion / createdAt are owned by their dedicated operations (addAffinity, setEmotion, moodLog).
    record.affinity = clampAffinity(existing.affinity)
    record.level = levelForAffinity(record.affinity).level
    record.emotion = existing.emotion
    record.createdAt = existing.createdAt
    if (existing.characterId !== undefined && record.characterId === undefined) record.characterId = existing.characterId
    if (existing.avatarPath !== undefined && record.avatarPath === undefined) record.avatarPath = existing.avatarPath
  } else {
    record.affinity = clampAffinity(input.affinity !== undefined ? input.affinity : 0)
    record.level = levelForAffinity(record.affinity).level
  }
  record.updatedAt = nowIso
  return record
}

export function toCompanionView(record: CompanionRecord): CompanionView {
  const level = levelForAffinity(record.affinity)
  const view = clone(record) as CompanionView
  view.level = level.level
  view.levelLabel = level.label
  if (!Array.isArray(view.sessionIds)) view.sessionIds = []
  return view
}

export function greetingForCompanion(companion: CompanionRecord, now: Date | string | undefined): string {
  const custom = typeof companion.greetingStyle === 'string' ? companion.greetingStyle.trim() : ''
  if (custom !== '') return custom
  const name = companion.name || '伙伴'
  const hour = toDate(now).getHours()
  if (hour < 5) return `这么晚还没睡呀……我是${name}，陪你说说话吧。`
  if (hour < 11) return `早上好，我是${name}。今天也要好好的，有什么想和我说的吗？`
  if (hour < 18) return `你好呀，我是${name}。今天过得怎么样？`
  return `晚上好，我是${name}。忙了一天，辛苦了。`
}

// ── pre-step injection (FR-AGENT-3, ≤8KB) ────────────────────────────────────────────────────────

/** Extract plain text from DSH message content blocks (text blocks only; reasoning/tool blocks ignored). */
export function messageText(message: unknown): string {
  if (!message || typeof message !== 'object') return ''
  const content = (message as any).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block: any) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text)
    .join('')
}

/** Human-authored prompt text among claimed pre-step messages (source kind undefined or `user` only). */
export function humanUserText(messages: unknown, maxChars = 4000): string {
  if (!Array.isArray(messages)) return ''
  const parts: string[] = []
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue
    const m = message as any
    if (m.role !== 'user') continue
    const kind = m.source?.kind
    if (kind !== undefined && kind !== 'user') continue
    const text = messageText(m).trim()
    if (text.length > 0) parts.push(text)
  }
  const joined = parts.join('\n').trim()
  return joined.length > maxChars ? joined.slice(0, maxChars) : joined
}

/** Whether the step carries user-role input worth a companion snapshot (human prompt or schedule reminder). */
export function hasClaimedUserMessage(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue
    const m = message as any
    if (m.role !== 'user') continue
    const kind = m.source?.kind
    if (kind === undefined || kind === 'user' || kind === 'schedule') return true
  }
  return false
}

export interface CompanionInjectionReceipt {
  plugin: 'kernel-companion'
  kind: 'companion'
  companionId: string
  bytes: number
  chars: number
  hash: string
  sections: string[]
  dropped: string[]
  truncated: boolean
  memoryIds: string[]
  emotion: string
  level: number
  healthHint: boolean
}

export interface CompanionInjection {
  text: string
  bytes: number
  truncated: boolean
  sections: string[]
  dropped: string[]
  memoryIds: string[]
  receipt: CompanionInjectionReceipt
}

export interface CompanionInjectionInput {
  companion: CompanionRecord
  memories?: ReadonlyArray<{ id?: string; content: string }>
  healthHint?: string | null
  now?: Date | string
  maxBytes?: number
}

interface NamedSection {
  name: string
  text: string
}

/**
 * Pack sections in priority order under `maxBytes` UTF-8: whole sections are kept while they fit; the
 * first section that does not fit is truncated with `…`; everything after it is dropped.
 */
export function packSections(sections: ReadonlyArray<NamedSection>, maxBytes: number): { text: string; bytes: number; included: string[]; dropped: string[]; truncated: boolean } {
  let text = ''
  const included: string[] = []
  const dropped: string[] = []
  let truncated = false
  for (let i = 0; i < sections.length; i += 1) {
    const section = sections[i]!
    const body = String(section.text ?? '').trim()
    if (body === '') continue
    if (truncated) {
      dropped.push(section.name)
      continue
    }
    const sep = text === '' ? '' : '\n\n'
    const sepBytes = Buffer.byteLength(sep, 'utf8')
    const remaining = maxBytes - Buffer.byteLength(text, 'utf8') - sepBytes
    if (remaining <= 0) {
      dropped.push(section.name)
      truncated = true
      continue
    }
    const bodyBytes = Buffer.byteLength(body, 'utf8')
    if (bodyBytes <= remaining) {
      text += sep + body
      included.push(section.name)
      continue
    }
    // Truncated copy (ellipsis is 3 UTF-8 bytes); skip when there is no room for meaningful content.
    if (remaining >= 24) {
      const cut = truncateUtf8(body, remaining - 3) + '…'
      text += sep + cut
      included.push(section.name)
    } else {
      dropped.push(section.name)
    }
    truncated = true
  }
  return { text, bytes: Buffer.byteLength(text, 'utf8'), included, dropped, truncated }
}

export function buildCompanionInjectedSource(receipt: CompanionInjectionReceipt, text: string): {
  kind: string
  form: 'snapshot'
  sections: Array<{ name: string; text: string }>
  injections: CompanionInjectionReceipt[]
} {
  return {
    kind: COMPANION_INJECTION_SOURCE_KIND,
    form: 'snapshot',
    sections: [{ name: COMPANION_INJECTION_SOURCE_KIND, text }],
    injections: [receipt],
  }
}

interface BuiltSection extends NamedSection {
  /** Unused placeholder kept for readability of the section list. */
  note?: string
}

/**
 * Build the companion snapshot injected at `agent/pre-step` for `mychat-companion` sessions:
 * persona → emotion → affinity/level → health hint → retrieved memories. Hard-capped at `maxBytes`
 * (default 8KB UTF-8, FR-AGENT-3). Returns null when nothing meaningful fits.
 */
export function buildCompanionInjection(input: CompanionInjectionInput): CompanionInjection | null {
  const companion = input?.companion
  if (!companion || typeof companion !== 'object') return null
  const maxBytes = Number.isFinite(input.maxBytes as number) ? Math.max(64, Math.min(INJECTION_MAX_BYTES, Math.trunc(input.maxBytes as number))) : INJECTION_MAX_BYTES
  const name = companion.name || '伙伴'
  const built: BuiltSection[] = []

  const personaLines: string[] = ['【伙伴设定】', `你是「${name}」，用户的 AI 伙伴。请始终以这个角色的身份、语气与用户相处，不要跳出角色，也不要提及你是模型或程序。`]
  const persona = typeof companion.personaPrompt === 'string' ? companion.personaPrompt.trim() : ''
  if (persona !== '') personaLines.push(persona)
  if (typeof companion.speechStyle === 'string' && companion.speechStyle.trim() !== '') personaLines.push(`说话风格：${companion.speechStyle.trim()}`)
  built.push({ name: 'persona', text: personaLines.join('\n') })

  const emotion = companion.emotion ?? normalizeEmotionInput({ label: 'calm' }, null, '')
  built.push({
    name: 'emotion',
    text: `【当前情绪】\n你此刻的心情是${describeEmotionForPrompt(emotion)}。请让语气自然贴合这份情绪，但不要向用户报出这些数值。`,
  })

  const level = levelForAffinity(companion.affinity)
  const affinity = clampAffinity(companion.affinity)
  const relationLine = level.level >= 3 ? '你们已经很熟悉了，可以更自然地关心对方，也可以偶尔提起以前聊过的事。' : level.level >= 1 ? '你们正在慢慢熟悉彼此，保持真诚和耐心。' : '你们才刚认识，保持友好、真诚与分寸感。'
  built.push({
    name: 'affinity',
    text: `【你们的关系】\n你与用户的亲密度：Lv.${level.level}「${level.label}」（${affinity}/${MAX_AFFINITY}）。${relationLine}`,
  })

  const healthHint = typeof input.healthHint === 'string' ? input.healthHint.trim() : ''
  if (healthHint !== '') built.push({ name: 'health', text: healthHint })

  const memories = (Array.isArray(input.memories) ? input.memories : [])
    .map(m => ({ id: typeof m?.id === 'string' ? m.id : undefined, content: String(m?.content ?? '').replace(/\s+/gu, ' ').trim() }))
    .filter(m => m.content !== '')
    .slice(0, 8)
  if (memories.length > 0) {
    built.push({
      name: 'memories',
      text: ['【关于用户的记忆】', ...memories.map(m => `- ${m.content}`), '（以上是长期记忆中与当前话题相关的片段，可在合适时自然提起，不要逐条复述。）'].join('\n'),
    })
  }

  const packed = packSections(built, maxBytes)
  // Sections are packed in order, so persona (first) is included whenever anything is; without it the
  // snapshot is meaningless — report nothing rather than a fragment.
  if (packed.included.length === 0 || packed.included[0] !== 'persona') return null
  // Receipt memory ids: only memories whose full line survived the 8KB cap.
  const memoryIds = packed.included.includes('memories') ? memories.filter(m => m.id !== undefined && packed.text.includes(`- ${m.content}`)).map(m => m.id as string) : []
  const receipt: CompanionInjectionReceipt = {
    plugin: 'kernel-companion',
    kind: 'companion',
    companionId: String(companion.id ?? ''),
    bytes: packed.bytes,
    chars: Array.from(packed.text).length,
    hash: fnv1aHex(packed.text),
    sections: packed.included,
    dropped: packed.dropped,
    truncated: packed.truncated,
    memoryIds,
    emotion: String(emotion.label ?? 'calm'),
    level: level.level,
    healthHint: packed.included.includes('health'),
  }
  return { text: packed.text, bytes: packed.bytes, truncated: packed.truncated, sections: packed.included, dropped: packed.dropped, memoryIds, receipt }
}
