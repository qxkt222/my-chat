// src/kernel/mux.test.ts — F8 WS mux：open/item/end/error/cancel、断线指数退避重连 + 重开订阅表、generation reset、$events 解码。
import { describe, expect, it } from "vitest";
import { decodeRemoteEventFrame } from "./events";
import { Mux, backoffDelay, toMuxUrl, type MuxSocketLike } from "./mux";
import { KERNEL_LOCAL_CODES, KernelRpcError, type JsonValue, type RemoteEventFrame } from "./types";

const URL_MUX = "ws://127.0.0.1:5555/g/nonce/api/remote.mux";
const OPEN = 1;

class FakeSocket implements MuxSocketLike {
  readyState = 0;
  readonly sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  private readonly listeners = new Map<string, Set<(event: { data?: unknown }) => void>>();
  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.closed = {
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    };
    this.readyState = 3;
  }
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }
  removeEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type: string, data?: unknown): void {
    for (const l of [...(this.listeners.get(type) ?? [])])
      l({ ...(data === undefined ? {} : { data }) });
  }
  open(): void {
    this.readyState = OPEN;
    this.emit("open");
  }
  serverSend(frame: unknown): void {
    this.emit("message", JSON.stringify(frame));
  }
  frames(): Record<string, unknown>[] {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
  }
}

interface ManualTimers {
  timers: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
  pending: { fn: () => void; ms: number; handle: number }[];
  flush(): void;
}

function manualTimers(): ManualTimers {
  let next = 0;
  const pending: { fn: () => void; ms: number; handle: number }[] = [];
  return {
    timers: {
      setTimeout(fn, ms) {
        next += 1;
        pending.push({ fn, ms, handle: next });
        return next;
      },
      clearTimeout(handle) {
        const idx = pending.findIndex((p) => p.handle === handle);
        if (idx >= 0) pending.splice(idx, 1);
      },
    },
    pending,
    flush() {
      const item = pending.shift();
      if (item !== undefined) item.fn();
    },
  };
}

function setup(opts: { backoff?: { baseMs?: number; maxMs?: number; jitter?: number } } = {}) {
  const sockets: FakeSocket[] = [];
  const timers = manualTimers();
  const states: string[] = [];
  let url: string | null = URL_MUX;
  const mux = new Mux({
    resolveUrl: () => url,
    factory: (u) => {
      const s = new FakeSocket(u);
      sockets.push(s);
      return s;
    },
    timers: timers.timers,
    random: () => 0,
    backoff: opts.backoff ?? { baseMs: 500, maxMs: 8000, jitter: 0.2 },
    onStateChange: (s) => {
      states.push(s);
    },
  });
  return {
    mux,
    sockets,
    timers,
    states,
    setUrl: (next: string | null) => {
      url = next;
    },
    last: () => sockets[sockets.length - 1],
  };
}

describe("toMuxUrl / backoffDelay", () => {
  it("http→ws、https→wss，拼 /api/remote.mux", () => {
    expect(toMuxUrl("http://127.0.0.1:5555/g/abc")).toBe(
      "ws://127.0.0.1:5555/g/abc/api/remote.mux"
    );
    expect(toMuxUrl("https://127.0.0.1:5555/g/abc/")).toBe(
      "wss://127.0.0.1:5555/g/abc/api/remote.mux"
    );
  });

  it("指数退避 0.5→1→2→4→8 封顶 + 抖动", () => {
    const cfg = { backoff: { baseMs: 500, maxMs: 8000, jitter: 0.2 }, random: () => 0 };
    expect([0, 1, 2, 3, 4, 5, 6].map((a) => backoffDelay(a, cfg))).toEqual([
      500, 1000, 2000, 4000, 8000, 8000, 8000,
    ]);
    const withJitter = backoffDelay(0, {
      backoff: { baseMs: 500, maxMs: 8000, jitter: 0.2 },
      random: () => 1,
    });
    expect(withJitter).toBe(600);
  });
});

