/**
 * DuckDuckGo HTML endpoint parser (TS port of v0.5.0 `commands/search.rs` §1.4; no new dependencies).
 * Pure module: bundled into `lib/index.js` and the unit-test entry `lib/pure.js`.
 */
import { decodeHtmlEntities, htmlToText, isHttpUrl, percentDecodeOnce } from './text'
import type { SearchItem } from './items'

export interface Tag {
  name: string
  attrs: Array<[string, string]>
  start: number
  openEnd: number
  selfClosing: boolean
}

type TagEvent =
  | { kind: 'open'; tag: Tag }
  | { kind: 'close'; name: string; start: number; end: number }

function findCi(haystack: string, from: number, needleLower: string): number {
  const n = haystack.length
  const m = needleLower.length
  if (m === 0 || n < m || from >= n) return -1
  const last = n - m
  for (let i = from; i <= last; i += 1) {
    let ok = true
    for (let k = 0; k < m; k += 1) {
      let c = haystack.charCodeAt(i + k)
      if (c >= 0x41 && c <= 0x5a) c += 0x20
      if (c !== needleLower.charCodeAt(k)) {
        ok = false
        break
      }
    }
    if (ok) return i
  }
  return -1
}

function isAsciiWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v'
}

function attrOf(tag: Tag, name: string): string | undefined {
  for (const [key, value] of tag.attrs) if (key === name) return value
  return undefined
}

function classOf(tag: Tag): string {
  return attrOf(tag, 'class') ?? ''
}

function hasClassToken(tag: Tag, token: string): boolean {
  return classOf(tag)
    .split(/\s+/u)
    .some(part => part === token)
}

function parseOpenTag(inner: string, start: number, openEnd: number, selfClosing: boolean): Tag {
  let i = 0
  const n = inner.length
  while (i < n && isAsciiWhitespace(inner[i])) i += 1
  const nameStart = i
  while (i < n && !isAsciiWhitespace(inner[i]) && inner[i] !== '/') i += 1
  const name = inner.slice(nameStart, i).toLowerCase()
  const attrs: Array<[string, string]> = []
  while (i < n) {
    while (i < n && (isAsciiWhitespace(inner[i]) || inner[i] === '/')) i += 1
    if (i >= n) break
    const attrStart = i
    while (i < n && !isAsciiWhitespace(inner[i]) && inner[i] !== '=' && inner[i] !== '/') i += 1
    if (attrStart === i) {
      i += 1
      continue
    }
    const attrName = inner.slice(attrStart, i).toLowerCase()
    while (i < n && isAsciiWhitespace(inner[i])) i += 1
    let value = ''
    if (i < n && inner[i] === '=') {
      i += 1
      while (i < n && isAsciiWhitespace(inner[i])) i += 1
      if (i < n && (inner[i] === '"' || inner[i] === "'")) {
        const quote = inner[i]
        i += 1
        const valueStart = i
        while (i < n && inner[i] !== quote) i += 1
        value = inner.slice(valueStart, i)
        if (i < n) i += 1
      } else {
        const valueStart = i
        while (i < n && !isAsciiWhitespace(inner[i])) i += 1
        value = inner.slice(valueStart, i)
      }
    }
    // Attribute values (notably href) carry entities: decode here once.
    attrs.push([attrName, decodeHtmlEntities(value)])
  }
  return { name, attrs, start, openEnd, selfClosing }
}

class TagScanner {
  pos: number
  constructor(
    private readonly src: string,
    from = 0,
  ) {
    this.pos = from
  }

