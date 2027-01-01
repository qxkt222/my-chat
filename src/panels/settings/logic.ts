// panels/settings/logic.ts — 设置面板的纯函数：响应归一、请求体构造、错误分类（W8-G）。
// 形状真相源：docs/kernel-namespaces.md §prefs/§extTokens/§diagnostics/§providers；docs/ext-api.md §3–§4。

import type { JsonObject, JsonValue } from "@/kernel/types";

export type KnownErrorCode = "MISSING_CREDENTIAL" | "NO_MODEL" | "RATE_LIMIT" | "SCHEMA_TOO_NEW";

export interface ClassifiedError {
  code: string;
  message: string;
  known: KnownErrorCode | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// ── 错误归一 ─────────────────────────────────────────────────────────────────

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

export function classifyError(err: unknown): ClassifiedError {
  const code = errorCode(err);
  const message = errorMessage(err);
  return { code, message, known: knownCodeOf(code) ?? knownCodeOf(message) };
}

// ── prefs（mychat_shell）───────────────────────────────────────────────────

export const THEMES = ["light", "dark", "system"] as const;
export type ThemeValue = (typeof THEMES)[number];
export const ACCENTS = ["blue", "cyan", "purple", "orange", "green"] as const;
export type AccentValue = (typeof ACCENTS)[number];
export const FONT_SIZES = ["small", "medium", "large"] as const;
export type FontSizeValue = (typeof FONT_SIZES)[number];
export const LOCALES = ["zh", "en"] as const;
export type LocaleValue = (typeof LOCALES)[number];

export interface ShellAppearance {
  theme: ThemeValue;
  accent: AccentValue;
  accentHue: number | null;
  fontSize: FontSizeValue;
  locale: LocaleValue;
}

export interface ShellLayoutPrefs {
  space: "work" | "entertain" | null;
  navPanel: string | null;
  sidebarCollapsed: boolean;
  chatConvlistCollapsed: boolean;
  inspectorOpen: boolean;
}

export interface ShellPrefsView {
  layout: ShellLayoutPrefs;
  appearance: ShellAppearance;
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function normalizeShellPrefs(raw: unknown): ShellPrefsView {
  const r = isRecord(raw) ? raw : {};
  const layoutRaw = isRecord(r["layout"]) ? r["layout"] : {};
  const appRaw = isRecord(r["appearance"]) ? r["appearance"] : {};
  return {
    layout: {
      space:
        layoutRaw["space"] === "work" || layoutRaw["space"] === "entertain"
          ? layoutRaw["space"]
          : null,
      navPanel: typeof layoutRaw["navPanel"] === "string" ? layoutRaw["navPanel"] : null,
      sidebarCollapsed: layoutRaw["sidebarCollapsed"] === true,
      chatConvlistCollapsed: layoutRaw["chatConvlistCollapsed"] === true,
      inspectorOpen: layoutRaw["inspectorOpen"] === true,
    },
    appearance: {
      theme: pickEnum(appRaw["theme"], THEMES, "system"),
      accent: pickEnum(appRaw["accent"], ACCENTS, "blue"),
      accentHue: num(appRaw["accentHue"]),
      fontSize: pickEnum(appRaw["fontSize"], FONT_SIZES, "medium"),
      locale: pickEnum(appRaw["locale"], LOCALES, "zh"),
    },
  };
}

export interface AppearanceDraft {
  theme: ThemeValue;
  accent: AccentValue;
  fontSize: FontSizeValue;
  locale: LocaleValue;
  sidebarCollapsed: boolean;
}

export function appearanceDraftOf(prefs: ShellPrefsView): AppearanceDraft {
  return {
    theme: prefs.appearance.theme,
    accent: prefs.appearance.accent,
    fontSize: prefs.appearance.fontSize,
    locale: prefs.appearance.locale,
    sidebarCollapsed: prefs.layout.sidebarCollapsed,
  };
}

/** 草稿 → `prefs/patchShell` 的 patch（只含外观白名单字段 + layout.sidebarCollapsed）。 */
export function buildAppearancePatch(draft: AppearanceDraft): JsonObject {
  return {
    appearance: {
      theme: draft.theme,
      accent: draft.accent,
      fontSize: draft.fontSize,
      locale: draft.locale,
    },
    layout: { sidebarCollapsed: draft.sidebarCollapsed },
  };
}

// ── extTokens ────────────────────────────────────────────────────────────────

export const EXT_SCOPES = ["read", "write", "chat", "admin"] as const;
export type ExtScope = (typeof EXT_SCOPES)[number];

export interface ExtState {
  enabled: boolean;
  listening: boolean;
  port: number | null;
  baseUrl: string | null;
  allowOrigins: string[];
  rateLimitPerMin: number;
  tokenCount: number;
  totalTokens: number;
  uptimeMs: number;
  version: string;
  dshVersion: string;
}

export function normalizeExtState(raw: unknown): ExtState {
  const r = isRecord(raw) ? raw : {};
  const origins = Array.isArray(r["allowOrigins"])
    ? r["allowOrigins"].map((o) => String(o)).filter((o) => o !== "")
    : [];
  return {
    enabled: r["enabled"] === true,
    listening: r["listening"] === true,
    port: num(r["port"]),
    baseUrl: typeof r["baseUrl"] === "string" && r["baseUrl"] !== "" ? r["baseUrl"] : null,
    allowOrigins: origins,
    rateLimitPerMin: num(r["rateLimitPerMin"]) ?? 60,
    tokenCount: num(r["tokenCount"]) ?? 0,
    totalTokens: num(r["totalTokens"]) ?? 0,
    uptimeMs: num(r["uptimeMs"]) ?? 0,
    version: str(r["version"], "0.6.0"),
    dshVersion: str(r["dshVersion"]),
  };
}

export interface TokenRecord {
  id: string;
  label: string;
  scopes: string[];
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  requestCount: number;
  revoked: boolean;
  revokedAt: string | null;
}

export function normalizeTokens(raw: unknown): TokenRecord[] {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["tokens"]) ? r["tokens"] : [];
  const out: TokenRecord[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === "") continue;
    out.push({
      id,
      label: str(item["label"]),
      scopes: Array.isArray(item["scopes"]) ? item["scopes"].map((s) => String(s)) : [],
      prefix: str(item["prefix"]),
      createdAt: str(item["createdAt"]),
      lastUsedAt: typeof item["lastUsedAt"] === "string" ? item["lastUsedAt"] : null,
      requestCount: num(item["requestCount"]) ?? 0,
      revoked:
        item["revoked"] === true ||
        (typeof item["revokedAt"] === "string" && item["revokedAt"] !== ""),
      revokedAt: typeof item["revokedAt"] === "string" ? item["revokedAt"] : null,
    });
  }
  return out;
}

