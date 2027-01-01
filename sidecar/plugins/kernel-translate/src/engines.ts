/**
 * Translation engines — request builders, response parsers, retry policy and a bounded concurrency pool.
 * TS port of v0.5.0 `commands/translate/{providers,local,retry,command}.rs` and `src-tauri/src/net/url.rs`.
 * Pure module (no I/O; sends are injected): bundled into `lib/index.js` and the unit-test entry `lib/pure.js`.
 */
import { CHUNK_MAX, LOCAL_CHUNK_MAX, chunkText } from './chunk'

export const TRANSLATE_ENGINE_IDS = ['google', 'deepl', 'libre', 'local', 'auxiliary'] as const
export type TranslateEngineId = (typeof TRANSLATE_ENGINE_IDS)[number]

export const TRANSLATE_MAX_ATTEMPTS = 3
export const TRANSLATE_RETRY_BASE_MS = 400

export interface EngineMeta {
  id: TranslateEngineId
  name: string
  needsKey: boolean
  needsUrl: boolean
  description: string
}

export const TRANSLATE_ENGINES: readonly EngineMeta[] = Object.freeze([
  { id: 'google', name: 'Google 翻译', needsKey: false, needsUrl: false, description: '免费网页接口（client=gtx），无需密钥' },
  { id: 'deepl', name: 'DeepL', needsKey: true, needsUrl: false, description: '官方 API（免费档 key 以 :fx 结尾走 api-free）' },
  { id: 'libre', name: 'LibreTranslate', needsKey: false, needsUrl: true, description: '开源自托管或公共实例，需填写服务地址' },
  { id: 'local', name: '本地模型', needsKey: false, needsUrl: true, description: 'OpenAI 兼容端点（Ollama / LM Studio / llama.cpp server），缺省走 local-llama 路由' },
  { id: 'auxiliary', name: '辅助模型', needsKey: false, needsUrl: false, description: 'DSH llm：翻译辅助槽（mychat_models.auxiliary.translation）或默认主模型' },
] as const)

export function isTranslateEngine(value: unknown): value is TranslateEngineId {
  return typeof value === 'string' && (TRANSLATE_ENGINE_IDS as readonly string[]).includes(value)
}

// ── URL helpers (port of net/url.rs) ───────────────────────────────────────

/**
 * Normalize an OpenAI-compatible base URL: strip trailing `/`, `/chat/completions` and a trailing `/vN`.
 *   `https://api.openai.com/v1/chat/completions` → `https://api.openai.com`
 *   `http://localhost:11434/v1/`                → `http://localhost:11434`
 *   `https://host/v1beta/openai/`               → `https://host/v1beta/openai`
 */
export function normalizeBaseUrl(raw: string): string {
  let base = raw.trim().replace(/\/+$/u, '')
  if (base.endsWith('/chat/completions')) base = base.slice(0, -'/chat/completions'.length).replace(/\/+$/u, '')
  const slash = base.lastIndexOf('/')
  if (slash >= 0) {
    const segment = base.slice(slash + 1)
    if (/^v\d+$/u.test(segment)) base = base.slice(0, slash)
  }
  return base.replace(/\/+$/u, '')
}

/** Whether the base URL path already carries a version segment (`/v1`, `/v1beta`, `/v1beta/openai`). */
export function hasVersionSegment(base: string): boolean {
  return base.split('/').some(seg => /^v[a-z0-9]*\d[a-z0-9]*$/iu.test(seg))
}

/** `{base}/v1/{tail}`, or `{base}/{tail}` when the base already has a version segment. */
export function openaiApiUrl(baseUrl: string, tail: string): string {
  const base = normalizeBaseUrl(baseUrl)
  return hasVersionSegment(base) ? `${base}/${tail}` : `${base}/v1/${tail}`
}

/** Error-body truncation: ≤300 code points + `…`. */
export function truncateForError(body: string): string {
  const trimmed = body.trim()
  let count = 0
  let out = ''
  for (const ch of trimmed) {
    if (count >= 300) return `${out}…`
    out += ch
    count += 1
  }
  return trimmed
}

// ── request / response specs ───────────────────────────────────────────────

export interface EngineHttpRequest {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
}

export const GOOGLE_TRANSLATE_URL = 'https://translate.googleapis.com/translate_a/single'

