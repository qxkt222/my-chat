//! 自定义 API 模板路径（请求渲染 + 响应解析）。

use super::request::await_headers_cancellable;
use super::sse::{emit_done_with_cache, handle_template_line, run_sse_stream, ChatEventSink};
use super::state::KEY_COUNTER;
use super::types::{ApiTemplateDto, ChatRequest};
use super::validate::clip;
use super::wait::read_error_body;
use crate::adapters::sse_parser::AdapterConfig;
use std::sync::atomic::Ordering as AtomicOrdering;
use tauri::AppHandle;

/// Stream via a custom API template: build the request from
/// `request_body_template` / `request_headers` / `api_url`, then parse the response
/// using `sse_content_path` (SSE) or `response_content_path` (single JSON body).
pub(super) async fn stream_via_template(
    app: &AppHandle,
    request: &ChatRequest,
    tpl: &ApiTemplateDto,
) -> Result<(), String> {
    let request_id = &request.request_id;
    let temp = request.temperature.unwrap_or(0.7);
    let max_tokens = request.max_tokens.unwrap_or(0);

    // Multi-key rotation (same as OpenAI path)
    let keys: Vec<&str> = request
        .model_config
        .api_key
        .split(',')
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .collect();
    let api_key = if keys.is_empty() {
        String::new()
    } else {
        keys[KEY_COUNTER.fetch_add(1, AtomicOrdering::Relaxed) % keys.len()].to_string()
    };

    // Messages + system prompt. The frontend bakes system prompt AND knowledge
    // context into `messages` in cache-friendly order — so sp must carry ONLY
    // the system prompt here. Appending knowledge_context again would duplicate
    // the "Reference Knowledge" block when the template uses both {{messages}}
    // and {{system_prompt}} (the knowledge would be injected twice).
    let mut msg_list: Vec<serde_json::Value> = Vec::new();
    let mut sp = String::new();
    if let Some(s) = &request.system_prompt {
        sp.push_str(s);
    }
    for m in &request.messages {
        msg_list.push(serde_json::json!({"role": m.role, "content": m.content}));
    }

    // Render body from template
    let body = render_template_body(
        &tpl.request_body_template,
        &request.model_config.model,
        &msg_list,
        temp,
        &api_key,
        &sp,
        max_tokens,
    );

    let url = tpl.api_url.trim_end_matches('/').to_string();
    let method = if tpl.request_method.eq_ignore_ascii_case("GET") {
        reqwest::Method::GET
    } else {
        reqwest::Method::POST
    };

    // SSE 用无总超时的流式客户端；普通 JSON 响应用带 120s 总超时的客户端。
    let client = if tpl.sse_enabled {
        crate::net::streaming_client()
    } else {
        crate::net::client()
    };
    let mut req = client.request(method.clone(), &url);
    for (k, v) in &tpl.request_headers {
        req = req.header(k, v.replace("{{api_key}}", &api_key));
    }
    if method == reqwest::Method::GET {
        // GET has no body — send rendered JSON as query params (best-effort)
        let params: serde_json::Value =
            serde_json::from_str(&body).unwrap_or_else(|_| serde_json::json!({}));
        req = req.query(&params);
    } else {
        req = req.body(body);
    }

    let resp = if tpl.sse_enabled {
        // 与主路径一致：SSE 客户端无总超时，等响应头也纳入首字节 180s，
        // 并且等待期间响应「停止」（T-063）。
        let Some(resp) = await_headers_cancellable(req.send(), request_id, app).await? else {
            return Ok(());
        };
        resp
    } else {
        // 非流式仍由 `client()` 的 120s 总超时兜底。
        req.send()
            .await
            .map_err(|e| format!("Request error: {e}"))?
    };
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        // 模板路径同形：错误体读取有硬上限并响应取消。
        let Some(text) = read_error_body(resp, request_id).await? else {
            return Ok(());
        };
        // 模板路径同形，同样先截断
        return Err(format!("API error {status}: {}", clip(&text, 2048)));
    }

    if tpl.sse_enabled {
        // SSE stream, parsed with the template's content path
        let path = split_json_path(&tpl.sse_content_path);
        let adapter = AdapterConfig::custom(
            tpl.sse_data_prefix.clone(),
            tpl.sse_done_marker.clone(),
            path,
        );
        // 与主路径共用同一套收尾契约：任何正常结束都只发一次 done。
        run_sse_stream(app, request_id, resp.bytes_stream(), |line| {
            handle_template_line(app, request_id, &adapter, line)
        })
        .await?;
    } else {
        // Non-SSE: parse the whole JSON body with response_content_path
        let text = resp.text().await.map_err(|e| format!("Read body: {e}"))?;
        let json: serde_json::Value =
            serde_json::from_str(&text).map_err(|e| format!("Parse body: {e}"))?;
        let path = split_json_path(&tpl.response_content_path);
        let content = extract_path(&json, &path)
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        // 一次性响应模板：正文先作为普通 token 事件送出，done 只负责收尾。
        // 与 SSE 路径同一契约（done 恰好一次），也让正文走正常的 onToken 通道。
        if !content.is_empty() {
            app.emit_stream(serde_json::json!({
                "request_id": request_id, "done": false, "content": content, "reasoning": ""
            }));
        }
        emit_done_with_cache(app, request_id, 0, 0);
    }
    Ok(())
}

/// Replace template variables in the body template.
/// {{model}} / {{messages}} / {{temperature}} / {{`api_key`}} / {{`system_prompt`}} / {{`max_tokens`}}
fn render_template_body(
    template: &str,
    model: &str,
    messages: &[serde_json::Value],
    temperature: f64,
    api_key: &str,
    system_prompt: &str,
    max_tokens: u32,
) -> String {
    let msgs_json = serde_json::to_string(messages).unwrap_or_else(|_| "[]".to_string());
    template
        .replace(
            "{{model}}",
            &serde_json::to_string(model).unwrap_or_default(),
        )
        .replace("{{messages}}", &msgs_json)
        .replace("{{temperature}}", &temperature.to_string())
        .replace(
            "{{api_key}}",
            &serde_json::to_string(api_key).unwrap_or_default(),
        )
        .replace(
            "{{system_prompt}}",
            &serde_json::to_string(system_prompt).unwrap_or_default(),
        )
        .replace("{{knowledge_context}}", "\"\"")
        .replace("{{max_tokens}}", &max_tokens.to_string())
}

/// Convert "$.choices[0].delta.content" into ["choices","0","delta","content"].
fn split_json_path(path: &str) -> Vec<String> {
    let clean = path.trim_start_matches('$').trim_start_matches('.').trim();
    if clean.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for seg in clean.split('.') {
        if let Some(open) = seg.find('[') {
            let key = &seg[..open];
            let idx = seg[open..].trim_matches(|c| c == '[' || c == ']');
            if !key.is_empty() {
                out.push(key.to_string());
            }
            out.push(idx.to_string());
        } else if !seg.is_empty() {
            out.push(seg.to_string());
        }
    }
    out
}

/// Extract a value from JSON by a segmented path (["choices","0","delta","content"]).
fn extract_path<'a>(
    value: &'a serde_json::Value,
    path: &[String],
) -> Option<&'a serde_json::Value> {
    let mut current = value;
    for key in path {
        match current {
            serde_json::Value::Object(map) => {
                current = map.get(key)?;
            }
            serde_json::Value::Array(arr) => {
                let idx: usize = key.parse().ok()?;
                current = arr.get(idx)?;
            }
            _ => return None,
        }
    }
    Some(current)
}
