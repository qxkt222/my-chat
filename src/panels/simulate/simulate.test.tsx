// @vitest-environment jsdom
// panels/simulate/simulate.test.tsx — 推演面板组件/集成测试（W8-C，mock kernel 按真实 wire 形状断言）。
// 覆盖：三态（加载 / 就绪 / 错误重试）、内核未就绪占位、SCHEMA_TOO_NEW 只读、空态+新建推演（session/create +
// chat/sim.putConversation + 深链）、列表分组/搜索/切换/删除确认、迁移会话（mc-sim-* / mc-work-*）打开并续一轮、
// 中断（session/cancel）、错误码 UI（MISSING_CREDENTIAL / NO_MODEL / RATE_LIMIT）、世界状态/状态表/时间线编辑保存、
// 配置保存与 *Due 清除、stateSyncDue 手动同步（确定性提取 / 无标记）、归档只读、会话日志缺失自愈、继续推演/时间推进/
// 掷骰、英文回退、i18n 分片完整性。

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { simulateV6Messages } from "@/lib/i18n/v6/simulate";
import { KernelRpcError, type JsonObject, type JsonValue, type KernelInfo } from "@/kernel/types";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { deferred } from "@/test/helpers";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import SimulatePanel from "./index";
import { CONTINUE_PROMPT, timeStepPrompt } from "./logic";

type Rec = Record<string, unknown>;

const jv = (value: unknown): JsonValue => value as JsonValue;

// ── 测试夹具：合成记录 / 会话事件 ────────────────────────────────────────────

function conv(over: Rec = {}): Rec {
  return {
    sessionId: "mc-sim-legacy1",
    id: "legacy1",
    title: "旧推演 A",
    type: "story",
    stateMode: "text",
    pacing: "turn",
    stateUpdate: "inline",
    autoRounds: 3,
    setup: "一个旧世界",
    worldState: "旧世界状态",
    stateTable: {},
    timeLabel: "第 3 天",
    timeline: [{ time: "第 1 天", event: "开局" }],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    ...over,
  };
}

function evUser(seq: number, text: string, kind = "user"): unknown {
  return {
    type: "event",
    event: {
      type: "user/message",
      seq,
      time: seq,
      data: {
        id: `u${String(seq)}`,
        role: "user",
        content: [{ type: "text", text }],
        source: { kind },
      },
    },
  };
}

function evAssistant(seq: number, text: string): unknown {
  return {
    type: "event",
    event: {
      type: "assistant/message",
      seq,
      time: seq,
      data: {
        turn: 1,
        step: 1,
        message: { id: `a${String(seq)}`, role: "assistant", content: [{ type: "text", text }] },
        stream: [],
      },
    },
  };
}

function evTurnEnd(seq: number, reason: unknown): unknown {
  return { type: "event", event: { type: "turn/end", seq, time: seq, data: { turn: 1, reason } } };
}

function createBus(): PanelEventBus {
  const map = new Map<string, Set<(payload: unknown) => void>>();
  return {
    on: (event, handler) => {
      const set = map.get(event) ?? new Set<(payload: unknown) => void>();
      const h = handler as (payload: unknown) => void;
      set.add(h);
      map.set(event, set);
      return () => {
        set.delete(h);
      };
    },
    off: (event, handler) => {
      map.get(event)?.delete(handler as (payload: unknown) => void);
    },
    emit: (event, payload) => {
      for (const l of [...(map.get(event) ?? [])]) l(payload);
    },
  };
}

// ── 内存内核世界（按真实 wire 形状模拟 chat/sim.* + session/*）────────────────

interface ReplySpec {
  text?: string;
  reason?: unknown;
}

interface WorldOptions {
  convs?: Rec[];
  events?: Record<string, unknown[]>;
  defaults?: unknown;
  params?: string;
  locale?: PanelI18n["locale"];
  kernelInfo?: Partial<KernelInfo>;
  missingSessions?: string[];
}

type WaitImpl = (sid: string) => unknown;

interface World {
  mock: MockKernel;
  host: MockHost;
  navigate: ReturnType<typeof vi.fn>;
  store: Map<string, Rec>;
  events: Map<string, unknown[]>;
  knownSessions: Set<string>;
  cancelled: string[];
  globals: { schemaVersion: number; defaults: unknown };
  reply: ReplySpec | null;
  waitImpl: WaitImpl | null;
  bus: PanelEventBus;
  params: string;
  locale: PanelI18n["locale"];
  callsOf: (ns: string, method: string) => JsonObject[];
  push: (sid: string, item: unknown) => void;
  nextSeq: (sid: string) => number;
  render: () => ReturnType<typeof render>;
}

