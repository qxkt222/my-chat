// @vitest-environment jsdom
// stores/useSearchStore.test.ts — 搜索配置加载/保存、内嵌与跳转搜索、AI 摘要、历史（契约 §2.5）
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => {
  const settings = new Map<string, string>();
  return {
    settings,
    dbGetSetting: vi.fn<(key: string) => Promise<string>>(),
    dbSaveSetting: vi.fn<(key: string, value: string) => Promise<void>>(),
    webSearch: vi.fn<(query: string, opts: unknown) => Promise<string>>(),
    openUrl: vi.fn<(url: string) => Promise<void>>(),
    runSummarize: vi.fn(),
    t: vi.fn((key: string) => key),
    logDiag: vi.fn<(message: string) => void>(),
    showToast: vi.fn<(type: string, message: string) => void>(),
  };
});

vi.mock("@/lib/ipc/db", () => ({
  dbGetSetting: mocks.dbGetSetting,
  dbSaveSetting: mocks.dbSaveSetting,
}));
vi.mock("@/lib/ipc/search", () => ({ webSearch: mocks.webSearch }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("@/lib/summarize", () => ({ runSummarize: mocks.runSummarize }));
vi.mock("@/lib/i18n", () => ({ t: mocks.t }));
vi.mock("@/lib/ipc/diag", () => ({ logDiag: mocks.logDiag }));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));

import {
  useSearchStore,
  SEARCH_HISTORY_KEY,
  SEARCH_HISTORY_MAX,
  defaultSearchConfig,
  parseMaxResults,
  isValidMaxResults,
  normalizeSearchConfig,
  applySearchConfigPatch,
  buildWebSearchOptions,
  parseSearchResults,
  parseSearchHistory,
  pushSearchHistory,
  type SearchConfig,
  type SearchResultItem,
} from "./useSearchStore";
import { useSettingsStore } from "./useSettingsStore";
import { SEARCH_KEY_PROVIDER_IDS, providerKeySetting } from "@/lib/websearch/providers";

const MODEL = {
  name: "m1",
  provider: "openai",
  api_url: "https://api.example/v1",
  api_key: "sk-test",
  model: "gpt-test",
};

const RESULT: SearchResultItem = {
  title: "Rust",
  url: "https://www.rust-lang.org/",
  snippet: "A language empowering everyone.",
};

function resetStore(): void {
  useSearchStore.setState({
    loaded: false,
    config: defaultSearchConfig(),
    history: [],
    query: "",
    status: "idle",
    results: [],
    error: "",
    summary: { status: "idle", text: "" },
  });
}

function savedPairs(): Array<[string, string]> {
  return mocks.dbSaveSetting.mock.calls.map((c) => [c[0], c[1]]);
}

function withConfig(patch: Partial<SearchConfig>): void {
  useSearchStore.setState({ config: { ...defaultSearchConfig(), ...patch } });
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.settings.clear();
  localStorage.clear();
  mocks.dbGetSetting.mockImplementation(async (key: string) => mocks.settings.get(key) ?? "");
  mocks.dbSaveSetting.mockImplementation(async (key: string, value: string) => {
    mocks.settings.set(key, value);
  });
  mocks.openUrl.mockResolvedValue(undefined);
  mocks.t.mockImplementation((key: string) => key);
  resetStore();
  useSettingsStore.setState({ models: [], activeModel: "" });
});

// ── 默认值与纯函数 ────────────────────────────────────────

