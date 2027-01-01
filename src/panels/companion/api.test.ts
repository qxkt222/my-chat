// panels/companion/api.test.ts — wire 契约（W9-E）：api.ts 每个调用点的 (ns, method, args 顶层键) 与
// docs/kernel-namespaces.md 方法表 / kernel-companion 形参名逐字对齐（W7 P0 教训：不展平、不多包一层）。
import { describe, expect, it } from "vitest";
import type { JsonObject, KernelClient, JsonValue } from "@/kernel/types";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import * as api from "./api";
import { COMPANION_AGENT_PRESET, buildPromptRequest, toWireObject } from "./logic";

function lastCall(mock: MockKernel, ns: string, method: string): JsonObject {
  const hits = mock.calls.filter((c) => c.ns === ns && c.method === method);
  expect(hits.length, `${ns}/${method} should be called`).toBeGreaterThan(0);
  return hits[hits.length - 1]?.args ?? {};
}

const companion = (over: JsonObject = {}): JsonObject => ({
  id: "c1",
  name: "小满",
  personaPrompt: "温柔的邻家女孩",
  voice: { engine: "sapi", rate: 0, pitch: 0, volume: 100 },
  affinity: 12,
  level: 1,
  levelLabel: "熟悉",
  emotion: { valence: 0.1, arousal: 0.3, label: "calm", updatedAt: "2026-01-01T00:00:00.000Z" },
  memoryAutoExtract: true,
  proactive: true,
  diaryEnabled: true,
  sessionId: null,
  sessionIds: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

describe("companion/api · companion ns wire args", () => {
  it("零参方法（list / getSettings）不传额外键", async () => {
    const mock = createMockKernel({
      defaultHandler: () => ({ companions: [], total: 0, settings: {} }),
    });
    await api.listCompanions(mock.client);
    expect(lastCall(mock, "companion", "list")).toEqual({});
    await api.getSettings(mock.client);
    expect(lastCall(mock, "companion", "getSettings")).toEqual({});
  });

  it("create / update / delete：{companion} / {patch} / {id}", async () => {
    const mock = createMockKernel({
      defaultHandler: () => ({ companion: companion(), deleted: true }),
    });
    await api.createCompanion(mock.client, { characterId: "card1", name: "阿青" });
    expect(lastCall(mock, "companion", "create")).toEqual({
      companion: { characterId: "card1", name: "阿青" },
    });
    await api.updateCompanion(mock.client, { id: "c1", proactive: false });
    expect(lastCall(mock, "companion", "update")).toEqual({
      patch: { id: "c1", proactive: false },
    });
    // update 的 patch 中 undefined 字段在 toWireObject 时被丢弃（不发送 undefined）
    await api.updateCompanion(mock.client, {
      id: "c1",
      speechStyle: undefined as unknown as JsonValue,
    });
    expect(lastCall(mock, "companion", "update")).toEqual({ patch: { id: "c1" } });
    expect(await api.deleteCompanion(mock.client, "c1")).toBe(true);
    expect(lastCall(mock, "companion", "delete")).toEqual({ id: "c1" });
  });

  it("setEmotion(id, emotion) / addAffinity(id, delta, reason)：按形参名拆成顶层键", async () => {
    const mock = createMockKernel({
      defaultHandler: () => ({ companion: companion(), emotion: { label: "happy" }, gained: 2 }),
    });
    await api.setCompanionEmotion(mock.client, "c1", { label: "happy" });
    expect(lastCall(mock, "companion", "setEmotion")).toEqual({
      id: "c1",
      emotion: { label: "happy" },
    });
    const aff = await api.addCompanionAffinity(mock.client, "c1", 2, "鼓励");
    expect(lastCall(mock, "companion", "addAffinity")).toEqual({
      id: "c1",
      delta: 2,
      reason: "鼓励",
    });
    expect(aff.gained).toBe(2);
  });

  it("chatConfig / moodLog / listMoodLogs / diaryGenerate / listDiaries / proactive* / ttsSpeak / remember / recall / extractMemory / healthStatus 单参 request 包一层", async () => {
    const mock = createMockKernel({
      defaultHandler: () => ({
        companion: companion(),
        sessionId: "s1",
        greeting: "早上好",
        moodLog: {
          id: "m1",
          companionId: "c1",
          date: "2026-01-02",
          label: "很开心",
          score: 2,
          createdAt: "t",
        },
        reply: "真替你开心",
        diary: {
          id: "d1",
          companionId: "c1",
          date: "2026-01-02",
          summaryMd: "# 日记",
          createdAt: "t",
        },
        diaries: [],
        total: 0,
        scheduleId: "sch1",
        scheduled: true,
        spoken: true,
        engine: "sapi",
        proactive: [],
        memory: { id: "mem1", content: "x", tags: ["companion:c1"] },
        results: [],
        written: [],
        candidates: [],
        skipped: [],
        companionId: "c1",
      }),
    });
    const k: KernelClient = mock.client;

    const cfg = await api.getChatConfig(k, { companionId: "c1", sessionId: "s1" });
    expect(lastCall(mock, "companion", "chatConfig")).toEqual({
      request: { companionId: "c1", sessionId: "s1" },
    });
    expect(cfg.agentPreset).toBe(COMPANION_AGENT_PRESET);
    expect(cfg.sessionId).toBe("s1");

    const mood = await api.logMood(k, { companionId: "c1", label: "很开心", score: 2 });
    expect(lastCall(mock, "companion", "moodLog")).toEqual({
      request: { companionId: "c1", label: "很开心", score: 2 },
    });
    expect(mood.reply).toBe("真替你开心");
    expect(mood.moodLog.id).toBe("m1");

    await api.listMoodLogs(k, { companionId: "c1", limit: 50 });
    expect(lastCall(mock, "companion", "listMoodLogs")).toEqual({
      request: { companionId: "c1", limit: 50 },
    });
    await api.deleteMoodLog(k, "m1");
    expect(lastCall(mock, "companion", "deleteMoodLog")).toEqual({ id: "m1" });

    await api.generateDiary(k, { companionId: "c1" });
    expect(lastCall(mock, "companion", "diaryGenerate")).toEqual({
      request: { companionId: "c1" },
    });
    await api.listDiaries(k, { companionId: "c1", limit: 30 });
    expect(lastCall(mock, "companion", "listDiaries")).toEqual({
      request: { companionId: "c1", limit: 30 },
    });
    await api.deleteDiary(k, "d1");
    expect(lastCall(mock, "companion", "deleteDiary")).toEqual({ id: "d1" });

    const created = await api.createProactive(k, {
      companionId: "c1",
      kind: "remind",
      text: "喝水",
      time: "09:30",
    });
    expect(lastCall(mock, "companion", "proactiveCreate")).toEqual({
      request: { companionId: "c1", kind: "remind", text: "喝水", time: "09:30" },
    });
    expect(created.scheduleId).toBe("sch1");
    await api.listProactive(k, { companionId: "c1" });
    expect(lastCall(mock, "companion", "listProactive")).toEqual({
      request: { companionId: "c1" },
    });
    await api.updateProactive(k, { id: "p1", patch: { enabled: false } });
    expect(lastCall(mock, "companion", "updateProactive")).toEqual({
      request: { id: "p1", patch: { enabled: false } },
    });
    await api.deleteProactive(k, "p1");
    expect(lastCall(mock, "companion", "deleteProactive")).toEqual({ id: "p1" });

    const tts = await api.ttsSpeak(k, { companionId: "c1", text: "你好" });
    expect(lastCall(mock, "companion", "ttsSpeak")).toEqual({
      request: { companionId: "c1", text: "你好" },
    });
    expect(tts.spoken).toBe(true);

    await api.remember(k, { companionId: "c1", content: "喜欢猫" });
    expect(lastCall(mock, "companion", "remember")).toEqual({
      request: { companionId: "c1", content: "喜欢猫" },
    });
    await api.recall(k, { companionId: "c1", query: "猫", topK: 10 });
    expect(lastCall(mock, "companion", "recall")).toEqual({
      request: { companionId: "c1", query: "猫", topK: 10 },
    });
    await api.extractMemory(k, { companionId: "c1", sessionId: "s1" });
    expect(lastCall(mock, "companion", "extractMemory")).toEqual({
      request: { companionId: "c1", sessionId: "s1" },
    });

    const health = await api.getHealthStatus(k, { companionId: "c1" });
    expect(lastCall(mock, "companion", "healthStatus")).toEqual({
      request: { companionId: "c1" },
    });
    expect(health?.dailyCap).toBe(0); // 默认 handler 没给 dailyCap：归一为 0（不崩）
  });

  it("updateSettings：{patch}；getCompanion：{id}", async () => {
    const mock = createMockKernel({
      defaultHandler: () => ({ settings: { healthHintsEnabled: false }, companion: companion() }),
    });
    const next = await api.updateSettings(mock.client, { healthHintsEnabled: false });
    expect(lastCall(mock, "companion", "updateSettings")).toEqual({
      patch: { healthHintsEnabled: false },
    });
    expect(next.healthHintsEnabled).toBe(false);
    const view = await api.getCompanion(mock.client, "c1");
    expect(lastCall(mock, "companion", "get")).toEqual({ id: "c1" });
    expect(view?.name).toBe("小满");
  });
});

describe("companion/api · memory / characters / session ns wire args", () => {
  it("memory：list {} / save {memory} / delete {id}", async () => {
    const mock = createMockKernel({
      defaultHandler: () => ({
        memories: [
          { id: "m1", content: "喜欢猫", tags: ["companion:c1"], enabled: true, weight: 1 },
        ],
        total: 1,
        memory: { id: "m1", content: "喜欢猫", tags: ["companion:c1"] },
        deleted: true,
      }),
    });
    const list = await api.listMemories(mock.client);
    expect(lastCall(mock, "memory", "list")).toEqual({});
    expect(list[0]?.content).toBe("喜欢猫");
    await api.saveMemory(mock.client, {
      id: "m1",
      content: "喜欢猫",
      tags: ["companion:c1"],
      enabled: true,
      weight: 1,
    });
    expect(lastCall(mock, "memory", "save")).toEqual({
      memory: { id: "m1", content: "喜欢猫", tags: ["companion:c1"], enabled: true, weight: 1 },
    });
    expect(await api.deleteMemory(mock.client, "m1")).toBe(true);
    expect(lastCall(mock, "memory", "delete")).toEqual({ id: "m1" });
  });

  it("characters/list 零参；session/* 单参 request（create / prompt / cancel / wait / events / state）", async () => {
    const mock = createMockKernel({
      defaultHandler: () => ({
        sessionId: "s1",
        agentPreset: "mychat-companion",
        accepted: true,
        reason: "idle",
        output: { records: [] },
        records: [],
        cursor: 0,
        running: false,
      }),
      streams: { "session/observeEvent": [{ type: "ready" }] },
    });
    const k: KernelClient = mock.client;

    const cards = await api.listCharacters(mock.client);
    expect(lastCall(mock, "characters", "list")).toEqual({});
    expect(cards).toEqual([]);

    const created = await api.createSession(k, { agentPreset: COMPANION_AGENT_PRESET });
    expect(lastCall(mock, "session", "create")).toEqual({
      request: { agentPreset: "mychat-companion" },
    });
    expect(created.sessionId).toBe("s1");

    const prompt = buildPromptRequest("s1", "你好", "req-1");
    await api.promptSession(k, prompt);
    expect(lastCall(mock, "session", "prompt")).toEqual({
      request: {
        requestId: "req-1",
        sessionId: "s1",
        mode: "queue",
        content: [{ type: "text", text: "你好" }],
      },
    });

    await api.cancelSession(k, "s1");
    expect(lastCall(mock, "session", "cancel")).toEqual({ request: { sessionId: "s1" } });

    const waited = await api.waitSession(k, {
      sessionId: "s1",
      timeoutMs: 5000,
      afterSeq: 3,
      maxMessages: 100,
    });
    expect(lastCall(mock, "session", "wait")).toEqual({
      request: { sessionId: "s1", timeoutMs: 5000, afterSeq: 3, maxMessages: 100 },
    });
    expect(waited.reason).toBe("idle");

    const page = await api.getSessionEvents(k, "s1");
    expect(lastCall(mock, "session", "events")).toEqual({
      request: { address: { kind: "session", sessionId: "s1" }, maxMessages: 200 },
    });
    expect(page.events).toEqual([]);

    const st = await api.getSessionState(k, "s1");
    expect(lastCall(mock, "session", "state")).toEqual({ request: { sessionId: "s1" } });
    expect(st.running).toBe(false);

    const ac = new AbortController();
    const frames: JsonValue[] = [];
    for await (const frame of api.observeSessionEvents(k, "s1", ac.signal)) frames.push(frame);
    expect(mock.streamCalls[0]).toEqual({
      ns: "session",
      method: "observeEvent",
      args: { request: { address: { kind: "session", sessionId: "s1" } } },
    });
    expect(frames).toEqual([{ type: "ready" }]);
    ac.abort();
  });

  it("toWireObject 丢弃 undefined 字段（不向 wire 发送 undefined）", () => {
    expect(toWireObject({ a: 1, b: undefined, c: { d: undefined, e: "x" } })).toEqual({
      a: 1,
      c: { e: "x" },
    });
  });
});
