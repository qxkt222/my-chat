// tests/plugins/legacy-plugins.test.ts — legacy v1：schema 校验 / 解释器 / beforeSend·afterResponse 管线 / slash 注册 /
// 内置 8 个逐一映射（经 LegacyCapabilityBridge 桩）/ 默认 bridge 的 wire 实参 / 受限 http。

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createMockKernel } from "@/test/mockKernel";
import { createMockHost } from "@/test/mockHost";
import {
  parsePluginJson,
  pluginCapabilities,
  toPluginRecord,
  validatePluginManifest,
} from "@/legacy-plugins/schema";
import {
  applyTransforms,
  buildConversationText,
  createDeclarativePlugin,
  derivePluginCapabilities,
  renderTemplate,
} from "@/legacy-plugins/interpreter";
import {
  LEGACY_BUILTIN_COMMANDS,
  builtinLegacyIds,
  containsChinese,
  createBuiltinLegacyPlugins,
  createDefaultLegacyBridge,
  mcmediaUrlOf,
} from "@/legacy-plugins/builtin";
import { LegacyPluginHost, LEGACY_ENABLED_KEY } from "@/legacy-plugins/pipeline";
import {
  PluginHttpError,
  buildHttpUrl,
  executeHttp,
  isHttpGranted,
  listHttpGrants,
} from "@/legacy-plugins/http";
import type {
  ConversationMessage,
  LegacyCapabilityBridge,
  PluginContext,
} from "@/legacy-plugins/types";
import type { StorageLike } from "@/plugins/v2/types";

const FIXTURES = path.resolve(__dirname, "../fixtures/plugins");
const SAMPLE_TEXT = readFileSync(path.join(FIXTURES, "legacy/declarative-sample.json"), "utf8");

function memoryStorage(): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map),
  };
}

interface StubBridge extends LegacyCapabilityBridge {
  calls: Array<{ fn: string; args: unknown[] }>;
}

function stubBridge(overrides: Partial<LegacyCapabilityBridge> = {}): StubBridge {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const record = (fn: string, args: unknown[]): void => {
    calls.push({ fn, args });
  };
  return {
    calls,
    translateText: async (text, target) => {
      record("translateText", [text, target]);
      return overrides.translateText ? await overrides.translateText(text, target) : "译文";
    },
    webSearch: async (query) => {
      record("webSearch", [query]);
      return overrides.webSearch ? await overrides.webSearch(query) : "RESULTS";
    },
    summarize: async (transcript) => {
      record("summarize", [transcript]);
      return overrides.summarize ? await overrides.summarize(transcript) : "SUMMARY";
    },
    generateImage: async (prompt) => {
      record("generateImage", [prompt]);
      return overrides.generateImage
        ? await overrides.generateImage(prompt)
        : [mcmediaUrlOf("generated/x.png")];
    },
    speak: async (text) => {
      record("speak", [text]);
      if (overrides.speak) await overrides.speak(text);
    },
    notify: (message) => {
      record("notify", [message]);
    },
  };
}

describe("legacy v1 schema（声明式 JSON）", () => {
  it("夹具合法并归一化 commands/prompts/http/transforms；capabilities 推导", () => {
    const res = parsePluginJson(SAMPLE_TEXT);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.id).toBe("com.example.wrap-up");
    expect(res.value.commands).toHaveLength(1);
    expect(res.value.transforms).toHaveLength(2);
    expect(res.value.http[0]?.method).toBe("GET");
    expect(pluginCapabilities(res.value)).toEqual(["command", "prompt", "http", "transform"]);
  });

  it("SCHEMA_TOO_NEW（schemaVersion 2）/ 非法正则 / 非 https URL / 禁止 header 被拒", () => {
    const raw = JSON.parse(SAMPLE_TEXT) as Record<string, unknown>;
    const tooNew = validatePluginManifest({ ...raw, schemaVersion: 2 });
    expect(tooNew.ok).toBe(false);
    if (!tooNew.ok) expect(tooNew.code).toBe("SCHEMA_TOO_NEW");
    const badRegex = validatePluginManifest({
      ...raw,
      transforms: [{ id: "t", pattern: "([", replacement: "", stage: "both" }],
    });
    expect(badRegex.ok).toBe(false);
    const httpUrl = validatePluginManifest({
      ...raw,
      http: [{ id: "h", method: "GET", urlTemplate: "http://example.com/x", headers: {} }],
    });
    expect(httpUrl.ok).toBe(false);
    const forbidden = validatePluginManifest({
      ...raw,
      http: [
        {
          id: "h",
          method: "GET",
          urlTemplate: "https://example.com/{{q}}",
          headers: { Host: "evil" },
        },
      ],
    });
    expect(forbidden.ok).toBe(false);
    const noVersion = validatePluginManifest({ ...raw, schemaVersion: 0 });
    expect(noVersion.ok).toBe(false);
  });
});

