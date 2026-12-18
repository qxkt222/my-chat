// stores/useSearchStore.ts — 搜索聚合状态（契约 §2.5）
//
// - 配置走 sled settings（dbGetSetting/dbSaveSetting 字面量键）：15 家 API key 存
//   `search_<id>_key`（`_key` 后缀触发 Rust DPAPI 自动加解密）；searxng 密码存
//   `search_searxng_password`（同样自动加密）。
// - 搜索历史走 localStorage `search_history_v1`：[{ q, ts }]，新在前、同 q 去重置顶、最多 50。
// - runSearch：jump 模式只开系统浏览器（不调 IPC）；inline 模式调 web_search，
//   失败（IPC reject / JSON 坏 / 结构不对）转 status="fallback" 让面板展示跳转式兜底。
// - runSummary：用 useSettingsStore 当前的 models + activeModel 找到模型后复用
//   summarizeSearchResults（runSummarize）。

import { create } from "zustand";
import { dbGetSetting, dbSaveSetting } from "@/lib/ipc/db";
import { webSearch, type WebSearchOptions } from "@/lib/ipc/search";
import {
  buildJumpUrl,
  openExternalUrl,
  parseCustomEngines,
  resolveJumpTemplate,
  type CustomEngine,
} from "@/lib/websearch/engines";
import { SEARCH_KEY_PROVIDER_IDS, getSearchProvider } from "@/lib/websearch/providers";
import { summarizeSearchResults } from "@/lib/websearch/summary";
import { t } from "@/lib/i18n";
import { showToast } from "@/components/ui/Toast";
import { useSettingsStore } from "@/stores/useSettingsStore";

export const SEARCH_HISTORY_KEY = "search_history_v1";
export const SEARCH_HISTORY_MAX = 50;
export const SEARCH_MAX_RESULTS_DEFAULT = 10;
export const SEARCH_MAX_RESULTS_MIN = 1;
export const SEARCH_MAX_RESULTS_MAX = 50;
export const SEARCH_DEFAULT_PROVIDER = "duckduckgo";
export const SEARCH_DEFAULT_ENGINE = "bing";

export type SearchMode = "inline" | "jump";
export type SearchStatus = "idle" | "searching" | "done" | "error" | "fallback";
export type SummaryStatus = "idle" | "loading" | "done" | "error";

