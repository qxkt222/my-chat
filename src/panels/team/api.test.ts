// panels/team/api.test.ts — wire 实参形状钉死（node 环境；W8-D）。
// 依据：
//   · my-chat `teams` / `presets` ns：docs/kernel-namespaces.md §5 teams/presets（W5-E/W5-C 实装；
//     sidecar/plugins/kernel-teams/src/index.ts 的方法形参名 = wire args 名）。
//   · DSH 原生 ns：sidecar/vendor/@deepseek-ai/*/lib/typert.remote-client.js 的 TYPERT_REMOTE 实测
//     （agentTeams/setEnabled → {agentId, enabled}；subagents/interruptByUser → {childSessionId}；
//      subagents/prompt → {request:{requestId, childSessionId, delivery, content}}；
//      session/* → request / _request；agentPresets/list → {}、read → {agentPreset}）。
// 每个 api 函数都断言：传出的 args 顶层键与真实 wire 形状一致，且归一后的返回正确。

import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue, KernelClient, KernelEvent } from "@/kernel/types";
import * as api from "./api";

interface Recorded {
  ns: string;
  method: string;
  args: JsonObject;
  signal: AbortSignal | undefined;
}

function createRecorder(
  responses: Record<string, JsonValue>,
  streamItems: Record<string, JsonValue[]> = {}
): { kernel: KernelClient; rpcCalls: Recorded[]; streamCalls: Recorded[] } {
  const rpcCalls: Recorded[] = [];
  const streamCalls: Recorded[] = [];
  const kernel: KernelClient = {
    async rpc<T = JsonValue>(ns: string, method: string, args: JsonObject = {}): Promise<T> {
      rpcCalls.push({ ns, method, args, signal: undefined });
      const key = `${ns}/${method}`;
      if (!(key in responses)) throw new Error(`no canned response: ${key}`);
      return responses[key] as T;
    },
    stream(ns, method, args = {}, opts = {}) {
      streamCalls.push({ ns, method, args, signal: opts.signal });
      const items = streamItems[`${ns}/${method}`] ?? [];
      return {
        async *[Symbol.asyncIterator]() {
          for (const item of items) yield item;
        },
      };
    },
    events: () => ({
      async *[Symbol.asyncIterator](): AsyncIterator<KernelEvent> {
        await Promise.resolve();
      },
    }),
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return { kernel, rpcCalls, streamCalls };
}

const TEAM = {
  id: "team-1",
  name: "研究组",
  description: "",
  rootSessionId: "sess-root-1",
  rootPreset: "mychat-work",
  members: [
    {
      id: "researcher",
      name: "研究员",
      preset: "mychat-work",
      role: "调研",
      prompt: "",
      enabled: true,
      budget: { maxTokens: 50000, maxTurns: null, maxCostUsd: null },
      skills: [],
      tools: [],
    },
  ],
  budget: { maxTokens: 60000, maxTurns: 12, maxCostUsd: null },
  launchTemplate: "先拆解任务。",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function lastRpc(rpcCalls: Recorded[]): Recorded {
  const call = rpcCalls[rpcCalls.length - 1];
  if (call === undefined) throw new Error("no rpc recorded");
  return call;
}

describe("teams ns wire 实参（docs §5 teams）", () => {
  it("listAgentTeams / listPresets 无参（{}）并归一返回", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "teams/listAgentTeams": [TEAM],
      "teams/listPresets": [{ id: "mychat-work", name: "通用工作", order: 1 }],
    });
    const teams = await api.listAgentTeams(kernel);
    expect(lastRpc(rpcCalls)).toMatchObject({ ns: "teams", method: "listAgentTeams", args: {} });
    expect(teams[0]?.id).toBe("team-1");
    const presets = await api.listTeamPresets(kernel);
    expect(lastRpc(rpcCalls)).toMatchObject({ ns: "teams", method: "listPresets", args: {} });
    expect(presets[0]).toMatchObject({ id: "mychat-work", name: "通用工作", order: 1 });
  });

  it("getAgentTeam/deleteAgentTeam/listLegacyMessages 用 {teamId}；putAgentTeam 用 {team}；getTaskboard 用 {rootSessionId}", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "teams/getAgentTeam": TEAM,
      "teams/putAgentTeam": { ...TEAM, updatedAt: "2026-01-02T00:00:00.000Z" },
      "teams/deleteAgentTeam": { deleted: true },
      "teams/listLegacyMessages": [
        { teamId: "legacy-1", seq: 1, role: "manager", content: "第一条", createdAt: "c" },
      ],
      "teams/getLegacyTeam": null,
      "teams/listLegacyTeams": [{ id: "legacy-1" }],
      "teams/getTaskboard": {
        available: false,
        reason: "session-not-live",
        sessionId: "sess-root-1",
        enabled: false,
        teamId: "team-1",
        config: TEAM,
        budget: null,
        taskCount: 0,
        tasks: [],
        members: [],
        memberPresets: [],
      },
    });
    expect((await api.getAgentTeam(kernel, "team-1"))?.id).toBe("team-1");
    expect(lastRpc(rpcCalls)).toMatchObject({ method: "getAgentTeam", args: { teamId: "team-1" } });

    const saved = await api.putAgentTeam(kernel, TEAM);
    expect(saved.updatedAt).toBe("2026-01-02T00:00:00.000Z");
    const putCall = lastRpc(rpcCalls);
    expect(putCall.args).toEqual({ team: TEAM });
    expect(Object.keys(putCall.args)).toEqual(["team"]);

    expect(await api.deleteAgentTeam(kernel, "team-1")).toBe(true);
    expect(lastRpc(rpcCalls)).toMatchObject({
      method: "deleteAgentTeam",
      args: { teamId: "team-1" },
    });

    const board = await api.getTaskboard(kernel, "sess-root-1");
    expect(lastRpc(rpcCalls)).toMatchObject({
      ns: "teams",
      method: "getTaskboard",
      args: { rootSessionId: "sess-root-1" },
    });
    expect(board.reason).toBe("session-not-live");
    expect(board.config?.id).toBe("team-1");

    const legacy = await api.listLegacyTeams(kernel);
    expect(lastRpc(rpcCalls)).toMatchObject({ method: "listLegacyTeams", args: {} });
    expect(legacy[0]?.id).toBe("legacy-1");
    expect(await api.getLegacyTeam(kernel, "legacy-1")).toBeNull();
    expect(lastRpc(rpcCalls)).toMatchObject({
      method: "getLegacyTeam",
      args: { teamId: "legacy-1" },
    });
    const messages = await api.listLegacyMessages(kernel, "legacy-1");
    expect(lastRpc(rpcCalls)).toMatchObject({
      method: "listLegacyMessages",
      args: { teamId: "legacy-1" },
    });
    expect(messages[0]?.content).toBe("第一条");
  });
});

