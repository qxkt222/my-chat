/**
 * `media` + `runtimes` service core for `@mychat/kernel-media`.
 *
 *  - `media.imageGenerate` — providers `sd-local | sdwebui | comfyui | openai-images`. `sd-local` asks the
 *    Rust-hosted sd-server port through the host pipe (`host.call` `sd.status`) and then talks the SD WebUI
 *    API to `http://127.0.0.1:<port>`; the other providers are plain HTTP to the configured base URL.
 *    Produced images are written atomically under `<FILES_ROOT>/generated/` and returned by absolute path +
 *    `generated/<name>` relative path (W6-E gallery ingest / R15).
 *  - `media.imageProbe` — online/models/samplers per provider (offline resolves `{online:false}`, never throws
 *    except for configuration errors).
 *  - `media.imageProgress` — see ImageProgressHub + the generator in service-media.ts consumers.
 *  - `runtimes.*` — thin proxies over the stdio host pipe `host.call` whitelist (components.status/install/
 *    start/stop, llama.status, sd.status, voice.transcribe, tts.speak). No audio transcription lives in `media`
 *    (FC-11); `runtimes.voiceTranscribe` only forwards to the Rust whisper command.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  COMFY_POLL_INTERVAL_MS,
  COMFY_TIMEOUT_MS,
  DEFAULT_COMFY_WORKFLOW,
  IMAGE_PROVIDERS,
  MAX_IMAGE_BYTES,
  buildOpenAiImagesBody,
  buildSdWebuiBody,
  comfyImageRefs,
  comfyWorkflow,
  decodeB64Image,
  normalizeBaseUrl,
  normalizeImageProvider,
  openaiApiUrl,
  openaiImagesUrl,
  parseComfyCheckpoints,
  parseComfySamplers,
  parseComfySubmitResponse,
  parseOpenAiImagesResponse,
  parseOpenAiModels,
  parseSdModels,
  parseSdSamplers,
  parseSdTxt2ImgResponse,
  randomSeed,
  sniffImageMime,
  truncateForError,
  uniqueImageName,
} from './draw'
import type { DrawRequestInput, ImageProviderId } from './draw'
import { DEFAULT_MEDIA_CONFIG, MEDIA_SETTING_KEYS, applyMediaConfigPatch, configFromSettings } from './config'
import type { MediaConfig, MediaConfigPatch } from './config'
import { IMAGE_TIMEOUT_MS, LONG_TIMEOUT_MS, JSON_MAX_BYTES, decodeText, fetchBytes, httpErrorOf, imageBytesOf, parseJsonBody } from './http'
import type { FetchLike } from './http'
import { ImageProgressHub } from './progress'
import type { ImagePhase, ImageProgressEvent } from './progress'
import { acquireSettingsDomain, describeCredential, escapeSettingKey, resolveCredential, storeCredential } from './settings'
import type { SettingsDomainLease } from './settings'

// ── host pipe / runtimes ───────────────────────────────────────────────────

export interface HostPipeLike {
  readonly closed: boolean
  request(method: string, params?: unknown, options?: { timeoutMs?: number }): Promise<any>
}

function coded(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

const HOST_CALL_TIMEOUTS: Record<string, number> = {
  'components.status': 15_000,
  'components.install': 30 * 60_000,
  'components.start': 10 * 60_000,
  'components.stop': 4 * 60_000,
  'llama.status': 15_000,
  'sd.status': 15_000,
  'voice.transcribe': 15 * 60_000,
  'tts.speak': 2 * 60_000,
  notify: 15_000,
}

export interface RuntimesDeps {
  /** Overrides the per-function pipe timeout (tests). */
  timeoutMs?: number
}

/** `runtimes.*` — proxies to the Rust host over `mychatHost` (`host.call` whitelist). */
export class RuntimesService {
  constructor(
    private readonly ctx: any,
    private readonly deps: RuntimesDeps = {},
  ) {}

  private pipe(): HostPipeLike | undefined {
    try {
      return (typeof this.ctx?.get === 'function' ? this.ctx.get('mychatHost') : undefined) ?? this.ctx?.mychatHost
    } catch {
      return undefined
    }
  }

