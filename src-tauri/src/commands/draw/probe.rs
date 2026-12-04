// src/commands/draw.rs :: probe (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use super::comfyui::get_json;

use super::types::DrawServiceInfo;

/// 探测出图服务：返回在线状态、模型列表、采样器列表。
///
/// 服务离线时返回 `Ok(DrawServiceInfo { online: false, .. })` 而不是 Err，
/// 让 UI 可以把「未启动」与「请求参数错误」区分开；地址为空才是配置错误。
#[tauri::command]
pub async fn probe_draw_service(
    engine: String,
    base_url: String,
    api_key: String,
) -> Result<DrawServiceInfo, String> {
    let base = crate::net::normalize_base_url(&base_url);
    if base.is_empty() {
        return Err("未配置绘图服务地址(设置 → 绘图)".to_string());
    }
    let client = crate::net::long_client();
    let info = match engine.trim() {
        "comfyui" => probe_comfyui(&client, &base, &api_key).await,
        "sdwebui" => probe_sdwebui(&client, &base, &api_key).await,
        _ => probe_openai(&client, &base, &api_key).await,
    };
    Ok(info)
}

pub(crate) fn strings_at(value: &Value, pointer: &str) -> Vec<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) async fn probe_comfyui(
    client: &reqwest::Client,
    base: &str,
    api_key: &str,
) -> DrawServiceInfo {
    let mut info = DrawServiceInfo::default();
    let timeout = Duration::from_secs(15);
    if let Ok(json) = get_json(
        client,
        &format!("{base}/object_info/CheckpointLoaderSimple"),
        api_key,
        timeout,
    )
    .await
    {
        info.online = true;
        info.models = strings_at(&json, "/CheckpointLoaderSimple/input/required/ckpt_name/0");
    }
    if let Ok(json) = get_json(
        client,
        &format!("{base}/object_info/KSampler"),
        api_key,
        timeout,
    )
    .await
    {
        info.online = true;
        info.samplers = strings_at(&json, "/KSampler/input/required/sampler_name/0");
    }
    info
}

pub(crate) async fn probe_sdwebui(
    client: &reqwest::Client,
    base: &str,
    api_key: &str,
) -> DrawServiceInfo {
    let mut info = DrawServiceInfo::default();
    let timeout = Duration::from_secs(15);
    if let Ok(json) = get_json(
        client,
        &format!("{base}/sdapi/v1/sd-models"),
        api_key,
        timeout,
    )
    .await
    {
        info.online = true;
        info.models = json
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        item["title"]
                            .as_str()
                            .or_else(|| item["model_name"].as_str())
                            .map(String::from)
                    })
                    .collect()
            })
            .unwrap_or_default();
    }
    if let Ok(json) = get_json(
        client,
        &format!("{base}/sdapi/v1/samplers"),
        api_key,
        timeout,
    )
    .await
    {
        info.online = true;
        info.samplers = json
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item["name"].as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
    }
    info
}

pub(crate) async fn probe_openai(
    client: &reqwest::Client,
    base: &str,
    api_key: &str,
) -> DrawServiceInfo {
    let mut info = DrawServiceInfo::default();
    if let Ok(json) = get_json(
        client,
        &crate::net::openai_api_url(base, "models"),
        api_key,
        Duration::from_secs(15),
    )
    .await
    {
        info.online = true;
        info.models = json["data"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item["id"].as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
    }
    info
}
