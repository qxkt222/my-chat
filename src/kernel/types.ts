// kernel/types.ts — 内核线协议（F7 一元 RPC / F8 WS mux / F11 kernel_info）的 TypeScript 契约。
// 依据：design/00-FREEZE §3 F7/F8/F11、design/01 §3.4–3.6；实证来源 DSH @deepseek-ai/dsh-client-connection
// src/client/rpc.ts、@deepseek-ai/dsh-api-gateway/src/stream-protocol.ts。
// 约束：前端永远不知道 dshPort / token / cookie；baseUrl 只来自 kernel_info（Rust 反代 /g/<nonce>）。

/** JSON 值（线协议载荷只允许 JSON）。 */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

// ── kernel_info / kernel://status（F11）────────────────────────────────

/** Rust supervisor 的内核启动态机（F11）。 */
export type KernelState = "starting" | "ready" | "restarting" | "failed";

/** `kernel_info` 命令与 `kernel://status` 事件的同构载荷（F11）。 */
export interface KernelInfo {
  state: KernelState;
  /** 仅在 ready 时存在：`http://127.0.0.1:<gwPort>/g/<gwNonce>`（F10）。 */
  baseUrl?: string;
  generation: number;
  kernelVersion: string;
  error?: string;
}

/** `PanelProps.kernel.status()` 的连接状态词表（03 §3.3-A）。 */
export type KernelConnState = "connecting" | "ready" | "degraded" | "down";

export interface KernelStatus {
  state: KernelConnState;
  /** 应用/内核版本（kernel_info.kernelVersion；未知为空串）。 */
  version: string;
  /** DSH 内核版本（F3 `kernel` 字段 0.4.0-rc.2；未知为空串）。 */
  dshVersion: string;
  /** 最近一次健康探测/一元调用的往返毫秒；未测为 null。 */
  latencyMs: number | null;
  generation: number;
}

// ── 一元 RPC（F7）──────────────────────────────────────────────────────

/** 成功的 `server-response.result`。 */
export interface RpcOk {
  ok: true;
  value: JsonValue;
}

/** 失败的 `server-response.result.error`（DSH `ConnectionRpcFailure`）。 */
export interface RpcFailureError {
  code: string;
  message: string;
  details?: JsonValue;
}

export interface RpcFail {
  ok: false;
  error: RpcFailureError;
}

export type RpcResult = RpcOk | RpcFail;

/** 客户端请求信封（F7）。 */
export interface RpcRequestEnvelope {
  type: "client-request";
  rpcId: string;
  /** `<ns>/<method>`，必须与 URL 端点一致。 */
  method: string;
  payload: { args: JsonObject };
}

/** 服务端响应信封（F7）。 */
export interface RpcResponseEnvelope {
  type: "server-response";
  rpcId: string;
  result: RpcResult;
}

/** 二进制附件：`path` 指向 value 中占用 `null` 占位符的位置（result 相对路径）。 */
export interface RpcAttachment {
  path: readonly (string | number)[];
  codec: "bytes";
  bytes: Uint8Array;
}

/** 一元调用的结果：JSON value + 已还原的二进制附件。 */
export interface RpcCallResult {
  value: JsonValue;
  attachments: RpcAttachment[];
}

export interface RpcCallOptions {
  signal?: AbortSignal;
  /** 注入 fetch（测试/非浏览器环境）；缺省 globalThis.fetch。 */
  fetchImpl?: typeof fetch;
  /** 单次调用超时（毫秒）；缺省不额外计时（由 signal 取消）。 */
  timeoutMs?: number;
}

/** 类型化 RPC 错误：`code` 为 DSH 网关/业务错误码（如 gateway/arguments-invalid、session/not-found）。 */
export class KernelRpcError extends Error {
  readonly code: string;
  readonly details: JsonValue | undefined;

  constructor(code: string, message: string, details?: JsonValue) {
    super(message);
    this.name = "KernelRpcError";
    this.code = code;
    this.details = details;
  }
}

/** 能力收窄拒绝（面板未声明对应 kernel:* 令牌）。 */
export class KernelAccessDeniedError extends KernelRpcError {
  constructor(message: string, details?: JsonValue) {
    super("permission/denied", message, details);
    this.name = "KernelAccessDeniedError";
  }
}

/** 传输层错误码（非 DSH 回包）：内核未就绪 / HTTP 失败 / 信封非法 / 取消。 */
export const KERNEL_LOCAL_CODES = {
  notReady: "kernel/not-ready",
  starting: "kernel/starting",
  unauthorized: "kernel/unauthorized",
  forbidden: "kernel/forbidden",
  notFound: "kernel/not-found",
  unsupportedMedia: "kernel/unsupported-media",
  httpError: "kernel/http-error",
  badEnvelope: "kernel/bad-envelope",
  rpcIdMismatch: "kernel/rpc-id-mismatch",
  aborted: "kernel/aborted",
  timeout: "kernel/timeout",
  muxClosed: "kernel/mux-closed",
  transport: "kernel/transport",
} as const;

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>).every(isJsonValue);
  }
  return false;
}

// ── WS mux（F8）与 $events ──────────────────────────────────────────────

/** 客户端→服务端 mux 帧。 */
export type MuxClientFrame =
  | { type: "open"; streamId: string; endpoint: string; payload: { args: JsonObject } }
  | { type: "item"; streamId: string; value: JsonValue }
  | { type: "end"; streamId: string }
  | { type: "cancel"; streamId: string };

/** 服务端→客户端 mux 帧。 */
export type MuxServerFrame =
  | { type: "item"; streamId: string; value: JsonValue }
  | { type: "error"; streamId: string; error: RpcFailureError }
  | { type: "end"; streamId: string };

/** `$events` 保留端点的下行 item 帧（DSH api-gateway stream-protocol.ts）。 */
export type RemoteEventFrame =
  | { type: "ready"; clientId: string; host: { home: string } }
  | { type: "emit"; event: string; args: JsonValue[] }
  | { type: "waterfall"; event: string; eventId: string; agentId: string; request: JsonObject }
  | { type: "cancel"; eventId: string };

/** `$events/result` 回执（FR-AGENT-1：审批卡/提问卡作为 answerer 应答）。 */
export interface RemoteEventResultPayload {
  clientId: string;
  eventId: string;
  outcome:
    | { kind: "next" }
    | { kind: "result"; value?: JsonValue }
    | {
        kind: "rejected";
        error: { name: string; message: string; code?: string; details?: JsonValue };
      };
}

/** 归一后的事件（events(filter) 的产出；ready 帧带 generation 标明连接代际）。 */
export type KernelEvent =
  | { kind: "ready"; clientId: string; host: { home: string }; generation: number }
  | { kind: "emit"; event: string; args: JsonValue[]; generation: number }
  | {
      kind: "waterfall";
      event: string;
      eventId: string;
      agentId: string;
      request: JsonObject;
      generation: number;
    }
  | { kind: "cancel"; eventId: string; generation: number }
  | { kind: "reset"; generation: number; reason: string };

/** PanelProps.kernel（03 §3.3-A，按 capabilities 收窄后传给面板）。 */
export interface KernelClient {
  rpc<T = JsonValue>(ns: string, method: string, args?: JsonObject): Promise<T>;
  stream(
    ns: string,
    method: string,
    args?: JsonObject,
    opts?: { signal?: AbortSignal }
  ): AsyncIterable<JsonValue>;
  events(filter?: string[]): AsyncIterable<KernelEvent>;
  status(): KernelStatus;
  subscribeStatus(fn: (s: KernelStatus) => void): () => void;
}
