// kernel/client.ts — 把 gateway（kernel_info/状态）+ rpc（F7）+ mux（F8）+ events（$events）组装成 KernelRuntime，
// 并暴露 03 §3.3-A 的 KernelClient（rpc / stream / events / status / subscribeStatus）。
// 依赖方向：app 启动 createKernelRuntime() → start()；断线重连与重订阅由 mux 自主完成。

import type { InvokeFn, ListenFn } from "@/host/tauri";
import { createEventHub, respondRemoteEvent, type KernelEventHub } from "./events";
import { createKernelGateway, type KernelGateway } from "./gateway";
import { Mux, toMuxUrl, type MuxBackoff, type MuxSocketFactory, type MuxTimers } from "./mux";
import { rpcValue } from "./rpc";
import { deriveKernelStatus } from "./status";
import { streamOverMux } from "./streams";
import {
  KERNEL_LOCAL_CODES,
  KernelRpcError,
  type JsonObject,
  type JsonValue,
  type KernelClient,
  type KernelEvent,
  type KernelStatus,
  type RemoteEventResultPayload,
} from "./types";

export interface KernelClientDeps {
  gateway: KernelGateway;
  mux: Mux;
  hub: KernelEventHub;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** 完整（未收窄）KernelClient。 */
export function createKernelClient(deps: KernelClientDeps): KernelClient {
  const { gateway, mux, hub } = deps;
  const now =
    deps.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const statusListeners = new Set<(s: KernelStatus) => void>();

  const currentStatus = (): KernelStatus =>
    deriveKernelStatus(gateway.getSnapshot(), gateway.getLatency());
  const notifyStatus = (): void => {
    if (statusListeners.size === 0) return;
    const next = currentStatus();
    for (const listener of statusListeners) listener(next);
  };
  gateway.subscribe(notifyStatus);

  return {
    async rpc<T = JsonValue>(ns: string, method: string, args: JsonObject = {}): Promise<T> {
      const info = gateway.getSnapshot();
      if (info.state !== "ready" || info.baseUrl === undefined) {
        const code =
          info.state === "starting" || info.state === "restarting"
            ? KERNEL_LOCAL_CODES.starting
            : KERNEL_LOCAL_CODES.notReady;
        throw new KernelRpcError(code, `kernel is ${info.state}`);
      }
      const startedAt = now();
      const value = await rpcValue<JsonValue>(
        info.baseUrl,
        ns,
        method,
        args,
        deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }
      );
      gateway.markLatency(Math.max(0, now() - startedAt));
      return value as T;
    },
    stream(
      ns: string,
      method: string,
      args: JsonObject = {},
      opts: { signal?: AbortSignal } = {}
    ): AsyncIterable<JsonValue> {
      return streamOverMux(mux, ns, method, args, opts);
    },
    events(filter?: string[]): AsyncIterable<KernelEvent> {
      return hub.events(filter);
    },
    status(): KernelStatus {
      return currentStatus();
    },
    subscribeStatus(fn: (s: KernelStatus) => void): () => void {
      statusListeners.add(fn);
      return () => {
        statusListeners.delete(fn);
      };
    },
  };
}

export interface KernelRuntimeDeps {
  invoke?: InvokeFn;
  listen?: ListenFn;
  fetchImpl?: typeof fetch;
  factory?: MuxSocketFactory;
  timers?: MuxTimers;
  random?: () => number;
  backoff?: Partial<MuxBackoff>;
  readyTimeoutMs?: number;
  now?: () => number;
}

/** 内核运行时（gateway + mux + 事件中心 + 完整 client）。 */
export interface KernelRuntime {
  gateway: KernelGateway;
  mux: Mux;
  hub: KernelEventHub;
  client: KernelClient;
  /** 订阅 kernel://status 并拉 kernel_info；就绪即启动 $events 常驻流。 */
  start(): Promise<void>;
  restart(reason?: string): Promise<void>;
  /** 回执$events waterfall（审批卡/提问卡）。 */
  respondEvent(payload: RemoteEventResultPayload): Promise<void>;
  dispose(): void;
}

/**
 * 创建内核运行时。`generation` 变化（新 ready 代际）时：丢弃旧 mux、按新 baseUrl 重连并重开订阅表。
 * @param deps 可注入 invoke/listen/fetch/WebSocket factory/timers（测试用 mock kernel）
 */
export function createKernelRuntime(deps: KernelRuntimeDeps = {}): KernelRuntime {
  const readyTimeoutMs = deps.readyTimeoutMs ?? 30_000;
  const gateway = createKernelGateway({
    ...(deps.invoke === undefined ? {} : { invoke: deps.invoke }),
    ...(deps.listen === undefined ? {} : { listen: deps.listen }),
    readyTimeoutMs,
  });
  const mux = new Mux({
    resolveUrl: () => {
      const snap = gateway.getSnapshot();
      return snap.state === "ready" && snap.baseUrl !== undefined ? toMuxUrl(snap.baseUrl) : null;
    },
    ...(deps.factory === undefined ? {} : { factory: deps.factory }),
    ...(deps.timers === undefined ? {} : { timers: deps.timers }),
    ...(deps.random === undefined ? {} : { random: deps.random }),
    ...(deps.backoff === undefined ? {} : { backoff: deps.backoff }),
  });
  const hub = createEventHub(mux);
  gateway.setOnGenerationChange(() => {
    mux.reset();
    hub.start();
  });
  const client = createKernelClient({
    gateway,
    mux,
    hub,
    ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });

  const ensureEvents = (): void => {
    const snap = gateway.getSnapshot();
    if (snap.state === "ready" && snap.baseUrl !== undefined) hub.start();
  };

  return {
    gateway,
    mux,
    hub,
    client,
    async start() {
      await gateway.start();
      ensureEvents();
    },
    async restart(reason) {
      await gateway.restart(reason);
      ensureEvents();
    },
    async respondEvent(payload) {
      const snap = gateway.getSnapshot();
      if (snap.state !== "ready" || snap.baseUrl === undefined) {
        throw new KernelRpcError(KERNEL_LOCAL_CODES.notReady, `kernel is ${snap.state}`);
      }
      await respondRemoteEvent(
        snap.baseUrl,
        payload,
        deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }
      );
    },
    dispose() {
      hub.stop();
      mux.close();
      gateway.dispose();
    },
  };
}
