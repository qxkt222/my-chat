// ── Translation (专业引擎 / 本地 OpenAI 兼容端点) ────────
/** 翻译引擎：local = Ollama / LM Studio / llama.cpp server 等 OpenAI 兼容端点 */
export type TranslateEngine = "google" | "deepl" | "libre" | "local";

/** 本地翻译模型配置；字段与 Rust `LocalLlm` 同形（camelCase 走 serde） */
export interface LocalTranslateConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  systemPrompt: string;
  timeoutSecs: number;
}

/** `translate_text` 的命令参数结构（Rust `TranslateOptions`） */
export interface TranslateOptions {
  engine: TranslateEngine;
  targetLang: string;
  deeplKey: string;
  libreUrl: string;
  proxyUrl: string;
  local?: LocalTranslateConfig | null;
}
