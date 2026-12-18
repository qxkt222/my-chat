// plugin/types.ts — Plugin type definitions

import type { Message } from "@/types";
import type { DeclarativePluginManifest, PluginCapability } from "./schema";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
}

export interface PluginHooks {
  /** Transform user message before sending to AI */
  beforeSend?: (content: string, context: PluginContext) => string;
  /** Transform AI response before displaying */
  afterResponse?: (content: string, context: PluginContext) => string;
  /** Handle a custom command — return null to indicate "not handled" */
  onCommand?: (cmd: string, args: string, context: PluginContext) => Promise<string | null>;
  /** Called when plugin is activated */
  onActivate?: (context: PluginContext) => void;
  /** Called when plugin is deactivated */
  onDeactivate?: () => void;
}

export interface PluginContext {
  pluginId: string;
  /** Show toast notification */
  notify: (message: string) => void;
  /** Get current conversation context */
  getConversationMessages: () => Message[];
}

/** 声明式插件暴露给 UI 的提示词模板 */
export interface PluginPromptTemplate {
  id: string;
  label: string;
  template: string;
}

export interface ChatPlugin {
  manifest: PluginManifest;
  hooks: PluginHooks;
  enabled: boolean;
  /** 声明式插件携带的提示词模板（内置插件可留空） */
  prompts?: PluginPromptTemplate[];
  /** 能力标签，供插件列表展示；缺省时由调用方按 hooks 推导 */
  capabilities?: PluginCapability[];
  /** 来源：内置（代码注册）或已安装（声明式 JSON） */
  source?: "builtin" | "installed";
  /** 声明式插件的原始清单；内置插件没有这一项 */
  declarative?: DeclarativePluginManifest;
}

export interface PluginAPI {
  activate(pluginId: string): void;
  deactivate(pluginId: string): void;
  remove(pluginId: string): void;
  getPlugin(id: string): ChatPlugin | undefined;
  listPlugins(): ChatPlugin[];
  executeBeforeSend(content: string): string;
  executeAfterResponse(content: string): string;
  /** Dispatch a slash command (e.g. "/search foo") to enabled plugins. Returns the first non-null result. */
  executeCommand(cmd: string, args: string): Promise<string | null>;
}
