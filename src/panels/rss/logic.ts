// panels/rss/logic.ts — 阅读面板纯函数（无 React / 无 IO；单测见 logic.test.ts）。

import type { FeedItemDetail, FeedItemSummary, RssFilter } from "./types";

/** 相对时间（刚刚 / n 分钟前 / n 小时前 / n 天前 / YYYY-MM-DD）。 */
export function formatRelativeTime(iso: string, nowMs: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const diff = nowMs - t;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d`;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 绝对时间 `YYYY-MM-DD HH:mm`（本地时区）。 */
export function formatDateTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** `rss/listItems` 的 wire options（filter 映射 + 可选 label/feedId/query）。 */
export function listItemsOptionsFor(
  filter: RssFilter,
  query: string,
  offset = 0,
  limit = 100
): Record<string, string | number> {
  const options: Record<string, string | number> = {
    filter: filter.kind === "feed" ? "all" : filter.kind,
    limit,
    offset,
    sort: "newest",
  };
  if (filter.kind === "label") options["label"] = filter.label;
  if (filter.kind === "feed") options["feedId"] = filter.feedId;
  const q = query.trim();
  if (q !== "") options["query"] = q;
  return options;
}

/** 当前筛选下「全部已读」应传的 feedId（非单源筛选时传空串 = 全部源）。 */
export function markAllReadFeedId(filter: RssFilter): string {
  return filter.kind === "feed" ? filter.feedId : "";
}

/** 本地日期 `YYYY-MM-DD`（OPML 导出文件名用）。 */
export function localDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 清理路径 / 文件名片段。 */
export function safeSegment(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  return cleaned === "" ? "item" : cleaned.slice(0, 80);
}

/** 清洗后的标签：去空白、≤50 字、去重。 */
export function normalizeLabels(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const label = raw.trim().slice(0, 50);
    if (label !== "" && !out.includes(label)) out.push(label);
    if (out.length >= 30) break;
  }
  return out;
}

/** 条目正文纯文本（优先 Readability 提取的 contentText，其次 summaryText）。 */
export function itemPlainText(item: Pick<FeedItemDetail, "contentText" | "summaryText">): string {
  const content = (item.contentText ?? "").trim();
  if (content !== "") return content;
  return (item.summaryText ?? "").trim();
}

/** 截断到 max 字符（超出末尾加 …）。 */
export function truncate(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)) + "…";
}

/** 存笔记载荷：`notes/create {input:{title, contentMd, tags}}`。 */
export function buildNotePayload(
  item: Pick<
    FeedItemSummary,
    "title" | "url" | "author" | "publishedAt" | "feedTitle" | "summaryText"
  > &
    Partial<Pick<FeedItemDetail, "contentText">>
): { title: string; contentMd: string; tags: string[] } {
  const title = item.title.trim() || "Untitled";
  const source = [item.feedTitle ?? "", item.author ?? ""].filter((s) => s !== "").join(" · ");
  const meta = [
    `> 来源：${source || "RSS"}`,
    `> 时间：${item.publishedAt}`,
    item.url ? `> 原文：${item.url}` : "",
  ]
    .filter((line) => line !== "")
    .join("\n");
  const body = truncate((item.contentText ?? "").trim() || item.summaryText || "", 50_000);
  const contentMd = `# ${title}\n\n${meta}\n\n${body}\n`;
  const tags = ["rss"];
  if (item.feedTitle !== null && item.feedTitle.trim() !== "") tags.push(item.feedTitle.trim());
  return { title, contentMd, tags };
}

/** 存知识库：文档 fileId（`<itemId>.md`）与纯文本内容。 */
export function buildKbDocument(
  item: FeedItemSummary & Partial<Pick<FeedItemDetail, "contentText">>
): {
  fileId: string;
  content: string;
} {
  return {
    fileId: `${safeSegment(item.id)}.md`,
    content: buildNotePayload(item).contentMd,
  };
}

/** AI 摘要输入（标题 + 正文，≤12000 字）。 */
export function summaryInputFor(
  item: FeedItemSummary & Partial<Pick<FeedItemDetail, "contentText">>
): string {
  const body = itemPlainText({
    contentText: item.contentText ?? "",
    summaryText: item.summaryText,
  });
  return truncate(`标题：${item.title}\n来源：${item.feedTitle ?? ""}\n\n${body}`, 12_000);
}

/** 翻译输入（正文纯文本 ≤8000 字）。 */
export function translateInputFor(
  item: FeedItemSummary & Partial<Pick<FeedItemDetail, "contentText">>
): string {
  return truncate(
    itemPlainText({ contentText: item.contentText ?? "", summaryText: item.summaryText }),
    8_000
  );
}

/** 条目应展示的 HTML（优先全文 contentHtml，其次摘要 summaryHtml）。 */
export function articleHtmlOf(item: Pick<FeedItemDetail, "contentHtml" | "summaryHtml">): string {
  const full = (item.contentHtml ?? "").trim();
  if (full !== "") return full;
  return (item.summaryHtml ?? "").trim();
}

// ── 错误分类 ────────────────────────────────────────────────────────────────

export type RssErrorKind =
  | "kernel"
  | "invalidUrl"
  | "invalid"
  | "notFound"
  | "alreadyExists"
  | "parseFailed"
  | "fetchFailed"
  | "tooLarge"
  | "llmUnavailable"
  | "llmFailed"
  | "translateUnavailable"
  | "kbUnavailable"
  | "generic";

export function extractErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code !== "") return code;
  }
  return "";
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === "string") return msg;
  }
  return String(error ?? "");
}

export function classifyError(error: unknown): RssErrorKind {
  const code = extractErrorCode(error);
  if (
    code === "kernel/not-ready" ||
    code === "kernel/starting" ||
    code === "kernel/transport" ||
    code === "kernel/timeout"
  ) {
    return "kernel";
  }
  switch (code) {
    case "rss/invalid-url":
      return "invalidUrl";
    case "rss/invalid-argument":
      return "invalid";
    case "rss/not-found":
      return "notFound";
    case "rss/already-exists":
      return "alreadyExists";
    case "rss/parse-failed":
      return "parseFailed";
    case "rss/fetch-failed":
      return "fetchFailed";
    case "rss/too-large":
      return "tooLarge";
    case "notes/llm-unavailable":
      return "llmUnavailable";
    case "notes/llm-failed":
      return "llmFailed";
    case "translate/not-configured":
    case "translate/llm-unavailable":
    case "translate/llm-failed":
    case "translate/invalid-argument":
    case "translate/engine-error":
      return "translateUnavailable";
    case "knowledge/invalid-argument":
    case "knowledge/base-not-found":
    case "knowledge/embed-failed":
    case "knowledge/internal":
      return "kbUnavailable";
    default:
      return "generic";
  }
}

export function errorKeysFor(kind: RssErrorKind): { title: string; hint: string } {
  if (kind === "generic") return { title: "panel.rss.error.generic.title", hint: "" };
  return { title: `panel.rss.error.${kind}.title`, hint: `panel.rss.error.${kind}.hint` };
}

/** 打开原文前的 URL 校验（仅 http/https）。 */
export function isOpenableUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}
