/**
 * Media (draw) config model: legacy `draw_*` / `sd_*` settings parsed from the shared `mychat_settings`
 * domain, patch validation, defaults and secret-target mapping. Pure module.
 */
import { IMAGE_PROVIDER_IDS, normalizeImageProvider } from './draw'
import type { ImageProviderId } from './draw'

export interface DrawDefaults {
  size: string
  steps: number
  cfgScale: number
  seed: number
  sampler: string
}

export interface SdRuntimeConfig {
  serverPath: string
  modelPath: string
  port: number
}

export interface MediaConfig {
  provider: ImageProviderId
  baseUrl: string
  model: string
  defaults: DrawDefaults
  comfyWorkflow: string
  sd: SdRuntimeConfig
}

export const DEFAULT_DRAW_DEFAULTS: Readonly<DrawDefaults> = Object.freeze({ size: '1024x1024', steps: 20, cfgScale: 7, seed: -1, sampler: '' })

export const DEFAULT_MEDIA_CONFIG: Readonly<MediaConfig> = Object.freeze({
  provider: 'openai-images',
  baseUrl: '',
  model: '',
  defaults: DEFAULT_DRAW_DEFAULTS,
  comfyWorkflow: '',
  sd: { serverPath: '', modelPath: '', port: 0 },
})

/** Legacy settings key names (unchanged so migrated `mychat_settings` records line up). */
export const MEDIA_SETTING_KEYS = {
  provider: 'draw_engine',
  baseUrl: 'draw_base_url',
  apiKey: 'draw_api_key',
  model: 'draw_model',
  defaults: 'draw_defaults',
  comfyWorkflow: 'draw_comfy_workflow',
  sdServerPath: 'sd_server_path',
  sdModelPath: 'sd_model_path',
  sdPort: 'sd_port',
} as const

export interface SecretTarget {
  patchKey: string
  settingName: string
  ref: string
}

export const MEDIA_SECRET_TARGETS: readonly SecretTarget[] = Object.freeze([{ patchKey: 'draw_api_key', settingName: 'draw_api_key', ref: 'MYCHAT_SETTING_DRAW_API_KEY' }] as const)

export function resolveSecretTarget(patchKey: string): SecretTarget | null {
  return MEDIA_SECRET_TARGETS.find(t => t.patchKey === patchKey) ?? null
}

function isHttpOrEmpty(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return true
  return /^https?:\/\/[^\s]+$/iu.test(trimmed)
}

/** Tolerant parse of `draw_defaults` JSON (camelCase or snake_case cfg_scale). */
export function parseDrawDefaults(raw: string | undefined): DrawDefaults {
  if (raw === undefined || raw.trim() === '') return { ...DEFAULT_DRAW_DEFAULTS }
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { ...DEFAULT_DRAW_DEFAULTS }
    const num = (camel: string, snake: string, fallback: number): number => {
      const v = obj[camel] ?? obj[snake]
      return typeof v === 'number' && Number.isFinite(v) ? v : fallback
    }
    return {
      size: typeof obj.size === 'string' && obj.size.trim().length > 0 ? obj.size.trim() : DEFAULT_DRAW_DEFAULTS.size,
      steps: num('steps', 'steps', DEFAULT_DRAW_DEFAULTS.steps),
      cfgScale: num('cfgScale', 'cfg_scale', DEFAULT_DRAW_DEFAULTS.cfgScale),
      seed: num('seed', 'seed', DEFAULT_DRAW_DEFAULTS.seed),
      sampler: typeof obj.sampler === 'string' ? obj.sampler : DEFAULT_DRAW_DEFAULTS.sampler,
    }
  } catch {
    return { ...DEFAULT_DRAW_DEFAULTS }
  }
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/u.test(raw.trim())) return 0
  const n = Number.parseInt(raw.trim(), 10)
  return n >= 0 && n <= 65535 ? n : 0
}

/** Build a MediaConfig from legacy settings strings; invalid values fall back to defaults. */
export function configFromSettings(get: (name: string) => string | undefined): MediaConfig {
  let provider: ImageProviderId = DEFAULT_MEDIA_CONFIG.provider
  try {
    provider = normalizeImageProvider(get(MEDIA_SETTING_KEYS.provider))
  } catch {
    provider = DEFAULT_MEDIA_CONFIG.provider
  }
  const baseUrl = (get(MEDIA_SETTING_KEYS.baseUrl) ?? '').trim()
  return {
    provider,
    baseUrl: isHttpOrEmpty(baseUrl) ? baseUrl : '',
    model: (get(MEDIA_SETTING_KEYS.model) ?? '').trim(),
    defaults: parseDrawDefaults(get(MEDIA_SETTING_KEYS.defaults)),
    comfyWorkflow: get(MEDIA_SETTING_KEYS.comfyWorkflow) ?? '',
    sd: {
      serverPath: (get(MEDIA_SETTING_KEYS.sdServerPath) ?? '').trim(),
      modelPath: (get(MEDIA_SETTING_KEYS.sdModelPath) ?? '').trim(),
      port: parsePort(get(MEDIA_SETTING_KEYS.sdPort)),
    },
  }
}