describe("默认配置与纯逻辑", () => {
  it("defaultSearchConfig 默认值符合契约 §2.5", () => {
    const cfg = defaultSearchConfig();
    expect(cfg.provider).toBe("duckduckgo");
    expect(cfg.mode).toBe("inline");
    expect(cfg.engine).toBe("bing");
    expect(cfg.aiSummary).toBe(false);
    expect(cfg.maxResults).toBe(10);
    expect(cfg.customEngines).toEqual([]);
    expect(cfg.searxngUrl).toBe("");
    expect(cfg.searxngUsername).toBe("");
    expect(cfg.searxngPassword).toBe("");
    expect(cfg.searxngEngines).toBe("");
    expect(Object.keys(cfg.keys).sort()).toEqual([...SEARCH_KEY_PROVIDER_IDS].sort());
    expect(Object.values(cfg.keys).every((v) => v === "")).toBe(true);
  });

  it("store 初始 state", () => {
    const s = useSearchStore.getState();
    expect(s.loaded).toBe(false);
    expect(s.status).toBe("idle");
    expect(s.results).toEqual([]);
    expect(s.error).toBe("");
    expect(s.history).toEqual([]);
    expect(s.summary).toEqual({ status: "idle", text: "" });
  });

  it("parseMaxResults：合法 1..50 取整，其余回退 10", () => {
    expect(parseMaxResults("1")).toBe(1);
    expect(parseMaxResults("50")).toBe(50);
    expect(parseMaxResults(" 25 ")).toBe(25);
    expect(parseMaxResults("0")).toBe(10);
    expect(parseMaxResults("51")).toBe(10);
    expect(parseMaxResults("abc")).toBe(10);
    expect(parseMaxResults("1.5")).toBe(10);
    expect(parseMaxResults("-3")).toBe(10);
    expect(parseMaxResults("")).toBe(10);
    expect(isValidMaxResults(1)).toBe(true);
    expect(isValidMaxResults(50)).toBe(true);
    expect(isValidMaxResults(0)).toBe(false);
    expect(isValidMaxResults(51)).toBe(false);
    expect(isValidMaxResults(2.5)).toBe(false);
  });

  it("normalizeSearchConfig：非法值回退默认", () => {
    const cfg = normalizeSearchConfig({
      provider: "unknown",
      mode: "weird",
      keys: {},
      searxngUrl: "",
      searxngUsername: "",
      searxngPassword: "",
      searxngEngines: "",
      engine: "nonexistent",
      customEngines: "{bad json",
      aiSummary: "yes",
      maxResults: "999",
    });
    expect(cfg.provider).toBe("duckduckgo");
    expect(cfg.mode).toBe("inline");
    expect(cfg.engine).toBe("bing");
    expect(cfg.customEngines).toEqual([]);
    expect(cfg.aiSummary).toBe(false);
    expect(cfg.maxResults).toBe(10);
    expect(cfg.keys["tavily"]).toBe("");
  });

  it("buildWebSearchOptions：普通服务商传 apiKey，忽略 searxng 字段", () => {
    const cfg: SearchConfig = {
      ...defaultSearchConfig(),
      provider: "tavily",
      keys: { ...defaultSearchConfig().keys, tavily: "tk" },
      maxResults: 5,
      searxngUrl: "https://sx.example",
      searxngEngines: "google",
      searxngUsername: "u",
      searxngPassword: "p",
    };
    expect(buildWebSearchOptions(cfg)).toEqual({
      provider: "tavily",
      maxResults: 5,
      apiKey: "tk",
    });
  });

  it("buildWebSearchOptions：duckduckgo 无 key 时只传 provider/maxResults", () => {
    expect(buildWebSearchOptions(defaultSearchConfig())).toEqual({
      provider: "duckduckgo",
      maxResults: 10,
    });
  });

  it("buildWebSearchOptions：searxng 传 apiHost/engines/basicAuth*，用户名空不传认证", () => {
    const full: SearchConfig = {
      ...defaultSearchConfig(),
      provider: "searxng",
      maxResults: 20,
      searxngUrl: "https://sx.example",
      searxngEngines: "google,bing",
      searxngUsername: "u",
      searxngPassword: "p",
    };
    expect(buildWebSearchOptions(full)).toEqual({
      provider: "searxng",
      maxResults: 20,
      apiHost: "https://sx.example",
      engines: "google,bing",
      basicAuthUsername: "u",
      basicAuthPassword: "p",
    });

    const minimal: SearchConfig = { ...defaultSearchConfig(), provider: "searxng" };
    expect(buildWebSearchOptions(minimal)).toEqual({ provider: "searxng", maxResults: 10 });
  });

  it("parseSearchResults：过滤无 url 项，缺失 title/snippet 补空串；坏结构抛错", () => {
    expect(
      parseSearchResults(
        JSON.stringify({
          provider: "x",
          query: "q",
          results: [
            { title: "A", url: "https://a.test", snippet: "s" },
            { url: "https://b.test" },
            { title: "no-url", snippet: "x" },
            null,
            "str",
          ],
        })
      )
    ).toEqual([
      { title: "A", url: "https://a.test", snippet: "s" },
      { title: "", url: "https://b.test", snippet: "" },
    ]);
    expect(() => parseSearchResults("not json")).toThrow();
    expect(() => parseSearchResults("null")).toThrow();
    expect(() => parseSearchResults('{"results":"nope"}')).toThrow();
    expect(() => parseSearchResults("{}")).toThrow();
  });

  it("parseSearchHistory：坏 JSON / 非数组 / 非法条目容错，去重并封顶 50", () => {
    expect(parseSearchHistory(null)).toEqual([]);
    expect(parseSearchHistory("")).toEqual([]);
    expect(parseSearchHistory("{bad")).toEqual([]);
    expect(parseSearchHistory('{"q":"a"}')).toEqual([]);
    expect(
      parseSearchHistory(
        JSON.stringify([
          { q: " a ", ts: 1 },
          { q: "b", ts: 2 },
          { q: "a", ts: 3 },
          { q: "", ts: 4 },
          { q: "c" },
          null,
          123,
        ])
      )
    ).toEqual([
      { q: "a", ts: 1 },
      { q: "b", ts: 2 },
      { q: "c", ts: 0 },
    ]);

    const many = Array.from({ length: 70 }, (_, i) => ({ q: `q${i}`, ts: i }));
    const parsed = parseSearchHistory(JSON.stringify(many));
    expect(parsed).toHaveLength(SEARCH_HISTORY_MAX);
    expect(parsed[0]).toEqual({ q: "q0", ts: 0 });
  });

  it("pushSearchHistory：同 q 去重置顶，空 query 忽略，最多 50", () => {
    const base = [
      { q: "a", ts: 1 },
      { q: "b", ts: 2 },
      { q: "a", ts: 0 },
    ];
    expect(pushSearchHistory(base, "b", 9)).toEqual([
      { q: "b", ts: 9 },
      { q: "a", ts: 1 },
    ]);
    expect(pushSearchHistory(base, "   ", 9)).toEqual(base);
    expect(pushSearchHistory(base, "  c  ", 5)[0]).toEqual({ q: "c", ts: 5 });

    const many = Array.from({ length: 60 }, (_, i) => ({ q: `q${i}`, ts: i }));
    const next = pushSearchHistory(many, "fresh", 100);
    expect(next).toHaveLength(SEARCH_HISTORY_MAX);
    expect(next[0]).toEqual({ q: "fresh", ts: 100 });
    expect(next[SEARCH_HISTORY_MAX - 1]).toEqual({ q: "q48", ts: 48 });
    expect(new Set(next.map((e) => e.q)).size).toBe(SEARCH_HISTORY_MAX);
  });

  it("applySearchConfigPatch：合法合并、非法抛错", () => {
    const cfg = defaultSearchConfig();
    const next = applySearchConfigPatch(cfg, {
      provider: "exa",
      mode: "jump",
      engine: "github",
      maxResults: 30,
      aiSummary: true,
      keys: { exa: "ek" },
      customEngines: [{ id: "mine", name: "Mine", template: "https://mine.test/?q={query}" }],
    });
    expect(next.provider).toBe("exa");
    expect(next.mode).toBe("jump");
    expect(next.engine).toBe("github");
    expect(next.maxResults).toBe(30);
    expect(next.aiSummary).toBe(true);
    expect(next.keys["exa"]).toBe("ek");
    expect(next.customEngines).toHaveLength(1);
    // 不改原对象
    expect(cfg.keys["exa"]).toBe("");

    expect(() => applySearchConfigPatch(cfg, { provider: "nope" })).toThrow("search_provider");
    expect(() => applySearchConfigPatch(cfg, { mode: "bad" as unknown as "jump" })).toThrow(
      "search_mode"
    );
    expect(() => applySearchConfigPatch(cfg, { engine: "ghost" })).toThrow("search_engine");
    expect(() => applySearchConfigPatch(cfg, { maxResults: 0 })).toThrow("search_max_results");
    expect(() =>
      applySearchConfigPatch(cfg, {
        customEngines: [{ id: "bad", name: "Bad", template: "https://x.test/no-placeholder" }],
      })
    ).toThrow("search_custom_engines");
    expect(() =>
      applySearchConfigPatch(cfg, {
        customEngines: [
          { id: "dup", name: "A", template: "https://a.test/?q={query}" },
          { id: "dup", name: "B", template: "https://b.test/?q={query}" },
        ],
      })
    ).toThrow("search_custom_engines");
  });

  it("applySearchConfigPatch：searxngUrl 非空须以 http:// 或 https:// 开头", () => {
    const cfg = defaultSearchConfig();
    expect(applySearchConfigPatch(cfg, { searxngUrl: "https://sx.example" }).searxngUrl).toBe(
      "https://sx.example"
    );
    expect(applySearchConfigPatch(cfg, { searxngUrl: "http://localhost:8080" }).searxngUrl).toBe(
      "http://localhost:8080"
    );
    expect(applySearchConfigPatch(cfg, { searxngUrl: "" }).searxngUrl).toBe("");
    expect(applySearchConfigPatch(cfg, { searxngUrl: "   " }).searxngUrl).toBe("");
    expect(() => applySearchConfigPatch(cfg, { searxngUrl: "localhost:8080" })).toThrow(
      "search.error.invalidSearxngUrl"
    );
    expect(() => applySearchConfigPatch(cfg, { searxngUrl: "ftp://sx.example" })).toThrow(
      "search.error.invalidSearxngUrl"
    );
  });

  it("clearResults：清空 status/results/error/summary，不动 query/历史，不写盘", () => {
    useSearchStore.setState({
      query: "rust",
      status: "done",
      results: [RESULT],
      error: "旧错误",
      summary: { status: "done", text: "旧摘要" },
      history: [{ q: "rust", ts: 1 }],
    });
    useSearchStore.getState().clearResults();
    const s = useSearchStore.getState();
    expect(s.status).toBe("idle");
    expect(s.results).toEqual([]);
    expect(s.error).toBe("");
    expect(s.summary).toEqual({ status: "idle", text: "" });
    expect(s.query).toBe("rust");
    expect(s.history).toEqual([{ q: "rust", ts: 1 }]);
    expect(mocks.dbSaveSetting).not.toHaveBeenCalled();
  });
});

