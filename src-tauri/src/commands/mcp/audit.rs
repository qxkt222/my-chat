//! 审计日志：脱敏、滚动清理与查询。

use super::clock::chrono_now_secs;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct McpAuditEntry {
    pub ts: i64,
    pub server_id: String,
    pub server_name: String,
    pub tool: String,
    pub args_preview: String,
    pub ok: bool,
}

/// 审计写入计数：滚动清理不再每次全表扫描，而是每 20 次写触发一次。
static AUDIT_WRITE_COUNTER: AtomicU64 = AtomicU64::new(0);

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// 审计键：毫秒时间戳（13 位定长）+ 进程内自增序号（6 位定长）。
/// 定长保证字典序等于时间序，同时同一毫秒内的多次写入不会互相覆盖。
fn audit_key(ts_millis: i64, seq: u64, tool: &str) -> Vec<u8> {
    crate::db::key(
        "ma",
        &format!("{ts_millis:013}:{:06}:{tool}", seq % 1_000_000),
    )
}

/// 键名命中敏感词（大小写不敏感）即整体脱敏。
fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    ["key", "token", "secret", "password", "auth"]
        .iter()
        .any(|needle| lower.contains(needle))
}

/// `prefix` 后紧跟至少 8 个 token 字符（如 `sk-live...`、`ghp_...`）。
fn contains_prefixed_token(lower: &str, prefix: &str) -> bool {
    lower.match_indices(prefix).any(|(i, _)| {
        lower[i + prefix.len()..]
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
            .count()
            >= 8
    })
}

/// 连续 40+ 个 base64/base64url 字符，视为裸密钥（长哈希、JWT 片段等）。
fn contains_long_base64_run(value: &str) -> bool {
    let mut run = 0usize;
    for c in value.chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=' | '-' | '_') {
            run += 1;
            if run >= 40 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

/// URL 内嵌凭据（`scheme://user:password@host`）。
fn contains_url_credentials(value: &str) -> bool {
    let Some(scheme_end) = value.find("://") else {
        return false;
    };
    let authority = value[scheme_end + 3..]
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    authority
        .rsplit_once('@')
        .is_some_and(|(userinfo, _)| userinfo.contains(':'))
}

/// 值本身的敏感特征。审计脱敏不能只看键名：位置参数、数组元素、`input` 里的
/// `Bearer sk-...` 都可能把密钥原样写进审计 sled，并随备份外流（T-054）。
fn looks_like_secret(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.contains("bearer ")
        || contains_prefixed_token(&lower, "sk-")
        || contains_prefixed_token(&lower, "ghp_")
        || contains_long_base64_run(value)
        || contains_url_credentials(value)
}

fn redact_value(value: &serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Object(map) => serde_json::Value::Object(
            map.iter()
                .map(|(k, v)| {
                    let safe = if is_sensitive_key(k) {
                        serde_json::Value::String("***".to_string())
                    } else {
                        redact_value(v)
                    };
                    (k.clone(), safe)
                })
                .collect(),
        ),
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(redact_value).collect())
        }
        serde_json::Value::String(s) => {
            if looks_like_secret(s) {
                serde_json::Value::String("***".to_string())
            } else {
                value.clone()
            }
        }
        other => other.clone(),
    }
}

/// 参数摘要：先按键名脱敏，再截断到 `max_chars` 个字符。
pub(super) fn redact_args_preview(args: &serde_json::Value, max_chars: usize) -> String {
    redact_value(args)
        .to_string()
        .chars()
        .take(max_chars)
        .collect()
}

/// 审计日志:写入 sled `mcp_audit`(上限 500 条,每 20 次写滚动清理一次)
pub(super) fn log_audit(
    server_id: &str,
    server_name: &str,
    tool: &str,
    args: &serde_json::Value,
    ok: bool,
) {
    let Ok(t) = crate::db::tree("mcp_audit") else {
        return;
    };
    let seq = AUDIT_WRITE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let entry = McpAuditEntry {
        ts: chrono_now_secs(),
        server_id: server_id.to_string(),
        server_name: server_name.to_string(),
        tool: tool.to_string(),
        args_preview: redact_args_preview(args, 200),
        ok,
    };
    let _ = t.insert(
        audit_key(now_millis(), seq, tool),
        serde_json::to_vec(&entry).unwrap_or_default(),
    );
    if seq.is_multiple_of(20) {
        // 滚动清理:超过 500 条删最旧(键定长,字典序即时间序)
        let mut all = crate::db::scan_prefix(&t, "ma:");
        all.sort_by(|a, b| a.0.cmp(&b.0));
        while all.len() > 500 {
            if let Some((k, _)) = all.first() {
                let _ = t.remove(k.clone());
            }
            all.remove(0);
        }
    }
}

