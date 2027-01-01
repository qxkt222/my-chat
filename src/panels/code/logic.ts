// panels/code/logic.ts — 代码/终端面板纯函数（不触达内核/宿主；测试覆盖见 code.logic.test.ts）。
// 范围：工作区 follow 帧归约、路径/语言判定、文件树排序、快速打开排序、作业/终端归一、变更表合并、
//       写文件工具调用的 diff 预览配方、错误归一、i18n key 映射。

import { isRecord, numOrNull, rec, str } from "@/panels/chat/conversation";
import type {
  ChangeRow,
  ChangeSource,
  CodeError,
  CodeLanguage,
  JobRow,
  JobStatus,
  QuickHit,
  RegisteredWorkspace,
  TerminalInfoView,
  TerminalStatus,
  TreeNodeType,
  WorkspaceOption,
  WritePreviewRecipe,
} from "./types";

/** 代码助手绑定的 agent preset（R6 / 00-FREEZE §6.1）。 */
export const CODE_AGENT_PRESET = "mychat-code";

// ── 错误归一 ────────────────────────────────────────────────────────────────

/** 内核/宿主错误 → {code, message}（保留错误码供错误态 UI 展示）。 */
export function errorParts(err: unknown): CodeError {
  if (typeof err === "string") return { code: "", message: err };
  if (err !== null && typeof err === "object") {
    const r = err as { code?: unknown; message?: unknown };
    const code = typeof r.code === "string" ? r.code : "";
    const message = typeof r.message === "string" ? r.message : String(err);
    return { code, message };
  }
  return { code: "", message: String(err) };
}

export function formatError(err: CodeError | null): string {
  if (err === null) return "";
  return err.code !== "" ? `${err.code}: ${err.message}` : err.message;
}

// ── 路径 ────────────────────────────────────────────────────────────────────

export function normPathKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function isAbsolutePath(path: string): boolean {
  const p = path.trim();
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/") || p.startsWith("\\\\");
}

export function basename(path: string): string {
  const p = path.replace(/[\\/]+$/, "");
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i < 0 ? p : p.slice(i + 1);
}

/** 工作区根 + 相对 posix 路径 → 宿主绝对路径（分隔符跟随根的写法）。 */
export function joinAbs(root: string, rel: string): string {
  const base = root.replace(/[\\/]+$/, "");
  if (rel === "") return base;
  const sep = root.includes("\\") ? "\\" : "/";
  return `${base}${sep}${rel.split("/").join(sep)}`;
}

export function joinRel(dirRel: string, name: string): string {
  return dirRel === "" ? name : `${dirRel}/${name}`;
}

export function parentRel(rel: string): string {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
}

/** 绝对路径 → 相对工作区根的 posix 路径（不在根内返回 null；根自身返回 ""）。 */
export function relFromAbs(root: string, abs: string): string | null {
  const a = normPathKey(abs);
  const r = normPathKey(root);
  if (a === r) return "";
  if (!a.startsWith(`${r}/`)) return null;
  const rootParts = root
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p !== "").length;
  const parts = abs
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p !== "");
  return parts.slice(rootParts).join("/");
}

// ── 语言判定 ────────────────────────────────────────────────────────────────

export function languageForPath(path: string): CodeLanguage {
  const name = basename(path).toLowerCase();
  const dot = name.lastIndexOf(".");
  const ext = dot <= 0 ? "" : name.slice(dot + 1);
  switch (ext) {
    case "js":
    case "mjs":
    case "cjs":
      return "js";
    case "jsx":
      return "jsx";
    case "ts":
    case "mts":
    case "cts":
      return "ts";
    case "tsx":
      return "tsx";
    case "json":
    case "jsonc":
      return "json";
    case "css":
    case "scss":
    case "less":
      return "css";
    case "html":
    case "htm":
    case "xml":
    case "svg":
    case "vue":
      return "html";
    case "md":
    case "markdown":
    case "mdx":
      return "markdown";
    case "py":
    case "pyw":
      return "python";
    default:
      return "plain";
  }
}

export function isProbablyBinary(text: string): boolean {
  return text.includes("\u0000");
}

// ── 工作区（workspace/follow 帧归约）────────────────────────────────────────

function normalizeWorkspace(raw: unknown): RegisteredWorkspace | null {
  if (!isRecord(raw)) return null;
  const workspaceId = str(raw["workspaceId"]);
  const path = str(raw["path"]);
  if (workspaceId === null || workspaceId === "" || path === null || path === "") return null;
  const sessionIds = Array.isArray(raw["sessionIds"])
    ? raw["sessionIds"].filter((x): x is string => typeof x === "string")
    : [];
  return {
    workspaceId,
    title: str(raw["title"]) ?? path,
    path,
    sessionIds,
    updatedAt: str(raw["updatedAt"]),
  };
}