// ── load ─────────────────────────────────────────────────

describe("load", () => {
  it("空设置 → 默认值；loaded=true", async () => {
    await useSearchStore.getState().load();
    const s = useSearchStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.config).toEqual(defaultSearchConfig());
    expect(s.history).toEqual([]);
  });

  it("读取 15 家 key 的字面量设置键（与 providerKeySetting 一致）", async () => {
    await useSearchStore.getState().load();
    const calledKeys = mocks.dbGetSetting.mock.calls.map((c) => c[0]);
    for (const id of SEARCH_KEY_PROVIDER_IDS) {
      expect(calledKeys).toContain(providerKeySetting(id));
    }
    expect(calledKeys).toContain("search_provider");
    expect(calledKeys).toContain("search_mode");
    expect(calledKeys).toContain("search_searxng_url");
    expect(calledKeys).toContain("search_searxng_username");
    expect(calledKeys).toContain("search_searxng_password");
    expect(calledKeys).toContain("search_searxng_engines");
    expect(calledKeys).toContain("search_engine");
    expect(calledKeys).toContain("search_custom_engines");
    expect(calledKeys).toContain("search_ai_summary");
    expect(calledKeys).toContain("search_max_results");
  });

  it("读取合法设置并解析 customEngines", async () => {
    const custom = [{ id: "mine", name: "Mine", template: "https://mine.test/?q={query}" }];
    mocks.settings.set("search_provider", "tavily");
    mocks.settings.set("search_mode", "jump");
    mocks.settings.set("search_zhipu_key", "zk");
    mocks.settings.set("search_tavily_key", "tk");
    mocks.settings.set("search_firecrawl_key", "fk");
    mocks.settings.set("search_searxng_url", "https://sx.example");
    mocks.settings.set("search_searxng_username", "u");
    mocks.settings.set("search_searxng_password", "p");
    mocks.settings.set("search_searxng_engines", "google,bing");
    mocks.settings.set("search_engine", "github");
    mocks.settings.set("search_custom_engines", JSON.stringify(custom));
    mocks.settings.set("search_ai_summary", "1");
    mocks.settings.set("search_max_results", "25");

    await useSearchStore.getState().load();
    const cfg = useSearchStore.getState().config;
    expect(cfg.provider).toBe("tavily");
    expect(cfg.mode).toBe("jump");
    expect(cfg.keys["zhipu"]).toBe("zk");
    expect(cfg.keys["tavily"]).toBe("tk");
    expect(cfg.keys["firecrawl"]).toBe("fk");
    expect(cfg.keys["exa"]).toBe("");
    expect(cfg.searxngUrl).toBe("https://sx.example");
    expect(cfg.searxngUsername).toBe("u");
    expect(cfg.searxngPassword).toBe("p");
    expect(cfg.searxngEngines).toBe("google,bing");
    expect(cfg.engine).toBe("github");
    expect(cfg.customEngines).toEqual(custom);
    expect(cfg.aiSummary).toBe(true);
    expect(cfg.maxResults).toBe(25);
  });

  it("search_engine 指向已配置的自定义引擎时保留", async () => {
    const custom = [{ id: "mine", name: "Mine", template: "https://mine.test/?q={query}" }];
    mocks.settings.set("search_custom_engines", JSON.stringify(custom));
    mocks.settings.set("search_engine", "mine");
    await useSearchStore.getState().load();
    expect(useSearchStore.getState().config.engine).toBe("mine");
  });

  it("非法值回退默认（provider / mode / maxResults / aiSummary / customEngines / engine）", async () => {
    mocks.settings.set("search_provider", "not-a-provider");
    mocks.settings.set("search_mode", "bogus");
    mocks.settings.set("search_max_results", "51");
    mocks.settings.set("search_ai_summary", "true");
    mocks.settings.set("search_custom_engines", "{bad json");
    mocks.settings.set("search_engine", "nonexistent");

    await useSearchStore.getState().load();
    const cfg = useSearchStore.getState().config;
    expect(cfg.provider).toBe("duckduckgo");
    expect(cfg.mode).toBe("inline");
    expect(cfg.maxResults).toBe(10);
    expect(cfg.aiSummary).toBe(false);
    expect(cfg.customEngines).toEqual([]);
    expect(cfg.engine).toBe("bing");
  });

  it("dbGetSetting 全部 reject 也不抛；loaded=true，回退默认", async () => {
    mocks.dbGetSetting.mockRejectedValue(new Error("ipc down"));
    await expect(useSearchStore.getState().load()).resolves.toBeUndefined();
    const s = useSearchStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.config).toEqual(defaultSearchConfig());
  });

  it("dbGetSetting 部分 reject：load 不抛，其余设置仍生效，该键回退空串", async () => {
    mocks.settings.set("search_provider", "tavily");
    mocks.settings.set("search_mode", "jump");
    mocks.settings.set("search_tavily_key", "tk");
    mocks.settings.set("search_searxng_url", "https://sx.example");
    mocks.dbGetSetting.mockImplementation(async (key: string) => {
      if (key === "search_tavily_key" || key === "search_searxng_url") {
        throw new Error("ipc partial failure");
      }
      return mocks.settings.get(key) ?? "";
    });

    await expect(useSearchStore.getState().load()).resolves.toBeUndefined();
    const s = useSearchStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.config.provider).toBe("tavily");
    expect(s.config.mode).toBe("jump");
    expect(s.config.keys["tavily"]).toBe("");
    expect(s.config.searxngUrl).toBe("");
  });

  it("读取 localStorage 历史；坏 JSON 容错为空数组", async () => {
    localStorage.setItem(
      SEARCH_HISTORY_KEY,
      JSON.stringify([
        { q: "rust", ts: 2 },
        { q: "tauri", ts: 1 },
      ])
    );
    await useSearchStore.getState().load();
    expect(useSearchStore.getState().history).toEqual([
      { q: "rust", ts: 2 },
      { q: "tauri", ts: 1 },
    ]);

    localStorage.setItem(SEARCH_HISTORY_KEY, "not-json");
    await useSearchStore.getState().load();
    expect(useSearchStore.getState().history).toEqual([]);
  });
});

