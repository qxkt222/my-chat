// panels/search/model.ts — 搜索面板纯逻辑（W7-C）：内核响应归一/校验、表单校验、配置补丁 diff、搜索历史。
// 不依赖 React / Tauri；内核线协议契约见 docs/kernel-namespaces.md §searchWeb。

import { JUMP_ENGINES, parseCustomEngines, type CustomEngine } from "@/lib/websearch/engines";
import { SEARCH_PROVIDERS } from "@/lib/websearch/providers";

export type SearchMode = "inline" | "jump";

export interface SearchWebConfig {
  provider: string;
  mode: SearchMode;
  searxngUrl: string;
  searxngUsername: string;
  searxngEngines: string;
  engine: string;
  customEngines: CustomEngine[];
  aiSummary: boolean;
  maxResults: number;
}

export interface KeyState {
  configured: boolean;
  masked?: string;
}

/** searchWeb/getConfig 的 keys：15 家 keyed provider + searxng_password（只含 configured/masked）。 */
export type KeyStates = Record<string, KeyState | undefined>;

export interface SearchProviderInfo {
  id: string;
  name: string;
  needsKey: boolean;
  keyOptional: boolean;
  needsHost: boolean;
  defaultHost?: string;
  keySetting: string | null;
  keyRef: string | null;
}

export interface JumpEngineInfo {
  id: string;
  name: string;
  group: "general" | "site";
  template: string;
}

export interface SearchCatalog {
  providers: SearchProviderInfo[];
  engines: JumpEngineInfo[];
  defaults: SearchWebConfig;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchResponse {
  provider: string;
  query: string;
  results: SearchResultItem[];
  rawCount: number;
  truncated: boolean;
  tookMs: number;
}

export interface SearchConfigSnapshot {
  config: SearchWebConfig;
  keys: KeyStates;
}

export interface SearchConfigPatch {
  provider?: string;
  mode?: SearchMode;
  searxngUrl?: string;
  searxngUsername?: string;
  searxngEngines?: string;
  engine?: string;
  customEngines?: CustomEngine[];
  aiSummary?: boolean;
  maxResults?: number;
}

/** `searchWeb/saveConfig` 的 `request.keys`：`<providerId>_key` / `searxng_password` → 新值或 null（清除）。 */
export type SearchKeysPatch = Record<string, string | null>;

export const SEARCH_MAX_RESULTS_MIN = 1;
export const SEARCH_MAX_RESULTS_MAX = 50;
export const SEARCH_MAX_RESULTS_DEFAULT = 10;
export const SEARCH_DEFAULT_PROVIDER = "duckduckgo";
export const SEARCH_DEFAULT_ENGINE = "bing";
export const SEARCH_HISTORY_MAX = 50;
export const SEARCH_HISTORY_VISIBLE = 20;
export const SEARCH_QUERY_MAX_CHARS = 1000;

export function defaultSearchConfig(): SearchWebConfig {
  return {
    provider: SEARCH_DEFAULT_PROVIDER,
    mode: "inline",
    searxngUrl: "",
    searxngUsername: "",
    searxngEngines: "",
    engine: SEARCH_DEFAULT_ENGINE,
    customEngines: [],
    aiSummary: false,
    maxResults: SEARCH_MAX_RESULTS_DEFAULT,
  };
}

// ── 校验辅助 ─────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asBool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseConfig(value: unknown): SearchWebConfig {
  const base = defaultSearchConfig();
  if (!isRecord(value)) return base;
  const customEngines = parseCustomEngines(JSON.stringify(value.customEngines ?? []));
  const engineRaw = asString(value.engine, base.engine);
  const engine =
    JUMP_ENGINES.some((e) => e.id === engineRaw) || customEngines.some((e) => e.id === engineRaw)
      ? engineRaw
      : base.engine;
  const providerRaw = asString(value.provider, base.provider);
  return {
    provider: SEARCH_PROVIDERS.some((p) => p.id === providerRaw) ? providerRaw : base.provider,
    mode: value.mode === "jump" ? "jump" : "inline",
    searxngUrl: asString(value.searxngUrl),
    searxngUsername: asString(value.searxngUsername),
    searxngEngines: asString(value.searxngEngines),
    engine,
    customEngines,
    aiSummary: asBool(value.aiSummary),
    maxResults: isValidMaxResults(value.maxResults) ? value.maxResults : base.maxResults,
  };
}

function parseKeyState(value: unknown): KeyState {
  if (!isRecord(value)) return { configured: false };
  const state: KeyState = { configured: asBool(value.configured) };
  if (typeof value.masked === "string" && value.masked !== "") state.masked = value.masked;
  return state;
}

function parseKeys(value: unknown): KeyStates {
  const out: KeyStates = {};
  if (!isRecord(value)) return out;
  for (const [id, raw] of Object.entries(value)) out[id] = parseKeyState(raw);
  return out;
}