describe("legacy 解释器（无 eval）：transforms / 模板变量 / 命令", () => {
  const record = (() => {
    const res = parsePluginJson(SAMPLE_TEXT);
    if (!res.ok) throw new Error(res.errors.join());
    return toPluginRecord(res.value, true);
  })();
  const messages: ConversationMessage[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "帮我看看", model: null },
    { role: "assistant", content: "好的", model: "m1" },
  ];
  const ctx = (): PluginContext => ({
    pluginId: "com.example.wrap-up",
    notify: () => undefined,
    getConversationMessages: () => messages,
  });

  it("renderTemplate / buildConversationText 变量替换（未知变量保留）", () => {
    expect(renderTemplate("a {{x}} b {{y}}", { x: "1" })).toBe("a 1 b {{y}}");
    const text = buildConversationText(messages);
    expect(text).toContain("用户：\n帮我看看");
    expect(text).toContain("AI(m1)：\n好的");
  });

  it("beforeSend 只跑 input/both 变换；afterResponse 只跑 output/both 变换", () => {
    const plugin = createDeclarativePlugin(record);
    const bridge = stubBridge();
    expect(plugin.hooks.beforeSend?.("hello\n-- sent from my chat", ctx())).toBe("hello");
    expect(plugin.hooks.beforeSend?.("秘密基地", ctx())).toBe("秘密基地");
    expect(plugin.hooks.afterResponse?.("这是秘密基地", ctx())).toBe("这是某地");
    expect(plugin.hooks.afterResponse?.("x\n-- sent from my chat", ctx())).toBe(
      "x\n-- sent from my chat"
    );
    expect(applyTransforms("秘密基地\n-- sent from my chat", record.transforms, "input")).toBe(
      "秘密基地"
    );
    // stage 过滤：output 变换不作用于 input 阶段
    expect(applyTransforms("秘密基地", record.transforms, "input")).toBe("秘密基地");
    expect(plugin.capabilities).toEqual(["command", "prompt", "http", "transform"]);
    expect(plugin.source).toBe("installed");
    expect(derivePluginCapabilities(plugin)).toEqual(["command", "prompt", "http", "transform"]);
    void bridge;
  });

  it("onCommand 渲染模板（args / lastUserMessage / messageCount …）", async () => {
    const plugin = createDeclarativePlugin(record);
    expect(plugin.commands?.map((c) => c.cmd)).toEqual(["wrap"]);
    const out = await plugin.hooks.onCommand?.("wrap", "abc", ctx(), stubBridge());
    expect(out).toBe("[[wrap args=abc]]\n帮我看看");
    expect(await plugin.hooks.onCommand?.("other", "", ctx(), stubBridge())).toBeNull();
  });
});

