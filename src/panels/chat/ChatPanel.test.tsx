// @vitest-environment jsdom
// panels/chat/ChatPanel.test.tsx — 聊天面板组件集成测试（W8-A）。
// 覆盖：内核降级占位、booting 三态、会话列表（置顶/归档/项目/重命名/legacy）、follow 快照渲染、
//       assistant-stream 流式增量、发送（新会话/失败错误码 UI）、审批卡/提问卡回执、工具调用卡、
//       选择器（模型/思考强度/权限/预设）、@ 引用 / slash 命令、轨迹抽屉与上下文用量、会话搜索与高亮、
//       消息动作（复制/朗读/翻译/收藏/重新生成/分叉/编辑）、导出、附件、i18n 回退。
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { JsonObject, JsonValue } from "@/kernel/types";
import { createMockKernel, type MockKernel, type MockStreamSpec } from "@/test/mockKernel";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { deferred } from "@/test/helpers";
import { clearReferenceSourcesForTests, referenceRegistry } from "@/shell/paletteReferences";
import { paletteRegistry } from "@/shell/paletteRegistry";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import ChatPanel from "./index";

type Handler = (args: JsonObject) => JsonValue | Promise<JsonValue>;

function asRecord(value: JsonValue | undefined): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

const DEFAULT_SESSIONS: JsonValue = {
  items: [
    {
      sessionId: "s1",
      updatedAt: 300,
      cwd: "C:/w",
      projections: { values: { title: "演示会话" } },
    },
    {
      sessionId: "s2",
      updatedAt: 200,
      cwd: "C:/w",
      projections: { values: { title: "第二个会话" } },
    },
  ],
};

const DEFAULT_ROUTES: JsonValue = {
  routes: [
    {
      routeId: "deepseek",
      displayName: "DeepSeek",
      enabled: true,
      models: [
        {
          id: "deepseek-chat",
          name: "DeepSeek Chat",
          reasoningEfforts: { low: "low", high: "high" },
        },
        { id: "deepseek-reasoner", name: "DeepSeek Reasoner" },
      ],
    },
  ],
  templateProviderId: "mychat-llm-template",
};

const DEFAULT_CATALOG: JsonValue = {
  options: [
    { value: "ask", name: "询问" },
    { value: "auto", name: "自动" },
  ],
  defaultOptions: [],
  defaultPreset: "ask",
};

const DEFAULT_PRESETS: JsonValue = {
  presets: [
    { id: "mychat-work", name: "通用助手", isDefault: true },
    { id: "chat", name: "轻量纯聊", isDefault: false },
  ],
};

function makeSnapshot(
  sessionId: string,
  opts: { withTools?: boolean; extraRecords?: JsonValue[] } = {}
): JsonValue {
  const records: JsonValue[] = [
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
        type: "assistant/message",
        seq: 2,
        time: 200,
        data: {
          turn: 1,
          step: 1,
          message: {
            id: "a1",
            role: "assistant",
            content:
              opts.withTools === true
                ? [
                    { type: "text", text: "回复内容" },
                    { type: "tool-call", id: "c1", name: "pwsh", arguments: '{"command":"dir"}' },
                  ]
                : [{ type: "text", text: "回复内容" }],
          },
        },
      },
    },
  ];
  if (opts.withTools === true) {
    records.push(
      {
        type: "event",
        event: {
          type: "tool/call",
          seq: 3,
          time: 210,
          data: { turn: 1, step: 1, callId: "c1", name: "pwsh", arguments: '{"command":"dir"}' },
        },
      },
      {
        type: "event",
        event: {
          type: "tool/result",
          seq: 4,
          time: 260,
          data: {
            turn: 1,
            step: 1,
            message: {
              role: "tool",
              toolCallId: "c1",
              content: [{ type: "text", text: "dir-output" }],
            },
          },
        },
      }
    );
  }
  if (opts.extraRecords !== undefined) records.push(...opts.extraRecords);
  return {
    type: "snapshot",
    header: { id: sessionId, cwd: "C:/w", agentPreset: "mychat-work" },
    projections: {
      asOfSeq: 5,
      values: {
        title: "演示会话",
        permissions: { currentValue: "ask" },
        tokenUsage: {
          uncachedInputTokens: 4500,
          outputTokens: 300,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        contextPressure: { pressureTokens: 4500, projectedTokens: 4500, contextWindow: 8000 },
        modelSelection: {
          lastUsed: { provider: "deepseek", model: "deepseek-chat" },
          pending: null,
        },
      },
    },
    cursor: 5,
    records,
  };
}

interface SetupOptions {
  rpc?: Record<string, Handler>;
  follow?: MockStreamSpec;
  searchStream?: MockStreamSpec;
  commands?: JsonValue;
  records?: JsonValue;
  sessions?: JsonValue;
  host?: MockHost;
  params?: string;
  locale?: "zh-CN" | "en";
  mockState?: "starting" | "ready";
}

