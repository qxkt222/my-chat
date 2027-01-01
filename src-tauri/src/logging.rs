//! logging.rs — Rust 侧应用日志与内核日志文件（轮转 5MB×3）。
//!
//! - 应用错误日志：`v6\logs\chat_errors.log`（保留旧名，`ops::read_log_tail` 读它）。
//! - 内核日志：`v6\logs\kernel.log`（sidecar stdout 非协议行 + stderr）。
//!
//! 规则：绝不写 token / cookie / 密钥；调用方负责脱敏。测试构建（`cfg(test)`）下
//! `log_error` 不落盘，避免单测污染真实 `%APPDATA%\com.my-chat\v6\logs`。

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// 单文件轮转阈值：5 MB。
pub const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
/// 保留的历史文件数（`*.1`、`*.2`）。
pub const KEEP_ROTATED: usize = 2;

static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// 当前进程内 app 日志路径（每次按环境解析，便于测试与运行时一致）。
#[must_use]
pub fn default_app_log() -> PathBuf {
    crate::paths::default_paths().app_log()
}

/// 追加一行应用日志到默认位置（`v6\logs\chat_errors.log`）。
///
/// 行为与原 `commands::chat::log_chat_error` 对齐：失败静默（日志写不进去不能
/// 反过来拖垮业务）；单测构建直接跳过。
pub fn log_error(msg: &str) {
    if cfg!(test) {
        return;
    }
    append_rotating(&default_app_log(), msg);
}

/// 追加一行（带 `[unix 秒]` 前缀）到指定日志文件，按 [`MAX_LOG_BYTES`] 轮转。
///
/// 轮转：`path` → `path.1` → `path.2`（最老的 `.2` 丢弃）。任何 IO 失败都吞掉
/// 并返回 `false`（调用方一般无需关心）。
pub fn append_rotating(path: &Path, line: &str) -> bool {
    let Ok(_guard) = WRITE_LOCK.lock() else {
        return false;
    };
    if rotate_if_needed(path).is_err() {
        // 轮转失败不阻止本次追加（最坏情况日志文件继续长大）。
    }
    let Some(parent) = path.parent() else {
        return false;
    };
    if std::fs::create_dir_all(parent).is_err() {
        return false;
    }
    let one_line = line.replace(['\r', '\n'], " ");
    let record = format!("[{}] {one_line}\n", unix_secs());
    match OpenOptions::new().create(true).append(true).open(path) {
        Ok(mut f) => f.write_all(record.as_bytes()).is_ok(),
        Err(_) => false,
    }
}

/// 若日志超过阈值则轮转。返回是否发生了轮转。
pub fn rotate_if_needed(path: &Path) -> std::io::Result<bool> {
    let Ok(meta) = std::fs::metadata(path) else {
        return Ok(false);
    };
    if meta.len() < MAX_LOG_BYTES {
        return Ok(false);
    }
    // 丢弃最老的
    let oldest = rotated_path(path, KEEP_ROTATED);
    if oldest.exists() {
        let _ = std::fs::remove_file(&oldest);
    }
    for i in (1..KEEP_ROTATED).rev() {
        let from = rotated_path(path, i);
        let to = rotated_path(path, i + 1);
        if from.exists() {
            let _ = std::fs::rename(&from, &to);
        }
    }
    // Windows rename 不覆盖已存在目标：先删
    let first = rotated_path(path, 1);
    if first.exists() {
        let _ = std::fs::remove_file(&first);
    }
    std::fs::rename(path, &first)?;
    Ok(true)
}

/// `kernel.log` → `kernel.log.1`、`kernel.log.2` …
#[must_use]
pub fn rotated_path(path: &Path, index: usize) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(format!(".{index}"));
    PathBuf::from(name)
}

/// 读取文件末尾至多 `max_lines` 行（用于 `kernel_log_tail` 在内存环形缓冲不可用时的兜底）。
#[must_use]
pub fn tail_lines(path: &Path, max_lines: usize) -> Vec<String> {
    let Ok(bytes) = std::fs::read(path) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].iter().map(|s| (*s).to_string()).collect()
}

#[must_use]
pub fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_log(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "my-chat-log-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        std::fs::create_dir_all(&dir).expect("建临时目录");
        dir.join("chat_errors.log")
    }

    #[test]
    fn append_adds_timestamped_single_line() {
        let log = temp_log("append");
        assert!(append_rotating(&log, "hello\nworld"));
        let text = std::fs::read_to_string(&log).expect("读日志");
        assert!(text.starts_with('['), "{text}");
        assert!(text.ends_with("] hello world\n"), "{text}");
        let _ = std::fs::remove_dir_all(log.parent().expect("父目录"));
    }

    #[test]
    fn rotate_moves_current_to_dot_one_and_drops_oldest() {
        let log = temp_log("rotate");
        let big = "x".repeat(MAX_LOG_BYTES as usize + 16);
        std::fs::write(&log, &big).expect("写大日志");
        assert!(rotate_if_needed(&log).expect("轮转应成功"));
        assert!(!log.exists(), "当前日志应被挪走");
        assert!(rotated_path(&log, 1).is_file(), "应生成 .1");
        // 再造一轮：.1 → .2
        std::fs::write(&log, &big).expect("再写大日志");
        assert!(rotate_if_needed(&log).expect("第二次轮转"));
        assert!(rotated_path(&log, 1).is_file());
        assert!(rotated_path(&log, 2).is_file());
        // 第三轮：.2 被丢弃后重建
        std::fs::write(&log, &big).expect("第三份大日志");
        assert!(rotate_if_needed(&log).expect("第三次轮转"));
        assert!(rotated_path(&log, 2).is_file());
        assert!(!rotated_path(&log, 3).exists(), "只保留 2 个历史文件");
        let _ = std::fs::remove_dir_all(log.parent().expect("父目录"));
    }

    #[test]
    fn small_file_is_not_rotated() {
        let log = temp_log("small");
        std::fs::write(&log, "small").expect("写小日志");
        assert!(!rotate_if_needed(&log).expect("小文件不轮转"));
        assert!(log.is_file());
        let _ = std::fs::remove_dir_all(log.parent().expect("父目录"));
    }

    #[test]
    fn tail_lines_returns_last_n() {
        let log = temp_log("tail");
        std::fs::write(&log, "a\nb\nc\nd\n").expect("写日志");
        assert_eq!(tail_lines(&log, 2), vec!["c".to_string(), "d".to_string()]);
        assert_eq!(tail_lines(&log, 100).len(), 4);
        assert!(tail_lines(&log.with_file_name("missing.log"), 5).is_empty());
        let _ = std::fs::remove_dir_all(log.parent().expect("父目录"));
    }
}
