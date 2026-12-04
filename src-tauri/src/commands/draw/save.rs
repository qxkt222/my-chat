// src/commands/draw.rs :: save (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use super::types::{GenImage, MAX_IMAGE_BYTES};

pub(crate) async fn download_image(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("下载图片失败: {e}"))?;
    // 客户端禁用了重定向(RS-07):3xx 会原样返回，不能把跳转页当成图片。
    if !resp.status().is_success() {
        return Err(format!(
            "下载图片失败: HTTP {}（客户端不跟随重定向）",
            resp.status().as_u16()
        ));
    }
    read_image_response(resp).await
}

/// 流式读取图片响应：状态码 + Content-Type 预检 + 大小上限；
/// 魔数校验在 `save_image` 落盘前完成。
pub(crate) async fn read_image_response(mut resp: reqwest::Response) -> Result<Vec<u8>, String> {
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "下载图片失败: HTTP {}: {}",
            status.as_u16(),
            crate::net::truncate_for_error(&body)
        ));
    }
    if let Some(content_type) = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        let lowered = content_type.to_ascii_lowercase();
        if lowered.starts_with("text/") || lowered.contains("json") || lowered.contains("html") {
            return Err(format!("响应不是图片(Content-Type: {lowered})"));
        }
    }
    if let Some(len) = resp.content_length() {
        if len > MAX_IMAGE_BYTES as u64 {
            return Err(too_large_message());
        }
    }
    let mut out = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取图片失败: {e}"))?
    {
        append_with_cap(&mut out, &chunk, MAX_IMAGE_BYTES)?;
    }
    if out.is_empty() {
        return Err("下载到的图片为空".to_string());
    }
    Ok(out)
}

pub(crate) fn too_large_message() -> String {
    format!(
        "图片超过大小上限（{} MiB），已中止下载",
        MAX_IMAGE_BYTES / (1024 * 1024)
    )
}

/// 按上限累加一片数据；超限返回错误(测试直接覆盖这条路径)。
pub(crate) fn append_with_cap(buf: &mut Vec<u8>, chunk: &[u8], max: usize) -> Result<(), String> {
    let new_len = buf
        .len()
        .checked_add(chunk.len())
        .ok_or_else(|| "图片大小溢出".to_string())?;
    if new_len > max {
        return Err(too_large_message());
    }
    buf.extend_from_slice(chunk);
    Ok(())
}

pub(crate) fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if bytes.starts_with(&PNG_MAGIC) {
        Some("image/png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else {
        None
    }
}

pub(crate) fn extension_for(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => "gif",
    }
}

/// T-076：UUID 文件名 —— 同一毫秒并发出图也不会互相覆盖。
pub(crate) fn unique_image_name(mime: &str) -> String {
    format!("gen-{}.{}", Uuid::new_v4().simple(), extension_for(mime))
}

/// 校验魔数后以「临时文件 + rename」原子落盘，返回路径与 MIME。
pub(crate) fn save_image(bytes: &[u8]) -> Result<GenImage, String> {
    let mime = sniff_image_mime(bytes)
        .ok_or_else(|| "下载内容不是支持的图片格式(PNG/JPEG/WebP/GIF)".to_string())?;
    let dir = app_generated_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败: {e}"))?;
    let name = unique_image_name(mime);
    let final_path = dir.join(&name);
    let tmp_path = dir.join(format!(".{name}.tmp"));
    std::fs::write(&tmp_path, bytes).map_err(|e| format!("写入图片失败: {e}"))?;
    std::fs::rename(&tmp_path, &final_path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("写入图片失败: {e}")
    })?;
    Ok(GenImage {
        path: final_path.to_string_lossy().into_owned(),
        mime: mime.to_string(),
    })
}

/// 去掉 `data:image/png;base64,` 前缀(`SD WebUI` 部分分支会带)。
pub(crate) fn strip_data_url(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(idx) = trimmed.find(";base64,") {
        if trimmed[..idx].starts_with("data:") {
            return &trimmed[idx + ";base64,".len()..];
        }
    }
    trimmed
}

pub(crate) fn decode_b64_image(raw: &str) -> Result<Vec<u8>, String> {
    let payload = strip_data_url(raw);
    // 解码前按长度预判:base64 每 4 字符 ≈ 3 字节
    if payload.len() / 4 * 3 > MAX_IMAGE_BYTES {
        return Err(too_large_message());
    }
    base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|e| format!("Base64 解码失败: {e}"))
}

pub(crate) fn app_generated_dir() -> PathBuf {
    let base = std::env::var("APPDATA").map_or_else(
        |_| {
            PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
                .join("AppData")
                .join("Roaming")
        },
        PathBuf::from,
    );
    base.join("com.my-chat").join("generated")
}