describe("presets/usage 与 agentPresets 原生 ns", () => {
  it("getUsage 调 presets/usage {}；listAgentPresets 调 agentPresets/list {} 并接受 {presets} 形状", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "presets/usage": {
        generatedAt: "t",
        sessions: 0,
        totals: {},
        cacheHitRate: null,
        sessionList: [],
      },
      "agentPresets/list": { presets: [{ id: "mychat-work", isDefault: true, name: "通用" }] },
    });
    const usage = await api.getUsage(kernel);
    expect(lastRpc(rpcCalls)).toMatchObject({ ns: "presets", method: "usage", args: {} });
    expect(usage.sessions).toBe(0);
    const presets = await api.listAgentPresets(kernel);
    expect(lastRpc(rpcCalls)).toMatchObject({ ns: "agentPresets", method: "list", args: {} });
    expect(presets[0]).toMatchObject({ id: "mychat-work", isDefault: true });
  });

  it("readAgentPreset 调 agentPresets/read {agentPreset} 并归一只读 YAML", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "agentPresets/read": { agentPreset: "mychat-work", content: "- insert: x", name: "通用" },
    });
    const doc = await api.readAgentPreset(kernel, "mychat-work");
    expect(lastRpc(rpcCalls)).toEqual({
      ns: "agentPresets",
      method: "read",
      args: { agentPreset: "mychat-work" },
      signal: undefined,
    });
    expect(doc).toEqual({
      agentPreset: "mychat-work",
      content: "- insert: x",
      name: "通用",
      description: null,
    });
  });
});

