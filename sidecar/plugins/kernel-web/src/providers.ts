/**
 * 17 search providers — provider table, request builders and response parsers.
 * TS port of v0.5.0 `src-tauri/src/commands/search.rs` (contract: docs/search-aggregation-contract.md §1).
 * Pure module (no I/O, no network): bundled into `lib/index.js` and the unit-test entry `lib/pure.js`.
 */
import type { SearchItem } from './items'
import { parseDuckDuckGoHtml } from './ddg'
import {
  collapseWhitespace,
  encodeUriComponentStrict,
  isHttpUrl,
  normalizeParagraphWhitespace,
  sanitizeSecret,
  truncateErrorMessage,
  truncateSnippet,
} from './text'

export const DEFAULT_MAX_RESULTS = 10
export const MAX_RESULTS_LIMIT = 50
export const MAX_QUERY_CHARS = 1000
export const MAX_RESPONSE_BODY_BYTES = 10 * 1024 * 1024
export const GENERIC_UA = 'my-chat-search/1.0'
export const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
export const SEARCH_TIMEOUT_MS = 25_000
export const SEARCH_CONNECT_TIMEOUT_MS = 10_000
export const MAX_REDIRECTS = 4

export interface SearchProviderMeta {
  id: string
  name: string
  /** API key required (missing → error). */
  needsKey: boolean
  /** Key optional (firecrawl can run keyless). */
  keyOptional?: boolean
  /** Needs a user-supplied instance URL/port (searxng). */
  needsHost?: boolean
  defaultHost?: string
  /** Legacy settings key (`<id>_key` suffix was DPAPI-encrypted and migrated to a vault ref). */
  keySetting: string | null
  /** Vault reference name (R18: `MYCHAT_SETTING_<KEY>`). */
  keyRef: string | null
}

/** Fixed order (contract §2.2). */
export const SEARCH_PROVIDERS: readonly SearchProviderMeta[] = Object.freeze([
  { id: 'zhipu', name: '智谱', needsKey: true, keySetting: 'search_zhipu_key', keyRef: 'MYCHAT_SETTING_SEARCH_ZHIPU_KEY' },
  { id: 'yuanbao', name: '元宝', needsKey: true, keySetting: 'search_yuanbao_key', keyRef: 'MYCHAT_SETTING_SEARCH_YUANBAO_KEY' },
  { id: 'stepfun', name: 'StepFun', needsKey: true, keySetting: 'search_stepfun_key', keyRef: 'MYCHAT_SETTING_SEARCH_STEPFUN_KEY' },
  { id: 'deepseek', name: 'DeepSeek', needsKey: true, keySetting: 'search_deepseek_key', keyRef: 'MYCHAT_SETTING_SEARCH_DEEPSEEK_KEY' },
  { id: 'bocha', name: '博查', needsKey: true, keySetting: 'search_bocha_key', keyRef: 'MYCHAT_SETTING_SEARCH_BOCHA_KEY' },
  { id: 'tavily', name: 'Tavily', needsKey: true, keySetting: 'search_tavily_key', keyRef: 'MYCHAT_SETTING_SEARCH_TAVILY_KEY' },
  { id: 'exa', name: 'Exa', needsKey: true, keySetting: 'search_exa_key', keyRef: 'MYCHAT_SETTING_SEARCH_EXA_KEY' },
  { id: 'jina', name: 'Jina', needsKey: true, keySetting: 'search_jina_key', keyRef: 'MYCHAT_SETTING_SEARCH_JINA_KEY' },
  { id: 'firecrawl', name: 'Firecrawl', needsKey: false, keyOptional: true, keySetting: 'search_firecrawl_key', keyRef: 'MYCHAT_SETTING_SEARCH_FIRECRAWL_KEY' },
  { id: 'parallel', name: 'Parallel', needsKey: true, keySetting: 'search_parallel_key', keyRef: 'MYCHAT_SETTING_SEARCH_PARALLEL_KEY' },
  { id: 'querit', name: 'Querit', needsKey: true, keySetting: 'search_querit_key', keyRef: 'MYCHAT_SETTING_SEARCH_QUERIT_KEY' },
  { id: 'searchapi', name: 'SearchApi', needsKey: true, keySetting: 'search_searchapi_key', keyRef: 'MYCHAT_SETTING_SEARCH_SEARCHAPI_KEY' },
  { id: 'serply', name: 'Serply', needsKey: true, keySetting: 'search_serply_key', keyRef: 'MYCHAT_SETTING_SEARCH_SERPLY_KEY' },
  { id: 'serpkite', name: 'SerpKite', needsKey: true, keySetting: 'search_serpkite_key', keyRef: 'MYCHAT_SETTING_SEARCH_SERPKITE_KEY' },
  { id: 'desearch', name: 'Desearch', needsKey: true, keySetting: 'search_desearch_key', keyRef: 'MYCHAT_SETTING_SEARCH_DESEARCH_KEY' },
  { id: 'searxng', name: 'SearXNG', needsKey: false, needsHost: true, keySetting: null, keyRef: null },
  { id: 'duckduckgo', name: 'DuckDuckGo', needsKey: false, defaultHost: 'https://html.duckduckgo.com/html/', keySetting: null, keyRef: null },
] as const)