function setup(opts: SetupOptions = {}) {
  const answered: JsonValue[] = [];
  const handlers: Record<string, Handler> = {
    "session/list": () => opts.sessions ?? DEFAULT_SESSIONS,
    "session/create": () => ({ sessionId: "s-new", agentPreset: "mychat-work" }),
    "session/rename": (args) => ({
      title: String(asRecord(args["request"])["title"] ?? ""),
      seq: 9,
    }),
    "session/fork": () => ({ sessionId: "s-fork" }),
    "session/selectModel": (args) => {
      const req = asRecord(args["request"]);
      const effort = req["reasoningEffort"];
      return {
        selected: {
          provider: String(req["provider"] ?? ""),
          model: String(req["model"] ?? ""),
          ...(typeof effort === "string" ? { reasoningEffort: effort } : {}),
        },
      };
    },
    "session/prompt": () => ({ accepted: true }),
    "session/cancel": () => ({ accepted: true }),
    "$events/result": (args) => {
      answered.push(args);
      return { ok: true };
    },
    "chat/listConversations": () => opts.records ?? [],
    "chat/listProjects": () => [],
    "chat/getGlobal": () => ({
      schemaVersion: 1,
      active: { work: null, chat: null },
      pinnedOrder: [],
      archivedOrder: [],
    }),
    "chat/putConversation": () => ({ id: "s1" }),
    "chat/pinConversation": () => ({ id: "s2", pinned: true }),
    "chat/archiveConversation": () => ({ id: "s3", archived: true }),
    "chat/setConversationProject": () => ({ id: "s2", project: null }),
    "chat/setActiveConversation": () => ({ ok: true }),
    "chat/listBookmarksBySession": () => [],
    "chat/setBookmark": (args) => ({ bookmarked: args["bookmarked"] === true }),
    "commands/list": () => opts.commands ?? [],
    "commands/execute": () => ({ commandId: "cmd-1", result: { kind: "success", text: "已压缩" } }),
    "subagents/interruptByUser": () => ({ accepted: true }),
    "translate/translate": () => ({
      engine: "auxiliary",
      targetLang: "en",
      text: "译文内容",
      chunks: 1,
      elapsedMs: 3,
    }),
    "mcpPolicy/evaluateTool": () => ({
      isMcp: true,
      serverName: "fs",
      serverId: "srv-1",
      tool: "read_file",
      decision: "ask",
    }),
    "mcpPolicy/grantTool": () => ({ serverId: "srv-1", tool: "read_file" }),
    "providers/routes.list": () => DEFAULT_ROUTES,
    "providers/defaults.get": () => ({
      defaults: { defaultRoute: "deepseek", defaultModel: "deepseek-chat" },
    }),
    "llm/listProviders": () => [{ id: "deepseek", name: "DeepSeek" }],
    "permissionPresets/catalog": () => DEFAULT_CATALOG,
    "permissionPresets/set": (args) => ({
      currentValue: String(asRecord(args["request"])["preset"] ?? ""),
    }),
    "agentPresets/list": () => DEFAULT_PRESETS,
    ...opts.rpc,
  };
  const follow: MockStreamSpec =
    opts.follow ??
    ((args) => {
      const req = asRecord(args["request"]);
      const address = asRecord(req["address"]);
      const sessionId = typeof address["sessionId"] === "string" ? address["sessionId"] : "s1";
      return (async function* () {
        yield makeSnapshot(sessionId);
      })();
    });
  const streams: Record<string, MockStreamSpec> = {
    "session/follow": follow,
    "session/observeProjections": [],
    ...(opts.searchStream !== undefined ? { "session/searchStream": opts.searchStream } : {}),
  };
  const mock: MockKernel = createMockKernel(
    opts.mockState === "starting"
      ? { info: { state: "starting" }, rpc: handlers, streams }
      : { rpc: handlers, streams }
  );
  const mockHost = opts.host ?? createMockHost();
  const navigate = vi.fn();
  const events: PanelEventBus = {
    on: () => () => undefined,
    off: () => undefined,
    emit: () => undefined,
  };
  const i18n: PanelI18n = { locale: opts.locale ?? "zh-CN", t: (key) => key };
  const props: PanelProps = {
    panelId: "chat",
    params: new URLSearchParams(opts.params ?? ""),
    navigate,
    host: mockHost.host,
    kernel: mock.client,
    i18n,
    events,
  };
  const view = render(<ChatPanel {...props} />);
  return { mock, mockHost, navigate, answered, view, props };
}

