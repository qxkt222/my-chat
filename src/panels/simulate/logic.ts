// panels/simulate/logic.ts — 推演面板纯函数（W8-C）：记录归一、事件日志→消息、回合失败提取、
// 类型预设/分组/过滤、掷骰文本、内联状态解析（手动同步回退）。无 React / 无内核依赖，可直接单测。
//
// 与 kernel-sim（sidecar/plugins/kernel-sim/src/core.ts）保持同一语义：
//   - 记录形状 / 默认值：normalizeSimDefaults、TimelineEntry、stateTable 键值表；
//   - inline 解析：【状态】/【状态表】/【时间线】[里程碑]/[日志]/【当前时间】（复用 src/lib/sim-prompt.ts 的解析器）；
//   - 阈值：LAZY_SYNC_INTERVAL=5、ANCHOR_INTERVAL=10、SUMMARIZE_THRESHOLD=15；
//   - 继续推演 / 时间推进提示词与 CONTINUE_PROMPT / timeStepPrompt 逐字一致（内容，不是界面文案）。

import {
  parseStateTable,
  parseStateText,
  parseTimeLabel,
  parseTimelineLines,
  rollDice,
} from "@/lib/sim-prompt";
import type { DiceResult } from "@/lib/sim-prompt";
import type {
  NewSimDraft,
  SimConfigDraft,
  SimConversation,
  SimDefaults,
  SimError,
  SimErrorInfo,
  SimErrorKind,
  SimMessage,
  SimPacing,
  SimStateMode,
  SimStateUpdate,
  SimTimelineEntry,
  SimTimelineKind,
  SimType,
  TurnFailure,
} from "./types";

// ── 常量（与 kernel-sim core.ts 对齐）────────────────────────────────────────

export const SIM_TYPES: readonly SimType[] = ["story", "sandbox", "tactical"];
export const STATE_MODES: readonly SimStateMode[] = ["text", "table", "none"];
export const PACINGS: readonly SimPacing[] = ["turn", "time", "auto"];
export const STATE_UPDATES: readonly SimStateUpdate[] = ["every", "lazy", "inline"];
export const TIMELINE_KINDS: readonly SimTimelineKind[] = ["event", "log", "milestone"];

/** 惰性状态同步间隔（旧 LAZY_SYNC_INTERVAL）。 */
export const LAZY_SYNC_INTERVAL = 5;
/** 记忆卡摘要阈值（旧 SUMMARIZE_THRESHOLD）。 */
export const SUMMARIZE_THRESHOLD = 15;
/** 漂移回锚阈值（旧 ANCHOR_INTERVAL）。 */
export const ANCHOR_INTERVAL = 10;
/** 自动连续推演轮数上限（1..10）。 */
export const MAX_AUTO_ROUNDS = 10;
export const MIN_AUTO_ROUNDS = 1;

/** 继续推演提示词（与 kernel-sim CONTINUE_PROMPT 逐字一致）。 */
export const CONTINUE_PROMPT =
  "继续推演:基于当前局面自然发展,推进剧情/世界演化。若非战术行动无需掷骰。";
/** 新会话 sessionId 前缀（kernel-migrate `mc-sim-`；kernel-sim 也按此前缀兜底识别）。 */
export const SIM_SESSION_PREFIX = "mc-sim-";
/** agent preset（00-FREEZE §6.1）。 */
export const SIM_AGENT_PRESET = "mychat-sim";
/** 每轮 wait 的阻塞上限（毫秒）；超时后继续轮询，直到 idle / input-required / 被中断。 */
export const WAIT_TIMEOUT_MS = 20_000;
/** session/events 单页最大消息数。 */
export const EVENTS_MAX_MESSAGES = 100;

export const DEFAULT_SIM_DEFAULTS: SimDefaults = {
  type: "story",
  stateMode: "text",
  pacing: "turn",
  stateUpdate: "every",
  autoRounds: 3,
  setup: "",
};

/** 类型预设卡（旧 components/simulation/presets.ts TYPE_PRESETS）。 */
export const TYPE_PRESETS: readonly {
  type: SimType;
  stateMode: SimStateMode;
  pacing: SimPacing;
  stateUpdate: SimStateUpdate;
}[] = [
  { type: "story", stateMode: "text", pacing: "turn", stateUpdate: "every" },
  { type: "sandbox", stateMode: "text", pacing: "time", stateUpdate: "lazy" },
  { type: "tactical", stateMode: "table", pacing: "turn", stateUpdate: "every" },
];

