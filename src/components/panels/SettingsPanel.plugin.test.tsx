// @vitest-environment jsdom
//
// 设置页扩展点（契约 §4.2）：
//   · 插件的 settingsPage 出现在页签列表，并可动态渲染；
//   · 停用的插件设置页不出现；
//   · settingsPage.searchItems 合并进顶部搜索；
//   · resetRegistry() 后插件页签被清理，只剩静态 9 页。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/ipc/app", () => ({ restartApp: vi.fn(() => Promise.resolve()) }));

import { SettingsPanel } from "./SettingsPanel";
import { useNavStore } from "@/router/useNavStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { registerBuiltin, resetRegistry } from "@/plugins/registry";
import { registerBuiltinPanels } from "@/plugins/builtin";
import type { PluginManifestV2 } from "@/plugins/types";

function DemoPage() {
  return <div data-testid="demo-settings-page">Demo Settings Body</div>;
}

function registerDemo(over: Partial<PluginManifestV2> = {}) {
  registerBuiltin({
    manifest: {
      schemaVersion: 2,
      id: "demo-plugin",
      name: "Demo Plugin",
      version: "1.0.0",
      category: "work",
      scope: { level: "top", top: "work" },
      settingsPage: {
        id: "demo-settings",
        labelKey: "Demo Settings",
        searchItems: [{ id: "setting-demo-x", labelKey: "Demo Setting X", keywords: ["demokey"] }],
      },
      ...over,
    },
    loadSettingsPage: async () => ({ default: DemoPage }),
  });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  resetRegistry();
  registerBuiltinPanels();
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  window.history.replaceState(null, "", "#/settings?tab=appearance");
  useNavStore.setState({ panel: "settings", params: { tab: "appearance" } });
});

afterEach(() => {
  cleanup();
  resetRegistry();
  registerBuiltinPanels();
});

describe("设置页扩展点", () => {
  it("插件 settingsPage 出现在页签列表，点击后动态渲染", async () => {
    registerDemo();
    render(<SettingsPanel />);

    const nav = screen.getByTestId("settings-subnav");
    // 默认仍是静态 9 页 + 1 个插件页
    expect(within(nav).getAllByRole("button")).toHaveLength(10);
    const pluginTab = within(nav).getByRole("button", { name: "Demo Settings" });
    fireEvent.click(pluginTab);

    await screen.findByTestId("demo-settings-page");
    expect(screen.getByTestId("demo-settings-page").textContent).toBe("Demo Settings Body");
    await waitFor(() =>
      expect(
        within(screen.getByTestId("settings-subnav"))
          .getByRole("button", { name: "Demo Settings" })
          .getAttribute("aria-current")
      ).toBe("page")
    );
  });

  it("深链 #/settings?tab=<pluginPageId> 直接渲染插件设置页", async () => {
    registerDemo();
    useNavStore.setState({ panel: "settings", params: { tab: "demo-settings" } });
    render(<SettingsPanel />);

    await screen.findByTestId("demo-settings-page");
    expect(screen.queryByText("主题")).toBeNull();
  });

  it("停用插件后其设置页不出现在页签列表", () => {
    registerDemo();
    usePluginRuntimeStore.setState({ enabled: { "demo-plugin": false } });
    render(<SettingsPanel />);

    const nav = screen.getByTestId("settings-subnav");
    expect(within(nav).getAllByRole("button")).toHaveLength(9);
    expect(within(nav).queryByRole("button", { name: "Demo Settings" })).toBeNull();
  });

  it("settingsPage.searchItems 合并进顶部搜索并跳转插件页", async () => {
    registerDemo();
    render(<SettingsPanel />);

    const input = screen.getByLabelText("搜索设置项…");
    fireEvent.change(input, { target: { value: "demokey" } });

    const results = screen.getByTestId("settings-search-results");
    fireEvent.click(within(results).getByText("Demo Setting X"));

    await screen.findByTestId("demo-settings-page");
  });

  it("resetRegistry() 清理插件页签（只剩静态 9 页）", () => {
    registerDemo();
    resetRegistry();
    registerBuiltinPanels();
    render(<SettingsPanel />);

    const nav = screen.getByTestId("settings-subnav");
    expect(within(nav).getAllByRole("button")).toHaveLength(9);
    expect(within(nav).queryByRole("button", { name: "Demo Settings" })).toBeNull();
  });

  it("深链接 #/settings?tab=reports 渲染报告页", async () => {
    useNavStore.setState({ panel: "settings", params: { tab: "reports" } });
    render(<SettingsPanel />);

    expect(await screen.findByTestId("reports-page")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("暂无插件模式改动记录")).toBeTruthy());
    const nav = screen.getByTestId("settings-subnav");
    expect(within(nav).getByRole("button", { name: "报告" }).getAttribute("aria-current")).toBe(
      "page"
    );
  });

  it("深链接 #/settings?tab=performance 渲染性能诊断页", async () => {
    useNavStore.setState({ panel: "settings", params: { tab: "performance" } });
    render(<SettingsPanel />);

    expect(await screen.findByTestId("performance-page")).toBeTruthy();
    const nav = screen.getByTestId("settings-subnav");
    expect(within(nav).getByRole("button", { name: "性能诊断" }).getAttribute("aria-current")).toBe(
      "page"
    );
  });
});

