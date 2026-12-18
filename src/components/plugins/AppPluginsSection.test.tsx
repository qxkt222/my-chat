// @vitest-environment jsdom
//
// Plugins 面板「应用插件」区块行为测试：
//   · 渲染 19 个内置面板插件；
//   · 关 → disable(id)；开 → enable(id)；
//   · pending-restart 显示错误摘要 + 「重启启用」按钮，点击调 restartApp 并防重复点击；
//   · failed 显示错误摘要。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const appMock = vi.hoisted(() => ({
  restartApp: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));
const mocks = vi.hoisted(() => ({
  pickFile: vi.fn<(filterName?: string, filterExts?: string[]) => Promise<string>>(),
  getAppDir: vi.fn<() => Promise<string>>(),
  deleteItem: vi.fn<(path: string) => Promise<void>>(),
  showToast: vi.fn<(type: string, message: string) => void>(),
  askConfirm: vi.fn<(message: string) => Promise<boolean>>(),
  exportUserPlugin:
    vi.fn<(id: string) => Promise<{ ok: true; path: string } | { ok: false; error: string }>>(),
  importUserPluginZip:
    vi.fn<(path: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>>(),
}));
vi.mock("@/lib/ipc/app", () => appMock);
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/ipc/fs", () => ({
  pickFile: mocks.pickFile,
  getAppDir: mocks.getAppDir,
  deleteItem: mocks.deleteItem,
}));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/components/ui/ConfirmDialog", () => ({ askConfirm: mocks.askConfirm }));
vi.mock("@/plugins/plugin-archive", () => ({
  exportUserPlugin: mocks.exportUserPlugin,
  importUserPluginZip: mocks.importUserPluginZip,
}));

import { AppPluginsSection } from "./AppPluginsSection";
import { BUILTIN_PLUGINS, registerBuiltinPanels } from "@/plugins/builtin";
import { registerBuiltin, resetRegistry } from "@/plugins/registry";
import type { PluginManifestV2 } from "@/plugins/types";
import { useAppModeStore } from "@/stores/useAppModeStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";

const realEnable = usePluginRuntimeStore.getState().enable;
const realDisable = usePluginRuntimeStore.getState().disable;
const realRescan = usePluginRuntimeStore.getState().rescanUserPlugins;

function resetRuntime(over: Partial<ReturnType<typeof usePluginRuntimeStore.getState>> = {}) {
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
    enable: realEnable,
    disable: realDisable,
    rescanUserPlugins: realRescan,
    ...over,
  });
}

function registerUserTestPlugin(id = "user-demo", over: Partial<PluginManifestV2> = {}): void {
  registerBuiltin(
    {
      source: "user",
      manifest: {
        schemaVersion: 2,
        id,
        name: "用户示例",
        version: "1.0.0",
        category: "work",
        scope: { level: "top", top: "work" },
        panel: { group: "工具" },
        permissions: ["notify", "http"],
        ...over,
      },
    },
    { replace: true }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetRegistry();
  registerBuiltinPanels();
  resetRuntime();
  useAppModeStore.setState({ mode: "normal", loaded: false });
  mocks.pickFile.mockResolvedValue("");
  mocks.getAppDir.mockResolvedValue("/app");
  mocks.deleteItem.mockResolvedValue(undefined);
  mocks.askConfirm.mockResolvedValue(false);
  mocks.exportUserPlugin.mockResolvedValue({
    ok: true,
    path: "/app/exports/user-demo-1.0.0.mychat-plugin",
  });
  mocks.importUserPluginZip.mockResolvedValue({ ok: true, id: "imported" });
});

afterEach(() => {
  cleanup();
  resetRuntime();
  useAppModeStore.setState({ mode: "normal", loaded: false });
});

