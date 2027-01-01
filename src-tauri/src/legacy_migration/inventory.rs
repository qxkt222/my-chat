//! inventory — `v6_preflight` 只读盘点：旧根存在性、sled 各树键数、磁盘余量、v6 现状。
//!
//! 只读：本函数不创建目录、不写任何文件（`staging/inventory.json` 由 `v6_dump_sled` 落盘）。

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::files;
use super::sled_dump;
use super::state::{load_state, MigPaths};
use super::KNOWN_TREES;

/// v6 迁移所需的空间余量系数与固定留白：`required = source_bytes × 1.2 + 32 MiB`。
pub const SPACE_FACTOR_NUM: u64 = 12;
pub const SPACE_FACTOR_DEN: u64 = 10;
pub const SPACE_MARGIN_BYTES: u64 = 32 * 1024 * 1024;

#[cfg(windows)]
fn disk_free_bytes(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt as _;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }
    let wide: Vec<u16> = dir
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free_to_caller: u64 = 0;
    let mut total: u64 = 0;
    let mut total_free: u64 = 0;
    // SAFETY: wide 以 NUL 结尾且在本调用期内有效；三个输出指针指向栈上可写的 u64。
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &raw mut free_to_caller,
            &raw mut total,
            &raw mut total_free,
        )
    };
    (ok != 0).then_some(free_to_caller)
}

#[cfg(not(windows))]
fn disk_free_bytes(_dir: &Path) -> Option<u64> {
    None
}

/// 测试 harness 的磁盘余量注入：`MYCHAT_HARNESS_FREE_BYTES`（仅 `cfg(test)` 构建读取）。
fn harness_free_override() -> Option<u64> {
    #[cfg(test)]
    {
        if let Ok(v) = std::env::var("MYCHAT_HARNESS_FREE_BYTES") {
            if let Ok(n) = v.trim().parse::<u64>() {
                return Some(n);
            }
        }
    }
    None
}

/// 读旧根 `schema_version.txt`（无/坏 → `None`）。
fn schema_version_file(old_root: &Path) -> Option<i64> {
    std::fs::read_to_string(old_root.join("schema_version.txt"))
        .ok()
        .and_then(|s| s.trim().parse::<i64>().ok())
}