export const SEARCH_PROVIDER_IDS: readonly string[] = Object.freeze(SEARCH_PROVIDERS.map(p => p.id))

/** Vault ref for the SearXNG basic-auth password (`search_searxng_password` is a migrated secret setting). */
export const SEARXNG_PASSWORD_REF = 'MYCHAT_SETTING_SEARCH_SEARXNG_PASSWORD'

export function getSearchProvider(id: string): SearchProviderMeta | undefined {
  const key = id.trim().toLowerCase()
  return SEARCH_PROVIDERS.find(p => p.id === key)
}

/** Legacy settings key of a provider's API key (`search_<id>_key`) or null. */
export function providerKeySetting(id: string): string | null {
  return getSearchProvider(id)?.keySetting ?? null
}

export function providerDisplayName(provider: string): string {
  const key = provider.trim().toLowerCase()
  return SEARCH_PROVIDERS.find(p => p.id === key)?.name ?? provider
}

export function requiresKey(provider: string): boolean {
  const meta = getSearchProvider(provider)
  return meta !== undefined && meta.needsKey
}

export interface SearchRequestInput {
  provider: string
  query: string
  apiKey?: string | null
  maxResults?: number
  apiHost?: string | null
  engines?: string | null
  basicAuthUsername?: string | null
  basicAuthPassword?: string | null
}

export interface RequestSpec {
  method: 'GET' | 'POST'
  url: string
  headers: Array<[string, string]>
  body?: string
}

