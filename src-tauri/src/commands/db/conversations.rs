// src/commands/db.rs :: conversations (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db;
use serde::{Deserialize, Serialize};

use super::dto::{BatchDeleteFailure, BatchDeleteResult, ConvDto, LoadAllResult, MsgDto};

#[tauri::command]
pub fn create_conv(conv: ConvDto) -> Result<(), String> {
    db::conversations::create_conv(&db::conversations::Conversation {
        id: conv.id,
        title: conv.title,
        model_name: conv.model_name,
        system_prompt: conv.system_prompt,
        created_at: conv.created_at,
        updated_at: conv.updated_at,
        character_id: conv.character_id,
        persona_id: conv.persona_id,
        summary: conv.summary,
        summary_msg_count: conv.summary_msg_count,
        work_mode: conv.work_mode,
    })
}

#[tauri::command]
pub fn list_convs() -> Result<Vec<ConvDto>, String> {
    db::conversations::list_convs().map(|list| {
        list.into_iter()
            .map(|c| ConvDto {
                id: c.id,
                title: c.title,
                model_name: c.model_name,
                system_prompt: c.system_prompt,
                created_at: c.created_at,
                updated_at: c.updated_at,
                character_id: c.character_id,
                persona_id: c.persona_id,
                summary: c.summary,
                summary_msg_count: c.summary_msg_count,
                work_mode: c.work_mode,
            })
            .collect()
    })
}

/// 启动批量化（P1-3）：一次 IPC 返回全部会话 + 全部消息，
/// 替代前端 N+1 次 dbListMsgs（每次 invoke 都有 JSON 序列化开销）。
#[tauri::command]
pub fn load_all() -> Result<LoadAllResult, String> {
    let convs = db::conversations::list_convs()?;
    let mut messages = std::collections::HashMap::new();
    for c in &convs {
        let msgs = db::conversations::list_msgs(&c.id)?;
        messages.insert(
            c.id.clone(),
            msgs.into_iter()
                .map(|m| MsgDto {
                    id: m.id,
                    conv_id: m.conv_id,
                    role: m.role,
                    content: m.content,
                    timestamp: m.timestamp,
                    token_count: m.token_count,
                    model: m.model,
                    reasoning: m.reasoning,
                    seq: m.seq,
                    error: m.error,
                    error_kind: m.error_kind,
                    bookmarked: m.bookmarked,
                })
                .collect(),
        );
    }
    Ok(LoadAllResult {
        conversations: convs
            .into_iter()
            .map(|c| ConvDto {
                id: c.id,
                title: c.title,
                model_name: c.model_name,
                system_prompt: c.system_prompt,
                created_at: c.created_at,
                updated_at: c.updated_at,
                character_id: c.character_id,
                persona_id: c.persona_id,
                summary: c.summary,
                summary_msg_count: c.summary_msg_count,
                work_mode: c.work_mode,
            })
            .collect(),
        messages,
    })
}

#[tauri::command]
pub fn delete_conv(id: String) -> Result<(), String> {
    db::conversations::delete_conv(&id)
}

#[tauri::command]
pub fn rename_conv(id: String, title: String, updated_at: String) -> Result<(), String> {
    db::conversations::rename_conv(&id, &title, &updated_at)
}

/// 自动记忆:持久化会话摘要 + 摘要时的消息数记账(不重写其他字段)。
#[tauri::command]
pub fn update_conv_summary(
    id: String,
    summary: String,
    summary_msg_count: i64,
    updated_at: String,
) -> Result<(), String> {
    db::conversations::update_conv_summary(&id, &summary, summary_msg_count, &updated_at)
}

#[tauri::command]
pub fn add_msg(msg: MsgDto) -> Result<(), String> {
    db::conversations::add_msg(&db::conversations::Message {
        id: msg.id,
        conv_id: msg.conv_id,
        role: msg.role,
        content: msg.content,
        timestamp: msg.timestamp,
        token_count: msg.token_count,
        model: msg.model,
        reasoning: msg.reasoning,
        seq: msg.seq,
        error: msg.error,
        error_kind: msg.error_kind,
        bookmarked: msg.bookmarked,
    })
}

