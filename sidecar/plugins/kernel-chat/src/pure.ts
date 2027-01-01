/**
 * @mychat/kernel-chat — pure helpers for the `chat` namespace (mychat_chat / mychat_tavern / mychat_sim).
 *
 * No DSH imports: standalone esbuild entry (`lib/pure.js`) so unit tests can cover key escaping,
 * record normalisation and ordering rules without an assembled kernel.
 */

/** DSH preset of work sessions (00-FREEZE R6). */
export const WORK_PRESET = 'mychat-work'

export const DEFAULT_CHAT_GLOBAL = Object.freeze({
  schemaVersion: 1 as const,
  active: { work: null, chat: null },
  pinnedOrder: [] as string[],
  archivedOrder: [] as string[],
  updatedAt: null as string | null,
})

// ── key escape (identical to kernel-migrate src/util.ts k()/unk(); 02 §4 `k()`) ───────────────────

export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') {
      out += ch
    } else {
      out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
    }
  }
  return out
}

export function unk(escaped: string): string {
  let out = ''
  for (let i = 0; i < escaped.length; i += 1) {
    if (escaped[i] === '_' && i + 5 <= escaped.length && /^[0-9A-F]{4}$/.test(escaped.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(escaped.slice(i + 1, i + 5), 16))
      i += 4
    } else {
      out += escaped[i]!
    }
  }
  return out
}

/** Per-record table keys (02 §4.4 / §4.11 / §4.12). */
export function conversationKey(sessionId: string): string {
  return k(sessionId)
}
export function projectKey(name: string): string {
  return k(name)
}
export function bookmarkKey(messageId: string): string {
  return k(messageId)
}
export function recordKey(id: string): string {
  return k(id)
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * Build/merge one `mychat_chat.conversations` record (02 §4.4). Missing fields take their legacy
 * defaults; fields of a previously stored record survive; unknown fields pass through untouched.
 * A brand-new 0.6.0 work session needs only `{ id }` (`legacyId` / `legacy` are optional).
 */
export function normalizeChatRecord(input: Record<string, any>, existing: Record<string, any> | undefined, nowIso: string): Record<string, any> {
  const base = existing ?? {}
  const merged: Record<string, any> = { ...base, ...input, kind: 'work' }
  merged.id = asString(merged.id)
  merged.title = asString(merged.title)
  const workMode = asString(merged.workMode, 'work')
  merged.workMode = workMode === '' ? 'work' : workMode
  merged.modelName = asString(merged.modelName)
  merged.characterId = asString(merged.characterId)
  merged.personaId = asString(merged.personaId)
  merged.summary = asString(merged.summary)
  merged.summaryMsgCount = asNumber(merged.summaryMsgCount, 0)
  const createdAt = asString(merged.createdAt)
  merged.createdAt = createdAt === '' ? asString(base.createdAt, nowIso) : createdAt
  const updatedAt = typeof input.updatedAt === 'string' && input.updatedAt !== '' ? input.updatedAt : nowIso
  merged.updatedAt = updatedAt
  merged.pinned = merged.pinned === true
  merged.archived = merged.archived === true
  merged.project = typeof merged.project === 'string' && merged.project !== '' ? merged.project : null
  merged.messageCount = asNumber(merged.messageCount, 0)
  merged.agentPreset = asString(merged.agentPreset, WORK_PRESET) || WORK_PRESET
  return merged
}

/** Immutable order-array update: remove the id, append it at the end when `on` is true. */
export function updateOrder(order: readonly string[], id: string, on: boolean): string[] {
  const next = order.filter(item => item !== id)
  if (on) next.push(id)
  return next
}

/** Next project order value (append at the end of the existing sort order). */
export function nextProjectOrder(projects: ReadonlyArray<{ name: string; order?: unknown }>, excludeName?: string): number {
  let max = -1
  for (const p of projects) {
    if (excludeName !== undefined && p.name === excludeName) continue
    if (typeof p.order === 'number' && Number.isFinite(p.order) && p.order > max) max = p.order
  }
  return max + 1
}

/** Sort projects by order then name (stable, locale-independent). */
export function sortProjects<T extends { name: string; order?: unknown }>(projects: readonly T[]): T[] {
  return [...projects].sort((a, b) => {
    const ao = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER
    const bo = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER
    if (ao !== bo) return ao - bo
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
}

/** Validate a `kbIds` list for `conv_kb`. Returns the normalised list or throws TypeError. */
export function normalizeKbIds(kbIds: unknown): string[] {
  if (!Array.isArray(kbIds) || kbIds.some(id => typeof id !== 'string')) throw new TypeError('kbIds 必须是字符串数组')
  return [...new Set(kbIds as string[])]
}

/** Structural shallow-merge patch with a guard that `patch` is a plain object. */
export function requirePatch(patch: unknown, what = 'patch'): Record<string, any> {
  if (!isPlainObject(patch)) throw new TypeError(`${what} 必须是对象`)
  return patch
}

/** Migrated tavern/sim conversation records keep `id` = legacy id; `sessionId` is the domain key. */
export function normalizeDomainConversation(record: Record<string, any>, sessionId: string): Record<string, any> {
  const { sessionId: _ignored, ...rest } = record
  const out: Record<string, any> = { ...rest }
  if (typeof out.id !== 'string' || out.id === '') out.id = sessionId
  return out
}
