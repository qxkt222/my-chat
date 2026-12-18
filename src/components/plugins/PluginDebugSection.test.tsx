// @vitest-environment jsdom
//
// PluginDebugSection 行为测试（契约 §6.3）：
//   · 插件行（来源/状态/权限/错误/命令数/工具数）、命令与工具列表、空态；
//   · 重新扫描 / 导入 / 导出 / 删除（确认与取消）；
//   · 最近报告加载（按时间倒序、坏 JSON 跳过、目录缺失空态）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  fs: {
    getAppDir: vi.fn<() => Promise<string>>(),
    listDir: vi.fn<(path: string) => Promise<string[]>>(),
    readFile: vi.fn<(path: string) => Promise<string>>(),
    deleteItem: vi.fn<(path: string) => Promise<void>>(),
    pickFile: vi.fn<(filterName?: string, filterExts?: string[]) => Promise<string>>(),
  },
  askConfirm: vi.fn<(message: string) => Promise<boolean>>(),
  showToast: vi.fn<(type: string, message: string) => void>(),
  resolveReportsDir: vi.fn<() => Promise<string>>(),
  exportUserPlugin:
    vi.fn<(id: string) => Promise<{ ok: true; path: string } | { ok: false; error: string }>>(),
  importUserPluginZip:
    vi.fn<(path: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/ipc/fs", () => mocks.fs);
vi.mock("@/components/ui/ConfirmDialog", () => ({ askConfirm: mocks.askConfirm }));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key,
}));
vi.mock("@/lib/reports", () => ({ resolveReportsDir: mocks.resolveReportsDir }));
vi.mock("@/plugins/plugin-archive", () => ({
  exportUserPlugin: mocks.exportUserPlugin,
  importUserPluginZip: mocks.importUserPluginZip,
}));

import { PluginDebugSection } from "./PluginDebugSection";
import { registerBuiltin, resetRegistry } from "@/plugins/registry";
import type { PluginCommand, PluginManifestV2, PluginTool } from "@/plugins/types";
import { useAppModeStore } from "@/stores/useAppModeStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";

const realRescan = usePluginRuntimeStore.getState().rescanUserPlugins;

function makeManifest(id: string, over: Partial<PluginManifestV2> = {}): PluginManifestV2 {
  return {
    schemaVersion: 2,
    id,
    name: `Name ${id}`,
    version: "1.0.0",
    category: "work",
    scope: { level: "top", top: "work" },
    panel: { group: "工具" },
    ...over,
  };
}

function registerTestPlugin(
  id: string,
  opts: {
    source?: "builtin" | "user";
    over?: Partial<PluginManifestV2>;
    commands?: PluginCommand[];
    tools?: PluginTool[];
  } = {}
): void {
  registerBuiltin(
    {
      manifest: makeManifest(id, opts.over),
      ...(opts.source !== undefined ? { source: opts.source } : {}),
      ...(opts.commands !== undefined ? { commands: opts.commands } : {}),
      ...(opts.tools !== undefined ? { tools: opts.tools } : {}),
    },
    { replace: true }
  );
}

const echoCommand: PluginCommand = {
  id: "hello",
  title: "plugins.some.title",
  run: () => undefined,
};

const plainCommand: PluginCommand = {
  id: "plain",
  title: "Plain Title",
  run: () => undefined,
};

const echoTool: PluginTool = {
  name: "echo",
  description: "Echo text",
  parameters: { type: "object" },
  execute: async () => "",
};

function resetRuntime(state: Record<string, unknown> = {}) {
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    rescanUserPlugins: realRescan,
    ...state,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetRegistry();
  resetRuntime();
  useAppModeStore.setState({ mode: "normal", loaded: false });
  mocks.fs.getAppDir.mockResolvedValue("/app");
  mocks.fs.listDir.mockRejectedValue(new Error("no dir"));
  mocks.fs.readFile.mockRejectedValue(new Error("no file"));
  mocks.fs.deleteItem.mockResolvedValue(undefined);
  mocks.fs.pickFile.mockResolvedValue("");
  mocks.askConfirm.mockResolvedValue(false);
  mocks.resolveReportsDir.mockResolvedValue("/app/reports");
  mocks.exportUserPlugin.mockResolvedValue({ ok: true, path: "/app/exports/x.mychat-plugin" });
  mocks.importUserPluginZip.mockResolvedValue({ ok: true, id: "imported" });
});