export interface SearchConfig {
  provider: string;
  mode: SearchMode;
  /** 15 家 key（值来自各 `search_<id>_key`） */
  keys: Record<string, string>;
  searxngUrl: string;
  searxngUsername: string;
  searxngPassword: string;
  /** 逗号分隔，可空 */
  searxngEngines: string;
  /** 跳转引擎 id，默认 "bing" */
  engine: string;
  customEngines: CustomEngine[];
  aiSummary: boolean;
  /** 1..50，默认 10 */
  maxResults: number;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchHistoryEntry {
  q: string;
  ts: number;
}

export interface SearchSummaryState {
  status: SummaryStatus;
  text: string;
  error?: string;
}

export interface SearchState {
  loaded: boolean;
  config: SearchConfig;
  history: SearchHistoryEntry[];
  query: string;
  status: SearchStatus;
  results: SearchResultItem[];
  error: string;
  summary: SearchSummaryState;
  setQuery: (query: string) => void;
  load: () => Promise<void>;
  saveConfig: (patch: Partial<SearchConfig>) => Promise<void>;
  runSearch: (rawQuery: string) => Promise<void>;
  runSummary: () => Promise<void>;
  /** 清空结果/状态/摘要（不写盘、不动 query/历史）；切换服务商或模式时调用。 */
  clearResults: () => void;
  removeHistory: (q: string) => void;
  clearHistory: () => void;
}

// ── 设置键（字面量，便于 scripts/audit.mjs 的设置键读写配对检查） ──
// 15 家 key 的设置键名与 providers.providerKeySetting(id) 一致（load 测试逐项对账）。

const KEY_SETTING_GETTERS: Record<string, () => Promise<string>> = {
  zhipu: () => dbGetSetting("search_zhipu_key"),
  yuanbao: () => dbGetSetting("search_yuanbao_key"),
  stepfun: () => dbGetSetting("search_stepfun_key"),
  deepseek: () => dbGetSetting("search_deepseek_key"),
  bocha: () => dbGetSetting("search_bocha_key"),
  tavily: () => dbGetSetting("search_tavily_key"),
  exa: () => dbGetSetting("search_exa_key"),
  jina: () => dbGetSetting("search_jina_key"),
  firecrawl: () => dbGetSetting("search_firecrawl_key"),
  parallel: () => dbGetSetting("search_parallel_key"),
  querit: () => dbGetSetting("search_querit_key"),
  searchapi: () => dbGetSetting("search_searchapi_key"),
  serply: () => dbGetSetting("search_serply_key"),
  serpkite: () => dbGetSetting("search_serpkite_key"),
  desearch: () => dbGetSetting("search_desearch_key"),
};

const KEY_SETTING_WRITERS: Record<string, (value: string) => Promise<void>> = {
  zhipu: (value) => dbSaveSetting("search_zhipu_key", value),
  yuanbao: (value) => dbSaveSetting("search_yuanbao_key", value),
  stepfun: (value) => dbSaveSetting("search_stepfun_key", value),
  deepseek: (value) => dbSaveSetting("search_deepseek_key", value),
  bocha: (value) => dbSaveSetting("search_bocha_key", value),
  tavily: (value) => dbSaveSetting("search_tavily_key", value),
  exa: (value) => dbSaveSetting("search_exa_key", value),
  jina: (value) => dbSaveSetting("search_jina_key", value),
  firecrawl: (value) => dbSaveSetting("search_firecrawl_key", value),
  parallel: (value) => dbSaveSetting("search_parallel_key", value),
  querit: (value) => dbSaveSetting("search_querit_key", value),
  searchapi: (value) => dbSaveSetting("search_searchapi_key", value),
  serply: (value) => dbSaveSetting("search_serply_key", value),
  serpkite: (value) => dbSaveSetting("search_serpkite_key", value),
  desearch: (value) => dbSaveSetting("search_desearch_key", value),
};

// ── 纯逻辑：默认值 / 解析 / 校验 ──────────────────────────

function defaultKeys(): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const id of SEARCH_KEY_PROVIDER_IDS) keys[id] = "";
  return keys;
}

export function defaultSearchConfig(): SearchConfig {
  return {
    provider: SEARCH_DEFAULT_PROVIDER,
    mode: "inline",
    keys: defaultKeys(),
    searxngUrl: "",
    searxngUsername: "",
    searxngPassword: "",
    searxngEngines: "",
    engine: SEARCH_DEFAULT_ENGINE,
    customEngines: [],
    aiSummary: false,
    maxResults: SEARCH_MAX_RESULTS_DEFAULT,
  };
}

export function isValidMaxResults(value: number): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SEARCH_MAX_RESULTS_MIN &&
    value <= SEARCH_MAX_RESULTS_MAX
  );
}

/** `search_max_results` 原始字符串 → 1..50 整数；非法回退默认 10。 */
export function parseMaxResults(raw: string): number {
  const s = raw.trim();
  if (!/^\d+$/.test(s)) return SEARCH_MAX_RESULTS_DEFAULT;
  const n = Number.parseInt(s, 10);
  return isValidMaxResults(n) ? n : SEARCH_MAX_RESULTS_DEFAULT;
}

export interface RawSearchSettings {
  provider: string;
  mode: string;
  keys: Record<string, string>;
  searxngUrl: string;
  searxngUsername: string;
  searxngPassword: string;
  searxngEngines: string;
  engine: string;
  customEngines: string;
  aiSummary: string;
  maxResults: string;
}