export function buildGoogleRequest(chunk: string, target: string): EngineHttpRequest {
  const form = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: target, dt: 't', q: chunk }).toString()
  return {
    url: GOOGLE_TRANSLATE_URL,
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body: form,
  }
}

/** `translate_a` response: `[[["译文","原文",…],…],…]` — concatenate `[0][n][0]` over the segments. */
export function parseGoogleResponse(body: string): string {
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch (error) {
    throw new Error(`解析失败: ${(error as Error).message}`)
  }
  let out = ''
  if (Array.isArray(json) && Array.isArray(json[0])) {
    for (const seg of json[0]) {
      if (Array.isArray(seg) && typeof seg[0] === 'string') out += seg[0]
    }
  }
  return out
}

/** DeepL free keys end with `:fx` and use the api-free host. */
export function deeplBaseUrl(key: string): string {
  return key.trim().endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com'
}

export function buildDeeplRequest(chunk: string, target: string, key: string): EngineHttpRequest {
  if (key.trim().length === 0) throw new Error('未配置 DeepL API Key(设置 → 翻译)')
  return {
    url: `${deeplBaseUrl(key)}/v2/translate`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `DeepL-Auth-Key ${key.trim()}` },
    body: JSON.stringify({ text: [chunk], target_lang: target }),
  }
}

export function parseDeeplResponse(body: string): string {
  let json: any
  try {
    json = JSON.parse(body)
  } catch (error) {
    throw new Error(`解析失败: ${(error as Error).message}`)
  }
  const piece = json?.translations?.[0]?.text
  if (typeof piece !== 'string') throw new Error('DeepL 响应无译文')
  return piece
}

export function libreEndpoint(url: string): string {
  const base = url.trim().replace(/\/+$/u, '')
  if (base.length === 0) throw new Error('未配置 LibreTranslate 服务地址(设置 → 翻译,如自托管 http://localhost:5000 或公共实例)')
  return `${base}/translate`
}

export function buildLibreRequest(chunk: string, target: string, url: string): EngineHttpRequest {
  return {
    url: libreEndpoint(url),
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: chunk, source: 'auto', target, format: 'text' }),
  }
}

export function parseLibreResponse(body: string): string {
  let json: any
  try {
    json = JSON.parse(body)
  } catch (error) {
    throw new Error(`解析失败: ${(error as Error).message}`)
  }
  if (json !== null && typeof json === 'object' && json.error !== undefined) throw new Error(`LibreTranslate: ${String(json.error)}`)
  const piece = json?.translatedText
  if (typeof piece !== 'string') throw new Error('LibreTranslate 响应无译文')
  return piece
}

// ── local OpenAI-compatible endpoint ───────────────────────────────────────

export const DEFAULT_LOCAL_SYSTEM_PROMPT_TEMPLATE =
  "You are a professional translator. Translate the user's text into {target}. Output only the translation, without explanations or commentary."

/** System prompt for the local model: the user's prompt when set, else the built-in translation instruction. */
export function localSystemPrompt(configured: string, target: string): string {
  const custom = configured.trim()
  if (custom.length > 0) return custom
  return DEFAULT_LOCAL_SYSTEM_PROMPT_TEMPLATE.replace('{target}', target)
}

export interface LocalLlm {
  baseUrl: string
  apiKey?: string
  model: string
  temperature?: number
  systemPrompt?: string
  timeoutSecs?: number
}

export function buildLocalBody(llm: Pick<LocalLlm, 'model' | 'temperature' | 'systemPrompt'>, target: string, chunk: string): Record<string, unknown> {
  return {
    model: llm.model.trim(),
    messages: [
      { role: 'system', content: localSystemPrompt(llm.systemPrompt ?? '', target) },
      { role: 'user', content: chunk },
    ],
    temperature: typeof llm.temperature === 'number' && Number.isFinite(llm.temperature) ? llm.temperature : 0.3,
    stream: false,
  }
}

/** Local request timeout seconds: 0/absent → 120; otherwise clamped to 5..600. */
export function localTimeoutSecs(secs: number | undefined): number {
  if (!(typeof secs === 'number' && Number.isFinite(secs)) || secs === 0) return 120
  return Math.min(600, Math.max(5, Math.trunc(secs)))
}

