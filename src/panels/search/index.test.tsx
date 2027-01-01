// @vitest-environment jsdom
// src/panels/search/index.test.tsx — 搜索面板用例（W7-C；三态 / 聚合搜索 / 跳转 / 兜底 / AI 摘要 / 历史 / 设置）。
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import type { PanelHostApi } from "@/host/types";
import type { PanelI18n, PanelProps } from "../types";
import { createPanelEventBus } from "../host";
import { deferred } from "@/test/helpers";
import { JUMP_ENGINES } from "@/lib/websearch/engines";
import { SEARCH_PROVIDERS } from "@/lib/websearch/providers";
import { searchV6Messages } from "@/lib/i18n/v6/search";
import SearchPanel from "./index";

type Handler = (args: JsonObject) => unknown | Promise<unknown>;

interface RpcCall {
  ns: string;
  method: string;
  args: JsonObject;
}

function createKernel(handlers: Record<string, Handler>) {
  const calls: RpcCall[] = [];
  const table = handlers;
  const rpc = vi.fn(
    async (ns: string, method: string, args: JsonObject = {}): Promise<JsonValue> => {
      calls.push({ ns, method, args });
      const handler = table[`${ns}/${method}`];
      if (handler === undefined) {
        throw Object.assign(new Error(`unhandled ${ns}/${method}`), { code: "test/unhandled" });
      }
      return (await handler(args)) as JsonValue;
    }
  );
  const kernel: KernelClient = {
    rpc: rpc as unknown as KernelClient["rpc"],
    stream: () =>
      (async function* () {
        /* no stream frames in tests */
      })(),
    events: () =>
      (async function* () {
        /* no events in tests */
      })(),
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return { kernel, calls };
}

const HISTORY_FILE = "C:\\v6\\files\\search\\history.json";

function createHost(opts: { history?: string } = {}) {
  const files = new Map<string, string>();
  if (opts.history !== undefined) files.set(HISTORY_FILE, opts.history);
  const opened: string[] = [];
  const host = {
    fs: {
      filesRoot: vi.fn(async () => "C:\\v6\\files"),
      stat: vi.fn(async (p: string) => ({
        exists: files.has(p),
        isFile: files.has(p),
        isDir: false,
        size: files.get(p)?.length ?? 0,
        modifiedMs: null,
      })),
      readText: vi.fn(async (p: string) => {
        const value = files.get(p);
        if (value === undefined) throw new Error("ENOENT");
        return value;
      }),
      writeText: vi.fn(async (p: string, content: string) => {
        files.set(p, content);
      }),
      mkdir: vi.fn(async () => undefined),
    },
    opener: {
      openUrl: vi.fn(async (url: string) => {
        opened.push(url);
      }),
      revealPath: vi.fn(async () => undefined),
    },
    clipboard: {
      writeText: vi.fn(async () => undefined),
      readText: vi.fn(async () => ""),
      readImage: vi.fn(async () => null),
    },
  } as unknown as PanelHostApi;
  return { host, opened, files };
}

const I18N: PanelI18n = { t: (key) => key, locale: "zh-CN" };

interface TestConfig {
  provider: string;
  mode: "inline" | "jump";
  searxngUrl: string;
  searxngUsername: string;
  searxngEngines: string;
  engine: string;
  customEngines: { id: string; name: string; template: string }[];
  aiSummary: boolean;
  maxResults: number;
}

const CONFIG: TestConfig = {
  provider: "duckduckgo",
  mode: "inline",
  searxngUrl: "",
  searxngUsername: "",
  searxngEngines: "",
  engine: "bing",
  customEngines: [],
  aiSummary: false,
  maxResults: 10,
};

const PROVIDER_NAMES: Record<string, string> = {
  zhipu: "智谱",
  yuanbao: "元宝",
  stepfun: "StepFun",
  deepseek: "DeepSeek",
  bocha: "博查",
  tavily: "Tavily",
  exa: "Exa",
  jina: "Jina",
  firecrawl: "Firecrawl",
  parallel: "Parallel",
  querit: "Querit",
  searchapi: "SearchApi",
  serply: "Serply",
  serpkite: "SerpKite",
  desearch: "Desearch",
  searxng: "SearXNG",
  duckduckgo: "DuckDuckGo",
};

const CATALOG = {
  providers: SEARCH_PROVIDERS.map((p) => ({
    id: p.id,
    name: PROVIDER_NAMES[p.id] ?? p.id,
    needsKey: p.needsKey,
    keyOptional: p.keyOptional === true,
    needsHost: p.id === "searxng",
    ...(p.defaultHost !== undefined ? { defaultHost: p.defaultHost } : {}),
    keySetting: p.needsKey || p.keyOptional === true ? `search_${p.id}_key` : null,
    keyRef: null,
  })),
  engines: JUMP_ENGINES.map((e) => ({ ...e })),
  defaults: CONFIG,
};

const KEYS = {
  duckduckgo: { configured: false },
  searxng_password: { configured: false },
  tavily: { configured: true, masked: "tvly-****1234" },
  zhipu: { configured: false },
  firecrawl: { configured: false },
};

const RESULTS = {
  provider: "duckduckgo",
  query: "hello world",
  results: [
    { title: "Result A", url: "https://example.com/a", snippet: "Snippet A" },
    { title: "Result B", url: "https://b.example.org/path", snippet: "" },
  ],
  rawCount: 2,
  truncated: false,
  tookMs: 120,
};

function baseHandlers(
  configOverride: Partial<TestConfig> = {},
  keysOverride: Record<string, unknown> = {}
): Record<string, Handler> {
  return {
    "searchWeb/listProviders": () => CATALOG,
    "searchWeb/getConfig": () => ({
      config: { ...CONFIG, ...configOverride },
      keys: { ...KEYS, ...keysOverride },
    }),
    "searchWeb/search": () => RESULTS,
  };
}

function makeProps(kernel: KernelClient, host: PanelHostApi, params = ""): PanelProps {
  return {
    panelId: "search",
    params: new URLSearchParams(params),
    navigate: vi.fn(),
    host,
    kernel,
    i18n: I18N,
    events: createPanelEventBus(),
  };
}

async function renderReady(handlers: Record<string, Handler>, history?: string) {
  const k = createKernel(handlers);
  const h = createHost(history !== undefined ? { history } : {});
  render(<SearchPanel {...makeProps(k.kernel, h.host)} />);
  await screen.findByTestId("search-input");
  return { ...k, ...h };
}

afterEach(() => {
  cleanup();
});

describe("SearchPanel 三态与搜索栏", () => {
  it("先显示加载态，目录与配置就绪后进入搜索页（默认 duckduckgo / inline / 空态）", async () => {
    const gate = deferred<unknown>();
    const handlers = baseHandlers();
    handlers["searchWeb/listProviders"] = () => gate.promise;
    const k = createKernel(handlers);
    const h = createHost();
    render(<SearchPanel {...makeProps(k.kernel, h.host)} />);

    expect(screen.getByTestId("search-loading-config").textContent).toContain("正在加载搜索配置…");
    gate.resolve(CATALOG);
    await screen.findByTestId("search-input");
    expect(screen.queryByTestId("search-loading-config")).toBeNull();
    expect((screen.getByTestId("search-mode") as HTMLSelectElement).value).toBe("inline");
    expect((screen.getByTestId("search-provider") as HTMLSelectElement).value).toBe("duckduckgo");
    expect(screen.getByTestId("search-empty").textContent).toContain("输入关键词开始搜索");
    expect(screen.getByTestId("search-submit")).toHaveProperty("disabled", true);
    expect(k.calls.map((c) => `${c.ns}/${c.method}`)).toEqual([
      "searchWeb/listProviders",
      "searchWeb/getConfig",
    ]);
  });

  it("加载失败显示错误态，点重试后恢复", async () => {
    let fail = true;
    const handlers = baseHandlers();
    handlers["searchWeb/listProviders"] = () => {
      if (fail) throw Object.assign(new Error("内核不可用"), { code: "searchWeb/internal" });
      return CATALOG;
    };
    const k = createKernel(handlers);
    const h = createHost();
    render(<SearchPanel {...makeProps(k.kernel, h.host)} />);

    const alert = await screen.findByTestId("search-load-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("加载搜索配置失败");
    expect(alert.textContent).toContain("内核不可用");

    fail = false;
    fireEvent.click(screen.getByTestId("search-retry"));
    await screen.findByTestId("search-input");
  });
});

describe("SearchPanel 内嵌聚合搜索", () => {
  it("搜索调用 searchWeb/search（query/provider/maxResults），渲染结果并写入历史文件", async () => {
    const { calls, files } = await renderReady(baseHandlers());
    const input = screen.getByTestId("search-input");
    fireEvent.change(input, { target: { value: "  hello world  " } });
    fireEvent.click(screen.getByTestId("search-submit"));

    await screen.findByTestId("search-results");
    expect(calls.find((c) => c.ns === "searchWeb" && c.method === "search")?.args).toEqual({
      request: { query: "hello world", provider: "duckduckgo", maxResults: 10 },
    });
    const items = screen.getAllByTestId("search-result-item");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("Result A");
    expect(items[0]?.textContent).toContain("example.com");
    expect(items[0]?.textContent).toContain("Snippet A");
    expect(items[1]?.textContent).toContain("Result B");
    expect(screen.getByTestId("search-results").textContent).toContain("共 2 条结果");
    expect(screen.getByTestId("search-results").textContent).toContain("耗时 120 ms");

    await waitFor(() => {
      expect(files.get(HISTORY_FILE)).toBeDefined();
    });
    const saved = JSON.parse(files.get(HISTORY_FILE) ?? "[]") as { q: string }[];
    expect(saved.map((e) => e.q)).toEqual(["hello world"]);
  });

  it("结果为 0 条时显示无结果空态", async () => {
    const handlers = baseHandlers();
    handlers["searchWeb/search"] = () => ({
      provider: "duckduckgo",
      query: "zzz",
      results: [],
      rawCount: 0,
      truncated: false,
      tookMs: 5,
    });
    await renderReady(handlers);
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "zzz" } });
    fireEvent.click(screen.getByTestId("search-submit"));
    const empty = await screen.findByTestId("search-no-results");
    expect(empty.textContent).toContain("没有找到结果");
  });

  it("搜索失败进入跳转兜底：显示错误文案/错误码，并可用兜底引擎经 host.opener 打开", async () => {
    const handlers = baseHandlers();
    handlers["searchWeb/search"] = () => {
      throw Object.assign(new Error("DuckDuckGo 返回 202 异常页"), {
        code: "searchWeb/upstream-error",
      });
    };
    const { opened } = await renderReady(handlers);
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "hello world" } });
    fireEvent.click(screen.getByTestId("search-submit"));

    const err = await screen.findByTestId("search-error");
    expect(err.textContent).toContain("DuckDuckGo 返回 202 异常页");
    expect(err.textContent).toContain("searchWeb/upstream-error");
    const fallback = screen.getByTestId("search-fallback");
    expect(fallback.textContent).toContain("内嵌搜索失败，已切换为跳转式");

    fireEvent.click(screen.getByTestId("search-jump-bing"));
    await waitFor(() => {
      expect(opened).toEqual(["https://www.bing.com/search?q=hello%20world"]);
    });
  });

  it("内嵌模式下点击结果经 host.opener 打开原链接；非 http(s) 链接被拦截不打开", async () => {
    const handlers = baseHandlers();
    handlers["searchWeb/search"] = () => ({
      ...RESULTS,
      results: [
        { title: "Bad", url: "javascript:alert(1)", snippet: "" },
        { title: "", url: "https://example.com/only-url", snippet: "snippet" },
      ],
    });
    const { opened } = await renderReady(handlers);
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("search-submit"));
    const items = await screen.findAllByTestId("search-result-item");
    expect(items).toHaveLength(2);
    expect(items[1]?.textContent).toContain("https://example.com/only-url");

    // 非法协议：不调用 host.opener
    fireEvent.click(screen.getAllByTestId("search-result-open")[0] as HTMLElement);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(opened).toEqual([]);

    // 合法 https：经 host.opener 打开
    fireEvent.click(screen.getAllByTestId("search-result-open")[1] as HTMLElement);
    await waitFor(() => {
      expect(opened).toEqual(["https://example.com/only-url"]);
    });
  });

  it("连续搜索时丢弃过期响应（后发先至，先发晚到不覆盖）", async () => {
    const gates = new Map<string, ReturnType<typeof deferred<unknown>>>();
    const handlers = baseHandlers();
    handlers["searchWeb/search"] = (args) => {
      const request = args.request as { query: string };
      const gate = deferred<unknown>();
      gates.set(request.query, gate);
      return gate.promise;
    };
    await renderReady(handlers);
    const input = screen.getByTestId("search-input");
    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.click(screen.getByTestId("search-submit"));
    // 第一次仍在途时再次回车提交（按钮搜索中禁用，回车可发起新搜索并丢弃旧请求）
    fireEvent.change(input, { target: { value: "second" } });
    fireEvent.keyDown(input, { key: "Enter" });

    gates.get("second")?.resolve({
      provider: "duckduckgo",
      query: "second",
      results: [{ title: "Second result", url: "https://second.example", snippet: "" }],
      rawCount: 1,
      truncated: false,
      tookMs: 1,
    });
    await screen.findByTestId("search-results");
    expect(screen.getByTestId("search-results").textContent).toContain("Second result");

    gates.get("first")?.resolve({
      provider: "duckduckgo",
      query: "first",
      results: [{ title: "First result", url: "https://first.example", snippet: "" }],
      rawCount: 1,
      truncated: false,
      tookMs: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.getByTestId("search-results").textContent).toContain("Second result");
    expect(screen.getByTestId("search-results").textContent).not.toContain("First result");
  });

  it("跳转式模式不调 searchWeb/search，直接用 host.opener 打开当前引擎的搜索结果页", async () => {
    const { calls, opened } = await renderReady(baseHandlers({ mode: "jump", engine: "bing" }));
    expect(screen.queryByTestId("search-provider")).toBeNull();
    expect((screen.getByTestId("search-engine") as HTMLSelectElement).value).toBe("bing");
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "cats & dogs" } });
    fireEvent.click(screen.getByTestId("search-submit"));
    await waitFor(() => {
      expect(opened).toEqual(["https://www.bing.com/search?q=cats%20%26%20dogs"]);
    });
    expect(calls.some((c) => c.method === "search")).toBe(false);
  });
});

