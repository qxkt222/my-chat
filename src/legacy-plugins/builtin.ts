// legacy-plugins/builtin.ts — legacy v1 内置 8 个聊天插件（旧 src/plugin/builtin/* 移植到 0.6.0 新壳）。
//
// 0.6.0 映射（04-waves W8-H「内置 8 个 legacy 插件逐一映射表（report 出映射表）或保留解释器运行」）：
//   统一**保留解释器/钩子管线运行**（beforeSend / afterResponse / onCommand），旧实现里直连旧宿主
//   （streamChat / generateImage / lib/translate / fetch / speechSynthesis）的部分改走 `LegacyCapabilityBridge`
//   （默认实现见 createDefaultLegacyBridge，经 PanelProps 的 kernel/host 客户端）：
//     1. builtin-translator      `/translate`      → kernel `translate/translate`（targetLang en|zh）
//     2. builtin-code-reviewer   beforeSend        → 纯规则保留（代码块/关键字 → 追加 review 提示）；可映射 scripts `chat.beforeSend`
//     3. builtin-prompt-templates `/prompts` `/prompt n` → 内置模板常量保留；可映射 presets/scripts `command`
//     4. builtin-web-search      `/search {q}`     → kernel `searchWeb/search`
//     5. builtin-summarizer      `/summarize`      → 辅助模型 `notes/aiAction{action:'summarize'}`
//     6. builtin-voice-input     `/voice`          → 降级提示（WebView 无 Web Speech Recognition；指向 companion / whisper `runtimes/voiceTranscribe`）
//     7. builtin-image-gen       `/image {prompt}` → kernel `media/imageGenerate`（产物入 gallery；经 mcmedia 展示）
//     8. builtin-tts             `/speak`          → host.voice.ttsSpeak（SAPI；回退 kernel `runtimes/ttsSpeak`）
// 每条命令的 slash 元数据 = `commands`（`/` 提示条，沿用旧 src/plugin/commands.ts 的 8 条）。

import type { JsonValue, KernelClient } from "@/kernel/types";
import type { PanelHostApi } from "@/host/types";
import type { ChatPlugin, LegacyCapabilityBridge, PluginContext, SlashCommandInfo } from "./types";

const MCMEDIA_HTTP_ORIGIN = "http://mcmedia.localhost";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function containsChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

