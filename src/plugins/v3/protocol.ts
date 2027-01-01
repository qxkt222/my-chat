// plugins/v3/protocol.ts — v3 sandbox iframe ↔ 宿主的 postMessage 协议（白名单 RPC）。
//
// 沙箱 iframe：`srcdoc` + `sandbox="allow-scripts"`（无 allow-same-origin → opaque origin），
// CSP `default-src 'none'; connect-src 'none'`；沙箱内代码拿不到宿主 DOM / Tauri / fetch。
// 一切能力都经本协议的回传消息请求，宿主按 manifest.permissions 白名单逐条裁决（sandbox.ts）。
//
// 信封（两端都带 `__mychat: "mychat-plugin-v3"` 魔数，来源不符/形状不符一律丢弃）：
//   沙箱 → 宿主：ready / rpc / host / storage / settings / net / notify / navigate / log
//   宿主 → 沙箱：init / result（ok|error）/ event / dispose

import type { JsonObject, JsonValue } from "@/kernel/types";

export const V3_PROTOCOL = "mychat-plugin-v3" as const;

export interface SandboxContributions {
  panels: string[];
  settingsPages: string[];
  commands: string[];
}

export interface SandboxRpcRequest {
  __mychat: typeof V3_PROTOCOL;
  type: "rpc";
  callId: string;
  ns: string;
  method: string;
  args?: JsonObject;
}

export interface SandboxHostRequest {
  __mychat: typeof V3_PROTOCOL;
  type: "host";
  callId: string;
  capability: string;
  args?: JsonObject;
}

export interface SandboxStorageRequest {
  __mychat: typeof V3_PROTOCOL;
  type: "storage";
  callId: string;
  op: "get" | "set" | "delete" | "list";
  key?: string;
  value?: string;
}

export interface SandboxSettingsRequest {
  __mychat: typeof V3_PROTOCOL;
  type: "settings";
  callId: string;
  op: "get" | "set";
  key: string;
  value?: string;
}

export interface SandboxNetRequest {
  __mychat: typeof V3_PROTOCOL;
  type: "net";
  callId: string;
  url: string;
  init?: { method?: string; headers?: Record<string, string>; body?: string };
}

export interface SandboxReadyMessage {
  __mychat: typeof V3_PROTOCOL;
  type: "ready";
  contributions?: SandboxContributions;
  /** 引导阶段失败原因（import-failed / activate-failed / invalid-entry…）；正常 ready 无此字段。 */
  error?: string;
}

export interface SandboxNotifyMessage {
  __mychat: typeof V3_PROTOCOL;
  type: "notify";
  message: string;
}

export interface SandboxNavigateMessage {
  __mychat: typeof V3_PROTOCOL;
  type: "navigate";
  hash: string;
}

export interface SandboxLogMessage {
  __mychat: typeof V3_PROTOCOL;
  type: "log";
  level: string;
  message: string;
}

export type SandboxToHostMessage =
  | SandboxReadyMessage
  | SandboxRpcRequest
  | SandboxHostRequest
  | SandboxStorageRequest
  | SandboxSettingsRequest
  | SandboxNetRequest
  | SandboxNotifyMessage
  | SandboxNavigateMessage
  | SandboxLogMessage;

export interface SandboxInitMessage {
  __mychat: typeof V3_PROTOCOL;
  type: "init";
  pluginId: string;
  permissions: string[];
  panelId?: string;
  locale?: string;
}

export interface SandboxResultOk {
  __mychat: typeof V3_PROTOCOL;
  type: "result";
  callId: string;
  ok: true;
  value: JsonValue;
}

export interface SandboxResultError {
  __mychat: typeof V3_PROTOCOL;
  type: "result";
  callId: string;
  ok: false;
  error: { code: string; message: string; details?: JsonValue };
}

export interface SandboxEventMessage {
  __mychat: typeof V3_PROTOCOL;
  type: "event";
  event: string;
  payload?: JsonValue;
}

export interface SandboxDisposeMessage {
  __mychat: typeof V3_PROTOCOL;
  type: "dispose";
}

