// src/db/conversations.rs :: types (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Conversation {
    pub id: String,
    pub title: String,
    pub model_name: String,
    pub system_prompt: String,
    pub created_at: String,
    pub updated_at: String,
    /// Bound character card id (角色扮演). Empty for normal chats.
    #[serde(default)]
    pub character_id: String,
    /// Bound persona id (用户扮演). Empty = use the global active persona.
    #[serde(default)]
    pub persona_id: String,
    /// Auto memory summary (工作/酒馆自动记忆). Missing in old data → "".
    #[serde(default)]
    pub summary: String,
    /// Message count at last auto-summary (记账:距上次总结新增消息数).
    /// Missing in old data → 0 (首次触发总结).
    #[serde(default)]
    pub summary_msg_count: i64,
    /// 工作区子模式归属: `chat`(对话) / `work`(工作)。
    /// 旧数据/旧 JSON 导入件没有该字段 → `"work"`（升级后全部落在工作列表，不消失）。
    #[serde(default = "default_work_mode")]
    pub work_mode: String,
}

/// 旧数据缺 `work_mode` 时的默认值。也供 `commands::db::ConvDto` 复用。
pub fn default_work_mode() -> String {
    "work".to_string()
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Message {
    pub id: String,
    pub conv_id: String,
    pub role: String,
    pub content: String,
    pub timestamp: String,
    pub token_count: i64,
    /// Model that produced this message (empty for user/system). Missing in old data → ""
    #[serde(default)]
    pub model: String,
    /// Thinking/reasoning text from reasoning models (`DeepSeek` v4 etc.)
    #[serde(default)]
    pub reasoning: String,
    /// Monotonic per-conversation insertion order. Timestamps alone are not
    /// enough: the N assistant messages of a 一问多答 turn are created within
    /// the same millisecond, so (timestamp) sorting jumbles their order after
    /// restart. Missing in old data → 0 (falls back to timestamp ordering).
    #[serde(default)]
    pub seq: i64,
    /// Stream/request error text for failed assistant messages. Kept separate
    /// from `content` so a failure banner can be rendered without polluting
    /// the message body. Missing in old data → "".
    #[serde(default)]
    pub error: String,
    /// Error classification (错误命名化): `rate_limit` / timeout / auth /
    /// overload / rejected / unknown. Missing in old data → "".
    #[serde(default)]
    pub error_kind: String,
    /// Message bookmark (消息书签): 长会话标记关键消息. Missing in old data → false.
    #[serde(default)]
    pub bookmarked: bool,
}

/// 校验新写入的会话/消息 id。只允许 ASCII 字母、数字、`_`、`-`。
pub(crate) fn validate_id(kind: &str, id: &str) -> Result<(), String> {
    if id.is_empty() {
        return Err(format!("{kind}不能为空"));
    }
    if id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Ok(());
    }
    Err(format!(
        "非法{kind}「{id}」:只允许 ASCII 字母、数字、下划线、连字符\
         (含 ':' 会与 m:<conv>:<msg> 键前缀冲突)"
    ))
}
