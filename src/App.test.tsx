// @vitest-environment jsdom
//
// App 启动接线：全局快捷键（B1）、应用模式/报告配置/保护状态加载、首帧后基准测试。
// 壳层用 stub，避免把 PanelHost 的懒加载面板拖进这条测试；基准测试模块整体 mock
// （真逻辑在 baseline.test.ts 覆盖），这里只验 App.tsx 的触发时机与 toast 语义。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";

const { invokeMock, toastMock, baselineMock, reportsMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  toastMock: { showToast: vi.fn(), ToastContainer: vi.fn(() => null) },
  baselineMock: { runBaseline: vi.fn() },
  reportsMock: { writeBaselineReport: vi.fn(), loadReportsConfig: vi.fn() },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

vi.mock("@/components/layout/AppShell", () => ({
  AppShell: () => <div data-testid="app-shell-stub" />,
}));
vi.mock("@/components/ui/CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("@/components/settings/McpPermissionDialog", () => ({ McpPermissionDialog: () => null }));
vi.mock("@/components/ui/Toast", () => toastMock);
vi.mock("@/components/chat/MessageRenderer", () => ({ MessageRenderer: () => null }));
// standalone 用例只验 App 的独立窗口分支：内置游戏仅保留真实 snake 一款，
// 避免 jsdom 首次 eager 加载 34 款游戏拖慢整文件。完整 34 款清单由
// games/builtin/registry.test.ts 与各游戏自身测试覆盖。
vi.mock("@/games/builtin", async () => {
  const snake = await import("@/games/builtin/snake");
  return {
    BUILTIN_GAMES: [
      { meta: { ...snake.meta, source: "builtin" as const }, Component: snake.default },
    ],
  };
});
vi.mock("@/lib/baseline", () => baselineMock);
vi.mock("@/lib/reports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reports")>();
  return {
    ...actual,
    writeBaselineReport: reportsMock.writeBaselineReport,
    loadReportsConfig: reportsMock.loadReportsConfig,
  };
});

import App, { __resetAppStartupStateForTests } from "./App";
import { t as tStatic } from "./lib/i18n";
import { useNavStore } from "@/router/useNavStore";
import { useAppModeStore } from "@/stores/useAppModeStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { useSkillStore } from "@/stores/useSkillStore";
import { useKnowledgeStore } from "@/stores/useKnowledgeStore";
import { useAdapterStore } from "@/stores/useAdapterStore";
import { useMemoryStore } from "@/stores/useMemoryStore";
import { useLlamaStore } from "@/stores/useLlamaStore";
import { useTranslateStore } from "@/stores/useTranslateStore";
import { __resetGamesStoreForTests } from "@/stores/useGamesStore";

const REPORT_PATH = "/app/reports/baseline/1767000000000-baseline.json";

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("theme", "dark");
  // 复位 App.tsx 的模块级启动状态（baselineStarted / 待发只读提示），
  // 让用例之间不依赖执行顺序（P2-10）。
  __resetAppStartupStateForTests();
  toastMock.ToastContainer.mockReset();
  toastMock.ToastContainer.mockImplementation(() => null);
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  useAppModeStore.setState({ mode: "normal", loaded: false });
  // 启动分批涉及的 store 复位，避免用例间互相影响（P2-5）。
  useTranslateStore.setState({ loaded: false });
  useSkillStore.setState({ skills: [], activeSkillId: null, loaded: false });
  useKnowledgeStore.setState({ bases: [], files: [], activeBaseId: null, loaded: false });
  useAdapterStore.setState({ templates: [], activeTemplateId: null, loaded: false });
  useMemoryStore.setState({ memories: [], loaded: false });
  useLlamaStore.setState({ loaded: false });
  useNavStore.setState({ panel: "dashboard", params: {} });
  __resetGamesStoreForTests();
  // 空闲预加载会 import 整个 markdown 渲染栈；本测试不需要它。
  (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback =
    () => 1;
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(null);
  toastMock.showToast.mockReset();
  baselineMock.runBaseline.mockReset();
  baselineMock.runBaseline.mockResolvedValue({
    ok: true,
    mode: "normal",
    fixed: { ok: true, checks: [] },
    extra: { present: false, ok: true, checks: [] },
  });
  reportsMock.loadReportsConfig.mockReset();
  reportsMock.loadReportsConfig.mockResolvedValue({
    dir: "reports",
    keep: {
      "plugin-hot-start": 20,
      "plugin-load-error": 20,
      baseline: 1,
      "plugin-mode-changes": 20,
    },
  });
  reportsMock.writeBaselineReport.mockReset();
  reportsMock.writeBaselineReport.mockResolvedValue(REPORT_PATH);
});

