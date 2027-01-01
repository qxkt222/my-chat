// panels/chat/conversation.ts — 会话流归约（纯函数：follow 快照/事件/assistant-stream/投影 → ConversationState）。
// 事件形态依据 DSH 原生实现（sidecar/vendor/@deepseek-ai/dsh-session、dsh-llm、dsh-api-session-controller）：
//   · user/message        data = UserMessage（content: ContentBlock[]，source.kind：user=人类输入，其余为注入）
//   · assistant/message   data = {turn, step, message: AssistantMessage, usage?, interrupted?}
//   · tool/call           data = {turn, step, callId, name, arguments}
//   · tool/result         data = {turn, step, message: ToolResultMessage, error?}（message.content = ContentBlock[]）
//   · compaction/*        start/summary/end/prune
//   · subagent/descriptor data 含 childId/label/mode（另 tool-workflow/agent-start|end 带 childId）
//   · follow 帧           {type:'snapshot', header, projections:{asOfSeq, values}, cursor, records, assistantStream?}
//                         {type:'event', event} / {type:'assistant-stream', frame:{type:'start'|'chunk'|'end', …}}
// 任何未知事件/字段都容忍忽略（不抛错）。

import type {
  ApprovalRecord,
  ChatMessageView,
  CommandRecord,
  CompactionRecord,
  ContextPressureView,
  ContextUsage,
  ConversationState,
  FileBlockView,
  ImageBlockView,
  InjectionRecord,
  LiveBlockView,
  LiveStreamView,
  MessageBlockView,
  ModelSelectionView,
  ProjectionsView,
  ReasoningBlockView,
  SubagentRecord,
  SubagentRunState,
  TextBlockView,
  TokenUsageView,
  ToolCallView,
  ToolStatus,
} from "./types";

// ── 宽容取值 ────────────────────────────────────────────────────────────────

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rec(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function uniqStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item !== "" && !out.includes(item)) out.push(item);
  }
  return out;
}

// ── 空状态 / 投影 ────────────────────────────────────────────────────────────

export function emptyTokenUsage(): TokenUsageView {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  };
}

export function emptyContextPressure(): ContextPressureView {
  return { pressureTokens: null, projectedTokens: null, contextWindow: null };
}

export function emptyProjections(): ProjectionsView {
  return {
    title: null,
    permissions: null,
    agentPreset: null,
    modelSelection: null,
    tokenUsage: emptyTokenUsage(),
    contextPressure: emptyContextPressure(),
  };
}

export function createEmptyConversation(sessionId: string | null): ConversationState {
  return {
    sessionId,
    cwd: null,
    agentPreset: null,
    origin: null,
    title: null,
    messages: [],
    toolCalls: {},
    live: null,
    compactions: [],
    subagents: [],
    approvals: [],
    injections: [],
    commands: [],
    projections: emptyProjections(),
    lastSeq: -1,
    lastTime: null,
    running: false,
    turnError: null,
  };
}

/** tokenUsage 投影视图：{uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens}（也接受 inputTokens 形）。 */
export function normalizeTokenUsage(raw: unknown): TokenUsageView {
  const r = rec(raw);
  const inputTokens = nonNegInt(r["uncachedInputTokens"] ?? r["inputTokens"]);
  const outputTokens = nonNegInt(r["outputTokens"]);
  const cacheReadTokens = nonNegInt(r["cacheReadTokens"]);
  const cacheWriteTokens = nonNegInt(r["cacheWriteTokens"]);
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  };
}

export function normalizeContextPressure(raw: unknown): ContextPressureView {
  const r = rec(raw);
  const window = numOrNull(r["contextWindow"]);
  return {
    pressureTokens: numOrNull(r["pressureTokens"]),
    projectedTokens: numOrNull(r["projectedTokens"]),
    contextWindow: window !== null && window > 0 ? window : null,
  };
}

function normalizeModelSelection(raw: unknown): ModelSelectionView | null {
  const r = rec(raw);
  // 投影视图：{lastUsed, pending}；事件视图：{provider, model, reasoningEffort?}。
  const direct = str(r["provider"]) !== null && str(r["model"]) !== null ? r : null;
  const chosen =
    direct ??
    (isRecord(r["lastUsed"]) ? r["lastUsed"] : isRecord(r["pending"]) ? r["pending"] : null);
  if (chosen === null) return null;
  const provider = str(chosen["provider"]);
  const model = str(chosen["model"]);
  if (provider === null || provider === "" || model === null || model === "") return null;
  return { provider, model, reasoningEffort: str(chosen["reasoningEffort"]) };
}

/** 归一 `projections.values`（session/follow 快照或 session/projections 结果）。 */
export function normalizeProjections(values: unknown): ProjectionsView {
  const v = rec(values);
  const rawPerm = v["permissions"];
  const permissions = isRecord(rawPerm) ? str(rawPerm["currentValue"]) : str(rawPerm);
  const rawPreset = v["agentPreset"];
  const agentPreset = typeof rawPreset === "string" ? rawPreset : null;
  return {
    title: str(v["title"]),
    permissions: permissions !== null && permissions !== "" ? permissions : null,
    agentPreset,
    modelSelection: normalizeModelSelection(v["modelSelection"]),
    tokenUsage: normalizeTokenUsage(v["tokenUsage"]),
    contextPressure: normalizeContextPressure(v["contextPressure"]),
  };
}

