// kernel/mux.ts — WS 多路复用流客户端（F8）：ws://<base>/api/remote.mux。
// 实证 DSH @deepseek-ai/dsh-api-gateway/src/client/stream-client.ts、stream-server.ts：
//   C→S {"type":"open","streamId","endpoint","payload":{"args":{…}}} | {"type":"item","streamId","value"}
//       | {"type":"end","streamId"} | {"type":"cancel","streamId"}
//   S→C {"type":"item","streamId","value"} | {"type":"error","streamId","error":{code,message,details}} | {"type":"end","streamId"}
// 职责：单例懒连接；open(endpoint,args) 返回 AsyncIterable；断线按指数退避（0.5→8s + 抖动）重连，
// 并在新 socket 上按订阅表重发 open（流不跨连接代际）；内核 generation 变化时 reset() 丢弃旧 socket。

import {
  KERNEL_LOCAL_CODES,
  KernelRpcError,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  type MuxClientFrame,
  type RpcFailureError,
} from "./types";

/** mux 需要的最小 WebSocket 形状（便于测试注入假 socket）。 */
export interface MuxSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
}

export type MuxSocketFactory = (url: string) => MuxSocketLike;

export interface MuxTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface MuxBackoff {
  baseMs: number;
  maxMs: number;
  jitter: number;
}

export const DEFAULT_BACKOFF: MuxBackoff = { baseMs: 500, maxMs: 8000, jitter: 0.2 };

export interface MuxOptions {
  /** 由 kernel_info.baseUrl 计算 mux WS 地址；baseUrl 未知时返回 null（保持等待，不建连）。 */
  resolveUrl: () => string | null;
  factory?: MuxSocketFactory;
  backoff?: Partial<MuxBackoff>;
  timers?: MuxTimers;
  random?: () => number;
  /** 连接状态变化（connect / reconnect / close）通知，供 status 使用。 */
  onStateChange?: (state: MuxState) => void;
}

export type MuxState = "idle" | "connecting" | "open" | "reconnecting" | "closed";

/** `http://host:port/g/x` → `ws://host:port/g/x/api/remote.mux`；https → wss。 */
export function toMuxUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  const wsBase = trimmed.replace(/^http(s?):\/\//i, (_m, s: string) =>
    s === "s" ? "wss://" : "ws://"
  );
  return `${wsBase}/api/remote.mux`;
}

const defaultFactory: MuxSocketFactory = (url) => new WebSocket(url) as unknown as MuxSocketLike;

const defaultTimers: MuxTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

/** 退避延迟：min(max, base·2^attempt) + 抖动（0..jitter·base）。 */
export function backoffDelay(
  attempt: number,
  opts: { backoff?: Partial<MuxBackoff>; random?: () => number } = {}
): number {
  const cfg = { ...DEFAULT_BACKOFF, ...opts.backoff };
  const random = opts.random ?? Math.random;
  const exp = cfg.baseMs * Math.pow(2, Math.max(0, attempt));
  const capped = Math.min(cfg.maxMs, exp);
  return Math.round(capped + random() * cfg.jitter * cfg.baseMs);
}

/** 读端游标（单消费者 AsyncIterable + 可 cancel）。 */
class StreamQueue {
  private readonly buffer: JsonValue[] = [];
  private waiters: {
    resolve: (r: IteratorResult<JsonValue>) => void;
    reject: (e: unknown) => void;
  }[] = [];
  private done = false;
  private failure: unknown = undefined;
  private hasFailure = false;

  push(value: JsonValue): void {
    if (this.done || this.hasFailure) return;
    const waiter = this.waiters.shift();
    if (waiter !== undefined) waiter.resolve({ value, done: false });
    else this.buffer.push(value);
  }

  end(): void {
    if (this.done || this.hasFailure) return;
    this.done = true;
    this.flushWaiters();
  }

  fail(error: unknown): void {
    if (this.done || this.hasFailure) return;
    this.hasFailure = true;
    this.failure = error;
    this.flushWaiters();
  }

  private flushWaiters(): void {
    const pending = this.waiters;
    this.waiters = [];
    for (const waiter of pending) {
      if (this.hasFailure) waiter.reject(this.failure);
      else waiter.resolve({ value: undefined, done: true });
    }
  }

