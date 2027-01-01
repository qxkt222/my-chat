// panels/notes/logic.ts — 笔记面板纯函数（无 React / 无 IO；单测见 logic.test.ts）。

import type { AiTodo, ExportFile, FolderNode, NoteFilter, NoteFolder, NoteSummary } from "./types";

export const DEFAULT_AUTOSAVE_MS = 800;

export interface OutlineItem {
  level: number;
  text: string;
  /** 1-based 行号（ATX 标题所在行）。 */
  line: number;
}

/** 从 Markdown 提取 ATX 标题大纲（跳过 ``` / ~~~ 围栏代码块）。 */
export function extractHeadings(markdown: string): OutlineItem[] {
  const out: OutlineItem[] = [];
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? "";
    const fenceMatch = /^\s*(```+|~~~+)/.exec(raw);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] ?? "";
      if (fence === null) fence = marker.charAt(0);
      else if (marker.charAt(0) === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (m === null) continue;
    const text = (m[2] ?? "").trim();
    if (text === "") continue;
    out.push({ level: (m[1] ?? "#").length, text, line: i + 1 });
  }
  return out;
}

export interface TextCounts {
  /** 非空白字符数（含 CJK）。 */
  chars: number;
  /** 词数：CJK 逐字 + 拉丁/数字按词。 */
  words: number;
}

/** 粗略剥离 Markdown 标记，统计字数/词数（编辑器状态条用）。 */
export function countText(markdown: string): TextCounts {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/^```.*$/gm, ""))
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_~]{1,3}/g, "");
  const chars = plain.replace(/\s+/g, "").length;
  const cjk = plain.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g)?.length ?? 0;
  const latin = plain.replace(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g, " ");
  const words = cjk + (latin.match(/[A-Za-z0-9_'-]+/g)?.length ?? 0);
  return { chars, words };
}

/** 把扁平文件夹列表构造成树（含 depth 展平顺序；孤儿/坏父节点挂到根，防环）。 */
export function buildFolderTree(folders: readonly NoteFolder[]): FolderNode[] {
  const byId = new Map<string, FolderNode>();
  for (const f of folders) {
    if (!byId.has(f.id)) byId.set(f.id, { ...f, depth: 0, children: [] });
  }
  const roots: FolderNode[] = [];
  for (const node of byId.values()) {
    const parentId = node.parentId;
    const parent = parentId !== null && parentId !== node.id ? byId.get(parentId) : undefined;
    if (parent === undefined) {
      roots.push(node);
    } else {
      parent.children.push(node);
    }
  }
  const sortNodes = (list: FolderNode[]): void => {
    list.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.name.localeCompare(b.name)));
    for (const n of list) sortNodes(n.children);
  };
  sortNodes(roots);
  // 展平并去环（沿父链已访问的节点只出现一次）。
  const out: FolderNode[] = [];
  const seen = new Set<string>();
  const visit = (node: FolderNode, depth: number): void => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    const copy: FolderNode = { ...node, depth, children: node.children };
    out.push(copy);
    for (const child of node.children) visit(child, depth + 1);
  };
  for (const r of roots) visit(r, 0);
  for (const node of byId.values()) if (!seen.has(node.id)) visit(node, 0);
  return out;
}

/** 按当前筛选过滤摘要列表（置顶/收藏为客户端筛选；文件夹/标签以服务端结果为准再兜底过滤）。 */
export function filterNotes(notes: readonly NoteSummary[], filter: NoteFilter): NoteSummary[] {
  switch (filter.kind) {
    case "all":
      return [...notes];
    case "pinned":
      return notes.filter((n) => n.pinned);
    case "favorite":
      return notes.filter((n) => n.favorite);
    case "folder":
      return notes.filter((n) => (n.folderId ?? null) === filter.folderId);
    case "tag":
      return notes.filter((n) => n.tags.includes(filter.tag));
  }
}

/** `notes/list` 的服务端筛选参数（置顶/收藏无对应参数 → 传空对象后客户端过滤）。 */
export function listOptionsFor(filter: NoteFilter): Record<string, string> {
  if (filter.kind === "folder") return { folderId: filter.folderId };
  if (filter.kind === "tag") return { tag: filter.tag };
  return {};
}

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
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** 本地日期 `YYYY-MM-DD`（每日笔记 / 导出目录名用）。 */
export function localDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// ── 工具栏 Markdown 命令 ────────────────────────────────────────────────────

export type ToolbarCommand = "bold" | "heading" | "list" | "quote" | "code" | "link" | "table";

export interface EditResult {
  text: string;
  selStart: number;
  selEnd: number;
}