export interface CreatedToken {
  token: string;
  record: TokenRecord | null;
}

export function normalizeCreatedToken(raw: unknown): CreatedToken {
  const r = isRecord(raw) ? raw : {};
  const list = normalizeTokens({ tokens: isRecord(r["record"]) ? [r["record"]] : [] });
  return { token: str(r["token"]), record: list[0] ?? null };
}

/** 允许来源文本（每行一个）→ 数组（去空行、去重、小写化）。 */
export function parseOrigins(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim().toLowerCase();
    if (trimmed !== "" && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

// ── diagnostics ──────────────────────────────────────────────────────────────

export interface KernelStatusInfo {
  status: string;
  package: string;
  version: string;
  dshVersion: string;
  node: string;
  platform: string;
  arch: string;
  pid: number | null;
  uptimeMs: number | null;
  generation: number | null;
  memory: { rss: number; heapUsed: number; heapTotal: number; external: number };
  storage: {
    dataRootAvailable: boolean;
    reportsDir: string;
    logsDir: string;
    reportCount: number;
    logFileCount: number;
  };
  panelErrorCount: number;
}

export function normalizeKernelStatus(raw: unknown): KernelStatusInfo {
  const r = isRecord(raw) ? raw : {};
  const memory = isRecord(r["memory"]) ? r["memory"] : {};
  const storage = isRecord(r["storage"]) ? r["storage"] : {};
  return {
    status: str(r["status"], "unknown"),
    package: str(r["package"]),
    version: str(r["version"]),
    dshVersion: str(r["dshVersion"]),
    node: str(r["node"]),
    platform: str(r["platform"]),
    arch: str(r["arch"]),
    pid: num(r["pid"]),
    uptimeMs: num(r["uptimeMs"]),
    generation: num(r["generation"]),
    memory: {
      rss: num(memory["rss"]) ?? 0,
      heapUsed: num(memory["heapUsed"]) ?? 0,
      heapTotal: num(memory["heapTotal"]) ?? 0,
      external: num(memory["external"]) ?? 0,
    },
    storage: {
      dataRootAvailable: storage["dataRootAvailable"] === true,
      reportsDir: str(storage["reportsDir"], "unavailable"),
      logsDir: str(storage["logsDir"], "unavailable"),
      reportCount: num(storage["reportCount"]) ?? 0,
      logFileCount: num(storage["logFileCount"]) ?? 0,
    },
    panelErrorCount: num(r["panelErrorCount"]) ?? 0,
  };
}

export interface ReportEntry {
  name: string;
  kind: string;
  bytes: number;
  mtimeMs: number;
}

export interface ReportsListing {
  dir: string;
  reports: ReportEntry[];
  total: number;
}

export function normalizeReports(raw: unknown): ReportsListing {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["reports"]) ? r["reports"] : [];
  const reports: ReportEntry[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const name = str(item["name"]);
    if (name === "") continue;
    reports.push({
      name,
      kind: str(item["kind"], "other"),
      bytes: num(item["bytes"]) ?? 0,
      mtimeMs: num(item["mtimeMs"]) ?? 0,
    });
  }
  return { dir: str(r["dir"]), reports, total: num(r["total"]) ?? reports.length };
}

export interface ReportContent {
  name: string;
  kind: string;
  bytes: number;
  mtimeMs: number;
  format: string;
  content: JsonValue | null;
  text: string;
  truncated: boolean;
}

export function normalizeReportContent(raw: unknown): ReportContent {
  const r = isRecord(raw) ? raw : {};
  const content = r["content"];
  return {
    name: str(r["name"]),
    kind: str(r["kind"], "other"),
    bytes: num(r["bytes"]) ?? 0,
    mtimeMs: num(r["mtimeMs"]) ?? 0,
    format: str(r["format"], "text"),
    content:
      typeof content === "string" ||
      typeof content === "number" ||
      typeof content === "boolean" ||
      content === null ||
      Array.isArray(content) ||
      isRecord(content)
        ? (content as JsonValue)
        : null,
    text: str(r["text"]),
    truncated: r["truncated"] === true,
  };
}

export interface LogFileEntry {
  name: string;
  bytes: number;
  mtimeMs: number;
}

export interface LogFilesListing {
  dir: string;
  files: LogFileEntry[];
  total: number;
}

export function normalizeLogFiles(raw: unknown): LogFilesListing {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["files"]) ? r["files"] : [];
  const files: LogFileEntry[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const name = str(item["name"]);
    if (name === "") continue;
    files.push({ name, bytes: num(item["bytes"]) ?? 0, mtimeMs: num(item["mtimeMs"]) ?? 0 });
  }
  return { dir: str(r["dir"]), files, total: num(r["total"]) ?? files.length };
}

