// lib/ipc/app.ts — 应用生命周期 / 双模式 / 保护状态命令
//
// 命令契约：
//   restart_app() -> ()                             无参，重启应用（docs/plugin-runtime-contract.md §5）
//   get_app_mode() -> "normal" | "plugin"           （docs/mode-protection-baseline-reports-contract.md §1.2）
//   set_app_mode(mode) -> ()                        校验 normal|plugin；只读保护态下拒绝改为 plugin
//   protection_status() -> string (status.json 原文) （§2.5）

import { invoke } from "@tauri-apps/api/core";

export type AppMode = "normal" | "plugin";

/** 重启应用（不返回：进程会被重启替换）。 */
export function restartApp(): Promise<void> {
  return invoke("restart_app");
}

/** 读取当前应用模式；Rust 返回非 "plugin" 的任何值（含非法值）一律归一为 "normal"。 */
export async function getAppMode(): Promise<AppMode> {
  const raw = await invoke<string>("get_app_mode");
  return raw === "plugin" ? "plugin" : "normal";
}

/** 切换应用模式（持久化到 <app_data>/app_mode.txt）；失败时抛错由调用方处理。 */
export function setAppMode(mode: AppMode): Promise<void> {
  return invoke("set_app_mode", { mode });
}

/** 读取保护状态（<app_data>/protection/status.json 原文，缺失时 Rust 返回默认 JSON）。 */
export function protectionStatus(): Promise<string> {
  return invoke("protection_status");
}
