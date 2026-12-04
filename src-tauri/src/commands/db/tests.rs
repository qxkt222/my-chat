// src/commands/db.rs :: `tests` tests (split from the original file)

use super::*;

fn msg(id: &str, conv_id: &str) -> MsgDto {
    MsgDto {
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

/// T-065：命令入口在碰 DB 之前就拒绝 `conv_id` 不一致的批次。
#[test]
fn batch_add_rejects_foreign_conv_id_before_db() {
    let err = batch_add_messages(
        "conv1".to_string(),
        vec![msg("m1", "conv1"), msg("m2", "other")],
        "t".to_string(),
        "2026-01-01T00:00:00Z".to_string(),
    )
    .expect_err("消息 conv_id 与参数不一致必须拒绝");
    assert!(err.contains("conv_id"), "{err}");
    assert!(err.contains("other"), "错误应指出是哪条消息: {err}");
}

/// T-066：第二个 id 失败时不中断整批，返回已删/未删清单。
#[test]
fn batch_delete_reports_per_id_results() {
    let ids = vec!["a".to_string(), "b".to_string(), "c".to_string()];
    let result = batch_delete_with(&ids, |id| {
        if id == "b" {
            Err("注入的删除失败".to_string())
        } else {
            Ok(())
        }
    });

    assert_eq!(
        result.deleted,
        vec!["a".to_string(), "c".to_string()],
        "失败项之后仍要继续删"
    );
    assert_eq!(result.failed.len(), 1);
    assert_eq!(result.failed[0].id, "b");
    assert!(result.failed[0].error.contains("注入"));
}

/// 全部成功：deleted 完整、failed 为空。
#[test]
fn batch_delete_all_success() {
    let ids = vec!["x".to_string(), "y".to_string()];
    let result = batch_delete_with(&ids, |_| Ok(()));
    assert_eq!(result.deleted, ids);
    assert!(result.failed.is_empty());
}
