/**
 * Search config model: defaults, tolerant parse from the `mychat_settings` plain records (legacy `search_*`
 * keys), patch validation and the mapping to settings writes / vault refs. Pure module.
 */
import { JUMP_ENGINE_IDS, normalizeCustomEngines, parseCustomEngines } from './engines'
import type { CustomEngine } from './engines'
import { DEFAULT_MAX_RESULTS, MAX_RESULTS_LIMIT, SEARCH_PROVIDER_IDS, getSearchProvider, SEARXNG_PASSWORD_REF } from './providers'

export interface SearchConfig {
  provider: string
  mode: 'inline' | 'jump'
  searxngUrl: string
  searxngUsername: string
  searxngEngines: string
  engine: string
  customEngines: CustomEngine[]
  aiSummary: boolean
  maxResults: number
}

export const DEFAULT_SEARCH_CONFIG: Readonly<SearchConfig> = Object.freeze({
  provider: 'duckduckgo',
  mode: 'inline',
  searxngUrl: '',
  searxngUsername: '',
  searxngEngines: '',
  engine: 'bing',
  customEngines: [] as CustomEngine[],
  aiSummary: false,
  maxResults: DEFAULT_MAX_RESULTS,
})

/** Plain (non-secret) settings key names — unchanged from v0.5.0 so migrated records line up. */
export const SEARCH_PLAIN_SETTING_KEYS = {
  provider: 'search_provider',
  mode: 'search_mode',
  searxngUrl: 'search_searxng_url',
  searxngUsername: 'search_searxng_username',
  searxngEngines: 'search_searxng_engines',
  engine: 'search_engine',
  customEngines: 'search_custom_engines',
  aiSummary: 'search_ai_summary',
  maxResults: 'search_max_results',
} as const

export function clampMaxResults(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN
  if (!Number.isFinite(n)) return DEFAULT_MAX_RESULTS
  return Math.max(1, Math.min(MAX_RESULTS_LIMIT, Math.trunc(n)))
}

function isHttpOrEmpty(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return true
  return /^https?:\/\/[^\s]+$/iu.test(trimmed)
}

/** Build a SearchConfig from legacy settings strings (`search_*`); invalid values fall back to defaults. */
export function configFromSettings(get: (name: string) => string | undefined): SearchConfig {
  const providerRaw = (get(SEARCH_PLAIN_SETTING_KEYS.provider) ?? '').trim().toLowerCase()
  const provider = SEARCH_PROVIDER_IDS.includes(providerRaw) ? providerRaw : DEFAULT_SEARCH_CONFIG.provider
  const modeRaw = (get(SEARCH_PLAIN_SETTING_KEYS.mode) ?? '').trim().toLowerCase()
  const mode: SearchConfig['mode'] = modeRaw === 'jump' ? 'jump' : 'inline'
  const engineRaw = (get(SEARCH_PLAIN_SETTING_KEYS.engine) ?? '').trim()
  const custom = parseCustomEngines(get(SEARCH_PLAIN_SETTING_KEYS.customEngines) ?? '')
  const engine = JUMP_ENGINE_IDS.includes(engineRaw) || custom.some(e => e.id === engineRaw) ? engineRaw : DEFAULT_SEARCH_CONFIG.engine
  const aiRaw = (get(SEARCH_PLAIN_SETTING_KEYS.aiSummary) ?? '').trim().toLowerCase()
  const aiSummary = aiRaw === '1' || aiRaw === 'true'
  const urlRaw = (get(SEARCH_PLAIN_SETTING_KEYS.searxngUrl) ?? '').trim()
  return {
    provider,
    mode,
    searxngUrl: isHttpOrEmpty(urlRaw) ? urlRaw : '',
    searxngUsername: (get(SEARCH_PLAIN_SETTING_KEYS.searxngUsername) ?? '').trim(),
    searxngEngines: (get(SEARCH_PLAIN_SETTING_KEYS.searxngEngines) ?? '').trim(),
    engine,
    customEngines: custom,
    aiSummary,
    maxResults: clampMaxResults(get(SEARCH_PLAIN_SETTING_KEYS.maxResults)),
  }
}

export interface ConfigPatch {
  provider?: string
  mode?: string
  searxngUrl?: string
  searxngUsername?: string
  searxngEngines?: string
  engine?: string
  customEngines?: unknown
  aiSummary?: boolean
  maxResults?: number
}

export interface ValidatedConfig {
  config: SearchConfig
  /** Plain settings writes (only changed keys), keyed by settings name. */
  writes: Record<string, string>
}

