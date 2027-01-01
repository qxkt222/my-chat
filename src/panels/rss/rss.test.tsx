// @vitest-environment jsdom
// panels/rss/rss.test.tsx — 阅读面板组件测试（W9-A）：三态 / 内核未就绪 / 条目列表与已读置灰 / 阅读视图与恶意 HTML 净化 /
// 收藏·稍后读·已读 / 标签 / AI 摘要与翻译 / 存笔记·知识库 / 添加·刷新·删除订阅 / OPML 往返 / 今日摘要 / 筛选与搜索 / 错误码 UI。
// mock 用 createMockKernel + createMockHost，按 kernel-rss / kernel-notes / kernel-knowledge / kernel-translate 真实 wire 形状回包。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import { KernelRpcError, type JsonObject, type JsonValue, type KernelClient } from "@/kernel/types";
import { deferred } from "@/test/helpers";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import RssPanel from "./index";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

function renderPanel(
  kernel: KernelClient,
  host: PanelHostApi
): { navigate: ReturnType<typeof vi.fn> } {
  const navigate = vi.fn();
  const props: PanelProps = {
    panelId: "rss",
    params: new URLSearchParams(""),
    navigate,
    host,
    kernel,
    i18n: passthroughI18n,
    events,
  };
  render(<RssPanel {...props} />);
  return { navigate };
}

// ── 内存 store（按 kernel-rss / notes / knowledge / translate 返回形状）──

interface FeedRow {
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
}

interface ItemRow {
  id: string;
  feedId: string;
  guid: string;
  url: string | null;
  title: string;
  author: string | null;
  publishedAt: string;
  fetchedAt: string;
  summaryText: string;
  contentHtml: string;
  contentText: string;
  summaryHtml: string;
  imageUrl: string | null;
  read: boolean;
  starred: boolean;
  readLater: boolean;
  labels: string[];
  readabilityAt: string | null;
}

interface DigestRow {
  id: string;
  createdAt: string;
  title: string;
  itemIds: string[];
  feedIds: string[];
  markdown: string;
  sessionId: string | null;
  aiUsed: boolean;
}

interface KbRow {
  id: string;
  name: string;
  docs: { fileId: string; content: string }[];
}

interface Store {
  feeds: FeedRow[];
  items: ItemRow[];
  digests: DigestRow[];
  kbs: KbRow[];
  notes: { id: string; title: string; contentMd: string; tags: string[] }[];
  aiMode: "ok" | "unavailable";
  translateError: { code: string; message: string } | null;
  kbUnavailable: boolean;
  seq: number;
}

const EVIL_HTML = [
  "<p>正文 <strong>重点</strong></p>",
  "<script>window.__rssXss = 1; alert('x')</script>",
  '<iframe src="https://evil.example/frame">frame fallback</iframe>',
  '<img src="x" onerror="alert(2)">',
  '<p><a href="javascript:alert(3)" onclick="alert(4)">坏链接</a> <a href="https://tech.example/ok">好链接</a></p>',
].join("");

function seedStore(overrides: Partial<Store> = {}): Store {
  const feeds: FeedRow[] = [
    {
      id: "f1",
      url: "https://tech.example/feed.xml",
      title: "科技周刊",
      siteUrl: "https://tech.example",
      iconUrl: null,
      description: "",
      fetchIntervalMin: 30,
      enabled: true,
      lastFetchedAt: "2026-01-03T09:00:00.000Z",
      lastAttemptAt: "2026-01-03T09:00:00.000Z",
      lastError: null,
      lastStatus: 200,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "f2",
      url: "https://design.example/atom.xml",
      title: "设计日报",
      siteUrl: null,
      iconUrl: null,
      description: "",
      fetchIntervalMin: 30,
      enabled: true,
      lastFetchedAt: null,
      lastAttemptAt: "2026-01-03T09:00:00.000Z",
      lastError: "timeout",
      lastStatus: null,
      createdAt: "2026-01-01T01:00:00.000Z",
      updatedAt: "2026-01-01T01:00:00.000Z",
    },
  ];
  const items: ItemRow[] = [
    {
      id: "i1",
      feedId: "f1",
      guid: "g1",
      url: "https://tech.example/q",
      title: "量子计算研究进展",
      author: "作者甲",
      publishedAt: "2026-01-03T08:00:00.000Z",
      fetchedAt: "2026-01-03T09:00:00.000Z",
      summaryText: "量子计算摘要文本",
      contentHtml: EVIL_HTML,
      contentText: "正文 重点 好链接",
      summaryHtml: "<p>摘要 <b>量子</b></p>",
      imageUrl: null,
      read: false,
      starred: false,
      readLater: false,
      labels: ["工作"],
      readabilityAt: "2026-01-03T09:00:00.000Z",
    },
    {
      id: "i2",
      feedId: "f1",
      guid: "g2",
      url: "https://tech.example/2",
      title: "第二篇 预算",
      author: null,
      publishedAt: "2026-01-02T08:00:00.000Z",
      fetchedAt: "2026-01-03T09:00:00.000Z",
      summaryText: "年度预算讨论：咖啡机采购",
      contentHtml: "",
      contentText: "",
      summaryHtml: "<p>年度预算 <em>咖啡机</em> 采购</p>",
      imageUrl: null,
      read: true,
      starred: true,
      readLater: false,
      labels: ["工作", "预算"],
      readabilityAt: null,
    },
    {
      id: "i3",
      feedId: "f2",
      guid: "g3",
      url: "https://design.example/3",
      title: "第三篇 旅行",
      author: null,
      publishedAt: "2026-01-01T08:00:00.000Z",
      fetchedAt: "2026-01-03T09:00:00.000Z",
      summaryText: "旅行见闻",
      contentHtml: "",
      contentText: "",
      summaryHtml: "<p>旅行见闻</p>",
      imageUrl: null,
      read: false,
      starred: false,
      readLater: true,
      labels: [],
      readabilityAt: null,
    },
    {
      id: "i4",
      feedId: "f2",
      guid: "g4",
      url: "javascript:alert(1)",
      title: "危险链接条目",
      author: null,
      publishedAt: "2025-12-31T08:00:00.000Z",
      fetchedAt: "2026-01-03T09:00:00.000Z",
      summaryText: "危险链接",
      contentHtml: "",
      contentText: "",
      summaryHtml: "<p>危险链接</p>",
      imageUrl: null,
      read: true,
      starred: false,
      readLater: false,
      labels: [],
      readabilityAt: null,
    },
  ];
  return {
    feeds,
    items,
    digests: [
      {
        id: "d1",
        createdAt: "2026-01-01T10:00:00.000Z",
        title: "RSS 日报 · 旧",
        itemIds: ["i3"],
        feedIds: ["f2"],
        markdown: "# 旧日报\n\n- 旧条目",
        sessionId: null,
        aiUsed: false,
      },
    ],
    kbs: [{ id: "kb-1", name: "默认库", docs: [] }],
    notes: [],
    aiMode: "ok",
    translateError: null,
    kbUnavailable: false,
    seq: 0,
    ...overrides,
  };
}

