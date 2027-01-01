// src/panels/rss/logic.test.ts — 阅读面板纯函数单测（W9-A；node 环境）。

import { describe, expect, it } from "vitest";
import {
  articleHtmlOf,
  buildKbDocument,
  buildNotePayload,
  classifyError,
  errorKeysFor,
  errorMessageOf,
  extractErrorCode,
  formatDateTime,
  formatRelativeTime,
  isOpenableUrl,
  itemPlainText,
  listItemsOptionsFor,
  localDateString,
  markAllReadFeedId,
  normalizeLabels,
  safeSegment,
  summaryInputFor,
  translateInputFor,
  truncate,
} from "./logic";

describe("rss logic · 筛选 → listItems options", () => {
  it("all / unread / starred / readLater 映射为服务端 filter", () => {
    expect(listItemsOptionsFor({ kind: "all" }, "")).toEqual({
      filter: "all",
      limit: 100,
      offset: 0,
      sort: "newest",
    });
    expect(listItemsOptionsFor({ kind: "unread" }, "").filter).toBe("unread");
    expect(listItemsOptionsFor({ kind: "starred" }, "").filter).toBe("starred");
    expect(listItemsOptionsFor({ kind: "readLater" }, "").filter).toBe("readLater");
  });

  it("label / feed / query / offset 参数", () => {
    expect(listItemsOptionsFor({ kind: "label", label: "工作" }, "咖啡 预算", 100)).toEqual({
      filter: "label",
      label: "工作",
      limit: 100,
      offset: 100,
      sort: "newest",
      query: "咖啡 预算",
    });
    expect(listItemsOptionsFor({ kind: "feed", feedId: "f1" }, "   ")).toEqual({
      filter: "all",
      feedId: "f1",
      limit: 100,
      offset: 0,
      sort: "newest",
    });
  });

  it("markAllReadFeedId：仅单源筛选传 feedId，其余为空串（= 全部源）", () => {
    expect(markAllReadFeedId({ kind: "feed", feedId: "f1" })).toBe("f1");
    expect(markAllReadFeedId({ kind: "unread" })).toBe("");
    expect(markAllReadFeedId({ kind: "label", label: "工作" })).toBe("");
  });
});

describe("rss logic · 时间 / 标签 / 片段", () => {
  const now = Date.parse("2026-06-10T12:00:00.000Z");
  it("相对时间与绝对时间", () => {
    expect(formatRelativeTime("2026-06-10T11:59:40.000Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-06-10T11:45:00.000Z", now)).toBe("15m");
    expect(formatRelativeTime("2026-06-10T10:00:00.000Z", now)).toBe("2h");
    expect(formatRelativeTime("2026-06-05T12:00:00.000Z", now)).toBe("5d");
    expect(formatRelativeTime("bad", now)).toBe("");
    expect(formatDateTime("2026-01-02T03:04:05.000Z")).toMatch(/^2026-01-0[12] \d{2}:\d{2}$/);
    expect(formatDateTime("bad")).toBe("");
    expect(localDateString(new Date(2027, 10, 9))).toBe("2027-11-09");
  });

  it("normalizeLabels 去空白 / 去重 / 截断", () => {
    expect(normalizeLabels([" 工作 ", "工作", "", "预算", "x".repeat(80)])).toEqual([
      "工作",
      "预算",
      "x".repeat(50),
    ]);
  });

  it("safeSegment / truncate", () => {
    expect(safeSegment("item/1:2*3")).toBe("item_1_2_3");
    expect(safeSegment("  ")).toBe("item");
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abc", 10)).toBe("abc");
    expect(truncate("abc", 0)).toBe("");
  });
});