function createWorld(opts: WorldOptions = {}): World {
  const mock = createMockKernel(opts.kernelInfo === undefined ? {} : { info: opts.kernelInfo });
  const host = createMockHost();
  const navigate = vi.fn();
  const store = new Map<string, Rec>();
  for (const c of opts.convs ?? []) store.set(String(c["sessionId"]), c);
  const events = new Map<string, unknown[]>(Object.entries(opts.events ?? {}));
  const knownSessions = new Set<string>([...store.keys(), ...Object.keys(opts.events ?? {})]);
  for (const missing of opts.missingSessions ?? []) knownSessions.delete(missing);
  const cancelled: string[] = [];
  const globals: { schemaVersion: number; defaults: unknown } = {
    schemaVersion: 1,
    defaults: opts.defaults ?? null,
  };

  const nextSeq = (sid: string): number => {
    const list = events.get(sid) ?? [];
    let max = 0;
    for (const r of list) {
      const ev = (r as { event?: { seq?: unknown } }).event;
      if (typeof ev?.seq === "number" && ev.seq > max) max = ev.seq;
    }
    return max + 1;
  };
  const push = (sid: string, item: unknown): void => {
    const list = events.get(sid) ?? [];
    list.push(item);
    events.set(sid, list);
  };

  const world: World = {
    mock,
    host,
    navigate,
    store,
    events,
    knownSessions,
    cancelled,
    globals,
    reply: null,
    waitImpl: null,
    bus: createBus(),
    params: opts.params ?? "",
    locale: opts.locale ?? "zh-CN",
    callsOf: (ns, method) =>
      mock.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args),
    push,
    nextSeq,
    render: () => {
      const props: PanelProps = {
        panelId: "simulate",
        params: new URLSearchParams(world.params),
        navigate,
        host: host.host,
        kernel: mock.client,
        i18n: { locale: world.locale, t: (key) => key },
        events: world.bus,
      };
      return render(<SimulatePanel {...props} />);
    },
  };

  // chat/sim.*（mychat_sim 域）
  mock.handle("chat", "sim.listConversations", () => jv([...store.values()]));
  mock.handle("chat", "sim.getConversation", (args) => {
    const sid = String(args["sessionId"] ?? "");
    return jv(store.get(sid) ?? null);
  });
  mock.handle("chat", "sim.putConversation", (args) => {
    const rec = { ...(args["record"] as Rec) };
    const sid = String(rec["sessionId"] ?? "");
    const stored = { ...rec };
    delete stored["sessionId"];
    if (typeof stored["id"] !== "string" || stored["id"] === "") stored["id"] = sid;
    store.set(sid, stored);
    knownSessions.add(sid);
    return jv({ ...stored, sessionId: sid });
  });
  mock.handle("chat", "sim.patchConversation", (args) => {
    const sid = String(args["sessionId"] ?? "");
    const patch = args["patch"] as Rec;
    const existing = store.get(sid);
    if (existing === undefined) {
      throw new KernelRpcError("chat/not-found", `sim 会话不存在：${sid}`);
    }
    const { sessionId: _ignored, ...rest } = patch;
    void _ignored;
    const merged = { ...existing, ...rest, id: existing["id"] };
    store.set(sid, merged);
    return jv({ ...merged, sessionId: sid });
  });
  mock.handle("chat", "sim.deleteConversation", (args) => {
    const sid = String(args["sessionId"] ?? "");
    return jv({ deleted: store.delete(sid) });
  });
  mock.handle("chat", "sim.getGlobal", () => jv({ ...globals }));
  mock.handle("chat", "sim.patchGlobal", (args) => {
    const patch = args["patch"] as Rec;
    if (patch["defaults"] !== undefined) globals.defaults = patch["defaults"];
    return jv({ ...globals });
  });

  // DSH 原生 session/*
  mock.handle("session", "create", (args) => {
    const req = args["request"] as Rec;
    const sid = String(req["sessionId"] ?? `session-${String(knownSessions.size + 1)}`);
    knownSessions.add(sid);
    if (!events.has(sid)) events.set(sid, []);
    return jv({ sessionId: sid, agentPreset: String(req["agentPreset"] ?? "") });
  });
  mock.handle("session", "prompt", (args) => {
    const req = args["request"] as Rec;
    const sid = String(req["sessionId"] ?? "");
    if (!knownSessions.has(sid)) {
      throw new KernelRpcError("session/not-found", `session "${sid}" not found`);
    }
    const content = (req["content"] as Array<{ text?: unknown }>)
      .map((p) => String(p.text ?? ""))
      .join("");
    push(sid, evUser(nextSeq(sid), content));
    return jv({ accepted: true });
  });
  mock.handle("session", "wait", (args) => {
    const req = args["request"] as Rec;
    const sid = String(req["sessionId"] ?? "");
    if (world.waitImpl !== null) return jv(world.waitImpl(sid));
    const reply = world.reply;
    if (reply !== null) {
      world.reply = null;
      if (reply.reason !== undefined) {
        push(sid, evTurnEnd(nextSeq(sid), reply.reason));
      } else {
        push(sid, evAssistant(nextSeq(sid), reply.text ?? ""));
        push(sid, evTurnEnd(nextSeq(sid), { kind: "completed" }));
      }
    }
    return jv({
      reason: "idle",
      state: { cursor: 0, active: true, running: false, queue: null, pendingInput: [] },
      output: { records: [], truncated: false },
    });
  });
  mock.handle("session", "cancel", (args) => {
    const req = args["request"] as Rec;
    const sid = String(req["sessionId"] ?? "");
    cancelled.push(sid);
    push(sid, evTurnEnd(nextSeq(sid), { kind: "aborted", reason: { kind: "user" } }));
    return jv({ accepted: true });
  });
  mock.handle("session", "events", (args) => {
    const req = args["request"] as Rec;
    const address = req["address"] as Rec;
    const sid = String(address["sessionId"] ?? "");
    if (!knownSessions.has(sid)) {
      throw new KernelRpcError("session/not-found", `session "${sid}" not found`);
    }
    const records = events.get(sid) ?? [];
    return jv({ records: [...records], hasMore: false, cursor: records.length });
  });

  return world;
}

function textOf(testId: string): string {
  return screen.getByTestId(testId).textContent ?? "";
}

function inputValue(testId: string): string {
  return (screen.getByTestId(testId) as HTMLInputElement | HTMLTextAreaElement).value;
}

function changeValue(testId: string, value: string): void {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// ── 1. 三态 / 内核降级 ──────────────────────────────────────────────────────

describe("simulate · 三态与降级", () => {
  it("加载态 → 就绪：chat/sim.listConversations 走 chat ns 的 sim.* 零参方法；渲染侧栏与当前推演", async () => {
    const gate = deferred<unknown>();
    const world = createWorld({
      events: { "mc-sim-legacy1": [evUser(1, "旧行动"), evAssistant(2, "旧回忆")] },
    });
    world.mock.handle("chat", "sim.listConversations", () => gate.promise as Promise<JsonValue>);
    world.render();
    expect(screen.getByTestId("sim-loading")).toBeTruthy();
    expect(screen.getByTestId("sim-loading").getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      gate.resolve([conv()]);
    });
    await screen.findByTestId("sim-sidebar");
    expect(world.callsOf("chat", "sim.listConversations")[0]).toEqual({});
    expect(textOf("sim-conv-mc-sim-legacy1")).toContain("旧推演 A");
    expect(textOf("sim-time-label")).toContain("第 3 天");
    expect(await screen.findByText("旧回忆")).toBeTruthy();
  });

  it("内核未就绪：显示降级占位不崩、不发任何 RPC；恢复 ready 后自动加载", async () => {
    const world = createWorld({ kernelInfo: { state: "starting" }, convs: [conv()] });
    world.render();
    expect(screen.getByTestId("sim-degraded")).toBeTruthy();
    expect(textOf("sim-degraded")).toContain("内核连接中");
    expect(world.mock.calls).toHaveLength(0);

    act(() => {
      world.mock.setState("ready");
    });
    await screen.findByTestId("sim-sidebar");
    expect(world.callsOf("chat", "sim.listConversations")).toHaveLength(1);
  });

  it("启动失败：错误条显示错误码 + 重试成功；SCHEMA_TOO_NEW → 只读横幅（不崩）", async () => {
    const world = createWorld({ convs: [conv()] });
    world.mock.failNext(
      "chat",
      "sim.listConversations",
      "chat/storage-unavailable",
      "存储域打不开"
    );
    world.render();
    const bootError = await screen.findByTestId("sim-boot-error");
    expect(bootError.textContent).toContain("存储暂不可用");
    expect(textOf("sim-boot-error-bar-code")).toBe("chat/storage-unavailable");

    fireEvent.click(screen.getByTestId("sim-boot-error-bar-retry"));
    await screen.findByTestId("sim-sidebar");
    expect(textOf("sim-conv-mc-sim-legacy1")).toContain("旧推演 A");

    cleanup();
    const world2 = createWorld({ convs: [conv()] });
    world2.mock.failNext(
      "chat",
      "sim.listConversations",
      "SCHEMA_TOO_NEW",
      "written by newer version"
    );
    world2.render();
    const banner = await screen.findByTestId("sim-readonly-banner");
    expect(banner.textContent).toContain("SCHEMA_TOO_NEW");
    expect(screen.queryByTestId("sim-sidebar")).toBeTruthy();
  });

  it("空态：无推演 → 欢迎页 + 侧栏空提示", async () => {
    const world = createWorld({ convs: [] });
    world.render();
    const welcome = await screen.findByTestId("sim-welcome");
    expect(welcome.textContent).toContain("欢迎来到推演室");
    expect(textOf("sim-sidebar-empty")).toContain("还没有推演会话");
  });
});

// ── 2. 新建推演 ─────────────────────────────────────────────────────────────