  /** One whitelisted `host.call`; Rust error codes (`host/failed`, `host/forbidden`, `host/unavailable`, …) pass through. */
  async hostCall(fn: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<any> {
    const pipe = this.pipe()
    if (pipe === undefined) throw coded('host/unavailable', '宿主管道不可用（mychatHost 服务缺失）')
    if (pipe.closed) throw coded('host/closed', '宿主管道已关闭')
    try {
      return await pipe.request('host.call', { fn, params }, { timeoutMs: timeoutMs ?? this.deps.timeoutMs ?? HOST_CALL_TIMEOUTS[fn] ?? 30_000 })
    } catch (error) {
      const code = (error as { code?: unknown } | null | undefined)?.code
      const message = error instanceof Error ? error.message : String(error ?? '')
      throw coded(typeof code === 'string' && code.length > 0 ? code : 'host/failed', message.length > 0 ? message : `host.call ${fn} failed`)
    }
  }

  private static requireString(value: unknown, name: string): string {
    if (typeof value !== 'string' || value.trim().length === 0) throw coded('runtimes/invalid-argument', `${name} 必须是非空字符串`)
    return value
  }

  /** `host.call('components.status')` → `[{id, installed, path, bytes, bundled}]`. */
  async componentsStatus(): Promise<unknown[]> {
    const result = await this.hostCall('components.status', {})
    if (Array.isArray(result)) return result
    if (typeof result === 'string') {
      try {
        const parsed = JSON.parse(result)
        if (Array.isArray(parsed)) return parsed
      } catch {
        /* fall through */
      }
    }
    return []
  }

  /** `request = {id, url, sha256}` → updated component status list. */
  async componentsInstall(request: any): Promise<unknown[]> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const result = await this.hostCall('components.install', {
      id: RuntimesService.requireString(req.id, 'id'),
      url: typeof req.url === 'string' ? req.url : '',
      sha256: typeof req.sha256 === 'string' ? req.sha256 : '',
    })
    if (Array.isArray(result)) return result
    if (typeof result === 'string') {
      try {
        const parsed = JSON.parse(result)
        if (Array.isArray(parsed)) return parsed
      } catch {
        /* ignore */
      }
    }
    return []
  }

  /** `request = {component:'llama'|'sdcpp', config}` → `{running, port, pid, error}`. */
  async componentsStart(request: any): Promise<any> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const component = RuntimesService.requireString(req.component, 'component').trim()
    if (component !== 'llama' && component !== 'sdcpp') throw coded('runtimes/invalid-argument', `componentsStart.component 只能是 llama 或 sdcpp（收到 ${component}）`)
    const config = req.config !== null && typeof req.config === 'object' ? req.config : {}
    return await this.hostCall('components.start', { component, config })
  }

  /** `request = {component:'llama'|'sdcpp'|'whisper'}` → null. */
  async componentsStop(request: any): Promise<null> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const component = RuntimesService.requireString(req.component, 'component').trim()
    if (component !== 'llama' && component !== 'sdcpp' && component !== 'whisper') throw coded('runtimes/invalid-argument', `componentsStop.component 只能是 llama/sdcpp/whisper（收到 ${component}）`)
    await this.hostCall('components.stop', { component })
    return null
  }

  /** `host.call('llama.status')` → `{running, port, pid, error}`. */
  async llamaStatus(): Promise<Record<string, unknown>> {
    return normalizeRunnerStatus(await this.hostCall('llama.status', {}))
  }

  /** `host.call('sd.status')` → `{running, port, pid, error}`. */
  async sdStatus(): Promise<Record<string, unknown>> {
    return normalizeRunnerStatus(await this.hostCall('sd.status', {}))
  }

  /** `request = {audioPath}` → transcribed text (Rust whisper command; `media` itself does no transcription). */
  async voiceTranscribe(request: any): Promise<string> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const audioPath = RuntimesService.requireString(req.audioPath ?? req.audio_path, 'audioPath')
    const result = await this.hostCall('voice.transcribe', { audioPath })
    return typeof result === 'string' ? result : String(result ?? '')
  }

  /** `request = {text, rate?, volume?, voice?}` → null (Windows SAPI via `host_tts_speak`). */
  async ttsSpeak(request: any): Promise<null> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const text = RuntimesService.requireString(req.text, 'text')
    const params: Record<string, unknown> = { text }
    if (req.rate !== undefined && req.rate !== null) params.rate = req.rate
    if (req.volume !== undefined && req.volume !== null) params.volume = req.volume
    if (req.voice !== undefined && req.voice !== null) params.voice = req.voice
    await this.hostCall('tts.speak', params)
    return null
  }
}

