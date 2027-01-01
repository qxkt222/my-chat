// @vitest-environment jsdom
// panels/dashboard/DashboardPanel.test.tsx — 工作台组件测试（widget 注册表 / 三态 / 降级 / 错误边界 / 导航）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import type { JsonObject, KernelClient, KernelStatus } from "@/kernel/types";
import { deferred } from "@/test/helpers";
import DashboardPanel from "./index";
import { dashboardWidgets } from "./logic";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

type Handler = (args: JsonObject) => unknown | Promise<unknown>;

interface KernelFixture {
  kernel: KernelClient;
  calls: Array<{ ns: string; method: string; args: JsonObject }>;
  callsOf: (method: string) => JsonObject[];
  emitStatus: (next: KernelStatus) => void;
}

function statusOf(state: KernelStatus["state"]): KernelStatus {
  return { state, version: "0.6.0", dshVersion: "0.4.0-rc.2", latencyMs: 1, generation: 1 };
}

function makeKernel(
  handlers: Record<string, Handler>,
  initialStatus: KernelStatus["state"] = "ready"
): KernelFixture {
  const calls: Array<{ ns: string; method: string; args: JsonObject }> = [];
  let current = statusOf(initialStatus);
  const statusListeners = new Set<(s: KernelStatus) => void>();

  const rpc = vi.fn(async (ns: string, method: string, args: JsonObject = {}) => {
    calls.push({ ns, method, args });
    const handler = handlers[`${ns}/${method}`];
    if (handler === undefined) {
      throw Object.assign(new Error(`unhandled ${ns}/${method}`), { code: "kernel/not-found" });
    }
    return await handler(args);
  });

  const stream = vi.fn((ns: string, method: string, args: JsonObject = {}) => {
    return (async function* () {
      calls.push({ ns, method, args });
      const handler = handlers[`${ns}/${method}`];
      if (handler === undefined) {
        throw Object.assign(new Error(`unhandled ${ns}/${method}`), { code: "kernel/not-found" });
      }
      const result = await handler(args);
      const frames = Array.isArray(result) ? result : [result];
      for (const frame of frames) yield frame as never;
    })();
  });

  const kernel: KernelClient = {
    rpc: rpc as unknown as KernelClient["rpc"],
    stream: stream as unknown as KernelClient["stream"],
    events: () =>
      (async function* () {
        // 工作台不订阅 $events
      })(),
    status: () => current,
    subscribeStatus: (fn) => {
      statusListeners.add(fn);
      return () => {
        statusListeners.delete(fn);
      };
    },
  };

  return {
    kernel,
    calls,
    callsOf: (method) => calls.filter((c) => c.method === method).map((c) => c.args),
    emitStatus: (next) => {
      current = next;
      for (const fn of [...statusListeners]) fn(next);
    },
  };
}

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

const host = {
  dialog: { openFile: vi.fn(async () => "") },
  fs: { readText: vi.fn(async () => "") },
} as unknown as PanelHostApi;

function renderPanel(
  kernel: KernelClient,
  opts?: { i18n?: PanelI18n }
): { navigate: ReturnType<typeof vi.fn> } {
  const navigate = vi.fn();
  const props: PanelProps = {
    panelId: "dashboard",
    params: new URLSearchParams(),
    navigate,
    host,
    kernel,
    i18n: opts?.i18n ?? passthroughI18n,
    events,
  };
  render(<DashboardPanel {...props} />);
  return { navigate };
}

