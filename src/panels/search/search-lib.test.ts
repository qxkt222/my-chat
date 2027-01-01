// src/panels/search/search-lib.test.ts — lib/websearch 接线层 + search 面板 model 单测（W7-C）。
import { describe, expect, it, vi } from "vitest";
import type { JsonObject, JsonValue } from "@/kernel/types";
import {
  JUMP_ENGINES,
  buildJumpUrl,
  isHttpUrl,
  openExternalUrl,
  parseCustomEngines,
  resolveJumpTemplate,
} from "@/lib/websearch/engines";
import {
  SEARCH_KEY_PROVIDER_IDS,
  SEARCH_PROVIDER_IDS,
  SEARCH_PROVIDERS,
  SEARXNG_PASSWORD_PATCH_KEY,
  getSearchProvider,
  providerKeyPatchKey,
  providerKeySetting,
} from "@/lib/websearch/providers";
import {
  SUMMARY_MAX_RESULTS,
  SUMMARY_MAX_USER_CHARS,
  SUMMARY_RPC_METHOD,
  SUMMARY_RPC_NS,
  buildSummaryPrompt,
  summarizeSearchResults,
  type SummaryRpc,
} from "@/lib/websearch/summary";
import {
  SEARCH_HISTORY_MAX,
  buildConfigPatch,
  defaultSearchConfig,
  historyDirPath,
  historyFilePath,
  hostOf,
  isValidCustomEngine,
  isValidHttpUrlLoose,
  isValidMaxResults,
  jumpEngineOptions,
  nextCustomEngineId,
  parseCatalog,
  parseConfigSnapshot,
  parseMaxResultsInput,
  parseSearchHistory,
  parseSearchResponse,
  pushSearchHistory,
  removeHistoryEntry,
  validateSettingsDraft,
  type SearchWebConfig,
} from "./model";

function createRpc(answer: (ns: string, method: string, args: JsonObject) => unknown) {
  const calls: { ns: string; method: string; args: JsonObject }[] = [];
  const rpc = vi.fn(
    async (ns: string, method: string, args: JsonObject = {}): Promise<JsonValue> => {
      calls.push({ ns, method, args });
      return (await answer(ns, method, args)) as JsonValue;
    }
  );
  const client: SummaryRpc = { rpc: rpc as unknown as SummaryRpc["rpc"] };
  return { client, calls };
}

describe("lib/websearch/engines 接线", () => {
  it("buildJumpUrl 编码 query 并替换全部占位符；resolveJumpTemplate 预置优先再自定义", () => {
    expect(buildJumpUrl("https://www.bing.com/search?q={query}", "a b&c")).toBe(
      "https://www.bing.com/search?q=a%20b%26c"
    );
    expect(buildJumpUrl("https://x.test/?a={query}&b={query}", "1")).toBe(
      "https://x.test/?a=1&b=1"
    );
    const custom = parseCustomEngines(
      JSON.stringify([{ id: "my_engine", name: "我的", template: "https://me.test/?q={query}" }])
    );
    expect(custom).toHaveLength(1);
    expect(resolveJumpTemplate("bing", custom)).toBe("https://www.bing.com/search?q={query}");
    expect(resolveJumpTemplate("my_engine", custom)).toBe("https://me.test/?q={query}");
    expect(resolveJumpTemplate("missing", custom)).toBeNull();
    expect(JUMP_ENGINES.filter((e) => e.group === "general")).toHaveLength(5);
    expect(JUMP_ENGINES.filter((e) => e.group === "site")).toHaveLength(6);
  });

  it("parseCustomEngines 宽容解析：坏 JSON/非数组 → []，非法项丢弃，重复 id 保留先出现项", () => {
    expect(parseCustomEngines("not json")).toEqual([]);
    expect(parseCustomEngines('{"a":1}')).toEqual([]);
    const parsed = parseCustomEngines(
      JSON.stringify([
        { id: "ok_1", name: " Ok ", template: " https://ok.test/?q={query} " },
        { id: "ok_1", name: "dup", template: "https://dup.test/?q={query}" },
        { id: "BAD ID", name: "x", template: "https://x.test/?q={query}" },
        { id: "ok_2", name: "", template: "https://x.test/?q={query}" },
        { id: "ok_3", name: "x", template: "ftp://x.test/?q={query}" },
        { id: "ok_4", name: "x", template: "https://x.test/no-placeholder" },
      ])
    );
    expect(parsed).toEqual([{ id: "ok_1", name: "Ok", template: "https://ok.test/?q={query}" }]);
  });

  it("openExternalUrl 只放行 http/https，永不抛错；opener 失败返回 false", async () => {
    expect(isHttpUrl("https://example.com")).toBe(true);
    expect(isHttpUrl("http://example.com")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("file:///C:/x")).toBe(false);
    expect(isHttpUrl("not a url")).toBe(false);

    const openUrl = vi.fn(async () => undefined);
    expect(await openExternalUrl({ openUrl }, "https://example.com/a")).toBe(true);
    expect(openUrl).toHaveBeenCalledWith("https://example.com/a");
    openUrl.mockClear();

    expect(await openExternalUrl({ openUrl }, "javascript:alert(1)")).toBe(false);
    expect(openUrl).not.toHaveBeenCalled();

    const failing = { openUrl: vi.fn(async () => Promise.reject(new Error("denied"))) };
    expect(await openExternalUrl(failing, "https://example.com")).toBe(false);
  });

  it("providers：17 家顺序不变，key 补丁键 <id>_key 与设置键 search_<id>_key 区分", () => {
    expect(SEARCH_PROVIDER_IDS).toHaveLength(17);
    expect(SEARCH_KEY_PROVIDER_IDS).toHaveLength(15);
    expect(SEARCH_PROVIDERS[0]?.id).toBe("zhipu");
    expect(SEARCH_PROVIDERS[16]?.id).toBe("duckduckgo");
    expect(providerKeyPatchKey("tavily")).toBe("tavily_key");
    expect(providerKeySetting("tavily")).toBe("search_tavily_key");
    expect(SEARXNG_PASSWORD_PATCH_KEY).toBe("searxng_password");
    expect(getSearchProvider("firecrawl")?.keyOptional).toBe(true);
  });
});

