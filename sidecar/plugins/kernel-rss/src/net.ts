/**
 * Network helpers for kernel-rss: bounded HTTP GET (timeout, body size cap, conditional headers) and
 * full-text article extraction (linkedom + @mozilla/readability). No dependency on DSH services; the caller
 * passes the feed's URL. Only http/https URLs are accepted.
 */
import { parseHTML } from 'linkedom'
import { Readability } from '@mozilla/readability'
import { htmlToText, sanitizeHtml } from './sanitize'
import { FeedParseError } from './feed'

export const DEFAULT_FETCH_TIMEOUT_MS = 12_000
export const DEFAULT_MAX_FEED_BYTES = 5 * 1024 * 1024
export const DEFAULT_MAX_ARTICLE_BYTES = 4 * 1024 * 1024
export const RSS_USER_AGENT = 'my-chat-rss/0.6 (+local feed reader; honors ETag/Last-Modified)'

export class RssFetchError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'RssFetchError'
    this.code = code
  }
}

/** Validate + normalize a feed / article URL (http/https only, ≤ 2048 chars). */
export function normalizeHttpUrl(raw: unknown, what = 'url'): string {
  if (typeof raw !== 'string' || raw.trim() === '') throw new FeedParseError(`${what} must be a non-empty string`, 'rss/invalid-url')
  const trimmed = raw.trim()
  if (trimmed.length > 2048) throw new FeedParseError(`${what} is too long`, 'rss/invalid-url')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new FeedParseError(`${what} is not a valid absolute URL`, 'rss/invalid-url')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new FeedParseError(`${what} must use http:// or https://`, 'rss/invalid-url')
  parsed.hash = ''
  return parsed.toString()
}

function charsetOf(contentType: string | null): string {
  if (typeof contentType !== 'string') return 'utf-8'
  const m = /charset\s*=\s*"?([a-zA-Z0-9_\-]+)"?/i.exec(contentType)
  return m === null ? 'utf-8' : m[1]!.toLowerCase()
}

function decodeBody(bytes: Uint8Array, contentType: string | null): string {
  const charset = charsetOf(contentType)
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes)
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  }
}

export interface HttpGetOptions {
  etag?: string | null
  lastModified?: string | null
  timeoutMs?: number
  maxBytes?: number
  accept?: string
  fetchImpl?: typeof fetch
}

export interface HttpGetResult {
  status: number
  notModified: boolean
  ok: boolean
  body: string
  finalUrl: string
  etag: string | null
  lastModified: string | null
  bytes: number
  contentType: string | null
}

