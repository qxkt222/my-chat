import type { ApiTemplate } from "./adapter";
import type { Message } from "./message";
import type { ModelConfig } from "./model";

// ── Stream ───────────────────────────────────────────────
export interface StreamEvent {
  done: boolean;
  content: string;
  /** Reasoning/thinking text from reasoning models (e.g. DeepSeek v4) */
  reasoning?: string;
}

export interface ChatRequest {
  model_config: ModelConfig;
  messages: Pick<Message, "role" | "content">[];
  temperature?: number | null | undefined;
  /** Max output tokens (global default parameters) — sent only when set */
  max_tokens?: number | null | undefined;
  /** Samplers (酒馆 API 响应配置) — sent only when set */
  top_p?: number | null | undefined;
  top_k?: number | null | undefined;
  repetition_penalty?: number | null | undefined;
  frequency_penalty?: number | null | undefined;
  presence_penalty?: number | null | undefined;
  min_p?: number | null | undefined;
  mirostat?: number | null | undefined;
  mirostat_tau?: number | null | undefined;
  mirostat_eta?: number | null | undefined;
  dry_multiplier?: number | null | undefined;
  dry_base?: number | null | undefined;
  dry_allowed_length?: number | null | undefined;
  dry_penalty_last_n?: number | null | undefined;
  system_prompt?: string | undefined;
  knowledge_context?: string | undefined;
  /** Thinking mode for reasoning models (DeepSeek v4): true=enabled, false=disabled, undefined=server default */
  thinking_enabled?: boolean | undefined;
  /** Reasoning effort: "low" | "medium" | "high" | "max" */
  reasoning_effort?: string | undefined;
  /** Stopping strings (酒馆 Stopping Strings): 生成到这些串时提前终止 */
  stopping_strings?: string[] | null | undefined;
  /** Custom API template — when present, request is built/parsed from the template */
  template?: ApiTemplate | undefined;
}
