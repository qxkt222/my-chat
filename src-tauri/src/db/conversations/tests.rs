// src/db/conversations.rs :: `tests` tests (split from the original file)

use super::*;

fn msg(conv_id: &str, id: &str) -> Message {
    Message {
        id: id.to_string(),
        conv_id: conv_id.to_string(),
        role: "user".to_string(),
        content: "hi".to_string(),
        timestamp: "2026-01-01T00:00:00Z".to_string(),
        token_count: 1,
        model: String::new(),
        reasoning: String::new(),
        seq: 0,
        error: String::new(),
        error_kind: String::new(),
        bookmarked: false,
    }
}

// 校验必须发生在 `tree()` 之前,所以这些用例不碰全局 DB。
#[test]
fn rejects_colon_in_conv_id() {
    let err = add_msg(&msg("a:b", "m1")).expect_err("conv_id 含 ':' 必须拒绝");
    assert!(err.contains("非法"), "{err}");
}

#[test]
fn rejects_colon_in_msg_id() {
    let err = add_msg(&msg("conv1", "m:1")).expect_err("msg_id 含 ':' 必须拒绝");
    assert!(err.contains("非法"), "{err}");
}

#[test]
fn rejects_colon_in_batch_before_db() {
    let msgs = vec![msg("conv1", "m1"), msg("conv1", "m:2")];
    let err = add_msgs_batch("conv1", &msgs, "t", "2026-01-01T00:00:00Z")
        .expect_err("批量写入中任一 id 非法必须整批拒绝");
    assert!(err.contains("非法"), "{err}");
}

// T-065：批量入口的 conv_id 与消息自带 conv_id 不一致时必须整批拒绝，
// 不能把消息写进参数指向的会话、标题却更新另一个。
// 校验在 `tree()` 之前完成，所以该用例不碰全局 DB。
#[test]
fn batch_rejects_msg_with_foreign_conv_id() {
    let msgs = vec![msg("conv1", "m1"), msg("other", "m2")];
    let err = add_msgs_batch("conv1", &msgs, "t", "2026-01-01T00:00:00Z")
        .expect_err("消息 conv_id 与参数不一致必须拒绝");
    assert!(err.contains("conv_id"), "错误应指出 conv_id 不一致: {err}");
    assert!(err.contains("other"), "错误应指出是哪条消息: {err}");
}

#[test]
fn rejects_colon_in_create_conv() {
    let conv = Conversation {
        id: "a:b".to_string(),
        title: "t".to_string(),
        model_name: "m".to_string(),
        system_prompt: String::new(),
        created_at: "2026-01-01T00:00:00Z".to_string(),
        updated_at: "2026-01-01T00:00:00Z".to_string(),
        character_id: String::new(),
        persona_id: String::new(),
        summary: String::new(),
        summary_msg_count: 0,
        work_mode: default_work_mode(),
    };
    assert!(create_conv(&conv).is_err(), "会话 id 含 ':' 必须拒绝");
}

// 旧 sled 记录 / 旧 JSON 导入件没有 work_mode 字段：必须解析成功并归到 work。
#[test]
fn old_json_without_work_mode_defaults_to_work() {
    let raw = r#"{
            "id": "c1",
            "title": "旧会话",
            "model_name": "m",
            "system_prompt": "",
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z"
        }"#;
    let c: Conversation = serde_json::from_str(raw).expect("旧数据缺 work_mode 不应解析失败");
    assert_eq!(c.work_mode, "work");
    assert_eq!(c.character_id, "");
    assert_eq!(c.summary_msg_count, 0);
}

// create_conv 原样保存：chat 经过 serde_json 序列化/反序列化后不变。
#[test]
fn work_mode_survives_create_serialization() {
    let mut c: Conversation = serde_json::from_str(
        r#"{"id":"c1","title":"t","model_name":"m","system_prompt":"",
                "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}"#,
    )
    .unwrap();
    c.work_mode = "chat".to_string();
    let bytes = serde_json::to_vec(&c).expect("序列化失败");
    let back: Conversation = serde_json::from_slice(&bytes).expect("反序列化失败");
    assert_eq!(back.work_mode, "chat");
}

#[test]
fn accepts_uuid_and_plain_ids() {
    for id in [
        uuid::Uuid::new_v4().to_string(),
        "2f1c_9a-7B".to_string(),
        "abc123".to_string(),
    ] {
        assert!(validate_id("消息 id", &id).is_ok(), "合法 id 被拒: {id}");
    }
}

#[test]
fn rejects_empty_and_non_ascii_ids() {
    assert!(validate_id("消息 id", "").is_err());
    assert!(validate_id("消息 id", "消息1").is_err());
    assert!(validate_id("消息 id", "a b").is_err());
    assert!(validate_id("消息 id", "a/b").is_err());
}
