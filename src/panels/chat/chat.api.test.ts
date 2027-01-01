// panels/chat/chat.api.test.ts — 数据访问层 wire 契约测试（node 环境）。
// 用 createMockKernel / createMockHost 钉住每个 rpc/stream 调用的 ns / method / args 顶层键与嵌套 request 形状
// （与 docs/kernel-namespaces.md 方法表及 @deepseek-ai TYPERT 描述符一致）。
import { describe, expect, it } from "vitest";
import { createMockKernel } from "@/test/mockKernel";
import { createMockHost } from "@/test/mockHost";
import * as api from "./api";
import { bytesToBase64 } from "./logic";

describe("session ns（DSH 原生）wire 形状", () => {
  it("list → {_request:{}}；create → {request:{cwd,agentPreset}}（省略空字段）", async () => {
    const mock = createMockKernel({
      rpc: {
        "session/list": { items: [] },
        "session/create": { sessionId: "s-new", agentPreset: "mychat-work" },
      },
    });
    await api.listSessions(mock.client);
    expect(mock.calls[0]).toEqual({ ns: "session", method: "list", args: { _request: {} } });
    const created = await api.createSession(mock.client, {
      cwd: "C:/w/workspace",
      agentPreset: "mychat-work",
    });
    expect(created).toEqual({ sessionId: "s-new", agentPreset: "mychat-work" });
    expect(mock.calls[1]).toEqual({
      ns: "session",
      method: "create",
      args: { request: { cwd: "C:/w/workspace", agentPreset: "mychat-work" } },
    });
    await api.createSession(mock.client, {});
    expect(mock.calls[2]?.args).toEqual({ request: {} });
  });

  it("rename / fork / selectModel / cancel 均为 {request:{…}}", async () => {
    const mock = createMockKernel({
      rpc: {
        "session/rename": { title: "新标题", seq: 7 },
        "session/fork": { sessionId: "s-fork" },
        "session/selectModel": {
          selected: { provider: "deepseek", model: "deepseek-chat", reasoningEffort: "high" },
        },
        "session/cancel": { accepted: true },
      },
    });
    expect(await api.renameSession(mock.client, "s1", "新标题")).toEqual({
      title: "新标题",
      seq: 7,
    });
    expect(mock.calls[0]?.args).toEqual({ request: { sessionId: "s1", title: "新标题" } });
    expect(await api.forkSession(mock.client, "s1")).toBe("s-fork");
    expect(mock.calls[1]?.args).toEqual({ request: { sessionId: "s1" } });
    expect(await api.forkSession(mock.client, "s1", 12)).toBe("s-fork");
    expect(mock.calls[2]?.args).toEqual({ request: { sessionId: "s1", atSeq: 12 } });
    const sel = await api.selectSessionModel(mock.client, {
      sessionId: "s1",
      provider: "deepseek",
      model: "deepseek-chat",
      reasoningEffort: "high",
    });
    expect(sel).toEqual({ provider: "deepseek", model: "deepseek-chat", reasoningEffort: "high" });
    expect(mock.calls[3]?.args).toEqual({
      request: {
        sessionId: "s1",
        provider: "deepseek",
        model: "deepseek-chat",
        reasoningEffort: "high",
      },
    });
    await api.selectSessionModel(mock.client, {
      sessionId: "s1",
      provider: "p",
      model: "m",
      reasoningEffort: null,
    });
    expect(mock.calls[4]?.args).toEqual({
      request: { sessionId: "s1", provider: "p", model: "m" },
    });
    await api.cancelSession(mock.client, "s1");
    expect(mock.calls[5]?.args).toEqual({ request: { sessionId: "s1" } });
  });

  it("prompt → {request:{requestId,sessionId,mode,content}}，content 块按 wire 形（text/image/file）", async () => {
    const mock = createMockKernel({ rpc: { "session/prompt": { accepted: true } } });
    await api.promptSession(mock.client, {
      requestId: "req-1",
      sessionId: "s1",
      mode: "queue",
      content: [
        { type: "text", text: "你好" },
        { type: "image", mediaType: "image/png", data: "AAAA", name: "a.png" },
        { type: "image", mediaType: "image/jpeg", data: "BBBB" },
        { type: "file", receiptId: "rcpt-1" },
      ],
    });
    expect(mock.calls[0]).toEqual({
      ns: "session",
      method: "prompt",
      args: {
        request: {
          requestId: "req-1",
          sessionId: "s1",
          mode: "queue",
          content: [
            { type: "text", text: "你好" },
            { type: "image", mediaType: "image/png", data: "AAAA", name: "a.png" },
            { type: "image", mediaType: "image/jpeg", data: "BBBB" },
            { type: "file", receiptId: "rcpt-1" },
          ],
        },
      },
    });
    // 重新生成：空 content（DSH 视为 retry）
    await api.promptSession(mock.client, {
      requestId: "req-2",
      sessionId: "s1",
      mode: "steer",
      content: [],
    });
    expect(mock.calls[1]?.args).toEqual({
      request: { requestId: "req-2", sessionId: "s1", mode: "steer", content: [] },
    });
  });

  it("stream：follow / observeProjections / searchStream 的 args 顶层键均为 request", async () => {
    const mock = createMockKernel({
      streams: {
        "session/follow": [{ type: "snapshot" }],
        "session/observeProjections": [{ type: "ready" }],
        "session/searchStream": [{ type: "done", hasMore: false, available: true, complete: true }],
      },
    });
    const ac = new AbortController();
    for await (const frame of api.followSession(mock.client, "mc-work-1", ac.signal)) {
      expect(frame).toEqual({ type: "snapshot" });
    }
    const projFrames: unknown[] = [];
    for await (const frame of api.observeProjections(mock.client, "mc-work-1", ac.signal))
      projFrames.push(frame);
    const searchFrames: unknown[] = [];
    for await (const frame of api.searchSessions(mock.client, "部署", ac.signal))
      searchFrames.push(frame);
    expect(projFrames).toEqual([{ type: "ready" }]);
    expect(searchFrames).toEqual([
      { type: "done", hasMore: false, available: true, complete: true },
    ]);
    expect(mock.streamCalls[0]).toEqual({
      ns: "session",
      method: "follow",
      args: {
        request: {
          address: { kind: "session", sessionId: "mc-work-1" },
          assistantStream: true,
          activate: true,
        },
      },
    });
    expect(mock.streamCalls[1]).toEqual({
      ns: "session",
      method: "observeProjections",
      args: { request: { sessionId: "mc-work-1" } },
    });
    expect(mock.streamCalls[2]).toEqual({
      ns: "session",
      method: "searchStream",
      args: { request: { query: "部署", archived: "include" } },
    });
  });

  it("$events/result 的 args 就是 {clientId,eventId,outcome}（无外层包装键）", async () => {
    const mock = createMockKernel({ rpc: { "$events/result": { ok: true } } });
    await api.respondEvent(mock.client, {
      clientId: "cli-1",
      eventId: "evt-1",
      outcome: { kind: "result", value: "allowed-once" },
    });
    expect(mock.calls[0]).toEqual({
      ns: "$events",
      method: "result",
      args: {
        clientId: "cli-1",
        eventId: "evt-1",
        outcome: { kind: "result", value: "allowed-once" },
      },
    });
  });
});