/** 相对路径逐段编码 → `http://mcmedia.localhost/files/<rel>`。 */
export function mcmediaUrlOf(relPath: string): string {
  const encoded = relPath
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg !== "" && seg !== "." && seg !== "..")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${MCMEDIA_HTTP_ORIGIN}/files/${encoded}`;
}

export interface DefaultBridgeDeps {
  kernel: KernelClient;
  host?: Pick<PanelHostApi, "voice" | "notify"> | undefined;
  notify?: ((message: string) => void) | undefined;
}

/** 默认能力桥：全部经 PanelProps 的 kernel/host 客户端（wire 实参名 = 内核方法形参名）。 */
export function createDefaultLegacyBridge(deps: DefaultBridgeDeps): LegacyCapabilityBridge {
  const { kernel } = deps;
  return {
    async translateText(text: string, targetLang: "en" | "zh"): Promise<string> {
      const res = await kernel.rpc<JsonValue>("translate", "translate", {
        request: { text, targetLang },
      });
      return isRecord(res) ? str(res["text"]) : "";
    },
    async webSearch(query: string): Promise<string> {
      const res = await kernel.rpc<JsonValue>("searchWeb", "search", { request: { query } });
      const results = isRecord(res) && Array.isArray(res["results"]) ? res["results"] : [];
      if (results.length === 0) return "No results found.";
      const lines: string[] = [`Web search results for: "${query}"`, ""];
      results.forEach((raw, index) => {
        if (!isRecord(raw)) return;
        lines.push(`${index + 1}. [${str(raw["title"]) || "Untitled"}](${str(raw["url"]) || "#"})`);
        const snippet = str(raw["snippet"]);
        if (snippet !== "") lines.push(snippet);
        lines.push("");
      });
      return lines.join("\n").trim();
    },
    async summarize(transcript: string): Promise<string> {
      const res = await kernel.rpc<JsonValue>("notes", "aiAction", {
        request: { action: "summarize", contentMd: transcript, apply: false },
      });
      return isRecord(res) ? str(res["text"]) : "";
    },
    async generateImage(prompt: string): Promise<string[]> {
      const res = await kernel.rpc<JsonValue>("media", "imageGenerate", { request: { prompt } });
      const images = isRecord(res) && Array.isArray(res["images"]) ? res["images"] : [];
      const urls: string[] = [];
      for (const img of images) {
        if (!isRecord(img)) continue;
        const rel = str(img["relPath"]);
        if (rel !== "") urls.push(mcmediaUrlOf(rel));
      }
      return urls;
    },
    async speak(text: string): Promise<void> {
      if (deps.host?.voice !== undefined) {
        await deps.host.voice.ttsSpeak(text);
        return;
      }
      await kernel.rpc<JsonValue>("runtimes", "ttsSpeak", { request: { text } });
    },
    notify(message: string): void {
      deps.notify?.(message);
    },
  };
}

function lastAssistant(messages: ReturnType<PluginContext["getConversationMessages"]>) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m && m.role === "assistant") return m;
  }
  return undefined;
}

export const PROMPT_TEMPLATES: readonly { name: string; icon: string; prompt: string }[] = [
  { name: "Explain Code", icon: "💻", prompt: "Explain the following code in detail:\n\n" },
  {
    name: "Fix Bug",
    icon: "🐛",
    prompt: "Find and fix the bug in this code. Provide corrected version:\n\n",
  },
  { name: "Translate EN→ZH", icon: "🌐", prompt: "Translate to Simplified Chinese:\n\n" },
  { name: "Translate ZH→EN", icon: "🌍", prompt: "Translate to English:\n\n" },
  { name: "Summarize", icon: "📝", prompt: "Summarize in 3-5 bullet points:\n\n" },
  { name: "Rewrite", icon: "✍️", prompt: "Rewrite to be more professional:\n\n" },
  {
    name: "Explain Concept",
    icon: "📚",
    prompt: "Explain this concept simply, as if teaching a beginner:\n\n",
  },
  { name: "Generate Tests", icon: "🧪", prompt: "Write comprehensive unit tests for:\n\n" },
  {
    name: "Refactor",
    icon: "🔧",
    prompt: "Refactor this code for readability and performance:\n\n",
  },
  { name: "Brainstorm", icon: "💡", prompt: "Brainstorm creative ideas for:\n\n" },
  {
    name: "Role: Expert",
    icon: "🎓",
    prompt: "You are an expert. Answer with deep knowledge:\n\n",
  },
  { name: "Step by Step", icon: "🪜", prompt: "Break down the solution step by step:\n\n" },
];

/** 旧 src/plugin/commands.ts 的 8 条 slash 命令元数据（`/` 提示条，冻结顺序）。 */
export const LEGACY_BUILTIN_COMMANDS: readonly SlashCommandInfo[] = [
  {
    cmd: "translate",
    plugin: "Translator",
    usage: "/translate",
    description: "翻译最后一条消息（中英互译）",
  },
  {
    cmd: "search",
    plugin: "Web Search",
    usage: "/search {query}",
    description: "网页搜索（mychat-web 聚合）",
  },
  {
    cmd: "prompts",
    plugin: "Prompt Templates",
    usage: "/prompts",
    description: "列出常用提示词模板",
  },
  {
    cmd: "prompt",
    plugin: "Prompt Templates",
    usage: "/prompt {n}",
    description: "插入第 n 个提示词模板",
  },
  {
    cmd: "summarize",
    plugin: "Conversation Summary",
    usage: "/summarize",
    description: "总结当前对话",
  },
  { cmd: "image", plugin: "Image Generation", usage: "/image {prompt}", description: "生成图片" },
  { cmd: "speak", plugin: "Text to Speech", usage: "/speak", description: "朗读最后一条 AI 回复" },
  {
    cmd: "voice",
    plugin: "Voice Input",
    usage: "/voice",
    description: "语音转文字输入（降级提示）",
  },
];

function codeLike(content: string): boolean {
  return (
    content.includes("```") ||
    content.includes("function ") ||
    content.includes("class ") ||
    content.includes("import ") ||
    content.includes("const ") ||
    content.includes("let ")
  );
}

