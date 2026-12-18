// @vitest-environment jsdom
//
// workspaces/TeamWorkspace.test.tsx — 团队工作区的界面契约
//
// 1. 三栏布局（团队列表 / 子体配置 / 消息区）可折叠；
// 2. 行内启用开关直接落库（不打开编辑器）；
// 3. 删除团队必须先确认，取消就不删；
// 4. 历史读取中显示载态，读取失败（空历史）不阻塞对话。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

import type { TeamConfig, WorkerSpec } from "@/types";

const store = vi.hoisted(() => ({
  teams: [] as TeamConfig[],
  activeTeamId: null as string | null,
  messages: [] as unknown[],
  running: false,
  runningTeamId: null as string | null,
  proposals: [] as unknown[],
  error: null as string | null,
  historyLoading: false,
  load: vi.fn(async () => {}),
  loadMessages: vi.fn(async (_id: string) => {}),
  setActive: vi.fn(),
  createTeam: vi.fn(),
  save: vi.fn(async (_team: TeamConfig) => {}),
  remove: vi.fn(async (_id: string) => {}),
  send: vi.fn(),
  cancel: vi.fn(),
  promote: vi.fn(),
  dismissProposal: vi.fn(),
}));

const dialog = vi.hoisted(() => ({ askConfirm: vi.fn(async () => true) }));
const clipboard = vi.hoisted(() => ({ writeText: vi.fn(async (_text: string) => {}) }));

vi.mock("@/stores/useTeamStore", () => ({
  useTeamStore: (sel: (s: typeof store) => unknown) => sel(store),
}));

vi.mock("@/stores/useSettingsStore", () => ({
  useSettingsStore: (sel: (s: { models: unknown[] }) => unknown) => sel({ models: [] }),
}));

vi.mock("@/components/ui/ConfirmDialog", () => ({
  askConfirm: dialog.askConfirm,
}));

vi.mock("@/lib/tauri", () => ({
  mcpListServers: vi.fn(async () => []),
  mcpListTools: vi.fn(async () => []),
  // MessageRenderer 引用了 logDiag（只在点链接失败时调用）
  logDiag: vi.fn(),
}));

// MessageRenderer 会把外链交给系统浏览器；jsdom 里没有 Tauri 那层
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) =>
    vars ? `${key}:${Object.values(vars).join(",")}` : key,
}));

import { TeamWorkspace } from "./TeamWorkspace";

function worker(over: Partial<WorkerSpec> = {}): WorkerSpec {
  return {
    id: "w1",
    name: "研究员",
    description: "查资料",
    system_prompt: "",
    model: "",
    skills: [],
    mcp_tools: [],
    can_talk_to: [],
    budget: { max_tokens: 32000, max_steps: 8, timeout_secs: 300 },
    persistent: false,
    enabled: true,
    ...over,
  };
}

function team(workers: WorkerSpec[] = [worker()]): TeamConfig {
  return {
    id: "t1",
    name: "测试团队",
    manager: { model: "m1", system_prompt: "", temperature: 0.3 },
    workers,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView;
  Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
  store.teams = [team()];
  store.activeTeamId = "t1";
  store.messages = [];
  store.running = false;
  store.runningTeamId = null;
  store.proposals = [];
  store.error = null;
  store.historyLoading = false;
  dialog.askConfirm.mockResolvedValue(true);
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe("TeamWorkspace 三栏布局", () => {
  it("团队列表与子体配置同时可见", () => {
    render(<TeamWorkspace />);

    expect(screen.getByTestId("team-workspace")).toBeTruthy();
    expect(screen.getByText("团队")).toBeTruthy();
    expect(screen.getByText("team.workers")).toBeTruthy();
    // 团队名同时出现在列表行
    expect(screen.getAllByText("测试团队").length).toBeGreaterThan(0);
  });

  it("子体配置栏可以收起再展开", () => {
    render(<TeamWorkspace />);

    fireEvent.click(screen.getByLabelText("收起子体配置"));
    expect(screen.queryByText("team.workers")).toBeNull();

    fireEvent.click(screen.getByLabelText("展开子体配置"));
    expect(screen.getByText("team.workers")).toBeTruthy();
  });

  it("运行中在标题栏显示徽标", () => {
    store.running = true;
    store.runningTeamId = "t1";
    render(<TeamWorkspace />);
    expect(screen.getAllByText("team.workerRunning").length).toBeGreaterThan(0);
  });
});

describe("TeamWorkspace 子体配置", () => {
  it("行内开关切到禁用后直接 save", () => {
    render(<TeamWorkspace />);

    fireEvent.click(screen.getByRole("switch"));

    expect(store.save).toHaveBeenCalledTimes(1);
    const saved = store.save.mock.calls[0]?.[0] as TeamConfig;
    expect(saved.workers[0]?.enabled).toBe(false);
  });

  it("删除团队：确认返回 false 时不删，确认后才删", async () => {
    render(<TeamWorkspace />);

    dialog.askConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByText("team.delete"));
    await waitFor(() => expect(dialog.askConfirm).toHaveBeenCalledTimes(1));
    expect(store.remove).not.toHaveBeenCalled();

    dialog.askConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByText("team.delete"));
    await waitFor(() => expect(store.remove).toHaveBeenCalledWith("t1"));
  });

  it("已禁用的子体标注「已禁用」且开关为关", () => {
    store.teams = [team([worker({ enabled: false })])];
    render(<TeamWorkspace />);

    expect(screen.getByText("team.disabled")).toBeTruthy();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  });
});

describe("TeamWorkspace 消息区", () => {
  // 本地时间构造，避免时区影响 HH:MM 断言
  const createdAt = new Date(2026, 0, 1, 8, 5).getTime();

  it("历史读取中显示载态", () => {
    store.historyLoading = true;
    render(<TeamWorkspace />);
    expect(screen.getByText("正在读取对话历史…")).toBeTruthy();
  });

  it("manager 消息走 markdown 渲染（<p> / <strong>）", () => {
    store.messages = [{ id: "m1", role: "manager", text: "**重点**\n\n正文", createdAt }];
    const { container } = render(<TeamWorkspace />);

    const p = container.querySelector(".markdown-content p");
    expect(p).toBeTruthy();
    expect(screen.getByText("重点").tagName).toBe("STRONG");
    expect(screen.getByText("正文")).toBeTruthy();
  });

  it("用户消息保持纯文本，不解析 markdown", () => {
    store.messages = [{ id: "u1", role: "user", text: "**不解析**", createdAt }];
    const { container } = render(<TeamWorkspace />);

    expect(container.querySelector(".markdown-content")).toBeNull();
    expect(screen.getByText("**不解析**")).toBeTruthy();
  });

  it("每条消息显示 HH:MM 时间戳", () => {
    store.messages = [
      { id: "u1", role: "user", text: "你好", createdAt },
      { id: "m1", role: "manager", text: "好", createdAt },
    ];
    render(<TeamWorkspace />);

    const expected = new Date(createdAt).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(screen.getAllByText(expected)).toHaveLength(2);
  });

  it("manager 消息有整条复制按钮，复制原文并变成已复制", async () => {
    store.messages = [{ id: "m1", role: "manager", text: "原文 **粗体**", createdAt }];
    render(<TeamWorkspace />);

    const btn = screen.getByTitle("chat.copy");
    expect(btn.getAttribute("data-copied")).toBe("false");

    fireEvent.click(btn);

    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith("原文 **粗体**"));
    await waitFor(() => expect(btn.getAttribute("data-copied")).toBe("true"));
  });
});