export type HostToSandboxMessage =
  | SandboxInitMessage
  | SandboxResultOk
  | SandboxResultError
  | SandboxEventMessage
  | SandboxDisposeMessage;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonArgs(value: unknown): value is JsonObject | undefined {
  return value === undefined || isRecord(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function parseContributions(raw: unknown): SandboxContributions | undefined {
  if (!isRecord(raw)) return undefined;
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  return {
    panels: strings(raw["panels"]),
    settingsPages: strings(raw["settingsPages"]),
    commands: strings(raw["commands"]),
  };
}

/** 严格解析沙箱发来的消息；非对象 / 魔数不符 / 字段非法 → null（宿主丢弃并忽略）。 */
export function parseSandboxMessage(data: unknown): SandboxToHostMessage | null {
  if (!isRecord(data)) return null;
  if (data["__mychat"] !== V3_PROTOCOL) return null;
  const type = data["type"];
  switch (type) {
    case "ready": {
      const error = typeof data["error"] === "string" ? data["error"] : undefined;
      return {
        __mychat: V3_PROTOCOL,
        type,
        ...(data["contributions"] === undefined
          ? {}
          : {
              contributions: parseContributions(data["contributions"]) ?? {
                panels: [],
                settingsPages: [],
                commands: [],
              },
            }),
        ...(error === undefined ? {} : { error }),
      };
    }
    case "rpc": {
      const callId = asString(data["callId"]);
      const ns = asString(data["ns"]);
      const method = asString(data["method"]);
      if (callId === null || ns === null || method === null) return null;
      if (!isJsonArgs(data["args"])) return null;
      return {
        __mychat: V3_PROTOCOL,
        type,
        callId,
        ns,
        method,
        ...(data["args"] === undefined ? {} : { args: data["args"] as JsonObject }),
      };
    }
    case "host": {
      const callId = asString(data["callId"]);
      const capability = asString(data["capability"]);
      if (callId === null || capability === null || !isJsonArgs(data["args"])) return null;
      return {
        __mychat: V3_PROTOCOL,
        type,
        callId,
        capability,
        ...(data["args"] === undefined ? {} : { args: data["args"] as JsonObject }),
      };
    }
    case "storage": {
      const callId = asString(data["callId"]);
      const op = data["op"];
      if (callId === null) return null;
      if (op !== "get" && op !== "set" && op !== "delete" && op !== "list") return null;
      const key = data["key"];
      const value = data["value"];
      if (key !== undefined && typeof key !== "string") return null;
      if (value !== undefined && typeof value !== "string") return null;
      return {
        __mychat: V3_PROTOCOL,
        type,
        callId,
        op,
        ...(typeof key === "string" ? { key } : {}),
        ...(typeof value === "string" ? { value } : {}),
      };
    }
    case "settings": {
      const callId = asString(data["callId"]);
      const op = data["op"];
      const key = data["key"];
      const value = data["value"];
      if (callId === null || typeof key !== "string" || key === "") return null;
      if (op !== "get" && op !== "set") return null;
      if (value !== undefined && typeof value !== "string") return null;
      return {
        __mychat: V3_PROTOCOL,
        type,
        callId,
        op,
        key,
        ...(typeof value === "string" ? { value } : {}),
      };
    }
    case "net": {
      const callId = asString(data["callId"]);
      const url = asString(data["url"]);
      if (callId === null || url === null) return null;
      const initRaw = data["init"];
      let init: SandboxNetRequest["init"];
      if (isRecord(initRaw)) {
        init = {};
        if (typeof initRaw["method"] === "string") init.method = initRaw["method"];
        if (typeof initRaw["body"] === "string") init.body = initRaw["body"];
        if (isRecord(initRaw["headers"])) {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(initRaw["headers"])) {
            if (typeof v === "string") headers[k] = v;
          }
          init.headers = headers;
        }
      }
      return { __mychat: V3_PROTOCOL, type, callId, url, ...(init === undefined ? {} : { init }) };
    }
    case "notify": {
      const message = data["message"];
      if (typeof message !== "string") return null;
      return { __mychat: V3_PROTOCOL, type, message };
    }
    case "navigate": {
      const hash = asString(data["hash"]);
      if (hash === null) return null;
      return { __mychat: V3_PROTOCOL, type, hash };
    }
    case "log": {
      const message = data["message"];
      const level = typeof data["level"] === "string" ? data["level"] : "info";
      if (typeof message !== "string") return null;
      return { __mychat: V3_PROTOCOL, type, level, message };
    }
    default:
      return null;
  }
}

/** 宿主 → 沙箱消息构造器（沙箱侧 bootstrap 也按同一形状解析）。 */
export function makeInitMessage(input: {
  pluginId: string;
  permissions: readonly string[];
  panelId?: string;
  locale?: string;
}): SandboxInitMessage {
  return {
    __mychat: V3_PROTOCOL,
    type: "init",
    pluginId: input.pluginId,
    permissions: [...input.permissions],
    ...(input.panelId !== undefined ? { panelId: input.panelId } : {}),
    ...(input.locale !== undefined ? { locale: input.locale } : {}),
  };
}

export function makeResultOk(callId: string, value: JsonValue): SandboxResultOk {
  return { __mychat: V3_PROTOCOL, type: "result", callId, ok: true, value };
}

export function makeResultError(
  callId: string,
  code: string,
  message: string,
  details?: JsonValue
): SandboxResultError {
  return {
    __mychat: V3_PROTOCOL,
    type: "result",
    callId,
    ok: false,
    error: { code, message, ...(details === undefined ? {} : { details }) },
  };
}

export function makeEventMessage(event: string, payload?: JsonValue): SandboxEventMessage {
  return {
    __mychat: V3_PROTOCOL,
    type: "event",
    event,
    ...(payload === undefined ? {} : { payload }),
  };
}

export function makeDisposeMessage(): SandboxDisposeMessage {
  return { __mychat: V3_PROTOCOL, type: "dispose" };
}

/** 沙箱侧（iframe 内）消息构造器：给测试与文档用；bootstrap 内联同形对象。 */
export function makeRpcRequest(
  callId: string,
  ns: string,
  method: string,
  args: JsonObject = {}
): SandboxRpcRequest {
  return { __mychat: V3_PROTOCOL, type: "rpc", callId, ns, method, args };
}