function normalizeRunnerStatus(raw: any): Record<string, unknown> {
  const rec = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    running: rec.running === true,
    port: typeof rec.port === 'number' ? rec.port : null,
    pid: typeof rec.pid === 'number' ? rec.pid : null,
    error: typeof rec.error === 'string' ? rec.error : null,
  }
}

// ── media ──────────────────────────────────────────────────────────────────

export interface MediaDeps {
  fetchImpl?: FetchLike
  sleep?: (ms: number) => Promise<void>
  /** Override the generated-images directory (tests); default `<FILES_ROOT>/generated`. */
  generatedRoot?: string
  now?: () => number
}

/** `<FILES_ROOT>/generated` from MYCHAT_DATA_ROOT (F2) or the parent of DSH_HOME (`v6/files/generated`). */
export function resolveGeneratedRoot(env: Record<string, string | undefined> = process.env): string {
  const dataRoot = typeof env.MYCHAT_DATA_ROOT === 'string' ? env.MYCHAT_DATA_ROOT.trim() : ''
  if (dataRoot !== '') return path.join(dataRoot, 'files', 'generated')
  const dshHome = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (dshHome !== '') return path.join(path.dirname(dshHome), 'files', 'generated')
  return ''
}

interface SavedImage {
  path: string
  relPath: string
  mime: string
  bytes: number
}

interface EffectiveDrawRequest extends DrawRequestInput {
  jobId: string
  pollIntervalMs?: number
  timeoutMs?: number
  seed?: number
}

export interface KeyStates {
  draw_api_key: { configured: boolean; masked?: string }
}

export class MediaService {
  readonly hub = new ImageProgressHub()
  private lease: SettingsDomainLease | undefined
  private opening: Promise<SettingsDomainLease> | undefined

  constructor(
    private readonly ctx: any,
    private readonly runtimes: RuntimesService,
    private readonly deps: MediaDeps = {},
  ) {}

  private now(): number {
    return this.deps.now !== undefined ? this.deps.now() : Date.now()
  }

  private publish(event: Omit<ImageProgressEvent, 'ts'>): void {
    this.hub.publish({ ...event, ts: this.now() } as ImageProgressEvent)
  }

  async dispose(): Promise<void> {
    const lease = this.lease
    this.lease = undefined
    if (lease !== undefined && lease.owned) {
      try {
        await lease.close()
      } catch {
        /* best effort */
      }
    }
  }

  private async leaseDomain(): Promise<SettingsDomainLease> {
    if (this.lease !== undefined) return this.lease
    if (this.opening === undefined) {
      this.opening = acquireSettingsDomain(this.ctx)
        .then(lease => {
          this.lease = lease
          return lease
        })
        .finally(() => {
          this.opening = undefined
        })
    }
    return await this.opening
  }

  private async readConfig(): Promise<MediaConfig> {
    const lease = await this.leaseDomain()
    const get = (name: string): string | undefined => {
      const record = lease.table.get(escapeSettingKey(name))
      return record !== null && typeof record === 'object' && record.kind === 'plain' && typeof record.value === 'string' ? record.value : undefined
    }
    return configFromSettings(get)
  }

  private async describeKeys(): Promise<KeyStates> {
    return { draw_api_key: await describeCredential(this.ctx, 'MYCHAT_SETTING_DRAW_API_KEY') }
  }

  listProviders(): Record<string, unknown> {
    return {
      providers: IMAGE_PROVIDERS.map(provider => ({ ...provider })),
      defaults: { ...DEFAULT_MEDIA_CONFIG, defaults: { ...DEFAULT_MEDIA_CONFIG.defaults }, sd: { ...DEFAULT_MEDIA_CONFIG.sd } },
      defaultComfyWorkflow: DEFAULT_COMFY_WORKFLOW,
      secretKeys: [{ key: 'draw_api_key', setting: 'draw_api_key' }],
    }
  }

  async getConfig(): Promise<{ config: MediaConfig; keys: KeyStates }> {
    return { config: await this.readConfig(), keys: await this.describeKeys() }
  }

