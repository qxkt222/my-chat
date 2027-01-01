// panels/simulate/api.ts — 推演面板的内核调用面（W8-C）。
// 只经由 PanelProps.kernel（rpc / stream）访问：
//   · `chat` ns 的 `sim.*` 扩展方法（docs/kernel-namespaces.md §chat；mychat_sim 域的数据面：listConversations /
//     getConversation / putConversation / patchConversation / deleteConversation / getGlobal / patchGlobal）；
//   · DSH 原生 `session` ns（create / prompt / cancel / wait / events / observeEvent；wire 实参顶层键 = 方法形参名
//     `request`，见 sidecar/vendor/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js 的 @Remote 签名）。
// 不直接用 fetch / invoke / localStorage（FREEZE FC-02）；不直读域文件。
//
// wire 实参形状（W7 验收 P0 教训）：`kernel.rpc(ns, method, args)` 的 args 顶层键必须**恰好**是内核方法形参名——
// 单参 `request` 方法包一层 `{ request: <payload> }`（requestArgs）；`chat/sim.*` 按文档方法表：零参不传第三参、
// `{ sessionId }` / `{ record }` / `{ sessionId, patch }` / `{ patch }`。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import {
  asRecord,
  asString,
  extractMessages,
  maxSeqOf,
  normalizeConversation,
  parseConversationList,
  parseSimGlobal,
  toSimError,
  type ExtractedMessages,
} from "./logic";
import type { SimConversation, SimDefaults, SimError } from "./types";

/** 推演面板的业务/传输错误（带 DSH 风格 `code`）。 */
export class SimPanelError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SimPanelError";
    this.code = code;
  }
}

/** 把带可选字段的 DTO 归一为纯 JSON 值（丢掉 undefined 字段；这些 DTO 只含 JSON 值）。 */
export function toWireValue(input: object): JsonValue {
  return JSON.parse(JSON.stringify(input)) as JsonValue;
}

/** 单参 `request` 方法的 wire args：`{ request: <payload> }`（session/create|prompt|cancel|wait|events|observeEvent）。 */
export function requestArgs(payload: object): JsonObject {
  return { request: toWireValue(payload) };
}

function recordsOf(raw: unknown): unknown[] {
  const rec = asRecord(raw);
  const records = rec?.["records"];
  return Array.isArray(records) ? records : [];
}

// ── chat ns：mychat_sim 数据面（chat.sim.*，docs/kernel-namespaces.md §chat）──

/** `chat/sim.listConversations`（wire args `[]`）→ 归一后的推演会话列表。 */
export async function listSimConversations(kernel: KernelClient): Promise<SimConversation[]> {
  const raw = await kernel.rpc<unknown>("chat", "sim.listConversations");
  return parseConversationList(raw);
}

/** `chat/sim.getConversation`（wire args `['sessionId']`）→ 记录或 null。 */
export async function getSimConversation(
  kernel: KernelClient,
  sessionId: string
): Promise<SimConversation | null> {
  const raw = await kernel.rpc<unknown>("chat", "sim.getConversation", { sessionId });
  return normalizeConversation(raw);
}

/** `chat/sim.putConversation`（wire args `['record']`）→ 落盘后的记录（带 sessionId）。 */
export async function putSimConversation(
  kernel: KernelClient,
  record: SimConversation
): Promise<SimConversation> {
  const raw = await kernel.rpc<unknown>("chat", "sim.putConversation", {
    record: toWireValue(record),
  });
  const conv = normalizeConversation(raw);
  if (conv === null) {
    throw new SimPanelError("chat/bad-response", "chat/sim.putConversation returned no record");
  }
  return conv;
}

/** `chat/sim.patchConversation`（wire args `['sessionId','patch']`，浅合并；缺 → chat/not-found）。 */
export async function patchSimConversation(
  kernel: KernelClient,
  sessionId: string,
  patch: object
): Promise<SimConversation> {
  const raw = await kernel.rpc<unknown>("chat", "sim.patchConversation", {
    sessionId,
    patch: toWireValue(patch),
  });
  const conv = normalizeConversation(raw);
  if (conv === null) {
    throw new SimPanelError("chat/bad-response", "chat/sim.patchConversation returned no record");
  }
  return conv;
}

/** `chat/sim.deleteConversation`（wire args `['sessionId']`）→ `{deleted}`。 */
export async function deleteSimConversation(
  kernel: KernelClient,
  sessionId: string
): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("chat", "sim.deleteConversation", { sessionId });
  return asRecord(raw)?.["deleted"] === true;
}

