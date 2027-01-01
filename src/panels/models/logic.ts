// panels/models/logic.ts — 模型与服务商面板的纯函数：响应归一、请求体构造、错误分类（W8-G）。
// 不依赖 React / DOM；坏响应统一归一为「缺省值」或抛 ModelsError（带 code），由调用方呈现错误态。

import type { JsonObject, JsonValue } from "@/kernel/types";
import type {
  AuxRecord,
  AuxiliaryMode,
  AuxiliaryState,
  ClassifiedError,
  ComponentStatus,
  CredentialInfo,
  DefaultsRecord,
  DiscoveredModel,
  KnownErrorCode,
  LlmProvider,
  ModelEntry,
  PresetCard,
  PresetModel,
  ProcStatus,
  ProviderCatalog,
  RetryPolicy,
  RouteRecord,
  RuntimeInfo,
  TemplateCard,
  TestConnectionResult,
} from "./types";

export type { ClassifiedError } from "./types";

export class ModelsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ModelsError";
    this.code = code;
  }
}

export const PROVIDER_CATEGORIES: readonly string[] = [
  "official",
  "domestic",
  "aggregator",
  "local",
  "custom",
];

export const THINKING_LEVELS: readonly string[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000;

export const MODEL_INPUT_MODALITIES: readonly string[] = ["text", "image"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function intOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function jsonRecord(value: unknown): Record<string, JsonValue> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(value)) {
    if (
      v === null ||
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean" ||
      Array.isArray(v) ||
      isRecord(v)
    ) {
      out[k] = v as JsonValue;
    }
  }
  return out;
}

// ── 错误归一 / 分类 ────────────────────────────────────────────────────────────

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (isRecord(err) && typeof err["message"] === "string") return err["message"];
  return String(err);
}

export function errorCode(err: unknown): string {
  if (isRecord(err) && typeof err["code"] === "string") return err["code"];
  if (err instanceof Error) {
    const code = (err as unknown as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

/** 把任意错误/IOP 失配码归类为面板已知错误码（MISSING_CREDENTIAL / NO_MODEL / RATE_LIMIT / SCHEMA_TOO_NEW）。 */
export function classifyError(err: unknown): ClassifiedError {
  const code = errorCode(err);
  const message = errorMessage(err);
  const known = knownCodeOf(code) ?? knownCodeOf(message);
  return { code, message, known };
}

export function knownCodeOf(raw: string): KnownErrorCode | null {
  const upper = raw.toUpperCase();
  if (upper.includes("MISSING_CREDENTIAL") || upper.includes("MISSING-CREDENTIAL")) {
    return "MISSING_CREDENTIAL";
  }
  if (upper.includes("NO_MODEL") || upper.includes("NO-MODEL")) return "NO_MODEL";
  if (
    upper.includes("RATE_LIMIT") ||
    upper.includes("RATE-LIMIT") ||
    upper.includes("RATE_LIMITED")
  ) {
    return "RATE_LIMIT";
  }
  if (upper.includes("SCHEMA_TOO_NEW") || upper.includes("SCHEMA-TOO-NEW")) return "SCHEMA_TOO_NEW";
  return null;
}

// ── presets ──────────────────────────────────────────────────────────────────

function normalizePresetModel(raw: unknown): PresetModel | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  return typeof raw["name"] === "string" && raw["name"] !== "" ? { id, name: raw["name"] } : { id };
}

function normalizePresetCard(raw: unknown): PresetCard | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  const routeId = str(raw["routeId"]);
  if (id === "" || routeId === "") return null;
  const defaultModels: PresetModel[] = [];
  if (Array.isArray(raw["defaultModels"])) {
    for (const m of raw["defaultModels"]) {
      const entry = normalizePresetModel(m);
      if (entry !== null) defaultModels.push(entry);
    }
  }
  const card: PresetCard = {
    id,
    name: str(raw["name"], id),
    category: str(raw["category"], "official"),
    routeId,
    routeKind: str(raw["routeKind"], "custom"),
    api: strOrNull(raw["api"]),
    baseURL: strOrNull(raw["baseURL"]),
    legacyApiUrl: str(raw["legacyApiUrl"]),
    credentialRef: strOrNull(raw["credentialRef"]),
    defaultModels,
    verified: raw["verified"] !== false,
    notes: str(raw["notes"]),
  };
  if (typeof raw["apiHint"] === "string" && raw["apiHint"] !== "") card.apiHint = raw["apiHint"];
  const compat = jsonRecord(raw["compat"]);
  if (compat !== undefined) card.compat = compat;
  if (Array.isArray(raw["optionalBuiltinRoutes"])) {
    card.optionalBuiltinRoutes = raw["optionalBuiltinRoutes"].map((r) => String(r));
  }
  return card;
}

/** 归一 `providers/presets`；缺 presets 数组时抛 ModelsError（坏响应）。 */
export function normalizeCatalog(raw: unknown): ProviderCatalog {
  if (!isRecord(raw))
    throw new ModelsError("providers/bad-response", "presets response is not an object");
  const rawPresets = Array.isArray(raw["presets"]) ? raw["presets"] : [];
  if (rawPresets.length === 0) {
    throw new ModelsError("providers/bad-response", "presets response has no preset cards");
  }
  const presets: PresetCard[] = [];
  for (const p of rawPresets) {
    const card = normalizePresetCard(p);
    if (card !== null) presets.push(card);
  }
  const extra: PresetCard[] = [];
  if (Array.isArray(raw["extra"])) {
    for (const p of raw["extra"]) {
      const card = normalizePresetCard(p);
      if (card !== null) extra.push(card);
    }
  }
  const templateRaw = isRecord(raw["template"]) ? raw["template"] : null;
  const template: TemplateCard | null =
    templateRaw !== null && str(templateRaw["id"]) !== ""
      ? {
          ...templateRaw,
          id: str(templateRaw["id"]),
          name: str(templateRaw["name"], str(templateRaw["id"])),
        }
      : null;
  const protocols = Array.isArray(raw["protocols"])
    ? raw["protocols"].map((p) => String(p)).filter((p) => p !== "")
    : [];
  const auxiliarySlots = Array.isArray(raw["auxiliarySlots"])
    ? raw["auxiliarySlots"].map((s) => String(s)).filter((s) => s !== "")
    : [];
  return {
    presets,
    extra,
    template,
    credentialRefRule: str(raw["credentialRefRule"]),
    templateRefRule: str(raw["templateRefRule"]),
    auxiliarySlots,
    protocols: protocols.length > 0 ? protocols : [...DEFAULT_PROTOCOLS],
    presetCount: num(raw["presetCount"]) ?? presets.length,
  };
}

export const DEFAULT_PROTOCOLS: readonly string[] = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
];

