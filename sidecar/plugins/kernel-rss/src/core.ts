/**
 * RssCore — domain-backed RSS/Atom reader service (`mychat_rss`, per-record tables feeds / items / digests + global).
 *
 * Owns: feed CRUD, fetching (bounded fetch + fast-xml-parser + ETag/Last-Modified, failures only update
 * `lastError`), rolling retention (per-feed newest N / max age, starred & readLater exempt), items state
 * (read / starred / readLater / labels), in-memory item search, Readability full-text extraction on demand,
 * digests (deterministic Markdown, optionally summarized by the auxiliary model), OPML import/export,
 * `rss.items.fetched` app events and the optional interval refresh.
 *
 * All item HTML is sanitized with sanitize.ts BEFORE it is stored; nothing here logs item content.
 */
import { createHash, randomUUID } from 'node:crypto'
import type { DigestRecord, FeedItemRecord, FeedRecord, RssDomain } from './domain'
import { rssSpec } from './domain'
import { AIUnavailableError, resolveTargetFor, runAuxiliary } from './ai'
import { buildOpml, FeedParseError, normalizeFeedDate, parseFeedXml, parseOpml } from './feed'
import { extractReadable, httpGet, normalizeHttpUrl, RssFetchError, DEFAULT_MAX_ARTICLE_BYTES } from './net'
import { htmlToText, safeUrl, sanitizeHtml, stripHtmlToText } from './sanitize'
import { emitAppEvent } from './events'
import { k } from './keys'

export const PACKAGE = '@mychat/kernel-rss'
export const DEFAULT_FETCH_INTERVAL_MIN = 30
export const DEFAULT_MAX_ITEMS_PER_FEED = 500
export const DEFAULT_MAX_AGE_DAYS = 90
export const DEFAULT_ITEM_LIMIT = 50
export const MAX_ITEM_LIMIT = 200
export const MAX_DIGESTS = 100
export const SUMMARY_TEXT_LIMIT = 500
export const CONTENT_TEXT_LIMIT = 300_000
export const FEED_EVENT_ITEMS_CAP = 50
export const MAX_SEEN_GUIDS = 1500

export const ITEM_FILTERS = ['all', 'unread', 'starred', 'readLater', 'label'] as const

export class RssError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'RssError'
    this.code = code
  }
}

export function asObject(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {}
}

function invalid(message: string): RssError {
  return new RssError('rss/invalid-argument', message)
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw invalid(`${name} must be a non-empty string`)
  return value.trim()
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1) + '…'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function normalizeLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') continue
    const label = raw.trim().slice(0, 50)
    if (label !== '' && !out.includes(label)) out.push(label)
    if (out.length >= 30) break
  }
  return out
}

export interface RssConfig {
  now?: () => string
  fetchImpl?: typeof fetch
  autoRefresh?: boolean
  refreshTimerMs?: number
  maxItemsPerFeed?: number
  maxAgeDays?: number
  fetchTimeoutMs?: number
  maxFeedBytes?: number
  aiTarget?: { provider: string; model: string }
  [k: string]: unknown
}

export class RssCore {
  private readonly ctx: any
  private readonly config: RssConfig
  private domainPromise: Promise<RssDomain> | undefined
  private disposed = false
  private timer: any = null

  constructor(ctx: any, config: RssConfig = {}) {
    this.ctx = ctx
    this.config = config ?? {}
  }

  private now(): string {
    return typeof this.config.now === 'function' ? this.config.now() : new Date().toISOString()
  }

  private warn(message: string): void {
    try {
      const logger = this.ctx?.logger
      if (logger && typeof logger.warn === 'function') logger.warn(`kernel-rss: ${message}`)
    } catch {
      /* logging must never break the turn */
    }
  }

  private emit(name: string, payload: Record<string, unknown>, at?: string): void {
    emitAppEvent(this.ctx, name, payload, at ?? this.now())
  }

  private ctxService(name: string): any {
    try {
      const value = typeof this.ctx?.get === 'function' ? this.ctx.get(name) : undefined
      if (value !== undefined && value !== null) return value
    } catch {
      /* unavailable */
    }
    return undefined
  }

  // ── domain lifecycle ────────────────────────────────────────────────────────────────────────

  private storageDomain(): any {
    const sd = this.ctxService('storageDomain')
    if (sd === undefined || typeof sd.open !== 'function') throw new RssError('rss/internal', 'storageDomain service is unavailable')
    return sd
  }

  async ensureDomain(): Promise<RssDomain> {
    if (this.disposed) throw new RssError('rss/internal', 'rss service is disposed')
    if (this.domainPromise === undefined) {
      this.domainPromise = (async () => {
        const domain = (await this.storageDomain().open(rssSpec)) as RssDomain
        if (this.disposed) {
          await domain.close().catch(() => {})
          throw new RssError('rss/internal', 'rss service is disposed')
        }
        return domain
      })()
    }
    try {
      return await this.domainPromise
    } catch (error) {
      this.domainPromise = undefined
      if (error instanceof RssError) throw error
      throw new RssError('rss/internal', `cannot open mychat_rss: ${String((error as Error)?.message ?? error)}`)
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.timer !== null) {
      try {
        clearInterval(this.timer)
      } catch {
        /* ignore */
      }
      this.timer = null
    }
    const pending = this.domainPromise
    this.domainPromise = undefined
    if (pending === undefined) return
    try {
      const domain = await pending
      await domain.close()
    } catch {
      /* best effort teardown */
    }
  }

  private async tables(): Promise<{ feeds: any; items: any; digests: any; global: any }> {
    const domain = await this.ensureDomain()
    return { feeds: domain.table('feeds'), items: domain.table('items'), digests: domain.table('digests'), global: domain.global } as any
  }

  private allFeeds(table: any): FeedRecord[] {
    const out: FeedRecord[] = []
    for (const [, value] of table.entries()) if (value !== null && typeof value === 'object') out.push(value as FeedRecord)
    return out
  }