describe("simulate · 新建推演", () => {
  it("新建：类型预设卡 + 世界观 → session/create（同 id + agentPreset mychat-sim）→ chat/sim.putConversation → 深链", async () => {
    const world = createWorld({
      convs: [],
      defaults: {
        type: "story",
        stateMode: "text",
        pacing: "turn",
        stateUpdate: "every",
        autoRounds: 2,
        setup: "默认设定",
      },
    });
    world.render();
    await screen.findByTestId("sim-welcome");

    fireEvent.click(screen.getByTestId("sim-new-button"));
    const form = await screen.findByTestId("sim-new-form");
    expect(form).toBeTruthy();
    // 默认配置来自 chat/sim.getGlobal.defaults
    expect(inputValue("sim-new-setup")).toBe("默认设定");
    expect(world.callsOf("chat", "sim.getGlobal")[0]).toEqual({});

    // 选沙盒卡：推荐 stateMode=text / pacing=time / stateUpdate=lazy
    fireEvent.click(screen.getByTestId("sim-type-sandbox"));
    expect(screen.getByTestId("sim-type-sandbox").getAttribute("aria-pressed")).toBe("true");
    changeValue("sim-new-setup", "群岛纪元");
    fireEvent.click(screen.getByTestId("sim-new-save-default"));
    fireEvent.click(screen.getByTestId("sim-new-submit"));

    await waitFor(() => {
      expect(world.callsOf("session", "create")).toHaveLength(1);
    });
    const createArgs = world.callsOf("session", "create")[0];
    expect(Object.keys(createArgs ?? {})).toEqual(["request"]);
    const req = (createArgs?.["request"] ?? {}) as Rec;
    const sessionId = String(req["sessionId"]);
    expect(sessionId).toMatch(/^mc-sim-/);
    expect(req["agentPreset"]).toBe("mychat-sim");
    expect(Object.keys(req).sort()).toEqual(["agentPreset", "sessionId"]);

    const putArgs = world.callsOf("chat", "sim.putConversation")[0];
    expect(Object.keys(putArgs ?? {})).toEqual(["record"]);
    const rec = (putArgs?.["record"] ?? {}) as Rec;
    expect(rec["sessionId"]).toBe(sessionId);
    expect(rec["id"]).toBe(sessionId);
    expect(rec["title"]).toBe("世界沙盒 #1");
    expect(rec["type"]).toBe("sandbox");
    expect(rec["stateMode"]).toBe("text");
    expect(rec["pacing"]).toBe("time");
    expect(rec["stateUpdate"]).toBe("lazy");
    expect(rec["autoRounds"]).toBe(2);
    expect(rec["setup"]).toBe("群岛纪元");
    expect(rec["timeline"]).toEqual([]);
    expect(rec["stateTable"]).toEqual({});

    // 设为默认 → chat/sim.patchGlobal {patch:{defaults}}
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchGlobal")).toHaveLength(1);
    });
    const gArgs = world.callsOf("chat", "sim.patchGlobal")[0];
    expect(Object.keys(gArgs ?? {})).toEqual(["patch"]);
    expect(((gArgs?.["patch"] ?? {}) as Rec)["defaults"]).toMatchObject({
      type: "sandbox",
      pacing: "time",
      stateUpdate: "lazy",
      setup: "群岛纪元",
    });

    // 弹层关闭、新推演成为当前、深链写入
    await waitFor(() => {
      expect(screen.queryByTestId("sim-new-form")).toBeNull();
    });
    expect(textOf("sim-conv-" + sessionId)).toContain("世界沙盒 #1");
    expect(textOf("sim-type-badge")).toBe("世界沙盒");
    expect(world.navigate).toHaveBeenCalledWith(
      `#/simulate?conv=${encodeURIComponent(sessionId)}`,
      {
        replace: true,
      }
    );
  });

  it("新建失败：显示创建错误（不关闭弹层）", async () => {
    const world = createWorld({ convs: [] });
    world.mock.failNext("session", "create", "agent-preset/not-found", "preset missing");
    world.render();
    await screen.findByTestId("sim-welcome");
    fireEvent.click(screen.getByTestId("sim-new-button"));
    await screen.findByTestId("sim-new-form");
    fireEvent.click(screen.getByTestId("sim-new-submit"));
    const err = await screen.findByTestId("sim-new-error");
    expect(err.textContent).toContain("创建推演失败");
    expect(err.textContent).toContain("agent-preset/not-found");
    expect(screen.getByTestId("sim-new-form")).toBeTruthy();
    expect(world.callsOf("chat", "sim.putConversation")).toHaveLength(0);
  });
});

// ── 3. 侧栏：分组 / 搜索 / 切换 / 删除 ─────────────────────────────────────

describe("simulate · 侧栏列表", () => {
  it("按类型分组、搜索过滤、点击切换当前推演并写深链、删除确认后调用 chat/sim.deleteConversation", async () => {
    const world = createWorld({
      convs: [
        conv({
          sessionId: "mc-sim-a",
          id: "a",
          title: "旅者纪事",
          type: "story",
          setup: "荒原",
          updated_at: "2026-01-05T00:00:00.000Z",
        }),
        conv({
          sessionId: "mc-sim-b",
          id: "b",
          title: "王国沙盘",
          type: "sandbox",
          setup: "精灵森林",
          updated_at: "2026-01-04T00:00:00.000Z",
        }),
        conv({
          sessionId: "mc-sim-c",
          id: "c",
          title: "边境突袭",
          type: "tactical",
          setup: "要塞",
          updated_at: "2026-01-03T00:00:00.000Z",
        }),
      ],
    });
    world.render();
    await screen.findByTestId("sim-sidebar");

    // 分组存在；最新 updated_at 的排最前（故事组内 a 在首）
    expect(textOf("sim-group-story")).toContain("剧情推演（1）");
    expect(textOf("sim-group-sandbox")).toContain("世界沙盒（1）");
    expect(textOf("sim-group-tactical")).toContain("战术行动（1）");
    // 默认当前 = 列表首个
    expect(textOf("sim-type-badge")).toBe("剧情推演");

    // 搜索：匹配 setup
    changeValue("sim-search", "精灵");
    await waitFor(() => {
      expect(screen.queryByTestId("sim-group-story")).toBeNull();
    });
    expect(screen.getByTestId("sim-conv-mc-sim-b")).toBeTruthy();
    expect(screen.queryByTestId("sim-conv-mc-sim-a")).toBeNull();

    changeValue("sim-search", "不存在的关键词");
    expect(screen.getByTestId("sim-search-empty")).toBeTruthy();
    changeValue("sim-search", "");

    // 切换到沙盒
    fireEvent.click(screen.getByTestId("sim-conv-mc-sim-b"));
    await waitFor(() => {
      expect(textOf("sim-type-badge")).toBe("世界沙盒");
    });
    expect(world.navigate).toHaveBeenCalledWith("#/simulate?conv=mc-sim-b", { replace: true });

    // 删除确认
    fireEvent.click(screen.getByTestId("sim-delete-mc-sim-b"));
    const body = await screen.findByTestId("sim-delete-body");
    expect(body.textContent).toContain("王国沙盘");
    expect(world.callsOf("chat", "sim.deleteConversation")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("sim-delete-confirm"));
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.deleteConversation")).toHaveLength(1);
    });
    expect(world.callsOf("chat", "sim.deleteConversation")[0]).toEqual({ sessionId: "mc-sim-b" });
    await waitFor(() => {
      expect(screen.queryByTestId("sim-conv-mc-sim-b")).toBeNull();
    });
    // 删除当前后回到列表首个
    expect(textOf("sim-type-badge")).toBe("剧情推演");
    expect(world.navigate).toHaveBeenCalledWith("#/simulate", { replace: true });
  });
});

