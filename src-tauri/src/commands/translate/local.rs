// src/commands/translate.rs :: local (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use reqwest::Client;
use serde::Deserialize;
use std::time::Duration;

use super::chunk::{chunk_text, LOCAL_CHUNK_MAX};

use super::types::LocalLlm;

/// 本地模型的 system prompt：用户留空时给一条明确的翻译指令。
pub(crate) fn local_system_prompt(llm: &LocalLlm, target: &str) -> String {
    let configured = llm.system_prompt.trim();
    if configured.is_empty() {
        format!(
            "You are a professional translator. Translate the user's text into {target}. \
             Output only the translation, without explanations or commentary."
        )
    } else {
        configured.to_string()
    }
}

pub(crate) fn local_request_body(llm: &LocalLlm, target: &str, chunk: &str) -> serde_json::Value {
    serde_json::json!({
        "model": llm.model.trim(),
        "messages": [
            { "role": "system", "content": local_system_prompt(llm, target) },
            { "role": "user", "content": chunk }
        ],
        "temperature": llm.temperature,
        "stream": false
    })
}

pub(crate) fn local_timeout(llm: &LocalLlm) -> Duration {
    let secs = if llm.timeout_secs == 0 {
        120
    } else {
        llm.timeout_secs.clamp(5, 600)
    };
    Duration::from_secs(secs)
}

pub(crate) async fn local_translate(
    text: &str,
    target: &str,
    local: Option<&LocalLlm>,
) -> Result<String, String> {
    let llm = local.ok_or_else(|| "未配置本地翻译模型(设置 → 翻译 → 本地)".to_string())?;
    if llm.base_url.trim().is_empty() {
        return Err("未配置本地模型服务地址(设置 → 翻译 → 本地)".to_string());
    }
    if llm.model.trim().is_empty() {
        return Err("未配置本地模型名称(设置 → 翻译 → 本地)".to_string());
    }
    let chunks = chunk_text(text, LOCAL_CHUNK_MAX);
    if chunks.is_empty() {
        return Ok(String::new());
    }
    let client = crate::net::long_client();
    let url = crate::net::openai_api_url(&llm.base_url, "chat/completions");
    let timeout = local_timeout(llm);
    let mut out = String::new();
    for (i, chunk) in chunks.iter().enumerate() {
        let request = crate::net::with_bearer(
            client
                .post(&url)
                .timeout(timeout)
                .json(&local_request_body(llm, target, chunk)),
            &llm.api_key,
        );
        let resp = request
            .send()
            .await
            .map_err(|e| format!("本地翻译请求失败: {e}"))?;
        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(format!(
                "本地翻译错误 HTTP {}: {}",
                status.as_u16(),
                crate::net::truncate_for_error(&body)
            ));
        }
        let json: serde_json::Value = resp.json().await.map_err(|e| format!("解析失败: {e}"))?;
        let piece = json["choices"][0]["message"]["content"]
            .as_str()
            .ok_or_else(|| {
                format!(
                    "本地翻译响应无 content: {}",
                    crate::net::truncate_for_error(&json.to_string())
                )
            })?;
        if i > 0 {
            out.push_str("\n\n");
        }
        out.push_str(piece);
    }
    Ok(out)
}

/// 探测本地 `OpenAI` 兼容端点可用模型：`GET {base}/v1/models`。
#[tauri::command]
pub async fn probe_local_llm(base_url: String, api_key: String) -> Result<Vec<String>, String> {
    if base_url.trim().is_empty() {
        return Err("未配置本地模型服务地址(设置 → 翻译 → 本地)".to_string());
    }
    let url = crate::net::openai_api_url(&base_url, "models");
    let client = crate::net::long_client();
    let request =
        crate::net::with_bearer(client.get(&url).timeout(Duration::from_secs(30)), &api_key);
    let resp = request
        .send()
        .await
        .map_err(|e| format!("连接本地模型服务失败: {e}"))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "本地模型服务返回 HTTP {}: {}",
            status.as_u16(),
            crate::net::truncate_for_error(&body)
        ));
    }
    let json: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("解析模型列表失败: {e}"))?;
    let models: Vec<String> = json["data"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item["id"].as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    Ok(models)
}
