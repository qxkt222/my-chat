// app/onboarding/report.ts — 迁移首启向导与「数据与迁移」页共用的纯函数：
//   · 归一 v6_preflight 返回的 Inventory 与 v6_verify 写出的 report.json（宽进严出，坏数据不崩）；
//   · 判定「是否需要迁移」（needsMigration）与阶段文案 key；
//   · 监听 migration://progress / migration://done 事件的载荷归一。
// 形状真相源：docs/migration-contract.md §5.1 / §5.2 / §7.2、src-tauri/src/legacy_migration/inventory.rs。

/** 迁移阶段（state.json phase；Rust 独占写）。 */
export type MigrationPhase =
  | "init"
  | "dumped"
  | "collected"
  | "converted"
  | "verified"
  | "complete"
  | "failed"
  | "rolled_back";

const KNOWN_PHASES: readonly MigrationPhase[] = [
  "init",
  "dumped",
  "collected",
  "converted",
  "verified",
  "complete",
  "failed",
  "rolled_back",
];

export function asPhase(value: unknown): MigrationPhase | null {
  return typeof value === "string" && (KNOWN_PHASES as readonly string[]).includes(value)
    ? (value as MigrationPhase)
    : null;
}

export interface MigrationWarning {
  code: string;
  detail: string;
}

/** `v6_preflight` 返回的 Inventory（只取向导用到的字段；其余忽略）。 */
export interface MigrationInventory {
  ok: boolean;
  oldRoot: string;
  newRoot: string;
  oldRootExists: boolean;
  sled: {
    exists: boolean;
    trees: Record<string, number>;
    treeCount: number;
    totalKeys: number;
    unknownTrees: string[];
    schemaVersion: number | null;
    openError: string | null;
  };
  files: { totalFiles: number; totalBytes: number };
  freeBytes: number | null;
  requiredBytes: number | null;
  spaceOk: boolean | null;
  v6: { exists: boolean; phase: MigrationPhase | null; runId: string | null };
  warnings: MigrationWarning[];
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

function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function parseWarnings(raw: unknown): MigrationWarning[] {
  if (!Array.isArray(raw)) return [];
  const out: MigrationWarning[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      out.push({ code: item, detail: "" });
    } else if (isRecord(item)) {
      out.push({ code: str(item["code"], "warning"), detail: str(item["detail"]) });
    }
  }
  return out;
}

/** 归一 `v6_preflight` 结果；结构不对（无 ok/oldRootExists 布尔）返回 null。 */
export function parseInventory(raw: unknown): MigrationInventory | null {
  if (!isRecord(raw)) return null;
  const ok = bool(raw["ok"]);
  const oldRootExists = bool(raw["oldRootExists"]);
  if (ok === null && oldRootExists === null) return null;
  const sledRaw = isRecord(raw["sled"]) ? raw["sled"] : {};
  const trees: Record<string, number> = {};
  let treeCount = 0;
  if (isRecord(sledRaw["trees"])) {
    for (const [name, count] of Object.entries(sledRaw["trees"])) {
      if (typeof count === "number" && Number.isFinite(count)) {
        trees[name] = count;
        treeCount += 1;
      }
    }
  } else if (Array.isArray(sledRaw["trees"])) {
    // 宽容：数组形态（[tree, count] 或 {name,count}）也计入 treeCount
    treeCount = sledRaw["trees"].length;
  }
  const unknownTrees = Array.isArray(sledRaw["unknownTrees"])
    ? sledRaw["unknownTrees"].map((t) => String(t))
    : [];
  const filesRaw = isRecord(raw["files"]) ? raw["files"] : {};
  const v6Raw = isRecord(raw["v6"]) ? raw["v6"] : {};
  return {
    ok: ok === true,
    oldRoot: str(raw["oldRoot"]),
    newRoot: str(raw["newRoot"]),
    oldRootExists: oldRootExists === true,
    sled: {
      exists: sledRaw["exists"] === true,
      trees,
      treeCount: num(sledRaw["treesCount"]) ?? treeCount,
      totalKeys: num(sledRaw["totalKeys"]) ?? 0,
      unknownTrees,
      schemaVersion: num(sledRaw["schemaVersion"]),
      openError: typeof sledRaw["openError"] === "string" ? sledRaw["openError"] : null,
    },
    files: {
      totalFiles: num(filesRaw["totalFiles"]) ?? 0,
      totalBytes: num(filesRaw["totalBytes"]) ?? 0,
    },
    freeBytes: num(raw["freeBytes"]),
    requiredBytes: num(raw["requiredBytes"]),
    spaceOk: bool(raw["spaceOk"]),
    v6: {
      exists: v6Raw["exists"] === true,
      phase: asPhase(v6Raw["phase"]),
      runId: typeof v6Raw["runId"] === "string" ? v6Raw["runId"] : null,
    },
    warnings: parseWarnings(raw["warnings"]),
  };
}

