// lib/updater.ts — 自动更新配置 / 检查 / 进度事件封装（docs/ops-update-contract.md §2.4）
//
// 设置键（与 dbGetSetting / dbSaveSetting 字面量成对，audit 设置键配对要求）：
//   update_manifest_url  更新清单地址（默认空串）
//   update_auto_check    "1" / "0"（默认 "0"）
//
// 实际下载 / 安装 / 增量更新由页面直接调用 lib/ipc/ops 的命令，进度事件经
// 这里的 subscribe* 包装成回调；不引入 tauri-plugin-updater。

import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { dbGetSetting, dbSaveSetting } from "@/lib/ipc/db";
import { logDiag } from "@/lib/ipc/diag";
import { checkUpdate } from "@/lib/ipc/ops";
import { isUpdateConfigured, parseUpdateCheck, type UpdateCheck } from "./perf-report";
import { showToast } from "@/components/ui/Toast";
import { t } from "@/lib/i18n";

export type { UpdateCheck } from "./perf-report";

export interface UpdateConfig {
  manifestUrl: string;
  autoCheck: boolean;
}

/** `update-download-progress` 事件载荷（total 未知时为 0）。 */
export interface DownloadProgress {
  percent: number;
  bytes: number;
  total: number;
}

/** `component-install-progress` 事件载荷。 */
export interface ComponentProgress extends DownloadProgress {
  id: string;
}

/** `update-incremental-progress` 事件载荷。 */
export interface IncrementalProgress {
  done: number;
  total: number;
  current: string;
}

/** 诊断出口自身失败也必须静默（不能反过来打断启动流程）。 */
function safeLogDiag(message: string): void {
  try {
    logDiag(message);
  } catch {
    /* 有意静默：日志出口失败不能再影响调用方 */
  }
}

/** 读取更新配置；单个键读取失败按默认值（空地址 / 不自动检查）。 */
export async function loadUpdateConfig(): Promise<UpdateConfig> {
  let manifestUrl = "";
  let autoCheck = false;
  try {
    manifestUrl = (await dbGetSetting("update_manifest_url")) || "";
  } catch {
    /* ignore */
  }
  try {
    const raw = (await dbGetSetting("update_auto_check")) || "0";
    autoCheck = raw === "1";
  } catch {
    /* ignore */
  }
  return { manifestUrl, autoCheck };
}

/** 保存更新配置（autoCheck 存为 "1" / "0"）。 */
export async function saveUpdateConfig(cfg: UpdateConfig): Promise<void> {
  await dbSaveSetting("update_manifest_url", cfg.manifestUrl.trim());
  await dbSaveSetting("update_auto_check", cfg.autoCheck ? "1" : "0");
}

/**
 * 检查更新：校验地址 → 调 `check_update` → 解析返回 JSON。
 * 地址非法 / 命令失败 / 清单格式无效都会抛错（由页面展示 toast）。
 */
export async function checkForUpdate(url: string): Promise<UpdateCheck> {
  const trimmed = url.trim();
  if (!isUpdateConfigured(trimmed)) {
    throw new Error("更新地址必须以 http:// 或 https:// 开头");
  }
  const raw = await checkUpdate(trimmed);
  const parsed = parseUpdateCheck(raw);
  if (!parsed) throw new Error("更新清单格式无效");
  return parsed;
}

/**
 * 启动空闲时调用：仅在配置了自动检查且地址合法时检查。
 * 发现更新弹 info toast；任何失败静默（只记诊断，不打扰用户）。
 */
export async function maybeAutoCheckUpdate(): Promise<void> {
  try {
    const { manifestUrl, autoCheck } = await loadUpdateConfig();
    if (!autoCheck || !isUpdateConfigured(manifestUrl)) return;
    const result = await checkForUpdate(manifestUrl);
    if (result.hasUpdate) {
      showToast("info", t("performance.update.found", { version: result.latestVersion }));
    }
  } catch (e: unknown) {
    safeLogDiag(`maybeAutoCheckUpdate failed: ${String(e)}`);
  }
}

/** 订阅整包下载进度；返回取消订阅函数。 */
export function subscribeDownloadProgress(
  cb: (progress: DownloadProgress) => void
): Promise<UnlistenFn> {
  return listen<DownloadProgress>("update-download-progress", (event) => cb(event.payload));
}

/** 订阅组件安装进度；返回取消订阅函数。 */
export function subscribeComponentProgress(
  cb: (progress: ComponentProgress) => void
): Promise<UnlistenFn> {
  return listen<ComponentProgress>("component-install-progress", (event) => cb(event.payload));
}

/** 订阅增量更新进度；返回取消订阅函数。 */
export function subscribeIncrementalProgress(
  cb: (progress: IncrementalProgress) => void
): Promise<UnlistenFn> {
  return listen<IncrementalProgress>("update-incremental-progress", (event) => cb(event.payload));
}
