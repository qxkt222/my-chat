/**
 * `mychat_rss` storage-domain spec (00-FREEZE §5.1 #20) — per-record layout, tables
 * `feeds` / `items` / `digests` + global `{schemaVersion:1, lastRefreshAt?, retention?, digestScheduleId?}`.
 * `.passthrough()` everywhere; per-record keys go through `k()` (SAFE_KEY_RE).
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

export const feedSchema = z
  .object({
    id: z.string(),
    url: z.string(),
    title: z.string(),
    siteUrl: z.string().nullable().optional(),
    iconUrl: z.string().nullable().optional(),
    description: z.string().optional(),
    etag: z.string().nullable().optional(),
    lastModified: z.string().nullable().optional(),
    fetchIntervalMin: z.number(),
    enabled: z.boolean(),
    lastFetchedAt: z.string().nullable().optional(),
    lastAttemptAt: z.string().nullable().optional(),
    lastError: z.string().nullable().optional(),
    lastStatus: z.number().nullable().optional(),
    seenGuids: z.array(z.string()).optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough()

export const feedItemSchema = z
  .object({
    id: z.string(),
    feedId: z.string(),
    guid: z.string(),
    url: z.string().nullable().optional(),
    title: z.string(),
    author: z.string().nullable().optional(),
    publishedAt: z.string(),
    fetchedAt: z.string(),
    summaryText: z.string(),
    summaryHtml: z.string().optional(),
    contentHtml: z.string(),
    contentText: z.string(),
    imageUrl: z.string().nullable().optional(),
    read: z.boolean(),
    starred: z.boolean(),
    readLater: z.boolean(),
    labels: z.array(z.string()),
    readabilityAt: z.string().nullable().optional(),
  })
  .passthrough()

export const digestSchema = z
  .object({
    id: z.string(),
    createdAt: z.string(),
    title: z.string(),
    itemIds: z.array(z.string()),
    feedIds: z.array(z.string()),
    markdown: z.string(),
    sessionId: z.string().nullable().optional(),
    aiUsed: z.boolean().optional(),
  })
  .passthrough()

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()
const initialV1 = { schemaVersion: 1 as const }

export const rssSpec = defineDomain({
  name: 'mychat_rss',
  version: 1,
  layout: 'per-record',
  tables: {
    feeds: domainTable(feedSchema),
    items: domainTable(feedItemSchema),
    digests: domainTable(digestSchema),
  },
  global: { schema: globalV1, initial: initialV1 },
})

export interface FeedRecord {
  id: string
  url: string
  title: string
  siteUrl?: string | null
  iconUrl?: string | null
  description?: string
  etag?: string | null
  lastModified?: string | null
  fetchIntervalMin: number
  enabled: boolean
  lastFetchedAt?: string | null
  lastAttemptAt?: string | null
  lastError?: string | null
  lastStatus?: number | null
  createdAt: string
  updatedAt: string
  [k: string]: unknown
}

export interface FeedItemRecord {
  id: string
  feedId: string
  guid: string
  url?: string | null
  title: string
  author?: string | null
  publishedAt: string
  fetchedAt: string
  summaryText: string
  summaryHtml?: string
  contentHtml: string
  contentText: string
  imageUrl?: string | null
  read: boolean
  starred: boolean
  readLater: boolean
  labels: string[]
  readabilityAt?: string | null
  [k: string]: unknown
}

export interface DigestRecord {
  id: string
  createdAt: string
  title: string
  itemIds: string[]
  feedIds: string[]
  markdown: string
  sessionId?: string | null
  aiUsed?: boolean
  [k: string]: unknown
}

export interface DomainTable<T> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean>
  deleteMany(keys: string[]): Promise<number>
  keys(): IterableIterator<string>
  entries(): IterableIterator<[string, T]>
  readonly size: number
}

export interface RssDomain {
  table(name: 'feeds'): DomainTable<FeedRecord>
  table(name: 'items'): DomainTable<FeedItemRecord>
  table(name: 'digests'): DomainTable<DigestRecord>
  readonly global: { get(): Record<string, any>; set(value: Record<string, any>): Promise<void> }
  close(): Promise<void>
}