describe("lib/websearch/summary 接线（辅助模型经 notes/aiAction）", () => {
  it("buildSummaryPrompt：最多 8 条、snippet 截 300 字、总长 ≤6000 字", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      title: `T${i + 1}`,
      url: `https://e.test/${i + 1}`,
      snippet: "x".repeat(400),
    }));
    const prompt = buildSummaryPrompt("问题", many);
    expect(prompt.userContent.length).toBeLessThanOrEqual(SUMMARY_MAX_USER_CHARS);
    expect(prompt.userContent).toContain("搜索问题：问题");
    expect(Array.from(prompt.userContent).length).toBeLessThanOrEqual(SUMMARY_MAX_USER_CHARS);
    expect(prompt.userContent).not.toContain("11. T11");
    expect(SUMMARY_MAX_RESULTS).toBe(8);
    // snippet 超过 300 字时被截断并以 … 结尾
    const single = buildSummaryPrompt("q", [
      { title: "T", url: "https://e.test", snippet: "y".repeat(500) },
    ]);
    const snippetLine = single.userContent.split("\n").find((line) => line.startsWith("y"));
    expect(Array.from(snippetLine ?? "").length).toBe(300);
    expect(snippetLine?.endsWith("…")).toBe(true);
  });

  it("summarizeSearchResults 调 notes/aiAction（apply:false）并返回摘要文本；空结果不发 RPC", async () => {
    expect(SUMMARY_RPC_NS).toBe("notes");
    expect(SUMMARY_RPC_METHOD).toBe("aiAction");
    const { client, calls } = createRpc(() => ({
      action: "summarize",
      text: "  要点一\n要点二  ",
      applied: false,
    }));
    const results = [{ title: "Result A", url: "https://a.test", snippet: "snip" }];
    const outcome = await summarizeSearchResults(client, "我的问题", results);
    expect(outcome).toEqual({ ok: true, text: "要点一\n要点二" });
    const call = calls[0];
    expect(call?.ns).toBe("notes");
    expect(call?.method).toBe("aiAction");
    const request = call?.args.request as Record<string, unknown>;
    expect(request.action).toBe("summarize");
    expect(request.apply).toBe(false);
    expect(request.instruction).toContain("搜索摘要助手");
    expect(request.contentMd).toContain("搜索问题：我的问题");
    expect(request.contentMd).toContain("1. Result A");

    const none = await summarizeSearchResults(client, "q", []);
    expect(none.ok).toBe(false);
    expect(calls).toHaveLength(1);

    const blank = createRpc(() => ({ text: "   " }));
    const blankOutcome = await summarizeSearchResults(blank.client, "q", results);
    expect(blankOutcome).toEqual({ ok: false, text: "", error: "" });
  });

  it("summarizeSearchResults 永不抛错：内核错误带 error 与 code 返回", async () => {
    const { client } = createRpc(() => {
      throw Object.assign(new Error("未配置可用的辅助模型"), { code: "notes/llm-unavailable" });
    });
    const outcome = await summarizeSearchResults(client, "q", [
      { title: "T", url: "https://e.test", snippet: "" },
    ]);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe("未配置可用的辅助模型");
    expect(outcome.code).toBe("notes/llm-unavailable");
  });
});