describe("设置页「应用插件」静态入口（防自锁）", () => {
  it("深链接 #/settings?tab=app-plugins 渲染应用插件区块", () => {
    useNavStore.setState({ panel: "settings", params: { tab: "app-plugins" } });
    render(<SettingsPanel />);

    expect(screen.getByTestId("app-plugins-section")).toBeTruthy();
    const nav = screen.getByTestId("settings-subnav");
    expect(within(nav).getByRole("button", { name: "应用插件" }).getAttribute("aria-current")).toBe(
      "page"
    );
  });

  it("搜索「应用插件」可定位到该设置页", () => {
    render(<SettingsPanel />);
    const input = screen.getByLabelText("搜索设置项…");
    fireEvent.change(input, { target: { value: "应用插件" } });

    const results = screen.getByTestId("settings-search-results");
    fireEvent.click(within(results).getByText("应用插件管理"));

    expect(screen.getByTestId("app-plugins-section")).toBeTruthy();
  });

  it("停用 plugins 面板后：设置 tab 仍在，可经开关重新启用恢复", async () => {
    usePluginRuntimeStore.getState().disable("plugins");
    expect(usePluginRuntimeStore.getState().isEnabled("plugins")).toBe(false);

    const enableSpy = vi.fn(async () => undefined);
    const originalEnable = usePluginRuntimeStore.getState().enable;
    usePluginRuntimeStore.setState({ enable: enableSpy });
    try {
      useNavStore.setState({ panel: "settings", params: { tab: "app-plugins" } });
      render(<SettingsPanel />);

      const section = screen.getByTestId("app-plugins-section");
      const row = within(section)
        .getAllByTestId("app-plugin-row")
        .find((el) => el.getAttribute("data-plugin-id") === "plugins");
      if (!row) throw new Error("plugins row missing");
      const sw = within(row).getByRole("switch");
      expect(sw.getAttribute("aria-checked")).toBe("false");
      expect((sw as HTMLButtonElement).disabled).toBe(false);

      fireEvent.click(sw);
      expect(enableSpy).toHaveBeenCalledTimes(1);
      expect(enableSpy).toHaveBeenCalledWith("plugins");
    } finally {
      usePluginRuntimeStore.setState({ enable: originalEnable });
    }
  });

  it("settings 面板本身在应用插件区块中显示锁定，不可停用", () => {
    useNavStore.setState({ panel: "settings", params: { tab: "app-plugins" } });
    render(<SettingsPanel />);

    const section = screen.getByTestId("app-plugins-section");
    const row = within(section)
      .getAllByTestId("app-plugin-row")
      .find((el) => el.getAttribute("data-plugin-id") === "settings");
    if (!row) throw new Error("settings row missing");
    expect((within(row).getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
    expect(within(row).getByTestId("app-plugin-locked").textContent).toContain("不可停用");
  });
});
