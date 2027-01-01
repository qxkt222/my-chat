/**
 * Translate config model: defaults, tolerant parse from legacy settings (`translate_engine`, `deepl_key`,
 * `libre_url`, `translate_proxy`, `translate_local_*`), patch validation and secret-target mapping. Pure.
 */
import { isTranslateEngine, TRANSLATE_ENGINE_IDS } from './engines'
import type { TranslateEngineId } from './engines'

export interface TranslateConfig {
  engine: TranslateEngineId
  libreUrl: string
  /** Optional HTTP proxy for public engines; stored for v0.5.0 compatibility (not applied by the Node host in 0.6.0). */
  proxyUrl: string
  localBaseUrl: string
  localModel: string
  localSystemPrompt: string
  localTemperature: number
  localTimeoutSecs: number
}

export const DEFAULT_LOCAL_TEMPERATURE = 0.3
export const DEFAULT_LOCAL_TIMEOUT_SECS = 120

export const DEFAULT_TRANSLATE_CONFIG: Readonly<TranslateConfig> = Object.freeze({
  engine: 'google',
  libreUrl: '',
  proxyUrl: '',
  localBaseUrl: '',
  localModel: '',
  localSystemPrompt: '',
  localTemperature: DEFAULT_LOCAL_TEMPERATURE,
  localTimeoutSecs: DEFAULT_LOCAL_TIMEOUT_SECS,
})

/** Legacy settings key names (unchanged so migrated `mychat_settings` records line up). */
export const TRANSLATE_SETTING_KEYS = {
  engine: 'translate_engine',
  deeplKey: 'deepl_key',
  libreUrl: 'libre_url',
  proxyUrl: 'translate_proxy',
  localBaseUrl: 'translate_local_url',
  localKey: 'translate_local_key',
  localModel: 'translate_local_model',
  localSystemPrompt: 'translate_local_prompt',
  localTemperature: 'translate_local_temperature',
  localTimeoutSecs: 'translate_local_timeout',
} as const

export interface SecretTarget {
  patchKey: string
  settingName: string
  ref: string
}

export const TRANSLATE_SECRET_TARGETS: readonly SecretTarget[] = Object.freeze([
  { patchKey: 'deepl_key', settingName: 'deepl_key', ref: 'MYCHAT_SETTING_DEEPL_KEY' },
  { patchKey: 'translate_local_key', settingName: 'translate_local_key', ref: 'MYCHAT_SETTING_TRANSLATE_LOCAL_KEY' },
] as const)

export function resolveSecretTarget(patchKey: string): SecretTarget | null {
  return TRANSLATE_SECRET_TARGETS.find(t => t.patchKey === patchKey) ?? null
}

function parseNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}

function isHttpOrEmpty(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return true
  return /^https?:\/\/[^\s]+$/iu.test(trimmed)
}

/** Build a TranslateConfig from the legacy setting strings; invalid values fall back to defaults. */
export function configFromSettings(get: (name: string) => string | undefined): TranslateConfig {
  const engineRaw = (get(TRANSLATE_SETTING_KEYS.engine) ?? '').trim().toLowerCase()
  const engine = isTranslateEngine(engineRaw) ? engineRaw : DEFAULT_TRANSLATE_CONFIG.engine
  const url = (get(TRANSLATE_SETTING_KEYS.libreUrl) ?? '').trim()
  const proxy = (get(TRANSLATE_SETTING_KEYS.proxyUrl) ?? '').trim()
  const localUrl = (get(TRANSLATE_SETTING_KEYS.localBaseUrl) ?? '').trim()
  const temperature = parseNumber(get(TRANSLATE_SETTING_KEYS.localTemperature), DEFAULT_LOCAL_TEMPERATURE)
  const timeout = parseNumber(get(TRANSLATE_SETTING_KEYS.localTimeoutSecs), DEFAULT_LOCAL_TIMEOUT_SECS)
  return {
    engine,
    libreUrl: isHttpOrEmpty(url) ? url : '',
    proxyUrl: isHttpOrEmpty(proxy) ? proxy : '',
    localBaseUrl: isHttpOrEmpty(localUrl) ? localUrl : '',
    localModel: (get(TRANSLATE_SETTING_KEYS.localModel) ?? '').trim(),
    localSystemPrompt: get(TRANSLATE_SETTING_KEYS.localSystemPrompt) ?? '',
    localTemperature: temperature >= 0 && temperature <= 2 ? temperature : DEFAULT_LOCAL_TEMPERATURE,
    localTimeoutSecs: Number.isInteger(timeout) && (timeout === 0 || (timeout >= 5 && timeout <= 600)) ? timeout : DEFAULT_LOCAL_TIMEOUT_SECS,
  }
}

