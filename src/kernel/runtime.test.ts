// src/kernel/runtime.test.ts — 内核启动态机（F11）+ KernelRuntime（client/rpc/events/status）+ 能力收窄 + generation 重连。
import { describe, expect, it } from "vitest";
import { createKernelRuntime } from "./client";
import {
  KERNEL_AUTH_FAILED_EVENT,
  KERNEL_COMMANDS,
  KERNEL_STATE_TRANSITIONS,
  KERNEL_STATUS_EVENT,
  canTransitionKernelState,
  createKernelGateway,
  normalizeKernelInfo,
} from "./gateway";
import type { MuxSocketLike } from "./mux";
import { narrowKernelClient, parseKernelCapabilities } from "./narrow";
import {
  KERNEL_LOCAL_CODES,
  KernelAccessDeniedError,
  KernelRpcError,
  type JsonObject,
  type KernelClient,
  type KernelEvent,
  type KernelInfo,
} from "./types";
import { deriveKernelStatus, connStateFromKernelState, DEGRADED_LATENCY_MS } from "./status";

const BASE = "http://127.0.0.1:5555/g/nonce";
const OPEN = 1;

function info(partial: Partial<KernelInfo>): KernelInfo {
  return { state: "starting", generation: 0, kernelVersion: "0.4.0-rc.2", ...partial };
}