  nextEvent(): TagEvent | null {
    const src = this.src
    for (;;) {
      if (this.pos >= src.length) return null
      const lt = src.indexOf('<', this.pos)
      if (lt < 0) return null
      if (lt + 1 >= src.length) {
        this.pos = src.length
        return null
      }
      const next = src[lt + 1]
      if (next === '!' || next === '?') {
        const gt = src.indexOf('>', lt)
        if (gt < 0) {
          this.pos = src.length
          return null
        }
        this.pos = gt + 1
        continue
      }
      if (next === '/') {
        const nameStart = lt + 2
        let nameEnd = nameStart
        while (nameEnd < src.length && !isAsciiWhitespace(src[nameEnd]) && src[nameEnd] !== '>') nameEnd += 1
        const name = src.slice(nameStart, nameEnd).toLowerCase()
        const gt = src.indexOf('>', lt)
        const end = gt < 0 ? src.length : gt + 1
        this.pos = end
        return { kind: 'close', name, start: lt, end }
      }
      // Open tag: find the '>' outside quotes.
      let j = lt + 1
      let quote: string | null = null
      while (j < src.length) {
        const c = src[j] as string
        if (quote !== null) {
          if (c === quote) quote = null
        } else if (c === '"' || c === "'") {
          quote = c
        } else if (c === '>') {
          break
        }
        j += 1
      }
      if (j >= src.length) {
        this.pos = src.length
        return null
      }
      const raw = src.slice(lt + 1, j)
      const trimmed = raw.trimEnd()
      const selfClosing = trimmed.endsWith('/')
      const inner = selfClosing ? trimmed.slice(0, -1).trimEnd() : raw.trim()
      const tag = parseOpenTag(inner, lt, j + 1, selfClosing)
      this.pos = j + 1
      return { kind: 'open', tag }
    }
  }
}

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/** Return [inner HTML of the element, position after its closing tag]. */
function extractElement(src: string, tag: Tag, from: number): [string, number] {
  if (tag.selfClosing || VOID_TAGS.has(tag.name)) return ['', from]
  let depth = 1
  const scanner = new TagScanner(src, from)
  for (;;) {
    const event = scanner.nextEvent()
    if (event === null) break
    if (event.kind === 'open') {
      if (event.tag.name === tag.name && !event.tag.selfClosing) depth += 1
    } else if (event.name === tag.name) {
      depth -= 1
      if (depth === 0) return [src.slice(from, event.start), event.end]
    }
  }
  return [src.slice(from), src.length]
}

// ── non-content stripping ──────────────────────────────────────────────────

/** Remove comments / script / style bodies so tag scanning is not confused by script strings. */
export function stripNonContent(html: string): string {
  let out = ''
  let pos = 0
  while (pos < html.length) {
    const comment = findCi(html, pos, '<!--')
    const script = findCi(html, pos, '<script')
    const style = findCi(html, pos, '<style')
    const candidates = [comment, script, style].filter(v => v >= 0)
    if (candidates.length === 0) {
      out += html.slice(pos)
      break
    }
    const start = Math.min(...candidates)
    out += html.slice(pos, start)
    let end: number
    if (comment === start) {
      const close = findCi(html, start + 4, '-->')
      end = close < 0 ? html.length : close + 3
    } else {
      const closing = script === start ? '</script' : '</style'
      const close = findCi(html, start + 1, closing)
      if (close < 0) end = html.length
      else {
        const gt = html.indexOf('>', close)
        end = gt < 0 ? html.length : gt + 1
      }
    }
    pos = Math.max(end, start + 1)
  }
  return out
}

// ── result containers ──────────────────────────────────────────────────────

function isResultContainerClass(cls: string): boolean {
  return cls.split(/\s+/u).some(token => token === 'result' || token.startsWith('result--'))
}

function findMatchingDivEnd(html: string, from: number): number {
  let depth = 1
  const scanner = new TagScanner(html, from)
  for (;;) {
    const event = scanner.nextEvent()
    if (event === null) break
    if (event.kind === 'open') {
      if (event.tag.name === 'div' && !event.tag.selfClosing) depth += 1
    } else if (event.name === 'div') {
      depth -= 1
      if (depth === 0) return event.end
    }
  }
  return html.length
}

function findResultBlocks(html: string): Array<{ start: number; end: number; cls: string }> {
  const blocks: Array<{ start: number; end: number; cls: string }> = []
  const scanner = new TagScanner(html)
  for (;;) {
    const event = scanner.nextEvent()
    if (event === null) break
    if (event.kind === 'open' && event.tag.name === 'div' && isResultContainerClass(classOf(event.tag))) {
      const end = findMatchingDivEnd(html, event.tag.openEnd)
      blocks.push({ start: event.tag.start, end, cls: classOf(event.tag) })
      scanner.pos = end
    }
  }
  return blocks
}

// ── link decoding ──────────────────────────────────────────────────────────

export function queryParam(query: string, name: string): string | null {
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=')
    const key = eq < 0 ? pair : pair.slice(0, eq)
    const value = eq < 0 ? '' : pair.slice(eq + 1)
    if (key === name) return value
  }
  return null
}

