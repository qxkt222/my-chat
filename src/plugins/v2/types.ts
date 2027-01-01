// plugins/v2/types.ts — App Plugin（schemaVersion 2，旧 `.mychat-plugin`）契约类型（移植自 9ebddc2 src/plugins/types.ts）。
// 只放类型；导入自 0.5.0 旧契约 docs/plugin-runtime-contract.md §1/§2/§4。

import type { ComponentType } from "react";

export type TopCategory = "work" | "entertain";

export type ScopeLevel = "global" | "top" | "panel";

/** 通用程度：global=全通用；top=子通用；panel=专用（挂某面板）。 */
export interface PluginScope {
  level: ScopeLevel;
  /** level 为 top / panel 时必填 */
  top?: TopCategory;
  /** level 为 panel 时必填：所属子功能（面板）id */
  panel?: string;
}

export interface PluginManifestV2 {
  schemaVersion: 2;
  /** ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ */
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  icon?: string;
  category: TopCategory;
  scope: PluginScope;
  panel?: PanelContribution;
  settingsPage?: SettingsPageContribution;
  commands?: PluginCommand[];
  tools?: PluginTool[];
  permissions?: string[];
  /** 仅 user 插件：入口文件名（缺省 "index.js"） */
  entry?: string;
}

export interface PanelContribution {
  id?: string;
  labelKey?: string;
  /** 旧侧栏 6 组之一（概览/工作/创作/资源/工具/系统），缺省「工具」 */
  group?: "概览" | "工作" | "创作" | "资源" | "工具" | "系统";
  shortcut?: string;
  /** 旧视图（仅 chat/team/translate/draw），新壳 v2ToV3 丢弃 */
  legacyView?: "chat" | "translation" | "drawing" | "team";
  disableable?: boolean;
}

export interface SettingsPageContribution {
  id?: string;
  labelKey?: string;
  searchItems?: { id: string; labelKey: string; keywords?: string[] }[];
}

export interface PluginCommand {
  id: string;
  title: string;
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
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute(args: unknown, ctx?: PluginCommandContext): Promise<string>;
}

export type PluginSource = "builtin" | "user";

export type PluginStatus = "idle" | "loading" | "active" | "failed" | "pending-restart";

/** 运行时装载的 v2 插件记录（user 外部插件）。 */
export interface V2PluginRecord {
  source: "user";
  manifest: PluginManifestV2 & { entry: string };
  dir: string;
  entryPath: string;
  status: PluginStatus;
  error?: string | undefined;
  loadPanel?: (() => Promise<{ default: ComponentType }>) | undefined;
  loadSettingsPage?: (() => Promise<{ default: ComponentType }>) | undefined;
  commands?: PluginCommand[];
  tools?: PluginTool[];
}

/** 入口模块形态（入口 JS 的导出；`window.__MYCHAT_PLUGIN_RUNTIME__` = {React, h} 在主窗口兼容路径提供）。 */
export interface UserPluginModule {
  loadPanel?: () => unknown | Promise<unknown>;
  loadSettingsPage?: () => unknown | Promise<unknown>;
  commands?: PluginCommand[];
  tools?: PluginTool[];
  activate?: (ctx: PluginHostContext) => void | Promise<void>;
  default?: unknown;
}

/** 最小 localStorage 面（测试注入内存实现）。 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
