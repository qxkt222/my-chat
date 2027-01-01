// kernel/events.ts — `$events` 保留端点的常驻订阅（F8 / FR-AGENT-1）。
// 首帧 item 必为 {type:"ready", clientId, host:{home}}；随后 emit / waterfall / cancel 帧。
// 断线由 mux 透明重连并重发 open("$events")；新连接代际的首帧 ready 会让订阅者看到新的 generation。
// 回执：POST {baseUrl}/api/$events/result，args 即 RemoteEventResult（clientId, eventId, outcome）。

import { rpcCall } from "./rpc";
import type { Mux, MuxStream } from "./mux";
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  type KernelEvent,
  type RemoteEventFrame,
  type RemoteEventResultPayload,
} from "./types";

/** 把 `$events` 的 item 值解码为 RemoteEventFrame；非法帧返回 null（忽略）。 */
export function decodeRemoteEventFrame(value: JsonValue): RemoteEventFrame | null {
  if (!isJsonObject(value) || typeof value.type !== "string") return null;
  switch (value.type) {
    case "ready": {
      if (typeof value.clientId !== "string") return null;
      const host = isJsonObject(value.host) ? value.host : {};
      return {
        type: "ready",
        clientId: value.clientId,
        host: { home: typeof host.home === "string" ? host.home : "" },
      };
    }
    case "emit": {
      if (typeof value.event !== "string") return null;
      const args = Array.isArray(value.args) ? value.args : [];
      return { type: "emit", event: value.event, args: args as JsonValue[] };
    }
    case "waterfall": {
      if (typeof value.event !== "string" || typeof value.eventId !== "string") return null;
      const request = isJsonObject(value.request) ? value.request : {};
      return {
        type: "waterfall",
        event: value.event,
        eventId: value.eventId,
        agentId: typeof value.agentId === "string" ? value.agentId : "",
        request,
      };
    }
    case "cancel":
      if (typeof value.eventId !== "string") return null;
      return { type: "cancel", eventId: value.eventId };
    default:
      return null;
  }
}

/** `$events/result` 回执（一元 RPC，args 为 RemoteEventResult 本身）。 */
export async function respondRemoteEvent(
  baseUrl: string,
  payload: RemoteEventResultPayload,
  opts?: { fetchImpl?: typeof fetch; signal?: AbortSignal }
): Promise<void> {
  await rpcCall(
    baseUrl,
    "$events",
    "result",
    payload as unknown as JsonObject,
    opts === undefined ? {} : opts
  );
}

interface EventSubscriber {
  filter: ReadonlySet<string> | null;
  push: (event: KernelEvent) => void;
  /** 已按 filter 交付过 waterfall 的 eventId（cancel 跟随放行）。 */
  seenEventIds: Set<string>;
}

export interface KernelEventHub {
  /** 启动常驻 `$events` 流（幂等）。 */
  start(): void;
  /** 停止并取消流。 */
  stop(): void;
  /** 当前连接代际（每收到一次 ready 帧 +1）。 */
  generation(): number;
  /** 最近一次 ready 帧（未连上为 null）。 */
  lastReady(): { clientId: string; host: { home: string } } | null;
  /** 事件流（filter 为事件名白名单；ready / reset 帧总是交付）。 */
  events(filter?: string[]): AsyncIterable<KernelEvent>;
  /** 向服务端回执（需要 baseUrl：ready 之后由 client 传入）。 */
  subscribeStatus(listener: (s: "idle" | "open" | "reconnecting" | "closed") => void): () => void;
}

function toKernelEvent(frame: RemoteEventFrame, generation: number): KernelEvent {
  switch (frame.type) {
    case "ready":
      return { kind: "ready", clientId: frame.clientId, host: frame.host, generation };
    case "emit":
      return { kind: "emit", event: frame.event, args: frame.args, generation };
    case "waterfall":
      return {
        kind: "waterfall",
        event: frame.event,
        eventId: frame.eventId,
        agentId: frame.agentId,
        request: frame.request,
        generation,
      };
    case "cancel":
      return { kind: "cancel", eventId: frame.eventId, generation };
  }
}

