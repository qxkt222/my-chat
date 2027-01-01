// panels/chat/chat.logic.test.ts — 聊天面板纯函数测试（node 环境）。
// 覆盖：会话列表合并/排序/筛选、选择器归一、错误码分类（MISSING_CREDENTIAL/NO_MODEL/RATE_LIMIT/SCHEMA_TOO_NEW…）、
//       @ / slash 触发、搜索帧与高亮、输入内容组装、审批/提问 payload、导出 Markdown。
import { describe, expect, it } from "vitest";
import {
  activeTrigger,
  allQuestionsAnswered,
  applyHighlights,
  applySearchFrame,
  applyTriggerText,
  approvalOutcomeValue,
  buildEventResultPayload,
  buildPromptContent,
  buildQuestionAnswersValue,
  classifyError,
  classifyLlmFailure,
  collectProjectNames,
  countQueryMatches,
  describeError,
  exportConversationMarkdown,
  fileBaseName,
  filterConversationRows,
  filterSlashItems,
  formatTimestamp,
  highlightQuery,
  mapApprovalWaterfall,
  mapQuestionRequest,
  mapQuestionWaterfall,
  mimeTypeForImageName,
  modelChoiceId,
  normalizeAgentPresets,
  normalizeChatGlobal,
  normalizeChatRecords,
  normalizeCommandExecuteResult,
  normalizeCommandList,
  normalizePermissionCatalog,
  normalizeProjects,
  normalizeProviderDefaults,
  normalizeProviderIds,
  normalizeRoutes,
  normalizeSearchFrame,
  normalizeSessionList,
  parseMcpToolName,
  parseModelChoiceId,
  parseSlashCommand,
  reasoningLabelKey,
  safeExportFileName,
  toSlashItems,
  usageTexts,
  mergeConversationRows,
} from "./logic";
import { computeContextUsage, createEmptyConversation, normalizeProjections } from "./conversation";
import type { ChatMessageView, ComposerAttachment, SearchState } from "./types";

function msg(
  partial: Partial<ChatMessageView> & Pick<ChatMessageView, "id" | "role">
): ChatMessageView {
  return {
    seq: 0,
    time: null,
    blocks: [],
    hidden: false,
    streaming: false,
    interrupted: false,
    sourceKind: "user",
    rpcId: null,
    turn: null,
    error: null,
    ...partial,
  };
}