/** 设置键原始值 → 合法 SearchConfig；任何非法值回退到默认。 */
export function normalizeSearchConfig(raw: RawSearchSettings): SearchConfig {
  const base = defaultSearchConfig();
  const providerRaw = raw.provider.trim();
  const provider = getSearchProvider(providerRaw) ? providerRaw : base.provider;
  const mode: SearchMode = raw.mode.trim() === "jump" ? "jump" : "inline";
  const keys = defaultKeys();
  for (const id of SEARCH_KEY_PROVIDER_IDS) {
    keys[id] = raw.keys[id] ?? "";
  }
  const customEngines = parseCustomEngines(raw.customEngines);
  const engineRaw = raw.engine.trim();
  const engine = resolveJumpTemplate(engineRaw, customEngines) ? engineRaw : base.engine;
  return {
    provider,
    mode,
    keys,
    searxngUrl: raw.searxngUrl,
    searxngUsername: raw.searxngUsername,
    searxngPassword: raw.searxngPassword,
    searxngEngines: raw.searxngEngines,
    engine,
    customEngines,
    aiSummary: raw.aiSummary.trim() === "1",
    maxResults: parseMaxResults(raw.maxResults),
  };
}

/**
 * 校验并合并配置补丁（纯函数）：
 * - provider 必须是 17 家之一；mode ∈ inline|jump；engine 必须能解析到模板
 * - maxResults 必须 1..50 整数；customEngines 逐项按 parseCustomEngines 规则校验
 * - 任一非法抛 Error（调用方 saveConfig 不落盘、不改 state）
 * - customEngines 删除当前选中的自定义引擎且未指定新 engine 时，engine 回退默认 "bing"
 */
export function applySearchConfigPatch(
  current: SearchConfig,
  patch: Partial<SearchConfig>
): SearchConfig {
  const next: SearchConfig = {
    provider: current.provider,
    mode: current.mode,
    keys: { ...current.keys },
    searxngUrl: current.searxngUrl,
    searxngUsername: current.searxngUsername,
    searxngPassword: current.searxngPassword,
    searxngEngines: current.searxngEngines,
    engine: current.engine,
    customEngines: current.customEngines.map((e) => ({ ...e })),
    aiSummary: current.aiSummary,
    maxResults: current.maxResults,
  };

  if (patch.provider !== undefined) {
    const provider = typeof patch.provider === "string" ? patch.provider.trim() : "";
    if (!getSearchProvider(provider)) throw new Error("invalid search_provider");
    next.provider = provider;
  }
  if (patch.mode !== undefined) {
    if (patch.mode !== "inline" && patch.mode !== "jump") throw new Error("invalid search_mode");
    next.mode = patch.mode;
  }
  if (patch.keys !== undefined && typeof patch.keys === "object" && patch.keys !== null) {
    for (const id of SEARCH_KEY_PROVIDER_IDS) {
      const value = patch.keys[id];
      if (value !== undefined) next.keys[id] = String(value);
    }
  }
  if (patch.searxngUrl !== undefined) {
    const url = String(patch.searxngUrl).trim();
    if (url !== "" && !/^https?:\/\//i.test(url)) {
      throw new Error(t("search.error.invalidSearxngUrl"));
    }
    next.searxngUrl = url;
  }
  if (patch.searxngUsername !== undefined) next.searxngUsername = String(patch.searxngUsername);
  if (patch.searxngPassword !== undefined) next.searxngPassword = String(patch.searxngPassword);
  if (patch.searxngEngines !== undefined) next.searxngEngines = String(patch.searxngEngines);
  if (patch.customEngines !== undefined) {
    const sanitized = parseCustomEngines(JSON.stringify(patch.customEngines));
    if (sanitized.length !== patch.customEngines.length) {
      throw new Error("invalid search_custom_engines");
    }
    next.customEngines = sanitized;
  }
  if (patch.engine !== undefined) {
    const engine = typeof patch.engine === "string" ? patch.engine.trim() : "";
    if (!resolveJumpTemplate(engine, next.customEngines)) {
      throw new Error("invalid search_engine");
    }
    next.engine = engine;
  }
  if (!resolveJumpTemplate(next.engine, next.customEngines)) {
    next.engine = SEARCH_DEFAULT_ENGINE;
  }
  if (patch.aiSummary !== undefined) {
    if (typeof patch.aiSummary !== "boolean") throw new Error("invalid search_ai_summary");
    next.aiSummary = patch.aiSummary;
  }
  if (patch.maxResults !== undefined) {
    if (!isValidMaxResults(patch.maxResults)) throw new Error("invalid search_max_results");
    next.maxResults = patch.maxResults;
  }
  return next;
}

