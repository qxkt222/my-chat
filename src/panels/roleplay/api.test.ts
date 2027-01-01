// panels/roleplay/api.test.ts — 数据访问层的 wire 实参契约测试（W7 验收 P0 教训：args 顶层键 = 文档方法形参名）。
// 每个端点断言 ns / method / args 顶层键与值（对照 docs/kernel-namespaces.md §chat / §characters / §memory）。
import { describe, expect, it } from "vitest";
import { createMockKernel } from "@/test/mockKernel";
import * as api from "./api";

function makeKernel(): ReturnType<typeof createMockKernel> {
  const mk = createMockKernel({ defaultHandler: () => null });
  return mk;
}

describe("roleplay api · chat/tavern.*（mychat_tavern）", () => {
  it("list / get / put / patch / delete 的 wire 顶层键", async () => {
    const mk = makeKernel();
    await api.listTavernConversations(mk.client);
    await api.getTavernConversation(mk.client, "mc-tavern-1");
    await api.putTavernConversation(mk.client, { sessionId: "s1", id: "s1" });
    await api.patchTavernConversation(mk.client, "mc-tavern-1", {
      pinned: "伏笔",
      summary: "摘要",
    });
    await api.deleteTavernConversation(mk.client, "mc-tavern-1");
    expect(mk.calls).toEqual([
      { ns: "chat", method: "tavern.listConversations", args: {} },
      { ns: "chat", method: "tavern.getConversation", args: { sessionId: "mc-tavern-1" } },
      {
        ns: "chat",
        method: "tavern.putConversation",
        args: { record: { sessionId: "s1", id: "s1" } },
      },
      {
        ns: "chat",
        method: "tavern.patchConversation",
        args: { sessionId: "mc-tavern-1", patch: { pinned: "伏笔", summary: "摘要" } },
      },
      { ns: "chat", method: "tavern.deleteConversation", args: { sessionId: "mc-tavern-1" } },
    ]);
  });

  it("lorebooks / global / personas 的 wire 顶层键", async () => {
    const mk = makeKernel();
    await api.listTavernLorebooks(mk.client);
    await api.getTavernGlobal(mk.client);
    await api.patchTavernGlobal(mk.client, { enabledLorebookIds: ["lb1"] });
    await api.listTavernPersonas(mk.client);
    await api.putTavernPersona(mk.client, { id: "p1", name: "旅人" });
    await api.deleteTavernPersona(mk.client, "p1");
    expect(mk.calls).toEqual([
      { ns: "chat", method: "tavern.listLorebooks", args: {} },
      { ns: "chat", method: "tavern.getGlobal", args: {} },
      {
        ns: "chat",
        method: "tavern.patchGlobal",
        args: { patch: { enabledLorebookIds: ["lb1"] } },
      },
      { ns: "chat", method: "tavern.listPersonas", args: {} },
      { ns: "chat", method: "tavern.putPersona", args: { record: { id: "p1", name: "旅人" } } },
      { ns: "chat", method: "tavern.deletePersona", args: { id: "p1" } },
    ]);
  });
});

describe("roleplay api · characters / memory ns", () => {
  it("characters/list 与 memory list/search/save/delete 的 wire 顶层键", async () => {
    const mk = makeKernel();
    await api.listCharacters(mk.client);
    await api.listMemories(mk.client);
    await api.searchMemories(mk.client, "咖啡", { topK: 10 });
    await api.saveMemory(mk.client, { content: "喜欢猫", tags: ["偏好"], weight: 2 });
    await api.deleteMemory(mk.client, "m1");
    expect(mk.calls).toEqual([
      { ns: "characters", method: "list", args: {} },
      { ns: "memory", method: "list", args: {} },
      { ns: "memory", method: "search", args: { query: "咖啡", options: { topK: 10 } } },
      {
        ns: "memory",
        method: "save",
        args: { memory: { content: "喜欢猫", tags: ["偏好"], weight: 2 } },
      },
      { ns: "memory", method: "delete", args: { id: "m1" } },
    ]);
  });
});

describe("roleplay api · 原生 session ns（args 键 = request）", () => {
  it("create / prompt / cancel / wait / events 的 wire 顶层键", async () => {
    const mk = makeKernel();
    await api.createSession(mk.client, { agentPreset: "mychat-tavern" });
    await api.promptSession(mk.client, {
      requestId: "rp-1",
      sessionId: "mc-tavern-1",
      mode: "queue",
      content: [{ type: "text", text: "继续" }],
    });
    await api.cancelSession(mk.client, "mc-tavern-1");
    await api.waitSession(mk.client, {
      sessionId: "mc-tavern-1",
      timeoutMs: 5000,
      afterSeq: -1,
      maxMessages: 100,
    });
    await api.listSessionEvents(mk.client, {
      address: { kind: "session", sessionId: "mc-tavern-1" },
      maxMessages: 200,
    });
    expect(mk.calls).toEqual([
      { ns: "session", method: "create", args: { request: { agentPreset: "mychat-tavern" } } },
      {
        ns: "session",
        method: "prompt",
        args: {
          request: {
            requestId: "rp-1",
            sessionId: "mc-tavern-1",
            mode: "queue",
            content: [{ type: "text", text: "继续" }],
          },
        },
      },
      { ns: "session", method: "cancel", args: { request: { sessionId: "mc-tavern-1" } } },
      {
        ns: "session",
        method: "wait",
        args: {
          request: { sessionId: "mc-tavern-1", timeoutMs: 5000, afterSeq: -1, maxMessages: 100 },
        },
      },
      {
        ns: "session",
        method: "events",
        args: {
          request: { address: { kind: "session", sessionId: "mc-tavern-1" }, maxMessages: 200 },
        },
      },
    ]);
  });

  it("observeSessionEvents 走 kernel.stream('session','observeEvent',{request:{address}})", async () => {
    const mk = makeKernel();
    mk.setStream("session", "observeEvent", [{ type: "ready" }]);
    const controller = new AbortController();
    const frames: unknown[] = [];
    for await (const frame of api.observeSessionEvents(
      mk.client,
      "mc-tavern-1",
      controller.signal
    )) {
      frames.push(frame);
    }
    expect(frames).toEqual([{ type: "ready" }]);
    expect(mk.streamCalls).toEqual([
      {
        ns: "session",
        method: "observeEvent",
        args: { request: { address: { kind: "session", sessionId: "mc-tavern-1" } } },
      },
    ]);
  });
});

describe("roleplay api · 常量", () => {
  it("酒馆 preset 固定 mychat-tavern（kernel-rp 只在 preset === mychat-tavern 时注入）", () => {
    expect(api.TAVERN_AGENT_PRESET).toBe("mychat-tavern");
  });
});