describe("会话列表：归一 / 合并 / 排序 / 筛选", () => {
  it("normalizeSessionList 取 items、过滤子代理会话、标题取投影、按 updatedAt 降序", () => {
    const list = normalizeSessionList({
      items: [
        {
          sessionId: "s-old",
          updatedAt: 10,
          projections: { values: { title: "旧会话" } },
          cwd: "C:/w",
        },
        {
          sessionId: "s-new",
          updatedAt: 30,
          running: true,
          projections: { values: { title: "新会话" } },
          cwd: "C:/w",
        },
        { sessionId: "child-1", updatedAt: 40, origin: "subagent", cwd: "C:/w" },
        { sessionId: "child-2", updatedAt: 50, parentSessionId: "s-new", cwd: "C:/w" },
        { sessionId: "s-mid", updatedAt: 20 },
        { nonsense: true },
      ],
    });
    expect(list.map((s) => s.sessionId)).toEqual(["s-new", "s-mid", "s-old"]);
    expect(list[0]?.running).toBe(true);
    expect(list[0]?.title).toBe("新会话");
    expect(list[2]?.title).toBe("旧会话");
  });

  it("mergeConversationRows：chat 元数据覆盖标题，置顶按 pinnedOrder 排前，归档/项目来自 chat 记录", () => {
    const sessions = normalizeSessionList({
      items: [
        { sessionId: "mc-work-1", updatedAt: 100, projections: { values: { title: "迁移标题" } } },
        { sessionId: "s2", updatedAt: 200, projections: { values: { title: "S2" } } },
        { sessionId: "s3", updatedAt: 300 },
      ],
    });
    const records = normalizeChatRecords([
      { id: "s3", title: "置顶的会话", pinned: true, archived: false, project: "工作" },
      { id: "s2", title: "", archived: true, project: null },
      { id: "mc-work-1", title: "旧工作会话", pinned: true, project: "旧项目" },
    ]);
    const global = normalizeChatGlobal({ pinnedOrder: ["s3", "mc-work-1"], archivedOrder: ["s2"] });
    const rows = mergeConversationRows(sessions, records, global);
    expect(rows.map((r) => r.sessionId)).toEqual(["s3", "mc-work-1", "s2"]);
    expect(rows[0]?.title).toBe("置顶的会话");
    expect(rows[0]?.pinned).toBe(true);
    expect(rows[1]?.title).toBe("旧工作会话");
    expect(rows[1]?.isLegacy).toBe(true);
    expect(rows[1]?.project).toBe("旧项目");
    expect(rows[2]?.title).toBe("S2");
    expect(rows[2]?.archived).toBe(true);
  });

  it("filterConversationRows：归档默认隐藏、项目筛 all/none/名称、标题与 sessionId 子串", () => {
    const sessions = normalizeSessionList({
      items: [
        { sessionId: "a", updatedAt: 1, projections: { values: { title: "Alpha 方案" } } },
        { sessionId: "b", updatedAt: 2, projections: { values: { title: "Beta" } } },
        { sessionId: "c", updatedAt: 3, projections: { values: { title: "Archived" } } },
      ],
    });
    const records = normalizeChatRecords([
      { id: "a", title: "Alpha 方案", project: "P1" },
      { id: "b", title: "Beta" },
      { id: "c", title: "Archived", archived: true, project: "P1" },
    ]);
    const rows = mergeConversationRows(sessions, records, normalizeChatGlobal(null));
    expect(
      filterConversationRows(rows, { query: "", project: "all", showArchived: false }).map(
        (r) => r.sessionId
      )
    ).toEqual(["b", "a"]);
    expect(
      filterConversationRows(rows, { query: "", project: "all", showArchived: true }).map(
        (r) => r.sessionId
      )
    ).toEqual(["c", "b", "a"]);
    expect(
      filterConversationRows(rows, { query: "", project: "P1", showArchived: false }).map(
        (r) => r.sessionId
      )
    ).toEqual(["a"]);
    expect(
      filterConversationRows(rows, { query: "", project: "__none__", showArchived: false }).map(
        (r) => r.sessionId
      )
    ).toEqual(["b"]);
    expect(
      filterConversationRows(rows, { query: "alpha", project: "all", showArchived: true }).map(
        (r) => r.sessionId
      )
    ).toEqual(["a"]);
    expect(
      filterConversationRows(rows, { query: "BET", project: "all", showArchived: false }).map(
        (r) => r.sessionId
      )
    ).toEqual(["b"]);
    expect(
      collectProjectNames(
        rows,
        normalizeProjects([
          { name: "P1", order: 1 },
          { name: "P2", order: 2 },
        ])
      )
    ).toEqual(["P1", "P2"]);
  });
});