/** 搜索配置 → web_search 参数映射（契约 §2.5）。空的可选值省略。 */
export function buildWebSearchOptions(config: SearchConfig): WebSearchOptions {
  const opts: WebSearchOptions = { provider: config.provider, maxResults: config.maxResults };
  const apiKey = config.keys[config.provider];
  if (apiKey) opts.apiKey = apiKey;
  if (config.provider === "searxng") {
    if (config.searxngUrl) opts.apiHost = config.searxngUrl;
    if (config.searxngEngines) opts.engines = config.searxngEngines;
    if (config.searxngUsername) {
      opts.basicAuthUsername = config.searxngUsername;
      opts.basicAuthPassword = config.searxngPassword;
    }
  }
  return opts;
}

/** 解析 web_search 返回的 JSON 字符串；结构不对抛 Error（调用方转 fallback）。 */
export function parseSearchResults(raw: string): SearchResultItem[] {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("invalid search response");
  }
  const list = (parsed as Record<string, unknown>).results;
  if (!Array.isArray(list)) throw new Error("invalid search response");
  const out: SearchResultItem[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const url = typeof rec.url === "string" ? rec.url : "";
    if (!url) continue;
    out.push({
      title: typeof rec.title === "string" ? rec.title : "",
      url,
      snippet: typeof rec.snippet === "string" ? rec.snippet : "",
    });
  }
  return out;
}

// ── 纯逻辑：搜索历史（localStorage search_history_v1） ──

function storage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** 坏 JSON / 非法条目容错；同 q 去重（保留靠前项）；最多 50 条。 */
export function parseSearchHistory(raw: string | null): SearchHistoryEntry[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: SearchHistoryEntry[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (out.length >= SEARCH_HISTORY_MAX) break;
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const q = typeof rec.q === "string" ? rec.q.trim() : "";
    if (!q || seen.has(q)) continue;
    const ts = typeof rec.ts === "number" && Number.isFinite(rec.ts) ? rec.ts : 0;
    seen.add(q);
    out.push({ q, ts });
  }
  return out;
}

/** 新搜索置顶：同 q 先移除再插到头部；保留最多 50 条（顺带去重）。 */
export function pushSearchHistory(
  list: readonly SearchHistoryEntry[],
  q: string,
  ts: number
): SearchHistoryEntry[] {
  const query = q.trim();
  if (!query) return [...list];
  const out: SearchHistoryEntry[] = [{ q: query, ts }];
  const seen = new Set<string>([query]);
  for (const entry of list) {
    if (out.length >= SEARCH_HISTORY_MAX) break;
    if (!entry.q || seen.has(entry.q)) continue;
    seen.add(entry.q);
    out.push({ q: entry.q, ts: entry.ts });
  }
  return out;
}

function readStoredHistory(): SearchHistoryEntry[] {
  try {
    return parseSearchHistory(storage()?.getItem(SEARCH_HISTORY_KEY) ?? null);
  } catch {
    return [];
  }
}

function writeStoredHistory(list: SearchHistoryEntry[]): void {
  try {
    storage()?.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list));
  } catch {
    // 私密模式/配额不可用时忽略：内存状态仍然生效
  }
}

// ── 设置读取辅助 ──────────────────────────────────────────

