// src/commands/translate.rs :: providers (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use reqwest::Client;
use serde::Deserialize;
use std::time::Duration;

use super::chunk::{chunk_text, CHUNK_MAX};

use super::command::build_client;

use super::retry::{retry_backoff, send_text, TRANSLATE_MAX_ATTEMPTS, TRANSLATE_RETRY_BASE};

pub(crate) async fn google_translate(
    text: &str,
    target: &str,
    proxy_url: &str,
) -> Result<String, String> {
    let client = build_client(proxy_url)?;
    let chunks = chunk_text(text, CHUNK_MAX);
    if chunks.is_empty() {
        return Ok(String::new());
    }
    let mut out = String::new();
    for (i, q) in chunks.iter().enumerate() {
        // T-015：长文本用 GET query 会撞 414（URI 过长），改 POST 表单提交 body。
        // T-074：单块请求 429/5xx 指数退避重试。
        let body = retry_backoff(TRANSLATE_MAX_ATTEMPTS, TRANSLATE_RETRY_BASE, || {
            let request = client
                .post("https://translate.googleapis.com/translate_a/single")
                .form(&[
                    ("client", "gtx"),
                    ("sl", "auto"),
                    ("tl", target),
                    ("dt", "t"),
                    ("q", q.as_str()),
                ]);
            async move { send_text("Google 翻译", request).await }
        })
        .await?;
        let json: serde_json::Value =
            serde_json::from_str(&body).map_err(|e| format!("解析失败: {e}"))?;
        // translate_a 响应:[[["译文","原文",...],...],...] — 取 [0][n][0]
        if let Some(segs) = json
            .as_array()
            .and_then(|a| a.first())
            .and_then(|v| v.as_array())
        {
            for seg in segs {
                if let Some(s) = seg
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|v| v.as_str())
                {
                    out.push_str(s);
                }
            }
        }
        if i + 1 < chunks.len() {
            out.push_str("\n\n");
        }
    }
    Ok(out)
}

pub(crate) async fn deepl_translate(
    text: &str,
    target: &str,
    key: &str,
    proxy_url: &str,
) -> Result<String, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("未配置 DeepL API Key(设置 → 翻译)".to_string());
    }
    let client = build_client(proxy_url)?;
    // 免费 key(以 :fx 结尾)走 api-free,否则走 api
    let base = if key.ends_with(":fx") {
        "https://api-free.deepl.com"
    } else {
        "https://api.deepl.com"
    };
    let chunks = chunk_text(text, CHUNK_MAX);
    if chunks.is_empty() {
        return Ok(String::new());
    }
    let mut out = String::new();
    for (i, chunk) in chunks.iter().enumerate() {
        let body = retry_backoff(TRANSLATE_MAX_ATTEMPTS, TRANSLATE_RETRY_BASE, || {
            let request = client
                .post(format!("{base}/v2/translate"))
                .header("Authorization", format!("DeepL-Auth-Key {key}"))
                .json(&serde_json::json!({ "text": [chunk], "target_lang": target }));
            async move { send_text("DeepL", request).await }
        })
        .await?;
        let json: serde_json::Value =
            serde_json::from_str(&body).map_err(|e| format!("解析失败: {e}"))?;
        let piece = json["translations"][0]["text"]
            .as_str()
            .ok_or_else(|| "DeepL 响应无译文".to_string())?;
        if i > 0 {
            out.push_str("\n\n");
        }
        out.push_str(piece);
    }
    Ok(out)
}

pub(crate) async fn libre_translate(
    text: &str,
    target: &str,
    url: &str,
    proxy_url: &str,
) -> Result<String, String> {
    let base = url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err(
            "未配置 LibreTranslate 服务地址(设置 → 翻译,如自托管 http://localhost:5000 或公共实例)"
                .to_string(),
        );
    }
    let client = build_client(proxy_url)?;
    let chunks = chunk_text(text, CHUNK_MAX);
    if chunks.is_empty() {
        return Ok(String::new());
    }
    let mut out = String::new();
    for (i, chunk) in chunks.iter().enumerate() {
        let body = retry_backoff(TRANSLATE_MAX_ATTEMPTS, TRANSLATE_RETRY_BASE, || {
            let request = client
                .post(format!("{base}/translate"))
                .json(&serde_json::json!({
                    "q": chunk,
                    "source": "auto",
                    "target": target,
                    "format": "text"
                }));
            async move { send_text("LibreTranslate", request).await }
        })
        .await?;
        let json: serde_json::Value =
            serde_json::from_str(&body).map_err(|e| format!("解析失败: {e}"))?;
        if let Some(err) = json.get("error") {
            return Err(format!("LibreTranslate: {err}"));
        }
        let piece = json["translatedText"]
            .as_str()
            .ok_or_else(|| "LibreTranslate 响应无译文".to_string())?;
        if i > 0 {
            out.push_str("\n\n");
        }
        out.push_str(piece);
    }
    Ok(out)
}