describe("agentTeams / subagents 原生 ns wire 实参（typert 实测）", () => {
  it("setTeamEnabled → agentTeams/setEnabled {agentId, enabled}（lookup 参数 wire 名 agentId）", async () => {
    const { kernel, rpcCalls } = createRecorder({ "agentTeams/setEnabled": null });
    await api.setTeamEnabled(kernel, "sess-root-1", true);
    expect(lastRpc(rpcCalls)).toEqual({
      ns: "agentTeams",
      method: "setEnabled",
      args: { agentId: "sess-root-1", enabled: true },
      signal: undefined,
    });
  });

  it("interruptSubagent → subagents/interruptByUser {childSessionId} → {accepted:true}", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "subagents/interruptByUser": { accepted: true },
    });
    expect(await api.interruptSubagent(kernel, "child-1")).toBe(true);
    expect(lastRpc(rpcCalls)).toMatchObject({
      ns: "subagents",
      method: "interruptByUser",
      args: { childSessionId: "child-1" },
    });
  });

  it("promptSubagent → subagents/prompt {request:{requestId, childSessionId, delivery, content}} → {messageId}", async () => {
    const { kernel, rpcCalls } = createRecorder({ "subagents/prompt": { messageId: "msg-9" } });
    const id = await api.promptSubagent(kernel, {
      requestId: "req-1",
      childSessionId: "child-1",
      delivery: "steer",
      content: [{ type: "text", text: "继续" }],
    });
    expect(id).toBe("msg-9");
    expect(lastRpc(rpcCalls).args).toEqual({
      request: {
        requestId: "req-1",
        childSessionId: "child-1",
        delivery: "steer",
        content: [{ type: "text", text: "继续" }],
      },
    });
  });

  it("selectSubagentModel → subagents/selectModelByUser {request:{childSessionId, provider, model}}", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "subagents/selectModelByUser": { selected: { provider: "p", model: "m" } },
    });
    const selected = await api.selectSubagentModel(kernel, {
      childSessionId: "child-1",
      provider: "p",
      model: "m",
    });
    expect(selected).toEqual({ provider: "p", model: "m" });
    expect(lastRpc(rpcCalls)).toEqual({
      ns: "subagents",
      method: "selectModelByUser",
      args: { request: { childSessionId: "child-1", provider: "p", model: "m" } },
      signal: undefined,
    });
  });
});

