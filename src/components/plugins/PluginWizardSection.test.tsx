// @vitest-environment jsdom
//
// PluginWizardSection 行为测试（契约 §6.4）：
//   · 初始预览（manifest JSON + loadPanel 入口）、默认 scope/top/开关；
//   · scope 切换显示/隐藏 top/panel；
//   · 表单 → 预览联动；
//   · 校验失败 toast、id 已存在拒绝、创建成功（createDir/writeFile/rescan + toast）、
//     失败 toast（含正常模式提示）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  fs: {
    getAppDir: vi.fn<() => Promise<string>>(),
    listDir: vi.fn<(path: string) => Promise<string[]>>(),
    createDir: vi.fn<(path: string) => Promise<void>>(),
    writeFile: vi.fn<(path: string, content: string) => Promise<void>>(),
    deleteItem: vi.fn<(path: string) => Promise<void>>(),
  },
  showToast: vi.fn<(type: string, message: string) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/ipc/fs", () => mocks.fs);
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key,
}));

import { PluginWizardSection } from "./PluginWizardSection";
import { registerBuiltin, resetRegistry } from "@/plugins/registry";
import type { PluginManifestV2 } from "@/plugins/types";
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

function fillBasics(id: string, name: string): void {
  fireEvent.change(screen.getByTestId("wizard-id"), { target: { value: id } });
  fireEvent.change(screen.getByTestId("wizard-name"), { target: { value: name } });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetRegistry();
  resetRuntime();
  registerBuiltin({
    manifest: makeManifest("chat", { panel: { labelKey: "chat.title", group: "工具" } }),
  });
  registerBuiltin({ manifest: makeManifest("draw", { panel: { group: "工具" } }) });
  mocks.fs.getAppDir.mockResolvedValue("/app");
  mocks.fs.listDir.mockResolvedValue([]);
  mocks.fs.createDir.mockResolvedValue(undefined);
  mocks.fs.writeFile.mockResolvedValue(undefined);
  mocks.fs.deleteItem.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  resetRegistry();
  resetRuntime();
});

describe("PluginWizardSection 预览与表单", () => {
  it("初始预览含 manifest JSON 与 loadPanel；默认 scope=top，panel 字段隐藏", () => {
    render(<PluginWizardSection />);

    const preview = screen.getByTestId("wizard-preview").textContent ?? "";
    expect(preview).toContain('"schemaVersion": 2');
    expect(preview).toContain('"entry": "index.js"');
    expect(preview).toContain('"level": "top"');
    expect(preview).toContain("const rt = window.__MYCHAT_PLUGIN_RUNTIME__;");
    expect(preview).toContain("export async function loadPanel()");
    expect(preview).not.toContain("export const commands");

    expect(screen.getByTestId("wizard-category")).toBeTruthy();
    expect(screen.getByTestId("wizard-scope")).toBeTruthy();
    expect(screen.getByTestId("wizard-top")).toBeTruthy();
    expect(screen.queryByTestId("wizard-panel")).toBeNull();

    // 默认开关：withPanel=true，其余 false
    const withPanel = within(screen.getByTestId("wizard-with-panel")).getByRole(
      "checkbox"
    ) as HTMLInputElement;
    expect(withPanel.checked).toBe(true);
    const withSettings = within(screen.getByTestId("wizard-with-settings-page")).getByRole(
      "checkbox"
    ) as HTMLInputElement;
    expect(withSettings.checked).toBe(false);
    const withCommand = within(screen.getByTestId("wizard-with-command")).getByRole(
      "checkbox"
    ) as HTMLInputElement;
    expect(withCommand.checked).toBe(false);
    const withTool = within(screen.getByTestId("wizard-with-tool")).getByRole(
      "checkbox"
    ) as HTMLInputElement;
    expect(withTool.checked).toBe(false);
  });

  it("scope 切换：global 隐藏 top；panel 显示 top + panel（选项来自已注册面板插件）", () => {
    render(<PluginWizardSection />);

    fireEvent.change(screen.getByTestId("wizard-scope"), { target: { value: "global" } });
    expect(screen.queryByTestId("wizard-top")).toBeNull();
    expect(screen.queryByTestId("wizard-panel")).toBeNull();
    expect(screen.getByTestId("wizard-preview").textContent).toContain('"level": "global"');

    fireEvent.change(screen.getByTestId("wizard-scope"), { target: { value: "panel" } });
    expect(screen.getByTestId("wizard-top")).toBeTruthy();
    const panelSelect = screen.getByTestId("wizard-panel");
    const optionValues = [...panelSelect.querySelectorAll("option")].map((o) => o.value);
    expect(optionValues).toContain("chat");
    expect(optionValues).toContain("draw");
    expect(screen.getByText("chat.title")).toBeTruthy();

    fireEvent.change(panelSelect, { target: { value: "draw" } });
    const preview = screen.getByTestId("wizard-preview").textContent ?? "";
    expect(preview).toContain('"panel": "draw"');
    expect(preview).toContain('"top": "work"');
  });

  it("表单联动预览：id 归一化、name/description、勾选设置页/命令/工具/权限", () => {
    render(<PluginWizardSection />);

    fillBasics("My Plugin!", "Hello Plugin");
    fireEvent.change(screen.getByTestId("wizard-description"), { target: { value: "A demo" } });
    fireEvent.click(within(screen.getByTestId("wizard-with-settings-page")).getByRole("checkbox"));
    fireEvent.click(within(screen.getByTestId("wizard-with-command")).getByRole("checkbox"));
    fireEvent.click(within(screen.getByTestId("wizard-with-tool")).getByRole("checkbox"));
    fireEvent.click(within(screen.getByTestId("wizard-perm-notify")).getByRole("checkbox"));
    fireEvent.click(within(screen.getByTestId("wizard-perm-http")).getByRole("checkbox"));

    expect((screen.getByTestId("wizard-id") as HTMLInputElement).value).toBe("my-plugin-");
    const preview = screen.getByTestId("wizard-preview").textContent ?? "";
    expect(preview).toContain('"id": "my-plugin"');
    expect(preview).toContain('"name": "Hello Plugin"');
    expect(preview).toContain('"description": "A demo"');
    expect(preview).toContain('"settingsPage": {}');
    expect(preview).toContain('"permissions": [');
    expect(preview).toContain('"notify"');
    expect(preview).toContain('"http"');
    expect(preview).toContain("export async function loadSettingsPage()");
    expect(preview).toContain("export const commands = [");
    expect(preview).toContain("export const tools = [");
    expect(preview).not.toContain('"commands":');
  });
});

