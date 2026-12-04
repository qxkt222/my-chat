// src/commands/translate.rs :: types (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use reqwest::Client;
use serde::Deserialize;
use std::time::Duration;

/// 本地 `OpenAI` 兼容端点配置。字段与前端 `LocalTranslateConfig` 同形。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLlm {
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    pub model: String,
    #[serde(default)]
    pub temperature: f32,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub timeout_secs: u64,
}

/// 翻译请求参数(替代旧版 6 个位置参数)。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateOptions {
    pub engine: String,
    pub target_lang: String,
    #[serde(default)]
    pub deepl_key: String,
    #[serde(default)]
    pub libre_url: String,
    #[serde(default)]
    pub proxy_url: String,
    #[serde(default)]
    pub local: Option<LocalLlm>,
}

pub(crate) struct RetryFailure {
    pub(crate) message: String,
    pub(crate) retryable: bool,
}