  private allItems(table: any): FeedItemRecord[] {
    const out: FeedItemRecord[] = []
    for (const [, value] of table.entries()) if (value !== null && typeof value === 'object') out.push(value as FeedItemRecord)
    return out
  }

  private requireFeed(table: any, id: unknown): FeedRecord {
    const feedId = requireString(id, 'id')
    const feed = table.get(k(feedId)) as FeedRecord | undefined
    if (feed === undefined || feed === null) throw new RssError('rss/not-found', `feed ${feedId} not found`)
    return feed
  }

  private requireItem(table: any, id: unknown): FeedItemRecord {
    const itemId = requireString(id, 'id')
    const item = table.get(k(itemId)) as FeedItemRecord | undefined
    if (item === undefined || item === null) throw new RssError('rss/not-found', `item ${itemId} not found`)
    return item
  }

  private feedView(feed: FeedRecord, items: FeedItemRecord[]) {
    let unreadCount = 0
    let itemCount = 0
    for (const item of items) {
      if (item.feedId !== feed.id) continue
      itemCount += 1
      if (item.read !== true) unreadCount += 1
    }
    const { seenGuids: _seenGuids, ...publicFeed } = feed as FeedRecord & { seenGuids?: string[] }
    return {
      ...publicFeed,
      siteUrl: feed.siteUrl ?? null,
      iconUrl: feed.iconUrl ?? null,
      etag: feed.etag ?? null,
      lastModified: feed.lastModified ?? null,
      lastFetchedAt: feed.lastFetchedAt ?? null,
      lastAttemptAt: feed.lastAttemptAt ?? null,
      lastError: feed.lastError ?? null,
      lastStatus: feed.lastStatus ?? null,
      description: feed.description ?? '',
      unreadCount,
      itemCount,
    }
  }

  private itemSummary(item: FeedItemRecord, feedTitle: string | null) {
    return {
      id: item.id,
      feedId: item.feedId,
      feedTitle,
      guid: item.guid,
      url: item.url ?? null,
      title: item.title ?? '',
      author: item.author ?? null,
      publishedAt: item.publishedAt,
      fetchedAt: item.fetchedAt,
      summaryText: item.summaryText ?? '',
      imageUrl: item.imageUrl ?? null,
      read: item.read === true,
      starred: item.starred === true,
      readLater: item.readLater === true,
      labels: Array.isArray(item.labels) ? [...item.labels] : [],
      hasContent: typeof item.contentText === 'string' && item.contentText.length > 0,
      readabilityAt: item.readabilityAt ?? null,
    }
  }

  // ── feeds ───────────────────────────────────────────────────────────────────────────────────

