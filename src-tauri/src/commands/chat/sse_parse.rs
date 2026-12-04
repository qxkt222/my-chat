//! SSE 行内用量 / 思考内容的轻量解析。

use crate::adapters::sse_parser::strip_data_prefix;

/// Extract (`prompt_cache_hit_tokens`, `prompt_cache_miss_tokens`) from an SSE line.
pub(super) fn extract_usage(line: &str) -> Option<(u64, u64)> {
    let data = strip_data_prefix("data: ", line).trim();
    if data.is_empty() || data.starts_with(':') {
        return None;
    }
    let json: serde_json::Value = serde_json::from_str(data).ok()?;
    let u = json.get("usage")?;
    let hit = u
        .get("prompt_cache_hit_tokens")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    let miss = u
        .get("prompt_cache_miss_tokens")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    if hit == 0 && miss == 0 {
        None
    } else {
        Some((hit, miss))
    }
}

/// Extract `reasoning_content` from an SSE data line (reasoning models).
/// Returns "" when the delta carries no reasoning text.
pub(super) fn extract_reasoning(line: &str) -> String {
    let data = strip_data_prefix("data: ", line).trim();
    if data.is_empty() || data.starts_with(':') {
        return String::new();
    }
    if let Ok(json) = serde_json::from_str::<serde_json::Value>(data) {
        if let Some(v) = json.pointer("/choices/0/delta/reasoning_content") {
            if let Some(s) = v.as_str() {
                return s.to_string();
            }
        }
    }
    String::new()
}