function nonEmpty(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

const bearer = (key: string): [string, string] => ['Authorization', `Bearer ${key}`]
const accept = (value: string): [string, string] => ['Accept', value]
const contentTypeJson = (): [string, string] => ['Content-Type', 'application/json']

function jsonPost(url: string, headers: Array<[string, string]>, body: unknown): RequestSpec {
  return { method: 'POST', url, headers, body: JSON.stringify(body) }
}

/** Append `path` unless `base` already ends with it; a trailing slash in `path` is preserved (serply). */
export function endpointUrl(base: string, path: string): string {
  const b = base.replace(/\/+$/u, '')
  const p = path.replace(/\/+$/u, '')
  if (p.length > 0 && b.endsWith(p)) return path.endsWith('/') ? `${b}/` : b
  return `${b}${path}`
}

/** Normalize `/(v1/)?<tail>` suffixes to `/v1<tail>` for stepfun / querit / deepseek host overrides. */
export function v1Endpoint(base: string, tail: string): string {
  const b = base.replace(/\/+$/u, '')
  const full = `/v1${tail}`
  if (b.endsWith(full)) return b
  if (b.endsWith(tail)) {
    const prefix = b.slice(0, b.length - tail.length).replace(/\/+$/u, '')
    return prefix.endsWith('/v1') ? `${prefix}${tail}` : `${prefix}${full}`
  }
  return b.endsWith('/v1') ? `${b}${tail}` : `${b}${full}`
}

function clampMaxResults(n: number | undefined): number {
  const value = typeof n === 'number' && Number.isFinite(n) ? Math.trunc(n) : DEFAULT_MAX_RESULTS
  return Math.max(1, Math.min(MAX_RESULTS_LIMIT, value))
}

/** Build the HTTP request for one provider from the current settings (pure). Throws with a user-readable message. */
export function buildRequest(input: SearchRequestInput): RequestSpec {
  const provider = input.provider.trim().toLowerCase()
  const query = input.query
  const key = nonEmpty(input.apiKey)
  const host = nonEmpty(input.apiHost)
  const maxResults = clampMaxResults(input.maxResults)

  if (requiresKey(provider) && key === undefined) {
    throw new Error(`请先在设置中填写 ${providerDisplayName(provider)} 的 API Key`)
  }

  switch (provider) {
    case 'zhipu': {
      const url = host ?? 'https://open.bigmodel.cn/api/paas/v4/web_search'
      const body = { search_query: query, search_engine: 'search_std', search_intent: false, count: maxResults }
      return jsonPost(url, [bearer(key ?? ''), contentTypeJson()], body)
    }
    case 'yuanbao': {
      const base = host ?? 'https://api.wsa.cloud.tencent.com'
      const cnt = Math.min(50, Math.max(10, Math.ceil(Math.max(1, Math.min(MAX_RESULTS_LIMIT, maxResults)) / 10) * 10))
      return jsonPost(endpointUrl(base, '/SearchPro'), [bearer(key ?? ''), contentTypeJson()], { Query: query, Cnt: cnt })
    }
    case 'stepfun': {
      const base = host ?? 'https://api.stepfun.com'
      return jsonPost(v1Endpoint(base, '/search'), [bearer(key ?? ''), contentTypeJson()], { query, n: Math.min(maxResults, 20) })
    }
    case 'deepseek': {
      const base = host ?? 'https://api.deepseek.com'
      return jsonPost(v1Endpoint(base, '/tools/search'), [bearer(key ?? ''), accept('application/json'), contentTypeJson()], {
        query,
        count: maxResults,
      })
    }
    case 'bocha': {
      const base = host ?? 'https://api.bochaai.com'
      return jsonPost(endpointUrl(base, '/v1/web-search'), [bearer(key ?? ''), contentTypeJson()], { query, count: maxResults, summary: true })
    }
    case 'tavily': {
      const base = host ?? 'https://api.tavily.com'
      return jsonPost(endpointUrl(base, '/search'), [bearer(key ?? ''), contentTypeJson()], { query, max_results: maxResults })
    }
    case 'exa': {
      const base = host ?? 'https://api.exa.ai'
      return jsonPost(endpointUrl(base, '/search'), [['x-api-key', key ?? ''], contentTypeJson()], {
        query,
        numResults: maxResults,
        contents: { text: true },
      })
    }
    case 'jina': {
      const base = host ?? 'https://s.jina.ai'
      const url = `${base.replace(/\/+$/u, '')}/${encodeUriComponentStrict(query)}`
      return { method: 'GET', url, headers: [accept('application/json'), bearer(key ?? '')] }
    }
    case 'firecrawl': {
      const base = host ?? 'https://api.firecrawl.dev'
      const headers: Array<[string, string]> = []
      if (key !== undefined) headers.push(bearer(key))
      headers.push(contentTypeJson())
      return jsonPost(endpointUrl(base, '/v2/search'), headers, {
        query,
        limit: maxResults,
        scrapeOptions: { formats: ['markdown'] },
      })
    }
    case 'parallel': {
      const base = host ?? 'https://api.parallel.ai'
      return jsonPost(endpointUrl(base, '/v1/search'), [['x-api-key', key ?? ''], contentTypeJson()], {
        objective: query,
        search_queries: [query],
        advanced_settings: { max_results: maxResults },
      })
    }
    case 'querit': {
      const base = host ?? 'https://api.querit.ai'
      return jsonPost(v1Endpoint(base, '/search'), [bearer(key ?? ''), contentTypeJson()], { query, count: maxResults })
    }
    case 'searchapi': {
      const base = host ?? 'https://www.searchapi.io'
      const endpoint = endpointUrl(base, '/api/v1/search')
      return { method: 'GET', url: `${endpoint}?engine=google&q=${encodeUriComponentStrict(query)}`, headers: [bearer(key ?? '')] }
    }
    case 'serply': {
      const base = host ?? 'https://api.serply.io'
      const endpoint = endpointUrl(base, '/v1/search/')
      return {
        method: 'GET',
        url: `${endpoint}?q=${encodeUriComponentStrict(query)}&num=${maxResults}`,
        headers: [accept('application/json'), ['X-Api-Key', key ?? '']],
      }
    }
    case 'serpkite': {
      const base = host ?? 'https://api.serpkite.com'
      const endpoint = endpointUrl(base, '/v1/search')
      return {
        method: 'GET',
        url: `${endpoint}?q=${encodeUriComponentStrict(query)}&num=${maxResults}`,
        headers: [accept('application/json'), bearer(key ?? '')],
      }
    }
    case 'desearch': {
      const base = host ?? 'https://api.desearch.ai'
      const endpoint = endpointUrl(base, '/web')
      // Desearch REST /web takes the raw key without a Bearer prefix.
      return {
        method: 'GET',
        url: `${endpoint}?query=${encodeUriComponentStrict(query)}`,
        headers: [accept('application/json'), ['Authorization', key ?? '']],
      }
    }
    case 'searxng': {
      if (host === undefined) throw new Error('请先在设置中填写 SearXNG 实例地址')
      const base = host.replace(/\/+$/u, '')
      const endpoint = base.endsWith('/search') ? base : `${base}/search`
      let url = `${endpoint}?q=${encodeUriComponentStrict(query)}&language=auto&format=json`
      const enginesRaw = nonEmpty(input.engines)
      if (enginesRaw !== undefined) {
        const engines = enginesRaw
          .split(',')
          .map(part => part.trim())
          .filter(part => part.length > 0)
          .join(',')
        if (engines.length > 0) url += `&engines=${encodeUriComponentStrict(engines)}`
      }
      const headers: Array<[string, string]> = []
      const user = nonEmpty(input.basicAuthUsername)
      if (user !== undefined) {
        const password = input.basicAuthPassword ?? ''
        const token = Buffer.from(`${user}:${password}`, 'utf8').toString('base64')
        headers.push(['Authorization', `Basic ${token}`])
      }
      return { method: 'GET', url, headers }
    }
    case 'duckduckgo': {
      const endpoint =
        host === undefined
          ? 'https://html.duckduckgo.com/html/'
          : host.replace(/\/+$/u, '').endsWith('/html')
            ? `${host.replace(/\/+$/u, '')}/`
            : `${host.replace(/\/+$/u, '')}/html/`
      return { method: 'GET', url: `${endpoint}?q=${encodeUriComponentStrict(query)}`, headers: [accept('text/html')] }
    }
    default:
      throw new Error(`不支持的搜索服务商: ${input.provider}`)
  }
}

// ── lenient JSON access ────────────────────────────────────────────────────

function valueToStringOpt(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined
  if (typeof value === 'boolean') return String(value)
  return undefined
}

function pickString(value: unknown, keys: string[]): string {
  if (value === null || typeof value !== 'object') return ''
  const record = value as Record<string, unknown>
  for (const key of keys) {
    const found = valueToStringOpt(record[key])
    if (found !== undefined && found.trim().length > 0) return found
  }
  return ''
}

function getPath(root: unknown, path: string[]): unknown {
  let current: unknown = root
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

function arrayAtPath(root: unknown, path: string[]): unknown[] {
  const value = getPath(root, path)
  return Array.isArray(value) ? value : []
}

function valueAsInt(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^[+-]?\d+$/u.test(trimmed)) return Number.parseInt(trimmed, 10)
  }
  return null
}