/// 热路径批量化（P1）：一次 IPC 插入用户消息 + N 条 assistant 占位 +
/// 更新会话标题/时间戳，替代 2+2N 次逐条写库往返。
#[tauri::command]
pub fn batch_add_messages(
    conv_id: String,
    msgs: Vec<MsgDto>,
    title: String,
    updated_at: String,
) -> Result<(), String> {
    // T-065：消息键由参数 conv_id 构造，标题/时间也更新参数会话。若消息自带的
    // conv_id 与参数不一致，旧实现会把消息写进别的会话、标题却更新这里 ——
    // 入口直接拒绝整批，不做任何静默改道。
    if let Some(bad) = msgs.iter().find(|m| m.conv_id != conv_id) {
        return Err(format!(
            "批量写入的消息「{}」conv_id「{}」与参数「{conv_id}」不一致，已拒绝整批写入",
            bad.id, bad.conv_id
        ));
    }
    let list: Vec<db::conversations::Message> = msgs
        .into_iter()
        .map(|msg| db::conversations::Message {
            id: msg.id,
            conv_id: msg.conv_id,
            role: msg.role,
            content: msg.content,
            timestamp: msg.timestamp,
            token_count: msg.token_count,
            model: msg.model,
            reasoning: msg.reasoning,
            seq: msg.seq,
            error: msg.error,
            error_kind: msg.error_kind,
            bookmarked: msg.bookmarked,
        })
        .collect();
    db::conversations::add_msgs_batch(&conv_id, &list, &title, &updated_at)
}

#[tauri::command]
pub fn list_msgs(conv_id: String) -> Result<Vec<MsgDto>, String> {
    db::conversations::list_msgs(&conv_id).map(|list| {
        list.into_iter()
            .map(|m| MsgDto {
                id: m.id,
                conv_id: m.conv_id,
                role: m.role,
                content: m.content,
                timestamp: m.timestamp,
                token_count: m.token_count,
                model: m.model,
                reasoning: m.reasoning,
                seq: m.seq,
                error: m.error,
                error_kind: m.error_kind,
                bookmarked: m.bookmarked,
            })
            .collect()
    })
}

#[tauri::command]
pub fn update_msg_content(id: String, conv_id: String, content: String) -> Result<(), String> {
    db::conversations::update_msg_content(&id, &conv_id, &content)
}

#[tauri::command]
pub fn update_msg_reasoning(id: String, conv_id: String, reasoning: String) -> Result<(), String> {
    db::conversations::update_msg_reasoning(&id, &conv_id, &reasoning)
}

#[tauri::command]
pub fn update_msg_error(
    id: String,
    conv_id: String,
    error: String,
    error_kind: String,
) -> Result<(), String> {
    db::conversations::update_msg_error(&id, &conv_id, &error, &error_kind)
}

/// 消息书签:切换单条消息的书签状态(长会话快速跳回关键消息)
#[tauri::command]
pub fn set_msg_bookmark(id: String, conv_id: String, bookmarked: bool) -> Result<(), String> {
    db::conversations::set_msg_bookmark(&id, &conv_id, bookmarked)
}

/// [`batch_delete_convs`] 的可测核心：逐个删除，失败不再中断整批。
pub(crate) fn batch_delete_with<F>(ids: &[String], mut delete: F) -> BatchDeleteResult
where
    F: FnMut(&str) -> Result<(), String>,
{
    let mut result = BatchDeleteResult::default();
    for id in ids {
        match delete(id) {
            Ok(()) => result.deleted.push(id.clone()),
            Err(error) => result.failed.push(BatchDeleteFailure {
                id: id.clone(),
                error,
            }),
        }
    }
    result
}

/// 批量删除会话:一次 IPC 删除多个会话及其消息(替代 N 次 `delete_conv` 往返)。
///
/// T-066：旧实现 `for ... ?` 在第二个 id 失败时返回 Err —— 前面的已经删了，
/// 后面的没删，前端却只拿到一个错误、不知道删了哪些。现在逐项收集结果。
#[tauri::command]
pub fn batch_delete_convs(ids: Vec<String>) -> BatchDeleteResult {
    batch_delete_with(&ids, db::conversations::delete_conv)
}

#[tauri::command]
pub fn delete_last_asm_msg(conv_id: String) -> Result<(), String> {
    db::conversations::delete_last_asm_msg(&conv_id)
}

#[tauri::command]
pub fn clear_messages(conv_id: String) -> Result<(), String> {
    db::conversations::clear_messages(&conv_id)
}