/** 预设卡片分组：16 家按 category；额外卡片（local-llama / 模板桥）归 local/custom。 */
export function groupProviderCards(catalog: ProviderCatalog): Array<{
  category: string;
  cards: PresetCard[];
}> {
  const order = [...PROVIDER_CATEGORIES];
  const buckets = new Map<string, PresetCard[]>();
  for (const card of [...catalog.presets, ...catalog.extra]) {
    const cat = order.includes(card.category) ? card.category : "custom";
    const list = buckets.get(cat) ?? [];
    list.push(card);
    buckets.set(cat, list);
  }
  const out: Array<{ category: string; cards: PresetCard[] }> = [];
  for (const cat of order) {
    const cards = buckets.get(cat);
    if (cards !== undefined && cards.length > 0) out.push({ category: cat, cards });
  }
  return out;
}

// ── routes ───────────────────────────────────────────────────────────────────

function normalizeModelEntry(raw: unknown): ModelEntry | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  const entry: ModelEntry = { id };
  if (typeof raw["name"] === "string" && raw["name"] !== "") entry.name = raw["name"];
  const contextWindow = intOrNull(raw["contextWindow"]);
  if (contextWindow !== null && contextWindow > 0) entry.contextWindow = contextWindow;
  const maxTokens = intOrNull(raw["maxTokens"]);
  if (maxTokens !== null && maxTokens > 0) entry.maxTokens = maxTokens;
  if (Array.isArray(raw["input"])) {
    entry.input = raw["input"]
      .map((x) => String(x))
      .filter((x) => MODEL_INPUT_MODALITIES.includes(x));
  }
  if (raw["reasoningEfforts"] === false) {
    entry.reasoningEfforts = false;
  } else if (isRecord(raw["reasoningEfforts"])) {
    const efforts: Record<string, string | null> = {};
    for (const [level, wire] of Object.entries(raw["reasoningEfforts"])) {
      if (wire === null) efforts[level] = null;
      else if (typeof wire === "string") efforts[level] = wire;
    }
    entry.reasoningEfforts = efforts;
  }
  const compat = jsonRecord(raw["compat"]);
  if (compat !== undefined) entry.compat = compat;
  return entry;
}

export function normalizeRetryPolicy(raw: unknown): RetryPolicy | undefined {
  if (!isRecord(raw)) return undefined;
  const out: RetryPolicy = {};
  const maxRetries = intOrNull(raw["maxRetries"]);
  if (maxRetries !== null && maxRetries >= 0) out.maxRetries = maxRetries;
  if (Array.isArray(raw["retryableCodes"])) {
    out.retryableCodes = raw["retryableCodes"].map((c) => String(c)).filter((c) => c !== "");
  }
  const initialDelayMs = num(raw["initialDelayMs"]);
  if (initialDelayMs !== null && initialDelayMs >= 0) out.initialDelayMs = initialDelayMs;
  const maxDelayMs = num(raw["maxDelayMs"]);
  if (maxDelayMs !== null && maxDelayMs >= 0) out.maxDelayMs = maxDelayMs;
  const jitterRatio = num(raw["jitterRatio"]);
  if (jitterRatio !== null && jitterRatio >= 0) out.jitterRatio = jitterRatio;
  return Object.keys(out).length === 0 ? undefined : out;
}