async function emitReadyAndWaterfall(
  mock: MockKernel,
  event: string,
  eventId: string,
  request: JsonObject
): Promise<void> {
  await act(async () => {
    mock.emit({ kind: "ready", clientId: "cli-7", host: { home: "h" }, generation: 1 });
    await Promise.resolve();
  });
  await act(async () => {
    mock.emitWaterfall(event, eventId, "agent-1", request);
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  clearReferenceSourcesForTests();
  vi.restoreAllMocks();
});

describe("三态与内核降级", () => {
  it("内核未就绪 → 占位不崩；恢复 ready 后自动加载会话", async () => {
    const { mock } = setup({ mockState: "starting" });
    expect(screen.getByTestId("chat-kernel-unavailable").getAttribute("data-state")).toBe(
      "connecting"
    );
    expect(screen.queryByTestId("chat-sidebar")).toBeNull();
    await act(async () => {
      mock.setState("ready");
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("chat-sidebar")).toBeTruthy());
    expect(screen.getByTestId("chat-conv-s1")).toBeTruthy();
  });

  it("booting：加载中 → 就绪（三态之一 loading）", async () => {
    const gate = deferred<JsonValue>();
    let calls = 0;
    const {} = setup({
      rpc: {
        "session/list": () => {
          calls += 1;
          return calls === 1 ? gate.promise : DEFAULT_SESSIONS;
        },
      },
    });
    expect(screen.getByTestId("chat-boot-loading")).toBeTruthy();
    await act(async () => {
      gate.resolve(DEFAULT_SESSIONS);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("chat-sidebar")).toBeTruthy());
  });

  it("booting 失败 → 错误态 + 重试恢复", async () => {
    let fail = true;
    const { mock } = setup({
      rpc: {
        "session/list": () => {
          if (fail)
            throw Object.assign(new Error("存储不可用"), { code: "chat/storage-unavailable" });
          return DEFAULT_SESSIONS;
        },
      },
    });
    await waitFor(() => expect(screen.getByTestId("chat-boot-error")).toBeTruthy());
    fail = false;
    fireEvent.click(screen.getByTestId("chat-boot-retry"));
    await waitFor(() => expect(screen.getByTestId("chat-sidebar")).toBeTruthy());
    expect(mock.calls.filter((c) => c.method === "list").length).toBeGreaterThanOrEqual(2);
  });
});

describe("会话列表", () => {
  it("合并 chat 元数据：置顶优先、归档默认隐藏可切换、legacy 标记、项目筛选", async () => {
    setup({
      sessions: {
        items: [
          {
            sessionId: "mc-work-1",
            updatedAt: 100,
            cwd: "C:/w",
            projections: { values: { title: "迁移会话" } },
          },
          {
            sessionId: "s2",
            updatedAt: 200,
            cwd: "C:/w",
            projections: { values: { title: "普通会话" } },
          },
          {
            sessionId: "s3",
            updatedAt: 300,
            cwd: "C:/w",
            projections: { values: { title: "归档会话" } },
          },
        ],
      },
      records: [
        { id: "s2", title: "置顶会话", pinned: true, project: "工作" },
        { id: "s3", title: "归档会话", archived: true },
      ],
    });
    await waitFor(() => expect(screen.getByTestId("chat-sidebar")).toBeTruthy());
    const list = screen.getByTestId("chat-conv-list");
    const items = within(list).getAllByRole("listitem");
    expect(items.map((el) => el.getAttribute("data-testid"))).toEqual([
      "chat-conv-s2",
      "chat-conv-mc-work-1",
    ]);
    expect(within(screen.getByTestId("chat-conv-s2")).getByText("置顶会话")).toBeTruthy();
    expect(screen.getAllByTestId("chat-legacy-badge").length).toBe(1);
    expect(screen.queryByTestId("chat-conv-s3")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-show-archived"));
    expect(screen.getByTestId("chat-conv-s3")).toBeTruthy();
    fireEvent.change(screen.getByTestId("chat-project-filter"), { target: { value: "工作" } });
    expect(screen.queryByTestId("chat-conv-mc-work-1")).toBeNull();
    expect(screen.getByTestId("chat-conv-s2")).toBeTruthy();
    fireEvent.change(screen.getByTestId("chat-conv-filter"), { target: { value: "不存在" } });
    expect(screen.getByTestId("chat-conv-empty")).toBeTruthy();
  });

  it("列表操作：置顶/归档/重命名/项目均调真实端点并刷新", async () => {
    const { mock } = setup({ records: [{ id: "s2", title: "第二个会话", project: "工作" }] });
    await waitFor(() => expect(screen.getByTestId("chat-conv-s2")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-pin-s2"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "pinConversation")).toBe(true));
    expect(mock.calls.find((c) => c.method === "pinConversation")?.args).toEqual({
      sessionId: "s2",
      pinned: true,
    });
    fireEvent.click(screen.getByTestId("chat-archive-s2"));
    await waitFor(() =>
      expect(mock.calls.some((c) => c.method === "archiveConversation")).toBe(true)
    );
    fireEvent.click(screen.getByTestId("chat-rename-s2"));
    const input = screen.getByTestId("chat-rename-input");
    fireEvent.change(input, { target: { value: "改名后的会话" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    await waitFor(() => expect(mock.calls.some((c) => c.method === "rename")).toBe(true));
    expect(mock.calls.find((c) => c.method === "rename")?.args).toEqual({
      request: { sessionId: "s2", title: "改名后的会话" },
    });
    fireEvent.change(screen.getByTestId("chat-project-s2"), { target: { value: "工作" } });
    await waitFor(() =>
      expect(mock.calls.some((c) => c.method === "setConversationProject")).toBe(true)
    );
    expect(mock.calls.find((c) => c.method === "setConversationProject")?.args).toEqual({
      sessionId: "s2",
      project: "工作",
    });
  });
});

describe("会话打开与消息流", () => {
  it("点击会话 → follow（activate）快照渲染 text/reasoning/image/file 与隐藏注入计数", async () => {
    const snapshot = makeSnapshot("s1", {
      extraRecords: [
        {
          type: "event",
          event: {
            type: "user/message",
            seq: 5,
            time: 300,
            data: {
              content: [{ type: "text", text: "【长期记忆】" }],
              source: { kind: "mychat-memory" },
            },
          },
        },
        {
          type: "event",
          event: {
            type: "user/message",
            seq: 6,
            time: 310,
            data: {
              id: "m-img",
              content: [
                { type: "text", text: "看图" },
                {
                  type: "image",
                  attachment: {
                    attachmentId: "att1",
                    mediaType: "image/png",
                    bytes: 3,
                    width: 1,
                    height: 1,
                    name: "a.png",
                  },
                },
                { type: "file", attachment: { attachmentId: "att2", name: "doc.pdf", bytes: 9 } },
              ],
              source: { kind: "user" },
            },
          },
        },
      ],
    });
    const { mock } = setup({
      follow: async function* () {
        yield snapshot;
      },
    });
    await waitFor(() => expect(screen.getByTestId("chat-conv-s1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-open-s1"));
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    expect(mock.streamCalls[0]).toEqual({
      ns: "session",
      method: "follow",
      args: {
        request: {
          address: { kind: "session", sessionId: "s1" },
          assistantStream: true,
          activate: true,
        },
      },
    });
    expect(screen.getByTestId("chat-header-title").textContent).toBe("演示会话");
    expect(screen.getAllByTestId("chat-msg-user").length).toBe(2);
    expect(screen.getByTestId("chat-msg-assistant").textContent).toContain("回复内容");
    expect(screen.getByTestId("chat-image-block").textContent).toContain("a.png");
    expect(screen.getByTestId("chat-file-block").textContent).toContain("doc.pdf");
    expect(screen.getByTestId("chat-hidden-count").textContent).toContain("1");
    expect(screen.getByTestId("chat-context-meter")).toBeTruthy();
    expect(screen.getByTestId("chat-context-percent").textContent).toBe("56.3%");
  });

  it("assistant-stream 流式增量：text-delta 逐段出现，持久消息落地后替换", async () => {
    const gate1 = deferred();
    const gate2 = deferred();
    const follow = async function* (): AsyncGenerator<JsonValue> {
      yield {
        type: "snapshot",
        header: { id: "s1" },
        projections: { values: { title: "流式" } },
        cursor: 1,
        records: [],
      };
      yield {
        type: "assistant-stream",
        frame: { type: "start", attemptId: "att-1", turn: 1, step: 1, startedAfterSeq: 1 },
      };
      await gate1.promise;
      yield {
        type: "assistant-stream",
        frame: {
          type: "chunk",
          attemptId: "att-1",
          chunk: { type: "block-start", index: 0, blockType: "text" },
        },
      };
      yield {
        type: "assistant-stream",
        frame: {
          type: "chunk",
          attemptId: "att-1",
          chunk: { type: "text-delta", index: 0, text: "你" },
        },
      };
      await gate2.promise;
      yield {
        type: "assistant-stream",
        frame: {
          type: "chunk",
          attemptId: "att-1",
          chunk: { type: "text-delta", index: 0, text: "好呀" },
        },
      };
      yield {
        type: "event",
        event: {
          type: "assistant/message",
          seq: 2,
          time: 500,
          data: {
            turn: 1,
            step: 1,
            message: { id: "a1", role: "assistant", content: [{ type: "text", text: "你好呀" }] },
          },
        },
      };
      yield { type: "assistant-stream", frame: { type: "end", attemptId: "att-1" } };
    };
    setup({ params: "conv=s1", follow });
    // 快照到达（空记录）→ 会话就绪（加载态消失）；此时 live 尚无内容
    await waitFor(() => expect(screen.queryByTestId("chat-conv-loading")).toBeNull());
    expect(screen.getByTestId("chat-empty-messages")).toBeTruthy();
    // 第一段增量到达 → 出现流式消息（streaming）与首字
    await act(async () => {
      gate1.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("chat-msg-streaming")).toBeTruthy());
    expect(screen.getByTestId("chat-msg-assistant").textContent).toContain("你");
    expect(screen.getByTestId("chat-msg-assistant").textContent).not.toContain("好呀");
    // 第二段增量到达 → 继续追加
    await act(async () => {
      gate2.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId("chat-msg-assistant").textContent).toContain("你好呀")
    );
    // 持久 assistant/message 落地 + end → 流式态结束，消息保留
    await waitFor(() => expect(screen.queryByTestId("chat-msg-streaming")).toBeNull());
    expect(screen.getByTestId("chat-msg-assistant").textContent).toContain("你好呀");
  });

  it("工具调用卡：tool-call/tool-result 配对展示（名称/状态/展开结果）", async () => {
    setup({
      params: "conv=s1",
      follow: async function* () {
        yield makeSnapshot("s1", { withTools: true });
      },
    });
    await waitFor(() => expect(screen.getByTestId("chat-tool-call")).toBeTruthy());
    const card = screen.getByTestId("chat-tool-call");
    expect(card.textContent).toContain("pwsh");
    expect(within(card).getByTestId("tool-status").textContent).toBe("成功");
    fireEvent.click(within(card).getByTestId("tool-toggle"));
    expect(within(card).getByTestId("tool-args").textContent).toContain("dir");
    expect(within(card).getByTestId("tool-result").textContent).toContain("dir-output");
  });

  it("turn/end error(RATE_LIMIT) → 错误条 + 重试（重发上一条用户消息）", async () => {
    const follow = async function* (): AsyncGenerator<JsonValue> {
      yield makeSnapshot("s1");
      yield { type: "event", event: { type: "turn/start", seq: 6, time: 600, data: { turn: 2 } } };
      await Promise.resolve();
      yield {
        type: "event",
        event: {
          type: "turn/end",
          seq: 7,
          time: 700,
          data: {
            turn: 2,
            reason: { kind: "error", error: { code: "RATE_LIMIT", message: "请求过快" } },
          },
        },
      };
    };
    const { mock } = setup({ params: "conv=s1", follow });
    await waitFor(() => expect(screen.getByTestId("chat-turn-error")).toBeTruthy());
    expect(screen.getByTestId("chat-turn-error").getAttribute("data-error-key")).toBe("RATE_LIMIT");
    expect(screen.getByTestId("chat-turn-error").textContent).toContain("请求过于频繁");
    expect(screen.getByTestId("chat-turn-error-retry")).toBeTruthy();
    fireEvent.click(screen.getByTestId("chat-turn-error-retry"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "prompt")).toBe(true));
    const promptCall = mock.calls.find((c) => c.method === "prompt");
    expect(asRecord(promptCall?.args["request"])["content"]).toEqual([
      { type: "text", text: "你好" },
    ]);
  });

  it("SCHEMA_TOO_NEW → 只读横幅 + 输入禁用", async () => {
    const follow = async function* (): AsyncGenerator<JsonValue> {
      throw Object.assign(new Error("数据由更新版本写入"), { code: "SCHEMA_TOO_NEW" });
    };
    setup({ params: "conv=s1", follow });
    await waitFor(() => expect(screen.getByTestId("chat-readonly-banner")).toBeTruthy());
    expect(screen.getByTestId("chat-conv-error")).toBeTruthy();
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByTestId("chat-send") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("发送与错误码 UI", () => {
  it("新会话发送：session/create(cwd+agentPreset) → chat/putConversation → session/prompt；预设选择器生效", async () => {
    const { mock, navigate } = setup();
    await waitFor(() => expect(screen.getByTestId("chat-sidebar")).toBeTruthy());
    expect(screen.getByTestId("chat-empty")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("chat-preset-select")).toBeTruthy());
    fireEvent.change(screen.getByTestId("chat-preset-select"), { target: { value: "chat" } });
    const input = screen.getByTestId("chat-input");
    fireEvent.change(input, { target: { value: "第一条消息" } });
    expect(screen.getByTestId("chat-composer").textContent).toContain("tokens");
    fireEvent.click(screen.getByTestId("chat-send"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "prompt")).toBe(true));
    const created = mock.calls.find((c) => c.method === "create");
    expect(created?.args).toEqual({
      request: { cwd: "C:/mock/com.my-chat/v6/workspace", agentPreset: "chat" },
    });
    const put = mock.calls.find((c) => c.method === "putConversation");
    expect(asRecord(put?.args["record"])).toMatchObject({
      id: "s-new",
      agentPreset: "chat",
      workMode: "work",
    });
    const prompt = mock.calls.find((c) => c.method === "prompt");
    const req = asRecord(prompt?.args["request"]);
    expect(req["sessionId"]).toBe("s-new");
    expect(req["mode"]).toBe("queue");
    expect(typeof req["requestId"]).toBe("string");
    expect(req["content"]).toEqual([{ type: "text", text: "第一条消息" }]);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("#/chat?conv=s-new", { replace: true })
    );
    await waitFor(() =>
      expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe("")
    );
  });

  it("发送失败 NO_MODEL → 错误条 + 去模型与服务商配置（navigate #/models），输入保留", async () => {
    const { mock, navigate } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    mock.failNext("session", "prompt", "NO_MODEL", "没有可用默认模型");
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "再试一次" } });
    fireEvent.click(screen.getByTestId("chat-send"));
    await waitFor(() => expect(screen.getByTestId("chat-error-banner")).toBeTruthy());
    const banner = screen.getByTestId("chat-error-banner");
    expect(banner.getAttribute("data-error-key")).toBe("NO_MODEL");
    expect(banner.textContent).toContain("未选择可用模型");
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe("再试一次");
    fireEvent.click(screen.getByTestId("chat-error-banner-go-models"));
    expect(navigate).toHaveBeenCalledWith("#/models");
  });

  it("MISSING_CREDENTIAL 分类为去模型配置；RATE_LIMIT 发送失败时提供重试", async () => {
    const { mock } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    mock.failNext("session", "prompt", "MISSING_CREDENTIAL", "缺少密钥");
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "你好" } });
    fireEvent.click(screen.getByTestId("chat-send"));
    await waitFor(() => expect(screen.getByTestId("chat-error-banner")).toBeTruthy());
    expect(screen.getByTestId("chat-error-banner").textContent).toContain("尚未配置模型凭据");
    fireEvent.click(screen.getByTestId("chat-error-banner-dismiss"));
    expect(screen.queryByTestId("chat-error-banner")).toBeNull();
    mock.failNext("session", "prompt", "RATE_LIMIT", "慢一点");
    fireEvent.click(screen.getByTestId("chat-send"));
    await waitFor(() =>
      expect(screen.getByTestId("chat-error-banner").getAttribute("data-error-key")).toBe(
        "RATE_LIMIT"
      )
    );
    expect(screen.getByTestId("chat-error-banner-retry")).toBeTruthy();
  });

  it("附件：openFile → 读取图片 → AttachmentChip → 发送时进入 image 块", async () => {
    const mockHost = createMockHost({
      files: { "C:/mock/com.my-chat/v6/files/a.png": new Uint8Array([137, 80, 78, 71]) },
      openFileResult: "C:/mock/com.my-chat/v6/files/a.png",
    });
    const { mock } = setup({ params: "conv=s1", host: mockHost });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-attach"));
    await waitFor(() => expect(screen.getByTestId("chat-attachment")).toBeTruthy());
    expect(screen.getByTestId("chat-attachment").textContent).toContain("a.png");
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "看图" } });
    fireEvent.click(screen.getByTestId("chat-send"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "prompt")).toBe(true));
    const parts = asRecord(mock.calls.find((c) => c.method === "prompt")?.args["request"])[
      "content"
    ];
    expect(Array.isArray(parts)).toBe(true);
    const arr = parts as JsonValue[];
    expect(arr[0]).toEqual({ type: "text", text: "看图" });
    expect(arr[1]).toMatchObject({ type: "image", mediaType: "image/png", name: "a.png" });
    expect(String(asRecord(arr[1])["data"]).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByTestId("chat-attachment")).toBeNull());
  });
});