export interface MediaConfigPatch {
  provider?: string
  baseUrl?: string
  model?: string
  defaults?: Partial<DrawDefaults> & { cfg_scale?: number }
  comfyWorkflow?: string
  sd?: Partial<SdRuntimeConfig>
}

export function applyMediaConfigPatch(current: MediaConfig, patch: MediaConfigPatch | null | undefined): { config: MediaConfig; writes: Record<string, string> } {
  const next: MediaConfig = { ...current, defaults: { ...current.defaults }, sd: { ...current.sd } }
  if (patch === null || patch === undefined || typeof patch !== 'object' || Array.isArray(patch)) return { config: next, writes: {} }
  if (patch.provider !== undefined) {
    const value = String(patch.provider).trim().toLowerCase()
    if (!(IMAGE_PROVIDER_IDS as readonly string[]).includes(value)) throw new Error(`不支持的绘图服务商: ${String(patch.provider)}（可选 ${IMAGE_PROVIDER_IDS.join(' | ')}）`)
    next.provider = value as ImageProviderId
  }
  if (patch.baseUrl !== undefined) {
    const value = String(patch.baseUrl).trim()
    if (!isHttpOrEmpty(value)) throw new Error('baseUrl 必须以 http:// 或 https:// 开头')
    next.baseUrl = value
  }
  if (patch.model !== undefined) {
    const model = String(patch.model).trim()
    if ([...model].length > 200) throw new Error('model 过长（最多 200 字）')
    next.model = model
  }
  if (patch.comfyWorkflow !== undefined) {
    const workflow = String(patch.comfyWorkflow)
    if (workflow.length > 200_000) throw new Error('comfyWorkflow 过长（最多 200000 字符）')
    next.comfyWorkflow = workflow
  }
  if (patch.defaults !== undefined) {
    const d = patch.defaults
    if (d === null || typeof d !== 'object' || Array.isArray(d)) throw new Error('defaults 必须是对象')
    if (d.size !== undefined) {
      const size = String(d.size).trim()
      if (size !== '' && !/^\d{2,4}x\d{2,4}$/iu.test(size)) throw new Error('defaults.size 必须形如 1024x1024')
      next.defaults.size = size === '' ? DEFAULT_DRAW_DEFAULTS.size : size
    }
    if (d.steps !== undefined) {
      const steps = Number(d.steps)
      if (!Number.isInteger(steps) || steps < 1 || steps > 150) throw new Error('defaults.steps 必须是 1..150 的整数')
      next.defaults.steps = steps
    }
    const cfgRaw = d.cfgScale !== undefined ? d.cfgScale : d.cfg_scale
    if (cfgRaw !== undefined) {
      const cfg = Number(cfgRaw)
      if (!Number.isFinite(cfg) || cfg < 0 || cfg > 30) throw new Error('defaults.cfgScale 必须在 0..30 之间')
      next.defaults.cfgScale = cfg
    }
    if (d.seed !== undefined) {
      const seed = Number(d.seed)
      if (!Number.isInteger(seed) || seed < -1) throw new Error('defaults.seed 必须是 -1 或非负整数')
      next.defaults.seed = seed
    }
    if (d.sampler !== undefined) {
      const sampler = String(d.sampler).trim()
      if ([...sampler].length > 100) throw new Error('defaults.sampler 过长（最多 100 字）')
      next.defaults.sampler = sampler
    }
  }
  if (patch.sd !== undefined) {
    const sd = patch.sd
    if (sd === null || typeof sd !== 'object' || Array.isArray(sd)) throw new Error('sd 必须是对象')
    if (sd.serverPath !== undefined) next.sd.serverPath = String(sd.serverPath).trim()
    if (sd.modelPath !== undefined) next.sd.modelPath = String(sd.modelPath).trim()
    if (sd.port !== undefined) {
      const port = Number(sd.port)
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('sd.port 必须是 0..65535 的整数（0 = 自动）')
      next.sd.port = port
    }
  }
  return { config: next, writes: diffMediaWrites(current, next) }
}

function diffMediaWrites(prev: MediaConfig, next: MediaConfig): Record<string, string> {
  const writes: Record<string, string> = {}
  const K = MEDIA_SETTING_KEYS
  if (prev.provider !== next.provider) writes[K.provider] = next.provider
  if (prev.baseUrl !== next.baseUrl) writes[K.baseUrl] = next.baseUrl
  if (prev.model !== next.model) writes[K.model] = next.model
  if (JSON.stringify(prev.defaults) !== JSON.stringify(next.defaults)) writes[K.defaults] = JSON.stringify(next.defaults)
  if (prev.comfyWorkflow !== next.comfyWorkflow) writes[K.comfyWorkflow] = next.comfyWorkflow
  if (prev.sd.serverPath !== next.sd.serverPath) writes[K.sdServerPath] = next.sd.serverPath
  if (prev.sd.modelPath !== next.sd.modelPath) writes[K.sdModelPath] = next.sd.modelPath
  if (prev.sd.port !== next.sd.port) writes[K.sdPort] = String(next.sd.port)
  return writes
}
