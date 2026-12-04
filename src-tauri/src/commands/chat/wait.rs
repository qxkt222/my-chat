//! 带取消与超时的等待工具（错误体读取、分片等待共用）。

use super::state::is_cancelled;
use std::time::Duration;

/// 非 2xx 响应体的读取上限。`streaming_client()` 没有总超时（长回答不能被
/// 一刀切断），但错误体若在响应头之后卡死/半开，`resp.text()` 会永久挂起，
/// 点停止也无效 —— 这里给错误体读取一个硬上限。
const ERROR_BODY_TIMEOUT: Duration = Duration::from_secs(30);
const ERROR_BODY_TIMEOUT_MESSAGE: &str = "读取错误响应超时（30 秒）";
const ERROR_BODY_CANCELLED_MESSAGE: &str = "请求已取消";
/// 取消轮询间隔：足够短以让「停止」及时生效，又不至于空转。
const CANCEL_POLL_INTERVAL: Duration = Duration::from_millis(200);

/// 读取非 2xx 响应体，最多等待 `ERROR_BODY_TIMEOUT`，期间轮询取消标记。
///
/// `Ok(Some(text))` 读到 body；`Ok(None)` 表示用户已停止（与流循环的静默
/// `break` 一致，不上报错误）；读取失败沿用原行为（空 body），HTTP 状态码
/// 仍会回传；只有超时才返回 `Err`。
pub(super) async fn read_error_body(
    resp: reqwest::Response,
    request_id: &str,
) -> Result<Option<String>, String> {
    match await_cancellable(resp.text(), request_id, ERROR_BODY_TIMEOUT).await {
        Ok(text) => Ok(Some(text.unwrap_or_default())),
        Err(error) => {
            if is_cancelled(request_id) {
                Ok(None)
            } else {
                Err(error)
            }
        }
    }
}

/// 等待 `fut` 完成，但不超过 `wait`；等待期间轮询 `request_id` 的取消标记。
///
/// 超时返回 `ERROR_BODY_TIMEOUT_MESSAGE`，取消返回 `ERROR_BODY_CANCELLED_MESSAGE`。
/// `fut` 被 `Box::pin` 后反复轮询，单次超时轮次**不会丢弃**它 —— 下一轮继续等。
async fn await_cancellable<F, T>(fut: F, request_id: &str, wait: Duration) -> Result<T, String>
where
    F: std::future::Future<Output = T>,
{
    await_cancellable_with_timeout(fut, request_id, wait, ERROR_BODY_TIMEOUT_MESSAGE).await
}

/// [`await_cancellable`] 的可定制超时文案版本。
///
/// SSE 分片等待用各自阶段的文案（首片 180s / 后续 60s），错误体读取用
/// 30s 文案；取消语义一致（每 [`CANCEL_POLL_INTERVAL`] 轮询一次取消标记）。
pub(super) async fn await_cancellable_with_timeout<F, T>(
    fut: F,
    request_id: &str,
    wait: Duration,
    timeout_msg: &str,
) -> Result<T, String>
where
    F: std::future::Future<Output = T>,
{
    let mut fut = Box::pin(fut);
    let deadline = tokio::time::Instant::now() + wait;
    loop {
        if is_cancelled(request_id) {
            return Err(ERROR_BODY_CANCELLED_MESSAGE.to_string());
        }
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err(timeout_msg.to_string());
        }
        if let Ok(value) = tokio::time::timeout(remaining.min(CANCEL_POLL_INTERVAL), &mut fut).await
        {
            return Ok(value);
        }
    }
}

#[cfg(test)]
mod error_body_read_tests {
    use super::super::state::{cancel_chat, clear_cancelled};
    use super::{await_cancellable, ERROR_BODY_CANCELLED_MESSAGE, ERROR_BODY_TIMEOUT_MESSAGE};
    use std::time::Duration;

    #[tokio::test]
    async fn stalled_error_body_times_out_with_readable_message() {
        // 响应头之后 body 卡死：必须在有界时间内返回，不能永久挂起。
        let err = await_cancellable(
            std::future::pending::<String>(),
            "t010-timeout-not-cancelled",
            Duration::from_millis(20),
        )
        .await
        .expect_err("永久 pending 的错误体读取必须超时");
        assert_eq!(err, ERROR_BODY_TIMEOUT_MESSAGE);
        assert!(err.contains("30"), "文案要带 30 秒: {err}");
    }

    #[tokio::test]
    async fn cancel_flag_aborts_error_body_read() {
        let id = "t010-cancelled-body";
        clear_cancelled(id);
        cancel_chat(id.to_string()).expect("取消标记应写入");
        let err = await_cancellable(
            std::future::pending::<String>(),
            id,
            Duration::from_secs(30),
        )
        .await
        .expect_err("已取消的请求不应继续等错误体");
        clear_cancelled(id);
        assert_eq!(err, ERROR_BODY_CANCELLED_MESSAGE);
    }

    #[tokio::test]
    async fn completed_error_body_returns_text() {
        let text = await_cancellable(
            async { "upstream said no".to_string() },
            "t010-completed-body",
            Duration::from_secs(5),
        )
        .await
        .expect("立即完成的读取不应超时");
        assert_eq!(text, "upstream said no");
    }
}
