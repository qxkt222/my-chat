//! `stream_chat` 入口与 `OpenAI` 兼容请求的拼装 / 发送。

use super::sse::{emit_done_with_cache, handle_openai_line, run_sse_stream};
use super::state::{clear_cancelled, is_cancelled, log_chat_error, KEY_COUNTER};
use super::template::stream_via_template;
use super::types::ChatRequest;
use super::validate::{clip, preflight};
use super::wait::{await_cancellable_with_timeout, read_error_body};
use crate::adapters::engine::build_api_url;
use crate::adapters::sse_parser::AdapterConfig;
use crate::net::{
    redact_url, redact_urls_in_text, FIRST_BYTE_TIMEOUT, FIRST_BYTE_TIMEOUT_MESSAGE,
    STREAM_IDLE_TIMEOUT, STREAM_TIMEOUT_MESSAGE,
};
use std::sync::atomic::Ordering as AtomicOrdering;
use std::time::Duration;
use tauri::AppHandle;

#[tauri::command]
pub async fn stream_chat(app: AppHandle, request: ChatRequest) -> Result<(), String> {
    let result = stream_chat_inner(&app, &request).await;
    // 无论成功、失败、超时还是用户取消，这个请求都已经结束：清掉取消标记。
    // 否则错误路径会在 CANCELLED 里留下幽灵条目（同 id 请求会被误判为已取消）。
    clear_cancelled(&request.request_id);
    match result {
        Ok(()) => Ok(()),
        Err(e) => {
            // Always record the failure so it can be diagnosed from
            // chat_errors.log when the UI shows an empty error. URL 必须先脱敏：
            // 日志会同时落到 %APPDATA% 与 exe 同级目录（T-067）。
            log_chat_error(&failure_log_message(
                &request.model_config.api_url,
                &request.model_config.model,
                &request.model_config.name,
                &e,
            ));
            Err(e)
        }
    }
}

/// 失败日志行：`api_url` 与错误正文里的 URL 都先脱敏（T-067）。
///
/// query 里可能带 `key` / `token`；`reqwest::Error` 的 Display 也会带完整
/// 请求 URL，两处都必须擦掉，只保留 host/path 供排障。
fn failure_log_message(api_url: &str, model: &str, name: &str, error: &str) -> String {
    format!(
        "url={} model={model} name={name} err={}",
        redact_url(&build_api_url(api_url)),
        redact_urls_in_text(&clip(error, 2048))
    )
}