pub fn list_audit(limit: usize) -> Result<Vec<McpAuditEntry>, String> {
    let t = crate::db::tree("mcp_audit")?;
    let mut list = Vec::new();
    for (_, v) in crate::db::scan_prefix(&t, "ma:") {
        if let Ok(e) = serde_json::from_slice::<McpAuditEntry>(&v) {
            list.push(e);
        }
    }
    list.sort_by_key(|b| std::cmp::Reverse(b.ts));
    list.truncate(limit);
    Ok(list)
}

#[tauri::command]
pub fn mcp_audit(limit: usize) -> Result<Vec<McpAuditEntry>, String> {
    list_audit(limit)
}

// ── 对话模式 MCP 工具白名单（独立于 allow/ask/deny 权限）──────
//
// 「对话」子模式只允许调用用户手动勾选的工具；「工作」子模式不受此表影响。
// 白名单按 `(server_id, tool)` 存储，与 `mcp_permissions` 完全独立，默认空。

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::mcp::test_util::*;
    #[test]
    fn args_preview_redacts_sensitive_keys_recursively() {
        let args = serde_json::json!({
            "apiKey": "sk-live-123",
            "Token": "abc",
            "password": "hunter2",
            "authorization": "Bearer xyz",
            "client_secret": "s3cr3t",
            "nested": { "db_password": "pw", "safe": "keep" },
            "items": [{ "refresh_token": "rt" }],
            "path": "/tmp/safe",
        });
        let preview = redact_args_preview(&args, 1000);
        assert!(!preview.contains("sk-live-123"), "apiKey 未脱敏：{preview}");
        assert!(!preview.contains("hunter2"), "password 未脱敏：{preview}");
        assert!(!preview.contains("s3cr3t"), "secret 未脱敏：{preview}");
        assert!(!preview.contains("Bearer xyz"), "auth 未脱敏：{preview}");
        assert!(!preview.contains("rt"), "嵌套 token 未脱敏：{preview}");
        assert!(preview.contains("***"), "应出现脱敏占位符：{preview}");
        assert!(preview.contains("keep"), "普通字段不该被误伤：{preview}");
        assert!(
            preview.contains("/tmp/safe"),
            "普通字段不该被误伤：{preview}"
        );
    }

    #[test]
    fn args_preview_truncates_to_limit() {
        let args = serde_json::json!({ "payload": "x".repeat(1000) });
        let preview = redact_args_preview(&args, 200);
        assert!(preview.chars().count() <= 200);
    }

    #[test]
    fn audit_keys_are_unique_within_same_millisecond() {
        let mut seen = std::collections::HashSet::new();
        for i in 0..100_u64 {
            let k = audit_key(1_700_000_000_000, i, "same_tool");
            assert!(seen.insert(k), "同毫秒第 {i} 条审计键发生覆盖");
        }
        assert_eq!(seen.len(), 100);
    }

    #[test]
    fn audit_keys_sort_chronologically() {
        let older = audit_key(1_700_000_000_001, 5, "t");
        let newer = audit_key(1_700_000_000_002, 0, "t");
        assert!(
            older < newer,
            "时间更早的键必须排在前面（滚动清理依赖此序）"
        );
    }

    // ── 临时 sled 库 ───────────────────────────────────

    #[test]
    fn args_preview_redacts_secret_values_without_sensitive_keys() {
        let args = serde_json::json!({
            "input": "Bearer sk-live-abcdef1234567890",
            "positional": ["ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
            "url": "https://alice:hunter2@example.com/x",
            "blob": "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2",
            "safe": "hello world",
        });
        let preview = redact_args_preview(&args, 2000);
        assert!(
            !preview.contains("sk-live"),
            "Bearer/sk- 值未脱敏：{preview}"
        );
        assert!(!preview.contains("ghp_"), "裸 token 未脱敏：{preview}");
        assert!(!preview.contains("hunter2"), "URL 凭据未脱敏：{preview}");
        assert!(
            !preview.contains("QUJDREVGR0hJ"),
            "长 base64 未脱敏：{preview}"
        );
        assert!(
            preview.contains("hello world"),
            "普通值不该被误伤：{preview}"
        );
    }

    #[test]
    fn secret_value_detector_matrix() {
        assert!(looks_like_secret("Bearer abc"));
        assert!(looks_like_secret("token=sk-12345678"));
        assert!(looks_like_secret("ghp_12345678"));
        assert!(looks_like_secret("https://user:pass@example.com/path"));
        assert!(looks_like_secret(
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        ));
        assert!(!looks_like_secret("hello world"));
        assert!(!looks_like_secret("/tmp/safe/path"));
        assert!(!looks_like_secret("http://localhost:8080/api"));
        assert!(!looks_like_secret("sk-short"));
    }

    // ── 对话模式 MCP 工具白名单 ────────────────────────
}