export interface TailLogs {
  dir: string;
  name: string | null;
  bytes: number;
  lines: string[];
  truncated: boolean;
  totalFiles: number;
}

export function normalizeTailLogs(raw: unknown): TailLogs {
  const r = isRecord(raw) ? raw : {};
  return {
    dir: str(r["dir"]),
    name: typeof r["name"] === "string" ? r["name"] : null,
    bytes: num(r["bytes"]) ?? 0,
    lines: Array.isArray(r["lines"]) ? r["lines"].map((l) => String(l)) : [],
    truncated: r["truncated"] === true,
    totalFiles: num(r["totalFiles"]) ?? 0,
  };
}

export interface PanelErrorEntry {
  id: string;
  panelId: string;
  message: string;
  code: string;
  source: string;
  receivedAt: string;
  stack: string;
}

export interface PanelErrorsListing {
  errors: PanelErrorEntry[];
  total: number;
  stored: number;
}

export function normalizePanelErrors(raw: unknown): PanelErrorsListing {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["errors"]) ? r["errors"] : [];
  const errors: PanelErrorEntry[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    errors.push({
      id: str(item["id"]),
      panelId: str(item["panelId"]),
      message: str(item["message"]),
      code: str(item["code"]),
      source: str(item["source"]),
      receivedAt: str(item["receivedAt"]),
      stack: str(item["stack"]),
    });
  }
  return {
    errors,
    total: num(r["total"]) ?? errors.length,
    stored: num(r["stored"]) ?? errors.length,
  };
}

