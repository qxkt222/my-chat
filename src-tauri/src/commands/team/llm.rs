// commands/team/llm.rs — 团队编排的模型调用层（非流式 + tool calling）
//
// 为什么不复用 `stream_chat`：那一层是单向 SSE 流，消息只有 role/content，
// 没有 tools 参数、也不解析 tool_calls。agent loop 需要「一次调用 → 拿到
// 完整的 tool_calls 数组 → 执行 → 回填」，非流式才合适：
//   - 流式下 tool_calls 是分片到达的，拼接容易出错（见 SSE 的 delta 结构）；
//   - 子体的执行过程本来就不展示给用户，没有流式的必要。
//
// 请求体构造与响应解析都抽成纯函数：项目没有 mock http 依赖，真网络调用
// 无法单测，但协议这一层可以逐字段钉住。

use crate::commands::chat::ModelConfig;
use crate::net::{client, with_bearer};
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// 模型返回的一次工具调用。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolCall {
    /// 服务端给的调用 id，回填 tool 消息时必须原样带回
    pub id: String,
    pub name: String,
    /// 已解析的参数对象。解析失败是为 `Value::Null`，原因在 `parse_error`。
    pub arguments: serde_json::Value,
    /// `arguments` 是坏 JSON 时的原文与原因；循环层据此让模型重试，
    /// 而不是把一个用不了的调用当成「执行失败」。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parse_error: Option<String>,
}

// 字段名沿用 OpenAI 的 usage 结构，不能为了 lint 改成别的
#[allow(clippy::struct_field_names)]
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Usage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
}

/// 一次（非流式）模型调用的结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LlmReply {
    /// 正文。模型只调工具不讲话时为空串（不是 None）。
    pub content: String,
    pub tool_calls: Vec<ToolCall>,
    pub usage: Usage,
    /// `OpenAI` 规范值：`stop` / `length` / `tool_calls` / `content_filter` …
    pub finish_reason: String,
}

impl LlmReply {
    /// 这一步是否是「要求执行工具」。
    pub fn wants_tools(&self) -> bool {
        !self.tool_calls.is_empty()
    }
}

/// 构造 `OpenAI` 兼容的 chat completions 请求体。
///
/// `tools` 为空 slice 或 None 时不写该字段——有些服务端不接受空数组。
pub fn build_body(
    model: &str,
    messages: &[serde_json::Value],
    tools: Option<&[serde_json::Value]>,
    temperature: Option<f64>,
    max_tokens: Option<u32>,
) -> serde_json::Value {
    let mut body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": false,
    });
    if let Some(t) = temperature {
        body["temperature"] = serde_json::json!(t);
    }
    if let Some(m) = max_tokens {
        if m > 0 {
            body["max_tokens"] = serde_json::json!(m);
        }
    }
    if let Some(list) = tools {
        if !list.is_empty() {
            body["tools"] = serde_json::json!(list);
        }
    }
    body
}

/// 解析 `function.arguments`。服务端返回的是 **JSON 字符串**，而模型经常
/// 把它包进 markdown 代码块或前后加解释，所以要先剥壳再解析。
///
/// 空串按空对象处理：无参工具的模型常见输出就是 `""`。
pub fn parse_tool_arguments(raw: &str) -> Result<serde_json::Value, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(serde_json::json!({}));
    }
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        return Ok(v);
    }
    // 剥 ```json ... ``` / ``` ... ``` 外壳
    if let Some(inner) = strip_code_fence(trimmed) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(inner.trim()) {
            return Ok(v);
        }
    }
    // 兜底：截取第一个 '{' 到最后一个 '}' 之间的内容
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if start < end {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&trimmed[start..=end]) {
                return Ok(v);
            }
        }
    }
    Err(format!("参数不是合法 JSON: {}", truncate(raw, 200)))
}

fn strip_code_fence(s: &str) -> Option<&str> {
    let rest = s.strip_prefix("```")?;
    // 跳过语言标记那一行
    let after_lang = rest.find('\n').map(|i| &rest[i + 1..])?;
    let end = after_lang.rfind("```")?;
    Some(&after_lang[..end])
}

