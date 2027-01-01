// panels/rss/api.ts — `rss` 数据访问层 + 跨 ns 能力（W9-A）。
// 数据面只经 PanelProps.kernel（rpc）；不 fetch / 不 invoke / 不读域文件（FREEZE FC-02）。
//
// wire 实参契约（docs/kernel-namespaces.md §rss / §notes / §translate / §knowledge；对照各 kernel-*/src/index.ts 形参）：
//   rss/listFeeds {} · getFeed {id} · addFeed {input,options} · updateFeed {id,patch} · removeFeed {id,options}
//   rss/refresh {feedIds,options} · refreshFeed {id,options} · listItems {options} · getItem {id,options}
//   rss/markRead {ids,read} · markAllRead {feedId} · toggleStar {id} · toggleReadLater {id} · setLabels {id,labels}
//   rss/digest {options} · digestList {options} · getDigest {id} · deleteDigest {id}
//   rss/importOpml {xml,options} · exportOpml {} · stats {}
//   notes/create {input} · notes/aiAction {request}（AI 摘要走辅助模型槽链，apply:false 不写笔记）
//   translate/translate {request} · knowledge/listBases {} · knowledge/createBase {input}
//   knowledge/indexDocument {kbId,fileId,content,options}
// 顶层键必须逐字一致（gateway 校验 gateway/arguments-invalid）；api.test.ts 逐端点钉死。

import type { JsonObject, KernelClient } from "@/kernel/types";
import type {
  DigestListResult,
  DigestRecord,
  DigestView,
  Feed,
  FeedItemDetail,
  FeedItemSummary,
  FeedRef,
  ItemDetailResponse,
  ItemsPage,
  KnowledgeBaseRow,
  OpmlExportResult,
  OpmlImportResult,
  RefreshFeedResult,
  RefreshResult,
  RssStats,
} from "./types";

/** 把带可选字段的 DTO 归一为纯 JSON 值（丢掉 undefined）。 */
export function toWireValue(input: object): JsonObject {
  return JSON.parse(JSON.stringify(input)) as JsonObject;
}

type Rec = Record<string, unknown>;

function asRec(value: unknown): Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : {};
}
function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function strOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}
function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

function normalizeFeed(raw: unknown): Feed {
  const r = asRec(raw);
  return {
    id: str(r["id"]),
    url: str(r["url"]),
    title: str(r["title"]),
    siteUrl: strOrNull(r["siteUrl"]),
    iconUrl: strOrNull(r["iconUrl"]),
    description: str(r["description"]),
    fetchIntervalMin: num(r["fetchIntervalMin"], 30),
    enabled: bool(r["enabled"], true),
    lastFetchedAt: strOrNull(r["lastFetchedAt"]),
    lastAttemptAt: strOrNull(r["lastAttemptAt"]),
    lastError: strOrNull(r["lastError"]),
    lastStatus: numOrNull(r["lastStatus"]),
    createdAt: str(r["createdAt"]),
    updatedAt: str(r["updatedAt"]),
    unreadCount: num(r["unreadCount"]),
    itemCount: num(r["itemCount"]),
  };
}

function normalizeItemSummary(raw: unknown): FeedItemSummary {
  const r = asRec(raw);
  return {
    id: str(r["id"]),
    feedId: str(r["feedId"]),
    feedTitle: strOrNull(r["feedTitle"]),
    guid: str(r["guid"]),
    url: strOrNull(r["url"]),
    title: str(r["title"]),
    author: strOrNull(r["author"]),
    publishedAt: str(r["publishedAt"]),
    fetchedAt: str(r["fetchedAt"]),
    summaryText: str(r["summaryText"]),
    imageUrl: strOrNull(r["imageUrl"]),
    read: bool(r["read"]),
    starred: bool(r["starred"]),
    readLater: bool(r["readLater"]),
    labels: strList(r["labels"]),
    hasContent: bool(r["hasContent"]),
    readabilityAt: strOrNull(r["readabilityAt"]),
  };
}