export interface SavedReport {
  name: string;
  kind: string;
  format: string;
  bytes: number;
  createdAt: string;
}

export function normalizeSavedReport(raw: unknown): SavedReport {
  const r = isRecord(raw) ? raw : {};
  return {
    name: str(r["name"]),
    kind: str(r["kind"], "diagnostics"),
    format: str(r["format"], "json"),
    bytes: num(r["bytes"]) ?? 0,
    createdAt: str(r["createdAt"]),
  };
}

/** 由内核状态 + 日志尾 + 面板错误组装诊断报告 body（只含状态/计数/日志文本，绝不含凭据）。 */
export function buildDiagnosticBody(
  status: KernelStatusInfo | null,
  logs: TailLogs | null,
  errors: PanelErrorEntry[]
): JsonObject {
  const body: JsonObject = {};
  if (status !== null) {
    body["kernel"] = {
      status: status.status,
      version: status.version,
      dshVersion: status.dshVersion,
      node: status.node,
      platform: status.platform,
      arch: status.arch,
      uptimeMs: status.uptimeMs ?? 0,
      generation: status.generation ?? 0,
      memory: status.memory,
      storage: status.storage,
      panelErrorCount: status.panelErrorCount,
    };
  }
  if (logs !== null) {
    body["log"] = {
      name: logs.name,
      bytes: logs.bytes,
      truncated: logs.truncated,
      lines: logs.lines.slice(-200),
    };
  }
  body["panelErrors"] = errors.slice(0, 50).map((e) => ({
    panelId: e.panelId,
    message: e.message.slice(0, 2000),
    code: e.code,
    receivedAt: e.receivedAt,
  }));
  return body;
}

// ── 内核与安全页只读摘要 ──────────────────────────────────────────────────────

export interface PermissionPresetInfo {
  id: string;
  name: string;
  description: string;
}

/** DSH `permissionPresets/catalog`：数组或 `{presets:[…]}`；字段名宽容（id/name/label/title/description）。 */
export function normalizePermissionPresets(raw: unknown): PermissionPresetInfo[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["presets"])
      ? raw["presets"]
      : [];
  const out: PermissionPresetInfo[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = str(item["id"], str(item["preset"], str(item["name"], str(item["label"]))));
    if (id === "") continue;
    const name = str(item["name"], str(item["label"], str(item["title"], id)));
    const description = str(item["description"], str(item["summary"], ""));
    out.push({ id, name, description });
  }
  return out;
}

export function normalizeScriptsSummary(raw: unknown): { total: number; enabled: number } {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["scripts"]) ? r["scripts"] : [];
  let enabled = 0;
  for (const item of list) {
    if (isRecord(item) && item["enabled"] !== false) enabled += 1;
  }
  return { total: num(r["total"]) ?? list.length, enabled };
}

export function normalizeMcpSummary(
  serversRaw: unknown,
  policiesRaw: unknown
): { servers: number; policies: number } {
  const servers = Array.isArray(serversRaw) ? serversRaw.length : 0;
  const policies = Array.isArray(policiesRaw) ? policiesRaw.length : 0;
  return { servers, policies };
}

// ── 生成页（providers/defaults 的窄复用）────────────────────────────────────

export interface RouteOption {
  routeId: string;
  displayName: string;
  models: string[];
  builtin: boolean;
  enabled: boolean;
}

export function normalizeRouteOptions(raw: unknown): RouteOption[] {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["routes"]) ? r["routes"] : [];
  const out: RouteOption[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const routeId = str(item["routeId"]);
    if (routeId === "") continue;
    const models = Array.isArray(item["models"])
      ? item["models"].map((m) => (isRecord(m) ? str(m["id"]) : String(m))).filter((m) => m !== "")
      : [];
    out.push({
      routeId,
      displayName: str(item["displayName"], routeId),
      models,
      builtin: item["builtin"] === true,
      enabled: item["enabled"] !== false,
    });
  }
  out.sort((a, b) => a.routeId.localeCompare(b.routeId));
  return out;
}

export interface GenDefaults {
  defaultRoute: string | null;
  defaultModel: string | null;
  reasoningEffort?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop: string[];
}