/** 归一 `searchWeb/listProviders` 的返回；结构不对抛错（面板转错误态）。 */
export function parseCatalog(raw: unknown): SearchCatalog {
  if (!isRecord(raw) || !Array.isArray(raw.providers) || !Array.isArray(raw.engines)) {
    throw new Error("searchWeb/listProviders 返回了无效数据");
  }
  const providers: SearchProviderInfo[] = [];
  for (const item of raw.providers) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id === "") continue;
    const info: SearchProviderInfo = {
      id: item.id,
      name: asString(item.name, item.id),
      needsKey: asBool(item.needsKey),
      keyOptional: asBool(item.keyOptional),
      needsHost: asBool(item.needsHost),
      keySetting: typeof item.keySetting === "string" ? item.keySetting : null,
      keyRef: typeof item.keyRef === "string" ? item.keyRef : null,
    };
    if (typeof item.defaultHost === "string" && item.defaultHost !== "") {
      info.defaultHost = item.defaultHost;
    }
    providers.push(info);
  }
  const engines: JumpEngineInfo[] = [];
  for (const item of raw.engines) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.template !== "string") {
      continue;
    }
    engines.push({
      id: item.id,
      name: asString(item.name, item.id),
      group: item.group === "site" ? "site" : "general",
      template: item.template,
    });
  }
  if (providers.length === 0) throw new Error("searchWeb/listProviders 未返回服务商");
  return { providers, engines, defaults: parseConfig(raw.defaults) };
}

/** 归一 `searchWeb/getConfig` / `saveConfig` 的返回 `{config, keys}`。 */
export function parseConfigSnapshot(raw: unknown): SearchConfigSnapshot {
  if (!isRecord(raw) || !isRecord(raw.config)) {
    throw new Error("searchWeb 配置响应格式无效");
  }
  return { config: parseConfig(raw.config), keys: parseKeys(raw.keys) };
}

/** 归一 `searchWeb/search` 的返回；非法条目丢弃，结果只保留带 url 的项。 */
export function parseSearchResponse(raw: unknown): SearchResponse {
  if (!isRecord(raw) || !Array.isArray(raw.results)) {
    throw new Error("搜索内核返回了无效结果");
  }
  const results: SearchResultItem[] = [];
  for (const item of raw.results) {
    if (!isRecord(item)) continue;
    const url = typeof item.url === "string" ? item.url.trim() : "";
    if (url === "") continue;
    results.push({
      title: asString(item.title).trim(),
      url,
      snippet: asString(item.snippet).trim(),
    });
  }
  return {
    provider: asString(raw.provider),
    query: asString(raw.query),
    results,
    rawCount: asNumber(raw.rawCount, results.length),
    truncated: asBool(raw.truncated),
    tookMs: asNumber(raw.tookMs),
  };
}

// ── 表单校验 / 补丁 ─────────────────────────────────────────────────────

export function isValidMaxResults(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SEARCH_MAX_RESULTS_MIN &&
    value <= SEARCH_MAX_RESULTS_MAX
  );
}

/** 文本输入 → 1..50 整数；非法返回 null。 */
export function parseMaxResultsInput(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return isValidMaxResults(value) ? value : null;
}

export function isValidHttpUrlLoose(url: string): boolean {
  return /^https?:\/\/\S+$/i.test(url.trim());
}

export function isValidCustomEngine(name: string, template: string): boolean {
  const n = name.trim();
  const tpl = template.trim();
  return (
    Array.from(n).length >= 1 &&
    Array.from(n).length <= 40 &&
    (tpl.startsWith("http://") || tpl.startsWith("https://")) &&
    tpl.includes("{query}")
  );
}

/** 生成不与现有 id 冲突的自定义引擎 id（`custom_<n>`，匹配 ^[a-z0-9_-]{1,32}$）。 */
export function nextCustomEngineId(existing: readonly CustomEngine[]): string {
  const used = new Set(existing.map((e) => e.id));
  let seq = existing.length + 1;
  while (used.has(`custom_${seq}`)) seq += 1;
  return `custom_${seq}`;
}

/** 当前配置与草稿之间的明文设置补丁（只含发生变化的字段；不涉及密钥）。 */
export function buildConfigPatch(
  current: SearchWebConfig,
  draft: SearchWebConfig
): SearchConfigPatch {
  const patch: SearchConfigPatch = {};
  if (draft.provider !== current.provider) patch.provider = draft.provider;
  if (draft.mode !== current.mode) patch.mode = draft.mode;
  if (draft.searxngUrl !== current.searxngUrl) patch.searxngUrl = draft.searxngUrl;
  if (draft.searxngUsername !== current.searxngUsername)
    patch.searxngUsername = draft.searxngUsername;
  if (draft.searxngEngines !== current.searxngEngines) patch.searxngEngines = draft.searxngEngines;
  if (draft.engine !== current.engine) patch.engine = draft.engine;
  if (JSON.stringify(draft.customEngines) !== JSON.stringify(current.customEngines)) {
    patch.customEngines = draft.customEngines;
  }
  if (draft.aiSummary !== current.aiSummary) patch.aiSummary = draft.aiSummary;
  if (draft.maxResults !== current.maxResults) patch.maxResults = draft.maxResults;
  return patch;
}

