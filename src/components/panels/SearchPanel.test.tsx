// @vitest-environment jsdom
//
// panels/SearchPanel.test.tsx — 搜索聚合面板行为测试（契约 §3.2）。
//
// 覆盖：
//   · 搜索 / 设置两个 tab 渲染；
//   · 内嵌聚合：回车 / 按钮提交 → 结果渲染（服务商、条数、host、snippet）→ 标题与
//     「在 host 打开」按钮调 openUrl；搜索页切换模式/服务商/引擎持久化；
//   · 失败 fallback：错误条 + 跳转引擎按钮调 openUrl；跳转模式提交直接调 openUrl；
//   · 历史：最多展示 20 条、点击重搜、单条删除、清空；
//   · 设置页：服务商字段切换（duckduckgo / searxng / API key / firecrawl 可选）、
//     保存调 saveConfig 并写设置键 + showToast、非法输入内联报错、自定义引擎增删；
//   · AI 摘要区：loading / done / error 与「重新生成」。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => {
  const settings = new Map<string, string>();
  return {
    settings,
    dbGetSetting: vi.fn<(key: string) => Promise<string>>(),
    dbSaveSetting: vi.fn<(key: string, value: string) => Promise<void>>(),
    webSearch: vi.fn<(query: string, opts: unknown) => Promise<string>>(),
    openUrl: vi.fn<(url: string) => Promise<void>>(),
    runSummarize: vi.fn(),
    showToast: vi.fn<(type: string, message: string) => void>(),
    logDiag: vi.fn<(message: string) => void>(),
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  convertFileSrc: (p: string) => `asset://${p}`,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("@/lib/ipc/db", () => ({
  dbGetSetting: mocks.dbGetSetting,
  dbSaveSetting: mocks.dbSaveSetting,
}));
vi.mock("@/lib/ipc/search", () => ({ webSearch: mocks.webSearch }));
vi.mock("@/lib/summarize", () => ({ runSummarize: mocks.runSummarize }));
vi.mock("@/lib/ipc/diag", () => ({ logDiag: mocks.logDiag }));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));

const i18nMock = vi.hoisted(() => ({
  // 带 vars 的 key 拼上变量值，便于断言「在 {host} 打开」等含占位文案
  translate: (key: string, vars?: Record<string, string | number>) => {
    if (vars === undefined) return key;
    return `${key}(${Object.values(vars).join(",")})`;
  },
}));
vi.mock("@/lib/i18n", () => ({
  useT: () => i18nMock.translate,
  t: i18nMock.translate,
}));

import { SearchPanel } from "./SearchPanel";
import {
  SEARCH_HISTORY_KEY,
  defaultSearchConfig,
  useSearchStore,
  type SearchConfig,
  type SearchHistoryEntry,
  type SearchResultItem,
} from "@/stores/useSearchStore";
import { useSettingsStore } from "@/stores/useSettingsStore";

const RESULTS: SearchResultItem[] = [
  {
    title: "Rust",
    url: "https://www.rust-lang.org/",
    snippet: "A language empowering everyone.",
  },
  {
    title: "Rust Book",
    url: "https://doc.rust-lang.org/book/",
    snippet: "The Rust Programming Language.",
  },
];

const MODEL = {
  name: "m1",
  provider: "openai",
  api_url: "https://api.example/v1",
  api_key: "sk-test",
  model: "gpt-test",
};

function resetSearchStore(patch: Partial<ReturnType<typeof useSearchStore.getState>> = {}): void {
  useSearchStore.setState({
    loaded: true,
    config: defaultSearchConfig(),
    history: [],
    query: "",
    status: "idle",
    results: [],
    error: "",
    summary: { status: "idle", text: "" },
    ...patch,
  });
}

function configWith(patch: Partial<SearchConfig>): SearchConfig {
  return { ...defaultSearchConfig(), ...patch };
}

function savedPairs(): Array<[string, string]> {
  return mocks.dbSaveSetting.mock.calls.map((c) => [c[0], c[1]]);
}

function typeQuery(value: string): HTMLInputElement {
  const input = screen.getByLabelText("search.placeholder") as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  return input;
}

