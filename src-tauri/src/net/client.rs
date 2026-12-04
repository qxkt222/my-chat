// src/net.rs :: client (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use std::sync::LazyLock;
use std::time::Duration;

/// 建连上限：DNS + TCP + TLS 握手。本地模型端点正常 <1s，公网 <3s；
/// 取 10s 是为了容忍慢速代理，同时不让"端点根本没起来"的请求无限等待。
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// 非流式请求的总超时（含响应体读取）。
pub const REQUEST_TIMEOUT: Duration = Duration::from_mins(2);

/// SSE **首字节**（TTFT）上限：模型冷启动、排队、长 prompt 预填充时，
/// 第一个 token 可能远超普通空闲间隔，因此单独给到 180s。
pub const FIRST_BYTE_TIMEOUT: Duration = Duration::from_mins(3);

/// SSE 首字节之后，相邻两片数据之间的最长等待。
pub const STREAM_IDLE_TIMEOUT: Duration = Duration::from_mins(1);

/// 图片生成 / 图片下载的总超时：出图 + 拉取大图经常超过 2 分钟。
pub const IMAGE_TIMEOUT: Duration = Duration::from_mins(5);

/// 首字节阶段超时给用户看的错误文案。
pub const FIRST_BYTE_TIMEOUT_MESSAGE: &str = "首字节超时（180 秒无响应）";

/// 首字节之后流式读取超时给用户看的错误文案。
pub const STREAM_TIMEOUT_MESSAGE: &str = "响应超时（60 秒无数据）";

/// 公共基础配置：建连超时 + 不跟随重定向。
///
/// 不跟随重定向的原因：请求里带 `Authorization: Bearer <key>`，自动跳转会把
/// 后端配置错误（`http://` → `https://`、路径少斜杠）放大成"悄悄把 key 交给
/// 另一个主机"。禁用后服务端 3xx 直接当错误返回，问题可见可控。
pub(crate) fn base_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
}

pub(crate) static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    base_builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .expect("HTTP 客户端初始化失败：TLS 后端不可用")
});

pub(crate) static STREAMING_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    base_builder()
        .build()
        .expect("流式 HTTP 客户端初始化失败：TLS 后端不可用")
});

pub(crate) static IMAGE_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    base_builder()
        .timeout(IMAGE_TIMEOUT)
        .build()
        .expect("图片 HTTP 客户端初始化失败：TLS 后端不可用")
});

pub(crate) static UPLOAD_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    base_builder()
        .build()
        .expect("上传 HTTP 客户端初始化失败：TLS 后端不可用")
});

/// 长任务客户端：本地 LLM 翻译与 `ComfyUI` 轮询可能长时间无响应，
/// 不能套用 `client()` 的 120s 总超时；调用方按请求设置 `.timeout()`。
pub(crate) static LONG_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    base_builder()
        .build()
        .expect("长任务 HTTP 客户端初始化失败：TLS 后端不可用")
});

/// 非流式请求用的共享客户端（连接池复用，克隆是 `Arc` 级开销）。
#[must_use]
pub fn client() -> reqwest::Client {
    CLIENT.clone()
}

/// 流式（SSE）请求用的共享客户端：无总超时，避免长回答被一刀切断。
#[must_use]
pub fn streaming_client() -> reqwest::Client {
    STREAMING_CLIENT.clone()
}

/// 图片生成 / 图片下载用的共享客户端：连接 10s、总超时 300s、不跟随重定向。
///
/// 图片接口的响应体是整张图（可能数 MB），`client()` 的 120s 总超时对慢速
/// 出图模型偏紧；同时仍保留禁用重定向，防止 3xx 跳转页被当成图片落盘。
#[must_use]
pub fn image_client() -> reqwest::Client {
    IMAGE_CLIENT.clone()
}

/// `WebDAV` 上传用的共享客户端：连接 10s、**无总超时**、不跟随重定向。
///
/// 2 GiB 的单文件 PUT 在慢速上行链路上可能远超 `client()` 的 120s 总超时；
/// 上传不应被总时长一刀切断，中断保护交给上层取消与 TCP 自身错误。
#[must_use]
pub fn upload_client() -> reqwest::Client {
    UPLOAD_CLIENT.clone()
}

/// 本地 LLM / 出图服务轮询用的共享客户端：连接 10s、**无总超时**、不跟随重定向。
///
/// 本地模型冷启动、ComfyUI 排队都可能远超 `client()` 的 120s；总时长由上层
/// 轮询 deadline 控制，单次请求用 `RequestBuilder::timeout()` 单独限时。
#[must_use]
pub fn long_client() -> reqwest::Client {
    LONG_CLIENT.clone()
}

/// 给请求加 `Bearer` 鉴权；key 为空（Ollama 默认无鉴权）时不加头。
pub fn with_bearer(builder: reqwest::RequestBuilder, api_key: &str) -> reqwest::RequestBuilder {
    let key = api_key.trim();
    if key.is_empty() {
        builder
    } else {
        builder.header("Authorization", format!("Bearer {key}"))
    }
}

/// 需要代理的非流式客户端（翻译的 `Google` / `DeepL` 在国内必需代理）。
///
/// 冻结接口只有前两个；代理地址由用户配置、每个请求可能不同，无法放进
/// 全局单例，所以额外暴露这一个共享同一套超时/重定向策略的构造器。
///
/// # Errors
/// 代理 URL 非法或 TLS 后端初始化失败时返回错误文案。
pub fn client_with_proxy(proxy_url: &str) -> Result<reqwest::Client, String> {
    let proxy = proxy_url.trim();
    let mut builder = base_builder().timeout(REQUEST_TIMEOUT);
    if !proxy.is_empty() {
        builder =
            builder.proxy(reqwest::Proxy::all(proxy).map_err(|e| format!("代理配置错误: {e}"))?);
    }
    builder.build().map_err(|e| format!("客户端创建失败: {e}"))
}