// ── 4. 迁移会话打开 / 续一轮 ────────────────────────────────────────────────

describe("simulate · 迁移会话（mc-sim-* / mc-work-*）", () => {
  it("打开迁移的 mc-sim-* 会话：session/events 读取日志、跳过 mychat-sim / runtime-context 注入、渲染状态与时间线", async () => {
    const world = createWorld({
      params: "conv=mc-sim-legacy1",
      convs: [conv()],
      events: {
        "mc-sim-legacy1": [
          evUser(1, "【推演注入】类型规则 + 世界状态", "mychat-sim"),
          evUser(2, "我打开城门"),
          evAssistant(3, "城门缓缓打开，晨雾涌入。"),
          evUser(4, "runtime context", "runtime-context"),
          evAssistant(5, "守卫上前询问来意。"),
        ],
      },
    });
    world.render();
    await screen.findByTestId("sim-sidebar");
    await waitFor(() => {
      expect(screen.getAllByTestId("sim-msg-assistant")).toHaveLength(2);
    });
    const users = screen.getAllByTestId("sim-msg-user");
    expect(users).toHaveLength(1);
    expect(users[0]?.textContent).toContain("我打开城门");
    expect(screen.queryByText(/【推演注入】/)).toBeNull();
    expect(screen.queryByText("runtime context")).toBeNull();
    expect(screen.getByText(/城门缓缓打开/)).toBeTruthy();
    expect(screen.getByText(/守卫上前询问来意/)).toBeTruthy();

    // 消息读取：session/events wire 形状
    const evArgs = world.callsOf("session", "events")[0];
    expect(Object.keys(evArgs ?? {})).toEqual(["request"]);
    expect(evArgs?.["request"]).toEqual({
      address: { kind: "session", sessionId: "mc-sim-legacy1" },
      maxMessages: 100,
    });
    // 状态/时间线面板
    expect(inputValue("sim-ws-input")).toBe("旧世界状态");
    expect(textOf("sim-tl-item-0")).toContain("开局");
  });

  it("mc-work-* 作为推演会话 id 也能打开并续一轮：session/prompt → session/wait → 轮后刷新记录（状态表更新/时间推进）", async () => {
    const sid = "mc-work-xyz";
    const world = createWorld({
      params: `conv=${sid}`,
      convs: [
        conv({
          sessionId: sid,
          id: sid,
          title: "迁移工作会话",
          worldState: "旧局面",
          timeLabel: "第 3 天",
          timeline: [{ time: "第 1 天", event: "开局" }],
        }),
      ],
      events: {
        [sid]: [evUser(1, "旧问题"), evAssistant(2, "旧回答"), evTurnEnd(3, { kind: "completed" })],
      },
    });
    // 轮后 kernel-sim turn-stopping 的 patch（inline 解析）→ 在 wait 返回前落到记录里
    world.waitImpl = (session) => {
      const rec = world.store.get(session) ?? {};
      world.store.set(session, {
        ...rec,
        worldState: "城门已破",
        timeLabel: "第 4 天",
        timeline: [
          ...((rec["timeline"] as unknown[]) ?? []),
          { time: "第 4 天", event: "城门被攻破" },
        ],
      });
      world.push(session, evAssistant(world.nextSeq(session), "新的推演结果"));
      world.push(session, evTurnEnd(world.nextSeq(session), { kind: "completed" }));
      return { reason: "idle", state: {}, output: { records: [], truncated: false } };
    };
    world.render();
    await screen.findByText("旧回答");

    changeValue("sim-input", "继续进攻");
    fireEvent.click(screen.getByTestId("sim-send"));
    await waitFor(() => {
      expect(screen.getByText("新的推演结果")).toBeTruthy();
    });

    // 发送走 session/prompt（顶层 request；preset 会话已存在，不新建）
    const promptArgs = world.callsOf("session", "prompt")[0] ?? {};
    expect(Object.keys(promptArgs)).toEqual(["request"]);
    const req = promptArgs["request"] as Rec;
    expect(req["sessionId"]).toBe(sid);
    expect(req["mode"]).toBe("queue");
    expect(String(req["requestId"])).toMatch(/^sim-/);
    expect(req["content"]).toEqual([{ type: "text", text: "继续进攻" }]);
    expect(world.callsOf("session", "create")).toHaveLength(0);

    // 等待完成：session/wait
    const waitArgs = world.callsOf("session", "wait")[0] ?? {};
    expect(Object.keys(waitArgs)).toEqual(["request"]);
    expect(waitArgs["request"]).toEqual({ sessionId: sid, timeoutMs: 20000, afterSeq: -1 });

    // 轮后刷新：chat/sim.getConversation 重新读取（内核 patch 后的状态表/时间推进）
    await waitFor(() => {
      expect(textOf("sim-time-label")).toContain("第 4 天");
    });
    expect(inputValue("sim-ws-input")).toBe("城门已破");
    expect(textOf("sim-tl-item-1")).toContain("城门被攻破");
    expect(world.callsOf("chat", "sim.getConversation").at(-1)).toEqual({ sessionId: sid });
    expect(inputValue("sim-input")).toBe("");
    // 消息：旧问题 / 旧回答 / 继续进攻 / 新的推演结果
    expect(screen.getAllByTestId("sim-msg-user")).toHaveLength(2);
    expect(screen.getAllByTestId("sim-msg-assistant")).toHaveLength(2);
  });

  it("会话日志缺失（session/not-found）：提示但可继续编辑状态；发送时自愈重建同 id 会话并重发", async () => {
    const sid = "mc-sim-lost";
    const world = createWorld({
      params: `conv=${sid}`,
      convs: [conv({ sessionId: sid, id: "lost", title: "日志缺失" })],
      missingSessions: [sid],
    });
    world.render();
    const banner = await screen.findByTestId("sim-session-missing");
    expect(banner.textContent).toContain("未找到该推演的内核会话日志");

    // 仍可编辑并保存世界状态
    changeValue("sim-ws-input", "手工修正的局面");
    fireEvent.click(screen.getByTestId("sim-ws-save"));
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(1);
    });

    // 发送：第一次 prompt → session/not-found → session/create（同 id + mychat-sim）→ 重发成功
    world.reply = { text: "重建后的回复" };
    changeValue("sim-input", "重新开始");
    fireEvent.click(screen.getByTestId("sim-send"));
    await waitFor(() => {
      expect(screen.getByText("重建后的回复")).toBeTruthy();
    });
    expect(world.callsOf("session", "prompt")).toHaveLength(2);
    expect(world.callsOf("session", "create")).toHaveLength(1);
    expect(world.callsOf("session", "create")[0]?.["request"]).toEqual({
      sessionId: sid,
      agentPreset: "mychat-sim",
    });
  });
  it("迁移会话不可续（内核未按原 id 恢复，create 改铸新 id）：给出 session/not-resumable，不把回合发到别的会话", async () => {
    const sid = "mc-sim-noresume";
    const world = createWorld({
      params: `conv=${sid}`,
      convs: [conv({ sessionId: sid, id: "noresume", title: "不可续迁移会话" })],
      missingSessions: [sid],
    });
    world.mock.handle("session", "create", () =>
      jv({ sessionId: "session-minted-1", agentPreset: "mychat-sim" })
    );
    world.render();
    await screen.findByTestId("sim-session-missing");
    changeValue("sim-input", "继续剧情");
    fireEvent.click(screen.getByTestId("sim-send"));
    const bar = await screen.findByTestId("sim-round-error");
    expect(bar.textContent).toContain("该会话无法续写");
    expect(textOf("sim-round-error-code")).toBe("session/not-resumable");
    expect(world.callsOf("session", "prompt")).toHaveLength(1);
    expect(world.callsOf("session", "create")[0]?.["request"]).toEqual({
      sessionId: sid,
      agentPreset: "mychat-sim",
    });
  });
});