export function normalizeGenDefaults(raw: unknown): GenDefaults {
  const outer = isRecord(raw) ? raw : {};
  const r = isRecord(outer["defaults"]) ? outer["defaults"] : {};
  const out: GenDefaults = {
    defaultRoute:
      typeof r["defaultRoute"] === "string" && r["defaultRoute"] !== "" ? r["defaultRoute"] : null,
    defaultModel:
      typeof r["defaultModel"] === "string" && r["defaultModel"] !== "" ? r["defaultModel"] : null,
    stop: Array.isArray(r["stop"]) ? r["stop"].map((s) => String(s)).filter((s) => s !== "") : [],
  };
  if (typeof r["reasoningEffort"] === "string" && r["reasoningEffort"] !== "")
    out.reasoningEffort = r["reasoningEffort"];
  const maxTokens = num(r["maxTokens"]);
  if (maxTokens !== null) out.maxTokens = maxTokens;
  const temperature = num(r["temperature"]);
  if (temperature !== null) out.temperature = temperature;
  const topP = num(r["topP"]);
  if (topP !== null) out.topP = topP;
  return out;
}

export interface GenDraft {
  defaultRoute: string;
  defaultModel: string;
  reasoningEffort: string;
  maxTokens: string;
  temperature: string;
  topP: string;
  stop: string;
}

export function genDraftOf(defaults: GenDefaults): GenDraft {
  return {
    defaultRoute: defaults.defaultRoute ?? "",
    defaultModel: defaults.defaultModel ?? "",
    reasoningEffort: defaults.reasoningEffort ?? "",
    maxTokens: defaults.maxTokens === undefined ? "" : String(defaults.maxTokens),
    temperature: defaults.temperature === undefined ? "" : String(defaults.temperature),
    topP: defaults.topP === undefined ? "" : String(defaults.topP),
    stop: defaults.stop.join(", "),
  };
}

export function buildGenDefaultsRequest(draft: GenDraft): JsonObject {
  const routeId = draft.defaultRoute.trim();
  const model = draft.defaultModel.trim();
  const request: JsonObject = {
    defaultRoute: routeId === "" ? null : routeId,
    defaultModel: model === "" ? null : model,
  };
  if (draft.reasoningEffort !== "") request["reasoningEffort"] = draft.reasoningEffort;
  const maxTokens = Number(draft.maxTokens.trim());
  if (draft.maxTokens.trim() !== "" && Number.isSafeInteger(maxTokens) && maxTokens > 0) {
    request["maxTokens"] = maxTokens;
  }
  const temperature = Number(draft.temperature.trim());
  if (draft.temperature.trim() !== "" && Number.isFinite(temperature))
    request["temperature"] = temperature;
  const topP = Number(draft.topP.trim());
  if (draft.topP.trim() !== "" && Number.isFinite(topP)) request["topP"] = topP;
  const stop = draft.stop
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (stop.length > 0) request["stop"] = stop;
  return request;
}

// ── 快捷键说明（面板内把 binding 映射到 i18n key）─────────────────────────────

export function shortcutActionKey(action: string, panelId?: string, slot?: number): string {
  switch (action) {
    case "panel.navigate":
      return "panel.settings.shortcuts.action.panel";
    case "palette.open":
      return "panel.settings.shortcuts.action.palette";
    case "search.open":
      return "panel.settings.shortcuts.action.search";
    case "space.work":
      return "panel.settings.shortcuts.action.spaceWork";
    case "space.entertain":
      return "panel.settings.shortcuts.action.spaceEntertain";
    case "sidebar.toggle":
      return "panel.settings.shortcuts.action.sidebar";
    case "inspector.toggle":
      return "panel.settings.shortcuts.action.inspector";
    case "theme.toggle":
      return "panel.settings.shortcuts.action.theme";
    case "panel.new":
      return "panel.settings.shortcuts.action.newPanel";
    case "pinned.navigate":
      return "panel.settings.shortcuts.action.pinned";
    case "overlay.close":
      return "panel.settings.shortcuts.action.closeOverlay";
    default:
      return panelId !== undefined || slot !== undefined
        ? "panel.settings.shortcuts.action.panel"
        : "panel.settings.shortcuts.action.palette";
  }
}
