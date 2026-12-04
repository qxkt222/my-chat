// src/commands/translate.rs :: chunk (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use reqwest::Client;
use serde::Deserialize;
use std::time::Duration;

/// 长文本分块(单请求过长会失败):按段落聚合,每块 ≤ `CHUNK_MAX` 字节。
pub(crate) const CHUNK_MAX: usize = 4500;

/// 本地模型的单请求上限。本地推理没有公网 414 限制，给到 8k 字节
/// （对多字节文本仍是一个安全上界；按 byte 计，不超过 8k 字符）。
pub(crate) const LOCAL_CHUNK_MAX: usize = 8000;

/// 统一换行:CRLF / 孤立 CR 都归一到 LF，避免 `split("\n\n")` 漏掉 Windows 文本。
pub(crate) fn normalize_newlines(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// 按 byte 上限在 char 边界硬切单段（不切断 UTF-8 字符）。
pub(crate) fn hard_split(paragraph: &str, max_bytes: usize) -> Vec<String> {
    if paragraph.len() <= max_bytes {
        return vec![paragraph.to_string()];
    }
    let mut pieces = Vec::new();
    let mut current = String::new();
    let mut current_len = 0_usize;
    for ch in paragraph.chars() {
        let width = ch.len_utf8();
        if current_len + width > max_bytes && !current.is_empty() {
            pieces.push(std::mem::take(&mut current));
            current_len = 0;
        }
        current.push(ch);
        current_len += width;
    }
    if !current.is_empty() {
        pieces.push(current);
    }
    pieces
}

/// 统一分块器:
/// 1. 归一化 CRLF/CR → LF；
/// 2. 按空行切段并聚合；
/// 3. 单段超过上限时在 char 边界硬切。
#[must_use]
pub(crate) fn chunk_text(text: &str, max_bytes: usize) -> Vec<String> {
    let max_bytes = max_bytes.max(16);
    let normalized = normalize_newlines(text);
    if normalized.trim().is_empty() {
        return Vec::new();
    }
    let mut chunks: Vec<String> = Vec::new();
    let mut buf = String::new();
    for paragraph in normalized.split("\n\n") {
        if paragraph.is_empty() {
            continue;
        }
        for piece in hard_split(paragraph, max_bytes) {
            let separator = if buf.is_empty() { 0 } else { 2 };
            if !buf.is_empty() && buf.len() + separator + piece.len() > max_bytes {
                chunks.push(std::mem::take(&mut buf));
            }
            if !buf.is_empty() {
                buf.push_str("\n\n");
            }
            buf.push_str(&piece);
        }
    }
    if !buf.is_empty() {
        chunks.push(buf);
    }
    chunks
}