function asObj(value: JsonValue | undefined): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}
function asStr(value: JsonValue | undefined, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function asArr(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : [];
}
function json(value: unknown): JsonValue {
  return value as JsonValue;
}

function feedView(store: Store, feed: FeedRow): Record<string, JsonValue> {
  const mine = store.items.filter((i) => i.feedId === feed.id);
  return {
    ...feed,
    unreadCount: mine.filter((i) => !i.read).length,
    itemCount: mine.length,
  };
}

function itemSummary(store: Store, item: ItemRow): Record<string, JsonValue> {
  const feed = store.feeds.find((f) => f.id === item.feedId);
  return {
    id: item.id,
    feedId: item.feedId,
    feedTitle: feed?.title ?? null,
    guid: item.guid,
    url: item.url,
    title: item.title,
    author: item.author,
    publishedAt: item.publishedAt,
    fetchedAt: item.fetchedAt,
    summaryText: item.summaryText,
    imageUrl: item.imageUrl,
    read: item.read,
    starred: item.starred,
    readLater: item.readLater,
    labels: [...item.labels],
    hasContent: item.contentText !== "",
    readabilityAt: item.readabilityAt,
  };
}

function findItem(store: Store, id: string): ItemRow {
  const hit = store.items.find((i) => i.id === id);
  if (hit === undefined) throw new KernelRpcError("rss/not-found", `item ${id} not found`);
  return hit;
}

function installHandlers(mock: MockKernel, store: Store): void {
  mock.handle("rss", "listFeeds", () => ({
    feeds: json(store.feeds.map((f) => feedView(store, f))),
    total: store.feeds.length,
  }));

  mock.handle("rss", "stats", () => {
    const labelCounts = new Map<string, number>();
    let unread = 0;
    let starred = 0;
    let readLater = 0;
    for (const item of store.items) {
      if (!item.read) unread += 1;
      if (item.starred) starred += 1;
      if (item.readLater) readLater += 1;
      for (const label of item.labels) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
    }
    return {
      feeds: store.feeds.length,
      enabledFeeds: store.feeds.filter((f) => f.enabled).length,
      items: store.items.length,
      unread,
      starred,
      readLater,
      digests: store.digests.length,
      labels: json([...labelCounts.entries()].map(([label, count]) => ({ label, count }))),
      lastRefreshAt: "2026-01-03T09:00:00.000Z",
      retention: { maxItemsPerFeed: 500, maxAgeDays: 90 },
    };
  });

  mock.handle("rss", "listItems", (args) => {
    const options = asObj(args["options"]);
    const filter = asStr(options["filter"], "all");
    const feedId = typeof options["feedId"] === "string" ? options["feedId"] : null;
    const label = typeof options["label"] === "string" ? options["label"] : null;
    const query = asStr(options["query"]).toLowerCase();
    const limit = typeof options["limit"] === "number" ? options["limit"] : 50;
    const offset = typeof options["offset"] === "number" ? options["offset"] : 0;
    const sort = asStr(options["sort"], "newest");
    const scoped = store.items.filter((i) => feedId === null || i.feedId === feedId);
    const unread = scoped.filter((i) => !i.read).length;
    const filtered = scoped
      .filter((i) => (filter === "unread" ? !i.read : true))
      .filter((i) => (filter === "starred" ? i.starred : true))
      .filter((i) => (filter === "readLater" ? i.readLater : true))
      .filter((i) => (filter === "label" && label !== null ? i.labels.includes(label) : true))
      .filter((i) =>
        query === ""
          ? true
          : `${i.title}\n${i.summaryText}\n${i.author ?? ""}`.toLowerCase().includes(query)
      )
      .sort((a, b) => {
        const pa = Date.parse(a.publishedAt) || 0;
        const pb = Date.parse(b.publishedAt) || 0;
        return sort === "newest" ? pb - pa : pa - pb;
      });
    const page = filtered.slice(offset, offset + limit);
    return {
      items: json(page.map((i) => itemSummary(store, i))),
      total: filtered.length,
      unread,
      limit,
      offset,
      hasMore: offset + page.length < filtered.length,
      filter,
    };
  });

  mock.handle("rss", "getItem", (args) => {
    const item = findItem(store, asStr(args["id"]));
    const feed = store.feeds.find((f) => f.id === item.feedId);
    return {
      item: {
        ...itemSummary(store, item),
        contentHtml: item.contentHtml,
        contentText: item.contentText,
        summaryHtml: item.summaryHtml,
      },
      feed:
        feed === undefined
          ? null
          : { id: feed.id, title: feed.title, siteUrl: feed.siteUrl, iconUrl: feed.iconUrl },
      extracted: false,
    };
  });

  mock.handle("rss", "markRead", (args) => {
    const raw = args["ids"];
    const ids = Array.isArray(raw)
      ? raw.filter((x): x is string => typeof x === "string")
      : typeof raw === "string"
        ? [raw]
        : [];
    const read = args["read"] === undefined ? true : args["read"] === true;
    let updated = 0;
    for (const id of ids) {
      const item = store.items.find((i) => i.id === id);
      if (item === undefined || item.read === read) continue;
      item.read = read;
      updated += 1;
    }
    return { updated, read };
  });

  mock.handle("rss", "markAllRead", (args) => {
    const feedId = asStr(args["feedId"]);
    let updated = 0;
    for (const item of store.items) {
      if (item.read) continue;
      if (feedId !== "" && item.feedId !== feedId) continue;
      item.read = true;
      updated += 1;
    }
    return { updated };
  });

  mock.handle("rss", "toggleStar", (args) => {
    const item = findItem(store, asStr(args["id"]));
    item.starred = !item.starred;
    return { id: item.id, starred: item.starred };
  });

  mock.handle("rss", "toggleReadLater", (args) => {
    const item = findItem(store, asStr(args["id"]));
    item.readLater = !item.readLater;
    return { id: item.id, readLater: item.readLater };
  });

  mock.handle("rss", "setLabels", (args) => {
    const item = findItem(store, asStr(args["id"]));
    const labels: string[] = [];
    for (const raw of asArr(args["labels"])) {
      if (typeof raw !== "string") continue;
      const label = raw.trim().slice(0, 50);
      if (label !== "" && !labels.includes(label)) labels.push(label);
    }
    item.labels = labels;
    return { id: item.id, labels: [...labels] };
  });

  mock.handle("rss", "addFeed", (args) => {
    const input = asObj(args["input"]);
    const options = asObj(args["options"]);
    const url = asStr(input["url"]).trim();
    if (!/^https?:\/\//i.test(url))
      throw new KernelRpcError("rss/invalid-url", "url must be http(s)");
    const existing = store.feeds.find((f) => f.url === url);
    if (existing !== undefined) {
      return {
        feed: json(feedView(store, existing)),
        created: false,
        fetched: null,
        existed: true,
      };
    }
    store.seq += 1;
    let title = asStr(input["title"]);
    if (title === "") {
      try {
        title = new URL(url).hostname;
      } catch {
        title = url;
      }
    }
    const feed: FeedRow = {
      id: `f-new-${store.seq}`,
      url,
      title,
      siteUrl: null,
      iconUrl: null,
      description: "",
      fetchIntervalMin: 30,
      enabled: true,
      lastFetchedAt: null,
      lastAttemptAt: null,
      lastError: null,
      lastStatus: null,
      createdAt: "2026-01-04T00:00:00.000Z",
      updatedAt: "2026-01-04T00:00:00.000Z",
    };
    store.feeds.push(feed);
    let fetched: Record<string, JsonValue> | null = null;
    if (options["fetch"] !== false) {
      store.items.push({
        id: `i-new-${store.seq}`,
        feedId: feed.id,
        guid: `g-new-${store.seq}`,
        url: `${url}/post`,
        title: "新抓取的文章",
        author: null,
        publishedAt: "2026-01-04T00:00:00.000Z",
        fetchedAt: "2026-01-04T00:00:00.000Z",
        summaryText: "新摘要",
        contentHtml: "",
        contentText: "",
        summaryHtml: "<p>新摘要</p>",
        imageUrl: null,
        read: false,
        starred: false,
        readLater: false,
        labels: [],
        readabilityAt: null,
      });
      fetched = { feedId: feed.id, ok: true, added: 1, total: 1, notModified: false, error: null };
    }
    return {
      feed: json(feedView(store, feed)),
      created: true,
      fetched: json(fetched),
      existed: false,
    };
  });

  mock.handle("rss", "removeFeed", (args) => {
    const id = asStr(args["id"]);
    const before = store.items.length;
    store.feeds = store.feeds.filter((f) => f.id !== id);
    store.items = store.items.filter((i) => i.feedId !== id);
    return { deleted: true, removedItems: before - store.items.length };
  });

  mock.handle("rss", "refresh", (args) => {
    const raw = args["feedIds"];
    const ids = Array.isArray(raw)
      ? new Set(raw.filter((x): x is string => typeof x === "string"))
      : null;
    const targets = store.feeds.filter((f) => (ids === null ? true : ids.has(f.id)));
    const results = targets.map((f) => ({
      feedId: f.id,
      ok: true,
      added: 0,
      total: store.items.filter((i) => i.feedId === f.id).length,
      notModified: true,
      error: null,
    }));
    return {
      fetchedAt: "2026-01-04T00:00:00.000Z",
      refreshed: results.length,
      added: 0,
      okCount: results.length,
      failCount: 0,
      results: json(results),
    };
  });

  mock.handle("rss", "digest", (args) => {
    const options = asObj(args["options"]);
    const unreadItems = store.items.filter((i) => !i.read);
    store.seq += 1;
    const id = `d-new-${store.seq}`;
    const aiOk = store.aiMode === "ok" && options["ai"] !== false;
    const markdown = aiOk
      ? "# AI 日报\n\n- 要点一\n\n## 条目列表\n\n- 条目"
      : `# 今日摘要\n\n- 确定性条目 ${unreadItems.length} 条`;
    const digest: DigestRow = {
      id,
      createdAt: "2026-01-04T00:00:00.000Z",
      title: "RSS 日报 · 2026-01-04",
      itemIds: unreadItems.map((i) => i.id),
      feedIds: [...new Set(unreadItems.map((i) => i.feedId))],
      markdown,
      sessionId: null,
      aiUsed: aiOk,
    };
    store.digests.unshift(digest);
    return {
      digest: json(digest),
      markdown,
      aiUsed: aiOk,
      ...(aiOk ? {} : { aiError: "no auxiliary model configured" }),
    };
  });

  mock.handle("rss", "digestList", (args) => {
    const options = asObj(args["options"]);
    const limit = typeof options["limit"] === "number" ? options["limit"] : 20;
    const list = store.digests.slice(0, limit).map((d) => ({
      id: d.id,
      createdAt: d.createdAt,
      title: d.title,
      itemCount: d.itemIds.length,
      feedIds: d.feedIds,
      aiUsed: d.aiUsed,
      sessionId: d.sessionId,
      preview: d.markdown.replace(/\s+/g, " ").slice(0, 200),
    }));
    return { digests: json(list), total: store.digests.length };
  });

  mock.handle("rss", "getDigest", (args) => {
    const digest = store.digests.find((d) => d.id === asStr(args["id"]));
    if (digest === undefined) throw new KernelRpcError("rss/not-found", "digest not found");
    return { digest: json(digest) };
  });

  mock.handle("rss", "deleteDigest", (args) => {
    const id = asStr(args["id"]);
    const before = store.digests.length;
    store.digests = store.digests.filter((d) => d.id !== id);
    return { deleted: store.digests.length < before };
  });

  mock.handle("rss", "importOpml", (args) => {
    const xml = asStr(args["xml"]);
    const outlines = [...xml.matchAll(/<outline\b[^>]*>/g)];
    let added = 0;
    let skipped = 0;
    for (const m of outlines) {
      const url = /xmlUrl="([^"]+)"/.exec(m[0])?.[1] ?? "";
      const title = /text="([^"]*)"/.exec(m[0])?.[1] ?? url;
      if (url === "") continue;
      if (store.feeds.some((f) => f.url === url)) {
        skipped += 1;
        continue;
      }
      store.seq += 1;
      store.feeds.push({
        id: `f-opml-${store.seq}`,
        url,
        title,
        siteUrl: null,
        iconUrl: null,
        description: "",
        fetchIntervalMin: 30,
        enabled: true,
        lastFetchedAt: null,
        lastAttemptAt: null,
        lastError: null,
        lastStatus: null,
        createdAt: "2026-01-04T00:00:00.000Z",
        updatedAt: "2026-01-04T00:00:00.000Z",
      });
      added += 1;
    }
    return { parsed: outlines.length, added, skipped, invalid: 0, feeds: [] };
  });

  mock.handle("rss", "exportOpml", () => {
    const xml = `<opml version="2.0"><body>${store.feeds
      .map((f) => `<outline text="${f.title}" xmlUrl="${f.url}"/>`)
      .join("")}</body></opml>`;
    return { xml, count: store.feeds.length };
  });

  // ── 跨 ns ──
  mock.handle("notes", "create", (args) => {
    const input = asObj(args["input"]);
    store.seq += 1;
    const id = `note-${store.seq}`;
    store.notes.push({
      id,
      title: asStr(input["title"]),
      contentMd: asStr(input["contentMd"]),
      tags: asArr(input["tags"]).map((t) => asStr(t)),
    });
    return { note: { id, title: asStr(input["title"]) } };
  });

  mock.handle("notes", "aiAction", (args) => {
    const request = asObj(args["request"]);
    if (store.aiMode === "unavailable") {
      throw new KernelRpcError("notes/llm-unavailable", "未配置可用的辅助模型");
    }
    void request;
    return { action: "summarize", text: "## 摘要\n\n- 要点一", applied: false, route: null };
  });

  mock.handle("translate", "translate", (args) => {
    const request = asObj(args["request"]);
    if (store.translateError !== null)
      throw new KernelRpcError(store.translateError.code, store.translateError.message);
    return {
      engine: "auxiliary",
      targetLang: asStr(request["targetLang"]),
      text: `译文(${asStr(request["targetLang"])})：${asStr(request["text"])}`,
      chunks: 1,
      elapsedMs: 1,
    };
  });

  mock.handle("knowledge", "listBases", () => {
    if (store.kbUnavailable)
      throw new KernelRpcError("knowledge/internal", "knowledge service down");
    return json(store.kbs.map(({ id, name }) => ({ id, name })));
  });

  mock.handle("knowledge", "createBase", (args) => {
    if (store.kbUnavailable)
      throw new KernelRpcError("knowledge/internal", "knowledge service down");
    const name = asStr(asObj(args["input"])["name"]);
    store.seq += 1;
    const kb: KbRow = { id: `kb-new-${store.seq}`, name, docs: [] };
    store.kbs.push(kb);
    return { id: kb.id, name: kb.name };
  });

  mock.handle("knowledge", "indexDocument", (args) => {
    if (store.kbUnavailable)
      throw new KernelRpcError("knowledge/internal", "knowledge service down");
    const kbId = asStr(args["kbId"]);
    const fileId = asStr(args["fileId"]);
    const content = asStr(args["content"]);
    const kb = store.kbs.find((b) => b.id === kbId);
    if (kb === undefined) throw new KernelRpcError("knowledge/base-not-found", "no base");
    kb.docs.push({ fileId, content });
    return { kbId, fileId, docId: `${kbId}__${fileId}`, chunkCount: 2 };
  });
}