afterEach(cleanup);

describe("App 启动接线", () => {
  it("首帧后运行一次基准测试、写报告并按结果 toast", async () => {
    render(<App />);
    await vi.waitFor(() => {
      expect(baselineMock.runBaseline).toHaveBeenCalledTimes(1);
    });
    await vi.waitFor(() => {
      expect(reportsMock.writeBaselineReport).toHaveBeenCalledTimes(1);
      expect(toastMock.showToast).toHaveBeenCalledWith(
        "success",
        expect.stringContaining(REPORT_PATH)
      );
    });
    expect(toastMock.showToast).toHaveBeenCalledWith(
      "success",
      expect.stringContaining("基准测试通过")
    );
  });

  it("只读保护态：bootstrap 不直接 toast，首帧（ToastContainer 已挂载）后才提示 violations", async () => {
    const events: string[] = [];
    toastMock.ToastContainer.mockImplementation(() => {
      if (!events.includes("toast-container-mounted")) events.push("toast-container-mounted");
      return null;
    });
    toastMock.showToast.mockImplementation((level: string, message: string) => {
      const shellMounted = document.querySelector('[data-testid="app-shell-stub"]') !== null;
      events.push(`toast:${level}:${message}:shell=${shellMounted}`);
    });
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "protection_status") {
        return Promise.resolve(
          JSON.stringify({
            checked_at: 1,
            ok: false,
            readonly: true,
            violations: [
              {
                path: "src-tauri/src/guard.rs",
                reason: "modified",
                expected: "aaa",
                actual: "bbb",
              },
              {
                path: "src-tauri/src/protection.rs",
                reason: "missing",
                expected: "ccc",
                actual: "",
              },
            ],
          })
        );
      }
      return Promise.resolve(null);
    });

    render(<App />);
    // bootstrap 期间（仍 loading，ToastContainer 未挂载）不得直接 showToast
    expect(toastMock.showToast).not.toHaveBeenCalled();

    const expected = tStatic("protection.readonlyToast", {
      detail: "src-tauri/src/guard.rs(modified), src-tauri/src/protection.rs(missing)",
    });
    await vi.waitFor(() => {
      expect(toastMock.showToast).toHaveBeenCalledWith("error", expected);
    });
    // 可见性证据：toast 发生时 shell 已渲染、ToastContainer 已挂载
    const toastIndex = events.findIndex((e) => e.startsWith("toast:error:"));
    expect(toastIndex).toBeGreaterThanOrEqual(0);
    expect(events[toastIndex]).toContain("shell=true");
    const mountedIndex = events.indexOf("toast-container-mounted");
    expect(mountedIndex).toBeGreaterThanOrEqual(0);
    expect(mountedIndex).toBeLessThan(toastIndex);
  });

  it("只读保护态但无 violations 时用简化文案", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "protection_status") {
        return Promise.resolve(
          JSON.stringify({ checked_at: 1, ok: false, readonly: true, violations: [] })
        );
      }
      return Promise.resolve(null);
    });
    render(<App />);
    await vi.waitFor(() => {
      expect(toastMock.showToast).toHaveBeenCalledWith(
        "error",
        tStatic("protection.readonlyToastPlain")
      );
    });
  });

  it("protection_status 返回坏 JSON 时按只读保护态处理并提示", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "protection_status") return Promise.resolve("{not json");
      return Promise.resolve(null);
    });
    render(<App />);
    await vi.waitFor(() => {
      expect(toastMock.showToast).toHaveBeenCalledWith(
        "error",
        tStatic("protection.readonlyToastPlain")
      );
    });
  });

  it("protection_status 非只读时不提示", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "protection_status") {
        return Promise.resolve(
          JSON.stringify({ checked_at: 1, ok: true, readonly: false, violations: [] })
        );
      }
      return Promise.resolve(null);
    });
    render(<App />);
    await vi.waitFor(() => {
      expect(baselineMock.runBaseline).toHaveBeenCalledTimes(1);
    });
    expect(toastMock.showToast).not.toHaveBeenCalledWith("error", expect.anything());
  });

  it("启动时加载应用模式", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_app_mode" ? Promise.resolve("plugin") : Promise.resolve(null)
    );
    render(<App />);
    await vi.waitFor(() => {
      expect(useAppModeStore.getState().loaded).toBe(true);
    });
    expect(useAppModeStore.getState().mode).toBe("plugin");
    expect(reportsMock.loadReportsConfig).toHaveBeenCalledTimes(1);
  });
});

