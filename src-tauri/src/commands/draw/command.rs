// src/commands/draw.rs :: command (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use super::comfyui::comfyui_generate;

use super::openai::openai_generate;

use super::sdwebui::sdwebui_generate;

use super::types::{DrawRequest, GenImage};

/// 生成图片并返回落盘后的多图列表。`engine` 为空/未知时按 openai 兼容处理。
#[tauri::command]
pub async fn generate_image(req: DrawRequest) -> Result<Vec<GenImage>, String> {
    match req.engine.trim() {
        "comfyui" => comfyui_generate(&req).await,
        "sdwebui" => sdwebui_generate(&req).await,
        _ => openai_generate(&req).await,
    }
}

// ── 绘图历史（契约冻结）────────────────────────────────
//
// draw_history_list() -> Vec<{id,prompt,image_path,created_at}>
// draw_history_save(id?, prompt, image_path) -> id
// draw_history_delete(id) -> ()
//
// `id` 是可选参数：任务书的正向契约只有 prompt/image_path，前端「重新生成/
// 覆盖」场景会带上原 id（b4 的前端契约写了 id?）。Tauri 对 Option 参数按
// 可选处理，不传也不会报 invalid args。

#[tauri::command]
pub fn draw_history_list() -> Result<Vec<crate::db::draw_history::DrawRecord>, String> {
    crate::db::draw_history::list()
}

#[tauri::command]
pub fn draw_history_save(
    id: Option<String>,
    prompt: String,
    image_path: String,
) -> Result<String, String> {
    crate::db::draw_history::save(id.as_deref(), &prompt, &image_path)
}

#[tauri::command]
pub fn draw_history_delete(id: String) -> Result<(), String> {
    crate::db::draw_history::delete(&id)
}