describe("选择器归一", () => {
  it("normalizePermissionCatalog：选项 + 默认预设（缺省取首项）", () => {
    const cat = normalizePermissionCatalog({
      options: [
        { value: "ask", name: "询问", description: "每次询问" },
        { value: "auto", name: "自动" },
        { value: "", name: "坏项" },
      ],
      defaultOptions: [],
      defaultPreset: "ask",
    });
    expect(cat.options.map((o) => o.value)).toEqual(["ask", "auto"]);
    expect(cat.defaultPreset).toBe("ask");
    expect(normalizePermissionCatalog({ options: [{ value: "x", name: "X" }] }).defaultPreset).toBe(
      "x"
    );
    expect(normalizePermissionCatalog(null).options).toEqual([]);
  });

  it("normalizeRoutes：展开 models[]、跳过停用路由、标记 provider 可用性、读取 thinking 档位", () => {
    const raw = {
      routes: [
        {
          routeId: "deepseek",
          displayName: "DeepSeek",
          enabled: true,
          models: [
            { id: "deepseek-chat", name: "DeepSeek Chat" },
            { id: "deepseek-reasoner", reasoningEfforts: { low: "low", high: "high", off: null } },
          ],
        },
        { routeId: "off-route", enabled: false, models: [{ id: "x" }] },
        { routeId: "stub", models: [{ id: "m1" }] },
      ],
    };
    const choices = normalizeRoutes(raw, ["deepseek"]);
    expect(choices.map((c) => c.id)).toEqual([
      modelChoiceId("deepseek", "deepseek-chat"),
      modelChoiceId("deepseek", "deepseek-reasoner"),
      modelChoiceId("stub", "m1"),
    ]);
    expect(choices[0]?.label).toBe("DeepSeek · DeepSeek Chat");
    expect(choices[0]?.available).toBe(true);
    expect(choices[2]?.available).toBe(false);
    expect(choices[1]?.reasoningEfforts).toEqual(["low", "high"]);
    expect(normalizeRoutes(raw, null)[2]?.available).toBe(true);
    expect(parseModelChoiceId("deepseek::deepseek-chat")).toEqual({
      provider: "deepseek",
      model: "deepseek-chat",
    });
    expect(parseModelChoiceId("bad")).toBeNull();
    expect(parseModelChoiceId("::x")).toBeNull();
  });

  it("normalizeProviderDefaults / normalizeAgentPresets / normalizeProviderIds / normalizeCommandList", () => {
    expect(
      normalizeProviderDefaults({
        defaults: {
          defaultRoute: "deepseek",
          defaultModel: "deepseek-chat",
          reasoningEffort: "high",
        },
      })
    ).toEqual({
      defaultRoute: "deepseek",
      defaultModel: "deepseek-chat",
      reasoningEffort: "high",
    });
    expect(
      normalizeProviderDefaults({ defaultRoute: "x", defaultModel: "y" }).reasoningEffort
    ).toBeNull();
    const presets = normalizeAgentPresets({
      presets: [
        { id: "mychat-work", isDefault: true, name: "通用助手" },
        { id: "chat", isDefault: false, name: "轻量纯聊" },
        { id: "", name: "坏" },
      ],
    });
    expect(presets.map((p) => p.id)).toEqual(["mychat-work", "chat"]);
    expect(presets[0]?.isDefault).toBe(true);
    expect(normalizeProviderIds([{ id: "a" }, { id: "b" }, { nope: 1 }])).toEqual(["a", "b"]);
    const cmds = normalizeCommandList([
      { name: "compact", description: "压缩上下文", input: { hint: "[note]" } },
      { name: "goal", description: "设定目标", input: { hint: "", attachments: true } },
      { description: "无名字" },
    ]);
    expect(cmds).toEqual([
      { name: "compact", description: "压缩上下文", hint: "[note]", acceptsAttachments: false },
      { name: "goal", description: "设定目标", hint: "", acceptsAttachments: true },
    ]);
    expect(toSlashItems(cmds).map((s) => s.title)).toEqual(["/compact", "/goal"]);
    expect(filterSlashItems(toSlashItems(cmds), "comp").map((s) => s.title)).toEqual(["/compact"]);
    expect(
      normalizeCommandExecuteResult({ commandId: "c1", result: { kind: "success", text: "ok" } })
    ).toEqual({ commandId: "c1", kind: "success", text: "ok" });
    expect(
      normalizeCommandExecuteResult({ commandId: "c2", result: { kind: "error", text: "bad" } })
        .kind
    ).toBe("error");
  });

  it("reasoningLabelKey：档位 → 文案 key", () => {
    expect(reasoningLabelKey("low")).toBe("panel.chat.header.reasoningLow");
    expect(reasoningLabelKey("medium")).toBe("panel.chat.header.reasoningMedium");
    expect(reasoningLabelKey("high")).toBe("panel.chat.header.reasoningHigh");
    expect(reasoningLabelKey("weird")).toBe("panel.chat.header.reasoningDefault");
  });
});

