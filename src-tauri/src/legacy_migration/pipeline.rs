//! pipeline — 迁移命令门面（`commands/migrate.rs` 与测试 harness 共用）：
//! 把 `inventory / sled_dump / files / ls / cli / verify / rollback` 串成 `v6_*` 七个动作。

use serde_json::{json, Value};

use super::cli::{self, MigrateCli};
use super::state::{
    compute_fingerprint, load_state, save_state, MigPaths, PHASE_COLLECTED, PHASE_COMPLETE,
    PHASE_CONVERTED, PHASE_FAILED, PHASE_VERIFIED,
};
use super::{files, inventory, ls, rollback, sled_dump, verify};

/// 解析迁移 CLI：显式注入优先；否则生产解析（网关 `resource_dir` → 仓库 dev 回退）。
///
/// # Errors
/// 找不到 kernel-migrate CLI。
pub fn resolve_cli(explicit: Option<&MigrateCli>) -> Result<MigrateCli, String> {
    if let Some(c) = explicit {
        return Ok(c.clone());
    }
    let res_dir = crate::gateway::global().map(|gw| gw.resource_dir.clone());
    MigrateCli::production(res_dir.as_deref())
}

/// `v6_preflight`：只读盘点旧根（不写任何东西）。
///
/// # Errors
/// 旧根不可读。
pub fn preflight(m: &MigPaths) -> Result<Value, String> {
    inventory::preflight(m)
}

/// `v6_dump_sled`：落盘 `staging/inventory.json` + dump 全部树并脱敏。
///
/// # Errors
/// 旧 sled 缺失/打开失败、vault/staging 写失败。
pub fn dump_sled(m: &MigPaths) -> Result<Value, String> {
    let inv = inventory::preflight(m)?;
    m.ensure_staging_dirs()?;
    inventory::write_inventory(m, &inv)?;
    let mut out = sled_dump::dump(m)?;
    out["inventoryOk"] = inv.get("ok").cloned().unwrap_or(Value::Bool(false));
    Ok(out)
}

/// `v6_collect_files`：文件清单 + sha256 + 文件库拷贝 + adapters 明文 key 入 vault。
///
/// # Errors
/// 遍历/哈希/拷贝/入 vault/写 staging 失败。
pub fn collect_files(m: &MigPaths) -> Result<Value, String> {
    files::collect(m)
}

/// `v6_register_ls`：登记旧 localStorage 全量条目。
///
/// # Errors
/// 入参非法或写 staging/state 失败。
pub fn register_ls(m: &MigPaths, entries: &[Value]) -> Result<Value, String> {
    ls::register(m, entries)
}

