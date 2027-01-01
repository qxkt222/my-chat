// panels/simulate/api.test.ts — 推演面板 wire 实参契约钉死（W8-C）。
// 依据：docs/kernel-namespaces.md §chat（chat/sim.* 的 wire args）+ DSH 原生 session ns 的 @Remote 签名
// （sidecar/vendor/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js：create/prompt/cancel/wait/events/
// observeEvent 的唯一 wire 形参名均为 `request`）。任何形状漂移在这里先红。

import { describe, expect, it } from "vitest";
import { createMockKernel } from "@/test/mockKernel";
import {
  EVENTS_MAX_MESSAGES,
  SIM_AGENT_PRESET,
  buildNewConversation,
  normalizeDefaults,
} from "./logic";
import * as api from "./api";
import type { NewSimDraft } from "./types";

const DRAFT: NewSimDraft = {
  type: "sandbox",
  stateMode: "text",
  pacing: "time",
  stateUpdate: "lazy",
  autoRounds: 4,
  setup: "  群岛世界  ",
  saveDefault: false,
};

describe("panels/simulate/api — chat/sim.* wire 实参（docs/kernel-namespaces.md §chat）", () => {
  it("零参方法不传实参；带参方法顶层键 = 文档方法表（sessionId / record / sessionId+patch / patch）", async () => {
    const kernel = createMockKernel();
    kernel.handle("chat", "sim.listConversations", []);
    kernel.handle("chat", "sim.getConversation", { sessionId: "mc-sim-1", id: "1" });
    kernel.handle("chat", "sim.putConversation", (args) => ({
      ...(args["record"] as Record<string, unknown>),
      sessionId: "mc-sim-new",
    }));
    kernel.handle("chat", "sim.patchConversation", { sessionId: "mc-sim-1", id: "1" });
    kernel.handle("chat", "sim.deleteConversation", { deleted: true });
    kernel.handle("chat", "sim.getGlobal", { schemaVersion: 1, defaults: { type: "sandbox" } });
    kernel.handle("chat", "sim.patchGlobal", { schemaVersion: 1, defaults: { type: "sandbox" } });

    const list = await api.listSimConversations(kernel.client);
    const got = await api.getSimConversation(kernel.client, "mc-sim-1");
    const conv = buildNewConversation(DRAFT, "世界沙盒 #1", "mc-sim-new");
    const put = await api.putSimConversation(kernel.client, conv);
    await api.patchSimConversation(kernel.client, "mc-sim-1", { worldState: "新状态" });
    const deleted = await api.deleteSimConversation(kernel.client, "mc-sim-1");
    const defaults = await api.getSimGlobal(kernel.client);
    await api.patchSimGlobal(kernel.client, { defaults: { type: "tactical" } });

    // 全部走 chat ns（方法名含点：sim.*）
    expect(kernel.calls.map((c) => `${c.ns}/${c.method}`)).toEqual([
      "chat/sim.listConversations",
      "chat/sim.getConversation",
      "chat/sim.putConversation",
      "chat/sim.patchConversation",
      "chat/sim.deleteConversation",
      "chat/sim.getGlobal",
      "chat/sim.patchGlobal",
    ]);

    // 零参：不传第三参（mock 默认 {}）——与文档 wire args [] 一致
    expect(kernel.calls[0]?.args).toEqual({});
    expect(kernel.calls[5]?.args).toEqual({});

    // ['sessionId']
    expect(Object.keys(kernel.calls[1]?.args ?? {})).toEqual(["sessionId"]);
    expect(kernel.calls[1]?.args).toEqual({ sessionId: "mc-sim-1" });

    // ['record']：记录带 sessionId（kernel 侧存储时去 sessionId、缺 id 时补 id=sessionId）
    expect(Object.keys(kernel.calls[2]?.args ?? {})).toEqual(["record"]);
    const sent = kernel.calls[2]?.args["record"] as Record<string, unknown>;
    expect(sent["sessionId"]).toBe("mc-sim-new");
    expect(sent["id"]).toBe("mc-sim-new");
    expect(sent["type"]).toBe("sandbox");
    expect(sent["pacing"]).toBe("time");
    expect(sent["stateUpdate"]).toBe("lazy");
    expect(sent["autoRounds"]).toBe(4);
    expect(sent["setup"]).toBe("群岛世界");
    expect(sent["timeline"]).toEqual([]);
    expect(sent["stateTable"]).toEqual({});

    // ['sessionId','patch']
    expect(Object.keys(kernel.calls[3]?.args ?? {})).toEqual(["sessionId", "patch"]);
    expect(kernel.calls[3]?.args["sessionId"]).toBe("mc-sim-1");
    expect(kernel.calls[3]?.args["patch"]).toEqual({ worldState: "新状态" });

    // ['sessionId']
    expect(kernel.calls[4]?.args).toEqual({ sessionId: "mc-sim-1" });

    // ['patch']
    expect(Object.keys(kernel.calls[6]?.args ?? {})).toEqual(["patch"]);
    expect(kernel.calls[6]?.args["patch"]).toEqual({ defaults: { type: "tactical" } });

    // 返回值归一
    expect(list).toEqual([]);
    expect(got?.sessionId).toBe("mc-sim-1");
    expect(got?.type).toBe("story"); // 缺字段回落默认
    expect(put.sessionId).toBe("mc-sim-new");
    expect(deleted).toBe(true);
    expect(defaults.type).toBe("sandbox");
  });

  it("坏响应：chat/sim.putConversation 不带 sessionId → 抛 chat/bad-response；getConversation 返回 null → null", async () => {
    const kernel = createMockKernel();
    kernel.handle("chat", "sim.putConversation", { id: "no-session" });
    kernel.handle("chat", "sim.getConversation", null);
    const conv = buildNewConversation(DRAFT, "t", "mc-sim-x");
    await expect(api.putSimConversation(kernel.client, conv)).rejects.toMatchObject({
      code: "chat/bad-response",
    });
    await expect(api.getSimConversation(kernel.client, "missing")).resolves.toBeNull();
    await expect(
      api.patchSimConversation(kernel.client, "missing", { setup: "x" })
    ).rejects.toMatchObject({ code: "mock/not-found" });
  });
});

