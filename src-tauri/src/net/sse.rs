// src/net.rs :: sse (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use std::sync::LazyLock;
use std::time::Duration;

/// 单条 SSE 行的字节上限（1 MiB）。
///
/// 上游若一直不发换行（半开连接、错误网关），无上限缓冲会把整进程内存吃光；
/// 超过上限即按流错误中止（T-064）。
pub const MAX_SSE_LINE_BYTES: usize = 1024 * 1024;

/// SSE 增量行缓冲：**只在出现完整换行时才解码**。
///
/// RS-10 的根因是 `String::from_utf8_lossy(&chunk)` 对每片 HTTP 字节单独解码：
/// 一个中文字符的 3 个字节被 TCP/HTTP 分片切开时，前半片解出 `�`，后半片再解出
/// `�`，并且立即写进 UI 和数据库。这里改为保留原始字节，遇到 `\n` 才切出整行
/// 解码 —— 跨分片的半个字符会留在缓冲里等下一片补齐。
///
/// T-064：旧实现每次 `push` 都从缓冲头部重扫，上游不发换行时整体 O(n²)；
/// 现在用 `scan_pos` 记录已扫描偏移，只扫描新追加的字节。
#[derive(Debug, Default)]
pub struct SseLineBuffer {
    pub(crate) buf: Vec<u8>,
    /// `buf` 中 `[0, scan_pos)` 已经扫描过换行符，无需重扫。
    pub(crate) scan_pos: usize,
}

impl SseLineBuffer {
    #[must_use]
    pub fn new() -> Self {
        Self {
            buf: Vec::new(),
            scan_pos: 0,
        }
    }

    /// 追加一片 HTTP 字节，返回本次凑齐的所有完整行。
    ///
    /// 行尾 `\n` 与 `\r` 已去掉，返回的行已 `trim()`（与旧实现的处理一致）。
    /// 没有换行的残余（含半个 UTF-8 字符）继续留在缓冲里。
    ///
    /// # Errors
    /// 单行超过 [`MAX_SSE_LINE_BYTES`] 时返回可读错误，并清空缓冲 ——
    /// 调用方必须中止整条流，不能继续累积内存。
    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<String>, String> {
        self.buf.extend_from_slice(chunk);
        let scanned_to = self.buf.len();
        let mut lines = Vec::new();
        let mut consumed = 0;
        let mut i = self.scan_pos;
        while i < scanned_to {
            if self.buf[i] == b'\n' {
                if i - consumed > MAX_SSE_LINE_BYTES {
                    self.buf.clear();
                    self.scan_pos = 0;
                    return Err(oversized_line_error());
                }
                let line = String::from_utf8_lossy(&self.buf[consumed..i]);
                lines.push(line.trim().to_string());
                consumed = i + 1;
            }
            i += 1;
        }
        if consumed > 0 {
            self.buf.drain(..consumed);
        }
        self.scan_pos = self.buf.len();
        if self.buf.len() > MAX_SSE_LINE_BYTES {
            self.buf.clear();
            self.scan_pos = 0;
            return Err(oversized_line_error());
        }
        Ok(lines)
    }

    /// 流结束时取出末尾没有换行的残行；空缓冲或纯空白返回 `None`。
    ///
    /// 这里才允许 `from_utf8_lossy` 兜底：真正的流末尾若仍留着半个字符，
    /// 那是上游发坏了，替换字符只影响最后一行，不会污染此前的正文。
    pub fn flush(&mut self) -> Option<String> {
        if self.buf.is_empty() {
            return None;
        }
        let raw = std::mem::take(&mut self.buf);
        self.scan_pos = 0;
        let line = String::from_utf8_lossy(&raw).trim().to_string();
        if line.is_empty() {
            None
        } else {
            Some(line)
        }
    }
}

pub(crate) fn oversized_line_error() -> String {
    format!(
        "SSE 单行超过上限（{} MiB），已中止解析（上游可能未发送换行）",
        MAX_SSE_LINE_BYTES / (1024 * 1024)
    )
}
