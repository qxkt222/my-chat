// src/commands/draw.rs :: comfyui (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use super::openai::{json_escape, parse_size, random_seed};

use super::save::{read_image_response, save_image};

use super::types::{
    DrawRequest, GenImage, COMFY_POLL_INTERVAL, COMFY_TIMEOUT, DEFAULT_COMFY_WORKFLOW,
};

/// 替换工作流占位符。文本值做 JSON 转义，避免 prompt 里的引号/换行破坏 JSON。
#[must_use]
pub(crate) fn render_workflow(template: &str, req: &DrawRequest) -> String {
    let (width, height) = parse_size(&req.size);
    let seed = req.seed.unwrap_or_else(random_seed);
    let steps = req.steps.unwrap_or(20);
    let cfg = req.cfg_scale.unwrap_or(7.0);
    let model = req.model.as_deref().unwrap_or("").trim();
    let sampler = req
        .sampler
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("euler");
    let negative = req.negative_prompt.as_deref().unwrap_or("");
    let replacements: [(&str, String); 9] = [
        ("{{prompt}}", json_escape(&req.prompt)),
        ("{{negative}}", json_escape(negative)),
        ("{{model}}", json_escape(model)),
        ("{{sampler}}", json_escape(sampler)),
        ("{{seed}}", seed.to_string()),
        ("{{steps}}", steps.to_string()),
        ("{{width}}", width.to_string()),
        ("{{height}}", height.to_string()),
        ("{{cfg}}", cfg.to_string()),
    ];
    // 单遍扫描替换：插入的 prompt 里即使含有 `{{seed}}` 之类文本也不会被二次替换。
    let mut rendered = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        rendered.push_str(&rest[..start]);
        let after = &rest[start..];
        let Some(end) = after.find("}}") else {
            rendered.push_str(after);
            return rendered;
        };
        let token = &after[..end + 2];
        if let Some((_, value)) = replacements
            .iter()
            .find(|(placeholder, _)| *placeholder == token)
        {
            rendered.push_str(value);
        } else {
            rendered.push_str(token);
        }
        rest = &after[end + 2..];
    }
    rendered.push_str(rest);
    rendered
}

pub(crate) fn comfy_workflow(req: &DrawRequest) -> Result<Value, String> {
    let custom = req
        .workflow_json
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if custom.is_none() && req.model.as_deref().map_or("", str::trim).is_empty() {
        return Err("ComfyUI 需要指定模型(checkpoint 名称)".to_string());
    }
    let rendered = render_workflow(custom.unwrap_or(DEFAULT_COMFY_WORKFLOW), req);
    serde_json::from_str(&rendered).map_err(|e| format!("工作流 JSON 解析失败: {e}"))
}

/// 通用 GET + JSON 解析(错误体截断 ≤300 字)。
pub(crate) async fn get_json(
    client: &reqwest::Client,
    url: &str,
    api_key: &str,
    timeout: Duration,
) -> Result<Value, String> {
    let request = crate::net::with_bearer(client.get(url).timeout(timeout), api_key);
    let resp = request.send().await.map_err(|e| format!("请求失败: {e}"))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "HTTP {}: {}",
            status.as_u16(),
            crate::net::truncate_for_error(&body)
        ));
    }
    serde_json::from_str(&body).map_err(|e| {
        format!(
            "解析响应失败: {e}: {}",
            crate::net::truncate_for_error(&body)
        )
    })
}