  next(): Promise<IteratorResult<JsonValue>> {
    if (this.hasFailure) return Promise.reject(this.failure);
    const buffered = this.buffer.shift();
    if (buffered !== undefined) return Promise.resolve({ value: buffered, done: false });
    if (this.done) return Promise.resolve({ value: undefined, done: true });
    return new Promise<IteratorResult<JsonValue>>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  /** 结束队列并丢弃未读缓冲（cancel 时调用）；挂起的读端以 done 结束而不是永远悬置。 */
  dispose(): void {
    this.buffer.length = 0;
    this.done = true;
    this.flushWaiters();
  }
}

interface StreamEntry {
  streamId: string;
  endpoint: string;
  args: JsonObject;
  queue: StreamQueue;
  closed: boolean;
  /** 已向当前 socket 发送过 open。 */
  openedOnCurrentSocket: boolean;
}

/** `mux.open()` 返回的句柄：可异步迭代（服务端 item），可 cancel，可向双工流上行。 */
export interface MuxStream extends AsyncIterable<JsonValue> {
  readonly streamId: string;
  readonly endpoint: string;
  /** 取消流：发 cancel 帧并结束迭代。 */
  cancel(): void;
  /** 双工上行：向服务端发送 item 帧（RemoteStream uplink）。 */
  send(value: JsonValue): void;
  /** 双工上行结束：发送 end 帧。 */
  end(): void;
}

const OPEN = 1; // WebSocket.OPEN

function parseServerFrame(data: unknown): { type: string; [k: string]: unknown } | null {
  if (typeof data !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isJsonObject(parsed) || typeof parsed.type !== "string") return null;
  return parsed as { type: string; [k: string]: unknown };
}

/** mux 客户端（单例由 src/kernel/gateway 持有；测试可 new 独立实例）。 */
export class Mux {
  private readonly resolveUrl: () => string | null;
  private readonly factory: MuxSocketFactory;
  private readonly backoff: Partial<MuxBackoff>;
  private readonly timers: MuxTimers;
  private readonly random: () => number;
  private readonly onStateChange: ((state: MuxState) => void) | undefined;

  private socket: MuxSocketLike | null = null;
  private state: MuxState = "idle";
  private attempt = 0;
  private reconnectHandle: unknown = null;
  private readonly entries = new Map<string, StreamEntry>();
  private seq = 0;
  /** 每成功 open 一次 +1；用于判断新连接代际。 */
  private generation = 0;
  private disposed = false;

  constructor(options: MuxOptions) {
    this.resolveUrl = options.resolveUrl;
    this.factory = options.factory ?? defaultFactory;
    this.backoff = options.backoff ?? {};
    this.timers = options.timers ?? defaultTimers;
    this.random = options.random ?? Math.random;
    this.onStateChange = options.onStateChange;
  }

  getState(): MuxState {
    return this.state;
  }

  getGeneration(): number {
    return this.generation;
  }

  private setState(next: MuxState): void {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange?.(next);
  }

  /** 懒连接：第一次 open 或 ensureConnected 时才建 socket。 */
  ensureConnected(): void {
    if (this.disposed) return;
    if (this.socket !== null) return;
    const url = this.resolveUrl();
    if (url === null) return;
    this.connect(url);
  }

  private connect(url: string): void {
    this.setState(this.generation === 0 && this.attempt === 0 ? "connecting" : "reconnecting");
    let socket: MuxSocketLike;
    try {
      socket = this.factory(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.addEventListener("open", () => {
      if (this.socket !== socket) return;
      this.attempt = 0;
      this.generation += 1;
      this.setState("open");
      // 重开订阅表（含 $events）：按建立顺序重发 open。
      for (const entry of this.entries.values()) {
        if (entry.closed) continue;
        entry.openedOnCurrentSocket = false;
        this.sendOpen(socket, entry);
      }
    });
    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) return;
      this.handleMessage(event.data);
    });
    const onDown = (): void => {
      if (this.socket !== socket) return;
      this.socket = null;
      for (const entry of this.entries.values()) entry.openedOnCurrentSocket = false;
      if (this.disposed) return;
      this.setState("reconnecting");
      this.scheduleReconnect();
    };
    socket.addEventListener("close", onDown);
    socket.addEventListener("error", onDown);
  }

  private scheduleReconnect(): void {
    if (this.disposed) return;
    if (this.reconnectHandle !== null) return;
    const delay = backoffDelay(this.attempt, { backoff: this.backoff, random: this.random });
    this.attempt += 1;
    this.reconnectHandle = this.timers.setTimeout(() => {
      this.reconnectHandle = null;
      if (this.disposed || this.socket !== null) return;
      const url = this.resolveUrl();
      if (url === null) {
        // baseUrl 尚未就绪：保留订阅表，等 kernel ready 后再 reset()/ensureConnected()。
        return;
      }
      this.connect(url);
    }, delay);
  }