/** 默认数据源：每类 widget 都有 1~2 条可断言的数据（时间都相对 now 计算，避免跨日抖动）。 */
function baseHandlers(now: Date = new Date()): Record<string, Handler> {
  const today10 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0).getTime();
  const tomorrow9 = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0).getTime();
  const recentIso = new Date(now.getTime() - 60_000).toISOString();
  const olderIso = new Date(now.getTime() - 3 * 86_400_000).toISOString();
  return {
    "session/list": () => ({
      items: [
        {
          sessionId: "s1",
          updatedAt: now.getTime() - 60_000,
          running: true,
          blank: false,
          projections: {
            kind: "sequenced",
            values: { title: "写周报", agentPreset: "mychat-work" },
          },
        },
        {
          sessionId: "s2",
          updatedAt: now.getTime() - 3_600_000,
          running: false,
          blank: false,
          projections: { kind: "cached", values: { title: "旧会话" } },
        },
        { sessionId: "sb", updatedAt: now.getTime(), running: false, blank: true },
      ],
    }),
    "job/list": (args) => {
      const req = args["request"] as JsonObject | undefined;
      const sessionId = typeof req?.["sessionId"] === "string" ? req["sessionId"] : "";
      if (sessionId !== "s1") return { type: "rows", jobs: [] };
      return {
        type: "rows",
        jobs: [
          {
            id: "job-1",
            kind: "bash",
            label: "npm test",
            status: "running",
            progress: "3/10",
            owner: "s1",
          },
          { id: "job-done", kind: "bash", label: "已完成作业", status: "completed", owner: "s1" },
        ],
      };
    },
    "schedule/list": () => ({
      items: [
        {
          id: "sch-today",
          kind: "at",
          title: "上午评审",
          status: "active",
          scheduledAt: new Date(today10).toISOString(),
        },
        {
          id: "sch-tomorrow",
          kind: "at",
          title: "明天的会",
          status: "active",
          scheduledAt: new Date(tomorrow9).toISOString(),
        },
        { id: "sch-daily", kind: "daily", title: "每日站会", status: "active", time: "07:30" },
        {
          id: "sch-paused",
          kind: "at",
          title: "暂停的提醒",
          status: "paused",
          scheduledAt: new Date(today10).toISOString(),
        },
      ],
    }),
    "notes/list": () => ({
      notes: [
        {
          id: "n1",
          title: "灵感",
          updatedAt: recentIso,
          excerpt: "一闪而过的想法",
          tags: [],
          pinned: true,
        },
        { id: "n2", title: "", updatedAt: olderIso, excerpt: "", tags: [], pinned: false },
      ],
      total: 2,
    }),
    "companion/list": () => ({
      companions: [
        {
          id: "c1",
          name: "小汐",
          levelLabel: "朋友",
          affinity: 30,
          emotion: { label: "开心", valence: 0.6, arousal: 0.4, updatedAt: recentIso },
        },
      ],
      total: 1,
    }),
    "workflows/list": () => ({
      workflows: [{ id: "wf-1", name: "晨间简报", enabled: true, updatedAt: 1 }],
      total: 1,
    }),
    "workflows/runs": () => ({
      runs: [
        {
          id: "run-1",
          workflowId: "wf-1",
          workflowName: "晨间简报",
          status: "running",
          startedAt: 1,
        },
        {
          id: "run-2",
          workflowId: "wf-1",
          workflowName: "晨间简报",
          status: "succeeded",
          startedAt: 0,
        },
      ],
      total: 2,
    }),
    "teams/listAgentTeams": () => [
      {
        id: "t1",
        name: "写作组",
        description: "",
        members: [{ id: "m1" }, { id: "m2" }],
        updatedAt: now.getTime() - 1000,
      },
    ],
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DashboardPanel 加载与数据渲染", () => {
  it("加载态 → 7 个内置 widget 渲染真实数据；行点击导航到对应面板", async () => {
    const handlers = baseHandlers();
    const sessionsDeferred = deferred<unknown>();
    handlers["session/list"] = () => sessionsDeferred.promise;
    const { kernel, callsOf } = makeKernel(handlers);
    const { navigate } = renderPanel(kernel);

    // 加载态
    expect(screen.getByTestId("dash-loading")).toBeTruthy();
    expect(screen.queryByTestId("dash-grid")).toBeNull();
    expect(screen.queryByTestId("dash-degraded-banner")).toBeNull();

    sessionsDeferred.resolve(baseHandlers()["session/list"]?.({}) ?? { items: [] });
    expect(await screen.findByTestId("dash-grid")).toBeTruthy();

    // 7 个注册 widget 全部出卡
    for (const id of [
      "continue",
      "running",
      "today-schedule",
      "recent-notes",
      "companion-greeting",
      "recent-teams",
      "quick-create",
    ]) {
      expect(screen.getByTestId(`dash-widget-${id}`)).toBeTruthy();
    }

    // 继续上次：只显示非空白会话，运行中打标
    const row1 = screen.getByTestId("dash-session-s1");
    expect(row1.textContent).toContain("写周报");
    expect(row1.textContent).toContain("mychat-work");
    expect(row1.textContent).toContain("运行中");
    expect(screen.getByTestId("dash-session-s2").textContent).toContain("旧会话");
    expect(screen.queryByTestId("dash-session-sb")).toBeNull();
    fireEvent.click(row1);
    expect(navigate).toHaveBeenCalledWith("#/chat?session=s1");

    // 运行中任务：运行中会话 + running 作业 + running 工作流；排除 completed/succeeded
    const running = screen.getByTestId("dash-running-list");
    expect(running.textContent).toContain("写周报");
    expect(running.textContent).toContain("npm test");
    expect(running.textContent).toContain("晨间简报");
    expect(running.textContent).toContain("3/10");
    expect(running.textContent).not.toContain("已完成作业");
    expect(running.textContent).not.toContain("run-2");
    expect(screen.queryByTestId("dash-running-empty")).toBeNull();

    // job/list 只对非空白会话逐个拉（stream 模式，带 request.sessionId）
    const jobCalls = callsOf("list").filter((a) => {
      const req = a["request"];
      return typeof req === "object" && req !== null && "sessionId" in req;
    });
    expect(jobCalls.map((a) => (a["request"] as JsonObject)["sessionId"])).toEqual(["s1", "s2"]);

    // 今日日程：今天的一次性 + 每日重复；排除明天/暂停
    const todayWidget = screen.getByTestId("dash-widget-today-schedule");
    expect(within(todayWidget).getByTestId("dash-schedule-sch-today").textContent).toContain(
      "上午评审"
    );
    expect(within(todayWidget).getByTestId("dash-schedule-sch-daily").textContent).toContain(
      "每日站会"
    );
    expect(within(todayWidget).getByTestId("dash-schedule-sch-daily").textContent).toContain(
      "07:30"
    );
    expect(within(todayWidget).queryByTestId("dash-schedule-sch-tomorrow")).toBeNull();
    expect(within(todayWidget).queryByTestId("dash-schedule-sch-paused")).toBeNull();

    // 最近笔记：置顶标签 + 无标题回退；点击导航
    const note1 = screen.getByTestId("dash-note-n1");
    expect(note1.textContent).toContain("灵感");
    expect(note1.textContent).toContain("置顶");
    expect(note1.textContent).toContain("一闪而过的想法");
    expect(screen.getByTestId("dash-note-n2").textContent).toContain("未命名笔记");
    fireEvent.click(note1);
    expect(navigate).toHaveBeenCalledWith("#/notes?id=n1");

    // 伙伴问候：名称/等级/心情；打招呼 → 伙伴面板
    expect(screen.getByTestId("dash-companion-line").textContent).toBe(
      "小汐 · 朋友 · 此刻心情：开心"
    );
    fireEvent.click(screen.getByTestId("dash-companion-say"));
    expect(navigate).toHaveBeenCalledWith("#/companion?id=c1");

    // 最近团队：成员数 + 点击导航
    const team = screen.getByTestId("dash-team-t1");
    expect(team.textContent).toContain("写作组");
    expect(team.textContent).toContain("2 名成员");
    fireEvent.click(team);
    expect(navigate).toHaveBeenCalledWith("#/team?team=t1");
  });

  it("空态：各来源为空 → 6 张数据卡空态；快捷入口仍可导航；无会话时不拉 job/list", async () => {
    const { kernel, callsOf, calls } = makeKernel({
      "session/list": () => ({ items: [] }),
      "schedule/list": () => ({ items: [] }),
      "notes/list": () => ({ notes: [] }),
      "companion/list": () => ({ companions: [] }),
      "workflows/list": () => ({ workflows: [] }),
      "teams/listAgentTeams": () => [],
    });
    const { navigate } = renderPanel(kernel);
    await screen.findByTestId("dash-grid");

    expect(screen.getByTestId("dash-continue-empty")).toBeTruthy();
    expect(screen.getByTestId("dash-running-empty")).toBeTruthy();
    expect(screen.getByTestId("dash-schedule-empty")).toBeTruthy();
    expect(screen.getByTestId("dash-notes-empty")).toBeTruthy();
    expect(screen.getByTestId("dash-companion-empty")).toBeTruthy();
    expect(screen.getByTestId("dash-teams-empty")).toBeTruthy();
    expect(calls.filter((c) => c.ns === "job")).toEqual([]);
    expect(callsOf("runs")).toEqual([]);

    fireEvent.click(screen.getByTestId("dash-quick-notes"));
    expect(navigate).toHaveBeenCalledWith("#/notes");
    fireEvent.click(screen.getByTestId("dash-quick-todo"));
    expect(navigate).toHaveBeenCalledWith("#/todo");
    fireEvent.click(screen.getByTestId("dash-quick-settings"));
    expect(navigate).toHaveBeenCalledWith("#/settings");
    fireEvent.click(screen.getByTestId("dash-continue-start"));
    expect(navigate).toHaveBeenCalledWith("#/chat");
    fireEvent.click(screen.getByTestId("dash-companion-create"));
    expect(navigate).toHaveBeenCalledWith("#/companion");
    fireEvent.click(screen.getByTestId("dash-schedule-open"));
    expect(navigate).toHaveBeenCalledWith("#/todo");
  });

  it("错误降级 + 重试：部分来源失败只影响对应 widget；点重试后恢复", async () => {
    const handlers = baseHandlers();
    let notesAttempts = 0;
    let companionAttempts = 0;
    handlers["notes/list"] = () => {
      notesAttempts += 1;
      if (notesAttempts === 1) {
        throw Object.assign(new Error("store busy"), { code: "notes/store-unavailable" });
      }
      return {
        notes: [
          {
            id: "n1",
            title: "恢复的笔记",
            updatedAt: new Date().toISOString(),
            excerpt: "",
            tags: [],
            pinned: false,
          },
        ],
      };
    };
    handlers["companion/list"] = () => {
      companionAttempts += 1;
      if (companionAttempts === 1) {
        throw Object.assign(new Error("companion store down"), {
          code: "companion/storage-unavailable",
        });
      }
      return {
        companions: [
          { id: "c1", name: "小汐", levelLabel: "朋友", affinity: 30, emotion: { label: "开心" } },
        ],
      };
    };
    const { kernel } = makeKernel(handlers);
    renderPanel(kernel);
    await screen.findByTestId("dash-grid");

    const notesError = screen.getByTestId("dash-error-notes");
    expect(notesError.textContent).toContain("暂时无法加载");
    expect(notesError.textContent).toContain("notes/store-unavailable");
    const compError = screen.getByTestId("dash-error-companion");
    expect(compError.textContent).toContain("companion/storage-unavailable");
    // 其它 widget 不受影响
    expect(screen.getByTestId("dash-session-s1")).toBeTruthy();
    expect(screen.getByTestId("dash-team-t1")).toBeTruthy();
    expect(screen.queryByTestId("dash-error-continue")).toBeNull();

    // 在 notes 错误卡上点重试 → 重新加载全部（成功）
    fireEvent.click(within(notesError).getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("dash-note-n1")).toBeTruthy();
    expect(screen.getByTestId("dash-note-n1").textContent).toContain("恢复的笔记");
    await waitFor(() => {
      expect(screen.queryByTestId("dash-error-notes")).toBeNull();
      expect(screen.queryByTestId("dash-error-companion")).toBeNull();
    });
    expect(notesAttempts).toBe(2);
    expect(companionAttempts).toBe(2);
  });

  it("全部来源失败（内核不可用）：running 也降级为错误态；快捷新建仍可用", async () => {
    const fail = (): never => {
      throw Object.assign(new Error("kernel down"), { code: "kernel/not-ready" });
    };
    const handlers: Record<string, Handler> = {
      "session/list": fail,
      "schedule/list": fail,
      "notes/list": fail,
      "companion/list": fail,
      "workflows/list": fail,
      "teams/listAgentTeams": fail,
    };
    const { kernel } = makeKernel(handlers, "down");
    const { navigate } = renderPanel(kernel);
    await screen.findByTestId("dash-grid");

    expect(screen.getByTestId("dash-degraded-banner").textContent).toContain("内核未就绪");
    for (const id of ["continue", "running", "schedule", "notes", "companion", "teams"]) {
      expect(screen.getByTestId(`dash-error-${id}`).textContent).toContain("kernel/not-ready");
    }
    // 静态 widget 不依赖内核
    expect(screen.queryByTestId("dash-error-quick-create")).toBeNull();
    fireEvent.click(screen.getByTestId("dash-quick-chat"));
    expect(navigate).toHaveBeenCalledWith("#/chat");
  });

  it("内核状态事件：down → 恢复 ready 时自动重载并隐藏降级横幅", async () => {
    const { kernel, callsOf, emitStatus } = makeKernel(baseHandlers(), "connecting");
    renderPanel(kernel);
    await screen.findByTestId("dash-grid");
    expect(screen.getByTestId("dash-degraded-banner")).toBeTruthy();
    const before = callsOf("listAgentTeams").length;
    expect(before).toBe(1);

    act(() => {
      emitStatus(statusOf("ready"));
    });
    await waitFor(() => {
      expect(screen.queryByTestId("dash-degraded-banner")).toBeNull();
      expect(callsOf("listAgentTeams").length).toBe(2);
    });

    // 同值重复通知不触发重载
    act(() => {
      emitStatus(statusOf("ready"));
    });
    expect(callsOf("listAgentTeams").length).toBe(2);
  });

  it("插件贡献的自定义 widget：register 后渲染通用占位卡，注销后消失", async () => {
    const { kernel } = makeKernel(baseHandlers());
    renderPanel(kernel);
    await screen.findByTestId("dash-grid");
    expect(screen.queryByTestId("dash-widget-plugin-weather")).toBeNull();

    let off: (() => void) | undefined;
    act(() => {
      off = dashboardWidgets.register({
        id: "plugin-weather",
        titleKey: "Weather",
        order: 5,
        source: "static",
      });
    });
    const card = await screen.findByTestId("dash-widget-plugin-weather");
    expect(card.textContent).toContain("Weather");
    expect(card.textContent).toContain("由插件提供的工作台组件");
    // order=5 排在最前
    const grid = screen.getByTestId("dash-grid");
    expect(grid.firstElementChild?.getAttribute("data-testid")).toBe("dash-widget-plugin-weather");

    act(() => {
      off?.();
    });
    await waitFor(() => {
      expect(screen.queryByTestId("dash-widget-plugin-weather")).toBeNull();
    });
    expect(screen.getAllByTestId(/^dash-widget-/)).toHaveLength(7);
  });

  it("英文 locale 回退：标题与 widget 标题取英文分片", async () => {
    const { kernel } = makeKernel(baseHandlers());
    renderPanel(kernel, { i18n: { locale: "en", t: (key) => key } });
    await screen.findByTestId("dash-grid");
    expect(screen.getByText("Home")).toBeTruthy();
    expect(screen.getByTestId("dash-widget-today-schedule").textContent).toContain(
      "Today's schedule"
    );
    expect(screen.getByTestId("dash-quick-notes").textContent).toContain("New note");
  });
});
