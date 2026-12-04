// src/commands/draw.rs :: openai (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use super::save::{decode_b64_image, download_image, save_image};

use super::types::{DrawRequest, GenImage};

pub(crate) fn openai_request_body(req: &DrawRequest) -> Value {
    let mut body = json!({ "prompt": req.prompt, "n": 1 });
    if let Some(model) = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
    {
        body["model"] = json!(model);
    }
    let size = req.size.trim();
    if !size.is_empty() {
        body["size"] = json!(size);
    }
    body
}

pub(crate) async fn openai_generate(req: &DrawRequest) -> Result<Vec<GenImage>, String> {
    let url = crate::net::openai_images_url(&req.base_url);
    let client = crate::net::image_client();
    let body = openai_request_body(req);
    let request = crate::net::with_bearer(
        client
            .post(&url)
            .header("Content-Type", "application/json")
            .json(&body),
        req.api_key.as_deref().unwrap_or(""),
    );
    let resp = request.send().await.map_err(|e| format!("请求失败: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "图片接口错误 {}: {}",
            status.as_u16(),
            crate::net::truncate_for_error(&text)
        ));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析响应失败: {e}"))?;
    // OpenAI 返回 data[n].url 或 data[n].b64_json
    let items = json["data"]
        .as_array()
        .ok_or_else(|| "响应缺少 data 数组".to_string())?;
    if items.is_empty() {
        return Err("图片接口未返回图片".to_string());
    }
    let mut out = Vec::new();
    for item in items {
        if let Some(remote) = item["url"].as_str().filter(|u| !u.trim().is_empty()) {
            let bytes = download_image(&client, remote).await?;
            out.push(save_image(&bytes)?);
        } else if let Some(b64) = item["b64_json"].as_str() {
            let bytes = decode_b64_image(b64)?;
            out.push(save_image(&bytes)?);
        }
    }
    if out.is_empty() {
        return Err("响应既无 url 也无 b64_json".to_string());
    }
    Ok(out)
}

pub(crate) fn random_seed() -> i64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    (nanos & u128::from(i64::MAX as u64)) as i64
}

pub(crate) fn parse_dim(raw: Option<&str>) -> u32 {
    raw.and_then(|v| v.trim().parse::<u32>().ok())
        .filter(|v| (64..=4096).contains(v))
        .unwrap_or(1024)
}

/// 解析 `1024x1024`；非法/缺省回落到 1024×1024。
#[must_use]
pub(crate) fn parse_size(size: &str) -> (u32, u32) {
    let lower = size.trim().to_ascii_lowercase();
    let mut parts = lower.split('x');
    (parse_dim(parts.next()), parse_dim(parts.next()))
}

/// 把文本转义成可嵌入 JSON 字符串字面量的内容（不含两端引号）。
pub(crate) fn json_escape(value: &str) -> String {
    let quoted = Value::String(value.to_string()).to_string();
    quoted
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or(value)
        .to_string()
}