// ── 5. 中断 / 错误码 UI ────────────────────────────────────────────────────

describe("simulate · 轮次控制与错误", () => {
  it("中断：运行中显示停止按钮；点击 → session/cancel {request:{sessionId}}，wait 解除并显示已中断", async () => {
    const sid = "mc-sim-hang";
    const world = createWorld({
      params: `conv=${sid}`,
      convs: [conv({ sessionId: sid, id: "hang" })],
      events: { [sid]: [evUser(1, "旧行动"), evAssistant(2, "旧回复")] },
    });
    const gate = deferred<unknown>();
    let firstWait = true;
    world.waitImpl = () => {
      if (firstWait) {
        firstWait = false;
        return gate.promise;
      }
      return { reason: "idle", state: {}, output: { records: [], truncated: false } };
    };
    world.mock.handle("session", "cancel", (args) => {
      const req = args["request"] as Rec;
      const target = String(req["sessionId"] ?? "");
      world.cancelled.push(target);
      world.push(
        target,
        evTurnEnd(world.nextSeq(target), { kind: "aborted", reason: { kind: "user" } })
      );
      gate.resolve({ reason: "idle", state: {}, output: { records: [], truncated: false } });
      return jv({ accepted: true });
    });
    world.render();
    await screen.findByText("旧回复");

    changeValue("sim-input", "一场漫长的推演");
    fireEvent.click(screen.getByTestId("sim-send"));
    await screen.findByTestId("sim-running");
    expect(screen.getByTestId("sim-stop")).toBeTruthy();
    // 运行中：乐观玩家输入可见
    expect(screen.getByTestId("sim-pending-user").textContent).toContain("一场漫长的推演");

    fireEvent.click(screen.getByTestId("sim-stop"));
    await waitFor(() => {
      expect(screen.queryByTestId("sim-running")).toBeNull();
    });
    expect(world.cancelled).toContain(sid);
    for (const args of world.callsOf("session", "cancel")) {
      expect(Object.keys(args)).toEqual(["request"]);
      expect(args["request"]).toEqual({ sessionId: sid });
    }
    expect(screen.getByTestId("sim-cancelled")).toBeTruthy();
    expect(screen.queryByTestId("sim-round-error")).toBeNull();
  });

  it("MISSING_CREDENTIAL（turn/end error）：错误条带人话标题 + 错误码 + 去模型 CTA → navigate('#/models')", async () => {
    const world = createWorld({ convs: [conv()] });
    world.reply = {
      reason: {
        kind: "error",
        error: { code: "MISSING_CREDENTIAL", message: "API key is missing" },
      },
    };
    world.render();
    await screen.findByTestId("sim-sidebar");
    changeValue("sim-input", "行动");
    fireEvent.click(screen.getByTestId("sim-send"));
    const bar = await screen.findByTestId("sim-round-error");
    expect(textOf("sim-round-error-code")).toBe("MISSING_CREDENTIAL");
    expect(bar.textContent).toContain("缺少模型凭据");
    expect(bar.textContent).toContain("去模型与服务商配置");
    fireEvent.click(screen.getByTestId("sim-round-error-models"));
    expect(world.navigate).toHaveBeenCalledWith("#/models");
  });

  it("NO_MODEL（RPC 级拒绝）：CTA 去模型；RATE_LIMIT（turn/end）：提示稍后重试且无模型 CTA，可重试重发", async () => {
    const world = createWorld({
      convs: [conv()],
      events: { "mc-sim-legacy1": [evUser(1, "a"), evAssistant(2, "b")] },
    });
    world.mock.failNext("session", "prompt", "agent-preset/no-default", "no default model");
    world.render();
    await screen.findByText("b");
    changeValue("sim-input", "行动");
    fireEvent.click(screen.getByTestId("sim-send"));
    let bar = await screen.findByTestId("sim-round-error");
    expect(bar.textContent).toContain("未配置可用模型");
    expect(screen.getByTestId("sim-round-error-models")).toBeTruthy();
    expect(textOf("sim-round-error-code")).toBe("agent-preset/no-default");

    // 关闭错误后重试 RATE_LIMIT 场景（同一会话）
    cleanup();
    const world2 = createWorld({
      convs: [conv()],
      events: { "mc-sim-legacy1": [evUser(1, "a"), evAssistant(2, "b")] },
    });
    world2.reply = {
      reason: { kind: "error", error: { code: "RATE_LIMIT", message: "too many requests" } },
    };
    world2.render();
    await screen.findByText("b");
    changeValue("sim-input", "再来一次");
    fireEvent.click(screen.getByTestId("sim-send"));
    bar = await screen.findByTestId("sim-round-error");
    expect(bar.textContent).toContain("请求过于频繁（限流）");
    expect(screen.queryByTestId("sim-round-error-models")).toBeNull();
    expect(textOf("sim-round-error-code")).toBe("RATE_LIMIT");
  });

  it("推演不存在（深链 ?conv= 未命中）：显示不存在态，可回到列表首个", async () => {
    const world = createWorld({ params: "conv=missing-id", convs: [conv()] });
    world.render();
    const box = await screen.findByTestId("sim-not-found");
    expect(box.textContent).toContain("推演不存在或已被删除");
    expect(box.textContent).toContain("missing-id");
    fireEvent.click(screen.getByTestId("sim-not-found-first"));
    await waitFor(() => {
      expect(textOf("sim-type-badge")).toBe("剧情推演");
    });
    expect(world.navigate).toHaveBeenCalledWith("#/simulate", { replace: true });
  });

  it("已归档推演：只读横幅，输入区/控制条禁用，不发送", async () => {
    const world = createWorld({ convs: [conv({ archived: true })] });
    world.render();
    await screen.findByTestId("sim-archived-banner");
    expect(textOf("sim-archived-banner")).toContain("该推演已归档");
    expect((screen.getByTestId("sim-input") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByTestId("sim-send") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("sim-continue") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("sim-observer") as HTMLInputElement).disabled).toBe(true);
    expect(world.callsOf("session", "prompt")).toHaveLength(0);
  });
});

// ── 6. 编辑保存：世界状态 / 状态表 / 时间线 / 配置 ──────────────────────────