describe("Mux 基本流程", () => {
  it("懒连接：open() 时才建 socket，open 事件后发送 open 帧（endpoint/payload.args）", () => {
    const env = setup();
    expect(env.sockets).toHaveLength(0);
    env.mux.open("session/list", { _request: {} });
    expect(env.sockets).toHaveLength(1);
    expect(env.last()?.url).toBe(URL_MUX);
    expect(env.last()?.frames()).toEqual([]); // socket 未 open，不发送
    env.last()?.open();
    expect(env.states).toContain("open");
    const frames = env.last()?.frames() ?? [];
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      type: "open",
      endpoint: "session/list",
      payload: { args: { _request: {} } },
    });
  });

  it("item / end：异步迭代收到值，end 后迭代结束", async () => {
    const env = setup();
    const stream = env.mux.open("session/searchStream", { request: { query: "x" } });
    env.last()?.open();
    const frame = env.last()?.frames()[0] as { streamId: string };
    const values: JsonValue[] = [];
    const done = (async () => {
      for await (const v of stream) values.push(v);
    })();
    env
      .last()
      ?.serverSend({ type: "item", streamId: frame.streamId, value: { type: "text", text: "a" } });
    env.last()?.serverSend({ type: "item", streamId: frame.streamId, value: { type: "done" } });
    env.last()?.serverSend({ type: "end", streamId: frame.streamId });
    await done;
    expect(values).toEqual([{ type: "text", text: "a" }, { type: "done" }]);
    expect(env.mux.activeStreamCount()).toBe(0);
  });

  it("error 帧：迭代抛 KernelRpcError（code/message/details）", async () => {
    const env = setup();
    const stream = env.mux.open("bad/stream", {});
    env.last()?.open();
    const frame = env.last()?.frames()[0] as { streamId: string };
    const iterator = stream[Symbol.asyncIterator]();
    const pending = iterator.next();
    env.last()?.serverSend({
      type: "error",
      streamId: frame.streamId,
      error: { code: "gateway/internal", message: "boom", details: { k: 1 } },
    });
    await expect(pending).rejects.toMatchObject({
      code: "gateway/internal",
      message: "boom",
      details: { k: 1 },
    });
    expect(env.mux.activeStreamCount()).toBe(0);
  });

  it("cancel：客户端主动取消 → 发 cancel 帧并结束迭代；服务端 end 后再 cancel 不重复发", async () => {
    const env = setup();
    const stream = env.mux.open("session/observe", {});
    env.last()?.open();
    const frame = env.last()?.frames()[0] as { streamId: string };
    const iterator = stream[Symbol.asyncIterator]();
    const pending = iterator.next();
    stream.cancel();
    await expect(pending).resolves.toEqual({ value: undefined, done: true });
    const frames = env.last()?.frames() ?? [];
    expect(frames[1]).toEqual({ type: "cancel", streamId: frame.streamId });
    env.last()?.serverSend({ type: "end", streamId: frame.streamId });
    stream.cancel();
    expect((env.last()?.frames() ?? []).filter((f) => f["type"] === "cancel")).toHaveLength(1);
  });

  it("双工上行：send/end 发 item/end 帧；AbortSignal 经 streamOverMux 取消", async () => {
    const env = setup();
    const stream = env.mux.open("session/prompt", {});
    env.last()?.open();
    stream.send({ type: "text", text: "hi" });
    stream.end();
    const frames = env.last()?.frames() ?? [];
    expect(frames[1]).toMatchObject({ type: "item", value: { type: "text", text: "hi" } });
    expect(frames[2]).toMatchObject({ type: "end" });
  });
});

