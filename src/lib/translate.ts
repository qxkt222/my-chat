// lib/translate.ts — 翻译面板与内核 `translate` ns 的接线层（W7-C 接线；契约 docs/kernel-namespaces.md §translate）。
//
// 0.6.0 起翻译不再走 Rust 命令或旧 store：分块 / 并发（≤3）/ 重试（公网引擎 3 次指数退避）都在 sidecar
// `@mychat/kernel-translate` 内完成。本文件只负责：
//   · 语言表：展示名 ↔ BCP-47 语言码 ↔ 各引擎语言码映射（DeepL 用 ZH/EN/…、Libre 用 zh/en/…）
//   · 把内核 RPC 的响应校验/归一成类型化结果（fetchTranslateEngines / fetchTranslateConfig /
//     saveTranslateConfig / probeLocalModels / translateText）
//   · 面板与测试用纯函数（langCode / containsChinese / suggestTarget / byteLength / charCount）
// 面板只把 PanelProps.kernel 传进来，不直接 fetch / invoke。

import type { JsonObject, JsonValue } from "@/kernel/types";

/** 结构化 RPC 面（KernelClient 满足；测试用假 client 只需 rpc）。 */
export interface TranslateRpc {
  rpc<T = JsonValue>(ns: string, method: string, args?: JsonObject): Promise<T>;
}

/** 面板可选的目标语言（code = BCP-47；label = 展示名）。 */
export interface TranslateLang {
  readonly code: string;
  readonly label: string;
}

export const TRANSLATE_LANGS: readonly TranslateLang[] = [
  { code: "zh-CN", label: "中文" },
  { code: "en", label: "English" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "ru", label: "Русский" },
];

export const DEFAULT_TARGET_LANG = "zh-CN";

/** 内核 `translate` ns 的 5 个引擎 id（listEngines 缺省时的类型兜底；实际清单以 listEngines 为准）。 */
export type TranslateEngineId = "google" | "deepl" | "libre" | "local" | "auxiliary";

export const TRANSLATE_ENGINE_IDS: readonly TranslateEngineId[] = [
  "google",
  "deepl",
  "libre",
  "local",
  "auxiliary",
];

/** DeepL 语言码（target_lang）。 */
const DEEPL_CODES: Record<string, string> = {
  "zh-CN": "ZH",
  en: "EN",
  ja: "JA",
  ko: "KO",
  fr: "FR",
  de: "DE",
  ru: "RU",
};

/** LibreTranslate 语言码。 */
const LIBRE_CODES: Record<string, string> = {
  "zh-CN": "zh",
  en: "en",
  ja: "ja",
  ko: "ko",
  fr: "fr",
  de: "de",
  ru: "ru",
};

/** 是否为受支持的目标语言码。 */
export function isSupportedLang(code: string): boolean {
  return TRANSLATE_LANGS.some((lang) => lang.code === code);
}

/** 语言码 → 展示名（未收录时原样返回）。 */
export function langLabel(code: string): string {
  return TRANSLATE_LANGS.find((lang) => lang.code === code)?.label ?? code;
}

/**
 * 展示语言码（BCP-47，如 "zh-CN"）→ 引擎语言码；未支持的语言或未知引擎返回 undefined。
 * google / local / auxiliary 原样使用 BCP-47 码；deepl / libre 走各自映射表。
 */
export function langCode(targetLang: string, engine: string): string | undefined {
  if (!isSupportedLang(targetLang)) return undefined;
  if (engine === "deepl") return DEEPL_CODES[targetLang];
  if (engine === "libre") return LIBRE_CODES[targetLang];
  if (engine === "google" || engine === "local" || engine === "auxiliary") return targetLang;
  return undefined;
}

/** 判断文本是否含中文字符（用于默认目标语言建议）。 */
export function containsChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

/** 按原文语种建议目标语言：含中文 → English；否则 → 中文。 */
export function suggestTarget(source: string): string {
  return containsChinese(source) ? "en" : DEFAULT_TARGET_LANG;
}

/** Unicode 码点字符数（与后端分块口径一致的展示用途）。 */
export function charCount(text: string): number {
  return Array.from(text).length;
}

/** UTF-8 字节数（内核按字节分块：公网引擎 4500 / 模型引擎 8000）。 */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

// ── 内核响应类型 ─────────────────────────────────────────────────────────

export interface TranslateEngineMeta {
  id: string;
  name: string;
  needsKey: boolean;
  needsUrl: boolean;
  description: string;
}

export interface TranslateConfig {
  engine: string;
  libreUrl: string;
  proxyUrl: string;
  localBaseUrl: string;
  localModel: string;
  localSystemPrompt: string;
  localTemperature: number;
  localTimeoutSecs: number;
}