export const DICE_OPTIONS: readonly string[] = ["D100", "D20", "D12", "D10", "D8", "D6", "D4"];

/** 时间推进提示词（与 kernel-sim timeStepPrompt 逐字一致）。 */
export function timeStepPrompt(duration: string): string {
  return `【时间推进】经过 ${duration.trim()},请推演此间发生的事件,并更新当前时间。`;
}

// ── 基础守卫 ────────────────────────────────────────────────────────────────

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asCount(value: unknown): number {
  return Math.max(0, Math.floor(asNumber(value, 0)));
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** 自动轮数钳到 1..10（非数字回落 3，与 normalizeSimDefaults 一致）。 */
export function clampRounds(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < MIN_AUTO_ROUNDS) return 3;
  return Math.min(MAX_AUTO_ROUNDS, Math.round(n));
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** 不依赖 cjs 的 uuid（浏览器 / jsdom 的 crypto.randomUUID 优先）。 */
export function uuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c !== undefined && typeof c.randomUUID === "function") return c.randomUUID();
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 32; i += 1) {
    let r = Math.floor(Math.random() * 16);
    if (i === 12) r = 4;
    if (i === 16) r = (r & 0x3) | 0x8;
    out += hex[r] ?? "0";
    if (i === 7 || i === 11 || i === 15 || i === 19) out += "-";
  }
  return out;
}

// ── 记录归一 ────────────────────────────────────────────────────────────────

export function normalizeStateTable(raw: unknown): Record<string, string> {
  const obj = asRecord(raw);
  if (obj === null) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    const k = key.trim();
    if (k === "") continue;
    if (typeof value === "string") {
      if (value.trim() !== "") out[k] = value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      out[k] = String(value);
    }
  }
  return out;
}

export function normalizeTimelineEntry(raw: unknown): SimTimelineEntry | null {
  const obj = asRecord(raw);
  if (obj === null) return null;
  const event = asString(obj["event"]).trim();
  if (event === "") return null;
  const time = asString(obj["time"]).trim();
  const kindRaw = asString(obj["kind"]);
  if (kindRaw === "milestone" || kindRaw === "log") {
    return { time, event, kind: kindRaw };
  }
  return { time, event };
}

export function normalizeTimeline(raw: unknown): SimTimelineEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: SimTimelineEntry[] = [];
  for (const item of raw) {
    const entry = normalizeTimelineEntry(item);
    if (entry !== null) out.push(entry);
  }
  return out;
}

/** 归一 `chat/sim.*` 返回的一条会话记录（缺 sessionId → null）。 */
export function normalizeConversation(raw: unknown): SimConversation | null {
  const obj = asRecord(raw);
  if (obj === null) return null;
  const sessionId = asString(obj["sessionId"]).trim();
  if (sessionId === "") return null;
  const id = asString(obj["id"]).trim() || sessionId;
  return {
    sessionId,
    id,
    title: asString(obj["title"]).trim() || id,
    type: pickEnum(obj["type"], SIM_TYPES, DEFAULT_SIM_DEFAULTS.type),
    stateMode: pickEnum(obj["stateMode"], STATE_MODES, DEFAULT_SIM_DEFAULTS.stateMode),
    pacing: pickEnum(obj["pacing"], PACINGS, DEFAULT_SIM_DEFAULTS.pacing),
    stateUpdate: pickEnum(obj["stateUpdate"], STATE_UPDATES, DEFAULT_SIM_DEFAULTS.stateUpdate),
    autoRounds: clampRounds(obj["autoRounds"] ?? DEFAULT_SIM_DEFAULTS.autoRounds),
    setup: asString(obj["setup"]),
    worldState: asString(obj["worldState"]),
    stateTable: normalizeStateTable(obj["stateTable"]),
    timeLabel: asString(obj["timeLabel"]),
    timeline: normalizeTimeline(obj["timeline"]),
    summary: asString(obj["summary"]),
    summary_msg_count: asCount(obj["summary_msg_count"]),
    stateSyncCount: asCount(obj["stateSyncCount"]),
    stateSyncDue: obj["stateSyncDue"] === true,
    anchor: asString(obj["anchor"]),
    anchor_msg_count: asCount(obj["anchor_msg_count"]),
    anchorDue: obj["anchorDue"] === true,
    summaryDue: obj["summaryDue"] === true,
    note: asString(obj["note"]),
    pinned: asString(obj["pinned"]),
    observerMode: obj["observerMode"] === true,
    archived: obj["archived"] === true,
    created_at: asString(obj["created_at"]),
    updated_at: asString(obj["updated_at"]),
    model_name: asString(obj["model_name"]),
    samplerPresetId: asString(obj["samplerPresetId"]),
  };
}