class FakeSocket implements MuxSocketLike {
  readyState = 0;
  readonly sent: string[] = [];
  closed = false;
  private readonly listeners = new Map<string, Set<(e: { data?: unknown }) => void>>();
  constructor(readonly url: string) {}
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  addEventListener(type: string, l: (e: { data?: unknown }) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(l);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, l: (e: { data?: unknown }) => void): void {
    this.listeners.get(type)?.delete(l);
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

describe("内核启动态机（F11：starting/ready/restarting/failed）", () => {
  it("转移表：ready → starting 非法；其余合法路径存在", () => {
    expect(canTransitionKernelState("starting", "ready")).toBe(true);
    expect(canTransitionKernelState("starting", "failed")).toBe(true);
    expect(canTransitionKernelState("ready", "restarting")).toBe(true);
    expect(canTransitionKernelState("ready", "failed")).toBe(true);
    expect(canTransitionKernelState("ready", "starting")).toBe(false);
    expect(canTransitionKernelState("restarting", "ready")).toBe(true);
    expect(canTransitionKernelState("restarting", "failed")).toBe(true);
    expect(canTransitionKernelState("failed", "restarting")).toBe(true);
    expect(KERNEL_STATE_TRANSITIONS.starting).toContain("starting");
  });

  it("normalizeKernelInfo 校验 state 并保留可选字段", () => {
    expect(
      normalizeKernelInfo({
        state: "ready",
        generation: 2,
        kernelVersion: "0.4.0-rc.2",
        baseUrl: BASE,
      })
    ).toEqual({
      state: "ready",
      generation: 2,
      kernelVersion: "0.4.0-rc.2",
      baseUrl: BASE,
    });
    expect(() => normalizeKernelInfo({ state: "bogus" })).toThrow(KernelRpcError);
    expect(() => normalizeKernelInfo(null)).toThrow(KernelRpcError);
  });

  it("start() 先订阅 kernel://status 再拉 kernel_info；状态更新驱动快照与订阅", async () => {
    const captured: { handler: ((info: KernelInfo) => void) | null } = { handler: null };
    const calls: string[] = [];
    const gw = createKernelGateway({
      invoke: async (cmd) => {
        calls.push(cmd);
        expect(cmd).toBe(KERNEL_COMMANDS.info);
        return info({ state: "starting" });
      },
      listen: async (event, handler) => {
        if (event === "kernel://status") captured.handler = handler as (info: KernelInfo) => void;
        return () => undefined;
      },
    });
    const seen: string[] = [];
    gw.subscribe(() => seen.push(gw.getSnapshot().state));
    expect(gw.getSnapshot().state).toBe("starting");
    await gw.start();
    expect(captured.handler).not.toBeNull();
    captured.handler?.(info({ state: "ready", generation: 1, baseUrl: BASE }));
    expect(gw.getSnapshot().state).toBe("ready");
    expect(gw.getSnapshot().baseUrl).toBe(BASE);
    captured.handler?.(info({ state: "starting" })); // 非法转移（ready → starting）被忽略
    expect(gw.getSnapshot().state).toBe("ready");
    captured.handler?.(info({ state: "restarting", generation: 1 }));
    expect(gw.getSnapshot().state).toBe("restarting");
    expect(seen).toEqual(["starting", "ready", "restarting"]); // 订阅后首次回调读到当前快照，再是 ready、restarting
  });

  it("generation 变化（新 ready 代际）才触发 onGenerationChange", async () => {
    const captured: { handler: ((info: KernelInfo) => void) | null } = { handler: null };
    const infos: KernelInfo[] = [info({ state: "ready", generation: 1, baseUrl: BASE })];
    const gw = createKernelGateway({
      invoke: async () => infos.shift() ?? info({ state: "ready", generation: 1, baseUrl: BASE }),
      listen: async (event, handler) => {
        if (event === "kernel://status") captured.handler = handler as (info: KernelInfo) => void;
        return () => undefined;
      },
    });
    const generations: number[] = [];
    gw.setOnGenerationChange((i) => generations.push(i.generation));
    await gw.start();
    expect(generations).toEqual([1]);
    captured.handler?.(info({ state: "ready", generation: 1, baseUrl: BASE })); // 同代际：不触发
    expect(generations).toEqual([1]);
    captured.handler?.(info({ state: "restarting", generation: 1 }));
    captured.handler?.(
      info({ state: "ready", generation: 2, baseUrl: "http://127.0.0.1:6666/g/n2" })
    );
    expect(generations).toEqual([1, 2]);
  });

  it("restart() 乐观置 restarting 并 invoke kernel_restart{reason}；logTail 透传 n", async () => {
    const invoked: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
    const gw = createKernelGateway({
      invoke: async (cmd, args) => {
        invoked.push({ cmd, args });
        if (cmd === KERNEL_COMMANDS.info)
          return info({ state: "ready", generation: 1, baseUrl: BASE });
        if (cmd === KERNEL_COMMANDS.restart) return null;
        if (cmd === KERNEL_COMMANDS.logTail) return ["line1", "line2"];
        return null;
      },
      listen: async () => () => undefined,
    });
    await gw.refresh();
    await gw.restart("config");
    expect(
      invoked.some(
        (c) =>
          c.cmd === KERNEL_COMMANDS.restart && (c.args as { reason?: string }).reason === "config"
      )
    ).toBe(true);
    expect(invoked.filter((c) => c.cmd === KERNEL_COMMANDS.info).length).toBeGreaterThanOrEqual(1);
    await expect(gw.logTail(50)).resolves.toEqual(["line1", "line2"]);
    expect(invoked.find((c) => c.cmd === KERNEL_COMMANDS.logTail)?.args).toEqual({ n: 50 });
  });

  it("kernel://auth-failed：反代重换 cookie 仍 401 时前端重新拉 kernel_info 同步态机", async () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    let infoCalls = 0;
    const gw = createKernelGateway({
      invoke: async (cmd) => {
        if (cmd === KERNEL_COMMANDS.info) {
          infoCalls += 1;
          return info({ state: "ready", generation: 1, baseUrl: BASE });
        }
        return null;
      },
      listen: async (event, handler) => {
        handlers.set(event, handler as (payload: unknown) => void);
        return () => undefined;
      },
    });
    await gw.start();
    expect(handlers.has(KERNEL_AUTH_FAILED_EVENT)).toBe(true);
    expect(infoCalls).toBe(1);
    handlers.get(KERNEL_AUTH_FAILED_EVENT)?.({ generation: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(infoCalls).toBe(2);
  });

  it("markLatency：不可变替换 snapshot 引用并通知订阅者（useSyncExternalStore 感知 latency/degraded）", async () => {
    const gw = createKernelGateway({
      invoke: async () => info({ state: "ready", generation: 1, baseUrl: BASE }),
      listen: async () => () => undefined,
    });
    await gw.refresh();
    const before = gw.getSnapshot();
    // 模拟 useSyncExternalStore：收到通知后重读 getSnapshot，仅当引用变化才认为需要重渲染。
    let rendered = before;
    let renders = 0;
    gw.subscribe(() => {
      const next = gw.getSnapshot();
      if (!Object.is(rendered, next)) {
        rendered = next;
        renders += 1;
      }
    });
    gw.markLatency(5);
    const afterLow = gw.getSnapshot();
    expect(Object.is(afterLow, before)).toBe(false); // 引用必须换新
    expect(afterLow).toEqual(before); // 字段不变（KernelInfo 语义不因延迟测量而改）
    expect(renders).toBe(1);
    expect(rendered).toBe(afterLow);
    expect(gw.getLatency()).toBe(5);
    expect(deriveKernelStatus(afterLow, gw.getLatency()).state).toBe("ready");

    gw.markLatency(DEGRADED_LATENCY_MS + 100);
    const afterHigh = gw.getSnapshot();
    expect(Object.is(afterHigh, afterLow)).toBe(false);
    expect(renders).toBe(2);
    expect(deriveKernelStatus(rendered, gw.getLatency()).state).toBe("degraded");
  });

  it("waitForReady：已 ready 立即返回；超时抛 kernel/timeout；failed 抛 kernel/not-ready", async () => {
    const gwReady = createKernelGateway({
      invoke: async () => info({ state: "ready", generation: 1, baseUrl: BASE }),
      listen: async () => () => undefined,
    });
    await gwReady.refresh();
    await expect(gwReady.waitForReady(50)).resolves.toMatchObject({
      state: "ready",
      baseUrl: BASE,
    });

    const gwPending = createKernelGateway({
      invoke: async () => info({ state: "starting" }),
      listen: async () => () => undefined,
    });
    await gwPending.refresh();
    await expect(gwPending.waitForReady(10)).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.timeout,
    });

    const captured: { handler: ((i: KernelInfo) => void) | null } = { handler: null };
    const gwFail = createKernelGateway({
      invoke: async () => info({ state: "starting" }),
      listen: async (e, h) => {
        if (e === KERNEL_STATUS_EVENT) captured.handler = h as (i: KernelInfo) => void;
        return () => undefined;
      },
    });
    await gwFail.start();
    const waiting = gwFail.waitForReady(1000);
    captured.handler?.(info({ state: "failed", error: "exit 3" }));
    await expect(waiting).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.notReady,
      message: "exit 3",
    });
  });
});

