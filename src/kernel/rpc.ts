// kernel/rpc.ts — 一元 RPC 线协议客户端（F7）：POST {baseUrl}/api/<ns>/<method>。
// 信封（实证 DSH dsh-client-connection/src/client/rpc.ts）：
//   请求 {"type":"client-request","rpcId":"<uuid>","method":"<ns>/<method>","payload":{"args":{…}}}
//   响应 {"type":"server-response","rpcId","result":{"ok":true,"value"} | {"ok":false,"error":{code,message,details}}}
//   multipart/form-data 回包：part `metadata` = 上述 JSON + attachments:[{path,codec:"bytes",part}]，其余 part 为字节；
//   附件按 path 还原进 value 中原本为 null 的占位符（path 相对 result.value）。

import {
  KERNEL_LOCAL_CODES,
  KernelRpcError,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  type RpcAttachment,
  type RpcCallOptions,
  type RpcCallResult,
  type RpcRequestEnvelope,
  type RpcResponseEnvelope,
  type RpcResult,
} from "./types";

const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/;

/** 生成 rpcId（uuid v4）。优先 crypto.randomUUID；无则退化为 RFC4122 v4 形状的随机串。 */
export function newRpcId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c !== undefined && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c !== undefined && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 校验并拼出端点 `ns/method`；非法段抛 KernelRpcError(gateway/bad-request)。 */
export function rpcEndpoint(ns: string, method: string): string {
  const segments = [ns, ...method.split("/")];
  if (
    segments.some((s) => s === "" || s === "." || s === ".." || !ENDPOINT_SEGMENT_PATTERN.test(s))
  ) {
    throw new KernelRpcError(
      "gateway/bad-request",
      `invalid RPC target ${JSON.stringify(`${ns}/${method}`)}`
    );
  }
  return `${ns}/${method}`;
}

/** 构造请求信封（F7）。 */
export function buildRpcRequest(
  ns: string,
  method: string,
  args: JsonObject = {},
  rpcId: string = newRpcId()
): RpcRequestEnvelope {
  return {
    type: "client-request",
    rpcId,
    method: rpcEndpoint(ns, method),
    payload: { args },
  };
}

/** 解析 JSON 响应信封并校验 rpcId（实证 DSH parseConnectionResponse）。 */
export function parseRpcResponse(value: unknown, expectedRpcId: string): RpcResult {
  if (!isJsonObject(value) || value.type !== "server-response" || typeof value.rpcId !== "string") {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid server-response envelope");
  }
  if (value.rpcId !== expectedRpcId) {
    throw new KernelRpcError(
      KERNEL_LOCAL_CODES.rpcIdMismatch,
      `rpcId mismatch: sent ${expectedRpcId}, got ${value.rpcId}`
    );
  }
  const result = value.result;
  if (!isJsonObject(result)) {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid server-response result");
  }
  if (result.ok === true) {
    if (!Object.prototype.hasOwnProperty.call(result, "value")) {
      throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "server-response missing value");
    }
    return { ok: true, value: result.value as JsonValue };
  }
  if (result.ok !== false || !isJsonObject(result.error)) {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid server-response result");
  }
  const error = result.error;
  if (typeof error.code !== "string" || typeof error.message !== "string") {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid server-response failure");
  }
  return {
    ok: false,
    error: {
      code: error.code,
      message: error.message,
      ...(isJsonObject(error.details) || Array.isArray(error.details)
        ? { details: error.details }
        : {}),
    },
  };
}

function parseAttachmentMetadata(value: unknown): { path: (string | number)[]; part: string }[] {
  if (!Array.isArray(value)) {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid binary response attachments");
  }
  return value.map((item: unknown) => {
    if (
      !isJsonObject(item) ||
      item.codec !== "bytes" ||
      typeof item.part !== "string" ||
      !Array.isArray(item.path) ||
      !item.path.every((seg: unknown) => typeof seg === "string" || typeof seg === "number")
    ) {
      throw new KernelRpcError(
        KERNEL_LOCAL_CODES.badEnvelope,
        "invalid binary response attachment"
      );
    }
    return { path: item.path as (string | number)[], part: item.part };
  });
}

/**
 * 解析 multipart/form-data 回包（F7）：`metadata` part 是带 `attachments` 的 JSON 信封，
 * 其余 part 为字节；按 `path`（相对 result.value）把 `null` 占位符替换为 `Uint8Array`。
 */