function normalizeItemDetail(raw: unknown): FeedItemDetail {
  const r = asRec(raw);
  return {
    ...normalizeItemSummary(r),
    contentHtml: str(r["contentHtml"]),
    contentText: str(r["contentText"]),
    summaryHtml: str(r["summaryHtml"]),
  };
}

// ── 订阅源 ──────────────────────────────────────────────────────────────────

export async function listFeeds(kernel: KernelClient): Promise<{ feeds: Feed[]; total: number }> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "listFeeds", {}));
  const feeds = Array.isArray(raw["feeds"]) ? raw["feeds"].map(normalizeFeed) : [];
  return { feeds, total: num(raw["total"], feeds.length) };
}

export async function addFeed(
  kernel: KernelClient,
  input: { url: string; title?: string; fetchIntervalMin?: number; enabled?: boolean },
  options: { fetch?: boolean } = { fetch: true }
): Promise<{ feed: Feed; created: boolean; existed: boolean; fetched: RefreshFeedResult | null }> {
  const wireInput = toWireValue(input);
  const wireOptions = toWireValue(options);
  const raw = asRec(
    await kernel.rpc<unknown>("rss", "addFeed", { input: wireInput, options: wireOptions })
  );
  const fetchedRaw = raw["fetched"];
  let fetched: RefreshFeedResult | null = null;
  if (typeof fetchedRaw === "object" && fetchedRaw !== null && !Array.isArray(fetchedRaw)) {
    const f = asRec(fetchedRaw);
    fetched = {
      feedId: str(f["feedId"]),
      ok: bool(f["ok"]),
      added: num(f["added"]),
      total: num(f["total"]),
      notModified: bool(f["notModified"]),
      error: strOrNull(f["error"]),
    };
  }
  return {
    feed: normalizeFeed(raw["feed"]),
    created: bool(raw["created"]),
    existed: bool(raw["existed"]),
    fetched,
  };
}

export async function removeFeed(
  kernel: KernelClient,
  id: string,
  options: { keepItems?: boolean } = {}
): Promise<{ deleted: boolean; removedItems: number }> {
  const wireOptions = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("rss", "removeFeed", { id, options: wireOptions }));
  return { deleted: bool(raw["deleted"]), removedItems: num(raw["removedItems"]) };
}

// ── 刷新 ────────────────────────────────────────────────────────────────────

export async function refresh(
  kernel: KernelClient,
  feedIds: string[] | null,
  options: { timeoutMs?: number } = {}
): Promise<RefreshResult> {
  const wireOptions = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("rss", "refresh", { feedIds, options: wireOptions }));
  const results: RefreshFeedResult[] = Array.isArray(raw["results"])
    ? raw["results"].map((item) => {
        const r = asRec(item);
        return {
          feedId: str(r["feedId"]),
          ok: bool(r["ok"]),
          added: num(r["added"]),
          total: num(r["total"]),
          notModified: bool(r["notModified"]),
          error: strOrNull(r["error"]),
        };
      })
    : [];
  return {
    fetchedAt: str(raw["fetchedAt"]),
    refreshed: num(raw["refreshed"]),
    added: num(raw["added"]),
    okCount: num(raw["okCount"]),
    failCount: num(raw["failCount"]),
    results,
  };
}

// ── 条目 ────────────────────────────────────────────────────────────────────

export async function listItems(kernel: KernelClient, options: object = {}): Promise<ItemsPage> {
  const wireOptions = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("rss", "listItems", { options: wireOptions }));
  const items = Array.isArray(raw["items"]) ? raw["items"].map(normalizeItemSummary) : [];
  return {
    items,
    total: num(raw["total"], items.length),
    unread: num(raw["unread"]),
    limit: num(raw["limit"], 50),
    offset: num(raw["offset"]),
    hasMore: bool(raw["hasMore"]),
    filter: str(raw["filter"], "all"),
  };
}

