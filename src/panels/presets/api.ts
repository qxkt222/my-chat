// panels/presets/api.ts — `presets` ns 的数据访问层（W7-E）。
// 只做 RPC 调用 + 宽容归一（wire 返回可能是任意 JSON）；错误都归一成 {code,message} 文本。
// 端点名与 wire 参数名对照 docs/kernel-namespaces.md §presets（W5-C）。

import type { KernelClient } from "@/kernel/types";

export interface PresetFileSummary {
  id: string | null;
  name: string | null;
  description: string | null;
  enabled: boolean;
  group: string | null;
  order: number | null;
}

export interface PresetFileEntry {
  name: string;
  kind: "roster-index" | "preset" | "other";
  bytes: number;
  mtimeMs: number;
  summary: PresetFileSummary | null;
  parseError: boolean;
}

export interface PresetFileList {
  dir: string;
  files: PresetFileEntry[];
  total: number;
}

export type SettingKind = "plain" | "secret" | "moved" | "missing";

export interface SettingView {
  key: string;
  kind: SettingKind;
  value: string | null;
  present: boolean;
  locked: boolean;
  to: string | null;
}

export interface UsageTotals {
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

export interface UsageSessionRow {
  sessionId: string;
  agentPreset: string | null;
  createdAt: number | null;
  totals: UsageTotals;
  totalTokens: number;
  cacheHitRate: number | null;
  pressureTokens: number | null;
  contextWindow: number | null;
}

export interface UsageReport {
  generatedAt: string;
  sessions: number;
  totals: UsageTotals;
  cacheHitRate: number | null;
  sessionList: UsageSessionRow[];
}

export interface PresetFileRead {
  name: string;
  content: string;
  bytes: number;
}

export interface PresetFileWrite {
  name: string;
  bytes: number;
  created: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegInt(value: unknown): number {
  const n = num(value, 0);
  return n > 0 ? Math.trunc(n) : 0;
}

export function normalizeFileList(raw: unknown): PresetFileList {
  if (!isRecord(raw)) return { dir: "", files: [], total: 0 };
  const files: PresetFileEntry[] = [];
  const list = Array.isArray(raw["files"]) ? raw["files"] : [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const name = str(item["name"]);
    if (name === null || name === "") continue;
    const rawKind = str(item["kind"]);
    const kind: PresetFileEntry["kind"] =
      rawKind === "roster-index" || rawKind === "other" ? rawKind : "preset";
    let summary: PresetFileSummary | null = null;
    const s = item["summary"];
    if (isRecord(s)) {
      summary = {
        id: str(s["id"]),
        name: str(s["name"]),
        description: str(s["description"]),
        enabled: s["enabled"] === true,
        group: str(s["group"]),
        order: numOrNull(s["order"]),
      };
    }
    files.push({
      name,
      kind,
      bytes: nonNegInt(item["bytes"]),
      mtimeMs: num(item["mtimeMs"], 0),
      summary,
      parseError: item["parseError"] === true,
    });
  }
  return { dir: str(raw["dir"]) ?? "", files, total: files.length };
}

export function normalizeSettingView(raw: unknown, key: string): SettingView {
  if (!isRecord(raw)) {
    return { key, kind: "missing", value: null, present: false, locked: false, to: null };
  }
  const rawKind = str(raw["kind"]);
  const kind: SettingKind =
    rawKind === "plain" || rawKind === "secret" || rawKind === "moved" || rawKind === "missing"
      ? rawKind
      : "missing";
  return {
    key: str(raw["key"]) ?? key,
    kind,
    value: kind === "plain" ? (str(raw["value"]) ?? "") : null,
    present: raw["present"] === true,
    locked: raw["locked"] === true,
    to: str(raw["to"]),
  };
}

function normalizeTotals(raw: unknown): UsageTotals {
  const r = isRecord(raw) ? raw : {};
  const uncachedInputTokens = nonNegInt(r["uncachedInputTokens"]);
  const outputTokens = nonNegInt(r["outputTokens"]);
  const cacheReadTokens = nonNegInt(r["cacheReadTokens"]);
  const cacheWriteTokens = nonNegInt(r["cacheWriteTokens"]);
  const sum = uncachedInputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const total = nonNegInt(r["totalTokens"]);
  return {
    uncachedInputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: total > 0 ? total : sum,
  };
}

export function normalizeUsageReport(raw: unknown): UsageReport {
  if (!isRecord(raw)) {
    return {
      generatedAt: "",
      sessions: 0,
      totals: normalizeTotals(null),
      cacheHitRate: null,
      sessionList: [],
    };
  }
  const rows: UsageSessionRow[] = [];
  const list = Array.isArray(raw["sessionList"]) ? raw["sessionList"] : [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const sessionId = str(item["sessionId"]);
    if (sessionId === null || sessionId === "") continue;
    const totals = normalizeTotals(item["totals"]);
    rows.push({
      sessionId,
      agentPreset: str(item["agentPreset"]),
      createdAt: numOrNull(item["createdAt"]),
      totals,
      totalTokens: numOrNull(item["totalTokens"]) ?? totals.totalTokens,
      cacheHitRate: numOrNull(item["cacheHitRate"]),
      pressureTokens: numOrNull(item["pressureTokens"]),
      contextWindow: numOrNull(item["contextWindow"]),
    });
  }
  const rate = numOrNull(raw["cacheHitRate"]);
  return {
    generatedAt: str(raw["generatedAt"]) ?? "",
    sessions: nonNegInt(raw["sessions"]),
    totals: normalizeTotals(raw["totals"]),
    cacheHitRate: rate === null ? null : Math.min(1, Math.max(0, rate)),
    sessionList: rows,
  };
}

/** 把内核/RPC 错误归一为可展示文本（保留错误码）。 */
export function describeError(err: unknown): string {
  if (isRecord(err)) {
    const code = str(err["code"]);
    const message = str(err["message"]) ?? "";
    if (code !== null && code !== "" && message !== "") return `${code}: ${message}`;
    if (message !== "") return message;
    if (code !== null && code !== "") return code;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

export async function listPresetFiles(kernel: KernelClient): Promise<PresetFileList> {
  return normalizeFileList(await kernel.rpc<unknown>("presets", "listPresetFiles", {}));
}

export async function readPresetFile(kernel: KernelClient, name: string): Promise<PresetFileRead> {
  const raw = await kernel.rpc<unknown>("presets", "readPresetFile", { name });
  const r = isRecord(raw) ? raw : {};
  const content = str(r["content"]) ?? "";
  return {
    name: str(r["name"]) ?? name,
    content,
    bytes: nonNegInt(r["bytes"]) || content.length,
  };
}

export async function writePresetFile(
  kernel: KernelClient,
  name: string,
  content: string
): Promise<PresetFileWrite> {
  const raw = await kernel.rpc<unknown>("presets", "writePresetFile", { name, content });
  const r = isRecord(raw) ? raw : {};
  return {
    name: str(r["name"]) ?? name,
    bytes: nonNegInt(r["bytes"]) || content.length,
    created: r["created"] === true,
  };
}

export async function deletePresetFile(kernel: KernelClient, name: string): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("presets", "deletePresetFile", { name });
  return isRecord(raw) && raw["deleted"] === true;
}

export async function getSetting(kernel: KernelClient, key: string): Promise<SettingView> {
  return normalizeSettingView(await kernel.rpc<unknown>("presets", "getSetting", { key }), key);
}

export async function putSetting(
  kernel: KernelClient,
  key: string,
  value: string
): Promise<SettingView> {
  return normalizeSettingView(
    await kernel.rpc<unknown>("presets", "putSetting", { key, value }),
    key
  );
}

export async function getUsage(kernel: KernelClient): Promise<UsageReport> {
  return normalizeUsageReport(await kernel.rpc<unknown>("presets", "usage", {}));
}