export interface TranslateSecretState {
  configured: boolean;
  masked?: string;
}

export interface TranslateKeys {
  deepl_key: TranslateSecretState;
  translate_local_key: TranslateSecretState;
}

export interface TranslateCatalog {
  engines: TranslateEngineMeta[];
  defaults: TranslateConfig;
}

export interface TranslateConfigSnapshot {
  config: TranslateConfig;
  keys: TranslateKeys;
}

export interface TranslateConfigPatch {
  engine?: string;
  libreUrl?: string;
  proxyUrl?: string;
  localBaseUrl?: string;
  localModel?: string;
  localSystemPrompt?: string;
  localTemperature?: number;
  localTimeoutSecs?: number;
}

export interface TranslateKeyPatch {
  deepl_key?: string | null;
  translate_local_key?: string | null;
}

export interface TranslateSaveRequest {
  patch?: TranslateConfigPatch;
  keys?: TranslateKeyPatch;
}

export interface TranslateRouteTarget {
  provider: string;
  model: string;
}

export interface TranslateResult {
  engine: string;
  targetLang: string;
  text: string;
  chunks: number;
  elapsedMs: number;
  proxyIgnored: boolean;
  /** 仅 auxiliary 引擎：实际选中的路由目标。 */
  route?: TranslateRouteTarget;
}

export interface ProbeLocalResult {
  models: string[];
  url: string;
}

export interface TranslateCallRequest {
  text: string;
  /** 展示语言码（TRANSLATE_LANGS 的 code）；内部会按引擎映射为线协议 targetLang。 */
  targetLang: string;
  engine: string;
  /** 线协议 override（可选；面板一般只用已保存配置）。 */
  override?: JsonObject;
}

export interface ProbeLocalRequest {
  baseUrl?: string;
  apiKey?: string;
}

// ── 校验辅助 ─────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asBool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

const DEFAULT_CONFIG: TranslateConfig = {
  engine: "google",
  libreUrl: "",
  proxyUrl: "",
  localBaseUrl: "",
  localModel: "",
  localSystemPrompt: "",
  localTemperature: 0.3,
  localTimeoutSecs: 120,
};

function parseConfig(value: unknown): TranslateConfig {
  if (!isRecord(value)) return { ...DEFAULT_CONFIG };
  return {
    engine: asString(value.engine, DEFAULT_CONFIG.engine),
    libreUrl: asString(value.libreUrl, DEFAULT_CONFIG.libreUrl),
    proxyUrl: asString(value.proxyUrl, DEFAULT_CONFIG.proxyUrl),
    localBaseUrl: asString(value.localBaseUrl, DEFAULT_CONFIG.localBaseUrl),
    localModel: asString(value.localModel, DEFAULT_CONFIG.localModel),
    localSystemPrompt: asString(value.localSystemPrompt, DEFAULT_CONFIG.localSystemPrompt),
    localTemperature: asNumber(value.localTemperature, DEFAULT_CONFIG.localTemperature),
    localTimeoutSecs: asNumber(value.localTimeoutSecs, DEFAULT_CONFIG.localTimeoutSecs),
  };
}

function parseSecret(value: unknown): TranslateSecretState {
  if (!isRecord(value)) return { configured: false };
  const state: TranslateSecretState = { configured: asBool(value.configured) };
  if (typeof value.masked === "string" && value.masked !== "") state.masked = value.masked;
  return state;
}

function parseKeys(value: unknown): TranslateKeys {
  const rec = isRecord(value) ? value : {};
  return {
    deepl_key: parseSecret(rec.deepl_key),
    translate_local_key: parseSecret(rec.translate_local_key),
  };
}

function parseSnapshot(raw: unknown): TranslateConfigSnapshot {
  if (!isRecord(raw) || !isRecord(raw.config)) {
    throw new Error("translate 配置响应格式无效");
  }
  return { config: parseConfig(raw.config), keys: parseKeys(raw.keys) };
}

// ── 内核调用（wire 参数名见 docs/kernel-namespaces.md §translate） ─────────

/** `translate/listEngines []` → 引擎清单 + 默认配置。 */
export async function fetchTranslateEngines(rpc: TranslateRpc): Promise<TranslateCatalog> {
  const raw = await rpc.rpc<JsonValue>("translate", "listEngines", {});
  if (!isRecord(raw) || !Array.isArray(raw.engines)) {
    throw new Error("translate/listEngines 返回了无效数据");
  }
  const engines: TranslateEngineMeta[] = [];
  for (const item of raw.engines) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id === "") continue;
    engines.push({
      id: item.id,
      name: asString(item.name, item.id),
      needsKey: asBool(item.needsKey),
      needsUrl: asBool(item.needsUrl),
      description: asString(item.description),
    });
  }
  if (engines.length === 0) throw new Error("translate/listEngines 未返回任何引擎");
  return { engines, defaults: parseConfig(raw.defaults) };
}

