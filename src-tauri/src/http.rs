//! http.rs — 从旧 `net/` 缩出的最小 HTTP 客户端（只保留保留模块实际用到的部分）。
//!
//! 旧 `net/` 的 SSE 解码、翻译/绘图/搜索专用 URL 拼装随对应命令一起删除；
//! 这里只剩：
//!   - `upload_client()` / `long_client()`：建连 10s、**无总超时**、不跟随重定向
//!     （WebDAV 大文件上传、whisper 模型下载、运行时探测）；
//!   - `u32` 级别的错误正文截断 `truncate_for_error`。
//!
//! TLS 校验保持 reqwest 默认（系统根证书）。代理环境变量由 reqwest 默认读取——
//! 这些命令面向用户配置的远端/本地服务，行为与 0.5.0 一致。

use std::sync::LazyLock;
use std::time::Duration;

/// 建连上限（DNS + TCP + TLS）。
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

fn base_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
}

static UPLOAD_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    base_builder()
        .build()
        .expect("上传 HTTP 客户端初始化失败：TLS 后端不可用")
});

static LONG_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    base_builder()
        .build()
        .expect("长任务 HTTP 客户端初始化失败：TLS 后端不可用")
});

/// 上传用客户端：无总超时（大文件 PUT / 模型下载不能被 120s 切断）。
#[must_use]
pub fn upload_client() -> reqwest::Client {
    UPLOAD_CLIENT.clone()
}

/// 长任务/轮询用客户端：无总超时，单请求超时由调用方 `.timeout()` 覆盖。
#[must_use]
pub fn long_client() -> reqwest::Client {
    LONG_CLIENT.clone()
}

/// HTTP 错误体截断：最多 300 个字符（按 char 边界，避免切碎中文）。
#[must_use]
pub fn truncate_for_error(body: &str) -> String {
    const LIMIT: usize = 300;
    let trimmed = body.trim();
    if trimmed.chars().count() <= LIMIT {
        return trimmed.to_string();
    }
    let head: String = trimmed.chars().take(LIMIT).collect();
    format!("{head}…")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_keeps_short_text_and_cuts_long_text() {
        assert_eq!(truncate_for_error("  short  "), "short");
        let long = "字".repeat(400);
        let cut = truncate_for_error(&long);
        assert_eq!(cut.chars().count(), 301, "300 字符 + 省略号");
        assert!(cut.ends_with('…'));
    }
}
