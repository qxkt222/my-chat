// @vitest-environment jsdom
//
// 新顶栏（B1）：面包屑、搜索入口、设置按钮、模型选择器的面板可见性。
// 文案用 key 断言（i18n mock），只测行为不绑样式。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, within, act } from "@testing-library/react";

const { invokeMock, askConfirmMock, showToastMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  askConfirmMock: vi.fn(),
  showToastMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));
vi.mock("@/components/ui/ConfirmDialog", () => ({ askConfirm: askConfirmMock }));
vi.mock("@/components/ui/Toast", () => ({ showToast: showToastMock }));

vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string) => key,
  t: (key: string) => key,
}));

import { Topbar } from "./Topbar";
import { useNavStore } from "@/router/useNavStore";
import type { PanelId } from "@/router/routes";
import { useAppModeStore } from "@/stores/useAppModeStore";
import {
  __resetCategoryShellForTests,
  useCategoryShellStore,
} from "@/stores/useCategoryShellStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { useTeamStore } from "@/stores/useTeamStore";
import { useThemeStore } from "@/stores/useThemeStore";

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(null);
  askConfirmMock.mockReset();
  showToastMock.mockReset();
  useAppModeStore.setState({ mode: "normal", loaded: false });
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  useNavStore.setState({ panel: "chat", params: {} });
  useTeamStore.setState({ running: false });
  useThemeStore.setState({ theme: "dark" });
  __resetCategoryShellForTests();
});

afterEach(cleanup);

describe("Topbar 面包屑", () => {
  it("显示「总功能 / 子功能」，总功能链接回到该总功能顶层第一个可用面板", () => {
    useNavStore.setState({ panel: "translate", params: {} });
    render(<Topbar onOpenSearch={vi.fn()} />);

    const crumb = screen.getByTestId("ui-breadcrumb");
    expect(crumb.textContent).toContain("category.work");
    expect(crumb.textContent).toContain("header.translate");

    const topLink = within(crumb).getByRole("link", { name: "category.work" });
    expect(topLink.getAttribute("href")).toBe("#/dashboard");
  });

  it("顶层首面板被停用时，总功能链接指到下一个可用顶层面板", () => {
    act(() => {
      usePluginRuntimeStore.getState().disable("dashboard");
    });
    useNavStore.setState({ panel: "translate", params: {} });
    render(<Topbar onOpenSearch={vi.fn()} />);

    const crumb = screen.getByTestId("ui-breadcrumb");
    expect(crumb.textContent).toContain("header.translate");
    expect(within(crumb).getByRole("link", { name: "category.work" }).getAttribute("href")).toBe(
      "#/chat"
    );

    act(() => {
      usePluginRuntimeStore.getState().disable("chat");
    });
    expect(within(crumb).getByRole("link", { name: "category.work" }).getAttribute("href")).toBe(
      "#/team"
    );
  });

  it("娱乐面板显示 category.entertain，链接回到娱乐顶层第一个可用面板", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    render(<Topbar onOpenSearch={vi.fn()} />);

    const crumb = screen.getByTestId("ui-breadcrumb");
    expect(crumb.textContent).toContain("category.entertain");
    expect(crumb.textContent).toContain("nav.roleplay");
    expect(
      within(crumb).getByRole("link", { name: "category.entertain" }).getAttribute("href")
    ).toBe("#/roleplay");
  });

  it("专用面板显示三段式：总功能 › 父面板 › 当前面板", () => {
    useCategoryShellStore.setState({
      overrides: { translate: { level: "panel", top: "work", panel: "chat" } },
    });
    useNavStore.setState({ panel: "translate", params: {} });
    render(<Topbar onOpenSearch={vi.fn()} />);

    const crumb = screen.getByTestId("ui-breadcrumb");
    expect(crumb.textContent).toContain("category.work");
    expect(crumb.textContent).toContain("header.chat");
    expect(crumb.textContent).toContain("header.translate");
    // 只有总功能段是链接，父面板是纯文本
    const link = within(crumb).getByRole("link", { name: "category.work" });
    expect(link.getAttribute("href")).toBe("#/dashboard");
    expect(within(crumb).queryByRole("link", { name: "header.chat" })).toBeNull();
  });
});

