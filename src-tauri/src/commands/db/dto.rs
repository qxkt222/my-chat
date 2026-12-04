// src/commands/db.rs :: dto (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db;
use serde::{Deserialize, Serialize};

use super::models::{is_false, list_models_decrypted};

#[derive(Debug, Serialize, Deserialize)]
pub struct ConvDto {
    pub id: String,
    pub title: String,
    pub model_name: String,
    pub system_prompt: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub character_id: String,
    #[serde(default)]
    pub persona_id: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub summary_msg_count: i64,
    /// 工作区子模式: chat / work。旧前端/旧调用不传 → "work"。
    #[serde(default = "crate::db::conversations::default_work_mode")]
    pub work_mode: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct MsgDto {
    pub id: String,
    pub conv_id: String,
    pub role: String,
    pub content: String,
    pub timestamp: String,
    pub token_count: i64,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub reasoning: String,
    #[serde(default)]
    pub seq: i64,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub error_kind: String,
    #[serde(default)]
    pub bookmarked: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LoadAllResult {
    pub conversations: Vec<ConvDto>,
    pub messages: std::collections::HashMap<String, Vec<MsgDto>>,
}

/// 批量删除中单个 id 的失败明细（T-066）。
#[derive(Debug, Serialize, Deserialize)]
pub struct BatchDeleteFailure {
    pub id: String,
    pub error: String,
}

/// 批量删除结果：前端据此知道「哪些真删了、哪些没删、为什么」。
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct BatchDeleteResult {
    pub deleted: Vec<String>,
    pub failed: Vec<BatchDeleteFailure>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ModelDto {
    pub name: String,
    pub provider: String,
    pub api_url: String,
    pub api_key_encrypted: String,
    pub model: String,
    pub params_json: String,
    /// T-040：`list_models_decrypted` 解不开密文时置 true。前端据此知道
    /// 「密文仍在、本次拿不到明文」，不得把空 key 当作真实值处理。
    #[serde(default, skip_serializing_if = "is_false")]
    pub api_key_locked: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SkillDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub system_prompt: String,
    pub model: String,
    pub temperature: Option<f64>,
    pub category: String,
    pub tags_json: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub tools_json: String,
    #[serde(default)]
    pub memory_tags: String,
    /// 对话模式可用（旧前端不传时按 false 处理）
    #[serde(default)]
    pub lite_enabled: bool,
}
