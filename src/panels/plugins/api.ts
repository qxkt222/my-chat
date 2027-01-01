// panels/plugins/api.ts — 插件中心数据访问层（W8-H）：`plugins` / `market` / `scripts` 三个内核 ns 的 RPC 封装 +
// 宽容归一（wire 返回可能是任意 JSON）+ 错误文本。
// wire 实参名严格对照 docs/kernel-namespaces.md 各 ns 方法表（= 内核方法形参名）：
//   plugins: listInstalled [] / getPlugin [id] / inspectZip [input] / installFromZip [input] / updateFromZip [input] /
//            uninstall [id, options] / setEnabled [id, enabled] / setHostEnabled [id, enabled] / repairOverlay [] /
//            listAudit [options] / kvGet|kvList|kvClear [id] / kvSet [id, key, value] / kvDelete [id, key]
//   market:  listSources [] / addSource [input] / removeSource [id] / setSourceEnabled [id, enabled] / fetchIndex [input] /
//            browse [input] / getPlugin [input] / checkUpdates [] / install [input] / update [input] / uninstall [input] /
//            listInstalled [] / setEnabled [id, enabled]
//   scripts: list [] / get [id] / save [input] / delete [id] / setEnabled [id, enabled] / setPermissions [id, permissions] /
//            run [id, hook, input, options] / invoke [name, args, sessionId] / cancelRun [runId] / logs [id, options] /
//            clearLogs [id] / storageList [id] / storageGet [id, key] / listHooks [] / templates []