describe("审批卡 / 提问卡（$events answerer）", () => {
  it("approval/request → ApprovalCard；批准回执 allowed-once，拒绝回执 rejected", async () => {
    const { mock, answered } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    await emitReadyAndWaterfall(mock, "approval/request", "evt-1", {
      toolName: "pwsh",
      callId: "c1",
      reason: "执行命令",
    });
    await waitFor(() => expect(screen.getByTestId("chat-approval-evt-1")).toBeTruthy());
    const card = within(screen.getByTestId("chat-approval-evt-1")).getByTestId(
      "chat-approval-card"
    );
    expect(card.textContent).toContain("pwsh");
    expect(card.textContent).toContain("执行命令");
    fireEvent.click(within(card).getByTestId("approval-approve"));
    await waitFor(() => expect(answered.length).toBe(1));
    expect(answered[0]).toEqual({
      clientId: "cli-7",
      eventId: "evt-1",
      outcome: { kind: "result", value: "allowed-once" },
    });
    await waitFor(() => expect(within(card).getByTestId("approval-decision")).toBeTruthy());

    await emitReadyAndWaterfall(mock, "approval/request", "evt-2", {
      toolName: "fs",
      reason: "写文件",
    });
    await waitFor(() => expect(screen.getByTestId("chat-approval-evt-2")).toBeTruthy());
    const card2 = within(screen.getByTestId("chat-approval-evt-2")).getByTestId(
      "chat-approval-card"
    );
    fireEvent.click(within(card2).getByTestId("approval-deny"));
    await waitFor(() => expect(answered.length).toBe(2));
    expect(answered[1]).toEqual({
      clientId: "cli-7",
      eventId: "evt-2",
      outcome: { kind: "result", value: "rejected" },
    });
  });

  it("MCP 工具审批：始终允许 → 批准 + mcpPolicy/grantTool 永久授权", async () => {
    const { mock, answered } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    await emitReadyAndWaterfall(mock, "approval/request", "evt-mcp", {
      toolName: "mcp__fs__read_file",
      reason: "读取文件",
    });
    await waitFor(() => expect(screen.getByTestId("chat-approval-evt-mcp")).toBeTruthy());
    fireEvent.click(screen.getByTestId("approval-always"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "grantTool")).toBe(true));
    expect(answered[0]).toEqual({
      clientId: "cli-7",
      eventId: "evt-mcp",
      outcome: { kind: "result", value: "allowed-once" },
    });
    expect(mock.calls.find((c) => c.method === "evaluateTool")?.args).toEqual({
      toolName: "mcp__fs__read_file",
    });
    expect(mock.calls.find((c) => c.method === "grantTool")?.args).toEqual({
      serverId: "srv-1",
      tool: "read_file",
      grantMinutes: 0,
    });
  });

  it("user-questions/request → QuestionCard；选择并提交 → answers 批回执", async () => {
    const { mock, answered } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    await emitReadyAndWaterfall(mock, "user-questions/request", "evt-q", {
      questions: [
        {
          id: "q1",
          question: "用哪个方案？",
          options: [{ label: "方案 A", description: "稳" }, { label: "方案 B" }],
        },
      ],
    });
    await waitFor(() => expect(screen.getByTestId("chat-question-evt-q")).toBeTruthy());
    const card = screen.getByTestId("chat-question-card");
    expect(card.textContent).toContain("用哪个方案？");
    fireEvent.click(within(card).getByTestId("question-option-方案 A"));
    fireEvent.click(within(card).getByTestId("question-submit"));
    await waitFor(() => expect(answered.length).toBe(1));
    expect(answered[0]).toEqual({
      clientId: "cli-7",
      eventId: "evt-q",
      outcome: { kind: "result", value: { answers: [{ id: "q1", selected: ["方案 A"] }] } },
    });
    await waitFor(() => expect(within(card).getByTestId("question-answered")).toBeTruthy());
  });
});

