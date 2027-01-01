/**
 * @mychat/kernel-scripts — dependency-free core (00-FREEZE FC-08 / FR-SCRIPT-1; 03 §6.4).
 *
 * Frozen vocabulary + limits + pure validation helpers for user JS macros:
 *   - hooks (5): chat.beforeSend, chat.afterResponse, command, event, workflow.step
 *   - permissions: llm | notes.read | notes.write | todo.write | storage | ui | net:fetch:<origin>
 *   - limits: timeout 2 s default / 10 s max, worker old-gen 64 MB, storage 256 KB per script,
 *     addContext 8 KB, hook output 64 KB, log ring 200 entries per script.
 *   - script storage key escaping, manifest/record normalisation, source transform for the vm sandbox.
 */
import { randomUUID } from 'node:crypto'

export const PACKAGE = '@mychat/kernel-scripts'
export const SERVICE = 'scripts'

/** Frozen hooks (FC-08, first version). Only-add. */
export const HOOKS = ['chat.beforeSend', 'chat.afterResponse', 'command', 'event', 'workflow.step'] as const

/** Static permission vocabulary (03 §6.4 `ctx` API). `net:fetch:<origin>` is parameterised. */
export const STATIC_PERMISSIONS = ['llm', 'notes.read', 'notes.write', 'todo.write', 'storage', 'ui'] as const
export const NET_FETCH_PREFIX = 'net:fetch:'

export const LIMITS = {
  /** Default per-invocation timeout (2 s) and the maximum a manifest may declare (10 s). */
  defaultTimeoutMs: 2000,
  maxTimeoutMs: 10_000,
  minTimeoutMs: 50,
  /** Worker old-generation heap cap (64 MB). */
  memoryMb: 64,
  /** Hard upper bound on a script source (256 KB). */
  maxSourceBytes: 262_144,
  /** Per-script KV budget (256 KB total, JSON-encoded). */
  storageBytes: 262_144,
  /** chat.beforeSend addContext / ui.setInput cap (8 KB each). */
  contextBytes: 8192,
  /** Hook result / command return text / workflow.step output cap (64 KB). */
  outputBytes: 65_536,
  /** Log ring per script. */
  logRing: 200,
  /** Logs kept per single invocation. */
  logsPerRun: 200,
  /** Max characters of one log line. */
  logMessageChars: 2000,
  /** ctx.http.fetch: 15 s, ≤ 1 MB response. */
  httpTimeoutMs: 15_000,
  httpMaxBytes: 1_048_576,
  /** Max characters of one storage key. */
  storageKeyChars: 256,
} as const

export const SCRIPT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
export const COMMAND_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/
export const STORAGE_KEY_RE = /^[A-Za-z0-9_.:-]{1,256}$/

export interface ScriptsError extends Error {
  code: string
  details: Record<string, unknown>
}

export function scriptsError(code: string, message: string, details: Record<string, unknown> = {}): ScriptsError {
  const error = new Error(message) as ScriptsError
  error.name = 'ScriptsError'
  error.code = code
  error.details = details
  return error
}

