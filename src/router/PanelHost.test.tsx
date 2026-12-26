// @vitest-environment jsdom
// router/PanelHost.test.tsx — panel 映射冒烟。
//
// B1 之后 PanelHost 不再渲染占位：19 个 panel 各接一个容器。这里把容器替换成
// 轻量桩，只验证「按 nav panel 找到对应分支」。容器内部的业务行为由各自的
// 测试覆盖（工作台见 panels/DashboardPanel.test.tsx）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/chat/ChatView", () => ({
  ChatView: () => <div data-panel="chat" />,
}));
vi.mock("@/workspaces/TeamWorkspace", () => ({
  TeamWorkspace: () => <div data-panel="team" />,
}));
vi.mock("@/components/panels/DashboardPanel", () => ({
  DashboardPanel: () => <div data-panel="dashboard" />,
}));
vi.mock("@/components/panels/TranslatePanel", () => ({
  TranslatePanel: () => <div data-panel="translate" />,
}));
vi.mock("@/components/panels/DrawPanel", () => ({
  DrawPanel: () => <div data-panel="draw" />,
}));
vi.mock("@/components/panels/RoleplayPanel", () => ({
  RoleplayPanel: () => <div data-panel="roleplay" />,
}));
vi.mock("@/components/panels/SimulatePanel", () => ({
  SimulatePanel: () => <div data-panel="simulate" />,
}));
vi.mock("@/components/panels/SearchPanel", () => ({
  SearchPanel: () => <div data-panel="search" />,
}));
vi.mock("@/components/panels/GamesPanel", () => ({
  GamesPanel: () => <div data-panel="games" />,
}));
vi.mock("@/components/panels/CharactersPanel", () => ({
  CharactersPanel: () => <div data-panel="characters" />,
}));
vi.mock("@/components/panels/LorebookPanel", () => ({
  LorebookPanel: () => <div data-panel="lorebook" />,
}));
vi.mock("@/components/panels/KnowledgePanel", () => ({
  KnowledgePanel: () => <div data-panel="knowledge" />,
}));
vi.mock("@/components/panels/SkillsPanel", () => ({
  SkillsPanel: () => <div data-panel="skills" />,
}));
vi.mock("@/components/panels/MemoryPanel", () => ({
  MemoryPanel: () => <div data-panel="memory" />,
}));
vi.mock("@/components/panels/McpPanel", () => ({
  McpPanel: () => <div data-panel="mcp" />,
}));
vi.mock("@/components/panels/PluginsPanel", () => ({
  PluginsPanel: () => <div data-panel="plugins" />,
}));
vi.mock("@/components/panels/PresetsPanel", () => ({
  PresetsPanel: () => <div data-panel="presets" />,
}));
vi.mock("@/components/panels/ModelsPanel", () => ({
  ModelsPanel: () => <div data-panel="models" />,
}));
vi.mock("@/components/panels/SettingsPanel", () => ({
  SettingsPanel: () => <div data-panel="settings" />,
}));

const reportsMock = vi.hoisted(() => ({
  writeReport: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
}));
vi.mock("@/lib/reports", () => reportsMock);

import { PanelHost } from "./PanelHost";
import { useNavStore } from "./useNavStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { getPlugin, registerBuiltin, unregisterPlugin } from "@/plugins/registry";
import type { PanelId } from "./routes";

/** 19 个面板都必须落到真实容器。 */
const PANELS: PanelId[] = [
  "dashboard",
  "chat",
  "team",
  "translate",
  "draw",
  "roleplay",
  "simulate",
  "search",
  "games",
  "characters",
  "lorebook",
  "knowledge",
  "skills",
  "memory",
  "mcp",
  "plugins",
  "presets",
  "models",
  "settings",
];

beforeEach(() => {
  window.history.replaceState(null, "", "#/dashboard");
  reportsMock.writeReport.mockClear();
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  useNavStore.setState({ panel: "dashboard", params: {} });
});

afterEach(cleanup);

describe("PanelHost 冷加载失败报告", () => {
  it("loadPanel reject → 写 plugin-load-error 报告、标 failed、ErrorBoundary 接住", async () => {
    const original = getPlugin("presets");
    if (!original) throw new Error("presets plugin missing");
    const boom = new Error("chunk boom");
    registerBuiltin({ ...original, loadPanel: () => Promise.reject(boom) }, { replace: true });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      useNavStore.setState({ panel: "presets", params: {} });
      render(<PanelHost />);

      await waitFor(() => {
        expect(reportsMock.writeReport).toHaveBeenCalledWith("plugin-load-error", "presets", {
          phase: "cold",
          stage: "import",
          message: "chunk boom",
          stack: expect.any(String) as unknown,
        });
      });
      const state = usePluginRuntimeStore.getState();
      expect(state.getStatus("presets")).toBe("failed");
      expect(state.errors["presets"]).toBe("chunk boom");
      expect(state.pendingRestart["presets"]).toBe(true);
      // 失败面板不可用 → 自动回退 dashboard，壳不崩（ErrorBoundary 接住异常）
      await waitFor(() => expect(useNavStore.getState().panel).toBe("dashboard"));
      await waitFor(() => {
        expect(document.querySelector('[data-panel="dashboard"]')).not.toBeNull();
      });
    } finally {
      errorSpy.mockRestore();
      registerBuiltin(original, { replace: true });
    }
  });
});