describe("错误码分类（UI 行为）", () => {
  it("MISSING_CREDENTIAL / NO_MODEL → 去模型与服务商配置", () => {
    const a = classifyError({ code: "MISSING_CREDENTIAL", message: "no key" });
    expect(a.key).toBe("MISSING_CREDENTIAL");
    expect(a.action).toBe("models");
    expect(a.titleKey).toBe("panel.chat.err.MISSING_CREDENTIAL.title");
    expect(a.descKey).toBe("panel.chat.err.MISSING_CREDENTIAL.desc");
    expect(a.readOnly).toBe(false);
    const b = classifyError({ code: "llm/no-model", message: "no default" });
    expect(b.key).toBe("NO_MODEL");
    expect(b.action).toBe("models");
    // NO_ADAPTER (e.g. a migrated session pinned to an unregistered legacy provider id) is a
    // model-routing failure too → same "go configure models" CTA instead of a generic retry.
    const c = classifyError({
      code: "NO_ADAPTER",
      message: 'no adapter registered for provider "mc-deepseek-b99ac4"',
    });
    expect(c.key).toBe("NO_MODEL");
    expect(c.action).toBe("models");
    expect(c.titleKey).toBe("panel.chat.err.NO_MODEL.title");
    const d = classifyLlmFailure({ code: "NO_ADAPTER", message: "no adapter registered" });
    expect(d.key).toBe("NO_MODEL");
    expect(d.action).toBe("models");
    // Bridge NO_MODEL failure (legacy model with no default and no imported route) → CTA as well.
    const e = classifyLlmFailure({
      code: "NO_MODEL",
      message: "旧模型「DeepSeek 主力」当前没有可用的路由",
    });
    expect(e.key).toBe("NO_MODEL");
    expect(e.message).toBe("旧模型「DeepSeek 主力」当前没有可用的路由");
  });

  it("RATE_LIMIT（含 HTTP 429）→ 可重试", () => {
    const a = classifyError({ code: "RATE_LIMIT", message: "slow down" });
    expect(a.key).toBe("RATE_LIMIT");
    expect(a.action).toBe("retry");
    expect(classifyError({ code: "", message: "429", status: 429 }).key).toBe("RATE_LIMIT");
  });

  it("SCHEMA_TOO_NEW → 只读、无动作", () => {
    const a = classifyError({ code: "SCHEMA_TOO_NEW", message: "newer" });
    expect(a.key).toBe("SCHEMA_TOO_NEW");
    expect(a.action).toBe("none");
    expect(a.readOnly).toBe(true);
    expect(classifyError({ code: "session/schema-too-new" }).key).toBe("SCHEMA_TOO_NEW");
  });

  it("CONTEXT_WINDOW_EXCEEDED / PROVIDER_UNAVAILABLE / STORAGE_READONLY / session-not-found / UNKNOWN", () => {
    expect(classifyError({ code: "CONTEXT_WINDOW_EXCEEDED" }).action).toBe("retry");
    expect(classifyError({ code: "PROVIDER_UNAVAILABLE" }).key).toBe("PROVIDER_UNAVAILABLE");
    expect(classifyError({ code: "STORAGE_READONLY" }).action).toBe("none");
    expect(classifyError({ code: "session/not-found", message: "gone" }).titleKey).toBe(
      "panel.chat.conv.notFound"
    );
    const unknown = classifyError(new Error("boom"));
    expect(unknown.key).toBe("UNKNOWN");
    expect(unknown.message).toBe("boom");
    expect(unknown.action).toBe("retry");
    expect(classifyError("plain text").message).toBe("plain text");
  });

  it("classifyLlmFailure 读 LlmFailure 的 code/message/status", () => {
    const c = classifyLlmFailure({ code: "MISSING_CREDENTIAL", message: "请配置密钥" });
    expect(c.key).toBe("MISSING_CREDENTIAL");
    expect(c.message).toBe("请配置密钥");
    expect(classifyLlmFailure({ code: "x", message: "y", status: 429 }).key).toBe("RATE_LIMIT");
    expect(describeError({ code: "E", message: "M" })).toBe("E: M");
    expect(describeError({ message: "only" })).toBe("only");
  });
});