/** Bounded GET: follows redirects (fetch default), aborts after `timeoutMs`, rejects bodies over `maxBytes`. */
export async function httpGet(url: string, options: HttpGetOptions = {}): Promise<HttpGetResult> {
  const target = normalizeHttpUrl(url)
  const doFetch = options.fetchImpl ?? fetch
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Math.max(50, Math.trunc(Number(options.timeoutMs))) : DEFAULT_FETCH_TIMEOUT_MS
  const maxBytes = Number.isFinite(Number(options.maxBytes)) ? Math.max(1024, Math.trunc(Number(options.maxBytes))) : DEFAULT_MAX_FEED_BYTES
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`timeout after ${timeoutMs} ms`)), timeoutMs)
  if (typeof (timer as any).unref === 'function') (timer as any).unref()
  const headers: Record<string, string> = {
    'user-agent': RSS_USER_AGENT,
    accept: options.accept ?? 'application/rss+xml, application/atom+xml, application/rdf+xml, application/xml;q=0.9, text/xml;q=0.8, text/html;q=0.7, */*;q=0.5',
  }
  if (typeof options.etag === 'string' && options.etag !== '') headers['if-none-match'] = options.etag
  if (typeof options.lastModified === 'string' && options.lastModified !== '') headers['if-modified-since'] = options.lastModified
  let response: Response
  try {
    response = await doFetch(target, { method: 'GET', headers, redirect: 'follow', signal: controller.signal })
  } catch (error) {
    clearTimeout(timer)
    const message = (error as Error)?.name === 'AbortError' ? `request timed out after ${timeoutMs} ms` : String((error as any)?.cause?.message ?? (error as Error)?.message ?? error)
    throw new RssFetchError('rss/fetch-failed', message)
  }
  try {
    const status = response.status
    const etag = response.headers.get('etag')
    const lastModified = response.headers.get('last-modified')
    const contentType = response.headers.get('content-type')
    if (status === 304) return { status, notModified: true, ok: true, body: '', finalUrl: response.url || target, etag, lastModified, bytes: 0, contentType }
    if (status < 200 || status >= 300) {
      try {
        await response.body?.cancel?.()
      } catch {
        /* ignore */
      }
      return { status, notModified: false, ok: false, body: '', finalUrl: response.url || target, etag, lastModified, bytes: 0, contentType }
    }
    const declared = Number(response.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel?.()
      } catch {
        /* ignore */
      }
      throw new RssFetchError('rss/too-large', `response is ${declared} bytes (limit ${maxBytes})`)
    }
    let bytes: Uint8Array
    if (response.body !== null && response.body !== undefined && typeof (response.body as any).getReader === 'function') {
      const reader = (response.body as any).getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value !== undefined && value !== null) {
          total += value.byteLength
          if (total > maxBytes) {
            try {
              await reader.cancel()
            } catch {
              /* ignore */
            }
            throw new RssFetchError('rss/too-large', `response exceeds ${maxBytes} bytes`)
          }
          chunks.push(value as Uint8Array)
        }
      }
      bytes = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
    } else {
      const buffer = new Uint8Array(await response.arrayBuffer())
      if (buffer.byteLength > maxBytes) throw new RssFetchError('rss/too-large', `response exceeds ${maxBytes} bytes`)
      bytes = buffer
    }
    const body = decodeBody(bytes, contentType)
    return { status, notModified: false, ok: true, body, finalUrl: response.url || target, etag, lastModified, bytes: bytes.byteLength, contentType }
  } catch (error) {
    if (error instanceof RssFetchError) throw error
    throw new RssFetchError('rss/fetch-failed', String((error as Error)?.message ?? error))
  } finally {
    clearTimeout(timer)
  }
}

export interface ReadableArticle {
  title: string | null
  excerpt: string | null
  contentHtml: string
  contentText: string
  byline: string | null
  siteName: string | null
}

/** Extract the main article body with Readability (linkedom DOM); falls back to the sanitized body text. */
export function extractReadable(html: string, url: string): ReadableArticle {
  const source = typeof html === 'string' ? html : ''
  if (source.trim() === '') return { title: null, excerpt: null, contentHtml: '', contentText: '', byline: null, siteName: null }
  let document: any
  try {
    document = parseHTML(source).document
  } catch {
    document = null
  }
  if (document !== null) {
    try {
      // Readability resolves relative links against document.baseURI when present.
      const parsed = new Readability(document, { charThreshold: 120, keepClasses: false }).parse() as any
      if (parsed !== null && parsed !== undefined && typeof parsed.content === 'string' && parsed.content.trim() !== '') {
        const contentHtml = sanitizeHtml(parsed.content, { baseUrl: url })
        const contentText = htmlToText(contentHtml)
        if (contentText.trim() !== '') {
          return {
            title: typeof parsed.title === 'string' && parsed.title.trim() !== '' ? parsed.title.trim().slice(0, 500) : null,
            excerpt: typeof parsed.excerpt === 'string' && parsed.excerpt.trim() !== '' ? parsed.excerpt.trim().slice(0, 1000) : null,
            contentHtml,
            contentText,
            byline: typeof parsed.byline === 'string' && parsed.byline.trim() !== '' ? parsed.byline.trim().slice(0, 200) : null,
            siteName: typeof parsed.siteName === 'string' && parsed.siteName.trim() !== '' ? parsed.siteName.trim().slice(0, 200) : null,
          }
        }
      }
    } catch {
      /* fall through to the plain-body fallback */
    }
    try {
      const contentHtml = sanitizeHtml(String(document.body?.innerHTML ?? ''), { baseUrl: url })
      const contentText = htmlToText(contentHtml)
      return { title: null, excerpt: null, contentHtml, contentText, byline: null, siteName: null }
    } catch {
      /* fall through */
    }
  }
  const fallbackHtml = sanitizeHtml(source, { baseUrl: url })
  return { title: null, excerpt: null, contentHtml: fallbackHtml, contentText: htmlToText(fallbackHtml), byline: null, siteName: null }
}