function updatedMs(conv: SimConversation): number {
  const ms = Date.parse(conv.updated_at);
  return Number.isFinite(ms) ? ms : 0;
}

/** `chat/sim.listConversations` 响应 → 归一列表（按 updated_at 降序，缺失日期排后）。 */
export function parseConversationList(raw: unknown): SimConversation[] {
  if (!Array.isArray(raw)) return [];
  const out: SimConversation[] = [];
  for (const item of raw) {
    const conv = normalizeConversation(item);
    if (conv !== null) out.push(conv);
  }
  return out.sort((a, b) => updatedMs(b) - updatedMs(a));
}

/** 归一默认配置（旧 loadSimDefaults 语义）。 */
export function normalizeDefaults(raw: unknown): SimDefaults {
  const obj = asRecord(raw);
  if (obj === null) return { ...DEFAULT_SIM_DEFAULTS };
  return {
    type: pickEnum(obj["type"], SIM_TYPES, DEFAULT_SIM_DEFAULTS.type),
    stateMode: pickEnum(obj["stateMode"], STATE_MODES, DEFAULT_SIM_DEFAULTS.stateMode),
    pacing: pickEnum(obj["pacing"], PACINGS, DEFAULT_SIM_DEFAULTS.pacing),
    stateUpdate: pickEnum(obj["stateUpdate"], STATE_UPDATES, DEFAULT_SIM_DEFAULTS.stateUpdate),
    autoRounds: clampRounds(obj["autoRounds"] ?? DEFAULT_SIM_DEFAULTS.autoRounds),
    setup: asString(obj["setup"]),
  };
}

/** `chat/sim.getGlobal` 响应 `{schemaVersion, defaults}` → 默认配置。 */
export function parseSimGlobal(raw: unknown): SimDefaults {
  const obj = asRecord(raw);
  const defaults = obj === null ? null : asRecord(obj["defaults"]);
  return defaults === null ? { ...DEFAULT_SIM_DEFAULTS } : normalizeDefaults(defaults);
}

/** 由新建草稿构造待写入 `mychat_sim.conversations` 的新记录（新会话 id = sessionId = `mc-sim-<uuid>`）。 */
export function buildNewConversation(
  draft: NewSimDraft,
  title: string,
  sessionId: string = `${SIM_SESSION_PREFIX}${uuid()}`,
  now: string = nowIso()
): SimConversation {
  return {
    sessionId,
    id: sessionId,
    title,
    type: draft.type,
    stateMode: draft.stateMode,
    pacing: draft.pacing,
    stateUpdate: draft.stateUpdate,
    autoRounds: clampRounds(draft.autoRounds),
    setup: draft.setup.trim(),
    worldState: "",
    stateTable: {},
    timeLabel: "",
    timeline: [],
    summary: "",
    summary_msg_count: 0,
    stateSyncCount: 0,
    stateSyncDue: false,
    anchor: "",
    anchor_msg_count: 0,
    anchorDue: false,
    summaryDue: false,
    note: "",
    pinned: "",
    observerMode: false,
    archived: false,
    created_at: now,
    updated_at: now,
    model_name: "",
    samplerPresetId: "",
  };
}

/** 预览用：由配置草稿 + 当前记录生成 patch（含 *Due 清除记账；不含 updated_at）。 */
export function buildConfigPatch(
  conv: SimConversation,
  draft: SimConfigDraft,
  messageCount: number
): Partial<SimConversation> {
  const patch: Partial<SimConversation> = {
    setup: draft.setup,
    stateMode: draft.stateMode,
    pacing: draft.pacing,
    stateUpdate: draft.stateUpdate,
    autoRounds: clampRounds(draft.autoRounds),
    pinned: draft.pinned,
    note: draft.note,
    summary: draft.summary,
    anchor: draft.anchor,
    observerMode: draft.observerMode,
  };
  const count = Math.max(0, Math.floor(messageCount));
  if (conv.anchorDue) {
    patch.anchorDue = false;
    patch.anchor_msg_count = count;
  }
  if (conv.summaryDue) {
    patch.summaryDue = false;
    patch.summary_msg_count = count;
  }
  return patch;
}