  /** `request = {patch?: MediaConfigPatch, keys?: {draw_api_key?: string|null}}`. */
  async saveConfig(request: any): Promise<{ config: MediaConfig; keys: KeyStates }> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const lease = await this.leaseDomain()
    const current = await this.readConfig()
    const { config, writes } = applyMediaConfigPatch(current, (req.patch ?? null) as MediaConfigPatch | null)
    for (const [name, value] of Object.entries(writes)) {
      await lease.table.put(escapeSettingKey(name), { kind: 'plain', value })
    }
    const keyPatch = req.keys
    if (keyPatch !== null && keyPatch !== undefined && typeof keyPatch === 'object' && !Array.isArray(keyPatch)) {
      for (const [patchKey, rawValue] of Object.entries(keyPatch as Record<string, unknown>)) {
        if (patchKey !== 'draw_api_key') throw coded('media/invalid-argument', `未知的密钥配置键: ${patchKey}`)
        if (rawValue !== null && typeof rawValue !== 'string') throw coded('media/invalid-argument', `${patchKey} 必须是字符串或 null`)
        await storeCredential(this.ctx, 'MYCHAT_SETTING_DRAW_API_KEY', rawValue)
        const settingKey = escapeSettingKey(MEDIA_SETTING_KEYS.apiKey)
        if (rawValue !== null && rawValue.trim().length > 0) {
          await lease.table.put(settingKey, { kind: 'secret', ref: 'MYCHAT_SETTING_DRAW_API_KEY', present: true })
        } else if (lease.table.get(settingKey) !== undefined) {
          await lease.table.delete(settingKey)
        }
      }
    }
    return { config, keys: await this.describeKeys() }
  }

  private generatedDir(): string {
    const root = this.deps.generatedRoot ?? resolveGeneratedRoot()
    if (root === '') throw coded('media/output-dir-unavailable', '无法确定生成图片目录（MYCHAT_DATA_ROOT / DSH_HOME 未设置）')
    return root
  }

  /** Sniff magic → atomic write (tmp + rename) under the generated dir. */
  private async saveImage(bytes: Uint8Array): Promise<SavedImage> {
    const mime = sniffImageMime(bytes)
    if (mime === null) throw coded('media/invalid-image', '下载内容不是支持的图片格式(PNG/JPEG/WebP/GIF)')
    const dir = this.generatedDir()
    await mkdir(dir, { recursive: true })
    const name = uniqueImageName(mime)
    const finalPath = path.join(dir, name)
    const tmpPath = path.join(dir, `.${name}.tmp`)
    try {
      await writeFile(tmpPath, bytes)
      await rename(tmpPath, finalPath)
    } catch (error) {
      try {
        await rm(tmpPath, { force: true })
      } catch {
        /* ignore */
      }
      throw coded('media/write-failed', `写入图片失败: ${(error as Error)?.message ?? String(error)}`)
    }
    return { path: finalPath, relPath: `generated/${name}`, mime, bytes: bytes.byteLength }
  }

  private bearerHeaders(apiKey: string | undefined, extra: Record<string, string> = {}): Record<string, string> {
    const key = (apiKey ?? '').trim()
    return { ...extra, ...(key.length > 0 ? { Authorization: `Bearer ${key}` } : {}) }
  }

  private fetchOptions(timeoutMs: number, signal?: AbortSignal) {
    return {
      ...(this.deps.fetchImpl !== undefined ? { fetchImpl: this.deps.fetchImpl } : {}),
      timeoutMs,
      ...(signal !== undefined ? { signal } : {}),
    }
  }

  private async sleep(ms: number): Promise<void> {
    if (this.deps.sleep !== undefined) return await this.deps.sleep(ms)
    await new Promise<void>(resolve => setTimeout(resolve, ms))
  }

  /** Resolve effective request: config defaults + vault key. */
  private async resolveDrawRequest(request: any, cfg: MediaConfig): Promise<EffectiveDrawRequest> {
    const req = (request !== null && typeof request === 'object' ? request : {}) as Record<string, any>
    if (typeof req.prompt !== 'string' || req.prompt.trim().length === 0) throw coded('media/invalid-argument', '提示词 prompt 不能为空')
    const provider = normalizeImageProvider(req.provider !== undefined ? req.provider : cfg.provider)
    const jobRaw = typeof req.jobId === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(req.jobId) ? req.jobId : `job-${randomUUID()}`
    // The vault key (`draw_api_key` → MYCHAT_SETTING_DRAW_API_KEY) belongs to the OpenAI-compatible provider only;
    // local/LAN providers (sd-local/sdwebui/comfyui) get a key only when the caller passes one explicitly, so the
    // stored OpenAI key is never sent to a localhost SD WebUI/ComfyUI.
    let apiKey: string | undefined
    if (req.apiKey !== undefined) apiKey = typeof req.apiKey === 'string' ? req.apiKey : ''
    else if (provider === 'openai-images') apiKey = (await resolveCredential(this.ctx, 'MYCHAT_SETTING_DRAW_API_KEY')) ?? undefined
    const seed = typeof req.seed === 'number' && Number.isFinite(req.seed) ? Math.trunc(req.seed) : cfg.defaults.seed >= 0 ? cfg.defaults.seed : undefined
    const sampler = typeof req.sampler === 'string' && req.sampler.trim() !== '' ? req.sampler.trim() : cfg.defaults.sampler.trim() !== '' ? cfg.defaults.sampler.trim() : undefined
    const effective: EffectiveDrawRequest = {
      provider,
      prompt: req.prompt,
      negativePrompt: typeof req.negativePrompt === 'string' ? req.negativePrompt : '',
      size: typeof req.size === 'string' && req.size.trim() !== '' ? req.size : cfg.defaults.size,
      steps: typeof req.steps === 'number' && Number.isFinite(req.steps) ? Math.trunc(req.steps) : cfg.defaults.steps,
      cfgScale: typeof req.cfgScale === 'number' && Number.isFinite(req.cfgScale) ? req.cfgScale : cfg.defaults.cfgScale,
      seed,
      sampler,
      model: typeof req.model === 'string' && req.model.trim() !== '' ? req.model.trim() : cfg.model,
      baseUrl: typeof req.baseUrl === 'string' && req.baseUrl.trim() !== '' ? req.baseUrl.trim() : cfg.baseUrl,
      apiKey,
      workflowJson: typeof req.workflowJson === 'string' && req.workflowJson.trim() !== '' ? req.workflowJson : cfg.comfyWorkflow,
      jobId: jobRaw,
    }
    if (typeof req.pollIntervalMs === 'number' && Number.isFinite(req.pollIntervalMs)) effective.pollIntervalMs = Math.max(50, Math.min(10_000, Math.trunc(req.pollIntervalMs)))
    if (typeof req.timeoutMs === 'number' && Number.isFinite(req.timeoutMs)) effective.timeoutMs = Math.max(1000, Math.min(900_000, Math.trunc(req.timeoutMs)))
    return effective
  }

  /** Generate images with the selected provider. Returns `{provider, jobId, seed, images:[{path, relPath, mime, bytes}], elapsedMs}`. */
  async imageGenerate(request: any, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const cfg = await this.readConfig()
    const effective = await this.resolveDrawRequest(request, cfg)
    const provider = effective.provider as ImageProviderId
    const jobId = effective.jobId
    const started = this.now()
    await this.ensureGeneratedDir()
    this.publish({ jobId, provider, phase: 'start' })
    try {
      let seedUsed: number | null = effective.seed ?? null
      let saved: SavedImage[]
      switch (provider) {
        case 'sd-local': {
          const status = await this.runtimes.sdStatus()
          if (status.running !== true || typeof status.port !== 'number' || status.port <= 0) {
            throw coded('media/runtime-not-running', '本地 sd-server 未运行（请先在「模型 → 本地运行时」启动 sd-server）')
          }
          saved = await this.runSdWebui(effective, `http://127.0.0.1:${status.port}`, '内置 sd-server', signal)
          break
        }
        case 'sdwebui': {
          const base = normalizeBaseUrl(effective.baseUrl ?? '')
          if (base === '') throw coded('media/not-configured', '未配置 SD WebUI 服务地址(设置 → 绘图)')
          saved = await this.runSdWebui(effective, base, 'SD WebUI', signal)
          break
        }
        case 'comfyui': {
          const base = normalizeBaseUrl(effective.baseUrl ?? '')
          if (base === '') throw coded('media/not-configured', '未配置 ComfyUI 服务地址(设置 → 绘图)')
          const result = await this.runComfyUi(effective, base, signal)
          saved = result.saved
          seedUsed = result.seed
          break
        }
        case 'openai-images': {
          saved = await this.runOpenAiImages(effective, signal)
          break
        }
        default:
          throw coded('media/invalid-argument', `不支持的绘图服务商: ${String(provider)}`)
      }
      this.publish({ jobId, provider, phase: 'done', images: saved.length })
      return { provider, jobId, seed: seedUsed, images: saved, elapsedMs: this.now() - started }
    } catch (error) {
      const err = error as Error & { code?: string }
      this.publish({ jobId, provider, phase: 'error', message: err?.message ?? String(error) })
      if (typeof err?.code === 'string' && err.code.includes('/')) throw err
      throw coded('media/generate-failed', err?.message ?? String(error))
    }
  }

  private async ensureGeneratedDir(): Promise<void> {
    try {
      await mkdir(this.generatedDir(), { recursive: true })
    } catch (error) {
      throw coded('media/output-dir-unavailable', `无法创建生成图片目录: ${(error as Error)?.message ?? String(error)}`)
    }
  }

  private async runSdWebui(effective: EffectiveDrawRequest, base: string, label: string, signal?: AbortSignal): Promise<SavedImage[]> {
    const jobId = effective.jobId
    const provider = effective.provider as string
    this.publish({ jobId, provider, phase: 'submitting' })
    const res = await fetchBytes(`${base}/sdapi/v1/txt2img`, {
      method: 'POST',
      headers: this.bearerHeaders(effective.apiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(buildSdWebuiBody(effective)),
    }, label, { ...this.fetchOptions(IMAGE_TIMEOUT_MS, signal), maxBytes: JSON_MAX_BYTES })
    if (res.status < 200 || res.status >= 300) throw httpErrorOf(res, label)
    const json = parseJsonBody(res, label)
    const images = parseSdTxt2ImgResponse(json)
    const saved: SavedImage[] = []
    for (let i = 0; i < images.length; i += 1) {
      this.publish({ jobId, provider, phase: 'saving', step: i + 1, totalSteps: images.length })
      const bytes = decodeB64Image(images[i] as string)
      saved.push(await this.saveImage(bytes))
    }
    return saved
  }

  private async runOpenAiImages(effective: EffectiveDrawRequest, signal?: AbortSignal): Promise<SavedImage[]> {
    const jobId = effective.jobId
    const provider = effective.provider as string
    const baseRaw = normalizeBaseUrl(effective.baseUrl ?? '') || 'https://api.openai.com'
    const url = openaiImagesUrl(baseRaw)
    this.publish({ jobId, provider, phase: 'submitting' })
    const res = await fetchBytes(url, {
      method: 'POST',
      headers: this.bearerHeaders(effective.apiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(buildOpenAiImagesBody(effective)),
    }, '图片接口', { ...this.fetchOptions(IMAGE_TIMEOUT_MS, signal), maxBytes: JSON_MAX_BYTES })
    if (res.status < 200 || res.status >= 300) throw httpErrorOf(res, '图片接口')
    const json = parseJsonBody(res, '图片接口')
    const items = parseOpenAiImagesResponse(json)
    const saved: SavedImage[] = []
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i] as { url?: string; b64Json?: string }
      if (item.url !== undefined) {
        this.publish({ jobId, provider, phase: 'downloading', step: i + 1, totalSteps: items.length })
        // Never forward the API key to an arbitrary result/CDN URL.
        const img = await fetchBytes(item.url, { method: 'GET' }, '下载图片', { ...this.fetchOptions(IMAGE_TIMEOUT_MS, signal), maxBytes: MAX_IMAGE_BYTES })
        if (img.status < 200 || img.status >= 300) throw new Error(`下载图片失败: HTTP ${img.status}（客户端不跟随跨站鉴权）`)
        const bytes = imageBytesOf(img, '下载图片')
        this.publish({ jobId, provider, phase: 'saving', step: i + 1, totalSteps: items.length })
        saved.push(await this.saveImage(bytes))
      } else if (item.b64Json !== undefined) {
        this.publish({ jobId, provider, phase: 'saving', step: i + 1, totalSteps: items.length })
        saved.push(await this.saveImage(decodeB64Image(item.b64Json)))
      }
    }
    if (saved.length === 0) throw new Error('响应既无 url 也无 b64_json')
    return saved
  }

  private async runComfyUi(effective: EffectiveDrawRequest, base: string, signal?: AbortSignal): Promise<{ saved: SavedImage[]; seed: number }> {
    const jobId = effective.jobId
    const provider = effective.provider as string
    const seed = effective.seed ?? randomSeed()
    const workflow = comfyWorkflow({ ...effective, seed }, seed)
    this.publish({ jobId, provider, phase: 'submitting' })
    const submit = await fetchBytes(`${base}/prompt`, {
      method: 'POST',
      headers: this.bearerHeaders(effective.apiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prompt: workflow, client_id: randomUUID() }),
    }, 'ComfyUI 提交失败', { ...this.fetchOptions(60_000, signal), maxBytes: JSON_MAX_BYTES })
    const submitText = decodeText(submit.bytes)
    if (submit.status < 200 || submit.status >= 300) {
      throw new Error(`ComfyUI 提交失败 HTTP ${submit.status}: ${truncateForError(submitText)}`)
    }
    let submitted: unknown
    try {
      submitted = JSON.parse(submitText)
    } catch (error) {
      throw new Error(`解析 ComfyUI 响应失败: ${(error as Error).message}`)
    }
    const promptId = parseComfySubmitResponse(submitted, submitText)
    this.publish({ jobId, provider, phase: 'queued', message: promptId })

    const pollInterval = effective.pollIntervalMs ?? COMFY_POLL_INTERVAL_MS
    const timeoutMs = effective.timeoutMs ?? COMFY_TIMEOUT_MS
    const deadline = this.now() + timeoutMs
    for (let attempt = 1; ; attempt += 1) {
      if (this.now() >= deadline) throw new Error(`ComfyUI 出图超时（${Math.round(timeoutMs / 1000)} 秒）`)
      if (signal?.aborted) throw coded('media/aborted', 'ComfyUI 出图已取消')
      await this.sleep(pollInterval)
      if (this.now() >= deadline) throw new Error(`ComfyUI 出图超时（${Math.round(timeoutMs / 1000)} 秒）`)
      this.publish({ jobId, provider, phase: 'polling', attempt })
      const hist = await fetchBytes(`${base}/history/${encodeURIComponent(promptId)}`, { method: 'GET', headers: this.bearerHeaders(effective.apiKey) }, 'ComfyUI 查询失败', {
        ...this.fetchOptions(30_000, signal),
        maxBytes: JSON_MAX_BYTES,
      })
      if (hist.status < 200 || hist.status >= 300) throw httpErrorOf(hist, 'ComfyUI 查询失败')
      const history = parseJsonBody(hist, 'ComfyUI 查询') as Record<string, any>
      const entry = history?.[promptId]
      if (entry === undefined || entry === null) continue
      if (entry?.status?.status_str === 'error') throw new Error(`ComfyUI 执行失败: ${truncateForError(JSON.stringify(entry.status))}`)
      const refs = comfyImageRefs(entry)
      if (refs.length === 0) throw new Error('ComfyUI 工作流完成但没有输出图片')
      const saved: SavedImage[] = []
      for (let i = 0; i < refs.length; i += 1) {
        const ref = refs[i] as { filename: string; subfolder: string; type: string }
        this.publish({ jobId, provider, phase: 'downloading', step: i + 1, totalSteps: refs.length })
        const query = new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder, type: ref.type }).toString()
        const img = await fetchBytes(`${base}/view?${query}`, { method: 'GET', headers: this.bearerHeaders(effective.apiKey) }, '下载 ComfyUI 图片', {
          ...this.fetchOptions(IMAGE_TIMEOUT_MS, signal),
          maxBytes: MAX_IMAGE_BYTES,
        })
        const bytes = imageBytesOf(img, '下载 ComfyUI 图片')
        this.publish({ jobId, provider, phase: 'saving', step: i + 1, totalSteps: refs.length })
        saved.push(await this.saveImage(bytes))
      }
      return { saved, seed }
    }
  }

  /** Probe a provider: `{provider, online, models, samplers, port?}` — offline resolves `online:false`. */
  async imageProbe(request: any, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const req = (request !== null && typeof request === 'object' ? request : {}) as Record<string, any>
    const cfg = await this.readConfig()
    const provider = normalizeImageProvider(req.provider !== undefined ? req.provider : cfg.provider)
    let apiKey: string
    if (req.apiKey !== undefined) apiKey = typeof req.apiKey === 'string' ? req.apiKey : ''
    else if (provider === 'openai-images') apiKey = (await resolveCredential(this.ctx, 'MYCHAT_SETTING_DRAW_API_KEY')) ?? ''
    else apiKey = ''
    let baseRaw: string = typeof req.baseUrl === 'string' && req.baseUrl.trim() !== '' ? req.baseUrl.trim() : cfg.baseUrl
    const info: { provider: string; online: boolean; models: string[]; samplers: string[]; port?: number } = { provider, online: false, models: [], samplers: [] }
    const getJson = async (url: string, headers: Record<string, string>): Promise<any | undefined> => {
      try {
        const res = await fetchBytes(url, { method: 'GET', headers }, '探测', { ...this.fetchOptions(15_000, signal), maxBytes: JSON_MAX_BYTES })
        if (res.status < 200 || res.status >= 300) return undefined
        return JSON.parse(decodeText(res.bytes))
      } catch {
        return undefined
      }
    }
    if (provider === 'sd-local') {
      let status: Record<string, unknown>
      try {
        status = await this.runtimes.sdStatus()
      } catch (error) {
        return { ...info, error: (error as Error)?.message ?? String(error) }
      }
      if (status.running === true && typeof status.port === 'number' && status.port > 0) {
        info.online = true
        info.port = status.port
        const base = `http://127.0.0.1:${status.port}`
        const models = await getJson(`${base}/sdapi/v1/sd-models`, {})
        if (models !== undefined) info.models = parseSdModels(models)
        const samplers = await getJson(`${base}/sdapi/v1/samplers`, {})
        if (samplers !== undefined) info.samplers = parseSdSamplers(samplers)
      }
      return info
    }
    if (provider === 'sdwebui') {
      const base = normalizeBaseUrl(baseRaw)
      if (base === '') throw coded('media/not-configured', '未配置 SD WebUI 服务地址(设置 → 绘图)')
      const headers = this.bearerHeaders(apiKey)
      const models = await getJson(`${base}/sdapi/v1/sd-models`, headers)
      if (models !== undefined) {
        info.online = true
        info.models = parseSdModels(models)
      }
      const samplers = await getJson(`${base}/sdapi/v1/samplers`, headers)
      if (samplers !== undefined) {
        info.online = true
        info.samplers = parseSdSamplers(samplers)
      }
      return info
    }
    if (provider === 'comfyui') {
      const base = normalizeBaseUrl(baseRaw)
      if (base === '') throw coded('media/not-configured', '未配置 ComfyUI 服务地址(设置 → 绘图)')
      const headers = this.bearerHeaders(apiKey)
      const ckpt = await getJson(`${base}/object_info/CheckpointLoaderSimple`, headers)
      if (ckpt !== undefined) {
        info.online = true
        info.models = parseComfyCheckpoints(ckpt)
      }
      const samplers = await getJson(`${base}/object_info/KSampler`, headers)
      if (samplers !== undefined) {
        info.online = true
        info.samplers = parseComfySamplers(samplers)
      }
      return info
    }
    // openai-images
    if (baseRaw.trim() === '') baseRaw = 'https://api.openai.com'
    const modelsUrl = openaiApiUrl(baseRaw, 'models')
    const models = await getJson(modelsUrl, this.bearerHeaders(apiKey))
    if (models !== undefined) {
      info.online = true
      info.models = parseOpenAiModels(models)
    }
    return info
  }

  /**
   * Progress stream: yields recorded + live `ImageProgressEvent`s. With `request.jobId` the stream ends after
   * the job's terminal event (`done`/`error`) — including for late subscribers (ring replay); without a jobId
   * it forwards every job's events until cancelled (`signal`).
   */
  async *imageProgress(request: any, signal?: AbortSignal): AsyncGenerator<ImageProgressEvent> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const jobId = typeof req.jobId === 'string' && req.jobId.length > 0 ? req.jobId : null
    const queue: ImageProgressEvent[] = []
    let wake: (() => void) | null = null
    const listener = (event: ImageProgressEvent): void => {
      queue.push(event)
      if (wake !== null) {
        const fn = wake
        wake = null
        fn()
      }
    }
    const unsubscribe = this.hub.subscribe(jobId, listener)
    try {
      for (;;) {
        while (queue.length > 0) {
          const event = queue.shift() as ImageProgressEvent
          yield event
          if (jobId !== null && event.jobId === jobId && (event.phase === 'done' || event.phase === 'error')) return
        }
        if (signal?.aborted) return
        if (jobId !== null && this.hub.isTerminal(jobId)) {
          // Terminal without a matching event delivered (already-consumed replay): finish cleanly.
          return
        }
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => {
            if (wake !== null) wake = null
            resolve()
          }, 250)
          timer.unref?.()
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      }
    } finally {
      unsubscribe()
    }
  }
}

