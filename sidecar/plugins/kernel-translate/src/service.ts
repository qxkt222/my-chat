/**
 * `translate` service core for `@mychat/kernel-translate`.
 *
 * Engines:
 *  - google  — free web endpoint (client=gtx), POST form per chunk, retry 429/5xx (3 attempts, 400 ms ×2);
 *  - deepl   — official API, key from vault ref `MYCHAT_SETTING_DEEPL_KEY` (`:fx` → api-free host);
 *  - libre   — LibreTranslate instance URL (`libre_url`), keyless;
 *  - local   — OpenAI-compatible chat/completions (`translate_local_*`; empty URL/model default to the
 *              `local-llama` route from `mychat_models`, port `runtime.llamaPort` / `MYCHAT_LLAMA_PORT`);
 *  - auxiliary — DSH `ctx.llm` one-shot with the route target from `mychat_models.auxiliary.translation`
 *              (falling back to the primary default model).
 *
 * Text is chunked (CHUNK_MAX 4500 bytes for public engines, LOCAL_CHUNK_MAX 8000 for models) and chunks are
 * translated with bounded concurrency (default 3), preserving order; pieces are joined with a blank line.
 */
import {
  CHUNK_MAX,
  LOCAL_CHUNK_MAX,
  TRANSLATE_ENGINES,
  TRANSLATE_MAX_ATTEMPTS,
  TRANSLATE_RETRY_BASE_MS,
  buildDeeplRequest,
  buildGoogleRequest,
  buildLibreRequest,
  buildLocalRequest,
  chunkText,
  joinTranslatedChunks,
  localSystemPrompt,
  localTimeoutSecs,
  openaiApiUrl,
  parseDeeplResponse,
  parseGoogleResponse,
  parseLibreResponse,
  parseLocalResponse,
  parseModelsResponse,
  retryAsync,
  runPool,
} from './engines'
import type { EngineHttpRequest, LocalLlm, TranslateEngineId } from './engines'
import { isTranslateEngine } from './engines'
import { DEFAULT_TRANSLATE_CONFIG, TRANSLATE_SETTING_KEYS, applyTranslateConfigPatch, configFromSettings, resolveSecretTarget } from './config'
import type { TranslateConfig, TranslateConfigPatch } from './config'
import { sendRequest } from './http'
import type { FetchLike } from './http'
import { runAuxiliaryChunk } from './auxiliary'
import { extractRouteTarget, readModelsSnapshot, resolveAuxiliaryTarget, resolveLocalLlama } from './models-snapshot'
import type { RouteTarget } from './models-snapshot'
import { acquireSettingsDomain, describeCredential, escapeSettingKey, resolveCredential, storeCredential } from './settings'
import type { SettingsDomainLease } from './settings'

export interface TranslateKeyStates {
  deepl_key: { configured: boolean; masked?: string }
  translate_local_key: { configured: boolean; masked?: string }
}

export interface TranslateDeps {
  /** Test seam: inject a fake fetch for engine HTTP (defaults to global fetch). */
  fetchImpl?: FetchLike
  /** Test seam: sleep used by retry backoff. */
  sleep?: (ms: number) => Promise<void>
  /** Test seam: DSH llm service override for the auxiliary engine (defaults to ctx.llm). */
  llm?: any
}

