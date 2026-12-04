// src/net.rs :: `url_redaction_tests` tests (split from the original file)

use super::{redact_url, redact_urls_in_text};

#[test]
fn redact_url_drops_query_fragment_and_password() {
    assert_eq!(
        redact_url("https://gateway.example/v1/chat?token=SECRET#frag"),
        "https://gateway.example/v1/chat"
    );
    assert_eq!(
        redact_url("https://user:pass@gw.example/path?key=k"),
        "https://user:***@gw.example/path"
    );
    assert_eq!(
        redact_url("http://localhost:11434/v1"),
        "http://localhost:11434/v1",
        "无敏感信息时保持原样"
    );
}

#[test]
fn redact_urls_in_text_scrubs_urls_embedded_in_errors() {
    // reqwest 的 Display 会带完整请求 URL，query 里的 token 不能落进日志。
    let msg = "error sending request for url (https://gateway.example/v1?token=SECRET): timed out";
    let out = redact_urls_in_text(msg);
    assert!(
        !out.contains("SECRET"),
        "错误正文里的 token 也要脱敏: {out}"
    );
    assert!(
        out.contains("gateway.example/v1"),
        "host/path 要保留以便排障: {out}"
    );
    assert!(out.contains("timed out"), "非 URL 文本要原样保留: {out}");
}