function openSettings(): void {
  fireEvent.click(screen.getByRole("tab", { name: "search.tab.settings" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.settings.clear();
  mocks.dbGetSetting.mockImplementation(async (key: string) => mocks.settings.get(key) ?? "");
  mocks.dbSaveSetting.mockImplementation(async (key: string, value: string) => {
    mocks.settings.set(key, value);
  });
  mocks.webSearch.mockResolvedValue(JSON.stringify({ provider: "duckduckgo", results: RESULTS }));
  mocks.openUrl.mockResolvedValue(undefined);
  mocks.runSummarize.mockResolvedValue({ summary: "概括", complete: true });
  resetSearchStore();
  useSettingsStore.setState({ models: [], activeModel: "" });
});

afterEach(cleanup);

describe("SearchPanel — 外壳与 tabs", () => {
  it("渲染搜索/设置两个 tab，默认显示搜索页空态", () => {
    render(<SearchPanel />);
    expect(screen.getByRole("tab", { name: "search.tab.search" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "search.tab.settings" })).toBeTruthy();
    expect(screen.getByTestId("search-tab")).toBeTruthy();
    expect(screen.getByTestId("ui-empty-state")).toBeTruthy();
    // 默认 aiSummary=false：不显示摘要区
    expect(screen.queryByTestId("search-summary")).toBeNull();

    openSettings();
    expect(screen.getByTestId("search-settings-tab")).toBeTruthy();
    expect(screen.queryByTestId("search-tab")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "search.tab.search" }));
    expect(screen.getByTestId("search-tab")).toBeTruthy();
  });
});