describe("@ 引用 / slash 触发解析", () => {
  it("activeTrigger('@')：末尾 @token 才触发；带空格或非 @ 开头不触发", () => {
    expect(activeTrigger("@", "@")).toEqual({ trigger: "@", query: "", start: 0, end: 1 });
    expect(activeTrigger("看下 @笔记", "@")).toEqual({
      trigger: "@",
      query: "笔记",
      start: 3,
      end: 6,
    });
    expect(activeTrigger("看下 @笔记 ", "@")).toBeNull();
    expect(activeTrigger("email@x", "@")).toBeNull();
    expect(activeTrigger("普通文本", "@")).toBeNull();
  });

  it("activeTrigger('/')：只在整段开头且尚无空白时触发", () => {
    expect(activeTrigger("/", "/")).toEqual({ trigger: "/", query: "", start: 0, end: 1 });
    expect(activeTrigger("/com", "/")).toEqual({ trigger: "/", query: "com", start: 0, end: 4 });
    expect(activeTrigger("/compact now", "/")).toBeNull();
    expect(activeTrigger(" /x", "/")).toBeNull();
  });

  it("applyTriggerText 用选中项替换触发词并保留后续文本", () => {
    const m = activeTrigger("请 @笔", "@");
    expect(m).not.toBeNull();
    if (m !== null) expect(applyTriggerText("请 @笔", m, "@笔记A")).toBe("请 @笔记A ");
    const s = activeTrigger("/co", "/");
    if (s !== null) expect(applyTriggerText("/co", s, "/compact")).toBe("/compact ");
    if (s !== null)
      expect(
        applyTriggerText("/co 后续", { trigger: "/", query: "co", start: 0, end: 3 }, "/compact")
      ).toBe("/compact 后续");
  });

  it("parseSlashCommand 解析 /name args；非命令返回 null", () => {
    expect(parseSlashCommand("/compact")).toEqual({ name: "compact", args: "", raw: "/compact" });
    expect(parseSlashCommand("  /goal  完成 任务  ")).toEqual({
      name: "goal",
      args: "完成 任务",
      raw: "/goal  完成 任务",
    });
    expect(parseSlashCommand("你好 /compact")).toBeNull();
    expect(parseSlashCommand("/")).toBeNull();
  });
});

describe("搜索帧与高亮", () => {
  it("normalizeSearchFrame / applySearchFrame：matches 累加、done 收尾、available=false", () => {
    let state: SearchState = {
      status: "searching",
      query: "hello",
      hits: [],
      hasMore: false,
      available: true,
      complete: false,
      error: "",
    };
    const f1 = normalizeSearchFrame({
      type: "matches",
      items: [
        {
          sessionId: "s1",
          title: "S1",
          field: "prompt",
          snippet: "say hello world",
          highlights: [{ start: 4, end: 9 }],
        },
        { sessionId: "s2", field: "response", snippet: "HELLO there" },
        { field: "x", snippet: "missing sessionId" },
      ],
    });
    expect(f1.type).toBe("matches");
    state = applySearchFrame(state, {
      type: "matches",
      items: [
        {
          sessionId: "s1",
          field: "prompt",
          snippet: "say hello",
          highlights: [{ start: 4, end: 9 }],
        },
      ],
    });
    expect(state.hits).toHaveLength(1);
    state = applySearchFrame(state, {
      type: "done",
      hasMore: true,
      available: true,
      complete: true,
    });
    expect(state.status).toBe("ready");
    expect(state.hasMore).toBe(true);
    const unavailable = normalizeSearchFrame({
      type: "done",
      hasMore: false,
      available: false,
      complete: true,
    });
    expect(unavailable.available).toBe(false);
    expect(normalizeSearchFrame({ type: "weird" }).type).toBe("other");
  });

  it("applyHighlights 越界/重叠安全合并；highlightQuery 大小写不敏感全部高亮", () => {
    const segs = applyHighlights("abcdef", [
      { start: 4, end: 99 },
      { start: 1, end: 3 },
      { start: 2, end: 4 },
      { start: -5, end: 0 },
    ]);
    // [1,3) [2,4) 合并为 [1,4)；[4,99) 钳到 [4,6) 与之相接 → 合并成 [1,6)。
    expect(segs).toEqual([
      { text: "a", mark: false },
      { text: "bcdef", mark: true },
    ]);
    const q = highlightQuery("Hello hello HELLO", "hello");
    expect(q.filter((s) => s.mark).map((s) => s.text)).toEqual(["Hello", "hello", "HELLO"]);
    expect(highlightQuery("abc", "")).toEqual([{ text: "abc", mark: false }]);
    expect(highlightQuery("abc", "zzz")).toEqual([{ text: "abc", mark: false }]);
  });

  it("countQueryMatches 只数可见消息且含文本/推理块", () => {
    const messages = [
      msg({ id: "u1", role: "user", blocks: [{ type: "text", text: "部署 Helm 手册" }] }),
      msg({
        id: "a1",
        role: "assistant",
        blocks: [
          { type: "reasoning", text: "think about helm" },
          { type: "text", text: "好的" },
        ],
      }),
      msg({
        id: "h1",
        role: "user",
        blocks: [{ type: "text", text: "helm hidden" }],
        hidden: true,
      }),
      msg({ id: "a2", role: "assistant", blocks: [{ type: "text", text: "无关" }] }),
    ];
    expect(countQueryMatches(messages, "HELM")).toBe(2);
    expect(countQueryMatches(messages, "")).toBe(0);
    expect(countQueryMatches(messages, "不存在")).toBe(0);
  });
});