export function isScriptsError(error: unknown): error is ScriptsError {
  return error instanceof Error && (error as any).name === 'ScriptsError' && typeof (error as any).code === 'string'
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** `_XXXX` escape: anything outside [0-9A-Za-z-] → `_` + 4 hex digits (dsh-storage-json per-record safe key). */
export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') out += ch
    else out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/** Per-record key for `mychat_script_storage.kv`: `<scriptId>__<k(key)>` (scriptId never contains `_`). */
export function storageKey(scriptId: string, key: string): string {
  return `${scriptId}__${k(key)}`
}

export function storageKeyPrefix(scriptId: string): string {
  return `${scriptId}__`
}

/** Per-record key for `mychat_script_logs.logs`: `<scriptId>__<seq padded 6>` (ring order = key order). */
export function logKey(scriptId: string, seq: number): string {
  return `${scriptId}__${String(Math.max(0, Math.trunc(seq))).padStart(6, '0')}`
}

export function logKeyPrefix(scriptId: string): string {
  return `${scriptId}__`
}

export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/** Truncate to at most `maxBytes` UTF-8 bytes without splitting a surrogate pair. */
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

export function truncateChars(text: string, maxChars: number): string {
  if (typeof text !== 'string') return ''
  return text.length <= maxChars ? text : text.slice(0, maxChars - 1) + '…'
}

// ── permissions ────────────────────────────────────────────────────────────────────────────────

/** Normalise a `net:fetch:<origin>` permission to `net:fetch:<origin>` (scheme+host+port) or throw. */
export function normalizeNetPermission(value: string): string {
  if (!value.startsWith(NET_FETCH_PREFIX)) throw scriptsError('scripts/invalid-permission', `unknown permission ${JSON.stringify(value)}`)
  const raw = value.slice(NET_FETCH_PREFIX.length)
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw scriptsError('scripts/invalid-permission', `permission ${JSON.stringify(value)}: origin must be scheme://host[:port]`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw scriptsError('scripts/invalid-permission', `permission ${JSON.stringify(value)}: only http(s) origins are allowed`)
  if (url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw scriptsError('scripts/invalid-permission', `permission ${JSON.stringify(value)}: declare an origin only (no path/query/credentials)`)
  }
  const origin = url.origin
  if (url.protocol === 'http:') {
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
    if (!loopback) throw scriptsError('scripts/invalid-permission', `permission ${JSON.stringify(value)}: plain http is only allowed for loopback origins`)
  }
  return NET_FETCH_PREFIX + origin
}

export function normalizePermissions(input: unknown): string[] {
  if (input === undefined || input === null) return []
  if (!Array.isArray(input)) throw scriptsError('scripts/invalid-permission', 'permissions must be an array of strings')
  if (input.length > 64) throw scriptsError('scripts/invalid-permission', 'at most 64 permissions')
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of input) {
    if (typeof raw !== 'string' || raw.trim() === '') throw scriptsError('scripts/invalid-permission', 'permissions entries must be non-empty strings')
    const value = raw.trim()
    let canonical: string
    if ((STATIC_PERMISSIONS as readonly string[]).includes(value)) canonical = value
    else if (value.startsWith(NET_FETCH_PREFIX)) canonical = normalizeNetPermission(value)
    else throw scriptsError('scripts/invalid-permission', `unknown permission ${JSON.stringify(value)} (allowed: ${STATIC_PERMISSIONS.join(', ')}, ${NET_FETCH_PREFIX}<origin>)`)
    if (!seen.has(canonical)) {
      seen.add(canonical)
      out.push(canonical)
    }
  }
  return out
}

// ── manifest / record normalisation ────────────────────────────────────────────────────────────

function requireString(value: unknown, field: string, max: number, { allowEmpty = false } = {}): string {
  if (typeof value !== 'string') throw scriptsError('scripts/invalid-input', `${field} must be a string`)
  if (!allowEmpty && value.trim() === '') throw scriptsError('scripts/invalid-input', `${field} must be a non-empty string`)
  if (value.length > max) throw scriptsError('scripts/invalid-input', `${field} exceeds ${max} characters`)
  return value
}

/** Transform ESM script source into the body run inside the vm sandbox (default export → hook table). */
export function transformScriptSource(source: string): string {
  if (typeof source !== 'string') throw scriptsError('scripts/invalid-source', 'source must be a string')
  const normalised = source.replace(/\r\n/g, '\n')
  if (!/\bexport\s+default\b/.test(normalised)) throw scriptsError('scripts/invalid-source', 'script source must default-export a hook table: `export default { ... }`')
  let code = normalised.replace(/\bexport\s+default\b/, 'globalThis.__mychat_default__ =')
  // named top-level exports are plain declarations inside the wrapper
  code = code.replace(/^(\s*)export\s+(?=(async\s+function|function|const|let|var|class)\b)/gm, '$1')
  // any other `export` form (export { … }, export * from …, re-exports) is not supported by the restricted host
  if (/(^|[;{}])\s*export\s+(?:\{|default\b|\*)/m.test(code)) throw scriptsError('scripts/invalid-source', 'only `export default { ... }` and named declarations are supported in scripts')
  return code
}

export function normalizeScriptInput(input: unknown, nowIso: string, existing: Record<string, any> | null = null, newId: () => string = () => `script-${randomUUID().replace(/[^a-z0-9]/gi, '').slice(0, 10).toLowerCase()}`): { record: Record<string, any>; source: string } {
  if (!isPlainObject(input)) throw scriptsError('scripts/invalid-input', 'script input must be an object')
  const manifestRaw = isPlainObject(input.manifest) ? input.manifest : input
  const rawId = manifestRaw.id ?? existing?.id ?? input.id
  let id: string
  if (rawId === undefined || rawId === null || rawId === '') id = existing ? existing.id : newId()
  else if (typeof rawId === 'string' && SCRIPT_ID_RE.test(rawId)) id = rawId
  else throw scriptsError('scripts/invalid-input', `id must match ${SCRIPT_ID_RE}`)
  const schemaVersion = manifestRaw.schemaVersion ?? existing?.schemaVersion ?? 1
  if (schemaVersion !== 1) throw scriptsError('scripts/invalid-input', 'schemaVersion must be 1')
  const hooksRaw = manifestRaw.hooks ?? existing?.hooks
  if (!Array.isArray(hooksRaw) || hooksRaw.length === 0) throw scriptsError('scripts/invalid-input', `hooks must be a non-empty array of ${HOOKS.join(' | ')}`)
  const hooks: string[] = []
  for (const hook of hooksRaw) {
    if (typeof hook !== 'string' || !(HOOKS as readonly string[]).includes(hook)) throw scriptsError('scripts/invalid-input', `unknown hook ${JSON.stringify(hook)} (allowed: ${HOOKS.join(', ')})`)
    if (!hooks.includes(hook)) hooks.push(hook)
  }
  const permissions = normalizePermissions(manifestRaw.permissions ?? existing?.declaredPermissions ?? existing?.permissions ?? [])
  const timeoutRaw = manifestRaw.timeoutMs ?? existing?.timeoutMs ?? LIMITS.defaultTimeoutMs
  if (!Number.isInteger(timeoutRaw) || timeoutRaw < LIMITS.minTimeoutMs || timeoutRaw > LIMITS.maxTimeoutMs) {
    throw scriptsError('scripts/invalid-input', `timeoutMs must be an integer between ${LIMITS.minTimeoutMs} and ${LIMITS.maxTimeoutMs} (default ${LIMITS.defaultTimeoutMs}, max 10s)`)
  }
  let command: string | undefined
  const commandRaw = manifestRaw.command ?? existing?.command
  if (commandRaw !== undefined && commandRaw !== null && commandRaw !== '') {
    if (typeof commandRaw !== 'string' || !COMMAND_NAME_RE.test(commandRaw)) throw scriptsError('scripts/invalid-input', `command must match ${COMMAND_NAME_RE}`)
    command = commandRaw
  }
  if (hooks.includes('command') && command === undefined) {
    if (COMMAND_NAME_RE.test(id)) command = id
    else throw scriptsError('scripts/invalid-input', 'command-hook scripts need a `command` name (matching /^[A-Za-z][A-Za-z0-9_-]{0,31}$/)')
  }
  const entry = typeof manifestRaw.entry === 'string' && manifestRaw.entry.trim() !== '' ? manifestRaw.entry.trim() : (existing?.entry ?? 'index.js')
  if (entry !== 'index.js' && !/^[A-Za-z0-9_-]+\.js$/.test(entry)) throw scriptsError('scripts/invalid-input', 'entry must be a simple *.js file name')
  const sourceRaw = input.source ?? existing?.source
  if (typeof sourceRaw !== 'string' || sourceRaw.trim() === '') throw scriptsError('scripts/invalid-input', 'source (the script body) is required')
  if (byteLength(sourceRaw) > LIMITS.maxSourceBytes) throw scriptsError('scripts/invalid-input', `source exceeds ${LIMITS.maxSourceBytes} bytes`)
  transformScriptSource(sourceRaw) // validates the export shape early
  const enabledRaw = manifestRaw.enabled ?? input.enabled ?? existing?.enabled ?? true
  if (typeof enabledRaw !== 'boolean') throw scriptsError('scripts/invalid-input', 'enabled must be a boolean')
  const name = requireString(manifestRaw.name ?? existing?.name ?? id, 'name', 120)
  const version = requireString(manifestRaw.version ?? existing?.version ?? '1.0.0', 'version', 40)
  const descriptionRaw = manifestRaw.description ?? existing?.description ?? ''
  if (typeof descriptionRaw !== 'string') throw scriptsError('scripts/invalid-input', 'description must be a string')
  if (descriptionRaw.length > 2000) throw scriptsError('scripts/invalid-input', 'description exceeds 2000 characters')
  // Effective permissions: a save resets grants to the declared set; an update preserving declared set keeps grants.
  const sameDeclared = existing !== null && JSON.stringify(existing.declaredPermissions ?? []) === JSON.stringify(permissions)
  const effectivePermissions = sameDeclared ? (Array.isArray(existing!.permissions) ? existing!.permissions.filter((p: string) => permissions.includes(p)) : permissions) : permissions
  const eventsRaw = manifestRaw.events ?? existing?.events
  let events: string[] | undefined
  if (eventsRaw !== undefined && eventsRaw !== null) {
    if (!Array.isArray(eventsRaw) || eventsRaw.some((e: unknown) => typeof e !== 'string' || e.trim() === '')) throw scriptsError('scripts/invalid-input', 'events must be an array of event names')
    events = eventsRaw.map((e: string) => e.trim())
  }
  const record: Record<string, any> = {
    id,
    schemaVersion: 1,
    name,
    version,
    description: descriptionRaw,
    hooks,
    declaredPermissions: permissions,
    permissions: effectivePermissions,
    entry,
    timeoutMs: timeoutRaw,
    enabled: enabledRaw,
    installedAt: existing?.installedAt ?? nowIso,
    updatedAt: nowIso,
    sourceBytes: byteLength(sourceRaw),
    source: sourceRaw,
    ...(command !== undefined ? { command } : {}),
    ...(events !== undefined ? { events } : {}),
  }
  return { record, source: sourceRaw }
}

/** The command name a `command`-hook script answers to (`command` field, else its id). */
export function commandNameOf(record: Record<string, any>): string {
  return typeof record?.command === 'string' && record.command !== '' ? record.command : String(record?.id ?? '')
}

export function recordHasHook(record: Record<string, any>, hook: string): boolean {
  return Array.isArray(record?.hooks) && record.hooks.includes(hook)
}

/** Public view of a script record (source omitted unless `withSource`). */
export function scriptView(record: Record<string, any>, withSource = false): Record<string, any> {
  const { source, ...rest } = record
  return withSource ? { ...rest, source } : { ...rest, hasSource: typeof source === 'string' && source.length > 0 }
}

/** Trigger conditions for the `event` hook: optional `events` allowlist on the script record. */
export function eventHookWants(record: Record<string, any>, eventName: string): boolean {
  if (!recordHasHook(record, 'event')) return false
  if (!Array.isArray(record.events) || record.events.length === 0) return true
  return record.events.includes(eventName)
}

/** Merge a run's new log entries into a script's ring (oldest dropped, newest `ring` kept). */
export function mergeLogRing(existing: Array<{ seq: number; ts: string; level: string; message: string }>, incoming: Array<{ level: string; message: string; ts: string }>, ring: number = LIMITS.logRing): Array<{ seq: number; ts: string; level: string; message: string }> {
  const all = [...existing, ...incoming]
  all.sort((a, b) => a.seq - b.seq)
  return all.slice(Math.max(0, all.length - ring))
}

export const APP_EVENT = 'mychat/app-event'