/** observeProjections 的 `{type:'projection', seq, changes:[{key, val}]}` → 更新投影。 */
export function applyProjectionFrame(state: ConversationState, frame: unknown): ConversationState {
  if (!isRecord(frame) || frame["type"] !== "projection") return state;
  const changes = Array.isArray(frame["changes"]) ? frame["changes"] : [];
  if (changes.length === 0) return state;
  const next: ProjectionsView = { ...state.projections };
  let touched = false;
  for (const change of changes) {
    if (!isRecord(change)) continue;
    const key = str(change["key"]);
    const val = change["val"];
    if (key === null) continue;
    touched = true;
    switch (key) {
      case "title":
        next.title = str(val);
        break;
      case "permissions":
        next.permissions = isRecord(val) ? str(val["currentValue"]) : str(val);
        break;
      case "agentPreset":
        next.agentPreset = typeof val === "string" ? val : null;
        break;
      case "modelSelection":
        next.modelSelection = normalizeModelSelection(val);
        break;
      case "tokenUsage":
        next.tokenUsage = normalizeTokenUsage(val);
        break;
      case "contextPressure":
        next.contextPressure = normalizeContextPressure(val);
        break;
      default:
        break;
    }
  }
  if (!touched) return state;
  const title = next.title ?? state.title;
  return { ...state, projections: next, title };
}

/** 上下文用量（tokenMeter 投影）：projectedTokens ?? pressureTokens 作分子，contextWindow 作分母。 */
export function computeContextUsage(projections: ProjectionsView): ContextUsage {
  const cp = projections.contextPressure;
  const usage = projections.tokenUsage;
  const usedTokens = cp.projectedTokens ?? cp.pressureTokens ?? null;
  const window = cp.contextWindow;
  let ratio: number | null = null;
  if (usedTokens !== null && window !== null && window > 0) {
    ratio = clamp(usedTokens / window, 0, 1);
  }
  return {
    pressureTokens: cp.pressureTokens,
    projectedTokens: cp.projectedTokens,
    contextWindow: window,
    usedTokens,
    ratio,
    percent: ratio === null ? null : Math.round(ratio * 1000) / 10,
    totalTokens: usage.totalTokens,
    usage,
  };
}

export type UsageTone = "neutral" | "ok" | "warn" | "danger";

export function usageTone(percent: number | null): UsageTone {
  if (percent === null) return "neutral";
  if (percent >= 90) return "danger";
  if (percent >= 70) return "warn";
  return "ok";
}

// ── 内容块映射 ───────────────────────────────────────────────────────────────

interface MappedContent {
  blocks: MessageBlockView[];
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  text: string;
}

function mapContentBlocks(content: unknown): MappedContent {
  const blocks: MessageBlockView[] = [];
  const toolCalls: Array<{ id: string; name: string; arguments: string }> = [];
  const texts: string[] = [];
  if (!Array.isArray(content)) return { blocks, toolCalls, text: "" };
  for (const item of content) {
    if (!isRecord(item)) continue;
    const type = str(item["type"]);
    switch (type) {
      case "text": {
        const text = str(item["text"]) ?? "";
        if (text !== "") {
          const block: TextBlockView = { type: "text", text };
          blocks.push(block);
          texts.push(text);
        }
        break;
      }
      case "reasoning": {
        const text = str(item["text"]) ?? "";
        if (text !== "") {
          const block: ReasoningBlockView = { type: "reasoning", text };
          blocks.push(block);
        }
        break;
      }
      case "tool-call": {
        const id = str(item["id"]) ?? "";
        if (id !== "") {
          const name = str(item["name"]) ?? "tool";
          const args = str(item["arguments"]) ?? "";
          blocks.push({ type: "tool-call", id });
          toolCalls.push({ id, name, arguments: args });
        }
        break;
      }
      case "image": {
        const att = isRecord(item["attachment"]) ? item["attachment"] : {};
        const mediaType = str(att["mediaType"]) ?? str(item["mediaType"]) ?? "image/png";
        const block: ImageBlockView = {
          type: "image",
          mediaType,
          name: str(att["name"]) ?? str(item["name"]),
          data: str(item["data"]),
          attachmentId: str(att["attachmentId"]) ?? str(item["attachmentId"]),
        };
        blocks.push(block);
        break;
      }
      case "file": {
        const att = isRecord(item["attachment"]) ? item["attachment"] : {};
        const name = str(att["name"]) ?? str(item["name"]) ?? "file";
        const block: FileBlockView = {
          type: "file",
          name,
          bytes: numOrNull(att["bytes"]),
          attachmentId: str(att["attachmentId"]) ?? str(item["attachmentId"]),
        };
        blocks.push(block);
        break;
      }
      default:
        break;
    }
  }
  return { blocks, toolCalls, text: texts.join("\n\n") };
}

/** 工具消息的内容块（tool/result 的 message.content）→ 文本。 */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (!isRecord(item)) continue;
    const type = str(item["type"]);
    if (type === "text") {
      const t = str(item["text"]) ?? "";
      if (t !== "") parts.push(t);
    } else if (type === "image") {
      const att = isRecord(item["attachment"]) ? item["attachment"] : {};
      parts.push(`[图片: ${str(att["name"]) ?? str(att["mediaType"]) ?? "image"}]`);
    } else if (type === "file") {
      const att = isRecord(item["attachment"]) ? item["attachment"] : {};
      parts.push(`[文件: ${str(att["name"]) ?? "file"}]`);
    }
  }
  return parts.join("\n");
}