export async function getItem(
  kernel: KernelClient,
  id: string,
  options: { extract?: boolean; force?: boolean } = {}
): Promise<ItemDetailResponse> {
  const wireOptions = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("rss", "getItem", { id, options: wireOptions }));
  const feedRaw = raw["feed"];
  let feed: FeedRef | null = null;
  if (typeof feedRaw === "object" && feedRaw !== null && !Array.isArray(feedRaw)) {
    const f = asRec(feedRaw);
    feed = {
      id: str(f["id"]),
      title: str(f["title"]),
      siteUrl: strOrNull(f["siteUrl"]),
      iconUrl: strOrNull(f["iconUrl"]),
    };
  }
  return {
    item: normalizeItemDetail(raw["item"]),
    feed,
    extracted: bool(raw["extracted"]),
    extractError: strOrNull(raw["extractError"]),
  };
}

export async function markRead(
  kernel: KernelClient,
  ids: string[],
  read = true
): Promise<{ updated: number; read: boolean }> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "markRead", { ids, read }));
  return { updated: num(raw["updated"]), read: bool(raw["read"], read) };
}

export async function markAllRead(
  kernel: KernelClient,
  feedId: string
): Promise<{ updated: number }> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "markAllRead", { feedId }));
  return { updated: num(raw["updated"]) };
}

export async function toggleStar(
  kernel: KernelClient,
  id: string
): Promise<{ id: string; starred: boolean }> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "toggleStar", { id }));
  return { id: str(raw["id"], id), starred: bool(raw["starred"]) };
}

export async function toggleReadLater(
  kernel: KernelClient,
  id: string
): Promise<{ id: string; readLater: boolean }> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "toggleReadLater", { id }));
  return { id: str(raw["id"], id), readLater: bool(raw["readLater"]) };
}

export async function setLabels(
  kernel: KernelClient,
  id: string,
  labels: string[]
): Promise<{ id: string; labels: string[] }> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "setLabels", { id, labels }));
  return { id: str(raw["id"], id), labels: strList(raw["labels"]) };
}

// ── 摘要（Digest）──────────────────────────────────────────────────────────

export async function digest(
  kernel: KernelClient,
  options: { sinceHours?: number; limit?: number; ai?: boolean; instruction?: string } = {}
): Promise<DigestView> {
  const wireOptions = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("rss", "digest", { options: wireOptions }));
  const d = asRec(raw["digest"]);
  return {
    digest: {
      id: str(d["id"]),
      createdAt: str(d["createdAt"]),
      title: str(d["title"]),
      itemIds: strList(d["itemIds"]),
      feedIds: strList(d["feedIds"]),
      markdown: str(d["markdown"]),
      sessionId: strOrNull(d["sessionId"]),
      aiUsed: bool(d["aiUsed"]),
    },
    markdown: str(raw["markdown"]),
    aiUsed: bool(raw["aiUsed"]),
    aiError: strOrNull(raw["aiError"]),
  };
}

export async function digestList(
  kernel: KernelClient,
  options: { limit?: number } = {}
): Promise<DigestListResult> {
  const wireOptions = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("rss", "digestList", { options: wireOptions }));
  const digests = Array.isArray(raw["digests"])
    ? raw["digests"].map((item) => {
        const d = asRec(item);
        return {
          id: str(d["id"]),
          createdAt: str(d["createdAt"]),
          title: str(d["title"]),
          itemCount: num(d["itemCount"]),
          feedIds: strList(d["feedIds"]),
          aiUsed: bool(d["aiUsed"]),
          sessionId: strOrNull(d["sessionId"]),
          preview: str(d["preview"]),
        };
      })
    : [];
  return { digests, total: num(raw["total"], digests.length) };
}

export async function getDigest(kernel: KernelClient, id: string): Promise<DigestRecord> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "getDigest", { id }));
  const d = asRec(raw["digest"]);
  return {
    id: str(d["id"], id),
    createdAt: str(d["createdAt"]),
    title: str(d["title"]),
    itemIds: strList(d["itemIds"]),
    feedIds: strList(d["feedIds"]),
    markdown: str(d["markdown"]),
    sessionId: strOrNull(d["sessionId"]),
    aiUsed: bool(d["aiUsed"]),
  };
}

export async function deleteDigest(
  kernel: KernelClient,
  id: string
): Promise<{ deleted: boolean }> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "deleteDigest", { id }));
  return { deleted: bool(raw["deleted"]) };
}

