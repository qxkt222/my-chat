// @vitest-environment jsdom
//
// panels/DashboardPanel.test.tsx — 工作台四块的行为：
//   · 继续上次 / 最近团队 / 运行中任务 / 快捷新建 都能渲染；
//   · 空数据时给出可执行的引导，而不是空白；
//   · 点会话行进 chat?conv=…，点团队行进 team?team=…；
//   · 最近会话 / 团队分别截到 5 条 / 3 条。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

import { DashboardPanel, formatActivityTime } from "./DashboardPanel";
import { useAppConfigStore } from "@/stores/useAppConfigStore";
import { useChatStore } from "@/stores/useChatStore";
import { useConversationStore } from "@/stores/useConversationStore";
import { useSdStore } from "@/stores/useSdStore";
import { useSimulationStore } from "@/stores/useSimulationStore";
import { useTavernStore } from "@/stores/useTavernStore";
import { useTeamStore } from "@/stores/useTeamStore";
import { useNavStore } from "@/router/useNavStore";
import type { Conversation, TeamConfig, WorkerSpec } from "@/types";

function conv(id: string, title: string, updatedAt: string, model = "gpt-4o"): Conversation {
  return {
    id,
    title,
    created_at: updatedAt,
    updated_at: updatedAt,
    model_name: model,
    messages: [],
  };
}

function worker(id: string): WorkerSpec {
  return {
    id,
    name: id,
    description: "",
    system_prompt: "",
    model: "",
    skills: [],
    mcp_tools: [],
    can_talk_to: [],
    budget: { max_tokens: 1000, max_steps: 5, timeout_secs: 60 },
    persistent: false,
    enabled: true,
  };
}

function team(id: string, name: string, workerCount: number, updatedAt: string): TeamConfig {
  return {
    id,
    name,
    manager: { model: "", system_prompt: "", temperature: 0.3 },
    workers: Array.from({ length: workerCount }, (_, i) => worker(`${id}-w${i}`)),
    created_at: updatedAt,
    updated_at: updatedAt,
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "#/dashboard");
  useNavStore.setState({ panel: "dashboard", params: {} });
  useAppConfigStore.setState({ locale: "zh" });

  useConversationStore.setState({ allConversations: [], conversations: [], archived: [] });
  useTeamStore.setState({
    teams: [],
    loaded: true,
    running: false,
    runningTeamId: null,
  });
  useChatStore.setState({ isStreaming: false });
  useTavernStore.setState({ isStreaming: false });
  useSimulationStore.setState({ isStreaming: false });
  useSdStore.setState({ starting: false, status: { running: false } });
});

afterEach(cleanup);

describe("工作台四个区块", () => {
  it("渲染继续上次 / 最近团队 / 运行中任务 / 快捷新建", () => {
    useConversationStore.setState({
      allConversations: [conv("c1", "周报整理", "2026-12-13T09:00:00.000Z")],
    });
    useTeamStore.setState({
      teams: [team("t1", "写作团队", 2, "2026-12-13T08:00:00.000Z")],
    });

    render(<DashboardPanel />);

    expect(screen.getByText("工作台")).toBeTruthy();
    expect(screen.getByText("继续上次")).toBeTruthy();
    expect(screen.getByText("最近团队")).toBeTruthy();
    expect(screen.getByText("运行中任务")).toBeTruthy();
    expect(screen.getByText("快捷新建")).toBeTruthy();

    expect(screen.getByText("周报整理")).toBeTruthy();
    expect(screen.getByText(/gpt-4o/)).toBeTruthy();
    expect(screen.getByText("写作团队")).toBeTruthy();
    expect(screen.getByText("2 个子体")).toBeTruthy();
  });

  it("空数据时给出引导空态与可执行的动作", () => {
    render(<DashboardPanel />);

    expect(screen.getByText("还没有对话")).toBeTruthy();
    expect(screen.getByText("还没有团队")).toBeTruthy();
    expect(screen.getByText("没有运行中的任务")).toBeTruthy();

    // 对话空态里一个「新建对话」，快捷新建里还有一个。
    expect(screen.getAllByRole("button", { name: "新建对话" }).length).toBe(2);
    expect(screen.getAllByRole("button", { name: "新建团队" }).length).toBe(2);
    expect(screen.getByRole("button", { name: "打开设置" })).toBeTruthy();
  });

  it("运行中任务汇总流式生成、团队运行与绘图启动", () => {
    useTeamStore.setState({
      teams: [team("t1", "写作团队", 1, "2026-12-13T08:00:00.000Z")],
      running: true,
      runningTeamId: "t1",
    });
    useChatStore.setState({ isStreaming: true });
    useSdStore.setState({ starting: true });

    render(<DashboardPanel />);

    expect(screen.getByText("正在生成")).toBeTruthy();
    expect(screen.getByText("团队运行中 · 写作团队")).toBeTruthy();
    expect(screen.getByText("绘图工作区 · 启动中…")).toBeTruthy();
    expect(screen.queryByText("没有运行中的任务")).toBeNull();
  });

  it("最近会话最多 5 条、最近团队最多 3 条", () => {
    useConversationStore.setState({
      allConversations: Array.from({ length: 7 }, (_, i) =>
        conv(`c${i}`, `会话 ${i}`, `2026-12-${String(20 - i).padStart(2, "0")}T09:00:00.000Z`)
      ),
    });
    useTeamStore.setState({
      teams: Array.from({ length: 4 }, (_, i) =>
        team(`t${i}`, `团队 ${i}`, 1, `2026-12-${String(20 - i).padStart(2, "0")}T08:00:00.000Z`)
      ),
    });

    render(<DashboardPanel />);

    expect(screen.getByText("会话 0")).toBeTruthy();
    expect(screen.getByText("会话 4")).toBeTruthy();
    expect(screen.queryByText("会话 5")).toBeNull();
    expect(screen.getByText("团队 2")).toBeTruthy();
    expect(screen.queryByText("团队 3")).toBeNull();
  });
});

describe("工作台跳转", () => {
  it("点会话行切到 chat 并带上 conv 参数", () => {
    useConversationStore.setState({
      allConversations: [conv("c1", "周报整理", "2026-12-13T09:00:00.000Z")],
    });

    render(<DashboardPanel />);
    fireEvent.click(screen.getByText("周报整理"));

    expect(useNavStore.getState().panel).toBe("chat");
    expect(useNavStore.getState().params).toEqual({ conv: "c1" });
  });

  it("点团队行切到 team 并带上 team 参数", () => {
    useTeamStore.setState({
      teams: [team("t1", "写作团队", 2, "2026-12-13T08:00:00.000Z")],
    });

    render(<DashboardPanel />);
    fireEvent.click(screen.getByText("写作团队"));

    expect(useNavStore.getState().panel).toBe("team");
    expect(useNavStore.getState().params).toEqual({ team: "t1" });
  });

  it("点打开设置切到 settings 面板", () => {
    render(<DashboardPanel />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    expect(useNavStore.getState().panel).toBe("settings");
    expect(useNavStore.getState().params).toEqual({});
  });
});

describe("时间格式化", () => {
  it("今天显示 HH:MM，更早显示 MM-DD HH:MM", () => {
    const now = new Date(2026, 11, 13, 18, 0, 0);
    expect(formatActivityTime(new Date(2026, 11, 13, 9, 5, 0).toISOString(), now)).toBe("09:05");
    expect(formatActivityTime(new Date(2026, 11, 11, 9, 5, 0).toISOString(), now)).toBe(
      "12-11 09:05"
    );
  });
});