// ── 工具调用状态 ────────────────────────────────────────────────────────────

function normalizeToolStatus(value: unknown): ToolStatus {
  switch (value) {
    case "pending":
    case "running":
    case "success":
    case "error":
    case "denied":
      return value;
    default:
      return "pending";
  }
}

function parseToolArgs(argumentsText: string): unknown {
  const trimmed = argumentsText.trim();
  if (trimmed === "") return "";
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return trimmed;
  }
}

/** 工具参数 → ToolCallCard 的 args（对象原样；非 JSON 包成 { raw }）。 */
export function toolCallArgsView(argumentsText: string): unknown {
  const parsed = parseToolArgs(argumentsText);
  if (typeof parsed === "string") return parsed === "" ? undefined : { raw: parsed };
  return parsed;
}

/** 从参数里提取摘要标题（command/path/query/url/file…），找不到返回 undefined。 */
export function toolCallTitle(_name: string, argumentsText: string): string | undefined {
  const parsed = parseToolArgs(argumentsText);
  if (!isRecord(parsed)) return undefined;
  for (const key of [
    "command",
    "cmd",
    "path",
    "file_path",
    "filePath",
    "file",
    "query",
    "url",
    "pattern",
    "glob",
  ]) {
    const v = parsed[key];
    if (typeof v === "string" && v.trim() !== "") {
      const line = v.split(/\r?\n/)[0] ?? v;
      return line.length > 80 ? `${line.slice(0, 77)}…` : line;
    }
  }
  return undefined;
}

function upsertToolCallMap(
  map: Record<string, ToolCallView>,
  id: string,
  patch: Partial<ToolCallView> & { seq?: number }
): Record<string, ToolCallView> {
  const existing = map[id];
  const base: ToolCallView = existing ?? {
    id,
    name: "tool",
    arguments: "",
    status: "pending",
    result: null,
    error: null,
    seq: patch.seq ?? 0,
    startedAt: null,
    durationMs: null,
  };
  const next: ToolCallView = {
    ...base,
    ...patch,
    id,
    status: normalizeToolStatus(patch.status ?? base.status),
  };
  return { ...map, [id]: next };
}

// ── 持久事件归约 ────────────────────────────────────────────────────────────

export interface RawSessionEvent {
  type: string;
  seq: number;
  time: number;
  data: unknown;
}

export function asRawSessionEvent(value: unknown): RawSessionEvent | null {
  if (!isRecord(value)) return null;
  const type = str(value["type"]);
  if (type === null || type === "") return null;
  return {
    type,
    seq: num(value["seq"], 0),
    time: num(value["time"], 0),
    data: value["data"],
  };
}

function withMessage(messages: ChatMessageView[], message: ChatMessageView): ChatMessageView[] {
  const idx = messages.findIndex((m) => m.id === message.id);
  if (idx < 0) return [...messages, message];
  const copy = messages.slice();
  copy[idx] = message;
  return copy;
}

function applyUserMessage(state: ConversationState, ev: RawSessionEvent): ConversationState {
  const data = rec(ev.data);
  const source = rec(data["source"]);
  const sourceKind = str(source["kind"]) ?? "user";
  const rpcId = str(source["rpcId"]);
  const mapped = mapContentBlocks(data["content"]);
  const hidden = sourceKind !== "user" || (mapped.blocks.length === 0 && mapped.text.trim() === "");
  const id = str(data["id"]) ?? `seq-${ev.seq}`;
  const message: ChatMessageView = {
    id,
    role: "user",
    seq: ev.seq,
    time: ev.time,
    blocks: mapped.blocks,
    hidden,
    streaming: false,
    interrupted: false,
    sourceKind,
    rpcId,
    turn: null,
    error: null,
  };
  let injections = state.injections;
  if (hidden) {
    const summary = mapped.text.replace(/\s+/g, " ").trim().slice(0, 120);
    const injection: InjectionRecord = { seq: ev.seq, kind: sourceKind, summary };
    injections = [...state.injections, injection];
  }
  return {
    ...state,
    messages: withMessage(state.messages, message),
    injections,
    lastSeq: Math.max(state.lastSeq, ev.seq),
    lastTime: ev.time,
  };
}

function applyAssistantMessage(state: ConversationState, ev: RawSessionEvent): ConversationState {
  const data = rec(ev.data);
  const msg = rec(data["message"]);
  const mapped = mapContentBlocks(msg["content"]);
  let toolCalls = state.toolCalls;
  for (const tc of mapped.toolCalls) {
    toolCalls = upsertToolCallMap(toolCalls, tc.id, {
      name: tc.name,
      arguments: tc.arguments,
      seq: ev.seq,
      startedAt: ev.time,
    });
  }
  const blocks: MessageBlockView[] = [...mapped.blocks];
  const id = str(msg["id"]) ?? `seq-${ev.seq}`;
  const interrupted = data["interrupted"] === true;
  if (blocks.length === 0 && !interrupted) {
    return {
      ...state,
      toolCalls,
      live: state.live === null ? null : null,
      lastSeq: Math.max(state.lastSeq, ev.seq),
      lastTime: ev.time,
    };
  }
  const message: ChatMessageView = {
    id,
    role: "assistant",
    seq: ev.seq,
    time: ev.time,
    blocks,
    hidden: false,
    streaming: false,
    interrupted,
    sourceKind: str(rec(msg["source"])["kind"]) ?? "model",
    rpcId: null,
    turn: numOrNull(data["turn"]),
    error: null,
  };
  const existingIdx = state.messages.findIndex((m) => m.id === id);
  let messages: ChatMessageView[];
  if (existingIdx >= 0) {
    messages = withMessage(state.messages, message);
  } else {
    messages = [...state.messages, message];
  }
  return {
    ...state,
    messages,
    toolCalls,
    live: null,
    lastSeq: Math.max(state.lastSeq, ev.seq),
    lastTime: ev.time,
  };
}