/// `v6_run`：编排 `kernel-migrate --phase convert`。
///
/// 返回 `{status: "converted"|"failed"|"complete"|"verified", alreadyComplete?, runId, phase, exitCode?, error?}`；
/// 前置条件/指纹不满足或 CLI 无法启动 → `Err`（不改变 state）。
/// CLI 非 0 退出 → `Ok({status:"failed"})` 且 state.phase=`failed`（可续跑）。
///
/// # Errors
/// 状态缺失/前置阶段未完成/指纹变化（未 force）/CLI 启动失败/写状态失败。
pub fn run(
    m: &MigPaths,
    cli: Option<&MigrateCli>,
    force: bool,
    on_progress: &dyn Fn(Value),
) -> Result<Value, String> {
    let Some(mut state) = load_state(m)? else {
        return Err(
            "迁移尚未开始：缺少 migration/state.json（请先 v6_preflight → v6_dump_sled → v6_collect_files → v6_register_ls）"
                .to_string(),
        );
    };
    let computed = compute_fingerprint(m)?;
    let fingerprint_changed = match (state.input_fingerprint.as_deref(), computed.as_deref()) {
        (Some(stored), Some(cur)) => stored != cur,
        _ => false,
    };
    if fingerprint_changed && !force {
        return Err(format!(
            "fingerprint: 旧数据已变化（inputFingerprint 不一致），拒绝自动重跑（stored={} current={}）；请回滚后重试，或显式 force",
            state.input_fingerprint.as_deref().unwrap_or(""),
            computed.as_deref().unwrap_or("")
        ));
    }
    let already_done = matches!(state.phase.as_str(), PHASE_COMPLETE | PHASE_VERIFIED);
    if already_done && !(force && fingerprint_changed) {
        // 已有 complete/verified：直接跳过转换，返回各实体 skipped = srcCount
        let report = std::fs::read_to_string(&m.report)
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok());
        let mut entities: Vec<Value> = report
            .as_ref()
            .and_then(|r| r.get("entities").and_then(Value::as_array).cloned())
            .unwrap_or_default()
            .into_iter()
            .map(|mut e| {
                let src = e.get("srcCount").and_then(Value::as_u64).unwrap_or(0);
                e["srcCount"] = json!(src);
                e["skipped"] = json!(src);
                e
            })
            .collect();
        if entities.is_empty() {
            if let Ok(Some(vn)) = read_verify_node(m) {
                if let Some(arr) = vn.get("entities").and_then(Value::as_array) {
                    entities = arr
                        .iter()
                        .map(|e| {
                            let src = e.get("srcCount").and_then(Value::as_u64).unwrap_or(0);
                            json!({"entity": e.get("entity").cloned().unwrap_or(json!("")), "srcCount": src, "skipped": src})
                        })
                        .collect();
                }
            }
        }
        let src_total: u64 = entities
            .iter()
            .map(|e| e.get("srcCount").and_then(Value::as_u64).unwrap_or(0))
            .sum();
        let status = if state.phase == PHASE_COMPLETE {
            "complete"
        } else {
            "verified"
        };
        return Ok(json!({
            "status": status,
            "alreadyComplete": true,
            "skipped": true,
            "skippedTotal": src_total,
            "srcTotal": src_total,
            "runId": state.run_id,
            "phase": state.phase,
            "entities": entities,
            "reportPath": m.report.to_string_lossy(),
        }));
    }
    match state.phase.as_str() {
        PHASE_COLLECTED | PHASE_CONVERTED | PHASE_FAILED => {}
        PHASE_COMPLETE | PHASE_VERIFIED => {} // 仅 force 重跑走到这里
        other => {
            return Err(format!(
                "迁移前置阶段未完成（phase={other}）：请先完成 v6_dump_sled → v6_collect_files → v6_register_ls"
            ));
        }
    }
    if !m.sled_staging.is_dir() {
        return Err("缺少 staging/sled（请先 v6_dump_sled）".to_string());
    }
    if !m.manifest.is_file() {
        return Err("缺少 staging/files-manifest.json（请先 v6_collect_files）".to_string());
    }
    if force {
        // 强制重跑：旧根可能已变化——先刷新 sled staging 与文件清单/`v6\files` 拷贝（幂等；vault 不重加密、
        // 已拷贝未变文件跳过），再让 CLI 以 `--force` 处理其自身（staging 级）指纹；否则 manifest 与拷贝会
        // 停留在旧内容，Node verify 会报 D3 mismatch。`staging/localstorage.json` 保持调用方给定内容不动。
        let _ = dump_sled(m)?;
        let _ = collect_files(m)?;
        if let Some(cur) = computed {
            state.input_fingerprint = Some(cur);
        }
    }
    let cli_owned;
    let cli = match cli {
        Some(c) => c,
        None => {
            cli_owned = resolve_cli(None)?;
            &cli_owned
        }
    };
    let outcome = cli::run_cli(cli, m, "convert", &state.run_id, force, &mut |line| {
        if let Some(p) = cli::parse_progress_line(line) {
            on_progress(p);
        } else {
            let truncated: String = line.chars().take(500).collect();
            crate::logging::append_rotating(&m.kernel_log, &format!("[migrate] {truncated}"));
        }
    })?;
    if outcome.success {
        state.set_phase(PHASE_CONVERTED);
        state.error = None;
        save_state(m, &state)?;
        Ok(json!({
            "status": "converted",
            "phase": "converted",
            "runId": state.run_id,
            "exitCode": 0,
        }))
    } else {
        let reason = format!(
            "kernel-migrate --phase convert 失败（exit={:?}）: {}",
            outcome.exit_code,
            outcome.stderr_tail.lines().last().unwrap_or("")
        );
        state.set_phase(PHASE_FAILED);
        state.error = Some(reason.clone());
        save_state(m, &state)?;
        Ok(json!({
            "status": "failed",
            "phase": "failed",
            "runId": state.run_id,
            "exitCode": outcome.exit_code,
            "error": reason,
            "stderrTail": outcome.stderr_tail,
        }))
    }
}

fn read_verify_node(m: &MigPaths) -> Result<Option<Value>, String> {
    if !m.verify_node.is_file() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&m.verify_node)
        .map_err(|e| format!("读 verify-node.json 失败: {e}"))?;
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| format!("verify-node.json 不是合法 JSON: {e}"))
}

/// `v6_verify`：Rust 独立复核 + 合并 Node verify → `report.json`，推进状态 `complete|failed`。
///
/// # Errors
/// 未到可校验阶段、CLI 启动失败、读写 staging/report 失败。
pub fn verify_report(
    m: &MigPaths,
    cli: Option<&MigrateCli>,
    on_progress: &dyn Fn(Value),
) -> Result<Value, String> {
    verify::verify(m, cli, on_progress)
}

/// `v6_rollback`：`v6\` 改名 `v6.rolledback-<ts>`（旧根不动）。
///
/// # Errors
/// v6 不存在、已完成（complete）、内核运行中、改名失败。
pub fn rollback_v6(m: &MigPaths) -> Result<Value, String> {
    rollback::rollback(m)
}
