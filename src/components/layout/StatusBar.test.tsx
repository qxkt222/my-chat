// @vitest-environment jsdom
//
// 新状态栏（B1）：就绪/运行中两态，左=当前面板，中=运行中任务，右=快捷键提示。
// 文案用 key 断言（i18n mock），避免中英文案变化影响测试。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string) => key,
  t: (key: string) => key,
}));

import { StatusBar } from "./StatusBar";
import { useNavStore } from "@/router/useNavStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { useChatStore } from "@/stores/useChatStore";
import { useSimulationStore } from "@/stores/useSimulationStore";
import { useTavernStore } from "@/stores/useTavernStore";
import { useTeamStore } from "@/stores/useTeamStore";

function footerText(): string {
  const footer = document.querySelector("footer");
  if (!footer) throw new Error("StatusBar 应渲染 footer");
  return footer.textContent || "";
}

beforeEach(() => {
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  useNavStore.setState({ panel: "chat", params: {} });
  useChatStore.setState({ isStreaming: false });
  useTavernStore.setState({ isStreaming: false });
  useSimulationStore.setState({ isStreaming: false });
  useTeamStore.setState({ running: false });
});

afterEach(cleanup);

describe("StatusBar 两态", () => {
  it("就绪：状态点 + 当前面板 + 快捷键提示，无运行中任务", () => {
    render(<StatusBar />);
    expect(footerText()).toContain("status.ready");
    expect(footerText()).toContain("header.chat");
    expect(footerText()).toContain("status.paletteHint");
    expect(footerText()).not.toContain("activity.streaming");
    expect(footerText()).not.toContain("activity.teamRun");
  });

  it("运行中：流式生成显示「生成中」与任务条目", () => {
    useChatStore.setState({ isStreaming: true });
    render(<StatusBar />);
    expect(footerText()).toContain("status.generating");
    expect(footerText()).toContain("activity.streaming");
  });

  it("运行中：团队 run 显示对应条目", () => {
    useTeamStore.setState({ running: true });
    render(<StatusBar />);
    expect(footerText()).toContain("status.generating");
    expect(footerText()).toContain("activity.teamRun");
  });

  it("切换面板后显示新面板名称", () => {
    useNavStore.setState({ panel: "models", params: {} });
    render(<StatusBar />);
    expect(footerText()).toContain("nav.models");
  });
});