fn truncate(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

/// 解析 chat completions 响应。缺 `choices` 是硬错误（说明请求/响应不兼容）；
/// 缺 `content` / `tool_calls` / `usage` 都按空值处理。
pub fn parse_reply(v: &serde_json::Value) -> Result<LlmReply, String> {
    let choice = v["choices"]
        .as_array()
        .and_then(|a| a.first())
        .ok_or_else(|| format!("响应缺少 choices: {}", truncate(&v.to_string(), 300)))?;

    let message = &choice["message"];

    let content = match &message["content"] {
        serde_json::Value::String(s) => s.clone(),
        // 部分服务端在纯 tool_calls 回复里把 content 写成 null
        serde_json::Value::Null | serde_json::Value::Object(_) | serde_json::Value::Array(_) => {
            String::new()
        }
        _ => String::new(),
    };

    let mut tool_calls = Vec::new();
    if let Some(list) = message["tool_calls"].as_array() {
        for (i, tc) in list.iter().enumerate() {
            let name = tc["function"]["name"].as_str().unwrap_or("").to_string();
            if name.is_empty() {
                continue; // 没有名字的调用无法执行
            }
            let raw_args = tc["function"]["arguments"].as_str().unwrap_or("");
            let (arguments, parse_error) = match parse_tool_arguments(raw_args) {
                Ok(v) => (v, None),
                Err(e) => (serde_json::Value::Null, Some(e)),
            };
            let id = tc["id"]
                .as_str()
                .map_or_else(|| format!("call_{i}"), str::to_string);
            tool_calls.push(ToolCall {
                id,
                name,
                arguments,
                parse_error,
            });
        }
    }

    let usage = Usage {
        prompt_tokens: v["usage"]["prompt_tokens"].as_u64().unwrap_or(0),
        completion_tokens: v["usage"]["completion_tokens"].as_u64().unwrap_or(0),
        total_tokens: v["usage"]["total_tokens"].as_u64().unwrap_or(0),
    };

    let finish_reason = choice["finish_reason"].as_str().unwrap_or("").to_string();

    Ok(LlmReply {
        content,
        tool_calls,
        usage,
        finish_reason,
    })
}

/// 真发一次非流式请求。超时由调用方按子体预算传入。
///
/// 网络错误、非 2xx、响应不是 JSON 都归一成可读的 `Err`；错误正文里的 URL
/// 由日志层负责脱敏，这里只截断。
pub async fn call_model(
    cfg: &ModelConfig,
    body: serde_json::Value,
    timeout: Duration,
) -> Result<serde_json::Value, String> {
    let url = crate::adapters::engine::build_api_url(&cfg.api_url);
    let req = with_bearer(client().post(&url), &cfg.api_key)
        .header("Content-Type", "application/json")
        .json(&body);

    let resp = tokio::time::timeout(timeout, req.send())
        .await
        .map_err(|_| format!("模型请求超时（{} 秒）", timeout.as_secs()))?
        .map_err(|e| format!("请求失败: {e}"))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取响应失败: {e}"))?;

    if !status.is_success() {
        return Err(format!(
            "API error {}: {}",
            status.as_u16(),
            truncate(&text, 2048)
        ));
    }

    serde_json::from_str::<serde_json::Value>(&text)
        .map_err(|e| format!("响应不是 JSON: {e}; 原文: {}", truncate(&text, 512)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn body_omits_empty_tools_and_zero_max_tokens() {
        let msgs = vec![json!({"role": "user", "content": "hi"})];
        let body = build_body("m", &msgs, Some(&[]), None, Some(0));

        assert!(body.get("tools").is_none(), "空 tools 不得写入");
        assert!(body.get("max_tokens").is_none(), "0 不得写入");
        assert_eq!(body["stream"], json!(false));
        assert_eq!(body["model"], json!("m"));
    }

    #[test]
    fn body_writes_tools_when_present() {
        let msgs = vec![json!({"role": "user", "content": "hi"})];
        let tools = vec![json!({"type": "function", "function": {"name": "x"}})];
        let body = build_body("m", &msgs, Some(&tools), Some(0.3), Some(1000));

        assert_eq!(body["tools"][0]["function"]["name"], json!("x"));
        assert_eq!(body["temperature"], json!(0.3));
        assert_eq!(body["max_tokens"], json!(1000));
    }

    #[test]
    fn arguments_parse_plain_json() {
        let v = parse_tool_arguments(r#"{"a":1}"#).expect("合法 JSON");
        assert_eq!(v["a"], json!(1));
    }

    #[test]
    fn arguments_parse_empty_as_empty_object() {
        assert_eq!(parse_tool_arguments("  ").expect("空串"), json!({}));
    }

    #[test]
    fn arguments_unwrap_markdown_fence() {
        let raw = "```json\n{\"q\": \"你好\"}\n```";
        let v = parse_tool_arguments(raw).expect("带代码块外壳");
        assert_eq!(v["q"], json!("你好"));
    }

    #[test]
    fn arguments_salvage_from_surrounding_prose() {
        let raw = "好的，参数是：{\"q\":\"x\"} 以上。";
        let v = parse_tool_arguments(raw).expect("前后夹解释");
        assert_eq!(v["q"], json!("x"));
    }

    #[test]
    fn arguments_reject_garbage() {
        let err = parse_tool_arguments("这不是 JSON").expect_err("必须报错");
        assert!(err.contains("不是合法 JSON"), "报错文案: {err}");
    }

    #[test]
    fn reply_parses_content_only() {
        let resp = json!({
            "choices": [{
                "message": {"role": "assistant", "content": "hello"},
                "finish_reason": "stop"
            }],
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        });
        let r = parse_reply(&resp).expect("解析");
        assert_eq!(r.content, "hello");
        assert!(r.tool_calls.is_empty());
        assert!(!r.wants_tools());
        assert_eq!(r.usage.total_tokens, 15);
        assert_eq!(r.finish_reason, "stop");
    }

    #[test]
    fn reply_parses_tool_calls_and_null_content() {
        let resp = json!({
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": null,
                    "tool_calls": [{
                        "id": "call_1",
                        "type": "function",
                        "function": {"name": "delegate", "arguments": "{\"worker\":\"w1\"}"}
                    }]
                },
                "finish_reason": "tool_calls"
            }]
        });
        let r = parse_reply(&resp).expect("解析");
        assert_eq!(r.content, "", "content=null 归一成空串");
        assert!(r.wants_tools());
        assert_eq!(r.tool_calls[0].name, "delegate");
        assert_eq!(r.tool_calls[0].arguments["worker"], json!("w1"));
        assert!(r.tool_calls[0].parse_error.is_none());
        assert_eq!(r.usage.total_tokens, 0, "缺 usage 时归零而不是崩");
    }

    #[test]
    fn reply_keeps_bad_arguments_as_parse_error_not_panic() {
        let resp = json!({
            "choices": [{
                "message": {
                    "tool_calls": [{
                        "id": "c1",
                        "function": {"name": "act", "arguments": "{坏的"}
                    }]
                }
            }]
        });
        let r = parse_reply(&resp).expect("坏参数不该让整条回复解析失败");
        assert_eq!(r.tool_calls.len(), 1);
        assert!(r.tool_calls[0].parse_error.is_some());
        assert_eq!(r.tool_calls[0].arguments, serde_json::Value::Null);
    }

    #[test]
    fn reply_skips_tool_call_without_name() {
        let resp = json!({
            "choices": [{
                "message": {
                    "tool_calls": [
                        {"id": "c1", "function": {"arguments": "{}"}},
                        {"id": "c2", "function": {"name": "ok", "arguments": "{}"}}
                    ]
                }
            }]
        });
        let r = parse_reply(&resp).expect("解析");
        assert_eq!(r.tool_calls.len(), 1, "无名调用无法执行，跳过");
        assert_eq!(r.tool_calls[0].name, "ok");
    }

    #[test]
    fn reply_without_choices_is_error() {
        let err = parse_reply(&json!({"error": {"message": "bad"}})).expect_err("必须报错");
        assert!(err.contains("缺少 choices"));
    }
}