describe("deriveKernelStatus（KernelState → KernelConnState）", () => {
  it("starting/restarting → connecting；ready → ready；failed → down；高延迟 → degraded", () => {
    expect(connStateFromKernelState("starting")).toBe("connecting");
    expect(connStateFromKernelState("restarting")).toBe("connecting");
    expect(connStateFromKernelState("failed")).toBe("down");
    expect(deriveKernelStatus(info({ state: "ready", baseUrl: BASE }), 12)).toMatchObject({
      state: "ready",
      version: "0.4.0-rc.2",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 12,
    });
    expect(
      deriveKernelStatus(info({ state: "ready", baseUrl: BASE }), DEGRADED_LATENCY_MS + 1).state
    ).toBe("degraded");
    expect(deriveKernelStatus(info({ state: "failed" }), null).state).toBe("down");
    expect(deriveKernelStatus(info({ state: "starting" }), null).state).toBe("connecting");
  });
});

describe("KernelRuntime（gateway + mux + events + client）", () => {
  function makeRuntime() {
    let kernelState: KernelInfo = info({ state: "starting" });
    const captured: { handler: ((payload: KernelInfo) => void) | null } = { handler: null };
    const sockets: FakeSocket[] = [];
    const fetchCalls: { url: string; body: Record<string, unknown> }[] = [];
    let fetchValue: (url: string) => unknown = () => ({ ok: true });
    const runtime = createKernelRuntime({
      invoke: async (cmd) => {
        if (cmd === KERNEL_COMMANDS.info) return kernelState;
        if (cmd === KERNEL_COMMANDS.restart) return null;
        return null;
      },
      listen: async (event, handler) => {
        if (event === KERNEL_STATUS_EVENT)
          captured.handler = handler as (payload: KernelInfo) => void;
        return () => undefined;
      },
      factory: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        fetchCalls.push({ url, body });
        const rpcId = String(body["rpcId"]);
        return new Response(
          JSON.stringify({
            type: "server-response",
            rpcId,
            result: { ok: true, value: fetchValue(url) },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }) as typeof fetch,
      now: (() => {
        let t = 100;
        return () => {
          t += 7;
          return t;
        };
      })(),
    });
    return {
      runtime,
      sockets,
      fetchCalls,
      setKernelState: (next: KernelInfo) => {
        kernelState = next;
      },
      pushStatus: (next: KernelInfo) => {
        captured.handler?.(next);
      },
      setFetchValue: (fn: (url: string) => unknown) => {
        fetchValue = fn;
      },
      lastSocket: () => sockets[sockets.length - 1],
    };
  }

  it("start()：未就绪时 rpc 抛 kernel/starting；kernel://status ready 后建 mux、开 $events、rpc 成功并记录延迟", async () => {
    const env = makeRuntime();
    const { runtime } = env;
    await runtime.start();
    expect(runtime.gateway.getSnapshot().state).toBe("starting");
    await expect(runtime.client.rpc("session", "list", { _request: {} })).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.starting,
    });

    env.setFetchValue(() => ({ items: [{ id: "s1" }] }));
    env.setKernelState(info({ state: "ready", generation: 1, baseUrl: BASE }));
    env.pushStatus(info({ state: "ready", generation: 1, baseUrl: BASE }));

    // ready 代际 → mux 建连（ws URL 由 baseUrl 派生）并打开 $events
    expect(env.sockets).toHaveLength(1);
    expect(env.lastSocket()?.url).toBe("ws://127.0.0.1:5555/g/nonce/api/remote.mux");
    env.lastSocket()?.open();
    expect(env.lastSocket()?.frames()[0]).toMatchObject({
      type: "open",
      endpoint: "$events",
      payload: { args: {} },
    });

    const value = await runtime.client.rpc<{ items: { id: string }[] }>("session", "list", {
      _request: {},
    });
    expect(value).toEqual({ items: [{ id: "s1" }] });
    expect(env.fetchCalls[0]?.url).toBe(`${BASE}/api/session/list`);
    expect(env.fetchCalls[0]?.body["method"]).toBe("session/list");
    const status = runtime.client.status();
    expect(status.state).toBe("ready");
    expect(status.latencyMs).not.toBeNull();
  });

  it("$events 流：ready → emit/waterfall/cancel；filter 只放行指定事件名；重连新 ready → reset", async () => {
    const env = makeRuntime();
    const { runtime } = env;
    env.setKernelState(info({ state: "ready", generation: 1, baseUrl: BASE }));
    await runtime.start();
    env.lastSocket()?.open();
    const open = env.lastSocket()?.frames()[0] as { streamId: string };
    const sock = env.lastSocket();
    const events = runtime.client.events(["approval/request"]);
    const iterator = events[Symbol.asyncIterator]();
    const collected: KernelEvent[] = [];
    const pump = (async () => {
      for (;;) {
        const r = await iterator.next();
        if (r.done === true) break;
        const ev = r.value;
        collected.push(ev);
        if (ev.kind === "cancel") break;
      }
    })();
    sock?.serverSend({
      type: "item",
      streamId: open.streamId,
      value: { type: "ready", clientId: "c1", host: { home: "C:/u" } },
    });
    sock?.serverSend({
      type: "item",
      streamId: open.streamId,
      value: { type: "emit", event: "agent/status", args: [1] },
    });
    sock?.serverSend({
      type: "item",
      streamId: open.streamId,
      value: {
        type: "waterfall",
        event: "approval/request",
        eventId: "e1",
        agentId: "a1",
        request: { tool: "bash" },
      },
    });
    sock?.serverSend({
      type: "item",
      streamId: open.streamId,
      value: { type: "cancel", eventId: "e1" },
    });
    await pump;
    expect(collected.map((e) => e.kind)).toEqual(["ready", "waterfall", "cancel"]);
    expect(collected[0]).toMatchObject({ kind: "ready", clientId: "c1", generation: 1 });

    // 断线重连：mux 重开 $events，新 ready → 先 reset 再 ready（generation 2）
    const all = runtime.client.events();
    const it2 = all[Symbol.asyncIterator]();
    const got: KernelEvent[] = [];
    const first = await it2.next();
    got.push(first.value as KernelEvent); // 已收到的 ready（generation 1）
    sock?.emit("close");
    // 推进重连计时：用真实 timer 等待 500ms 退避（random 抖动用默认，最多 ~600ms）
    await new Promise((r) => setTimeout(r, 700));
    const sock2 = env.lastSocket();
    expect(sock2).not.toBe(sock);
    sock2?.open();
    const reopen = sock2?.frames()[0] as { type: string; endpoint: string; streamId: string };
    expect(reopen.type).toBe("open");
    expect(reopen.endpoint).toBe("$events");
    sock2?.serverSend({
      type: "item",
      streamId: reopen.streamId,
      value: { type: "ready", clientId: "c2", host: { home: "C:/u" } },
    });
    const second = await it2.next();
    const third = await it2.next();
    got.push(second.value as KernelEvent, third.value as KernelEvent);
    expect(got.map((e) => e.kind)).toEqual(["ready", "reset", "ready"]);
    expect(third.value).toMatchObject({ kind: "ready", clientId: "c2", generation: 2 });
    await it2.return?.();
  });

  it("generation 变化：旧 socket 被关闭（generation-changed），新 socket 连新 baseUrl 并重发 open", async () => {
    const env = makeRuntime();
    const { runtime } = env;
    env.setKernelState(info({ state: "ready", generation: 1, baseUrl: BASE }));
    await runtime.start();
    const first = env.lastSocket();
    first?.open();
    expect(first?.frames()).toHaveLength(1);

    env.pushStatus(info({ state: "restarting", generation: 1 }));
    env.pushStatus(info({ state: "ready", generation: 2, baseUrl: "http://127.0.0.1:6666/g/n2" }));
    expect(first?.closed).toBe(true);
    const second = env.lastSocket();
    expect(second).not.toBe(first);
    expect(second?.url).toBe("ws://127.0.0.1:6666/g/n2/api/remote.mux");
    second?.open();
    expect(second?.frames().map((f) => f["endpoint"])).toEqual(["$events"]);
  });

  it("respondEvent：POST /api/$events/result（args = RemoteEventResult）", async () => {
    const env = makeRuntime();
    env.setKernelState(info({ state: "ready", generation: 1, baseUrl: BASE }));
    await env.runtime.start();
    await env.runtime.respondEvent({
      clientId: "c1",
      eventId: "e1",
      outcome: { kind: "result", value: { allow: true } },
    });
    const call = env.fetchCalls[env.fetchCalls.length - 1];
    expect(call?.url).toBe(`${BASE}/api/$events/result`);
    expect(call?.body["payload"]).toEqual({
      args: { clientId: "c1", eventId: "e1", outcome: { kind: "result", value: { allow: true } } },
    });
  });

  it("dispose()：关闭 mux、结束事件流、摘除内核状态监听", async () => {
    const env = makeRuntime();
    env.setKernelState(info({ state: "ready", generation: 1, baseUrl: BASE }));
    await env.runtime.start();
    env.lastSocket()?.open();
    env.runtime.dispose();
    expect(env.lastSocket()?.closed).toBe(true);
    expect(env.runtime.mux.getState()).toBe("closed");
  });
});

