// panels/chat/logic.ts — 聊天面板纯函数（不触达内核/宿主；测试覆盖见 chat.logic.test.ts）。
// 范围：会话列表合并/筛选、选择器归一（权限预设 / 模型路由 / 智能体预设 / 命令）、错误码分类、
//       @ / slash 触发解析、搜索帧归一与高亮、输入内容组装、导出 Markdown、审批/提问 payload。

import type { QuestionAnswer, QuestionInput } from "@/ui/kit";
import type { JsonObject, JsonValue } from "@/kernel/types";
import { isRecord, rec, str } from "./conversation";
import type {
  AgentPresetView,
  ChatGlobalView,
  ChatMessageView,
  ChatRecordView,
  ClassifiedError,
  CommandDescriptorView,
  CommandExecuteResult,
  ComposerAttachment,
  ContextUsage,
  ConversationFilter,
  ConversationRow,
  ErrorClassKey,
  MentionItemView,
  ModelChoiceView,
  PendingApprovalView,
  PendingQuestionView,
  PermissionCatalogView,
  PermissionOptionView,
  ProjectView,
  PromptContentPart,
  ProviderDefaultsView,
  SearchHitView,
  SearchState,
  SessionSummaryItem,
  SlashItemView,
  TriggerMatch,
} from "./types";

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegInt(value: unknown): number {
  const n = num(value, 0);
  return n > 0 ? Math.trunc(n) : 0;
}

function uniqStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item !== "" && !out.includes(item)) out.push(item);
  }
  return out;
}

// ── 会话列表 ─────────────────────────────────────────────────────────────────

/** session/list 返回 `{items: SessionSummary[]}`（也容忍直接数组）。子代理会话不进侧栏。 */
export function normalizeSessionList(raw: unknown): SessionSummaryItem[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["items"])
      ? raw["items"]
      : [];
  const out: SessionSummaryItem[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!isRecord(item)) continue;
    const sessionId = str(item["sessionId"]) ?? str(item["id"]);
    if (sessionId === null || sessionId === "" || seen.has(sessionId)) continue;
    const origin = str(item["origin"]);
    const parentSessionId = str(item["parentSessionId"]);
    if (origin === "subagent" || parentSessionId !== null) continue;
    const projections = isRecord(item["projections"]) ? item["projections"] : {};
    const values = isRecord(projections["values"]) ? projections["values"] : {};
    seen.add(sessionId);
    out.push({
      sessionId,
      updatedAt: num(item["updatedAt"], 0),
      running: item["running"] === true,
      blank: item["blank"] === true,
      title: str(values["title"]),
      agentPreset: str(item["agentPreset"]) ?? str(values["agentPreset"]),
      origin,
      cwd: str(item["cwd"]),
      parentSessionId,
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt || (a.sessionId < b.sessionId ? -1 : 1));
}

/** chat/listConversations → 记录视图（id 即 sessionId；键名兼容 sessionId）。 */
export function normalizeChatRecords(raw: unknown): ChatRecordView[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["records"])
      ? raw["records"]
      : [];
  const out: ChatRecordView[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]) ?? str(item["sessionId"]);
    if (id === null || id === "") continue;
    out.push({
      id,
      title: str(item["title"]) ?? "",
      pinned: item["pinned"] === true,
      archived: item["archived"] === true,
      project: str(item["project"]),
      agentPreset: str(item["agentPreset"]),
      workMode: str(item["workMode"]),
      updatedAt: str(item["updatedAt"]),
      messageCount: nonNegInt(item["messageCount"]),
    });
  }
  return out;
}

export function normalizeProjects(raw: unknown): ProjectView[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["projects"])
      ? raw["projects"]
      : [];
  const out: ProjectView[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const name = str(item["name"]);
    if (name === null || name === "") continue;
    out.push({
      name,
      order: num(item["order"], Number.MAX_SAFE_INTEGER),
      members: uniqStrings(item["members"]),
    });
  }
  return out.sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function normalizeChatGlobal(raw: unknown): ChatGlobalView {
  const r = rec(raw);
  const active = rec(r["active"]);
  return {
    activeWork: str(active["work"]),
    activeChat: str(active["chat"]),
    pinnedOrder: uniqStrings(r["pinnedOrder"]),
    archivedOrder: uniqStrings(r["archivedOrder"]),
  };
}