import type { JsonObject, KernelClient } from "@/kernel/types";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** 把内核/RPC 错误归一为可展示文本（保留错误码）。 */
export function describeError(err: unknown): string {
  if (isRecord(err)) {
    const code = str(err["code"]);
    const message = str(err["message"]);
    if (code !== "" && message !== "") return `${code}: ${message}`;
    if (message !== "") return message;
    if (code !== "") return code;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 错误码（无则返回 "error"）。 */
export function errorCodeOf(err: unknown): string {
  if (isRecord(err) && typeof err["code"] === "string" && err["code"] !== "") return err["code"];
  return "error";
}

export function isPermissionDenied(err: unknown): boolean {
  const code = errorCodeOf(err);
  return code === "permission/denied" || code === "kernel/not-ready" || code === "kernel/starting";
}

// ══════════════════════════════════════════════════════════════════════
// plugins ns
// ══════════════════════════════════════════════════════════════════════

export type InstalledFormat = "v3" | "v2";

export interface InstalledHostInfo {
  present: boolean;
  enabled: boolean;
  permissions: string[];
  packageName: string;
  hostVersion: string;
  entry: string;
  rows: string[];
}

export interface InstalledPlugin {
  id: string;
  format: InstalledFormat;
  name: string;
  version: string;
  description: string;
  author: string;
  enabled: boolean;
  permissions: string[];
  uiEntry: string | null;
  host: InstalledHostInfo | null;
  originType: string;
  sha256: string;
  installedAt: string;
  updatedAt: string;
  previousVersion: string | null;
}

function normalizeHostInfo(raw: unknown): InstalledHostInfo | null {
  if (!isRecord(raw)) return null;
  if (raw["present"] !== true && raw["enabled"] !== true) return null;
  return {
    present: raw["present"] === true,
    enabled: raw["enabled"] === true,
    permissions: strArray(raw["permissions"]),
    packageName: str(raw["packageName"]),
    hostVersion: str(raw["hostVersion"]),
    entry: str(raw["entry"]),
    rows: strArray(raw["rows"]),
  };
}

export function normalizeInstalledPlugin(raw: unknown): InstalledPlugin | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  const manifest = isRecord(raw["manifest"]) ? raw["manifest"] : {};
  const format: InstalledFormat =
    raw["format"] === "v2" || raw["source"] === "user-v2" || raw["source"] === "old-v2"
      ? "v2"
      : "v3";
  const host = normalizeHostInfo(raw["host"]);
  const uiEntry = format === "v3" ? strOrNull(raw["entry"]) : null;
  const origin = isRecord(raw["origin"]) ? raw["origin"] : {};
  const permissions =
    format === "v3"
      ? strArray(raw["permissions"])
      : strArray(raw["permissions"] ?? manifest["permissions"]);
  return {
    id,
    format,
    name: str(raw["name"]) || str(manifest["name"]) || id,
    version: str(raw["version"]) || str(manifest["version"]),
    description: str(raw["description"]) || str(manifest["description"]),
    author: str(raw["author"]) || str(manifest["author"]),
    enabled: raw["enabled"] !== false,
    permissions,
    uiEntry,
    host,
    originType: str(origin["type"]),
    sha256: str(raw["sha256"]),
    installedAt: str(raw["installedAt"]),
    updatedAt: str(raw["updatedAt"]),
    previousVersion: strOrNull(raw["previousVersion"]),
  };
}

export function normalizeInstalledList(raw: unknown): InstalledPlugin[] {
  if (!Array.isArray(raw)) return [];
  const out: InstalledPlugin[] = [];
  for (const item of raw) {
    const p = normalizeInstalledPlugin(item);
    if (p !== null) out.push(p);
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export interface InspectResult {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  engines: { mychat: string; dsh?: string };
  engineSatisfied: boolean;
  engineMessage: string | null;
  permissions: string[];
  risks: Array<{ tier: "low" | "medium" | "high"; token: string }>;
  hasUi: boolean;
  uiEntry: string | null;
  host: {
    present: boolean;
    permissions: string[];
    rows: string[];
    packageName: string;
    hostVersion: string;
  } | null;
  sha256: string;
  sizeBytes: number;
  extractedBytes: number;
  fileCount: number;
}

function normalizeRiskTier(v: unknown): "low" | "medium" | "high" {
  return v === "low" || v === "high" ? v : "medium";
}

export function normalizeInspect(raw: unknown): InspectResult {
  const r = isRecord(raw) ? raw : {};
  const engines = isRecord(r["engines"]) ? r["engines"] : {};
  const risks = Array.isArray(r["risks"])
    ? r["risks"].filter(isRecord).map((item) => ({
        tier: normalizeRiskTier(item["tier"]),
        token: str(item["token"]),
      }))
    : [];
  const ui = isRecord(r["ui"]) ? r["ui"] : null;
  const hostRaw = isRecord(r["host"]) ? r["host"] : null;
  const host =
    hostRaw !== null && (hostRaw["present"] === true || hostRaw["packageName"] !== undefined)
      ? {
          present: hostRaw["present"] === true,
          permissions: strArray(hostRaw["permissions"]),
          rows: strArray(hostRaw["rows"]),
          packageName: str(hostRaw["packageName"]),
          hostVersion: str(hostRaw["hostVersion"]),
        }
      : null;
  return {
    id: str(r["id"]),
    name: str(r["name"]),
    version: str(r["version"]),
    description: str(r["description"]),
    author: str(r["author"]),
    engines: {
      mychat: str(engines["mychat"]),
      ...(typeof engines["dsh"] === "string" ? { dsh: engines["dsh"] } : {}),
    },
    engineSatisfied: r["engineSatisfied"] !== false,
    engineMessage: strOrNull(r["engineMessage"]),
    permissions: strArray(r["permissions"]),
    risks,
    hasUi: ui !== null,
    uiEntry: ui !== null ? strOrNull(ui["entry"]) : null,
    host,
    sha256: str(r["sha256"]),
    sizeBytes: num(r["sizeBytes"]),
    extractedBytes: num(r["extractedBytes"]),
    fileCount: num(r["fileCount"]),
  };
}

export interface ZipInstallInput {
  zipBase64?: string;
  zipPath?: string;
  expectedSha256?: string;
  confirmHost?: boolean;
  origin?: { type: "local" | "market" | "url" | "file"; ref?: string; url?: string };
  actor?: "user" | "system";
}

export async function listInstalledPlugins(kernel: KernelClient): Promise<InstalledPlugin[]> {
  return normalizeInstalledList(await kernel.rpc<unknown>("plugins", "listInstalled", {}));
}

export async function inspectPluginZip(
  kernel: KernelClient,
  input: { zipBase64?: string; zipPath?: string; expectedSha256?: string }
): Promise<InspectResult> {
  return normalizeInspect(await kernel.rpc<unknown>("plugins", "inspectZip", { input }));
}

export async function installPluginFromZip(
  kernel: KernelClient,
  input: ZipInstallInput
): Promise<Record<string, unknown>> {
  const res = await kernel.rpc<unknown>("plugins", "installFromZip", {
    input: input as unknown as JsonObject,
  });
  return isRecord(res) ? res : {};
}

export async function updatePluginFromZip(
  kernel: KernelClient,
  input: ZipInstallInput
): Promise<Record<string, unknown>> {
  const res = await kernel.rpc<unknown>("plugins", "updateFromZip", {
    input: input as unknown as JsonObject,
  });
  return isRecord(res) ? res : {};
}

export async function uninstallPlugin(
  kernel: KernelClient,
  id: string,
  options: { purgeData?: boolean; actor?: "user" | "system" } | null
): Promise<Record<string, unknown>> {
  const res = await kernel.rpc<unknown>("plugins", "uninstall", {
    id,
    options: options as unknown as JsonObject | null,
  });
  return isRecord(res) ? res : {};
}

export async function setPluginEnabled(
  kernel: KernelClient,
  id: string,
  enabled: boolean
): Promise<Record<string, unknown>> {
  const res = await kernel.rpc<unknown>("plugins", "setEnabled", { id, enabled });
  return isRecord(res) ? res : {};
}

export async function setPluginHostEnabled(
  kernel: KernelClient,
  id: string,
  enabled: boolean
): Promise<Record<string, unknown>> {
  const res = await kernel.rpc<unknown>("plugins", "setHostEnabled", { id, enabled });
  return isRecord(res) ? res : {};
}

export interface KernelAuditRecord {
  id: string;
  ts: string;
  pluginId: string;
  action: string;
  detail: unknown;
  actor: string;
}

export function normalizeAuditList(raw: unknown): KernelAuditRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: KernelAuditRecord[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    out.push({
      id: str(item["id"]),
      ts: str(item["ts"]),
      pluginId: str(item["pluginId"]),
      action: str(item["action"]),
      detail: item["detail"] ?? null,
      actor: str(item["actor"]) || "user",
    });
  }
  return out;
}

export async function listPluginAudit(
  kernel: KernelClient,
  options: { limit?: number; pluginId?: string }
): Promise<KernelAuditRecord[]> {
  return normalizeAuditList(await kernel.rpc<unknown>("plugins", "listAudit", { options }));
}

// ══════════════════════════════════════════════════════════════════════
// market ns
// ══════════════════════════════════════════════════════════════════════

export interface MarketSource {
  id: string;
  kind: "url" | "local";
  url: string;
  path: string;
  title: string;
  enabled: boolean;
  addedAt: string;
  lastFetchedAt: string | null;
  lastError: string | null;
}

export function normalizeMarketSource(raw: unknown): MarketSource | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  return {
    id,
    kind: raw["kind"] === "local" ? "local" : "url",
    url: str(raw["url"]),
    path: str(raw["path"]),
    title: str(raw["title"]) || str(raw["url"]) || str(raw["path"]) || id,
    enabled: raw["enabled"] !== false,
    addedAt: str(raw["addedAt"]),
    lastFetchedAt: strOrNull(raw["lastFetchedAt"]),
    lastError: strOrNull(raw["lastError"]),
  };
}

export function normalizeMarketSources(raw: unknown): MarketSource[] {
  if (!Array.isArray(raw)) return [];
  const out: MarketSource[] = [];
  for (const item of raw) {
    const s = normalizeMarketSource(item);
    if (s !== null) out.push(s);
  }
  return out;
}

export interface MarketVersionView {
  version: string;
  channel: string;
  host: boolean;
  permissions: string[];
  sizeBytes: number | null;
  sha256: string;
  sourceType: string;
  engineCompatible: boolean;
  installable: boolean;
  unsupportedReason: string | null;
}

export interface MarketItem {
  id: string;
  name: string;
  description: string;
  author: string;
  category: string;
  tags: string[];
  badges: string[];
  icon: string;
  homepage: string;
  sourceId: string;
  sourceTitle: string;
  latestVersion: string;
  latestInstallableVersion: string | null;
  host: boolean;
  permissions: string[];
  installedVersion: string | null;
  installedEnabled: boolean | null;
  updateAvailable: boolean;
  versions: MarketVersionView[];
}

function normalizeMarketVersion(raw: unknown): MarketVersionView | null {
  if (!isRecord(raw)) return null;
  const version = str(raw["version"]);
  if (version === "") return null;
  return {
    version,
    channel: str(raw["channel"]) || "stable",
    host: raw["host"] === true,
    permissions: strArray(raw["permissions"]),
    sizeBytes: typeof raw["sizeBytes"] === "number" ? raw["sizeBytes"] : null,
    sha256: str(raw["sha256"]),
    sourceType: str(raw["sourceType"]),
    engineCompatible: raw["engineCompatible"] !== false,
    installable: raw["installable"] !== false,
    unsupportedReason: strOrNull(raw["unsupportedReason"]),
  };
}

export function normalizeMarketItem(raw: unknown): MarketItem | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  const installed = isRecord(raw["installed"]) ? raw["installed"] : null;
  const versions: MarketVersionView[] = [];
  if (Array.isArray(raw["versions"])) {
    for (const v of raw["versions"]) {
      const nv = normalizeMarketVersion(v);
      if (nv !== null) versions.push(nv);
    }
  }
  return {
    id,
    name: str(raw["name"]) || id,
    description: str(raw["description"]),
    author: str(raw["author"]),
    category: str(raw["category"]),
    tags: strArray(raw["tags"]),
    badges: strArray(raw["badges"]),
    icon: str(raw["icon"]),
    homepage: str(raw["homepage"]),
    sourceId: str(raw["sourceId"]),
    sourceTitle: str(raw["sourceTitle"]),
    latestVersion: str(raw["latestVersion"]),
    latestInstallableVersion: strOrNull(raw["latestInstallableVersion"]),
    host: raw["host"] === true,
    permissions: strArray(raw["permissions"]),
    installedVersion: installed !== null ? strOrNull(installed["version"]) : null,
    installedEnabled: installed !== null ? installed["enabled"] === true : null,
    updateAvailable: raw["updateAvailable"] === true,
    versions,
  };
}

