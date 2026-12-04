// src/commands/translate.rs :: retry (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use reqwest::Client;
use serde::Deserialize;
use std::time::Duration;

use super::types::RetryFailure;

// ── 统一重试/退避（T-074）─────────────────────────────────
//
// Google 免费接口会对突发请求返回 429/5xx；旧实现直接失败。这里给所有
// 公网引擎的**单块请求**统一加指数退避：429/5xx/网络错误重试，其余 4xx
// （key 失效、参数错误、HTML 错误页）立即返回，避免无效重试。
pub(crate) const TRANSLATE_MAX_ATTEMPTS: usize = 3;

pub(crate) const TRANSLATE_RETRY_BASE: Duration = Duration::from_millis(400);

pub(crate) fn is_retryable_status(code: u16) -> bool {
    code == 429 || (500..=599).contains(&code)
}

pub(crate) fn fail(message: impl Into<String>, retryable: bool) -> RetryFailure {
    RetryFailure {
        message: message.into(),
        retryable,
    }
}

pub(crate) async fn retry_backoff<T, F, Fut>(
    max_attempts: usize,
    base: Duration,
    mut attempt: F,
) -> Result<T, String>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, RetryFailure>>,
{
    let max_attempts = max_attempts.max(1);
    let mut delay = base;
    let mut last_error = String::from("翻译请求重试耗尽");
    for i in 0..max_attempts {
        match attempt().await {
            Ok(value) => return Ok(value),
            Err(failure) => {
                last_error = failure.message;
                if !failure.retryable || i + 1 >= max_attempts {
                    break;
                }
                tokio::time::sleep(delay).await;
                delay = delay.saturating_mul(2);
            }
        }
    }
    Err(last_error)
}

/// 发送一次 POST 并读取文本体；429/5xx 标记为可重试。
pub(crate) async fn send_text(
    engine: &str,
    request: reqwest::RequestBuilder,
) -> Result<String, RetryFailure> {
    let resp = request
        .send()
        .await
        .map_err(|e| fail(format!("{engine} 请求失败: {e}"), true))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(fail(
            format!(
                "{engine} 错误 HTTP {}: {}",
                status.as_u16(),
                crate::net::truncate_for_error(&body)
            ),
            is_retryable_status(status.as_u16()),
        ));
    }
    Ok(body)
}