export interface SettingsValidation {
  ok: boolean;
  maxResults?: number;
  searxngUrl?: string;
  customEngines?: CustomEngine[];
  /** 首个校验失败项（面板据此定位字段并提示）。 */
  field?: "maxResults" | "searxngUrl" | "customEngines";
}

/** 设置页保存前的整体校验：最大结果数、SearXNG 地址（可空）、自定义引擎逐项合法。 */
export function validateSettingsDraft(
  draft: SearchWebConfig,
  maxResultsText: string
): SettingsValidation {
  const maxResults = parseMaxResultsInput(maxResultsText);
  if (maxResults === null) return { ok: false, field: "maxResults" };
  const searxngUrl = draft.searxngUrl.trim();
  if (searxngUrl !== "" && !isValidHttpUrlLoose(searxngUrl)) {
    return { ok: false, field: "searxngUrl" };
  }
  const customEngines = parseCustomEngines(JSON.stringify(draft.customEngines));
  if (customEngines.length !== draft.customEngines.length) {
    return { ok: false, field: "customEngines" };
  }
  return { ok: true, maxResults, searxngUrl, customEngines };
}

/** 结果 URL 的 host（解析失败退回原串）。 */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

/** 跳转引擎下拉项：通用 / 站内 / 自定义前缀。 */
export function jumpEngineOptions(
  engines: readonly JumpEngineInfo[],
  custom: readonly CustomEngine[],
  labels: { general: string; site: string; custom: string }
): { value: string; label: string }[] {
  const base: readonly JumpEngineInfo[] = engines.length > 0 ? engines : JUMP_ENGINES;
  return [
    ...base.map((e) => ({
      value: e.id,
      label: `${e.group === "site" ? labels.site : labels.general} · ${e.name}`,
    })),
    ...custom.map((e) => ({ value: e.id, label: `${labels.custom} · ${e.name}` })),
  ];
}

export function isJumpEngine(
  id: string,
  engines: readonly JumpEngineInfo[],
  custom: readonly CustomEngine[]
): boolean {
  return (
    engines.some((e) => e.id === id) ||
    JUMP_ENGINES.some((e) => e.id === id) ||
    custom.some((e) => e.id === id)
  );
}

// ── 搜索历史 ─────────────────────────────────────────────────────────────

export interface SearchHistoryEntry {
  q: string;
  ts: number;
}

/** 坏 JSON / 非法条目容错；同 q 去重（保留靠前项）；最多 50 条。 */
export function parseSearchHistory(raw: string | null): SearchHistoryEntry[] {
  if (raw === null || raw === "") return [];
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
    if (!isRecord(item)) continue;
    const q = typeof item.q === "string" ? item.q.trim() : "";
    if (q === "" || seen.has(q)) continue;
    const ts = typeof item.ts === "number" && Number.isFinite(item.ts) ? item.ts : 0;
    seen.add(q);
    out.push({ q, ts });
  }
  return out;
}

/** 新搜索置顶：同 q 先移除再插到头部；保留最多 50 条（顺带去重）。 */
export function pushSearchHistory(
  list: readonly SearchHistoryEntry[],
  rawQuery: string,
  ts: number
): SearchHistoryEntry[] {
  const query = rawQuery.trim();
  if (query === "") return [...list];
  const out: SearchHistoryEntry[] = [{ q: query, ts }];
  const seen = new Set<string>([query]);
  for (const entry of list) {
    if (out.length >= SEARCH_HISTORY_MAX) break;
    if (entry.q === "" || seen.has(entry.q)) continue;
    seen.add(entry.q);
    out.push({ q: entry.q, ts: entry.ts });
  }
  return out;
}

export function removeHistoryEntry(
  list: readonly SearchHistoryEntry[],
  rawQuery: string
): SearchHistoryEntry[] {
  const target = rawQuery.trim();
  return list.filter((entry) => entry.q !== target);
}

/** 历史文件相对 filesRoot 的路径（Windows/posix 分隔符自适应）。 */
export function historyFilePath(filesRoot: string): string {
  const sep = filesRoot.includes("\\") ? "\\" : "/";
  const trimmed = filesRoot.replace(/[\\/]+$/, "");
  return [trimmed, "search", "history.json"].join(sep);
}

/** 历史目录（需要 mkdir 时用）。 */
export function historyDirPath(filesRoot: string): string {
  const sep = filesRoot.includes("\\") ? "\\" : "/";
  const trimmed = filesRoot.replace(/[\\/]+$/, "");
  return [trimmed, "search"].join(sep);
}