  private sendOpen(socket: MuxSocketLike, entry: StreamEntry): void {
    if (entry.openedOnCurrentSocket) return;
    // socket 尚未 OPEN 时不能标记已发送：等 open 事件后的订阅表重发统一发送。
    if (socket.readyState !== OPEN) return;
    const frame: MuxClientFrame = {
      type: "open",
      streamId: entry.streamId,
      endpoint: entry.endpoint,
      payload: { args: entry.args },
    };
    entry.openedOnCurrentSocket = true;
    this.sendFrame(socket, frame);
  }

  private sendFrame(socket: MuxSocketLike, frame: MuxClientFrame): void {
    if (socket.readyState !== OPEN) return;
    try {
      socket.send(JSON.stringify(frame));
    } catch {
      // socket 已坏：交给 close/error 处理重连
    }
  }

  private handleMessage(data: unknown): void {
    const frame = parseServerFrame(data);
    if (frame === null) return;
    const streamId = frame.streamId;
    if (typeof streamId !== "string") return;
    const entry = this.entries.get(streamId);
    if (entry === undefined) return;
    if (frame.type === "item") {
      entry.queue.push(frame.value as JsonValue);
      return;
    }
    if (frame.type === "end") {
      entry.closed = true;
      this.entries.delete(streamId);
      entry.queue.end();
      return;
    }
    if (frame.type === "error") {
      const raw = isJsonObject(frame.error) ? frame.error : {};
      const error: RpcFailureError = {
        code: typeof raw.code === "string" ? raw.code : "gateway/internal",
        message: typeof raw.message === "string" ? raw.message : "stream failed",
        ...(raw.details === undefined ? {} : { details: raw.details as JsonValue }),
      };
      entry.closed = true;
      this.entries.delete(streamId);
      entry.queue.fail(new KernelRpcError(error.code, error.message, error.details));
    }
  }

  /**
   * 打开一条流。同一 mux 上可并发多条；断线重连后自动重发 open。
   * @param endpoint `<ns>/<method>` 或保留端点 `$events`
   */
  open(endpoint: string, args: JsonObject = {}): MuxStream {
    this.seq += 1;
    const streamId = `s${this.seq}-${this.generation}`;
    const entry: StreamEntry = {
      streamId,
      endpoint,
      args,
      queue: new StreamQueue(),
      closed: false,
      openedOnCurrentSocket: false,
    };
    this.entries.set(streamId, entry);
    this.ensureConnected();
    if (this.socket !== null) this.sendOpen(this.socket, entry);
    const self = this;
    const stream: MuxStream = {
      streamId,
      endpoint,
      cancel(): void {
        if (entry.closed) return;
        entry.closed = true;
        self.entries.delete(streamId);
        if (self.socket !== null) self.sendFrame(self.socket, { type: "cancel", streamId });
        entry.queue.dispose();
      },
      send(value: JsonValue): void {
        if (entry.closed || self.socket === null) return;
        self.sendFrame(self.socket, { type: "item", streamId, value });
      },
      end(): void {
        if (entry.closed || self.socket === null) return;
        self.sendFrame(self.socket, { type: "end", streamId });
      },
      [Symbol.asyncIterator](): AsyncIterator<JsonValue> {
        return {
          next: () => entry.queue.next(),
          return: () => {
            stream.cancel();
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };
    return stream;
  }

  /** 内核 generation 变化：丢弃旧 socket、清退避、立即按新 baseUrl 重连。 */
  reset(): void {
    this.attempt = 0;
    if (this.reconnectHandle !== null) {
      this.timers.clearTimeout(this.reconnectHandle);
      this.reconnectHandle = null;
    }
    const old = this.socket;
    this.socket = null;
    for (const entry of this.entries.values()) entry.openedOnCurrentSocket = false;
    if (old !== null) {
      try {
        old.close(1000, "generation-changed");
      } catch {
        // 忽略关闭异常
      }
    }
    if (this.disposed) return;
    this.setState("reconnecting");
    this.ensureConnected();
  }

  /** 彻底关闭：结束所有流（mux-closed 错误），关闭 socket，不再重连。 */
  close(): void {
    this.disposed = true;
    if (this.reconnectHandle !== null) {
      this.timers.clearTimeout(this.reconnectHandle);
      this.reconnectHandle = null;
    }
    const old = this.socket;
    this.socket = null;
    for (const entry of this.entries.values()) {
      entry.closed = true;
      entry.queue.fail(
        new KernelRpcError(KERNEL_LOCAL_CODES.muxClosed, "kernel stream channel closed")
      );
    }
    this.entries.clear();
    this.setState("closed");
    if (old !== null) {
      try {
        old.close(1000, "client-closed");
      } catch {
        // 忽略关闭异常
      }
    }
  }

  /** 当前活动流数量（测试/诊断）。 */
  activeStreamCount(): number {
    return this.entries.size;
  }
}