function normalizeRoute(raw: unknown): RouteRecord | null {
  if (!isRecord(raw)) return null;
  const routeId = str(raw["routeId"]);
  if (routeId === "") return null;
  const models: ModelEntry[] = [];
  if (Array.isArray(raw["models"])) {
    for (const m of raw["models"]) {
      const entry = normalizeModelEntry(m);
      if (entry !== null) models.push(entry);
    }
  }
  const route: RouteRecord = {
    routeId,
    presetId: strOrNull(raw["presetId"]),
    displayName: str(raw["displayName"], routeId),
    api: strOrNull(raw["api"]),
    baseURL: strOrNull(raw["baseURL"]),
    models,
    credentialRef: strOrNull(raw["credentialRef"]),
    builtin: raw["builtin"] === true,
    enabled: raw["enabled"] !== false,
    source: str(raw["source"], "custom"),
  };
  const compat = jsonRecord(raw["compat"]);
  if (compat !== undefined) route.compat = compat;
  if (typeof raw["reasoningEffort"] === "string" && raw["reasoningEffort"] !== "") {
    route.reasoningEffort = raw["reasoningEffort"];
  }
  const retryPolicy = normalizeRetryPolicy(raw["retryPolicy"]);
  if (retryPolicy !== undefined) route.retryPolicy = retryPolicy;
  const idle = intOrNull(raw["streamIdleTimeoutMs"]);
  if (idle !== null && idle > 0) route.streamIdleTimeoutMs = idle;
  const defCtx = intOrNull(raw["defaultContextWindow"]);
  if (defCtx !== null && defCtx > 0) route.defaultContextWindow = defCtx;
  const defMax = intOrNull(raw["defaultMaxTokens"]);
  if (defMax !== null && defMax > 0) route.defaultMaxTokens = defMax;
  return route;
}

export interface RoutesSnapshot {
  routes: RouteRecord[];
  templateProviderId: string;
}

export function normalizeRoutes(raw: unknown): RoutesSnapshot {
  if (!isRecord(raw))
    throw new ModelsError("providers/bad-response", "routes.list response is not an object");
  const rawRoutes = Array.isArray(raw["routes"]) ? raw["routes"] : [];
  const routes: RouteRecord[] = [];
  for (const r of rawRoutes) {
    const route = normalizeRoute(r);
    if (route !== null) routes.push(route);
  }
  routes.sort((a, b) => a.routeId.localeCompare(b.routeId));
  return { routes, templateProviderId: str(raw["templateProviderId"], "mychat-llm-template") };
}

export function findRoute(
  routes: readonly RouteRecord[],
  routeId: string | null
): RouteRecord | undefined {
  if (routeId === null) return undefined;
  return routes.find((r) => r.routeId === routeId);
}

/** 路由的模型 id 列表（内置目录路由可能为空 → 由目录/手动提供）。 */
export function modelIdsOf(route: RouteRecord | undefined): string[] {
  return route === undefined ? [] : route.models.map((m) => m.id);
}

/** 模型支持的思考强度档位（`reasoningEfforts:false` → 不支持；对象键即档位；未声明 → 空）。 */
export function supportedReasoningLevels(
  route: RouteRecord | undefined,
  modelId: string | null
): string[] {
  if (route === undefined || modelId === null) return [];
  const entry = route.models.find((m) => m.id === modelId);
  if (entry === undefined) return [];
  if (entry.reasoningEfforts === false || entry.reasoningEfforts === undefined) return [];
  return Object.keys(entry.reasoningEfforts).filter((level) =>
    (THINKING_LEVELS as readonly string[]).includes(level)
  );
}

/** 模型是否显式声明不支持思考强度（用于提示文案）。 */
export function reasoningUnsupported(
  route: RouteRecord | undefined,
  modelId: string | null
): boolean {
  if (route === undefined || modelId === null) return false;
  const entry = route.models.find((m) => m.id === modelId);
  return entry !== undefined && entry.reasoningEfforts === false;
}

/** 卡片 → 对应的已存在路由（按预设 routeId）。 */
export function routeForCard(
  routes: readonly RouteRecord[],
  card: PresetCard
): RouteRecord | undefined {
  return routes.find((r) => r.routeId === card.routeId);
}