async fn stream_chat_inner(app: &AppHandle, request: &ChatRequest) -> Result<(), String> {
    // 空消息守卫必须在**所有**分支之前（T-060）：模板路径此前先 return，
    // 空消息照样发网络，用户看到的是上游 400，而不是本地可读提示。
    preflight(request)?;

    // Custom API template path (adapter subsystem): full user-defined control
    if let Some(tpl) = &request.template {
        return stream_via_template(app, request, tpl).await;
    }

    let ChatRequest {
        model_config,
        messages,
        temperature,
        max_tokens,
        top_p,
        top_k,
        repetition_penalty,
        frequency_penalty,
        presence_penalty,
        min_p,
        mirostat,
        mirostat_tau,
        mirostat_eta,
        dry_multiplier,
        dry_base,
        dry_allowed_length,
        dry_penalty_last_n,
        request_id,
        thinking_enabled,
        reasoning_effort,
        stopping_strings,
        ..
    } = request;

    let url = build_api_url(&model_config.api_url);
    let temp = temperature.unwrap_or(0.7);

    // Multi-key rotation: comma-separated API keys are used round-robin (Cherry Studio style)
    let keys: Vec<&str> = model_config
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

    let mut msg_list: Vec<serde_json::Value> = Vec::new();

    // NOTE: system prompt + knowledge context are already baked into `messages`
    // by the frontend in cache-friendly order (stable prefix first, variable
    // tail last). Do NOT prepend them here — duplicating a system message
    // would invalidate the DeepSeek prompt cache prefix.
    for m in messages {
        msg_list.push(serde_json::json!({"role": m.role, "content": m.content}));
    }

    let mut body = serde_json::json!({
        "model": model_config.model,
        "messages": msg_list,
        "temperature": temp,
        "stream": true
    });

    // Max output tokens from the frontend's global default parameters
    if let Some(max_tokens) = max_tokens {
        if *max_tokens > 0 {
            body["max_tokens"] = serde_json::json!(*max_tokens);
        }
    }

    // Samplers (酒馆 API 响应配置):有值才写,不影响现有服务商
    if let Some(v) = top_p {
        body["top_p"] = serde_json::json!(v);
    }
    if let Some(v) = top_k {
        if *v > 0 {
            body["top_k"] = serde_json::json!(v);
        }
    }
    if let Some(v) = repetition_penalty {
        body["repetition_penalty"] = serde_json::json!(v);
    }
    if let Some(v) = frequency_penalty {
        body["frequency_penalty"] = serde_json::json!(v);
    }
    if let Some(v) = presence_penalty {
        body["presence_penalty"] = serde_json::json!(v);
    }
    if let Some(v) = min_p {
        body["min_p"] = serde_json::json!(v);
    }
    // DRY / Mirostat (llama.cpp 本地端点;仅 mirostat>0 时发,其余有值即发)
    if let Some(v) = mirostat {
        if *v > 0 {
            body["mirostat"] = serde_json::json!(v);
        }
    }
    if let Some(v) = mirostat_tau {
        body["mirostat_tau"] = serde_json::json!(v);
    }
    if let Some(v) = mirostat_eta {
        body["mirostat_eta"] = serde_json::json!(v);
    }
    if let Some(v) = dry_multiplier {
        body["dry_multiplier"] = serde_json::json!(v);
    }
    if let Some(v) = dry_base {
        body["dry_base"] = serde_json::json!(v);
    }
    if let Some(v) = dry_allowed_length {
        body["dry_allowed_length"] = serde_json::json!(v);
    }
    if let Some(v) = dry_penalty_last_n {
        body["dry_penalty_last_n"] = serde_json::json!(v);
    }

    // Reasoning model controls (DeepSeek v4 etc.): thinking switch + effort
    if let Some(enabled) = thinking_enabled {
        body["thinking"] =
            serde_json::json!({ "type": if *enabled { "enabled" } else { "disabled" } });
    }
    if let Some(effort) = reasoning_effort {
        if !effort.is_empty() && effort != "auto" {
            body["reasoning_effort"] = serde_json::json!(effort);
        }
    }

    // Stopping strings (酒馆 Stopping Strings): 非空才发送(OpenAI `stop` 参数)
    if let Some(stops) = stopping_strings {
        let clean: Vec<String> = stops
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if !clean.is_empty() {
            body["stop"] = serde_json::json!(clean);
        }
    }

    let client = crate::net::streaming_client();
    // 流式客户端没有总超时：若服务端接受连接后永不返回响应头，
    // `send()` 会一直挂着。等待响应头也属于首字节阶段，同样受 180s 保护；
    // 等待期间还要响应「停止」（T-063）—— 否则用户点停止后最多再等 180s。
    let Some(resp) = await_headers_cancellable(
        client
            .post(&url)
            .header("Authorization", format!("Bearer {api_key}"))
            .header("Content-Type", "application/json")
            .json(&body)
            .send(),
        request_id,
        app,
    )
    .await?
    else {
        return Ok(());
    };

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        // 错误体读取有硬上限并响应取消，避免半开连接让请求永久挂起。
        let Some(text) = read_error_body(resp, request_id).await? else {
            return Ok(());
        };
        // 上游错误页可能很大，截断后再回传（完整原文不再进 UI 与日志）
        return Err(format!("API error {status}: {}", clip(&text, 2048)));
    }

    let adapter = AdapterConfig::openai_compatible();

    // 统一收尾：`[DONE]`、对端正常关闭、用户取消都在 `run_sse_stream` 内发
    // **恰好一次** done（带 cache 统计）；读取失败/超时/流内错误返回 Err，
    // 由 invoke 的 rejection 触发前端 onError —— 同一次失败绝不双发 done。
    run_sse_stream(app, request_id, resp.bytes_stream(), |line| {
        handle_openai_line(app, request_id, &adapter, line)
    })
    .await
}

/// 选择本次 `stream.next()` 的等待上限与对应错误文案。
///
/// - 首片：`FIRST_BYTE_TIMEOUT`（180s），对应"首字节超时"；
/// - 后续：`STREAM_IDLE_TIMEOUT`（60s），对应"响应超时（无数据）"。
pub(super) fn stream_chunk_timeout(first_chunk: bool) -> (Duration, &'static str) {
    if first_chunk {
        (FIRST_BYTE_TIMEOUT, FIRST_BYTE_TIMEOUT_MESSAGE)
    } else {
        (STREAM_IDLE_TIMEOUT, STREAM_TIMEOUT_MESSAGE)
    }
}

