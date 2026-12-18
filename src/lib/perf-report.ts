// lib/perf-report.ts — 性能诊断 / 更新清单的纯函数解析（docs/ops-update-contract.md §2.2）
//
// 输入都是后端命令返回的原始文本（JSON 字符串或 chat_errors.log 尾部），
// 这里只做「坏输入 → null / 跳过该项，绝不抛错」的收敛，方便页面直接渲染。
// 不依赖 @/lib/tauri 或任何 Tauri API（node 环境可测）。

// ── 启动耗时（chat_errors.log 里的 [perf] 行） ─────────────────────────

export interface PerfSample {
  /** `[perf] t0 epoch_ms=<n>` 的毫秒级 Unix epoch */
  t0: number;
  /** `FRONTEND: [perf] at_ms=<n> shell_ready {json}` 的 at_ms */
  shellReadyAt: number;
  /** shellReadyAt - t0（毫秒） */
  totalMs: number;
  /** `[perf] rust_post_build ms=<n>` */
  rustPostBuildMs?: number;
  /** `[perf] rust_setup k=v ...` 的键值对（键名保持原样，如 dirs_ms） */
  rustSetup?: Record<string, number>;
  /**
   * 前端 shell_ready JSON 的核心字段（键名与 JSON 一致）：
   * nav_ms / page_eval_ms / react_mount_ms / bootstrap_start_ms /
   * bootstrap_end_ms / bootstrap_ms / first_frame_ms。
   */
  shell: Record<string, number>;
  /**
   * 前端 shell_ready JSON 里其余数值字段（各 store 的 `<store>_ms`），
   * 键名与 JSON 一致（如 "settings_ms"）。
   */
  storeMs: Record<string, number>;
}

/** shell_ready JSON 中归入 `shell` 的核心字段；其余数值字段归入 `storeMs`。 */
const SHELL_CORE_KEYS = new Set([
  "nav_ms",
  "page_eval_ms",
  "react_mount_ms",
  "bootstrap_start_ms",
  "bootstrap_end_ms",
  "bootstrap_ms",
  "first_frame_ms",
]);

/**
 * 归一化一行日志：剥掉 Rust log_chat_error 加的 `[<unix秒>] ` 前缀，
 * 以及 log_diag 落盘时加的 `FRONTEND: ` 前缀。
 */
function normalizePerfLine(line: string): string {
  let s = line.trim();
  s = s.replace(/^\[\d+\]\s*/, "");
  if (s.startsWith("FRONTEND: ")) s = s.slice("FRONTEND: ".length);
  return s.trim();
}

interface PendingStartup {
  t0: number;
  rustPostBuildMs?: number;
  rustSetup?: Record<string, number>;
}

function parseShellJson(raw: string): Record<string, number> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function parseKvNumbers(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const tok of text.trim().split(/\s+/)) {
    const eq = tok.indexOf("=");
    if (eq <= 0) continue;
    const key = tok.slice(0, eq);
    const n = Number(tok.slice(eq + 1));
    if (key && Number.isFinite(n)) out[key] = n;
  }
  return out;
}

/**
 * 解析日志文本里的启动采样，按出现顺序返回。
 *
 * 一次启动 = 从 `[perf] t0 epoch_ms=` 到其后第一个合法的 shell_ready；
 * rust_post_build / rust_setup 归属当前尚未配对的 t0。坏 JSON 的 shell_ready
 * 跳过，不影响后续；支持日志里多轮启动。缺 t0 的 shell_ready 与没有
 * shell_ready 的 t0 都不产出样本。
 */
export function parsePerfLog(text: string): PerfSample[] {
  const samples: PerfSample[] = [];
  let pending: PendingStartup | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const msg = normalizePerfLine(rawLine);
    if (!msg) continue;

    const t0Match = /^\[perf\] t0 epoch_ms=(\d+)\b/.exec(msg);
    if (t0Match) {
      const t0 = Number(t0Match[1]);
      pending = Number.isFinite(t0) ? { t0 } : null;
      continue;
    }

    if (!pending) continue;

    const postBuildMatch = /^\[perf\] rust_post_build ms=([0-9]+(?:\.[0-9]+)?)\b/.exec(msg);
    if (postBuildMatch) {
      const ms = Number(postBuildMatch[1]);
      if (Number.isFinite(ms)) pending.rustPostBuildMs = ms;
      continue;
    }

    const setupMatch = /^\[perf\] rust_setup\s+(.+)$/.exec(msg);
    if (setupMatch) {
      pending.rustSetup = parseKvNumbers(setupMatch[1] ?? "");
      continue;
    }

    const readyMatch = /^\[perf\] at_ms=(\d+)\s+shell_ready\s+(.+)$/.exec(msg);
    if (readyMatch) {
      const shellReadyAt = Number(readyMatch[1]);
      if (!Number.isFinite(shellReadyAt)) continue;
      const report = parseShellJson(readyMatch[2] ?? "");
      if (!report) continue; // 坏 JSON：跳过该条，等待下一条合法 shell_ready
      const shell: Record<string, number> = {};
      const storeMs: Record<string, number> = {};
      for (const [k, v] of Object.entries(report)) {
        if (SHELL_CORE_KEYS.has(k)) shell[k] = v;
        else storeMs[k] = v;
      }
      const sample: PerfSample = {
        t0: pending.t0,
        shellReadyAt,
        totalMs: shellReadyAt - pending.t0,
        shell,
        storeMs,
      };
      if (pending.rustPostBuildMs !== undefined) sample.rustPostBuildMs = pending.rustPostBuildMs;
      if (pending.rustSetup !== undefined) sample.rustSetup = pending.rustSetup;
      samples.push(sample);
      pending = null;
    }
  }

  return samples;
}