// ── saveConfig ───────────────────────────────────────────

describe("saveConfig", () => {
  it("只写变化的设置键（含 15 家 _key 与 customEngines JSON），并更新 state", async () => {
    const custom = [{ id: "mine", name: "Mine", template: "https://mine.test/?q={query}" }];
    await useSearchStore.getState().saveConfig({
      provider: "tavily",
      mode: "jump",
      keys: { tavily: "tk" },
      searxngUrl: "https://sx.example",
      searxngUsername: "u",
      searxngPassword: "p",
      searxngEngines: "google,bing",
      engine: "google",
      customEngines: custom,
      aiSummary: true,
      maxResults: 20,
    });

    const pairs = savedPairs();
    expect(pairs).toContainEqual(["search_provider", "tavily"]);
    expect(pairs).toContainEqual(["search_mode", "jump"]);
    expect(pairs).toContainEqual(["search_tavily_key", "tk"]);
    expect(pairs).toContainEqual(["search_searxng_url", "https://sx.example"]);
    expect(pairs).toContainEqual(["search_searxng_username", "u"]);
    expect(pairs).toContainEqual(["search_searxng_password", "p"]);
    expect(pairs).toContainEqual(["search_searxng_engines", "google,bing"]);
    expect(pairs).toContainEqual(["search_engine", "google"]);
    expect(pairs).toContainEqual(["search_custom_engines", JSON.stringify(custom)]);
    expect(pairs).toContainEqual(["search_ai_summary", "1"]);
    expect(pairs).toContainEqual(["search_max_results", "20"]);
    // keys 只写变化的 provider（其余 14 家不写）
    const keyWrites = pairs.filter(([k]) => k.endsWith("_key"));
    expect(keyWrites).toEqual([["search_tavily_key", "tk"]]);
    expect(pairs).toHaveLength(11);

    const cfg = useSearchStore.getState().config;
    expect(cfg.provider).toBe("tavily");
    expect(cfg.mode).toBe("jump");
    expect(cfg.keys["tavily"]).toBe("tk");
    expect(cfg.engine).toBe("google");
    expect(cfg.customEngines).toEqual(custom);
    expect(cfg.aiSummary).toBe(true);
    expect(cfg.maxResults).toBe(20);
  });

  it("无变化时不写任何设置键；再次保存同值不重复写", async () => {
    await useSearchStore.getState().saveConfig({ maxResults: 15 });
    expect(savedPairs()).toEqual([["search_max_results", "15"]]);

    mocks.dbSaveSetting.mockClear();
    await useSearchStore.getState().saveConfig({ maxResults: 15 });
    expect(mocks.dbSaveSetting).not.toHaveBeenCalled();
  });

  it("仅改 keys 时只写对应 `search_<id>_key`；清空 key 写空串", async () => {
    await useSearchStore.getState().saveConfig({ keys: { zhipu: "zk", exa: "ek" } });
    expect(savedPairs()).toEqual([
      ["search_zhipu_key", "zk"],
      ["search_exa_key", "ek"],
    ]);

    mocks.dbSaveSetting.mockClear();
    await useSearchStore.getState().saveConfig({ keys: { zhipu: "" } });
    expect(savedPairs()).toEqual([["search_zhipu_key", ""]]);
    expect(useSearchStore.getState().config.keys["zhipu"]).toBe("");
  });

  it("非法 maxResults 抛错：不写设置键，不改 state", async () => {
    for (const bad of [0, 51, 2.5, Number.NaN]) {
      await expect(useSearchStore.getState().saveConfig({ maxResults: bad })).rejects.toThrow(
        "invalid search_max_results"
      );
    }
    expect(mocks.dbSaveSetting).not.toHaveBeenCalled();
    expect(useSearchStore.getState().config.maxResults).toBe(10);
  });

  it("非法 customEngines 抛错：不写设置键，不改 state", async () => {
    await expect(
      useSearchStore.getState().saveConfig({
        customEngines: [{ id: "x", name: "X", template: "https://x.test/no-query" }],
      })
    ).rejects.toThrow("invalid search_custom_engines");
    expect(mocks.dbSaveSetting).not.toHaveBeenCalled();
    expect(useSearchStore.getState().config.customEngines).toEqual([]);
  });

  it("非法 provider / mode / engine 抛错", async () => {
    await expect(useSearchStore.getState().saveConfig({ provider: "ghost" })).rejects.toThrow(
      "invalid search_provider"
    );
    await expect(
      useSearchStore.getState().saveConfig({ mode: "x" as unknown as "inline" })
    ).rejects.toThrow("invalid search_mode");
    await expect(useSearchStore.getState().saveConfig({ engine: "ghost" })).rejects.toThrow(
      "invalid search_engine"
    );
    expect(mocks.dbSaveSetting).not.toHaveBeenCalled();
  });

  it("customEngines JSON 读写往返：saveConfig → load 得到同一列表", async () => {
    const custom = [
      { id: "mine", name: "Mine", template: "https://mine.test/?q={query}" },
      { id: "docs", name: "Docs", template: "https://docs.test/s?q={query}&p=1" },
    ];
    await useSearchStore.getState().saveConfig({ customEngines: custom, engine: "mine" });
    expect(mocks.settings.get("search_custom_engines")).toBe(JSON.stringify(custom));
    expect(mocks.settings.get("search_engine")).toBe("mine");

    resetStore();
    await useSearchStore.getState().load();
    expect(useSearchStore.getState().config.customEngines).toEqual(custom);
    expect(useSearchStore.getState().config.engine).toBe("mine");
  });

  it("删除当前选中的自定义引擎时 engine 回退默认 bing 并落盘", async () => {
    const custom = [{ id: "mine", name: "Mine", template: "https://mine.test/?q={query}" }];
    withConfig({ engine: "mine", customEngines: custom });
    mocks.dbSaveSetting.mockClear();

    await useSearchStore.getState().saveConfig({ customEngines: [] });

    expect(useSearchStore.getState().config.engine).toBe("bing");
    const pairs = savedPairs();
    expect(pairs).toContainEqual(["search_engine", "bing"]);
    expect(pairs).toContainEqual(["search_custom_engines", "[]"]);
  });

  it("写设置失败时抛错且不更新 state", async () => {
    mocks.dbSaveSetting.mockRejectedValueOnce(new Error("disk full"));
    await expect(useSearchStore.getState().saveConfig({ maxResults: 30 })).rejects.toThrow(
      "disk full"
    );
    expect(useSearchStore.getState().config.maxResults).toBe(10);
  });

  it("searxngUrl 非法 scheme 抛错：不写设置键、不改 state", async () => {
    await expect(
      useSearchStore.getState().saveConfig({ searxngUrl: "localhost:8080" })
    ).rejects.toThrow("search.error.invalidSearxngUrl");
    await expect(
      useSearchStore.getState().saveConfig({ provider: "searxng", searxngUrl: "ftp://sx.example" })
    ).rejects.toThrow("search.error.invalidSearxngUrl");
    expect(mocks.dbSaveSetting).not.toHaveBeenCalled();
    expect(useSearchStore.getState().config.searxngUrl).toBe("");
    expect(useSearchStore.getState().config.provider).toBe("duckduckgo");
  });
});