interface Harness {
  mock: MockKernel;
  host: MockHost;
  store: Store;
  navigate: ReturnType<typeof vi.fn>;
}

function setup(options?: {
  store?: Partial<Store>;
  host?: Parameters<typeof createMockHost>[0];
  kernelInfo?: { state: "starting" | "ready" };
}): Harness {
  const store = seedStore(options?.store);
  const mock = createMockKernel({
    info: options?.kernelInfo?.state === "starting" ? { state: "starting" } : {},
  });
  installHandlers(mock, store);
  const host = createMockHost(options?.host);
  const { navigate } = renderPanel(mock.client, host.host);
  return { mock, host, store, navigate };
}

afterEach(() => {
  cleanup();
});

describe("rss panel · 三态与内核占位", () => {
  it("加载态 → 就绪：三栏渲染；listItems 以 {options:{filter,limit,offset,sort}} 调用；源未读数与 lastError 可见", async () => {
    const store = seedStore();
    const mock = createMockKernel();
    installHandlers(mock, store);
    const host = createMockHost();
    const gate = deferred<void>();
    const original = mock;
    let firstListArgs: JsonObject | null = null;
    original.unhandle("rss", "listItems");
    original.handle("rss", "listItems", async (args) => {
      firstListArgs = args;
      await gate.promise;
      return {
        items: json(
          store.items
            .slice()
            .sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : -1))
            .map((i) => itemSummary(store, i))
        ),
        total: store.items.length,
        unread: 2,
        limit: 100,
        offset: 0,
        hasMore: false,
        filter: "all",
      };
    });
    renderPanel(mock.client, host.host);
    expect(screen.getByTestId("rss-items-loading")).toBeTruthy();
    gate.resolve();
    await screen.findByTestId("rss-items-list");
    expect(firstListArgs).toEqual({
      options: { filter: "all", limit: 100, offset: 0, sort: "newest" },
    });
    expect(screen.getByTestId("rss-item-row-i1")).toBeTruthy();
    expect(screen.getByTestId("rss-item-row-i1").getAttribute("data-read")).toBe("false");
    expect(screen.getByTestId("rss-item-row-i2").getAttribute("data-read")).toBe("true");
    expect(screen.getByTestId("rss-item-unread-i1")).toBeTruthy();
    expect(screen.queryByTestId("rss-item-unread-i2")).toBeNull();
    // 订阅源：未读数徽标 + lastError
    expect(screen.getByTestId("rss-feed-f1").textContent).toContain("科技周刊");
    expect(screen.getByTestId("rss-feed-unread-f1").textContent).toBe("1");
    expect(screen.getByTestId("rss-feed-lasterror-f2").textContent).toContain("timeout");
    // 智能筛选计数与标签
    expect(screen.getByTestId("rss-filter-count-unread").textContent).toBe("2");
    expect(screen.getByTestId("rss-filter-count-starred").textContent).toBe("1");
    expect(screen.getByTestId("rss-filter-count-readLater").textContent).toBe("1");
    expect(screen.getByTestId("rss-label-工作").textContent).toContain("2");
    // 摘要列表
    expect(screen.getByTestId("rss-digest-item-d1").textContent).toContain("RSS 日报 · 旧");
    // 尚未选中条目
    expect(screen.getByTestId("rss-reading-empty")).toBeTruthy();
  });

  it("内核未就绪：显示占位；转 ready 后自动加载", async () => {
    const { mock } = setup({ kernelInfo: { state: "starting" } });
    const ph = screen.getByTestId("rss-kernel-not-ready");
    expect(ph.getAttribute("data-state")).toBe("connecting");
    expect(screen.queryByTestId("rss-sidebar")).toBeNull();
    mock.setState("ready");
    await screen.findByTestId("rss-items-list");
    expect(screen.getByTestId("rss-feed-f1")).toBeTruthy();
  });

  it("错误态：listItems 失败显示错误码与重试；重试成功后恢复", async () => {
    const store = seedStore();
    const mock = createMockKernel();
    installHandlers(mock, store);
    mock.failNext("rss", "listItems", "rss/internal", "storage exploded");
    const host = createMockHost();
    renderPanel(mock.client, host.host);
    const err = await screen.findByTestId("rss-items-error");
    expect(err.getAttribute("data-error-code")).toBe("rss/internal");
    expect(screen.getByTestId("rss-items-error-code").textContent).toContain("rss/internal");
    fireEvent.click(screen.getByTestId("rss-items-error-retry"));
    await screen.findByTestId("rss-items-list");
    expect(screen.getByTestId("rss-item-row-i1")).toBeTruthy();
  });

  it("空态：没有任何条目时显示空态 CTA 文案", async () => {
    setup({ store: { items: [], feeds: [], digests: [] } });
    await screen.findByTestId("rss-items-empty");
    expect(screen.getByTestId("rss-feeds-empty")).toBeTruthy();
    expect(screen.getByTestId("rss-digests-empty")).toBeTruthy();
  });
});