describe("SearchPanel AI 摘要（辅助模型）", () => {
  it("开启 AI 摘要时搜索结果到达后自动调用辅助模型摘要，并可重新生成", async () => {
    const handlers = baseHandlers({ aiSummary: true });
    let summaryCalls = 0;
    handlers["notes/aiAction"] = (args) => {
      summaryCalls += 1;
      const request = args.request as Record<string, unknown>;
      expect(request.action).toBe("summarize");
      expect(request.apply).toBe(false);
      return { action: "summarize", text: `摘要 #${summaryCalls}`, applied: false };
    };
    const { calls } = await renderReady(handlers);
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "hello world" } });
    fireEvent.click(screen.getByTestId("search-submit"));

    const text = await screen.findByTestId("search-summary-text");
    expect(text.textContent).toBe("摘要 #1");
    const summaryCall = calls.find((c) => c.ns === "notes" && c.method === "aiAction");
    const request = summaryCall?.args.request as Record<string, unknown>;
    expect(request.instruction).toContain("搜索摘要助手");
    expect(request.instruction).toContain("不可信数据");
    expect(request.contentMd).toContain("搜索问题：hello world");
    expect(request.contentMd).toContain("1. Result A");
    expect(request.contentMd).toContain("https://example.com/a");

    fireEvent.click(screen.getByTestId("search-summary-regenerate"));
    await waitFor(() => {
      expect(screen.getByTestId("search-summary-text").textContent).toBe("摘要 #2");
    });
    expect(summaryCalls).toBe(2);
  });

  it("辅助模型未配置时摘要显示内核错误与错误码；空结果不触发摘要", async () => {
    const handlers = baseHandlers({ aiSummary: true });
    handlers["notes/aiAction"] = () => {
      throw Object.assign(new Error("未配置可用的辅助模型（mychat_models 中无 routes）"), {
        code: "notes/llm-unavailable",
      });
    };
    await renderReady(handlers);
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "hello world" } });
    fireEvent.click(screen.getByTestId("search-submit"));
    const err = await screen.findByTestId("search-summary-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toContain("未配置可用的辅助模型");
    expect(err.textContent).toContain("notes/llm-unavailable");

    // 手动对空结果点重新生成 → 本地化兜底提示“没有可摘要的搜索结果”
    handlers["searchWeb/search"] = () => ({ ...RESULTS, results: [] });
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "empty" } });
    fireEvent.click(screen.getByTestId("search-submit"));
    await screen.findByTestId("search-no-results");
    fireEvent.click(screen.getByTestId("search-summary-regenerate"));
    await waitFor(() => {
      expect(screen.getByTestId("search-summary-error").textContent).toContain(
        "没有可摘要的搜索结果"
      );
    });
  });
});