/** 路由是否配置了凭据（非本地路由有 credentialRef）。 */
export function routeNeedsCredential(route: RouteRecord | undefined): boolean {
  return route !== undefined && route.credentialRef !== null && route.credentialRef !== "";
}

// ── routes.put 请求体 ─────────────────────────────────────────────────────────

/** 路由编辑草稿（表单态；字符串数字在提交时归一）。 */
export interface RouteDraft {
  routeId: string;
  displayName: string;
  presetId: string | null;
  builtin: boolean;
  enabled: boolean;
  api: string;
  baseURL: string;
  credentialRef: string;
  models: Array<{ id: string; contextWindow: string; maxTokens: string }>;
  reasoningEffort: string;
  compat: {
    supportsDeveloperRole: boolean;
    supportsReasoningEffort: boolean;
    thinkingFormat: string;
    maxTokensField: string;
    thinkingTokenBudgetField: string;
  };
  defaultContextWindow: string;
  defaultMaxTokens: string;
  retryPolicy: RetryDraft;
  streamIdleTimeoutMs: string;
  source: string;
}

export interface RetryDraft {
  maxRetries: string;
  retryableCodes: string;
  initialDelayMs: string;
  maxDelayMs: string;
  jitterRatio: string;
}

export function routeToDraft(route: RouteRecord): RouteDraft {
  const compat = route.compat ?? {};
  const rp = route.retryPolicy ?? {};
  return {
    routeId: route.routeId,
    displayName: route.displayName,
    presetId: route.presetId,
    builtin: route.builtin,
    enabled: route.enabled,
    api: route.api ?? "",
    baseURL: route.baseURL ?? "",
    credentialRef: route.credentialRef ?? "",
    models: route.models.map((m) => ({
      id: m.id,
      contextWindow: m.contextWindow === undefined ? "" : String(m.contextWindow),
      maxTokens: m.maxTokens === undefined ? "" : String(m.maxTokens),
    })),
    reasoningEffort: route.reasoningEffort ?? "",
    compat: {
      supportsDeveloperRole: compat["supportsDeveloperRole"] === true,
      supportsReasoningEffort: compat["supportsReasoningEffort"] === true,
      thinkingFormat: typeof compat["thinkingFormat"] === "string" ? compat["thinkingFormat"] : "",
      maxTokensField: typeof compat["maxTokensField"] === "string" ? compat["maxTokensField"] : "",
      thinkingTokenBudgetField:
        typeof compat["thinkingTokenBudgetField"] === "string"
          ? compat["thinkingTokenBudgetField"]
          : "",
    },
    defaultContextWindow:
      route.defaultContextWindow === undefined ? "" : String(route.defaultContextWindow),
    defaultMaxTokens: route.defaultMaxTokens === undefined ? "" : String(route.defaultMaxTokens),
    retryPolicy: {
      maxRetries: rp.maxRetries === undefined ? "" : String(rp.maxRetries),
      retryableCodes: Array.isArray(rp.retryableCodes) ? rp.retryableCodes.join(",") : "",
      initialDelayMs: rp.initialDelayMs === undefined ? "" : String(rp.initialDelayMs),
      maxDelayMs: rp.maxDelayMs === undefined ? "" : String(rp.maxDelayMs),
      jitterRatio: rp.jitterRatio === undefined ? "" : String(rp.jitterRatio),
    },
    streamIdleTimeoutMs:
      route.streamIdleTimeoutMs === undefined ? "" : String(route.streamIdleTimeoutMs),
    source: route.source,
  };
}

/** 卡片 → 新建路由草稿（预设底稿；routeId 取卡片 routeId）。 */
export function draftFromCard(card: PresetCard, routeId?: string): RouteDraft {
  return {
    routeId: routeId ?? card.routeId,
    displayName: card.name,
    presetId: card.id,
    builtin: card.routeKind === "builtin",
    enabled: true,
    api: card.api ?? "",
    baseURL: card.baseURL ?? "",
    credentialRef: card.credentialRef ?? "",
    models: card.defaultModels.map((m) => ({ id: m.id, contextWindow: "", maxTokens: "" })),
    reasoningEffort: "",
    compat: {
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      thinkingFormat: "",
      maxTokensField: "",
      thinkingTokenBudgetField: "",
    },
    defaultContextWindow: "",
    defaultMaxTokens: "",
    retryPolicy: emptyRetryDraft(),
    streamIdleTimeoutMs: "",
    source: "preset",
  };
}

export function emptyRetryDraft(): RetryDraft {
  return {
    maxRetries: "",
    retryableCodes: "",
    initialDelayMs: "",
    maxDelayMs: "",
    jitterRatio: "",
  };
}

