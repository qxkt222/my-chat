/**
 * Feed / OPML parsing for kernel-rss (fast-xml-parser only; no network here).
 *
 * Supports RSS 2.0 (`rss.channel.item`), RSS 1.0 / RDF (`rdf:RDF.item`) and Atom 1.0 (`feed.entry`), plus OPML 2.0
 * outline trees. All item HTML is returned RAW here — the caller sanitizes it with sanitize.ts before storing.
 */
import { XMLParser, XMLValidator } from 'fast-xml-parser'

export class FeedParseError extends Error {
  code: string
  constructor(message: string, code = 'rss/parse-failed') {
    super(message)
    this.name = 'FeedParseError'
    this.code = code
  }
}

export interface ParsedFeedItem {
  guid: string
  url: string | null
  title: string
  author: string | null
  publishedAt: string | null
  /** Raw HTML of the summary/description (sanitize before storing). */
  summaryHtml: string
  /** Raw HTML of the full content (content:encoded / Atom content), or '' when absent. */
  contentHtml: string
  imageUrl: string | null
}

export interface ParsedFeed {
  format: 'rss' | 'atom' | 'rdf'
  title: string
  siteUrl: string | null
  description: string
  iconUrl: string | null
  items: ParsedFeedItem[]
}

export interface OpmlOutline {
  title: string
  xmlUrl: string
  htmlUrl: string | null
}

function makeParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    cdataPropName: '__cdata',
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    processEntities: true,
    htmlEntities: true,
  })
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/** Text content of a fast-xml-parser node (CDATA preferred, then #text, then plain scalar). */
export function xmlText(node: any): string {
  if (node === undefined || node === null) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number' || typeof node === 'boolean') return String(node)
  if (Array.isArray(node)) {
    let out = ''
    for (const entry of node) out += xmlText(entry)
    return out
  }
  if (typeof node === 'object') {
    if (node.__cdata !== undefined) {
      const parts = asArray(node.__cdata).map(entry => (typeof entry === 'string' ? entry : xmlText(entry)))
      if (parts.join('') !== '') return parts.join('')
    }
    if (node['#text'] !== undefined) return xmlText(node['#text'])
  }
  return ''
}

function attr(node: any, name: string): string | null {
  if (node === null || node === undefined || typeof node !== 'object') return null
  const value = node[`@_${name}`]
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (typeof value === 'number') return String(value)
  return null
}

function firstAttr(list: any[], names: string[]): string | null {
  for (const node of list) {
    if (node === null || typeof node !== 'object') continue
    for (const name of names) {
      const value = attr(node, name)
      if (value !== null) return value
    }
  }
  return null
}

/** RFC 822 / RFC 3339 / ISO date → ISO-8601 UTC string, or null when unparseable. */
export function normalizeFeedDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (value === '') return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  const year = new Date(ms).getUTCFullYear()
  if (year < 1970 || year > 9999) return null
  return new Date(ms).toISOString()
}