// ── 字节格式化 ─────────────────────────────────────────────────────────

const BYTE_UNITS = ["B", "KB", "MB", "GB"] as const;

/** 字节数人性化展示：B 取整，KB/MB/GB 保留 1 位小数；非法/负值按 0 B。 */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const name = BYTE_UNITS[unit] ?? "B";
  return unit === 0 ? `${Math.round(value)} ${name}` : `${value.toFixed(1)} ${name}`;
}

// ── 包体构成（bundle_breakdown） ───────────────────────────────────────

export interface BundleItem {
  name: string;
  bytes: number;
}

export interface BundleSummary {
  exe: { path: string; bytes: number };
  resources: { totalBytes: number; items: BundleItem[] };
  appData: { totalBytes: number; items: BundleItem[] };
}

function toFiniteNumber(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function parseBundleSection(raw: unknown): { totalBytes: number; items: BundleItem[] } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { totalBytes: 0, items: [] };
  }
  const obj = raw as Record<string, unknown>;
  const items: BundleItem[] = [];
  if (Array.isArray(obj.items)) {
    for (const entry of obj.items) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.name !== "string") continue;
      items.push({ name: e.name, bytes: toFiniteNumber(e.bytes) });
    }
  }
  return { totalBytes: toFiniteNumber(obj.totalBytes), items };
}

/**
 * 解析 `bundle_breakdown` 返回的 JSON：
 * `{ exePath, exeBytes, resources: { totalBytes, items: [{name,bytes}] }, appData: {...} }`。
 * 非 JSON / 非对象 → null；缺字段按 0 / 空列表容忍。
 */
export function summarizeBundle(json: string): BundleSummary | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  return {
    exe: {
      path: typeof obj.exePath === "string" ? obj.exePath : "",
      bytes: toFiniteNumber(obj.exeBytes),
    },
    resources: parseBundleSection(obj.resources),
    appData: parseBundleSection(obj.appData),
  };
}

// ── 更新清单（check_update） ───────────────────────────────────────────

export interface UpdateCheckFile {
  path: string;
  sha256: string;
  url: string;
}

export interface UpdateCheck {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  notes: string;
  url: string;
  sha256: string;
  /** 增量更新文件清单；仅当清单给出至少一条合法条目时存在。 */
  files?: UpdateCheckFile[];
}

function strOrEmpty(v: unknown): string | null {
  if (v === undefined || v === null) return "";
  return typeof v === "string" ? v : null;
}

/**
 * 解析 `check_update` 返回的 JSON。坏 JSON、非对象、缺 `latestVersion` /
 * `hasUpdate` 或字段类型不符 → null；`notes/url/sha256` 缺省按空串。
 * `files` 仅保留三项均为字符串的条目；过滤后为空则省略该属性。
 */
export function parseUpdateCheck(json: string): UpdateCheck | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.latestVersion !== "string" || obj.latestVersion.trim() === "") return null;
  if (typeof obj.hasUpdate !== "boolean") return null;

  const currentVersion = strOrEmpty(obj.currentVersion);
  const notes = strOrEmpty(obj.notes);
  const url = strOrEmpty(obj.url);
  const sha256 = strOrEmpty(obj.sha256);
  if (currentVersion === null || notes === null || url === null || sha256 === null) return null;

  const files: UpdateCheckFile[] = [];
  if (Array.isArray(obj.files)) {
    for (const entry of obj.files) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      if (
        typeof e.path === "string" &&
        e.path !== "" &&
        typeof e.sha256 === "string" &&
        typeof e.url === "string" &&
        e.url !== ""
      ) {
        files.push({ path: e.path, sha256: e.sha256, url: e.url });
      }
    }
  }

  const result: UpdateCheck = {
    currentVersion,
    latestVersion: obj.latestVersion,
    hasUpdate: obj.hasUpdate,
    notes,
    url,
    sha256,
  };
  if (files.length > 0) result.files = files;
  return result;
}

/** 更新清单地址是否可用：仅接受 http:// 或 https:// 开头（忽略首尾空白与大小写）。 */
export function isUpdateConfigured(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}