function parseSimple(root: unknown, arrayPath: string[], titleKeys: string[], urlKeys: string[], snippetKeys: string[]): SearchItem[] {
  const out: SearchItem[] = []
  for (const entry of arrayAtPath(root, arrayPath)) {
    const url = pickString(entry, urlKeys)
    if (url.trim().length === 0) continue
    out.push({ title: pickString(entry, titleKeys), url, snippet: pickString(entry, snippetKeys) })
  }
  return out
}

function yuanbaoErrorMessage(error: unknown): string | null {
  if (typeof error === 'string') {
    const trimmed = error.trim()
    return trimmed.length === 0 ? null : trimmed
  }
  if (error !== null && typeof error === 'object' && !Array.isArray(error)) {
    const code = pickString(error, ['Code', 'code'])
    const message = pickString(error, ['Message', 'message'])
    if (code === '' && message === '') return null
    if (code === '') return message
    if (message === '') return `Code ${code}`
    return `${message} (Code ${code})`
  }
  return null
}

function parseYuanbao(root: unknown): SearchItem[] {
  const response = getPath(root, ['Response'])
  if (response === null || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('元宝搜索响应格式异常（缺少 Response）')
  }
  const rec = response as Record<string, unknown>
  const errorMessage = yuanbaoErrorMessage(rec.Error)
  if (errorMessage !== null) throw new Error(`元宝搜索错误: ${errorMessage}`)
  const pages = rec.Pages
  if (!Array.isArray(pages)) throw new Error('元宝搜索响应格式异常（缺少 Pages）')
  const items: SearchItem[] = []
  for (const page of pages) {
    let obj: unknown = null
    if (typeof page === 'string') {
      try {
        obj = JSON.parse(page)
      } catch {
        obj = null
      }
    } else if (page !== null && typeof page === 'object') {
      obj = page
    }
    if (obj === null || typeof obj !== 'object') continue
    const url = pickString(obj, ['url'])
    if (url.trim().length === 0) continue
    items.push({ title: pickString(obj, ['title']), url, snippet: pickString(obj, ['content', 'passage']) })
  }
  return items
}