function rssLinkOf(item: any): string | null {
  const raw = item?.link
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
  for (const entry of asArray(raw)) {
    if (typeof entry === 'string' && entry.trim() !== '') return entry.trim()
    if (entry !== null && typeof entry === 'object') {
      const href = attr(entry, 'href')
      if (href !== null) return href
      const text = xmlText(entry).trim()
      if (text !== '') return text
    }
  }
  // Atom-style guid with isPermaLink="true" or the guid itself
  const guid = item?.guid
  for (const entry of asArray(guid)) {
    if (entry !== null && typeof entry === 'object') {
      const perma = String(entry['@_isPermaLink'] ?? '').toLowerCase()
      const text = xmlText(entry).trim()
      if ((perma === '' || perma === 'true') && /^https?:\/\//i.test(text)) return text
    } else if (typeof entry === 'string' && /^https?:\/\//i.test(entry.trim())) return entry.trim()
  }
  return null
}

function atomLinkOf(entry: any): string | null {
  const links = asArray(entry?.link)
  let fallback: string | null = null
  for (const link of links) {
    if (link === null || typeof link !== 'object') continue
    const href = attr(link, 'href')
    if (href === null) continue
    const rel = (attr(link, 'rel') ?? 'alternate').toLowerCase()
    if (rel === 'alternate') return href
    if (fallback === null) fallback = href
  }
  if (fallback !== null) return fallback
  const id = xmlText(entry?.id).trim()
  return /^https?:\/\//i.test(id) ? id : null
}

function imageOf(item: any, links: string[]): string | null {
  const pick = (value: string | null): string | null => {
    if (value === null) return null
    if (!/^https?:\/\//i.test(value) && !/^data:image\//i.test(value)) return null
    return value
  }
  for (const enclosure of asArray(item?.enclosure)) {
    if (enclosure === null || typeof enclosure !== 'object') continue
    const type = (attr(enclosure, 'type') ?? '').toLowerCase()
    const url = attr(enclosure, 'url')
    if (url !== null && (type.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif)(\?|#|$)/i.test(url))) return pick(url)
  }
  for (const media of [...asArray(item?.['media:content']), ...asArray(item?.['media:thumbnail']), ...asArray(item?.thumbnail)]) {
    if (media === null || typeof media !== 'object') continue
    const url = attr(media, 'url')
    if (url !== null) {
      const type = (attr(media, 'type') ?? '').toLowerCase()
      if (type === '' || type.startsWith('image/')) return pick(url)
    }
  }
  const itunes = asArray(item?.['itunes:image'])[0]
  if (itunes !== null && typeof itunes === 'object') {
    const href = attr(itunes, 'href')
    if (href !== null) return pick(href)
  }
  // Open Graph / twitter meta image in raw HTML (description/content first <img src>)
  for (const html of [xmlText(item?.['content:encoded']), xmlText(item?.content), xmlText(item?.description), xmlText(item?.summary)]) {
    const m = /<img[^>]+src\s*=\s*["']([^"']+)["']/i.exec(html)
    if (m !== null) {
      const src = pick(m[1]!.trim())
      if (src !== null) return src
    }
  }
  for (const link of links) {
    if (/\.(png|jpe?g|gif|webp)(\?|#|$)/i.test(link)) return pick(link)
  }
  return null
}

function normalizeItem(raw: { title: string; link: string | null; guid: string; author: string | null; date: string | null; summaryHtml: string; contentHtml: string }, imageUrl: string | null): ParsedFeedItem {
  const guid = raw.guid.trim() !== '' ? raw.guid.trim() : raw.link ?? ''
  return {
    guid: guid.slice(0, 1000),
    url: raw.link,
    title: raw.title.replace(/\s+/g, ' ').trim().slice(0, 500) || '(untitled)',
    author: raw.author !== null && raw.author.trim() !== '' ? raw.author.trim().slice(0, 200) : null,
    publishedAt: normalizeFeedDate(raw.date),
    summaryHtml: raw.summaryHtml,
    contentHtml: raw.contentHtml,
    imageUrl,
  }
}

/** Parse an RSS 2.0 / RSS 1.0 / Atom document. Throws FeedParseError when it is not a recognizable feed. */
export function parseFeedXml(xml: string): ParsedFeed {
  if (typeof xml !== 'string' || xml.trim() === '') throw new FeedParseError('empty feed document')
  if (/<!DOCTYPE/i.test(xml) && /<!ENTITY/i.test(xml)) throw new FeedParseError('feed declares custom entities (rejected)')
  const validity = XMLValidator.validate(xml)
  if (validity !== true) throw new FeedParseError(`feed XML is not well-formed: ${validity.err?.msg ?? 'invalid'} at line ${validity.err?.line ?? '?'}`)
  let doc: any
  try {
    doc = makeParser().parse(xml)
  } catch (error) {
    throw new FeedParseError(`feed XML is not well-formed: ${(error as Error)?.message ?? String(error)}`)
  }
  if (doc === null || typeof doc !== 'object') throw new FeedParseError('feed XML has no root element')

  // Atom
  if (doc.feed !== undefined) {
    const feed = asArray(doc.feed)[0] ?? {}
    const links = asArray(feed.link)
    let siteUrl: string | null = null
    for (const link of links) {
      if (link === null || typeof link !== 'object') continue
      const rel = (attr(link, 'rel') ?? 'alternate').toLowerCase()
      if (rel === 'alternate' || siteUrl === null) siteUrl = attr(link, 'href')
    }
    const iconText = xmlText(feed.icon).trim()
    const iconUrl = /^https?:\/\//i.test(iconText) ? iconText : null
    const items: ParsedFeedItem[] = []
    for (const entry of asArray(feed.entry)) {
      if (entry === null || typeof entry !== 'object') continue
      const link = atomLinkOf(entry)
      const authorNode = entry.author
      const author = typeof authorNode === 'string' ? authorNode : xmlText(asArray(authorNode)[0]?.name ?? authorNode)
      const summaryHtml = xmlText(entry.summary) || xmlText(entry.description)
      const contentHtml = xmlText(entry.content)
      items.push(
        normalizeItem(
          {
            title: xmlText(entry.title),
            link,
            guid: xmlText(entry.id) || link || '',
            author: author || xmlText(entry['dc:creator']) || null,
            date: xmlText(entry.published) || xmlText(entry.updated) || xmlText(entry['dc:date']) || null,
            summaryHtml,
            contentHtml,
          },
          imageOf(entry, [link ?? '', ...(summaryHtml + contentHtml).slice(0, 4000).split(/\s+/).filter(t => /^https?:\/\//i.test(t))])
        )
      )
    }
    return {
      format: 'atom',
      title: xmlText(feed.title).replace(/\s+/g, ' ').trim().slice(0, 300),
      siteUrl,
      description: xmlText(feed.subtitle ?? feed.tagline).replace(/\s+/g, ' ').trim().slice(0, 500),
      iconUrl: iconUrl ?? null,
      items,
    }
  }

  // RSS 2.0
  if (doc.rss !== undefined) {
    const channel = asArray(doc.rss.channel)[0] ?? {}
    const items: ParsedFeedItem[] = []
    for (const item of asArray(channel.item)) {
      if (item === null || typeof item !== 'object') continue
      const link = rssLinkOf(item)
      const summaryHtml = xmlText(item.description)
      const contentHtml = xmlText(item['content:encoded'])
      items.push(
        normalizeItem(
          {
            title: xmlText(item.title),
            link,
            guid: xmlText(item.guid) || link || '',
            author: xmlText(item['dc:creator']) || xmlText(item.author) || null,
            date: xmlText(item.pubDate) || xmlText(item['dc:date']) || xmlText(item.published) || null,
            summaryHtml,
            contentHtml,
          },
          imageOf(item, [link ?? ''])
        )
      )
    }
    return {
      format: 'rss',
      title: xmlText(channel.title).replace(/\s+/g, ' ').trim().slice(0, 300),
      siteUrl: xmlText(channel.link).trim() || null,
      description: xmlText(channel.description).replace(/\s+/g, ' ').trim().slice(0, 500),
      iconUrl: (() => {
        const image = asArray(channel.image)[0]
        if (image !== null && typeof image === 'object') {
          const url = xmlText(image.url).trim()
          if (/^https?:\/\//i.test(url)) return url
        }
        return null
      })(),
      items,
    }
  }

  // RSS 1.0 / RDF
  const rdf = doc['rdf:RDF'] ?? doc.RDF
  if (rdf !== undefined && typeof rdf === 'object') {
    const channel = asArray(rdf.channel)[0] ?? {}
    const items: ParsedFeedItem[] = []
    for (const item of asArray(rdf.item)) {
      if (item === null || typeof item !== 'object') continue
      const link = rssLinkOf(item)
      const summaryHtml = xmlText(item.description)
      const contentHtml = xmlText(item['content:encoded'])
      items.push(
        normalizeItem(
          {
            title: xmlText(item.title),
            link,
            guid: xmlText(item['rdf:about']) || link || '',
            author: xmlText(item['dc:creator']) || null,
            date: xmlText(item['dc:date']) || xmlText(item.pubDate) || null,
            summaryHtml,
            contentHtml,
          },
          imageOf(item, [link ?? ''])
        )
      )
    }
    return {
      format: 'rdf',
      title: xmlText(channel.title).replace(/\s+/g, ' ').trim().slice(0, 300),
      siteUrl: xmlText(channel.link).trim() || null,
      description: xmlText(channel.description).replace(/\s+/g, ' ').trim().slice(0, 500),
      iconUrl: null,
      items,
    }
  }

  throw new FeedParseError('document is not an RSS 2.0, RSS 1.0/RDF or Atom feed')
}

/** Parse an OPML document into feed outlines (only http/https xmlUrl entries; nested outlines are walked). */
export function parseOpml(xml: string): OpmlOutline[] {
  if (typeof xml !== 'string' || xml.trim() === '') throw new FeedParseError('empty OPML document')
  if (/<!DOCTYPE/i.test(xml) && /<!ENTITY/i.test(xml)) throw new FeedParseError('OPML declares custom entities (rejected)')
  const validity = XMLValidator.validate(xml)
  if (validity !== true) throw new FeedParseError(`OPML is not well-formed XML: ${validity.err?.msg ?? 'invalid'} at line ${validity.err?.line ?? '?'}`)
  let doc: any
  try {
    doc = makeParser().parse(xml)
  } catch (error) {
    throw new FeedParseError(`OPML is not well-formed XML: ${(error as Error)?.message ?? String(error)}`)
  }
  if (doc === null || typeof doc !== 'object' || doc.opml === undefined) throw new FeedParseError('document is not OPML (missing <opml>)')
  const out: OpmlOutline[] = []
  const seen = new Set<string>()
  const walk = (node: any): void => {
    for (const outline of asArray(node)) {
      if (outline === null || typeof outline !== 'object') continue
      const xmlUrl = attr(outline, 'xmlUrl') ?? attr(outline, 'xmlurl')
      if (xmlUrl !== null && /^https?:\/\//i.test(xmlUrl) && !seen.has(xmlUrl)) {
        seen.add(xmlUrl)
        const htmlUrl = attr(outline, 'htmlUrl') ?? attr(outline, 'htmlurl')
        out.push({
          title: (attr(outline, 'title') ?? attr(outline, 'text') ?? xmlUrl).slice(0, 300),
          xmlUrl,
          htmlUrl: htmlUrl !== null && /^https?:\/\//i.test(htmlUrl) ? htmlUrl : null,
        })
      }
      if (outline.outline !== undefined) walk(outline.outline)
    }
  }
  const body = asArray(doc.opml.body)[0]
  if (body !== undefined && body !== null && typeof body === 'object') walk(body.outline)
  return out
}

function escapeXmlAttr(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Build an OPML 2.0 document for the given feeds. */
export function buildOpml(feeds: Array<{ title?: string; url: string; siteUrl?: string | null }>, options: { title?: string; dateCreated?: string } = {}): string {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<opml version="2.0">', '  <head>', `    <title>${escapeXmlAttr(options.title ?? 'my-chat RSS subscriptions')}</title>`, `    <dateCreated>${escapeXmlAttr(options.dateCreated ?? new Date().toISOString())}</dateCreated>`, '  </head>', '  <body>']
  for (const feed of feeds) {
    const title = feed.title && feed.title.trim() !== '' ? feed.title.trim() : feed.url
    const htmlUrl = typeof feed.siteUrl === 'string' && /^https?:\/\//i.test(feed.siteUrl) ? ` htmlUrl="${escapeXmlAttr(feed.siteUrl)}"` : ''
    lines.push(`    <outline type="rss" text="${escapeXmlAttr(title)}" title="${escapeXmlAttr(title)}" xmlUrl="${escapeXmlAttr(feed.url)}"${htmlUrl} />`)
  }
  lines.push('  </body>', '</opml>', '')
  return lines.join('\n')
}