// ── runSearch ────────────────────────────────────────────

describe("runSearch", () => {
  it("空 query（含纯空白）忽略：不调 IPC / 不调 openUrl / 不记历史 / 不改状态", async () => {
    await useSearchStore.getState().runSearch("");
    await useSearchStore.getState().runSearch("   \t ");

    expect(mocks.webSearch).not.toHaveBeenCalled();
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(useSearchStore.getState().history).toEqual([]);
    expect(useSearchStore.getState().query).toBe("");
    expect(useSearchStore.getState().status).toBe("idle");
    expect(localStorage.getItem(SEARCH_HISTORY_KEY)).toBeNull();
  });

  it("inline 成功：调 web_search（apiKey/maxResults）、status=done、解析 results、记历史", async () => {
    withConfig({
      provider: "tavily",
      keys: { ...defaultSearchConfig().keys, tavily: "tk" },
      maxResults: 5,
    });
    mocks.webSearch.mockResolvedValue(
      JSON.stringify({ provider: "tavily", query: "rust", results: [RESULT] })
    );

    await useSearchStore.getState().runSearch("  rust  ");

    expect(mocks.webSearch).toHaveBeenCalledTimes(1);
    expect(mocks.webSearch).toHaveBeenCalledWith("rust", {
      provider: "tavily",
      maxResults: 5,
      apiKey: "tk",
    });
    expect(mocks.openUrl).not.toHaveBeenCalled();
    const s = useSearchStore.getState();
    expect(s.status).toBe("done");
    expect(s.results).toEqual([RESULT]);
    expect(s.error).toBe("");
    expect(s.query).toBe("rust");
    expect(s.summary).toEqual({ status: "idle", text: "" });
    expect(s.history).toHaveLength(1);
    expect(s.history[0]?.q).toBe("rust");
    expect(typeof s.history[0]?.ts).toBe("number");
    expect(JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) ?? "[]")).toEqual(s.history);
    expect(mocks.runSummarize).not.toHaveBeenCalled();
  });

  it("inline searxng：传 apiHost / engines / basicAuthUsername / basicAuthPassword，不传 apiKey", async () => {
    withConfig({
      provider: "searxng",
      maxResults: 10,
      searxngUrl: "https://sx.example",
      searxngEngines: "google,bing",
      searxngUsername: "u",
      searxngPassword: "p",
    });
    mocks.webSearch.mockResolvedValue(JSON.stringify({ results: [RESULT] }));

    await useSearchStore.getState().runSearch("q");

    expect(mocks.webSearch).toHaveBeenCalledWith("q", {
      provider: "searxng",
      maxResults: 10,
      apiHost: "https://sx.example",
      engines: "google,bing",
      basicAuthUsername: "u",
      basicAuthPassword: "p",
    });
    const opts = mocks.webSearch.mock.calls[0]?.[1] as Record<string, unknown>;
    expect("apiKey" in opts).toBe(false);
  });

  it("inline 成功 + aiSummary 且有结果 → 自动触发摘要", async () => {
    withConfig({ aiSummary: true });
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    mocks.webSearch.mockResolvedValue(JSON.stringify({ results: [RESULT] }));
    mocks.runSummarize.mockResolvedValue({ summary: "要点摘要", complete: true });

    await useSearchStore.getState().runSearch("rust");
    await vi.waitFor(() => {
      expect(useSearchStore.getState().summary.status).toBe("done");
    });

    expect(useSearchStore.getState().status).toBe("done");
    expect(useSearchStore.getState().summary).toEqual({ status: "done", text: "要点摘要" });
    expect(mocks.runSummarize).toHaveBeenCalledTimes(1);
    const arg = mocks.runSummarize.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(arg.label).toBe("search-summary");
    expect(arg.temperature).toBe(0.3);
  });

  it("inline 成功 + aiSummary 但结果为空 → 不触发摘要", async () => {
    withConfig({ aiSummary: true });
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    mocks.webSearch.mockResolvedValue(JSON.stringify({ results: [] }));

    await useSearchStore.getState().runSearch("nothing");
    await Promise.resolve();

    expect(useSearchStore.getState().status).toBe("done");
    expect(useSearchStore.getState().results).toEqual([]);
    expect(mocks.runSummarize).not.toHaveBeenCalled();
    expect(useSearchStore.getState().summary.status).toBe("idle");
  });

  it("inline IPC reject → status=fallback + error，不自动开浏览器，仍记历史", async () => {
    mocks.webSearch.mockRejectedValue(new Error("HTTP 500: upstream down"));

    await useSearchStore.getState().runSearch("boom");

    const s = useSearchStore.getState();
    expect(s.status).toBe("fallback");
    expect(s.error).toBe("HTTP 500: upstream down");
    expect(s.results).toEqual([]);
    expect(s.summary).toEqual({ status: "idle", text: "" });
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(s.history.map((h) => h.q)).toEqual(["boom"]);
  });

  it("inline 返回坏 JSON / 缺 results → status=fallback + badResponse 文案，清掉旧结果与摘要", async () => {
    useSearchStore.setState({
      results: [RESULT],
      summary: { status: "done", text: "old" },
      status: "done",
    });
    mocks.webSearch.mockResolvedValueOnce("not json");
    await useSearchStore.getState().runSearch("bad");

    let s = useSearchStore.getState();
    expect(s.status).toBe("fallback");
    expect(s.error).toBe("search.error.badResponse");
    expect(s.results).toEqual([]);
    expect(s.summary).toEqual({ status: "idle", text: "" });

    mocks.webSearch.mockResolvedValueOnce(JSON.stringify({ foo: "bar" }));
    await useSearchStore.getState().runSearch("bad2");
    s = useSearchStore.getState();
    expect(s.status).toBe("fallback");
    expect(s.error).toBe("search.error.badResponse");
  });

  it("jump 模式：openExternalUrl(buildJumpUrl(模板, q))，不调 web_search，记历史", async () => {
    withConfig({ mode: "jump", engine: "bing" });

    await useSearchStore.getState().runSearch("hello world");

    expect(mocks.openUrl).toHaveBeenCalledTimes(1);
    expect(mocks.openUrl).toHaveBeenCalledWith("https://www.bing.com/search?q=hello%20world");
    expect(mocks.webSearch).not.toHaveBeenCalled();
    const s = useSearchStore.getState();
    expect(s.query).toBe("hello world");
    expect(s.status).toBe("idle");
    expect(s.history.map((h) => h.q)).toEqual(["hello world"]);
  });

  it("jump 模式使用自定义引擎模板", async () => {
    withConfig({
      mode: "jump",
      engine: "mine",
      customEngines: [{ id: "mine", name: "Mine", template: "https://mine.test/?q={query}" }],
    });

    await useSearchStore.getState().runSearch("abc");

    expect(mocks.openUrl).toHaveBeenCalledWith("https://mine.test/?q=abc");
    expect(mocks.webSearch).not.toHaveBeenCalled();
  });

  it("jump 模式找不到模板 → status=error + error + toast，不调 openUrl / IPC", async () => {
    withConfig({ mode: "jump", engine: "ghost", customEngines: [] });

    await useSearchStore.getState().runSearch("x");

    const s = useSearchStore.getState();
    expect(s.status).toBe("error");
    expect(s.error).toBe("search.error.engineMissing");
    expect(mocks.showToast).toHaveBeenCalledWith("error", "search.error.engineMissing");
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(mocks.webSearch).not.toHaveBeenCalled();
  });

  it("历史：同 q 去重置顶；超过 50 条淘汰最旧；跨搜索保留", async () => {
    withConfig({ mode: "jump", engine: "bing" });
    await useSearchStore.getState().runSearch("a");
    await useSearchStore.getState().runSearch("b");
    await useSearchStore.getState().runSearch("a");
    expect(useSearchStore.getState().history.map((h) => h.q)).toEqual(["a", "b"]);

    const many = Array.from({ length: SEARCH_HISTORY_MAX }, (_, i) => ({
      q: `old-${i}`,
      ts: i,
    }));
    useSearchStore.setState({ history: many });
    await useSearchStore.getState().runSearch("fresh");
    const hist = useSearchStore.getState().history;
    expect(hist).toHaveLength(SEARCH_HISTORY_MAX);
    expect(hist[0]?.q).toBe("fresh");
    expect(hist.map((h) => h.q)).not.toContain("old-49");
    expect(JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) ?? "[]")).toHaveLength(
      SEARCH_HISTORY_MAX
    );
  });

  it("并发乱序：B 先返回、A 后返回，最终保留 B 的结果/status/query", async () => {
    const a = deferred<string>();
    const b = deferred<string>();
    mocks.webSearch.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise);

    const pA = useSearchStore.getState().runSearch("queryA");
    const pB = useSearchStore.getState().runSearch("queryB");

    const resultB = { title: "B title", url: "https://b.example", snippet: "b" };
    b.resolve(JSON.stringify({ results: [resultB] }));
    await pB;
    let s = useSearchStore.getState();
    expect(s.status).toBe("done");
    expect(s.query).toBe("queryB");
    expect(s.results).toEqual([resultB]);

    // A 晚返回：被丢弃，不得覆盖 B
    a.resolve(
      JSON.stringify({ results: [{ title: "A title", url: "https://a.example", snippet: "a" }] })
    );
    await pA;

    s = useSearchStore.getState();
    expect(s.status).toBe("done");
    expect(s.query).toBe("queryB");
    expect(s.results).toEqual([resultB]);
    expect(s.error).toBe("");
  });

  it("并发乱序：先发起的 A 晚失败不覆盖 B 的成功状态", async () => {
    const a = deferred<string>();
    const b = deferred<string>();
    mocks.webSearch.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise);

    const pA = useSearchStore.getState().runSearch("queryA");
    const pB = useSearchStore.getState().runSearch("queryB");

    b.resolve(JSON.stringify({ results: [RESULT] }));
    await pB;
    a.reject(new Error("A upstream 500"));
    await pA;

    const s = useSearchStore.getState();
    expect(s.status).toBe("done");
    expect(s.error).toBe("");
    expect(s.results).toEqual([RESULT]);
    expect(s.query).toBe("queryB");
  });

  it("搜索等待期间 clearResults（切服务商/模式）：旧响应返回后被丢弃", async () => {
    const pending = deferred<string>();
    mocks.webSearch.mockImplementationOnce(() => pending.promise);
    const p = useSearchStore.getState().runSearch("rust");
    expect(useSearchStore.getState().status).toBe("searching");

    useSearchStore.getState().clearResults();
    expect(useSearchStore.getState().status).toBe("idle");

    pending.resolve(JSON.stringify({ results: [RESULT] }));
    await p;
    const s = useSearchStore.getState();
    expect(s.status).toBe("idle");
    expect(s.results).toEqual([]);
  });
});

