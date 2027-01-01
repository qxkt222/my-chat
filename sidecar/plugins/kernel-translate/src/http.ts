/**
 * HTTP transport for `@mychat/kernel-translate` (global fetch; injectable for tests).
 * Classifies failures for the retry policy: 429 / 5xx / network errors / timeouts are retryable; other
 * 4xx and oversize responses are not. Messages never include API keys (callers sanitize too).
 */
import type { EngineHttpRequest } from './engines'
import { isRetryableStatus, retryFailure, truncateForError } from './engines'

export interface FetchResponseLike {
  status: number
  headers?: { get?(name: string): string | null }
  arrayBuffer(): Promise<ArrayBuffer>
  text?(): Promise<string>
}

export type FetchLike = (url: string, init: Record<string, unknown>) => Promise<FetchResponseLike>

export interface SendOptions {
  timeoutMs?: number
  fetchImpl?: FetchLike
  signal?: AbortSignal
  maxBytes?: number
}

export const TRANSLATE_REQUEST_TIMEOUT_MS = 120_000
export const TRANSLATE_MAX_RESPONSE_BYTES = 10 * 1024 * 1024

function retryableError(message: string, retryable: boolean): Error & { retryable: boolean } {
  const error = new Error(message) as Error & { retryable: boolean }
  error.retryable = retryable
  return error
}

/** Send one engine request and return the UTF-8 response body. Throws errors tagged with `.retryable`. */
export async function sendRequest(request: EngineHttpRequest, label: string, options: SendOptions = {}): Promise<string> {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init as RequestInit) as unknown as Promise<FetchResponseLike>)
  const timeoutMs = options.timeoutMs ?? TRANSLATE_REQUEST_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? TRANSLATE_MAX_RESPONSE_BYTES
  const signals: AbortSignal[] = []
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') signals.push(AbortSignal.timeout(timeoutMs))
  if (options.signal !== undefined) signals.push(options.signal)
  const signal = signals.length === 0 ? undefined : signals.length === 1 ? (signals[0] as AbortSignal) : AbortSignal.any(signals)
  let res: FetchResponseLike
  try {
    res = await fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      ...(request.body !== undefined ? { body: request.body } : {}),
      redirect: 'follow',
      ...(signal !== undefined ? { signal } : {}),
    })
  } catch (error) {
    const err = error as { name?: string; message?: string }
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw retryableError(`${label} 请求超时（${Math.round(timeoutMs / 1000)} 秒）`, true)
    throw retryableError(`${label} 请求失败: ${String(err?.message ?? error)}`, true)
  }
  let text: string
  try {
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) throw retryableError(`${label} 响应体过大（上限 ${Math.round(maxBytes / (1024 * 1024))}MB）`, false)
    text = new TextDecoder('utf-8', { fatal: false }).decode(buf)
  } catch (error) {
    if ((error as { retryable?: boolean })?.retryable !== undefined) throw error
    throw retryableError(`${label} 读取响应失败: ${(error as Error)?.message ?? String(error)}`, true)
  }
  if (res.status < 200 || res.status >= 300) {
    throw retryableError(`${label} 错误 HTTP ${res.status}: ${truncateForError(text)}`, isRetryableStatus(res.status))
  }
  return text
}

export { retryFailure }
