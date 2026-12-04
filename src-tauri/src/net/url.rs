// src/net.rs :: url (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use std::sync::LazyLock;
use std::time::Duration;

/// 归一化 `OpenAI` 兼容服务地址：去掉尾部 `/`、`/chat/completions`、尾部 `/vN`。
///
/// 前端历史上自己做字符串手术（`DrawingWorkspace.tsx` / `image-gen.ts`），
/// 只能处理精确后缀；尾斜杠、带路径前缀时拼错。统一在 Rust 侧归一化：
///   `https://api.openai.com/v1/chat/completions` → `https://api.openai.com`
///   `http://localhost:11434/v1/`                → `http://localhost:11434`
///   `https://host/v1beta/openai/`               → `https://host/v1beta/openai`
#[must_use]
pub fn normalize_base_url(raw: &str) -> String {
    let mut base = raw.trim().trim_end_matches('/').to_string();
    if let Some(stripped) = base.strip_suffix("/chat/completions") {
        base = stripped.trim_end_matches('/').to_string();
    }
    if let Some(pos) = base.rfind('/') {
        let segment = &base[pos + 1..];
        let is_version = segment.len() > 1
            && segment.starts_with('v')
            && segment[1..].bytes().all(|b| b.is_ascii_digit());
        if is_version {
            base.truncate(pos);
        }
    }
    base.trim_end_matches('/').to_string()
}

/// 地址（path 部分）里是否已带版本段（`/v1`、`/v1beta` 等）。
///
/// 用于避免给 `.../v1beta/openai` 这类地址再塞一层 `/v1`（T-149）。
pub(crate) fn has_version_segment(base: &str) -> bool {
    base.split('/').any(|seg| {
        seg.len() > 1
            && seg.starts_with('v')
            && seg[1..].bytes().all(|b| b.is_ascii_alphanumeric())
            && seg[1..].bytes().any(|b| b.is_ascii_digit())
    })
}

/// 拼 `OpenAI` 兼容端点：`{base}/v1/{tail}`，base 已含版本段时只追加 `{tail}`。
#[must_use]
pub fn openai_api_url(base_url: &str, tail: &str) -> String {
    let base = normalize_base_url(base_url);
    if has_version_segment(&base) {
        format!("{base}/{tail}")
    } else {
        format!("{base}/v1/{tail}")
    }
}

/// 拼 `OpenAI` 兼容图片生成端点；传入完整端点（旧前端）时原样保留。
#[must_use]
pub fn openai_images_url(base_url: &str) -> String {
    let base = normalize_base_url(base_url);
    if base.ends_with("/images/generations") {
        base
    } else {
        openai_api_url(&base, "images/generations")
    }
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

/// 日志脱敏：去掉 URL 的 query / fragment，并遮蔽 userinfo 里的密码。
///
/// T-067：失败日志会同时落到 `%APPDATA%` 与 exe 同级目录；`api_url` 的
/// query 里常带 `?key=` / `?token=`，原样写日志等于把密钥抄到磁盘上。
/// 保留 scheme/host/path，排障时仍能看出请求打到了哪个端点。
#[must_use]
pub fn redact_url(raw: &str) -> String {
    let trimmed = raw.trim();
    let no_fragment = &trimmed[..trimmed.find('#').unwrap_or(trimmed.len())];
    let no_query = &no_fragment[..no_fragment.find('?').unwrap_or(no_fragment.len())];
    redact_userinfo(no_query)
}

/// 遮蔽 `scheme://user:password@host/...` 里的密码部分（只留用户名）。
pub(crate) fn redact_userinfo(url: &str) -> String {
    let Some(scheme_pos) = url.find("://") else {
        return url.to_string();
    };
    let authority_start = scheme_pos + 3;
    let rest = &url[authority_start..];
    let authority_end = rest.find('/').unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let Some(at) = authority.rfind('@') else {
        return url.to_string();
    };
    let userinfo = &authority[..at];
    let Some(colon) = userinfo.find(':') else {
        return url.to_string();
    };
    format!(
        "{}{}:***@{}{}",
        &url[..authority_start],
        &userinfo[..colon],
        &authority[at + 1..],
        &rest[authority_end..]
    )
}

/// 把一段任意文本里的 URL 逐个脱敏（用于上游/reqwest 的错误正文）。
///
/// `reqwest::Error` 的 Display 会带完整请求 URL；只脱敏 `url=` 字段还不够，
/// 错误文本里的 query token 同样会进日志（T-067）。
#[must_use]
pub fn redact_urls_in_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(pos) = next_url_start(rest) {
        out.push_str(&rest[..pos]);
        let candidate = &rest[pos..];
        let end = candidate
            .find(|c: char| {
                c.is_whitespace()
                    || matches!(
                        c,
                        ')' | '(' | '"' | '\'' | '<' | '>' | ']' | '[' | ',' | ';'
                    )
            })
            .unwrap_or(candidate.len());
        out.push_str(&redact_url(&candidate[..end]));
        rest = &candidate[end..];
    }
    out.push_str(rest);
    out
}

pub(crate) fn next_url_start(text: &str) -> Option<usize> {
    ["http://", "https://"]
        .iter()
        .filter_map(|prefix| text.find(prefix))
        .min()
}