/** 对 [selStart, selEnd) 应用行内/行首 Markdown 命令，返回新文本与新选区。 */
export function applyToolbarCommand(
  text: string,
  selStart: number,
  selEnd: number,
  command: ToolbarCommand
): EditResult {
  const start = Math.max(0, Math.min(selStart, text.length));
  const end = Math.max(start, Math.min(selEnd, text.length));
  const selected = text.slice(start, end);
  switch (command) {
    case "bold": {
      const inner = selected === "" ? "粗体文本" : selected;
      const replaced = `**${inner}**`;
      return {
        text: text.slice(0, start) + replaced + text.slice(end),
        selStart: start + 2,
        selEnd: start + 2 + inner.length,
      };
    }
    case "code": {
      const inner = selected === "" ? "code" : selected;
      const replaced = inner.includes("\n") ? `\`\`\`\n${inner}\n\`\`\`` : `\`${inner}\``;
      return {
        text: text.slice(0, start) + replaced + text.slice(end),
        selStart: start,
        selEnd: start + replaced.length,
      };
    }
    case "link": {
      const inner = selected === "" ? "链接文字" : selected;
      const replaced = `[${inner}](https://)`;
      const urlStart = start + inner.length + 3;
      return {
        text: text.slice(0, start) + replaced + text.slice(end),
        selStart: urlStart,
        selEnd: urlStart + "https://".length,
      };
    }
    default: {
      // 行级前缀：作用于选区覆盖的整行。
      const lineStart = text.lastIndexOf("\n", start - 1) + 1;
      const nextNl = text.indexOf("\n", end);
      const lineEnd = nextNl < 0 ? text.length : nextNl;
      const block = text.slice(lineStart, lineEnd);
      const lines = block === "" ? [""] : block.split("\n");
      let prefix = "- ";
      if (command === "heading") prefix = "## ";
      else if (command === "quote") prefix = "> ";
      else if (command === "list") prefix = "- ";
      let nextLines: string[];
      if (command === "table") {
        const first = lines[0] ?? "";
        const header = first === "" ? "列 1 | 列 2" : first;
        nextLines = [header, " --- | --- ", "  |  "];
      } else {
        nextLines = lines.map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : prefix + l));
      }
      const replaced = nextLines.join("\n");
      return {
        text: text.slice(0, lineStart) + replaced + text.slice(lineEnd),
        selStart: lineStart,
        selEnd: lineStart + replaced.length,
      };
    }
  }
}

// ── AI 结果写回拼接 ─────────────────────────────────────────────────────────

/** 根据动作把 AI 文本合并进正文（continue 追加在末尾；其余替换全文）。 */
export function mergeAiResult(action: string, current: string, aiText: string): string {
  const trimmed = aiText.trim();
  if (trimmed === "") return current;
  if (action === "continue") {
    const base = current.replace(/\s+$/, "");
    return `${base === "" ? "" : base + "\n\n"}${trimmed}\n`;
  }
  return `${trimmed}\n`;
}

/** 把 AI 提取的待办归一为可渲染列表（容错：非对象/空白项丢弃）。 */
export function normalizeAiTodos(raw: readonly unknown[] | undefined): AiTodo[] {
  if (!Array.isArray(raw)) return [];
  const out: AiTodo[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec["title"] === "string" ? rec["title"].trim() : "";
    if (title === "") continue;
    const rawDue = rec["dueAt"];
    const dueAt = typeof rawDue === "string" && rawDue.trim() !== "" ? rawDue.trim() : null;
    out.push({ title, dueAt });
  }
  return out;
}

/** 导出兜底：把多个 .md 文件拼成一份带分隔线的文本（剪贴板用）。 */
export function bundleExportFiles(files: readonly ExportFile[]): string {
  if (files.length === 1) return files[0]?.content ?? "";
  return files
    .map((f) => `<!-- ${f.path} -->\n${f.content.replace(/\s+$/, "")}\n`)
    .join("\n---\n\n");
}

/** 清理导出目录 / 文件片段的危险字符。 */
export function safeSegment(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  return cleaned === "" ? "note" : cleaned.slice(0, 80);
}

// ── 错误分类 ────────────────────────────────────────────────────────────────

export type ErrorKind =
  "kernel" | "llmUnavailable" | "llmFailed" | "notFound" | "invalid" | "generic";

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

export function classifyError(error: unknown): ErrorKind {
  const code = extractErrorCode(error);
  if (
    code === "kernel/not-ready" ||
    code === "kernel/starting" ||
    code === "kernel/transport" ||
    code === "kernel/timeout"
  ) {
    return "kernel";
  }
  if (code === "notes/llm-unavailable") return "llmUnavailable";
  if (code === "notes/llm-failed") return "llmFailed";
  if (
    code === "notes/not-found" ||
    code === "notes/revision-not-found" ||
    code === "notes/folder-not-found"
  ) {
    return "notFound";
  }
  if (code === "notes/invalid-argument" || code === "notes/already-exists") return "invalid";
  return "generic";
}

/** 错误 → i18n key（标题 / 提示）。 */
export function errorKeysFor(kind: ErrorKind): { title: string; hint: string } {
  switch (kind) {
    case "kernel":
      return { title: "panel.notes.error.kernel.title", hint: "panel.notes.error.kernel.hint" };
    case "llmUnavailable":
      return {
        title: "panel.notes.error.llmUnavailable.title",
        hint: "panel.notes.error.llmUnavailable.hint",
      };
    case "llmFailed":
      return {
        title: "panel.notes.error.llmFailed.title",
        hint: "panel.notes.error.llmFailed.hint",
      };
    case "notFound":
      return { title: "panel.notes.error.notFound.title", hint: "panel.notes.error.notFound.hint" };
    case "invalid":
      return { title: "panel.notes.error.invalid.title", hint: "panel.notes.error.invalid.hint" };
    case "generic":
      return { title: "panel.notes.error.generic.title", hint: "" };
  }
}

/** 数组按 key 去重（标签等）。 */
export function uniqueStrings(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    const s = v.trim();
    if (s !== "" && !out.includes(s)) out.push(s);
  }
  return out;
}
