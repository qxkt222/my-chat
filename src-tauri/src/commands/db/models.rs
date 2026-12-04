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