function coded(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

const TARGET_LANG_RE = /^[A-Za-z0-9_-]{1,24}$/u
const DEFAULT_CONCURRENCY = 3
export const DEFAULT_TRANSLATE_REQUEST_TIMEOUT_MS = 120_000

export interface LocalOverride {
  baseUrl?: string
  apiKey?: string
  model?: string
  systemPrompt?: string
  temperature?: number
  timeoutSecs?: number
}

export interface TranslateRequest {
  text: string
  targetLang: string
  engine?: string
  override?: {
    deeplKey?: string
    libreUrl?: string
    proxyUrl?: string
    local?: LocalOverride
    concurrency?: number
  } | null
}

export class TranslateService {
  private lease: SettingsDomainLease | undefined
  private opening: Promise<SettingsDomainLease> | undefined

  constructor(
    private readonly ctx: any,
    private readonly deps: TranslateDeps = {},
  ) {}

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

  private async readConfig(): Promise<TranslateConfig> {
    const lease = await this.leaseDomain()
    const get = (name: string): string | undefined => {
      const record = lease.table.get(escapeSettingKey(name))
      return record !== null && typeof record === 'object' && record.kind === 'plain' && typeof record.value === 'string' ? record.value : undefined
    }
    return configFromSettings(get)
  }

  private async describeKeys(): Promise<TranslateKeyStates> {
    return {
      deepl_key: await describeCredential(this.ctx, 'MYCHAT_SETTING_DEEPL_KEY'),
      translate_local_key: await describeCredential(this.ctx, 'MYCHAT_SETTING_TRANSLATE_LOCAL_KEY'),
    }
  }

  listEngines(): Record<string, unknown> {
    return {
      engines: TRANSLATE_ENGINES.map(engine => ({ ...engine })),
      defaults: { ...DEFAULT_TRANSLATE_CONFIG },
      secretKeys: [
        { key: 'deepl_key', setting: 'deepl_key' },
        { key: 'translate_local_key', setting: 'translate_local_key' },
      ],
    }
  }

  async getConfig(): Promise<{ config: TranslateConfig; keys: TranslateKeyStates }> {
    return { config: await this.readConfig(), keys: await this.describeKeys() }
  }

  /** `request = {patch?: TranslateConfigPatch, keys?: {deepl_key?|translate_local_key?: string|null}}`. */
  async saveConfig(request: any): Promise<{ config: TranslateConfig; keys: TranslateKeyStates }> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const lease = await this.leaseDomain()
    const current = await this.readConfig()
    const { config, writes } = applyTranslateConfigPatch(current, (req.patch ?? null) as TranslateConfigPatch | null)
    for (const [name, value] of Object.entries(writes)) {
      await lease.table.put(escapeSettingKey(name), { kind: 'plain', value })
    }
    const keyPatch = req.keys
    if (keyPatch !== null && keyPatch !== undefined && typeof keyPatch === 'object' && !Array.isArray(keyPatch)) {
      for (const [patchKey, rawValue] of Object.entries(keyPatch as Record<string, unknown>)) {
        const target = resolveSecretTarget(patchKey)
        if (target === null) throw coded('translate/invalid-argument', `未知的密钥配置键: ${patchKey}`)
        if (rawValue !== null && typeof rawValue !== 'string') throw coded('translate/invalid-argument', `${patchKey} 必须是字符串或 null`)
        await storeCredential(this.ctx, target.ref, rawValue)
        const settingKey = escapeSettingKey(target.settingName)
        if (rawValue !== null && rawValue.trim().length > 0) {
          await lease.table.put(settingKey, { kind: 'secret', ref: target.ref, present: true })
        } else if (lease.table.get(settingKey) !== undefined) {
          await lease.table.delete(settingKey)
        }
      }
    }
    return { config, keys: await this.describeKeys() }
  }

  private async translateChunks(
    chunks: readonly string[],
    concurrency: number,
    label: string,
    build: (chunk: string, index: number) => EngineHttpRequest,
    parse: (body: string) => string,
    options: { timeoutMs?: number; retries: boolean; signal?: AbortSignal },
  ): Promise<string[]> {
    return await runPool(chunks, concurrency, async (chunk, index) => {
      const request = build(chunk, index)
      const send = async (): Promise<string> => {
        const body = await sendRequest(request, label, {
          ...(this.deps.fetchImpl !== undefined ? { fetchImpl: this.deps.fetchImpl } : {}),
          ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
          ...(options.signal !== undefined ? { signal: options.signal } : {}),
        })
        return parse(body)
      }
      if (!options.retries) return await send()
      return await retryAsync(send, {
        maxAttempts: TRANSLATE_MAX_ATTEMPTS,
        baseDelayMs: TRANSLATE_RETRY_BASE_MS,
        ...(this.deps.sleep !== undefined ? { sleep: this.deps.sleep } : {}),
      })
    })
  }

  /** Translate `request.text` into `request.targetLang`. Returns `{engine, targetLang, text, chunks, elapsedMs}`. */
  async translate(request: TranslateRequest, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const req = (request !== null && typeof request === 'object' ? request : {}) as TranslateRequest
    const text = typeof req.text === 'string' ? req.text : ''
    const targetLang = typeof req.targetLang === 'string' ? req.targetLang.trim() : ''
    if (targetLang.length === 0 || !TARGET_LANG_RE.test(targetLang)) throw coded('translate/invalid-argument', 'targetLang 必须是 1..24 位字母/数字/_-（如 zh-CN、EN）')
    const override = req.override !== null && typeof req.override === 'object' ? req.override : {}
    const cfg = await this.readConfig()
    const engineRaw = req.engine !== undefined ? String(req.engine).trim().toLowerCase() : cfg.engine
    if (!isTranslateEngine(engineRaw)) throw coded('translate/invalid-argument', `不支持的翻译引擎: ${String(req.engine ?? cfg.engine)}`)
    const engine: TranslateEngineId = engineRaw
    const started = Date.now()

    if (text.trim().length === 0) {
      return { engine, targetLang, text: '', chunks: 0, elapsedMs: 0 }
    }

    let chunks: string[] = []
    let pieces: string[] = []
    let label = ''
    const requestedConcurrency = typeof override.concurrency === 'number' && Number.isFinite(override.concurrency) ? Math.trunc(override.concurrency) : DEFAULT_CONCURRENCY
    const concurrency = Math.max(1, Math.min(6, requestedConcurrency))

    switch (engine) {
      case 'google': {
        chunks = chunkText(text, CHUNK_MAX)
        label = 'Google 翻译'
        pieces = await this.translateChunks(chunks, concurrency, label, chunk => buildGoogleRequest(chunk, targetLang), parseGoogleResponse, { retries: true, ...(signal !== undefined ? { signal } : {}) })
        break
      }
      case 'deepl': {
        const key = (override.deeplKey !== undefined ? override.deeplKey : await resolveCredential(this.ctx, 'MYCHAT_SETTING_DEEPL_KEY')) ?? ''
        chunks = chunkText(text, CHUNK_MAX)
        label = 'DeepL'
        pieces = await this.translateChunks(chunks, concurrency, label, chunk => buildDeeplRequest(chunk, targetLang, key), parseDeeplResponse, { retries: true, ...(signal !== undefined ? { signal } : {}) })
        break
      }
      case 'libre': {
        const url = override.libreUrl !== undefined ? override.libreUrl : cfg.libreUrl
        chunks = chunkText(text, CHUNK_MAX)
        label = 'LibreTranslate'
        pieces = await this.translateChunks(chunks, concurrency, label, chunk => buildLibreRequest(chunk, targetLang, url), parseLibreResponse, { retries: true, ...(signal !== undefined ? { signal } : {}) })
        break
      }
      case 'local': {
        const llm = await this.resolveLocal(cfg, override.local, targetLang)
        chunks = chunkText(text, LOCAL_CHUNK_MAX)
        label = '本地翻译'
        const timeoutMs = localTimeoutSecs(llm.timeoutSecs) * 1000
        pieces = await this.translateChunks(chunks, concurrency, label, chunk => buildLocalRequest(llm, targetLang, chunk), parseLocalResponse, { timeoutMs, retries: false, ...(signal !== undefined ? { signal } : {}) })
        break
      }
      case 'auxiliary': {
        const snapshot = readModelsSnapshot(this.ctx)
        const targets = resolveAuxiliaryTarget(snapshot)
        const target: RouteTarget | null = targets.translation ?? targets.primary
        if (target === null) {
          throw coded('translate/not-configured', '未配置辅助模型或主模型：请在「模型」面板设置默认模型或翻译辅助模型，或改用其他翻译引擎')
        }
        chunks = chunkText(text, LOCAL_CHUNK_MAX)
        const systemPrompt = localSystemPrompt(cfg.localSystemPrompt, targetLang)
        const ctx = this.deps.llm !== undefined ? { ...(typeof this.ctx === 'object' ? this.ctx : {}), get: (name: string) => (name === 'llm' ? this.deps.llm : this.ctx?.get?.(name)) } : this.ctx
        const result = await runPool(chunks, concurrency, async chunk => await runAuxiliaryChunk(ctx, target, chunk, systemPrompt, signal))
        pieces = result
        return { engine, targetLang, text: joinTranslatedChunks(pieces), chunks: chunks.length, elapsedMs: Date.now() - started, route: target }
      }
      default:
        throw coded('translate/invalid-argument', `不支持的翻译引擎: ${engine}`)
    }

    const proxyIgnored = (engine === 'google' || engine === 'deepl') && (override.proxyUrl ?? cfg.proxyUrl).trim().length > 0
    return {
      engine,
      targetLang,
      text: joinTranslatedChunks(pieces),
      chunks: chunks.length,
      elapsedMs: Date.now() - started,
      ...(proxyIgnored ? { proxyIgnored: true } : {}),
    }
  }

  private async resolveLocal(cfg: TranslateConfig, localOverride: LocalOverride | undefined, targetLang: string): Promise<LocalLlm> {
    const o = localOverride !== null && typeof localOverride === 'object' ? localOverride : {}
    let baseUrl = (o.baseUrl !== undefined ? o.baseUrl : cfg.localBaseUrl).trim()
    let model = (o.model !== undefined ? o.model : cfg.localModel).trim()
    if (baseUrl === '' || model === '') {
      const snapshot = readModelsSnapshot(this.ctx)
      const llama = resolveLocalLlama(snapshot)
      if (baseUrl === '') baseUrl = llama.baseUrl
      if (model === '') model = llama.model
    }
    if (baseUrl.trim() === '') throw coded('translate/not-configured', '未配置本地模型服务地址(设置 → 翻译 → 本地)')
    if (model.trim() === '') throw coded('translate/not-configured', '未配置本地模型名称(设置 → 翻译 → 本地)')
    const apiKey = o.apiKey !== undefined ? o.apiKey : ((await resolveCredential(this.ctx, 'MYCHAT_SETTING_TRANSLATE_LOCAL_KEY')) ?? '')
    return {
      baseUrl,
      apiKey,
      model,
      temperature: o.temperature !== undefined ? o.temperature : cfg.localTemperature,
      systemPrompt: o.systemPrompt !== undefined ? o.systemPrompt : cfg.localSystemPrompt,
      timeoutSecs: o.timeoutSecs !== undefined ? o.timeoutSecs : cfg.localTimeoutSecs,
    }
  }

  /** `request = {baseUrl?, apiKey?}` → `{models, url}` via `GET {base}/v1/models`. */
  async probeLocal(request: any, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const cfg = await this.readConfig()
    let baseUrl = typeof req.baseUrl === 'string' ? req.baseUrl.trim() : ''
    if (baseUrl === '') baseUrl = cfg.localBaseUrl
    if (baseUrl === '') baseUrl = resolveLocalLlama(readModelsSnapshot(this.ctx)).baseUrl
    if (baseUrl.trim() === '') throw coded('translate/invalid-argument', '未配置本地模型服务地址(设置 → 翻译 → 本地)')
    const apiKey = typeof req.apiKey === 'string' ? req.apiKey : ((await resolveCredential(this.ctx, 'MYCHAT_SETTING_TRANSLATE_LOCAL_KEY')) ?? '')
    const url = openaiApiUrl(baseUrl, 'models')
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (apiKey.trim().length > 0) headers.Authorization = `Bearer ${apiKey.trim()}`
    let body: string
    try {
      body = await sendRequest({ url, method: 'GET', headers }, '本地模型服务', {
        timeoutMs: 30_000,
        ...(this.deps.fetchImpl !== undefined ? { fetchImpl: this.deps.fetchImpl } : {}),
        ...(signal !== undefined ? { signal } : {}),
      })
    } catch (error) {
      throw coded('translate/local-probe-failed', (error as Error)?.message ?? String(error))
    }
    try {
      return { models: parseModelsResponse(body), url }
    } catch (error) {
      throw coded('translate/local-probe-failed', (error as Error).message)
    }
  }
}

export { TRANSLATE_SETTING_KEYS, extractRouteTarget }