describe("选择器", () => {
  it("模型 / 思考强度 / 权限预设 → session/selectModel 与 permissionPresets/set", async () => {
    const { mock } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-model-select")).toBeTruthy());
    const modelSelect = screen.getByTestId("chat-model-select") as HTMLSelectElement;
    await waitFor(() =>
      expect(within(modelSelect).getByText("DeepSeek · DeepSeek Chat")).toBeTruthy()
    );
    expect(modelSelect.value).toBe("deepseek::deepseek-chat");
    fireEvent.change(modelSelect, { target: { value: "deepseek::deepseek-reasoner" } });
    await waitFor(() => expect(mock.calls.some((c) => c.method === "selectModel")).toBe(true));
    expect(mock.calls.find((c) => c.method === "selectModel")?.args).toEqual({
      request: { sessionId: "s1", provider: "deepseek", model: "deepseek-reasoner" },
    });
    const reasoning = screen.getByTestId("chat-reasoning-select") as HTMLSelectElement;
    fireEvent.change(reasoning, { target: { value: "high" } });
    await waitFor(() =>
      expect(mock.calls.filter((c) => c.method === "selectModel").length).toBe(2)
    );
    expect(mock.calls.filter((c) => c.method === "selectModel")[1]?.args).toEqual({
      request: {
        sessionId: "s1",
        provider: "deepseek",
        model: "deepseek-reasoner",
        reasoningEffort: "high",
      },
    });
    const perm = screen.getByTestId("chat-permission-select") as HTMLSelectElement;
    expect(perm.value).toBe("ask");
    fireEvent.change(perm, { target: { value: "auto" } });
    await waitFor(() =>
      expect(mock.calls.some((c) => c.method === "set" && c.ns === "permissionPresets")).toBe(true)
    );
    expect(
      mock.calls.find((c) => c.method === "set" && c.ns === "permissionPresets")?.args
    ).toEqual({
      request: { sessionId: "s1", preset: "auto" },
    });
  });

  it("迁移会话钉旧模型 id（mc-*）→ 选择器保留旧选项；改选路由后 session/selectModel 生效且选择器跟随（W8-fix-routes P1-2 B）", async () => {
    const snapshot = makeSnapshot("s1");
    const projections = asRecord(asRecord(snapshot)["projections"]);
    const values = asRecord(projections["values"]);
    values["modelSelection"] = {
      lastUsed: { provider: "mc-deepseek-b99ac4", model: "DeepSeek 主力" },
      pending: null,
    };
    const stubRoutes: JsonValue = {
      routes: [
        {
          routeId: "stub-route",
          displayName: "W8 Stub Route",
          enabled: true,
          models: [{ id: "stub-model-a", name: "Stub Model A" }],
        },
      ],
      templateProviderId: "mychat-llm-template",
    };
    const { mock } = setup({
      params: "conv=s1",
      follow: () =>
        (async function* () {
          yield snapshot;
        })(),
      rpc: {
        "providers/routes.list": () => stubRoutes,
        "providers/defaults.get": () => ({
          defaults: { defaultRoute: "stub-route", defaultModel: "stub-model-a" },
        }),
        "llm/listProviders": () => [
          { id: "stub-route", name: "W8 Stub Route" },
          { id: "mc-deepseek-b99ac4", name: "DeepSeek 主力" },
        ],
      },
    });
    await waitFor(() => expect(screen.getByTestId("chat-model-select")).toBeTruthy());
    const modelSelect = screen.getByTestId("chat-model-select") as HTMLSelectElement;
    await waitFor(() =>
      expect([...modelSelect.options].map((o) => o.value)).toEqual([
        "",
        "mc-deepseek-b99ac4::DeepSeek 主力",
        "stub-route::stub-model-a",
      ])
    );
    expect(modelSelect.value).toBe("mc-deepseek-b99ac4::DeepSeek 主力");
    fireEvent.change(modelSelect, { target: { value: "stub-route::stub-model-a" } });
    await waitFor(() => expect(mock.calls.some((c) => c.method === "selectModel")).toBe(true));
    expect(mock.calls.find((c) => c.method === "selectModel")?.args).toEqual({
      request: { sessionId: "s1", provider: "stub-route", model: "stub-model-a" },
    });
    // the controlled select follows the selection returned by session/selectModel
    await waitFor(() => expect(modelSelect.value).toBe("stub-route::stub-model-a"));
  });
});