describe("PanelHost 面板映射", () => {
  it("每个 panel 都渲染对应容器（带 data-panel）", async () => {
    render(<PanelHost />);
    for (const panel of PANELS) {
      // 用 async act 包住导航：lazy 面板在 act 队列内结算，避免 React DOM 的
      // FALLBACK_THROTTLE_MS(300ms) 对每次 Suspense 切换各延迟一次（19 次 ≈ 6s）。
      // 断言与渲染路径不变，仍由下方 waitFor 校验 data-panel 容器存在。
      await act(async () => {
        useNavStore.getState().navigate(panel);
      });
      await waitFor(() => {
        const el = document.querySelector(`[data-panel="${panel}"]`);
        expect(el, `缺少 ${panel} 的容器`).not.toBeNull();
      });
    }
  }, 30000);

  it("dashboard 渲染工作台面板", async () => {
    render(<PanelHost />);
    await waitFor(() => {
      expect(document.querySelector('[data-panel="dashboard"]')).not.toBeNull();
    });
  });

  it("切换面板会换掉内容", async () => {
    const { container } = render(<PanelHost />);

    act(() => {
      useNavStore.getState().navigate("settings", { tab: "appearance" });
    });

    await waitFor(() => {
      expect(container.querySelector('[data-panel="settings"]')).not.toBeNull();
    });
    expect(container.querySelector('[data-panel="dashboard"]')).toBeNull();
  });
});

describe("PanelHost 不可用面板", () => {
  it("当前面板被停用 → 回退 dashboard，原面板不再渲染", async () => {
    render(<PanelHost />);
    act(() => {
      useNavStore.getState().navigate("draw");
    });
    await waitFor(() => {
      expect(document.querySelector('[data-panel="draw"]')).not.toBeNull();
    });

    act(() => {
      usePluginRuntimeStore.getState().disable("draw");
    });

    await waitFor(() => {
      expect(document.querySelector('[data-panel="dashboard"]')).not.toBeNull();
    });
    expect(document.querySelector('[data-panel="draw"]')).toBeNull();
    expect(useNavStore.getState().panel).toBe("dashboard");
  });

  it("settings 面板 disableable=false：disable 不生效，面板保持渲染", async () => {
    render(<PanelHost />);
    act(() => {
      useNavStore.getState().navigate("settings");
    });
    await waitFor(() => {
      expect(document.querySelector('[data-panel="settings"]')).not.toBeNull();
    });

    act(() => {
      usePluginRuntimeStore.getState().disable("settings");
    });
    expect(usePluginRuntimeStore.getState().isEnabled("settings")).toBe(true);
    expect(useNavStore.getState().panel).toBe("settings");
    expect(document.querySelector('[data-panel="settings"]')).not.toBeNull();
  });

  it("面板加载失败（status=failed）时渲染兜底占位，不渲染真实面板", async () => {
    render(<PanelHost />);
    act(() => {
      usePluginRuntimeStore.setState({ status: { draw: "failed" } });
    });
    // 绕过 navigate 守卫，直接构造「当前面板不可用」的状态
    act(() => {
      useNavStore.setState({ panel: "draw", params: {} });
    });

    await waitFor(() => {
      expect(screen.getByTestId("panel-unavailable")).toBeTruthy();
    });
    expect(document.querySelector('[data-panel="draw"]')).toBeNull();
  });

  it("dashboard 也被停用时回退到第一个可用面板", async () => {
    render(<PanelHost />);
    act(() => {
      usePluginRuntimeStore.setState({ enabled: { dashboard: false } });
    });

    await waitFor(() => {
      expect(document.querySelector('[data-panel="chat"]')).not.toBeNull();
    });
    expect(useNavStore.getState().panel).toBe("chat");
    expect(document.querySelector('[data-panel="dashboard"]')).toBeNull();
  });
});

describe("PanelHost lazy 缓存按 loader 身份失效", () => {
  const TMP_ID = "tmp-host-panel";
  const V1 = () => <div data-testid="tmp-panel-v1" />;
  const V2 = () => <div data-testid="tmp-panel-v2" />;

  function tmpPlugin(loader: () => Promise<{ default: typeof V1 }>) {
    return {
      source: "builtin" as const,
      manifest: {
        schemaVersion: 2 as const,
        id: TMP_ID,
        name: "临时面板",
        version: "1.0.0",
        category: "work" as const,
        scope: { level: "top" as const, top: "work" as const },
        panel: { id: TMP_ID, group: "工具" as const },
      },
      loadPanel: loader,
    };
  }

  afterEach(() => {
    act(() => {
      unregisterPlugin(TMP_ID);
      useNavStore.setState({ panel: "dashboard", params: {} });
    });
  });

  it("同一面板替换 loader 后重建 lazy 组件并渲染新组件", async () => {
    act(() => {
      registerBuiltin(tmpPlugin(async () => ({ default: V1 })));
    });
    render(<PanelHost />);
    act(() => {
      useNavStore.getState().navigate(TMP_ID);
    });
    await waitFor(() => {
      expect(screen.getByTestId("tmp-panel-v1")).toBeTruthy();
    });

    act(() => {
      registerBuiltin(
        tmpPlugin(async () => ({ default: V2 })),
        { replace: true }
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId("tmp-panel-v2")).toBeTruthy();
    });
    expect(screen.queryByTestId("tmp-panel-v1")).toBeNull();
  });
});