/**
 * 是否需要展示迁移首启向导：旧根里有旧数据（sled 库或旧文件）**且** v6 迁移尚未 complete。
 * 旧根不存在（全新安装 / 预检不可用）或已完成 → false（不阻塞正常启动）。
 *
 * W9-fix P2-3：旧根目录「存在」不等于「有旧数据」。v6 根（`<v6>`）就落在旧根 `%APPDATA%\com.my-chat`
 * 之下，全新安装首启后该目录必然存在（Rust preflight 的 `oldRootExists = old_root.is_dir()` 为真），
 * 但 `sled_db` 与旧版文件都不存在（walk 排除 v6/components/sled_db/updates）——此时没有可迁移内容，
 * 旧逻辑会误判 needs=true，在内核启动前弹出「预检未通过：旧 sled 数据库不存在」的遮罩。
 */
export function needsMigration(inv: MigrationInventory): boolean {
  if (!inv.oldRootExists) return false;
  if (inv.v6.phase === "complete") return false;
  return inv.sled.exists || inv.files.totalFiles > 0;
}

/** 预检失败原因（i18n key 或告警码）；`ok === true` 时返回空串。 */
export function preflightBlockReason(inv: MigrationInventory): string {
  if (inv.ok) return "";
  const codes = new Set(inv.warnings.map((w) => w.code));
  if (!inv.oldRootExists || codes.has("old-root-missing"))
    return "app.onboarding.inventory.oldRootMissing";
  if (!inv.sled.exists || codes.has("sled-missing")) return "app.onboarding.inventory.sledMissing";
  if (inv.sled.openError !== null || codes.has("sled-open-failed")) {
    return "app.onboarding.inventory.sledOpenFailed";
  }
  if (inv.spaceOk === false || codes.has("space-insufficient")) {
    return "app.onboarding.inventory.spaceInsufficient";
  }
  return "app.onboarding.error.unknown";
}

export interface MigrationCheck {
  ok: boolean;
  [key: string]: unknown;
}

/** `report.json`（Rust v6_verify 最终写入，migration-contract §7.2）。 */
export interface MigrationReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  status: "complete" | "failed";
  source: { appVersion: string; sledSchema: number | null; appMode: string };
  entities: Array<{
    entity: string;
    srcCount: number;
    dstCount: number;
    skipped: number;
    rawArchived: number;
    dropped: number;
    unaccounted: number;
    roundtripOk: number;
    roundtripFail: number;
  }>;
  checks: Record<string, MigrationCheck | null>;
  secrets: { entries: number; locked: number; plaintextLeaks: number };
  files: {
    manifestEntries: number;
    copied: number;
    rewritten: number;
    verified: number;
    mismatches: number;
  };
  failures: Array<{ entity?: string; key?: string; code?: string; message?: string }>;
  warnings: unknown[];
}

const CHECK_IDS = ["d1", "d2", "d3", "d4", "d5", "d6"] as const;

function parseCheck(raw: unknown): MigrationCheck | null {
  if (!isRecord(raw)) return null;
  return { ok: raw["ok"] === true, ...raw };
}

