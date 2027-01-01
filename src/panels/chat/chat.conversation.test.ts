// panels/chat/chat.conversation.test.ts — 会话流归约纯函数测试（node 环境）。
// 覆盖：follow 快照/事件帧、content 块映射（text/reasoning/tool-call/image/file）、隐藏注入、
//       工具调用与结果配对、assistant-stream 增量/基线、turn/end 错误、压缩、子代理、命令、投影、上下文用量。
import { describe, expect, it } from "vitest";
import { classifyLlmFailure } from "./logic";
import {
  applyAssistantStreamFrame,
  applyChunkToLive,
  applyDurableEvent,
  applyFollowFrame,
  applyProjectionFrame,
  computeContextUsage,
  createEmptyConversation,
  displayMessages,
  hiddenMessageCount,
  isSnapshotFrame,
  lastUserPromptText,
  liveMessageView,
  liveToolCalls,
  normalizeProjections,
  orphanToolCalls,
  toolCallArgsView,
  toolCallList,
  toolCallTitle,
  usageTone,
} from "./conversation";
import type { ConversationState, LiveStreamView } from "./types";

function snapshotState(): ConversationState {
  return applyFollowFrame(
    createEmptyConversation("s1"),
    {
      type: "snapshot",
      header: { id: "s1", cwd: "C:/w", agentPreset: "mychat-work", origin: "user" },
      projections: {
        asOfSeq: 5,
        values: {
          title: "演示会话",
          permissions: { currentValue: "ask" },
          tokenUsage: {
            uncachedInputTokens: 100,
            outputTokens: 50,
            cacheReadTokens: 20,
            cacheWriteTokens: 5,
          },
          contextPressure: { pressureTokens: 4000, projectedTokens: 4500, contextWindow: 8000 },
          modelSelection: {
            lastUsed: { provider: "deepseek", model: "deepseek-chat" },
            pending: null,
          },
        },
      },
      cursor: 5,
      records: [
        {
          type: "event",
          event: {
            type: "user/message",
            seq: 1,
            time: 100,
            data: {
              id: "m1",
              role: "user",
              content: [{ type: "text", text: "你好" }],
              source: { kind: "user", rpcId: "r1" },
            },
          },
        },
        {
          type: "event",
          event: {
            type: "user/message",
            seq: 2,
            time: 110,
            data: {
              content: [{ type: "text", text: "【长期记忆】…" }],
              source: { kind: "mychat-memory" },
            },
          },
        },
        {
          type: "event",
          event: {
            type: "assistant/message",
            seq: 3,
            time: 200,
            data: {
              turn: 1,
              step: 1,
              message: {
                id: "a1",
                role: "assistant",
                content: [
                  { type: "reasoning", text: "先想一想" },
                  { type: "text", text: "好的，我来看看。" },
                  { type: "tool-call", id: "c1", name: "pwsh", arguments: '{"command":"dir"}' },
                ],
              },
            },
          },
        },
        {
          type: "event",
          event: {
            type: "tool/call",
            seq: 4,
            time: 210,
            data: { turn: 1, step: 1, callId: "c1", name: "pwsh", arguments: '{"command":"dir"}' },
          },
        },
        {
          type: "event",
          event: {
            type: "tool/result",
            seq: 5,
            time: 260,
            data: {
              turn: 1,
              step: 1,
              message: {
                role: "tool",
                toolCallId: "c1",
                content: [{ type: "text", text: "file1\nfile2" }],
              },
            },
          },
        },
      ],
    },
    "s1"
  );
}