  async listFeeds() {
    const { feeds, items } = await this.tables()
    const allItems = this.allItems(items)
    const list = this.allFeeds(feeds).sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1))
    return { feeds: list.map(f => this.feedView(f, allItems)), total: list.length }
  }

  async getFeed(id?: unknown) {
    const { feeds, items } = await this.tables()
    const feed = this.requireFeed(feeds, id)
    return { feed: this.feedView(feed, this.allItems(items)) }
  }

  async addFeed(input?: unknown, options?: unknown) {
    const o = asObject(input)
    const opts = asObject(options)
    const url = normalizeHttpUrl(o.url, 'url')
    const { feeds, items } = await this.tables()
    const existing = this.allFeeds(feeds).find(f => f.url === url)
    if (existing !== undefined && opts.allowDuplicate !== true) {
      return { feed: this.feedView(existing, this.allItems(items)), created: false, fetched: null, existed: true }
    }
    const ts = this.now()
    let title = typeof o.title === 'string' && o.title.trim() !== '' ? o.title.trim().slice(0, 300) : ''
    if (title === '') {
      try {
        title = new URL(url).hostname
      } catch {
        title = url
      }
    }
    const feed: FeedRecord = {
      id: typeof o.id === 'string' && o.id.trim() !== '' ? o.id.trim() : `feed-${randomUUID()}`,
      url,
      title,
      siteUrl: safeUrl(o.siteUrl, { allowRelative: false, allowMailto: false }),
      iconUrl: safeUrl(o.iconUrl, { allowRelative: false, allowMailto: false, allowDataImage: true }),
      description: typeof o.description === 'string' ? o.description.slice(0, 500) : '',
      etag: null,
      lastModified: null,
      fetchIntervalMin: clampInt(o.fetchIntervalMin, DEFAULT_FETCH_INTERVAL_MIN, 5, 1440),
      enabled: o.enabled !== false,
      lastFetchedAt: null,
      lastAttemptAt: null,
      lastError: null,
      lastStatus: null,
      createdAt: ts,
      updatedAt: ts,
    }
    if (feeds.get(k(feed.id)) !== undefined) throw new RssError('rss/already-exists', `feed ${feed.id} already exists`)
    await feeds.put(k(feed.id), feed)
    let fetched: any = null
    if (opts.fetch !== false) fetched = await this.refreshFeed(feed, opts)
    const latest = (feeds.get(k(feed.id)) as FeedRecord | undefined) ?? feed
    return { feed: this.feedView(latest, this.allItems(items)), created: true, fetched }
  }

  async updateFeed(id?: unknown, patch?: unknown) {
    const p = asObject(patch)
    const { feeds, items } = await this.tables()
    const current = this.requireFeed(feeds, id)
    if (p.url !== undefined && String(p.url).trim() !== current.url) throw invalid('url cannot be changed; remove the feed and add it again')
    const next: FeedRecord = { ...current }
    if (p.title !== undefined) {
      const title = typeof p.title === 'string' ? p.title.trim().slice(0, 300) : ''
      if (title === '') throw invalid('title must be a non-empty string')
      next.title = title
    }
    if (p.siteUrl !== undefined) next.siteUrl = p.siteUrl === null ? null : safeUrl(p.siteUrl, { allowRelative: false, allowMailto: false })
    if (p.iconUrl !== undefined) next.iconUrl = p.iconUrl === null ? null : safeUrl(p.iconUrl, { allowRelative: false, allowMailto: false, allowDataImage: true })
    if (p.fetchIntervalMin !== undefined) {
      const n = Number(p.fetchIntervalMin)
      if (!Number.isFinite(n) || n < 5 || n > 1440) throw invalid('fetchIntervalMin must be between 5 and 1440')
      next.fetchIntervalMin = Math.trunc(n)
    }
    if (p.enabled !== undefined) next.enabled = p.enabled === true
    next.updatedAt = this.now()
    await feeds.put(k(current.id), next)
    return { feed: this.feedView(next, this.allItems(items)) }
  }

  async removeFeed(id?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { feeds, items } = await this.tables()
    const feed = this.requireFeed(feeds, id)
    let removedItems = 0
    if (opts.keepItems !== true) {
      for (const [key, item] of [...items.entries()]) {
        if (item.feedId === feed.id) {
          await items.delete(key)
          removedItems += 1
        }
      }
    }
    await feeds.delete(k(feed.id))
    return { deleted: true, removedItems }
  }

  // ── fetching ────────────────────────────────────────────────────────────────────────────────

  private async pruneItems(feedId: string, nowIso: string): Promise<number> {
    const { items, global } = await this.tables()
    const g = global.get() ?? {}
    const ret = asObject(g.retention)
    const maxItems = clampInt(ret.maxItemsPerFeed ?? this.config.maxItemsPerFeed, DEFAULT_MAX_ITEMS_PER_FEED, 1, 5000)
    const maxAgeDaysRaw = Number(ret.maxAgeDays ?? this.config.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS)
    const maxAgeDays = Number.isFinite(maxAgeDaysRaw) ? maxAgeDaysRaw : DEFAULT_MAX_AGE_DAYS
    const nowMs = Date.parse(nowIso)
    const mine = this.allItems(items)
      .filter(item => item.feedId === feedId)
      .sort((a, b) => {
        const pa = Date.parse(a.publishedAt) || 0
        const pb = Date.parse(b.publishedAt) || 0
        if (pa !== pb) return pb - pa
        const fa = Date.parse(a.fetchedAt) || 0
        const fb = Date.parse(b.fetchedAt) || 0
        if (fa !== fb) return fb - fa
        return a.id < b.id ? 1 : -1
      })
    let removed = 0
    for (let i = 0; i < mine.length; i += 1) {
      const item = mine[i]!
      if (item.starred === true || item.readLater === true) continue
      // Age retention is measured from fetchedAt (when the item entered this library), not publishedAt:
      // a freshly fetched item is new to the user even when the feed back-dates it (archived posts,
      // timezone/skew), and must never be pruned by the same refresh that fetched it. The newest-N cap
      // above still ranks by publishedAt.
      const fetched = Date.parse(item.fetchedAt)
      const tooOld = maxAgeDays > 0 && Number.isFinite(fetched) && Number.isFinite(nowMs) && nowMs - fetched > maxAgeDays * 86_400_000
      if (i >= maxItems || tooOld) {
        await items.delete(k(item.id))
        removed += 1
      }
    }
    return removed
  }

  private async refreshFeed(feed: FeedRecord, options: Record<string, any>): Promise<Record<string, any>> {
    const { feeds, items } = await this.tables()
    const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : this.config.fetchImpl
    const timeoutMs = options.timeoutMs ?? this.config.fetchTimeoutMs
    const maxBytes = options.maxBytes ?? this.config.maxFeedBytes
    let res: Awaited<ReturnType<typeof httpGet>>
    try {
      res = await httpGet(feed.url, { etag: feed.etag ?? null, lastModified: feed.lastModified ?? null, fetchImpl, timeoutMs, maxBytes })
    } catch (error) {
      const ts = this.now()
      const message = truncate(errorMessage(error), 300)
      const failed: FeedRecord = { ...feed, lastAttemptAt: ts, lastError: message, lastStatus: null, updatedAt: ts }
      await feeds.put(k(feed.id), failed)
      return { feedId: feed.id, ok: false, added: 0, total: this.allItems(items).filter(i => i.feedId === feed.id).length, notModified: false, error: message, code: (error as { code?: string })?.code ?? 'rss/fetch-failed' }
    }
    const ts = this.now()
    if (res.notModified) {
      const next: FeedRecord = {
        ...feed,
        lastAttemptAt: ts,
        lastFetchedAt: ts,
        lastError: null,
        lastStatus: 304,
        etag: res.etag ?? feed.etag ?? null,
        lastModified: res.lastModified ?? feed.lastModified ?? null,
        updatedAt: ts,
      }
      await feeds.put(k(feed.id), next)
      return { feedId: feed.id, ok: true, added: 0, total: this.allItems(items).filter(i => i.feedId === feed.id).length, notModified: true, status: 304 }
    }
    if (!res.ok) {
      const message = `HTTP ${res.status}`
      const failed: FeedRecord = { ...feed, lastAttemptAt: ts, lastError: message, lastStatus: res.status, updatedAt: ts }
      await feeds.put(k(feed.id), failed)
      return { feedId: feed.id, ok: false, added: 0, total: this.allItems(items).filter(i => i.feedId === feed.id).length, notModified: false, error: message, status: res.status }
    }
    let parsed: ReturnType<typeof parseFeedXml>
    try {
      parsed = parseFeedXml(res.body)
    } catch (error) {
      const message = truncate(errorMessage(error), 300)
      const failed: FeedRecord = { ...feed, lastAttemptAt: ts, lastError: message, lastStatus: res.status, updatedAt: ts }
      await feeds.put(k(feed.id), failed)
      return { feedId: feed.id, ok: false, added: 0, total: this.allItems(items).filter(i => i.feedId === feed.id).length, notModified: false, error: message, code: (error as { code?: string })?.code ?? 'rss/parse-failed' }
    }
    const addedItems: Array<{ id: string; feedId: string; title: string; url: string | null; publishedAt: string }> = []
    const seenGuids = new Set<string>(Array.isArray(feed.seenGuids) ? (feed.seenGuids as string[]) : [])
    const freshSeen: string[] = []
    let added = 0
    for (const parsedItem of parsed.items) {
      const guid = parsedItem.guid !== '' ? parsedItem.guid : parsedItem.url ?? parsedItem.title
      const id = `item-${sha256Hex(`${feed.id}|${guid}`).slice(0, 24)}`
      const guidKey = sha256Hex(guid).slice(0, 20)
      if (items.get(k(id)) !== undefined || seenGuids.has(guidKey)) continue
      seenGuids.add(guidKey)
      freshSeen.push(guidKey)
      const baseUrl = res.finalUrl || feed.url
      const summaryHtml = sanitizeHtml(parsedItem.summaryHtml, { baseUrl }).slice(0, 40_000)
      const contentRaw = sanitizeHtml(parsedItem.contentHtml !== '' ? parsedItem.contentHtml : parsedItem.summaryHtml, { baseUrl })
      const contentHtml = contentRaw.slice(0, 400_000)
      const summaryText = truncate(stripHtmlToText(summaryHtml, { singleLine: true }), SUMMARY_TEXT_LIMIT)
      const contentText = truncate(htmlToText(contentHtml), CONTENT_TEXT_LIMIT)
      const url = safeUrl(parsedItem.url, { allowRelative: false, allowMailto: false })
      const imageUrl = safeUrl(parsedItem.imageUrl, { allowRelative: false, allowMailto: false, allowDataImage: true })
      const record: FeedItemRecord = {
        id,
        feedId: feed.id,
        guid,
        url,
        title: parsedItem.title,
        author: parsedItem.author,
        publishedAt: parsedItem.publishedAt ?? ts,
        fetchedAt: ts,
        summaryText,
        summaryHtml,
        contentHtml,
        contentText,
        imageUrl,
        read: false,
        starred: false,
        readLater: false,
        labels: [],
        readabilityAt: null,
      }
      await items.put(k(id), record)
      added += 1
      addedItems.push({ id, feedId: feed.id, title: record.title, url: record.url ?? null, publishedAt: record.publishedAt })
    }
    const nextFeed: FeedRecord = {
      ...feed,
      title: parsed.title !== '' ? parsed.title : feed.title,
      siteUrl: safeUrl(parsed.siteUrl, { allowRelative: false, allowMailto: false }) ?? feed.siteUrl ?? null,
      iconUrl: safeUrl(parsed.iconUrl, { allowRelative: false, allowMailto: false, allowDataImage: true }) ?? feed.iconUrl ?? null,
      description: parsed.description !== '' ? parsed.description : feed.description ?? '',
      etag: res.etag ?? feed.etag ?? null,
      lastModified: res.lastModified ?? feed.lastModified ?? null,
      lastAttemptAt: ts,
      lastFetchedAt: ts,
      lastError: null,
      lastStatus: res.status,
      seenGuids: [...(Array.isArray(feed.seenGuids) ? (feed.seenGuids as string[]) : []), ...freshSeen].slice(-MAX_SEEN_GUIDS),
      updatedAt: ts,
    }
    await feeds.put(k(feed.id), nextFeed)
    let pruned = 0
    try {
      pruned = await this.pruneItems(feed.id, ts)
    } catch {
      /* retention is best effort */
    }
    if (added > 0) {
      this.emit(
        'rss.items.fetched',
        { feedId: feed.id, feedIds: [feed.id], feedTitle: nextFeed.title, count: added, items: addedItems.slice(0, FEED_EVENT_ITEMS_CAP) },
        ts
      )
    }
    return { feedId: feed.id, ok: true, added, total: this.allItems(items).filter(i => i.feedId === feed.id).length, notModified: false, pruned, status: res.status, feedTitle: nextFeed.title }
  }

  /** Refresh the given feeds (or all enabled feeds when `feedIds` is omitted). Network failures never throw. */
  async refresh(feedIds?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { feeds, global } = await this.tables()
    let ids: Set<string> | null = null
    if (Array.isArray(feedIds)) ids = new Set(feedIds.filter((x: unknown): x is string => typeof x === 'string'))
    else if (typeof feedIds === 'string' && feedIds.trim() !== '') ids = new Set([feedIds.trim()])
    const list = this.allFeeds(feeds)
      .filter(f => (ids !== null ? ids.has(f.id) : f.enabled !== false))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1))
    const results: Array<Record<string, any>> = []
    for (const feed of list) results.push(await this.refreshFeed(feed, opts))
    const ts = this.now()
    const g = global.get() ?? {}
    await global.set({ ...g, schemaVersion: 1, lastRefreshAt: ts })
    return {
      fetchedAt: ts,
      refreshed: results.length,
      added: results.reduce((sum, r) => sum + (Number(r.added) || 0), 0),
      okCount: results.filter(r => r.ok === true).length,
      failCount: results.filter(r => r.ok !== true).length,
      results,
    }
  }

  async refreshFeedById(id?: unknown, options?: unknown) {
    const { feeds, global } = await this.tables()
    const feed = this.requireFeed(feeds, id)
    const result = await this.refreshFeed(feed, asObject(options))
    const ts = this.now()
    await global.set({ ...(global.get() ?? {}), schemaVersion: 1, lastRefreshAt: ts })
    const latest = (feeds.get(k(feed.id)) as FeedRecord | undefined) ?? feed
    return { ...result, feed: this.feedView(latest, this.allItems((await this.tables()).items)) }
  }

  // ── items ───────────────────────────────────────────────────────────────────────────────────

  async listItems(options?: unknown) {
    const opts = asObject(options)
    const { feeds, items } = await this.tables()
    const feedMap = new Map(this.allFeeds(feeds).map(f => [f.id, f.title]))
    const filter = typeof opts.filter === 'string' && (ITEM_FILTERS as readonly string[]).includes(opts.filter) ? opts.filter : 'all'
    const feedId = typeof opts.feedId === 'string' && opts.feedId !== '' ? opts.feedId : null
    const label = typeof opts.label === 'string' && opts.label.trim() !== '' ? opts.label.trim() : null
    const query = typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : ''
    const limit = clampInt(opts.limit, DEFAULT_ITEM_LIMIT, 1, MAX_ITEM_LIMIT)
    const offset = clampInt(opts.offset, 0, 0, 1_000_000)
    const sort = opts.sort === 'oldest' ? 'oldest' : 'newest'

    const scoped = this.allItems(items).filter(item => feedId === null || item.feedId === feedId)
    const unread = scoped.filter(i => i.read !== true).length
    const list = scoped.filter(item => {
      if (filter === 'unread' && item.read === true) return false
      if (filter === 'starred' && item.starred !== true) return false
      if (filter === 'readLater' && item.readLater !== true) return false
      if (filter === 'label' && (label === null || !(Array.isArray(item.labels) && item.labels.includes(label)))) return false
      if (label !== null && filter !== 'label' && !(Array.isArray(item.labels) && item.labels.includes(label))) return false
      if (query !== '') {
        const hay = `${item.title ?? ''}\n${item.summaryText ?? ''}\n${item.author ?? ''}`.toLowerCase()
        if (!query.split(/\s+/).every(term => hay.includes(term))) return false
      }
      return true
    })
    list.sort((a, b) => {
      const pa = Date.parse(a.publishedAt) || 0
      const pb = Date.parse(b.publishedAt) || 0
      if (pa !== pb) return sort === 'newest' ? pb - pa : pa - pb
      return sort === 'newest' ? (a.id < b.id ? 1 : -1) : a.id < b.id ? -1 : 1
    })
    const page = list.slice(offset, offset + limit).map(item => this.itemSummary(item, feedMap.get(item.feedId) ?? null))
    return { items: page, total: list.length, unread, limit, offset, hasMore: offset + page.length < list.length, filter }
  }

  /** Read one item; `options.extract === true` fetches its URL and runs Readability, caching contentHtml/contentText. */
  async getItem(id?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { feeds, items } = await this.tables()
    let item = this.requireItem(items, id)
    const feed = feeds.get(k(item.feedId)) as FeedRecord | undefined
    let extractError: string | null = null
    let extracted = false
    if (opts.extract === true && typeof item.url === 'string' && item.url !== '' && (opts.force === true || item.readabilityAt === null || item.readabilityAt === undefined)) {
      try {
        const res = await httpGet(item.url, { fetchImpl: opts.fetchImpl ?? this.config.fetchImpl, maxBytes: DEFAULT_MAX_ARTICLE_BYTES, accept: 'text/html, application/xhtml+xml;q=0.9, */*;q=0.5', timeoutMs: opts.timeoutMs ?? this.config.fetchTimeoutMs })
        if (res.ok && res.body.trim() !== '') {
          const article = extractReadable(res.body, item.url)
          if (article.contentText.trim() !== '') {
            const ts = this.now()
            item = { ...item, contentHtml: article.contentHtml.slice(0, 600_000), contentText: truncate(article.contentText, CONTENT_TEXT_LIMIT), readabilityAt: ts }
            if ((item.summaryText ?? '') === '' && article.excerpt !== null) item.summaryText = truncate(article.excerpt, SUMMARY_TEXT_LIMIT)
            await items.put(k(item.id), item)
            extracted = true
          }
        } else if (!res.ok) {
          extractError = `HTTP ${res.status}`
        }
      } catch (error) {
        extractError = truncate(errorMessage(error), 200)
      }
    }
    return {
      item: {
        ...item,
        url: item.url ?? null,
        author: item.author ?? null,
        imageUrl: item.imageUrl ?? null,
        summaryHtml: item.summaryHtml ?? '',
        readabilityAt: item.readabilityAt ?? null,
        labels: Array.isArray(item.labels) ? [...item.labels] : [],
      },
      feed: feed === undefined ? null : { id: feed.id, title: feed.title ?? '', siteUrl: feed.siteUrl ?? null, iconUrl: feed.iconUrl ?? null },
      extracted,
      ...(extractError !== null ? { extractError } : {}),
    }
  }

  /** Mark items read/unread: `ids` = one id or an array; `read` defaults to true. */
  async markRead(ids?: unknown, read?: unknown) {
    const { items } = await this.tables()
    const list = Array.isArray(ids) ? ids.filter((x: unknown): x is string => typeof x === 'string') : typeof ids === 'string' ? [ids] : []
    const value = read === undefined ? true : read === true
    let updated = 0
    for (const id of list) {
      const item = items.get(k(id)) as FeedItemRecord | undefined
      if (item === undefined) continue
      if ((item.read === true) === value) continue
      await items.put(k(id), { ...item, read: value })
      updated += 1
    }
    return { updated, read: value }
  }

  async markAllRead(feedId?: unknown) {
    const { items } = await this.tables()
    const scopedFeed = typeof feedId === 'string' && feedId !== '' ? feedId : null
    let updated = 0
    for (const [key, item] of [...items.entries()]) {
      if (item.read === true) continue
      if (scopedFeed !== null && item.feedId !== scopedFeed) continue
      await items.put(key, { ...item, read: true })
      updated += 1
    }
    return { updated }
  }

  async toggleStar(id?: unknown) {
    const { items } = await this.tables()
    const item = this.requireItem(items, id)
    const starred = item.starred !== true
    await items.put(k(item.id), { ...item, starred })
    return { id: item.id, starred }
  }

  async toggleReadLater(id?: unknown) {
    const { items } = await this.tables()
    const item = this.requireItem(items, id)
    const readLater = item.readLater !== true
    await items.put(k(item.id), { ...item, readLater })
    return { id: item.id, readLater }
  }

  async setLabels(id?: unknown, labels?: unknown) {
    const { items } = await this.tables()
    const item = this.requireItem(items, id)
    const next = normalizeLabels(labels)
    await items.put(k(item.id), { ...item, labels: next })
    return { id: item.id, labels: next }
  }

  /** Keyword search over cached items (title ×3, summary ×2, content ×1, author ×1). No network. */
  async search(query?: unknown, options?: unknown) {
    const q = typeof query === 'string' ? query.trim() : ''
    const opts = asObject(options)
    if (q === '') return { query: '', results: [], total: 0 }
    const limit = clampInt(opts.limit, 20, 1, 100)
    const { feeds, items } = await this.tables()
    const feedMap = new Map(this.allFeeds(feeds).map(f => [f.id, f.title]))
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
    const feedId = typeof opts.feedId === 'string' && opts.feedId !== '' ? opts.feedId : null
    const scored: Array<{ item: FeedItemRecord; score: number }> = []
    for (const item of this.allItems(items)) {
      if (feedId !== null && item.feedId !== feedId) continue
      const title = (item.title ?? '').toLowerCase()
      const summary = (item.summaryText ?? '').toLowerCase()
      const content = (item.contentText ?? '').toLowerCase()
      const author = (item.author ?? '').toLowerCase()
      let score = 0
      let all = true
      for (const term of terms) {
        const inTitle = title.includes(term)
        const inSummary = summary.includes(term)
        const inContent = content.includes(term)
        const inAuthor = author.includes(term)
        if (!inTitle && !inSummary && !inContent && !inAuthor) {
          all = false
          break
        }
        score += (inTitle ? 3 : 0) + (inSummary ? 2 : 0) + (inContent ? 1 : 0) + (inAuthor ? 1 : 0)
      }
      if (all && score > 0) scored.push({ item, score })
    }
    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : (Date.parse(b.item.publishedAt) || 0) - (Date.parse(a.item.publishedAt) || 0)))
    const total = scored.length
    const results = scored.slice(0, limit).map(({ item, score }) => {
      const source = [item.title ?? '', item.summaryText ?? '', item.contentText ?? ''].join('\n')
      return {
        id: item.id,
        feedId: item.feedId,
        feedTitle: feedMap.get(item.feedId) ?? '',
        title: item.title ?? '',
        url: item.url ?? null,
        author: item.author ?? null,
        publishedAt: item.publishedAt,
        read: item.read === true,
        starred: item.starred === true,
        labels: Array.isArray(item.labels) ? [...item.labels] : [],
        score,
        snippet: makeSearchSnippet(source, terms, 180),
      }
    })
    return { query: q, results, total }
  }

  // ── digests ─────────────────────────────────────────────────────────────────────────────────

  private deterministicDigest(title: string, items: FeedItemRecord[], feedMap: Map<string, string>, nowIso: string): string {
    const lines: string[] = [`# ${title}`, '', `> 生成时间：${nowIso} · 条目 ${items.length} 条`, '']
    if (items.length === 0) {
      lines.push('_没有符合条件的未读条目。_', '')
      return lines.join('\n')
    }
    const byFeed = new Map<string, FeedItemRecord[]>()
    for (const item of items) {
      const list = byFeed.get(item.feedId) ?? []
      list.push(item)
      byFeed.set(item.feedId, list)
    }
    for (const [feedId, list] of byFeed) {
      lines.push(`## ${feedMap.get(feedId) ?? feedId}`, '')
      for (const item of list) {
        const link = typeof item.url === 'string' && item.url !== '' ? `[${item.title || '(untitled)'}](${item.url})` : item.title || '(untitled)'
        const summary = truncate((item.summaryText ?? '').replace(/\s+/g, ' ').trim(), 160)
        lines.push(`- ${link}${summary !== '' ? ` — ${summary}` : ''}`)
      }
      lines.push('')
    }
    return lines.join('\n')
  }

  private aiDigestPrompt(title: string, items: FeedItemRecord[], feedMap: Map<string, string>): string {
    const blocks = items.slice(0, 60).map((item, index) => {
      const feed = feedMap.get(item.feedId) ?? ''
      const body = truncate((item.contentText || item.summaryText || '').replace(/\s+/g, ' ').trim(), 600)
      return `[${index + 1}] 来源：${feed}｜标题：${item.title}｜链接：${item.url ?? ''}\n摘要：${body}`
    })
    return `请把下面 ${items.length} 条未读 RSS 条目整理成一份中文「今日摘要」简报：先给 3-5 条要点（每条用 Markdown 列表，注明信息来自哪条编号），再按主题分组简要说明。不要编造条目之外的信息。\n\n主题：${title}\n\n${blocks.join('\n\n')}`
  }

  /**
   * Build a digest from cached unread items (no network). Deterministic Markdown; when `ai !== false` and an
   * auxiliary model is configured, the summary is generated by the model (fallback to deterministic on failure).
   */
  async digest(options?: unknown) {
    const opts = asObject(options)
    const { feeds, items, digests } = await this.tables()
    const feedList = this.allFeeds(feeds)
    const feedMap = new Map(feedList.map(f => [f.id, f.title]))
    const nowIso = this.now()
    const nowMs = Date.parse(nowIso)
    const limit = clampInt(opts.limit, 30, 1, 100)
    const sinceHoursRaw = opts.sinceHours === undefined || opts.sinceHours === null ? 24 : Number(opts.sinceHours)
    const sinceHours = Number.isFinite(sinceHoursRaw) ? sinceHoursRaw : 24
    const feedIds = Array.isArray(opts.feedIds) ? new Set(opts.feedIds.filter((x: unknown): x is string => typeof x === 'string')) : null
    const dateStr = nowIso.slice(0, 10)
    const title = typeof opts.title === 'string' && opts.title.trim() !== '' ? opts.title.trim().slice(0, 200) : `RSS 日报 · ${dateStr}`
    const selected = this.allItems(items)
      .filter(item => item.read !== true)
      .filter(item => feedIds === null || feedIds.has(item.feedId))
      .filter(item => {
        if (sinceHours <= 0) return true
        const published = Date.parse(item.publishedAt) || Date.parse(item.fetchedAt) || 0
        return Number.isFinite(nowMs) ? nowMs - published <= sinceHours * 3_600_000 : true
      })
      .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0))
      .slice(0, limit)
    const deterministic = this.deterministicDigest(title, selected, feedMap, nowIso)
    let markdown = deterministic
    let aiUsed = false
    let aiError: string | null = null
    if (opts.ai !== false) {
      const target = resolveTargetFor(this.ctx, this.config, ['rss', 'auto-review', 'translation'])
      if (target === null) {
        aiError = 'no auxiliary model configured'
      } else if (selected.length === 0) {
        aiError = 'no unread items'
      } else {
        try {
          const instruction = typeof opts.instruction === 'string' && opts.instruction.trim() !== '' ? `${opts.instruction.trim()}\n\n` : ''
          const reply = await runAuxiliary(this.ctx, target, '你是 RSS 阅读助手，负责把订阅内容整理成准确、简洁的中文简报。只输出 Markdown 简报正文。', instruction + this.aiDigestPrompt(title, selected, feedMap), { maxTokens: 2048 })
          if (reply.trim() !== '') {
            markdown = `# ${title}\n\n> 生成时间：${nowIso} · 条目 ${selected.length} 条 · 由辅助模型生成\n\n${reply.trim()}\n\n---\n\n## 条目列表\n\n${deterministic.split('\n').slice(4).join('\n')}`
            aiUsed = true
          } else {
            aiError = 'empty model reply'
          }
        } catch (error) {
          aiError = error instanceof AIUnavailableError ? `${error.code}: ${error.message}` : errorMessage(error)
        }
      }
    }
    const digest: DigestRecord = {
      id: `digest-${randomUUID()}`,
      createdAt: nowIso,
      title,
      itemIds: selected.map(item => item.id),
      feedIds: [...new Set(selected.map(item => item.feedId))],
      markdown,
      sessionId: typeof opts.sessionId === 'string' && opts.sessionId !== '' ? opts.sessionId : null,
      aiUsed,
    }
    await digests.put(k(digest.id), digest)
    // Keep the newest MAX_DIGESTS digests.
    const all = [...digests.entries()].map(([, d]) => d as DigestRecord).sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    for (const old of all.slice(MAX_DIGESTS)) await digests.delete(k(old.id))
    return { digest, markdown, aiUsed, ...(aiError !== null ? { aiError } : {}) }
  }

  async digestList(options?: unknown) {
    const opts = asObject(options)
    const { digests } = await this.tables()
    const limit = clampInt(opts.limit, 20, 1, MAX_DIGESTS)
    const all = [...digests.entries()].map(([, d]) => d as DigestRecord).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1))
    return {
      digests: all.slice(0, limit).map(d => ({
        id: d.id,
        createdAt: d.createdAt,
        title: d.title ?? '',
        itemCount: Array.isArray(d.itemIds) ? d.itemIds.length : 0,
        feedIds: Array.isArray(d.feedIds) ? [...d.feedIds] : [],
        aiUsed: d.aiUsed === true,
        sessionId: d.sessionId ?? null,
        preview: truncate(String(d.markdown ?? '').replace(/\s+/g, ' '), 200),
      })),
      total: all.length,
    }
  }

  async getDigest(id?: unknown) {
    const { digests } = await this.tables()
    const digestId = requireString(id, 'id')
    const digest = digests.get(k(digestId)) as DigestRecord | undefined
    if (digest === undefined) throw new RssError('rss/not-found', `digest ${digestId} not found`)
    return { digest }
  }

  async deleteDigest(id?: unknown) {
    const { digests } = await this.tables()
    const digestId = requireString(id, 'id')
    const removed = await digests.delete(k(digestId))
    return { deleted: removed !== false }
  }

  // ── OPML ────────────────────────────────────────────────────────────────────────────────────

  /** Import subscriptions from an OPML document; existing URLs are skipped. `options.fetch === true` fetches them. */
  async importOpml(xml?: unknown, options?: unknown) {
    const opts = asObject(options)
    if (typeof xml !== 'string' || xml.trim() === '') throw invalid('xml must be a non-empty OPML string')
    const outlines = parseOpml(xml)
    const { feeds, items } = await this.tables()
    const existing = new Set(this.allFeeds(feeds).map(f => f.url))
    const created: FeedRecord[] = []
    let skipped = 0
    let invalidCount = 0
    for (const outline of outlines) {
      let url: string
      try {
        url = normalizeHttpUrl(outline.xmlUrl, 'xmlUrl')
      } catch {
        invalidCount += 1
        continue
      }
      if (existing.has(url)) {
        skipped += 1
        continue
      }
      existing.add(url)
      const ts = this.now()
      const feed: FeedRecord = {
        id: `feed-${randomUUID()}`,
        url,
        title: outline.title.slice(0, 300) || url,
        siteUrl: safeUrl(outline.htmlUrl, { allowRelative: false, allowMailto: false }),
        iconUrl: null,
        description: '',
        etag: null,
        lastModified: null,
        fetchIntervalMin: DEFAULT_FETCH_INTERVAL_MIN,
        enabled: true,
        lastFetchedAt: null,
        lastAttemptAt: null,
        lastError: null,
        lastStatus: null,
        createdAt: ts,
        updatedAt: ts,
      }
      await feeds.put(k(feed.id), feed)
      created.push(feed)
    }
    let results: Array<Record<string, any>> | undefined
    if (opts.fetch === true && created.length > 0) {
      results = []
      for (const feed of created) results.push(await this.refreshFeed(feed, opts))
    }
    const latestFeeds = this.allFeeds(feeds)
    const allItems = this.allItems(items)
    return {
      parsed: outlines.length,
      added: created.length,
      skipped,
      invalid: invalidCount,
      feeds: created.map(f => this.feedView((latestFeeds.find(x => x.id === f.id) as FeedRecord | undefined) ?? f, allItems)),
      ...(results !== undefined ? { results } : {}),
    }
  }

  async exportOpml() {
    const { feeds } = await this.tables()
    const list = this.allFeeds(feeds).sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1))
    const xml = buildOpml(list.map(f => ({ title: f.title, url: f.url, siteUrl: f.siteUrl ?? null })), { title: 'my-chat RSS subscriptions', dateCreated: this.now() })
    return { xml, count: list.length }
  }

  // ── stats / retention settings ──────────────────────────────────────────────────────────────

  async stats() {
    const { feeds, items, digests, global } = await this.tables()
    const feedList = this.allFeeds(feeds)
    const itemList = this.allItems(items)
    const labelCounts = new Map<string, number>()
    let unread = 0
    let starred = 0
    let readLater = 0
    for (const item of itemList) {
      if (item.read !== true) unread += 1
      if (item.starred === true) starred += 1
      if (item.readLater === true) readLater += 1
      for (const label of Array.isArray(item.labels) ? item.labels : []) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
    }
    const g = global.get() ?? {}
    return {
      feeds: feedList.length,
      enabledFeeds: feedList.filter(f => f.enabled !== false).length,
      items: itemList.length,
      unread,
      starred,
      readLater,
      digests: digests.size,
      labels: [...labelCounts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => (b.count !== a.count ? b.count - a.count : a.label.localeCompare(b.label))),
      lastRefreshAt: typeof g.lastRefreshAt === 'string' ? g.lastRefreshAt : null,
      retention: {
        maxItemsPerFeed: clampInt(asObject(g.retention).maxItemsPerFeed ?? this.config.maxItemsPerFeed, DEFAULT_MAX_ITEMS_PER_FEED, 1, 5000),
        maxAgeDays: Number(asObject(g.retention).maxAgeDays ?? this.config.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS),
      },
    }
  }

  async setRetention(options?: unknown) {
    const opts = asObject(options)
    const { global } = await this.tables()
    const g = global.get() ?? {}
    const current = asObject(g.retention)
    const next = { ...current }
    if (opts.maxItemsPerFeed !== undefined) {
      const n = Number(opts.maxItemsPerFeed)
      if (!Number.isFinite(n) || n < 1 || n > 5000) throw invalid('maxItemsPerFeed must be between 1 and 5000')
      next.maxItemsPerFeed = Math.trunc(n)
    }
    if (opts.maxAgeDays !== undefined) {
      const n = Number(opts.maxAgeDays)
      if (!Number.isFinite(n) || n < 0 || n > 3650) throw invalid('maxAgeDays must be between 0 and 3650')
      next.maxAgeDays = Math.trunc(n)
    }
    await global.set({ ...g, schemaVersion: 1, retention: next })
    return (await this.stats()).retention
  }

  // ── interval refresh ────────────────────────────────────────────────────────────────────────

  /** Optional background refresh: each enabled feed is fetched when `fetchIntervalMin` elapsed. unref'd. */
  startRefreshTimer(): void {
    try {
      if (this.config.autoRefresh === false || this.timer !== null) return
      const tickMs = Number.isFinite(Number(this.config.refreshTimerMs)) ? Math.max(1000, Math.trunc(Number(this.config.refreshTimerMs))) : 60_000
      const timer = setInterval(() => {
        void this.refreshDue().catch(error => this.warn(`scheduled refresh failed: ${errorMessage(error)}`))
      }, tickMs)
      if (typeof timer.unref === 'function') timer.unref()
      this.timer = timer
    } catch (error) {
      this.warn(`refresh timer not started: ${errorMessage(error)}`)
    }
  }

  /** Fetch every enabled feed whose interval elapsed since its last attempt/creation. */
  async refreshDue(): Promise<{ refreshed: number; added: number }> {
    const { feeds } = await this.tables()
    const nowMs = Date.now()
    let refreshed = 0
    let added = 0
    for (const feed of this.allFeeds(feeds)) {
      if (feed.enabled === false) continue
      const interval = Math.max(5, Number(feed.fetchIntervalMin) || DEFAULT_FETCH_INTERVAL_MIN) * 60_000
      const last = Date.parse(feed.lastAttemptAt ?? feed.createdAt ?? '') || 0
      if (nowMs - last < interval) continue
      const result = await this.refreshFeed(feed, {})
      refreshed += 1
      added += Number(result.added) || 0
    }
    return { refreshed, added }
  }
}

/** Snippet around the first matched term. */
function makeSearchSnippet(text: string, terms: string[], maxLen: number): string {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (flat.length <= maxLen) return flat
  const lower = flat.toLowerCase()
  let best = -1
  for (const term of terms) {
    const idx = lower.indexOf(term)
    if (idx >= 0 && (best < 0 || idx < best)) best = idx
  }
  if (best < 0) return flat.slice(0, maxLen) + '…'
  const start = Math.max(0, best - 50)
  const end = Math.min(flat.length, start + maxLen)
  return (start > 0 ? '…' : '') + flat.slice(start, end) + (end < flat.length ? '…' : '')
}
