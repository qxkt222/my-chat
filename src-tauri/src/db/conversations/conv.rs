// src/db/conversations.rs :: conv (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

use super::types::{validate_id, Conversation};

pub fn create_conv(c: &Conversation) -> Result<(), String> {
    validate_id("会话 id", &c.id)?;
    let t = tree("conversations")?;
    t.insert(
        key("c", &c.id),
        serde_json::to_vec(c).map_err(|e| format!("Ser: {e}"))?,
    )
    .map_err(|e| format!("Insert: {e}"))?;
    Ok(())
}

pub fn list_convs() -> Result<Vec<Conversation>, String> {
    let t = tree("conversations")?;
    let mut list = Vec::new();
    // T-037：扫描 IO 错误向上传播；单条记录解析失败记日志后跳过（不静默）
    for (k, v) in try_scan_prefix(&t, "c:")? {
        match serde_json::from_slice::<Conversation>(&v) {
            Ok(c) => list.push(c),
            Err(e) => log_corrupt_record("list_convs", &k, &e.to_string()),
        }
    }
    list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(list)
}

pub fn update_conv(id: &str, title: &str, updated_at: &str) -> Result<(), String> {
    validate_id("会话 id", id)?;
    let t = tree("conversations")?;
    if let Some(raw) = t.get(key("c", id)).map_err(|e| format!("Get: {e}"))? {
        let mut c: Conversation = serde_json::from_slice(&raw).map_err(|e| format!("De: {e}"))?;
        c.title = title.to_string();
        c.updated_at = updated_at.to_string();
        t.insert(
            key("c", id),
            serde_json::to_vec(&c).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Update: {e}"))?;
    }
    Ok(())
}

pub fn delete_conv(id: &str) -> Result<(), String> {
    // T-037：先扫描出待删消息，扫描失败时**什么都没删**（不留下删了一半的会话）；
    // 旧实现先删会话再扫描，扫描出错会把消息变成孤儿。
    let tm = tree("messages")?;
    let msg_keys: Vec<Vec<u8>> = try_scan_prefix(&tm, &format!("m:{id}:"))?
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    let t = tree("conversations")?;
    t.remove(key("c", id)).map_err(|e| format!("Del: {e}"))?;
    for k in msg_keys {
        tm.remove(k).map_err(|e| format!("Del msg: {e}"))?;
    }
    Ok(())
}

pub fn rename_conv(id: &str, title: &str, updated_at: &str) -> Result<(), String> {
    update_conv(id, title, updated_at)
}

/// Persist the auto-memory summary + the message count it was computed from.
/// Read-modify-write (like `update_conv`), so it never clobbers other fields.
pub fn update_conv_summary(
    id: &str,
    summary: &str,
    summary_msg_count: i64,
    updated_at: &str,
) -> Result<(), String> {
    validate_id("会话 id", id)?;
    let t = tree("conversations")?;
    if let Some(raw) = t.get(key("c", id)).map_err(|e| format!("Get: {e}"))? {
        let mut c: Conversation = serde_json::from_slice(&raw).map_err(|e| format!("De: {e}"))?;
        c.summary = summary.to_string();
        c.summary_msg_count = summary_msg_count;
        c.updated_at = updated_at.to_string();
        t.insert(
            key("c", id),
            serde_json::to_vec(&c).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Update: {e}"))?;
    }
    Ok(())
}