describe("follow 快照归约", () => {
  it("快照：header/投影/消息/隐藏注入/工具配对（result + 耗时）", () => {
    const state = snapshotState();
    expect(state.title).toBe("演示会话");
    expect(state.agentPreset).toBe("mychat-work");
    expect(state.cwd).toBe("C:/w");
    expect(state.projections.permissions).toBe("ask");
    expect(state.projections.modelSelection).toEqual({
      provider: "deepseek",
      model: "deepseek-chat",
      reasoningEffort: null,
    });
    expect(state.lastSeq).toBe(5);
    expect(hiddenMessageCount(state)).toBe(1);
    const visible = displayMessages(state);
    expect(visible.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(visible[0]?.id).toBe("m1");
    expect(visible[0]?.rpcId).toBe("r1");
    expect(visible[1]?.blocks.map((b) => b.type)).toEqual(["reasoning", "text", "tool-call"]);
    const tc = state.toolCalls["c1"];
    expect(tc).toMatchObject({
      name: "pwsh",
      arguments: '{"command":"dir"}',
      status: "success",
      result: "file1\nfile2",
      error: null,
    });
    expect(tc?.durationMs).toBe(50);
    expect(toolCallList(state).map((t) => t.id)).toEqual(["c1"]);
    expect(orphanToolCalls(state)).toEqual([]);
    const usage = computeContextUsage(state.projections);
    expect(usage.usedTokens).toBe(4500);
    expect(usage.percent).toBeCloseTo(56.3, 1);
    expect(usage.totalTokens).toBe(175);
    expect(usageTone(usage.percent)).toBe("ok");
    expect(usageTone(95)).toBe("danger");
    expect(usageTone(75)).toBe("warn");
    expect(usageTone(null)).toBe("neutral");
  });

  it("工具结果失败/被拒：status=error / denied，并写入 error 文本", () => {
    let s = snapshotState();
    s = applyDurableEvent(s, {
      type: "assistant/message",
      seq: 6,
      time: 300,
      data: {
        turn: 2,
        step: 1,
        message: {
          id: "a2",
          role: "assistant",
          content: [{ type: "tool-call", id: "c2", name: "fs", arguments: "{}" }],
        },
      },
    });
    s = applyDurableEvent(s, {
      type: "tool/call",
      seq: 7,
      time: 310,
      data: { turn: 2, step: 1, callId: "c2", name: "fs", arguments: "{}" },
    });
    s = applyDurableEvent(s, {
      type: "tool/result",
      seq: 8,
      time: 320,
      data: {
        turn: 2,
        step: 1,
        message: {
          role: "tool",
          toolCallId: "c2",
          isError: true,
          content: [{ type: "text", text: "user rejected" }],
        },
        error: { name: "ApprovalError", code: "APPROVAL_DENIED", reason: "user rejected" },
      },
    });
    expect(s.toolCalls["c2"]?.status).toBe("denied");
    expect(s.toolCalls["c2"]?.error).toBe("user rejected");
    expect(s.toolCalls["c2"]?.result).toBeNull();
    s = applyDurableEvent(s, {
      type: "tool/result",
      seq: 9,
      time: 330,
      data: {
        turn: 2,
        step: 1,
        message: {
          role: "tool",
          toolCallId: "c3",
          isError: true,
          content: [{ type: "text", text: "boom" }],
        },
      },
    });
    expect(s.toolCalls["c3"]?.status).toBe("error");
    // 没有助手块挂靠的工具结果 → 单独的工具消息进入消息流（tool-result 块）
    const visible = displayMessages(s);
    expect(visible.some((m) => m.role === "tool" && m.id === "tool-result-c3")).toBe(true);
  });

  it("工具调用无助手块挂靠时：进入 toolCalls 与 orphanToolCalls（轨迹/消息流兜底展示），不凭空造持久消息", () => {
    const s = applyDurableEvent(createEmptyConversation("s"), {
      type: "tool/call",
      seq: 1,
      time: 10,
      data: { callId: "cx", name: "web", arguments: "{}" },
    });
    expect(s.toolCalls["cx"]?.status).toBe("running");
    expect(displayMessages(s)).toEqual([]);
    expect(orphanToolCalls(s).map((t) => t.id)).toEqual(["cx"]);
    expect(s.toolCalls["cx"]?.name).toBe("web");
  });

  it("content 块映射：image / file / tool-addition 被忽略；空助手消息不显示", () => {
    let s = createEmptyConversation("s");
    s = applyDurableEvent(s, {
      type: "user/message",
      seq: 1,
      time: 1,
      data: {
        id: "u1",
        content: [
          { type: "text", text: "看图" },
          {
            type: "image",
            attachment: {
              attachmentId: "att1",
              mediaType: "image/png",
              bytes: 10,
              width: 1,
              height: 1,
              name: "a.png",
            },
          },
          { type: "file", attachment: { attachmentId: "att2", name: "doc.pdf", bytes: 20 } },
        ],
        source: { kind: "user" },
      },
    });
    const blocks = s.messages[0]?.blocks ?? [];
    expect(blocks.map((b) => b.type)).toEqual(["text", "image", "file"]);
    expect(blocks[1]).toMatchObject({
      type: "image",
      mediaType: "image/png",
      name: "a.png",
      attachmentId: "att1",
      data: null,
    });
    expect(blocks[2]).toMatchObject({
      type: "file",
      name: "doc.pdf",
      bytes: 20,
      attachmentId: "att2",
    });
    const before = s.messages.length;
    s = applyDurableEvent(s, {
      type: "assistant/message",
      seq: 2,
      time: 2,
      data: {
        turn: 1,
        step: 1,
        message: {
          id: "empty",
          role: "assistant",
          content: [{ type: "tool-addition", toolName: "x" }],
        },
      },
    });
    expect(s.messages.length).toBe(before);
  });

  it("事件帧：session/title、permission/preset、model/selection、agent-preset/selected、turn/start|end error", () => {
    let s = snapshotState();
    s = applyFollowFrame(s, {
      type: "event",
      event: { type: "session/title", seq: 6, time: 1, data: { title: "新标题" } },
    });
    expect(s.title).toBe("新标题");
    expect(s.projections.title).toBe("新标题");
    s = applyFollowFrame(s, {
      type: "event",
      event: { type: "permission/preset", seq: 7, time: 2, data: { preset: "auto" } },
    });
    expect(s.projections.permissions).toBe("auto");
    s = applyFollowFrame(s, {
      type: "event",
      event: {
        type: "model/selection",
        seq: 8,
        time: 3,
        data: { provider: "openai", model: "gpt-x", reasoningEffort: "high" },
      },
    });
    expect(s.projections.modelSelection).toEqual({
      provider: "openai",
      model: "gpt-x",
      reasoningEffort: "high",
    });
    s = applyFollowFrame(s, {
      type: "event",
      event: { type: "agent-preset/selected", seq: 9, time: 4, data: { agentPreset: "chat" } },
    });
    expect(s.agentPreset).toBe("chat");
    s = applyFollowFrame(s, {
      type: "event",
      event: { type: "turn/start", seq: 10, time: 5, data: { turn: 2 } },
    });
    expect(s.running).toBe(true);
    s = applyFollowFrame(s, {
      type: "event",
      event: {
        type: "turn/end",
        seq: 11,
        time: 6,
        data: {
          turn: 2,
          reason: { kind: "error", error: { code: "NO_MODEL", message: "没有默认模型" } },
        },
      },
    });
    expect(s.running).toBe(false);
    expect(s.turnError).toEqual({ code: "NO_MODEL", message: "没有默认模型" });
    expect(classifyLlmFailure(s.turnError).key).toBe("NO_MODEL");
    s = applyDurableEvent(s, {
      type: "turn/end",
      seq: 12,
      time: 7,
      data: { turn: 3, reason: { kind: "completed" } },
    });
    expect(s.turnError).toBeNull();
    expect(classifyLlmFailure({ code: "SCHEMA_TOO_NEW", message: "x" }).readOnly).toBe(true);
  });

  it("isSnapshotFrame / 未知帧与未知事件被忽略", () => {
    expect(isSnapshotFrame({ type: "snapshot" })).toBe(true);
    expect(isSnapshotFrame({ type: "event" })).toBe(false);
    const s = snapshotState();
    expect(applyFollowFrame(s, { type: "weird" })).toBe(s);
    expect(applyDurableEvent(s, { type: "unknown/thing", seq: 99, time: 1, data: {} })).toBe(s);
    expect(applyDurableEvent(s, null)).toBe(s);
    expect(
      applyFollowFrame(s, {
        type: "event",
        event: {
          type: "compaction/prune",
          seq: 6,
          time: 9,
          data: { shadowedSeqs: [1, 2, 3], shadowedTokenCount: 1234 },
        },
      }).compactions
    ).toEqual([
      {
        kind: "prune",
        id: "prune-6",
        seq: 6,
        state: "done",
        summary: "",
        shadowedCount: 3,
        shadowedTokens: 1234,
        error: null,
        model: null,
      },
    ]);
  });
});

describe("assistant-stream 实时增量", () => {
  function startLive(): ConversationState {
    let s = createEmptyConversation("s");
    s = applyAssistantStreamFrame(s, {
      type: "start",
      attemptId: "att-1",
      turn: 1,
      step: 1,
      startedAfterSeq: 0,
    });
    return s;
  }

  it("text-delta / reasoning-delta / tool-call-delta 增量拼接；end 收尾清空", () => {
    let s = startLive();
    s = applyAssistantStreamFrame(s, {
      type: "chunk",
      attemptId: "att-1",
      index: 0,
      chunk: { type: "block-start", index: 0, blockType: "reasoning" },
    });
    s = applyAssistantStreamFrame(s, {
      type: "chunk",
      attemptId: "att-1",
      index: 1,
      chunk: { type: "reasoning-delta", index: 0, text: "思" },
    });
    s = applyAssistantStreamFrame(s, {
      type: "chunk",
      attemptId: "att-1",
      index: 2,
      chunk: { type: "reasoning-delta", index: 0, text: "考" },
    });
    s = applyAssistantStreamFrame(s, {
      type: "chunk",
      attemptId: "att-1",
      index: 3,
      chunk: { type: "block-start", index: 1, blockType: "text" },
    });
    s = applyAssistantStreamFrame(s, {
      type: "chunk",
      attemptId: "att-1",
      index: 4,
      chunk: { type: "text-delta", index: 1, text: "你" },
    });
    let live = liveMessageView(s);
    expect(live?.streaming).toBe(true);
    expect(live?.role).toBe("assistant");
    expect(live?.blocks).toEqual([
      { type: "reasoning", text: "思考" },
      { type: "text", text: "你" },
    ]);
    s = applyAssistantStreamFrame(s, {
      type: "chunk",
      attemptId: "att-1",
      index: 5,
      chunk: { type: "text-delta", index: 1, text: "好" },
    });
    s = applyAssistantStreamFrame(s, {
      type: "chunk",
      attemptId: "att-1",
      index: 6,
      chunk: {
        type: "tool-call-delta",
        index: 2,
        id: "c1",
        name: "pwsh",
        argumentsDelta: '{"command":',
      },
    });
    s = applyAssistantStreamFrame(s, {
      type: "chunk",
      attemptId: "att-1",
      index: 7,
      chunk: { type: "tool-call-delta", index: 2, id: "c1", argumentsDelta: '"dir"}' },
    });
    live = liveMessageView(s);
    expect(live?.blocks[1]).toEqual({ type: "text", text: "你好" });
    const liveCalls = liveToolCalls(s.live);
    expect(liveCalls["c1"]).toMatchObject({
      name: "pwsh",
      arguments: '{"command":"dir"}',
      status: "running",
    });
    expect(displayMessages(s).at(-1)?.streaming).toBe(true);
    // 其它 attemptId 的帧被忽略
    expect(
      applyAssistantStreamFrame(s, {
        type: "chunk",
        attemptId: "other",
        chunk: { type: "text-delta", index: 1, text: "x" },
      })
    ).toBe(s);
    s = applyAssistantStreamFrame(s, { type: "end", attemptId: "att-1" });
    expect(s.live).toBeNull();
    expect(liveMessageView(s)).toBeNull();
  });

  it("block-end 用最终块覆盖；重复 block-start 不重建已有文本", () => {
    const live: LiveStreamView = {
      attemptId: "a",
      turn: 1,
      step: 1,
      startedAfterSeq: 0,
      blocks: [],
      ended: false,
    };
    let next = applyChunkToLive(live, { type: "block-start", index: 0, blockType: "text" });
    next = applyChunkToLive(next, { type: "text-delta", index: 0, text: "临时" });
    next = applyChunkToLive(next, {
      type: "block-end",
      index: 0,
      block: { type: "text", text: "最终文本" },
    });
    expect(next.blocks[0]).toMatchObject({ kind: "text", text: "最终文本" });
    next = applyChunkToLive(next, {
      type: "block-end",
      index: 1,
      block: { type: "tool-call", id: "t9", name: "read", arguments: "{}" },
    });
    expect(next.blocks[1]).toMatchObject({
      kind: "tool-call",
      id: "t9",
      name: "read",
      arguments: "{}",
    });
    expect(applyChunkToLive(next, { type: "usage", usage: {} })).toBe(next);
  });

  it("快照的 assistantStream 基线重放出活动流；持久 assistant/message 到达后清空活动流", () => {
    let s = applyFollowFrame(createEmptyConversation("s"), {
      type: "snapshot",
      header: { id: "s" },
      projections: { values: {} },
      cursor: 2,
      records: [],
      assistantStream: {
        revision: 3,
        activeAttempt: {
          attemptId: "att-9",
          turn: 1,
          step: 1,
          startedAfterSeq: 2,
          stream: [
            { time: 1, chunk: { type: "block-start", index: 0, blockType: "text" } },
            { time: 2, chunk: { type: "text-delta", index: 0, text: "续写" } },
          ],
        },
      },
    });
    expect(liveMessageView(s)?.blocks).toEqual([{ type: "text", text: "续写" }]);
    s = applyDurableEvent(s, {
      type: "assistant/message",
      seq: 3,
      time: 10,
      data: {
        turn: 1,
        step: 1,
        message: { id: "a1", role: "assistant", content: [{ type: "text", text: "续写完成" }] },
      },
    });
    expect(s.live).toBeNull();
    expect(displayMessages(s).map((m) => m.role)).toEqual(["assistant"]);
    expect(displayMessages(s)[0]?.streaming).toBe(false);
  });
});

describe("压缩 / 子代理 / 命令 / 投影帧", () => {
  it("compaction start→summary→end 归并成一条记录；失败带 error", () => {
    let s = createEmptyConversation("s");
    s = applyDurableEvent(s, {
      type: "compaction/start",
      seq: 1,
      time: 1,
      data: { compactionId: "cp1", turn: 2 },
    });
    expect(s.compactions[0]).toMatchObject({ kind: "compaction", id: "cp1", state: "running" });
    s = applyDurableEvent(s, {
      type: "compaction/summary",
      seq: 2,
      time: 2,
      data: {
        compactionId: "cp1",
        summary: [{ type: "text", text: "之前讨论了部署" }],
        shadowedSeqs: [1, 2, 3, 4],
        shadowedTokenCount: 900,
        provider: "deepseek",
        model: "deepseek-chat",
      },
    });
    expect(s.compactions).toHaveLength(1);
    expect(s.compactions[0]).toMatchObject({
      summary: "之前讨论了部署",
      shadowedCount: 4,
      shadowedTokens: 900,
      model: "deepseek/deepseek-chat",
    });
    s = applyDurableEvent(s, {
      type: "compaction/end",
      seq: 3,
      time: 3,
      data: { compactionId: "cp1" },
    });
    expect(s.compactions[0]?.state).toBe("done");
    s = applyDurableEvent(s, {
      type: "compaction/start",
      seq: 4,
      time: 4,
      data: { compactionId: "cp2" },
    });
    s = applyDurableEvent(s, {
      type: "compaction/end",
      seq: 5,
      time: 5,
      data: { compactionId: "cp2", error: "超时" },
    });
    expect(s.compactions.find((c) => c.id === "cp2")).toMatchObject({
      state: "error",
      error: "超时",
    });
  });

  it("子代理：subagent/descriptor + tool-workflow/agent-start|end 归并", () => {
    let s = createEmptyConversation("s");
    s = applyDurableEvent(s, {
      type: "subagent/descriptor",
      seq: 1,
      time: 10,
      data: {
        version: 1,
        childId: "child-1",
        childCreatedAt: 10,
        mode: "continuable",
        label: "代码审查",
        agentProvider: "deepseek",
        agentModel: "deepseek-chat",
      },
    });
    expect(s.subagents).toEqual([
      {
        childId: "child-1",
        label: "代码审查",
        mode: "continuable",
        provider: "deepseek",
        model: "deepseek-chat",
        seq: 1,
        time: 10,
        state: "unknown",
      },
    ]);
    s = applyDurableEvent(s, {
      type: "tool-workflow/agent-start",
      seq: 2,
      time: 11,
      data: { runId: "r", seq: 1, label: "并行子任务", childId: "child-2" },
    });
    expect(s.subagents.find((x) => x.childId === "child-2")).toMatchObject({
      label: "并行子任务",
      state: "running",
    });
    s = applyDurableEvent(s, {
      type: "tool-workflow/agent-end",
      seq: 3,
      time: 12,
      data: { childId: "child-2", outcome: "completed" },
    });
    expect(s.subagents.find((x) => x.childId === "child-2")?.state).toBe("completed");
    expect(s.subagents.find((x) => x.childId === "child-1")?.label).toBe("代码审查");
  });

  it("命令：command/run + command/done → 记录 + 命令消息（错误带 error）", () => {
    let s = createEmptyConversation("s");
    s = applyDurableEvent(s, {
      type: "command/run",
      seq: 1,
      time: 1,
      data: { commandId: "cmd1", name: "compact", args: "", source: { kind: "user" } },
    });
    expect(s.commands[0]).toMatchObject({ id: "cmd1", name: "compact", status: "running" });
    s = applyDurableEvent(s, {
      type: "command/done",
      seq: 2,
      time: 2,
      data: { commandId: "cmd1", kind: "success", text: "已压缩" },
    });
    expect(s.commands[0]).toMatchObject({ status: "success", text: "已压缩" });
    const visible = displayMessages(s);
    expect(visible[0]).toMatchObject({ role: "command", id: "command-cmd1" });
    expect(visible[0]?.blocks).toEqual([{ type: "text", text: "已压缩" }]);
    s = applyDurableEvent(s, {
      type: "command/done",
      seq: 3,
      time: 3,
      data: { commandId: "cmd2", kind: "error", text: "未知命令" },
    });
    expect(displayMessages(s).find((m) => m.id === "command-cmd2")?.error).toBe("未知命令");
  });

  it("observeProjections 帧：changes 更新 title/tokenUsage/contextPressure/permissions/modelSelection", () => {
    let s = snapshotState();
    s = applyProjectionFrame(s, {
      type: "projection",
      seq: 6,
      changes: [
        { key: "title", val: "改名了" },
        { key: "permissions", val: { currentValue: "readonly" } },
        {
          key: "modelSelection",
          val: { lastUsed: null, pending: { provider: "p", model: "m", reasoningEffort: "low" } },
        },
        {
          key: "tokenUsage",
          val: { uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 },
        },
        { key: "contextPressure", val: { projectedTokens: 7900, contextWindow: 8000 } },
      ],
    });
    expect(s.title).toBe("改名了");
    expect(s.projections.permissions).toBe("readonly");
    expect(s.projections.modelSelection).toEqual({
      provider: "p",
      model: "m",
      reasoningEffort: "low",
    });
    expect(s.projections.tokenUsage.totalTokens).toBe(10);
    expect(computeContextUsage(s.projections).percent).toBeCloseTo(98.8, 1);
    expect(computeContextUsage(s.projections).usedTokens).toBe(7900);
    expect(applyProjectionFrame(s, { type: "ready" })).toBe(s);
    expect(normalizeProjections({ agentPreset: "chat", permissions: "auto" })).toMatchObject({
      agentPreset: "chat",
      permissions: "auto",
    });
  });
});

describe("消息选择器与工具参数", () => {
  it("lastUserPromptText 取最后一条可见人类消息文本（跳过隐藏注入）", () => {
    const s = snapshotState();
    expect(lastUserPromptText(s.messages)).toBe("你好");
    expect(lastUserPromptText([])).toBeNull();
    const onlyHidden = [s.messages[1] as NonNullable<(typeof s.messages)[number]>];
    expect(lastUserPromptText(onlyHidden)).toBeNull();
  });

  it("toolCallTitle 从常见参数键取摘要；toolCallArgsView 宽容解析", () => {
    expect(toolCallTitle("pwsh", '{"command":"npm test"}')).toBe("npm test");
    expect(toolCallTitle("read", '{"file_path":"C:/a/b.ts"}')).toBe("C:/a/b.ts");
    expect(toolCallTitle("x", "not json")).toBeUndefined();
    expect(toolCallArgsView('{"a":1}')).toEqual({ a: 1 });
    expect(toolCallArgsView("raw text")).toEqual({ raw: "raw text" });
    expect(toolCallArgsView("")).toBeUndefined();
  });
});