export interface MarketBrowseIssue {
  sourceId: string;
  message: string;
}

export interface MarketBrowseResult {
  items: MarketItem[];
  errors: MarketBrowseIssue[];
  warnings: string[];
}

export function normalizeBrowseResult(raw: unknown): MarketBrowseResult {
  const r = isRecord(raw) ? raw : {};
  const items: MarketItem[] = [];
  if (Array.isArray(r["items"])) {
    for (const it of r["items"]) {
      const n = normalizeMarketItem(it);
      if (n !== null) items.push(n);
    }
  }
  const errors: MarketBrowseIssue[] = Array.isArray(r["errors"])
    ? r["errors"]
        .filter(isRecord)
        .map((e) => ({ sourceId: str(e["sourceId"]), message: str(e["message"]) }))
    : [];
  return { items, errors, warnings: strArray(r["warnings"]) };
}

export interface MarketUpdateInfo {
  id: string;
  name: string;
  installedVersion: string;
  latestVersion: string;
  sourceId: string;
  sourceTitle: string;
  host: boolean;
  permissions: string[];
}

export interface MarketCheckUpdatesResult {
  updates: MarketUpdateInfo[];
  errors: MarketBrowseIssue[];
  warnings: string[];
  checkedSources: number;
}

export function normalizeCheckUpdates(raw: unknown): MarketCheckUpdatesResult {
  const r = isRecord(raw) ? raw : {};
  const updates: MarketUpdateInfo[] = Array.isArray(r["updates"])
    ? r["updates"].filter(isRecord).map((u) => ({
        id: str(u["id"]),
        name: str(u["name"]) || str(u["id"]),
        installedVersion: str(u["installedVersion"]),
        latestVersion: str(u["latestVersion"]),
        sourceId: str(u["sourceId"]),
        sourceTitle: str(u["sourceTitle"]),
        host: u["host"] === true,
        permissions: strArray(u["permissions"]),
      }))
    : [];
  const errors: MarketBrowseIssue[] = Array.isArray(r["errors"])
    ? r["errors"]
        .filter(isRecord)
        .map((e) => ({ sourceId: str(e["sourceId"]), message: str(e["message"]) }))
    : [];
  return {
    updates,
    errors,
    warnings: strArray(r["warnings"]),
    checkedSources: num(r["checkedSources"]),
  };
}

