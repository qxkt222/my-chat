// @vitest-environment jsdom
//
// components/chat/message-actions.test.tsx — 消息操作条回归。
//
// 消息操作：复制 / 编辑（user 为「编辑并重发」）/ 删除 / 书签 / Fork。
// 本文件只测 MessageBubble 的入口：点击后回调被调用、参数是当前消息。
// 复制走 navigator.clipboard，需断言写入的是当前版本内容。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, cleanup, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

import { MessageBubble } from "./MessageBubble";
import { useSettingsStore } from "@/stores/useSettingsStore";
import type { Message } from "@/types";

const ASSISTANT: Message = {
  id: "a1",
  role: "assistant",
  content: "AI 回复正文",
  timestamp: "2026-01-01T00:00:00.000Z",
  model: "m1",
};

const USER: Message = {
  id: "u1",
  role: "user",
  content: "用户提问",
  timestamp: "2026-01-01T00:00:00.000Z",
};

beforeEach(() => {
  useSettingsStore.setState({ regexRules: [] } as never);
  Object.assign(navigator, {
    clipboard: { writeText: vi.fn(() => Promise.resolve()) },
  });
});

afterEach(cleanup);

describe("消息操作条", () => {
  it("复制写入当前消息正文", async () => {
    render(<MessageBubble message={ASSISTANT} />);
    fireEvent.click(screen.getByTitle("复制"));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith("AI 回复正文"));
  });

  it("assistant 编辑按钮文案为「编辑消息」并回调", () => {
    const onEdit = vi.fn();
    render(<MessageBubble message={ASSISTANT} onEdit={onEdit} />);
    fireEvent.click(screen.getByTitle("编辑消息"));
    expect(onEdit).toHaveBeenCalledWith(ASSISTANT);
  });

  it("user 编辑按钮文案为「编辑并重发」并回调", () => {
    const onEdit = vi.fn();
    render(<MessageBubble message={USER} onEdit={onEdit} />);
    fireEvent.click(screen.getByTitle("编辑并重发"));
    expect(onEdit).toHaveBeenCalledWith(USER);
  });

  it("删除按钮回调当前消息", () => {
    const onDelete = vi.fn();
    render(<MessageBubble message={ASSISTANT} onDelete={onDelete} />);
    fireEvent.click(screen.getByTitle("删除消息"));
    expect(onDelete).toHaveBeenCalledWith(ASSISTANT);
  });

  it("书签与 Fork 入口各自回调", () => {
    const onToggleBookmark = vi.fn();
    const onFork = vi.fn();
    render(
      <MessageBubble message={ASSISTANT} onToggleBookmark={onToggleBookmark} onFork={onFork} />
    );
    fireEvent.click(screen.getByTitle("书签（关键消息）"));
    expect(onToggleBookmark).toHaveBeenCalledWith(ASSISTANT);
    fireEvent.click(screen.getByTitle("从此处分叉新对话"));
    expect(onFork).toHaveBeenCalledWith(ASSISTANT);
  });

  // ── P0 回归：操作栏在气泡内部、用户消息也有、右键不弹原生菜单 ──────────
  it("操作栏渲染在气泡内部，不放在气泡外侧", () => {
    render(<MessageBubble message={ASSISTANT} onFork={vi.fn()} />);
    const bubble = screen.getByTestId("message-bubble");
    const actions = screen.getByTestId("message-actions");

    // 是气泡的后代 → 宽度受气泡约束，不可能被窗口右缘裁切
    expect(bubble.contains(actions)).toBe(true);
    // 不再用 translate-x-full / absolute 把操作栏挪到气泡外
    expect(actions.className).not.toContain("translate-x");
    expect(actions.className).not.toContain("absolute");
    // 窄屏允许换行，保证所有按钮完整可见
    expect(actions.className).toContain("flex-wrap");
  });

  it("用户消息同样有操作栏，且各操作回调当前消息", () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const onToggleBookmark = vi.fn();
    const onFork = vi.fn();
    render(
      <MessageBubble
        message={USER}
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleBookmark={onToggleBookmark}
        onFork={onFork}
      />
    );

    expect(
      screen.getByTestId("message-bubble").contains(screen.getByTestId("message-actions"))
    ).toBe(true);
    fireEvent.click(screen.getByTitle("复制"));
    fireEvent.click(screen.getByTitle("编辑并重发"));
    fireEvent.click(screen.getByTitle("删除消息"));
    fireEvent.click(screen.getByTitle("书签（关键消息）"));
    fireEvent.click(screen.getByTitle("从此处分叉新对话"));

    expect(onEdit).toHaveBeenCalledWith(USER);
    expect(onDelete).toHaveBeenCalledWith(USER);
    expect(onToggleBookmark).toHaveBeenCalledWith(USER);
    expect(onFork).toHaveBeenCalledWith(USER);
  });

  it("右键阻止 WebView 原生上下文菜单", () => {
    render(<MessageBubble message={ASSISTANT} />);
    const bubble = screen.getByTestId("message-bubble");
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });

    // dispatchEvent 返回 false 表示事件被 preventDefault 掉
    expect(bubble.dispatchEvent(event)).toBe(false);
    expect(event.defaultPrevented).toBe(true);
  });
});
