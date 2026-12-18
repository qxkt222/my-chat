// lib/ipc/plugin.ts — 声明式插件持久化（后端 plugin_* 命令，B5-BE 提供）
//
// 命令契约（冻结）：
//   plugin_list() -> Vec<PluginRecord>
//   plugin_save(record_json: String) -> ()
//   plugin_delete(id: String) -> ()
//
// 后端未就绪时，这些函数会 reject；usePluginStore 捕获后用 localStorage 兜底。
// 这里不做兜底，避免「IPC 层悄悄成功」让调用方误以为已经落库。

import { invoke } from "@tauri-apps/api/core";
import type { PluginRecord } from "@/plugin/schema";

export function pluginList(): Promise<PluginRecord[]> {
  return invoke("plugin_list");
}

/** `record_json` 由前端序列化；command 参数名是 snake_case，invoke 用 camelCase 传。 */
export function pluginSave(record: PluginRecord): Promise<void> {
  return invoke("plugin_save", { recordJson: JSON.stringify(record) });
}

export function pluginDelete(id: string): Promise<void> {
  return invoke("plugin_delete", { id });
}
