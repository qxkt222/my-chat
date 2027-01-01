//! rollback — `v6_rollback`：把 `v6\` 整体改名 `v6.rolledback-<unixms>\`（旧根绝不改动；02 §7.6）。
//!
//! 规则：
//! - `phase == complete` → 拒绝（旧根从未被修改，回退旧版即可；不自动改名）；
//! - 内核运行中（网关状态 `ready`）→ 拒绝（先停内核）；
//! - 否则：先在原 `v6\migration\state.json` 写 `phase = rolled_back`，再把 `v6\` 改名。

use std::path::PathBuf;

use serde_json::{json, Value};

use super::state::{load_state, save_state, MigPaths, PHASE_COMPLETE, PHASE_ROLLED_BACK};
use super::util;

fn kernel_running() -> bool {
    crate::gateway::global()
        .is_some_and(|gw| gw.status().state == crate::gateway::KernelState::Ready)
}

/// 执行回滚。返回 `{rolledBackTo, phase}`。
///
/// # Errors
/// v6 不存在、迁移已完成（complete）、内核运行中、改名失败。
pub fn rollback(m: &MigPaths) -> Result<Value, String> {
    if !m.v6_root.is_dir() {
        return Err(format!(
            "v6 数据根不存在，无可回滚: {}",
            m.v6_root.display()
        ));
    }
    let state = load_state(m)?;
    if let Some(s) = &state {
        if s.phase == PHASE_COMPLETE {
            return Err(
                "迁移已完成（complete），不自动回滚；旧根从未被修改，回退旧版即可".to_string(),
            );
        }
    }
    if kernel_running() {
        return Err("内核运行中，无法回滚；请先停止内核/退出应用后重试".to_string());
    }
    // 标记 rolled_back（写进即将被改名的 v6 内）
    if let Some(mut s) = state {
        s.set_phase(PHASE_ROLLED_BACK);
        s.error = None;
        save_state(m, &s)?;
    }
    let parent = m
        .v6_root
        .parent()
        .ok_or_else(|| format!("v6 根无父目录: {}", m.v6_root.display()))?;
    let stamp = util::now_unix_ms();
    let mut target: PathBuf = parent.join(format!("v6.rolledback-{stamp}"));
    let mut n = 1u32;
    while target.exists() {
        target = parent.join(format!("v6.rolledback-{stamp}-{n}"));
        n += 1;
    }
    std::fs::rename(&m.v6_root, &target)
        .map_err(|e| format!("改名 v6 → {} 失败: {e}", target.display()))?;
    crate::logging::log_error(&format!(
        "MIGRATION: rollback v6 → {}（旧根未改动）",
        target.display()
    ));
    Ok(json!({
        "rolledBackTo": target.to_string_lossy(),
        "phase": PHASE_ROLLED_BACK,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::legacy_migration::state::{load_or_create_state, PHASE_COLLECTED, PHASE_FAILED};

    #[test]
    fn rollback_renames_v6_and_marks_state_without_touching_old_root() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-rollback-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let old = base.join("com.my-chat");
        let m = MigPaths::from_roots(&old, &old.join("v6"));
        std::fs::create_dir_all(old.join("characters")).unwrap();
        std::fs::write(old.join("characters/a.json"), b"{\"id\":\"a\"}").unwrap();
        std::fs::create_dir_all(old.join("sled_db")).unwrap();
        std::fs::write(old.join("sled_db/keep.bin"), b"old-bytes").unwrap();
        m.ensure_staging_dirs().unwrap();
        std::fs::write(m.sled_staging.join("messages.jsonl"), "{}\n").unwrap();
        let mut st = load_or_create_state(&m, PHASE_FAILED).unwrap();
        st.set_phase(PHASE_COLLECTED);
        save_state(&m, &st).unwrap();

        let out = rollback(&m).unwrap();
        assert_eq!(out["phase"], "rolled_back");
        let target = PathBuf::from(out["rolledBackTo"].as_str().unwrap());
        assert!(target.is_dir(), "改名目标应存在");
        assert!(target
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("v6.rolledback-"));
        assert!(!m.v6_root.exists(), "原 v6 不应再存在");
        // state 在改名后的目录里标记 rolled_back
        let renamed_state: Value = serde_json::from_str(
            &std::fs::read_to_string(target.join("migration/state.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(renamed_state["phase"], "rolled_back");
        // 旧根文件原样
        assert_eq!(
            std::fs::read(old.join("characters/a.json")).unwrap(),
            b"{\"id\":\"a\"}"
        );
        assert_eq!(
            std::fs::read(old.join("sled_db/keep.bin")).unwrap(),
            b"old-bytes"
        );
        // 再次回滚（v6 已不存在）→ Err
        assert!(rollback(&m).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn rollback_refuses_when_complete_or_missing() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-rollback-refuse-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let old = base.join("com.my-chat");
        let m = MigPaths::from_roots(&old, &old.join("v6"));
        assert!(rollback(&m).is_err(), "v6 不存在 → Err");
        m.ensure_staging_dirs().unwrap();
        let mut st = load_or_create_state(&m, PHASE_COMPLETE).unwrap();
        st.set_phase(PHASE_COMPLETE);
        save_state(&m, &st).unwrap();
        let err = rollback(&m).unwrap_err();
        assert!(err.contains("complete"), "{err}");
        assert!(m.v6_root.is_dir(), "complete 状态下不得改名");
        let _ = std::fs::remove_dir_all(&base);
    }
}
