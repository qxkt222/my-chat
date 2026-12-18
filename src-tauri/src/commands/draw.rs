// commands/draw.rs — 图片生成(OpenAI 兼容 / ComfyUI / SD WebUI)
//
// 契约(阶段 2a):
//  - `generate_image(DrawRequest)` 按 `engine` 分派 openai | comfyui | sdwebui;
//  - 返回值改为多图 `Vec<GenImage>`(新引擎一次可能出多张);
//  - 下载必须限大小(32 MiB)、校验 PNG/JPEG 魔数、临时文件 + rename 原子落盘;
//  - URL 归一化统一走 `net::normalize_base_url`。

#![allow(unused_imports)]

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

mod comfyui;
mod command;
mod openai;
mod probe;
mod save;
mod sdwebui;
#[cfg(test)]
mod tests;
mod types;

pub(crate) use comfyui::{
    comfy_download, comfy_image_refs, comfy_workflow, comfyui_generate, get_json, render_workflow,
};
pub use command::{
    __cmd__draw_history_delete, __cmd__draw_history_list, __cmd__draw_history_save,
    __cmd__generate_image, __tauri_command_name_draw_history_delete,
    __tauri_command_name_draw_history_list, __tauri_command_name_draw_history_save,
    __tauri_command_name_generate_image, draw_history_delete, draw_history_list, draw_history_save,
    generate_image,
};
pub(crate) use openai::{
    json_escape, openai_generate, openai_request_body, parse_dim, parse_size, random_seed,
};
pub use probe::{
    __cmd__probe_draw_service, __tauri_command_name_probe_draw_service, probe_draw_service,
};
pub(crate) use probe::{probe_comfyui, probe_openai, probe_sdwebui, strings_at};
pub(crate) use save::{
    app_generated_dir, append_with_cap, decode_b64_image, download_image, extension_for,
    read_image_response, save_image, sniff_image_mime, strip_data_url, too_large_message,
    unique_image_name,
};
pub(crate) use sdwebui::{sdwebui_generate, sdwebui_request_body};
pub use types::{DrawRequest, DrawServiceInfo, GenImage};
pub(crate) use types::{
    COMFY_POLL_INTERVAL, COMFY_TIMEOUT, DEFAULT_COMFY_WORKFLOW, MAX_IMAGE_BYTES,
};