describe("输入区：@ 引用与 / 命令", () => {
  it("面板注册 chat.sessions 引用源（session/list），@ 弹出候选并插入", async () => {
    setup({ params: "conv=s1" });
    await waitFor(() =>
      expect(referenceRegistry.sources().some((s) => s.id === "chat.sessions")).toBe(true)
    );
    const chatSource = referenceRegistry.sources().find((s) => s.id === "chat.sessions");
    const refs = await chatSource?.search("演示", new AbortController().signal);
    expect(refs?.map((r) => r.title)).toEqual(["演示会话"]);
    const off = referenceRegistry.register({
      id: "test.notes",
      search: () => [
        { id: "n1", kind: "note", title: "笔记A", subtitle: "note", run: () => undefined },
      ],
    });
    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "请看 @" } });
    await waitFor(() => expect(screen.getByTestId("chat-mention-popup")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("chat-mention-0")).toBeTruthy());
    fireEvent.mouseDown(screen.getByTestId("chat-mention-0"));
    expect(input.value).toBe("请看 @笔记A ");
    off();
  });

  it("斜杠命令：DSH commands/list 候选 → 插入 → 发送走 commands/execute（agentId wire 名）", async () => {
    const { mock } = setup({
      params: "conv=s1",
      commands: [{ name: "compact", description: "压缩上下文", input: { hint: "" } }],
    });
    await waitFor(() =>
      expect(mock.calls.some((c) => c.method === "list" && c.ns === "commands")).toBe(true)
    );
    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "/co" } });
    await waitFor(() => expect(screen.getByTestId("chat-slash-popup")).toBeTruthy());
    expect(screen.getByTestId("chat-slash-0").textContent).toContain("/compact");
    fireEvent.mouseDown(screen.getByTestId("chat-slash-0"));
    expect(input.value).toBe("/compact ");
    fireEvent.click(screen.getByTestId("chat-send"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "execute")).toBe(true));
    expect(mock.calls.find((c) => c.method === "execute")?.args).toEqual({
      agentId: "s1",
      line: "/compact",
      submittedAttachments: [],
    });
    expect(mock.calls.some((c) => c.method === "prompt")).toBe(false);
  });

  it("斜杠命令：壳 palette provider（prefix=/）条目执行 run 并清空输入", async () => {
    const run = vi.fn();
    const off = paletteRegistry.registerProvider({
      id: "test.slash",
      section: "command",
      prefix: "/",
      search: () => [
        { id: "sl1", section: "command", title: "/settings", subtitle: "打开设置", run },
      ],
    });
    setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "/set" } });
    await waitFor(() => expect(screen.getByTestId("chat-shell-slash-0")).toBeTruthy());
    fireEvent.mouseDown(screen.getByTestId("chat-shell-slash-0"));
    expect(run).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe("");
    off();
  });
});

