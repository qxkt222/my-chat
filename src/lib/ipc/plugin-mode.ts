// lib/ipc/plugin-mode.ts — 插件模式改动暂存 / 快照 / 回滚命令
//
// 命令契约（docs/mode-protection-baseline-reports-contract.md §3.1）：
//   plugin_stage_write(path, content) -> string (JSON 改动记录)
//   plugin_accept_change(id) -> string (目标 path)
//   plugin_reject_change(id) -> ()
//   plugin_list_changes() -> string (JSON 数组串，按 time 降序)
//   plugin_rollback_change(id) -> ()

import { invoke } from "@tauri-apps/api/core";

/** 暂存一次写入改动（快照原文件 + 返回待审改动记录 JSON），不落盘目标文件。 */
export function pluginStageWrite(path: string, content: string): Promise<string> {
  return invoke("plugin_stage_write", { path, content });
}
/** 接受暂存改动：写入目标文件并归档到改动记录。返回目标 path。 */
export function pluginAcceptChange(id: string): Promise<string> {
  return invoke("plugin_accept_change", { id });
}
/** 拒绝暂存改动：恢复快照（或删除新建文件）并清掉暂存。 */
export function pluginRejectChange(id: string): Promise<void> {
  return invoke("plugin_reject_change", { id });
}
/** 列出已接受的改动记录（JSON 数组串）。 */
export function pluginListChanges(): Promise<string> {
  return invoke("plugin_list_changes");
}
/** 一键回滚某条改动记录（按快照恢复原状态）。 */
export function pluginRollbackChange(id: string): Promise<void> {
  return invoke("plugin_rollback_change", { id });
}
