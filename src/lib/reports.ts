// lib/reports.ts — 报告文件写入 + 轮转 + 配置（见 docs/mode-protection-baseline-reports-contract.md §4）
//
// 根路径：<应用数据目录>/<report_dir>/<category>/<文件名>.json
//   report_dir 默认 "reports"（仅允许相对 app_data 的子路径，不走外部绝对路径）。
// 内容：
//   plugin-hot-start / plugin-load-error：{ time, category, pluginId, phase, stage, message, stack? }
//   baseline：{ time, category:"baseline", id:"baseline", ...report }
//   plugin-mode-changes：{ ...entry, time, category:"plugin-mode-changes" }
// 轮转：写后列目录，按文件名升序删除超出 keep（默认每类 20，baseline 默认 1）的最旧文件。
// 所有写入失败静默（不抛，记 logDiag 可选）——报告是诊断附属品，不能反过来影响主流程。

import { deleteItem, getAppDir, listDir, writeFile } from "@/lib/ipc/fs";
import { dbGetSetting, dbSaveSetting } from "@/lib/ipc/db";
import { logDiag } from "@/lib/ipc/diag";

export type ReportCategory =
  "plugin-hot-start" | "plugin-load-error" | "baseline" | "plugin-mode-changes";

export const REPORT_KEEP_DEFAULT = 20;
export const REPORT_DIR_DEFAULT = "reports";
export const REPORT_KEEP_MIN = 1;
export const REPORT_KEEP_MAX = 200;

export const REPORT_CATEGORIES: readonly ReportCategory[] = [
  "plugin-hot-start",
  "plugin-load-error",
  "baseline",
  "plugin-mode-changes",
];

export const REPORT_KEEP_DEFAULTS: Readonly<Record<ReportCategory, number>> = {
  "plugin-hot-start": REPORT_KEEP_DEFAULT,
  "plugin-load-error": REPORT_KEEP_DEFAULT,
  baseline: 1,
  "plugin-mode-changes": REPORT_KEEP_DEFAULT,
};

export interface ReportPayload {
  phase: "hot" | "cold";
  stage: string;
  message: string;
  stack?: string;
}

export interface ReportRecord {
  time: number;
  category: ReportCategory;
  pluginId: string;
  phase: "hot" | "cold";
  stage: string;
  message: string;
  stack?: string;
}

/** 报告系统配置（契约 §4.1）：根目录相对 app_data，每类保留份数 1..200。 */
export interface ReportsConfig {
  dir: string;
  keep: Record<ReportCategory, number>;
}

/** 基准报告入参（与 src/lib/baseline.ts 的 BaselineReport 结构兼容；仅类型用，避免循环依赖）。 */
export interface BaselineReportInput {
  ok: boolean;
  mode: string;
  fixed: { ok: boolean; checks: readonly unknown[] };
  extra: { present: boolean; ok: boolean; error?: string; checks: readonly unknown[] };
}

/** 插件模式改动记录条目（契约 §3.2 / §4.1）。 */
export interface PluginModeChangeEntry {
  id: string;
  path?: string;
  action: string;
  decision?: string;
  message: string;
  [k: string]: unknown;
}

/** 可注入依赖（测试用）；生产调用只传业务参数 */
export interface ReportDeps {
  getAppDir: () => Promise<string>;
  writeFile: (path: string, content: string) => Promise<void>;
  listDir: (path: string) => Promise<string[]>;
  deleteItem: (path: string) => Promise<void>;
  now: () => number;
  keep: number;
  /** 报告根子目录（相对 app_data）；缺省时按配置 dir */
  dir: string;
  logDiag: (message: string) => void;
}

// ── 配置校验 ──────────────────────────────────────────────

/** 保留首段（与 Rust 写白名单相撞，契约 §4.1）：报告目录不得落入这些命名空间。 */
export const REPORT_DIR_RESERVED_ROOTS: readonly string[] = [
  "protection",
  "plugins",
  "plugin-mode",
];

/**
 * 合法 report_dir：非空、无盘符、无前导 / 或 \、无 ".." 段、无 NUL、
 * 不得为 "."（含以 "." 为首段），首段不得是保留名 protection / plugins / plugin-mode
 *（大小写不敏感）。
 */
export function isValidReportDir(dir: string): boolean {
  if (typeof dir !== "string") return false;
  const s = dir.trim();
  if (s === "") return false;
  if (s.includes("\0")) return false;
  if (/^[a-zA-Z]:/.test(s)) return false;
  if (/^[\\/]/.test(s)) return false;
  const segments = s.split(/[\\/]+/);
  if (segments.some((seg) => seg === "..")) return false;
  const first = segments[0] ?? "";
  if (first === ".") return false;
  return !REPORT_DIR_RESERVED_ROOTS.includes(first.toLowerCase());
}

export function isValidKeepCount(value: number): boolean {
  return Number.isInteger(value) && value >= REPORT_KEEP_MIN && value <= REPORT_KEEP_MAX;
}

