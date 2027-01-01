// legacy-plugins/interpreter.ts — 把声明式 JSON 解释成 ChatPlugin 接口（移植自 9ebddc2 src/plugin/interpreter.ts）。
//
// 能力映射（冻结格式）：
//   commands   → hooks.onCommand      模板渲染后作为命令结果返回
//   transforms → hooks.beforeSend / afterResponse   正则替换，stage 缺省 both
//   prompts    → plugin.prompts       模板（复制/插入用）
//   http       → 见 ./http.ts         受限 fetch（https + 显式授权）
// 不做任何 eval / new Function：模板只做 `{{var}}` 字符串替换，transforms 只编译校验器已确认合法的正则。

import {
  pluginCapabilities,
  type DeclarativePluginManifest,
  type DeclarativeTransform,
  type PluginCapability,
  type PluginRecord,
} from "./schema";
import type {
  ChatPlugin,
  ConversationMessage,
  PluginContext,
  PluginHooks,
  PluginPromptTemplate,
  SlashCommandInfo,
} from "./types";

const TEMPLATE_RE = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;
const DEFAULT_CONVERSATION_LIMIT = 12_000;

/** 用 `{{name}}` 变量替换模板；未知变量原样保留。 */
export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(TEMPLATE_RE, (whole: string, key: string) => {
    const value = vars[key];
    return value === undefined ? whole : value;
  });
}

function roleLabel(role: string): string {
  if (role === "user") return "用户";
  if (role === "assistant") return "AI";
  return "系统";
}

/** 会话转录。超长时保留最近的部分，避免把模板撑爆。 */
export function buildConversationText(
  messages: ConversationMessage[],
  maxChars = DEFAULT_CONVERSATION_LIMIT
): string {
  const text = messages
    .map((m) => `${roleLabel(m.role)}${m.model ? `(${m.model})` : ""}：\n${m.content}`)
    .join("\n\n---\n\n");
  if (text.length <= maxChars) return text;
  return text.slice(text.length - maxChars);
}

function lastContent(messages: ConversationMessage[], role: string): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message && message.role === role) return message.content;
  }
  return "";
}

function lastAnyContent(messages: ConversationMessage[]): string {
  const last = messages[messages.length - 1];
  return last ? last.content : "";
}

/** 命令模板可用的变量集合。 */
export function buildTemplateVars(ctx: PluginContext, args: string): Record<string, string> {
  const messages = ctx.getConversationMessages();
  return {
    conversation: buildConversationText(messages),
    args,
    input: args,
    lastMessage: lastAnyContent(messages),
    lastUserMessage: lastContent(messages, "user"),
    lastAssistantMessage: lastContent(messages, "assistant"),
    messageCount: String(messages.length),
  };
}

export type TransformApplyStage = "input" | "output";

/** 依次应用 transform；stage 缺省 both 时两种阶段都生效。 */
export function applyTransforms(
  content: string,
  transforms: DeclarativeTransform[],
  stage: TransformApplyStage
): string {
  let result = content;
  for (const transform of transforms) {
    if (transform.stage !== "both" && transform.stage !== stage) continue;
    try {
      result = result.replace(new RegExp(transform.pattern, "g"), transform.replacement);
    } catch {
      // 校验阶段已保证合法；运行期若仍异常（极端正则），跳过该条而不是中断整条链路
    }
  }
  return result;
}

function hasTransformFor(transforms: DeclarativeTransform[], stage: TransformApplyStage): boolean {
  return transforms.some((t) => t.stage === "both" || t.stage === stage);
}

/** 声明式插件 commands → slash 命令元数据（`/` 提示条）。 */
export function declarativeSlashCommands(record: DeclarativePluginManifest): SlashCommandInfo[] {
  return record.commands.map((c) => ({
    cmd: c.name,
    plugin: record.name,
    usage: `/${c.name}`,
    description: c.description,
  }));
}

/** 创建声明式插件的运行时对象（每次注册生成一套新 hooks）。 */
export function createDeclarativePlugin(record: PluginRecord): ChatPlugin {
  const hooks: PluginHooks = {};

  if (record.commands.length > 0) {
    hooks.onCommand = async (cmd, args, ctx) => {
      const command = record.commands.find((c) => c.name === cmd);
      if (!command) return null;
      return renderTemplate(command.template, buildTemplateVars(ctx, args));
    };
  }

  if (hasTransformFor(record.transforms, "input")) {
    hooks.beforeSend = (content) => applyTransforms(content, record.transforms, "input");
  }
  if (hasTransformFor(record.transforms, "output")) {
    hooks.afterResponse = (content) => applyTransforms(content, record.transforms, "output");
  }

  const prompts: PluginPromptTemplate[] = record.prompts.map((p) => ({
    id: p.id,
    label: p.label,
    template: p.template,
  }));

  return {
    manifest: {
      id: record.id,
      name: record.name,
      version: record.version,
      description: record.description,
      author: record.author,
    },
    hooks,
    enabled: record.enabled,
    prompts,
    capabilities: pluginCapabilities(record),
    source: "installed",
    declarative: record,
    commands: declarativeSlashCommands(record),
  };
}

/** 内置插件没有 capabilities 字段时按 hooks 推导，保证列表标签一致。 */
export function derivePluginCapabilities(plugin: ChatPlugin): PluginCapability[] {
  if (plugin.capabilities) return plugin.capabilities;
  if (plugin.declarative) return pluginCapabilities(plugin.declarative);
  const caps: PluginCapability[] = [];
  if (plugin.hooks.onCommand) caps.push("command");
  if (plugin.prompts && plugin.prompts.length > 0) caps.push("prompt");
  if (plugin.hooks.beforeSend || plugin.hooks.afterResponse) caps.push("transform");
  return caps;
}
