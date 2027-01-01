/**
 * HTTP transport for `@mychat/kernel-media` (global fetch; injectable for unit tests):
 * byte-capped body reads (32 MiB images / 10 MiB JSON), timeout, text decode, JSON parse.
 */
import { MAX_IMAGE_BYTES, tooLargeMessage, truncateForError } from './draw'

export interface FetchResponseLike {
  status: number
  headers: { get(name: string): string | null }
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel?(): Promise<void> } } | null
  arrayBuffer?(): Promise<ArrayBuffer>
}

export type FetchLike = (url: string, init: Record<string, unknown>) => Promise<FetchResponseLike>

export interface MediaFetchOptions {
  fetchImpl?: FetchLike
  timeoutMs?: number
  signal?: AbortSignal
  maxBytes?: number
}

export interface RawResponse {
  status: number
  contentType: string
  bytes: Uint8Array
}

export const JSON_MAX_BYTES = 10 * 1024 * 1024
export const IMAGE_TIMEOUT_MS = 300_000
export const LONG_TIMEOUT_MS = 120_000

export function decodeText(bytes: Uint8Array): string {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

async function readCapped(res: FetchResponseLike, maxBytes: number, tooLarge: () => string): Promise<Uint8Array> {
  const declared = res.headers?.get?.('content-length') ?? null
  if (declared !== null && /^\d+$/u.test(declared.trim()) && Number(declared) > maxBytes) throw new Error(tooLarge())
  const chunks: Uint8Array[] = []
  let total = 0
  if (res.body !== null && res.body !== undefined && typeof res.body.getReader === 'function') {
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
        throw new Error(tooLarge())
      }
      chunks.push(value)
    }
  } else if (typeof res.arrayBuffer === 'function') {
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) throw new Error(tooLarge())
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

/**
 * Perform one HTTP request and return `{status, contentType, bytes}`. Non-2xx statuses resolve (callers
 * decide how to phrase them); transport/timeout/oversize errors throw `Error(message)`.
 */
export async function fetchBytes(url: string, init: { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: string }, label: string, options: MediaFetchOptions = {}): Promise<RawResponse> {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((u, i) => fetch(u, i as RequestInit) as unknown as Promise<FetchResponseLike>)
  const timeoutMs = options.timeoutMs ?? LONG_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? JSON_MAX_BYTES
  const tooLarge = maxBytes === MAX_IMAGE_BYTES ? tooLargeMessage : () => `响应体过大（上限 ${Math.round(maxBytes / (1024 * 1024))}MB）`
  const signals: AbortSignal[] = []
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') signals.push(AbortSignal.timeout(timeoutMs))
  if (options.signal !== undefined) signals.push(options.signal)
  const signal = signals.length === 0 ? undefined : signals.length === 1 ? (signals[0] as AbortSignal) : AbortSignal.any(signals)
  let res: FetchResponseLike
  try {
    res = await fetchImpl(url, {
      method: init.method,
      headers: { ...(init.headers ?? {}) },
      ...(init.body !== undefined ? { body: init.body } : {}),
      redirect: 'follow',
      ...(signal !== undefined ? { signal } : {}),
    })
  } catch (error) {
    const err = error as { name?: string; message?: string }
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new Error(`${label} 超时（${Math.round(timeoutMs / 1000)} 秒）`)
    throw new Error(`${label}: ${String(err?.message ?? error)}`)
  }
  const contentType = String(res.headers?.get?.('content-type') ?? '')
  let bytes: Uint8Array
  try {
    bytes = await readCapped(res, maxBytes, tooLarge)
  } catch (error) {
    if ((error as Error)?.message === tooLarge()) throw error
    throw new Error(`${label} 读取响应失败: ${(error as Error)?.message ?? String(error)}`)
  }
  return { status: res.status, contentType, bytes }
}

/** Parse a JSON body or throw `${label} 解析响应失败: ...`. */
export function parseJsonBody(res: RawResponse, label: string): any {
  const text = decodeText(res.bytes)
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${label} 解析响应失败: ${(error as Error).message}: ${truncateForError(text)}`)
  }
}

/** Non-2xx error with the (truncated) decoded body. */
export function httpErrorOf(res: RawResponse, label: string): Error {
  return new Error(`${label} 错误 ${res.status}: ${truncateForError(decodeText(res.bytes))}`)
}

/** Read an image response: 2xx status + Content-Type precheck (text/json/html rejected) + size cap. */
export function imageBytesOf(res: RawResponse, label: string): Uint8Array {
  if (res.status < 200 || res.status >= 300) throw httpErrorOf(res, label)
  const lowered = res.contentType.toLowerCase()
  if (lowered.startsWith('text/') || lowered.includes('json') || lowered.includes('html')) {
    throw new Error(`响应不是图片(Content-Type: ${lowered})`)
  }
  if (res.bytes.length === 0) throw new Error('下载到的图片为空')
  return res.bytes
}
