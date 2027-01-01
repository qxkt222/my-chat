// host/tauri.ts — Tauri 命令/事件的最小底层封装（唯一直接 import @tauri-apps/api 的宿主文件）。
// 面板代码不得直接 import 本文件：一律经 src/host 的 façade（host.*）或 src/kernel。

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** 宿主侧错误码（HostError.code）。 */
export const HOST_ERROR_CODES = {
  denied: "host/denied",
  unavailable: "host/unavailable",
  unsupported: "host/unsupported",
  notTauri: "host/not-tauri",
} as const;

/** 宿主桥错误（带稳定 code，UI 可据此显示本地化文案）。 */
export class HostError extends Error {
  readonly code: string;
  readonly capability: string | undefined;

  constructor(code: string, message: string, capability?: string) {
    super(message);
    this.name = "HostError";
    this.code = code;
    if (capability !== undefined) this.capability = capability;
  }
}

export type InvokeFn = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** 是否运行在 Tauri WebView 内（测试/纯浏览器为 false）。 */
export function isTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as Record<string, unknown>;
  const internals = w["__TAURI_INTERNALS__"];
  return typeof internals === "object" && internals !== null;
}

/**
 * 调用 Tauri 命令（泛型入口；命令名来自 HOST_COMMANDS / KERNEL_COMMANDS 常量）。
 * 非 Tauri 环境抛 HostError(host/not-tauri)，调用方据此降级。
 */
export const invokeTauri: InvokeFn = async (command, args) => {
  if (!isTauriRuntime()) {
    throw new HostError(
      HOST_ERROR_CODES.notTauri,
      `Tauri runtime unavailable for command "${command}"`
    );
  }
  return args === undefined
    ? invoke<unknown>(command)
    : invoke<unknown>(command, args as Record<string, unknown>);
};

export type ListenFn = <T>(event: string, handler: (payload: T) => void) => Promise<() => void>;

/** 订阅 Tauri 事件（返回取消订阅函数；非 Tauri 环境返回 no-op）。 */
export const listenTauri: ListenFn = async <T>(
  event: string,
  handler: (payload: T) => void
): Promise<() => void> => {
  if (!isTauriRuntime()) return () => undefined;
  const unlisten = await listen<T>(event, (e) => {
    handler(e.payload);
  });
  return unlisten;
};

/** base64 → Uint8Array（兼容无 atob 的 Node 测试环境）。 */
export function base64ToBytes(base64: string): Uint8Array {
  if (typeof atob === "function") {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  return new Uint8Array(Buffer.from(base64, "base64"));
}

/** Uint8Array → base64。 */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === "function") {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  return Buffer.from(bytes).toString("base64");
}