describe("输入内容组装与附件", () => {
  it("图片 MIME 识别 / 文件名 / base64", () => {
    expect(mimeTypeForImageName("a.PNG")).toBe("image/png");
    expect(mimeTypeForImageName("b.jpeg")).toBe("image/jpeg");
    expect(mimeTypeForImageName("c.webp")).toBe("image/webp");
    expect(mimeTypeForImageName("d.gif")).toBe("image/gif");
    expect(mimeTypeForImageName("e.svg")).toBeNull();
    expect(mimeTypeForImageName("noext")).toBeNull();
    expect(fileBaseName("C:/x/y/报告.md")).toBe("报告.md");
    expect(fileBaseName("C:\\x\\图.png")).toBe("图.png");
  });

  it("buildPromptContent：文本 + 图片(image 块) + 文本文件(内联 text 块)；空文本/未就绪附件跳过", () => {
    const atts: ComposerAttachment[] = [
      {
        id: "1",
        name: "a.png",
        path: "p",
        kind: "image",
        mediaType: "image/png",
        size: 3,
        dataBase64: "AAAA",
        text: null,
        status: "ready",
      },
      {
        id: "2",
        name: "n.md",
        path: "p",
        kind: "file",
        mediaType: null,
        size: 4,
        dataBase64: null,
        text: "# hi",
        status: "ready",
      },
      {
        id: "3",
        name: "bad.txt",
        path: "p",
        kind: "file",
        mediaType: null,
        size: 0,
        dataBase64: null,
        text: null,
        status: "failed",
      },
    ];
    const parts = buildPromptContent("你好", atts);
    expect(parts).toEqual([
      { type: "text", text: "你好" },
      { type: "image", mediaType: "image/png", data: "AAAA", name: "a.png" },
      { type: "text", text: "[附件: n.md]\n# hi" },
    ]);
    expect(buildPromptContent("   ", [])).toEqual([]);
    expect(buildPromptContent("", [atts[2] as ComposerAttachment])).toEqual([]);
  });

  it("buildEventResultPayload 是 $events/result 的 args 本身（clientId/eventId/outcome）", () => {
    expect(buildEventResultPayload("cli-1", "evt-9", "allowed-once")).toEqual({
      clientId: "cli-1",
      eventId: "evt-9",
      outcome: { kind: "result", value: "allowed-once" },
    });
  });
});

describe("审批 / 提问映射", () => {
  it("mapApprovalWaterfall：从 approval/request 的 request 取 toolName/callId/reason", () => {
    const view = mapApprovalWaterfall("evt-1", "agent-1", {
      toolName: "pwsh",
      callId: "c1",
      reason: "运行命令",
    });
    expect(view).toMatchObject({
      eventId: "evt-1",
      agentId: "agent-1",
      toolName: "pwsh",
      callId: "c1",
      reason: "运行命令",
      status: "pending",
    });
    expect(approvalOutcomeValue("approve")).toBe("allowed-once");
    expect(approvalOutcomeValue("deny")).toBe("rejected");
    expect(mapApprovalWaterfall("e", "a", null).toolName).toBe("tool");
  });

  it("parseMcpToolName 拆 mcp__server__tool；其它返回 null", () => {
    expect(parseMcpToolName("mcp__fs__read_file")).toEqual({ serverName: "fs", tool: "read_file" });
    expect(parseMcpToolName("pwsh")).toBeNull();
    expect(parseMcpToolName("mcp__only")).toBeNull();
    expect(parseMcpToolName("mcp__srv__")).toBeNull();
  });

  it("mapQuestionRequest / buildQuestionAnswersValue / allQuestionsAnswered / skip", () => {
    const request = {
      questions: [
        {
          id: "q1",
          header: "选择方案",
          question: "用哪个？",
          options: [{ label: "A", description: "方案 A" }, { label: "B" }],
        },
        { id: "q2", question: "补充说明？", multiSelect: true },
        { question: "无 id 的题" },
      ],
    };
    const qs = mapQuestionRequest(request);
    expect(qs).toHaveLength(3);
    expect(qs[0]).toMatchObject({
      id: "q1",
      header: "选择方案",
      question: "用哪个？",
      multiple: false,
      allowFreeText: true,
      required: false,
    });
    expect(qs[0]?.options).toEqual([
      { value: "A", label: "A", description: "方案 A" },
      { value: "B", label: "B" },
    ]);
    expect(qs[1]?.multiple).toBe(true);
    expect(qs[1]?.options).toBeUndefined();
    expect(qs[2]?.id).toBe("q3");
    const view = mapQuestionWaterfall("evt-q", "agent-1", request);
    expect(view.questions).toHaveLength(3);
    expect(allQuestionsAnswered(view)).toBe(false);
    const answers = {
      q1: { questionId: "q1", selected: ["A"] },
      q2: { questionId: "q2", selected: [], freeText: "  自定义  " },
      q3: { questionId: "q3", selected: [] },
    };
    expect(allQuestionsAnswered({ ...view, answers })).toBe(true);
    expect(buildQuestionAnswersValue(view.questions, answers)).toEqual({
      answers: [
        { id: "q1", selected: ["A"] },
        { id: "q2", selected: [], custom: "自定义" },
        { id: "q3", selected: [] },
      ],
    });
  });
});

