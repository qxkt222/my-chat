// plugins/types.ts — App Plugin（schemaVersion 2）契约类型（见 docs/plugin-runtime-contract.md §1/§2/§4）
//
// 本文件只放类型，不 import Tauri / store / 任何面板组件，便于纯函数单测。

import type { ComponentType } from "react";

export type TopCategory = "work" | "entertain";

export type ScopeLevel = "global" | "top" | "panel";

/** 通用程度：global=全通用；top=子通用（挂一个总功能）；panel=专用（挂某总功能下的某子功能） */
export interface PluginScope {
  level: ScopeLevel;
  /** level 为 top / panel 时必填 */
  top?: TopCategory;
  /** level 为 panel 时必填：所属子功能（面板）id */
  panel?: string;
}

export interface PluginManifestV2 {
  schemaVersion: 2;
  /** ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$，全局唯一。内置 17 面板沿用原 PanelId */
  id: string;
  name: string; // ≤80
  version: string; // ≤32
  description?: string; // ≤500
  author?: string; // ≤100
  /** 图标名（内置用 lucide 名，映射表见 §3）；也可为单字符/emoji */
  icon?: string;
  /** 总功能归属 */
  category: TopCategory;
  /** 通用程度；缺省 = { level: "top", top: category } */
  scope: PluginScope;
  /** 面板扩展点（可选：纯命令/工具插件可以没有面板） */
  panel?: PanelContribution;
  /** 设置页扩展点 */
  settingsPage?: SettingsPageContribution;
  /** 命令扩展点（命令面板 Ctrl+K） */
  commands?: PluginCommand[];
  /** 模型工具扩展点 */
  tools?: PluginTool[];
  /** 权限声明（§5-2）：词表见 permissions.ts 的 PLUGIN_PERMISSIONS；user 插件强制 */
  permissions?: string[];
  /** 仅 user 插件：入口文件名（缺省 "index.js"） */
  entry?: string;
}

export interface PanelContribution {
  /** 面板 id，缺省 = plugin.id；内置 17 面板必须等于原 PanelId */
  id?: string;
  /** i18n key（内置）；缺省用 manifest.name 原文 */
  labelKey?: string;
  /** 过渡期：现有侧栏 6 组之一（概览/工作/创作/资源/工具/系统），缺省「工具」 */
  group?: "概览" | "工作" | "创作" | "资源" | "工具" | "系统";
  /** 展示用快捷键，如 "Ctrl+1"；全局唯一 */
  shortcut?: string;
  /** 旧 useViewStore 等价视图（仅 chat/team/translate/draw），过渡期保留 */
  legacyView?: "chat" | "translation" | "drawing" | "team";
  /** 是否允许用户停用该面板，缺省 true；内置 `settings` 设 false（系统入口保留，防自锁） */
  disableable?: boolean;
}

export interface SettingsPageContribution {
  /** 设置页 id，全局唯一；缺省 = plugin.id */
  id?: string;
  /** 页签标题 i18n key（内置）或文案 */
  labelKey?: string;
  /** 设置页搜索索引项 */
  searchItems?: { id: string; labelKey: string; keywords?: string[] }[];
}

export interface PluginCommand {
  /** 插件内唯一；对外呈现为 `${pluginId}.${id}` */
  id: string;
  title: string; // 内置用 i18n key，用户插件为文案
  keywords?: string[];
  run(ctx: PluginCommandContext): void | Promise<void>;
}

export interface PluginCommandContext {
  navigate(panelId: string): void;
  notify(message: string): void;
}

/** 插件宿主上下文：命令/工具/activate 收到的完整能力面（按 manifest.permissions 放行）。 */
export interface PluginHostContext extends PluginCommandContext {
  storage: {
    get(key: string): string | null;
    set(key: string, value: string): void;
    remove(key: string): void;
  };
  http: {
    fetch(
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string }
    ): Promise<{ status: number; text: string }>;
  };
  settings: {
    get(key: string): Promise<string>;
    set(key: string, value: string): Promise<void>;
  };
}

export interface PluginTool {
  /** 插件内唯一；全局注册名 `${pluginId}/${name}` */
  name: string;
  description: string;
  /** JSON Schema（object） */
  parameters: Record<string, unknown>;
  execute(args: unknown, ctx?: PluginCommandContext): Promise<string>;
}

// ── 运行时记录类型（§2 / §3）──────────────────────────────

export type PluginSource = "builtin" | "user";

export type PluginStatus = "idle" | "loading" | "active" | "failed" | "pending-restart";

/** 内置插件记录：manifest 只放数据，入口由代码以 lazy loader 提供 */
export interface BuiltinPlugin {
  /**
   * 插件来源；缺省 = "builtin"。
   * builtin：manifest 与组件随应用编译，冷启动不 import 组件（契约 §3）；
   * user：外部目录插件，冷启动按启用表动态 import 入口。
   */
  source?: PluginSource;
  manifest: PluginManifestV2;
  loadPanel?: () => Promise<{ default: ComponentType }>;
  loadSettingsPage?: () => Promise<{ default: ComponentType }>;
  /** 运行时命令（user 插件入口 JS 导出；内置为 undefined → 回退 manifest.commands） */
  commands?: PluginCommand[];
  /** 运行时工具（user 插件入口 JS 导出；内置为 undefined → 回退 manifest.tools） */
  tools?: PluginTool[];
  /** user 插件激活钩子：导入入口模块并填充 loaders/commands/tools，再调模块 activate(ctx) */
  activate?: () => Promise<void>;
}