/** 状态表行 → 记录（丢掉空键 / 空值，键值 trim）。 */
export function cleanStateTable(
  rows: ReadonlyArray<readonly [string, string]>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of rows) {
    const k = key.trim();
    const v = value.trim();
    if (k !== "" && v !== "") out[k] = v;
  }
  return out;
}

/** 浅拷贝状态表（草稿对比用，避免持有记录对象引用）。 */
export function copyStateTable(table: Record<string, string>): Record<string, string> {
  return { ...table };
}

/** 状态表内容相等（键集合与值逐项相同；忽略键顺序）。 */
export function sameStateTable(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => a[k] === b[k]);
}

// ── 列表过滤 / 分组（旧 presets.ts 语义）────────────────────────────────────

/** 按搜索词过滤推演会话：匹配标题或世界观设定（大小写不敏感）；空查询返回副本。 */
export function filterSimConversations(
  convs: readonly SimConversation[],
  query: string
): SimConversation[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [...convs];
  return convs.filter(
    (c) => c.title.toLowerCase().includes(q) || c.setup.toLowerCase().includes(q)
  );
}

/** 按类型分组；三种类型恒存在（左栏可直接渲染分组标题）。 */
export function groupSimByType(
  convs: readonly SimConversation[]
): Record<SimType, SimConversation[]> {
  const map: Record<SimType, SimConversation[]> = { story: [], sandbox: [], tactical: [] };
  for (const c of convs) map[c.type].push(c);
  return map;
}

// ── 掷骰（沿用旧 presets.ts formatDiceForInput）─────────────────────────────

export { rollDice };
export type { DiceResult };

/** 掷骰结果 → 插入输入框的一行文本（有阈值 = 判定，无阈值 = 普通掷骰）。 */
export function formatDiceForInput(r: DiceResult): string {
  if (r.threshold != null) {
    return `【骰子判定 ${r.dice}】掷出 ${r.roll} / 阈值 ${r.threshold}：${r.pass ? "成功" : "失败"}`;
  }
  return `【掷骰 ${r.dice}】掷出 ${r.roll}`;
}

// ── 会话事件日志 → 消息 / 失败 ──────────────────────────────────────────────

function eventOf(record: unknown): Record<string, unknown> | null {
  const rec = asRecord(record);
  if (rec === null) return null;
  const ev = asRecord(rec["event"]);
  return ev ?? rec;
}

/** 提取 DSH 消息 content（字符串或 text 块数组）的纯文本。 */
export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    const rec = asRecord(block);
    if (rec === null) continue;
    if (rec["type"] === "text" && typeof rec["text"] === "string") parts.push(rec["text"]);
  }
  return parts.join("");
}

export interface ExtractedMessages {
  messages: SimMessage[];
  /** 参与 kernel-sim 投影计数的消息数（普通 user/message + 每条 assistant/message，跳过注入快照）。 */
  count: number;
}

/**
 * 从 `session/events` 的 records 提取展示消息：
 *   - 跳过 kernel-sim 注入快照（`source.kind === 'mychat-sim'`）与运行期上下文（`runtime-context`）；
 *   - 只保留 text 内容非空的 user / assistant 消息。
 */