export async function listMarketSources(kernel: KernelClient): Promise<MarketSource[]> {
  return normalizeMarketSources(await kernel.rpc<unknown>("market", "listSources", {}));
}

export async function addMarketSource(
  kernel: KernelClient,
  input: { url?: string; path?: string; title?: string }
): Promise<MarketSource | null> {
  return normalizeMarketSource(await kernel.rpc<unknown>("market", "addSource", { input }));
}

export async function removeMarketSource(kernel: KernelClient, id: string): Promise<void> {
  await kernel.rpc<unknown>("market", "removeSource", { id });
}

export async function setMarketSourceEnabled(
  kernel: KernelClient,
  id: string,
  enabled: boolean
): Promise<MarketSource | null> {
  return normalizeMarketSource(
    await kernel.rpc<unknown>("market", "setSourceEnabled", { id, enabled })
  );
}

export async function browseMarket(
  kernel: KernelClient,
  input: { sourceId?: string; q?: string; category?: string; tag?: string; refresh?: boolean }
): Promise<MarketBrowseResult> {
  return normalizeBrowseResult(await kernel.rpc<unknown>("market", "browse", { input }));
}

export async function checkMarketUpdates(kernel: KernelClient): Promise<MarketCheckUpdatesResult> {
  return normalizeCheckUpdates(await kernel.rpc<unknown>("market", "checkUpdates", {}));
}