describe("session 原生 ns wire 实参（typert 实测）", () => {
  it("listSessions → session/list {_request:{}}（docs §4 已登记）", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "session/list": { items: [{ sessionId: "s-1", running: true }] },
    });
    const rows = await api.listSessions(kernel);
    expect(lastRpc(rpcCalls)).toMatchObject({
      ns: "session",
      method: "list",
      args: { _request: {} },
    });
    expect(rows[0]).toMatchObject({ sessionId: "s-1", running: true });
  });

  it("createSession → session/create {request:{agentPreset}} → {sessionId, agentPreset}", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "session/create": { sessionId: "sess-new", agentPreset: "mychat-work" },
    });
    const created = await api.createSession(kernel, { agentPreset: "mychat-work" });
    expect(created).toEqual({ sessionId: "sess-new", agentPreset: "mychat-work" });
    expect(lastRpc(rpcCalls).args).toEqual({ request: { agentPreset: "mychat-work" } });
  });

  it("promptSession → session/prompt {request:{requestId, sessionId, mode, content:[text]}} → {accepted:true}", async () => {
    const { kernel, rpcCalls } = createRecorder({ "session/prompt": { accepted: true } });
    const ok = await api.promptSession(kernel, {
      requestId: "req-1",
      sessionId: "sess-root-1",
      mode: "queue",
      content: [{ type: "text", text: "启动指令" }],
    });
    expect(ok).toBe(true);
    expect(lastRpc(rpcCalls).args).toEqual({
      request: {
        requestId: "req-1",
        sessionId: "sess-root-1",
        mode: "queue",
        content: [{ type: "text", text: "启动指令" }],
      },
    });
  });

  it("readSessionState → session/state {request:{sessionId}}；readSessionProjections → session/projections {request:{sessionId}}", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "session/state": {
        cursor: 3,
        active: true,
        running: true,
        queue: [{ id: "q-1", placement: "queued", content: [{ type: "text", text: "待办" }] }],
        pendingInput: [],
      },
      "session/projections": {
        kind: "sequenced",
        asOfSeq: 3,
        values: {
          tokenUsage: {
            uncachedInputTokens: 1,
            outputTokens: 2,
            cacheReadTokens: 3,
            cacheWriteTokens: 4,
          },
        },
      },
    });
    const state = await api.readSessionState(kernel, "child-1");
    expect(lastRpc(rpcCalls)).toMatchObject({
      method: "state",
      args: { request: { sessionId: "child-1" } },
    });
    expect(state.running).toBe(true);
    expect(state.queue[0]?.text).toBe("待办");

    const projections = await api.readSessionProjections(kernel, "child-1");
    expect(lastRpc(rpcCalls)).toMatchObject({
      method: "projections",
      args: { request: { sessionId: "child-1" } },
    });
    expect(projections?.tokenUsage).toEqual({
      uncachedInputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
    });
  });

  it("readSessionEvents → session/events {request:{address, maxMessages}}（subagent 地址带 parentSessionId/childSessionId/mode）", async () => {
    const { kernel, rpcCalls } = createRecorder({
      "session/events": {
        cursor: 2,
        hasMore: false,
        records: [{ type: "event", event: { type: "user/message", seq: 1, time: 5, data: {} } }],
      },
    });
    const address = {
      kind: "subagent" as const,
      parentSessionId: "root-1",
      childSessionId: "child-1",
      mode: "continuable" as const,
    };
    const page = await api.readSessionEvents(kernel, address, { maxMessages: 100 });
    expect(lastRpc(rpcCalls)).toEqual({
      ns: "session",
      method: "events",
      args: { request: { address, maxMessages: 100 } },
      signal: undefined,
    });
    expect(page.records[0]?.type).toBe("user/message");
  });

  it("observeSessionEvents → stream session/observeEvent {request:{address}}（转交 AbortSignal；丢弃坏帧）", async () => {
    const { kernel, streamCalls } = createRecorder(
      {},
      {
        "session/observeEvent": [
          { type: "ready" },
          { type: "event", event: { type: "assistant/message", seq: 4, time: 9, data: {} } },
          { type: "nonsense" },
          { type: "event" },
        ],
      }
    );
    const controller = new AbortController();
    const frames = [];
    for await (const frame of api.observeSessionEvents(
      kernel,
      { kind: "session", sessionId: "root-1" },
      controller.signal
    )) {
      frames.push(frame);
    }
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0]).toMatchObject({
      ns: "session",
      method: "observeEvent",
      args: { request: { address: { kind: "session", sessionId: "root-1" } } },
    });
    expect(streamCalls[0]?.signal).toBe(controller.signal);
    expect(frames).toEqual([
      { ready: true },
      { event: { type: "assistant/message", seq: 4, time: 9, data: {} } },
    ]);
  });
});

describe("请求 id", () => {
  it("mintRequestId 带前缀且每次不同", () => {
    const a = api.mintRequestId("team-launch");
    const b = api.mintRequestId("team-launch");
    expect(a.startsWith("team-launch-")).toBe(true);
    expect(a).not.toBe(b);
  });
});
