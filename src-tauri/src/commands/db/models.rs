// src/commands/db.rs :: models (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db;
use serde::{Deserialize, Serialize};

use super::dto::ModelDto;

#[allow(clippy::trivially_copy_pass_by_ref)] // serde(skip_serializing_if) 要求 &bool
pub(crate) fn is_false(v: &bool) -> bool {
    !*v
}

#[tauri::command]
pub fn save_model(model: ModelDto) -> Result<(), String> {
    db::settings::save_model(&db::settings::ModelConfig {
        name: model.name,
        provider: model.provider,
        api_url: model.api_url,
        api_key_encrypted: model.api_key_encrypted,
        model: model.model,
        params_json: model.params_json,
        api_key_locked: model.api_key_locked,
    })
}

#[tauri::command]
pub fn list_models() -> Result<Vec<ModelDto>, String> {
    db::settings::list_models().map(|list| {
        list.into_iter()
            .map(|m| ModelDto {
                name: m.name,
                provider: m.provider,
                api_url: m.api_url,
                api_key_encrypted: m.api_key_encrypted,
                model: m.model,
                params_json: m.params_json,
                api_key_locked: m.api_key_locked,
            })
            .collect()
    })
}

#[tauri::command]
pub fn list_models_decrypted() -> Result<Vec<ModelDto>, String> {
    db::settings::list_models_decrypted().map(|list| {
        list.into_iter()
            .map(|m| ModelDto {
                name: m.name,
                provider: m.provider,
                api_url: m.api_url,
                api_key_encrypted: m.api_key_encrypted,
                model: m.model,
                params_json: m.params_json,
                api_key_locked: m.api_key_locked,
            })
            .collect()
    })
}

#[tauri::command]
pub fn delete_model(name: String) -> Result<(), String> {
    db::settings::delete_model(&name)
}

#[tauri::command]
pub fn delete_all_models() -> Result<(), String> {
    db::settings::delete_all_models()
}

#[tauri::command]
pub fn get_setting(key: String) -> Result<String, String> {
    db::settings::get_setting(&key)
}

#[tauri::command]
pub fn save_setting(key: String, value: String) -> Result<(), String> {
    db::settings::save_setting(&key, &value)
}

/// 批量读取设置的核心逻辑：逐键调用 `fetch`，未找到/出错的键给空串。
pub(crate) fn collect_settings(
    keys: Vec<String>,
    mut fetch: impl FnMut(&str) -> Result<String, String>,
) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::with_capacity(keys.len());
    for key in keys {
        let value = fetch(&key).unwrap_or_default();
        map.insert(key, value);
    }
    map
}

/// 一次 IPC 批量读取多个设置键（§4 阶段 2 启动优化）；未知键返回空串。
#[tauri::command]
#[allow(clippy::unnecessary_wraps)] // Tauri 命令签名按契约返回 Result
pub fn get_settings_batch(
    keys: Vec<String>,
) -> Result<std::collections::HashMap<String, String>, String> {
    Ok(collect_settings(keys, db::settings::get_setting))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collect_settings_empty_keys_is_empty_map() {
        let map = collect_settings(Vec::new(), |_| Ok("x".to_string()));
        assert!(map.is_empty());
    }

    #[test]
    fn collect_settings_maps_values_and_errors_to_empty_string() {
        let keys = vec!["a".to_string(), "missing".to_string(), "broken".to_string()];
        let map = collect_settings(keys, |key| match key {
            "a" => Ok("value-a".to_string()),
            "broken" => Err("注入的读取失败".to_string()),
            _ => Ok(String::new()),
        });
        assert_eq!(map.get("a").map(String::as_str), Some("value-a"));
        assert_eq!(map.get("missing").map(String::as_str), Some(""));
        assert_eq!(map.get("broken").map(String::as_str), Some(""));
    }
}