export interface MarketInstallInput {
  id: string;
  version?: string;
  sourceId?: string;
  confirmHost?: boolean;
  refresh?: boolean;
}

export async function installFromMarket(
  kernel: KernelClient,
  input: MarketInstallInput
): Promise<Record<string, unknown>> {
  const res = await kernel.rpc<unknown>("market", "install", {
    input: input as unknown as JsonObject,
  });
  return isRecord(res) ? res : {};
}

export async function updateFromMarket(
  kernel: KernelClient,
  input: MarketInstallInput
): Promise<Record<string, unknown>> {
  const res = await kernel.rpc<unknown>("market", "update", {
    input: input as unknown as JsonObject,
  });
  return isRecord(res) ? res : {};
}

export async function uninstallFromMarket(
  kernel: KernelClient,
  input: { id: string; purgeData?: boolean }
): Promise<Record<string, unknown>> {
  const res = await kernel.rpc<unknown>("market", "uninstall", {
    input: input as unknown as JsonObject,
  });
  return isRecord(res) ? res : {};
}

// ══════════════════════════════════════════════════════════════════════
// scripts ns
// ══════════════════════════════════════════════════════════════════════

export interface ScriptView {
  id: string;
  name: string;
  version: string;
  description: string;
  hooks: string[];
  declaredPermissions: string[];
  permissions: string[];
  entry: string;
  timeoutMs: number;
  enabled: boolean;
  command: string | null;
  events: string[];
  sourceBytes: number;
  updatedAt: string;
}

export interface ScriptListView {
  scripts: ScriptView[];
  total: number;
  hooks: string[];
  permissions: string[];
}

export const SCRIPT_HOOKS_FALLBACK = [
  "chat.beforeSend",
  "chat.afterResponse",
  "command",
  "event",
  "workflow.step",
] as const;

export const SCRIPT_PERMISSIONS_FALLBACK = [
  "llm",
  "notes.read",
  "notes.write",
  "todo.write",
  "storage",
  "ui",
] as const;