function normalizeWorkspaceList(raw: unknown): RegisteredWorkspace[] {
  const items = isRecord(raw) && Array.isArray(raw["items"]) ? raw["items"] : [];
  const out: RegisteredWorkspace[] = [];
  for (const item of items) {
    const w = normalizeWorkspace(item);
    if (w !== null) out.push(w);
  }
  return out;
}

/**
 * 归约 `workspace/follow` 流帧：baseline/replace → 全量；upsert → 增改；remove → 删；order → 重排；
 * environment / environmentRemoved / archived / pinned → 不影响工作区列表（忽略）。
 */
export function applyWorkspaceFollow(
  items: readonly RegisteredWorkspace[],
  frame: unknown
): RegisteredWorkspace[] {
  const f = rec(frame);
  const type = str(f["type"]);
  if (type === "baseline" || type === "replace") return normalizeWorkspaceList(f["value"]);
  if (type === "upsert") {
    const w = normalizeWorkspace(f["workspace"]);
    if (w === null) return [...items];
    const idx = items.findIndex((i) => i.workspaceId === w.workspaceId);
    if (idx < 0) return [...items, w];
    const copy = [...items];
    copy[idx] = w;
    return copy;
  }
  if (type === "remove") {
    const id = str(f["workspaceId"]);
    return id === null ? [...items] : items.filter((i) => i.workspaceId !== id);
  }
  if (type === "order") {
    const ids = Array.isArray(f["workspaceIds"])
      ? f["workspaceIds"].filter((x): x is string => typeof x === "string")
      : [];
    const byId = new Map(items.map((i) => [i.workspaceId, i]));
    const out: RegisteredWorkspace[] = [];
    for (const id of ids) {
      const w = byId.get(id);
      if (w !== undefined) {
        out.push(w);
        byId.delete(id);
      }
    }
    for (const w of items) if (byId.has(w.workspaceId)) out.push(w);
    return out;
  }
  return [...items];
}

/** 工作区下拉选项：本地默认工作区在前（若与已注册工作区同路径则合并为注册项），其后是已注册工作区。 */
export function buildWorkspaceOptions(
  registered: readonly RegisteredWorkspace[],
  defaultPath: string | null,
  defaultTitle: string
): WorkspaceOption[] {
  const out: WorkspaceOption[] = [];
  const seen = new Set<string>();
  if (defaultPath !== null && defaultPath.trim() !== "") {
    const key = normPathKey(defaultPath);
    const hit = registered.find((r) => normPathKey(r.path) === key);
    if (hit !== undefined) {
      out.push({
        key: hit.path,
        path: hit.path,
        title: hit.title !== "" ? hit.title : defaultTitle,
        registered: true,
        workspaceId: hit.workspaceId,
      });
    } else {
      out.push({
        key: defaultPath,
        path: defaultPath,
        title: defaultTitle,
        registered: false,
        workspaceId: null,
      });
    }
    seen.add(key);
  }
  for (const r of registered) {
    const key = normPathKey(r.path);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      key: r.path,
      path: r.path,
      title: r.title !== "" ? r.title : r.path,
      registered: true,
      workspaceId: r.workspaceId,
    });
  }
  return out;
}

// ── 文件树 / 快速打开 ───────────────────────────────────────────────────────

export function normalizeNodeType(raw: string | null): TreeNodeType {
  if (raw === "directory") return "directory";
  if (raw === "file") return "file";
  return "other";
}

export interface TreeEntry {
  rel: string;
  name: string;
  type: TreeNodeType;
  size: number | null;
}

/** 目录在前、文件次之、其它最后；同类按名称（不区分大小写）升序。 */
export function sortTreeEntries<T extends { name: string; type: TreeNodeType }>(
  entries: readonly T[]
): T[] {
  const rank = (t: TreeNodeType): number => (t === "directory" ? 0 : t === "file" ? 1 : 2);
  return [...entries].sort(
    (a, b) =>
      rank(a.type) - rank(b.type) || a.name.toLowerCase().localeCompare(b.name.toLowerCase())
  );
}

/** 快速打开排序：精确名 > 前缀 > 名称包含 > 路径包含；同分按路径短→长、字典序；截断到 limit。 */
export function rankQuickHits(matches: readonly QuickHit[], query: string, limit = 50): QuickHit[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  const scored: Array<{ hit: QuickHit; score: number }> = [];
  for (const hit of matches) {
    const name = hit.name.toLowerCase();
    const rel = hit.rel.toLowerCase();
    if (name === q) scored.push({ hit, score: 0 });
    else if (name.startsWith(q)) scored.push({ hit, score: 1 });
    else if (name.includes(q)) scored.push({ hit, score: 2 });
    else if (rel.includes(q)) scored.push({ hit, score: 3 });
  }
  scored.sort(
    (a, b) =>
      a.score - b.score || a.hit.rel.length - b.hit.rel.length || a.hit.rel.localeCompare(b.hit.rel)
  );
  return scored.slice(0, limit).map((s) => s.hit);
}