describe("rss panel · 阅读视图 / 已读 / 收藏 / 标签", () => {
  it("点击条目：rss/markRead {ids,read:true}，已读置灰，阅读视图渲染标题/来源/作者/时间", async () => {
    const { mock } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i1"));
    await screen.findByTestId("rss-article");
    expect(screen.getByTestId("rss-article-title").textContent).toBe("量子计算研究进展");
    expect(screen.getByTestId("rss-article-feed").textContent).toBe("科技周刊");
    expect(screen.getByTestId("rss-article-author").textContent).toBe("作者甲");
    expect(screen.getByTestId("rss-article-time").textContent).toMatch(
      /^2026-01-0[34] \d{2}:\d{2}$/
    );
    const markCall = mock.calls.find((c) => c.ns === "rss" && c.method === "markRead");
    expect(markCall?.args).toEqual({ ids: ["i1"], read: true });
    await waitFor(() => {
      expect(screen.getByTestId("rss-item-row-i1").getAttribute("data-read")).toBe("true");
    });
    expect(screen.queryByTestId("rss-item-unread-i1")).toBeNull();
  });

  it("正文 HTML 安全渲染：script/iframe/事件属性/javascript: 被剥除；安全外链经 host.opener 打开", async () => {
    const { host } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i1"));
    const body = await screen.findByTestId("rss-article-html");
    expect(body.getAttribute("data-mode")).toBe("html");
    expect(body.querySelector("script")).toBeNull();
    expect(body.querySelector("iframe")).toBeNull();
    expect(body.querySelector("[onerror]")).toBeNull();
    expect(body.querySelector("[onclick]")).toBeNull();
    expect(body.innerHTML).not.toContain("javascript:");
    expect(body.innerHTML).not.toContain("alert(");
    expect(body.innerHTML).not.toContain("frame fallback");
    expect(body.textContent).toContain("正文");
    expect(body.querySelector("strong")?.textContent).toBe("重点");
    // 危险链接降级为文本
    expect(screen.getByText("坏链接").tagName).toBe("SPAN");
    // 安全链接点击 → host.opener.openUrl
    fireEvent.click(screen.getByText("好链接"));
    await waitFor(() => {
      expect(host.openedUrls).toEqual(["https://tech.example/ok"]);
    });
    // 原文按钮
    fireEvent.click(screen.getByTestId("rss-action-open"));
    await waitFor(() => {
      expect(host.openedUrls).toContain("https://tech.example/q");
    });
  });

  it("只有摘要的条目：summaryHtml 经净化渲染；已读条目点击不重复 markRead", async () => {
    const { mock } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i2"));
    await screen.findByTestId("rss-article");
    const body = screen.getByTestId("rss-article-html");
    expect(body.querySelector("em")?.textContent).toBe("咖啡机");
    expect(body.textContent).toContain("年度预算");
    expect(mock.calls.some((c) => c.ns === "rss" && c.method === "markRead")).toBe(false);
  });

  it("收藏 / 稍后读 / 已读切换：toggleStar、toggleReadLater、markRead(read:false)", async () => {
    const { mock, store } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i2"));
    await screen.findByTestId("rss-article");
    // i2 初始 starred=true → 取消收藏
    expect(screen.getByTestId("rss-action-star").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("rss-action-star"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-action-star").getAttribute("aria-pressed")).toBe("false");
    });
    expect(store.items.find((i) => i.id === "i2")?.starred).toBe(false);
    expect(mock.calls.find((c) => c.ns === "rss" && c.method === "toggleStar")?.args).toEqual({
      id: "i2",
    });
    // 稍后读 false → true
    fireEvent.click(screen.getByTestId("rss-action-readlater"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-action-readlater").getAttribute("aria-pressed")).toBe("true");
    });
    expect(mock.calls.find((c) => c.ns === "rss" && c.method === "toggleReadLater")?.args).toEqual({
      id: "i2",
    });
    // 已读 → 未读
    expect(screen.getByTestId("rss-action-toggle-read").textContent).toBe("标为未读");
    fireEvent.click(screen.getByTestId("rss-action-toggle-read"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-action-toggle-read").textContent).toBe("标为已读");
    });
    const mark = mock.calls.find((c) => c.ns === "rss" && c.method === "markRead");
    expect(mark?.args).toEqual({ ids: ["i2"], read: false });
    expect(store.items.find((i) => i.id === "i2")?.read).toBe(false);
  });

  it("标签：添加 / 移除走 rss/setLabels {id,labels}，阅读视图与列表同步更新", async () => {
    const { mock, store } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i1"));
    await screen.findByTestId("rss-article");
    fireEvent.change(screen.getByTestId("rss-label-input"), { target: { value: " 重要 " } });
    fireEvent.click(screen.getByTestId("rss-label-add"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-label-remove-重要")).toBeTruthy();
    });
    const set1 = mock.calls.filter((c) => c.ns === "rss" && c.method === "setLabels")[0];
    expect(set1?.args).toEqual({ id: "i1", labels: ["工作", "重要"] });
    expect(store.items.find((i) => i.id === "i1")?.labels).toEqual(["工作", "重要"]);
    fireEvent.click(screen.getByTestId("rss-label-remove-工作"));
    await waitFor(() => {
      expect(screen.queryByTestId("rss-label-remove-工作")).toBeNull();
    });
    const set2 = mock.calls.filter((c) => c.ns === "rss" && c.method === "setLabels")[1];
    expect(set2?.args).toEqual({ id: "i1", labels: ["重要"] });
  });

  it("打开原文：危险 URL 条目禁用按钮", async () => {
    const { host } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i4"));
    await screen.findByTestId("rss-article");
    expect((screen.getByTestId("rss-action-open") as HTMLButtonElement).disabled).toBe(true);
    expect(host.openedUrls).toEqual([]);
  });
});