describe("轨迹抽屉 / 用量", () => {
  it("轨迹抽屉：工具 / 子代理（中断）/ 压缩 / 用量 四个分区", async () => {
    const extra: JsonValue[] = [
      {
        type: "event",
        event: {
          type: "compaction/start",
          seq: 7,
          time: 500,
          data: { compactionId: "cp1", turn: 1 },
        },
      },
      {
        type: "event",
        event: {
          type: "compaction/summary",
          seq: 8,
          time: 510,
          data: {
            compactionId: "cp1",
            summary: [{ type: "text", text: "上下文摘要" }],
            shadowedSeqs: [1, 2],
            shadowedTokenCount: 800,
            provider: "deepseek",
            model: "deepseek-chat",
          },
        },
      },
      {
        type: "event",
        event: { type: "compaction/end", seq: 9, time: 520, data: { compactionId: "cp1" } },
      },
      {
        type: "event",
        event: {
          type: "subagent/descriptor",
          seq: 10,
          time: 530,
          data: { childId: "child-1", mode: "continuable", label: "审查子代理" },
        },
      },
    ];
    const { mock } = setup({
      params: "conv=s1",
      follow: async function* () {
        yield makeSnapshot("s1", { withTools: true, extraRecords: extra });
      },
    });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-trace-toggle"));
    expect(screen.getByTestId("chat-trace-drawer")).toBeTruthy();
    expect(
      within(screen.getByTestId("chat-trace-panel-tools")).getByTestId("chat-trace-tool-call")
        .textContent
    ).toContain("pwsh");
    fireEvent.click(screen.getByTestId("chat-trace-tab-subagents"));
    await waitFor(() => expect(screen.getByTestId("chat-subagent-child-1")).toBeTruthy());
    expect(screen.getByTestId("chat-subagent-child-1").textContent).toContain("审查子代理");
    fireEvent.click(screen.getByTestId("chat-subagent-interrupt-child-1"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "interruptByUser")).toBe(true));
    expect(mock.calls.find((c) => c.method === "interruptByUser")?.args).toEqual({
      childSessionId: "child-1",
    });
    await waitFor(() => expect(screen.getByTestId("chat-notice").textContent).toContain("child-1"));
    fireEvent.click(screen.getByTestId("chat-trace-tab-compaction"));
    expect(screen.getByTestId("chat-compaction-row").textContent).toContain("上下文摘要");
    expect(screen.getByTestId("chat-compaction-row").textContent).toContain("折叠 2 条");
    fireEvent.click(screen.getByTestId("chat-trace-tab-usage"));
    expect(
      within(screen.getByTestId("chat-trace-usage")).getByTestId("chat-context-meter")
    ).toBeTruthy();
  });
});

describe("会话搜索", () => {
  it("searchStream 流式结果渲染 + 服务端高亮 + 点击命中打开会话并高亮", async () => {
    const searchStream: MockStreamSpec = [
      {
        type: "matches",
        items: [
          {
            sessionId: "s2",
            title: "第二个会话",
            field: "prompt",
            snippet: "如何部署服务",
            highlights: [{ start: 2, end: 4 }],
          },
        ],
      },
      { type: "done", hasMore: false, available: true, complete: true },
    ];
    const { mock, navigate } = setup({ params: "conv=s1", searchStream });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-search-toggle"));
    expect(screen.getByTestId("chat-search-panel")).toBeTruthy();
    fireEvent.change(screen.getByTestId("chat-search-input"), { target: { value: "部署" } });
    fireEvent.click(screen.getByTestId("chat-search-submit"));
    await waitFor(() => expect(screen.getByTestId("chat-search-hit-0")).toBeTruthy());
    expect(mock.streamCalls.some((c) => c.method === "searchStream")).toBe(true);
    expect(mock.streamCalls.find((c) => c.method === "searchStream")?.args).toEqual({
      request: { query: "部署", archived: "include" },
    });
    const hit = screen.getByTestId("chat-search-hit-0");
    expect(hit.textContent).toContain("第二个会话");
    expect(within(hit).getByTestId("chat-search-mark").textContent).toBe("部署");
    expect(screen.getByTestId("chat-search-count").textContent).toBe("1 条结果");
    fireEvent.click(hit);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("#/chat?conv=s2", undefined));
    await waitFor(() => expect(screen.getByTestId("chat-highlight-bar")).toBeTruthy());
    expect(screen.getByTestId("chat-highlight-bar").textContent).toContain("部署");
    fireEvent.click(screen.getByTestId("chat-highlight-clear"));
    expect(screen.queryByTestId("chat-highlight-bar")).toBeNull();
  });

  it("搜索索引不可用（available:false）→ 提示", async () => {
    const searchStream: MockStreamSpec = [
      { type: "done", hasMore: false, available: false, complete: true },
    ];
    setup({ params: "conv=s1", searchStream });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-search-toggle"));
    fireEvent.change(screen.getByTestId("chat-search-input"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("chat-search-submit"));
    await waitFor(() => expect(screen.getByTestId("chat-search-unavailable")).toBeTruthy());
  });
});

