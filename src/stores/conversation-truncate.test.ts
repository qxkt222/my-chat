// @vitest-environment jsdom
//
// stores/conversation-truncate.test.ts — 编辑重发用的 truncateAfter。
//
// 契约：保留到目标消息（含）为止，后续回合被丢弃；落库走「清空 + 批量重写」，
// 重写后标题不得被 batch 的首条 user 自动标题覆盖。

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tauri")>();
  const mocked: Record<string, unknown> = { ...actual };
  for (const key of Object.keys(actual)) {
    if (typeof (actual as Record<string, unknown>)[key] === "function") mocked[key] = vi.fn();
  }
  return mocked;
});

import * as tauri from "@/lib/tauri";
import { useConversationStore } from "./useConversationStore";
import type { Conversation, Message } from "@/types";

function msg(id: string, role: Message["role"], content: string): Message {
  return { id, role, content, timestamp: "2026-01-01T00:00:00.000Z" };
}

function seed(messages: Message[]): void {
  const conv: Conversation = {
    id: "c1",
    title: "用户标题",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    model_name: "m1",
    messages,
    work_mode: "work",
  };
  useConversationStore.setState({
    allConversations: [conv],
    conversations: [conv],
    activeId: conv.id,
    loaded: true,
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe("truncateAfter", () => {
  it("保留目标消息及其之前的消息，并重排 seq", async () => {
    seed([
      msg("m1", "user", "第一问"),
      msg("m2", "assistant", "第一答"),
      msg("m3", "user", "第二问"),
      msg("m4", "assistant", "第二答"),
    ]);

    await useConversationStore.getState().truncateAfter("c1", "m2");

    const kept = useConversationStore.getState().conversations[0]?.messages ?? [];
    expect(kept.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(kept.map((m) => m.seq)).toEqual([1, 2]);
    expect(tauri.dbClearMessages).toHaveBeenCalledWith("c1");
    expect(tauri.dbBatchAddMessages).toHaveBeenCalled();
    // batch 会按首条 user 重写标题，必须恢复用户标题
    expect(tauri.dbRenameConv).toHaveBeenCalledWith("c1", "用户标题", expect.any(String));
  });

  it("目标已是最后一条时不做任何写库", async () => {
    seed([msg("m1", "user", "问题"), msg("m2", "assistant", "回答")]);

    await useConversationStore.getState().truncateAfter("c1", "m2");

    expect(tauri.dbClearMessages).not.toHaveBeenCalled();
    expect(useConversationStore.getState().conversations[0]?.messages).toHaveLength(2);
  });

  it("消息不存在时安全返回", async () => {
    seed([msg("m1", "user", "问题")]);

    await useConversationStore.getState().truncateAfter("c1", "missing");

    expect(tauri.dbClearMessages).not.toHaveBeenCalled();
  });
});