describe("PluginWizardSection 生成并安装", () => {
  it("校验失败 → toast error 首个错误 key，不写盘", async () => {
    render(<PluginWizardSection />);

    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "plugins.wizard.idInvalid")
    );
    expect(mocks.fs.createDir).not.toHaveBeenCalled();

    mocks.showToast.mockClear();
    fillBasics("ok-id", "");
    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "plugins.wizard.nameRequired")
    );

    mocks.showToast.mockClear();
    fireEvent.change(screen.getByTestId("wizard-name"), { target: { value: "OK" } });
    fireEvent.change(screen.getByTestId("wizard-scope"), { target: { value: "panel" } });
    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "plugins.wizard.panelRequired")
    );
    expect(mocks.fs.createDir).not.toHaveBeenCalled();
  });

  it("id 已存在 → toast exists，不写盘", async () => {
    render(<PluginWizardSection />);
    fillBasics("chat", "Existing");

    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "plugins.wizard.exists")
    );
    expect(mocks.fs.createDir).not.toHaveBeenCalled();
  });

  it("创建成功：createDir + 写 manifest.json/index.js + rescan + toast created", async () => {
    const rescan = vi.fn(async () => ({ count: 1, errors: [] as string[] }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginWizardSection />);
    fillBasics("my-plugin", "My Plugin");

    fireEvent.click(screen.getByTestId("wizard-create"));

    await waitFor(() => expect(mocks.fs.createDir).toHaveBeenCalledWith("/app/plugins/my-plugin"));
    expect(mocks.fs.writeFile).toHaveBeenCalledWith(
      "/app/plugins/my-plugin/manifest.json",
      expect.any(String)
    );
    const manifestCall = mocks.fs.writeFile.mock.calls.find((c) => c[0].endsWith("/manifest.json"));
    const saved = JSON.parse(manifestCall?.[1] ?? "{}") as Record<string, unknown>;
    expect(saved["id"]).toBe("my-plugin");
    expect(saved["name"]).toBe("My Plugin");
    expect(saved["entry"]).toBe("index.js");
    expect(saved["scope"]).toEqual({ level: "top", top: "work" });
    expect(saved["panel"]).toEqual({ group: "工具" });

    const entryCall = mocks.fs.writeFile.mock.calls.find((c) => c[0].endsWith("/index.js"));
    expect(entryCall?.[1]).toContain("export async function loadPanel()");

    await waitFor(() => expect(rescan).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("success");
    expect(message).toContain("plugins.wizard.created");
    expect(message).toContain("My Plugin");
  });

  it("创建失败（正常模式拒写）→ toast createFailed 并附 modeHint", async () => {
    mocks.fs.createDir.mockRejectedValue(new Error("正常模式下拒绝写入插件目录"));
    const rescan = vi.fn(async () => ({ count: 0, errors: [] as string[] }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginWizardSection />);
    fillBasics("my-plugin", "My Plugin");

    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalled());
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("plugins.wizard.createFailed");
    expect(message).toContain("正常模式下拒绝写入插件目录");
    expect(message).toContain("plugins.modeHint");
    expect(rescan).not.toHaveBeenCalled();
  });

  it("name 81 字符 / description 501 字符 → 校验错误 toast，不检查目录也不写盘", async () => {
    render(<PluginWizardSection />);
    fillBasics("ok-id", "a".repeat(81));
    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "plugins.wizard.nameTooLong")
    );
    expect(mocks.fs.listDir).not.toHaveBeenCalled();
    expect(mocks.fs.createDir).not.toHaveBeenCalled();

    mocks.showToast.mockClear();
    fireEvent.change(screen.getByTestId("wizard-name"), { target: { value: "OK" } });
    fireEvent.change(screen.getByTestId("wizard-description"), {
      target: { value: "b".repeat(501) },
    });
    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "plugins.wizard.descTooLong")
    );
    expect(mocks.fs.createDir).not.toHaveBeenCalled();
  });

  it("磁盘上已有同名目录（未注册进 registry）→ toast exists，不写盘", async () => {
    mocks.fs.listDir.mockResolvedValue(["stale-plugin"]);
    render(<PluginWizardSection />);
    fillBasics("stale-plugin", "Stale");

    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "plugins.wizard.exists")
    );
    expect(mocks.fs.listDir).toHaveBeenCalledWith("/app/plugins");
    expect(mocks.fs.createDir).not.toHaveBeenCalled();
    expect(mocks.fs.writeFile).not.toHaveBeenCalled();
  });

  it("listDir 失败视为插件目录不存在，继续创建", async () => {
    mocks.fs.listDir.mockRejectedValue(new Error("no dir"));
    const rescan = vi.fn(async () => ({ count: 1, errors: [] as string[] }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginWizardSection />);
    fillBasics("fresh-plugin", "Fresh");

    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "success",
        expect.stringContaining("plugins.wizard.created")
      )
    );
    expect(mocks.fs.createDir).toHaveBeenCalledWith("/app/plugins/fresh-plugin");
  });

  it("rescan 返回 errors → 清理刚写目录并 toast createFailed，不显示 created", async () => {
    const rescan = vi.fn(async () => ({
      count: 0,
      errors: ["my-plugin: name 不能超过 80 字符"],
    }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginWizardSection />);
    fillBasics("my-plugin", "My Plugin");

    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledTimes(1));

    expect(rescan).toHaveBeenCalledTimes(1);
    expect(mocks.fs.deleteItem).toHaveBeenCalledWith("/app/plugins/my-plugin");
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("plugins.wizard.createFailed");
    expect(message).toContain("name 不能超过 80 字符");
    expect(message).not.toContain("plugins.wizard.created");
  });

  it("rescan 返回含「正常模式」的 errors → createFailed 附 modeHint", async () => {
    const rescan = vi.fn(async () => ({
      count: 0,
      errors: ["my-plugin: 正常模式下拒绝读取插件目录"],
    }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginWizardSection />);
    fillBasics("my-plugin", "My Plugin");

    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledTimes(1));
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("error");
    expect(message).toContain("plugins.wizard.createFailed");
    expect(message).toContain("正常模式下拒绝读取插件目录");
    expect(message).toContain("plugins.modeHint");
    expect(mocks.fs.deleteItem).toHaveBeenCalledWith("/app/plugins/my-plugin");
  });

  it("rescan 只有别的插件错误（无本插件错误）→ 保留目录并 toast created", async () => {
    const rescan = vi.fn(async () => ({
      count: 1,
      errors: ["other: bad"],
    }));
    resetRuntime({ rescanUserPlugins: rescan });
    render(<PluginWizardSection />);
    fillBasics("my-plugin", "My Plugin");

    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledTimes(1));

    expect(mocks.fs.deleteItem).not.toHaveBeenCalled();
    const [type, message] = mocks.showToast.mock.calls[0] ?? [];
    expect(type).toBe("success");
    expect(message).toContain("plugins.wizard.created");
    expect(message).toContain("My Plugin");
    expect(message).not.toContain("createFailed");
  });

  it("磁盘上已有 Foo 目录 → 创建 foo（大小写不敏感）视为已存在，不写盘", async () => {
    mocks.fs.listDir.mockResolvedValue(["Foo"]);
    render(<PluginWizardSection />);
    fillBasics("foo", "Foo");

    fireEvent.click(screen.getByTestId("wizard-create"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "plugins.wizard.exists")
    );
    expect(mocks.fs.createDir).not.toHaveBeenCalled();
    expect(mocks.fs.writeFile).not.toHaveBeenCalled();
  });
});

describe("PluginWizardSection 权限区提示（P2-6）", () => {
  it("权限勾选区下方展示 permissionCaveat 小字提示", () => {
    render(<PluginWizardSection />);
    const hint = screen.getByTestId("wizard-perm-hint");
    expect(hint.textContent).toBe("plugins.permissionCaveat");
  });
});
