//! 取消标记与诊断日志。

use std::collections::HashMap;
use std::sync::atomic::AtomicUsize;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// Round-robin counter for multi-key rotation (Cherry Studio style: comma-separated keys)
pub(super) static KEY_COUNTER: AtomicUsize = AtomicUsize::new(0);

/// Per-request cancellation: each stream is identified by a frontend-generated
/// `request_id` (uuid); `cancel_chat` inserts the id and the stream loop checks it.
/// Ids are unique per stream, but the map would grow forever on a long-lived
/// process — entries carry their insert time and stale ones are pruned once the
/// map passes a threshold (a fresh cancel always inserts a new entry, so pruning
/// old ones never breaks an active stop request).
static CANCELLED: LazyLock<Mutex<HashMap<String, Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
const CANCEL_TTL: Duration = Duration::from_mins(10);
const CANCEL_MAX: usize = 1024;

#[tauri::command]
#[allow(clippy::unnecessary_wraps)] // Tauri 命令签名强制 Result
pub fn cancel_chat(request_id: String) -> Result<(), String> {
    let mut map = CANCELLED
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if map.len() >= CANCEL_MAX {
        map.retain(|_, t| t.elapsed() < CANCEL_TTL);
    }
    map.insert(request_id, Instant::now());
    Ok(())
}

/// Frontend-facing diagnostics: record an error that happened in the
/// frontend/invoke layer (before `stream_chat`'s body ever ran), so we can
/// diagnose IPC failures that never reach the Rust stream logic.
#[tauri::command]
#[allow(clippy::unnecessary_wraps)] // Tauri 命令签名强制 Result
pub fn log_diag(message: String) -> Result<(), String> {
    let message = tag_perf_at_ms(message);
    log_chat_error(&format!("FRONTEND: {message}"));
    Ok(())
}

/// `[perf]` 开头的诊断消息补上毫秒级 epoch（`at_ms=`），便于与 Rust 的 t0 对齐；
/// 其它消息原样返回，不改既有格式。
fn tag_perf_at_ms(message: String) -> String {
    let Some(rest) = message.strip_prefix("[perf]") else {
        return message;
    };
    let rest = rest.trim_start();
    let at_ms = unix_ms();
    if rest.is_empty() {
        format!("[perf] at_ms={at_ms}")
    } else {
        format!("[perf] at_ms={at_ms} {rest}")
    }
}

/// 毫秒级 Unix epoch（与 main.rs 的 `unix_ms` 同口径）。
fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

pub(crate) fn is_cancelled(request_id: &str) -> bool {
    CANCELLED
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .contains_key(request_id)
}

/// 请求结束（成功 / 失败 / 超时 / 用户取消）后清掉取消标记。
/// 只插不删会让错误路径留下幽灵条目：同 id 的后续请求一进来就被误判为已取消。
pub(crate) fn clear_cancelled(request_id: &str) {
    CANCELLED
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .remove(request_id);
}

/// Append a line to `chat_errors.log` (diagnostics for failures that don't
/// surface a useful message in the UI). Writes to both %APPDATA%\com.my-chat
/// and the directory next to the exe, so at least one copy always lands.
///
/// `pub(crate)`：路径守卫（main.rs）与加密层（db/encryption.rs）也要用它落盘——
/// 失败静默正是本轮要修的毛病。
pub(crate) fn log_chat_error(msg: &str) {
    use std::io::Write;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    // RS-23：消息里可能带用户可控内容（路径、URL、模型输出）。不转义换行的话
    // 一条消息就能伪造出多行日志（含伪造时间戳），污染排障结论。
    let msg = escape_log_line(msg);
    let line = format!("[{ts}] {msg}\n");

    let mut targets: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(base) = std::env::var("APPDATA") {
        targets.push(
            std::path::PathBuf::from(base)
                .join("com.my-chat")
                .join("chat_errors.log"),
        );
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            targets.push(dir.join("chat_errors.log"));
        }
    }
    for path in targets {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
        {
            let _ = f.write_all(line.as_bytes());
        }
    }
}

/// 日志行转义：CR/LF 变成字面量 `\r` / `\n`，确保一条消息只占一行。
fn escape_log_line(msg: &str) -> String {
    msg.replace('\r', "\\r").replace('\n', "\\n")
}

#[cfg(test)]
mod log_escape_tests {
    use super::escape_log_line;

    #[test]
    fn escape_log_line_prevents_log_injection() {
        // 换行必须被转义，否则一条消息可以伪造出多行日志（含假时间戳）
        assert_eq!(escape_log_line("a\nb"), r"a\nb");
        assert_eq!(escape_log_line("a\r\nb"), r"a\r\nb");
        assert_eq!(escape_log_line("a\rb"), r"a\rb");
        assert_eq!(escape_log_line("clean"), "clean");
    }
}

#[cfg(test)]
mod perf_tag_tests {
    use super::tag_perf_at_ms;

    #[test]
    fn perf_message_gets_at_ms_before_body() {
        let out = tag_perf_at_ms("[perf] shell_ready {\"a\":1}".to_string());
        let rest = out
            .strip_prefix("[perf] at_ms=")
            .unwrap_or_else(|| panic!("missing at_ms prefix: {out}"));
        let (ms, body) = rest
            .split_once(' ')
            .unwrap_or_else(|| panic!("missing body: {out}"));
        assert!(ms.parse::<u64>().is_ok(), "at_ms should be numeric: {out}");
        assert_eq!(body, "shell_ready {\"a\":1}");
    }

    #[test]
    fn bare_perf_prefix_is_handled() {
        let out = tag_perf_at_ms("[perf]".to_string());
        let ms = out
            .strip_prefix("[perf] at_ms=")
            .unwrap_or_else(|| panic!("missing at_ms prefix: {out}"));
        assert!(ms.parse::<u64>().is_ok(), "at_ms should be numeric: {out}");
    }

    #[test]
    fn other_messages_are_unchanged() {
        assert_eq!(
            tag_perf_at_ms("bootstrap load failed: x".to_string()),
            "bootstrap load failed: x"
        );
        assert_eq!(tag_perf_at_ms("hello [perf]".to_string()), "hello [perf]");
    }
}
