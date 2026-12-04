// src/db/conversations.rs :: msg (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

use super::types::{validate_id, Conversation, Message};

pub fn add_msg(m: &Message) -> Result<(), String> {
    // 先校验再碰 DB:非法 id 直接拒绝,不产生歧义键
    validate_id("会话 id", &m.conv_id)?;
    validate_id("消息 id", &m.id)?;
    let t = tree("messages")?;
    let k = format!("m:{}:{}", m.conv_id, m.id);
    t.insert(
        k.as_bytes(),
        serde_json::to_vec(m).map_err(|e| format!("Ser: {e}"))?,
    )
    .map_err(|e| format!("Insert: {e}"))?;
    Ok(())
}

/// Insert many messages of one conversation in a single call, then update the
/// conversation's title (first user message seeds it, like the frontend's
/// per-message path) and `updated_at`. This is the hot path for sending a
/// message (user msg + N assistant placeholders = 1 IPC instead of 2+2N).
pub fn add_msgs_batch(
    conv_id: &str,
    msgs: &[Message],
    title: &str,
    updated_at: &str,
) -> Result<(), String> {
    validate_id("会话 id", conv_id)?;
    for m in msgs {
        validate_id("会话 id", &m.conv_id)?;
        validate_id("消息 id", &m.id)?;
        // T-065：键若按消息自带的 conv_id 构造、标题却按参数 conv_id 更新，
        // 两者不一致时消息会被静默写进**另一个**会话。入口一律拒绝。
        if m.conv_id != conv_id {
            return Err(format!(
                "批量写入的消息「{}」conv_id「{}」与参数「{conv_id}」不一致，已拒绝整批写入",
                m.id, m.conv_id
            ));
        }
    }
    let t = tree("messages")?;
    // Same auto-title rule as the frontend single-add path: only seed the
    // title when this conversation had NO messages before this batch.
    // T-037：只取第一条，读错误必须上报（旧实现用 `.is_none()` 把 Err 当成空）。
    let was_empty = match t.scan_prefix(format!("m:{conv_id}:").as_bytes()).next() {
        None => true,
        Some(Ok(_)) => false,
        Some(Err(e)) => return Err(format!("扫描会话「{conv_id}」消息失败: {e}")),
    };
    for m in msgs {
        // 键统一用参数 conv_id（与已校验的一致性双重保证）
        let k = format!("m:{conv_id}:{}", m.id);
        t.insert(
            k.as_bytes(),
            serde_json::to_vec(m).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Insert: {e}"))?;
    }
    // Update the conversation record (title + updated_at) so the sidebar order
    // and auto-title stay in sync — same semantics as the single-add path.
    let tc = tree("conversations")?;
    if let Some(raw) = tc.get(key("c", conv_id)).map_err(|e| format!("Get: {e}"))? {
        let mut c: Conversation = serde_json::from_slice(&raw).map_err(|e| format!("De: {e}"))?;
        if was_empty {
            let seed = msgs
                .iter()
                .find(|m| m.role == "user")
                .map_or("", |m| m.content.as_str());
            let trimmed = seed.trim();
            if !trimmed.is_empty() {
                let mut s = trimmed.chars().take(50).collect::<String>();
                if trimmed.chars().count() > 50 {
                    s.push('…');
                }
                c.title = s;
            }
        } else {
            c.title = title.to_string();
        }
        c.updated_at = updated_at.to_string();
        tc.insert(
            key("c", conv_id),
            serde_json::to_vec(&c).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Update: {e}"))?;
    }
    Ok(())
}

pub fn list_msgs(conv_id: &str) -> Result<Vec<Message>, String> {
    let t = tree("messages")?;
    let mut list = Vec::new();
    // T-037：扫描 IO 错误向上传播；坏记录记日志后跳过（不静默）
    for (k, v) in try_scan_prefix(&t, &format!("m:{conv_id}:"))? {
        match serde_json::from_slice::<Message>(&v) {
            Ok(m) => list.push(m),
            Err(e) => log_corrupt_record("list_msgs", &k, &e.to_string()),
        }
    }
    list.sort_by(|a, b| a.timestamp.cmp(&b.timestamp).then(a.seq.cmp(&b.seq)));
    Ok(list)
}

pub fn update_msg_content(id: &str, conv_id: &str, content: &str) -> Result<(), String> {
    validate_id("会话 id", conv_id)?;
    validate_id("消息 id", id)?;
    let t = tree("messages")?;
    let k = format!("m:{conv_id}:{id}");
    if let Some(raw) = t.get(k.as_bytes()).map_err(|e| format!("Get: {e}"))? {
        let mut m: Message = serde_json::from_slice(&raw).map_err(|e| format!("De: {e}"))?;
        m.content = content.to_string();
        t.insert(
            k.as_bytes(),
            serde_json::to_vec(&m).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Update: {e}"))?;
    }
    Ok(())
}

pub fn update_msg_reasoning(id: &str, conv_id: &str, reasoning: &str) -> Result<(), String> {
    validate_id("会话 id", conv_id)?;
    validate_id("消息 id", id)?;
    let t = tree("messages")?;
    let k = format!("m:{conv_id}:{id}");
    if let Some(raw) = t.get(k.as_bytes()).map_err(|e| format!("Get: {e}"))? {
        let mut m: Message = serde_json::from_slice(&raw).map_err(|e| format!("De: {e}"))?;
        m.reasoning = reasoning.to_string();
        t.insert(
            k.as_bytes(),
            serde_json::to_vec(&m).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Update: {e}"))?;
    }
    Ok(())
}

/// Persist the stream/request error of an assistant message (separate from
/// content, so a failure banner survives restart without polluting the body).
/// `error_kind` classifies the failure (`rate_limit/timeout/auth`/…).
pub fn update_msg_error(
    id: &str,
    conv_id: &str,
    error: &str,
    error_kind: &str,
) -> Result<(), String> {
    validate_id("会话 id", conv_id)?;
    validate_id("消息 id", id)?;
    let t = tree("messages")?;
    let k = format!("m:{conv_id}:{id}");
    if let Some(raw) = t.get(k.as_bytes()).map_err(|e| format!("Get: {e}"))? {
        let mut m: Message = serde_json::from_slice(&raw).map_err(|e| format!("De: {e}"))?;
        m.error = error.to_string();
        m.error_kind = error_kind.to_string();
        t.insert(
            k.as_bytes(),
            serde_json::to_vec(&m).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Update: {e}"))?;
    }
    Ok(())
}

/// Toggle a message bookmark (消息书签): mark key messages for quick jumps.
pub fn set_msg_bookmark(id: &str, conv_id: &str, bookmarked: bool) -> Result<(), String> {
    validate_id("会话 id", conv_id)?;
    validate_id("消息 id", id)?;
    let t = tree("messages")?;
    let k = format!("m:{conv_id}:{id}");
    if let Some(raw) = t.get(k.as_bytes()).map_err(|e| format!("Get: {e}"))? {
        let mut m: Message = serde_json::from_slice(&raw).map_err(|e| format!("De: {e}"))?;
        m.bookmarked = bookmarked;
        t.insert(
            k.as_bytes(),
            serde_json::to_vec(&m).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Update: {e}"))?;
    }
    Ok(())
}

pub fn delete_last_asm_msg(conv_id: &str) -> Result<(), String> {
    let msgs = list_msgs(conv_id)?;
    if let Some(last) = msgs.iter().rev().find(|m| m.role == "assistant") {
        let t = tree("messages")?;
        let k = format!("m:{}:{}", conv_id, last.id);
        t.remove(k.as_bytes()).map_err(|e| format!("Del: {e}"))?;
    }
    Ok(())
}

/// Remove all messages of a conversation (context compression keeps only a summary)
pub fn clear_messages(conv_id: &str) -> Result<(), String> {
    let t = tree("messages")?;
    // T-037：扫描失败必须在删任何一条之前返回 Err，避免删一半
    let keys: Vec<Vec<u8>> = try_scan_prefix(&t, &format!("m:{conv_id}:"))?
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    for k in keys {
        t.remove(k).map_err(|e| format!("Del: {e}"))?;
    }
    Ok(())
}
