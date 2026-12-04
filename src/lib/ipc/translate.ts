import { invoke } from "@tauri-apps/api/core";
import type { TranslateOptions } from "@/types";

// ── 翻译(Google / DeepL / LibreTranslate / 本地 OpenAI 兼容) ─
export function translateText(text: string, opts: TranslateOptions): Promise<string> {
  return invoke("translate_text", { text, opts });
}

/** 探测本地 OpenAI 兼容端点可用模型（Ollama / LM Studio / llama.cpp server） */
export function probeLocalLlm(baseUrl: string, apiKey = ""): Promise<string[]> {
  return invoke("probe_local_llm", { baseUrl, apiKey });
}
