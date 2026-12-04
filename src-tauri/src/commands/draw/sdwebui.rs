// src/commands/draw.rs :: sdwebui (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use super::openai::parse_size;

use super::save::{decode_b64_image, save_image};

use super::types::{DrawRequest, GenImage};

pub(crate) fn sdwebui_request_body(req: &DrawRequest) -> Value {
    let (width, height) = parse_size(&req.size);
    let sampler = req
        .sampler
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Euler a");
    json!({
        "prompt": req.prompt,
        "negative_prompt": req.negative_prompt.as_deref().unwrap_or(""),
        "width": width,
        "height": height,
        "steps": req.steps.unwrap_or(20),
        "cfg_scale": req.cfg_scale.unwrap_or(7.0),
        "sampler_name": sampler,
        "seed": req.seed.unwrap_or(-1),
        "n": 1
    })
}

pub(crate) async fn sdwebui_generate(req: &DrawRequest) -> Result<Vec<GenImage>, String> {
    let base = crate::net::normalize_base_url(&req.base_url);
    if base.is_empty() {
        return Err("未配置 SD WebUI 服务地址(设置 → 绘图)".to_string());
    }
    let client = crate::net::image_client();
    let request = crate::net::with_bearer(
        client
            .post(format!("{base}/sdapi/v1/txt2img"))
            .header("Content-Type", "application/json")
            .json(&sdwebui_request_body(req)),
        req.api_key.as_deref().unwrap_or(""),
    );
    let resp = request.send().await.map_err(|e| format!("请求失败: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "SD WebUI 错误 {}: {}",
            status.as_u16(),
            crate::net::truncate_for_error(&text)
        ));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析响应失败: {e}"))?;
    let images = json["images"]
        .as_array()
        .ok_or_else(|| "SD WebUI 响应缺少 images 数组".to_string())?;
    if images.is_empty() {
        return Err("SD WebUI 未返回图片".to_string());
    }
    let mut out = Vec::new();
    for image in images {
        let raw = image
            .as_str()
            .ok_or_else(|| "SD WebUI 图片条目不是字符串".to_string())?;
        let bytes = decode_b64_image(raw)?;
        out.push(save_image(&bytes)?);
    }
    Ok(out)
}