describe("simulate · 状态编辑与配置", () => {
  it("世界状态（text 模式）：编辑 → 保存走 chat/sim.patchConversation {sessionId, patch:{worldState, updated_at}}", async () => {
    const world = createWorld({
      convs: [conv()],
      events: { "mc-sim-legacy1": [evUser(1, "a"), evAssistant(2, "b")] },
    });
    world.render();
    await screen.findByText("b");
    changeValue("sim-ws-input", "  新的世界状态  ");
    fireEvent.click(screen.getByTestId("sim-ws-save"));
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(1);
    });
    const args = world.callsOf("chat", "sim.patchConversation")[0] ?? {};
    expect(Object.keys(args)).toEqual(["sessionId", "patch"]);
    expect(args["sessionId"]).toBe("mc-sim-legacy1");
    const patch = args["patch"] as Rec;
    expect(Object.keys(patch).sort()).toEqual(["updated_at", "worldState"]);
    expect(patch["worldState"]).toBe("新的世界状态");
    expect(typeof patch["updated_at"]).toBe("string");
    // 保存成功后草稿跟随记录（textarea 显示 trim 后的值）
    await waitFor(() => {
      expect(inputValue("sim-ws-input")).toBe("新的世界状态");
    });
  });

  it("状态表（table 模式）：编辑值 + 添加行 → 保存 {stateTable}；空键/空值行被剔除", async () => {
    const world = createWorld({
      convs: [
        conv({
          sessionId: "mc-sim-tbl",
          id: "tbl",
          stateMode: "table",
          stateTable: { 兵力: "100", 粮草: "50" },
        }),
      ],
      params: "conv=mc-sim-tbl",
    });
    world.render();
    await screen.findByTestId("sim-state-col");
    expect(inputValue("sim-table-key-0")).toBe("兵力");
    expect(inputValue("sim-table-value-0")).toBe("100");

    changeValue("sim-table-value-0", "120");
    fireEvent.click(screen.getByTestId("sim-table-add"));
    changeValue("sim-table-key-2", "士气");
    changeValue("sim-table-value-2", "高昂");
    fireEvent.click(screen.getByTestId("sim-table-add"));
    // 第三行留空（空键/空值应被剔除）
    fireEvent.click(screen.getByTestId("sim-table-save"));

    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(1);
    });
    const patch = world.callsOf("chat", "sim.patchConversation")[0]?.["patch"] as Rec;
    expect(patch["stateTable"]).toEqual({ 兵力: "120", 粮草: "50", 士气: "高昂" });
    expect(world.store.get("mc-sim-tbl")?.["stateTable"]).toEqual({
      兵力: "120",
      粮草: "50",
      士气: "高昂",
    });
  });

  it("时间线：新增（时间留空回落 timeLabel）与删除都走 patchConversation {timeline}", async () => {
    const world = createWorld({
      convs: [
        conv({
          timeline: [
            { time: "第 1 天", event: "开局" },
            { time: "第 2 天", event: "启程" },
          ],
        }),
      ],
    });
    world.render();
    await screen.findByTestId("sim-timeline-col");
    expect(screen.getByTestId("sim-tl-item-1")).toBeTruthy();

    changeValue("sim-tl-event", "伏兵出现");
    fireEvent.click(screen.getByTestId("sim-tl-add"));
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(1);
    });
    let timeline = (world.callsOf("chat", "sim.patchConversation")[0]?.["patch"] as Rec)[
      "timeline"
    ];
    expect(timeline).toEqual([
      { time: "第 1 天", event: "开局" },
      { time: "第 2 天", event: "启程" },
      { time: "第 3 天", event: "伏兵出现" },
    ]);
    await waitFor(() => {
      expect(textOf("sim-tl-item-2")).toContain("伏兵出现");
    });

    // 删除第 0 条
    fireEvent.click(screen.getByTestId("sim-tl-remove-0"));
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(2);
    });
    timeline = (world.callsOf("chat", "sim.patchConversation")[1]?.["patch"] as Rec)["timeline"];
    expect(timeline).toEqual([
      { time: "第 2 天", event: "启程" },
      { time: "第 3 天", event: "伏兵出现" },
    ]);
    await waitFor(() => {
      expect(screen.queryByTestId("sim-tl-item-2")).toBeNull();
    });
  });

  it("配置面板保存：全字段 patch + anchorDue/summaryDue 按当前消息数清除（不动 stateSyncDue）", async () => {
    const world = createWorld({
      convs: [
        conv({
          stateUpdate: "inline",
          anchorDue: true,
          summaryDue: true,
          stateSyncDue: true,
          anchor: "",
          summary: "",
        }),
      ],
      events: {
        "mc-sim-legacy1": [
          evUser(1, "a"),
          evAssistant(2, "b"),
          evTurnEnd(3, { kind: "completed" }),
        ],
      },
    });
    world.render();
    await screen.findByText("b");
    expect(textOf("sim-due-anchor")).toContain("回锚待处理");
    expect(textOf("sim-due-summary")).toContain("摘要待处理");

    fireEvent.click(screen.getByTestId("sim-config-button"));
    await screen.findByTestId("sim-config-form");
    expect(screen.getByTestId("sim-config-due-anchor")).toBeTruthy();
    expect(screen.getByTestId("sim-config-due-summary")).toBeTruthy();

    changeValue("sim-config-setup", "新的设定");
    changeValue("sim-config-pacing", "auto");
    changeValue("sim-config-state-update", "lazy");
    changeValue("sim-config-rounds", "5");
    changeValue("sim-config-pinned", "钉住文本");
    changeValue("sim-config-note", "作者注文本");
    changeValue("sim-config-summary", "新的摘要");
    changeValue("sim-config-anchor", "新的锚点");
    fireEvent.click(screen.getByTestId("sim-config-observer"));
    fireEvent.click(screen.getByTestId("sim-config-save"));

    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(1);
    });
    const patch = world.callsOf("chat", "sim.patchConversation")[0]?.["patch"] as Rec;
    expect(patch).toMatchObject({
      setup: "新的设定",
      stateMode: "text",
      pacing: "auto",
      stateUpdate: "lazy",
      autoRounds: 5,
      pinned: "钉住文本",
      note: "作者注文本",
      summary: "新的摘要",
      anchor: "新的锚点",
      observerMode: true,
      anchorDue: false,
      anchor_msg_count: 2,
      summaryDue: false,
      summary_msg_count: 2,
    });
    expect("stateSyncDue" in patch).toBe(false);
    expect(Object.keys(patch)).toContain("updated_at");

    await waitFor(() => {
      expect(screen.queryByTestId("sim-config-form")).toBeNull();
    });
    expect(textOf("sim-notice")).toContain("推演配置已保存");
    // 回锚/摘要 due 徽标消失；状态同步 due 仍在
    expect(screen.queryByTestId("sim-due-anchor")).toBeNull();
    expect(screen.queryByTestId("sim-due-summary")).toBeNull();
    expect(screen.getByTestId("sim-due-state")).toBeTruthy();
  });

  it("stateSyncDue 手动同步：从最近回复确定性提取【状态】/【当前时间】/[时间线]，清 stateSyncDue:false + stateSyncCount:0", async () => {
    const reply =
      "王城陷落。\n【状态】\n新世界局面：叛军入城\n【当前时间】第 5 天\n[时间线] 第 5 天:王城易主";
    const world = createWorld({
      convs: [
        conv({ stateUpdate: "every", stateSyncDue: true, stateSyncCount: 3, worldState: "旧" }),
      ],
      events: {
        "mc-sim-legacy1": [
          evUser(1, "进攻"),
          evAssistant(2, reply),
          evTurnEnd(3, { kind: "completed" }),
        ],
      },
    });
    world.render();
    await screen.findByTestId("sim-sync-button");
    await waitFor(() => {
      expect(screen.getAllByTestId("sim-msg-assistant")).toHaveLength(1);
    });
    expect(textOf("sim-due-state")).toContain("状态待同步");

    fireEvent.click(screen.getByTestId("sim-sync-button"));
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(1);
    });
    const patch = world.callsOf("chat", "sim.patchConversation")[0]?.["patch"] as Rec;
    expect(patch["stateSyncDue"]).toBe(false);
    expect(patch["stateSyncCount"]).toBe(0);
    expect(patch["worldState"]).toBe("新世界局面：叛军入城");
    expect(patch["timeLabel"]).toBe("第 5 天");
    expect(patch["timeline"]).toEqual([
      { time: "第 1 天", event: "开局" },
      { time: "第 5 天", event: "王城易主" },
    ]);
    await waitFor(() => {
      expect(screen.queryByTestId("sim-due-state")).toBeNull();
    });
    expect(textOf("sim-notice")).toContain("已从最近回复同步世界状态");
    expect(inputValue("sim-ws-input")).toBe("新世界局面：叛军入城");
    expect(textOf("sim-time-label")).toContain("第 5 天");
  });

  it("stateSyncDue 手动同步：最近回复无状态标记 → 仅清标记并提示，不改 worldState；observer 开关单字段 patch", async () => {
    const world = createWorld({
      convs: [
        conv({ stateUpdate: "every", stateSyncDue: true, stateSyncCount: 2, worldState: "保持" }),
      ],
      events: {
        "mc-sim-legacy1": [
          evUser(1, "行动"),
          evAssistant(2, "纯叙事回复，没有任何标记"),
          evTurnEnd(3, { kind: "completed" }),
        ],
      },
    });
    world.render();
    await screen.findByTestId("sim-sync-button");
    await waitFor(() => {
      expect(screen.getAllByTestId("sim-msg-assistant")).toHaveLength(1);
    });
    fireEvent.click(screen.getByTestId("sim-sync-button"));
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(1);
    });
    const patch = world.callsOf("chat", "sim.patchConversation")[0]?.["patch"] as Rec;
    expect(Object.keys(patch).sort()).toEqual(["stateSyncCount", "stateSyncDue", "updated_at"]);
    expect(patch["stateSyncDue"]).toBe(false);
    expect(patch["stateSyncCount"]).toBe(0);
    expect(textOf("sim-notice")).toContain("未在最近回复中发现状态标记");
    expect(inputValue("sim-ws-input")).toBe("保持");

    fireEvent.click(screen.getByTestId("sim-observer"));
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(2);
    });
    const obsPatch = world.callsOf("chat", "sim.patchConversation")[1]?.["patch"] as Rec;
    expect(obsPatch["observerMode"]).toBe(true);
    expect(Object.keys(obsPatch).sort()).toEqual(["observerMode", "updated_at"]);
  });
});