/** `translate/getConfig []` → 当前配置 + 密钥状态（只含 configured/masked，无明文）。 */
export async function fetchTranslateConfig(rpc: TranslateRpc): Promise<TranslateConfigSnapshot> {
  const raw = await rpc.rpc<JsonValue>("translate", "getConfig", {});
  return parseSnapshot(raw);
}

/** `translate/saveConfig request={patch?, keys?}` → 保存后的配置 + 密钥状态。 */
export async function saveTranslateConfig(
  rpc: TranslateRpc,
  request: TranslateSaveRequest
): Promise<TranslateConfigSnapshot> {
  const wire: JsonObject = {};
  if (request.patch !== undefined) wire.patch = patchToJson(request.patch);
  if (request.keys !== undefined) wire.keys = keysToJson(request.keys);
  const raw = await rpc.rpc<JsonValue>("translate", "saveConfig", { request: wire });
  return parseSnapshot(raw);
}

function patchToJson(patch: TranslateConfigPatch): JsonObject {
  const out: JsonObject = {};
  if (patch.engine !== undefined) out.engine = patch.engine;
  if (patch.libreUrl !== undefined) out.libreUrl = patch.libreUrl;
  if (patch.proxyUrl !== undefined) out.proxyUrl = patch.proxyUrl;
  if (patch.localBaseUrl !== undefined) out.localBaseUrl = patch.localBaseUrl;
  if (patch.localModel !== undefined) out.localModel = patch.localModel;
  if (patch.localSystemPrompt !== undefined) out.localSystemPrompt = patch.localSystemPrompt;
  if (patch.localTemperature !== undefined) out.localTemperature = patch.localTemperature;
  if (patch.localTimeoutSecs !== undefined) out.localTimeoutSecs = patch.localTimeoutSecs;
  return out;
}

function keysToJson(keys: TranslateKeyPatch): JsonObject {
  const out: JsonObject = {};
  if (keys.deepl_key !== undefined) out.deepl_key = keys.deepl_key;
  if (keys.translate_local_key !== undefined) out.translate_local_key = keys.translate_local_key;
  return out;
}

/** `translate/probeLocal request={baseUrl?, apiKey?}` → 本地端点可用模型列表。 */
export async function probeLocalModels(
  rpc: TranslateRpc,
  request: ProbeLocalRequest = {}
): Promise<ProbeLocalResult> {
  const wire: JsonObject = {};
  if (request.baseUrl !== undefined && request.baseUrl !== "") wire.baseUrl = request.baseUrl;
  if (request.apiKey !== undefined && request.apiKey !== "") wire.apiKey = request.apiKey;
  const raw = await rpc.rpc<JsonValue>("translate", "probeLocal", { request: wire });
  if (!isRecord(raw) || !Array.isArray(raw.models)) {
    throw new Error("translate/probeLocal 返回了无效数据");
  }
  const models: string[] = [];
  for (const item of raw.models) {
    if (typeof item === "string" && item !== "") models.push(item);
  }
  return { models, url: asString(raw.url) };
}

/**
 * 翻译文本：`translate/translate request={text, targetLang, engine, override?}`。
 * targetLang 传展示语言码（如 "zh-CN"），这里按引擎映射为线协议语言码（DeepL "ZH"、Libre "zh"…）。
 */
export async function translateText(
  rpc: TranslateRpc,
  request: TranslateCallRequest
): Promise<TranslateResult> {
  const mapped = langCode(request.targetLang, request.engine);
  if (mapped === undefined)
    throw new Error(`不支持的目标语言或引擎: ${request.targetLang} (${request.engine})`);
  const wire: JsonObject = {
    text: request.text,
    targetLang: mapped,
    engine: request.engine,
  };
  if (request.override !== undefined) wire.override = request.override;
  const raw = await rpc.rpc<JsonValue>("translate", "translate", { request: wire });
  if (!isRecord(raw) || typeof raw.text !== "string") {
    throw new Error("translate/translate 返回了无效结果");
  }
  const result: TranslateResult = {
    engine: asString(raw.engine, request.engine),
    targetLang: asString(raw.targetLang, mapped),
    text: raw.text,
    chunks: asNumber(raw.chunks),
    elapsedMs: asNumber(raw.elapsedMs),
    proxyIgnored: asBool(raw.proxyIgnored),
  };
  if (
    isRecord(raw.route) &&
    typeof raw.route.provider === "string" &&
    typeof raw.route.model === "string"
  ) {
    result.route = { provider: raw.route.provider, model: raw.route.model };
  }
  return result;
}