// ── runSummary ───────────────────────────────────────────

describe("runSummary", () => {
  it("无模型（models 为空）→ summary error noModel，不调 runSummarize", async () => {
    useSearchStore.setState({ query: "rust", results: [RESULT] });
    await useSearchStore.getState().runSummary();

    expect(useSearchStore.getState().summary).toEqual({
      status: "error",
      text: "",
      error: "search.error.noModel",
    });
    expect(mocks.runSummarize).not.toHaveBeenCalled();
  });

  it("activeModel 在 models 中找不到 → summary error noModel", async () => {
    useSettingsStore.setState({ models: [MODEL], activeModel: "other" });
    useSearchStore.setState({ query: "rust", results: [RESULT] });
    await useSearchStore.getState().runSummary();

    expect(useSearchStore.getState().summary.error).toBe("search.error.noModel");
    expect(mocks.runSummarize).not.toHaveBeenCalled();
  });

  it("有模型且有结果 → 成功：summary done + text；参数经 toModelConfig", async () => {
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    useSearchStore.setState({ query: "rust 语言", results: [RESULT] });
    mocks.runSummarize.mockResolvedValue({ summary: "  关键要点  ", complete: true });

    await useSearchStore.getState().runSummary();

    expect(useSearchStore.getState().summary).toEqual({ status: "done", text: "关键要点" });
    expect(mocks.runSummarize).toHaveBeenCalledTimes(1);
    const arg = mocks.runSummarize.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(arg.model).toEqual({
      name: "m1",
      provider: "openai",
      api_url: "https://api.example/v1",
      api_key: "sk-test",
      model: "gpt-test",
    });
    expect(arg.label).toBe("search-summary");
    expect(arg.temperature).toBe(0.3);
    expect(String(arg.systemPrompt)).toContain("搜索摘要");
    expect(String(arg.userContent)).toContain("rust 语言");
    expect(String(arg.userContent)).toContain("https://www.rust-lang.org/");
  });

  it("不完整（complete=false）→ summary error + 保留半截文本", async () => {
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    useSearchStore.setState({ query: "q", results: [RESULT] });
    mocks.runSummarize.mockResolvedValue({ summary: "半截摘要", complete: false });

    await useSearchStore.getState().runSummary();

    expect(useSearchStore.getState().summary).toEqual({
      status: "error",
      text: "半截摘要",
      error: "search.error.summaryFailed",
    });
  });

  it("complete=true 但摘要空白 → summary error", async () => {
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    useSearchStore.setState({ query: "q", results: [RESULT] });
    mocks.runSummarize.mockResolvedValue({ summary: "   ", complete: true });

    await useSearchStore.getState().runSummary();

    expect(useSearchStore.getState().summary).toEqual({
      status: "error",
      text: "",
      error: "search.error.summaryFailed",
    });
  });

  it("有模型但无结果 → summary error noResults", async () => {
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    useSearchStore.setState({ query: "q", results: [] });

    await useSearchStore.getState().runSummary();

    expect(useSearchStore.getState().summary).toEqual({
      status: "error",
      text: "",
      error: "search.error.noResults",
    });
    expect(mocks.runSummarize).not.toHaveBeenCalled();
  });

  it("runSummarize 意外 reject → 捕获为 summary error，不向外抛", async () => {
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    useSearchStore.setState({ query: "q", results: [RESULT] });
    mocks.runSummarize.mockRejectedValue(new Error("stream exploded"));

    await expect(useSearchStore.getState().runSummary()).resolves.toBeUndefined();

    expect(useSearchStore.getState().summary).toEqual({
      status: "error",
      text: "",
      error: "stream exploded",
    });
  });

  it("摘要并发乱序：后发起的先返回，先发起的晚返回被丢弃", async () => {
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    useSearchStore.setState({ query: "q", results: [RESULT] });
    const first = deferred<{ summary: string; complete: boolean }>();
    const second = deferred<{ summary: string; complete: boolean }>();
    mocks.runSummarize
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const p1 = useSearchStore.getState().runSummary();
    const p2 = useSearchStore.getState().runSummary();
    expect(useSearchStore.getState().summary.status).toBe("loading");

    second.resolve({ summary: "新摘要", complete: true });
    await p2;
    expect(useSearchStore.getState().summary).toEqual({ status: "done", text: "新摘要" });

    first.resolve({ summary: "旧摘要", complete: true });
    await p1;
    expect(useSearchStore.getState().summary).toEqual({ status: "done", text: "新摘要" });
  });

  it("摘要并发乱序：先发起的晚失败不覆盖新摘要", async () => {
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    useSearchStore.setState({ query: "q", results: [RESULT] });
    const first = deferred<{ summary: string; complete: boolean }>();
    const second = deferred<{ summary: string; complete: boolean }>();
    mocks.runSummarize
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const p1 = useSearchStore.getState().runSummary();
    const p2 = useSearchStore.getState().runSummary();
    second.resolve({ summary: "新摘要", complete: true });
    await p2;

    first.reject(new Error("旧请求失败"));
    await p1;
    expect(useSearchStore.getState().summary).toEqual({ status: "done", text: "新摘要" });
  });

  it("摘要等待期间换了搜索 query/results：旧摘要回包被丢弃", async () => {
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    useSearchStore.setState({ query: "old", results: [RESULT] });
    const pending = deferred<{ summary: string; complete: boolean }>();
    mocks.runSummarize.mockImplementationOnce(() => pending.promise);
    const p = useSearchStore.getState().runSummary();

    // 新搜索（jump 模式）更新 query 并清空 results/summary
    withConfig({ mode: "jump", engine: "bing" });
    await useSearchStore.getState().runSearch("new");
    expect(useSearchStore.getState().query).toBe("new");

    pending.resolve({ summary: "旧结果摘要", complete: true });
    await p;
    expect(useSearchStore.getState().summary).toEqual({ status: "idle", text: "" });
  });
});