// ── OPML ────────────────────────────────────────────────────────────────────

export async function importOpml(
  kernel: KernelClient,
  xml: string,
  options: { fetch?: boolean } = {}
): Promise<OpmlImportResult> {
  const wireOptions = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("rss", "importOpml", { xml, options: wireOptions }));
  return {
    parsed: num(raw["parsed"]),
    added: num(raw["added"]),
    skipped: num(raw["skipped"]),
    invalid: num(raw["invalid"]),
  };
}

export async function exportOpml(kernel: KernelClient): Promise<OpmlExportResult> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "exportOpml", {}));
  return { xml: str(raw["xml"]), count: num(raw["count"]) };
}

// ── 统计 ────────────────────────────────────────────────────────────────────

export async function stats(kernel: KernelClient): Promise<RssStats> {
  const raw = asRec(await kernel.rpc<unknown>("rss", "stats", {}));
  const labels = Array.isArray(raw["labels"])
    ? raw["labels"].map((item) => {
        const l = asRec(item);
        return { label: str(l["label"]), count: num(l["count"]) };
      })
    : [];
  const retention = asRec(raw["retention"]);
  return {
    feeds: num(raw["feeds"]),
    enabledFeeds: num(raw["enabledFeeds"]),
    items: num(raw["items"]),
    unread: num(raw["unread"]),
    starred: num(raw["starred"]),
    readLater: num(raw["readLater"]),
    digests: num(raw["digests"]),
    labels,
    lastRefreshAt: strOrNull(raw["lastRefreshAt"]),
    retention: {
      maxItemsPerFeed: num(retention["maxItemsPerFeed"], 500),
      maxAgeDays: num(retention["maxAgeDays"], 90),
    },
  };
}

// ── 跨 ns：存笔记（notes/create）· AI 摘要（notes/aiAction）· 翻译（translate/translate）· 知识库（knowledge/*）──

export async function createNoteFromItem(
  kernel: KernelClient,
  input: { title: string; contentMd: string; tags: string[] }
): Promise<string> {
  const wire = toWireValue(input);
  const raw = asRec(await kernel.rpc<unknown>("notes", "create", { input: wire }));
  return str(asRec(raw["note"])["id"]);
}

/** AI 摘要：复用 kernel-notes 的辅助模型槽链（apply:false → 不写回任何笔记）。 */
export async function summarizeWithAi(
  kernel: KernelClient,
  contentMd: string,
  instruction?: string
): Promise<string> {
  const request: JsonObject = { action: "summarize", contentMd, apply: false };
  if (instruction !== undefined && instruction.trim() !== "")
    request["instruction"] = instruction.trim();
  const raw = asRec(await kernel.rpc<unknown>("notes", "aiAction", { request }));
  return str(raw["text"]);
}

export async function translateText(
  kernel: KernelClient,
  text: string,
  targetLang: string
): Promise<string> {
  const request: JsonObject = { text, targetLang };
  const raw = asRec(await kernel.rpc<unknown>("translate", "translate", { request }));
  return str(raw["text"]);
}

export async function listKnowledgeBases(kernel: KernelClient): Promise<KnowledgeBaseRow[]> {
  const raw = await kernel.rpc<unknown>("knowledge", "listBases", {});
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const r = asRec(item);
    return { id: str(r["id"]), name: str(r["name"]) };
  });
}

export async function createKnowledgeBase(
  kernel: KernelClient,
  name: string
): Promise<KnowledgeBaseRow> {
  const raw = asRec(await kernel.rpc<unknown>("knowledge", "createBase", { input: { name } }));
  return { id: str(raw["id"]), name: str(raw["name"], name) };
}

export async function indexKnowledgeDocument(
  kernel: KernelClient,
  kbId: string,
  fileId: string,
  content: string
): Promise<{ docId: string; chunkCount: number }> {
  const options: JsonObject = { provider: "keyword" };
  const raw = asRec(
    await kernel.rpc<unknown>("knowledge", "indexDocument", { kbId, fileId, content, options })
  );
  return { docId: str(raw["docId"]), chunkCount: num(raw["chunkCount"]) };
}

export type { FeedItemSummary };