/// 读旧根 `app_mode.txt`（`normal` / `plugin`；无/坏 → `None`）。
fn app_mode_file(old_root: &Path) -> Option<String> {
    std::fs::read_to_string(old_root.join("app_mode.txt"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// 只读盘点（不写任何文件）。
///
/// # Errors
/// 读目录失败（旧根不可读）。
pub fn preflight(m: &MigPaths) -> Result<Value, String> {
    compute(m, harness_free_override())
}

/// 盘点主体（`free_override` 仅供单测/harness 注入磁盘余量）。
fn compute(m: &MigPaths, free_override: Option<u64>) -> Result<Value, String> {
    let mut warnings: Vec<Value> = Vec::new();
    let old_exists = m.old_root.is_dir();

    // ── sled ──────────────────────────────────────────────
    let sled_exists = m.old_sled.is_dir();
    let mut trees: Map<String, Value> = Map::new();
    let mut total_keys = 0u64;
    let mut unknown_trees: Vec<String> = Vec::new();
    let mut sled_open_error: Option<String> = None;
    let mut sled_schema: Option<i64> = None;
    if sled_exists {
        match sled_dump::SledSnapshot::open(&m.old_sled) {
            Ok(snapshot) => {
                let db = snapshot.db();
                for name in sled_dump::tree_names(db) {
                    let count = match db.open_tree(&name) {
                        Ok(tree) => {
                            let mut n = 0u64;
                            let mut err: Option<String> = None;
                            for item in &tree {
                                if let Err(e) = item {
                                    err = Some(format!("读树 {name} 失败: {e}"));
                                    break;
                                }
                                n += 1;
                            }
                            if let Some(e) = err {
                                return Err(e);
                            }
                            n
                        }
                        Err(e) => return Err(format!("打开树 {name} 失败: {e}")),
                    };
                    if !KNOWN_TREES.contains(&name.as_str()) {
                        unknown_trees.push(name.clone());
                    }
                    trees.insert(name, json!(count));
                    total_keys += count;
                }
                sled_schema = sled_dump::sled_schema_version(db);
                drop(snapshot);
            }
            Err(e) => {
                sled_open_error = Some(e);
            }
        }
    }

    let schema_file = schema_version_file(&m.old_root);
    let schema_version = schema_file.or(sled_schema);
    let app_mode = app_mode_file(&m.old_root);

    // ── 文件盘点（只计数，不哈希）─────────────────────────
    let walk = files::walk_old_root(&m.old_root)?;
    let mut dir_counts: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    for wf in &walk.files {
        let c = dir_counts
            .entry(wf.entity.name().to_string())
            .or_insert((0, 0));
        c.0 += 1;
        c.1 += wf.size;
    }
    let total_files: u64 = dir_counts.values().map(|(f, _)| *f).sum();
    let total_bytes: u64 = dir_counts.values().map(|(_, b)| *b).sum();
    let source_bytes = total_bytes + walk.sled_bytes;
    let required_bytes =
        source_bytes.saturating_mul(SPACE_FACTOR_NUM) / SPACE_FACTOR_DEN + SPACE_MARGIN_BYTES;

    // 磁盘余量：在旧根（或其最近存在祖先）所在盘测量
    let probe_dir = if m.old_root.is_dir() {
        m.old_root.clone()
    } else {
        m.old_root
            .parent()
            .map_or_else(|| m.old_root.clone(), Path::to_path_buf)
    };
    let free_bytes = free_override.or_else(|| disk_free_bytes(&probe_dir));
    let space_ok = free_bytes.map(|f| f >= required_bytes);
    if space_ok.is_none() {
        warnings.push(json!({"code": "space-unknown", "detail": "无法读取磁盘剩余空间"}));
    }
    if space_ok == Some(false) {
        warnings.push(json!({
            "code": "space-insufficient",
            "detail": format!(
                "磁盘余量不足：可用 {} 字节，需要 {} 字节（旧根数据 {} 字节 ×1.2 + 32MiB 余量）",
                free_bytes.unwrap_or(0),
                required_bytes,
                source_bytes
            )
        }));
    }
    if !old_exists {
        warnings.push(json!({"code": "old-root-missing", "detail": m.old_root.to_string_lossy()}));
    }
    if !sled_exists {
        warnings.push(json!({"code": "sled-missing", "detail": m.old_sled.to_string_lossy()}));
    }
    if let Some(e) = &sled_open_error {
        warnings.push(json!({"code": "sled-open-failed", "detail": e}));
    }
    if !unknown_trees.is_empty() {
        warnings.push(json!({"code": "unknown-trees", "detail": unknown_trees.join(",")}));
    }
    for (code, detail) in &walk.warnings {
        warnings.push(json!({"code": code, "detail": detail}));
    }
    if app_mode.as_deref() == Some("plugin") {
        warnings.push(json!({"code": "legacy-plugin-mode", "detail": "旧版处于 plugin 双模式；新壳不恢复该行为"}));
    }

    // ── v6 现状 ───────────────────────────────────────────
    let state = load_state(m).ok().flatten();
    let v6_exists = m.v6_root.is_dir();
    let v6_phase = state.as_ref().map(|s| s.phase.clone());
    let v6_run_id = state.as_ref().map(|s| s.run_id.clone());

    let ok = old_exists && sled_exists && sled_open_error.is_none() && space_ok != Some(false);

    let checks = vec![
        json!({"id": "old-root-exists", "ok": old_exists}),
        json!({"id": "sled-exists", "ok": sled_exists}),
        json!({"id": "sled-opens", "ok": sled_exists && sled_open_error.is_none(), "detail": sled_open_error}),
        json!({"id": "space", "ok": space_ok, "detail": format!("free={free_bytes:?} required={required_bytes}")}),
    ];

    let dir_counts_json: Map<String, Value> = dir_counts
        .iter()
        .map(|(k, (f, b))| (k.clone(), json!({"files": f, "bytes": b})))
        .collect();

    Ok(json!({
        "v": 1,
        "oldRoot": m.old_root.to_string_lossy(),
        "newRoot": m.v6_root.to_string_lossy(),
        "oldRootExists": old_exists,
        "sled": {
            "exists": sled_exists,
            "trees": Value::Object(trees),
            "totalKeys": total_keys,
            "unknownTrees": unknown_trees,
            "schemaVersion": sled_schema,
            "schemaVersionFile": schema_file,
            "openError": sled_open_error,
            "bytes": walk.sled_bytes,
        },
        "schemaVersion": schema_version,
        "appMode": app_mode,
        "files": {
            "counts": Value::Object(dir_counts_json),
            "totalFiles": total_files,
            "totalBytes": total_bytes,
        },
        "dropped": {
            "updates": {"files": walk.updates.0, "bytes": walk.updates.1},
            "components": {"files": walk.components.0, "bytes": walk.components.1, "excluded": true},
            "bookkeeping": {"files": walk.bookkeeping.len()},
        },
        "freeBytes": free_bytes,
        "requiredBytes": required_bytes,
        "spaceOk": space_ok,
        "v6": {"exists": v6_exists, "phase": v6_phase, "runId": v6_run_id},
        "checks": checks,
        "ok": ok,
        "warnings": warnings,
    }))
}

/// 持久化盘点结果到 `staging/inventory.json`（由 `v6_dump_sled` 调用）。
///
/// # Errors
/// 序列化/写失败。
pub(crate) fn write_inventory(m: &MigPaths, inventory: &Value) -> Result<(), String> {
    let mut bytes =
        serde_json::to_vec_pretty(inventory).map_err(|e| format!("序列化 inventory 失败: {e}"))?;
    bytes.push(b'\n');
    super::util::write_atomic(&m.inventory, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preflight_missing_old_root_is_not_ok_and_writes_nothing() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-preflight-missing-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let old = base.join("does-not-exist");
        let m = MigPaths::from_roots(&old, &old.join("v6"));
        let inv = preflight(&m).unwrap();
        assert_eq!(inv["ok"], false);
        assert_eq!(inv["oldRootExists"], false);
        assert_eq!(inv["sled"]["exists"], false);
        assert_eq!(inv["v6"]["exists"], false);
        assert!(!old.exists(), "preflight 不得创建旧根/v6");
        assert!(!base.exists(), "preflight 不得创建任何目录");
        let codes: Vec<&str> = inv["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|w| w["code"].as_str())
            .collect();
        assert!(codes.contains(&"old-root-missing"), "{codes:?}");
        assert!(codes.contains(&"sled-missing"), "{codes:?}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn space_override_marks_preflight_not_ok() {
        // 造一个带最小文件与 sled 的旧根；用 env 注入极小余量
        let base = std::env::temp_dir().join(format!(
            "my-chat-preflight-space-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let old = base.join("com.my-chat");
        std::fs::create_dir_all(old.join("characters")).unwrap();
        std::fs::write(old.join("characters/a.json"), b"{}").unwrap();
        let db = sled::Config::new()
            .path(old.join("sled_db"))
            .open()
            .unwrap();
        db.open_tree("db_meta")
            .unwrap()
            .insert("meta:version", b"3")
            .unwrap();
        db.flush().unwrap();
        drop(db);
        let m = MigPaths::from_roots(&old, &old.join("v6"));
        // 默认：真实磁盘余量足够 → ok
        let inv = compute(&m, None).unwrap();
        assert_eq!(inv["ok"], true, "{inv}");
        assert_eq!(inv["schemaVersion"], 3);
        assert_eq!(inv["sled"]["trees"]["db_meta"], 1);
        assert_eq!(inv["files"]["counts"]["characters"]["files"], 1);
        assert!(inv["requiredBytes"].as_u64().unwrap() >= SPACE_MARGIN_BYTES);
        // 注入极小余量 → spaceOk=false → ok=false
        let inv2 = compute(&m, Some(1024)).unwrap();
        assert_eq!(inv2["spaceOk"], false);
        assert_eq!(inv2["ok"], false);
        assert!(inv2["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w["code"] == "space-insufficient"));
        assert!(!old.join("v6").exists(), "preflight 不得创建 v6");
        let _ = std::fs::remove_dir_all(&base);
    }
}