// ── 7. 继续推演 / 时间推进 / 掷骰 ───────────────────────────────────────────

describe("simulate · 控制条", () => {
  it("继续推演 N 轮：每轮 session/prompt 发送 CONTINUE_PROMPT 并等待完成；rounds 草稿覆盖会话 autoRounds", async () => {
    const world = createWorld({
      convs: [conv({ autoRounds: 2 })],
      events: { "mc-sim-legacy1": [evUser(1, "a"), evAssistant(2, "b")] },
    });
    world.waitImpl = (sid) => {
      world.push(sid, evAssistant(world.nextSeq(sid), "续写段落"));
      world.push(sid, evTurnEnd(world.nextSeq(sid), { kind: "completed" }));
      return { reason: "idle", state: {}, output: { records: [], truncated: false } };
    };
    world.render();
    await screen.findByText("b");
    expect(inputValue("sim-rounds")).toBe("2");

    fireEvent.click(screen.getByTestId("sim-continue"));
    await waitFor(() => {
      expect(world.callsOf("session", "prompt")).toHaveLength(2);
    });
    const prompts = world.callsOf("session", "prompt");
    for (const p of prompts) {
      const req = p["request"] as Rec;
      expect(req["sessionId"]).toBe("mc-sim-legacy1");
      expect(req["content"]).toEqual([{ type: "text", text: CONTINUE_PROMPT }]);
    }
    // 两轮各自 wait 一次
    await waitFor(() => {
      expect(world.callsOf("session", "wait")).toHaveLength(2);
    });

    // 改 rounds 为 1 后再继续 → 只发一轮
    changeValue("sim-rounds", "1");
    await waitFor(() => {
      expect(inputValue("sim-rounds")).toBe("1");
    });
    fireEvent.click(screen.getByTestId("sim-continue"));
    await waitFor(() => {
      expect(world.callsOf("session", "prompt")).toHaveLength(3);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("sim-running")).toBeNull();
    });
  });

  it("时间推进：提示词与 kernel-sim timeStepPrompt 逐字一致；战术行动掷骰把结构化结果插入输入框", async () => {
    const world = createWorld({
      convs: [conv({ type: "tactical", stateMode: "table", stateTable: { 兵力: "100" } })],
      events: { "mc-sim-legacy1": [evUser(1, "a"), evAssistant(2, "b")] },
    });
    world.reply = { text: "裁定完成" };
    world.render();
    await screen.findByText("b");

    // 掷骰：D20 + 阈值 10
    changeValue("sim-dice-select", "D20");
    changeValue("sim-dice-threshold", "10");
    fireEvent.click(screen.getByTestId("sim-dice-roll"));
    const rolled = inputValue("sim-input");
    expect(rolled).toMatch(/^【骰子判定 D20】掷出 \d+ \/ 阈值 10：(成功|失败)$/);

    // 时间推进
    changeValue("sim-time-duration", "3 天");
    fireEvent.click(screen.getByTestId("sim-time-go"));
    await waitFor(() => {
      expect(world.callsOf("session", "prompt")).toHaveLength(1);
    });
    const req = world.callsOf("session", "prompt")[0]?.["request"] as Rec;
    expect(req["content"]).toEqual([{ type: "text", text: timeStepPrompt("3 天") }]);
    expect((req["content"] as Array<{ text: string }>)[0]?.text).toBe(
      "【时间推进】经过 3 天,请推演此间发生的事件,并更新当前时间。"
    );
    expect(inputValue("sim-time-duration")).toBe("");
  });
});

// ── 7b. 窄竞态回归（DOM 提交微任务内触发动作）────────────────────────────────

interface SameMicrotaskClickOptions {
  /** 返回要点击的按钮；null = 条件尚未满足（继续观察后续 DOM 变化）。 */
  pick: () => HTMLButtonElement | null;
  timeoutMs?: number;
}

