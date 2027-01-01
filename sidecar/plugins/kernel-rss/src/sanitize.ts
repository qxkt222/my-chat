/**
 * HTML sanitizer + URL checker for kernel-rss (03 §4.4: "条目 HTML 一律经 sanitize：禁 script/iframe/事件属性；
 * 图片懒加载；外链走 host.opener").
 *
 * Strategy: parse the untrusted HTML with linkedom, walk the DOM and re-serialize ONLY allow-listed elements and
 * attributes (text and attribute values are re-escaped from scratch). Dangerous elements are dropped together
 * with their content; unknown elements are unwrapped (children kept). Links get rel="noopener noreferrer nofollow"
 * + target="_blank"; images get loading="lazy". URLs are scheme-checked after removing control characters and
 * decoding numeric/named entities: only http/https (plus mailto: for links and base64 raster data: images) pass.
 */
import { parseHTML } from 'linkedom'

export const MAX_SANITIZE_INPUT = 2_000_000

export const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'img', 'figure', 'figcaption',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'hr', 'span', 'div', 'sub', 'sup',
  'dl', 'dt', 'dd', 'mark', 'small', 'q', 'cite', 'abbr', 'time',
])

export const DROPPED_TAGS: ReadonlySet<string> = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'option',
  'optgroup', 'svg', 'math', 'template', 'noscript', 'link', 'meta', 'base', 'title', 'head', 'frameset',
  'frame', 'applet', 'audio', 'video', 'source', 'track', 'canvas', 'dialog', 'marquee', 'xmp', 'plaintext',
  'noembed', 'noframes', 'portal', 'slot', 'prog', 'progress', 'meter', 'details', 'summary', 'map', 'area',
  'param', 'picture', 'bgsound', 'isindex', 'keygen',
])

const VOID_TAGS: ReadonlySet<string> = new Set(['br', 'hr', 'img'])

export function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** Decode numeric character references and a few named ones that can hide a URL scheme. */
export function decodeBasicEntities(text: string): string {
  return String(text ?? '')
    .replace(/&#x([0-9a-fA-F]{1,6});?/g, (_m, hex: string) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});?/g, (_m, dec: string) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&amp;/gi, '&')
}

function safeFromCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return ''
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

export interface SafeUrlOptions {
  allowMailto?: boolean
  allowDataImage?: boolean
  allowRelative?: boolean
}

/**
 * Return a safe URL string, or null when the URL must be dropped.
 * Control characters and whitespace are stripped before scheme detection (so `java\tscript:` / `&#106;avascript:`
 * are rejected). Allowed: http, https, optionally mailto (links) and base64 png/jpeg/gif/webp data URLs (images);
 * relative URLs only when `allowRelative` is true (default true for href, false for img src).
 */
export function safeUrl(raw: unknown, options: SafeUrlOptions = {}): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > 4096) return null
  const decoded = decodeBasicEntities(trimmed)
  const compact = decoded.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g, '')
  if (compact === '') return null
  const lower = compact.toLowerCase()
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/.exec(lower)
  if (schemeMatch === null) {
    // No scheme: relative reference (fragment, path, or protocol-relative //host/path).
    const allowRelative = options.allowRelative !== false
    return allowRelative ? compact : null
  }
  const scheme = schemeMatch[1]!
  if (scheme === 'http' || scheme === 'https') return compact
  if (scheme === 'mailto' && options.allowMailto === true) return compact
  if (scheme === 'data' && options.allowDataImage === true && /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(compact)) return compact
  return null
}

function cleanAttrText(raw: unknown, max = 500): string {
  if (raw === null || raw === undefined) return ''
  return String(raw).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function renderChildren(node: any, base: string | null): string {
  let out = ''
  const children = node?.childNodes
  if (children === undefined || children === null) return out
  for (let i = 0; i < children.length; i += 1) out += renderNode(children[i], base)
  return out
}

/** safeUrl + resolve relative URLs (img src / link href) against the feed or article base URL. */
function urlWithBase(raw: unknown, base: string | null, options: SafeUrlOptions): string | null {
  if (base !== null && typeof raw === 'string') {
    const cleaned = decodeBasicEntities(raw.trim()).replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g, '')
    // Relative references (no scheme) resolve against the feed / article base URL when one is known.
    if (cleaned !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(cleaned)) {
      try {
        const resolved = new URL(cleaned, base)
        if (resolved.protocol === 'http:' || resolved.protocol === 'https:') return resolved.toString()
      } catch {
        /* ignore and fall back to the plain scheme check */
      }
    }
  }
  return safeUrl(raw, options)
}