export interface TranslateConfigPatch {
  engine?: string
  libreUrl?: string
  proxyUrl?: string
  localBaseUrl?: string
  localModel?: string
  localSystemPrompt?: string
  localTemperature?: number
  localTimeoutSecs?: number
}

/** Validate a config patch; returns the next config and only the changed plain settings writes. */
export function applyTranslateConfigPatch(current: TranslateConfig, patch: TranslateConfigPatch | null | undefined): { config: TranslateConfig; writes: Record<string, string> } {
  const next: TranslateConfig = { ...current }
  if (patch === null || patch === undefined || typeof patch !== 'object' || Array.isArray(patch)) return { config: next, writes: {} }
  if (patch.engine !== undefined) {
    const engine = String(patch.engine).trim().toLowerCase()
    if (!isTranslateEngine(engine)) throw new Error(`不支持的翻译引擎: ${String(patch.engine)}（可选 ${TRANSLATE_ENGINE_IDS.join('/')}）`)
    next.engine = engine
  }
  for (const key of ['libreUrl', 'proxyUrl', 'localBaseUrl'] as const) {
    if (patch[key] === undefined) continue
    const value = String(patch[key]).trim()
    if (!isHttpOrEmpty(value)) throw new Error(`${key} 必须以 http:// 或 https:// 开头`)
    next[key] = value
  }
  if (patch.localModel !== undefined) {
    const model = String(patch.localModel).trim()
    if ([...model].length > 200) throw new Error('localModel 过长（最多 200 字）')
    next.localModel = model
  }
  if (patch.localSystemPrompt !== undefined) {
    const prompt = String(patch.localSystemPrompt)
    if ([...prompt].length > 4000) throw new Error('localSystemPrompt 过长（最多 4000 字）')
    next.localSystemPrompt = prompt
  }
  if (patch.localTemperature !== undefined) {
    const t = Number(patch.localTemperature)
    if (!Number.isFinite(t) || t < 0 || t > 2) throw new Error('localTemperature 必须在 0..2 之间')
    next.localTemperature = t
  }
  if (patch.localTimeoutSecs !== undefined) {
    const s = Number(patch.localTimeoutSecs)
    if (!Number.isFinite(s) || Math.trunc(s) !== s || s < 0 || s > 600 || (s > 0 && s < 5)) {
      throw new Error('localTimeoutSecs 必须是 0（默认 120）或 5..600 的整数')
    }
    next.localTimeoutSecs = s
  }
  return { config: next, writes: diffTranslateWrites(current, next) }
}

function diffTranslateWrites(prev: TranslateConfig, next: TranslateConfig): Record<string, string> {
  const writes: Record<string, string> = {}
  const K = TRANSLATE_SETTING_KEYS
  if (prev.engine !== next.engine) writes[K.engine] = next.engine
  if (prev.libreUrl !== next.libreUrl) writes[K.libreUrl] = next.libreUrl
  if (prev.proxyUrl !== next.proxyUrl) writes[K.proxyUrl] = next.proxyUrl
  if (prev.localBaseUrl !== next.localBaseUrl) writes[K.localBaseUrl] = next.localBaseUrl
  if (prev.localModel !== next.localModel) writes[K.localModel] = next.localModel
  if (prev.localSystemPrompt !== next.localSystemPrompt) writes[K.localSystemPrompt] = next.localSystemPrompt
  if (prev.localTemperature !== next.localTemperature) writes[K.localTemperature] = String(next.localTemperature)
  if (prev.localTimeoutSecs !== next.localTimeoutSecs) writes[K.localTimeoutSecs] = String(next.localTimeoutSecs)
  return writes
}