describe("rss panel · AI 摘要 / 翻译 / 存笔记·知识库", () => {
  it("AI 摘要：notes/aiAction {request:{action:'summarize',contentMd,apply:false}} → 展示结果", async () => {
    const { mock } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i1"));
    await screen.findByTestId("rss-article");
    fireEvent.click(screen.getByTestId("rss-action-summarize"));
    await screen.findByTestId("rss-ai-summary");
    expect(screen.getByTestId("rss-ai-summary").textContent).toContain("要点一");
    const call = mock.calls.find((c) => c.ns === "notes" && c.method === "aiAction");
    expect(Object.keys(call?.args ?? {})).toEqual(["request"]);
    const req = asObj(call?.args["request"]);
    expect(req["action"]).toBe("summarize");
    expect(req["apply"]).toBe(false);
    expect(String(req["contentMd"])).toContain("标题：量子计算研究进展");
    expect(String(req["contentMd"])).toContain("来源：科技周刊");
  });

  it("翻译：translate/translate {request:{text,targetLang}} → 展示译文", async () => {
    const { mock } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i1"));
    await screen.findByTestId("rss-article");
    fireEvent.change(screen.getByTestId("rss-translate-lang"), { target: { value: "en" } });
    fireEvent.click(screen.getByTestId("rss-action-translate"));
    await screen.findByTestId("rss-ai-translation");
    expect(screen.getByTestId("rss-ai-translation").textContent).toContain(
      "译文(en)：正文 重点 好链接"
    );
    const call = mock.calls.find((c) => c.ns === "translate" && c.method === "translate");
    expect(call?.args).toEqual({ request: { text: "正文 重点 好链接", targetLang: "en" } });
  });

  it("AI 错误：notes/llm-unavailable → 错误码 UI + 「去模型与服务商」CTA", async () => {
    const { navigate } = setup({ store: { aiMode: "unavailable" } });
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i1"));
    await screen.findByTestId("rss-article");
    fireEvent.click(screen.getByTestId("rss-action-summarize"));
    const err = await screen.findByTestId("rss-ai-error");
    expect(err.getAttribute("data-error-kind")).toBe("llmUnavailable");
    expect(err.getAttribute("data-error-code")).toBe("notes/llm-unavailable");
    expect(screen.getByTestId("rss-ai-error-code").textContent).toContain("notes/llm-unavailable");
    fireEvent.click(screen.getByTestId("rss-ai-error-go-models"));
    expect(navigate).toHaveBeenCalledWith("#/models");
  });

  it("存笔记：notes/create {input:{title,contentMd,tags}}；存知识库：knowledge/indexDocument {kbId,fileId,content,options}", async () => {
    const { mock, store } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i1"));
    await screen.findByTestId("rss-article");
    fireEvent.click(screen.getByTestId("rss-action-save-note"));
    await waitFor(() => {
      expect(store.notes).toHaveLength(1);
    });
    const noteCall = mock.calls.find((c) => c.ns === "notes" && c.method === "create");
    expect(Object.keys(noteCall?.args ?? {})).toEqual(["input"]);
    const noteInput = asObj(noteCall?.args["input"]);
    expect(noteInput["title"]).toBe("量子计算研究进展");
    expect(String(noteInput["contentMd"])).toContain("# 量子计算研究进展");
    expect(String(noteInput["contentMd"])).toContain("正文 重点 好链接");
    expect(noteInput["tags"]).toEqual(["rss", "科技周刊"]);
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain("已保存为笔记");
    });
    // 知识库：选中条目后已懒加载 listBases
    const kbSelect = await screen.findByTestId("rss-kb-select");
    expect(screen.getByTestId("rss-kb-select").textContent).toContain("默认库");
    void kbSelect;
    fireEvent.click(screen.getByTestId("rss-action-save-kb"));
    await waitFor(() => {
      expect(store.kbs[0]?.docs).toHaveLength(1);
    });
    const idxCall = mock.calls.find((c) => c.ns === "knowledge" && c.method === "indexDocument");
    const args = asObj(idxCall?.args);
    expect(Object.keys(args).sort()).toEqual(["content", "fileId", "kbId", "options"]);
    expect(args["kbId"]).toBe("kb-1");
    expect(args["fileId"]).toBe("i1.md");
    expect(String(args["content"])).toContain("# 量子计算研究进展");
    expect(args["options"]).toEqual({ provider: "keyword" });
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain("已存入知识库「默认库」");
    });
    expect(mock.calls.some((c) => c.ns === "knowledge" && c.method === "listBases")).toBe(true);
  });

  it("存知识库（尚无知识库）：先 knowledge/createBase {input} 再 indexDocument", async () => {
    const { mock, store } = setup({ store: { kbs: [] } });
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i2"));
    await screen.findByTestId("rss-article");
    await screen.findByTestId("rss-kb-empty");
    fireEvent.click(screen.getByTestId("rss-action-save-kb"));
    await waitFor(() => {
      expect(store.kbs).toHaveLength(1);
      expect(store.kbs[0]?.docs).toHaveLength(1);
    });
    const create = mock.calls.find((c) => c.ns === "knowledge" && c.method === "createBase");
    expect(create?.args).toEqual({ input: { name: "RSS 收藏" } });
    const idx = mock.calls.find((c) => c.ns === "knowledge" && c.method === "indexDocument");
    expect(asObj(idx?.args)["kbId"]).toBe(store.kbs[0]?.id);
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain("已存入知识库「RSS 收藏」");
    });
  });

  it("知识库不可用：错误码 UI + 「去知识库」CTA，存知识库按钮禁用", async () => {
    const { navigate } = setup({ store: { kbUnavailable: true } });
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-item-row-i2"));
    await screen.findByTestId("rss-article");
    const err = await screen.findByTestId("rss-kb-error");
    expect(err.getAttribute("data-error-kind")).toBe("kbUnavailable");
    expect(err.getAttribute("data-error-code")).toBe("knowledge/internal");
    expect((screen.getByTestId("rss-action-save-kb") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("rss-kb-error-go-kb"));
    expect(navigate).toHaveBeenCalledWith("#/knowledge");
  });
});