// ── 终端 / 作业归一 ─────────────────────────────────────────────────────────

export function normalizeTerminalInfo(raw: unknown): TerminalInfoView | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === null || id === "") return null;
  const shell = rec(raw["shell"]);
  return {
    id,
    title: str(raw["title"]) ?? id,
    shellName: str(shell["name"]),
    cwd: str(raw["cwd"]),
    cols: typeof raw["cols"] === "number" ? raw["cols"] : 80,
    rows: typeof raw["rows"] === "number" ? raw["rows"] : 24,
    state: str(raw["state"]) ?? "unknown",
    exitCode: numOrNull(raw["exitCode"]),
    origin: str(raw["origin"]) ?? "user",
    control: str(raw["control"]) ?? "user",
  };
}

export function terminalStatusFromInfo(info: TerminalInfoView): TerminalStatus {
  if (info.state === "running") return "running";
  if (info.state === "exited") return "exited";
  if (info.state === "failed") return "failed";
  return "running";
}

export function normalizeJob(raw: unknown): JobRow | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === null || id === "") return null;
  const rawStatus = str(raw["status"]);
  const status: JobStatus =
    rawStatus === "running" ||
    rawStatus === "stopping" ||
    rawStatus === "completed" ||
    rawStatus === "killed" ||
    rawStatus === "failed"
      ? rawStatus
      : "unknown";
  return {
    id,
    kind: str(raw["kind"]) ?? "",
    label: str(raw["label"]) ?? id,
    description: str(raw["description"]),
    owner: str(raw["owner"]),
    status,
    progress: str(raw["progress"]),
    detail: str(raw["detail"]),
    exitCode: numOrNull(raw["exitCode"]),
    startedAt: numOrNull(raw["startedAt"]),
    finishedAt: numOrNull(raw["finishedAt"]),
  };
}

// ── 变更表 ──────────────────────────────────────────────────────────────────

/** 合并一条变更：同路径（大小写不敏感）去重，保留更具体的 kind（deleted/saved/ai 优先于 changed），来源取并集，移到最前。 */
export function upsertChange(
  rows: readonly ChangeRow[],
  entry: ChangeRow,
  limit = 100
): ChangeRow[] {
  const key = normPathKey(entry.path);
  const idx = rows.findIndex((r) => normPathKey(r.path) === key);
  if (idx < 0) return [entry, ...rows].slice(0, limit);
  const prev = rows[idx];
  if (prev === undefined) return [...rows];
  const sources: ChangeSource[] = [...prev.sources];
  for (const s of entry.sources) if (!sources.includes(s)) sources.push(s);
  const kind = entry.kind === "changed" && prev.kind !== "changed" ? prev.kind : entry.kind;
  const merged: ChangeRow = {
    ...prev,
    kind,
    sources,
    at: Math.max(prev.at, entry.at),
    rel: entry.rel,
  };
  const copy = [...rows];
  copy.splice(idx, 1);
  return [merged, ...copy].slice(0, limit);
}

// ── 写文件工具调用的变更预览（DiffViewer）──────────────────────────────────