export function buildLocalRequest(llm: LocalLlm, target: string, chunk: string): EngineHttpRequest {
  if (llm.baseUrl.trim().length === 0) throw new Error('未配置本地模型服务地址(设置 → 翻译 → 本地)')
  if (llm.model.trim().length === 0) throw new Error('未配置本地模型名称(设置 → 翻译 → 本地)')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const key = (llm.apiKey ?? '').trim()
  if (key.length > 0) headers.Authorization = `Bearer ${key}`
  return {
    url: openaiApiUrl(llm.baseUrl, 'chat/completions'),
    method: 'POST',
    headers,
    body: JSON.stringify(buildLocalBody(llm, target, chunk)),
  }
}

export function parseLocalResponse(body: string): string {
  let json: any
  try {
    json = JSON.parse(body)
  } catch (error) {
    throw new Error(`解析失败: ${(error as Error).message}`)
  }
  const content = json?.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new Error(`本地翻译响应无 content: ${truncateForError(body)}`)
  return content
}

/** `GET {base}/v1/models` response → model ids. */
export function parseModelsResponse(body: string): string[] {
  let json: any
  try {
    json = JSON.parse(body)
  } catch (error) {
    throw new Error(`解析模型列表失败: ${(error as Error).message}`)
  }
  const items = json?.data
  if (!Array.isArray(items)) return []
  return items.map((item: any) => item?.id).filter((id: unknown): id is string => typeof id === 'string')
}

// ── retry policy + bounded pool (pure control flow; send/sleep injected) ────

export function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599)
}

export interface RetryableFailure {
  message: string
  retryable: boolean
}

export function retryFailure(message: string, retryable: boolean): RetryableFailure {
  return { message, retryable }
}

/** Exponential backoff delay before attempt `attempt + 1` (0-based attempt index): base, 2·base, 4·base, … */
export function retryDelayMs(attempt: number, baseMs: number = TRANSLATE_RETRY_BASE_MS): number {
  return baseMs * 2 ** Math.max(0, attempt)
}

export interface RetryOptions {
  maxAttempts?: number
  baseDelayMs?: number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Run `attempt(index)` up to `maxAttempts` times; a retryable failure waits `base·2^n` ms before the next try.
 * `attempt` rejects with `RetryableFailure`-shaped errors (`{message, retryable}`) or with any other error
 * (treated as non-retryable). Resolves with the first success; rejects with Error(lastMessage).
 */
export async function retryAsync<T>(attempt: (index: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const maxAttempts = Math.max(1, Math.trunc(options.maxAttempts ?? TRANSLATE_MAX_ATTEMPTS))
  const base = options.baseDelayMs ?? TRANSLATE_RETRY_BASE_MS
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  let lastError = '翻译请求重试耗尽'
  for (let i = 0; i < maxAttempts; i += 1) {
    try {
      return await attempt(i)
    } catch (error) {
      const failure = error as Partial<RetryableFailure> & { message?: string }
      lastError = typeof failure?.message === 'string' ? failure.message : String(error)
      if (failure?.retryable !== true || i + 1 >= maxAttempts) break
      await sleep(retryDelayMs(i, base))
    }
  }
  throw new Error(lastError)
}

/** Run `worker` over `items` with at most `limit` in flight; results keep input order. */
export async function runPool<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const size = Math.max(1, Math.min(items.length, Math.trunc(limit) || 1))
  const results = new Array<R>(items.length)
  let next = 0
  let firstError: unknown
  let failed = false
  const lanes = Array.from({ length: Math.min(size, Math.max(1, items.length)) }, async () => {
    for (;;) {
      if (failed) return
      const index = next
      next += 1
      if (index >= items.length) return
      try {
        results[index] = await worker(items[index] as T, index)
      } catch (error) {
        if (!failed) {
          failed = true
          firstError = error
        }
        return
      }
    }
  })
  await Promise.all(lanes)
  if (failed) throw firstError
  return results
}

/** Join translated chunk pieces with a blank line (the v0.5.0 engines join chunks with `\n\n`). */
export function joinTranslatedChunks(pieces: readonly string[]): string {
  return pieces.join('\n\n')
}

export { CHUNK_MAX, LOCAL_CHUNK_MAX, chunkText }