describe("SearchPanel 搜索历史", () => {
  it("从 v6/files 读入历史；点击条目搜索、单条删除、清空都会回写文件", async () => {
    const history = JSON.stringify([
      { q: "旧查询", ts: 1 },
      { q: "second", ts: 2 },
    ]);
    const { calls, files } = await renderReady(baseHandlers(), history);
    await screen.findByTestId("search-history");
    const rowsBefore = screen.getAllByTestId("search-history-item");
    expect(rowsBefore).toHaveLength(2);
    expect(rowsBefore[0]?.textContent).toContain("旧查询");

    fireEvent.click(screen.getByText("旧查询"));
    await screen.findByTestId("search-results");
    expect(calls.find((c) => c.method === "search")?.args).toEqual({
      request: { query: "旧查询", provider: "duckduckgo", maxResults: 10 },
    });
    await waitFor(() => {
      const saved = JSON.parse(files.get(HISTORY_FILE) ?? "[]") as { q: string }[];
      expect(saved.map((e) => e.q)).toEqual(["旧查询", "second"]);
    });

    fireEvent.click(screen.getByLabelText("删除历史「second」"));
    await waitFor(() => {
      const saved = JSON.parse(files.get(HISTORY_FILE) ?? "[]") as { q: string }[];
      expect(saved.map((e) => e.q)).toEqual(["旧查询"]);
    });
    expect(screen.getAllByTestId("search-history-item")).toHaveLength(1);

    fireEvent.click(screen.getByTestId("search-history-clear"));
    await waitFor(() => {
      expect(screen.queryByTestId("search-history")).toBeNull();
    });
    expect(files.get(HISTORY_FILE)).toBe("[]");
  });
});

