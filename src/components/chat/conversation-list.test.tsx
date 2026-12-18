// @vitest-environment jsdom
//
// components/chat/conversation-list.test.tsx — 聊天面板会话列表回归闸门。
//
// 覆盖任务书要求的三块：
//   1. 三段式分组：置顶 / 项目 / 普通（置顶优先，不重复出现）；
//   2. 搜索：标题与消息正文都命中，正文命中给出片段；
//   3. 行操作：置顶、行内重命名、归档、删除（确认）。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";

vi.mock("@/lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tauri")>();
  const mocked: Record<string, unknown> = { ...actual };
  for (const key of Object.keys(actual)) {
    if (typeof (actual as Record<string, unknown>)[key] === "function") mocked[key] = vi.fn();
  }
  return mocked;
});

const confirmMock = vi.hoisted(() => ({
  askConfirm: vi.fn(),
  askPrompt: vi.fn(),
}));

vi.mock("@/components/ui/ConfirmDialog", () => ({
  askConfirm: confirmMock.askConfirm,
  askPrompt: confirmMock.askPrompt,
}));

import { ConversationList, filterConversations, groupConversations } from "./ConversationList";
import { useConversationStore } from "@/stores/useConversationStore";
import type { Conversation, Message } from "@/types";

function msg(id: string, content: string): Message {
  return { id, role: "user", content, timestamp: "2026-01-01T00:00:00.000Z" };
}

function conv(id: string, title: string, messages: Message[] = []): Conversation {
  return {
    id,
    title,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    model_name: "",
    messages,
    work_mode: "work",
  };
}

const CONVS = [
  conv("c1", "周报讨论", [msg("m1", "本季度目标拆解")]),
  conv("c2", "代码审查", [msg("m2", "这个函数需要拆分")]),
  conv("c3", "设计稿", [msg("m3", "蓝白配色定稿")]),
];

function seed(convs: Conversation[] = CONVS) {
  useConversationStore.setState({
    allConversations: convs,
    conversations: convs,
    activeId: convs[0]?.id ?? null,
    favorites: [],
    archived: [],
    loaded: true,
  } as never);
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  confirmMock.askConfirm.mockResolvedValue(true);
  confirmMock.askPrompt.mockResolvedValue(null);
  seed();
});

afterEach(cleanup);

describe("groupConversations / filterConversations（纯函数）", () => {
  it("置顶优先，其次项目分组，最后普通；同一会话不重复出现", () => {
    const sections = groupConversations(CONVS, ["c2"], { c2: "项目A", c3: "项目A" });
    expect(sections.map((s) => s.title)).toEqual(["置顶", "项目A", "普通"]);
    expect(sections[0]?.items.map((c) => c.id)).toEqual(["c2"]);
    expect(sections[1]?.items.map((c) => c.id)).toEqual(["c3"]);
    expect(sections[2]?.items.map((c) => c.id)).toEqual(["c1"]);
  });

  it("搜索匹配标题或正文", () => {
    expect(filterConversations(CONVS, "代码审查").map((c) => c.id)).toEqual(["c2"]);
    expect(filterConversations(CONVS, "蓝白").map((c) => c.id)).toEqual(["c3"]);
    expect(filterConversations(CONVS, "不存在的词")).toEqual([]);
  });
});

describe("ConversationList（渲染与交互）", () => {
  it("按三段式渲染分组标题", () => {
    localStorage.setItem("chat_projects", JSON.stringify({ c3: "项目A" }));
    useConversationStore.setState({ favorites: ["c1"] } as never);
    render(<ConversationList />);

    expect(screen.getByText("置顶")).toBeTruthy();
    expect(screen.getByText("项目A")).toBeTruthy();
    expect(screen.getByText("普通")).toBeTruthy();
    expect(screen.getByText("周报讨论")).toBeTruthy();
  });

  it("搜索框命中正文时显示片段，不匹配时给空态", () => {
    render(<ConversationList />);
    const input = screen.getByPlaceholderText("搜索对话或正文");

    fireEvent.change(input, { target: { value: "蓝白" } });
    expect(screen.getByText("设计稿")).toBeTruthy();
    expect(screen.queryByText("周报讨论")).toBeNull();

    fireEvent.change(input, { target: { value: "zzz" } });
    expect(screen.getByText("没有匹配的对话")).toBeTruthy();
  });

  it("行菜单可以置顶 / 归档", async () => {
    render(<ConversationList />);

    const moreButtons = screen.getAllByLabelText("会话操作");
    fireEvent.click(moreButtons[0] as HTMLElement);
    fireEvent.click(screen.getByText("置顶"));
    expect(useConversationStore.getState().favorites).toContain("c1");

    const afterPin = screen.getAllByLabelText("会话操作");
    fireEvent.click(afterPin[1] as HTMLElement);
    fireEvent.click(screen.getByText("归档"));
    expect(useConversationStore.getState().archived).toContain("c2");
    await waitFor(() => expect(screen.queryByText("代码审查")).toBeNull());
  });

  it("行内重命名：Enter 前 blur 提交，标题落库", async () => {
    render(<ConversationList />);

    fireEvent.click(screen.getAllByLabelText("会话操作")[0] as HTMLElement);
    fireEvent.click(screen.getByText("重命名"));

    const input = screen.getByLabelText("会话标题");
    fireEvent.change(input, { target: { value: "新的标题" } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(useConversationStore.getState().conversations[0]?.title).toBe("新的标题")
    );
  });

  it("删除需要确认；确认后从列表移除", async () => {
    render(<ConversationList />);

    fireEvent.click(screen.getAllByLabelText("会话操作")[0] as HTMLElement);
    fireEvent.click(screen.getByText("删除"));

    await waitFor(() => expect(confirmMock.askConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(useConversationStore.getState().conversations.map((c) => c.id)).not.toContain("c1")
    );
  });

  it("取消删除时保留会话", async () => {
    confirmMock.askConfirm.mockResolvedValue(false);
    render(<ConversationList />);

    fireEvent.click(screen.getAllByLabelText("会话操作")[0] as HTMLElement);
    fireEvent.click(screen.getByText("删除"));

    await waitFor(() => expect(confirmMock.askConfirm).toHaveBeenCalledTimes(1));
    expect(useConversationStore.getState().conversations.map((c) => c.id)).toContain("c1");
  });

  it("移入项目：输入项目名后分组标题出现", async () => {
    confirmMock.askPrompt.mockResolvedValue("项目B");
    render(<ConversationList />);

    fireEvent.click(screen.getAllByLabelText("会话操作")[0] as HTMLElement);
    fireEvent.click(screen.getByText("移入项目"));

    await waitFor(() => expect(screen.getByText("项目B")).toBeTruthy());
    expect(JSON.parse(localStorage.getItem("chat_projects") ?? "{}")).toEqual({ c1: "项目B" });
  });
});