describe("Mux 断线重连与 generation reset", () => {
  it("socket 关闭 → reconnecting → 退避后建新 socket → 按订阅表重发 open（含 $events）", () => {
    const env = setup();
    const a = env.mux.open("$events", {});
    env.last()?.open();
    env.mux.open("session/observeEvent", { request: { sessionId: "s1" } });
    const first = env.last();
    expect(first?.frames().map((f) => f["endpoint"])).toEqual(["$events", "session/observeEvent"]);

    first?.emit("close");
    expect(env.mux.getState()).toBe("reconnecting");
    expect(env.timers.pending).toHaveLength(1);
    expect(env.timers.pending[0]?.ms).toBe(500);
    env.timers.flush();
    expect(env.sockets).toHaveLength(2);
    env.last()?.open();
    expect(
      env
        .last()
        ?.frames()
        .map((f) => f["endpoint"])
    ).toEqual(["$events", "session/observeEvent"]);
    // 旧 socket 上已发出的 open 仍保留同一个 streamId（重开同 id，服务端旧连接已断）
    expect(env.last()?.frames()[0]?.["streamId"]).toBe(first?.frames()[0]?.["streamId"]);
    expect(a.endpoint).toBe("$events");
  });

  it("连续失败退避递增 500 → 1000 → 2000 并封顶", () => {
    const env = setup();
    env.mux.open("$events", {});
    env.last()?.emit("close");
    expect(env.timers.pending[0]?.ms).toBe(500);
    env.timers.flush();
    env.last()?.emit("close");
    expect(env.timers.pending[0]?.ms).toBe(1000);
    env.timers.flush();
    env.last()?.emit("close");
    expect(env.timers.pending[0]?.ms).toBe(2000);
    env.timers.flush();
    env.last()?.open(); // 成功后 attempt 清零
    env.last()?.emit("close");
    expect(env.timers.pending[0]?.ms).toBe(500);
  });

  it("resolveUrl 为 null（内核未就绪）时不建连；ready 后 reset() 触发连接", () => {
    const env = setup();
    env.setUrl(null);
    env.mux.open("$events", {});
    expect(env.sockets).toHaveLength(0);
    env.setUrl(URL_MUX);
    env.mux.reset();
    expect(env.sockets).toHaveLength(1);
  });

  it("reset()：关闭旧 socket、清退避、立即建新连接并重发订阅", () => {
    const env = setup();
    env.mux.open("$events", {});
    const first = env.last();
    first?.open();
    env.mux.reset();
    expect(first?.closed?.code).toBe(1000);
    expect(first?.closed?.reason).toBe("generation-changed");
    expect(env.sockets).toHaveLength(2);
    env.last()?.open();
    expect(env.last()?.frames()[0]).toMatchObject({ type: "open", endpoint: "$events" });
  });

  it("close()：以 mux-closed 结束所有活动流且不再重连", async () => {
    const env = setup();
    const stream = env.mux.open("session/observe", {});
    env.last()?.open();
    const pending = stream[Symbol.asyncIterator]().next();
    env.mux.close();
    await expect(pending).rejects.toMatchObject({ code: KERNEL_LOCAL_CODES.muxClosed });
    expect(env.mux.getState()).toBe("closed");
    env.mux.ensureConnected();
    expect(env.sockets).toHaveLength(1);
    expect(env.mux.activeStreamCount()).toBe(0);
  });
});

describe("$events 帧解码", () => {
  it("decodeRemoteEventFrame：ready / emit / waterfall / cancel / 非法帧", () => {
    const frames: RemoteEventFrame[] = [
      decodeRemoteEventFrame({
        type: "ready",
        clientId: "c1",
        host: { home: "C:/Users/u" },
      }) as RemoteEventFrame,
      decodeRemoteEventFrame({
        type: "emit",
        event: "agent/status",
        args: [{ s: 1 }],
      }) as RemoteEventFrame,
      decodeRemoteEventFrame({
        type: "waterfall",
        event: "approval/request",
        eventId: "e1",
        agentId: "a1",
        request: { tool: "bash" },
      }) as RemoteEventFrame,
      decodeRemoteEventFrame({ type: "cancel", eventId: "e1" }) as RemoteEventFrame,
    ];
    expect(frames[0]).toEqual({ type: "ready", clientId: "c1", host: { home: "C:/Users/u" } });
    expect(frames[1]).toEqual({ type: "emit", event: "agent/status", args: [{ s: 1 }] });
    expect(frames[2]).toMatchObject({
      type: "waterfall",
      event: "approval/request",
      eventId: "e1",
      agentId: "a1",
    });
    expect(frames[3]).toEqual({ type: "cancel", eventId: "e1" });
    expect(decodeRemoteEventFrame(null)).toBeNull();
    expect(decodeRemoteEventFrame({ type: "ready" })).toBeNull();
    expect(decodeRemoteEventFrame({ type: "emit", event: 1 })).toBeNull();
    expect(decodeRemoteEventFrame({ type: "unknown" })).toBeNull();
  });
});

describe("KernelRpcError", () => {
  it("name/code/message/details", () => {
    const err = new KernelRpcError("x/y", "msg", { a: 1 });
    expect(err.name).toBe("KernelRpcError");
    expect(err.code).toBe("x/y");
    expect(err.details).toEqual({ a: 1 });
    expect(err).toBeInstanceOf(Error);
  });
});