/**
 * 合并会话列表：session 原生（标题/时间/运行态/预设）× chat 元数据（置顶/归档/项目/标题）。
 * 排序：置顶在前（按 pinnedOrder）、其余按 updatedAt 降序。
 */
export function mergeConversationRows(
  sessions: readonly SessionSummaryItem[],
  records: readonly ChatRecordView[],
  global: ChatGlobalView
): ConversationRow[] {
  const byId = new Map<string, ChatRecordView>();
  for (const record of records) byId.set(record.id, record);
  const pinIndex = new Map<string, number>();
  global.pinnedOrder.forEach((id, i) => pinIndex.set(id, i));
  const rows: ConversationRow[] = sessions.map((s) => {
    const chat = byId.get(s.sessionId) ?? null;
    const title = (chat?.title ?? "").trim() || (s.title ?? "").trim();
    const pinned = chat?.pinned === true;
    return {
      ...s,
      chat,
      title,
      pinned,
      archived: chat?.archived === true,
      project: chat?.project ?? null,
      pinnedIndex: pinIndex.get(s.sessionId) ?? Number.MAX_SAFE_INTEGER,
      isLegacy: s.sessionId.startsWith("mc-"),
    };
  });
  rows.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && b.pinned && a.pinnedIndex !== b.pinnedIndex)
      return a.pinnedIndex - b.pinnedIndex;
    return (
      b.updatedAt - a.updatedAt ||
      (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0)
    );
  });
  return rows;
}

export const ALL_PROJECTS = "all";
export const NO_PROJECT = "__none__";

/** 侧栏筛选：归档默认隐藏；项目 all/none/名称；标题或 sessionId 子串（大小写不敏感）。 */
export function filterConversationRows(
  rows: readonly ConversationRow[],
  filter: ConversationFilter
): ConversationRow[] {
  const q = filter.query.trim().toLowerCase();
  return rows.filter((row) => {
    if (row.archived && !filter.showArchived) return false;
    if (filter.project === NO_PROJECT) {
      if (row.project !== null) return false;
    } else if (filter.project !== ALL_PROJECTS && row.project !== filter.project) {
      return false;
    }
    if (q === "") return true;
    return row.title.toLowerCase().includes(q) || row.sessionId.toLowerCase().includes(q);
  });
}

/** 侧栏项目筛选项：已登记项目 + 会话里出现但未登记的项目名。 */
export function collectProjectNames(
  rows: readonly ConversationRow[],
  projects: readonly ProjectView[]
): string[] {
  const names: string[] = [];
  for (const p of projects) if (!names.includes(p.name)) names.push(p.name);
  for (const r of rows) {
    if (r.project !== null && r.project !== "" && !names.includes(r.project)) names.push(r.project);
  }
  return names;
}

// ── 选择器归一 ───────────────────────────────────────────────────────────────

export function normalizePermissionCatalog(raw: unknown): PermissionCatalogView {
  const r = rec(raw);
  const list = Array.isArray(r["options"]) ? r["options"] : [];
  const options: PermissionOptionView[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const value = str(item["value"]);
    if (value === null || value === "") continue;
    options.push({
      value,
      name: str(item["name"]) ?? value,
      description: str(item["description"]) ?? "",
    });
  }
  const defaultPreset = str(r["defaultPreset"]) ?? options[0]?.value ?? "";
  return { options, defaultPreset };
}

function reasoningEffortsOf(model: Record<string, unknown>): string[] {
  const raw = model["reasoningEfforts"];
  if (!isRecord(raw)) return [];
  return Object.keys(raw).filter((k) => k !== "" && k !== "off");
}

/**
 * providers/routes.list → 模型选择器选项（每条路由的 models[] 展开为一项）。
 * `providers` 为 llm/listProviders 的 id 列表（null = 未取到，视为全部可用）。
 */
