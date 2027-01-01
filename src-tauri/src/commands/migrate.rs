//! commands/migrate.rs — 0.6.0 全量迁移编排命令（FREEZE §5 C6）。
//!
//! **归属：W4-A**（W3-B 登记了 7 条命令名）。语义：
//! - `v6_preflight() -> Inventory`：只读盘点旧根（不写任何东西）；
//! - `v6_dump_sled() -> {path, counts, …}`：19 棵树（+未知树）导出脱敏 staging（密文→`@@secret:REF`）；
//! - `v6_collect_files() -> manifest`：旧根磁盘文件清单 + sha256 + 文件库拷贝 + adapters 明文 key 入 vault；
//! - `v6_register_ls(entries) -> {count}`：前端 `Object.entries(localStorage)` 全量登记；
//! - `v6_run(force?) -> MigrationOutcome`：编排 `kernel-migrate --phase convert` 子进程；
//! - `v6_verify() -> VerifyReport`：独立复核（D1–D6）→ `report.json`；
//! - `v6_rollback() -> void`：回滚 v6（旧根只读不动）。
//! 事件：`migration://progress`（`{phase, entity, done, total, percent?}`）、
//! `migration://done`（`{status, runId, phase, reportPath, failures, secrets}`）。
//!
//! 所有命令把阻塞工作放进 `spawn_blocking`，不卡 Tauri 主线程/事件循环；核心逻辑在
//! `legacy_migration::pipeline`（可脱离 Tauri 单测）。

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::legacy_migration::state::MigPaths;
use crate::legacy_migration::{pipeline, EVENT_DONE, EVENT_PROGRESS};

fn default_mig_paths() -> MigPaths {
    MigPaths::from_paths(&crate::paths::default_paths())
}

async fn blocking<T, F>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(f).await {
        Ok(r) => r,
        Err(e) => Err(format!("迁移任务执行失败: {e}")),
    }
}

/// `v6_preflight() -> Inventory`：只读盘点旧根（不写任何文件/目录）。
///
/// # Errors
/// 旧根不可读。
#[tauri::command]
pub async fn v6_preflight() -> Result<Value, String> {
    blocking(|| pipeline::preflight(&default_mig_paths())).await
}

/// `v6_dump_sled() -> {path, counts}`：dump 全部树并脱敏入 vault。
///
/// # Errors
/// 旧 sled 缺失/打开失败、vault 或 staging 写失败。
#[tauri::command]
pub async fn v6_dump_sled() -> Result<Value, String> {
    blocking(|| pipeline::dump_sled(&default_mig_paths())).await
}

/// `v6_collect_files() -> manifest`：磁盘文件清单 + sha256 + 文件库拷贝 + adapters 脱敏。
///
/// # Errors
/// 遍历/哈希/拷贝/入 vault/写 staging 失败。
#[tauri::command]
pub async fn v6_collect_files() -> Result<Value, String> {
    blocking(|| pipeline::collect_files(&default_mig_paths())).await
}

/// `v6_register_ls(entries) -> {count}`：登记旧 localStorage 全量条目。
///
/// # Errors
/// 条目形状非法（value 必须是字符串）或写 staging/state 失败。
#[tauri::command]
pub async fn v6_register_ls(entries: Vec<Value>) -> Result<Value, String> {
    blocking(move || pipeline::register_ls(&default_mig_paths(), &entries)).await
}

/// `v6_run(force?) -> MigrationOutcome`：编排 `kernel-migrate --phase convert`；进度转
/// `migration://progress` 事件。CLI 非 0 退出返回 `{status:"failed"}`（state=failed，可续跑）；
/// 前置条件/指纹不满足返回 `Err`。
///
/// # Errors
/// 状态缺失、前置阶段未完成、指纹变化（未 force）、CLI 启动失败、写状态失败。
#[tauri::command]
pub async fn v6_run(app: AppHandle, force: Option<bool>) -> Result<Value, String> {
    let app_for_progress = app.clone();
    let force = force.unwrap_or(false);
    let out = blocking(move || {
        let m = default_mig_paths();
        let emit = |p: Value| {
            let _ = app_for_progress.emit(EVENT_PROGRESS, p);
        };
        pipeline::run(&m, None, force, &emit)
    })
    .await;
    if let Err(e) = &out {
        let _ = app.emit(
            EVENT_DONE,
            json!({"status": "failed", "phase": "failed", "error": e}),
        );
    }
    out
}

/// `v6_verify() -> VerifyReport`：独立复核并写 `report.json`；结束发 `migration://done`。
/// 校验不通过仍返回 `Ok(report)` 且 `report.status == "failed"`。
///
/// # Errors
/// 未到可校验阶段、CLI 启动失败、读写 staging/report 失败。
#[tauri::command]
pub async fn v6_verify(app: AppHandle) -> Result<Value, String> {
    let app_for_progress = app.clone();
    let out = blocking(move || {
        let m = default_mig_paths();
        let emit = |p: Value| {
            let _ = app_for_progress.emit(EVENT_PROGRESS, p);
        };
        pipeline::verify_report(&m, None, &emit)
    })
    .await;
    match &out {
        Ok(report) => {
            let phase = if report["status"] == "complete" {
                "complete"
            } else {
                "failed"
            };
            let _ = app.emit(
                EVENT_DONE,
                json!({
                    "status": report["status"],
                    "runId": report["runId"],
                    "phase": phase,
                    "reportPath": default_mig_paths().report.to_string_lossy(),
                    "failures": report["failures"].as_array().map_or(0, Vec::len),
                    "secrets": report["secrets"].clone(),
                }),
            );
        }
        Err(e) => {
            let _ = app.emit(
                EVENT_DONE,
                json!({"status": "failed", "phase": "failed", "error": e}),
            );
        }
    }
    out
}

/// `v6_rollback() -> void`：把 `v6\` 改名 `v6.rolledback-<ts>`（旧根不动；complete 时拒绝）。
/// 若内核在运行，先经网关停内核（≤8s）再改名；仍无法停止则拒绝（不冒险动被占用的 v6）。
///
/// # Errors
/// v6 不存在、迁移已完成（complete）、内核无法停止、改名失败。
#[tauri::command]
pub async fn v6_rollback() -> Result<(), String> {
    if let Some(gw) = crate::gateway::global() {
        if gw.status().state == crate::gateway::KernelState::Ready {
            gw.stop_for_restore().await;
        }
    }
    blocking(|| pipeline::rollback_v6(&default_mig_paths()).map(|_| ())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_event_names_and_command_set_are_frozen() {
        assert_eq!(EVENT_PROGRESS, "migration://progress");
        assert_eq!(EVENT_DONE, "migration://done");
        let p = default_mig_paths();
        assert!(p.migration.ends_with("v6\\migration") || p.migration.ends_with("v6/migration"));
        assert!(p.state.ends_with("state.json"));
        assert!(p.vault.ends_with("vault.json"));
    }

    #[test]
    fn register_ls_validation_errors_surface_before_any_io() {
        // 入参非法：在任何 IO 之前就报错（不触碰默认 %APPDATA% 路径）
        let err = crate::legacy_migration::ls::parse_entries(&[json!({"key": "k", "value": 1})])
            .unwrap_err();
        assert!(err.contains("value 必须是字符串"), "{err}");
        let err = crate::legacy_migration::ls::parse_entries(&[json!({"key": "", "value": "v"})])
            .unwrap_err();
        assert!(err.contains("key 为空"), "{err}");
    }
}