/**
 * 在 MutationObserver 回调（DOM 提交后的微任务，早于 React passive useEffect 刷新）里同步点击按钮。
 * 复现真实浏览器「DOM 刚绘制用户就点击」的窗口：若动作读的是 passive effect 才同步的 ref，这里必读到旧值。
 */
function clickInSameMicrotask({
  pick,
  timeoutMs = 3000,
}: SameMicrotaskClickOptions): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let done = false;
    const obs = new MutationObserver(() => {
      if (done) return;
      const btn = pick();
      if (btn === null) return;
      done = true;
      obs.disconnect();
      window.clearTimeout(timer);
      // 同步点击（原生 click，不经 RTL 的 act 包装）：此刻 passive effect 尚未刷新。
      btn.click();
      resolve();
    });
    const timer = window.setTimeout(() => {
      obs.disconnect();
      reject(new Error("target button never appeared"));
    }, timeoutMs);
    obs.observe(document.body, { childList: true, subtree: true, attributes: true });
  });
}

describe("simulate · 窄竞态回归（DOM 刚一提交、passive effect 未刷新时触发动作）", () => {
  it("回归：推演回复刚提交（同一微任务）立即点「同步状态」，仍从本次渲染的消息提取状态并写回", async () => {
    // 旧实现把 messagesRef 放在 passive useEffect 里同步：MutationObserver 微任务（DOM 已提交）到 effect 刷出
    // 之间点同步会读到空消息 → patch 缺 worldState/timeLabel/timeline（W8 验收 P1-1，5 跑 1 败）。
    // 现改为 render 期同步 ref（与 W8-A chat useChat.ts 同模式）。
    const reply =
      "王城陷落。\n【状态】\n新世界局面：叛军入城\n【当前时间】第 5 天\n[时间线] 第 5 天:王城易主";
    const world = createWorld({
      convs: [
        conv({ stateUpdate: "every", stateSyncDue: true, stateSyncCount: 3, worldState: "旧" }),
      ],
      events: {
        "mc-sim-legacy1": [
          evUser(1, "进攻"),
          evAssistant(2, reply),
          evTurnEnd(3, { kind: "completed" }),
        ],
      },
    });
    world.render();
    await clickInSameMicrotask({
      pick: () => {
        const msg = document.querySelector('[data-testid="sim-msg-assistant"]');
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="sim-sync-button"]');
        if (msg === null || btn === null || btn.disabled) return null;
        return btn;
      },
    });
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(1);
    });
    const patch = world.callsOf("chat", "sim.patchConversation")[0]?.["patch"] as Rec;
    expect(patch["worldState"]).toBe("新世界局面：叛军入城");
    expect(patch["timeLabel"]).toBe("第 5 天");
    expect(patch["timeline"]).toEqual([
      { time: "第 1 天", event: "开局" },
      { time: "第 5 天", event: "王城易主" },
    ]);
    expect(patch["stateSyncDue"]).toBe(false);
    expect(patch["stateSyncCount"]).toBe(0);
    await waitFor(() => {
      expect(inputValue("sim-ws-input")).toBe("新世界局面：叛军入城");
    });
  });

  it("回归：推演消息刚提交（同一微任务链）即打开配置并保存，仍按最新消息数清 anchor/summary due 并写全字段", async () => {
    // 同一窗口下的第二条路径：消息 DOM 出现即同步点「推演配置」并在弹层出现的同一观察者回调里点保存；
    // saveConfig 依赖的 convsRef / activeIdRef / countRef 也必须已是本次渲染的值（*_msg_count = 2 而非 0）。
    const world = createWorld({
      convs: [conv({ stateUpdate: "inline", anchorDue: true, summaryDue: true })],
      events: {
        "mc-sim-legacy1": [
          evUser(1, "a"),
          evAssistant(2, "b"),
          evTurnEnd(3, { kind: "completed" }),
        ],
      },
    });
    world.render();
    // 同一观察者：消息 DOM 出现 → 同步点「推演配置」→ 弹层保存按钮一出现（同一微任务链内）立刻点保存。
    await new Promise<void>((resolve, reject) => {
      let opened = false;
      let done = false;
      const obs = new MutationObserver(() => {
        if (done) return;
        if (document.querySelector('[data-testid="sim-msg-assistant"]') === null) return;
        if (!opened) {
          const configBtn = document.querySelector<HTMLButtonElement>(
            '[data-testid="sim-config-button"]'
          );
          if (configBtn === null) return;
          opened = true;
          configBtn.click();
        }
        const saveBtn = document.querySelector<HTMLButtonElement>(
          '[data-testid="sim-config-save"]'
        );
        if (saveBtn === null || saveBtn.disabled) return;
        done = true;
        obs.disconnect();
        window.clearTimeout(timer);
        saveBtn.click();
        resolve();
      });
      const timer = window.setTimeout(() => {
        obs.disconnect();
        reject(new Error("config modal never appeared"));
      }, 3000);
      obs.observe(document.body, { childList: true, subtree: true, attributes: true });
    });
    await waitFor(() => {
      expect(world.callsOf("chat", "sim.patchConversation")).toHaveLength(1);
    });
    const patch = world.callsOf("chat", "sim.patchConversation")[0]?.["patch"] as Rec;
    expect(patch["anchorDue"]).toBe(false);
    expect(patch["anchor_msg_count"]).toBe(2);
    expect(patch["summaryDue"]).toBe(false);
    expect(patch["summary_msg_count"]).toBe(2);
    expect(patch["setup"]).toBe("一个旧世界");
    expect(patch["pacing"]).toBe("turn");
    expect(Object.keys(patch)).toContain("updated_at");
  });
});

// ── 8. i18n ────────────────────────────────────────────────────────────────

describe("simulate · i18n", () => {
  it("英文回退：壳未注册分片（t 返回 key）时使用 simulateV6Messages 的 en 文案", async () => {
    const world = createWorld({ locale: "en", convs: [] });
    world.render();
    await screen.findByTestId("sim-welcome");
    expect(textOf("sim-new-button")).toContain("New simulation");
    expect(textOf("sim-welcome")).toContain("Welcome to the simulation room");
    expect(textOf("sim-search")).toBe("");
    expect(screen.getByTestId("sim-search").getAttribute("placeholder")).toBe(
      "Search simulations…"
    );
  });

  it("分片完整性：全部 key 以 panel.simulate. 开头，zh / en 均非空", () => {
    const keys = Object.keys(simulateV6Messages);
    expect(keys.length).toBeGreaterThan(100);
    for (const key of keys) {
      expect(key.startsWith("panel.simulate.")).toBe(true);
      const entry = simulateV6Messages[key];
      expect(typeof entry?.["zh"]).toBe("string");
      expect((entry?.["zh"] ?? "").length).toBeGreaterThan(0);
      expect(typeof entry?.["en"]).toBe("string");
      expect((entry?.["en"] ?? "").length).toBeGreaterThan(0);
    }
    // 关键错误码文案存在
    expect(simulateV6Messages["panel.simulate.error.missingCredential.title"]?.["zh"]).toContain(
      "凭据"
    );
    expect(simulateV6Messages["panel.simulate.error.schemaTooNew.hint"]?.["zh"]).toContain(
      "SCHEMA_TOO_NEW"
    );
  });
});
