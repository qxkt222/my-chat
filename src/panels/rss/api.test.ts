// src/panels/rss/api.test.ts — `rss`（+ notes/translate/knowledge 跨 ns）wire 实参形状钉死（W9-A；node 环境）。
// 依据：docs/kernel-namespaces.md §rss/§notes/§translate/§knowledge「wire args（顺序）」表 +
// kernel-tests/w6-notes-todo-rss.test.mjs 真实 RPC 调用。args 顶层键必须逐字相等，否则 gateway/arguments-invalid。

import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue, KernelClient, KernelEvent } from "@/kernel/types";
import * as api from "./api";

interface Recorded {
  ns: string;
  method: string;
  args: JsonObject;
}

function createRecorder(responses: Record<string, JsonValue>): {
  kernel: KernelClient;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const kernel: KernelClient = {
    async rpc<T = JsonValue>(ns: string, method: string, args: JsonObject = {}): Promise<T> {
      calls.push({ ns, method, args });
      const key = `${ns}/${method}`;
      if (!(key in responses)) throw new Error(`no canned response: ${key}`);
      return responses[key] as T;
    },
    stream() {
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<JsonValue> {
          await Promise.resolve();
        },
      };
    },
    events(): AsyncIterable<KernelEvent> {
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<KernelEvent> {
          await Promise.resolve();
        },
      };
    },
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return { kernel, calls };
}

const FEED = {
  id: "feed-1",
  url: "https://example.com/feed.xml",
  title: "测试订阅",
  siteUrl: "https://example.com/",
  iconUrl: null,
  description: "",
  fetchIntervalMin: 30,
  enabled: true,
  lastFetchedAt: "2026-01-01T00:00:00.000Z",
  lastAttemptAt: "2026-01-01T00:00:00.000Z",
  lastError: null,
  lastStatus: 200,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  unreadCount: 2,
  itemCount: 3,
};

const ITEM = {
  id: "item-1",
  feedId: "feed-1",
  feedTitle: "测试订阅",
  guid: "g-1",
  url: "https://example.com/1",
  title: "第一篇文章",
  author: "作者甲",
  publishedAt: "2026-01-01T08:00:00.000Z",
  fetchedAt: "2026-01-01T09:00:00.000Z",
  summaryText: "摘要文本",
  imageUrl: null,
  read: false,
  starred: false,
  readLater: false,
  labels: ["工作"],
  hasContent: false,
  readabilityAt: null,
};

function responses(): Record<string, JsonValue> {
  return {
    "rss/listFeeds": { feeds: [FEED], total: 1 },
    "rss/addFeed": {
      feed: FEED,
      created: true,
      fetched: { feedId: "feed-1", ok: true, added: 3, total: 3, notModified: false, error: null },
    },
    "rss/removeFeed": { deleted: true, removedItems: 3 },
    "rss/refresh": {
      fetchedAt: "2026-01-01T10:00:00.000Z",
      refreshed: 1,
      added: 0,
      okCount: 1,
      failCount: 0,
      results: [{ feedId: "feed-1", ok: true, added: 0, total: 3, notModified: true, error: null }],
    },
    "rss/listItems": {
      items: [ITEM],
      total: 1,
      unread: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      filter: "all",
    },
    "rss/getItem": {
      item: {
        ...ITEM,
        contentHtml: "<p>正文</p>",
        contentText: "正文",
        summaryHtml: "<p>摘要文本</p>",
      },
      feed: { id: "feed-1", title: "测试订阅", siteUrl: "https://example.com/", iconUrl: null },
      extracted: false,
    },
    "rss/markRead": { updated: 1, read: true },
    "rss/markAllRead": { updated: 2 },
    "rss/toggleStar": { id: "item-1", starred: true },
    "rss/toggleReadLater": { id: "item-1", readLater: true },
    "rss/setLabels": { id: "item-1", labels: ["工作", "预算"] },
    "rss/digest": {
      digest: {
        id: "digest-1",
        createdAt: "2026-01-01T10:00:00.000Z",
        title: "RSS 日报 · 2026-01-01",
        itemIds: ["item-1"],
        feedIds: ["feed-1"],
        markdown: "# RSS 日报\n\n- 条目",
        sessionId: null,
        aiUsed: false,
      },
      markdown: "# RSS 日报\n\n- 条目",
      aiUsed: false,
      aiError: "no auxiliary model configured",
    },
    "rss/digestList": {
      digests: [
        {
          id: "digest-1",
          createdAt: "2026-01-01T10:00:00.000Z",
          title: "RSS 日报 · 2026-01-01",
          itemCount: 1,
          feedIds: ["feed-1"],
          aiUsed: false,
          sessionId: null,
          preview: "RSS 日报",
        },
      ],
      total: 1,
    },
    "rss/getDigest": {
      digest: {
        id: "digest-1",
        createdAt: "2026-01-01T10:00:00.000Z",
        title: "RSS 日报 · 2026-01-01",
        itemIds: ["item-1"],
        feedIds: ["feed-1"],
        markdown: "# RSS 日报\n\n- 条目",
        sessionId: null,
        aiUsed: false,
      },
    },
    "rss/deleteDigest": { deleted: true },
    "rss/importOpml": { parsed: 2, added: 1, skipped: 1, invalid: 0, feeds: [FEED] },
    "rss/exportOpml": {
      xml: '<opml><body><outline xmlUrl="https://example.com/feed.xml"/></body></opml>',
      count: 1,
    },
    "rss/stats": {
      feeds: 1,
      enabledFeeds: 1,
      items: 3,
      unread: 2,
      starred: 1,
      readLater: 1,
      digests: 1,
      labels: [{ label: "工作", count: 1 }],
      lastRefreshAt: "2026-01-01T10:00:00.000Z",
      retention: { maxItemsPerFeed: 500, maxAgeDays: 90 },
    },
    "notes/create": { note: { id: "note-9", title: "第一篇文章" } },
    "notes/aiAction": { action: "summarize", text: "## 要点\n\n- 一", applied: false, route: null },
    "translate/translate": {
      engine: "auxiliary",
      targetLang: "en",
      text: "Translated text.",
      chunks: 1,
      elapsedMs: 5,
    },
    "knowledge/listBases": [{ id: "kb-1", name: "默认库" }],
    "knowledge/createBase": { id: "kb-new", name: "RSS 收藏" },
    "knowledge/indexDocument": {
      kbId: "kb-1",
      fileId: "item-1.md",
      docId: "kb-1__item-1.md",
      chunkCount: 2,
    },
  };
}

