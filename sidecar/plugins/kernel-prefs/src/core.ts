/**
 * @mychat/kernel-prefs — dependency-free core for the `prefs` namespace (00-FREEZE R17, §5.1 #17/#15, §5.2 #6).
 *
 * New-shell preferences live in the single-layout domain `mychat_shell` (table `shell`, one record under
 * key `default`):
 *   { spaceLayout, pinned[], recent[], keymap, layout, appearance, codePrefs, importedFromPrefsAt, … }
 *
 * One-time legacy import (R17): while `importedFromPrefsAt` is empty, `importLegacy()` reads the migrated
 * `mychat_prefs.prefs` snapshot (02 §4.15: `{ key, value, used }` per old localStorage key) and folds the
 * keys the new shell understands into `mychat_shell`, then stamps `importedFromPrefsAt`. After that the
 * shell is written only through `patchShell`; `mychat_prefs` stays readable as the legacy compat layer.
 *
 * All rules live here; `index.ts` only opens the two domains and exposes the Remote surface.
 */

export const PACKAGE = '@mychat/kernel-prefs'

/** Old localStorage keys the new shell can honour (02 §3.5 / R17; `used: true` in the migrated snapshot). */
export const SHELL_LEGACY_KEYS = [
  'category_shell_v1',
  'theme',
  'accentHue',
  'fontSize',
  'locale',
  'nav_panel',
  'sidebar_collapsed',
  'chat_convlist_collapsed',
] as const

export const MAX_PINNED = 9
export const MAX_RECENT = 12
export const THEME_PREFERENCES = ['light', 'dark', 'system'] as const
export const ACCENT_PRESETS = ['blue', 'cyan', 'purple', 'orange', 'green'] as const
export const FONT_SIZES = ['small', 'medium', 'large'] as const
export const SPACES = ['work', 'entertain'] as const

export type ThemePreference = (typeof THEME_PREFERENCES)[number]
export type AccentPreset = (typeof ACCENT_PRESETS)[number]
export type FontSizePreference = (typeof FONT_SIZES)[number]
export type ShellSpace = (typeof SPACES)[number]

export interface ShellAppearance {
  theme: ThemePreference
  accent: AccentPreset
  /** Legacy 0..360 accent rotation kept for the legacy compat layer; null when never set. */
  accentHue: number | null
  fontSize: FontSizePreference
  locale: 'zh' | 'en'
}

export interface ShellLayout {
  space: ShellSpace | null
  navPanel: string | null
  sidebarCollapsed: boolean
  chatConvlistCollapsed: boolean
  inspectorOpen: boolean
}

export interface ShellPrefs {
  spaceLayout: Record<string, unknown> | null
  pinned: string[]
  recent: string[]
  keymap: Record<string, string>
  layout: ShellLayout
  appearance: ShellAppearance
  codePrefs: Record<string, unknown> | null
  importedFromPrefsAt: string | null
  importedFromPrefs: { source: 'mychat_prefs'; at: string; keys: string[] } | null
  createdAt: string | null
  updatedAt: string | null
}

export interface LegacyPrefRecord {
  key: string
  value: string
  used: boolean
}

export interface KvTableLike<T = any> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void> | void
  delete(key: string): Promise<boolean> | boolean
  entries(): Iterable<[string, T]>
}

export interface GlobalLike<T = any> {
  get(): T
  set(value: T): Promise<void> | void
}

export interface PrefsTables {
  shell: KvTableLike<ShellPrefs>
  prefs: KvTableLike<LegacyPrefRecord>
  global: GlobalLike<{ schemaVersion: 1 }>
}

export const SHELL_RECORD_KEY = 'default'

/** Storage-domain key escaping (02 §4): `[A-Za-z0-9-]` verbatim, else `_<4 hex>` (same as kernel-migrate util.k). */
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

export function prefsError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.name = 'PrefsError'
  error.code = code
  return error
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Old accentHue (0..360 rotation) → accent preset (identical ranges to v0.5.0-era shell/prefs.ts accentFromHue). */
export function accentFromHue(hue: number | null | undefined): AccentPreset {
  if (typeof hue !== 'number' || !Number.isFinite(hue)) return 'blue'
  const h = ((hue % 360) + 360) % 360
  if (h >= 160 && h < 215) return 'cyan'
  if (h >= 215 && h < 300) return 'blue'
  if (h >= 300 && h < 350) return 'purple'
  if (h >= 350 || h < 30) return 'orange'
  if (h >= 30 && h < 160) return 'green'
  return 'blue'
}