export function extractMessages(records: readonly unknown[]): ExtractedMessages {
  const messages: SimMessage[] = [];
  let count = 0;
  for (const record of records) {
    const ev = eventOf(record);
    if (ev === null) continue;
    const type = asString(ev["type"]);
    const seq = asNumber(ev["seq"], -1);
    const time = typeof ev["time"] === "number" && Number.isFinite(ev["time"]) ? ev["time"] : null;
    const data = asRecord(ev["data"]);
    if (type === "user/message") {
      if (data === null) continue;
      const source = asRecord(data["source"]);
      const kind = asString(source?.["kind"]);
      if (kind === "mychat-sim" || kind === "runtime-context") continue;
      count += 1;
      const text = contentText(data["content"]);
      if (text.trim() === "") continue;
      messages.push({
        id: asString(data["id"]) || `user-${String(seq)}`,
        role: "user",
        text,
        interrupted: false,
        time,
      });
    } else if (type === "assistant/message") {
      if (data === null) continue;
      count += 1;
      const msg = asRecord(data["message"]);
      const text = contentText(msg?.["content"]);
      if (text.trim() === "") continue;
      messages.push({
        id: asString(msg?.["id"]) || `assistant-${String(seq)}`,
        role: "assistant",
        text,
        interrupted: data["interrupted"] === true,
        time,
      });
    }
  }
  return { messages, count };
}

/** records 中最大的事件序号（无则 -1）。 */
export function maxSeqOf(records: readonly unknown[]): number {
  let max = -1;
  for (const record of records) {
    const ev = eventOf(record);
    if (ev === null) continue;
    const seq = asNumber(ev["seq"], -1);
    if (seq > max) max = seq;
  }
  return max;
}

/** records 中 `seq > afterSeq` 的最后一条 `turn/end` 的失败信息（非错误结束 → null）。 */
export function findTurnFailureAfter(
  records: readonly unknown[],
  afterSeq: number
): TurnFailure | null {
  let lastSeq = afterSeq;
  let last: Record<string, unknown> | null = null;
  for (const record of records) {
    const ev = eventOf(record);
    if (ev === null || asString(ev["type"]) !== "turn/end") continue;
    const seq = asNumber(ev["seq"], -1);
    if (seq <= afterSeq) continue;
    if (last === null || seq > lastSeq) {
      lastSeq = seq;
      last = ev;
    }
  }
  if (last === null) return null;
  const data = asRecord(last["data"]);
  const reason = asRecord(data?.["reason"]);
  if (reason === null) return null;
  const kind = asString(reason["kind"]);
  if (kind === "error") {
    const err = asRecord(reason["error"]);
    return {
      code: asString(err?.["code"]),
      message: asString(err?.["message"]),
      aborted: false,
    };
  }
  if (kind === "aborted") return { code: "", message: "", aborted: true };
  return null;
}

/** 实时事件（session/observeEvent 帧）→ i18n key（不认识的返回 null）。 */
export function liveEventKey(type: string): string | null {
  switch (type) {
    case "step/start":
      return "panel.simulate.live.step";
    case "assistant/message":
      return "panel.simulate.live.assistant";
    case "turn/end":
      return "panel.simulate.live.turnEnd";
    case "llm/retry":
      return "panel.simulate.live.retry";
    default:
      return null;
  }
}

// ── 内联状态提取（手动同步回退；同 kernel applyInlinePostTurn 语义）──────────

/**
 * 从一条推演回复中提取时间 / 世界状态 / 状态表 / 时间线增量（只按 stateMode 取对应字段）。
 * 与 kernel-sim 的 inline 解析规则一致，但不受 stateUpdate 策略限制：
 * 用于面板在 `stateSyncDue` 时提供确定性的「手动同步」回退（核内无面板直连辅助模型的通道）。
 */
export function extractStatePatchFromReply(
  conv: Pick<SimConversation, "stateMode" | "timeLabel" | "timeline">,
  reply: string
): Partial<SimConversation> {
  const patch: Partial<SimConversation> = {};
  if (reply.trim() === "") return patch;
  const time = parseTimeLabel(reply, conv.timeLabel);
  const timeChanged = time !== "" && time !== conv.timeLabel;
  if (timeChanged) patch.timeLabel = time;
  if (conv.stateMode === "text") {
    const stateText = parseStateText(reply);
    if (stateText !== null) patch.worldState = stateText;
  }
  if (conv.stateMode === "table") {
    const table = parseStateTable(reply);
    if (table !== null) patch.stateTable = table;
  }
  const lines = parseTimelineLines(reply, time || conv.timeLabel || "当前");
  const entries: SimTimelineEntry[] = [];
  for (const line of lines) {
    const entry = normalizeTimelineEntry(line);
    if (entry !== null) entries.push(entry);
  }
  if (entries.length > 0) patch.timeline = [...conv.timeline, ...entries];
  return patch;
}

// ── 错误归一 / 分类 ─────────────────────────────────────────────────────────