export function normalizeScriptView(raw: unknown): ScriptView | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  const declared = strArray(raw["declaredPermissions"]);
  const granted = strArray(raw["permissions"]);
  return {
    id,
    name: str(raw["name"]) || id,
    version: str(raw["version"]),
    description: str(raw["description"]),
    hooks: strArray(raw["hooks"]),
    declaredPermissions: declared.length > 0 ? declared : granted,
    permissions: granted,
    entry: str(raw["entry"]) || "index.js",
    timeoutMs: num(raw["timeoutMs"], 2000),
    enabled: raw["enabled"] !== false,
    command: strOrNull(raw["command"]),
    events: strArray(raw["events"]),
    sourceBytes: num(raw["sourceBytes"]),
    updatedAt: str(raw["updatedAt"]),
  };
}

export function normalizeScriptList(raw: unknown): ScriptListView {
  const r = isRecord(raw) ? raw : {};
  const scripts: ScriptView[] = [];
  if (Array.isArray(r["scripts"])) {
    for (const item of r["scripts"]) {
      const s = normalizeScriptView(item);
      if (s !== null) scripts.push(s);
    }
  }
  const hooks = strArray(r["hooks"]);
  const permissions = strArray(r["permissions"]);
  return {
    scripts,
    total: scripts.length,
    hooks: hooks.length > 0 ? hooks : [...SCRIPT_HOOKS_FALLBACK],
    permissions: permissions.length > 0 ? permissions : [...SCRIPT_PERMISSIONS_FALLBACK],
  };
}

export interface ScriptTemplate {
  id: string;
  name: string;
  description: string;
  hooks: string[];
  permissions: string[];
  timeoutMs: number;
  source: string;
  command: string | null;
}

export function normalizeScriptTemplates(raw: unknown): ScriptTemplate[] {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["templates"]) ? r["templates"] : [];
  const out: ScriptTemplate[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === "") continue;
    out.push({
      id,
      name: str(item["name"]) || id,
      description: str(item["description"]),
      hooks: strArray(item["hooks"]),
      permissions: strArray(item["permissions"]),
      timeoutMs: num(item["timeoutMs"], 2000),
      source: str(item["source"]),
      command: strOrNull(item["command"]),
    });
  }
  return out;
}

export interface ScriptRunLogLine {
  level: string;
  message: string;
  ts: string;
}

export interface ScriptRunResult {
  ok: boolean;
  scriptId: string;
  hook: string;
  runId: string;
  output: string;
  logs: ScriptRunLogLine[];
  notifications: string[];
  inputText: string;
  denied: string[];
  error: { code: string; message: string } | null;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
}

export function normalizeScriptRunResult(raw: unknown): ScriptRunResult {
  const r = isRecord(raw) ? raw : {};
  const logs: ScriptRunLogLine[] = Array.isArray(r["logs"])
    ? r["logs"].filter(isRecord).map((l) => ({
        level: str(l["level"]) || "info",
        message: str(l["message"]),
        ts: str(l["ts"]),
      }))
    : [];
  const errRaw = isRecord(r["error"]) ? r["error"] : null;
  const outputRaw = r["output"];
  const output =
    typeof outputRaw === "string"
      ? outputRaw
      : r["value"] !== undefined
        ? typeof r["value"] === "string"
          ? r["value"]
          : JSON.stringify(r["value"])
        : "";
  return {
    ok: r["ok"] === true,
    scriptId: str(r["scriptId"]),
    hook: str(r["hook"]),
    runId: str(r["runId"]),
    output,
    logs,
    notifications: strArray(r["notifications"]),
    inputText: str(r["inputText"]),
    denied: strArray(r["denied"]),
    error: errRaw === null ? null : { code: str(errRaw["code"]), message: str(errRaw["message"]) },
    durationMs: num(r["durationMs"]),
    timedOut: r["timedOut"] === true,
    cancelled: r["cancelled"] === true,
  };
}

export interface ScriptLogEntry {
  scriptId: string;
  seq: number;
  ts: string;
  level: string;
  message: string;
}