export function normalizeLocale(raw: string | null | undefined): 'zh' | 'en' {
  if (typeof raw !== 'string') return 'zh'
  const lower = raw.trim().toLowerCase()
  if (lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_')) return 'en'
  return 'zh'
}

export function defaultShellPrefs(): ShellPrefs {
  return {
    spaceLayout: null,
    pinned: [],
    recent: [],
    keymap: {},
    layout: { space: null, navPanel: null, sidebarCollapsed: false, chatConvlistCollapsed: false, inspectorOpen: false },
    appearance: { theme: 'system', accent: 'blue', accentHue: null, fontSize: 'medium', locale: 'zh' },
    codePrefs: null,
    importedFromPrefsAt: null,
    importedFromPrefs: null,
    createdAt: null,
    updatedAt: null,
  }
}

/** Coerce a stored record onto the full ShellPrefs shape (unknown persisted fields are dropped: new-shell strict schema). */
export function normalizeShellPrefs(raw: unknown): ShellPrefs {
  const base = defaultShellPrefs()
  if (!isPlainObject(raw)) return base
  const appearance = isPlainObject(raw.appearance) ? raw.appearance : {}
  const layout = isPlainObject(raw.layout) ? raw.layout : {}
  const theme = (THEME_PREFERENCES as readonly string[]).includes(appearance.theme) ? (appearance.theme as ThemePreference) : base.appearance.theme
  const accent = (ACCENT_PRESETS as readonly string[]).includes(appearance.accent) ? (appearance.accent as AccentPreset) : base.appearance.accent
  const fontSize = (FONT_SIZES as readonly string[]).includes(appearance.fontSize) ? (appearance.fontSize as FontSizePreference) : base.appearance.fontSize
  const accentHue = typeof appearance.accentHue === 'number' && Number.isFinite(appearance.accentHue) ? appearance.accentHue : null
  const space = (SPACES as readonly string[]).includes(layout.space) ? (layout.space as ShellSpace) : null
  return {
    spaceLayout: isPlainObject(raw.spaceLayout) ? raw.spaceLayout : null,
    pinned: Array.isArray(raw.pinned) ? raw.pinned.filter((v: unknown): v is string => typeof v === 'string').slice(0, MAX_PINNED) : [],
    recent: Array.isArray(raw.recent) ? raw.recent.filter((v: unknown): v is string => typeof v === 'string').slice(0, MAX_RECENT) : [],
    keymap: isPlainObject(raw.keymap)
      ? Object.fromEntries(Object.entries(raw.keymap).filter(([, v]) => typeof v === 'string')) as Record<string, string>
      : {},
    layout: {
      space,
      navPanel: typeof layout.navPanel === 'string' ? layout.navPanel : null,
      sidebarCollapsed: layout.sidebarCollapsed === true,
      chatConvlistCollapsed: layout.chatConvlistCollapsed === true,
      inspectorOpen: layout.inspectorOpen === true,
    },
    appearance: { theme, accent, accentHue, fontSize, locale: appearance.locale === 'en' ? 'en' : 'zh' },
    codePrefs: isPlainObject(raw.codePrefs) ? raw.codePrefs : null,
    importedFromPrefsAt: typeof raw.importedFromPrefsAt === 'string' ? raw.importedFromPrefsAt : null,
    importedFromPrefs: isPlainObject(raw.importedFromPrefs) && Array.isArray(raw.importedFromPrefs.keys)
      ? {
          source: 'mychat_prefs',
          at: typeof raw.importedFromPrefs.at === 'string' ? raw.importedFromPrefs.at : '',
          keys: raw.importedFromPrefs.keys.filter((v: unknown): v is string => typeof v === 'string'),
        }
      : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  }
}

function normalizeStringList(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value)) throw prefsError('prefs/invalid-' + field, `${field} must be an array of strings`)
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > 120) throw prefsError('prefs/invalid-' + field, `${field} entries must be non-empty strings (≤120 chars)`)
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  if (out.length > max) throw prefsError('prefs/invalid-' + field, `${field} allows at most ${max} entries (got ${out.length})`)
  return out
}

