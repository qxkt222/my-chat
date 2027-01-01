/**
 * Pure text utilities for `@mychat/kernel-web` (TS port of v0.5.0 `commands/search.rs` helpers).
 * No imports: bundled into `lib/index.js` and the unit-test entry `lib/pure.js`.
 */

export const SNIPPET_MAX_CHARS = 800
export const ERROR_MESSAGE_MAX_CHARS = 300

/** Collapse every whitespace run (space/tab/newline…) to one space and trim. */
export function collapseWhitespace(input: string): string {
  return input.split(/\s+/u).filter(part => part.length > 0).join(' ')
}

/**
 * Paragraph-level whitespace normalization (contract §1.1):
 *  - inside each line, whitespace runs collapse to one space and lines are trimmed;
 *  - single newlines stay `\n`, blank lines separate paragraphs with `\n\n` (3+ newlines collapse to one);
 *  - leading/trailing blank lines are dropped.
 */
export function normalizeParagraphWhitespace(input: string): string {
  const lines = input.split('\n').map(collapseWhitespace)
  let start = 0
  while (start < lines.length && lines[start] === '') start += 1
  if (start === lines.length) return ''
  let end = lines.length - 1
  while (end > start && lines[end] === '') end -= 1
  let out = ''
  let blankLines = 0
  for (let i = start; i <= end; i += 1) {
    const line = lines[i] as string
    if (line === '') {
      blankLines += 1
      continue
    }
    if (out !== '') out += blankLines > 0 ? '\n\n' : '\n'
    out += line
    blankLines = 0
  }
  return out
}

/** True for an absolute http/https URL without whitespace. */
export function isHttpUrl(url: string): boolean {
  const trimmed = url.trim()
  if (/\s/u.test(trimmed)) return false
  const sep = trimmed.indexOf('://')
  if (sep <= 0) return false
  const scheme = trimmed.slice(0, sep).toLowerCase()
  const rest = trimmed.slice(sep + 3)
  return (scheme === 'http' || scheme === 'https') && rest.length > 0
}

function takeCodePoints(input: string, max: number): string {
  let out = ''
  let count = 0
  for (const ch of input) {
    if (count >= max) break
    out += ch
    count += 1
  }
  return out
}

/** Truncate to `max` code points, appending `…` when cut (Rust `chars().take(n)` + `…`). */
export function truncateCodePoints(input: string, max: number): string {
  let count = 0
  for (const _ch of input) {
    count += 1
    if (count > max) return takeCodePoints(input, max) + '…'
  }
  return input
}

export function truncateSnippet(input: string): string {
  return truncateCodePoints(input, SNIPPET_MAX_CHARS)
}

export function truncateErrorMessage(message: string): string {
  return truncateCodePoints(message, ERROR_MESSAGE_MAX_CHARS)
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
}

export function decodeEntity(entity: string): string | null {
  if (entity.startsWith('#')) {
    const num = entity.slice(1)
    const hex = num.startsWith('x') || num.startsWith('X')
    const code = hex ? Number.parseInt(num.slice(1), 16) : Number.parseInt(num, 10)
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null
    try {
      return String.fromCodePoint(code)
    } catch {
      return null
    }
  }
  const named = NAMED_ENTITIES[entity]
  return named === undefined ? null : named
}

/**
 * Decode HTML entities in a bounded window (entity length 1..12 chars, terminated by `;` within 15 chars).
 * Mirrors the Rust byte-window scan without its O(n²) risk.
 */
export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input
  let out = ''
  let i = 0
  while (i < input.length) {
    if (input[i] === '&') {
      let semi = -1
      const limit = Math.min(i + 15, input.length)
      for (let j = i + 1; j < limit; j += 1) {
        if (input[j] === ';') {
          semi = j
          break
        }
      }
      if (semi > 0) {
        const body = input.slice(i + 1, semi)
        if (body.length > 0 && body.length <= 12) {
          const decoded = decodeEntity(body)
          if (decoded !== null) {
            out += decoded
            i = semi + 1
            continue
          }
        }
      }
      out += '&'
      i += 1
    } else {
      out += input[i]
      i += 1
    }
  }
  return out
}

/** Remove `<...>` tags (does not decode entities). */
export function stripTags(html: string): string {
  let out = ''
  let i = 0
  let chunkStart = 0
  while (i < html.length) {
    if (html[i] === '<') {
      out += html.slice(chunkStart, i)
      const gt = html.indexOf('>', i)
      i = gt >= 0 ? gt + 1 : html.length
      chunkStart = i
    } else {
      i += 1
    }
  }
  if (chunkStart < html.length) out += html.slice(chunkStart)
  return out
}

export function htmlToText(html: string): string {
  return collapseWhitespace(decodeHtmlEntities(stripTags(html)))
}

function hexVal(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10
  return -1
}

/** Percent-decode exactly once (`%2520` → `%20`); invalid escapes are left as-is; UTF-8 lossy. */
export function percentDecodeOnce(input: string): string {
  const bytes = Buffer.from(input, 'utf8')
  const out: number[] = []
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i] as number
    if (b === 0x25 && i + 2 < bytes.length) {
      const hi = hexVal(bytes[i + 1] as number)
      const lo = hexVal(bytes[i + 2] as number)
      if (hi >= 0 && lo >= 0) {
        out.push((hi << 4) | lo)
        i += 3
        continue
      }
    }
    out.push(b)
    i += 1
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(Uint8Array.from(out))
}

/** Replace occurrences of a non-empty secret with `***` (never echo API keys in error text). */
export function sanitizeSecret(message: string, secret: string | null | undefined): string {
  const key = typeof secret === 'string' ? secret.trim() : ''
  if (key.length === 0 || !message.includes(key)) return message
  return message.split(key).join('***')
}

/** RFC 3986 unreserved-only percent encoding (space → %20, `!'()*` also escaped). */
export function encodeUriComponentStrict(input: string): string {
  const bytes = Buffer.from(input, 'utf8')
  let out = ''
  for (const byte of bytes) {
    const isUnreserved =
      (byte >= 0x30 && byte <= 0x39) ||
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      byte === 0x2d ||
      byte === 0x5f ||
      byte === 0x2e ||
      byte === 0x7e
    out += isUnreserved ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return out
}
