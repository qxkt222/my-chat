// src/commands/draw.rs :: types (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

/// 单张图片的下载上限:超过即中止，防止错误页面/异常大响应写满磁盘。
pub(crate) const MAX_IMAGE_BYTES: usize = 32 * 1024 * 1024;

/// `ComfyUI` 轮询间隔与总 deadline。
pub(crate) const COMFY_POLL_INTERVAL: Duration = Duration::from_secs(1);

pub(crate) const COMFY_TIMEOUT: Duration = Duration::from_mins(10);

/// `ComfyUI` 内置 txt2img 工作流(API 格式)。允许用户粘贴导出的工作流覆盖。
pub(crate) const DEFAULT_COMFY_WORKFLOW: &str = r#"{
  "4": { "class_type": "CheckpointLoaderSimple", "inputs": { "ckpt_name": "{{model}}" } },
  "5": { "class_type": "EmptyLatentImage", "inputs": { "width": {{width}}, "height": {{height}}, "batch_size": 1 } },
  "6": { "class_type": "CLIPTextEncode", "inputs": { "text": "{{prompt}}", "clip": ["4", 1] } },
  "7": { "class_type": "CLIPTextEncode", "inputs": { "text": "{{negative}}", "clip": ["4", 1] } },
  "3": { "class_type": "KSampler", "inputs": { "seed": {{seed}}, "steps": {{steps}}, "cfg": {{cfg}}, "sampler_name": "{{sampler}}", "scheduler": "normal", "denoise": 1.0, "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0] } },
  "8": { "class_type": "VAEDecode", "inputs": { "samples": ["3", 0], "vae": ["4", 2] } },
  "9": { "class_type": "SaveImage", "inputs": { "filename_prefix": "my-chat", "images": ["8", 0] } }
}"#;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawRequest {
    pub engine: String,
    pub base_url: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub negative_prompt: Option<String>,
    #[serde(default)]
    pub size: String,
    #[serde(default)]
    pub steps: Option<u32>,
    #[serde(default)]
    pub cfg_scale: Option<f32>,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub sampler: Option<String>,
    #[serde(default)]
    pub workflow_json: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenImage {
    pub path: String,
    pub mime: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawServiceInfo {
    pub online: bool,
    pub models: Vec<String>,
    pub samplers: Vec<String>,
}
