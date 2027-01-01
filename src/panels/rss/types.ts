// panels/rss/types.ts — 阅读面板 DTO（与 kernel-rss / kernel-knowledge 返回形状对齐；docs/kernel-namespaces.md §rss/§knowledge）。

export interface Feed {
  id: string;
  url: string;
  title: string;
  siteUrl: string | null;
  iconUrl: string | null;
  description: string;
  fetchIntervalMin: number;
  enabled: boolean;
  lastFetchedAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  lastStatus: number | null;
  createdAt: string;
  updatedAt: string;
  unreadCount: number;
  itemCount: number;
}

export interface FeedItemSummary {
  id: string;
  feedId: string;
  feedTitle: string | null;
  guid: string;
  url: string | null;
  title: string;
  author: string | null;
  publishedAt: string;
  fetchedAt: string;
  summaryText: string;
  imageUrl: string | null;
  read: boolean;
  starred: boolean;
  readLater: boolean;
  labels: string[];
  hasContent: boolean;
  readabilityAt: string | null;
}

export interface FeedItemDetail extends FeedItemSummary {
  contentHtml: string;
  contentText: string;
  summaryHtml: string;
}

export interface FeedRef {
  id: string;
  title: string;
  siteUrl: string | null;
  iconUrl: string | null;
}

export interface ItemDetailResponse {
  item: FeedItemDetail;
  feed: FeedRef | null;
  extracted: boolean;
  extractError: string | null;
}

export interface ItemsPage {
  items: FeedItemSummary[];
  total: number;
  unread: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  filter: string;
}

export interface RefreshFeedResult {
  feedId: string;
  ok: boolean;
  added: number;
  total: number;
  notModified: boolean;
  error: string | null;
}

export interface RefreshResult {
  fetchedAt: string;
  refreshed: number;
  added: number;
  okCount: number;
  failCount: number;
  results: RefreshFeedResult[];
}

export interface DigestSummary {
  id: string;
  createdAt: string;
  title: string;
  itemCount: number;
  feedIds: string[];
  aiUsed: boolean;
  sessionId: string | null;
  preview: string;
}

export interface DigestRecord {
  id: string;
  createdAt: string;
  title: string;
  itemIds: string[];
  feedIds: string[];
  markdown: string;
  sessionId: string | null;
  aiUsed: boolean;
}

export interface DigestView {
  digest: DigestRecord;
  markdown: string;
  aiUsed: boolean;
  aiError: string | null;
}

export interface DigestListResult {
  digests: DigestSummary[];
  total: number;
}

export interface LabelCount {
  label: string;
  count: number;
}

export interface RssStats {
  feeds: number;
  enabledFeeds: number;
  items: number;
  unread: number;
  starred: number;
  readLater: number;
  digests: number;
  labels: LabelCount[];
  lastRefreshAt: string | null;
  retention: { maxItemsPerFeed: number; maxAgeDays: number };
}

export interface OpmlImportResult {
  parsed: number;
  added: number;
  skipped: number;
  invalid: number;
}

export interface OpmlExportResult {
  xml: string;
  count: number;
}

export interface KnowledgeBaseRow {
  id: string;
  name: string;
}

export type RssFilter =
  | { kind: "all" }
  | { kind: "unread" }
  | { kind: "starred" }
  | { kind: "readLater" }
  | { kind: "label"; label: string }
  | { kind: "feed"; feedId: string };

export type SaveTarget = "note" | "kb";