describe("消息动作 / 导出", () => {
  it("复制 / 朗读 / 翻译 / 收藏 / 重新生成", async () => {
    const { mock, mockHost } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    const userMsg = screen.getByTestId("chat-msg-user");
    fireEvent.click(within(userMsg).getByTestId("chat-copy"));
    await waitFor(() => expect(mockHost.clipboard.text).toBe("你好"));
    const assistantMsg = screen.getByTestId("chat-msg-assistant");
    fireEvent.click(within(assistantMsg).getByTestId("chat-speak"));
    await waitFor(() => expect(mockHost.ttss.length).toBe(1));
    expect(mockHost.ttss[0]?.text).toBe("回复内容");
    fireEvent.click(within(assistantMsg).getByTestId("chat-translate"));
    await waitFor(() => expect(screen.getByTestId("chat-translation")).toBeTruthy());
    expect(screen.getByTestId("chat-translation").textContent).toContain("译文内容");
    expect(mock.calls.find((c) => c.ns === "translate")?.args).toEqual({
      request: { text: "回复内容", targetLang: "en" },
    });
    fireEvent.click(within(assistantMsg).getByTestId("chat-bookmark"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "setBookmark")).toBe(true));
    expect(mock.calls.find((c) => c.method === "setBookmark")?.args).toEqual({
      messageId: "a1",
      sessionId: "s1",
      bookmarked: true,
    });
    fireEvent.click(within(assistantMsg).getByTestId("chat-regenerate"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "prompt")).toBe(true));
    expect(
      asRecord(mock.calls.find((c) => c.method === "prompt")?.args["request"])["content"]
    ).toEqual([{ type: "text", text: "你好" }]);
  });

  it("编辑回填输入区；分叉消息调 session/fork(atSeq) 并打开新会话", async () => {
    const { mock, navigate } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    const userMsg = screen.getByTestId("chat-msg-user");
    fireEvent.click(within(userMsg).getByTestId("chat-edit"));
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe("你好");
    expect(screen.getByTestId("chat-edit-banner")).toBeTruthy();
    fireEvent.click(screen.getByTestId("chat-cancel-edit"));
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe("");
    fireEvent.click(within(userMsg).getByTestId("chat-fork-message"));
    await waitFor(() => expect(mock.calls.some((c) => c.method === "fork")).toBe(true));
    expect(mock.calls.find((c) => c.method === "fork")?.args).toEqual({
      request: { sessionId: "s1", atSeq: 1 },
    });
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("#/chat?conv=s-fork", { replace: true })
    );
    const put = mock.calls.find((c) => c.method === "putConversation");
    expect(asRecord(put?.args["record"])).toMatchObject({ id: "s-fork" });
  });

  it("导出：写 <v6>/files/exports/chat/<name>.md（Markdown 正文）并显示通知", async () => {
    const { mockHost } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-export"));
    await waitFor(() => expect(screen.getByTestId("chat-notice")).toBeTruthy());
    const exported = mockHost.getFile("C:/mock/com.my-chat/v6/files/exports/chat/演示会话-s1.md");
    expect(typeof exported).toBe("string");
    expect(String(exported)).toContain("# 演示会话");
    expect(String(exported)).toContain("## 你");
    expect(String(exported)).toContain("你好");
    expect(screen.getByTestId("chat-notice").textContent).toContain("已导出到");
  });

  it("回归（窄竞态）：chat-messages 刚提交、passive effect 尚未刷新时立即点导出，仍读到完整会话与标题", async () => {
    // 旧实现把 convRef/rowsRef 放在 passive useEffect 里同步；DOM 提交（MutationObserver 微任务）
    // 到 effect 刷出之间点「导出」会读到空会话（导出空提示/文件缺失）。现在 render 期同步 + 直接读 state。
    const mockHost = createMockHost();
    setup({ params: "conv=s1", host: mockHost });
    let clicked = false;
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        obs.disconnect();
        reject(new Error("chat-messages never appeared"));
      }, 3000);
      const obs = new MutationObserver(() => {
        if (clicked) return;
        const messages = document.querySelector('[data-testid="chat-messages"]');
        const exportBtn = document.querySelector<HTMLButtonElement>('[data-testid="chat-export"]');
        if (messages === null || exportBtn === null || exportBtn.disabled) return;
        clicked = true;
        obs.disconnect();
        window.clearTimeout(timer);
        // 同步点击：此刻尚未经过任何 passive useEffect 刷新（模拟真实浏览器里 DOM 已绘制即点击）。
        exportBtn.click();
        resolve();
      });
      obs.observe(document.body, { childList: true, subtree: true });
    });
    expect(clicked).toBe(true);
    await waitFor(() => expect(screen.getByTestId("chat-notice")).toBeTruthy());
    expect(screen.getByTestId("chat-notice").textContent).toContain("已导出到");
    expect(screen.queryByText("当前没有可导出的消息")).toBeNull();
    const exported = mockHost.getFile("C:/mock/com.my-chat/v6/files/exports/chat/演示会话-s1.md");
    expect(typeof exported).toBe("string");
    expect(String(exported)).toContain("# 演示会话");
    expect(String(exported)).toContain("## 你");
    expect(String(exported)).toContain("你好");
    expect(String(exported)).toContain("回复内容");
  });
});

describe("新建对话 / 面板事件 / i18n 回退", () => {
  it("新建按钮与 mc:panel-new（仅 panelId=chat）接管；空态显示", async () => {
    const { navigate } = setup({ params: "conv=s1" });
    await waitFor(() => expect(screen.getByTestId("chat-messages")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-new-conversation"));
    await waitFor(() => expect(screen.getByTestId("chat-empty")).toBeTruthy());
    expect(navigate).toHaveBeenCalledWith("#/chat", { replace: true });
    let ev: Event = new CustomEvent("mc:panel-new", {
      detail: { panelId: "notes" },
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
    ev = new CustomEvent("mc:panel-new", { detail: { panelId: "chat" }, cancelable: true });
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(true);
  });

  it("i18n 回退：host 返回 key 时使用 chat 分片（en）", async () => {
    setup({ locale: "en" });
    await waitFor(() => expect(screen.getByTestId("chat-new-conversation")).toBeTruthy());
    expect(screen.getByTestId("chat-new-conversation").textContent).toContain("New chat");
    expect(screen.getByTestId("chat-empty").textContent).toContain("Start a new chat");
  });
});
