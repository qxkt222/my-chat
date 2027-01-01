// kernel/narrow.ts — 按面板能力令牌收窄 KernelClient（FC-03：`kernel:<ns>` 或 `kernel:<ns>.read`）。
// builtin 面板拿完整 client；插件面板只能调用声明过的命名空间；`.read` 只放行只读方法前缀。
// 未声明的 ns / 方法一律抛 KernelAccessDeniedError(permission/denied)，不发任何网络请求。

import type { PanelCapabilities } from "@/host/narrow";
import { isReadOnlyMethod } from "./remote/registry";
import {
  KernelAccessDeniedError,
  type JsonObject,
  type JsonValue,
  type KernelClient,
  type KernelEvent,
  type KernelStatus,
} from "./types";

export type KernelAccessLevel = "write" | "read";

/** 解析 `kernel:<ns>` / `kernel:<ns>.read` 令牌为 ns → 访问级别（write 覆盖 read）。 */
export function parseKernelCapabilities(
  capabilities: readonly string[]
): Map<string, KernelAccessLevel> {
  const map = new Map<string, KernelAccessLevel>();
  for (const token of capabilities) {
    if (!token.startsWith("kernel:")) continue;
    const rest = token.slice("kernel:".length);
    if (rest === "") continue;
    let ns = rest;
    let level: KernelAccessLevel = "write";
    if (rest.endsWith(".read")) {
      ns = rest.slice(0, -".read".length);
      level = "read";
    }
    const prev = map.get(ns);
    if (prev === undefined || level === "write") map.set(ns, level);
  }
  return map;
}

/** 判断某 ns/method 是否在能力集合内；不允许时抛 KernelAccessDeniedError。 */
export function assertKernelAllowed(
  grants: ReadonlyMap<string, KernelAccessLevel>,
  ns: string,
  method: string
): void {
  const level = grants.get(ns);
  if (level === undefined) {
    throw new KernelAccessDeniedError(`kernel namespace "${ns}" is not granted`, { ns, method });
  }
  if (level === "read" && !isReadOnlyMethod(method)) {
    throw new KernelAccessDeniedError(`kernel method "${ns}/${method}" is not read-only`, {
      ns,
      method,
    });
  }
}

function deniedEvents(): AsyncIterable<KernelEvent> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<KernelEvent> {
      return {
        next: () =>
          Promise.reject(
            new KernelAccessDeniedError("kernel:$events is not granted", { ns: "$events" })
          ),
      };
    },
  };
}

/** 返回一个在首次 next() 时以 err 拒绝的 AsyncIterable（stream 收窄失败用）。 */
function rejectedStream(err: unknown): AsyncIterable<JsonValue> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<JsonValue> {
      return {
        next: () => Promise.reject(err instanceof Error ? err : new Error(String(err))),
      };
    },
  };
}

/** 收窄 KernelClient。`"builtin"` 原样返回。 */
export function narrowKernelClient(
  full: KernelClient,
  capabilities: PanelCapabilities
): KernelClient {
  if (capabilities === "builtin") return full;
  const grants = parseKernelCapabilities(capabilities);
  const eventsAllowed = capabilities.includes("kernel:$events");
  return {
    async rpc<T = JsonValue>(ns: string, method: string, args: JsonObject = {}): Promise<T> {
      assertKernelAllowed(grants, ns, method);
      return full.rpc<T>(ns, method, args);
    },
    stream(
      ns: string,
      method: string,
      args: JsonObject = {},
      opts: { signal?: AbortSignal } = {}
    ): AsyncIterable<JsonValue> {
      try {
        assertKernelAllowed(grants, ns, method);
      } catch (err) {
        return rejectedStream(err);
      }
      return full.stream(ns, method, args, opts);
    },
    events(filter?: string[]): AsyncIterable<KernelEvent> {
      if (!eventsAllowed) return deniedEvents();
      return full.events(filter);
    },
    status(): KernelStatus {
      return full.status();
    },
    subscribeStatus(fn: (s: KernelStatus) => void): () => void {
      return full.subscribeStatus(fn);
    },
  };
}
