//! 发送前校验与文本工具。

use super::types::{ChatRequest, Message};

/// 发送前统一校验（模板路径与 `OpenAI` 路径共用，T-060）。
///
/// 必须放在 [`stream_chat_inner`] 入口、任何分支之前：模板分支此前在空消息
/// 守卫之前 return，空消息照样发网络，用户看到的是上游 400。
pub(super) fn preflight(request: &ChatRequest) -> Result<(), String> {
    ensure_messages_non_empty(&request.messages)
}

/// 空消息守卫：拒绝「没有任何可发送内容」的请求。
///
/// 为什么要有它（2026-09-25 实测事故）：messages 为空时旧实现照发不误，
/// 换来 `DeepSeek` 的 `400 Empty input messages`，界面上只显示这句英文，
/// 用户看不出是自己这轮没内容可发。守在这里可以把失败拦在本地，
/// 并且给出一句能读懂的话，而不是替服务端转发它的报错。
///
/// 两种都算空，都要拒：
///   1. 数组本身为空；
///   2. 数组里每一条内容都是空白（只有空格/换行）——服务端同样拒。
fn ensure_messages_non_empty(messages: &[Message]) -> Result<(), String> {
    let has_content = messages.iter().any(|m| !m.content.trim().is_empty());
    if has_content {
        Ok(())
    } else {
        Err("没有可发送的内容：当前消息列表为空（或全部为空白）。请先输入内容再发送。".to_string())
    }
}

/// 截断过长文本（上游 4xx/5xx 常返回整页 HTML，动辄几百 KB），
/// 避免把整页塞进 UI 与 `chat_errors.log`。
/// 按字符边界截，不会切出半个 UTF-8 字符。
pub(super) fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…（已截断，原文 {} 字节）", &s[..end], s.len())
}

#[cfg(test)]
mod empty_messages_guard_tests {
    use super::{ensure_messages_non_empty, Message};

    fn msg(role: &str, content: &str) -> Message {
        Message {
            role: role.to_string(),
            content: content.to_string(),
            timestamp: String::new(),
        }
    }

    #[test]
    fn rejects_empty_list() {
        let r = ensure_messages_non_empty(&[]);
        assert!(r.is_err(), "空数组必须被拒 —— 否则会发到服务端换回 400");
        assert!(
            r.unwrap_err().contains("没有可发送的内容"),
            "错误文案要能读懂,不能是英文 API 原文"
        );
    }

    #[test]
    fn rejects_whitespace_only_content() {
        let msgs = vec![msg("user", "   "), msg("system", "\n\t ")];
        assert!(
            ensure_messages_non_empty(&msgs).is_err(),
            "全部为空白内容同样等于没内容,服务端也会拒 —— 必须本地拦住"
        );
    }

    #[test]
    fn allows_single_non_empty_message() {
        let msgs = vec![msg("user", "你好")];
        assert!(ensure_messages_non_empty(&msgs).is_ok(), "正常消息必须放行");
    }

    #[test]
    fn allows_when_any_one_message_has_content() {
        // 空白与有内容混排:只要有一条有内容就该放行(前缀里有空 system 是允许的)
        let msgs = vec![msg("system", ""), msg("user", "hi")];
        assert!(
            ensure_messages_non_empty(&msgs).is_ok(),
            "只要有一条有内容就应放行,不能把合法的空 system 前缀也拦掉"
        );
    }
}

#[cfg(test)]
mod clip_tests {
    use super::clip;

    #[test]
    fn clip_truncates_on_char_boundary_and_keeps_short_text() {
        assert_eq!(clip("short", 2048), "short", "短文本应原样返回");

        let long = "错误".repeat(2000); // 6000 字节，远超前限
        let out = clip(&long, 2048);
        assert!(out.len() < long.len(), "超长文本应被截断");
        assert!(out.contains("已截断"), "应标注已截断");
        assert!(out.starts_with('错'), "按字符边界截，不应切碎中文");
    }
}

/// T-060：模板路径与 `OpenAI` 路径共用同一前置校验。
#[cfg(test)]
mod preflight_tests {
    use super::super::types::{ApiTemplateDto, ChatRequest, Message, ModelConfig};
    use super::preflight;
    use std::collections::HashMap;

    fn empty_request_with_template() -> ChatRequest {
        ChatRequest {
            model_config: ModelConfig {
                name: "模板模型".to_string(),
                api_url: "https://gateway.example/v1".to_string(),
                api_key: String::new(),
                model: "m".to_string(),
                provider: String::new(),
            },
            messages: Vec::new(),
            temperature: None,
            max_tokens: None,
            top_p: None,
            top_k: None,
            repetition_penalty: None,
            frequency_penalty: None,
            presence_penalty: None,
            min_p: None,
            mirostat: None,
            mirostat_tau: None,
            mirostat_eta: None,
            dry_multiplier: None,
            dry_base: None,
            dry_allowed_length: None,
            dry_penalty_last_n: None,
            system_prompt: None,
            knowledge_context: None,
            request_id: "t060-preflight".to_string(),
            thinking_enabled: None,
            reasoning_effort: None,
            stopping_strings: None,
            template: Some(ApiTemplateDto {
                mode: String::new(),
                api_url: "https://gateway.example/template".to_string(),
                request_method: "POST".to_string(),
                request_headers: HashMap::new(),
                request_body_template: "{\"messages\":{{messages}}}".to_string(),
                sse_enabled: true,
                sse_data_prefix: "data: ".to_string(),
                sse_done_marker: "[DONE]".to_string(),
                sse_content_path: "$.choices[0].delta.content".to_string(),
                response_content_path: String::new(),
            }),
        }
    }

    #[test]
    fn template_with_empty_messages_is_rejected_locally() {
        let req = empty_request_with_template();
        let err = preflight(&req).expect_err("模板 + 空消息必须在本地拦下，不能发给上游换回 400");
        assert!(err.contains("没有可发送的内容"), "错误文案要能读懂: {err}");
    }

    #[test]
    fn template_with_content_passes() {
        let mut req = empty_request_with_template();
        req.messages.push(Message {
            role: "user".to_string(),
            content: "hi".to_string(),
            timestamp: String::new(),
        });
        assert!(preflight(&req).is_ok(), "有内容时模板路径必须放行");
    }
}