describe("commands / subagents / llm / permissionPresets / agentPresets wire 形状", () => {
  it("commands/list 与 commands/execute 的 agent 形参 wire 名为 agentId", async () => {
    const mock = createMockKernel({
      rpc: {
        "commands/list": [{ name: "compact", description: "压缩", input: { hint: "" } }],
        "commands/execute": { commandId: "c1", result: { kind: "success", text: "已压缩" } },
      },
    });
    await api.listCommands(mock.client, "s1");
    expect(mock.calls[0]).toEqual({ ns: "commands", method: "list", args: { agentId: "s1" } });
    await api.executeCommand(mock.client, "s1", "/compact");
    expect(mock.calls[1]).toEqual({
      ns: "commands",
      method: "execute",
      args: { agentId: "s1", line: "/compact", submittedAttachments: [] },
    });
  });

  it("subagents/interruptByUser → {childSessionId}", async () => {
    const mock = createMockKernel({ rpc: { "subagents/interruptByUser": { accepted: true } } });
    await api.interruptSubagent(mock.client, "child-1");
    expect(mock.calls[0]).toEqual({
      ns: "subagents",
      method: "interruptByUser",
      args: { childSessionId: "child-1" },
    });
  });

  it("permissionPresets/catalog → {}；set → {request:{sessionId,preset}}；agentPresets/list、llm/listProviders → {}", async () => {
    const mock = createMockKernel({
      rpc: {
        "permissionPresets/catalog": { options: [], defaultOptions: [], defaultPreset: "ask" },
        "permissionPresets/set": { currentValue: "auto" },
        "agentPresets/list": { presets: [] },
        "llm/listProviders": [],
      },
    });
    await api.permissionCatalog(mock.client);
    await api.setPermissionPreset(mock.client, "s1", "auto");
    await api.listAgentPresets(mock.client);
    await api.listLlmProviders(mock.client);
    expect(mock.calls.map((c) => [c.ns, c.method, c.args])).toEqual([
      ["permissionPresets", "catalog", {}],
      ["permissionPresets", "set", { request: { sessionId: "s1", preset: "auto" } }],
      ["agentPresets", "list", {}],
      ["llm", "listProviders", {}],
    ]);
  });
});