export function emptyRouteDraft(): RouteDraft {
  return {
    routeId: "",
    displayName: "",
    presetId: null,
    builtin: false,
    enabled: true,
    api: DEFAULT_PROTOCOLS[0] ?? "openai-completions",
    baseURL: "",
    credentialRef: "",
    models: [{ id: "", contextWindow: "", maxTokens: "" }],
    reasoningEffort: "",
    compat: {
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      thinkingFormat: "",
      maxTokensField: "",
      thinkingTokenBudgetField: "",
    },
    defaultContextWindow: "",
    defaultMaxTokens: "",
    retryPolicy: emptyRetryDraft(),
    streamIdleTimeoutMs: "",
    source: "custom",
  };
}

export interface DraftValidation {
  ok: boolean;
  errors: string[];
}

const ROUTE_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const CRED_REF_RE = /^MYCHAT_MODEL_[A-Z0-9_]+$/;

export function validateRouteDraft(draft: RouteDraft): DraftValidation {
  const errors: string[] = [];
  if (!ROUTE_ID_RE.test(draft.routeId.trim())) errors.push("routeId");
  if (!draft.builtin) {
    if (draft.api === "") errors.push("api");
    if (draft.baseURL.trim() === "") errors.push("baseURL");
    if (draft.models.filter((m) => m.id.trim() !== "").length === 0) errors.push("models");
  }
  if (draft.baseURL.trim() !== "") {
    try {
      const url = new URL(draft.baseURL.trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") errors.push("baseURL");
    } catch {
      errors.push("baseURL");
    }
  }
  if (draft.credentialRef.trim() !== "" && !CRED_REF_RE.test(draft.credentialRef.trim())) {
    errors.push("credentialRef");
  }
  return { ok: errors.length === 0, errors };
}

function parseOptionalInt(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parseOptionalNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

/** 重试草稿 → retryPolicy（全空 → undefined）。 */
export function retryDraftToPolicy(draft: RetryDraft): RetryPolicy | undefined {
  const out: RetryPolicy = {};
  const maxRetries = parseOptionalInt(draft.maxRetries);
  if (maxRetries !== undefined) out.maxRetries = maxRetries;
  const codes = draft.retryableCodes
    .split(",")
    .map((c) => c.trim())
    .filter((c) => c !== "");
  if (codes.length > 0) out.retryableCodes = codes;
  const initialDelayMs = parseOptionalNumber(draft.initialDelayMs);
  if (initialDelayMs !== undefined && initialDelayMs >= 0) out.initialDelayMs = initialDelayMs;
  const maxDelayMs = parseOptionalNumber(draft.maxDelayMs);
  if (maxDelayMs !== undefined && maxDelayMs >= 0) out.maxDelayMs = maxDelayMs;
  const jitter = parseOptionalNumber(draft.jitterRatio);
  if (jitter !== undefined && jitter >= 0 && jitter <= 1) out.jitterRatio = jitter;
  return Object.keys(out).length === 0 ? undefined : out;
}

/** 草稿 → `providers/routes.put` 的 request（不含 undefined 字段）。 */
export function buildRouteRequest(draft: RouteDraft): JsonObject {
  const request: JsonObject = {
    routeId: draft.routeId.trim(),
    displayName: draft.displayName.trim() === "" ? draft.routeId.trim() : draft.displayName.trim(),
    builtin: draft.builtin,
    enabled: draft.enabled,
    source: draft.source,
    models: draft.models
      .filter((m) => m.id.trim() !== "")
      .map((m) => {
        const entry: JsonObject = { id: m.id.trim() };
        const ctx = parseOptionalInt(m.contextWindow);
        if (ctx !== undefined) entry["contextWindow"] = ctx;
        const max = parseOptionalInt(m.maxTokens);
        if (max !== undefined) entry["maxTokens"] = max;
        return entry;
      }),
  };
  if (draft.presetId !== null && draft.presetId !== "") request["presetId"] = draft.presetId;
  if (draft.api !== "") request["api"] = draft.api;
  else request["api"] = null;
  request["baseURL"] =
    draft.baseURL.trim() === "" ? null : draft.baseURL.trim().replace(/\/+$/, "");
  if (draft.credentialRef.trim() !== "") request["credentialRef"] = draft.credentialRef.trim();
  if (draft.reasoningEffort !== "") request["reasoningEffort"] = draft.reasoningEffort;

  const compat: JsonObject = {};
  if (draft.compat.supportsDeveloperRole) compat["supportsDeveloperRole"] = true;
  if (draft.compat.supportsReasoningEffort) compat["supportsReasoningEffort"] = true;
  if (draft.compat.thinkingFormat.trim() !== "")
    compat["thinkingFormat"] = draft.compat.thinkingFormat.trim();
  if (draft.compat.maxTokensField.trim() !== "")
    compat["maxTokensField"] = draft.compat.maxTokensField.trim();
  if (draft.compat.thinkingTokenBudgetField.trim() !== "") {
    compat["thinkingTokenBudgetField"] = draft.compat.thinkingTokenBudgetField.trim();
  }
  if (Object.keys(compat).length > 0) request["compat"] = compat;

  const defCtx = parseOptionalInt(draft.defaultContextWindow);
  if (defCtx !== undefined) request["defaultContextWindow"] = defCtx;
  const defMax = parseOptionalInt(draft.defaultMaxTokens);
  if (defMax !== undefined) request["defaultMaxTokens"] = defMax;
  const retryPolicy = retryDraftToPolicy(draft.retryPolicy);
  if (retryPolicy !== undefined) request["retryPolicy"] = retryPolicy as unknown as JsonValue;
  const idle = parseOptionalInt(draft.streamIdleTimeoutMs);
  if (idle !== undefined) request["streamIdleTimeoutMs"] = idle;
  return request;
}

/** 凭据设置/查询的 request（routeId 或 adapterId 二选一；值不被记录/回显）。 */
export function credentialRequest(routeId: string): JsonObject {
  return { routeId };
}

// ── defaults ─────────────────────────────────────────────────────────────────

export function normalizeDefaults(raw: unknown): DefaultsRecord {
  const r = isRecord(raw) && isRecord(raw["defaults"]) ? raw["defaults"] : {};
  const out: DefaultsRecord = {
    defaultRoute: strOrNull(r["defaultRoute"]),
    defaultModel: strOrNull(r["defaultModel"]),
  };
  if (typeof r["reasoningEffort"] === "string" && r["reasoningEffort"] !== "") {
    out.reasoningEffort = r["reasoningEffort"];
  }
  const maxTokens = intOrNull(r["maxTokens"]);
  if (maxTokens !== null && maxTokens > 0) out.maxTokens = maxTokens;
  const temperature = num(r["temperature"]);
  if (temperature !== null) out.temperature = temperature;
  const topP = num(r["topP"]);
  if (topP !== null) out.topP = topP;
  if (Array.isArray(r["stop"])) {
    out.stop = r["stop"].map((s) => String(s)).filter((s) => s !== "");
  }
  return out;
}

export interface DefaultsDraft {
  defaultRoute: string;
  defaultModel: string;
  reasoningEffort: string;
  maxTokens: string;
  temperature: string;
  topP: string;
  stop: string;
}

export function defaultsToDraft(defaults: DefaultsRecord): DefaultsDraft {
  return {
    defaultRoute: defaults.defaultRoute ?? "",
    defaultModel: defaults.defaultModel ?? "",
    reasoningEffort: defaults.reasoningEffort ?? "",
    maxTokens: defaults.maxTokens === undefined ? "" : String(defaults.maxTokens),
    temperature: defaults.temperature === undefined ? "" : String(defaults.temperature),
    topP: defaults.topP === undefined ? "" : String(defaults.topP),
    stop: (defaults.stop ?? []).join(", "),
  };
}

/** 草稿 → `providers/defaults.set` 的 request（空字段省略 → 内核侧清空）。 */
export function buildDefaultsRequest(draft: DefaultsDraft): JsonObject {
  const routeId = draft.defaultRoute.trim();
  const model = draft.defaultModel.trim();
  const request: JsonObject = {
    defaultRoute: routeId === "" ? null : routeId,
    defaultModel: model === "" ? null : model,
  };
  if (draft.reasoningEffort !== "") request["reasoningEffort"] = draft.reasoningEffort;
  const maxTokens = parseOptionalInt(draft.maxTokens);
  if (maxTokens !== undefined) request["maxTokens"] = maxTokens;
  const temperature = parseOptionalNumber(draft.temperature);
  if (temperature !== undefined) request["temperature"] = temperature;
  const topP = parseOptionalNumber(draft.topP);
  if (topP !== undefined) request["topP"] = topP;
  const stop = draft.stop
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (stop.length > 0) request["stop"] = stop;
  return request;
}

// ── auxiliary ────────────────────────────────────────────────────────────────

export const AUX_SLOTS: readonly string[] = [
  "session-title",
  "translation",
  "timeline-report",
  "auto-review",
];

function normalizeAuxMode(raw: unknown): AuxiliaryMode {
  return raw === "primary" || raw === "specific" ? raw : "auto";
}

export function normalizeAuxiliary(raw: unknown): AuxiliaryState {
  const r = isRecord(raw) ? raw : {};
  const slotsRaw = isRecord(r["slots"]) ? r["slots"] : {};
  const slotNames = Array.isArray(r["slotNames"])
    ? r["slotNames"].map((s) => String(s)).filter((s) => s !== "")
    : [...AUX_SLOTS];
  const names = slotNames.length > 0 ? slotNames : [...AUX_SLOTS];
  const slots: Record<string, AuxRecord> = {};
  for (const name of names) {
    const rec = isRecord(slotsRaw[name]) ? slotsRaw[name] : {};
    const record: AuxRecord = {
      slot: str(rec["slot"], name),
      mode: normalizeAuxMode(rec["mode"]),
      routeId: strOrNull(rec["routeId"]),
      model: strOrNull(rec["model"]),
    };
    if (typeof rec["reasoningEffort"] === "string" && rec["reasoningEffort"] !== "") {
      record.reasoningEffort = rec["reasoningEffort"];
    }
    slots[name] = record;
  }
  return { slots, slotNames: names };
}

/** 槽位 → `providers/auxiliary.set` 的 request（specific 需 routeId+model）。 */
export function buildAuxRequest(
  slot: string,
  mode: AuxiliaryMode,
  routeId: string,
  model: string,
  reasoningEffort = ""
): JsonObject {
  const request: JsonObject = { slot, mode };
  if (mode === "specific") {
    request["routeId"] = routeId;
    request["model"] = model;
  }
  if (reasoningEffort !== "") request["reasoningEffort"] = reasoningEffort;
  return request;
}

// ── runtime / credentials / discovery / connection test ───────────────────────

export function normalizeRuntime(raw: unknown): RuntimeInfo {
  const r = isRecord(raw) ? raw : {};
  const llamaPort = intOrNull(r["llamaPort"]);
  const stored = intOrNull(r["stored"]);
  return { llamaPort: llamaPort !== null && llamaPort > 0 ? llamaPort : 8143, stored };
}

export function normalizeCredential(raw: unknown): CredentialInfo {
  const r = isRecord(raw) ? raw : {};
  const info: CredentialInfo = {
    ref: str(r["ref"]),
    kind: str(r["kind"], "model"),
    configured: r["configured"] === true,
    writable: r["writable"] !== false,
  };
  if (typeof r["masked"] === "string" && r["masked"] !== "") info.masked = r["masked"];
  return info;
}

export function normalizeDiscover(raw: unknown): DiscoveredModel[] {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["models"]) ? r["models"] : [];
  const out: DiscoveredModel[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === "") continue;
    out.push(
      typeof item["name"] === "string" && item["name"] !== "" ? { id, name: item["name"] } : { id }
    );
  }
  return out;
}