export async function parseMultipartResponse(
  response: Response,
  expectedRpcId: string
): Promise<RpcCallResult> {
  const body = await response.formData();
  const fields = new Map<string, FormDataEntryValue>();
  for (const [name, entry] of body.entries()) {
    if (fields.has(name)) {
      throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "duplicate binary response field");
    }
    fields.set(name, entry);
  }
  const metadata = fields.get("metadata");
  fields.delete("metadata");
  if (typeof metadata !== "string") {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "missing binary response metadata");
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(metadata);
  } catch {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid binary response metadata");
  }
  const result = parseRpcResponse(envelope, expectedRpcId);
  if (!result.ok) {
    throw new KernelRpcError(result.error.code, result.error.message, result.error.details);
  }
  const attachmentsMeta = isJsonObject(envelope)
    ? parseAttachmentMetadata(envelope.attachments)
    : [];
  const root: { value: JsonValue } = { value: result.value };
  const attachments: RpcAttachment[] = [];
  for (const attachment of attachmentsMeta) {
    const data = fields.get(attachment.part);
    fields.delete(attachment.part);
    if (!(data instanceof Blob)) {
      throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "missing binary response part");
    }
    let parent: unknown = root;
    let key: string | number = "value";
    for (const segment of attachment.path) {
      if (typeof parent !== "object" || parent === null) {
        throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid binary response path");
      }
      const current: unknown = Array.isArray(parent)
        ? parent[key as number]
        : (parent as Record<string, unknown>)[String(key)];
      if (typeof current !== "object" || current === null) {
        throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid binary response path");
      }
      if (Array.isArray(current)) {
        if (
          typeof segment !== "number" ||
          !Number.isSafeInteger(segment) ||
          segment < 0 ||
          segment >= current.length
        ) {
          throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid binary response path");
        }
      } else if (
        typeof segment !== "string" ||
        !Object.prototype.hasOwnProperty.call(current, segment)
      ) {
        throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "invalid binary response path");
      }
      parent = current;
      key = segment;
    }
    const container = parent as Record<string, unknown>;
    if (Array.isArray(parent)) {
      if (typeof key !== "number" || parent[key] !== null) {
        throw new KernelRpcError(
          KERNEL_LOCAL_CODES.badEnvelope,
          "invalid binary response placeholder"
        );
      }
    } else if (container[String(key)] !== null) {
      throw new KernelRpcError(
        KERNEL_LOCAL_CODES.badEnvelope,
        "invalid binary response placeholder"
      );
    }
    const bytes = new Uint8Array(await data.arrayBuffer());
    container[String(key)] = bytes;
    attachments.push({ path: attachment.path, codec: "bytes", bytes });
  }
  if (fields.size !== 0) {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "unexpected binary response fields");
  }
  return { value: root.value, attachments };
}

function errorCodeForHttpStatus(status: number): string {
  switch (status) {
    case 401:
      return KERNEL_LOCAL_CODES.unauthorized;
    case 403:
      return KERNEL_LOCAL_CODES.forbidden;
    case 404:
      return KERNEL_LOCAL_CODES.notFound;
    case 415:
      return KERNEL_LOCAL_CODES.unsupportedMedia;
    case 503:
      return KERNEL_LOCAL_CODES.starting;
    default:
      return KERNEL_LOCAL_CODES.httpError;
  }
}

/**
 * 一元 RPC 调用（F7）。成功返回 `{value, attachments}`；业务失败抛 `KernelRpcError`（带 code/details）。
 * @param baseUrl `kernel_info.baseUrl`（`http://127.0.0.1:<gwPort>/g/<nonce>`）
 * @param ns 命名空间；@param method 方法名（可含 `.`，`$events` 的 `result` 另走 respondEventResult）
 */
export async function rpcCall(
  baseUrl: string,
  ns: string,
  method: string,
  args: JsonObject = {},
  opts: RpcCallOptions = {}
): Promise<RpcCallResult> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.transport, "fetch is unavailable");
  }
  const envelope = buildRpcRequest(ns, method, args);
  const endpoint = envelope.method;
  const url = `${baseUrl.replace(/\/+$/, "")}/api/${endpoint}`;

  let signal = opts.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
    const controller = new AbortController();
    timer = setTimeout(() => {
      controller.abort();
    }, opts.timeoutMs);
    if (signal !== undefined) {
      if (typeof AbortSignal.any === "function")
        signal = AbortSignal.any([signal, controller.signal]);
      else signal.addEventListener("abort", () => controller.abort(), { once: true });
    } else {
      signal = controller.signal;
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(envelope),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (err) {
    if (opts.signal?.aborted === true) {
      throw new KernelRpcError(KERNEL_LOCAL_CODES.aborted, `RPC ${endpoint} aborted`);
    }
    if (timer !== undefined && signal?.aborted === true) {
      throw new KernelRpcError(KERNEL_LOCAL_CODES.timeout, `RPC ${endpoint} timed out`);
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new KernelRpcError(
      KERNEL_LOCAL_CODES.transport,
      `RPC ${endpoint} transport failure: ${message}`
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (!response.ok) {
    let detail: string | undefined;
    try {
      const text = await response.text();
      const parsed: unknown = JSON.parse(text);
      if (isJsonObject(parsed) && typeof parsed.error === "string") detail = parsed.error;
      else if (text !== "") detail = text.slice(0, 200);
    } catch {
      detail = undefined;
    }
    const code =
      response.status === 503 && detail === "kernel_starting"
        ? KERNEL_LOCAL_CODES.starting
        : errorCodeForHttpStatus(response.status);
    throw new KernelRpcError(
      code,
      `RPC ${endpoint} failed: HTTP ${response.status}${detail === undefined ? "" : ` (${detail})`}`,
      detail === undefined ? undefined : { status: response.status, detail }
    );
  }

  const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  let result: RpcResult;
  let attachments: RpcAttachment[] = [];
  if (mediaType === "multipart/form-data") {
    const parsed = await parseMultipartResponse(response, envelope.rpcId);
    return parsed;
  }
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new KernelRpcError(
      KERNEL_LOCAL_CODES.badEnvelope,
      `RPC ${endpoint}: response is not JSON`
    );
  }
  result = parseRpcResponse(json, envelope.rpcId);
  if (!result.ok) {
    throw new KernelRpcError(result.error.code, result.error.message, result.error.details);
  }
  return { value: result.value, attachments };
}

/** 只要 value 的一元调用便捷包装。 */
export async function rpcValue<T = JsonValue>(
  baseUrl: string,
  ns: string,
  method: string,
  args: JsonObject = {},
  opts: RpcCallOptions = {}
): Promise<T> {
  const result = await rpcCall(baseUrl, ns, method, args, opts);
  return result.value as T;
}

export type { RpcResponseEnvelope };