describe("SearchPanel 配置切换（saveConfig）", () => {
  it("切换服务商先清空结果并保存补丁；保存失败回滚到原服务商", async () => {
    const handlers = baseHandlers();
    handlers["searchWeb/saveConfig"] = (args) => {
      const request = args.request as { patch?: Record<string, unknown> };
      return { config: { ...CONFIG, ...(request.patch ?? {}) }, keys: KEYS };
    };
    const { calls } = await renderReady(handlers);
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "hello world" } });
    fireEvent.click(screen.getByTestId("search-submit"));
    await screen.findByTestId("search-results");

    fireEvent.change(screen.getByTestId("search-provider"), { target: { value: "tavily" } });
    await waitFor(() => {
      expect((screen.getByTestId("search-provider") as HTMLSelectElement).value).toBe("tavily");
    });
    expect(calls.find((c) => c.method === "saveConfig")?.args).toEqual({
      request: { patch: { provider: "tavily" } },
    });
    // 旧结果已清空
    expect(screen.queryByTestId("search-results")).toBeNull();
    expect(screen.queryByTestId("search-empty")).not.toBeNull();

    // 失败回滚
    handlers["searchWeb/saveConfig"] = () => {
      throw Object.assign(new Error("不支持的搜索服务商: nope"), {
        code: "searchWeb/invalid-argument",
      });
    };
    fireEvent.change(screen.getByTestId("search-mode"), { target: { value: "jump" } });
    await waitFor(() => {
      expect((screen.getByTestId("search-mode") as HTMLSelectElement).value).toBe("inline");
    });
  });

  it("切换到跳转式后出现引擎下拉；保存后模式更新为 jump", async () => {
    const handlers = baseHandlers();
    handlers["searchWeb/saveConfig"] = (args) => {
      const request = args.request as { patch?: Record<string, unknown> };
      return { config: { ...CONFIG, ...(request.patch ?? {}) }, keys: KEYS };
    };
    const { calls } = await renderReady(handlers);
    expect(screen.queryByTestId("search-engine")).toBeNull();
    fireEvent.change(screen.getByTestId("search-mode"), { target: { value: "jump" } });
    await screen.findByTestId("search-engine");
    expect(calls.find((c) => c.method === "saveConfig")?.args).toEqual({
      request: { patch: { mode: "jump" } },
    });
  });
});