/** 归一 `report.json`；缺 status/runId 等核心字段时返回 null（视为无报告）。 */
export function parseReport(raw: unknown): MigrationReport | null {
  if (!isRecord(raw)) return null;
  const statusRaw = raw["status"];
  if (statusRaw !== "complete" && statusRaw !== "failed") return null;
  const entitiesRaw = Array.isArray(raw["entities"]) ? raw["entities"] : [];
  const entities = entitiesRaw.filter(isRecord).map((e) => ({
    entity: str(e["entity"], "?"),
    srcCount: num(e["srcCount"]) ?? 0,
    dstCount: num(e["dstCount"]) ?? 0,
    skipped: num(e["skipped"]) ?? 0,
    rawArchived: num(e["rawArchived"]) ?? 0,
    dropped: num(e["dropped"]) ?? 0,
    unaccounted: num(e["unaccounted"]) ?? 0,
    roundtripOk: num(e["roundtripOk"]) ?? 0,
    roundtripFail: num(e["roundtripFail"]) ?? 0,
  }));
  const checksRaw = isRecord(raw["checks"]) ? raw["checks"] : {};
  const checks: Record<string, MigrationCheck | null> = {};
  for (const id of CHECK_IDS) checks[id] = parseCheck(checksRaw[id]);
  const secretsRaw = isRecord(raw["secrets"]) ? raw["secrets"] : {};
  const lockedRaw = secretsRaw["locked"];
  const filesRaw = isRecord(raw["files"]) ? raw["files"] : {};
  const sourceRaw = isRecord(raw["source"]) ? raw["source"] : {};
  const failures = Array.isArray(raw["failures"])
    ? raw["failures"].filter(isRecord).map((f) => ({
        ...(typeof f["entity"] === "string" ? { entity: f["entity"] } : {}),
        ...(typeof f["key"] === "string" ? { key: f["key"] } : {}),
        ...(typeof f["code"] === "string" ? { code: f["code"] } : {}),
        ...(typeof f["message"] === "string" ? { message: f["message"] } : {}),
      }))
    : [];
  return {
    runId: str(raw["runId"]),
    startedAt: str(raw["startedAt"]),
    finishedAt: str(raw["finishedAt"]),
    status: statusRaw,
    source: {
      appVersion: str(sourceRaw["appVersion"]),
      sledSchema: num(sourceRaw["sledSchema"]),
      appMode: str(sourceRaw["appMode"]),
    },
    entities,
    checks,
    secrets: {
      entries: num(secretsRaw["entries"]) ?? 0,
      locked: Array.isArray(lockedRaw) ? lockedRaw.length : (num(secretsRaw["locked"]) ?? 0),
      plaintextLeaks: num(secretsRaw["plaintextLeaks"]) ?? 0,
    },
    files: {
      manifestEntries: num(filesRaw["manifestEntries"]) ?? 0,
      copied: num(filesRaw["copied"]) ?? 0,
      rewritten: num(filesRaw["rewritten"]) ?? 0,
      verified: num(filesRaw["verified"]) ?? 0,
      mismatches: num(filesRaw["mismatches"]) ?? 0,
    },
    failures,
    warnings: Array.isArray(raw["warnings"]) ? raw["warnings"] : [],
  };
}

/** 实体合计（报告摘要一行用）。 */
export function summarizeEntities(report: MigrationReport): {
  count: number;
  src: number;
  dst: number;
  raw: number;
  skipped: number;
} {
  let src = 0;
  let dst = 0;
  let raw = 0;
  let skipped = 0;
  for (const e of report.entities) {
    src += e.srcCount;
    dst += e.dstCount;
    raw += e.rawArchived;
    skipped += e.skipped;
  }
  return { count: report.entities.length, src, dst, raw, skipped };
}

export const REPORT_CHECK_IDS = CHECK_IDS;

/** `migration://progress` 载荷（migration-contract §5.1：`{phase, entity, done, total, percent?}`）。 */
export interface MigrationProgress {
  phase: string;
  entity: string;
  done: number;
  total: number;
  percent: number | null;
}

export function normalizeProgress(raw: unknown): MigrationProgress {
  const r = isRecord(raw) ? raw : {};
  const done = Math.max(0, num(r["done"]) ?? 0);
  const total = Math.max(0, num(r["total"]) ?? 0);
  const percentRaw = num(r["percent"]);
  const percent =
    percentRaw !== null
      ? Math.min(100, Math.max(0, percentRaw))
      : total > 0
        ? Math.min(100, Math.max(0, Math.round((done / total) * 100)))
        : null;
  return {
    phase: str(r["phase"], "progress"),
    entity: str(r["entity"]),
    done,
    total,
    percent,
  };
}

/** `migration://done` 载荷（migration-contract §5.1：`{status, runId, phase, reportPath, failures, secrets}`）。 */
export interface MigrationDone {
  status: string;
  runId: string;
  phase: string;
  reportPath: string;
  failures: number;
  error: string;
  locked: number;
}

export function normalizeDone(raw: unknown): MigrationDone {
  const r = isRecord(raw) ? raw : {};
  const secrets = isRecord(r["secrets"]) ? r["secrets"] : {};
  const lockedRaw = secrets["locked"];
  return {
    status: str(r["status"], "unknown"),
    runId: str(r["runId"]),
    phase: str(r["phase"]),
    reportPath: str(r["reportPath"]),
    failures: num(r["failures"]) ?? 0,
    error: str(r["error"]),
    locked: Array.isArray(lockedRaw) ? lockedRaw.length : (num(secrets["locked"]) ?? 0),
  };
}

/** 人类可读字节（向导/设置页共用；纯函数，不依赖 i18n）。 */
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

/** report.json 在 v6 根下的相对路径（posix 片段；调用方拼到 host.fs.dataRoot()）。 */
export const REPORT_RELATIVE_PATH = ["migration", "report.json"] as const;