describe("SearchPanel — 内嵌聚合搜索", () => {
  it("回车提交 → 显示加载/结果；点击标题与「在 host 打开」调 openUrl", async () => {
    let resolveSearch: (raw: string) => void = () => {};
    mocks.webSearch.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveSearch = resolve;
        })
    );
    render(<SearchPanel />);
    const input = typeQuery("rust");
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByTestId("ui-loading-state")).toBeTruthy();
    expect(mocks.webSearch).toHaveBeenCalledWith("rust", {
      provider: "duckduckgo",
      maxResults: 10,
    });

    resolveSearch(JSON.stringify({ provider: "duckduckgo", results: RESULTS }));

    const results = await screen.findByTestId("search-results");
    expect(within(results).getByText("search.provider.duckduckgo")).toBeTruthy();
    expect(within(results).getByText("search.resultCount(2)")).toBeTruthy();

    const items = screen.getAllByTestId("search-result-item");
    expect(items).toHaveLength(2);
    const first = items[0];
    if (first === undefined) throw new Error("缺少结果项");
    expect(within(first).getByText("Rust")).toBeTruthy();
    expect(within(first).getByText("www.rust-lang.org")).toBeTruthy();
    expect(within(first).getByText("A language empowering everyone.")).toBeTruthy();
    const openBtn = within(first).getByTestId("search-result-open");
    expect(openBtn.textContent).toBe("search.openInHost(www.rust-lang.org)");

    fireEvent.click(within(first).getByRole("button", { name: "Rust" }));
    await waitFor(() => {
      expect(mocks.openUrl).toHaveBeenCalledWith("https://www.rust-lang.org/");
    });
    fireEvent.click(openBtn);
    await waitFor(() => {
      expect(mocks.openUrl).toHaveBeenCalledTimes(2);
    });
    expect(mocks.openUrl).toHaveBeenLastCalledWith("https://www.rust-lang.org/");
  });

  it("点击「搜索」按钮提交内嵌搜索", async () => {
    render(<SearchPanel />);
    typeQuery("tauri");
    fireEvent.click(screen.getByRole("button", { name: "search.searchButton" }));

    await waitFor(() => {
      expect(mocks.webSearch).toHaveBeenCalledWith("tauri", {
        provider: "duckduckgo",
        maxResults: 10,
      });
    });
    expect(await screen.findByTestId("search-results")).toBeTruthy();
    expect(screen.getAllByTestId("search-result-item")).toHaveLength(2);
  });

  it("空结果时显示「没有找到结果」空态", async () => {
    mocks.webSearch.mockResolvedValue(JSON.stringify({ provider: "duckduckgo", results: [] }));
    render(<SearchPanel />);
    typeQuery("zzzz");
    fireEvent.click(screen.getByRole("button", { name: "search.searchButton" }));

    await waitFor(() => expect(screen.getByTestId("search-results")).toBeTruthy());
    expect(screen.getByText("search.noResults.title")).toBeTruthy();
    expect(screen.getByText("search.resultCount(0)")).toBeTruthy();
  });

  it("搜索页切换服务商 / 模式 / 引擎会通过 saveConfig 持久化", async () => {
    render(<SearchPanel />);
    fireEvent.change(screen.getByLabelText("search.providerLabel"), {
      target: { value: "tavily" },
    });
    await waitFor(() => {
      expect(savedPairs()).toContainEqual(["search_provider", "tavily"]);
    });

    fireEvent.change(screen.getByLabelText("search.modeLabel"), { target: { value: "jump" } });
    await waitFor(() => {
      expect(savedPairs()).toContainEqual(["search_mode", "jump"]);
    });
    // 跳转模式：显示引擎选择而非服务商
    expect(screen.queryByLabelText("search.providerLabel")).toBeNull();
    fireEvent.change(screen.getByLabelText("search.engineLabel"), {
      target: { value: "github" },
    });
    await waitFor(() => {
      expect(savedPairs()).toContainEqual(["search_engine", "github"]);
    });
    expect(useSearchStore.getState().config.engine).toBe("github");
  });

  it("done 状态切换服务商 / 模式：清空旧结果、状态与摘要", async () => {
    resetSearchStore({
      config: configWith({ aiSummary: true }),
      status: "done",
      results: RESULTS,
      query: "rust",
      summary: { status: "done", text: "旧摘要" },
    });
    render(<SearchPanel />);
    expect(screen.getByTestId("search-results")).toBeTruthy();
    expect(screen.getByTestId("search-summary-text").textContent).toBe("旧摘要");

    fireEvent.change(screen.getByLabelText("search.providerLabel"), {
      target: { value: "tavily" },
    });
    await waitFor(() => {
      expect(savedPairs()).toContainEqual(["search_provider", "tavily"]);
    });
    expect(screen.queryByTestId("search-results")).toBeNull();
    expect(screen.queryByTestId("search-summary-text")).toBeNull();
    expect(screen.getByTestId("ui-empty-state")).toBeTruthy();
    let state = useSearchStore.getState();
    expect(state.status).toBe("idle");
    expect(state.results).toEqual([]);
    expect(state.summary).toEqual({ status: "idle", text: "" });
    expect(state.config.provider).toBe("tavily");

    // 再次进入 done 后切模式同样清空；不改 query
    act(() => {
      useSearchStore.setState({
        status: "done",
        results: RESULTS,
        summary: { status: "done", text: "旧摘要2" },
      });
    });
    expect(screen.getByTestId("search-results")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("search.modeLabel"), { target: { value: "jump" } });
    await waitFor(() => {
      expect(savedPairs()).toContainEqual(["search_mode", "jump"]);
    });
    expect(screen.queryByTestId("search-results")).toBeNull();
    expect(screen.getByTestId("ui-empty-state")).toBeTruthy();
    state = useSearchStore.getState();
    expect(state.status).toBe("idle");
    expect(state.results).toEqual([]);
    expect(state.summary).toEqual({ status: "idle", text: "" });
    expect(state.config.mode).toBe("jump");
    expect(state.query).toBe("rust");
  });
});

