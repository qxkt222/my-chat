// lib/baseline.ts — 启动基准测试（docs/mode-protection-baseline-reports-contract.md §5）
//
// 固定检查 4 项（代码内置、只读，不可被外部文件覆盖）：
//   app_started      getAppDir() 成功 且 dbGetStatus() 返回可解析 JSON
//   shell_render     document 中存在 [data-testid="app-shell"]
//   routes_reachable ROUTES 全部面板已注册；启用面板可用且 loadPanel() 能在超时内 resolve
//   db_readable      dbGetSetting("__baseline_probe__") resolve（返回字符串）
// 模型补充：<app_data>/baseline/extra.json（缺失 → present:false, ok:true；坏 JSON/checks 非数组 → ok:false）。
//
// 所有外部依赖集中在 BaselineDeps 里，runBaseline(deps?) 可整包注入，便于纯函数单测；
// 默认实现走真实 IPC / 路由 / 注册表。本模块不 import i18n（node 环境单测无 localStorage）。

import { dbGetSetting, dbGetStatus } from "@/lib/ipc/db";
import { getAppDir, readFile } from "@/lib/ipc/fs";
import type { AppMode } from "@/lib/ipc/app";
import { findPanelOwner } from "@/plugins/registry";
import { ROUTES, isPanelAvailable, isPanelId } from "@/router/routes";
import { useAppModeStore } from "@/stores/useAppModeStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";

export interface BaselineCheckResult {
  id: string;
  title: string;
  ok: boolean;
  detail: string;
}

export interface BaselineReport {
  ok: boolean;
  mode: AppMode;
  fixed: { ok: boolean; checks: BaselineCheckResult[] };
  extra: { present: boolean; ok: boolean; error?: string; checks: BaselineCheckResult[] };
}

/** 面板 loader 的最小形状（registry.findPanelOwner 的返回值结构兼容）。 */
export interface BaselinePanelOwner {
  loadPanel?: () => Promise<unknown>;
}

export interface BaselineDeps {
  getAppDir: () => Promise<string>;
  dbGetStatus: () => Promise<string>;
  dbGetSetting: (key: string) => Promise<string>;
  readFile: (path: string) => Promise<string>;
  /** 主界面根节点是否已挂载 */
  hasShell: () => boolean;
  /** ROUTES 的全部面板 id（顺序即报告顺序） */
  routeIds: () => string[];
  isPanelId: (id: string) => boolean;
  isPanelAvailable: (id: string) => boolean;
  /** 用户是否启用该面板（停用的面板不算不可达） */
  isPanelEnabled: (id: string) => boolean;
  findPanelOwner: (id: string) => BaselinePanelOwner | undefined;
  getMode: () => AppMode;
  /** 单个面板 loadPanel() 的超时（毫秒），契约默认 5000 */
  panelLoadTimeoutMs: number;
}

export const BASELINE_PANEL_LOAD_TIMEOUT_MS = 5000;

const EXTRA_REL_PATH = "baseline/extra.json";
const PROBE_SETTING_KEY = "__baseline_probe__";
const MAX_REPORTED_ROUTE_FAILURES = 5;

const FIXED_IDS = {
  appStarted: "app_started",
  shellRender: "shell_render",
  routesReachable: "routes_reachable",
  dbReadable: "db_readable",
} as const;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 默认依赖：真实 IPC + 路由表 + 注册表 + 模式 store。 */
export function defaultBaselineDeps(): BaselineDeps {
  return {
    getAppDir,
    dbGetStatus,
    dbGetSetting,
    readFile,
    hasShell: () => {
      if (typeof document === "undefined") return false;
      return document.querySelector('[data-testid="app-shell"]') !== null;
    },
    routeIds: () => Object.keys(ROUTES),
    isPanelId: (id) => isPanelId(id),
    isPanelAvailable: (id) => isPanelAvailable(id),
    isPanelEnabled: (id) => usePluginRuntimeStore.getState().enabled[id] !== false,
    findPanelOwner: (id) => findPanelOwner(id),
    getMode: () => useAppModeStore.getState().mode,
    panelLoadTimeoutMs: BASELINE_PANEL_LOAD_TIMEOUT_MS,
  };
}

