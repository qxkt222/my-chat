// 启动耗时埋点（阶段 0，只测量不改行为）。
//
// 设计约束：
//   - 首帧前只写内存，不发 IPC（避免上报本身拖慢启动）；
//   - flushPerf() 只上报一次（模块级去重，StrictMode 下 effect 双跑也只发一条）；
//   - 不依赖 @/lib/tauri（多个测试整模块 mock 它时没有 logDiag），直连 ./ipc/diag；
//   - 任何失败都静默：埋点绝不能影响启动。
//
// 时间口径：所有以 _ms 结尾且代表「时刻」的字段都是 performance.now() 绝对值
// （原点 = 导航开始）；`bootstrap_ms` 与各 `<store>_ms` 是耗时（差值）。
import { logDiag } from "./ipc/diag";

/**
 * App.tsx bootstrap 里 Promise.all 的 14 个计时项（顺序与 App.tsx 一致）：
 * 11 个 store（plugin=legacy，plugins=App Plugin 运行时）+ 阶段 2 新增的
 * `app_mode`（双模式）/ `report_config`（报告配置）/ `protection`（保护状态检查）。
 */
export const PERF_STORES = [
  "settings",
  "conversation",
  "skill",
  "knowledge",
  "adapter",
  "memory",
  "character",
  "translate",
  "llama",
  "plugin",
  "plugins",
  "app_mode",
  "report_config",
  "protection",
] as const;

export type PerfStore = (typeof PERF_STORES)[number];

export interface PerfReport {
  /** flush 时刻的 performance.now() */
  nav_ms: number;
  /** perf.ts 模块求值时刻（≈ navigation start） */
  page_eval_ms: number;
  /** App 首次 useEffect 时刻 */
  react_mount_ms: number;
  /** bootstrap 起止时刻与耗时 */
  bootstrap_start_ms: number;
  bootstrap_end_ms: number;
  bootstrap_ms: number;
  /** loading=false 后第一帧（无 rAF 环境降级为同步）时刻 */
  first_frame_ms: number;
  [key: string]: number;
}

const marks = new Map<string, number>();
const durations = new Map<string, number>();
let flushed = false;

function now(): number {
  return performance.now();
}

function roundMs(v: number): number {
  return Math.round(v * 100) / 100;
}

function recordPerf(name: string, ms: number): void {
  // 首次为准：StrictMode 下 effect 双跑时保留第一次的读数。
  if (!durations.has(name)) durations.set(name, roundMs(ms));
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/** 清空全部埋点状态（测试用）。 */
export function resetPerf(): void {
  marks.clear();
  durations.clear();
  flushed = false;
  marks.set("page_eval", now());
}

/** 记录一个绝对时刻 mark；同名只保留第一次。 */
export function markPerf(name: string): number {
  const at = now();
  if (!marks.has(name)) marks.set(name, at);
  return at;
}

/**
 * 给 fn 计时并写入以 name 为 key 的耗时；同步返回值/异常与 Promise 语义不变。
 * Promise 在 settle 时记时（失败也记）；同名只保留第一次。
 */
export function measurePerf<T>(name: string, fn: () => T): T {
  const start = now();
  let result: T;
  try {
    result = fn();
  } catch (e: unknown) {
    recordPerf(name, now() - start);
    throw e;
  }
  if (isPromiseLike(result)) {
    const tracked = Promise.resolve(result).finally(() => {
      recordPerf(name, now() - start);
    });
    return tracked as unknown as T;
  }
  recordPerf(name, now() - start);
  return result;
}

/**
 * 组装启动报告并发一条 `[perf] shell_ready {json}` 诊断；只发一次。
 * 已发过返回 null。上报失败静默。
 */
export function flushPerf(): PerfReport | null {
  if (flushed) return null;
  flushed = true;
  const at = now();
  const markOf = (name: string): number => roundMs(marks.get(name) ?? 0);
  const bootStart = marks.get("bootstrap_start");
  const bootEnd = marks.get("bootstrap_end");
  const report: PerfReport = {
    nav_ms: roundMs(at),
    page_eval_ms: markOf("page_eval"),
    react_mount_ms: markOf("react_mount"),
    bootstrap_start_ms: markOf("bootstrap_start"),
    bootstrap_end_ms: markOf("bootstrap_end"),
    bootstrap_ms:
      bootStart !== undefined && bootEnd !== undefined ? roundMs(bootEnd - bootStart) : 0,
    first_frame_ms: markOf("shell_first_frame"),
  };
  for (const store of PERF_STORES) {
    report[`${store}_ms`] = roundMs(durations.get(store) ?? 0);
  }
  try {
    logDiag(`[perf] shell_ready ${JSON.stringify(report)}`);
  } catch {
    // 有意静默：埋点上报失败不能影响启动。
  }
  return report;
}

// 模块求值即记 page_eval：main.tsx 第一行 import 本模块，先于 App/stores 求值。
marks.set("page_eval", now());