describe("LegacyPluginHost：启用表 / beforeSend·afterResponse 管线 / slash 注册 / 声明式安装", () => {
  it("8 个内置默认停用；启用后进入 slash 注册表；停用后移除；持久化 plugin_enabled", () => {
    const storage = memoryStorage();
    const bridge = stubBridge();
    const host = new LegacyPluginHost({
      bridge,
      storage,
      notify: () => undefined,
      getConversationMessages: () => [],
    });
    expect(host.list().map((p) => p.manifest.id)).toEqual(builtinLegacyIds());
    expect(host.list()).toHaveLength(8);
    expect(host.list().every((p) => !p.enabled)).toBe(true);
    expect(host.slashCommands()).toEqual([]);
    expect(host.executeBeforeSend("```js\nconst a = 1;\n```")).not.toContain("Please review");
    expect(host.setEnabled("no-such", true)).toBe(false);

    expect(host.setEnabled("builtin-code-reviewer", true)).toBe(true);
    expect(host.executeBeforeSend("```js\nconst a = 1;\n```")).toContain(
      "[Please review the code above"
    );
    expect(host.executeBeforeSend("plain text")).toBe("plain text");
    expect(host.setEnabled("builtin-prompt-templates", true)).toBe(true);
    const slash = host.slashCommands().map((s) => s.cmd);
    expect(slash).toEqual(["prompts", "prompt"]);
    expect(JSON.parse(storage.getItem(LEGACY_ENABLED_KEY) ?? "[]")).toEqual([
      "builtin-code-reviewer",
      "builtin-prompt-templates",
    ]);

    // 新实例（同 storage）读回启用表
    const host2 = new LegacyPluginHost({ bridge, storage, getConversationMessages: () => [] });
    expect(host2.isEnabled("builtin-code-reviewer")).toBe(true);
    expect(host2.executeBeforeSend("const x = 1")).toContain("[Please review the code above");
    host2.setEnabled("builtin-code-reviewer", false);
    expect(host2.executeBeforeSend("const x = 1")).toBe("const x = 1");
    expect(host2.slashCommands().map((s) => s.cmd)).toEqual(["prompts", "prompt"]);
  });

  it("声明式插件安装：默认停用 → 启用后 transforms/命令生效；removeDeclarative 写墓碑；内置 id 不可覆盖", async () => {
    const storage = memoryStorage();
    const host = new LegacyPluginHost({
      bridge: stubBridge(),
      storage,
      getConversationMessages: () => [{ role: "user", content: "原文" }],
    });
    const res = host.installDeclarative(SAMPLE_TEXT);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.id).toBe("com.example.wrap-up");
    expect(res.replaced).toBe(false);
    expect(host.isEnabled("com.example.wrap-up")).toBe(false);
    // 停用时不参与管线
    expect(host.executeBeforeSend("a\n-- sent from my chat")).toBe("a\n-- sent from my chat");
    expect(await host.executeCommand("wrap", "z")).toBeNull();
    host.setEnabled("com.example.wrap-up", true);
    expect(host.executeBeforeSend("a\n-- sent from my chat")).toBe("a");
    expect(host.executeAfterResponse("秘密基地")).toBe("某地");
    expect(await host.executeCommand("wrap", "z")).toBe("[[wrap args=z]]\n原文");
    expect(host.slashCommands().map((s) => s.cmd)).toContain("wrap");
    expect(host.installedRecords().map((r) => r.id)).toEqual(["com.example.wrap-up"]);
    // 内置 legacy id 保留
    const conflict = host.installDeclarative({
      ...JSON.parse(SAMPLE_TEXT),
      id: "builtin-translator",
    });
    expect(conflict.ok).toBe(false);
    // 移除
    expect(host.removeDeclarative("builtin-tts")).toBe(false);
    expect(host.removeDeclarative("com.example.wrap-up")).toBe(true);
    expect(host.get("com.example.wrap-up")).toBeUndefined();
    expect(host.tombstones()).toEqual(["com.example.wrap-up"]);
    expect(host.installedRecords()).toEqual([]);
    // 新实例不再加载已删声明式插件
    const host2 = new LegacyPluginHost({
      bridge: stubBridge(),
      storage,
      getConversationMessages: () => [],
    });
    expect(host2.get("com.example.wrap-up")).toBeUndefined();
  });

  it("hook 抛错隔离：单个插件异常不影响其它插件与管线", async () => {
    const storage = memoryStorage();
    const bad = createDeclarativePlugin({
      schemaVersion: 1,
      id: "com.example.bad",
      name: "Bad",
      version: "1.0.0",
      description: "",
      author: "",
      commands: [],
      prompts: [],
      http: [],
      transforms: [{ id: "t", pattern: "x", replacement: "y", stage: "input" }],
      enabled: true,
    });
    bad.hooks.beforeSend = () => {
      throw new Error("hook exploded");
    };
    const logs: string[] = [];
    const host = new LegacyPluginHost({
      bridge: stubBridge(),
      storage,
      plugins: [bad, ...createBuiltinLegacyPlugins()],
      log: (m) => logs.push(m),
    });
    host.setEnabled("com.example.bad", true);
    host.setEnabled("builtin-code-reviewer", true);
    const out = host.executeBeforeSend("const a = 1");
    expect(out).toContain("[Please review the code above");
    expect(logs.some((l) => l.includes("hook exploded"))).toBe(true);
  });
});