afterEach(() => {
  cleanup();
  resetRegistry();
  resetRuntime();
  useAppModeStore.setState({ mode: "normal", loaded: false });
});

describe("PluginDebugSection 展示", () => {
  it("渲染插件行：id/名称/来源/状态/启用/权限/命令数/工具数/错误，仅 user 行有导出删除", () => {
    registerTestPlugin("demo", {
      source: "user",
      over: {
        name: "Demo User",
        permissions: ["notify", "custom-perm"],
      },
      commands: [echoCommand],
      tools: [echoTool],
    });
    registerTestPlugin("base");
    resetRuntime({
      enabled: { demo: false },
      status: { demo: "failed" },
      errors: { demo: "boom happened" },
    });
    render(<PluginDebugSection />);

    const rows = screen.getAllByTestId("debug-plugin-row");
    expect(rows).toHaveLength(2);

    const demoRow = rows.find((r) => r.getAttribute("data-plugin-id") === "demo");
    if (!demoRow) throw new Error("demo row missing");
    expect(within(demoRow).getByText("demo")).toBeTruthy();
    expect(within(demoRow).getByText("Demo User")).toBeTruthy();
    expect(within(demoRow).getByText("plugins.source.user")).toBeTruthy();
    expect(within(demoRow).getByText("plugins.app.status.failed")).toBeTruthy();
    expect(within(demoRow).getByTestId("debug-plugin-enabled").textContent).toBe(
      "plugins.app.status.disabled"
    );
    const perms = within(demoRow).getByTestId("debug-plugin-permissions");
    expect(perms.textContent).toContain("plugins.permission.notify");
    expect(perms.textContent).toContain("custom-perm");
    expect(within(demoRow).getByTestId("debug-plugin-error").textContent).toContain(
      "boom happened"
    );
    const counts = within(demoRow).getByTestId("debug-plugin-counts").textContent ?? "";
    expect(counts).toContain("plugins.debug.commands 1");
    expect(counts).toContain("plugins.debug.tools 1");
    expect(within(demoRow).getByTestId("debug-export-demo")).toBeTruthy();
    expect(within(demoRow).getByTestId("debug-delete-demo")).toBeTruthy();

    const baseRow = rows.find((r) => r.getAttribute("data-plugin-id") === "base");
    if (!baseRow) throw new Error("base row missing");
    expect(within(baseRow).getByText("plugins.source.builtin")).toBeTruthy();
    expect(within(baseRow).queryByTestId("debug-export-base")).toBeNull();
    expect(within(baseRow).queryByTestId("debug-delete-base")).toBeNull();
  });

  it("命令列表（key 走 t，普通文案原样）与工具列表；为空时显示空态", () => {
    registerTestPlugin("demo", {
      source: "user",
      commands: [echoCommand, plainCommand],
      tools: [echoTool],
    });
    render(<PluginDebugSection />);

    const cmds = screen.getByTestId("debug-commands");
    expect(cmds.textContent).toContain("demo.hello — plugins.some.title");
    expect(cmds.textContent).toContain("demo.plain — Plain Title");
    const tools = screen.getByTestId("debug-tools");
    expect(tools.textContent).toContain("demo/echo — Echo text");

    cleanup();
    resetRegistry();
    render(<PluginDebugSection />);
    expect(screen.getByTestId("debug-commands").textContent).toContain("plugins.debug.empty");
    expect(screen.getByTestId("debug-tools").textContent).toContain("plugins.debug.empty");
  });
});