function parseBocha(root: unknown): SearchItem[] {
  const rec = (root ?? {}) as Record<string, unknown>
  if (rec.code !== undefined && rec.code !== null) {
    if (valueAsInt(rec.code) !== 200) {
      const msg = pickString(root, ['msg', 'error_msg', 'error', 'message'])
      throw new Error(`博查搜索错误: ${msg.length === 0 ? `code ${valueToStringOpt(rec.code) ?? ''}` : msg}`)
    }
  } else {
    const webPages = getPath(root, ['data', 'webPages'])
    if (webPages === undefined || webPages === null) throw new Error('bocha 响应缺少 code')
  }
  return parseSimple(root, ['data', 'webPages', 'value'], ['name'], ['url'], ['summary', 'snippet'])
}

function parseFirecrawl(root: unknown): SearchItem[] {
  const rec = (root ?? {}) as Record<string, unknown>
  if (rec.success === false) {
    const msg = pickString(root, ['error', 'message'])
    throw new Error(`Firecrawl 搜索错误: ${msg.length === 0 ? '未知错误' : msg}`)
  }
  return parseSimple(root, ['data', 'web'], ['title'], ['url'], ['markdown', 'description'])
}

function parseParallel(root: unknown): SearchItem[] {
  const items: SearchItem[] = []
  for (const entry of arrayAtPath(root, ['results'])) {
    const url = pickString(entry, ['url'])
    if (url.trim().length === 0) continue
    const excerpts = getPath(entry, ['excerpts'])
    const snippet = Array.isArray(excerpts)
      ? excerpts
          .map(valueToStringOpt)
          .filter((s): s is string => s !== undefined)
          .map(s => s.trim())
          .filter(s => s.length > 0)
          .join('\n\n')
      : ''
    items.push({ title: pickString(entry, ['title']), url, snippet })
  }
  return items
}

function parseQuerit(root: unknown): SearchItem[] {
  const rec = (root ?? {}) as Record<string, unknown>
  if (rec.error_code !== undefined && rec.error_code !== null) {
    if (valueAsInt(rec.error_code) !== 200) {
      const msg = pickString(root, ['error_msg', 'msg', 'error'])
      throw new Error(`Querit 搜索错误: ${msg.length === 0 ? `error_code ${valueToStringOpt(rec.error_code) ?? ''}` : msg}`)
    }
  } else if (rec.results === undefined || rec.results === null) {
    throw new Error('querit 响应缺少 error_code')
  }
  return parseSimple(root, ['results', 'result'], ['title', 'site_name', 'snippet', 'url'], ['url'], ['snippet'])
}

