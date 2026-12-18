// @vitest-environment jsdom
//
// components/chat/chat-input-conv-kb.test.tsx — 会话级知识库挂载的发送注入。
//
// 与 conv-knowledge.test.ts 的分工：那边测检索/合并纯逻辑，这边从真实发送入口
// （ChatInput → sendMessage 实参）确认「挂载了就会注入」，且不依赖全局 RAG 开关。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  ragSearch: vi.fn(),
  ragRerank: vi.fn(),
  mcpListServers: vi.fn(),
  mcpListLiteTools: vi.fn(),
  logDiag: vi.fn(),
}));

vi.mock("@/lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tauri")>();
  return { ...actual, ...mocks };
});

import { ChatInput } from "./ChatInput";
import { useChatStore } from "@/stores/useChatStore";
import { useConversationStore } from "@/stores/useConversationStore";
import { useKnowledgeStore } from "@/stores/useKnowledgeStore";
import { useMemoryStore } from "@/stores/useMemoryStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useSkillStore } from "@/stores/useSkillStore";
import { t } from "@/lib/i18n";
import type { ModelConfig } from "@/types";

const MODEL: ModelConfig = {
  name: "m1",
  provider: "openai",
  api_url: "http://127.0.0.1:1",
  api_key: "k",
  model: "m1",
};

type SendArgs = [string, ModelConfig[], string | undefined, string | undefined];

function setup(sendMessage: ReturnType<typeof vi.fn>) {
  sendMessage.mockResolvedValue(undefined);
  useChatStore.setState({ isStreaming: false, sendMessage } as never);
  useSettingsStore.setState({
    models: [MODEL],
    activeModel: MODEL.name,
    globalInstruction: "",
    projectInstructions: [],
    modelWrappers: [],
  } as never);
  useSkillStore.setState({ skills: [] } as never);
  // 全局知识库关闭：注入只能来自会话级挂载
  useKnowledgeStore.setState({ activeBaseId: null, bases: [] } as never);
  useMemoryStore.setState({ memories: [], byTags: () => "" } as never);
  useConversationStore.setState({
    conversations: [
      {
        id: "c1",
        title: "t",
        messages: [],
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        work_mode: "work",
      },
    ],
    allConversations: [],
    activeId: "c1",
  } as never);
  act(() => {
    useConversationStore.setState({ workSubMode: "work" } as never);
  });
  render(<ChatInput />);
}

async function typeAndSend(text = "问题") {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByTitle(t("chat.sendTitle")));
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
  mocks.ragSearch.mockReset().mockResolvedValue([]);
  mocks.ragRerank.mockReset().mockResolvedValue([]);
  mocks.mcpListServers.mockReset().mockResolvedValue([]);
  mocks.mcpListLiteTools.mockReset().mockResolvedValue([]);
  mocks.logDiag.mockReset();
});

afterEach(cleanup);

describe("会话级知识库挂载", () => {
  it("挂载 2 个知识库时各检索一次，合并注入（无需打开全局 RAG）", async () => {
    localStorage.setItem("conv_kb:c1", JSON.stringify(["kb1", "kb2"]));
    mocks.ragSearch.mockImplementation((_q: string, opts: { kbId?: string } | undefined) =>
      Promise.resolve([
        {
          chunk_id: opts?.kbId === "kb1" ? "a" : "b",
          content: opts?.kbId === "kb1" ? "KB1_CONTENT" : "KB2_CONTENT",
          score: 0.9,
          kb_name: opts?.kbId ?? "",
          file_name: "f.md",
        },
      ])
    );

    const sendMessage = vi.fn();
    setup(sendMessage);
    await typeAndSend();

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(mocks.ragSearch).toHaveBeenCalledTimes(2);
    const call = sendMessage.mock.calls[0] as SendArgs | undefined;
    expect(call?.[3]).toContain("KB1_CONTENT");
    expect(call?.[3]).toContain("KB2_CONTENT");
  });

  it("没有挂载且全局 RAG 关闭时不检索", async () => {
    const sendMessage = vi.fn();
    setup(sendMessage);
    await typeAndSend();

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(mocks.ragSearch).not.toHaveBeenCalled();
    const call = sendMessage.mock.calls[0] as SendArgs | undefined;
    expect(call?.[3]).toBeUndefined();
  });
});