/** Validate `patch` against `current`; throws Error with a readable message on invalid values. */
export function applyConfigPatch(current: SearchConfig, patch: ConfigPatch | null | undefined): ValidatedConfig {
  const next: SearchConfig = { ...current, customEngines: [...current.customEngines] }
  if (patch === null || patch === undefined || typeof patch !== 'object' || Array.isArray(patch)) {
    return { config: next, writes: {} }
  }
  if (patch.provider !== undefined) {
    const id = String(patch.provider).trim().toLowerCase()
    if (!SEARCH_PROVIDER_IDS.includes(id)) throw new Error(`不支持的搜索服务商: ${String(patch.provider)}`)
    next.provider = id
  }
  if (patch.mode !== undefined) {
    const mode = String(patch.mode).trim().toLowerCase()
    if (mode !== 'inline' && mode !== 'jump') throw new Error('mode 只能是 inline 或 jump')
    next.mode = mode
  }
  if (patch.maxResults !== undefined) {
    const n = Number(patch.maxResults)
    if (!Number.isFinite(n) || Math.trunc(n) !== n || n < 1 || n > MAX_RESULTS_LIMIT) {
      throw new Error(`maxResults 必须是 1..${MAX_RESULTS_LIMIT} 的整数`)
    }
    next.maxResults = n
  }
  if (patch.aiSummary !== undefined) {
    if (typeof patch.aiSummary !== 'boolean') throw new Error('aiSummary 必须是布尔值')
    next.aiSummary = patch.aiSummary
  }
  if (patch.searxngUrl !== undefined) {
    const url = String(patch.searxngUrl).trim()
    if (!isHttpOrEmpty(url)) throw new Error('SearXNG 实例地址必须以 http:// 或 https:// 开头')
    next.searxngUrl = url
  }
  if (patch.searxngUsername !== undefined) next.searxngUsername = String(patch.searxngUsername).trim()
  if (patch.searxngEngines !== undefined) next.searxngEngines = String(patch.searxngEngines).trim()
  if (patch.customEngines !== undefined) {
    const normalized = normalizeCustomEngines(patch.customEngines)
    if (normalized === null) throw new Error('自定义引擎格式无效（id 为小写字母数字_-，模板须含 {query} 且以 http(s):// 开头，最多 20 条）')
    next.customEngines = normalized
  }
  if (patch.engine !== undefined) {
    const id = String(patch.engine).trim()
    if (!JUMP_ENGINE_IDS.includes(id) && !next.customEngines.some(e => e.id === id)) throw new Error(`未知的跳转引擎: ${id}`)
    next.engine = id
  }
  const writes = diffWrites(current, next)
  return { config: next, writes }
}

function diffWrites(prev: SearchConfig, next: SearchConfig): Record<string, string> {
  const writes: Record<string, string> = {}
  const K = SEARCH_PLAIN_SETTING_KEYS
  if (prev.provider !== next.provider) writes[K.provider] = next.provider
  if (prev.mode !== next.mode) writes[K.mode] = next.mode
  if (prev.searxngUrl !== next.searxngUrl) writes[K.searxngUrl] = next.searxngUrl
  if (prev.searxngUsername !== next.searxngUsername) writes[K.searxngUsername] = next.searxngUsername
  if (prev.searxngEngines !== next.searxngEngines) writes[K.searxngEngines] = next.searxngEngines
  if (prev.engine !== next.engine) writes[K.engine] = next.engine
  if (JSON.stringify(prev.customEngines) !== JSON.stringify(next.customEngines)) {
    writes[K.customEngines] = JSON.stringify(next.customEngines)
  }
  if (prev.aiSummary !== next.aiSummary) writes[K.aiSummary] = next.aiSummary ? '1' : '0'
  if (prev.maxResults !== next.maxResults) writes[K.maxResults] = String(next.maxResults)
  return writes
}

/** A secret-ish patch key: a provider's `<id>_key` or `searxng_password`. */
export interface SecretTarget {
  patchKey: string
  settingName: string
  ref: string
}

export function secretTargets(): SecretTarget[] {
  const out: SecretTarget[] = []
  for (const meta of SEARCH_PROVIDERS_WITH_KEYS()) {
    out.push({ patchKey: `${meta.id}_key`, settingName: meta.keySetting as string, ref: meta.keyRef as string })
  }
  out.push({ patchKey: 'searxng_password', settingName: 'search_searxng_password', ref: SEARXNG_PASSWORD_REF })
  return out
}

function SEARCH_PROVIDERS_WITH_KEYS() {
  return SEARCH_PROVIDER_IDS.map(id => getSearchProvider(id)).filter(
    (meta): meta is NonNullable<ReturnType<typeof getSearchProvider>> & { keySetting: string; keyRef: string } =>
      meta !== undefined && meta.keySetting !== null && meta.keyRef !== null,
  )
}

export function resolveSecretTarget(patchKey: string): SecretTarget | null {
  return secretTargets().find(t => t.patchKey === patchKey) ?? null
}

/** Vault ref of a provider's API key (null for keyless providers). */
export function providerKeyRef(providerId: string): string | null {
  return getSearchProvider(providerId)?.keyRef ?? null
}
