// src/db/settings.rs :: model (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{encryption, key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ModelConfig {
    pub name: String,
    pub provider: String,
    pub api_url: String,
    pub api_key_encrypted: String,
    pub model: String,
    pub params_json: String,
    /// T-040：`list_models_decrypted` 解不开密文时置 true —— 这是「key 存在但
    /// 本次不可用」的专用标记，与「本来就没有 key」区分开，前端据此禁止回写。
    /// 不落库（false 时不序列化），旧数据缺该字段 → false。
    #[serde(default, skip_serializing_if = "is_false")]
    pub api_key_locked: bool,
}

#[allow(clippy::trivially_copy_pass_by_ref)] // serde(skip_serializing_if) 要求 &bool
pub(crate) fn is_false(v: &bool) -> bool {
    !*v
}

pub fn save_model(m: &ModelConfig) -> Result<(), String> {
    let t = tree("models")?;
    save_model_in(&t, m)
}

/// [`save_model`] 的可测核心（`tree` 注入）。
///
/// T-040：空 key 的语义是「本次没有可用明文」（新增模型，或 DPAPI 解密失败
/// 后前端拿到的是空串），**不能**把库里已有的密文覆盖成空串 —— 旧实现直接
/// 写入空值，用户只是改个 `api_url` 就把 key 永久丢了。空 key 时保留原密文。
pub(crate) fn save_model_in(t: &sled::Tree, m: &ModelConfig) -> Result<(), String> {
    // 加密失败必须显式失败：回落明文会把 DPAPI 加密整个架空，
    // 而且用户以为「保存成功」的 key 其实已落盘为明文。
    // 失败原因已由 encryption 层落到 chat_errors.log。
    let existing = t
        .get(key("m", &m.name))
        .map_err(|e| format!("读取已有模型失败: {e}"))?
        .and_then(|raw| serde_json::from_slice::<ModelConfig>(&raw).ok());
    let stored_key = existing
        .as_ref()
        .map_or("", |e| e.api_key_encrypted.as_str());
    let incoming = m.api_key_encrypted.as_str();
    let encrypted = if !incoming.is_empty() && !incoming.starts_with("ENC:") {
        format!("ENC:{}", encryption::encrypt(incoming)?)
    } else if incoming.is_empty() && !stored_key.is_empty() {
        // T-040：空值不覆盖已有密文
        stored_key.to_string()
    } else {
        incoming.to_string()
    };
    let mc = ModelConfig {
        api_key_encrypted: encrypted,
        // 标记只用于「本次读取」语义，绝不落库
        api_key_locked: false,
        ..m.clone()
    };
    t.insert(
        key("m", &m.name),
        serde_json::to_vec(&mc).map_err(|e| format!("Ser: {e}"))?,
    )
    .map_err(|e| format!("Save: {e}"))?;
    Ok(())
}

pub(crate) fn list_models_in(t: &sled::Tree) -> Result<Vec<ModelConfig>, String> {
    let mut list = Vec::new();
    for (k, v) in try_scan_prefix(t, "m:")? {
        match serde_json::from_slice::<ModelConfig>(&v) {
            Ok(m) => list.push(m),
            Err(e) => log_corrupt_record("list_models", &k, &e.to_string()),
        }
    }
    Ok(list)
}

pub fn list_models() -> Result<Vec<ModelConfig>, String> {
    list_models_in(&tree("models")?)
}

/// List models with API keys decrypted (used by the frontend for requests)
pub fn list_models_decrypted() -> Result<Vec<ModelConfig>, String> {
    list_models_decrypted_in(&tree("models")?)
}

/// [`list_models_decrypted`] 的可测核心。
///
/// T-040：解密失败不再「降级为空串」了事 —— 空串与「本来没有 key」不可区分，
/// 前端下一次 save 会把空值回写、永久覆盖原密文。这里置 `api_key_locked`
/// 标记（专用错误通道），并有 [`save_model_in`] 的空值保留兜底。
pub(crate) fn list_models_decrypted_in(t: &sled::Tree) -> Result<Vec<ModelConfig>, String> {
    let mut list = Vec::new();
    for (k, v) in try_scan_prefix(t, "m:")? {
        let Ok(mut m) = serde_json::from_slice::<ModelConfig>(&v) else {
            log_corrupt_record("list_models_decrypted", &k, "JSON 解析失败");
            continue;
        };
        if m.api_key_encrypted.starts_with("ENC:") {
            if let Ok(plain) = encryption::decrypt(&m.api_key_encrypted[4..]) {
                m.api_key_encrypted = plain;
            } else {
                // 失败原因已由 encryption 层落盘；这里只标记「密文仍在、本次不可用」
                m.api_key_encrypted.clear();
                m.api_key_locked = true;
            }
        }
        list.push(m);
    }
    Ok(list)
}

#[allow(dead_code)]
pub fn get_model_decrypted(name: &str) -> Result<ModelConfig, String> {
    let t = tree("models")?;
    let raw = t
        .get(key("m", name))
        .map_err(|e| format!("Get: {e}"))?
        .ok_or("Model not found".to_string())?;
    let mut m: ModelConfig = serde_json::from_slice(&raw).map_err(|e| format!("De: {e}"))?;
    if m.api_key_encrypted.starts_with("ENC:") {
        if let Ok(plain) = encryption::decrypt(&m.api_key_encrypted[4..]) {
            m.api_key_encrypted = plain;
        } else {
            // T-040：解不开时返回专用标记，不伪装成「空 key」
            m.api_key_encrypted.clear();
            m.api_key_locked = true;
        }
    }
    Ok(m)
}

pub fn delete_model(name: &str) -> Result<(), String> {
    tree("models")?
        .remove(key("m", name))
        .map_err(|e| format!("Del: {e}"))?;
    Ok(())
}

pub fn delete_all_models() -> Result<(), String> {
    let t = tree("models")?;
    t.clear().map_err(|e| format!("Clear: {e}"))?;
    Ok(())
}