export function normalizeRoutes(
  raw: unknown,
  providers: readonly string[] | null
): ModelChoiceView[] {
  const r = rec(raw);
  const routes = Array.isArray(r["routes"]) ? r["routes"] : Array.isArray(raw) ? raw : [];
  const out: ModelChoiceView[] = [];
  const seen = new Set<string>();
  for (const route of routes) {
    if (!isRecord(route)) continue;
    if (route["enabled"] === false) continue;
    const routeId = str(route["routeId"]) ?? str(route["id"]);
    if (routeId === null || routeId === "") continue;
    const displayName = str(route["displayName"]) ?? routeId;
    const models = Array.isArray(route["models"]) ? route["models"] : [];
    for (const m of models) {
      if (!isRecord(m)) continue;
      const modelId = str(m["id"]);
      if (modelId === null || modelId === "") continue;
      const id = `${routeId}::${modelId}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const modelName = str(m["name"]) ?? modelId;
      out.push({
        id,
        provider: routeId,
        model: modelId,
        label: `${displayName} · ${modelName}`,
        reasoningEfforts: reasoningEffortsOf(m),
        available: providers === null ? true : providers.includes(routeId),
      });
    }
  }
  return out;
}

export function normalizeProviderDefaults(raw: unknown): ProviderDefaultsView {
  const r = rec(raw);
  const d = isRecord(r["defaults"]) ? r["defaults"] : r;
  return {
    defaultRoute: str(d["defaultRoute"]),
    defaultModel: str(d["defaultModel"]),
    reasoningEffort: str(d["reasoningEffort"]),
  };
}

export function normalizeAgentPresets(raw: unknown): AgentPresetView[] {
  const r = rec(raw);
  const list = Array.isArray(r["presets"]) ? r["presets"] : Array.isArray(raw) ? raw : [];
  const out: AgentPresetView[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === null || id === "") continue;
    out.push({
      id,
      name: str(item["name"]) ?? id,
      isDefault: item["isDefault"] === true,
      description: str(item["description"]) ?? "",
    });
  }
  return out;
}

export function normalizeProviderIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id !== null && id !== "") out.push(id);
  }
  return out;
}

export function normalizeCommandList(raw: unknown): CommandDescriptorView[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: CommandDescriptorView[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const name = str(item["name"]);
    if (name === null || name === "") continue;
    const input = rec(item["input"]);
    out.push({
      name,
      description: str(item["description"]) ?? "",
      hint: str(input["hint"]),
      acceptsAttachments: input["attachments"] === true,
    });
  }
  return out;
}

export function normalizeCommandExecuteResult(raw: unknown): CommandExecuteResult {
  const r = rec(raw);
  const result = isRecord(r["result"]) ? r["result"] : r;
  return {
    commandId: str(r["commandId"]) ?? "",
    kind: result["kind"] === "error" ? "error" : "success",
    text: str(result["text"]) ?? "",
  };
}

/** 模型 id：`${provider}::${model}`；解析失败返回 null。 */
export function parseModelChoiceId(id: string): { provider: string; model: string } | null {
  const idx = id.indexOf("::");
  if (idx <= 0) return null;
  const provider = id.slice(0, idx);
  const model = id.slice(idx + 2);
  if (provider === "" || model === "") return null;
  return { provider, model };
}

export function modelChoiceId(provider: string, model: string): string {
  return `${provider}::${model}`;
}

export function reasoningLabelKey(level: string): string {
  switch (level.toLowerCase()) {
    case "low":
    case "minimal":
      return "panel.chat.header.reasoningLow";
    case "medium":
    case "mid":
      return "panel.chat.header.reasoningMedium";
    case "high":
    case "max":
      return "panel.chat.header.reasoningHigh";
    default:
      return "panel.chat.header.reasoningDefault";
  }
}

// ── 错误码分类 ───────────────────────────────────────────────────────────────

interface ErrorShape {
  code: string;
  message: string;
  status: number | null;
}

export function errorShape(err: unknown): ErrorShape {
  if (isRecord(err)) {
    const code = str(err["code"]) ?? "";
    const message = str(err["message"]) ?? "";
    const details = isRecord(err["details"]) ? err["details"] : {};
    const status = numOrNull(err["status"]) ?? numOrNull(details["status"]);
    return { code, message, status };
  }
  if (err instanceof Error) {
    const codeRec = err as unknown as Record<string, unknown>;
    return { code: str(codeRec["code"]) ?? "", message: err.message, status: null };
  }
  if (typeof err === "string") return { code: "", message: err, status: null };
  return { code: "", message: "", status: null };
}

function classKeyOf(code: string, status: number | null): ErrorClassKey {
  // 归一错误码：大小写不敏感，`-` `/` 空格等分隔符统一为 `_`（如 llm/no-model → LLM_NO_MODEL）。
  const c = code.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  if (
    c.includes("MISSING_CREDENTIAL") ||
    c.includes("NO_CREDENTIAL") ||
    c.includes("CREDENTIAL_MISSING") ||
    c.includes("MISSING_API_KEY")
  ) {
    return "MISSING_CREDENTIAL";
  }
  if (
    c.includes("NO_MODEL") ||
    c.includes("MODEL_UNAVAILABLE") ||
    c.includes("MODEL_NOT_FOUND") ||
    c.includes("NO_DEFAULT_MODEL") ||
    c.includes("UNKNOWN_MODEL") ||
    c.includes("MODEL_NOT_CONFIGURED") ||
    c.includes("NO_ADAPTER")
  ) {
    return "NO_MODEL";
  }
  if (
    c.includes("RATE_LIMIT") ||
    c.includes("RATE_LIMITED") ||
    c.includes("TOO_MANY_REQUESTS") ||
    status === 429
  ) {
    return "RATE_LIMIT";
  }
  if (
    c.includes("SCHEMA_TOO_NEW") ||
    c.includes("FORMAT_TOO_NEW") ||
    c.includes("SESSION_FORMAT_TOO_NEW") ||
    c.includes("UNSUPPORTED_FORMAT_VERSION") ||
    c.includes("TOO_NEW")
  ) {
    return "SCHEMA_TOO_NEW";
  }
  if (
    c.includes("CONTEXT_WINDOW") ||
    c.includes("CONTEXT_LENGTH") ||
    c.includes("CONTEXT_OVERFLOW")
  ) {
    return "CONTEXT_WINDOW_EXCEEDED";
  }
  if (c.includes("PROVIDER_UNAVAILABLE") || c.includes("PROVIDER_DOWN") || status === 503) {
    return "PROVIDER_UNAVAILABLE";
  }
  if (c.includes("STORAGE_READONLY") || c.includes("READONLY") || c.includes("READ_ONLY")) {
    return "STORAGE_READONLY";
  }
  return "UNKNOWN";
}

function isSessionNotFound(code: string): boolean {
  return code.toUpperCase().replace(/[^A-Z0-9]+/g, "_") === "SESSION_NOT_FOUND";
}

const ERROR_ACTION: Record<ErrorClassKey, ClassifiedError["action"]> = {
  MISSING_CREDENTIAL: "models",
  NO_MODEL: "models",
  RATE_LIMIT: "retry",
  SCHEMA_TOO_NEW: "none",
  CONTEXT_WINDOW_EXCEEDED: "retry",
  PROVIDER_UNAVAILABLE: "retry",
  STORAGE_READONLY: "none",
  UNKNOWN: "retry",
};

/** 内核/模型错误 → UI 行为分类（文案 key + 动作 + 是否只读）。 */
export function classifyError(err: unknown): ClassifiedError {
  const shape = errorShape(err);
  const key = classKeyOf(shape.code, shape.status);
  if (key === "UNKNOWN" && isSessionNotFound(shape.code)) {
    return {
      key,
      code: shape.code,
      message: shape.message,
      titleKey: "panel.chat.conv.notFound",
      descKey: "panel.chat.err.UNKNOWN.desc",
      action: "retry",
      readOnly: false,
    };
  }
  return {
    key,
    code: shape.code,
    message: shape.message,
    titleKey: `panel.chat.err.${key}.title`,
    descKey: `panel.chat.err.${key}.desc`,
    action: ERROR_ACTION[key],
    readOnly: key === "SCHEMA_TOO_NEW",
  };
}

/** turn/end reason.error（LlmFailure）→ 分类。 */
export function classifyLlmFailure(failure: unknown, fallbackMessage = ""): ClassifiedError {
  const r = rec(failure);
  return classifyError({
    code: str(r["code"]) ?? "",
    message: str(r["message"]) ?? fallbackMessage,
    status: numOrNull(r["status"]),
  });
}

/** 任意错误 → 单行可展示文本。 */
export function describeError(err: unknown): string {
  const shape = errorShape(err);
  if (shape.code !== "" && shape.message !== "") return `${shape.code}: ${shape.message}`;
  if (shape.message !== "") return shape.message;
  if (shape.code !== "") return shape.code;
  return "";
}

// ── @ 引用 / slash 命令输入解析 ──────────────────────────────────────────────

/** 光标/文本末尾的触发词：`@` 任意位置（空白分隔）；`/` 仅整段开头且尚无空白。 */
export function activeTrigger(text: string, trigger: "@" | "/"): TriggerMatch | null {
  if (trigger === "/") {
    if (!text.startsWith("/")) return null;
    if (/\s/.test(text)) return null;
    return { trigger, query: text.slice(1), start: 0, end: text.length };
  }
  if (text === "" || /\s$/.test(text)) return null;
  const match = /(^|\s)(@[^\s]*)$/.exec(text);
  if (match === null) return null;
  const token = match[2] ?? "";
  const start = text.length - token.length;
  return { trigger, query: token.slice(1), start, end: text.length };
}

/** 用选中项替换触发词（后面补一个空格；保留其后的文本）。 */
export function applyTriggerText(text: string, match: TriggerMatch, insertText: string): string {
  const before = text.slice(0, match.start);
  const after = text.slice(match.end).replace(/^\s+/, "");
  return `${before}${insertText} ${after}`;
}

export interface ParsedSlashCommand {
  name: string;
  args: string;
  raw: string;
}

/** `/name args…` 解析；不是命令返回 null。 */
export function parseSlashCommand(text: string): ParsedSlashCommand | null {
  const trimmed = text.trim();
  const m = /^\/([A-Za-z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (m === null) return null;
  const name = m[1] ?? "";
  if (name === "") return null;
  return { name, args: (m[2] ?? "").trim(), raw: trimmed };
}

/** 构造 @ 引用弹窗条目（保留来源 kind 标签）。 */
export function toMentionItem(
  id: string,
  kind: string,
  title: string,
  subtitle: string
): MentionItemView {
  return { id, kind, title, subtitle, insertText: `@${title}` };
}

/** 构造 slash 弹窗条目（dsh 会话命令）。 */
export function toSlashItems(commands: readonly CommandDescriptorView[]): SlashItemView[] {
  return commands.map((c) => ({
    id: `dsh:${c.name}`,
    title: `/${c.name}`,
    description: c.description !== "" ? c.description : (c.hint ?? ""),
    source: "dsh" as const,
    needsInput: c.hint !== null && c.hint !== "" ? true : false,
  }));
}

export function filterSlashItems(items: readonly SlashItemView[], query: string): SlashItemView[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [...items];
  return items.filter(
    (item) => item.title.toLowerCase().includes(q) || item.description.toLowerCase().includes(q)
  );
}

// ── 搜索 ─────────────────────────────────────────────────────────────────────

export function normalizeSearchHit(raw: unknown, fallbackSessionId = ""): SearchHitView | null {
  if (!isRecord(raw)) return null;
  const sessionId = str(raw["sessionId"]) ?? fallbackSessionId;
  if (sessionId === "") return null;
  const ranges: SearchHitView["highlights"] = [];
  if (Array.isArray(raw["highlights"])) {
    for (const h of raw["highlights"]) {
      if (!isRecord(h)) continue;
      const start = numOrNull(h["start"]);
      const end = numOrNull(h["end"]);
      if (start !== null && end !== null && end > start && start >= 0) ranges.push({ start, end });
    }
  }
  return {
    sessionId,
    title: str(raw["title"]),
    field: str(raw["field"]) ?? "other",
    snippet: str(raw["snippet"]) ?? "",
    highlights: ranges,
  };
}

export interface SearchFrameView {
  type: "matches" | "done" | "other";
  hits: SearchHitView[];
  hasMore: boolean;
  available: boolean;
  complete: boolean;
  progress: string | null;
}

export function normalizeSearchFrame(raw: unknown): SearchFrameView {
  const r = rec(raw);
  const type = str(r["type"]);
  if (type === "matches") {
    const items = Array.isArray(r["items"]) ? r["items"] : [];
    const hits: SearchHitView[] = [];
    for (const item of items) {
      const hit = normalizeSearchHit(item);
      if (hit !== null) hits.push(hit);
    }
    return {
      type: "matches",
      hits,
      hasMore: r["hasMore"] === true,
      available: true,
      complete: false,
      progress: null,
    };
  }
  if (type === "done") {
    const progress = isRecord(r["progress"]) ? str(r["progress"]["state"]) : null;
    return {
      type: "done",
      hits: [],
      hasMore: r["hasMore"] === true,
      available: r["available"] !== false,
      complete: r["complete"] !== false,
      progress,
    };
  }
  return {
    type: "other",
    hits: [],
    hasMore: false,
    available: true,
    complete: false,
    progress: null,
  };
}

/** 把补丁归约进搜索状态（hook 的 stream 循环用）。 */
export function applySearchFrame(state: SearchState, frame: unknown): SearchState {
  const f = normalizeSearchFrame(frame);
  if (f.type === "matches") {
    return { ...state, status: "searching", hits: [...state.hits, ...f.hits], hasMore: f.hasMore };
  }
  if (f.type === "done") {
    return {
      ...state,
      status: "ready",
      hasMore: f.hasMore,
      available: f.available,
      complete: f.complete,
    };
  }
  return state;
}

export interface TextSegment {
  text: string;
  mark: boolean;
}

/** 按服务端高亮区间切段（越界/重叠安全合并）。 */
export function applyHighlights(
  text: string,
  ranges: readonly { start: number; end: number }[]
): TextSegment[] {
  if (text === "") return [];
  const clean = ranges
    .map((r) => ({
      start: Math.max(0, Math.min(text.length, Math.trunc(r.start))),
      end: Math.max(0, Math.min(text.length, Math.trunc(r.end))),
    }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const r of clean) {
    const last = merged[merged.length - 1];
    if (last !== undefined && r.start <= last.end) {
      if (r.end > last.end) last.end = r.end;
    } else {
      merged.push({ ...r });
    }
  }
  const out: TextSegment[] = [];
  let pos = 0;
  for (const r of merged) {
    if (r.start > pos) out.push({ text: text.slice(pos, r.start), mark: false });
    out.push({ text: text.slice(r.start, r.end), mark: true });
    pos = r.end;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), mark: false });
  return out;
}

/** 查询词高亮（大小写不敏感，全部出现）。 */
export function highlightQuery(text: string, query: string): TextSegment[] {
  if (text === "") return [];
  const q = query.trim();
  if (q === "") return [{ text, mark: false }];
  const ranges: Array<{ start: number; end: number }> = [];
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  let from = 0;
  for (;;) {
    const idx = lower.indexOf(needle, from);
    if (idx < 0) break;
    ranges.push({ start: idx, end: idx + needle.length });
    from = idx + needle.length;
    if (from >= lower.length) break;
  }
  if (ranges.length === 0) return [{ text, mark: false }];
  return applyHighlights(text, ranges);
}

/** 当前会话里命中查询词的可见消息条数（高亮条用）。 */
export function countQueryMatches(messages: readonly ChatMessageView[], query: string): number {
  const q = query.trim().toLowerCase();
  if (q === "") return 0;
  let count = 0;
  for (const m of messages) {
    if (m.hidden) continue;
    let hit = false;
    for (const b of m.blocks) {
      if (b.type === "text" || b.type === "reasoning") {
        if (b.text.toLowerCase().includes(q)) {
          hit = true;
          break;
        }
      }
    }
    if (hit) count += 1;
  }
  return count;
}

// ── 输入内容组装 / 附件 ─────────────────────────────────────────────────────

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/** 文件路径 → 受支持的图片 MIME（session/prompt image 块只收 png/jpeg/webp/gif）。 */
export function mimeTypeForImageName(name: string): string | null {
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  return IMAGE_MIME[ext] ?? null;
}

export function fileBaseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunk));
    let part = "";
    for (let j = 0; j < slice.length; j += 1) part += String.fromCharCode(slice[j] ?? 0);
    binary += part;
  }
  if (typeof globalThis.btoa !== "function") return "";
  return globalThis.btoa(binary);
}

/**
 * 组装 session/prompt 的 content 数组：
 *   · 文本 → text 块（空文本不产生块）；
 *   · 图片附件（已读取 base64）→ image 块；
 *   · 文本文件附件 → 以 `[附件: name]\n内容` 的 text 块内联（0.6.0 不产生 attachment receipt）。
 */
export function buildPromptContent(
  text: string,
  attachments: readonly ComposerAttachment[] = []
): PromptContentPart[] {
  const parts: PromptContentPart[] = [];
  if (text.trim() !== "") parts.push({ type: "text", text });
  for (const att of attachments) {
    if (att.status !== "ready") continue;
    if (att.kind === "image" && att.dataBase64 !== null && att.mediaType !== null) {
      parts.push({ type: "image", mediaType: att.mediaType, data: att.dataBase64, name: att.name });
    } else if (att.kind === "file" && att.text !== null) {
      parts.push({ type: "text", text: `[附件: ${att.name}]\n${att.text}` });
    }
  }
  return parts;
}

// ── 审批 / 提问（$events waterfall）──────────────────────────────────────────

/** 构造 `$events/result` 的 args（= RemoteEventResultPayload 本身，无外层包装键）。 */
export function buildEventResultPayload(
  clientId: string,
  eventId: string,
  value: JsonValue
): JsonObject {
  return {
    clientId,
    eventId,
    outcome: { kind: "result", value },
  };
}

export function buildRejectedEventPayload(clientId: string, eventId: string): JsonObject {
  return {
    clientId,
    eventId,
    outcome: { kind: "next" },
  };
}

/** approval/request 的 request（wire 已去掉 agent/signal）→ PendingApprovalView。 */
export function mapApprovalWaterfall(
  eventId: string,
  agentId: string,
  request: unknown
): PendingApprovalView {
  const r = rec(request);
  return {
    eventId,
    agentId,
    toolName: str(r["toolName"]) ?? "tool",
    callId: str(r["callId"]),
    reason: str(r["reason"]),
    args: r["args"] ?? r["input"] ?? undefined,
    status: "pending",
    error: null,
  };
}

/** approval 结果值（DSH ApprovalOutcome：allowed-once 是唯一放行值）。 */
export function approvalOutcomeValue(decision: "approve" | "deny"): "allowed-once" | "rejected" {
  return decision === "approve" ? "allowed-once" : "rejected";
}

/** 从 `mcp__<serverName>__<tool>` 工具名里拆出 serverName / tool（其它返回 null）。 */
export function parseMcpToolName(toolName: string): { serverName: string; tool: string } | null {
  if (!toolName.startsWith("mcp__")) return null;
  const rest = toolName.slice("mcp__".length);
  const idx = rest.indexOf("__");
  if (idx <= 0 || idx + 2 >= rest.length) return null;
  return { serverName: rest.slice(0, idx), tool: rest.slice(idx + 2) };
}

/** user-questions/request 的 request → QuestionCard 的 QuestionInput[]。 */
export function mapQuestionRequest(request: unknown): QuestionInput[] {
  const r = rec(request);
  const list = Array.isArray(r["questions"]) ? r["questions"] : [];
  const out: QuestionInput[] = [];
  list.forEach((item, index) => {
    if (!isRecord(item)) return;
    const question = str(item["question"]) ?? "";
    if (question === "") return;
    const id = str(item["id"]) ?? `q${index + 1}`;
    const optionsRaw = Array.isArray(item["options"]) ? item["options"] : [];
    const options: NonNullable<QuestionInput["options"]> = [];
    for (const opt of optionsRaw) {
      if (!isRecord(opt)) continue;
      const label = str(opt["label"]) ?? str(opt["value"]);
      if (label === null || label === "") continue;
      const description = str(opt["description"]);
      options.push(
        description !== null ? { value: label, label, description } : { value: label, label }
      );
    }
    const header = str(item["header"]) ?? str(item["detail"]);
    out.push({
      id,
      ...(header !== null ? { header } : {}),
      question,
      ...(options.length > 0 ? { options } : {}),
      multiple: item["multiSelect"] === true,
      allowFreeText: true,
      required: false,
    });
  });
  return out;
}

export function mapQuestionWaterfall(
  eventId: string,
  agentId: string,
  request: unknown
): PendingQuestionView {
  return {
    eventId,
    agentId,
    questions: mapQuestionRequest(request),
    answers: {},
    status: "pending",
    error: null,
  };
}

/** 答案批 → AskUserQuestionAnswer（`{answers:[{id, selected, custom?}]}`）。 */
export function buildQuestionAnswersValue(
  questions: readonly QuestionInput[],
  answers: Record<string, QuestionAnswer>
): JsonObject {
  const items: JsonValue[] = [];
  for (const q of questions) {
    const a = answers[q.id];
    const selected = a === undefined ? [] : [...a.selected];
    const entry: Record<string, JsonValue> = { id: q.id, selected };
    if (a !== undefined && a.freeText !== undefined && a.freeText.trim() !== "") {
      entry["custom"] = a.freeText.trim();
    }
    items.push(entry);
  }
  return { answers: items };
}

export function allQuestionsAnswered(view: PendingQuestionView): boolean {
  return view.questions.length > 0 && view.questions.every((q) => view.answers[q.id] !== undefined);
}

// ── 导出 Markdown ────────────────────────────────────────────────────────────

function roleLabelForExport(role: ChatMessageView["role"]): string {
  switch (role) {
    case "user":
      return "你";
    case "assistant":
      return "助手";
    case "tool":
      return "工具";
    case "command":
      return "命令";
    default:
      return "系统";
  }
}

function truncateExport(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** 会话 → Markdown（隐藏注入不进导出；推理折叠；工具调用列一行摘要）。 */
export function exportConversationMarkdown(
  title: string,
  messages: readonly ChatMessageView[],
  toolCalls: Record<string, { name: string; status: string; result: string | null }> = {}
): string {
  const lines: string[] = [`# ${title.trim() !== "" ? title.trim() : "Chat"}`, ""];
  for (const m of messages) {
    if (m.hidden) continue;
    lines.push(`## ${roleLabelForExport(m.role)}`, "");
    for (const b of m.blocks) {
      if (b.type === "text") {
        lines.push(b.text, "");
      } else if (b.type === "reasoning") {
        lines.push("<details><summary>思考过程</summary>", "", b.text, "", "</details>", "");
      } else if (b.type === "image") {
        lines.push(`[图片: ${b.name ?? b.mediaType}]`, "");
      } else if (b.type === "file") {
        lines.push(`[文件: ${b.name}]`, "");
      } else if (b.type === "tool-call") {
        const tc = toolCalls[b.id];
        const name = tc?.name ?? b.id;
        const status = tc?.status ?? "pending";
        const result = tc?.result ?? null;
        lines.push(
          `- 工具 \`${name}\`：${status}${result !== null ? ` — ${truncateExport(result, 200)}` : ""}`,
          ""
        );
      }
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** 导出文件名：`<标题 slug>-<sessionId>.md`。 */
export function safeExportFileName(title: string, sessionId: string): string {
  const slug = title
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const sid = sessionId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 28);
  return `${slug !== "" ? slug : "chat"}-${sid !== "" ? sid : "session"}.md`;
}

// ── 时间 / 杂项 ──────────────────────────────────────────────────────────────

export function newRequestId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c !== undefined && typeof c.randomUUID === "function") return c.randomUUID();
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function formatTimestamp(time: number | null): string {
  if (time === null || !Number.isFinite(time) || time <= 0) return "";
  const d = new Date(time);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 上下文用量条的百分比文本（窗口未知时显示 token 数）。 */
export function usageTexts(usage: ContextUsage): {
  primary: string;
  detail: string;
  percent: string | null;
} {
  return {
    primary: usage.usedTokens === null ? "—" : String(usage.usedTokens),
    detail: `${usage.usage.inputTokens} / ${usage.usage.outputTokens} / ${usage.usage.cacheReadTokens} / ${usage.usage.cacheWriteTokens}`,
    percent: usage.percent === null ? null : `${usage.percent}`,
  };
}