describe("PluginDebugSection 工具栏操作", () => {
  it("重新扫描成功 → toast success rescanDone", async () => {
    const rescan = vi.fn(async () => ({ count: 2, errors: [] as string[] }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-rescan"));
    await waitFor(() => expect(rescan).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "success",
        expect.stringContaining("plugins.rescanDone")
      )
    );
  });

  it("重新扫描带 errors → toast error 且附第一条错误；抛错 → rescanFailed", async () => {
    const rescan = vi.fn(async () => ({ count: 1, errors: ["bad: manifest 非法"] }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-rescan"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith("error", expect.any(String)));
    const message = mocks.showToast.mock.calls[0]?.[1] ?? "";
    expect(message).toContain("plugins.rescanDone");
    expect(message).toContain("bad: manifest 非法");

    mocks.showToast.mockClear();
    const failing = vi.fn(async () => {
      throw new Error("disk exploded");
    });
    usePluginRuntimeStore.setState({ rescanUserPlugins: failing });
    fireEvent.click(screen.getByTestId("debug-rescan"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("plugins.rescanFailed")
      )
    );
  });

  it("导入成功：pickFile → importUserPluginZip → rescan → toast importSuccess", async () => {
    mocks.fs.pickFile.mockResolvedValue("/tmp/demo.mychat-plugin");
    mocks.importUserPluginZip.mockResolvedValue({ ok: true, id: "imported" });
    const rescan = vi.fn(async () => ({ count: 1, errors: [] as string[] }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-import"));
    await waitFor(() =>
      expect(mocks.fs.pickFile).toHaveBeenCalledWith("插件包", ["mychat-plugin", "zip"])
    );
    await waitFor(() =>
      expect(mocks.importUserPluginZip).toHaveBeenCalledWith("/tmp/demo.mychat-plugin")
    );
    await waitFor(() => expect(rescan).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "success",
        expect.stringContaining("plugins.importSuccess")
      )
    );
  });

  it("导入失败 toast error；取消选择不导入", async () => {
    mocks.fs.pickFile.mockResolvedValue("/tmp/bad.mychat-plugin");
    mocks.importUserPluginZip.mockResolvedValue({ ok: false, error: "bad zip" });
    const rescan = vi.fn(async () => ({ count: 0, errors: [] as string[] }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-import"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("plugins.importFailed")
      )
    );
    expect(rescan).not.toHaveBeenCalled();

    mocks.showToast.mockClear();
    mocks.importUserPluginZip.mockClear();
    mocks.fs.pickFile.mockResolvedValue("");
    fireEvent.click(screen.getByTestId("debug-import"));
    await waitFor(() => expect(mocks.fs.pickFile).toHaveBeenCalledTimes(2));
    expect(mocks.importUserPluginZip).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });
  it("normal 模式（已加载）点导入：提前拒绝，不弹文件对话框、不调用导入", async () => {
    useAppModeStore.setState({ mode: "normal", loaded: true });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-import"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("plugins.importFailed");
    expect(message).toContain("plugins.modeHint");
    expect(mocks.fs.pickFile).not.toHaveBeenCalled();
    expect(mocks.importUserPluginZip).not.toHaveBeenCalled();
  });
});

describe("PluginDebugSection user 插件操作", () => {
  it("导出成功/失败 toast", async () => {
    registerTestPlugin("demo", { source: "user" });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-export-demo"));
    await waitFor(() => expect(mocks.exportUserPlugin).toHaveBeenCalledWith("demo"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "success",
        expect.stringContaining("plugins.exportSuccess")
      )
    );

    mocks.showToast.mockClear();
    mocks.exportUserPlugin.mockResolvedValue({ ok: false, error: "仅支持导出用户插件" });
    fireEvent.click(screen.getByTestId("debug-export-demo"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("plugins.exportFailed")
      )
    );
  });

  it("删除：确认 → deleteItem(用户插件目录) → rescan → toast success", async () => {
    registerTestPlugin("demo", { source: "user", over: { name: "Demo User" } });
    mocks.askConfirm.mockResolvedValue(true);
    const rescan = vi.fn(async () => ({ count: 0, errors: [] as string[] }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-delete-demo"));
    await waitFor(() =>
      expect(mocks.askConfirm).toHaveBeenCalledWith(
        expect.stringContaining("plugins.deletePluginConfirm")
      )
    );
    await waitFor(() => expect(mocks.fs.deleteItem).toHaveBeenCalledWith("/app/plugins/demo"));
    await waitFor(() => expect(rescan).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "success",
        expect.stringContaining("plugins.deletedPlugin")
      )
    );
  });

  it("删除取消不调用 deleteItem；删除失败 toast deletePluginFailed", async () => {
    registerTestPlugin("demo", { source: "user" });
    mocks.askConfirm.mockResolvedValue(false);
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-delete-demo"));
    await waitFor(() => expect(mocks.askConfirm).toHaveBeenCalledTimes(1));
    expect(mocks.fs.deleteItem).not.toHaveBeenCalled();

    mocks.askConfirm.mockResolvedValue(true);
    mocks.fs.deleteItem.mockRejectedValue(new Error("正常模式下拒绝删除插件目录"));
    fireEvent.click(screen.getByTestId("debug-delete-demo"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("plugins.deletePluginFailed")
      )
    );
    expect(mocks.showToast.mock.calls[0]?.[1]).toContain("正常模式下拒绝删除插件目录");
    expect(mocks.showToast.mock.calls[0]?.[1]).toContain("plugins.modeHint");
  });

  it("导入失败含「正常模式」→ toast importFailed 附 modeHint", async () => {
    mocks.fs.pickFile.mockResolvedValue("/tmp/bad.mychat-plugin");
    mocks.importUserPluginZip.mockResolvedValue({
      ok: false,
      error: "正常模式下拒绝写入插件目录",
    });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-import"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("plugins.importFailed");
    expect(message).toContain("正常模式下拒绝写入插件目录");
    expect(message).toContain("plugins.modeHint");
  });

  it("导入成功但 rescan 返回 errors → 不静默，toast error 附首条错误", async () => {
    mocks.fs.pickFile.mockResolvedValue("/tmp/demo.mychat-plugin");
    mocks.importUserPluginZip.mockResolvedValue({ ok: true, id: "imported" });
    const rescan = vi.fn(async () => ({
      count: 1,
      errors: ["imported: manifest 非法"],
    }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-import"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("plugins.importSuccess");
    expect(message).toContain("imported: manifest 非法");
  });

  it("导出失败含「正常模式」→ toast exportFailed 附 modeHint", async () => {
    registerTestPlugin("demo", { source: "user" });
    mocks.exportUserPlugin.mockResolvedValue({
      ok: false,
      error: "正常模式下拒绝读取插件目录",
    });
    render(<PluginDebugSection />);

    fireEvent.click(screen.getByTestId("debug-export-demo"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("plugins.exportFailed");
    expect(message).toContain("plugins.modeHint");
  });
});

describe("PluginDebugSection 最近报告", () => {
  it("加载两个分类目录：按 time 倒序展示，坏 JSON 跳过", async () => {
    mocks.fs.listDir.mockImplementation(async (path) => {
      if (path === "/app/reports/plugin-hot-start")
        return ["100-a.json", "300-b.json", "200-c.json"];
      if (path === "/app/reports/plugin-load-error") return ["400-d.json"];
      throw new Error(`no dir: ${path}`);
    });
    mocks.fs.readFile.mockImplementation(async (path) => {
      if (path.endsWith("100-a.json")) {
        return JSON.stringify({
          time: 100,
          pluginId: "a",
          stage: "import",
          message: "msg-100",
        });
      }
      if (path.endsWith("300-b.json")) {
        return JSON.stringify({
          time: 300,
          pluginId: "b",
          stage: "activate",
          message: "msg-300",
        });
      }
      if (path.endsWith("200-c.json")) return "{ broken json";
      if (path.endsWith("400-d.json")) {
        return JSON.stringify({
          time: 400,
          pluginId: "d",
          stage: "startup",
          message: "msg-400",
        });
      }
      throw new Error("no file");
    });
    render(<PluginDebugSection />);

    await waitFor(() => expect(screen.getAllByTestId("debug-report-row")).toHaveLength(3));
    const rows = screen.getAllByTestId("debug-report-row").map((r) => r.textContent ?? "");
    expect(rows[0]).toContain("msg-400");
    expect(rows[1]).toContain("msg-300");
    expect(rows[2]).toContain("msg-100");
    expect(rows.every((r) => !r.includes("broken"))).toBe(true);
  });

  it("报告目录不可用时显示空态", async () => {
    render(<PluginDebugSection />);
    await waitFor(() =>
      expect(screen.getByTestId("debug-reports").textContent).toContain("plugins.debug.empty")
    );
  });

  it("P3-14：store 状态变化（errors/status/pendingRestart）后自动重新加载报告", async () => {
    mocks.fs.listDir.mockResolvedValue([]);
    render(<PluginDebugSection />);
    await waitFor(() => expect(mocks.fs.listDir).toHaveBeenCalledTimes(2));
    const before = mocks.fs.listDir.mock.calls.length;

    act(() => {
      usePluginRuntimeStore.setState({
        status: { demo: "failed" },
        errors: { demo: "hot start failed" },
        pendingRestart: { demo: true },
      });
    });

    await waitFor(() => expect(mocks.fs.listDir.mock.calls.length).toBeGreaterThan(before));
    // 两个分类目录各重拉一次
    expect(mocks.fs.listDir.mock.calls.length).toBe(before + 2);
  });
});