async function safeGet(read: () => Promise<string>): Promise<string> {
  try {
    const value = await read();
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

async function readKeySettings(): Promise<Record<string, string>> {
  const pairs = await Promise.all(
    SEARCH_KEY_PROVIDER_IDS.map(async (id): Promise<[string, string]> => {
      const getter = KEY_SETTING_GETTERS[id];
      const value = getter ? await safeGet(getter) : "";
      return [id, value];
    })
  );
  return Object.fromEntries(pairs);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ── 并发序号（P2-6）：搜索与摘要各自递增，await 返回后不一致即丢弃 ──
// 模块级：不进入可序列化 state，resetStore/load 不会重置它（单调递增即安全）。

let searchSeqCounter = 0;
let summarySeqCounter = 0;

// ── Store ─────────────────────────────────────────────────

export const useSearchStore = create<SearchState>((set, get) => ({
  loaded: false,
  config: defaultSearchConfig(),
  history: [],
  query: "",
  status: "idle",
  results: [],
  error: "",
  summary: { status: "idle", text: "" },

  setQuery: (query) => set({ query }),

  load: async () => {
    try {
      const [
        providerRaw,
        modeRaw,
        keys,
        searxngUrlRaw,
        searxngUsernameRaw,
        searxngPasswordRaw,
        searxngEnginesRaw,
        engineRaw,
        customEnginesRaw,
        aiSummaryRaw,
        maxResultsRaw,
      ] = await Promise.all([
        safeGet(() => dbGetSetting("search_provider")),
        safeGet(() => dbGetSetting("search_mode")),
        readKeySettings(),
        safeGet(() => dbGetSetting("search_searxng_url")),
        safeGet(() => dbGetSetting("search_searxng_username")),
        safeGet(() => dbGetSetting("search_searxng_password")),
        safeGet(() => dbGetSetting("search_searxng_engines")),
        safeGet(() => dbGetSetting("search_engine")),
        safeGet(() => dbGetSetting("search_custom_engines")),
        safeGet(() => dbGetSetting("search_ai_summary")),
        safeGet(() => dbGetSetting("search_max_results")),
      ]);
      const config = normalizeSearchConfig({
        provider: providerRaw,
        mode: modeRaw,
        keys,
        searxngUrl: searxngUrlRaw,
        searxngUsername: searxngUsernameRaw,
        searxngPassword: searxngPasswordRaw,
        searxngEngines: searxngEnginesRaw,
        engine: engineRaw,
        customEngines: customEnginesRaw,
        aiSummary: aiSummaryRaw,
        maxResults: maxResultsRaw,
      });
      set({ loaded: true, config, history: readStoredHistory() });
    } catch {
      set({ loaded: true });
    }
  },

  saveConfig: async (patch) => {
    const current = get().config;
    const next = applySearchConfigPatch(current, patch);
    const writes: Promise<void>[] = [];

    if (next.provider !== current.provider) {
      writes.push(dbSaveSetting("search_provider", next.provider));
    }
    if (next.mode !== current.mode) {
      writes.push(dbSaveSetting("search_mode", next.mode));
    }
    if (next.searxngUrl !== current.searxngUrl) {
      writes.push(dbSaveSetting("search_searxng_url", next.searxngUrl));
    }
    if (next.searxngUsername !== current.searxngUsername) {
      writes.push(dbSaveSetting("search_searxng_username", next.searxngUsername));
    }
    if (next.searxngPassword !== current.searxngPassword) {
      writes.push(dbSaveSetting("search_searxng_password", next.searxngPassword));
    }
    if (next.searxngEngines !== current.searxngEngines) {
      writes.push(dbSaveSetting("search_searxng_engines", next.searxngEngines));
    }
    if (next.engine !== current.engine) {
      writes.push(dbSaveSetting("search_engine", next.engine));
    }
    if (JSON.stringify(next.customEngines) !== JSON.stringify(current.customEngines)) {
      writes.push(dbSaveSetting("search_custom_engines", JSON.stringify(next.customEngines)));
    }
    if (next.aiSummary !== current.aiSummary) {
      writes.push(dbSaveSetting("search_ai_summary", next.aiSummary ? "1" : "0"));
    }
    if (next.maxResults !== current.maxResults) {
      writes.push(dbSaveSetting("search_max_results", String(next.maxResults)));
    }
    for (const id of SEARCH_KEY_PROVIDER_IDS) {
      if (next.keys[id] !== current.keys[id]) {
        const writer = KEY_SETTING_WRITERS[id];
        if (writer) writes.push(writer(next.keys[id] ?? ""));
      }
    }

    await Promise.all(writes);
    set({ config: next });
  },

  runSearch: async (rawQuery) => {
    const q = typeof rawQuery === "string" ? rawQuery.trim() : "";
    if (!q) return;
    // 新搜索使此前所有在途搜索/摘要失效（P2-6）
    const seq = ++searchSeqCounter;

    const history = pushSearchHistory(get().history, q, Date.now());
    writeStoredHistory(history);
    set({ history, query: q });

    const { config } = get();
    if (config.mode === "jump") {
      const template = resolveJumpTemplate(config.engine, config.customEngines);
      if (!template) {
        const message = t("search.error.engineMissing");
        set({ status: "error", results: [], error: message });
        showToast("error", message);
        return;
      }
      const url = buildJumpUrl(template, q);
      set({
        status: "idle",
        results: [],
        error: "",
        summary: { status: "idle", text: "" },
      });
      await openExternalUrl(url);
      return;
    }

    set({
      status: "searching",
      results: [],
      error: "",
      summary: { status: "idle", text: "" },
    });

    let raw: string;
    try {
      raw = await webSearch(q, buildWebSearchOptions(get().config));
    } catch (err) {
      if (seq !== searchSeqCounter) return;
      set({ status: "fallback", results: [], error: errorMessage(err) });
      return;
    }
    // 等待期间又发起了更新的搜索（或被 clearResults 清空）：丢弃本次响应
    if (seq !== searchSeqCounter) return;

    let results: SearchResultItem[];
    try {
      results = parseSearchResults(raw);
    } catch {
      set({ status: "fallback", results: [], error: t("search.error.badResponse") });
      return;
    }

    set({ status: "done", results, error: "" });
    if (get().config.aiSummary && results.length > 0) {
      void get().runSummary();
    }
  },

  runSummary: async () => {
    const seq = ++summarySeqCounter;
    const { query, results } = get();
    const { models, activeModel } = useSettingsStore.getState();
    const model = models.find((m) => m.name === activeModel);
    if (!model) {
      set({ summary: { status: "error", text: "", error: t("search.error.noModel") } });
      return;
    }
    if (results.length === 0) {
      set({ summary: { status: "error", text: "", error: t("search.error.noResults") } });
      return;
    }
    set({ summary: { status: "loading", text: "" } });
    const isCurrent = (): boolean => {
      const cur = get();
      return seq === summarySeqCounter && cur.query === query && cur.results === results;
    };
    try {
      const outcome = await summarizeSearchResults(query, results, model);
      if (!isCurrent()) return;
      if (outcome.ok) {
        set({ summary: { status: "done", text: outcome.text } });
      } else {
        set({
          summary: {
            status: "error",
            text: outcome.text,
            ...(outcome.error !== undefined ? { error: outcome.error } : {}),
          },
        });
      }
    } catch (err) {
      if (!isCurrent()) return;
      set({ summary: { status: "error", text: "", error: errorMessage(err) } });
    }
  },

  clearResults: () => {
    // 让在途搜索/摘要的回包失效，避免切换服务商/模式后旧结果又写回来（P3-2）
    searchSeqCounter += 1;
    summarySeqCounter += 1;
    set({
      status: "idle",
      results: [],
      error: "",
      summary: { status: "idle", text: "" },
    });
  },

  removeHistory: (q) => {
    const target = q.trim();
    if (!target) return;
    const next = get().history.filter((entry) => entry.q !== target);
    writeStoredHistory(next);
    set({ history: next });
  },

  clearHistory: () => {
    writeStoredHistory([]);
    set({ history: [] });
  },
}));
