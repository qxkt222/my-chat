// @vitest-environment jsdom
//
// components/chat/MessageActions.test.tsx — 气泡内操作条的单元测试。
//
// 关注点：
//   1. 角色差异：用户消息有复制/编辑重发/删除/书签/Fork；助手额外有翻译/滑卡/重试/继续。
//   2. 流式中不展示会破坏流式的删除。
//   3. 复制成功用 success token 反馈，不写字面色值。

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

import { MessageActions, type MessageActionsProps } from "./MessageActions";
import type { Message } from "@/types";

afterEach(cleanup);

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

function baseProps(overrides: Partial<MessageActionsProps> = {}): MessageActionsProps {
  return {
    message: ASSISTANT,
    isUser: false,
    copied: false,
    variantIndex: 0,
    swipeCount: 1,
    onCopy: vi.fn(),
    ...overrides,
  };
}

describe("MessageActions", () => {
  it("用户消息渲染复制/编辑重发/删除/书签/Fork，无助手专属项", () => {
    render(
      <MessageActions
        {...baseProps({
          message: USER,
          isUser: true,
          onEdit: vi.fn(),
          onDelete: vi.fn(),
          onToggleBookmark: vi.fn(),
          onFork: vi.fn(),
          onTranslate: vi.fn(),
          onRetry: vi.fn(),
          onContinue: vi.fn(),
          onSwipe: vi.fn(),
        })}
      />
    );

    expect(screen.getByTitle("复制")).toBeTruthy();
    expect(screen.getByTitle("编辑并重发")).toBeTruthy();
    expect(screen.getByTitle("删除消息")).toBeTruthy();
    expect(screen.getByTitle("书签（关键消息）")).toBeTruthy();
    expect(screen.getByTitle("从此处分叉新对话")).toBeTruthy();
    // 翻译/滑卡/重新生成/继续只属于助手
    expect(screen.queryByTitle("翻译")).toBeNull();
    expect(screen.queryByTitle("上一个版本")).toBeNull();
    expect(screen.queryByTitle("重新生成")).toBeNull();
    expect(screen.queryByTitle("继续生成")).toBeNull();
  });

  it("助手消息按需渲染翻译/滑卡/重新生成/继续", () => {
    const onSwipe = vi.fn();
    render(
      <MessageActions
        {...baseProps({
          onTranslate: vi.fn(),
          onSwipe,
          onRetry: vi.fn(),
          onContinue: vi.fn(),
        })}
      />
    );

    fireEvent.click(screen.getByTitle("上一个版本"));
    expect(onSwipe).toHaveBeenCalledWith(ASSISTANT, -1);
    expect(screen.getByTitle(/下一个版本/)).toBeTruthy();
    expect(screen.getByTitle("翻译")).toBeTruthy();
    expect(screen.getByTitle("重新生成")).toBeTruthy();
    expect(screen.getByTitle("继续生成")).toBeTruthy();
    expect(screen.getByText("1/1")).toBeTruthy();
  });

  it("流式中不展示删除按钮", () => {
    render(<MessageActions {...baseProps({ streaming: true, onDelete: vi.fn() })} />);
    expect(screen.queryByTitle("删除消息")).toBeNull();
  });

  it("复制成功用 success token 反馈", () => {
    render(<MessageActions {...baseProps({ copied: true })} />);
    const icon = screen.getByTitle("复制").querySelector("svg");
    expect(icon?.getAttribute("class")).toContain("text-success");
  });
});