describe("narrowKernelClient（能力收窄：kernel:<ns> / kernel:<ns>.read）", () => {
  function fakeClient(): KernelClient & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      rpc: <T>(ns: string, method: string, _args?: JsonObject) => {
        calls.push(`rpc:${ns}/${method}`);
        return Promise.resolve({ ok: true } as unknown as T);
      },
      stream: (ns: string, method: string) => {
        calls.push(`stream:${ns}/${method}`);
        return (async function* () {
          yield { ok: true };
        })();
      },
      events: () => {
        calls.push("events");
        return (async function* () {
          yield { kind: "ready", clientId: "c", host: { home: "" }, generation: 1 };
        })();
      },
      status: () => ({
        state: "ready",
        version: "1",
        dshVersion: "1",
        latencyMs: 1,
        generation: 1,
      }),
      subscribeStatus: () => () => undefined,
    };
  }

  it("parseKernelCapabilities：write 覆盖 read；非法 token 忽略", () => {
    const map = parseKernelCapabilities([
      "kernel:notes.read",
      "kernel:notes",
      "kernel:music.read",
      "ui:notify",
      "kernel:",
    ]);
    expect(map.get("notes")).toBe("write");
    expect(map.get("music")).toBe("read");
    expect(map.has("")).toBe(false);
    expect(map.get("ui:notify")).toBeUndefined();
  });

  it("builtin 原样返回完整 client", () => {
    const full = fakeClient();
    expect(narrowKernelClient(full, "builtin")).toBe(full);
  });

  it("只放行声明的 ns；.read 仅放行只读前缀方法；未声明一律 permission/denied 且不触达底层", async () => {
    const full = fakeClient();
    const client = narrowKernelClient(full, [
      "kernel:notes.read",
      "kernel:music",
      "kernel:$events",
    ]);
    await expect(client.rpc("notes", "list")).resolves.toEqual({ ok: true });
    await expect(client.rpc("notes", "search")).resolves.toEqual({ ok: true });
    await expect(client.rpc("notes", "delete")).rejects.toMatchObject({
      name: "KernelAccessDeniedError",
      code: "permission/denied",
    });
    await expect(client.rpc("notes", "update")).rejects.toBeInstanceOf(KernelAccessDeniedError);
    await expect(client.rpc("music", "play")).resolves.toEqual({ ok: true });
    await expect(client.rpc("rss", "list")).rejects.toBeInstanceOf(KernelAccessDeniedError);
    await expect(client.rpc("session", "list")).rejects.toBeInstanceOf(KernelAccessDeniedError);
    // stream 同样收窄
    const stream = client.stream("notes", "delete");
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(
      KernelAccessDeniedError
    );
    const okStream = client.stream("music", "watch");
    await expect(okStream[Symbol.asyncIterator]().next()).resolves.toEqual({
      value: { ok: true },
      done: false,
    });
    // 未触达底层被拒的调用
    expect(full.calls).toEqual([
      "rpc:notes/list",
      "rpc:notes/search",
      "rpc:music/play",
      "stream:music/watch",
    ]);
  });

  it("events 需要 kernel:$events；status/subscribeStatus 始终放行", async () => {
    const full = fakeClient();
    const noEvents = narrowKernelClient(full, ["kernel:notes.read"]);
    const it = noEvents.events()[Symbol.asyncIterator]();
    await expect(it.next()).rejects.toBeInstanceOf(KernelAccessDeniedError);
    expect(noEvents.status().state).toBe("ready");
    expect(typeof noEvents.subscribeStatus(() => undefined)).toBe("function");
    expect(full.calls).toEqual([]);

    const withEvents = narrowKernelClient(full, ["kernel:$events"]);
    const first = await withEvents.events()[Symbol.asyncIterator]().next();
    expect(first.value).toMatchObject({ kind: "ready" });
  });
});