export function normalizeTestResult(raw: unknown): TestConnectionResult {
  const r = isRecord(raw) ? raw : {};
  const models = Array.isArray(r["models"])
    ? r["models"].map((m) => (isRecord(m) ? str(m["id"]) : String(m))).filter((m) => m !== "")
    : [];
  const result: TestConnectionResult = {
    ok: r["ok"] === true,
    kind: str(r["kind"], "pi-ai"),
    models,
    latencyMs: num(r["latencyMs"]) ?? 0,
  };
  if (typeof r["provider"] === "string" && r["provider"] !== "") result.provider = r["provider"];
  if (isRecord(r["error"])) {
    result.error = {
      code: str(r["error"]["code"], "unknown"),
      message: str(r["error"]["message"], ""),
    };
  }
  return result;
}

/** 组件状态：真实 Rust `components_status` 是数组；宽容记录形态（mockHost）也接受。 */
export function normalizeComponentStatus(raw: unknown): ComponentStatus[] {
  const out: ComponentStatus[] = [];
  const pushItem = (id: string, r: Record<string, unknown>): void => {
    out.push({
      id: str(r["id"], id),
      installed: r["installed"] === true,
      path: typeof r["path"] === "string" && r["path"] !== "" ? r["path"] : null,
      bytes: num(r["bytes"]) ?? 0,
      bundled: r["bundled"] === true,
    });
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isRecord(item)) pushItem(str(item["id"]), item);
    }
  } else if (isRecord(raw)) {
    for (const [id, value] of Object.entries(raw)) {
      if (isRecord(value)) pushItem(id, value);
    }
  }
  return out;
}

