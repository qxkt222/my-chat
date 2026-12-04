// src/db/settings.rs :: keys (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{encryption, key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

use super::sanitize::{is_sensitive_key, migrate_plaintext_sensitive};

/// 读取并在必要时解密。敏感键的旧明文会被惰性迁移为密文（best-effort）。
pub(crate) fn get_setting_in(t: &sled::Tree, key_name: &str) -> Result<String, String> {
    let Some(bytes) = t.get(key("s", key_name)).map_err(|e| format!("Get: {e}"))? else {
        return Ok(String::new());
    };
    let stored = String::from_utf8_lossy(&bytes).to_string();

    if let Some(encoded) = stored.strip_prefix("ENC:") {
        // 解不开就返回 Err：静默返回空串会让「key 丢了」无从发现
        return encryption::decrypt(encoded);
    }

    migrate_plaintext_sensitive(t, key_name, &stored);
    Ok(stored)
}

/// 敏感键必须经 DPAPI 加密后落库；加密失败返回 `Err`，绝不回落明文。
pub(crate) fn save_setting_in(t: &sled::Tree, key_name: &str, value: &str) -> Result<(), String> {
    let stored = if is_sensitive_key(key_name) && !value.is_empty() {
        let enc = encryption::encrypt(value)?;
        format!("ENC:{enc}")
    } else {
        value.to_string()
    };
    t.insert(key("s", key_name), stored.as_bytes())
        .map_err(|e| format!("Save: {e}"))?;
    Ok(())
}

pub fn get_setting(key_name: &str) -> Result<String, String> {
    let t = tree("settings")?;
    get_setting_in(&t, key_name)
}

pub fn save_setting(key_name: &str, value: &str) -> Result<(), String> {
    let t = tree("settings")?;
    save_setting_in(&t, key_name, value)
}