describe("rss panel · 订阅源 / 刷新 / OPML / 摘要", () => {
  it("添加订阅：非法 URL 报 rss/invalid-url；合法 URL 走 addFeed {input,options} 并刷新源列表", async () => {
    const { mock, store } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.change(screen.getByTestId("rss-add-feed-input"), {
      target: { value: "javascript:alert(1)" },
    });
    fireEvent.click(screen.getByTestId("rss-add-feed"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain("rss/invalid-url");
    });
    expect(screen.getByTestId("rss-notice").getAttribute("data-kind")).toBe("error");
    const badCall = mock.calls.find((c) => c.ns === "rss" && c.method === "addFeed");
    expect(badCall?.args).toEqual({
      input: { url: "javascript:alert(1)" },
      options: { fetch: true },
    });
    expect(store.feeds).toHaveLength(2);
    // 合法 URL
    fireEvent.change(screen.getByTestId("rss-add-feed-input"), {
      target: { value: "https://new.example/rss" },
    });
    fireEvent.click(screen.getByTestId("rss-add-feed"));
    await waitFor(() => {
      expect(store.feeds).toHaveLength(3);
    });
    expect(store.feeds[2]?.title).toBe("new.example");
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain(
        "已添加订阅「new.example」，新抓取 1 条"
      );
    });
    await waitFor(() => {
      expect(screen.getAllByTestId(/^rss-feed-f-new-/).length).toBe(1);
    });
    expect((screen.getByTestId("rss-add-feed-input") as HTMLInputElement).value).toBe("");
  });

  it("刷新全部 / 单源刷新 / 全部已读 / 删除订阅（二次确认）", async () => {
    const { mock, store } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-refresh-all"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain(
        "刷新完成：成功 2，失败 0，新增 0 条"
      );
    });
    expect(mock.calls.find((c) => c.ns === "rss" && c.method === "refresh")?.args).toEqual({
      feedIds: null,
      options: {},
    });
    fireEvent.click(screen.getByTestId("rss-feed-refresh-f1"));
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.ns === "rss" && c.method === "refresh")).toHaveLength(2);
    });
    expect(mock.calls.filter((c) => c.ns === "rss" && c.method === "refresh")[1]?.args).toEqual({
      feedIds: ["f1"],
      options: {},
    });
    // 全部已读
    fireEvent.click(screen.getByTestId("rss-mark-all-read"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain("已把 2 条标为已读");
    });
    expect(mock.calls.find((c) => c.ns === "rss" && c.method === "markAllRead")?.args).toEqual({
      feedId: "",
    });
    expect(store.items.every((i) => i.read)).toBe(true);
    await waitFor(() => {
      expect(screen.queryByTestId("rss-feed-unread-f1")).toBeNull();
    });
    // 删除订阅（二次确认）
    fireEvent.click(screen.getByTestId("rss-feed-remove-f2"));
    expect(screen.getByTestId("rss-feed-remove-box-f2")).toBeTruthy();
    fireEvent.click(screen.getByTestId("rss-feed-remove-confirm-f2"));
    await waitFor(() => {
      expect(store.feeds.map((f) => f.id)).toEqual(["f1"]);
    });
    expect(mock.calls.find((c) => c.ns === "rss" && c.method === "removeFeed")?.args).toEqual({
      id: "f2",
      options: { keepItems: false },
    });
    await waitFor(() => {
      expect(screen.queryByTestId("rss-feed-f2")).toBeNull();
    });
    expect(screen.getByTestId("rss-notice").textContent).toContain("已删除订阅「设计日报」");
  });

  it("OPML 导入（openFile + fs.readText → importOpml {xml,options}）与导出（exportOpml → 写文件 + 剪贴板）", async () => {
    const opml =
      '<opml version="2.0"><body><outline text="新源" xmlUrl="https://a.example/feed"/><outline text="科技周刊" xmlUrl="https://tech.example/feed.xml"/></body></opml>';
    const { mock, host, store } = setup({
      host: { openFileResult: "D:/subs.opml", files: { "D:/subs.opml": opml } },
    });
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-opml-import"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain(
        "OPML 导入完成：解析 2，新增 1，跳过 1，无效 0"
      );
    });
    const imp = mock.calls.find((c) => c.ns === "rss" && c.method === "importOpml");
    expect(Object.keys(imp?.args ?? {}).sort()).toEqual(["options", "xml"]);
    expect(imp?.args["xml"]).toBe(opml);
    expect(imp?.args["options"]).toEqual({ fetch: false });
    expect(store.feeds.some((f) => f.url === "https://a.example/feed")).toBe(true);
    // 导出
    fireEvent.click(screen.getByTestId("rss-opml-export"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain("已导出 3 个订阅到");
    });
    const exp = mock.calls.find((c) => c.ns === "rss" && c.method === "exportOpml");
    expect(exp?.args).toEqual({});
    const written = [...host.files.keys()].filter((k) => k.includes("/exports/rss/subscriptions-"));
    expect(written).toHaveLength(1);
    expect(String(host.getFile(written[0] ?? ""))).toContain("<opml");
    expect(host.clipboard.text).toContain('xmlUrl="https://tech.example/feed.xml"');
  });

  it("OPML 导入取消：不发 importOpml，仅提示未选择", async () => {
    const { mock } = setup({ host: { openFileResult: "" } });
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-opml-import"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain("未选择 OPML 文件");
    });
    expect(mock.calls.some((c) => c.method === "importOpml")).toBe(false);
  });

  it("今日摘要：生成（AI）→ 展示 Markdown、列表新增；打开旧摘要；删除摘要", async () => {
    const { mock, store } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-digest-generate"));
    await screen.findByTestId("rss-digest-markdown");
    expect(screen.getByTestId("rss-digest-title").textContent).toBe("RSS 日报 · 2026-01-04");
    expect(screen.getByTestId("rss-digest-mode").textContent).toBe("由辅助模型生成");
    expect(screen.getByTestId("rss-digest-markdown").textContent).toContain("要点一");
    const call = mock.calls.find((c) => c.ns === "rss" && c.method === "digest");
    expect(call?.args).toEqual({ options: { ai: true, sinceHours: 24, limit: 30 } });
    await waitFor(() => {
      expect(screen.getByTestId("rss-notice").textContent).toContain("今日摘要已由辅助模型生成");
    });
    const newId = store.digests[0]?.id ?? "";
    expect(await screen.findByTestId(`rss-digest-item-${newId}`)).toBeTruthy();
    // 打开旧摘要
    fireEvent.click(screen.getByTestId("rss-digest-item-d1"));
    await waitFor(() => {
      expect(screen.getByTestId("rss-digest-markdown").textContent).toContain("旧日报");
    });
    expect(mock.calls.find((c) => c.ns === "rss" && c.method === "getDigest")?.args).toEqual({
      id: "d1",
    });
    // 删除旧摘要
    fireEvent.click(screen.getByTestId("rss-digest-delete-d1"));
    await waitFor(() => {
      expect(screen.queryByTestId("rss-digest-item-d1")).toBeNull();
    });
    expect(mock.calls.find((c) => c.ns === "rss" && c.method === "deleteDigest")?.args).toEqual({
      id: "d1",
    });
    expect(screen.getByTestId("rss-notice").textContent).toContain("已删除摘要");
  });

  it("今日摘要：AI 不可用时回退确定性汇总并提示原因；关闭 AI 开关后 ai:false", async () => {
    const { mock } = setup({ store: { aiMode: "unavailable" } });
    await screen.findByTestId("rss-items-list");
    fireEvent.click(screen.getByTestId("rss-digest-generate"));
    await screen.findByTestId("rss-digest-view");
    expect(screen.getByTestId("rss-digest-mode").textContent).toBe("确定性汇总（未使用模型）");
    expect(screen.getByTestId("rss-digest-ai-error").textContent).toContain(
      "no auxiliary model configured"
    );
    expect(screen.getByTestId("rss-notice").textContent).toContain("已回退为确定性汇总");
    // 关闭 AI 开关
    fireEvent.click(screen.getByTestId("rss-digest-ai"));
    fireEvent.click(screen.getByTestId("rss-digest-generate"));
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.ns === "rss" && c.method === "digest")).toHaveLength(2);
    });
    const second = mock.calls.filter((c) => c.ns === "rss" && c.method === "digest")[1];
    expect(asObj(second?.args["options"])["ai"]).toBe(false);
  });
});