describe("SearchPanel — 失败兜底与跳转模式", () => {
  it("内嵌搜索失败 → 错误条 + 跳转引擎按钮调 openUrl", async () => {
    mocks.webSearch.mockRejectedValue(new Error("upstream 500"));
    render(<SearchPanel />);
    typeQuery("rust lang");
    fireEvent.keyDown(screen.getByLabelText("search.placeholder"), { key: "Enter" });

    const area = await screen.findByTestId("search-error-area");
    expect(within(area).getByTestId("ui-error-state").textContent).toContain("upstream 500");
    expect(within(area).getByText("search.fallback.title")).toBeTruthy();

    // 11 个预置跳转引擎按钮都在
    for (const id of [
      "bing",
      "google",
      "duckduckgo",
      "baidu",
      "sogou",
      "github",
      "bilibili",
      "zhihu",
      "youtube",
      "weibo",
      "xiaohongshu",
    ]) {
      expect(screen.getByTestId(`search-jump-${id}`)).toBeTruthy();
    }

    fireEvent.click(screen.getByTestId("search-jump-github"));
    await waitFor(() => {
      expect(mocks.openUrl).toHaveBeenCalledWith("https://github.com/search?q=rust%20lang");
    });
  });

  it("跳转模式：提交只调 openUrl，不调 webSearch", async () => {
    resetSearchStore({
      config: configWith({ mode: "jump", engine: "bing", aiSummary: false }),
    });
    render(<SearchPanel />);
    typeQuery("hello world");
    fireEvent.click(screen.getByRole("button", { name: "search.searchButton" }));

    await waitFor(() => {
      expect(mocks.openUrl).toHaveBeenCalledWith("https://www.bing.com/search?q=hello%20world");
    });
    expect(mocks.webSearch).not.toHaveBeenCalled();
    // 跳转模式不改 status，仍是空态
    expect(screen.getByTestId("ui-empty-state")).toBeTruthy();
  });
});

describe("SearchPanel — 搜索历史", () => {
  function historyEntries(count: number): SearchHistoryEntry[] {
    return Array.from({ length: count }, (_, i) => ({ q: `q${i + 1}`, ts: 1000 + i }));
  }

  it("只展示最近 20 条；点击重新搜索、单条删除、清空", async () => {
    resetSearchStore({ history: historyEntries(25) });
    render(<SearchPanel />);

    expect(screen.getByTestId("search-history")).toBeTruthy();
    const rows = screen.getAllByTestId("ui-list-row");
    expect(rows).toHaveLength(20);
    expect(within(rows[0] as HTMLElement).getByText("q1")).toBeTruthy();
    expect(screen.queryByText("q21")).toBeNull();

    // 点击历史项重新搜索
    fireEvent.click(screen.getByText("q3"));
    await waitFor(() => {
      expect(mocks.webSearch).toHaveBeenCalledWith("q3", {
        provider: "duckduckgo",
        maxResults: 10,
      });
    });

    // 单条删除
    fireEvent.click(screen.getByRole("button", { name: "search.history.remove(q2)" }));
    expect(screen.queryByText("q2")).toBeNull();
    expect(useSearchStore.getState().history.some((e) => e.q === "q2")).toBe(false);
    expect(localStorage.getItem(SEARCH_HISTORY_KEY)).not.toContain('"q2"');

    // 清空
    fireEvent.click(screen.getByRole("button", { name: "search.history.clear" }));
    expect(screen.queryByTestId("search-history")).toBeNull();
    expect(useSearchStore.getState().history).toEqual([]);
    expect(localStorage.getItem(SEARCH_HISTORY_KEY)).toBe("[]");
  });
});