/** 解析保留份数输入：仅接受 1..200 的整数字符串/数字，否则 null。 */
export function parseReportKeep(raw: string | number): number | null {
  if (typeof raw === "number") return isValidKeepCount(raw) ? raw : null;
  const s = raw.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number.parseInt(s, 10);
  return isValidKeepCount(n) ? n : null;
}

// ── 模块级配置缓存 ────────────────────────────────────────

function defaultReportsConfig(): ReportsConfig {
  return { dir: REPORT_DIR_DEFAULT, keep: { ...REPORT_KEEP_DEFAULTS } };
}

let cachedReportsConfig: ReportsConfig | null = null;

/** 同步读模块级缓存（未加载 = 默认）。返回副本，防止调用方改坏缓存。 */
export function getReportsConfig(): ReportsConfig {
  const cfg = cachedReportsConfig ?? defaultReportsConfig();
  return { dir: cfg.dir, keep: { ...cfg.keep } };
}

async function safeGetSetting(read: () => Promise<string>): Promise<string> {
  try {
    const value = await read();
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/** 读取 5 个设置键 → 校验（非法回退默认）→ 更新缓存；任何失败都回退默认，不抛。 */
export async function loadReportsConfig(): Promise<ReportsConfig> {
  try {
    const [dirRaw, hotRaw, loadErrRaw, baselineRaw, modeRaw] = await Promise.all([
      safeGetSetting(() => dbGetSetting("report_dir")),
      safeGetSetting(() => dbGetSetting("report_keep_plugin-hot-start")),
      safeGetSetting(() => dbGetSetting("report_keep_plugin-load-error")),
      safeGetSetting(() => dbGetSetting("report_keep_baseline")),
      safeGetSetting(() => dbGetSetting("report_keep_plugin-mode-changes")),
    ]);
    const dir = isValidReportDir(dirRaw) ? dirRaw.trim() : REPORT_DIR_DEFAULT;
    cachedReportsConfig = {
      dir,
      keep: {
        "plugin-hot-start": parseReportKeep(hotRaw) ?? REPORT_KEEP_DEFAULTS["plugin-hot-start"],
        "plugin-load-error":
          parseReportKeep(loadErrRaw) ?? REPORT_KEEP_DEFAULTS["plugin-load-error"],
        baseline: parseReportKeep(baselineRaw) ?? REPORT_KEEP_DEFAULTS["baseline"],
        "plugin-mode-changes":
          parseReportKeep(modeRaw) ?? REPORT_KEEP_DEFAULTS["plugin-mode-changes"],
      },
    };
  } catch {
    cachedReportsConfig = defaultReportsConfig();
  }
  return getReportsConfig();
}

/** 校验 → 写 5 个设置键（字面量 key，便于 audit 配对）→ 更新缓存；校验失败抛错。 */
export async function saveReportsConfig(next: ReportsConfig): Promise<void> {
  if (typeof next?.dir !== "string" || !isValidReportDir(next.dir)) {
    throw new Error(`invalid report_dir: ${String(next?.dir)}`);
  }
  for (const category of REPORT_CATEGORIES) {
    if (!isValidKeepCount(next.keep?.[category] ?? Number.NaN)) {
      throw new Error(`invalid report_keep_${category}: ${String(next.keep?.[category])}`);
    }
  }
  const normalized: ReportsConfig = {
    dir: next.dir.trim(),
    keep: {
      "plugin-hot-start": next.keep["plugin-hot-start"],
      "plugin-load-error": next.keep["plugin-load-error"],
      baseline: next.keep["baseline"],
      "plugin-mode-changes": next.keep["plugin-mode-changes"],
    },
  };
  await Promise.all([
    dbSaveSetting("report_dir", normalized.dir),
    dbSaveSetting("report_keep_plugin-hot-start", String(normalized.keep["plugin-hot-start"])),
    dbSaveSetting("report_keep_plugin-load-error", String(normalized.keep["plugin-load-error"])),
    dbSaveSetting("report_keep_baseline", String(normalized.keep["baseline"])),
    dbSaveSetting(
      "report_keep_plugin-mode-changes",
      String(normalized.keep["plugin-mode-changes"])
    ),
  ]);
  cachedReportsConfig = normalized;
}

/** 拼接 appDir + 相对子目录，去重斜杠（空段安全）。 */
export function joinReportPath(appDir: string, dir: string): string {
  const base = appDir.replace(/[\\/]+$/, "");
  const sub = dir
    .trim()
    .replace(/^[\\/]+/, "")
    .replace(/[\\/]+$/, "");
  if (base === "") return sub;
  if (sub === "") return base;
  return `${base}/${sub}`;
}

/** 报告根目录绝对路径：getAppDir() + "/" + 配置的 dir。 */
export async function resolveReportsDir(): Promise<string> {
  const appDir = await getAppDir();
  const base = typeof appDir === "string" ? appDir : "";
  return joinReportPath(base, getReportsConfig().dir);
}

// ── 写入 + 轮转 ──────────────────────────────────────────

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function safeLogDiag(deps: ReportDeps, message: string): void {
  try {
    deps.logDiag(message);
  } catch {
    // 诊断通道自身失败也静默：这一层就是最后的出口
  }
}

/** 合并注入项与配置：overrides 里的 keep/dir 优先，否则读当前配置。 */
function resolveDeps(category: ReportCategory, overrides?: Partial<ReportDeps>): ReportDeps {
  const config = getReportsConfig();
  return {
    getAppDir: overrides?.getAppDir ?? getAppDir,
    writeFile: overrides?.writeFile ?? writeFile,
    listDir: overrides?.listDir ?? listDir,
    deleteItem: overrides?.deleteItem ?? deleteItem,
    now: overrides?.now ?? (() => Date.now()),
    keep: overrides?.keep ?? config.keep[category],
    dir: overrides?.dir ?? config.dir,
    logDiag: overrides?.logDiag ?? logDiag,
  };
}

/** 公共轮转：列目录失败不阻断写入；刚写的文件并入后按文件名升序删超出 keep 的最旧。 */
async function rotateReports(
  dir: string,
  fileName: string,
  keep: number,
  deps: ReportDeps
): Promise<void> {
  let names: string[] = [];
  try {
    const listed = await deps.listDir(dir);
    if (Array.isArray(listed)) names = listed;
  } catch {
    names = [];
  }
  const files = new Set(names.filter((n) => typeof n === "string" && n.endsWith(".json")));
  // 某些环境/mock 下刚写的文件可能还没出现在列表里：并入后统一按文件名升序
  files.add(fileName);
  const sorted = [...files].sort();
  const removeCount = sorted.length - keep;
  for (let i = 0; i < removeCount; i += 1) {
    const oldest = sorted[i];
    if (oldest === undefined) continue;
    try {
      await deps.deleteItem(`${dir}/${oldest}`);
    } catch {
      // 单条删除失败不影响其余轮转
    }
  }
}

export async function writeReport(
  category: ReportCategory,
  pluginId: string,
  payload: ReportPayload,
  overrides?: Partial<ReportDeps>
): Promise<void> {
  const deps = resolveDeps(category, overrides);
  try {
    const appDir = await deps.getAppDir();
    const dir = `${joinReportPath(appDir, deps.dir)}/${category}`;
    const time = deps.now();
    const fileName = `${time}-${pluginId}.json`;
    const record: ReportRecord = {
      time,
      category,
      pluginId,
      phase: payload.phase,
      stage: payload.stage,
      message: payload.message,
      ...(payload.stack !== undefined ? { stack: payload.stack } : {}),
    };
    await deps.writeFile(`${dir}/${fileName}`, JSON.stringify(record, null, 2));
    await rotateReports(dir, fileName, deps.keep, deps);
  } catch (err) {
    safeLogDiag(deps, `writeReport ${category}/${pluginId} failed: ${errorMessage(err)}`);
  }
}

/**
 * 写基准测试报告：<resolvedDir>/baseline/<epoch_ms>-baseline.json。
 * 内容 = report + time/category:"baseline"/id:"baseline"。成功返回写入的绝对路径，失败 null（静默 + logDiag）。
 */
export async function writeBaselineReport(
  report: BaselineReportInput,
  overrides?: Partial<ReportDeps>
): Promise<string | null> {
  const deps = resolveDeps("baseline", overrides);
  try {
    const appDir = await deps.getAppDir();
    const dir = `${joinReportPath(appDir, deps.dir)}/baseline`;
    const time = deps.now();
    const fileName = `${time}-baseline.json`;
    const path = `${dir}/${fileName}`;
    const record = { time, category: "baseline", id: "baseline", ...report };
    await deps.writeFile(path, JSON.stringify(record, null, 2));
    await rotateReports(dir, fileName, deps.keep, deps);
    return path;
  } catch (err) {
    safeLogDiag(deps, `writeBaselineReport failed: ${errorMessage(err)}`);
    return null;
  }
}

/**
 * 写插件模式改动记录：<resolvedDir>/plugin-mode-changes/<epoch_ms>-<entry.id>.json。
 * id 字段即 entry.id。失败静默（只 logDiag）。
 */
export async function writePluginModeChange(
  entry: PluginModeChangeEntry,
  overrides?: Partial<ReportDeps>
): Promise<void> {
  const deps = resolveDeps("plugin-mode-changes", overrides);
  try {
    const appDir = await deps.getAppDir();
    const dir = `${joinReportPath(appDir, deps.dir)}/plugin-mode-changes`;
    const time = deps.now();
    const fileName = `${time}-${entry.id}.json`;
    const record = { ...entry, time, category: "plugin-mode-changes" };
    await deps.writeFile(`${dir}/${fileName}`, JSON.stringify(record, null, 2));
    await rotateReports(dir, fileName, deps.keep, deps);
  } catch (err) {
    safeLogDiag(deps, `writePluginModeChange ${entry.id} failed: ${errorMessage(err)}`);
  }
}
