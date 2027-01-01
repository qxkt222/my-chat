/**
 * @mychat/kernel-presets — pure core (no DSH/IO imports; unit-testable on its own).
 *
 * `presets` ns authority (00-FREEZE R14):
 *   - `mychat_settings` records (single layout): the four frozen preset keys
 *     `regex_rules`, `model_wrappers`, `presets`, `tavern_assistant` (02 §4.2 `{kind:'plain',value}`
 *     | `{kind:'secret',ref,present,locked?}` | `{kind:'moved',to}`), plus generic plain-text
 *     settings access for the settings panel.
 *   - `v6/files/presets/*.json` files (PromptPreset files + roster-index.json; 02 §3.4).
 *   - DSH `tokenMeter` usage (cacheReadTokens / cacheWriteTokens totals per session).
 */

export const PACKAGE = '@mychat/kernel-presets'

/** The four frozen preset-panel settings keys (R14 / 04-waves W5-C). */
export const PRESET_SETTING_KEYS = ['regex_rules', 'model_wrappers', 'presets', 'tavern_assistant'] as const
export type PresetSettingKey = (typeof PRESET_SETTING_KEYS)[number]

export const ROSTER_INDEX_FILE = 'roster-index.json'
export const MAX_SETTING_KEY_LENGTH = 256
export const MAX_PRESET_FILE_BYTES = 2 * 1024 * 1024
const PRESET_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/

/** Structured, wire-code-carrying failure raised by the pure/file layers (mapped to RemoteError). */
export class PresetsError extends Error {
  readonly code: string
  readonly details: Record<string, unknown>
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'PresetsError'
    this.code = code
    this.details = details
  }
}

export function presetsError(code: string, message: string, details: Record<string, unknown> = {}): PresetsError {
  return new PresetsError(code, message, details)
}

// ── settings keys / values ──────────────────────────────────────────────────────────────────────

/**
 * 02 C3 `k()` escape shared with kernel-migrate (`kernel-migrate/src/util.ts:k`): the settings table
 * stores every record under the escaped key — `[0-9A-Za-z-]` kept, anything else → `_XXXX`
 * (e.g. `regex_rules` → `regex_005frules`, `active_model#chat` → `active_005Fmodel_0023chat`).
 * The Remote surface speaks logical (unescaped) keys and escapes only at the table boundary.
 */
export function escapeSettingKey(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') {
      out += ch
    } else {
      out += `_${code.toString(16).toUpperCase().padStart(4, '0')}`
    }
  }
  return out
}

/** Inverse of {@link escapeSettingKey} (kernel-migrate `unk`): `_XXXX` → the UTF-16 code unit. */
export function unescapeSettingKey(escaped: string): string {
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

export function isPresetSettingKey(key: unknown): key is PresetSettingKey {
  return typeof key === 'string' && (PRESET_SETTING_KEYS as readonly string[]).includes(key)
}

/** Validate a settings key: non-empty, ≤256 chars, no control characters, no padding whitespace. */
export function validateSettingKey(key: unknown): string {
  if (typeof key !== 'string' || key.length === 0) throw presetsError('presets/invalid-key', 'setting key must be a non-empty string')
  if (key.length > MAX_SETTING_KEY_LENGTH) throw presetsError('presets/invalid-key', `setting key is longer than ${MAX_SETTING_KEY_LENGTH} characters`)
  if (key !== key.trim()) throw presetsError('presets/invalid-key', 'setting key must not have leading or trailing whitespace')
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) throw presetsError('presets/invalid-key', 'setting key must not contain control characters')
  }
  return key
}

/**
 * The four preset keys hold JSON text (arrays/objects) exactly like v0.5.0 (`JSON.stringify(rules)`);
 * an empty string clears the key. Reject invalid JSON before it can poison the panel loaders.
 */