export function normalizeScriptLogs(raw: unknown): ScriptLogEntry[] {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["logs"]) ? r["logs"] : [];
  return list.filter(isRecord).map((l) => ({
    scriptId: str(l["scriptId"]),
    seq: num(l["seq"]),
    ts: str(l["ts"]),
    level: str(l["level"]) || "info",
    message: str(l["message"]),
  }));
}

export interface ScriptSaveInput {
  manifest: {
    schemaVersion: 1;
    id?: string;
    name: string;
    version: string;
    description?: string;
    hooks: string[];
    permissions: string[];
    entry?: string;
    timeoutMs?: number;
    command?: string;
    events?: string[];
    enabled?: boolean;
  };
  source?: string;
}

export async function listScripts(kernel: KernelClient): Promise<ScriptListView> {
  return normalizeScriptList(await kernel.rpc<unknown>("scripts", "list", {}));
}

export async function getScript(
  kernel: KernelClient,
  id: string
): Promise<{ script: (ScriptView & { source: string }) | null }> {
  const raw = await kernel.rpc<unknown>("scripts", "get", { id });
  const r = isRecord(raw) ? raw : {};
  const view = normalizeScriptView(r["script"]);
  const source = isRecord(r["script"]) ? str(r["script"]["source"]) : "";
  return { script: view === null ? null : { ...view, source } };
}

export async function saveScript(
  kernel: KernelClient,
  input: ScriptSaveInput
): Promise<{ script: ScriptView | null; created: boolean }> {
  const raw = await kernel.rpc<unknown>("scripts", "save", {
    input: input as unknown as JsonObject,
  });
  const r = isRecord(raw) ? raw : {};
  return { script: normalizeScriptView(r["script"]), created: r["created"] === true };
}

export async function deleteScript(kernel: KernelClient, id: string): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("scripts", "delete", { id });
  return isRecord(raw) && raw["deleted"] === true;
}

export async function setScriptEnabled(
  kernel: KernelClient,
  id: string,
  enabled: boolean
): Promise<ScriptView | null> {
  const raw = await kernel.rpc<unknown>("scripts", "setEnabled", { id, enabled });
  const r = isRecord(raw) ? raw : {};
  return normalizeScriptView(r["script"]);
}

export async function setScriptPermissions(
  kernel: KernelClient,
  id: string,
  permissions: string[]
): Promise<ScriptView | null> {
  const raw = await kernel.rpc<unknown>("scripts", "setPermissions", { id, permissions });
  const r = isRecord(raw) ? raw : {};
  return normalizeScriptView(r["script"]);
}

export async function runScript(
  kernel: KernelClient,
  id: string,
  hook: string,
  input: JsonObject,
  options: JsonObject | null
): Promise<ScriptRunResult> {
  return normalizeScriptRunResult(
    await kernel.rpc<unknown>("scripts", "run", { id, hook, input, options })
  );
}

export async function invokeScript(
  kernel: KernelClient,
  name: string,
  args: string,
  sessionId: string | null
): Promise<Record<string, unknown>> {
  const res = await kernel.rpc<unknown>("scripts", "invoke", { name, args, sessionId });
  return isRecord(res) ? res : {};
}

export async function cancelScriptRun(kernel: KernelClient, runId: string): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("scripts", "cancelRun", { runId });
  return isRecord(raw) && raw["cancelled"] === true;
}

export async function listScriptLogs(
  kernel: KernelClient,
  id: string,
  options: { limit?: number } | null
): Promise<ScriptLogEntry[]> {
  return normalizeScriptLogs(await kernel.rpc<unknown>("scripts", "logs", { id, options }));
}

export async function clearScriptLogs(kernel: KernelClient, id: string): Promise<number> {
  const raw = await kernel.rpc<unknown>("scripts", "clearLogs", { id });
  return isRecord(raw) ? num(raw["cleared"]) : 0;
}

export async function listScriptTemplates(kernel: KernelClient): Promise<ScriptTemplate[]> {
  return normalizeScriptTemplates(await kernel.rpc<unknown>("scripts", "templates", {}));
}