describe("panels/simulate/api — DSH 原生 session/* wire 实参（顶层键恒为 request）", () => {
  it("create / prompt / cancel / wait / events 的 wire 形状与内核 @Remote 签名逐字段一致", async () => {
    const kernel = createMockKernel();
    kernel.handle("session", "create", { sessionId: "mc-sim-abc", agentPreset: SIM_AGENT_PRESET });
    kernel.handle("session", "prompt", { accepted: true });
    kernel.handle("session", "cancel", { accepted: true });
    kernel.handle("session", "wait", {
      reason: "idle",
      state: {},
      output: { records: [], truncated: false },
    });
    kernel.handle("session", "events", {
      records: [
        {
          type: "event",
          event: {
            type: "user/message",
            seq: 1,
            time: 1,
            data: {
              id: "u1",
              role: "user",
              content: [{ type: "text", text: "行动" }],
              source: { kind: "user" },
            },
          },
        },
        {
          type: "event",
          event: {
            type: "assistant/message",
            seq: 2,
            time: 2,
            data: {
              turn: 1,
              step: 1,
              message: { id: "a1", role: "assistant", content: [{ type: "text", text: "结果" }] },
            },
          },
        },
        {
          type: "event",
          event: {
            type: "turn/end",
            seq: 3,
            time: 3,
            data: { turn: 1, reason: { kind: "completed" } },
          },
        },
      ],
      hasMore: false,
      cursor: 3,
    });

    const created = await api.sessionCreate(kernel.client, {
      sessionId: "mc-sim-abc",
      agentPreset: "mychat-sim",
    });
    expect(created).toEqual({ sessionId: "mc-sim-abc", agentPreset: "mychat-sim" });

    await api.sessionPrompt(kernel.client, {
      requestId: "sim-req-1",
      sessionId: "mc-sim-abc",
      mode: "queue",
      content: [{ type: "text", text: "行动" }],
    });
    await api.sessionCancel(kernel.client, "mc-sim-abc");
    const waited = await api.sessionWait(kernel.client, {
      sessionId: "mc-sim-abc",
      timeoutMs: 20000,
      afterSeq: -1,
    });
    expect(waited.reason).toBe("idle");
    const ev = await api.sessionEvents(kernel.client, "mc-sim-abc", EVENTS_MAX_MESSAGES);

    expect(kernel.calls.map((c) => `${c.ns}/${c.method}`)).toEqual([
      "session/create",
      "session/prompt",
      "session/cancel",
      "session/wait",
      "session/events",
    ]);
    for (const call of kernel.calls) {
      expect(Object.keys(call.args)).toEqual(["request"]);
    }
    expect(kernel.calls[0]?.args["request"]).toEqual({
      sessionId: "mc-sim-abc",
      agentPreset: "mychat-sim",
    });
    expect(kernel.calls[1]?.args["request"]).toEqual({
      requestId: "sim-req-1",
      sessionId: "mc-sim-abc",
      mode: "queue",
      content: [{ type: "text", text: "行动" }],
    });
    expect(kernel.calls[2]?.args["request"]).toEqual({ sessionId: "mc-sim-abc" });
    expect(kernel.calls[3]?.args["request"]).toEqual({
      sessionId: "mc-sim-abc",
      timeoutMs: 20000,
      afterSeq: -1,
    });
    expect(kernel.calls[4]?.args["request"]).toEqual({
      address: { kind: "session", sessionId: "mc-sim-abc" },
      maxMessages: EVENTS_MAX_MESSAGES,
    });

    expect(ev.messages.map((m) => `${m.role}:${m.text}`)).toEqual(["user:行动", "assistant:结果"]);
    expect(ev.count).toBe(2);
    expect(ev.maxSeq).toBe(3);
  });

  it("observeEvent 走 kernel.stream('session','observeEvent')，实参 {request:{address}} + signal；wait 未知 reason 归一为 timeout；session/not-found 向上传播", async () => {
    const kernel = createMockKernel();
    kernel.handle("session", "wait", { reason: "weird", state: {}, output: { records: [] } });
    kernel.failNext("session", "events", "session/not-found", 'session "gone" not found');

    const ac = new AbortController();
    const stream = api.observeSessionEvents(kernel.client, "mc-sim-z", ac.signal);
    const collected: unknown[] = [];
    for await (const frame of stream) collected.push(frame);
    expect(collected).toEqual([]);
    expect(kernel.streamCalls).toHaveLength(1);
    expect(kernel.streamCalls[0]).toMatchObject({
      ns: "session",
      method: "observeEvent",
      args: { request: { address: { kind: "session", sessionId: "mc-sim-z" } } },
    });

    const waited = await api.sessionWait(kernel.client, {
      sessionId: "mc-sim-z",
      timeoutMs: 1,
      afterSeq: -1,
    });
    expect(waited.reason).toBe("timeout");

    await expect(api.sessionEvents(kernel.client, "gone", 10)).rejects.toMatchObject({
      code: "session/not-found",
    });
  });

  it("session/create 无 sessionId 返回 → session/bad-response；defaults 归一（normalizeDefaults）", async () => {
    const kernel = createMockKernel();
    kernel.handle("session", "create", {});
    await expect(
      api.sessionCreate(kernel.client, { agentPreset: "mychat-sim" })
    ).rejects.toMatchObject({
      code: "session/bad-response",
    });
    expect(normalizeDefaults(null)).toEqual({
      type: "story",
      stateMode: "text",
      pacing: "turn",
      stateUpdate: "every",
      autoRounds: 3,
      setup: "",
    });
    expect(normalizeDefaults({ type: "nope", autoRounds: 99, pacing: "time" })).toMatchObject({
      type: "story",
      pacing: "time",
      autoRounds: 10,
    });
  });
});