describe("内置 8 个 legacy 插件逐一映射（stub bridge）", () => {
  function hostWith(messages: ConversationMessage[]): {
    host: LegacyPluginHost;
    bridge: StubBridge;
    notified: string[];
  } {
    const bridge = stubBridge();
    const notified: string[] = [];
    const host = new LegacyPluginHost({
      bridge,
      storage: memoryStorage(),
      notify: (m) => notified.push(m),
      getConversationMessages: () => messages,
    });
    return { host, bridge, notified };
  }

  it("命令元数据表：8 条 slash 命令（旧 commands.ts）与内置插件一一对应", () => {
    expect(LEGACY_BUILTIN_COMMANDS.map((c) => c.cmd)).toEqual([
      "translate",
      "search",
      "prompts",
      "prompt",
      "summarize",
      "image",
      "speak",
      "voice",
    ]);
    const byCmd = new Map<string, string>();
    for (const plugin of createBuiltinLegacyPlugins()) {
      for (const cmd of plugin.commands ?? []) byCmd.set(cmd.cmd, plugin.manifest.id);
    }
    expect(byCmd.get("translate")).toBe("builtin-translator");
    expect(byCmd.get("search")).toBe("builtin-web-search");
    expect(byCmd.get("prompts")).toBe("builtin-prompt-templates");
    expect(byCmd.get("summarize")).toBe("builtin-summarizer");
    expect(byCmd.get("image")).toBe("builtin-image-gen");
    expect(byCmd.get("speak")).toBe("builtin-tts");
    expect(byCmd.get("voice")).toBe("builtin-voice-input");
  });

  it("1 translator：/translate → bridge.translateText（中文→en / 英文→zh）", async () => {
    const zh = hostWith([{ role: "assistant", content: "你好世界" }]);
    zh.host.setEnabled("builtin-translator", true);
    const out = await zh.host.executeCommand("translate", "");
    expect(zh.bridge.calls[0]).toEqual({ fn: "translateText", args: ["你好世界", "en"] });
    expect(out).toBe("**译文(English)**\n译文");
    expect(zh.notified.some((m) => m.includes("正在翻译为 English"))).toBe(true);

    const en = hostWith([
      { role: "assistant", content: "hello world" },
      { role: "user", content: "last" },
    ]);
    en.host.setEnabled("builtin-translator", true);
    await en.host.executeCommand("translate", "");
    expect(en.bridge.calls[0]).toEqual({ fn: "translateText", args: ["hello world", "zh"] });
    expect(containsChinese("hello")).toBe(false);
    expect(containsChinese("hello 你好")).toBe(true);

    const empty = hostWith([]);
    empty.host.setEnabled("builtin-translator", true);
    expect(await empty.host.executeCommand("translate", "")).toBe("No message to translate.");
  });

  it("2 code-reviewer：beforeSend 对代码内容追加 review 提示；普通文本原样", () => {
    const { host } = hostWith([]);
    host.setEnabled("builtin-code-reviewer", true);
    expect(host.executeBeforeSend("function f() {}")).toContain("[Please review the code above");
    expect(host.executeBeforeSend("import x from 'y'")).toContain("[Please review the code above");
    expect(host.executeBeforeSend("今天天气不错")).toBe("今天天气不错");
  });

  it("3 prompt-templates：/prompts 列表与 /prompt n 模板", async () => {
    const { host } = hostWith([]);
    host.setEnabled("builtin-prompt-templates", true);
    const list = await host.executeCommand("prompts", "");
    expect(list?.split("\n")).toHaveLength(12);
    expect(list?.split("\n")[0]).toContain("1.");
    const second = await host.executeCommand("prompt", "2");
    expect(second).toBe("Find and fix the bug in this code. Provide corrected version:\n\n");
    expect(await host.executeCommand("prompt", "99")).toBe("Invalid number. Use /prompts");
  });

  it("4 web-search：/search q → bridge.webSearch；空参数给用法", async () => {
    const { host, bridge } = hostWith([]);
    host.setEnabled("builtin-web-search", true);
    expect(await host.executeCommand("search", "cats")).toBe("RESULTS");
    expect(bridge.calls[0]).toEqual({ fn: "webSearch", args: ["cats"] });
    expect(await host.executeCommand("search", "")).toBe("Usage: /search {query}");
  });

  it("5 summarizer：/summarize → bridge.summarize(transcript)；空会话提示", async () => {
    const { host, bridge } = hostWith([
      { role: "user", content: "问题" },
      { role: "assistant", content: "回答" },
    ]);
    host.setEnabled("builtin-summarizer", true);
    expect(await host.executeCommand("summarize", "")).toBe("SUMMARY");
    const passed = bridge.calls.find((c) => c.fn === "summarize")?.args[0] as string;
    expect(passed).toContain("用户：\n问题");
    expect(passed).toContain("AI：\n回答");
    const none = hostWith([]);
    none.host.setEnabled("builtin-summarizer", true);
    expect(await none.host.executeCommand("summarize", "")).toBe("No messages to summarize.");
  });

  it("6 voice-input：/voice 返回降级提示（WebView 无 Web Speech Recognition）", async () => {
    const { host } = hostWith([]);
    host.setEnabled("builtin-voice-input", true);
    const out = await host.executeCommand("voice", "");
    expect(out).toContain("语音输入暂不支持");
    expect(out).toContain("whisper");
  });

  it("7 image-gen：/image prompt → bridge.generateImage → markdown 图片（mcmedia）", async () => {
    const { host, bridge } = hostWith([]);
    host.setEnabled("builtin-image-gen", true);
    const out = await host.executeCommand("image", "a cat");
    expect(bridge.calls[0]).toEqual({ fn: "generateImage", args: ["a cat"] });
    expect(out).toBe("![generated](http://mcmedia.localhost/files/generated/x.png)");
    expect(mcmediaUrlOf("generated/图 1.png")).toBe(
      "http://mcmedia.localhost/files/generated/%E5%9B%BE%201.png"
    );
    expect(await host.executeCommand("image", "")).toBe("Usage: /image {prompt}");
  });

  it("8 tts：/speak → bridge.speak(最后一条 AI 回复截断 500 字符)", async () => {
    const long = "a".repeat(700);
    const { host, bridge } = hostWith([{ role: "assistant", content: long }]);
    host.setEnabled("builtin-tts", true);
    await host.executeCommand("speak", "");
    expect(bridge.calls[0]?.fn).toBe("speak");
    expect((bridge.calls[0]?.args[0] as string).length).toBe(500);
    const none = hostWith([]);
    none.host.setEnabled("builtin-tts", true);
    expect(await none.host.executeCommand("speak", "")).toBe("No AI response to speak.");
  });

  it("bridge 失败时命令返回可读错误文案（不抛给管线）", async () => {
    const bridge = stubBridge({
      translateText: async () => {
        throw new Error("engine down");
      },
      generateImage: async () => {
        throw new Error("sd offline");
      },
    });
    const host = new LegacyPluginHost({
      bridge,
      storage: memoryStorage(),
      getConversationMessages: () => [{ role: "assistant", content: "hi" }],
    });
    host.setEnabled("builtin-translator", true);
    host.setEnabled("builtin-image-gen", true);
    expect(await host.executeCommand("translate", "")).toContain("翻译失败: engine down");
    expect(await host.executeCommand("image", "x")).toContain("图片生成失败: sd offline");
  });
});