describe("SearchPanel — 设置页", () => {
  it("服务商字段切换：duckduckgo 免费说明 / searxng 四输入 / API key + firecrawl 可选", () => {
    render(<SearchPanel />);
    openSettings();
    const providerSelect = screen.getByLabelText("search.settings.provider") as HTMLSelectElement;
    expect(providerSelect.value).toBe("duckduckgo");
    expect(screen.getByTestId("search-free-note").textContent).toBe("search.settings.freeNote");
    expect(screen.queryByLabelText("search.settings.apiKey")).toBeNull();

    fireEvent.change(providerSelect, { target: { value: "searxng" } });
    expect(screen.queryByTestId("search-free-note")).toBeNull();
    expect(screen.queryByLabelText("search.settings.apiKey")).toBeNull();
    for (const key of [
      "search.settings.searxngUrl",
      "search.settings.searxngUsername",
      "search.settings.searxngPassword",
      "search.settings.searxngEngines",
    ]) {
      expect(screen.getByLabelText(key)).toBeTruthy();
    }
    expect(
      (screen.getByLabelText("search.settings.searxngPassword") as HTMLInputElement).type
    ).toBe("password");

    fireEvent.change(providerSelect, { target: { value: "firecrawl" } });
    const fcKey = screen.getByLabelText("search.settings.apiKey") as HTMLInputElement;
    expect(fcKey.type).toBe("password");
    expect(screen.getByText("search.settings.firecrawlOptional")).toBeTruthy();

    fireEvent.change(providerSelect, { target: { value: "tavily" } });
    expect(screen.getByLabelText("search.settings.apiKey")).toBeTruthy();
    expect(screen.queryByText("search.settings.firecrawlOptional")).toBeNull();
  });

  it("保存：修改字段 → saveConfig 写设置键并 showToast success", async () => {
    render(<SearchPanel />);
    openSettings();

    fireEvent.change(screen.getByLabelText("search.settings.provider"), {
      target: { value: "tavily" },
    });
    fireEvent.change(screen.getByLabelText("search.settings.apiKey"), {
      target: { value: "tv-secret" },
    });
    fireEvent.change(screen.getByLabelText("search.settings.maxResults"), {
      target: { value: "25" },
    });
    fireEvent.click(screen.getByRole("switch", { name: "search.settings.aiSummary" }));
    fireEvent.change(screen.getByLabelText("search.settings.defaultEngine"), {
      target: { value: "google" },
    });

    // 添加自定义引擎
    fireEvent.change(screen.getByTestId("search-custom-new-name"), {
      target: { value: "MySearch" },
    });
    fireEvent.change(screen.getByTestId("search-custom-new-template"), {
      target: { value: "https://example.com/search?q={query}" },
    });
    fireEvent.click(screen.getByTestId("search-custom-add"));
    expect(screen.getAllByTestId("search-custom-engine-row")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "search.settings.save" }));

    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("success", "search.settings.saved");
    });
    const pairs = savedPairs();
    expect(pairs).toContainEqual(["search_provider", "tavily"]);
    expect(pairs).toContainEqual(["search_tavily_key", "tv-secret"]);
    expect(pairs).toContainEqual(["search_max_results", "25"]);
    expect(pairs).toContainEqual(["search_ai_summary", "1"]);
    expect(pairs).toContainEqual(["search_engine", "google"]);
    const customPair = pairs.find(([k]) => k === "search_custom_engines");
    expect(customPair).toBeDefined();
    expect(JSON.parse(customPair?.[1] ?? "[]")).toEqual([
      {
        id: "custom_1",
        name: "MySearch",
        template: "https://example.com/search?q={query}",
      },
    ]);
    const state = useSearchStore.getState();
    expect(state.config.provider).toBe("tavily");
    expect(state.config.keys["tavily"]).toBe("tv-secret");
    expect(state.config.maxResults).toBe(25);
    expect(state.config.aiSummary).toBe(true);
    expect(state.config.engine).toBe("google");
    expect(state.config.customEngines).toHaveLength(1);

    // 删除自定义引擎：仅改草稿，保存后才落库
    fireEvent.click(screen.getByRole("button", { name: "search.settings.removeEngine(MySearch)" }));
    expect(screen.queryAllByTestId("search-custom-engine-row")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "search.settings.save" }));
    await waitFor(() => {
      expect(savedPairs()).toContainEqual(["search_custom_engines", "[]"]);
    });
  });

  it("非法最大结果数与非法自定义引擎：内联报错 + showToast error，不落库", async () => {
    render(<SearchPanel />);
    openSettings();

    // 非法 maxResults
    fireEvent.change(screen.getByLabelText("search.settings.maxResults"), {
      target: { value: "99" },
    });
    fireEvent.click(screen.getByRole("button", { name: "search.settings.save" }));
    expect(await screen.findByText("search.error.invalidMaxResults")).toBeTruthy();
    expect(mocks.showToast).toHaveBeenCalledWith("error", "search.error.invalidMaxResults");
    expect(savedPairs().some(([k]) => k === "search_max_results")).toBe(false);

    // 非法自定义引擎（模板缺 {query}）
    fireEvent.change(screen.getByTestId("search-custom-new-name"), { target: { value: "Bad" } });
    fireEvent.change(screen.getByTestId("search-custom-new-template"), {
      target: { value: "https://example.com/search" },
    });
    fireEvent.click(screen.getByTestId("search-custom-add"));
    const err = screen.getByTestId("search-custom-error");
    expect(err.textContent).toBe("search.error.customEngineInvalid");
    expect(screen.queryAllByTestId("search-custom-engine-row")).toHaveLength(0);

    // 空名称同样非法
    fireEvent.change(screen.getByTestId("search-custom-new-name"), { target: { value: "   " } });
    fireEvent.change(screen.getByTestId("search-custom-new-template"), {
      target: { value: "https://example.com/search?q={query}" },
    });
    fireEvent.click(screen.getByTestId("search-custom-add"));
    expect(screen.getByTestId("search-custom-error").textContent).toBe(
      "search.error.customEngineInvalid"
    );
    expect(screen.queryAllByTestId("search-custom-engine-row")).toHaveLength(0);
  });

  it("保存失败（saveConfig reject）→ 内联错误 + showToast error", async () => {
    mocks.dbSaveSetting.mockRejectedValueOnce(new Error("ipc write denied"));
    render(<SearchPanel />);
    openSettings();
    fireEvent.change(screen.getByLabelText("search.settings.maxResults"), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByRole("button", { name: "search.settings.save" }));

    const err = await screen.findByTestId("search-save-error");
    expect(err.textContent).toBe("ipc write denied");
    expect(mocks.showToast).toHaveBeenCalledWith("error", "search.error.saveFailed");
    expect(mocks.showToast).not.toHaveBeenCalledWith("success", "search.settings.saved");
    expect(useSearchStore.getState().config.maxResults).toBe(10);
  });

  it("SearXNG 地址缺少 scheme：保存内联报错 + toast，不落库", async () => {
    render(<SearchPanel />);
    openSettings();
    fireEvent.change(screen.getByLabelText("search.settings.provider"), {
      target: { value: "searxng" },
    });
    fireEvent.change(screen.getByLabelText("search.settings.searxngUrl"), {
      target: { value: "localhost:8080" },
    });
    fireEvent.click(screen.getByRole("button", { name: "search.settings.save" }));

    const err = await screen.findByTestId("search-save-error");
    expect(err.textContent).toBe("search.error.invalidSearxngUrl");
    expect(mocks.showToast).toHaveBeenCalledWith("error", "search.error.saveFailed");
    expect(savedPairs()).toEqual([]);
    expect(useSearchStore.getState().config.provider).toBe("duckduckgo");
  });
});

