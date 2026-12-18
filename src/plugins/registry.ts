// plugins/registry.ts — 内置插件注册表
//
// 只存 manifest + lazy loader 函数，**不直接 import 任何面板组件**（契约 §7 禁止循环依赖）。
// 派生查询供路由/设置/命令面板/工具注册等消费方使用。
// 注册表变更（注册/反注册/重置）会递增版本号并通知订阅者（routes.ts 据此原地重建派生表）。

import type { BuiltinPlugin, PluginCommand, PluginStatus, PluginTool } from "./types";

const registry = new Map<string, BuiltinPlugin>();

/** 注册表版本号：每次变更（registerBuiltin / unregisterPlugin / resetRegistry）递增。 */
let version = 0;

const listeners = new Set<() => void>();

function bump(): void {
  version += 1;
  for (const listener of [...listeners]) {
    listener();
  }
}

/** 订阅注册表变更；返回退订函数。 */
export function subscribeRegistry(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 当前注册表版本（useSyncExternalStore 快照）。 */
export function getRegistryVersion(): number {
  return version;
}

/** 运行时切片：设置页 / 命令面板 / 模型工具共用的「可用」判定输入。 */
export interface PluginRuntimeSnapshot {
  enabled: Record<string, boolean>;
  status: Record<string, PluginStatus>;
}

/**
 * 纯函数：插件当前是否可用 = enabled !== false 且 status 不是 failed / pending-restart。
 * 与 router/routes.ts 的 isPanelAvailableWith 同语义；本模块不 import store，避免循环依赖。
 */
export function isPluginAvailableWith(pluginId: string, runtime: PluginRuntimeSnapshot): boolean {
  if (runtime.enabled[pluginId] === false) return false;
  const status = runtime.status[pluginId] ?? "idle";
  return status !== "failed" && status !== "pending-restart";
}

export interface RegisterOptions {
  replace?: boolean;
}

/** 注册插件；重复 id 默认抛错，显式 replace 时覆盖 */
export function registerBuiltin(plugin: BuiltinPlugin, opts?: RegisterOptions): void {
  const id = plugin.manifest.id;
  if (!id) throw new Error("registerBuiltin: manifest.id 不能为空");
  if (registry.has(id) && !opts?.replace) {
    throw new Error(`registerBuiltin: 插件 id 重复：${id}`);
  }
  registry.set(id, plugin);
  bump();
}

/** 反注册指定插件；不存在返回 false。 */
export function unregisterPlugin(id: string): boolean {
  if (!registry.has(id)) return false;
  registry.delete(id);
  bump();
  return true;
}

/** 清空注册表（测试用） */
export function resetRegistry(): void {
  registry.clear();
  bump();
}

export function listPlugins(): BuiltinPlugin[] {
  return [...registry.values()];
}

export function getPlugin(id: string): BuiltinPlugin | undefined {
  return registry.get(id);
}

export function listPanelPlugins(): BuiltinPlugin[] {
  return listPlugins().filter((p) => p.manifest.panel !== undefined);
}

export function listSettingsPagePlugins(): BuiltinPlugin[] {
  return listPlugins().filter((p) => p.manifest.settingsPage !== undefined);
}

/** 命令清单：优先运行时字段（user 插件入口 JS 导出），缺省回退 manifest.commands。 */
export function listCommands(): { pluginId: string; command: PluginCommand }[] {
  const out: { pluginId: string; command: PluginCommand }[] = [];
  for (const plugin of registry.values()) {
    const commands = plugin.commands ?? plugin.manifest.commands ?? [];
    for (const command of commands) {
      out.push({ pluginId: plugin.manifest.id, command });
    }
  }
  return out;
}

/** 工具清单：优先运行时字段（user 插件入口 JS 导出），缺省回退 manifest.tools。 */
export function listTools(): { pluginId: string; tool: PluginTool }[] {
  const out: { pluginId: string; tool: PluginTool }[] = [];
  for (const plugin of registry.values()) {
    const tools = plugin.tools ?? plugin.manifest.tools ?? [];
    for (const tool of tools) {
      out.push({ pluginId: plugin.manifest.id, tool });
    }
  }
  return out;
}

/** 按面板 id 找所属插件（panel.id 缺省 = plugin.id） */
export function findPanelOwner(panelId: string): BuiltinPlugin | undefined {
  for (const plugin of registry.values()) {
    if (plugin.manifest.panel === undefined) continue;
    if ((plugin.manifest.panel.id ?? plugin.manifest.id) === panelId) return plugin;
  }
  return undefined;
}