export function normalizeProcStatus(raw: unknown): ProcStatus {
  const r = isRecord(raw) ? raw : {};
  return {
    running: r["running"] === true,
    port: intOrNull(r["port"]),
    pid: intOrNull(r["pid"]),
    error: typeof r["error"] === "string" && r["error"] !== "" ? r["error"] : null,
  };
}

export function normalizeLlmProviders(raw: unknown): LlmProvider[] {
  if (!Array.isArray(raw)) return [];
  const out: LlmProvider[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === "") continue;
    out.push({ id, name: str(item["name"], id) });
  }
  return out;
}

/** 凭据掩码展示（只显示后端给的掩码；绝不回显明文）。 */
export function credentialMaskText(info: CredentialInfo | null): string | null {
  if (info === null) return null;
  if (!info.configured) return null;
  return info.masked !== undefined ? info.masked : "••••";
}

/** 数值格式化（字节；本地运行时卡片用）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[idx] ?? "TB"}`;
}

/** 响应是否为「已保存但需重启」（providers 写方法返回 restartRequired:true）。 */
export function restartRequired(raw: unknown): boolean {
  return isRecord(raw) && raw["restartRequired"] === true;
}

/** `routes.importLegacy` 返回摘要（用于一行提示）。 */
export function parseImportSummary(
  raw: unknown
): { created: number; updated: number; skipped: number } | null {
  if (!isRecord(raw)) return null;
  const summary = isRecord(raw["summary"]) ? raw["summary"] : null;
  if (summary === null) return null;
  return {
    created: num(summary["routes"]) ?? 0,
    updated: Array.isArray(raw["updatedRouteIds"]) ? raw["updatedRouteIds"].length : 0,
    skipped: Array.isArray(raw["skipped"]) ? raw["skipped"].length : (num(summary["skipped"]) ?? 0),
  };
}