describe("SearchPanel — AI 摘要区", () => {
  it("aiSummary 为真时按 summary.status 显示 loading / 文本 / 错误", () => {
    resetSearchStore({
      config: configWith({ aiSummary: true }),
      status: "done",
      results: RESULTS,
      query: "rust",
      summary: { status: "loading", text: "" },
    });
    render(<SearchPanel />);

    const section = screen.getByTestId("search-summary");
    expect(within(section).getByText("search.summary.title")).toBeTruthy();
    expect(within(section).getByText("search.summary.loading")).toBeTruthy();
    expect(
      (
        within(section).getByRole("button", {
          name: "search.summary.regenerate",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);

    act(() => {
      useSearchStore.setState({ summary: { status: "done", text: "这是摘要正文" } });
    });
    expect(screen.getByTestId("search-summary-text").textContent).toBe("这是摘要正文");

    act(() => {
      useSearchStore.setState({
        summary: { status: "error", text: "", error: "模型调用失败" },
      });
    });
    expect(screen.getByTestId("search-summary-error").textContent).toBe("模型调用失败");

    act(() => {
      useSearchStore.setState({ summary: { status: "error", text: "" } });
    });
    expect(screen.getByTestId("search-summary-error").textContent).toBe(
      "search.error.summaryFailed"
    );
  });

  it("「重新生成」调 runSummary（复用当前模型与 summarizeSearchResults）", async () => {
    resetSearchStore({
      config: configWith({ aiSummary: true }),
      status: "done",
      results: RESULTS,
      query: "rust",
      summary: { status: "idle", text: "" },
    });
    useSettingsStore.setState({ models: [MODEL], activeModel: "m1" });
    mocks.runSummarize.mockResolvedValue({ summary: "重新生成的摘要", complete: true });
    render(<SearchPanel />);

    fireEvent.click(screen.getByRole("button", { name: "search.summary.regenerate" }));

    await waitFor(() => {
      expect(screen.getByTestId("search-summary-text").textContent).toBe("重新生成的摘要");
    });
    expect(mocks.runSummarize).toHaveBeenCalledTimes(1);
    const arg = mocks.runSummarize.mock.calls[0]?.[0] as { label?: string } | undefined;
    expect(arg?.label).toBe("search-summary");
  });
});