describe("rss api · wire 形状", () => {
  it("listFeeds {} / stats {} / addFeed {input,options}", async () => {
    const { kernel, calls } = createRecorder(responses());
    const feeds = await api.listFeeds(kernel);
    expect(feeds.total).toBe(1);
    expect(feeds.feeds[0]?.unreadCount).toBe(2);
    const st = await api.stats(kernel);
    expect(st.labels).toEqual([{ label: "工作", count: 1 }]);
    expect(st.retention).toEqual({ maxItemsPerFeed: 500, maxAgeDays: 90 });
    const added = await api.addFeed(
      kernel,
      { url: "https://example.com/feed.xml" },
      { fetch: true }
    );
    expect(added.created).toBe(true);
    expect(added.fetched?.added).toBe(3);
    expect(calls[0]).toEqual({ ns: "rss", method: "listFeeds", args: {} });
    expect(calls[1]).toEqual({ ns: "rss", method: "stats", args: {} });
    expect(calls[2]).toEqual({
      ns: "rss",
      method: "addFeed",
      args: { input: { url: "https://example.com/feed.xml" }, options: { fetch: true } },
    });
    expect(Object.keys(calls[2]?.args ?? {}).sort()).toEqual(["input", "options"]);
  });

  it("removeFeed {id,options} / refresh {feedIds,options} / markAllRead {feedId}", async () => {
    const { kernel, calls } = createRecorder(responses());
    const removed = await api.removeFeed(kernel, "feed-1", { keepItems: false });
    expect(removed).toEqual({ deleted: true, removedItems: 3 });
    const res = await api.refresh(kernel, null, {});
    expect(res.okCount).toBe(1);
    expect(res.results[0]?.notModified).toBe(true);
    const all = await api.markAllRead(kernel, "");
    expect(all.updated).toBe(2);
    expect(calls[0]).toEqual({
      ns: "rss",
      method: "removeFeed",
      args: { id: "feed-1", options: { keepItems: false } },
    });
    expect(calls[1]).toEqual({
      ns: "rss",
      method: "refresh",
      args: { feedIds: null, options: {} },
    });
    expect(calls[2]).toEqual({ ns: "rss", method: "markAllRead", args: { feedId: "" } });
  });

  it("listItems {options} / getItem {id,options} → 归一 DTO", async () => {
    const { kernel, calls } = createRecorder(responses());
    const page = await api.listItems(kernel, {
      filter: "unread",
      limit: 100,
      offset: 0,
      sort: "newest",
    });
    expect(page.items[0]?.labels).toEqual(["工作"]);
    expect(page.hasMore).toBe(false);
    const detail = await api.getItem(kernel, "item-1", { extract: false });
    expect(detail.item.contentHtml).toBe("<p>正文</p>");
    expect(detail.feed?.title).toBe("测试订阅");
    expect(detail.extracted).toBe(false);
    expect(detail.extractError).toBeNull();
    expect(calls[0]).toEqual({
      ns: "rss",
      method: "listItems",
      args: { options: { filter: "unread", limit: 100, offset: 0, sort: "newest" } },
    });
    expect(calls[1]).toEqual({
      ns: "rss",
      method: "getItem",
      args: { id: "item-1", options: { extract: false } },
    });
  });

  it("markRead {ids,read} / toggleStar {id} / toggleReadLater {id} / setLabels {id,labels}", async () => {
    const { kernel, calls } = createRecorder(responses());
    expect(await api.markRead(kernel, ["item-1"], true)).toEqual({ updated: 1, read: true });
    expect(await api.toggleStar(kernel, "item-1")).toEqual({ id: "item-1", starred: true });
    expect(await api.toggleReadLater(kernel, "item-1")).toEqual({ id: "item-1", readLater: true });
    expect(await api.setLabels(kernel, "item-1", ["工作", "预算"])).toEqual({
      id: "item-1",
      labels: ["工作", "预算"],
    });
    expect(calls).toEqual([
      { ns: "rss", method: "markRead", args: { ids: ["item-1"], read: true } },
      { ns: "rss", method: "toggleStar", args: { id: "item-1" } },
      { ns: "rss", method: "toggleReadLater", args: { id: "item-1" } },
      { ns: "rss", method: "setLabels", args: { id: "item-1", labels: ["工作", "预算"] } },
    ]);
  });

  it("digest {options} / digestList {options} / getDigest {id} / deleteDigest {id}", async () => {
    const { kernel, calls } = createRecorder(responses());
    const d = await api.digest(kernel, { ai: true, sinceHours: 24, limit: 30 });
    expect(d.digest.id).toBe("digest-1");
    expect(d.aiUsed).toBe(false);
    expect(d.aiError).toBe("no auxiliary model configured");
    expect((await api.digestList(kernel, { limit: 20 })).digests[0]?.itemCount).toBe(1);
    expect((await api.getDigest(kernel, "digest-1")).markdown).toContain("RSS 日报");
    expect(await api.deleteDigest(kernel, "digest-1")).toEqual({ deleted: true });
    expect(calls.map((c) => [c.method, c.args])).toEqual([
      ["digest", { options: { ai: true, sinceHours: 24, limit: 30 } }],
      ["digestList", { options: { limit: 20 } }],
      ["getDigest", { id: "digest-1" }],
      ["deleteDigest", { id: "digest-1" }],
    ]);
  });

  it("importOpml {xml,options} / exportOpml {}", async () => {
    const { kernel, calls } = createRecorder(responses());
    const imp = await api.importOpml(kernel, "<opml/>", { fetch: false });
    expect(imp).toEqual({ parsed: 2, added: 1, skipped: 1, invalid: 0 });
    const exp = await api.exportOpml(kernel);
    expect(exp.count).toBe(1);
    expect(exp.xml).toContain("xmlUrl=");
    expect(calls[0]).toEqual({
      ns: "rss",
      method: "importOpml",
      args: { xml: "<opml/>", options: { fetch: false } },
    });
    expect(calls[1]).toEqual({ ns: "rss", method: "exportOpml", args: {} });
  });

  it("跨 ns：存笔记 notes/create {input} · AI 摘要 notes/aiAction {request} · 翻译 translate/translate {request}", async () => {
    const { kernel, calls } = createRecorder(responses());
    const noteId = await api.createNoteFromItem(kernel, {
      title: "第一篇文章",
      contentMd: "# 第一篇文章",
      tags: ["rss"],
    });
    expect(noteId).toBe("note-9");
    const summary = await api.summarizeWithAi(kernel, "正文内容", " 用三点概括 ");
    expect(summary).toBe("## 要点\n\n- 一");
    const translated = await api.translateText(kernel, "正文内容", "en");
    expect(translated).toBe("Translated text.");
    expect(calls[0]).toEqual({
      ns: "notes",
      method: "create",
      args: { input: { title: "第一篇文章", contentMd: "# 第一篇文章", tags: ["rss"] } },
    });
    expect(calls[1]).toEqual({
      ns: "notes",
      method: "aiAction",
      args: {
        request: {
          action: "summarize",
          contentMd: "正文内容",
          apply: false,
          instruction: "用三点概括",
        },
      },
    });
    expect(calls[2]).toEqual({
      ns: "translate",
      method: "translate",
      args: { request: { text: "正文内容", targetLang: "en" } },
    });
  });

  it("跨 ns：knowledge/listBases {} · createBase {input} · indexDocument {kbId,fileId,content,options}", async () => {
    const { kernel, calls } = createRecorder(responses());
    expect(await api.listKnowledgeBases(kernel)).toEqual([{ id: "kb-1", name: "默认库" }]);
    expect(await api.createKnowledgeBase(kernel, "RSS 收藏")).toEqual({
      id: "kb-new",
      name: "RSS 收藏",
    });
    const indexed = await api.indexKnowledgeDocument(
      kernel,
      "kb-1",
      "item-1.md",
      "# 第一篇文章\n\n正文"
    );
    expect(indexed).toEqual({ docId: "kb-1__item-1.md", chunkCount: 2 });
    expect(calls[0]).toEqual({ ns: "knowledge", method: "listBases", args: {} });
    expect(calls[1]).toEqual({
      ns: "knowledge",
      method: "createBase",
      args: { input: { name: "RSS 收藏" } },
    });
    expect(calls[2]).toEqual({
      ns: "knowledge",
      method: "indexDocument",
      args: {
        kbId: "kb-1",
        fileId: "item-1.md",
        content: "# 第一篇文章\n\n正文",
        options: { provider: "keyword" },
      },
    });
    expect(Object.keys(calls[2]?.args ?? {}).sort()).toEqual([
      "content",
      "fileId",
      "kbId",
      "options",
    ]);
  });
});
