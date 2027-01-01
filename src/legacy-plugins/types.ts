// legacy-plugins/types.ts — legacy 声明式聊天插件（v1）运行时类型（移植自 9ebddc2 src/plugin/types.ts）。
// 注意：这里的 "Plugin" 与 App Plugin v2/v3 不同轨——它没有 UI/代码，只有被解释器执行的声明或内置钩子。

import type { DeclarativePluginManifest, PluginCapability } from "./schema";

/** 会话消息最小形状（旧 `@/types` Message 的子集；聊天管线传入时结构兼容）。 */
export interface ConversationMessage {
  role: "user" | "assistant" | "system" | (string & {});
  content: string;
  model?: string | null;
}

export interface PluginManifestV1 {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
}

export interface PluginContext {
  pluginId: string;
  /** 提示消息（管线注入；面板里接到 toast）。 */
  notify: (message: string) => void;
  /** 当前会话消息（命令模板变量 / 翻译 / 总结用）。 */
  getConversationMessages: () => ConversationMessage[];
}

export interface PluginHooks {
  /** 发送前变换用户消息（返回新文本）。 */
  beforeSend?: (content: string, context: PluginContext) => string;
  /** 回复展示前变换（展示层，不改日志）。 */
  afterResponse?: (content: string, context: PluginContext) => string;
  /** 处理 slash 命令；返回 null 表示不是本插件的命令。 */
  onCommand?: (
    cmd: string,
    args: string,
    context: PluginContext,
    bridge: LegacyCapabilityBridge
  ) => Promise<string | null>;
  onActivate?: (context: PluginContext) => void;
  onDeactivate?: () => void;
}

export interface PluginPromptTemplate {
  id: string;
  label: string;
  template: string;
}

export interface SlashCommandInfo {
  cmd: string;
  plugin: string;
  usage: string;
  description: string;
}

/** 新壳能力桥（内置 8 个 legacy 插件的命令映射到新内核/宿主能力；测试可注入桩）。 */
export interface LegacyCapabilityBridge {
  /** `/translate` → kernel `translate/translate`（targetLang: en | zh）。 */
  translateText(text: string, targetLang: "en" | "zh"): Promise<string>;
  /** `/search` → kernel `searchWeb/search`（返回格式化 markdown 文本）。 */
  webSearch(query: string): Promise<string>;
  /** `/summarize` → 辅助模型摘要（kernel `notes/aiAction` action=summarize；不落笔记）。 */
  summarize(transcript: string): Promise<string>;
  /** `/image` → kernel `media/imageGenerate`（返回 `http://mcmedia.localhost/files/<relPath>` 列表）。 */
  generateImage(prompt: string): Promise<string[]>;
  /** `/speak` → SAPI TTS（host.voice.ttsSpeak / kernel `runtimes/ttsSpeak`）。 */
  speak(text: string): Promise<void>;
  /** 通知（toast / host.notify）。 */
  notify(message: string): void;
}

export interface ChatPlugin {
  manifest: PluginManifestV1;
  hooks: PluginHooks;
  enabled: boolean;
  /** 声明式插件携带的提示词模板（内置插件可留空）。 */
  prompts?: PluginPromptTemplate[];
  capabilities?: PluginCapability[];
  /** 来源：内置（代码注册）或已安装（声明式 JSON）。 */
  source?: "builtin" | "installed";
  /** 声明式插件的原始清单；内置插件没有这一项。 */
  declarative?: DeclarativePluginManifest;
  /** slash 命令元数据（`/` 提示条用；内置插件声明，声明式插件由 commands 派生）。 */
  commands?: SlashCommandInfo[];
}
