// net.rs — 全局 HTTP 客户端与 SSE 增量行解码（RS-07 / RS-10）
//
// RS-07：此前全仓 9 个 reqwest 客户端都是 `Client::new()`，既没有超时也没有
// 重定向策略。端点挂起时请求永不返回；SSE 流同样卡死，"停止"按钮也中断不了
// （取消只在收到 chunk 时检查）。这里集中构造两类客户端，全进程复用：
//
//   client()           非流式请求：连接 10s、总超时 120s、不跟随重定向
//   streaming_client() 流式请求：连接 10s、无总超时、不跟随重定向
//                      首字节 180s、后续空闲 60s，由调用方逐片用
//                      `tokio::time::timeout` 控制
//   image_client()     图片生成/下载：连接 10s、总超时 300s、不跟随重定向
//   upload_client()    WebDAV 上传：连接 10s、无总超时、不跟随重定向
//   long_client()      长任务/轮询（本地 LLM、ComfyUI）：连接 10s、无总超时、
//                      不跟随重定向；单请求超时由调用方用 `.timeout()` 覆盖
//
// TLS 校验保持 reqwest 默认（系统根证书），**不**调用
// `danger_accept_invalid_certs` —— 那等于关掉 HTTPS 的全部意义。

#![allow(unused_imports)]

use std::sync::LazyLock;
use std::time::Duration;

mod client;
mod sse;
#[cfg(test)]
mod sse_line_buffer_tests;
#[cfg(test)]
mod timeout_policy_tests;
mod url;
#[cfg(test)]
mod url_normalization_tests;
#[cfg(test)]
mod url_redaction_tests;

pub(crate) use client::{
    base_builder, CLIENT, IMAGE_CLIENT, LONG_CLIENT, STREAMING_CLIENT, UPLOAD_CLIENT,
};
pub use client::{
    client, client_with_proxy, image_client, long_client, streaming_client, upload_client,
    with_bearer, CONNECT_TIMEOUT, FIRST_BYTE_TIMEOUT, FIRST_BYTE_TIMEOUT_MESSAGE, IMAGE_TIMEOUT,
    REQUEST_TIMEOUT, STREAM_IDLE_TIMEOUT, STREAM_TIMEOUT_MESSAGE,
};
pub(crate) use sse::oversized_line_error;
pub use sse::{SseLineBuffer, MAX_SSE_LINE_BYTES};
pub(crate) use url::{has_version_segment, next_url_start, redact_userinfo};
pub use url::{
    normalize_base_url, openai_api_url, openai_images_url, redact_url, redact_urls_in_text,
    truncate_for_error,
};