function renderNode(node: any, base: string | null): string {
  if (node === null || node === undefined) return ''
  const type = node.nodeType
  if (type === 3 || type === 4) return escapeHtml(node.textContent ?? '')
  if (type !== 1) return '' // comments, processing instructions, doctypes
  const tag = String(node.tagName ?? node.nodeName ?? '').toLowerCase()
  if (tag === '') return renderChildren(node, base)
  if (DROPPED_TAGS.has(tag)) return ''
  if (!ALLOWED_TAGS.has(tag)) return renderChildren(node, base) // unwrap unknown elements

  if (tag === 'img') {
    const src = urlWithBase(node.getAttribute('src'), base, { allowDataImage: true, allowRelative: false })
    if (src === null) return ''
    const attrs: string[] = [`src="${escapeAttr(src)}"`, `alt="${escapeAttr(cleanAttrText(node.getAttribute('alt'), 300))}"`, 'loading="lazy"', 'decoding="async"']
    const title = cleanAttrText(node.getAttribute('title'), 300)
    if (title !== '') attrs.push(`title="${escapeAttr(title)}"`)
    for (const dim of ['width', 'height'] as const) {
      const value = node.getAttribute(dim)
      if (typeof value === 'string' && /^\d{1,4}$/.test(value.trim())) attrs.push(`${dim}="${value.trim()}"`)
    }
    return `<img ${attrs.join(' ')}>`
  }

  const attrs: string[] = []
  if (tag === 'a') {
    const href = urlWithBase(node.getAttribute('href'), base, { allowMailto: true })
    if (href !== null) attrs.push(`href="${escapeAttr(href)}"`)
    attrs.push('rel="noopener noreferrer nofollow"', 'target="_blank"')
  }
  if (tag === 'td' || tag === 'th') {
    for (const span of ['colspan', 'rowspan'] as const) {
      const value = node.getAttribute(span)
      if (typeof value === 'string' && /^\d{1,3}$/.test(value.trim()) && Number(value) >= 1) attrs.push(`${span}="${value.trim()}"`)
    }
  }
  if (tag === 'ol') {
    const value = node.getAttribute('start')
    if (typeof value === 'string' && /^-?\d{1,6}$/.test(value.trim())) attrs.push(`start="${value.trim()}"`)
  }
  if (tag === 'time') {
    const datetime = cleanAttrText(node.getAttribute('datetime'), 64)
    if (/^[0-9T:+\-.Z ]+$/i.test(datetime) && datetime !== '') attrs.push(`datetime="${escapeAttr(datetime)}"`)
  }
  const title = cleanAttrText(node.getAttribute('title'), 300)
  if (title !== '' && tag !== 'img') attrs.push(`title="${escapeAttr(title)}"`)

  const open = attrs.length > 0 ? `<${tag} ${attrs.join(' ')}>` : `<${tag}>`
  if (VOID_TAGS.has(tag)) return open
  return `${open}${renderChildren(node, base)}</${tag}>`
}

export interface SanitizeOptions {
  /** Base URL used to resolve relative href/src values (http/https results only). */
  baseUrl?: string | null
}

/** Sanitize an untrusted HTML fragment into a safe, allow-listed HTML string. Never throws. */
export function sanitizeHtml(input: unknown, options: SanitizeOptions = {}): string {
  if (typeof input !== 'string' || input === '') return ''
  let base: string | null = null
  if (typeof options.baseUrl === 'string' && options.baseUrl !== '') {
    try {
      const parsed = new URL(options.baseUrl)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') base = parsed.toString()
    } catch {
      base = null
    }
  }
  let html = input
  if (html.length > MAX_SANITIZE_INPUT) html = html.slice(0, MAX_SANITIZE_INPUT)
  let doc: any
  try {
    doc = parseHTML('<!doctype html><html><body></body></html>').document
  } catch {
    return ''
  }
  let container: any
  try {
    container = doc.createElement('div')
    container.innerHTML = html
  } catch {
    return ''
  }
  try {
    return renderChildren(container, base)
  } catch {
    return ''
  }
}

/** Decode the entities the sanitizer escapes (plus numeric references) back to text. */
function decodeForText(text: string): string {
  return String(text ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_m, hex: string) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_m, dec: string) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/gi, '&')
}

/** Convert sanitized HTML (or any trusted markup-free text) to readable plain text. */
export function htmlToText(html: unknown): string {
  if (typeof html !== 'string' || html === '') return ''
  const withBreaks = html
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote|pre|table|ul|ol|figure|figcaption|dd|dt)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<[^>]*>/g, '')
  return decodeForText(withBreaks)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Strip any HTML to plain text via the sanitizer (drops script/style content), then collapse whitespace. */
export function stripHtmlToText(html: unknown, options: { maxLength?: number; singleLine?: boolean } = {}): string {
  let text = htmlToText(sanitizeHtml(html))
  if (options.singleLine === true) text = text.replace(/\s+/g, ' ').trim()
  const max = options.maxLength
  if (typeof max === 'number' && max > 0 && text.length > max) text = text.slice(0, max - 1) + '…'
  return text
}
