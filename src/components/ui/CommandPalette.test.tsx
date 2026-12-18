// @vitest-environment jsdom
//
// 命令面板扩展点（契约 §4.3）：
//   · 启用插件的 command 出现在列表（可搜 title / keywords）；
//   · 回车执行 run(ctx)，ctx.navigate 走 useNavStore、ctx.notify 走 Toast；
//   · 停用 / failed 插件的命令不出现。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const toastMock = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock("@/components/ui/Toast", () => toastMock);

import { CommandPalette } from "./CommandPalette";
import { t } from "@/lib/i18n";
import { useNavStore } from "@/router/useNavStore";
import { useConversationStore } from "@/stores/useConversationStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useViewStore } from "@/stores/useViewStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { registerBuiltin, resetRegistry } from "@/plugins/registry";
import { registerBuiltinPanels } from "@/plugins/builtin";
import type { PluginCommandContext, PluginHostContext } from "@/plugins/types";

let runMock: Mock<(ctx: PluginCommandContext) => void>;
let navigateMock: Mock<(panelId: string, params?: Record<string, string>) => void>;
let closeMock: Mock<() => void>;

function registerCommandPlugin() {
  registerBuiltin({
    manifest: {
      schemaVersion: 2,
      id: "cmd-plugin",
      name: "Cmd Plugin",
      version: "1.0.0",
      category: "work",
      scope: { level: "top", top: "work" },
      commands: [
        {
          id: "go",
          title: "Plugin Go Command",
          keywords: ["zzkeyword"],
          run: runMock,
        },
      ],
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetRegistry();
  registerBuiltinPanels();
  runMock = vi.fn((ctx: PluginCommandContext) => {
    ctx.navigate("models");
    ctx.notify("hello from plugin");
  });
  navigateMock = vi.fn<(panelId: string, params?: Record<string, string>) => void>();
  closeMock = vi.fn<() => void>();
  registerCommandPlugin();

  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  useNavStore.setState({ navigate: navigateMock as never });
  useConversationStore.setState({
    conversations: [],
    openTab: vi.fn(),
    create: vi.fn(),
  } as never);
  useSettingsStore.setState({ models: [], setActiveModel: vi.fn() } as never);
  useViewStore.setState({ setView: vi.fn() } as never);
});

afterEach(() => {
  cleanup();
  resetRegistry();
  registerBuiltinPanels();
});

function renderOpen() {
  render(<CommandPalette open onClose={closeMock} onOpenSettings={vi.fn()} />);
  return screen.getByPlaceholderText(t("palette.placeholder"));
}

describe("CommandPalette 插件命令扩展点", () => {
  it("启用插件的命令出现在列表，回车执行 run(ctx) 且 navigate/notify 接线正确", () => {
    const input = renderOpen();

    fireEvent.change(input, { target: { value: "zzkeyword" } });
    expect(screen.getByText("Plugin Go Command")).toBeTruthy();
    expect(screen.getByText("Cmd Plugin")).toBeTruthy();

    fireEvent.change(input, { target: { value: "Plugin Go" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(runMock).toHaveBeenCalledTimes(1);
    expect(navigateMock).toHaveBeenCalledWith("models");
    expect(toastMock.showToast).toHaveBeenCalledWith("info", "hello from plugin");
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it("停用插件的命令不出现", () => {
    usePluginRuntimeStore.setState({ enabled: { "cmd-plugin": false } });
    const input = renderOpen();

    fireEvent.change(input, { target: { value: "Plugin Go" } });
    expect(screen.queryByText("Plugin Go Command")).toBeNull();
  });

  it("failed / pending-restart 插件的命令不出现", () => {
    usePluginRuntimeStore.setState({ status: { "cmd-plugin": "failed" } as never });
    const input = renderOpen();
    fireEvent.change(input, { target: { value: "Plugin Go" } });
    expect(screen.queryByText("Plugin Go Command")).toBeNull();

    cleanup();
    usePluginRuntimeStore.setState({ status: { "cmd-plugin": "pending-restart" } as never });
    const input2 = renderOpen();
    fireEvent.change(input2, { target: { value: "Plugin Go" } });
    expect(screen.queryByText("Plugin Go Command")).toBeNull();
  });
});

describe("CommandPalette 翻译/绘图动作与面板可用性", () => {
  it("面板可用：翻译/绘图动作直接走 navigate，不写 legacy useViewStore", () => {
    const setView = vi.fn();
    useViewStore.setState({ setView } as never);
    const input = renderOpen();

    fireEvent.change(input, { target: { value: t("palette.openTranslate") } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigateMock).toHaveBeenCalledWith("translate");
    expect(setView).not.toHaveBeenCalled();

    navigateMock.mockClear();
    fireEvent.change(input, { target: { value: t("palette.openDraw") } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigateMock).toHaveBeenCalledWith("draw");
    expect(setView).not.toHaveBeenCalled();
  });

  it("面板停用 / failed：对应动作从列表过滤掉，其它动作不受影响", () => {
    usePluginRuntimeStore.setState({
      enabled: { translate: false },
      status: { draw: "failed" } as never,
    });
    const input = renderOpen();

    fireEvent.change(input, { target: { value: t("palette.openTranslate") } });
    expect(screen.queryByText(t("palette.openTranslate"))).toBeNull();
    fireEvent.change(input, { target: { value: t("palette.openDraw") } });
    expect(screen.queryByText(t("palette.openDraw"))).toBeNull();
    fireEvent.change(input, { target: { value: t("palette.openSettings") } });
    expect(screen.getByText(t("palette.openSettings"))).toBeTruthy();
  });
});

describe("CommandPalette 插件命令权限上下文", () => {
  function registerUserCommand(
    run: (ctx: PluginCommandContext) => void,
    permissions?: string[]
  ): void {
    registerBuiltin({
      source: "user",
      manifest: {
        schemaVersion: 2,
        id: "user-cmd-plugin",
        name: "User Cmd Plugin",
        version: "1.0.0",
        category: "work",
        scope: { level: "top", top: "work" },
        ...(permissions !== undefined ? { permissions } : {}),
        commands: [{ id: "act", title: "User Raw Command", run }],
      },
    });
  }

  it("user 插件命令收到含 storage/http/settings 的 ctx；未声明权限时调用抛错并 toast error", () => {
    const seen: PluginCommandContext[] = [];
    registerUserCommand((ctx) => {
      seen.push(ctx);
      (ctx as PluginHostContext).storage.get("k");
    });
    const input = renderOpen();
    fireEvent.change(input, { target: { value: "User Raw Command" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(seen).toHaveLength(1);
    const ctx = seen[0] as PluginHostContext;
    expect(ctx.storage).toBeDefined();
    expect(ctx.http).toBeDefined();
    expect(ctx.settings).toBeDefined();
    expect(toastMock.showToast).toHaveBeenCalledWith(
      "error",
      "插件「user-cmd-plugin」未声明权限：storage"
    );
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it("user 插件命令声明 notify/navigate 权限后可用（走 useNavStore 与 Toast）", () => {
    const run = vi.fn((ctx: PluginCommandContext) => {
      ctx.notify("allowed");
      ctx.navigate("models");
    });
    registerUserCommand(run, ["notify", "navigate"]);
    const input = renderOpen();
    fireEvent.change(input, { target: { value: "User Raw Command" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(run).toHaveBeenCalledTimes(1);
    expect(toastMock.showToast).toHaveBeenCalledWith("info", "allowed");
    expect(navigateMock).toHaveBeenCalledWith("models");
  });
});
