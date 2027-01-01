// app/onboarding/providers-reload.ts — 迁移完成后让内核 `providers` 域从磁盘重载（W8-fix2 / W8 accept-3 §5-1）。
//
// 为什么：Rust 监管器在应用启动时就拉起了内核（generation=1），早于首启迁移写入 `mychat_models.json`；
// 内核的 `kernel-providers` 只在域打开时跑一次 legacy 自动导入/桥注册，于是同一会话内迁移完成后
// 模型选择器为空、迁移会话不可续轮，且迁移前的空快照可能被后续写入整份回写覆盖迁移来的 models 记录。
// 迁移 `complete` 时调用 `providers/reload`：插件关闭并从磁盘重开 `mychat_models` 域 → 自动导入旧模型
// 路由 + 注册 Legacy 桥 → 发 `kernel.configChanged{reason:'providers'}`（Rust 重编译 overlay + 计划内
// 重启 → 下一代即生效）。幂等：已导入（routes 非空）或无旧模型时不发事件、不重启。
// 数据面只经 KernelClient（PanelProps.kernel / runtime.client），不 fetch / 不 invoke。
import { KERNEL_LOCAL_CODES, KernelRpcError, isJsonObject, type KernelClient } from "@/kernel";

/** `providers/reload` 的返回（docs/models-contract.md §1.3 / §5）。 */
export interface ProvidersReloadResult {
  reloaded: boolean;
  /** FR-MODEL-1 自动导入创建的路由 id（无导入为空数组）。 */
  imported: string[];
  /** true = 已发 `kernel.configChanged{reason:'providers'}`，内核将计划内重启。 */
  restartRequired: boolean;
  models?: number;
  routes?: number;
  defaults?: number;
}

export interface ReloadProvidersOptions {
  /** 等内核 ready / 等重启后新一代 ready 的超时（默认 30s，与 kernel gateway 一致）。 */
  timeoutMs?: number;
}

function normalizeReloadResult(raw: unknown): ProvidersReloadResult | null {
  if (!isJsonObject(raw) || raw["reloaded"] !== true) return null;
  const importedRaw = raw["imported"];
  if (!Array.isArray(importedRaw) || !importedRaw.every((item) => typeof item === "string"))
    return null;
  if (typeof raw["restartRequired"] !== "boolean") return null;
  const result: ProvidersReloadResult = {
    reloaded: true,
    imported: importedRaw as string[],
    restartRequired: raw["restartRequired"],
  };
  for (const key of ["models", "routes", "defaults"] as const) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value)) result[key] = value;
  }
  return result;
}

/** 内核可用（ready，或延迟略高但连通的 degraded）。 */
function isReady(client: KernelClient): boolean {
  const state = client.status().state;
  return state === "ready" || state === "degraded";
}

function waitFor(
  client: KernelClient,
  predicate: () => boolean,
  timeoutMs: number,
  timeoutMessage: string
): Promise<void> {
  if (predicate()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      fn();
    };
    const unsubscribe = client.subscribeStatus((status) => {
      if (predicate()) finish(resolve);
      else if (status.state === "down") {
        finish(() => reject(new KernelRpcError(KERNEL_LOCAL_CODES.notReady, "kernel is down")));
      }
    });
    const timer = setTimeout(() => {
      finish(() => reject(new KernelRpcError(KERNEL_LOCAL_CODES.timeout, timeoutMessage)));
    }, timeoutMs);
  });
}

/**
 * 迁移完成后（同一内核会话、不重启应用）调用：
 *  1. 等内核 ready（迁移期间内核已由 Rust 监管器启动为 gen1）；
 *  2. `providers/reload`：域从磁盘重开 → 自动导入旧模型路由 + 注册 Legacy 桥（导入时已发 configChanged）；
 *  3. 若 `restartRequired` → 等下一代 ready（Rust 重编译 overlay + 计划内重启，gen2 起导入路由可用）。
 *
 * 计划内重启可能抢在 `providers/reload` 的 HTTP 响应之前杀掉 gen1（事件在响应前发出）：此时 RPC 抛
 * 传输类错误。处理：等内核重新 ready 后幂等重试一次（第一次已成功时第二次只重开域、返回 imported:[]）。
 * 真正的失败（如 `providers/storage-unavailable`）在重试后仍上抛，由调用方可见地记录/呈现。
 */
export async function reloadProvidersAfterMigration(
  client: KernelClient,
  opts: ReloadProvidersOptions = {}
): Promise<ProvidersReloadResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const ready = (): Promise<void> =>
    waitFor(client, () => isReady(client), timeoutMs, "providers reload: kernel is not ready");
  await ready();
  const before = client.status().generation;
  let raw: unknown;
  try {
    raw = await client.rpc<unknown>("providers", "reload", {});
  } catch {
    // gen1 可能在响应送达前被计划内重启杀掉：等内核重新 ready 后再幂等重试一次。
    await ready();
    raw = await client.rpc<unknown>("providers", "reload", {});
  }
  const result = normalizeReloadResult(raw);
  if (result === null) {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "providers/reload: unexpected result");
  }
  if (result.restartRequired && client.status().generation <= before) {
    await waitFor(
      client,
      () => isReady(client) && client.status().generation > before,
      timeoutMs,
      "providers reload: kernel did not come back ready after restart"
    );
  }
  return result;
}