describe("rss logic · 存笔记 / 知识库 / AI 输入", () => {
  const baseItem = {
    id: "item-abc",
    feedId: "feed-1",
    feedTitle: "科技周刊",
    guid: "guid-1",
    url: "https://example.com/post",
    title: "量子计算研究进展",
    author: "作者甲",
    publishedAt: "2026-01-01T08:00:00.000Z",
    fetchedAt: "2026-01-01T09:00:00.000Z",
    summaryText: "摘要文本",
    imageUrl: null,
    read: false,
    starred: false,
    readLater: false,
    labels: [],
    hasContent: true,
    readabilityAt: null,
  };
  const item = { ...baseItem, contentText: "正文第一段。" };

  it("buildNotePayload：标题 + 来源/时间/原文引用 + 正文；tags 含 rss 与来源名", () => {
    const payload = buildNotePayload(item);
    expect(payload.title).toBe("量子计算研究进展");
    expect(payload.contentMd).toContain("# 量子计算研究进展");
    expect(payload.contentMd).toContain("> 来源：科技周刊 · 作者甲");
    expect(payload.contentMd).toContain("> 原文：https://example.com/post");
    expect(payload.contentMd).toContain("正文第一段。");
    expect(payload.tags).toEqual(["rss", "科技周刊"]);
  });

  it("buildNotePayload：无正文时回退摘要；无标题用 Untitled；无 feedTitle 只留 rss 标签", () => {
    const payload = buildNotePayload({
      ...item,
      title: "  ",
      contentText: "",
      feedTitle: null,
      author: null,
      url: null,
    });
    expect(payload.title).toBe("Untitled");
    expect(payload.contentMd).toContain("摘要文本");
    expect(payload.contentMd).not.toContain("> 原文：");
    expect(payload.tags).toEqual(["rss"]);
  });

  it("buildKbDocument：fileId = <itemId>.md，content 同笔记载荷", () => {
    const doc = buildKbDocument(item);
    expect(doc.fileId).toBe("item-abc.md");
    expect(doc.content).toContain("# 量子计算研究进展");
    expect(doc.content).toContain("正文第一段。");
  });

  it("summaryInputFor 带标题/来源并截断到 12000 字；translateInputFor 只取正文并截断到 8000 字", () => {
    const input = summaryInputFor(item);
    expect(input).toContain("标题：量子计算研究进展");
    expect(input).toContain("来源：科技周刊");
    expect(input).toContain("正文第一段。");
    const huge = { ...item, contentText: "字".repeat(20000) };
    expect(summaryInputFor(huge).length).toBe(12000);
    expect(translateInputFor(huge).length).toBe(8000);
    expect(translateInputFor(item)).toBe("正文第一段。");
  });

  it("articleHtmlOf 优先 contentHtml，其次 summaryHtml；itemPlainText 优先 contentText", () => {
    expect(articleHtmlOf({ contentHtml: "<p>全文</p>", summaryHtml: "<p>摘要</p>" })).toBe(
      "<p>全文</p>"
    );
    expect(articleHtmlOf({ contentHtml: "  ", summaryHtml: "<p>摘要</p>" })).toBe("<p>摘要</p>");
    expect(itemPlainText({ contentText: " 正文 ", summaryText: "摘要" })).toBe("正文");
    expect(itemPlainText({ contentText: "", summaryText: " 摘要 " })).toBe("摘要");
  });
});

describe("rss logic · 错误分类与 URL 校验", () => {
  const err = (code: string, message = "msg") => Object.assign(new Error(message), { code });

  it("rss/* 与跨 ns 错误码 → 分类 + i18n key", () => {
    expect(classifyError(err("rss/invalid-url"))).toBe("invalidUrl");
    expect(classifyError(err("rss/invalid-argument"))).toBe("invalid");
    expect(classifyError(err("rss/not-found"))).toBe("notFound");
    expect(classifyError(err("rss/already-exists"))).toBe("alreadyExists");
    expect(classifyError(err("rss/parse-failed"))).toBe("parseFailed");
    expect(classifyError(err("rss/fetch-failed"))).toBe("fetchFailed");
    expect(classifyError(err("rss/too-large"))).toBe("tooLarge");
    expect(classifyError(err("rss/internal"))).toBe("generic");
    expect(classifyError(err("kernel/not-ready"))).toBe("kernel");
    expect(classifyError(err("notes/llm-unavailable"))).toBe("llmUnavailable");
    expect(classifyError(err("notes/llm-failed"))).toBe("llmFailed");
    expect(classifyError(err("translate/not-configured"))).toBe("translateUnavailable");
    expect(classifyError(err("translate/engine-error"))).toBe("translateUnavailable");
    expect(classifyError(err("knowledge/base-not-found"))).toBe("kbUnavailable");
    expect(classifyError(err("knowledge/internal"))).toBe("kbUnavailable");
    expect(classifyError("plain")).toBe("generic");
    expect(errorKeysFor("invalidUrl")).toEqual({
      title: "panel.rss.error.invalidUrl.title",
      hint: "panel.rss.error.invalidUrl.hint",
    });
  });

  it("extractErrorCode / errorMessageOf", () => {
    expect(extractErrorCode(err("rss/fetch-failed", "超时"))).toBe("rss/fetch-failed");
    expect(extractErrorCode(undefined)).toBe("");
    expect(errorMessageOf(err("x", "超时"))).toBe("超时");
    expect(errorMessageOf({ message: "对象" })).toBe("对象");
    expect(errorMessageOf(42)).toBe("42");
  });

  it("isOpenableUrl 仅放行 http/https", () => {
    expect(isOpenableUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(isOpenableUrl("http://example.com/a")).toBe("http://example.com/a");
    expect(isOpenableUrl("javascript:alert(1)")).toBeNull();
    expect(isOpenableUrl("file:///etc/passwd")).toBeNull();
    expect(isOpenableUrl(null)).toBeNull();
    expect(isOpenableUrl("  ")).toBeNull();
  });
});