function applyToolCall(state: ConversationState, ev: RawSessionEvent): ConversationState {
  const data = rec(ev.data);
  const callId = str(data["callId"]) ?? str(data["id"]);
  if (callId === null || callId === "") return state;
  const name = str(data["name"]) ?? "tool";
  const args = str(data["arguments"]) ?? "";
  const existing = state.toolCalls[callId];
  const status: ToolStatus =
    existing === undefined
      ? "running"
      : existing.status === "pending" || existing.status === "running"
        ? "running"
        : existing.status;
  const toolCalls = upsertToolCallMap(state.toolCalls, callId, {
    name,
    arguments: args,
    status,
    seq: ev.seq,
    // 执行耗时从 tool/call 事件起算（assistant/message 里同 id 的块先到，只作占位）。
    startedAt: ev.time > 0 ? ev.time : (existing?.startedAt ?? null),
  });
  return {
    ...state,
    toolCalls,
    lastSeq: Math.max(state.lastSeq, ev.seq),
    lastTime: ev.time,
  };
}

function looksDenied(text: string): boolean {
  return /\bdenied\b|\brejected\b|not approved|approval (?:denied|rejected)|permission denied/i.test(
    text
  );
}

function applyToolResult(state: ConversationState, ev: RawSessionEvent): ConversationState {
  const data = rec(ev.data);
  const msg = rec(data["message"]);
  const callId = str(msg["toolCallId"]) ?? str(data["callId"]);
  const text = contentText(msg["content"]);
  const errorRec = isRecord(data["error"]) ? data["error"] : null;
  const isError = msg["isError"] === true || errorRec !== null;
  const errorText = errorRec
    ? (str(errorRec["reason"]) ??
      str(errorRec["message"]) ??
      str(errorRec["code"]) ??
      str(errorRec["name"]) ??
      "error")
    : isError
      ? text || "error"
      : null;
  const status: ToolStatus = isError
    ? looksDenied(`${errorText ?? ""} ${text}`)
      ? "denied"
      : "error"
    : "success";
  if (callId === null || callId === "") return state;
  const existing = state.toolCalls[callId];
  const startedAt = existing?.startedAt ?? null;
  const durationMs = startedAt !== null && ev.time > 0 ? Math.max(0, ev.time - startedAt) : null;
  const toolCalls = upsertToolCallMap(state.toolCalls, callId, {
    status,
    result: isError ? null : text,
    error: errorText,
    seq: existing?.seq ?? ev.seq,
    durationMs,
  });
  let messages = state.messages;
  // 工具结果进入消息流：当没有可挂靠的助手消息块（tool-call 块）时，单独成一条工具结果消息。
  const referenced = messages.some(
    (m) => m.role === "assistant" && m.blocks.some((b) => b.type === "tool-call" && b.id === callId)
  );
  if (!referenced) {
    const toolMessage: ChatMessageView = {
      id: `tool-result-${callId}`,
      role: "tool",
      seq: ev.seq,
      time: ev.time,
      blocks: [{ type: "text", text: isError ? (errorText ?? "error") : text }],
      hidden: false,
      streaming: false,
      interrupted: false,
      sourceKind: "tool-result",
      rpcId: null,
      turn: numOrNull(data["turn"]),
      error: isError ? (errorText ?? "error") : null,
    };
    messages = withMessage(messages, toolMessage);
  }
  return {
    ...state,
    toolCalls,
    messages,
    lastSeq: Math.max(state.lastSeq, ev.seq),
    lastTime: ev.time,
  };
}