/** Decode a DuckDuckGo result href: entity decode, `//` → https, `/l/?uddg=` redirect once-decoded; http(s) only. */
export function decodeDdgUrl(rawHref: string): string | null {
  const decodedHref = decodeHtmlEntities(rawHref).trim()
  if (decodedHref.length === 0 || decodedHref.includes('y.js')) return null
  const href = decodedHref.startsWith('//') ? `https:${decodedHref.slice(2)}` : decodedHref
  const noFragment = href.split('#')[0] as string
  const schemeIdx = noFragment.indexOf('://')
  const afterScheme = schemeIdx < 0 ? noFragment : noFragment.slice(schemeIdx + 3)
  const qIdx = afterScheme.indexOf('?')
  const pathPart = qIdx < 0 ? afterScheme : afterScheme.slice(0, qIdx)
  const query = qIdx < 0 ? '' : afterScheme.slice(qIdx + 1)
  const slash = pathPart.indexOf('/')
  const path = slash < 0 ? '' : pathPart.slice(slash)
  if (path.includes('/l/')) {
    const uddg = queryParam(query, 'uddg')
    if (uddg !== null) {
      const target = percentDecodeOnce(uddg)
      if (isHttpUrl(target)) return target
    }
  }
  return isHttpUrl(href) ? href : null
}

// ── block / global parsing ─────────────────────────────────────────────────

function parseDdgBlock(blockHtml: string, blockClass: string): SearchItem | null {
  if (blockClass.includes('result--ad')) return null
  const scanner = new TagScanner(blockHtml)
  let titleSeen = false
  let hrefTitle: { href: string; title: string } | null = null
  let snippet = ''
  for (;;) {
    const event = scanner.nextEvent()
    if (event === null) break
    if (event.kind !== 'open') continue
    const tag = event.tag
    if (!titleSeen && hasClassToken(tag, 'result__a')) {
      titleSeen = true
      const [text, after] = extractElement(blockHtml, tag, tag.openEnd)
      scanner.pos = after
      const title = htmlToText(text)
      const href = (attrOf(tag, 'href') ?? '').trim()
      if (title.length === 0 || href.length === 0) return null
      hrefTitle = { href, title }
    } else if (hrefTitle !== null && snippet.length === 0 && hasClassToken(tag, 'result__snippet')) {
      const [text, after] = extractElement(blockHtml, tag, tag.openEnd)
      scanner.pos = after
      snippet = htmlToText(text)
    }
  }
  if (hrefTitle === null) return null
  const url = decodeDdgUrl(hrefTitle.href)
  if (url === null) return null
  return { title: hrefTitle.title, url, snippet }
}

/** Fallback when no `div.result` containers exist: `result__a` opens an entry, the next `result__snippet` belongs to it. */
function parseDdgGlobal(html: string): SearchItem[] {
  const items: SearchItem[] = []
  let acceptSnippet = false
  const scanner = new TagScanner(html)
  for (;;) {
    const event = scanner.nextEvent()
    if (event === null) break
    if (event.kind !== 'open') continue
    const tag = event.tag
    if (hasClassToken(tag, 'result__a')) {
      const [text, after] = extractElement(html, tag, tag.openEnd)
      scanner.pos = after
      const title = htmlToText(text)
      const href = (attrOf(tag, 'href') ?? '').trim()
      acceptSnippet = false
      const url = title.length === 0 || href.length === 0 ? null : decodeDdgUrl(href)
      if (url !== null) {
        items.push({ title, url, snippet: '' })
        acceptSnippet = true
      }
    } else if (acceptSnippet && hasClassToken(tag, 'result__snippet')) {
      const [text, after] = extractElement(html, tag, tag.openEnd)
      scanner.pos = after
      const last = items[items.length - 1]
      if (last !== undefined) last.snippet = htmlToText(text)
      acceptSnippet = false
    }
  }
  return items
}

/** Parse a DuckDuckGo HTML results page. Throws on the anomaly (captcha) page. */
export function parseDuckDuckGoHtml(html: string): SearchItem[] {
  const cleaned = stripNonContent(html)
  const blocks = findResultBlocks(cleaned)
  const items: SearchItem[] =
    blocks.length === 0
      ? parseDdgGlobal(cleaned)
      : blocks
          .map(block => parseDdgBlock(cleaned.slice(block.start, block.end), block.cls))
          .filter((item): item is SearchItem => item !== null)
  if (items.length === 0 && (html.includes('anomaly-modal') || html.includes('anomaly.js'))) {
    throw new Error('DuckDuckGo 风控拦截（异常页面）')
  }
  return items
}

/** HTTP status guard for DuckDuckGo (202 = bot challenge). */
export function checkDdgStatus(status: number): void {
  if (status === 202) throw new Error('DuckDuckGo 风控拦截（HTTP 202）')
}