describe("Topbar 动作", () => {
  it("搜索按钮调用 onOpenSearch", () => {
    const onOpenSearch = vi.fn();
    render(<Topbar onOpenSearch={onOpenSearch} />);
    fireEvent.click(screen.getByTestId("topbar-search"));
    expect(onOpenSearch).toHaveBeenCalledTimes(1);
  });

  it("设置齿轮导航到 settings 面板", () => {
    render(<Topbar onOpenSearch={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "settings.title" }));
    expect(useNavStore.getState().panel).toBe("settings");
  });

  it("运行中时显示任务指示", () => {
    useTeamStore.setState({ running: true });
    render(<Topbar onOpenSearch={vi.fn()} />);
    expect(screen.getByTestId("topbar-running")).toBeTruthy();
  });
});

describe("Topbar 模型选择器只在指定面板出现", () => {
  const cases: Array<[PanelId, boolean]> = [
    ["chat", true],
    ["team", true],
    ["roleplay", true],
    ["translate", false],
    ["settings", false],
  ];

  for (const [panel, visible] of cases) {
    it(`${panel} → ${visible ? "显示" : "隐藏"}`, () => {
      useNavStore.setState({ panel, params: {} });
      render(<Topbar onOpenSearch={vi.fn()} />);
      const picker = screen.queryByTestId("topbar-model-picker");
      if (visible) expect(picker).toBeTruthy();
      else expect(picker).toBeNull();
      cleanup();
    });
  }
});

describe("Topbar 应用模式切换", () => {
  it("正常模式：徽标显示 appMode.normal，点击弹出 confirmToPlugin", async () => {
    askConfirmMock.mockResolvedValue(false);
    render(<Topbar onOpenSearch={vi.fn()} />);

    const btn = screen.getByTestId("topbar-app-mode");
    expect(btn.textContent).toContain("appMode.normal");
    expect(btn.className).not.toContain("border-warning");

    fireEvent.click(btn);
    await vi.waitFor(() => {
      expect(askConfirmMock).toHaveBeenCalledWith("appMode.confirmToPlugin");
    });
    expect(invokeMock).not.toHaveBeenCalledWith("set_app_mode", expect.anything());
    expect(useAppModeStore.getState().mode).toBe("normal");
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it("确认后切到插件模式：调 set_app_mode → 更新 store → toast success", async () => {
    askConfirmMock.mockResolvedValue(true);
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "set_app_mode" ? Promise.resolve(undefined) : Promise.resolve(null)
    );
    render(<Topbar onOpenSearch={vi.fn()} />);

    fireEvent.click(screen.getByTestId("topbar-app-mode"));

    await vi.waitFor(() => {
      expect(useAppModeStore.getState().mode).toBe("plugin");
    });
    expect(askConfirmMock).toHaveBeenCalledWith("appMode.confirmToPlugin");
    expect(invokeMock).toHaveBeenCalledWith("set_app_mode", { mode: "plugin" });
    expect(showToastMock).toHaveBeenCalledWith("success", "appMode.switched");
    // 插件模式徽标醒目：带 warning 边框，文案切到 appMode.plugin
    const btn = screen.getByTestId("topbar-app-mode");
    expect(btn.textContent).toContain("appMode.plugin");
    expect(btn.className).toContain("border-warning");
  });

  it("插件模式下点击并确认：confirmToNormal → 切回 normal", async () => {
    useAppModeStore.setState({ mode: "plugin" });
    askConfirmMock.mockResolvedValue(true);
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "set_app_mode" ? Promise.resolve(undefined) : Promise.resolve(null)
    );
    render(<Topbar onOpenSearch={vi.fn()} />);

    const btn = screen.getByTestId("topbar-app-mode");
    expect(btn.textContent).toContain("appMode.plugin");
    fireEvent.click(btn);

    await vi.waitFor(() => {
      expect(useAppModeStore.getState().mode).toBe("normal");
    });
    expect(askConfirmMock).toHaveBeenCalledWith("appMode.confirmToNormal");
    expect(invokeMock).toHaveBeenCalledWith("set_app_mode", { mode: "normal" });
    expect(showToastMock).toHaveBeenCalledWith("success", "appMode.switched");
  });

  it("切换失败：toast error，模式保持原值", async () => {
    askConfirmMock.mockResolvedValue(true);
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "set_app_mode" ? Promise.reject(new Error("只读保护状态")) : Promise.resolve(null)
    );
    render(<Topbar onOpenSearch={vi.fn()} />);

    fireEvent.click(screen.getByTestId("topbar-app-mode"));

    await vi.waitFor(() => {
      expect(showToastMock).toHaveBeenCalledWith("error", "appMode.switchFailed");
    });
    expect(useAppModeStore.getState().mode).toBe("normal");
    expect(screen.getByTestId("topbar-app-mode").textContent).toContain("appMode.normal");
  });
});