function resolveDeps(overrides?: Partial<BaselineDeps>): BaselineDeps {
  const d = defaultBaselineDeps();
  if (!overrides) return d;
  return {
    getAppDir: overrides.getAppDir ?? d.getAppDir,
    dbGetStatus: overrides.dbGetStatus ?? d.dbGetStatus,
    dbGetSetting: overrides.dbGetSetting ?? d.dbGetSetting,
    readFile: overrides.readFile ?? d.readFile,
    hasShell: overrides.hasShell ?? d.hasShell,
    routeIds: overrides.routeIds ?? d.routeIds,
    isPanelId: overrides.isPanelId ?? d.isPanelId,
    isPanelAvailable: overrides.isPanelAvailable ?? d.isPanelAvailable,
    isPanelEnabled: overrides.isPanelEnabled ?? d.isPanelEnabled,
    findPanelOwner: overrides.findPanelOwner ?? d.findPanelOwner,
    getMode: overrides.getMode ?? d.getMode,
    panelLoadTimeoutMs: overrides.panelLoadTimeoutMs ?? d.panelLoadTimeoutMs,
  };
}

/** Promise 在 timeoutMs 内 resolve → true；reject 或超时 → false。 */
async function resolvesWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([
      promise.then(
        () => true,
        () => false
      ),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function joinAppPath(appDir: string, rel: string): string {
  const base = appDir.replace(/[\\/]+$/, "");
  const sub = rel.replace(/^[\\/]+/, "");
  return `${base}/${sub}`;
}

// ── 固定检查 ──────────────────────────────────────────────

interface AppDirProbe {
  dir: string | null;
  error: string | null;
}

async function probeAppDir(deps: BaselineDeps): Promise<AppDirProbe> {
  try {
    const dir = await deps.getAppDir();
    if (typeof dir !== "string" || dir.trim() === "") {
      return { dir: null, error: "get_app_dir returned empty path" };
    }
    return { dir, error: null };
  } catch (err) {
    return { dir: null, error: errorMessage(err) };
  }
}

async function checkAppStarted(
  deps: BaselineDeps,
  probe: AppDirProbe
): Promise<BaselineCheckResult> {
  const id = FIXED_IDS.appStarted;
  const title = "能启动";
  if (probe.dir === null) {
    return { id, title, ok: false, detail: probe.error ?? "get_app_dir failed" };
  }
  try {
    const status = await deps.dbGetStatus();
    if (typeof status !== "string") {
      return { id, title, ok: false, detail: "db status is not a string" };
    }
    try {
      JSON.parse(status);
    } catch (err) {
      return { id, title, ok: false, detail: `db status invalid JSON: ${errorMessage(err)}` };
    }
    return { id, title, ok: true, detail: `app_dir=${probe.dir}` };
  } catch (err) {
    return { id, title, ok: false, detail: `db status failed: ${errorMessage(err)}` };
  }
}

function checkShellRender(deps: BaselineDeps): BaselineCheckResult {
  const id = FIXED_IDS.shellRender;
  const title = "主界面能渲染";
  try {
    const ok = deps.hasShell() === true;
    return {
      id,
      title,
      ok,
      detail: ok ? 'found [data-testid="app-shell"]' : 'missing [data-testid="app-shell"]',
    };
  } catch (err) {
    return { id, title, ok: false, detail: errorMessage(err) };
  }
}

async function checkRoutesReachable(deps: BaselineDeps): Promise<BaselineCheckResult> {
  const id = FIXED_IDS.routesReachable;
  const title = "关键路由可达";
  let ids: string[];
  try {
    ids = deps.routeIds();
  } catch (err) {
    return { id, title, ok: false, detail: errorMessage(err) };
  }
  const total = ids.length;
  let passed = 0;
  const failures: string[] = [];

  for (const routeId of ids) {
    try {
      if (!deps.isPanelId(routeId)) {
        failures.push(`${routeId}(unregistered)`);
        continue;
      }
      if (!deps.isPanelEnabled(routeId)) {
        // 用户主动停用的面板不要求可达
        passed += 1;
        continue;
      }
      if (!deps.isPanelAvailable(routeId)) {
        failures.push(`${routeId}(unavailable)`);
        continue;
      }
      const owner = deps.findPanelOwner(routeId);
      if (owner === undefined) {
        failures.push(`${routeId}(no owner)`);
        continue;
      }
      const loader = owner.loadPanel;
      if (typeof loader === "function") {
        const loaded = await resolvesWithin(
          Promise.resolve().then(() => loader()),
          deps.panelLoadTimeoutMs
        );
        if (!loaded) {
          failures.push(`${routeId}(load failed)`);
          continue;
        }
      }
      passed += 1;
    } catch {
      failures.push(`${routeId}(error)`);
    }
  }

  const ok = failures.length === 0;
  const base = `${passed}/${total}`;
  if (ok) return { id, title, ok, detail: base };
  const shown = failures.slice(0, MAX_REPORTED_ROUTE_FAILURES).join(", ");
  const more = failures.length > MAX_REPORTED_ROUTE_FAILURES ? "…" : "";
  return { id, title, ok, detail: `${base}; failed: ${shown}${more}` };
}

async function checkDbReadable(deps: BaselineDeps): Promise<BaselineCheckResult> {
  const id = FIXED_IDS.dbReadable;
  const title = "核心 DB 可读";
  try {
    const value = await deps.dbGetSetting(PROBE_SETTING_KEY);
    if (typeof value !== "string") {
      return { id, title, ok: false, detail: `unexpected value type: ${typeof value}` };
    }
    return { id, title, ok: true, detail: `get_setting resolved (${value.length} chars)` };
  } catch (err) {
    return { id, title, ok: false, detail: errorMessage(err) };
  }
}

// ── 模型补充检查 ──────────────────────────────────────────

function invalidCheck(index: number, raw: unknown, reason: string): BaselineCheckResult {
  const rec = isRecord(raw) ? raw : {};
  const id = typeof rec.id === "string" && rec.id !== "" ? rec.id : `#${index}`;
  const title = typeof rec.title === "string" && rec.title !== "" ? rec.title : id;
  return { id, title, ok: false, detail: `invalid check: ${reason}` };
}

async function evaluateExtraCheck(
  raw: unknown,
  index: number,
  deps: BaselineDeps,
  appDir: string
): Promise<BaselineCheckResult> {
  if (!isRecord(raw)) return invalidCheck(index, raw, "entry is not an object");
  const idRaw = raw.id;
  if (typeof idRaw !== "string" || idRaw.trim() === "") {
    return invalidCheck(index, raw, "missing id");
  }
  const id = idRaw;
  const title = typeof raw.title === "string" && raw.title !== "" ? raw.title : id;
  const failInvalid = (reason: string): BaselineCheckResult => ({
    id,
    title,
    ok: false,
    detail: `invalid check: ${reason}`,
  });

  const typeRaw = raw.type;
  if (typeof typeRaw !== "string" || typeRaw.trim() === "") return failInvalid("missing type");
  const params = raw.params;
  if (!isRecord(params)) return failInvalid("missing params");

  switch (typeRaw) {
    case "route_present": {
      if (typeof params.panel !== "string" || params.panel === "") {
        return failInvalid("missing params.panel");
      }
      const panel = params.panel;
      try {
        const ok = deps.isPanelId(panel);
        return {
          id,
          title,
          ok,
          detail: ok ? `panel ${panel} registered` : `panel ${panel} not registered`,
        };
      } catch (err) {
        return { id, title, ok: false, detail: errorMessage(err) };
      }
    }
    case "panel_available": {
      if (typeof params.panel !== "string" || params.panel === "") {
        return failInvalid("missing params.panel");
      }
      const panel = params.panel;
      try {
        const ok = deps.isPanelAvailable(panel);
        return {
          id,
          title,
          ok,
          detail: ok ? `panel ${panel} available` : `panel ${panel} unavailable`,
        };
      } catch (err) {
        return { id, title, ok: false, detail: errorMessage(err) };
      }
    }
    case "panel_load": {
      if (typeof params.panel !== "string" || params.panel === "") {
        return failInvalid("missing params.panel");
      }
      const panel = params.panel;
      try {
        const owner = deps.findPanelOwner(panel);
        if (owner === undefined) {
          return { id, title, ok: false, detail: `panel ${panel} owner not found` };
        }
        const loader = owner.loadPanel;
        if (typeof loader !== "function") {
          return { id, title, ok: true, detail: `panel ${panel} has no loader` };
        }
        const loaded = await resolvesWithin(
          Promise.resolve().then(() => loader()),
          deps.panelLoadTimeoutMs
        );
        return {
          id,
          title,
          ok: loaded,
          detail: loaded ? `panel ${panel} loaded` : `panel ${panel} load failed or timed out`,
        };
      } catch (err) {
        return { id, title, ok: false, detail: errorMessage(err) };
      }
    }
    case "setting_present": {
      if (typeof params.key !== "string" || params.key === "") {
        return failInvalid("missing params.key");
      }
      const key = params.key;
      try {
        const value = await deps.dbGetSetting(key);
        const ok = typeof value === "string" && value !== "";
        return {
          id,
          title,
          ok,
          detail: ok ? `setting ${key} present` : `setting ${key} missing or empty`,
        };
      } catch (err) {
        return { id, title, ok: false, detail: errorMessage(err) };
      }
    }
    case "file_exists": {
      if (typeof params.path !== "string" || params.path === "") {
        return failInvalid("missing params.path");
      }
      const rel = params.path;
      const abs = joinAppPath(appDir, rel);
      try {
        await deps.readFile(abs);
        return { id, title, ok: true, detail: `file exists: ${rel}` };
      } catch (err) {
        return { id, title, ok: false, detail: `file missing or unreadable: ${errorMessage(err)}` };
      }
    }
    case "file_contains": {
      if (typeof params.path !== "string" || params.path === "") {
        return failInvalid("missing params.path");
      }
      if (typeof params.text !== "string") {
        return failInvalid("missing params.text");
      }
      const rel = params.path;
      const text = params.text;
      const abs = joinAppPath(appDir, rel);
      try {
        const content = await deps.readFile(abs);
        const ok = typeof content === "string" && content.includes(text);
        return {
          id,
          title,
          ok,
          detail: ok ? `found text in ${rel}` : `text not found in ${rel}`,
        };
      } catch (err) {
        return { id, title, ok: false, detail: `file unreadable: ${errorMessage(err)}` };
      }
    }
    default:
      return failInvalid(`unknown type ${typeRaw}`);
  }
}

async function runExtraChecks(
  deps: BaselineDeps,
  appDir: string | null
): Promise<BaselineReport["extra"]> {
  if (appDir === null) {
    // 取不到 app_data 目录：固定检查 app_started 已失败，这里按"不存在"处理
    return { present: false, ok: true, checks: [] };
  }
  const extraPath = joinAppPath(appDir, EXTRA_REL_PATH);
  let raw: string;
  try {
    raw = await deps.readFile(extraPath);
  } catch {
    // 文件不存在（readFile 抛错）→ 没有模型补充
    return { present: false, ok: true, checks: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { present: true, ok: false, error: `invalid JSON: ${errorMessage(err)}`, checks: [] };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.checks)) {
    return { present: true, ok: false, error: "checks must be an array", checks: [] };
  }
  const defs = parsed.checks as unknown[];
  const checks: BaselineCheckResult[] = [];
  for (let i = 0; i < defs.length; i += 1) {
    checks.push(await evaluateExtraCheck(defs[i], i, deps, appDir));
  }
  return { present: true, ok: checks.every((c) => c.ok), checks };
}

// ── 入口 ──────────────────────────────────────────────────

/** 执行基准测试：固定 4 项 + 模型补充；ok = fixed.ok && extra.ok。 */
export async function runBaseline(overrides?: Partial<BaselineDeps>): Promise<BaselineReport> {
  const deps = resolveDeps(overrides);
  const probe = await probeAppDir(deps);
  const fixedChecks = await Promise.all([
    checkAppStarted(deps, probe),
    Promise.resolve(checkShellRender(deps)),
    checkRoutesReachable(deps),
    checkDbReadable(deps),
  ]);
  const fixedOk = fixedChecks.every((c) => c.ok);
  const extra = await runExtraChecks(deps, probe.dir);
  let mode: AppMode = "normal";
  try {
    mode = deps.getMode();
  } catch {
    mode = "normal";
  }
  return {
    ok: fixedOk && extra.ok,
    mode,
    fixed: { ok: fixedOk, checks: fixedChecks },
    extra,
  };
}