/// 等待响应头（`send()`），超时计入首字节阶段，并响应取消（T-063）。
///
/// `streaming_client()` 刻意没有总超时（长回答不能被一刀切断），但这也意味着
/// "连上了却不回响应头"会永久挂起。这里只包住等头阶段：进入 body 之后由
/// 逐片超时（首片 180s / 后续 60s）接管。
///
/// 用户点「停止」时返回 `Ok(None)`，并按流契约补发唯一一次 done —— 与
/// `run_sse_stream` 的取消路径一致，前端不会把取消当成失败。
pub(super) async fn await_headers_cancellable<F, T, E>(
    fut: F,
    request_id: &str,
    app: &AppHandle,
) -> Result<Option<T>, String>
where
    F: std::future::Future<Output = Result<T, E>>,
    E: std::fmt::Display,
{
    match await_cancellable_with_timeout(
        fut,
        request_id,
        FIRST_BYTE_TIMEOUT,
        FIRST_BYTE_TIMEOUT_MESSAGE,
    )
    .await
    {
        Ok(Ok(value)) => Ok(Some(value)),
        Ok(Err(e)) => Err(format!("Request error: {e}")),
        Err(_) if is_cancelled(request_id) => {
            emit_done_with_cache(app, request_id, 0, 0);
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// `await_headers` 的可注入超时版本：单测用毫秒级超时，避免真等 180s。
#[cfg(test)]
async fn await_headers_with_timeout<F, T, E>(wait: Duration, fut: F) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, E>>,
    E: std::fmt::Display,
{
    match tokio::time::timeout(wait, fut).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(e)) => Err(format!("Request error: {e}")),
        Err(_) => Err(FIRST_BYTE_TIMEOUT_MESSAGE.to_string()),
    }
}

#[cfg(test)]
mod stream_timeout_selection_tests {
    use super::{await_headers_with_timeout, stream_chunk_timeout};
    use crate::net::{
        FIRST_BYTE_TIMEOUT, FIRST_BYTE_TIMEOUT_MESSAGE, STREAM_IDLE_TIMEOUT, STREAM_TIMEOUT_MESSAGE,
    };
    use std::time::Duration;

    #[test]
    fn first_chunk_gets_180s_and_first_byte_wording() {
        let (wait, msg) = stream_chunk_timeout(true);
        assert_eq!(wait, FIRST_BYTE_TIMEOUT, "首片必须等 180 秒");
        assert_eq!(msg, FIRST_BYTE_TIMEOUT_MESSAGE);
        assert!(msg.contains("首字节"), "首片超时文案要说明是首字节: {msg}");
        assert!(msg.contains("180"), "文案要带 180 秒: {msg}");
    }

    #[test]
    fn subsequent_chunks_get_60s_and_idle_wording() {
        let (wait, msg) = stream_chunk_timeout(false);
        assert_eq!(wait, STREAM_IDLE_TIMEOUT, "后续片必须等 60 秒");
        assert_eq!(msg, STREAM_TIMEOUT_MESSAGE);
        assert!(msg.contains("响应超时"), "后续超时文案应是响应超时: {msg}");
        assert!(msg.contains("60"), "文案要带 60 秒: {msg}");
    }

    #[tokio::test]
    async fn header_wait_times_out_with_first_byte_message() {
        // 服务端接受连接却永不返回响应头：等待必须有上限，不能永久挂起。
        let err = await_headers_with_timeout(
            Duration::from_millis(20),
            std::future::pending::<Result<(), std::io::Error>>(),
        )
        .await
        .expect_err("永久 pending 的响应头等待必须超时");
        assert_eq!(err, FIRST_BYTE_TIMEOUT_MESSAGE);
    }

    #[tokio::test]
    async fn header_wait_passes_value_and_maps_transport_error() {
        let ok = await_headers_with_timeout(Duration::from_secs(5), async {
            Ok::<u8, std::io::Error>(7)
        })
        .await
        .expect("立即完成的响应头等待不应超时");
        assert_eq!(ok, 7);

        let err = await_headers_with_timeout(Duration::from_secs(5), async {
            Err::<u8, std::io::Error>(std::io::Error::other("boom"))
        })
        .await
        .expect_err("传输错误应向上返回");
        assert!(err.contains("Request error: boom"), "错误文案: {err}");
    }
}

/// T-067：失败日志里的 `api_url` / 错误正文都不得出现明文 query token。
#[cfg(test)]
mod failure_log_tests {
    use super::failure_log_message;

    #[test]
    fn failure_log_redacts_token_in_url_and_error_text() {
        let msg = failure_log_message(
            "https://gateway.example/v1?token=SECRET123",
            "deepseek-chat",
            "主模型",
            "error sending request for url (https://gateway.example/v1?token=SECRET123)",
        );
        assert!(
            !msg.contains("SECRET123"),
            "日志会落到 %APPDATA% 与 exe 同级目录，绝不能带明文 token: {msg}"
        );
        assert!(
            msg.contains("gateway.example"),
            "保留 host/path 便于排障: {msg}"
        );
        assert!(msg.contains("deepseek-chat"), "模型名要保留: {msg}");
    }
}