describe("默认 bridge（createDefaultLegacyBridge）：全部经 kernel/host 客户端，wire 实参名 = 形参名", () => {
  it("translate / searchWeb / notes.aiAction / media.imageGenerate / runtimes.ttsSpeak", async () => {
    const k = createMockKernel();
    k.handle("translate", "translate", () => ({
      text: "bonjour",
      engine: "google",
      targetLang: "fr",
    }));
    k.handle("searchWeb", "search", () => ({
      provider: "duckduckgo",
      query: "cats",
      results: [{ title: "Cats", url: "https://example.com/cats", snippet: "meow" }],
    }));
    k.handle("notes", "aiAction", () => ({ action: "summarize", text: "TL;DR", applied: false }));
    k.handle("media", "imageGenerate", () => ({
      provider: "sdwebui",
      images: [
        { path: "C:/x/gen-1.png", relPath: "generated/gen-1.png", mime: "image/png", bytes: 10 },
        { path: "C:/x/gen-2.png", relPath: "generated/gen 2.png", mime: "image/png", bytes: 10 },
      ],
    }));
    k.handle("runtimes", "ttsSpeak", () => null);
    const notified: string[] = [];
    const bridge = createDefaultLegacyBridge({ kernel: k.client, notify: (m) => notified.push(m) });

    expect(await bridge.translateText("hello", "fr" as unknown as "en")).toBe("bonjour");
    expect(k.calls.find((c) => c.method === "translate")?.args).toEqual({
      request: { text: "hello", targetLang: "fr" },
    });

    const searchText = await bridge.webSearch("cats");
    expect(searchText).toContain("Cats");
    expect(searchText).toContain("https://example.com/cats");
    expect(searchText).toContain("meow");
    expect(k.calls.find((c) => c.method === "search")?.args).toEqual({
      request: { query: "cats" },
    });

    expect(await bridge.summarize("transcript")).toBe("TL;DR");
    expect(k.calls.find((c) => c.method === "aiAction")?.args).toEqual({
      request: { action: "summarize", contentMd: "transcript", apply: false },
    });

    expect(await bridge.generateImage("a cat")).toEqual([
      "http://mcmedia.localhost/files/generated/gen-1.png",
      "http://mcmedia.localhost/files/generated/gen%202.png",
    ]);
    expect(k.calls.find((c) => c.method === "imageGenerate")?.args).toEqual({
      request: { prompt: "a cat" },
    });

    await bridge.speak("read this");
    expect(k.calls.find((c) => c.method === "ttsSpeak")?.args).toEqual({
      request: { text: "read this" },
    });

    bridge.notify("hey");
    expect(notified).toEqual(["hey"]);

    const emptySearch = createDefaultLegacyBridge({
      kernel: (() => {
        const kk = createMockKernel();
        kk.handle("searchWeb", "search", () => ({ results: [] }));
        return kk.client;
      })(),
    });
    expect(await emptySearch.webSearch("none")).toBe("No results found.");
  });

  it("speak 优先走 host.voice.ttsSpeak（SAPI）；generateImage 处理空 images", async () => {
    const k = createMockKernel();
    k.handle("media", "imageGenerate", () => ({ images: [] }));
    const mockHost = createMockHost();
    const bridge = createDefaultLegacyBridge({ kernel: k.client, host: mockHost.host });
    await bridge.speak("hi");
    expect(mockHost.ttss[0]?.text).toBe("hi");
    expect(k.calls.some((c) => c.method === "ttsSpeak")).toBe(false);
    expect(await bridge.generateImage("x")).toEqual([]);
  });
});