/** Apply a validated patch onto a shell record (returns a new record; unknown keys are rejected). */
export function applyShellPatch(current: ShellPrefs, patch: unknown, now: string): ShellPrefs {
  if (!isPlainObject(patch)) throw prefsError('prefs/invalid-patch', 'patch must be an object')
  const next: ShellPrefs = JSON.parse(JSON.stringify(current))
  const allowed = new Set(['spaceLayout', 'pinned', 'recent', 'keymap', 'layout', 'appearance', 'codePrefs'])
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) throw prefsError('prefs/unknown-field', `unknown shell pref field "${key}"`)
  }
  if ('spaceLayout' in patch) {
    if (patch.spaceLayout !== null && !isPlainObject(patch.spaceLayout)) throw prefsError('prefs/invalid-space-layout', 'spaceLayout must be an object or null')
    next.spaceLayout = patch.spaceLayout === null ? null : JSON.parse(JSON.stringify(patch.spaceLayout))
  }
  if ('pinned' in patch) next.pinned = normalizeStringList(patch.pinned, 'pinned', MAX_PINNED)
  if ('recent' in patch) next.recent = normalizeStringList(patch.recent, 'recent', MAX_RECENT)
  if ('keymap' in patch) {
    if (!isPlainObject(patch.keymap)) throw prefsError('prefs/invalid-keymap', 'keymap must be an object of string → combo string')
    const keymap: Record<string, string> = {}
    for (const [id, combo] of Object.entries(patch.keymap)) {
      if (typeof combo !== 'string' || combo.length === 0 || combo.length > 64) throw prefsError('prefs/invalid-keymap', `keymap["${id}"] must be a non-empty combo string (≤64 chars)`)
      keymap[id] = combo
    }
    next.keymap = keymap
  }
  if ('layout' in patch) {
    if (!isPlainObject(patch.layout)) throw prefsError('prefs/invalid-layout', 'layout must be an object')
    for (const key of Object.keys(patch.layout)) {
      if (!['space', 'navPanel', 'sidebarCollapsed', 'chatConvlistCollapsed', 'inspectorOpen'].includes(key)) {
        throw prefsError('prefs/unknown-field', `unknown layout field "${key}"`)
      }
    }
    const l = patch.layout
    if ('space' in l) {
      if (l.space !== null && !(SPACES as readonly string[]).includes(l.space)) throw prefsError('prefs/invalid-layout', `layout.space must be one of ${SPACES.join('|')} or null`)
      next.layout.space = l.space
    }
    if ('navPanel' in l) {
      if (l.navPanel !== null && (typeof l.navPanel !== 'string' || l.navPanel.length > 80)) throw prefsError('prefs/invalid-layout', 'layout.navPanel must be a string (≤80 chars) or null')
      next.layout.navPanel = l.navPanel
    }
    for (const flag of ['sidebarCollapsed', 'chatConvlistCollapsed', 'inspectorOpen'] as const) {
      if (flag in l) {
        if (typeof l[flag] !== 'boolean') throw prefsError('prefs/invalid-layout', `layout.${flag} must be a boolean`)
        next.layout[flag] = l[flag]
      }
    }
  }
  if ('appearance' in patch) {
    if (!isPlainObject(patch.appearance)) throw prefsError('prefs/invalid-appearance', 'appearance must be an object')
    for (const key of Object.keys(patch.appearance)) {
      if (!['theme', 'accent', 'accentHue', 'fontSize', 'locale'].includes(key)) {
        throw prefsError('prefs/unknown-field', `unknown appearance field "${key}"`)
      }
    }
    const a = patch.appearance
    if ('theme' in a) {
      if (!(THEME_PREFERENCES as readonly string[]).includes(a.theme)) throw prefsError('prefs/invalid-appearance', `appearance.theme must be one of ${THEME_PREFERENCES.join('|')}`)
      next.appearance.theme = a.theme
    }
    if ('accent' in a) {
      if (!(ACCENT_PRESETS as readonly string[]).includes(a.accent)) throw prefsError('prefs/invalid-appearance', `appearance.accent must be one of ${ACCENT_PRESETS.join('|')}`)
      next.appearance.accent = a.accent
    }
    if ('accentHue' in a) {
      if (a.accentHue !== null && (typeof a.accentHue !== 'number' || !Number.isFinite(a.accentHue))) throw prefsError('prefs/invalid-appearance', 'appearance.accentHue must be a finite number or null')
      next.appearance.accentHue = a.accentHue === null ? null : ((a.accentHue % 360) + 360) % 360
    }
    if ('fontSize' in a) {
      if (!(FONT_SIZES as readonly string[]).includes(a.fontSize)) throw prefsError('prefs/invalid-appearance', `appearance.fontSize must be one of ${FONT_SIZES.join('|')}`)
      next.appearance.fontSize = a.fontSize
    }
    if ('locale' in a) {
      if (a.locale !== 'zh' && a.locale !== 'en') throw prefsError('prefs/invalid-appearance', 'appearance.locale must be "zh" or "en"')
      next.appearance.locale = a.locale
    }
  }
  if ('codePrefs' in patch) {
    if (patch.codePrefs !== null && !isPlainObject(patch.codePrefs)) throw prefsError('prefs/invalid-code-prefs', 'codePrefs must be an object or null')
    next.codePrefs = patch.codePrefs === null ? null : JSON.parse(JSON.stringify(patch.codePrefs))
  }
  next.updatedAt = now
  if (next.createdAt === null) next.createdAt = now
  return next
}