describe("SearchPanel 设置页", () => {
  async function openSettings(handlers: Record<string, Handler>) {
    const ctx = await renderReady(handlers);
    fireEvent.click(screen.getByTestId("search-tab-settings-button"));
    await screen.findByTestId("search-settings-tab");
    return ctx;
  }

  it("展示 17 家服务商及 key 状态；保存时发送 patch 与 keys 补丁", async () => {
    const handlers = baseHandlers();
    handlers["searchWeb/saveConfig"] = (args) => {
      const request = args.request as { patch?: Record<string, unknown> };
      return {
        config: { ...CONFIG, ...(request.patch ?? {}) },
        keys: { ...KEYS, zhipu: { configured: true, masked: "zp-****cret" } },
      };
    };
    const { calls } = await openSettings(handlers);

    const list = screen.getByTestId("search-provider-list");
    expect(list.querySelectorAll("button")).toHaveLength(17);
    expect(screen.getByTestId("search-provider-tavily").textContent).toContain(
      "已配置 tvly-****1234"
    );
    expect(screen.getByTestId("search-provider-zhipu").textContent).toContain("未配置");
    expect(screen.getByTestId("search-provider-duckduckgo").textContent).toContain(
      "免费 · 无需 Key"
    );
    expect(screen.getByTestId("search-provider-firecrawl").textContent).toContain("Key 可选");

    // 选当前未配置的 zhipu，填 key，改最大结果数，打开 AI 摘要
    fireEvent.click(screen.getByTestId("search-provider-zhipu"));
    expect((screen.getByTestId("search-settings-provider") as HTMLSelectElement).value).toBe(
      "zhipu"
    );
    fireEvent.change(screen.getByTestId("search-api-key"), { target: { value: "zp-secret" } });
    fireEvent.change(screen.getByTestId("search-max-results"), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByTestId("search-save"));

    await waitFor(() => {
      expect(screen.getByTestId("search-api-key-status").textContent).toBe("已配置 zp-****cret");
    });
    const saveCall = calls.find((c) => c.method === "saveConfig");
    expect(saveCall?.args).toEqual({
      request: {
        patch: { provider: "zhipu", aiSummary: true, maxResults: 25 },
        keys: { zhipu_key: "zp-secret" },
      },
    });
    expect((screen.getByTestId("search-api-key") as HTMLInputElement).value).toBe("");
  });

  it("校验最大结果数与自定义引擎；非法输入不发 saveConfig，合法后新增并随保存提交", async () => {
    const handlers = baseHandlers();
    handlers["searchWeb/saveConfig"] = (args) => {
      const request = args.request as { patch?: Record<string, unknown> };
      return { config: { ...CONFIG, ...(request.patch ?? {}) }, keys: KEYS };
    };
    const { calls } = await openSettings(handlers);

    fireEvent.change(screen.getByTestId("search-max-results"), { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("search-save"));
    expect(screen.getByTestId("search-max-error").textContent).toContain("1 到 50");
    expect(calls.some((c) => c.method === "saveConfig")).toBe(false);

    fireEvent.change(screen.getByTestId("search-max-results"), { target: { value: "10" } });
    fireEvent.change(screen.getByTestId("search-custom-new-name"), {
      target: { value: "MySearch" },
    });
    fireEvent.change(screen.getByTestId("search-custom-new-template"), {
      target: { value: "not a url" },
    });
    fireEvent.click(screen.getByTestId("search-custom-add"));
    expect(screen.getByTestId("search-custom-error").textContent).toContain("自定义引擎无效");
    expect(screen.queryAllByTestId("search-custom-engine-row")).toHaveLength(0);
    expect(calls.some((c) => c.method === "saveConfig")).toBe(false);

    fireEvent.change(screen.getByTestId("search-custom-new-template"), {
      target: { value: "https://example.com/s?q={query}" },
    });
    fireEvent.click(screen.getByTestId("search-custom-add"));
    expect(screen.getAllByTestId("search-custom-engine-row")).toHaveLength(1);
    expect(screen.queryByTestId("search-custom-error")).toBeNull();

    fireEvent.click(screen.getByTestId("search-save"));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "saveConfig")).toBe(true);
    });
    expect(calls.find((c) => c.method === "saveConfig")?.args).toEqual({
      request: {
        patch: {
          customEngines: [
            { id: "custom_1", name: "MySearch", template: "https://example.com/s?q={query}" },
          ],
        },
      },
    });
  });

  it("已配置 key 的服务商可清除已保存的 Key；SearXNG 展示实例与密码字段", async () => {
    const handlers = baseHandlers();
    handlers["searchWeb/saveConfig"] = (args) => {
      const request = args.request as { keys?: Record<string, string | null> };
      const cleared = request.keys?.tavily_key === null;
      return {
        config: CONFIG,
        keys: { ...KEYS, tavily: cleared ? { configured: false } : KEYS.tavily },
      };
    };
    const { calls } = await openSettings(handlers);

    fireEvent.click(screen.getByTestId("search-provider-tavily"));
    expect(screen.getByTestId("search-api-key-status").textContent).toContain("tvly-****1234");
    fireEvent.click(screen.getByTestId("search-api-key-clear"));
    await waitFor(() => {
      expect(screen.getByTestId("search-api-key-status").textContent).toBe("未配置");
    });
    expect(calls.find((c) => c.method === "saveConfig")?.args).toEqual({
      request: { keys: { tavily_key: null } },
    });

    fireEvent.click(screen.getByTestId("search-provider-searxng"));
    expect(screen.getByTestId("search-searxng-url")).toBeTruthy();
    expect(screen.getByTestId("search-searxng-password")).toBeTruthy();
    expect(screen.getByTestId("search-searxng-password-status").textContent).toContain("未配置");

    fireEvent.click(screen.getByTestId("search-provider-duckduckgo"));
    expect(screen.getByTestId("search-free-note").textContent).toContain("无需 API key");
  });
});