describe("panels/search/model 归一与校验", () => {
  const baseConfig = defaultSearchConfig();

  it("parseCatalog / parseConfigSnapshot / parseSearchResponse 容错归一", () => {
    const catalog = parseCatalog({
      providers: [
        {
          id: "tavily",
          name: "Tavily",
          needsKey: true,
          keyOptional: false,
          needsHost: false,
          defaultHost: "https://api.tavily.com",
          keySetting: "search_tavily_key",
          keyRef: "MYCHAT_SETTING_SEARCH_TAVILY_KEY",
        },
        { nope: true },
      ],
      engines: [
        { id: "bing", name: "Bing", group: "general", template: "https://b.test/?q={query}" },
      ],
      defaults: { provider: "nope", mode: "weird", maxResults: 999, engine: "nope" },
    });
    expect(catalog.providers).toHaveLength(1);
    expect(catalog.providers[0]?.defaultHost).toBe("https://api.tavily.com");
    expect(catalog.engines).toHaveLength(1);
    expect(catalog.defaults.provider).toBe("duckduckgo");
    expect(catalog.defaults.mode).toBe("inline");
    expect(catalog.defaults.maxResults).toBe(10);
    expect(catalog.defaults.engine).toBe("bing");
    expect(() => parseCatalog({ providers: [] })).toThrow("无效数据");
    expect(() => parseCatalog({ providers: [], engines: [] })).toThrow("未返回服务商");

    const snap = parseConfigSnapshot({
      config: {
        provider: "tavily",
        mode: "jump",
        engine: "custom_x",
        customEngines: [{ id: "custom_x", name: "X", template: "https://x.test/?q={query}" }],
        aiSummary: true,
        maxResults: 20,
      },
      keys: { tavily: { configured: true, masked: "tvly-****" }, bad: "x" },
    });
    expect(snap.config.provider).toBe("tavily");
    expect(snap.config.mode).toBe("jump");
    expect(snap.config.engine).toBe("custom_x");
    expect(snap.config.aiSummary).toBe(true);
    expect(snap.config.maxResults).toBe(20);
    expect(snap.keys.tavily).toEqual({ configured: true, masked: "tvly-****" });
    expect(snap.keys.bad).toEqual({ configured: false });
    expect(() => parseConfigSnapshot({ keys: {} })).toThrow("格式无效");

    const res = parseSearchResponse({
      provider: "tavily",
      query: "q",
      results: [
        { title: " A ", url: " https://a.test ", snippet: " s " },
        { title: "no url" },
        "junk",
      ],
      rawCount: 5,
      truncated: true,
      tookMs: 33,
    });
    expect(res.results).toEqual([{ title: "A", url: "https://a.test", snippet: "s" }]);
    expect(res.rawCount).toBe(5);
    expect(res.truncated).toBe(true);
    expect(res.tookMs).toBe(33);
    expect(() => parseSearchResponse({ results: "x" })).toThrow("无效结果");
  });

  it("最大结果数与设置草稿校验", () => {
    expect(isValidMaxResults(1)).toBe(true);
    expect(isValidMaxResults(50)).toBe(true);
    expect(isValidMaxResults(0)).toBe(false);
    expect(isValidMaxResults(51)).toBe(false);
    expect(isValidMaxResults(10.5)).toBe(false);
    expect(parseMaxResultsInput(" 25 ")).toBe(25);
    expect(parseMaxResultsInput("0")).toBeNull();
    expect(parseMaxResultsInput("abc")).toBeNull();
    expect(isValidHttpUrlLoose("https://searx.example")).toBe(true);
    expect(isValidHttpUrlLoose("searx.example")).toBe(false);
    expect(isValidHttpUrlLoose("")).toBe(false);

    expect(isValidCustomEngine("My", "https://x.test/?q={query}")).toBe(true);
    expect(isValidCustomEngine("", "https://x.test/?q={query}")).toBe(false);
    expect(isValidCustomEngine("My", "https://x.test/")).toBe(false);
    expect(nextCustomEngineId([])).toBe("custom_1");
    expect(
      nextCustomEngineId([{ id: "custom_1", name: "a", template: "https://a/?q={query}" }])
    ).toBe("custom_2");

    expect(validateSettingsDraft(baseConfig, "10")).toMatchObject({ ok: true, maxResults: 10 });
    expect(validateSettingsDraft(baseConfig, "0")).toEqual({ ok: false, field: "maxResults" });
    expect(validateSettingsDraft({ ...baseConfig, searxngUrl: "bad" }, "10")).toEqual({
      ok: false,
      field: "searxngUrl",
    });
    expect(
      validateSettingsDraft(
        {
          ...baseConfig,
          customEngines: [{ id: "x", name: "", template: "bad" }],
        },
        "10"
      )
    ).toEqual({ ok: false, field: "customEngines" });
    expect(
      validateSettingsDraft({ ...baseConfig, searxngUrl: " https://s.example " }, "50")
    ).toMatchObject({
      ok: true,
      maxResults: 50,
      searxngUrl: "https://s.example",
    });
  });

  it("buildConfigPatch 只输出变化字段；jumpEngineOptions 分组前缀", () => {
    const next: SearchWebConfig = {
      ...baseConfig,
      provider: "tavily",
      mode: "jump",
      engine: "google",
      aiSummary: true,
      maxResults: 20,
    };
    expect(buildConfigPatch(baseConfig, next)).toEqual({
      provider: "tavily",
      mode: "jump",
      engine: "google",
      aiSummary: true,
      maxResults: 20,
    });
    expect(buildConfigPatch(baseConfig, { ...baseConfig })).toEqual({});
    const custom = [{ id: "c1", name: "Mine", template: "https://m.test/?q={query}" }];
    expect(buildConfigPatch(baseConfig, { ...baseConfig, customEngines: custom })).toEqual({
      customEngines: custom,
    });

    const options = jumpEngineOptions(
      [{ id: "bing", name: "Bing", group: "general", template: "https://b/?q={query}" }],
      custom,
      { general: "通用", site: "站内", custom: "自定义" }
    );
    expect(options).toEqual([
      { value: "bing", label: "通用 · Bing" },
      { value: "c1", label: "自定义 · Mine" },
    ]);
    expect(hostOf("https://sub.example.com/x")).toBe("sub.example.com");
    expect(hostOf("not a url")).toBe("not a url");
  });

  it("搜索历史：解析容错 / 置顶去重 / 上限 50 / 删除 / 路径", () => {
    expect(parseSearchHistory(null)).toEqual([]);
    expect(parseSearchHistory("{bad")).toEqual([]);
    expect(
      parseSearchHistory(
        JSON.stringify([{ q: " a ", ts: 1 }, { q: "a", ts: 2 }, { q: "" }, { q: "b" }, 5])
      )
    ).toEqual([
      { q: "a", ts: 1 },
      { q: "b", ts: 0 },
    ]);

    let list = pushSearchHistory([], "one", 1);
    list = pushSearchHistory(list, "two", 2);
    list = pushSearchHistory(list, "one", 3);
    expect(list).toEqual([
      { q: "one", ts: 3 },
      { q: "two", ts: 2 },
    ]);
    expect(pushSearchHistory(list, "   ", 9)).toEqual(list);
    for (let i = 0; i < 80; i += 1) list = pushSearchHistory(list, `q${i}`, i);
    expect(list).toHaveLength(SEARCH_HISTORY_MAX);
    expect(list[0]?.q).toBe("q79");

    expect(removeHistoryEntry(list, " q79 ").some((e) => e.q === "q79")).toBe(false);
    expect(historyFilePath("C:\\v6\\files")).toBe("C:\\v6\\files\\search\\history.json");
    expect(historyFilePath("/home/u/v6/files/")).toBe("/home/u/v6/files/search/history.json");
    expect(historyDirPath("C:\\v6\\files")).toBe("C:\\v6\\files\\search");
  });
});
