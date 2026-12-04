// src/net.rs :: `url_normalization_tests` tests (split from the original file)

use super::{normalize_base_url, openai_api_url, openai_images_url, truncate_for_error};

#[test]
fn normalize_base_url_strips_chat_completions_version_and_slash() {
    assert_eq!(
        normalize_base_url("https://api.openai.com/v1/chat/completions"),
        "https://api.openai.com"
    );
    assert_eq!(
        normalize_base_url("https://api.openai.com/v1/"),
        "https://api.openai.com"
    );
    assert_eq!(
        normalize_base_url("  http://localhost:11434/v1  "),
        "http://localhost:11434"
    );
    assert_eq!(
        normalize_base_url("http://127.0.0.1:1234/v1/chat/completions/"),
        "http://127.0.0.1:1234"
    );
}

#[test]
fn normalize_base_url_keeps_non_numeric_version_paths() {
    // T-149：v1beta/openai 不能被误当作 `/vN` 尾段剥掉
    assert_eq!(
        normalize_base_url("https://generativelanguage.googleapis.com/v1beta/openai"),
        "https://generativelanguage.googleapis.com/v1beta/openai"
    );
    assert_eq!(
        normalize_base_url("https://host.example.com/some/path/"),
        "https://host.example.com/some/path"
    );
}

#[test]
fn openai_api_url_adds_v1_only_when_missing() {
    assert_eq!(
        openai_api_url("http://localhost:11434/v1", "chat/completions"),
        "http://localhost:11434/v1/chat/completions"
    );
    assert_eq!(
        openai_api_url("http://localhost:11434", "chat/completions"),
        "http://localhost:11434/v1/chat/completions"
    );
    assert_eq!(
        openai_api_url(
            "https://generativelanguage.googleapis.com/v1beta/openai/",
            "chat/completions"
        ),
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
    );
}

#[test]
fn openai_images_url_does_not_double_append() {
    assert_eq!(
        openai_images_url("https://api.openai.com/v1"),
        "https://api.openai.com/v1/images/generations"
    );
    // 旧前端传完整端点：必须原样保留
    assert_eq!(
        openai_images_url("https://api.openai.com/v1/images/generations"),
        "https://api.openai.com/v1/images/generations"
    );
    assert_eq!(
        openai_images_url("https://generativelanguage.googleapis.com/v1beta/openai"),
        "https://generativelanguage.googleapis.com/v1beta/openai/images/generations"
    );
}

#[test]
fn truncate_for_error_is_char_boundary_safe_and_limited() {
    let long = "中".repeat(400);
    let cut = truncate_for_error(&long);
    assert_eq!(cut.chars().count(), 301, "300 字 + 省略号");
    assert!(cut.ends_with('…'));
    assert_eq!(truncate_for_error(" short "), "short");
}