describe("my-chat ns：providers / chat / translate / mcpPolicy", () => {
  it("providers/routes.list 与 defaults.get", async () => {
    const mock = createMockKernel({
      rpc: {
        "providers/routes.list": { routes: [], templateProviderId: "mychat-llm-template" },
        "providers/defaults.get": {
          defaults: {
            defaultRoute: "deepseek",
            defaultModel: "deepseek-chat",
            reasoningEffort: "high",
          },
        },
      },
    });
    await api.listRoutes(mock.client);
    expect(await api.getProviderDefaults(mock.client)).toEqual({
      defaultRoute: "deepseek",
      defaultModel: "deepseek-chat",
      reasoningEffort: "high",
    });
    expect(mock.calls[0]?.args).toEqual({});
    expect(mock.calls[1]?.args).toEqual({});
  });

  it("chat 元数据端点：listConversations/putConversation/pin/archive/project/setActive/bookmarks", async () => {
    const mock = createMockKernel({
      rpc: {
        "chat/listConversations": [],
        "chat/putConversation": { id: "s1" },
        "chat/pinConversation": { id: "s1", pinned: true },
        "chat/archiveConversation": { id: "s1", archived: true },
        "chat/setConversationProject": { id: "s1", project: "P1" },
        "chat/setActiveConversation": { ok: true },
        "chat/listBookmarksBySession": ["m1", "m2", 3],
        "chat/setBookmark": { bookmarked: true },
        "chat/listProjects": [],
        "chat/getGlobal": { pinnedOrder: [], archivedOrder: [] },
      },
    });
    await api.listConversations(mock.client);
    await api.putConversation(mock.client, {
      id: "s1",
      title: "新对话",
      agentPreset: "mychat-work",
      workMode: "work",
    });
    await api.pinConversation(mock.client, "s1", true);
    await api.archiveConversation(mock.client, "s1", true);
    await api.setConversationProject(mock.client, "s1", "P1");
    await api.setActiveConversation(mock.client, "work", "s1");
    expect(await api.listBookmarksBySession(mock.client, "s1")).toEqual(["m1", "m2"]);
    expect(await api.setBookmark(mock.client, "m1", "s1", true)).toBe(true);
    await api.listProjects(mock.client);
    await api.getChatGlobal(mock.client);
    expect(mock.calls.map((c) => [c.method, c.args])).toEqual([
      ["listConversations", {}],
      [
        "putConversation",
        { record: { id: "s1", title: "新对话", agentPreset: "mychat-work", workMode: "work" } },
      ],
      ["pinConversation", { sessionId: "s1", pinned: true }],
      ["archiveConversation", { sessionId: "s1", archived: true }],
      ["setConversationProject", { sessionId: "s1", project: "P1" }],
      ["setActiveConversation", { mode: "work", sessionId: "s1" }],
      ["listBookmarksBySession", { sessionId: "s1" }],
      ["setBookmark", { messageId: "m1", sessionId: "s1", bookmarked: true }],
      ["listProjects", {}],
      ["getGlobal", {}],
    ]);
  });

  it("translate/translate → {request:{text,targetLang}}；mcpPolicy/evaluateTool 与 grantTool", async () => {
    const mock = createMockKernel({
      rpc: {
        "translate/translate": {
          engine: "auxiliary",
          targetLang: "en",
          text: "Hello",
          chunks: 1,
          elapsedMs: 5,
        },
        "mcpPolicy/evaluateTool": {
          isMcp: true,
          serverName: "fs",
          serverId: "srv-1",
          tool: "read_file",
          decision: "ask",
        },
        "mcpPolicy/grantTool": { serverId: "srv-1", tool: "read_file" },
      },
    });
    expect(await api.translateText(mock.client, "你好", "en")).toEqual({
      text: "Hello",
      engine: "auxiliary",
    });
    expect(mock.calls[0]?.args).toEqual({ request: { text: "你好", targetLang: "en" } });
    const ev = await api.evaluateMcpTool(mock.client, "mcp__fs__read_file");
    expect(ev).toMatchObject({ serverId: "srv-1" });
    expect(mock.calls[1]?.args).toEqual({ toolName: "mcp__fs__read_file" });
    await api.grantMcpTool(mock.client, "srv-1", "read_file");
    expect(mock.calls[2]?.args).toEqual({ serverId: "srv-1", tool: "read_file", grantMinutes: 0 });
  });
});