/**
 * Fold the migrated `mychat_prefs` records into a shell record (R17). Pure: returns the new shell and the
 * legacy keys that were honoured. Only keys outside {@link SHELL_LEGACY_KEYS} are ignored (they stay in the
 * `mychat_prefs` snapshot as archive).
 */
export function foldLegacyPrefs(
  current: ShellPrefs,
  legacyRecords: Iterable<LegacyPrefRecord>,
  now: string
): { shell: ShellPrefs; keys: string[] } {
  const legacy = new Map<string, string>()
  for (const record of legacyRecords) {
    if (isPlainObject(record) && typeof record.key === 'string' && typeof record.value === 'string') legacy.set(record.key, record.value)
  }
  const next: ShellPrefs = JSON.parse(JSON.stringify(current))
  const keys: string[] = []
  const take = (key: string): string | undefined => {
    const value = legacy.get(key)
    if (value === undefined) return undefined
    keys.push(key)
    return value
  }
  const rawLayout = take('category_shell_v1')
  if (rawLayout !== undefined) {
    try {
      const parsed = JSON.parse(rawLayout)
      if (isPlainObject(parsed)) next.spaceLayout = parsed
    } catch {
      /* corrupt legacy JSON: ignored, archived in mychat_prefs + raw legacy records */
    }
  }
  const rawTheme = take('theme')
  if (rawTheme !== undefined && (THEME_PREFERENCES as readonly string[]).includes(rawTheme)) next.appearance.theme = rawTheme as ThemePreference
  const rawHue = take('accentHue')
  if (rawHue !== undefined) {
    const hue = Number(rawHue)
    if (Number.isFinite(hue)) {
      const normalized = ((hue % 360) + 360) % 360
      next.appearance.accentHue = normalized
      next.appearance.accent = accentFromHue(normalized)
    }
  }
  const rawFont = take('fontSize')
  if (rawFont !== undefined && (FONT_SIZES as readonly string[]).includes(rawFont)) next.appearance.fontSize = rawFont as FontSizePreference
  const rawLocale = take('locale')
  if (rawLocale !== undefined) next.appearance.locale = normalizeLocale(rawLocale)
  const rawNav = take('nav_panel')
  if (rawNav !== undefined && rawNav.length > 0) next.layout.navPanel = rawNav
  const rawSidebar = take('sidebar_collapsed')
  if (rawSidebar !== undefined) next.layout.sidebarCollapsed = rawSidebar === '1' || rawSidebar === 'true'
  const rawConv = take('chat_convlist_collapsed')
  if (rawConv !== undefined) next.layout.chatConvlistCollapsed = rawConv === '1' || rawConv === 'true'

  next.importedFromPrefsAt = now
  next.importedFromPrefs = { source: 'mychat_prefs', at: now, keys }
  next.updatedAt = now
  if (next.createdAt === null) next.createdAt = now
  return { shell: next, keys }
}