/** Parse one provider response body into raw items (no finalize). Throws on business errors. */
export function parseResponse(provider: string, body: string): SearchItem[] {
  const id = provider.trim().toLowerCase()
  if (id === 'duckduckgo') return parseDuckDuckGoHtml(body)
  let root: unknown
  try {
    root = JSON.parse(body)
  } catch (error) {
    throw new Error(`${providerDisplayName(id)} 响应不是有效的 JSON: ${(error as Error).message}`)
  }
  switch (id) {
    case 'zhipu':
      return parseSimple(root, ['search_result'], ['title'], ['link'], ['content'])
    case 'yuanbao':
      return parseYuanbao(root)
    case 'stepfun':
      return parseSimple(root, ['results'], ['title'], ['url'], ['content', 'snippet'])
    case 'deepseek':
      return parseSimple(root, ['results'], ['title'], ['url'], ['content', 'summary', 'snippet'])
    case 'bocha':
      return parseBocha(root)
    case 'tavily':
      return parseSimple(root, ['results'], ['title'], ['url'], ['content'])
    case 'exa':
      return parseSimple(root, ['results'], ['title'], ['url'], ['text'])
    case 'jina': {
      const path = Array.isArray(getPath(root, ['data'])) ? ['data'] : ['results']
      return parseSimple(root, path, ['title'], ['url'], ['content', 'description'])
    }
    case 'firecrawl':
      return parseFirecrawl(root)
    case 'parallel':
      return parseParallel(root)
    case 'querit':
      return parseQuerit(root)
    case 'searchapi':
      return parseSimple(root, ['organic_results'], ['title'], ['link'], ['snippet'])
    case 'serply':
      return parseSimple(root, ['results'], ['title'], ['link'], ['description'])
    case 'serpkite':
      return parseSimple(root, ['results'], ['title'], ['link'], ['snippet'])
    case 'desearch':
      return parseSimple(root, ['data'], ['title'], ['link'], ['snippet'])
    case 'searxng':
      return parseSimple(root, ['results'], ['title'], ['url'], ['content', 'snippet']).filter(item => isHttpUrl(item.url))
    default:
      throw new Error(`不支持的搜索服务商: ${provider}`)
  }
}

/** Unified post-processing: http(s)-only URLs, collapsed titles, paragraph-normalized snippets, cap. */
export function finalize(items: readonly SearchItem[], maxResults: number): SearchItem[] {
  const limit = Math.trunc(maxResults)
  if (!(limit > 0)) return []
  const out: SearchItem[] = []
  for (const item of items) {
    const url = item.url.trim()
    if (!isHttpUrl(url)) continue
    out.push({
      title: collapseWhitespace(item.title),
      url,
      snippet: truncateSnippet(normalizeParagraphWhitespace(item.snippet)),
    })
    if (out.length >= limit) break
  }
  return out
}

// ── error body parsing ─────────────────────────────────────────────────────

export function extractErrorMessage(body: string): string | null {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    return null
  }
  if (value === null || typeof value !== 'object') return null
  const rec = value as Record<string, unknown>
  const candidates: Array<string | undefined> = [valueToStringOpt(rec.message), valueToStringOpt(rec.error_msg), valueToStringOpt(rec.msg)]
  if (rec.error !== undefined) {
    if (rec.error !== null && typeof rec.error === 'object') candidates.push(valueToStringOpt((rec.error as Record<string, unknown>).message))
    else candidates.push(valueToStringOpt(rec.error))
  }
  const yuanbaoError = getPath(value, ['Response', 'Error'])
  if (yuanbaoError !== undefined) candidates.push(yuanbaoErrorMessage(yuanbaoError) ?? undefined)
  for (const raw of candidates) {
    if (raw === undefined) continue
    const cleaned = collapseWhitespace(raw)
    if (cleaned.length > 0) return truncateErrorMessage(cleaned)
  }
  return null
}

export function formatHttpError(status: number, body: string): string {
  const message = extractErrorMessage(body)
  return message === null ? `HTTP ${status}` : `HTTP ${status}: ${message}`
}

/** Validate and normalize the search query (trim, non-empty, ≤ 1000 chars). */
export function validateQuery(query: unknown): string {
  if (typeof query !== 'string') throw new Error('搜索关键词不能为空')
  const trimmed = query.trim()
  if (trimmed.length === 0) throw new Error('搜索关键词不能为空')
  let count = 0
  for (const _ch of trimmed) {
    count += 1
    if (count > MAX_QUERY_CHARS) throw new Error('搜索词过长（最多 1000 字）')
  }
  return trimmed
}

export { sanitizeSecret }
