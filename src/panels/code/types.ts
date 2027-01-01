// panels/code/types.ts — 代码/终端面板（IDE 工作区）的 UI 领域类型（W9-D）。
// 数据来源：DSH 原生 workspace / workspaceFiles / terminal / job / session / permissionPresets / $events
// + my-chat prefs / providers / llm ns + 宿主 host.fs（保存写入白名单）。wire 形状见 api.ts 与 docs/kernel-namespaces.md §4。

import type { QuestionAnswer, QuestionInput } from "@/ui/kit";

/** 归一后的错误（保留内核错误码，供错误态 UI 展示）。 */
export interface CodeError {
  code: string;
  message: string;
}

// ── 工作区（workspace/follow + 本地默认工作区）──────────────────────────────

export interface RegisteredWorkspace {
  workspaceId: string;
  title: string;
  path: string;
  sessionIds: string[];
  updatedAt: string | null;
}

export interface WorkspaceOption {
  /** 身份键：工作区路径（同一路径只出现一次）。 */
  key: string;
  path: string;
  title: string;
  /** 是否来自 DSH workspace 注册表（false = 本地默认 `<v6>/workspace`）。 */
  registered: boolean;
  workspaceId: string | null;
}

// ── 文件树 / 快速打开 ────────────────────────────────────────────────────────

export type TreeNodeType = "file" | "directory" | "other";

export interface TreeNode {
  /** 相对工作区根的 posix 路径（如 `src/main.ts`）。 */
  rel: string;
  name: string;
  type: TreeNodeType;
  size: number | null;
}

export interface DirState {
  status: "loading" | "ready" | "error";
  entries: TreeNode[];
  truncated: boolean;
  error: CodeError | null;
}

export interface QuickHit {
  rel: string;
  name: string;
}

export interface QuickOpenState {
  query: string;
  status: "idle" | "searching" | "ready" | "error";
  hits: QuickHit[];
  error: CodeError | null;
}

// ── 编辑器标签 ────────────────────────────────────────────────────────────────

export type CodeLanguage =
  "js" | "jsx" | "ts" | "tsx" | "json" | "css" | "html" | "markdown" | "python" | "plain";

export interface ExternalChange {
  /** 外部版本（workspaceFiles 的 version 令牌；删除时为空串）。 */
  version: string;
  absent: boolean;
}

export interface EditorTab {
  /** 绝对路径（唯一 id）。 */
  path: string;
  rel: string;
  name: string;
  language: CodeLanguage;
  status: "loading" | "ready" | "error";
  error: CodeError | null;
  content: string;
  saved: string;
  version: string | null;
  /** 文件超过单页上限或为二进制 → 只读。 */
  readOnly: boolean;
  readOnlyReason: "truncated" | "binary" | null;
  /** 截断时实际显示的行数。 */
  shownLines: number;
  external: ExternalChange | null;
  saving: boolean;
  saveError: CodeError | null;
}

// ── 面板区：终端 / 输出 / 作业 / 变更 ───────────────────────────────────────

export type BottomTab = "terminal" | "output" | "jobs" | "changes";

export interface TerminalInfoView {
  id: string;
  title: string;
  shellName: string | null;
  cwd: string | null;
  cols: number;
  rows: number;
  state: string;
  exitCode: number | null;
  origin: string;
  control: string;
}

export type TerminalStatus = "creating" | "running" | "exited" | "failed" | "closed";

export interface TerminalTab {
  id: string;
  title: string;
  status: TerminalStatus;
  error: CodeError | null;
  info: TerminalInfoView | null;
}

export interface OutputLine {
  id: number;
  at: number;
  level: "info" | "warn" | "error";
  text: string;
}

export type JobStatus = "running" | "stopping" | "completed" | "killed" | "failed" | "unknown";

export interface JobRow {
  id: string;
  kind: string;
  label: string;
  description: string | null;
  owner: string | null;
  status: JobStatus;
  progress: string | null;
  detail: string | null;
  exitCode: number | null;
  startedAt: number | null;
  finishedAt: number | null;
}

export type ChangeKind = "changed" | "saved" | "deleted" | "ai";
export type ChangeSource = "editor" | "ai" | "watch";

export interface ChangeRow {
  /** 绝对路径。 */
  path: string;
  rel: string;
  kind: ChangeKind;
  sources: ChangeSource[];
  at: number;
}

// ── AI 助手（会话侧栏）───────────────────────────────────────────────────────

export interface ApprovalView {
  eventId: string;
  agentId: string;
  toolName: string;
  callId: string | null;
  reason: string | null;
  args: unknown;
  status: "pending" | "busy" | "approved" | "denied";
  error: string | null;
}

export interface QuestionView {
  eventId: string;
  agentId: string;
  questions: QuestionInput[];
  answers: Record<string, QuestionAnswer>;
  status: "pending" | "busy" | "answered";
  error: string | null;
}

/** 写文件类工具调用的变更预览配方（从工具参数里解析）。 */
export type WritePreviewRecipe =
  | { kind: "content"; path: string; content: string }
  | { kind: "replace"; path: string; oldText: string; newText: string }
  | { kind: "append"; path: string; text: string };