/** 把未知错误归一到 `{code, message}`（KernelRpcError / SimPanelError 带 code；普通 Error 给空 code）。 */
export function toSimError(err: unknown): SimError {
  const rec = asRecord(err);
  if (rec !== null) {
    const code = asString(rec["code"]);
    const message = asString(rec["message"]);
    if (code !== "" || message !== "") return { code, message };
  }
  if (typeof err === "string") return { code: "", message: err };
  return { code: "", message: String(err) };
}

/**
 * 类型化错误码 → 面板错误类别（03 §3.4 降级矩阵）：
 *   MISSING_CREDENTIAL / NO_MODEL / RATE_LIMIT / SCHEMA_TOO_NEW / QUOTA / CONTEXT_WINDOW_EXCEEDED /
 *   PROVIDER_UNAVAILABLE / STORAGE_READONLY / 会话或推演不存在 / 已归档 / 内核未就绪。
 */
export function classifySimError(code: string, message: string): SimErrorKind {
  const raw = code.trim();
  const norm = raw.toUpperCase().replace(/[-\s]/g, "_");
  const msg = message.toLowerCase();

  if (
    norm.includes("SCHEMA_TOO_NEW") ||
    /schema[-_\s]?too[-_\s]?new/.test(msg) ||
    message.includes("由更新版本") ||
    msg.includes("newer version")
  ) {
    return "schema-too-new";
  }
  if (
    norm.includes("MISSING_CREDENTIAL") ||
    norm.includes("INVALID_CREDENTIAL") ||
    norm.includes("NO_CREDENTIAL_STORE") ||
    norm.includes("CREDENTIAL_FAILED")
  ) {
    return "missing-credential";
  }
  if (
    norm.includes("NO_MODEL") ||
    norm.includes("MODEL_UNAVAILABLE") ||
    norm.includes("UNKNOWN_MODEL") ||
    norm.includes("MODEL_UNSUPPORTED") ||
    norm.includes("NO_ADAPTER") ||
    norm.includes("AGENT_PRESET/NO_DEFAULT") ||
    norm.includes("LLM_UNAVAILABLE") ||
    norm.includes("NOT_CONFIGURED")
  ) {
    return "no-model";
  }
  if (norm.includes("RATE_LIMIT")) return "rate-limit";
  if (norm.includes("QUOTA")) return "quota";
  if (norm.includes("CONTEXT_WINDOW_EXCEEDED")) return "context-window";
  if (norm.includes("ARCHIVED")) return "archived";
  if (norm.includes("NOT_RESUMABLE")) return "not-resumable";
  if (
    raw === "session/not-found" ||
    raw === "chat/not-found" ||
    norm === "NOT_FOUND" ||
    norm.endsWith("/NOT_FOUND")
  ) {
    return "not-found";
  }
  if (norm.includes("STORAGE") || norm.includes("READONLY") || norm.includes("READ_ONLY")) {
    return "storage";
  }
  if (
    code === "kernel/starting" ||
    code === "kernel/not-ready" ||
    code === "kernel/transport" ||
    code === "kernel/mux-closed" ||
    code === "kernel/unauthorized" ||
    code === "kernel/forbidden"
  ) {
    return "not-ready";
  }
  if (
    norm.includes("TIMEOUT") ||
    norm.includes("TRANSPORT") ||
    norm.includes("SERVER") ||
    norm.includes("STREAM_CLOSED") ||
    norm.includes("PI_AI_ERROR") ||
    norm.includes("EMPTY_RESPONSE") ||
    norm.includes("PROVIDER") ||
    norm.includes("MALFORMED_RESPONSE") ||
    norm.includes("INVALID_RESPONSE")
  ) {
    return "provider";
  }
  return "generic";
}

export function toSimErrorInfo(err: unknown): SimErrorInfo {
  const e = toSimError(err);
  return { code: e.code, message: e.message, kind: classifySimError(e.code, e.message) };
}

export function failureToErrorInfo(failure: TurnFailure): SimErrorInfo {
  return {
    code: failure.code,
    message: failure.message,
    kind: classifySimError(failure.code, failure.message),
  };
}

/** 错误是否需要「去模型与服务商配置」CTA。 */
export function errorNeedsModelsCta(kind: SimErrorKind): boolean {
  return kind === "missing-credential" || kind === "no-model";
}