/** Legacy compat layer: the string an old v0.5 consumer of `key` would have read from localStorage. */
export function legacyCompatValue(shell: ShellPrefs, legacyRecords: Iterable<LegacyPrefRecord>, key: string): string | null {
  const legacy = new Map<string, string>()
  for (const record of legacyRecords) {
    if (isPlainObject(record) && typeof record.key === 'string' && typeof record.value === 'string') legacy.set(record.key, record.value)
  }
  // Before the one-time import has run, mychat_shell holds only defaults: old consumers keep reading the
  // migrated snapshot's values. After the import stamp, mychat_shell is authoritative.
  if (shell.importedFromPrefsAt === null) {
    const raw = legacy.get(key)
    if (raw !== undefined) return raw
  }
  switch (key) {
    case 'theme':
      return shell.appearance.theme
    case 'accentHue':
      return shell.appearance.accentHue !== null ? String(shell.appearance.accentHue) : legacy.get('accentHue') ?? null
    case 'fontSize':
      return shell.appearance.fontSize
    case 'locale':
      return shell.appearance.locale
    case 'nav_panel':
      return shell.layout.navPanel ?? legacy.get('nav_panel') ?? null
    case 'sidebar_collapsed':
      return shell.layout.sidebarCollapsed ? '1' : '0'
    case 'chat_convlist_collapsed':
      return shell.layout.chatConvlistCollapsed ? '1' : '0'
    case 'category_shell_v1':
      return shell.spaceLayout !== null ? JSON.stringify(shell.spaceLayout) : legacy.get('category_shell_v1') ?? null
    default:
      return legacy.get(key) ?? null
  }
}

export interface PrefsCore {
  getShell(): Promise<ShellPrefs>
  patchShell(patch: unknown): Promise<ShellPrefs>
  /** One-shot import from `mychat_prefs` (R17). Idempotent and serialized against concurrent calls. */
  importLegacy(): Promise<{ imported: boolean; alreadyImported: boolean; importedAt: string; keys: string[]; shell: ShellPrefs }>
  listLegacyPrefs(): Promise<LegacyPrefRecord[]>
  getLegacyPref(key: string): Promise<string | null>
  /** Legacy compat layer: effective values for all 8 shell legacy keys shaped like the old localStorage strings. */
  getLegacyShell(): Promise<Record<string, string | null>>
}

export function createPrefsCore(tables: PrefsTables, clock: () => string = () => new Date().toISOString()): PrefsCore {
  const { shell, prefs } = tables
  let tail: Promise<unknown> = Promise.resolve()
  const serialize = <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job, job)
    tail = run.then(() => undefined, () => undefined)
    return run
  }
  const readShell = (): ShellPrefs => normalizeShellPrefs(shell.get(SHELL_RECORD_KEY))
  const legacyRecords = (): LegacyPrefRecord[] => {
    const out: LegacyPrefRecord[] = []
    for (const [, record] of prefs.entries()) {
      if (isPlainObject(record) && typeof record.key === 'string') out.push({ key: record.key, value: typeof record.value === 'string' ? record.value : '' , used: record.used === true })
    }
    out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    return out
  }

  return {
    async getShell() {
      return readShell()
    },

    patchShell(patch) {
      return serialize(async () => {
        const next = applyShellPatch(readShell(), patch, clock())
        await shell.put(SHELL_RECORD_KEY, next)
        return next
      })
    },

    importLegacy() {
      return serialize(async () => {
        const current = readShell()
        if (current.importedFromPrefsAt !== null) {
          return {
            imported: false,
            alreadyImported: true,
            importedAt: current.importedFromPrefsAt,
            keys: current.importedFromPrefs?.keys ?? [],
            shell: current,
          }
        }
        const now = clock()
        const folded = foldLegacyPrefs(current, legacyRecords(), now)
        await shell.put(SHELL_RECORD_KEY, folded.shell)
        return { imported: true, alreadyImported: false, importedAt: now, keys: folded.keys, shell: folded.shell }
      })
    },

    async listLegacyPrefs() {
      return legacyRecords()
    },

    async getLegacyPref(key) {
      if (typeof key !== 'string' || key.length === 0) throw prefsError('prefs/invalid-key', 'key must be a non-empty string')
      return legacyCompatValue(readShell(), legacyRecords(), key)
    },

    async getLegacyShell() {
      const current = readShell()
      const records = legacyRecords()
      const out: Record<string, string | null> = {}
      for (const key of SHELL_LEGACY_KEYS) out[key] = legacyCompatValue(current, records, key)
      return out
    },
  }
}
