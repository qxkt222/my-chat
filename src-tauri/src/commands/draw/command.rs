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