/**
 * 构造 8 个内置 legacy 插件（默认 enabled=false，与旧 BUILTINS 一致；启停由 LegacyPluginHost 管理）。
 * 命令实现经 bridge（默认经 kernel/host；测试注入桩）。
 */
export function createBuiltinLegacyPlugins(): ChatPlugin[] {
  const codeReviewer: ChatPlugin = {
    manifest: {
      id: "builtin-code-reviewer",
      name: "Code Reviewer",
      version: "1.0.0",
      description: "Review and suggest improvements for code snippets",
      author: "Built-in",
    },
    hooks: {
      beforeSend: (content) => {
        if (codeLike(content)) {
          return `${content}\n\n[Please review the code above for issues, improvements, and best practices.]`;
        }
        return content;
      },
    },
    enabled: false,
    source: "builtin",
  };

  const imageGen: ChatPlugin = {
    manifest: {
      id: "builtin-image-gen",
      name: "Image Generation",
      version: "1.2.0",
      description:
        "Generate images via the kernel media service (sd-local / SD WebUI / ComfyUI / OpenAI-images)",
      author: "Built-in",
    },
    commands: [LEGACY_BUILTIN_COMMANDS[5] as SlashCommandInfo],
    hooks: {
      onCommand: async (cmd, args, ctx, b) => {
        if (cmd !== "image") return null;
        if (!args) return "Usage: /image {prompt}";
        ctx.notify("正在生成图片...");
        try {
          const urls = await b.generateImage(args);
          if (urls.length === 0) return "图片生成失败:接口未返回图片";
          return urls.map((u) => `![generated](${u})`).join("\n");
        } catch (e) {
          return `图片生成失败: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
    },
    enabled: false,
    source: "builtin",
  };

  const promptTemplates: ChatPlugin = {
    manifest: {
      id: "builtin-prompt-templates",
      name: "Prompt Templates",
      version: "1.0.0",
      description: "Quick-insert common prompts for coding, writing, and translation",
      author: "Built-in",
    },
    commands: [
      LEGACY_BUILTIN_COMMANDS[2] as SlashCommandInfo,
      LEGACY_BUILTIN_COMMANDS[3] as SlashCommandInfo,
    ],
    hooks: {
      onCommand: async (cmd, args) => {
        if (cmd === "prompts")
          return PROMPT_TEMPLATES.map((t, i) => `${i + 1}. ${t.icon} ${t.name}`).join("\n");
        if (cmd === "prompt") {
          const i = parseInt(args, 10) - 1;
          const item = PROMPT_TEMPLATES[i];
          return item ? item.prompt : "Invalid number. Use /prompts";
        }
        return null;
      },
    },
    prompts: PROMPT_TEMPLATES.map((t, i) => ({
      id: `tpl-${i + 1}`,
      label: `${t.icon} ${t.name}`,
      template: t.prompt,
    })),
    enabled: false,
    source: "builtin",
  };

  const summarizer: ChatPlugin = {
    manifest: {
      id: "builtin-summarizer",
      name: "Conversation Summary",
      version: "1.1.0",
      description: "Auto-summarize the current conversation (auxiliary model)",
      author: "Built-in",
    },
    commands: [LEGACY_BUILTIN_COMMANDS[4] as SlashCommandInfo],
    hooks: {
      onCommand: async (cmd, _args, ctx, b) => {
        if (cmd !== "summarize") return null;
        const msgs = ctx.getConversationMessages();
        if (msgs.length === 0) return "No messages to summarize.";
        const transcript = msgs
          .map(
            (m) =>
              `${m.role === "user" ? "用户" : "AI"}${m.model ? `(${m.model})` : ""}：\n${m.content.slice(0, 800)}`
          )
          .join("\n\n---\n\n")
          .slice(0, 9000);
        ctx.notify("正在总结对话...");
        try {
          const text = await b.summarize(transcript);
          return text.trim() || "总结失败:未返回内容";
        } catch (e) {
          return `总结失败: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
    },
    enabled: false,
    source: "builtin",
  };

  const translator: ChatPlugin = {
    manifest: {
      id: "builtin-translator",
      name: "Translator",
      version: "1.1.0",
      description: "Translate messages between Chinese and English",
      author: "Built-in",
    },
    commands: [LEGACY_BUILTIN_COMMANDS[0] as SlashCommandInfo],
    hooks: {
      onCommand: async (cmd, _args, ctx, b) => {
        if (cmd !== "translate") return null;
        const msgs = ctx.getConversationMessages();
        const last = lastAssistant(msgs) ?? [...msgs].reverse().find((m) => m.role === "user");
        if (!last) return "No message to translate.";
        const zh = containsChinese(last.content);
        const target = zh ? "English" : "中文";
        ctx.notify(`正在翻译为 ${target}...`);
        try {
          const translated = await b.translateText(last.content, zh ? "en" : "zh");
          if (!translated) return "翻译失败:引擎未返回结果";
          return `**译文(${target})**\n${translated}`;
        } catch (e) {
          return `翻译失败: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
    },
    enabled: false,
    source: "builtin",
  };

  const tts: ChatPlugin = {
    manifest: {
      id: "builtin-tts",
      name: "Text to Speech",
      version: "1.0.0",
      description: "Read AI responses aloud (SAPI TTS)",
      author: "Built-in",
    },
    commands: [LEGACY_BUILTIN_COMMANDS[6] as SlashCommandInfo],
    hooks: {
      onCommand: async (cmd, _args, ctx, b) => {
        if (cmd !== "speak") return null;
        const lastAsm = lastAssistant(ctx.getConversationMessages());
        if (!lastAsm) return "No AI response to speak.";
        ctx.notify("朗读中...");
        try {
          await b.speak(lastAsm.content.slice(0, 500));
          return null;
        } catch (e) {
          return `朗读失败: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
    },
    enabled: false,
    source: "builtin",
  };

  const voiceInput: ChatPlugin = {
    manifest: {
      id: "builtin-voice-input",
      name: "Voice Input",
      version: "1.1.0",
      description: "Record voice and convert to text (degraded: see companion / whisper)",
      author: "Built-in",
    },
    commands: [LEGACY_BUILTIN_COMMANDS[7] as SlashCommandInfo],
    hooks: {
      onCommand: async (cmd) => {
        if (cmd !== "voice") return null;
        return "语音输入暂不支持:桌面 WebView 未实现 Web Speech Recognition。\n请改用文字输入，或使用 AI 伙伴的语音转写（whisper）。";
      },
    },
    enabled: false,
    source: "builtin",
  };

  const webSearch: ChatPlugin = {
    manifest: {
      id: "builtin-web-search",
      name: "Web Search",
      version: "1.1.0",
      description: "Search the web and inject results into conversation (kernel searchWeb)",
      author: "Built-in",
    },
    commands: [LEGACY_BUILTIN_COMMANDS[1] as SlashCommandInfo],
    hooks: {
      onCommand: async (cmd, args, _ctx, b) => {
        if (cmd !== "search") return null;
        if (!args) return "Usage: /search {query}";
        try {
          return await b.webSearch(args);
        } catch (e) {
          return `Search failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
    },
    enabled: false,
    source: "builtin",
  };

  return [
    translator,
    codeReviewer,
    promptTemplates,
    webSearch,
    summarizer,
    voiceInput,
    imageGen,
    tts,
  ];
}

/** 每个内置插件默认的启停（旧实现全部 enabled:false → 用户显式开启）。 */
export function builtinLegacyIds(): string[] {
  return [
    "builtin-translator",
    "builtin-code-reviewer",
    "builtin-prompt-templates",
    "builtin-web-search",
    "builtin-summarizer",
    "builtin-voice-input",
    "builtin-image-gen",
    "builtin-tts",
  ];
}