function matchesFilter(event: KernelEvent, filter: ReadonlySet<string> | null): boolean {
  if (filter === null) return true;
  if (event.kind === "emit" || event.kind === "waterfall") return filter.has(event.event);
  return false; // ready/cancel 单独判定
}

/** 创建事件中心（每个内核网关一个；测试可独立创建）。 */
export function createEventHub(mux: Mux): KernelEventHub {
  let stream: MuxStream | null = null;
  let running = false;
  let generation = 0;
  let ready: { clientId: string; host: { home: string } } | null = null;
  let hadReady = false;
  const subscribers = new Set<EventSubscriber>();
  const statusListeners = new Set<(s: "idle" | "open" | "reconnecting" | "closed") => void>();

  const deliver = (event: KernelEvent): void => {
    for (const sub of subscribers) {
      if (event.kind === "ready" || event.kind === "reset") {
        sub.push(event);
        continue;
      }
      if (event.kind === "cancel") {
        if (sub.filter === null || sub.seenEventIds.has(event.eventId)) {
          sub.seenEventIds.delete(event.eventId);
          sub.push(event);
        }
        continue;
      }
      if (!matchesFilter(event, sub.filter)) continue;
      if (event.kind === "waterfall") sub.seenEventIds.add(event.eventId);
      sub.push(event);
    }
  };

  const pump = async (active: MuxStream): Promise<void> => {
    try {
      for await (const value of active) {
        const frame = decodeRemoteEventFrame(value);
        if (frame === null) continue;
        if (frame.type === "ready") {
          generation += 1;
          ready = { clientId: frame.clientId, host: frame.host };
          // 重连后的新 ready：先让旧代际订阅者看到 reset，再看到 ready。
          if (hadReady) deliver({ kind: "reset", generation, reason: "reconnected" });
          hadReady = true;
        }
        deliver(toKernelEvent(frame, generation));
      }
    } catch {
      // mux 关闭/失败：流结束；不在此处重连（mux 负责）。
    }
    if (stream === active) {
      stream = null;
      running = false;
      for (const listener of statusListeners) listener("closed");
    }
  };

  return {
    start(): void {
      if (running) return;
      running = true;
      stream = mux.open("$events", {});
      for (const listener of statusListeners) listener("open");
      void pump(stream);
    },
    stop(): void {
      const active = stream;
      stream = null;
      running = false;
      if (active !== null) active.cancel();
      for (const listener of statusListeners) listener("closed");
    },
    generation(): number {
      return generation;
    },
    lastReady(): { clientId: string; host: { home: string } } | null {
      return ready;
    },
    events(filter?: string[]): AsyncIterable<KernelEvent> {
      const filterSet = filter === undefined ? null : new Set(filter);
      return {
        [Symbol.asyncIterator](): AsyncIterator<KernelEvent> {
          const queue: KernelEvent[] = [];
          let wake: (() => void) | null = null;
          let closed = false;
          const sub: EventSubscriber = {
            filter: filterSet,
            seenEventIds: new Set<string>(),
            push: (event) => {
              queue.push(event);
              if (wake !== null) {
                const w = wake;
                wake = null;
                w();
              }
            },
          };
          subscribers.add(sub);
          // 迟到订阅者：立即补一个当前代际的 ready（若已连上过），避免等下一个事件才拿到 clientId/host。
          if (ready !== null) {
            sub.push({ kind: "ready", clientId: ready.clientId, host: ready.host, generation });
          }
          const remove = (): void => {
            subscribers.delete(sub);
            closed = true;
            if (wake !== null) {
              const w = wake;
              wake = null;
              w();
            }
          };
          return {
            next: async (): Promise<IteratorResult<KernelEvent>> => {
              for (;;) {
                const item = queue.shift();
                if (item !== undefined) return { value: item, done: false };
                if (closed) return { value: undefined, done: true };
                await new Promise<void>((resolve) => {
                  wake = resolve;
                });
              }
            },
            return: (): Promise<IteratorResult<KernelEvent>> => {
              remove();
              return Promise.resolve({ value: undefined, done: true });
            },
            throw: (err: unknown): Promise<IteratorResult<KernelEvent>> => {
              remove();
              return Promise.reject(err instanceof Error ? err : new Error(String(err)));
            },
          };
        },
      };
    },
    subscribeStatus(listener): () => void {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
  };
}