export function validateSettingValue(key: string, value: unknown): string {
  if (typeof value !== 'string') throw presetsError('presets/invalid-argument', 'setting value must be a string')
  if (isPresetSettingKey(key) && value.trim() !== '') {
    try {
      JSON.parse(value)
    } catch (error) {
      throw presetsError('presets/invalid-json', `setting "${key}" must be valid JSON text: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return value
}

export interface SettingView {
  key: string
  kind: 'plain' | 'secret' | 'moved' | 'missing'
  value: string | null
  present: boolean
  locked: boolean
  to: string | null
}

/** Project one stored settings record into the wire view (secret values never exist here — only refs). */
export function viewOfSetting(key: string, record: any): SettingView {
  if (!record || typeof record !== 'object') {
    return { key, kind: 'missing', value: null, present: false, locked: false, to: null }
  }
  switch (record.kind) {
    case 'plain':
      return { key, kind: 'plain', value: typeof record.value === 'string' ? record.value : '', present: true, locked: false, to: null }
    case 'secret':
      return { key, kind: 'secret', value: null, present: record.present === true, locked: record.locked === true, to: null }
    case 'moved':
      return { key, kind: 'moved', value: null, present: false, locked: false, to: typeof record.to === 'string' ? record.to : null }
    default:
      return { key, kind: 'missing', value: null, present: false, locked: false, to: null }
  }
}

/** Sort settings entries by key (code-unit order). */
export function sortSettingsEntries(entries: Array<{ key: string; kind: string }>): Array<{ key: string; kind: string }> {
  return [...entries].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

// ── preset files ────────────────────────────────────────────────────────────────────────────────

/** Validate a preset file name (basename only, `*.json`, no separators or `..`). */
export function validatePresetFileName(name: unknown): string {
  if (typeof name !== 'string' || name.length === 0) throw presetsError('presets/invalid-file-name', 'file name must be a non-empty string')
  if (name.includes('/') || name.includes('\\') || name.includes('..') || name !== name.trim()) {
    throw presetsError('presets/invalid-file-name', `file name ${JSON.stringify(name)} must be a plain basename without path segments`)
  }
  if (!PRESET_FILE_RE.test(name)) throw presetsError('presets/invalid-file-name', `file name ${JSON.stringify(name)} must match [A-Za-z0-9][A-Za-z0-9._-]*.json`)
  return name
}

export interface PresetFileSummary {
  id: string | null
  name: string | null
  description: string | null
  enabled: boolean
  group: string | null
  order: number | null
}

/** Summarise a parsed PromptPreset / roster index for the file list (lenient: arbitrary JSON yields nulls). */
export function summarizePresetJson(parsed: unknown): PresetFileSummary {
  const obj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  return {
    id: typeof obj.id === 'string' ? obj.id : null,
    name: typeof obj.name === 'string' ? obj.name : null,
    description: typeof obj.description === 'string' ? obj.description : null,
    enabled: obj.enabled === true,
    group: typeof obj.group === 'string' && obj.group !== '' ? obj.group : null,
    order: typeof obj.order === 'number' && Number.isFinite(obj.order) ? obj.order : null,
  }
}

export function presetFileKind(name: string): 'roster-index' | 'preset' | 'other' {
  if (name === ROSTER_INDEX_FILE) return 'roster-index'
  return 'preset'
}

// ── token usage (DSH token-meter projection values) ─────────────────────────────────────────────

export interface UsageTotals {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export function zeroTotals(): UsageTotals {
  return { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

function nonNegInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

/** Normalise a `tokenUsage` projection value (wire view `state.totals`) into safe non-negative ints. */
export function normalizeUsageTotals(raw: unknown): UsageTotals {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    uncachedInputTokens: nonNegInt(obj.uncachedInputTokens),
    outputTokens: nonNegInt(obj.outputTokens),
    cacheReadTokens: nonNegInt(obj.cacheReadTokens),
    cacheWriteTokens: nonNegInt(obj.cacheWriteTokens),
  }
}

export function addTotals(target: UsageTotals, add: UsageTotals): UsageTotals {
  target.uncachedInputTokens += add.uncachedInputTokens
  target.outputTokens += add.outputTokens
  target.cacheReadTokens += add.cacheReadTokens
  target.cacheWriteTokens += add.cacheWriteTokens
  return target
}

export function totalTokensOf(totals: UsageTotals): number {
  return totals.uncachedInputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
}

/** Prompt-side cache hit rate: cacheRead / (uncachedInput + cacheRead + cacheWrite); null when no prompt tokens. */
export function cacheHitRate(totals: UsageTotals): number | null {
  const prompt = totals.uncachedInputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
  if (prompt <= 0) return null
  return Math.round((totals.cacheReadTokens / prompt) * 10000) / 10000
}

/** Extract pressure readings from a `contextPressure` projection value (fields optional). */
export function pressureOf(raw: unknown): { pressureTokens: number | null; contextWindow: number | null } {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const pressure = typeof obj.pressureTokens === 'number' && Number.isFinite(obj.pressureTokens) && obj.pressureTokens >= 0 ? Math.trunc(obj.pressureTokens) : null
  const contextWindow = typeof obj.contextWindow === 'number' && Number.isFinite(obj.contextWindow) && obj.contextWindow > 0 ? Math.trunc(obj.contextWindow) : null
  return { pressureTokens: pressure, contextWindow }
}