pub(crate) async fn comfyui_generate(req: &DrawRequest) -> Result<Vec<GenImage>, String> {
    let base = crate::net::normalize_base_url(&req.base_url);
    if base.is_empty() {
        return Err("未配置 ComfyUI 服务地址(设置 → 绘图)".to_string());
    }
    let workflow = comfy_workflow(req)?;
    let client = crate::net::long_client();
    let api_key = req.api_key.as_deref().unwrap_or("");
    let payload = json!({ "prompt": workflow, "client_id": Uuid::new_v4().to_string() });
    let request = crate::net::with_bearer(
        client
            .post(format!("{base}/prompt"))
            .timeout(Duration::from_mins(1))
            .header("Content-Type", "application/json")
            .json(&payload),
        api_key,
    );
    let resp = request
        .send()
        .await
        .map_err(|e| format!("ComfyUI 提交失败: {e}"))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "ComfyUI 提交失败 HTTP {}: {}",
            status.as_u16(),
            crate::net::truncate_for_error(&body)
        ));
    }
    let submitted: Value =
        serde_json::from_str(&body).map_err(|e| format!("解析 ComfyUI 响应失败: {e}"))?;
    if let Some(errors) = submitted.get("node_errors") {
        let has_errors = match errors {
            Value::Object(map) => !map.is_empty(),
            Value::Array(items) => !items.is_empty(),
            _ => false,
        };
        if has_errors {
            return Err(format!(
                "ComfyUI 工作流节点错误: {}",
                crate::net::truncate_for_error(&errors.to_string())
            ));
        }
    }
    let prompt_id = submitted["prompt_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            format!(
                "ComfyUI 响应缺少 prompt_id: {}",
                crate::net::truncate_for_error(&body)
            )
        })?
        .to_string();

    let deadline = Instant::now() + COMFY_TIMEOUT;
    loop {
        if Instant::now() >= deadline {
            return Err(format!(
                "ComfyUI 出图超时（{} 秒）",
                COMFY_TIMEOUT.as_secs()
            ));
        }
        tokio::time::sleep(COMFY_POLL_INTERVAL).await;
        let history = get_json(
            &client,
            &format!("{base}/history/{prompt_id}"),
            api_key,
            Duration::from_secs(30),
        )
        .await?;
        let Some(entry) = history.get(&prompt_id) else {
            continue;
        };
        if entry["status"]["status_str"].as_str() == Some("error") {
            return Err(format!(
                "ComfyUI 执行失败: {}",
                crate::net::truncate_for_error(&entry["status"].to_string())
            ));
        }
        let refs = comfy_image_refs(entry);
        if refs.is_empty() {
            return Err("ComfyUI 工作流完成但没有输出图片".to_string());
        }
        let image_client = crate::net::image_client();
        let mut out = Vec::new();
        for (filename, subfolder, kind) in refs {
            let bytes =
                comfy_download(&image_client, &base, api_key, &filename, &subfolder, &kind).await?;
            out.push(save_image(&bytes)?);
        }
        return Ok(out);
    }
}

/// 从 history entry 的 `outputs.<node>.images[]` 收集图片引用。
pub(crate) fn comfy_image_refs(entry: &Value) -> Vec<(String, String, String)> {
    let mut refs = Vec::new();
    let Some(outputs) = entry["outputs"].as_object() else {
        return refs;
    };
    for output in outputs.values() {
        let Some(images) = output["images"].as_array() else {
            continue;
        };
        for image in images {
            let Some(filename) = image["filename"].as_str().filter(|s| !s.is_empty()) else {
                continue;
            };
            refs.push((
                filename.to_string(),
                image["subfolder"].as_str().unwrap_or("").to_string(),
                image["type"].as_str().unwrap_or("output").to_string(),
            ));
        }
    }
    refs
}

pub(crate) async fn comfy_download(
    client: &reqwest::Client,
    base: &str,
    api_key: &str,
    filename: &str,
    subfolder: &str,
    kind: &str,
) -> Result<Vec<u8>, String> {
    let request = crate::net::with_bearer(
        client
            .get(format!("{base}/view"))
            .query(&[
                ("filename", filename),
                ("subfolder", subfolder),
                ("type", kind),
            ])
            .timeout(Duration::from_mins(2)),
        api_key,
    );
    let resp = request
        .send()
        .await
        .map_err(|e| format!("下载 ComfyUI 图片失败: {e}"))?;
    read_image_response(resp).await
}