/** `chat/sim.getGlobal`（wire args `[]`）→ `{schemaVersion, defaults}` 中的默认配置。 */
export async function getSimGlobal(kernel: KernelClient): Promise<SimDefaults> {
  const raw = await kernel.rpc<unknown>("chat", "sim.getGlobal");
  return parseSimGlobal(raw);
}

/** `chat/sim.patchGlobal`（wire args `['patch']`）→ 合并后的默认配置。 */
export async function patchSimGlobal(kernel: KernelClient, patch: object): Promise<SimDefaults> {
  const raw = await kernel.rpc<unknown>("chat", "sim.patchGlobal", { patch: toWireValue(patch) });
  return parseSimGlobal(raw);
}

// ── DSH 原生 session ns（wire 实参顶层键 = request）──────────────────────────

export interface SessionCreatePayload {
  sessionId?: string;
  agentPreset?: string;
}

export interface SessionCreateResult {
  sessionId: string;
  agentPreset: string;
}

/** `session/create(request)` → `{sessionId, agentPreset?}`。传入 sessionId 时为该 id 新建（已存在则复用）。 */
export async function sessionCreate(
  kernel: KernelClient,
  payload: SessionCreatePayload
): Promise<SessionCreateResult> {
  const raw = await kernel.rpc<unknown>("session", "create", requestArgs(payload));
  const rec = asRecord(raw);
  const sessionId = asString(rec?.["sessionId"]);
  if (sessionId === "") {
    throw new SimPanelError("session/bad-response", "session/create returned no sessionId");
  }
  return { sessionId, agentPreset: asString(rec?.["agentPreset"]) };
}

export interface SessionPromptPayload {
  requestId: string;
  sessionId: string;
  mode: "queue" | "steer";
  content: Array<{ type: "text"; text: string }>;
}

/** `session/prompt(request, signal)` → `{accepted:true}`。 */
export async function sessionPrompt(
  kernel: KernelClient,
  payload: SessionPromptPayload
): Promise<void> {
  await kernel.rpc<unknown>("session", "prompt", requestArgs(payload));
}

/** `session/cancel(request)` → `{accepted:true}`（中断当前回合，不丢弃排队中的输入）。 */
export async function sessionCancel(kernel: KernelClient, sessionId: string): Promise<void> {
  await kernel.rpc<unknown>("session", "cancel", requestArgs({ sessionId }));
}

export type SessionWaitReason = "idle" | "input-required" | "timeout";

export interface SessionWaitPayload {
  sessionId: string;
  timeoutMs: number;
  afterSeq: number;
}

/** `session/wait(request, signal)` → `{reason, state, output}`；这里只取归一后的 reason。 */
export async function sessionWait(
  kernel: KernelClient,
  payload: SessionWaitPayload
): Promise<{ reason: SessionWaitReason }> {
  const raw = await kernel.rpc<unknown>("session", "wait", requestArgs(payload));
  const reason = asString(asRecord(raw)?.["reason"]);
  return {
    reason: reason === "idle" || reason === "input-required" ? reason : "timeout",
  };
}

export interface SessionEventsResult extends ExtractedMessages {
  records: unknown[];
  maxSeq: number;
}

/** `session/events(request, signal)` → 会话历史页（按 seq 升序的 records）→ 归一消息 + 投影计数 + 最大序号。 */
export async function sessionEvents(
  kernel: KernelClient,
  sessionId: string,
  maxMessages: number
): Promise<SessionEventsResult> {
  const raw = await kernel.rpc<unknown>(
    "session",
    "events",
    requestArgs({
      address: { kind: "session", sessionId },
      maxMessages,
    })
  );
  const records = recordsOf(raw);
  const extracted = extractMessages(records);
  const maxSeq = maxSeqOf(records);
  return { messages: extracted.messages, count: extracted.count, records, maxSeq };
}

/** `session/observeEvent(request, signal)`（mux 流）：就绪帧 `{type:'ready'}` 后逐条 `{type:'event', event}`。 */
export function observeSessionEvents(
  kernel: KernelClient,
  sessionId: string,
  signal: AbortSignal
): AsyncIterable<JsonValue> {
  return kernel.stream(
    "session",
    "observeEvent",
    requestArgs({ address: { kind: "session", sessionId } }),
    { signal }
  );
}

// ── 错误 ────────────────────────────────────────────────────────────────────

export { toSimError };
export type { SimError };