export function parseToolArgs(argumentsText: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(argumentsText);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export function isWriteToolName(name: string): boolean {
  const n = name.toLowerCase();
  if (/(read|list|glob|grep|search|stat|view|show|cat\b)/.test(n)) return false;
  return /(write|edit|replace|create|patch|append|apply|save|insert|update|delete|remove|move|rename)/.test(
    n
  );
}

function pickPathArg(args: Record<string, unknown>): string | null {
  for (const key of [
    "path",
    "file_path",
    "filePath",
    "file",
    "target",
    "targetPath",
    "filename",
    "to",
  ]) {
    const v = args[key];
    if (typeof v === "string" && v.trim() !== "") return v;
  }
  return null;
}

/**
 * 写文件类工具的变更预览配方：`content` → 整文件覆盖；`old_string/new_string` → 文本替换；
 * 只有 `new_string` → 追加。非写工具 / 参数不足 → null。
 */
export function writePreviewRecipe(
  toolName: string,
  argumentsText: string
): WritePreviewRecipe | null {
  if (!isWriteToolName(toolName)) return null;
  const args = parseToolArgs(argumentsText);
  if (args === null) return null;
  const path = pickPathArg(args);
  if (path === null) return null;
  const content = str(args["content"]) ?? str(args["contents"]);
  if (content !== null) return { kind: "content", path, content };
  const oldText =
    str(args["old_string"]) ??
    str(args["oldString"]) ??
    str(args["old_text"]) ??
    str(args["oldText"]);
  const newText =
    str(args["new_string"]) ??
    str(args["newString"]) ??
    str(args["new_text"]) ??
    str(args["newText"]);
  if (newText !== null) {
    if (oldText !== null && oldText !== "") return { kind: "replace", path, oldText, newText };
    return { kind: "append", path, text: newText };
  }
  return null;
}

export function applyWriteRecipe(before: string, recipe: WritePreviewRecipe): string {
  if (recipe.kind === "content") return recipe.content;
  if (recipe.kind === "replace") {
    const i = before.indexOf(recipe.oldText);
    if (i < 0) return before === "" ? recipe.newText : `${before}\n${recipe.newText}`;
    return before.slice(0, i) + recipe.newText + before.slice(i + recipe.oldText.length);
  }
  return before === "" ? recipe.text : `${before}\n${recipe.text}`;
}

/** 工具调用触碰的路径（写/删/移动类工具；只取 path/file_path/filePath/target/to）。 */
export function toolCallPaths(toolName: string, argumentsText: string): string[] {
  if (!isWriteToolName(toolName)) return [];
  const args = parseToolArgs(argumentsText);
  if (args === null) return [];
  const out: string[] = [];
  for (const key of ["path", "file_path", "filePath", "target", "to"]) {
    const v = args[key];
    if (typeof v === "string" && v.trim() !== "" && !out.includes(v)) out.push(v);
  }
  return out;
}

// ── 文件上下文（@ 当前文件给代理）──────────────────────────────────────────

export function clipFileContext(
  content: string,
  maxChars = 4000
): { text: string; truncated: boolean; chars: number } {
  const chars = content.length;
  if (chars <= maxChars) return { text: content, truncated: false, chars };
  return { text: content.slice(0, maxChars), truncated: true, chars };
}

/** `[标签]\n```\n<内容（截断）>\n``` `（内容含 ``` 时换 ~~~~ 围栏）。 */
export function buildFileContextBlock(
  label: string,
  content: string,
  truncatedSuffix: (chars: number) => string,
  maxChars = 4000
): string {
  const clip = clipFileContext(content, maxChars);
  const fence = clip.text.includes("```") ? "~~~~" : "```";
  const tail = clip.truncated ? `\n${truncatedSuffix(clip.chars)}` : "";
  return `[${label}]\n${fence}\n${clip.text}${tail}\n${fence}`;
}

// ── 展示辅助 ────────────────────────────────────────────────────────────────

export function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function jobStatusKey(status: JobStatus): string {
  switch (status) {
    case "running":
      return "panel.code.jobs.status.running";
    case "stopping":
      return "panel.code.jobs.status.stopping";
    case "completed":
      return "panel.code.jobs.status.completed";
    case "killed":
      return "panel.code.jobs.status.killed";
    case "failed":
      return "panel.code.jobs.status.failed";
    default:
      return "panel.code.jobs.status.unknown";
  }
}

export function terminalStateKey(status: TerminalStatus): string {
  switch (status) {
    case "creating":
      return "panel.code.terminal.state.creating";
    case "running":
      return "panel.code.terminal.state.running";
    case "exited":
      return "panel.code.terminal.state.exited";
    case "failed":
      return "panel.code.terminal.state.failed";
    default:
      return "panel.code.terminal.state.closed";
  }
}

export function changeKindKey(kind: ChangeRow["kind"]): string {
  switch (kind) {
    case "saved":
      return "panel.code.changes.kind.saved";
    case "deleted":
      return "panel.code.changes.kind.deleted";
    case "ai":
      return "panel.code.changes.kind.ai";
    default:
      return "panel.code.changes.kind.changed";
  }
}

export function changeSourceKey(source: ChangeSource): string {
  switch (source) {
    case "editor":
      return "panel.code.changes.source.editor";
    case "ai":
      return "panel.code.changes.source.ai";
    default:
      return "panel.code.changes.source.watch";
  }
}

export function roleLabelKey(role: string): string {
  switch (role) {
    case "user":
      return "panel.code.assistant.role.user";
    case "assistant":
      return "panel.code.assistant.role.assistant";
    case "tool":
      return "panel.code.assistant.role.tool";
    case "command":
      return "panel.code.assistant.role.command";
    default:
      return "panel.code.assistant.role.system";
  }
}

export type QuickAskKind = "explain" | "refactor" | "test";

export function quickPromptKey(kind: QuickAskKind): string {
  switch (kind) {
    case "explain":
      return "panel.code.assistant.quick.explainPrompt";
    case "refactor":
      return "panel.code.assistant.quick.refactorPrompt";
    default:
      return "panel.code.assistant.quick.testPrompt";
  }
}