describe("AppPluginsSection", () => {
  it("渲染 19 个内置面板插件（名称 / 图标 / 开关）", () => {
    render(<AppPluginsSection />);

    const rows = screen.getAllByTestId("app-plugin-row");
    expect(rows).toHaveLength(19);
    expect(rows).toHaveLength(BUILTIN_PLUGINS.length);
    expect(screen.getByText("工作台")).toBeTruthy();
    for (const id of BUILTIN_PLUGINS.map((p) => p.manifest.id)) {
      const row = screen
        .getAllByTestId("app-plugin-row")
        .find((el) => el.getAttribute("data-plugin-id") === id);
      expect(row, `row ${id}`).toBeTruthy();
      expect(within(row as HTMLElement).getByRole("switch")).toBeTruthy();
    }
  });

  it("关闭开关 → 调用 disable(id)", () => {
    const disable = vi.fn();
    resetRuntime({ disable });
    render(<AppPluginsSection />);

    const row = screen
      .getAllByTestId("app-plugin-row")
      .find((el) => el.getAttribute("data-plugin-id") === "chat");
    if (!row) throw new Error("chat row missing");
    fireEvent.click(within(row).getByRole("switch"));

    expect(disable).toHaveBeenCalledTimes(1);
    expect(disable).toHaveBeenCalledWith("chat");
  });

  it("开启开关 → 调用 enable(id)", () => {
    const enable = vi.fn(async () => undefined);
    resetRuntime({ enabled: { chat: false }, enable });
    render(<AppPluginsSection />);

    const row = screen
      .getAllByTestId("app-plugin-row")
      .find((el) => el.getAttribute("data-plugin-id") === "chat");
    if (!row) throw new Error("chat row missing");
    const sw = within(row).getByRole("switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);

    expect(enable).toHaveBeenCalledTimes(1);
    expect(enable).toHaveBeenCalledWith("chat");
  });

  it("pending-restart：显示错误摘要 + 重启按钮，点击调 restartApp 且按钮禁用", async () => {
    resetRuntime({
      status: { chat: "pending-restart" } as never,
      pendingRestart: { chat: true },
      errors: { chat: "chunk load failed" },
    });
    render(<AppPluginsSection />);

    const row = screen
      .getAllByTestId("app-plugin-row")
      .find((el) => el.getAttribute("data-plugin-id") === "chat");
    if (!row) throw new Error("chat row missing");
    expect(within(row).getByTestId("app-plugin-error").textContent).toContain("chunk load failed");

    const button = within(row).getByRole("button", { name: /重启启用/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);

    expect(appMock.restartApp).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button.disabled).toBe(true));
    // 禁用后再点不会重复触发
    fireEvent.click(button);
    expect(appMock.restartApp).toHaveBeenCalledTimes(1);
  });

  it("failed：显示错误摘要，且无误导性的启用成功状态", () => {
    resetRuntime({
      status: { draw: "failed" } as never,
      pendingRestart: { draw: true },
      errors: { draw: "cold load boom" },
    });
    render(<AppPluginsSection />);

    const row = screen
      .getAllByTestId("app-plugin-row")
      .find((el) => el.getAttribute("data-plugin-id") === "draw");
    if (!row) throw new Error("draw row missing");
    expect(within(row).getByTestId("app-plugin-error").textContent).toContain("cold load boom");
    expect(within(row).getByText("加载失败")).toBeTruthy();
  });

  it("settings 面板 disableable=false：开关禁用并显示锁定说明，点击无效果", () => {
    const disable = vi.fn();
    const enable = vi.fn(async () => undefined);
    resetRuntime({ disable, enable });
    render(<AppPluginsSection />);

    const row = screen
      .getAllByTestId("app-plugin-row")
      .find((el) => el.getAttribute("data-plugin-id") === "settings");
    if (!row) throw new Error("settings row missing");
    const sw = within(row).getByRole("switch") as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    expect(within(row).getByTestId("app-plugin-locked").textContent).toContain("不可停用");
    fireEvent.click(sw);
    expect(disable).not.toHaveBeenCalled();
    expect(enable).not.toHaveBeenCalled();

    // 其它可停用面板不显示锁定说明
    const chatRow = screen
      .getAllByTestId("app-plugin-row")
      .find((el) => el.getAttribute("data-plugin-id") === "chat");
    if (!chatRow) throw new Error("chat row missing");
    expect(within(chatRow).queryByTestId("app-plugin-locked")).toBeNull();
    expect((within(chatRow).getByRole("switch") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("AppPluginsSection 用户插件与导入导出", () => {
  it("user 行显示「用户」与权限徽标、导出/删除按钮；内置行保留「内置」且无导出删除", () => {
    registerUserTestPlugin();
    render(<AppPluginsSection />);

    const rows = screen.getAllByTestId("app-plugin-row");
    expect(rows).toHaveLength(20);

    const userRow = rows.find((el) => el.getAttribute("data-plugin-id") === "user-demo");
    if (!userRow) throw new Error("user row missing");
    expect(within(userRow).getByText("用户")).toBeTruthy();
    expect(within(userRow).getByText("通知")).toBeTruthy();
    expect(within(userRow).getByText("HTTP 请求")).toBeTruthy();
    expect(within(userRow).getByTestId("app-plugin-export-user-demo")).toBeTruthy();
    expect(within(userRow).getByTestId("app-plugin-delete-user-demo")).toBeTruthy();
    expect(within(userRow).getByText("导出")).toBeTruthy();
    expect(within(userRow).getByText("删除")).toBeTruthy();

    const chatRow = rows.find((el) => el.getAttribute("data-plugin-id") === "chat");
    if (!chatRow) throw new Error("chat row missing");
    expect(within(chatRow).getByText("内置")).toBeTruthy();
    expect(within(chatRow).queryByTestId("app-plugin-export-chat")).toBeNull();
    expect(within(chatRow).queryByTestId("app-plugin-delete-chat")).toBeNull();
  });

  it("user 插件导出：成功/失败 toast", async () => {
    registerUserTestPlugin();
    render(<AppPluginsSection />);

    fireEvent.click(screen.getByTestId("app-plugin-export-user-demo"));
    await waitFor(() => expect(mocks.exportUserPlugin).toHaveBeenCalledWith("user-demo"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    expect(mocks.showToast.mock.calls[0]?.[0]).toBe("success");
    expect(mocks.showToast.mock.calls[0]?.[1]).toContain(
      "/app/exports/user-demo-1.0.0.mychat-plugin"
    );

    mocks.showToast.mockClear();
    mocks.exportUserPlugin.mockResolvedValue({ ok: false, error: "boom" });
    fireEvent.click(screen.getByTestId("app-plugin-export-user-demo"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    expect(mocks.showToast.mock.calls[0]?.[0]).toBe("error");
    expect(mocks.showToast.mock.calls[0]?.[1]).toContain("boom");
  });

  it("删除 user 插件：确认 → deleteItem → rescanUserPlugins → toast；取消不删除", async () => {
    registerUserTestPlugin();
    const rescan = vi.fn(async () => ({ count: 0, errors: [] as string[] }));
    resetRuntime({ rescanUserPlugins: rescan });
    mocks.askConfirm.mockResolvedValue(false);
    render(<AppPluginsSection />);

    fireEvent.click(screen.getByTestId("app-plugin-delete-user-demo"));
    await waitFor(() => expect(mocks.askConfirm).toHaveBeenCalledTimes(1));
    expect(mocks.askConfirm.mock.calls[0]?.[0]).toContain("用户示例");
    expect(mocks.deleteItem).not.toHaveBeenCalled();

    mocks.askConfirm.mockResolvedValue(true);
    fireEvent.click(screen.getByTestId("app-plugin-delete-user-demo"));
    await waitFor(() => expect(mocks.deleteItem).toHaveBeenCalledWith("/app/plugins/user-demo"));
    await waitFor(() => expect(rescan).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    expect(mocks.showToast.mock.calls[0]?.[0]).toBe("success");
    expect(mocks.showToast.mock.calls[0]?.[1]).toContain("已删除插件「用户示例」");
  });

  it("导入 .mychat-plugin：成功 rescan + toast；失败 toast 且不 rescan", async () => {
    const rescan = vi.fn(async () => ({ count: 1, errors: [] as string[] }));
    resetRuntime({ rescanUserPlugins: rescan });
    mocks.pickFile.mockResolvedValue("/tmp/demo.mychat-plugin");
    render(<AppPluginsSection />);

    fireEvent.click(screen.getByTestId("app-plugins-import"));
    await waitFor(() =>
      expect(mocks.pickFile).toHaveBeenCalledWith("插件包", ["mychat-plugin", "zip"])
    );
    await waitFor(() =>
      expect(mocks.importUserPluginZip).toHaveBeenCalledWith("/tmp/demo.mychat-plugin")
    );
    await waitFor(() => expect(rescan).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    expect(mocks.showToast.mock.calls[0]?.[0]).toBe("success");
    expect(mocks.showToast.mock.calls[0]?.[1]).toContain("imported");

    mocks.showToast.mockClear();
    rescan.mockClear();
    mocks.importUserPluginZip.mockResolvedValue({ ok: false, error: "bad zip" });
    fireEvent.click(screen.getByTestId("app-plugins-import"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    expect(mocks.showToast.mock.calls[0]?.[0]).toBe("error");
    expect(mocks.showToast.mock.calls[0]?.[1]).toContain("bad zip");
    expect(rescan).not.toHaveBeenCalled();
  });

  it("导入失败含「正常模式」→ toast importFailed 附 modeHint", async () => {
    mocks.pickFile.mockResolvedValue("/tmp/demo.mychat-plugin");
    mocks.importUserPluginZip.mockResolvedValue({
      ok: false,
      error: "正常模式下拒绝写入插件目录",
    });
    render(<AppPluginsSection />);

    fireEvent.click(screen.getByTestId("app-plugins-import"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("导入失败");
    expect(message).toContain("正常模式下拒绝写入插件目录");
    expect(message).toContain("写入插件目录需要先切换到插件模式");
  });

  it("导入成功但 rescan 返回 errors → 不静默，toast error 附首条错误", async () => {
    const rescan = vi.fn(async () => ({
      count: 1,
      errors: ["imported: manifest 非法"],
    }));
    resetRuntime({ rescanUserPlugins: rescan });
    mocks.pickFile.mockResolvedValue("/tmp/demo.mychat-plugin");
    render(<AppPluginsSection />);

    fireEvent.click(screen.getByTestId("app-plugins-import"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("已导入插件「imported」");
    expect(message).toContain("imported: manifest 非法");
  });

  it("删除失败含「正常模式」→ toast deletePluginFailed 附 modeHint", async () => {
    registerUserTestPlugin();
    mocks.askConfirm.mockResolvedValue(true);
    mocks.deleteItem.mockRejectedValue(new Error("正常模式下拒绝删除插件目录"));
    render(<AppPluginsSection />);

    fireEvent.click(screen.getByTestId("app-plugin-delete-user-demo"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("删除失败");
    expect(message).toContain("正常模式下拒绝删除插件目录");
    expect(message).toContain("写入插件目录需要先切换到插件模式");
  });

  it("导出失败含「正常模式」→ toast exportFailed 附 modeHint", async () => {
    registerUserTestPlugin();
    mocks.exportUserPlugin.mockResolvedValue({
      ok: false,
      error: "正常模式下拒绝读取插件目录",
    });
    render(<AppPluginsSection />);

    fireEvent.click(screen.getByTestId("app-plugin-export-user-demo"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("导出失败");
    expect(message).toContain("写入插件目录需要先切换到插件模式");
  });

  it("normal 模式（已加载）点导入：提前拒绝，不弹文件对话框、不调用导入", async () => {
    useAppModeStore.setState({ mode: "normal", loaded: true });
    render(<AppPluginsSection />);

    fireEvent.click(screen.getByTestId("app-plugins-import"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("导入失败");
    // t("plugins.modeHint") 的中文文案
    expect(message).toContain("写入插件目录需要先切换到插件模式");
    expect(mocks.pickFile).not.toHaveBeenCalled();
    expect(mocks.importUserPluginZip).not.toHaveBeenCalled();
  });

  it("插件模式（已加载）点导入：仍走 pickFile → importUserPluginZip", async () => {
    useAppModeStore.setState({ mode: "plugin", loaded: true });
    mocks.pickFile.mockResolvedValue("/tmp/demo.mychat-plugin");
    render(<AppPluginsSection />);

    fireEvent.click(screen.getByTestId("app-plugins-import"));
    await waitFor(() =>
      expect(mocks.pickFile).toHaveBeenCalledWith("插件包", ["mychat-plugin", "zip"])
    );
    await waitFor(() =>
      expect(mocks.importUserPluginZip).toHaveBeenCalledWith("/tmp/demo.mychat-plugin")
    );
  });

  it("注册表变化（useRegistryVersion）触发列表重渲染", () => {
    render(<AppPluginsSection />);
    expect(screen.getAllByTestId("app-plugin-row")).toHaveLength(19);

    act(() => {
      registerUserTestPlugin();
    });
    expect(screen.getAllByTestId("app-plugin-row")).toHaveLength(20);
  });
});