describe("导出 Markdown / 上下文用量文本", () => {
  it("exportConversationMarkdown：标题、角色分段、推理折叠、工具调用摘要、隐藏注入不进导出", () => {
    const messages: ChatMessageView[] = [
      msg({ id: "u1", role: "user", blocks: [{ type: "text", text: "解释一下" }] }),
      msg({
        id: "a1",
        role: "assistant",
        blocks: [
          { type: "reasoning", text: "先想" },
          { type: "text", text: "答案 **重要**" },
          { type: "tool-call", id: "t1" },
          { type: "image", mediaType: "image/png", name: "图.png", data: null, attachmentId: null },
          { type: "file", name: "报告.pdf", bytes: 10, attachmentId: null },
        ],
      }),
      msg({ id: "h1", role: "user", blocks: [{ type: "text", text: "注入" }], hidden: true }),
    ];
    const md = exportConversationMarkdown("我的会话", messages, {
      t1: { name: "pwsh", status: "success", result: "ok\n第二行" },
    });
    expect(md).toContain("# 我的会话");
    expect(md).toContain("## 你\n\n解释一下");
    expect(md).toContain("## 助手");
    expect(md).toContain("<details><summary>思考过程</summary>");
    expect(md).toContain("答案 **重要**");
    expect(md).toContain("- 工具 `pwsh`：success — ok 第二行");
    expect(md).toContain("[图片: 图.png]");
    expect(md).toContain("[文件: 报告.pdf]");
    expect(md).not.toContain("注入");
    expect(exportConversationMarkdown("  ", [])).toBe("# Chat\n");
  });

  it("safeExportFileName 清理非法字符并带 sessionId；formatTimestamp 对空值返回空串", () => {
    expect(safeExportFileName("我的/会话: 测试?", "mc-work-001")).toBe(
      "我的-会话-测试-mc-work-001.md"
    );
    expect(safeExportFileName("", "abc")).toBe("chat-abc.md");
    expect(safeExportFileName("t", "a b/c")).toBe("t-abc.md");
    expect(formatTimestamp(null)).toBe("");
    expect(formatTimestamp(0)).toBe("");
    expect(formatTimestamp(1700000000000)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it("usageTexts / computeContextUsage 反映 tokenMeter 投影", () => {
    const projections = normalizeProjections({
      tokenUsage: {
        uncachedInputTokens: 120,
        outputTokens: 80,
        cacheReadTokens: 40,
        cacheWriteTokens: 10,
      },
      contextPressure: { pressureTokens: 5000, projectedTokens: 6000, contextWindow: 10000 },
    });
    const usage = computeContextUsage(projections);
    expect(usage.totalTokens).toBe(250);
    expect(usage.ratio).toBeCloseTo(0.6);
    expect(usage.percent).toBe(60);
    const texts = usageTexts(usage);
    expect(texts.percent).toBe("60");
    expect(texts.detail).toBe("120 / 80 / 40 / 10");
    expect(createEmptyConversation("s").messages).toEqual([]);
  });
});
