// plugins/tool-runner.ts — 模型工具扩展点（契约 §4.4）
//
// 职责：
//   · listEnabledPluginTools(): 只列出「启用且未失败/待重启」插件的工具；
//   · callPluginTool(fullName, args): fullName = `<pluginId>/<tool>`，找不到/未启用抛 Error；
//   · parsePluginToolRef(raw): 解析技能 tools_json 中的 `plugin/<pluginId>/<tool> [json args]`。
//
// 依赖方向：registry + usePluginRuntimeStore（store 只 import registry，无循环）。

import { getPlugin, isPluginAvailableWith, listTools } from "./registry";
import { buildPluginHostContext } from "./permissions";
import type { PluginTool } from "./types";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";

function currentRuntime() {
  const state = usePluginRuntimeStore.getState();
  return { enabled: state.enabled, status: state.status };
}

/** 启用且状态不是 failed / pending-restart 的插件工具清单（保持注册顺序）。 */
export function listEnabledPluginTools(): { pluginId: string; tool: PluginTool }[] {
  const runtime = currentRuntime();
  return listTools().filter(({ pluginId }) => isPluginAvailableWith(pluginId, runtime));
}

function splitToolName(fullName: string): { pluginId: string; toolName: string } | null {
  const text = fullName.trim();
  const slash = text.indexOf("/");
  if (slash <= 0 || slash === text.length - 1) return null;
  const pluginId = text.slice(0, slash);
  const toolName = text.slice(slash + 1);
  if (!pluginId || !toolName || toolName.includes("/")) return null;
  return { pluginId, toolName };
}

/**
 * 调用插件工具。`fullName` 形如 `<pluginId>/<tool>`。
 * 找不到插件 / 未启用 / 状态失败 / 找不到工具 / 工具名非法均抛 Error；
 * `tool.execute` 自身抛错原样向上传播。
 */
export async function callPluginTool(fullName: string, args: unknown): Promise<string> {
  const parsed = splitToolName(fullName);
  if (parsed === null) {
    throw new Error(`无效的插件工具名：${fullName}`);
  }
  const { pluginId, toolName } = parsed;

  const plugin = getPlugin(pluginId);
  if (plugin === undefined) {
    throw new Error(`插件未找到：${pluginId}`);
  }
  if (!isPluginAvailableWith(pluginId, currentRuntime())) {
    throw new Error(`插件未启用：${pluginId}`);
  }
  const tool = (plugin.tools ?? plugin.manifest.tools ?? []).find((t) => t.name === toolName);
  if (tool === undefined) {
    throw new Error(`工具未找到：${fullName}`);
  }
  // 权限上下文：user 插件（非 builtin）按 manifest.permissions 强制；内置不受限。
  const ctx = buildPluginHostContext(plugin.manifest, {
    enforce: (plugin.source ?? "builtin") !== "builtin",
  });
  return await tool.execute(args, ctx);
}

export const PLUGIN_TOOL_PREFIX = "plugin/";

export type ParsedPluginToolRef =
  { ok: true; fullName: string; args: unknown } | { ok: false; error: string };

/**
 * 解析技能 tools_json 里的插件工具引用：
 *   `plugin/<pluginId>/<tool>` 或 `plugin/<pluginId>/<tool> {"a":1}`（空白后接 JSON 参数）。
 * 非 `plugin/` 开头 → null（调用方按原 MCP 路径处理）；
 * 格式错误 / JSON 非法 → { ok:false, error }（调用方写「调用失败」但不中断发送）。
 */
export function parsePluginToolRef(raw: string): ParsedPluginToolRef | null {
  const text = raw.trim();
  if (!text.startsWith(PLUGIN_TOOL_PREFIX)) return null;
  const rest = text.slice(PLUGIN_TOOL_PREFIX.length);
  const ws = rest.search(/\s/);
  const head = ws === -1 ? rest : rest.slice(0, ws);
  const argText = ws === -1 ? "" : rest.slice(ws).trim();
  const parts = head.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: `无效的插件工具引用：${raw.trim()}` };
  }
  let args: unknown = {};
  if (argText !== "") {
    try {
      args = JSON.parse(argText);
    } catch (e) {
      return {
        ok: false,
        error: `参数 JSON 解析失败：${e instanceof Error ? e.message : String(e)}`,
      };
    }
  }
  return { ok: true, fullName: `${parts[0]}/${parts[1]}`, args };
}