/** 是否可对给定路由做发现/测试（存在且非模板桥）。 */
export function canProbeRoute(route: RouteRecord | undefined, templateProviderId: string): boolean {
  return route !== undefined && route.routeId !== templateProviderId;
}

/** `routes.put` 返回 `{route, restartRequired}` → 归一后的路由记录。 */
export function normalizePutRoute(raw: unknown): RouteRecord | null {
  if (!isRecord(raw)) return null;
  return normalizeRoute(raw["route"]);
}

export interface LegacyAdapterInfo {
  adapterId: string;
  name: string;
  mode: string;
  apiUrl: string;
  needsReview: boolean;
  credentialRef: string;
}

export interface LegacyModelInfo {
  id: string;
  displayName: string;
  provider: string;
  model: string;
  bridge: string;
  credentialState: string;
}

export interface LegacyInfo {
  adapters: LegacyAdapterInfo[];
  models: LegacyModelInfo[];
}

/** 归一 `providers/legacy.list`（无密钥值）。 */
export function normalizeLegacy(raw: unknown): LegacyInfo {
  const r = isRecord(raw) ? raw : {};
  const adapters: LegacyAdapterInfo[] = [];
  if (Array.isArray(r["adapters"])) {
    for (const item of r["adapters"]) {
      if (!isRecord(item)) continue;
      const adapterId = str(item["adapterId"]);
      if (adapterId === "") continue;
      adapters.push({
        adapterId,
        name: str(item["name"], adapterId),
        mode: str(item["mode"], "simple"),
        apiUrl: str(item["api_url"]),
        needsReview: item["needsReview"] === true,
        credentialRef: str(item["credentialRef"]),
      });
    }
  }
  const models: LegacyModelInfo[] = [];
  if (Array.isArray(r["models"])) {
    for (const item of r["models"]) {
      if (!isRecord(item)) continue;
      const id = str(item["id"]);
      if (id === "") continue;
      models.push({
        id,
        displayName: str(item["displayName"], id),
        provider: str(item["provider"]),
        model: str(item["model"]),
        bridge: str(item["bridge"], "legacy-only"),
        credentialState: str(item["credentialState"], "none"),
      });
    }
  }
  return { adapters, models };
}

/** 测试/发现请求：已保存路由用 routeId；未保存草稿用 provider + baseURL + api。 */
export function probeRequest(
  routeId: string | null,
  draft: { routeId: string; baseURL: string; api: string }
): JsonObject {
  if (routeId !== null) return { routeId };
  const request: JsonObject = {
    provider: draft.routeId.trim() === "" ? "draft" : draft.routeId.trim(),
  };
  if (draft.baseURL.trim() !== "") request["baseURL"] = draft.baseURL.trim().replace(/\/+$/, "");
  if (draft.api !== "") request["api"] = draft.api;
  return request;
}

/** 本地 llama 路由的默认 baseURL（overlay 按 runtime.llamaPort 覆盖）。 */
export function localLlamaBaseUrl(llamaPort: number): string {
  return `http://127.0.0.1:${llamaPort}/v1`;
}

/** 把发现的模型并入草稿模型列表：丢弃空占位行，已存在的 id 不重复添加。 */
export function discoverAsDraftModels(
  current: readonly RouteDraft["models"][number][],
  found: readonly DiscoveredModel[]
): RouteDraft["models"] {
  const existing = new Set(current.map((m) => m.id.trim()).filter((id) => id !== ""));
  const extra = found
    .filter((m) => !existing.has(m.id))
    .map((m) => ({ id: m.id, contextWindow: "", maxTokens: "" }));
  const kept = current.filter((m) => m.id.trim() !== "");
  const rows: RouteDraft["models"] = found.length === 0 ? [...current] : [...kept, ...extra];
  return rows.length === 0 ? [{ id: "", contextWindow: "", maxTokens: "" }] : rows;
}