// ── 历史删除 / 清空 ───────────────────────────────────────

describe("历史删除与清空", () => {
  it("removeHistory 删除单条并写回 localStorage；不存在/空串为无操作", () => {
    const initial = [
      { q: "a", ts: 3 },
      { q: "b", ts: 2 },
      { q: "c", ts: 1 },
    ];
    useSearchStore.setState({ history: initial });
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(initial));

    useSearchStore.getState().removeHistory("b");
    expect(useSearchStore.getState().history).toEqual([
      { q: "a", ts: 3 },
      { q: "c", ts: 1 },
    ]);
    expect(JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) ?? "[]")).toEqual([
      { q: "a", ts: 3 },
      { q: "c", ts: 1 },
    ]);

    mocks.dbSaveSetting.mockClear();
    useSearchStore.getState().removeHistory("nope");
    expect(useSearchStore.getState().history).toHaveLength(2);

    useSearchStore.getState().removeHistory("   ");
    expect(useSearchStore.getState().history).toHaveLength(2);
  });

  it("clearHistory 清空内存并写回 localStorage", () => {
    useSearchStore.setState({
      history: [
        { q: "a", ts: 1 },
        { q: "b", ts: 2 },
      ],
    });
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify([{ q: "a", ts: 1 }]));

    useSearchStore.getState().clearHistory();

    expect(useSearchStore.getState().history).toEqual([]);
    expect(localStorage.getItem(SEARCH_HISTORY_KEY)).toBe("[]");
  });
});