describe("legacy 受限 http（https + 显式授权 + 不跟重定向 + 截断）", () => {
  const spec = {
    id: "ping-api",
    method: "GET" as const,
    urlTemplate: "https://api.example.com/x?q={{q}}",
    headers: { Accept: "application/json" },
  };

  it("buildHttpUrl：模板变量 URL 编码；非 https / 缺变量 / 账号密码被拒", () => {
    expect(buildHttpUrl(spec.urlTemplate, { q: "a b" }).toString()).toBe(
      "https://api.example.com/x?q=a%20b"
    );
    expect(() => buildHttpUrl("http://example.com/x")).toThrow(PluginHttpError);
    expect(() => buildHttpUrl("https://example.com/{{missing}}")).toThrow("未填写的变量");
    expect(() => buildHttpUrl("https://user:pw@example.com/x")).toThrow("账号密码");
  });

  it("未授权 → authorization-required；authorize 拒绝 → authorization-denied；同意 → 写 plugin_http_grants_v1 并请求", async () => {
    const storage = memoryStorage();
    let fetchCalls = 0;
    const fetchImpl = (async () => {
      fetchCalls += 1;
      return new Response("ok-body", { status: 200 });
    }) as unknown as typeof fetch;

    await expect(
      executeHttp({ pluginId: "p1", spec, variables: { q: "1" }, storage, fetchImpl })
    ).rejects.toMatchObject({
      code: "authorization-required",
    });
    await expect(
      executeHttp({
        pluginId: "p1",
        spec,
        variables: { q: "1" },
        storage,
        fetchImpl,
        authorize: async () => false,
      })
    ).rejects.toMatchObject({ code: "authorization-denied" });
    expect(fetchCalls).toBe(0);

    const res = await executeHttp({
      pluginId: "p1",
      spec,
      variables: { q: "1" },
      storage,
      fetchImpl,
      authorize: async () => true,
      maxChars: 3,
    });
    expect(res).toEqual({
      status: 200,
      url: "https://api.example.com/x?q=1",
      body: "ok-",
      truncated: true,
    });
    expect(fetchCalls).toBe(1);
    expect(isHttpGranted("p1", "ping-api", storage)).toBe(true);
    expect(listHttpGrants("p1", storage)).toEqual(["p1::ping-api"]);
  });

  it("重定向被拒、非 2xx 报 http-error、禁止 header 被拒", async () => {
    const storage = memoryStorage();
    const grant = {
      pluginId: "p2",
      spec,
      variables: { q: "1" },
      storage,
      authorize: async () => true,
    };
    const redirectFetch = (async () => ({
      status: 302,
      ok: false,
      type: "basic",
      url: "",
    })) as unknown as typeof fetch;
    await expect(executeHttp({ ...grant, fetchImpl: redirectFetch })).rejects.toMatchObject({
      code: "redirect-blocked",
    });
    const errFetch = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await expect(executeHttp({ ...grant, fetchImpl: errFetch })).rejects.toMatchObject({
      code: "http-error",
    });
    await expect(
      executeHttp({
        pluginId: "p3",
        spec: { ...spec, headers: { Host: "evil" } },
        variables: { q: "1" },
        storage,
        authorize: async () => true,
        fetchImpl: errFetch,
      })
    ).rejects.toMatchObject({ code: "forbidden-header" });
    const netErr = (async () => {
      throw new Error("dns");
    }) as unknown as typeof fetch;
    await expect(executeHttp({ ...grant, fetchImpl: netErr })).rejects.toMatchObject({
      code: "network-error",
    });
  });

  it("LegacyPluginHost.executeDeclarativeHttp：按声明的 http id 执行；未知 id 拒绝", async () => {
    const storage = memoryStorage();
    const host = new LegacyPluginHost({
      bridge: stubBridge(),
      storage,
      getConversationMessages: () => [],
    });
    host.installDeclarative(SAMPLE_TEXT);
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return new Response("pong", { status: 200 });
    }) as unknown as typeof fetch;
    const res = await host.executeDeclarativeHttp("com.example.wrap-up", "ping-api", {
      variables: { q: "hi" },
      authorize: async () => true,
      fetchImpl,
    });
    expect(res.status).toBe(200);
    expect(res.body).toBe("pong");
    expect(calls).toEqual(["https://api.example.com/ping?q=hi"]);
    await expect(host.executeDeclarativeHttp("com.example.wrap-up", "nope", {})).rejects.toThrow(
      "未声明 http 能力"
    );
  });
});
