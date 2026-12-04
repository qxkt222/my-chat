// src/commands/translate.rs :: `tests` tests (split from the original file)

use super::{
    chunk_text, is_retryable_status, local_request_body, retry_backoff, LocalLlm, RetryFailure,
    TranslateOptions, CHUNK_MAX,
};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

fn retryable(message: &str) -> RetryFailure {
    RetryFailure {
        message: message.to_string(),
        retryable: true,
    }
}

fn fatal(message: &str) -> RetryFailure {
    RetryFailure {
        message: message.to_string(),
        retryable: false,
    }
}

/// T-074 验收：429 重试后成功。
#[tokio::test]
async fn retry_backoff_recovers_from_429() {
    let attempts = AtomicUsize::new(0);
    let value = retry_backoff(3, Duration::from_millis(1), || {
        let n = attempts.fetch_add(1, Ordering::SeqCst);
        async move {
            if n == 0 {
                Err(retryable("Google 翻译错误 HTTP 429"))
            } else {
                Ok("译文".to_string())
            }
        }
    })
    .await
    .expect("429 后重试应成功");
    assert_eq!(value, "译文");
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn retry_backoff_does_not_retry_4xx_html_error() {
    let attempts = AtomicUsize::new(0);
    let err = retry_backoff::<String, _, _>(3, Duration::ZERO, || {
        attempts.fetch_add(1, Ordering::SeqCst);
        async { Err(fatal("LibreTranslate 错误 HTTP 400: <html>bad</html>")) }
    })
    .await
    .expect_err("4xx 必须直接返回");
    assert!(err.contains("400"), "{err}");
    assert!(err.contains("html"), "错误体应保留: {err}");
    assert_eq!(attempts.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn retry_backoff_gives_up_after_max_attempts() {
    let attempts = AtomicUsize::new(0);
    let err = retry_backoff::<String, _, _>(3, Duration::ZERO, || {
        attempts.fetch_add(1, Ordering::SeqCst);
        async { Err(retryable("HTTP 503")) }
    })
    .await
    .expect_err("重试耗尽必须报错");
    assert!(err.contains("503"), "{err}");
    assert_eq!(attempts.load(Ordering::SeqCst), 3);
}

#[test]
fn retryable_status_covers_429_and_5xx_only() {
    assert!(is_retryable_status(429));
    assert!(is_retryable_status(500));
    assert!(is_retryable_status(502));
    assert!(!is_retryable_status(400));
    assert!(!is_retryable_status(403));
    assert!(!is_retryable_status(404));
}

fn llm() -> LocalLlm {
    LocalLlm {
        base_url: "http://localhost:11434/v1".to_string(),
        api_key: String::new(),
        model: "qwen2.5:7b".to_string(),
        temperature: 0.2,
        system_prompt: String::new(),
        timeout_secs: 0,
    }
}

#[test]
fn chunk_text_normalizes_crlf_and_keeps_paragraphs() {
    let chunks = chunk_text("第一段\r\n\r\n第二段\r\n\r\n第三段", CHUNK_MAX);
    assert_eq!(chunks, vec!["第一段\n\n第二段\n\n第三段".to_string()]);
    assert!(
        chunks.iter().all(|c| !c.contains('\r')),
        "CRLF 必须归一化，否则按 \\n\\n 切段会失效"
    );
}

#[test]
fn chunk_text_hard_splits_oversized_single_paragraph() {
    let text = "a".repeat(5000);
    let chunks = chunk_text(&text, CHUNK_MAX);
    assert_eq!(chunks.len(), 2, "5000 字节单段在 4500 上限下必须切成 2 块");
    assert!(chunks.iter().all(|c| c.len() <= CHUNK_MAX));
    assert_eq!(chunks.concat(), text);
}

#[test]
fn chunk_text_hard_split_respects_utf8_boundaries() {
    // 每个汉字 3 字节；4500 不是 3 的倍数，硬切必须落在 char 边界
    let text = "中".repeat(2000); // 6000 字节
    let chunks = chunk_text(&text, CHUNK_MAX);
    assert!(chunks.len() >= 2);
    assert!(chunks.iter().all(|c| c.len() <= CHUNK_MAX));
    assert_eq!(chunks.concat(), text, "拼接后必须与原文逐字一致");
}

#[test]
fn chunk_text_empty_and_blank_input_yields_no_chunks() {
    assert!(chunk_text("", CHUNK_MAX).is_empty());
    assert!(chunk_text("  \r\n\r\n \n\n", CHUNK_MAX).is_empty());
}

#[test]
fn local_request_body_uses_model_temperature_and_target_language() {
    let body = local_request_body(&llm(), "zh-CN", "hello");
    assert_eq!(body["model"], "qwen2.5:7b");
    assert_eq!(body["stream"], false);
    assert_eq!(body["messages"][1]["role"], "user");
    assert_eq!(body["messages"][1]["content"], "hello");
    let system = body["messages"][0]["content"]
        .as_str()
        .expect("system prompt 应为字符串");
    assert!(system.contains("zh-CN"), "默认提示词必须包含目标语言");
}

#[test]
fn local_request_body_keeps_custom_system_prompt() {
    let mut custom = llm();
    custom.system_prompt = "只输出译文".to_string();
    let body = local_request_body(&custom, "ja", "你好");
    assert_eq!(body["messages"][0]["content"], "只输出译文");
}

#[test]
fn translate_options_deserializes_camel_case_with_local_block() {
    let json = serde_json::json!({
        "engine": "local",
        "targetLang": "zh-CN",
        "deeplKey": "",
        "libreUrl": "",
        "proxyUrl": "",
        "local": {
            "baseUrl": "http://127.0.0.1:1234/v1",
            "apiKey": "lm-studio",
            "model": "qwen2.5",
            "temperature": 0.1,
            "systemPrompt": "",
            "timeoutSecs": 90
        }
    });
    let opts: TranslateOptions =
        serde_json::from_value(json).expect("camelCase 契约必须可反序列化");
    assert_eq!(opts.engine, "local");
    assert_eq!(opts.target_lang, "zh-CN");
    let local = opts.local.expect("local 块必须保留");
    assert_eq!(local.base_url, "http://127.0.0.1:1234/v1");
    assert_eq!(local.api_key, "lm-studio");
    assert_eq!(local.timeout_secs, 90);
}
