//! 聊天请求 / 消息的 DTO。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Message {
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub timestamp: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ModelConfig {
    pub name: String,
    pub api_url: String,
    pub api_key: String,
    pub model: String,
    #[serde(default)]
    pub provider: String,
}

/// Custom API template (the "adapter" subsystem): lets a request use a fully
/// user-defined URL / method / headers / body / SSE parsing instead of the
/// hardcoded OpenAI-compatible path.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ApiTemplateDto {
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub api_url: String,
    #[serde(default)]
    pub request_method: String,
    #[serde(default)]
    pub request_headers: HashMap<String, String>,
    #[serde(default)]
    pub request_body_template: String,
    #[serde(default)]
    pub sse_enabled: bool,
    #[serde(default)]
    pub sse_data_prefix: String,
    #[serde(default)]
    pub sse_done_marker: String,
    #[serde(default)]
    pub sse_content_path: String,
    #[serde(default)]
    pub response_content_path: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatRequest {
    pub model_config: ModelConfig,
    pub messages: Vec<Message>,
    #[serde(default)]
    pub temperature: Option<f64>,
    /// Max output tokens (global default parameters) — sent only when set.
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// Samplers (酒馆 API 响应配置) — sent only when set; the extended fields
    /// (`top_k` / `repetition_penalty` / `min_p`) apply to local backends
    /// (vLLM / llama.cpp etc.), `OpenAI` standard fields apply to all.
    #[serde(default)]
    pub top_p: Option<f64>,
    #[serde(default)]
    pub top_k: Option<u32>,
    #[serde(default)]
    pub repetition_penalty: Option<f64>,
    #[serde(default)]
    pub frequency_penalty: Option<f64>,
    #[serde(default)]
    pub presence_penalty: Option<f64>,
    #[serde(default)]
    pub min_p: Option<f64>,
    /// DRY / Mirostat (llama.cpp 本地端点扩展采样器) — sent only when set
    #[serde(default)]
    pub mirostat: Option<u32>,
    #[serde(default)]
    pub mirostat_tau: Option<f64>,
    #[serde(default)]
    pub mirostat_eta: Option<f64>,
    #[serde(default)]
    pub dry_multiplier: Option<f64>,
    #[serde(default)]
    pub dry_base: Option<f64>,
    #[serde(default)]
    pub dry_allowed_length: Option<u32>,
    #[serde(default)]
    pub dry_penalty_last_n: Option<i64>,
    #[serde(default)]
    pub system_prompt: Option<String>,
    #[serde(default)]
    pub knowledge_context: Option<String>,
    /// Frontend-generated id that routes stream events and enables per-request cancel
    #[serde(default)]
    pub request_id: String,
    /// Thinking mode for reasoning models (`DeepSeek` v4): Some(true) → enabled, Some(false) → disabled, None → server default
    #[serde(default)]
    pub thinking_enabled: Option<bool>,
    /// Reasoning effort: "low" | "medium" | "high" | "max" ("" or "auto" = leave to server)
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    /// Stopping strings (酒馆 Stopping Strings): 生成到这些串时提前终止;按序发送给支持
    /// 的服务端(OpenAI `stop` 参数),本地后端(llama.cpp)同样支持
    #[serde(default)]
    pub stopping_strings: Option<Vec<String>>,
    /// Custom API template — when present, the request is built/parsed from the
    /// template instead of the hardcoded OpenAI-compatible path.
    #[serde(default)]
    pub template: Option<ApiTemplateDto>,
}
