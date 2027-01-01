/**
 * HTTP execution for `@mychat/kernel-web` (port of the Rust `execute_request` / `redirect_policy` /
 * `decode_body_bytes` / `check_body_limit` of v0.5.0 `commands/search.rs`).
 *
 * - same-origin redirects only (≤ MAX_REDIRECTS hops): a cross-origin 3xx is returned as-is so custom
 *   auth headers (`x-api-key`, `X-Api-Key`) never travel to another host;
 * - hard response-body cap (10 MiB) checked on Content-Length and while streaming;
 * - UTF-8 (BOM-stripped) with GB18030 fallback.
 *
 * Uses the global `fetch`; tests inject a stub fetch. No external package imports (unit-testable).
 */
import type { RequestSpec } from './providers'
import { MAX_REDIRECTS, MAX_RESPONSE_BODY_BYTES, SEARCH_TIMEOUT_MS, providerDisplayName } from './providers'

export interface FetchResponseLike {
  status: number
  headers: { get(name: string): string | null }
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel?(): Promise<void> } } | null
  arrayBuffer?(): Promise<ArrayBuffer>
}

export type FetchLike = (url: string, init: Record<string, unknown>) => Promise<FetchResponseLike>

export interface ExecuteOptions {
  fetchImpl?: FetchLike
  timeoutMs?: number
  maxBytes?: number
  signal?: AbortSignal
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308])

/** Origin = scheme + host + effective port. Returns null for unparsable URLs. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url)
    const port = u.port !== '' ? u.port : u.protocol === 'https:' ? '443' : u.protocol === 'http:' ? '80' : ''
    return `${u.protocol}//${u.hostname.toLowerCase()}:${port}`
  } catch {
    return null
  }
}

export function sameOrigin(a: string, b: string): boolean {
  const oa = originOf(a)
  return oa !== null && oa === originOf(b)
}

/** Decode a response body: strict UTF-8 first, GB18030 fallback; strips a leading BOM. */
export function decodeBodyBytes(bytes: Uint8Array): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      text = new TextDecoder('gb18030', { fatal: false }).decode(bytes)
    } catch {
      text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    }
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

export class BodyTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`响应体过大（上限 ${Math.round(limitBytes / (1024 * 1024))}MB）`)
    this.name = 'BodyTooLargeError'
  }
}

async function readBodyWithCap(res: FetchResponseLike, maxBytes: number): Promise<Uint8Array> {
  const declared = res.headers.get('content-length')
  if (declared !== null && /^\d+$/u.test(declared.trim()) && Number(declared) > maxBytes) throw new BodyTooLargeError(maxBytes)
  const chunks: Uint8Array[] = []
  let total = 0
  if (res.body !== null && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue
      total += value.byteLength
      if (total > maxBytes) {
        try {
          await reader.cancel?.()
        } catch {
          /* best effort */
        }
        throw new BodyTooLargeError(maxBytes)
      }
      chunks.push(value)
    }
  } else if (typeof res.arrayBuffer === 'function') {
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) throw new BodyTooLargeError(maxBytes)
    chunks.push(buf)
    total = buf.byteLength
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** Execute one search request spec. Returns `{status, body}`; throws on transport/timeout/oversize errors. */
export async function executeRequest(spec: RequestSpec, provider: string, options: ExecuteOptions = {}): Promise<{ status: number; body: string }> {
  const label = providerDisplayName(provider)
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init as RequestInit) as unknown as Promise<FetchResponseLike>)
  const timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? MAX_RESPONSE_BODY_BYTES
  const signals: AbortSignal[] = []
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') signals.push(AbortSignal.timeout(timeoutMs))
  if (options.signal !== undefined) signals.push(options.signal)
  const signal = signals.length === 0 ? undefined : signals.length === 1 ? (signals[0] as AbortSignal) : AbortSignal.any(signals)

  let url = spec.url
  let method: 'GET' | 'POST' = spec.method
  let body = spec.body
  for (let hop = 0; ; hop += 1) {
    let res: FetchResponseLike
    try {
      res = await fetchImpl(url, {
        method,
        headers: Object.fromEntries(spec.headers),
        ...(body !== undefined ? { body } : {}),
        redirect: 'manual',
        ...(signal !== undefined ? { signal } : {}),
      })
    } catch (error) {
      const err = error as { name?: string; message?: string }
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new Error(`${label} 请求超时（${Math.round(timeoutMs / 1000)} 秒）`)
      throw new Error(`${label} 请求失败: ${String(err?.message ?? error)}`)
    }
    if (REDIRECT_STATUS.has(res.status)) {
      const location = res.headers.get('location')
      if (location === null || location.trim() === '') return { status: res.status, body: '' }
      if (hop >= MAX_REDIRECTS) throw new Error(`${label} 请求失败: 重定向次数过多`)
      let next: string
      try {
        next = new URL(location, url).toString()
      } catch {
        return { status: res.status, body: '' }
      }
      if (!sameOrigin(url, next)) {
        // Cross-origin redirect: never carry auth headers along; surface the 3xx as a non-2xx response.
        return { status: res.status, body: '' }
      }
      url = next
      if (res.status === 303) {
        method = 'GET'
        body = undefined
      }
      continue
    }
    let bytes: Uint8Array
    try {
      bytes = await readBodyWithCap(res, maxBytes)
    } catch (error) {
      if (error instanceof BodyTooLargeError) throw new Error(`${label} ${error.message}`)
      const err = error as { name?: string; message?: string }
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new Error(`${label} 请求超时（${Math.round(timeoutMs / 1000)} 秒）`)
      throw new Error(`${label} 读取响应失败: ${String(err?.message ?? error)}`)
    }
    return { status: res.status, body: decodeBodyBytes(bytes) }
  }
}