describe("rss panel · 筛选与搜索", () => {
  it("智能筛选 / 标签 / 订阅源按 rss/listItems options 重新查询，列表随之变化", async () => {
    const { mock } = setup({});
    await screen.findByTestId("rss-items-list");
    const listCalls = (): MockKernel["calls"] =>
      mock.calls.filter((c) => c.ns === "rss" && c.method === "listItems");

    fireEvent.click(screen.getByTestId("rss-filter-unread"));
    await waitFor(() => {
      expect(asObj(listCalls().pop()?.args["options"])["filter"]).toBe("unread");
    });
    await waitFor(() => {
      expect(screen.queryByTestId("rss-item-row-i2")).toBeNull();
      expect(screen.getByTestId("rss-item-row-i1")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("rss-filter-starred"));
    await waitFor(() => {
      expect(asObj(listCalls().pop()?.args["options"])["filter"]).toBe("starred");
    });
    await waitFor(() => {
      expect(screen.getByTestId("rss-item-row-i2")).toBeTruthy();
      expect(screen.queryByTestId("rss-item-row-i1")).toBeNull();
    });

    fireEvent.click(screen.getByTestId("rss-filter-readLater"));
    await waitFor(() => {
      expect(asObj(listCalls().pop()?.args["options"])["filter"]).toBe("readLater");
    });
    await waitFor(() => {
      expect(screen.getByTestId("rss-item-row-i3")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("rss-label-工作"));
    await waitFor(() => {
      const opts = asObj(listCalls().pop()?.args["options"]);
      expect(opts["filter"]).toBe("label");
      expect(opts["label"]).toBe("工作");
    });
    await waitFor(() => {
      expect(screen.getByTestId("rss-item-row-i1")).toBeTruthy();
      expect(screen.getByTestId("rss-item-row-i2")).toBeTruthy();
      expect(screen.queryByTestId("rss-item-row-i3")).toBeNull();
    });

    fireEvent.click(screen.getByTestId("rss-feed-f2"));
    await waitFor(() => {
      const opts = asObj(listCalls().pop()?.args["options"]);
      expect(opts["filter"]).toBe("all");
      expect(opts["feedId"]).toBe("f2");
    });
    await waitFor(() => {
      expect(screen.getByTestId("rss-item-row-i3")).toBeTruthy();
      expect(screen.queryByTestId("rss-item-row-i1")).toBeNull();
    });
  });

  it("搜索框防抖 200ms → listItems options 携带 query，按标题/摘要/作者过滤", async () => {
    const { mock } = setup({});
    await screen.findByTestId("rss-items-list");
    fireEvent.change(screen.getByTestId("rss-search"), { target: { value: "咖啡" } });
    await waitFor(
      () => {
        const last = mock.calls.filter((c) => c.ns === "rss" && c.method === "listItems").pop();
        expect(asObj(last?.args["options"])["query"]).toBe("咖啡");
      },
      { timeout: 2000 }
    );
    await waitFor(() => {
      expect(screen.getByTestId("rss-item-row-i2")).toBeTruthy();
      expect(screen.queryByTestId("rss-item-row-i1")).toBeNull();
    });
    // 清空搜索 → query 被移除
    fireEvent.change(screen.getByTestId("rss-search"), { target: { value: "" } });
    await waitFor(
      () => {
        const last = mock.calls.filter((c) => c.ns === "rss" && c.method === "listItems").pop();
        expect(asObj(last?.args["options"])["query"]).toBeUndefined();
      },
      { timeout: 2000 }
    );
    await waitFor(() => {
      expect(screen.getByTestId("rss-item-row-i1")).toBeTruthy();
    });
  });
});