describe("App 启动分批", () => {
  it("idle 回调未触发时，第一批完成后 loading 即结束并渲染 shell", async () => {
    let idleCb: (() => void) | null = null;
    (
      window as unknown as { requestIdleCallback?: (cb: () => void) => number }
    ).requestIdleCallback = (cb) => {
      idleCb = cb;
      return 1;
    };
    render(<App />);

    expect(await screen.findByTestId("app-shell-stub")).toBeTruthy();
    expect(idleCb).not.toBeNull();
    await vi.waitFor(() => {
      expect(baselineMock.runBaseline).toHaveBeenCalledTimes(1);
    });
  });

  it("空闲回调触发后通过 ensureLoaded 加载第二批 store（skill 等）", async () => {
    let idleCb: (() => void) | null = null;
    (
      window as unknown as { requestIdleCallback?: (cb: () => void) => number }
    ).requestIdleCallback = (cb) => {
      idleCb = cb;
      return 1;
    };
    const spies = [
      vi.spyOn(useSkillStore.getState(), "ensureLoaded").mockResolvedValue(undefined),
      vi.spyOn(useKnowledgeStore.getState(), "ensureLoaded").mockResolvedValue(undefined),
      vi.spyOn(useAdapterStore.getState(), "ensureLoaded").mockResolvedValue(undefined),
      vi.spyOn(useMemoryStore.getState(), "ensureLoaded").mockResolvedValue(undefined),
      vi.spyOn(useLlamaStore.getState(), "ensureLoaded").mockResolvedValue(undefined),
    ];
    try {
      render(<App />);
      await screen.findByTestId("app-shell-stub");
      const cb = idleCb as (() => void) | null;
      if (!cb) throw new Error("idle callback not captured");
      cb();
      await vi.waitFor(() => {
        for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
      });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("translate 在第一批加载，不等 idle 回调", async () => {
    let idleCb: (() => void) | null = null;
    (
      window as unknown as { requestIdleCallback?: (cb: () => void) => number }
    ).requestIdleCallback = (cb) => {
      idleCb = cb;
      return 1;
    };
    expect(useTranslateStore.getState().loaded).toBe(false);
    render(<App />);
    await screen.findByTestId("app-shell-stub");
    await vi.waitFor(() => {
      expect(useTranslateStore.getState().loaded).toBe(true);
    });
    // idle 回调尚未触发，translate 已完成加载
    expect(idleCb).not.toBeNull();
  });

  it("已 loaded 的 store：第二批 ensureLoaded 不再调用底层 load", async () => {
    let idleCb: (() => void) | null = null;
    (
      window as unknown as { requestIdleCallback?: (cb: () => void) => number }
    ).requestIdleCallback = (cb) => {
      idleCb = cb;
      return 1;
    };
    useSkillStore.setState({ skills: [], activeSkillId: null, loaded: true });
    useKnowledgeStore.setState({ bases: [], files: [], activeBaseId: null, loaded: true });
    useAdapterStore.setState({ templates: [], activeTemplateId: null, loaded: true });
    useMemoryStore.setState({ memories: [], loaded: true });
    useLlamaStore.setState({ loaded: true });
    const ensureSpies = [
      vi.spyOn(useSkillStore.getState(), "ensureLoaded"),
      vi.spyOn(useKnowledgeStore.getState(), "ensureLoaded"),
      vi.spyOn(useAdapterStore.getState(), "ensureLoaded"),
      vi.spyOn(useMemoryStore.getState(), "ensureLoaded"),
      vi.spyOn(useLlamaStore.getState(), "ensureLoaded"),
    ];
    const loadSpies = [
      vi.spyOn(useSkillStore.getState(), "load").mockResolvedValue(undefined),
      vi.spyOn(useKnowledgeStore.getState(), "load").mockResolvedValue(undefined),
      vi.spyOn(useAdapterStore.getState(), "load").mockResolvedValue(undefined),
      vi.spyOn(useMemoryStore.getState(), "load").mockResolvedValue(undefined),
      vi.spyOn(useLlamaStore.getState(), "load").mockResolvedValue(undefined),
    ];
    try {
      render(<App />);
      await screen.findByTestId("app-shell-stub");
      const cb = idleCb as (() => void) | null;
      if (!cb) throw new Error("idle callback not captured");
      cb();
      await vi.waitFor(() => {
        for (const spy of ensureSpies) expect(spy).toHaveBeenCalledTimes(1);
      });
      // 给 ensureLoaded 的微任务一个落定机会
      await Promise.resolve();
      for (const spy of loadSpies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of ensureSpies) spy.mockRestore();
      for (const spy of loadSpies) spy.mockRestore();
    }
  });
});

describe("App standalone 独立游戏窗口", () => {
  it("params.standalone=1 时懒加载 StandaloneGameView，不渲染 AppShell", async () => {
    useNavStore.setState({ panel: "games", params: { standalone: "1", play: "snake" } });
    // jsdom 无 canvas：直接返回 null，避免 getContext 的 not-implemented 噪音
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof original;
    try {
      render(<App />);
      // lazy 加载 StandaloneGameView（@/games/builtin 已 mock 为仅真实 snake）
      expect(await screen.findByTestId("game-back", undefined, { timeout: 15000 })).toBeTruthy();
      expect(document.querySelector('[data-game="snake"]')).not.toBeNull();
      expect(screen.queryByTestId("app-shell-stub")).toBeNull();
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
    }
  }, 20000);
});

describe("App 全局快捷键", () => {
  it("Ctrl+1..7 切换到对应面板", () => {
    render(<App />);
    const expected = [
      ["1", "chat"],
      ["2", "team"],
      ["3", "translate"],
      ["4", "draw"],
      ["5", "roleplay"],
      ["6", "simulate"],
      ["7", "models"],
    ] as const;

    for (const [key, panel] of expected) {
      fireEvent.keyDown(window, { key, ctrlKey: true });
      expect(useNavStore.getState().panel).toBe(panel);
    }
  });

  it("Ctrl+, 打开设置面板", () => {
    render(<App />);
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(useNavStore.getState().panel).toBe("settings");
  });

  it("Ctrl+N 新建会话并切回 chat", () => {
    render(<App />);
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(useNavStore.getState().panel).toBe("chat");
  });

  it("被停用面板的快捷键不触发切换", () => {
    usePluginRuntimeStore.setState({ enabled: { chat: false } });
    useNavStore.setState({ panel: "dashboard", params: {} });
    render(<App />);

    fireEvent.keyDown(window, { key: "1", ctrlKey: true });
    expect(useNavStore.getState().panel).toBe("dashboard");

    // 其余未停用的快捷键仍正常
    fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    expect(useNavStore.getState().panel).toBe("team");
  });

  it("启动时恢复插件运行时：builtin 置 active 且不拖慢首屏", async () => {
    render(<App />);
    await vi.waitFor(() => {
      expect(usePluginRuntimeStore.getState().initialized).toBe(true);
    });
    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("chat")).toBe("active");
    expect(state.getStatus("settings")).toBe("active");
  });
});