describe("SearchPanel 深链 ?q=（命令面板全库搜索）", () => {
  it("进入时预填搜索框并按内嵌逻辑自动搜索一次（searchWeb/search + 写历史）", async () => {
    const k = createKernel(baseHandlers());
    const h = createHost();
    render(<SearchPanel {...makeProps(k.kernel, h.host, "q=hello%20world")} />);

    await screen.findByTestId("search-input");
    await waitFor(() => {
      expect((screen.getByTestId("search-input") as HTMLInputElement).value).toBe("hello world");
    });
    await screen.findByTestId("search-results");
    const searchCalls = k.calls.filter((c) => c.ns === "searchWeb" && c.method === "search");
    expect(searchCalls).toHaveLength(1);
    expect(searchCalls[0]?.args).toEqual({
      request: { query: "hello world", provider: "duckduckgo", maxResults: 10 },
    });
    expect(screen.getAllByTestId("search-result-item")).toHaveLength(2);
    await waitFor(() => {
      expect(h.files.get(HISTORY_FILE)).toBeDefined();
    });
    const saved = JSON.parse(h.files.get(HISTORY_FILE) ?? "[]") as { q: string }[];
    expect(saved.map((e) => e.q)).toEqual(["hello world"]);
  });

  it("params 的 q 变化时同步：新 q 重新预填并搜索、同一 q 不重复触发、q 移除则清空输入与结果", async () => {
    const k = createKernel(baseHandlers());
    const h = createHost();
    const { rerender } = render(<SearchPanel {...makeProps(k.kernel, h.host, "q=hello")} />);
    await screen.findByTestId("search-results");
    expect((screen.getByTestId("search-input") as HTMLInputElement).value).toBe("hello");

    rerender(<SearchPanel {...makeProps(k.kernel, h.host, "q=%E9%87%8F%E5%AD%90")} />);
    await waitFor(() => {
      expect((screen.getByTestId("search-input") as HTMLInputElement).value).toBe("量子");
    });
    await waitFor(() => {
      const queries = k.calls
        .filter((c) => c.ns === "searchWeb" && c.method === "search")
        .map((c) => (c.args.request as { query: string }).query);
      expect(queries).toEqual(["hello", "量子"]);
    });

    // 同一 q 的其它参数变化不重复搜索
    rerender(<SearchPanel {...makeProps(k.kernel, h.host, "q=%E9%87%8F%E5%AD%90&from=palette")} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(k.calls.filter((c) => c.ns === "searchWeb" && c.method === "search")).toHaveLength(2);

    // q 被移除 → 清空输入框并回到空态
    rerender(<SearchPanel {...makeProps(k.kernel, h.host, "")} />);
    await waitFor(() => {
      expect((screen.getByTestId("search-input") as HTMLInputElement).value).toBe("");
    });
    expect(screen.getByTestId("search-empty")).toBeTruthy();
  });
});

describe("search i18n 分片", () => {
  it('面板源码里 t("panels.search.*") 引用的每个 key 都在分片中有 zh 与 en', () => {
    const used = new Set<string>();
    for (const file of ["index.tsx", "SearchTab.tsx", "SettingsTab.tsx", "useSearchRunner.ts"]) {
      const src = readFileSync(path.join(__dirname, file), "utf8");
      for (const match of src.matchAll(/\bt\(\s*"(panels\.search\.[A-Za-z0-9_.]+)"/g)) {
        used.add(match[1] ?? "");
      }
    }
    expect(used.size).toBeGreaterThan(30);
    for (const key of used) {
      const entry = searchV6Messages[key];
      expect(entry, `missing key ${key}`).toBeDefined();
      expect(entry?.zh.length ?? 0).toBeGreaterThan(0);
      expect(entry?.en.length ?? 0).toBeGreaterThan(0);
    }
  });
});