describe("宿主桥封装", () => {
  it("resolveWorkspaceCwd = <dataRoot>/workspace；writeChatExport 写 v6/files/exports/chat/<name>", async () => {
    const mockHost = createMockHost();
    expect(await api.resolveWorkspaceCwd(mockHost.host)).toBe("C:/mock/com.my-chat/v6/workspace");
    const path = await api.writeChatExport(mockHost.host, "会话-s1.md", "# 导出\n");
    expect(path).toBe("C:/mock/com.my-chat/v6/files/exports/chat/会话-s1.md");
    expect(mockHost.getFile("C:/mock/com.my-chat/v6/files/exports/chat/会话-s1.md")).toBe(
      "# 导出\n"
    );
  });

  it("readHostAttachment：图片 → base64+mediaType；文本 → text；tts/clipboard 走 host", async () => {
    const mockHost = createMockHost();
    mockHost.setFile("C:/mock/com.my-chat/v6/files/a.png", new Uint8Array([137, 80, 78, 71]));
    mockHost.setFile("C:/mock/com.my-chat/v6/files/n.md", "# 笔记");
    const img = await api.readHostAttachment(
      mockHost.host,
      "C:/mock/com.my-chat/v6/files/a.png",
      "image/png",
      "a.png",
      bytesToBase64
    );
    expect(img).toMatchObject({
      kind: "image",
      mediaType: "image/png",
      name: "a.png",
      size: 4,
      text: null,
    });
    expect(img.dataBase64).toBe(bytesToBase64(new Uint8Array([137, 80, 78, 71])));
    const txt = await api.readHostAttachment(
      mockHost.host,
      "C:/mock/com.my-chat/v6/files/n.md",
      null,
      "n.md",
      bytesToBase64
    );
    expect(txt).toMatchObject({ kind: "file", text: "# 笔记", dataBase64: null });
    await api.ttsSpeak(mockHost.host, "朗读这段");
    expect(mockHost.ttss[0]?.text).toBe("朗读这段");
    await api.writeClipboard(mockHost.host, "复制内容");
    expect(mockHost.clipboard.text).toBe("复制内容");
  });
});
