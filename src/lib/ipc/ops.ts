// lib/ipc/ops.ts — 性能诊断 / 可选组件 / 自动更新命令 wrapper
//
// 命令契约见 docs/ops-update-contract.md §1/§2.1（已冻结）：
//   get_app_version() -> String
//   read_log_tail(file, max_bytes?) -> String
//   bundle_breakdown() -> String(JSON)
//   check_update(manifest_url) -> String(JSON)
//   download_update(url, dest, expected_sha256) -> String
//   launch_installer(path) -> String("ok")
//   apply_incremental_update(manifest_url) -> String(JSON)
//   components_status() -> String(JSON)
//   install_component(id, url, sha256) -> String(JSON)
//   ensure_ocr_data() -> String
//
// 除 ensure_ocr_data / get_app_version 等直接返回字符串外，其余 JSON 结果由
// 调用方交给 lib/perf-report 的纯函数解析。

import { invoke } from "@tauri-apps/api/core";

/** 当前应用版本号（Rust 侧 env!("CARGO_PKG_VERSION")）。 */
export function getAppVersion(): Promise<string> {
  return invoke<string>("get_app_version");
}

/**
 * 读取诊断日志尾部（后端仅允许 `chat_errors.log`）。
 * maxBytes 缺省由 Rust 侧取 262144（clamp 到 4096..=2_097_152）。
 */
export function readLogTail(file: string, maxBytes?: number): Promise<string> {
  return invoke<string>("read_log_tail", { file, maxBytes });
}

/** 包体构成 JSON：{ exePath, exeBytes, resources, appData }。 */
export function bundleBreakdown(): Promise<string> {
  return invoke<string>("bundle_breakdown");
}

/** 拉取更新清单并校验，返回 UpdateCheck 同构 JSON。 */
export function checkUpdate(manifestUrl: string): Promise<string> {
  return invoke<string>("check_update", { manifestUrl });
}

/**
 * 下载整包安装器到 `<app_data>/updates/<dest>`（进度走 `update-download-progress` 事件）。
 * 返回最终绝对路径。
 */
export function downloadUpdate(url: string, dest: string, expectedSha256: string): Promise<string> {
  return invoke<string>("download_update", { url, dest, expectedSha256 });
}

/** 运行已下载的安装包（path 必须位于 `<app_data>/updates/` 且为 .exe/.msi）。 */
export function launchInstaller(path: string): Promise<void> {
  // Rust 返回 "ok"；对外统一成 void，调用方不依赖返回值。
  return invoke<string>("launch_installer", { path }).then(() => undefined);
}

/** 应用增量更新（manifest 的 files[]），返回 { updated, skipped, bytes } JSON。 */
export function applyIncrementalUpdate(manifestUrl: string): Promise<string> {
  return invoke<string>("apply_incremental_update", { manifestUrl });
}

/** 可选组件状态 JSON 数组：[{ id, installed, path, bytes, bundled }]。 */
export function componentsStatus(): Promise<string> {
  return invoke<string>("components_status");
}

/** 安装可选组件（进度走 `component-install-progress` 事件），返回最新状态 JSON。 */
export function installComponent(id: string, url: string, sha256: string): Promise<string> {
  return invoke<string>("install_component", { id, url, sha256 });
}

/** 确保 OCR 中文语言包已就绪（缺失时后端按默认源下载），返回 tessdata 目录绝对路径。 */
export function ensureOcrData(): Promise<string> {
  return invoke<string>("ensure_ocr_data");
}