function applyCompaction(state: ConversationState, ev: RawSessionEvent): ConversationState {
  const data = rec(ev.data);
  const compactionId = str(data["compactionId"]) ?? `compaction-${ev.seq}`;
  const existing = state.compactions.find((c) => c.id === compactionId && c.kind === "compaction");
  switch (ev.type) {
    case "compaction/start": {
      const entry: CompactionRecord = {
        kind: "compaction",
        id: compactionId,
        seq: ev.seq,
        state: "running",
        summary: "",
        shadowedCount: 0,
        shadowedTokens: 0,
        error: null,
        model: null,
      };
      return {
        ...state,
        compactions: [...state.compactions.filter((c) => c !== existing), entry],
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "compaction/summary": {
      const mapped = mapContentBlocks(data["summary"]);
      const rawOutput = mapContentBlocks(data["rawOutput"]);
      const summary = mapped.text || rawOutput.text;
      const shadowedSeqs = Array.isArray(data["shadowedSeqs"]) ? data["shadowedSeqs"] : [];
      const provider = str(data["provider"]);
      const model = str(data["model"]);
      const entry: CompactionRecord = {
        kind: "compaction",
        id: compactionId,
        seq: existing?.seq ?? ev.seq,
        state: existing?.state ?? "running",
        summary,
        shadowedCount: shadowedSeqs.length,
        shadowedTokens: nonNegInt(data["shadowedTokenCount"]),
        error: existing?.error ?? null,
        model: provider !== null && model !== null ? `${provider}/${model}` : (model ?? provider),
      };
      return {
        ...state,
        compactions: [...state.compactions.filter((c) => c !== existing), entry],
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "compaction/end": {
      const error = str(data["error"]);
      const entry: CompactionRecord = {
        kind: "compaction",
        id: compactionId,
        seq: existing?.seq ?? ev.seq,
        state: error !== null && error !== "" ? "error" : "done",
        summary: existing?.summary ?? "",
        shadowedCount: existing?.shadowedCount ?? 0,
        shadowedTokens: existing?.shadowedTokens ?? 0,
        error: error !== null && error !== "" ? error : null,
        model: existing?.model ?? null,
      };
      return {
        ...state,
        compactions: [...state.compactions.filter((c) => c !== existing), entry],
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "compaction/prune": {
      const shadowedSeqs = Array.isArray(data["shadowedSeqs"]) ? data["shadowedSeqs"] : [];
      const entry: CompactionRecord = {
        kind: "prune",
        id: `prune-${ev.seq}`,
        seq: ev.seq,
        state: "done",
        summary: "",
        shadowedCount: shadowedSeqs.length,
        shadowedTokens: nonNegInt(data["shadowedTokenCount"]),
        error: null,
        model: null,
      };
      return {
        ...state,
        compactions: [...state.compactions, entry],
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    default:
      return state;
  }
}

function upsertSubagent(
  list: SubagentRecord[],
  childId: string,
  patch: Partial<SubagentRecord>
): SubagentRecord[] {
  const idx = list.findIndex((s) => s.childId === childId);
  if (idx < 0) {
    const created: SubagentRecord = {
      childId,
      label: childId.slice(0, 8),
      mode: "unknown",
      provider: null,
      model: null,
      seq: 0,
      time: null,
      state: "unknown",
      ...patch,
    };
    return [...list, created];
  }
  const current = list[idx];
  if (current === undefined) return list;
  const copy = list.slice();
  copy[idx] = { ...current, ...patch };
  return copy;
}

function normalizeSubagentState(value: unknown): SubagentRunState {
  return value === "running" || value === "completed" || value === "failed" || value === "cancelled"
    ? value
    : "unknown";
}

function applySubagent(state: ConversationState, ev: RawSessionEvent): ConversationState {
  const data = rec(ev.data);
  if (ev.type === "subagent/descriptor") {
    const childId = str(data["childId"]) ?? str(data["childSessionId"]);
    if (childId === null || childId === "") return state;
    const subagents = upsertSubagent(state.subagents, childId, {
      label: str(data["label"]) ?? childId.slice(0, 8),
      mode: str(data["mode"]) ?? "unknown",
      provider: str(data["agentProvider"]),
      model: str(data["agentModel"]),
      seq: ev.seq,
      time: ev.time,
    });
    return { ...state, subagents, lastSeq: Math.max(state.lastSeq, ev.seq), lastTime: ev.time };
  }
  const childId = str(data["childId"]);
  if (childId === null || childId === "") return state;
  if (ev.type === "tool-workflow/agent-start") {
    const subagents = upsertSubagent(state.subagents, childId, {
      label: str(data["label"]) ?? childId.slice(0, 8),
      seq: ev.seq,
      time: ev.time,
      state: "running",
    });
    return { ...state, subagents, lastSeq: Math.max(state.lastSeq, ev.seq), lastTime: ev.time };
  }
  if (ev.type === "tool-workflow/agent-end") {
    const subagents = upsertSubagent(state.subagents, childId, {
      state: normalizeSubagentState(data["outcome"]),
      seq: ev.seq,
      time: ev.time,
    });
    return { ...state, subagents, lastSeq: Math.max(state.lastSeq, ev.seq), lastTime: ev.time };
  }
  return state;
}

function applyCommand(state: ConversationState, ev: RawSessionEvent): ConversationState {
  const data = rec(ev.data);
  if (ev.type === "command/run") {
    const commandId = str(data["commandId"]) ?? `cmd-${ev.seq}`;
    const record: CommandRecord = {
      id: commandId,
      name: str(data["name"]) ?? "command",
      args: str(data["args"]) ?? "",
      status: "running",
      text: "",
      seq: ev.seq,
      time: ev.time,
    };
    const commands = [...state.commands.filter((c) => c.id !== commandId), record];
    return { ...state, commands, lastSeq: Math.max(state.lastSeq, ev.seq), lastTime: ev.time };
  }
  if (ev.type === "command/done") {
    const commandId = str(data["commandId"]) ?? `cmd-${ev.seq}`;
    const kind = data["kind"] === "error" ? "error" : "success";
    const text = str(data["text"]) ?? "";
    const existing = state.commands.find((c) => c.id === commandId);
    const record: CommandRecord = {
      id: commandId,
      name: existing?.name ?? "command",
      args: existing?.args ?? "",
      status: kind,
      text,
      seq: existing?.seq ?? ev.seq,
      time: existing?.time ?? ev.time,
    };
    const commands = [...state.commands.filter((c) => c.id !== commandId), record];
    const display =
      text !== "" ? text : `/${record.name}${record.args !== "" ? " " + record.args : ""}`;
    const message: ChatMessageView = {
      id: `command-${commandId}`,
      role: "command",
      seq: ev.seq,
      time: ev.time,
      blocks: [{ type: "text", text: display }],
      hidden: false,
      streaming: false,
      interrupted: false,
      sourceKind: kind,
      rpcId: null,
      turn: null,
      error: kind === "error" ? display : null,
    };
    return {
      ...state,
      commands,
      messages: withMessage(state.messages, message),
      lastSeq: Math.max(state.lastSeq, ev.seq),
      lastTime: ev.time,
    };
  }
  return state;
}

/** 归约一条持久会话事件（SessionEvent v4）。未知事件原样忽略。 */
export function applyDurableEvent(state: ConversationState, raw: unknown): ConversationState {
  const ev = asRawSessionEvent(raw);
  if (ev === null) return state;
  switch (ev.type) {
    case "user/message":
      return applyUserMessage(state, ev);
    case "assistant/message":
      return applyAssistantMessage(state, ev);
    case "tool/call":
      return applyToolCall(state, ev);
    case "tool/result":
      return applyToolResult(state, ev);
    case "compaction/start":
    case "compaction/summary":
    case "compaction/end":
    case "compaction/prune":
      return applyCompaction(state, ev);
    case "subagent/descriptor":
    case "tool-workflow/agent-start":
    case "tool-workflow/agent-end":
      return applySubagent(state, ev);
    case "command/run":
    case "command/done":
      return applyCommand(state, ev);
    case "turn/start":
      // 新回合开始：清掉上一条可能残留的流式缓冲。
      return {
        ...state,
        running: true,
        turnError: null,
        live: null,
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    case "turn/end": {
      const data = rec(ev.data);
      const reason = rec(data["reason"]);
      const kind = str(reason["kind"]);
      let turnError: { code: string; message: string } | null = null;
      if (kind === "error") {
        const failure = rec(reason["error"]);
        turnError = {
          code: str(failure["code"]) ?? "",
          message: str(failure["message"]) ?? "",
        };
      }
      return {
        ...state,
        running: false,
        live: null,
        turnError,
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "session/title": {
      const data = rec(ev.data);
      const title = str(data["title"]);
      if (title === null) return state;
      return {
        ...state,
        title,
        projections: { ...state.projections, title },
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "permission/preset": {
      const preset = str(rec(ev.data)["preset"]);
      if (preset === null) return state;
      return {
        ...state,
        projections: { ...state.projections, permissions: preset },
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "model/selection": {
      const selection = normalizeModelSelection(ev.data);
      if (selection === null) return state;
      return {
        ...state,
        projections: { ...state.projections, modelSelection: selection },
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "agent-preset/selected": {
      const preset = str(rec(ev.data)["agentPreset"]);
      if (preset === null) return state;
      return {
        ...state,
        agentPreset: preset,
        projections: { ...state.projections, agentPreset: preset },
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "approval/asked": {
      const data = rec(ev.data);
      const id = str(data["id"]) ?? `approval-${ev.seq}`;
      const record: ApprovalRecord = {
        id,
        seq: ev.seq,
        toolName: str(data["toolName"]) ?? "tool",
        decision: "pending",
      };
      const approvals = [...state.approvals.filter((a) => a.id !== id), record];
      const callId = str(data["callId"]);
      let toolCalls = state.toolCalls;
      if (callId !== null && state.toolCalls[callId] !== undefined) {
        toolCalls = upsertToolCallMap(toolCalls, callId, { status: "pending" });
      }
      return {
        ...state,
        approvals,
        toolCalls,
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "approval/decided": {
      const data = rec(ev.data);
      const id = str(data["id"]) ?? "";
      const outcome = str(data["outcome"]) ?? "";
      if (id === "") return state;
      const approvals = state.approvals.map((a) => (a.id === id ? { ...a, decision: outcome } : a));
      return { ...state, approvals, lastSeq: Math.max(state.lastSeq, ev.seq), lastTime: ev.time };
    }
    case "request/context": {
      const data = rec(ev.data);
      const window = numOrNull(data["contextWindow"]);
      if (window === null || window <= 0) return state;
      return {
        ...state,
        projections: {
          ...state.projections,
          contextPressure: { ...state.projections.contextPressure, contextWindow: window },
        },
        lastSeq: Math.max(state.lastSeq, ev.seq),
        lastTime: ev.time,
      };
    }
    case "assistant/attempt":
    case "step/start":
    case "step/end":
    case "request/header":
      return { ...state, lastSeq: Math.max(state.lastSeq, ev.seq), lastTime: ev.time };
    default:
      return state;
  }
}

// ── 实时助手流（assistant-stream 帧）────────────────────────────────────────

const MAX_LIVE_INDEX = 4096;

function liveKindOf(blockType: string | null): LiveBlockView["kind"] {
  if (blockType === "text" || blockType === "reasoning" || blockType === "tool-call")
    return blockType;
  return "other";
}

function ensureLiveBlock(
  blocks: LiveBlockView[],
  index: number,
  kind: LiveBlockView["kind"]
): LiveBlockView[] {
  if (index < 0 || index > MAX_LIVE_INDEX) return blocks;
  const next = blocks.slice();
  while (next.length <= index)
    next.push({ kind: "other", text: "", id: "", name: "", arguments: "" });
  const current = next[index];
  if (current !== undefined && current.kind === "other" && kind !== "other") {
    next[index] = { ...current, kind };
  }
  return next;
}

/** 把一条 StreamChunk（text-delta / reasoning-delta / tool-call-delta / block-start / block-end…）折叠进 live。 */
export function applyChunkToLive(live: LiveStreamView, chunk: unknown): LiveStreamView {
  if (!isRecord(chunk)) return live;
  const type = str(chunk["type"]);
  const index = num(chunk["index"], -1);
  if (type === "block-start") {
    const kind = liveKindOf(str(chunk["blockType"]));
    return { ...live, blocks: ensureLiveBlock(live.blocks, index, kind) };
  }
  if (type === "text-delta") {
    const delta = str(chunk["text"]) ?? "";
    if (delta === "") return live;
    const blocks = ensureLiveBlock(live.blocks, index, "text");
    const block = blocks[index];
    if (block === undefined) return live;
    const copy = blocks.slice();
    copy[index] = { ...block, kind: "text", text: block.text + delta };
    return { ...live, blocks: copy };
  }
  if (type === "reasoning-delta") {
    const delta = str(chunk["text"]) ?? "";
    if (delta === "") return live;
    const blocks = ensureLiveBlock(live.blocks, index, "reasoning");
    const block = blocks[index];
    if (block === undefined) return live;
    const copy = blocks.slice();
    copy[index] = { ...block, kind: "reasoning", text: block.text + delta };
    return { ...live, blocks: copy };
  }
  if (type === "tool-call-delta") {
    const blocks = ensureLiveBlock(live.blocks, index, "tool-call");
    const block = blocks[index];
    if (block === undefined) return live;
    const copy = blocks.slice();
    copy[index] = {
      ...block,
      kind: "tool-call",
      id: str(chunk["id"]) ?? block.id,
      name: str(chunk["name"]) ?? block.name,
      arguments: block.arguments + (str(chunk["argumentsDelta"]) ?? ""),
    };
    return { ...live, blocks: copy };
  }
  if (type === "block-end") {
    const finalBlock = rec(chunk["block"]);
    const kind = liveKindOf(str(finalBlock["type"]));
    const blocks = ensureLiveBlock(live.blocks, index, kind);
    const block = blocks[index];
    if (block === undefined) return live;
    const copy = blocks.slice();
    if (kind === "text" || kind === "reasoning") {
      copy[index] = { ...block, kind, text: str(finalBlock["text"]) ?? block.text };
    } else if (kind === "tool-call") {
      copy[index] = {
        ...block,
        kind,
        id: str(finalBlock["id"]) ?? block.id,
        name: str(finalBlock["name"]) ?? block.name,
        arguments: str(finalBlock["arguments"]) ?? block.arguments,
      };
    }
    return { ...live, blocks: copy };
  }
  return live;
}

/** 归约 follow 的 `{type:'assistant-stream', frame}`。 */
export function applyAssistantStreamFrame(
  state: ConversationState,
  frame: unknown
): ConversationState {
  if (!isRecord(frame)) return state;
  const type = str(frame["type"]);
  if (type === "start") {
    const live: LiveStreamView = {
      attemptId: str(frame["attemptId"]) ?? "live",
      turn: num(frame["turn"], 0),
      step: num(frame["step"], 0),
      startedAfterSeq: num(frame["startedAfterSeq"], state.lastSeq),
      blocks: [],
      ended: false,
    };
    return { ...state, live };
  }
  if (type === "chunk") {
    const live = state.live;
    if (live === null) return state;
    const attemptId = str(frame["attemptId"]);
    if (attemptId !== null && attemptId !== live.attemptId) return state;
    return { ...state, live: applyChunkToLive(live, frame["chunk"]) };
  }
  if (type === "end") {
    const live = state.live;
    if (live === null) return state;
    const attemptId = str(frame["attemptId"]);
    if (attemptId !== null && attemptId !== live.attemptId) return state;
    return { ...state, live: null };
  }
  return state;
}

/** 快照里的 assistantStream 基线：`{revision, activeAttempt?:{attemptId, startedAfterSeq, turn, step, stream:[{time, chunk}]}}`。 */
export function applyStreamBaseline(
  state: ConversationState,
  baseline: unknown
): ConversationState {
  const b = rec(baseline);
  const active = b["activeAttempt"];
  if (!isRecord(active)) return { ...state, live: null };
  let live: LiveStreamView = {
    attemptId: str(active["attemptId"]) ?? "live",
    turn: num(active["turn"], 0),
    step: num(active["step"], 0),
    startedAfterSeq: num(active["startedAfterSeq"], state.lastSeq),
    blocks: [],
    ended: false,
  };
  const stream = Array.isArray(active["stream"]) ? active["stream"] : [];
  for (const item of stream) {
    if (!isRecord(item)) continue;
    live = applyChunkToLive(live, item["chunk"]);
  }
  return { ...state, live };
}

/** snapshot 帧判定（hook 用来切换「加载中 → 就绪」）。 */
export function isSnapshotFrame(frame: unknown): boolean {
  return isRecord(frame) && frame["type"] === "snapshot";
}

/** follow 流帧总入口：snapshot / event / assistant-stream。 */
export function applyFollowFrame(
  state: ConversationState,
  frame: unknown,
  sessionIdOverride?: string | null
): ConversationState {
  if (!isRecord(frame)) return state;
  const type = str(frame["type"]);
  if (type === "snapshot") {
    const header = rec(frame["header"]);
    const headerId = str(header["id"]);
    const sessionId = sessionIdOverride ?? headerId ?? str(frame["sessionId"]) ?? state.sessionId;
    let next: ConversationState = {
      ...createEmptyConversation(sessionId),
      cwd: str(header["cwd"]),
      agentPreset: str(header["agentPreset"]),
      origin: str(header["origin"]),
    };
    const projBlock = rec(frame["projections"]);
    const values = isRecord(projBlock["values"]) ? projBlock["values"] : projBlock;
    next = { ...next, projections: normalizeProjections(values) };
    next = {
      ...next,
      title: next.projections.title,
      agentPreset: next.projections.agentPreset ?? next.agentPreset,
    };
    const records = Array.isArray(frame["records"]) ? frame["records"] : [];
    for (const record of records) {
      if (!isRecord(record)) continue;
      next = applyDurableEvent(next, record["event"]);
    }
    const cursor = num(frame["cursor"], -1);
    if (cursor > next.lastSeq) next = { ...next, lastSeq: cursor };
    if (frame["assistantStream"] !== undefined)
      next = applyStreamBaseline(next, frame["assistantStream"]);
    return next;
  }
  if (type === "event") {
    return applyDurableEvent(state, frame["event"]);
  }
  if (type === "assistant-stream") {
    return applyAssistantStreamFrame(state, frame["frame"]);
  }
  return state;
}

// ── 展示选择器 ───────────────────────────────────────────────────────────────

function liveBlockToRef(block: LiveBlockView, index: number, live: LiveStreamView): string {
  return block.id !== "" ? block.id : `live-${live.attemptId}-${index}`;
}

/** 实时流里的工具调用 → ToolCallView（供渲染时与 state.toolCalls 合并）。 */
export function liveToolCalls(live: LiveStreamView | null): Record<string, ToolCallView> {
  const out: Record<string, ToolCallView> = {};
  if (live === null) return out;
  live.blocks.forEach((block, index) => {
    if (block.kind !== "tool-call") return;
    const id = liveBlockToRef(block, index, live);
    out[id] = {
      id,
      name: block.name !== "" ? block.name : "tool",
      arguments: block.arguments,
      status: "running",
      result: null,
      error: null,
      seq: -1,
      startedAt: null,
      durationMs: null,
    };
  });
  return out;
}

/** 实时流 → 一条流式助手消息（无内容返回 null）。 */
export function liveMessageView(state: ConversationState): ChatMessageView | null {
  const live = state.live;
  if (live === null) return null;
  const blocks: MessageBlockView[] = [];
  live.blocks.forEach((block, index) => {
    if (block.kind === "text") {
      if (block.text !== "") blocks.push({ type: "text", text: block.text });
    } else if (block.kind === "reasoning") {
      if (block.text !== "") blocks.push({ type: "reasoning", text: block.text });
    } else if (block.kind === "tool-call") {
      blocks.push({ type: "tool-call", id: liveBlockToRef(block, index, live) });
    }
  });
  if (blocks.length === 0) return null;
  return {
    id: "__live__",
    role: "assistant",
    seq: state.lastSeq + 0.5,
    time: null,
    blocks,
    hidden: false,
    streaming: true,
    interrupted: false,
    sourceKind: "model",
    rpcId: null,
    turn: live.turn,
    error: null,
  };
}

/** 主消息流：可见持久消息 + 实时流式消息（末位）。 */
export function displayMessages(state: ConversationState): ChatMessageView[] {
  const visible = state.messages.filter((m) => !m.hidden);
  const live = liveMessageView(state);
  return live === null ? visible : [...visible, live];
}

export function hiddenMessageCount(state: ConversationState): number {
  return state.messages.reduce((n, m) => n + (m.hidden ? 1 : 0), 0);
}

/** 消息纯文本（text 块拼接；不含 reasoning / 工具结果）。 */
export function messagePlainText(message: ChatMessageView): string {
  const parts: string[] = [];
  for (const block of message.blocks) {
    if (block.type === "text" && block.text !== "") parts.push(block.text);
  }
  return parts.join("\n\n");
}

/** 最后一条人类 user 消息的文本（重新生成用）。 */
export function lastUserPromptText(messages: readonly ChatMessageView[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m === undefined || m.hidden || m.role !== "user") continue;
    const text = messagePlainText(m).trim();
    if (text !== "") return text;
  }
  return null;
}

/** 消息里引用的工具调用 id 集合。 */
export function referencedToolCallIds(messages: readonly ChatMessageView[]): Set<string> {
  const ids = new Set<string>();
  for (const m of messages) {
    for (const b of m.blocks) {
      if (b.type === "tool-call") ids.add(b.id);
    }
  }
  return ids;
}

export function toolCallList(state: ConversationState): ToolCallView[] {
  return Object.values(state.toolCalls).sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : 1));
}

export function orphanToolCalls(state: ConversationState): ToolCallView[] {
  const referenced = referencedToolCallIds(state.messages);
  return toolCallList(state).filter((tc) => !referenced.has(tc.id));
}

/** 把一条已持久消息里的 tool-call 占位解析成完整视图。 */
export function resolveToolCall(
  toolCalls: Record<string, ToolCallView>,
  id: string
): ToolCallView | undefined {
  return toolCalls[id];
}

/** 消息 id 解析（书签键）：持久消息用自身 id；流式/临时消息不可收藏。 */
export function isBookmarkableMessage(message: ChatMessageView): boolean {
  return !message.streaming && message.id !== "__live__" && !message.id.startsWith("tool-");
}

export { clamp, nonNegInt, num, numOrNull, rec, str, uniqStrings };
