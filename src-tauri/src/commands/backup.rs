//! commands/backup.rs — 本地备份快照 + WebDAV（FREEZE §8.1 保留 7 条命令；01 §5.2）。
//!
//! 0.6.0 重写说明：0.5.0 的 v1/v2 备份是「整棵旧根 + sled 逻辑导出」，恢复写回旧根
//! `%APPDATA%\com.my-chat`。0.6.0 旧根只读（§12.3），备份对象改为 **v6 数据根**
//! （`v6\dsh-home\**`（除 `cache`/`agents`）+ `v6\files\**` + `v6\workspace\**` +
//! `v6\settings\**`）：
//!
//! ```text
//! my-chat-backup-<unix>[-n]/
//!   backup_format.txt   # "3"（最后写入；存在即完整）
//!   v6/                 # v6 树拷贝（排除 secrets/logs/reports/updates/migration/backups）
//!     dsh-home/…  files/…  workspace/…  settings/…
//! ```
//!
//! - 默认备份**不含** `v6\secrets\vault.json`（FR-CRED-7：密钥库不进普通备份）。
//! - 恢复：先停内核（`gateway::stop_for_restore`）→ 拍保护性快照（`v6\backups\pre-restore\`，
//!   保留最近 3 份）→ 用备份的 `v6/` 覆盖当前 v6（保留当前 `secrets/logs/migration/backups`）
//!   → 重新拉起内核（`resume_after_restore`）。
//! - 0.5.0 的 v1/v2 备份（含 `sled_db/` 或 `sled_db.export.json`）**不可**在 0.6.0 恢复
//!   （旧根只读；旧数据走 `v6_*` 迁移）。 [`validate_backup_dir`] 会明确拒绝并说明原因。
//! - 旧的进程内计划恢复（`restore_pending.txt` + 下次启动）与 sled 导入路径随旧库一起删除。

mod webdav;

use std::path::{Path, PathBuf};

use serde_json::Value;

#[allow(unused_imports)] // `__cmd__*` / `__tauri_command_name_*` 供 `generate_handler!` 解析
pub use webdav::{
    __cmd__webdav_download, __cmd__webdav_list, __cmd__webdav_upload,
    __tauri_command_name_webdav_download, __tauri_command_name_webdav_list,
    __tauri_command_name_webdav_upload, webdav_download, webdav_list, webdav_upload,
};

/// 备份目录固定前缀（`create/list/restore/delete/webdav` 共用）。
pub const BACKUP_PREFIX: &str = "my-chat-backup-";
/// 恢复前自动保护快照前缀（同样以 `BACKUP_PREFIX` 开头，可被列出/删除/恢复）。
pub const PRE_RESTORE_PREFIX: &str = "my-chat-backup-pre-restore-";
/// 恢复前保护性快照保留份数。
pub const PRE_RESTORE_KEEP: usize = 3;
/// `WebDAV` 单次上传总量上限（2 GiB）。
pub const MAX_UPLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// `WebDAV` 单文件上限（1 GiB）。
pub const MAX_SINGLE_FILE_BYTES: u64 = 1024 * 1024 * 1024;
/// 目录扫描最大递归深度。
pub const MAX_SCAN_DEPTH: usize = 64;
/// 备份格式标记文件与当前版本号。
pub const BACKUP_FORMAT_FILE: &str = "backup_format.txt";
pub const BACKUP_FORMAT_V3: &str = "3";
/// 备份内 v6 载荷目录名。
pub const PAYLOAD_DIR: &str = "v6";
/// v6 顶层不进入备份的目录：密钥库（FR-CRED-7）、日志、诊断报告、更新包、迁移暂存、历史快照。
pub const EXCLUDED_TOP: [&str; 6] = [
    "secrets",
    "logs",
    "reports",
    "updates",
    "migration",
    "backups",
];
/// `v6\dsh-home` 下不进入备份的子目录（01 §5.2：排除 dsh-home/cache、dsh-home/agents）。
pub const EXCLUDED_IN_DSH_HOME: [&str; 2] = ["cache", "agents"];

type CmdResult<T> = Result<T, String>;

// ── 小工具 ────────────────────────────────────────────────────

#[must_use]
pub fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

#[must_use]
pub fn unix_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// 从备份目录名解析时间戳（容忍同秒序号后缀 `…-<ts>-2`）；解析不出返回 0。
#[must_use]
pub fn backup_ts_from_name(name: &str) -> u64 {
    name.trim_start_matches(BACKUP_PREFIX)
        .split('-')
        .next()
        .and_then(|d| d.parse().ok())
        .unwrap_or(0)
}

/// 递归拷贝目录（不跟随符号链接/目录联接；保留 `skip` 命中的**顶层**条目）。
fn copy_dir_excluding(src: &Path, dst: &Path, skip_top: &[&str]) -> CmdResult<()> {
    if !src.is_dir() {
        return Err(format!("Not a dir: {}", src.display()));
    }
    std::fs::create_dir_all(dst).map_err(|e| format!("Create: {e}"))?;
    for entry in std::fs::read_dir(src).map_err(|e| format!("Read: {e}"))? {
        let entry = entry.map_err(|e| format!("Read entry: {e}"))?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if skip_top.contains(&name_str.as_ref()) {
            continue;
        }
        let ty = entry.file_type().map_err(|e| format!("type: {e}"))?;
        let from = entry.path();
        let to = dst.join(&name);
        if ty.is_dir() {
            copy_dir_excluding(&from, &to, &[])?;
        } else if ty.is_file() {
            std::fs::copy(&from, &to).map_err(|e| format!("copy {}: {e}", from.display()))?;
        }
        // 符号链接/设备文件：跳过（不跟随）
    }
    Ok(())
}

/// 递归统计文件总字节数（不跟随联接；深度上限）。
#[must_use]
pub fn dir_size(dir: &Path) -> u64 {
    fn walk(dir: &Path, depth: usize) -> u64 {
        if depth >= MAX_SCAN_DEPTH {
            return 0;
        }
        let mut total = 0u64;
        if let Ok(entries) = std::fs::read_dir(dir) {
            for e in entries.flatten() {
                let Ok(ty) = e.file_type() else { continue };
                if ty.is_dir() {
                    total += walk(&e.path(), depth + 1);
                } else if ty.is_file() {
                    total += e.metadata().map_or(0, |m| m.len());
                }
            }
        }
        total
    }
    walk(dir, 0)
}

/// 解析真实路径（不要求存在）：canonicalize 或「父目录 canonicalize + 末段」。
fn resolve_real(path: &Path) -> Option<PathBuf> {
    if let Ok(p) = std::fs::canonicalize(path) {
        return Some(crate::guard::strip_verbatim(&p));
    }
    let parent = std::fs::canonicalize(path.parent()?).ok()?;
    Some(crate::guard::strip_verbatim(&parent).join(path.file_name()?))
}

/// `v6` 的受保护根（不得被当作备份源/删除目标）。
fn protected_roots(v6_root: &Path) -> Vec<PathBuf> {
    let mut v = vec![v6_root.to_path_buf()];
    if let Some(old) = v6_root.parent() {
        v.push(old.to_path_buf());
    }
    v
}

// ── 创建 ──────────────────────────────────────────────────────

/// 选一个未占用的备份目录名（同秒冲突追加 `-2`、`-3`…）。
#[must_use]
pub fn unique_backup_dest(root: &Path, secs: u64) -> PathBuf {
    let base = format!("{BACKUP_PREFIX}{secs}");
    let mut candidate = root.join(&base);
    let mut seq = 2u32;
    while candidate.exists() {
        candidate = root.join(format!("{base}-{seq}"));
        seq += 1;
    }
    candidate
}

/// 校验备份目标目录：真实存在、是目录、且不在 v6/旧根内部（防自我递归）。
pub fn validate_backup_dest(dest_dir: &Path, v6_root: &Path) -> CmdResult<PathBuf> {
    let canonical = std::fs::canonicalize(dest_dir).map_err(|e| {
        format!(
            "备份目标目录不存在或不可访问: {} ({e})；请选择一个已存在的目录",
            dest_dir.display()
        )
    })?;
    let canonical = crate::guard::strip_verbatim(&canonical);
    if !canonical.is_dir() {
        return Err(format!("备份目标是文件而不是目录: {}", canonical.display()));
    }
    for root in protected_roots(v6_root) {
        if let Some(real) = resolve_real(&root) {
            if canonical == real || canonical.starts_with(&real) {
                return Err(format!(
                    "拒绝备份：不能把备份写进应用数据目录或其子目录（{}）",
                    canonical.display()
                ));
            }
        }
    }
    Ok(canonical)
}

/// 备份核心（可注入 `v6_root` 与 `dest`）：原子占位 + 拷贝 `v6` 树 + 最后写格式标记。
///
/// 失败即整目录删除（只删本次创建出来的目录）。
pub fn create_backup_from(v6_root: &Path, dest: &Path) -> CmdResult<()> {
    if !v6_root.is_dir() {
        return Err(format!("尚无 v6 数据目录: {}", v6_root.display()));
    }
    if let Err(e) = std::fs::create_dir(dest) {
        return Err(format!(
            "备份目标目录已存在或无法创建，拒绝覆盖: {} ({e})",
            dest.display()
        ));
    }
    let result = (|| -> CmdResult<()> {
        let payload = dest.join(PAYLOAD_DIR);
        std::fs::create_dir_all(&payload).map_err(|e| format!("创建备份载荷目录失败: {e}"))?;
        for entry in std::fs::read_dir(v6_root).map_err(|e| format!("读取 v6 根失败: {e}"))? {
            let entry = entry.map_err(|e| format!("读取目录项失败: {e}"))?;
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if EXCLUDED_TOP.contains(&name_str.as_ref()) {
                continue;
            }
            let ty = entry.file_type().map_err(|e| format!("type: {e}"))?;
            let from = entry.path();
            let to = payload.join(&name);
            if ty.is_dir() {
                if name_str == "dsh-home" {
                    copy_dir_excluding(&from, &to, &EXCLUDED_IN_DSH_HOME)?;
                } else {
                    copy_dir_excluding(&from, &to, &[])?;
                }
            } else if ty.is_file() {
                std::fs::copy(&from, &to).map_err(|e| format!("copy {}: {e}", from.display()))?;
            }
        }
        // 格式标记最后写：存在即代表本次备份完整落盘。
        std::fs::write(dest.join(BACKUP_FORMAT_FILE), BACKUP_FORMAT_V3)
            .map_err(|e| format!("写 {BACKUP_FORMAT_FILE}: {e}"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(dest);
    }
    result
}

fn create_backup_at(dest_dir: &Path, v6_root: &Path) -> CmdResult<String> {
    let dest_root = validate_backup_dest(dest_dir, v6_root)?;
    let dest = unique_backup_dest(&dest_root, unix_secs());
    create_backup_from(v6_root, &dest)?;
    Ok(dest.to_string_lossy().to_string())
}

/// 创建 v6 数据根备份到 `dest_dir\my-chat-backup-<unix>`，返回备份目录路径。
#[tauri::command]
pub fn create_backup(dest_dir: String) -> CmdResult<String> {
    let paths = crate::paths::default_paths();
    create_backup_at(&PathBuf::from(&dest_dir), &paths.v6_root)
}

// ── 校验 ──────────────────────────────────────────────────────

/// 校验目录确为本应用 0.6.0 生成的备份（v3 格式）。
///
/// 规则：canonicalize 成功且是目录；目录名以 `my-chat-backup-` 开头；不是/不包含 v6 根或旧根；
/// `backup_format.txt` 为 `3` 且 `v6/` 存在。旧版 v1/v2 备份给出明确拒绝原因。
pub fn validate_backup_dir(src: &Path, v6_root: &Path) -> CmdResult<PathBuf> {
    let canonical = std::fs::canonicalize(src)
        .map_err(|e| format!("备份目录不存在或不可访问: {} ({e})", src.display()))?;
    let canonical = crate::guard::strip_verbatim(&canonical);
    if !canonical.is_dir() {
        return Err(format!("备份路径不是目录: {}", canonical.display()));
    }
    for root in protected_roots(v6_root) {
        if let Some(real) = resolve_real(&root) {
            if canonical == real {
                return Err("拒绝：不能使用应用数据目录自身作为备份".to_string());
            }
            if real.starts_with(&canonical) {
                return Err(format!(
                    "拒绝：{} 是应用数据目录的上级，不能作为备份",
                    canonical.display()
                ));
            }
        }
    }
    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !name.starts_with(BACKUP_PREFIX) {
        return Err(format!(
            "拒绝：目录名必须以 {BACKUP_PREFIX} 开头（实际 {name}）"
        ));
    }
    let marker = canonical.join(BACKUP_FORMAT_FILE);
    let payload = canonical.join(PAYLOAD_DIR);
    match std::fs::read_to_string(&marker) {
        Ok(text) if text.trim() == BACKUP_FORMAT_V3 => {}
        Ok(other) => {
            return Err(format!(
                "拒绝：备份格式为 {}（0.6.0 只支持 v3 备份；0.5.0 的 v1/v2 备份不能在 0.6.0 恢复——旧数据根只读，请使用 v6 迁移）",
                other.trim()
            ))
        }
        Err(_) => {
            if canonical.join("sled_db.export.json").is_file()
                || canonical.join("sled_db").is_dir()
            {
                return Err(
                    "拒绝：这是 0.5.0 旧格式（v1/v2）备份，0.6.0 不能恢复（旧数据根只读）；请使用 v6 迁移流程"
                        .to_string(),
                );
            }
            return Err(format!(
                "拒绝：目录内缺少 {BACKUP_FORMAT_FILE}，不是 0.6.0 的完整备份（可能备份中断）"
            ));
        }
    }
    match std::fs::symlink_metadata(&payload) {
        Ok(m) if m.is_dir() => {}
        _ => {
            return Err(format!(
                "拒绝：备份内缺少 {PAYLOAD_DIR}/ 载荷目录（备份不完整）"
            ))
        }
    }
    Ok(canonical)
}

// ── 列表 / 删除 ───────────────────────────────────────────────

/// 列出 `dest_dir` 下的备份（按时间戳倒序）：`{name, path, ts, size_mb, format}`。
#[tauri::command]
pub async fn list_backups(dest_dir: String) -> CmdResult<Vec<Value>> {
    let root = PathBuf::from(dest_dir);
    tauri::async_runtime::spawn_blocking(move || list_backups_at(&root))
        .await
        .map_err(|e| format!("扫描备份目录线程错误: {e}"))
}

/// 可测核心（同步扫描；调用方负责放进阻塞线程）。
#[must_use]
pub fn list_backups_at(root: &Path) -> Vec<Value> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(root) else {
        return out;
    };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
        if !name.starts_with(BACKUP_PREFIX) || !is_dir {
            continue;
        }
        let ts = backup_ts_from_name(&name);
        let size = dir_size(&e.path());
        let format = std::fs::read_to_string(e.path().join(BACKUP_FORMAT_FILE))
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        out.push(serde_json::json!({
            "name": name,
            "path": e.path().to_string_lossy().to_string(),
            "ts": ts,
            "size_mb": (size as f64 / 1_048_576.0 * 100.0).round() / 100.0,
            "format": format,
        }));
    }
    out.sort_by(|a, b| {
        let ta = a["ts"].as_u64().unwrap_or(0);
        let tb = b["ts"].as_u64().unwrap_or(0);
        tb.cmp(&ta)
    });
    out
}

fn delete_backup_at(target: &Path, v6_root: &Path) -> CmdResult<()> {
    let canonical = std::fs::canonicalize(target)
        .map_err(|e| format!("备份目录不存在或不可访问: {} ({e})", target.display()))?;
    let canonical = crate::guard::strip_verbatim(&canonical);
    if !canonical.is_dir() {
        return Err(format!("备份路径不是目录: {}", canonical.display()));
    }
    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !name.starts_with(BACKUP_PREFIX) {
        return Err(format!(
            "拒绝删除：目录名必须以 {BACKUP_PREFIX} 开头（实际 {name}）"
        ));
    }
    for root in protected_roots(v6_root) {
        if let Some(real) = resolve_real(&root) {
            if canonical == real {
                return Err("拒绝删除：不能删除应用数据目录自身".to_string());
            }
            if real.starts_with(&canonical) {
                return Err(format!(
                    "拒绝删除：{} 是应用数据目录的上级，删除会连带用户数据",
                    canonical.display()
                ));
            }
        }
    }
    std::fs::remove_dir_all(&canonical)
        .map_err(|e| format!("删除备份失败: {} ({e})", canonical.display()))
}

/// 删除一个备份目录（普通备份或 pre-restore 保护快照）。
#[tauri::command]
pub fn delete_backup(backup_dir: String) -> CmdResult<()> {
    let paths = crate::paths::default_paths();
    delete_backup_at(&PathBuf::from(&backup_dir), &paths.v6_root)
}

// ── 恢复 ──────────────────────────────────────────────────────

fn snapshot_sort_key(path: &Path) -> (u64, std::time::SystemTime) {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    let ts = name
        .trim_start_matches(PRE_RESTORE_PREFIX)
        .parse::<u64>()
        .unwrap_or(0);
    let mtime = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .unwrap_or(std::time::UNIX_EPOCH);
    (ts, mtime)
}

/// 清理 `dir` 下旧保护快照，只留最新 `keep` 份。
pub fn prune_snapshots(dir: &Path, keep: usize) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut snaps: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(PRE_RESTORE_PREFIX))
        })
        .collect();
    snaps.sort_by_key(|p| snapshot_sort_key(p));
    let excess = snaps.len().saturating_sub(keep);
    let mut removed = 0;
    for old in snaps.into_iter().take(excess) {
        if std::fs::remove_dir_all(&old).is_ok() {
            removed += 1;
        } else {
            crate::logging::log_error(&format!(
                "BACKUP: 清理旧快照失败（已忽略）: {}",
                old.display()
            ));
        }
    }
    removed
}

/// 用备份覆盖 v6 数据根（**调用方必须先停内核**）。
///
/// 返回保护性快照路径（若当前 v6 为空则 `None`）。
pub fn apply_restore_now(
    v6_root: &Path,
    backup_dir: &Path,
    snapshots_dir: &Path,
    keep_snapshots: usize,
) -> CmdResult<Option<PathBuf>> {
    let src = validate_backup_dir(backup_dir, v6_root)?;
    // 1) 保护性快照（当前 v6 非空时）
    let mut snapshot: Option<PathBuf> = None;
    if v6_root.is_dir() && std::fs::read_dir(v6_root).is_ok_and(|mut it| it.next().is_some()) {
        std::fs::create_dir_all(snapshots_dir)
            .map_err(|e| format!("创建快照目录失败（已中止恢复，未改动数据）: {e}"))?;
        let snap = snapshots_dir.join(format!("{PRE_RESTORE_PREFIX}{}", unix_millis()));
        create_backup_from(v6_root, &snap)
            .map_err(|e| format!("恢复前保护快照失败，已中止恢复（未改动数据）: {e}"))?;
        prune_snapshots(snapshots_dir, keep_snapshots);
        snapshot = Some(snap);
    }
    // 2) 应用：只替换备份里出现的顶层条目（secrets/logs/migration/backups 保持当前值）
    let payload = src.join(PAYLOAD_DIR);
    std::fs::create_dir_all(v6_root).map_err(|e| format!("创建 v6 根失败: {e}"))?;
    let entries = std::fs::read_dir(&payload).map_err(|e| format!("读取备份载荷失败: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取备份载荷项失败: {e}"))?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if EXCLUDED_TOP.contains(&name_str.as_ref()) || name_str == "dsh-home" {
            continue;
        }
        let from = entry.path();
        let to = v6_root.join(&name);
        let ty = entry.file_type().map_err(|e| format!("type: {e}"))?;
        if to.exists() {
            if to.is_dir() {
                std::fs::remove_dir_all(&to)
                    .map_err(|e| format!("清理旧 {} 失败: {e}", to.display()))?;
            } else {
                std::fs::remove_file(&to)
                    .map_err(|e| format!("清理旧 {} 失败: {e}", to.display()))?;
            }
        }
        if ty.is_dir() {
            copy_dir_excluding(&from, &to, &[])?;
        } else if ty.is_file() {
            std::fs::copy(&from, &to).map_err(|e| format!("copy {}: {e}", from.display()))?;
        }
    }
    // dsh-home：保留当前 secrets 无关；用备份内容替换（cache/agents 备份里没有 → 运行时重建）
    let src_dsh = payload.join("dsh-home");
    if src_dsh.is_dir() {
        let dst_dsh = v6_root.join("dsh-home");
        if dst_dsh.exists() {
            std::fs::remove_dir_all(&dst_dsh).map_err(|e| format!("清理旧 dsh-home 失败: {e}"))?;
        }
        copy_dir_excluding(&src_dsh, &dst_dsh, &[])?;
    }
    Ok(snapshot)
}

/// 恢复备份到当前 v6 数据根（覆盖当前数据；先停内核、拍保护快照、恢复后重启内核）。
///
/// 返回可读结果说明（含保护快照路径）。
#[tauri::command]
pub async fn restore_backup(backup_dir: String) -> CmdResult<String> {
    let paths = crate::paths::default_paths();
    let gw = crate::gateway::global();
    if let Some(g) = &gw {
        g.stop_for_restore().await;
    }
    let result = apply_restore_now(
        &paths.v6_root,
        &PathBuf::from(&backup_dir),
        &paths.backups_dir().join("pre-restore"),
        PRE_RESTORE_KEEP,
    );
    if let Some(g) = &gw {
        g.resume_after_restore();
    }
    let snapshot = result?;
    Ok(match snapshot {
        Some(s) => format!(
            "恢复完成（恢复前已生成保护快照：{}）；内核已重新启动",
            s.display()
        ),
        None => "恢复完成；内核已重新启动".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_base(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "my-chat-backup-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    /// 与 `temp_base` 同级的独立临时目录（**不在**旧根/`base` 内 —— 备份目标不得在应用数据根内）。
    fn outside_dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "my-chat-backup-out-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    fn w(base: &Path, rel: &str, bytes: &[u8]) {
        let p = base.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, bytes).unwrap();
    }

    /// 造一个最小 v6 树（含应排除与应包含的条目）。
    fn make_v6(base: &Path) -> PathBuf {
        let v6 = base.join("v6");
        w(&v6, "dsh-home/sessions/s1/session.v4.jsonl.zstd", b"SESS");
        w(&v6, "dsh-home/data/mychat_notes.json", b"DATA");
        w(&v6, "dsh-home/cache/blob.bin", b"CACHE");
        w(&v6, "dsh-home/agents/agent.json", b"AGENT");
        w(&v6, "dsh-home/profiles/mychat/package.json", b"{}");
        w(&v6, "files/characters/a.json", b"{\"name\":\"A\"}");
        w(&v6, "files/media/gallery/orig/x.png", b"PNG");
        w(&v6, "workspace/readme.md", b"ws");
        w(&v6, "secrets/vault.json", b"SECRET-VAULT");
        w(&v6, "logs/kernel.log", b"log");
        w(&v6, "reports/r.json", b"r");
        w(&v6, "updates/u.bin", b"u");
        w(&v6, "migration/state.json", b"m");
        w(&v6, "backups/pre-restore/old/backup_format.txt", b"3");
        v6
    }

    #[test]
    fn create_backup_copies_v6_except_secrets_logs_cache_agents_and_others() {
        let base = temp_base("create");
        let v6 = make_v6(&base);
        let dest_root = outside_dir("create");
        let made = create_backup_at(&dest_root, &v6).expect("应创建成功");
        let dest = PathBuf::from(&made);
        assert!(dest.is_dir());
        assert_eq!(
            std::fs::read_to_string(dest.join(BACKUP_FORMAT_FILE)).unwrap(),
            "3"
        );
        let p = dest.join("v6");
        // 应包含
        assert!(p
            .join("dsh-home/sessions/s1/session.v4.jsonl.zstd")
            .is_file());
        assert!(p.join("dsh-home/data/mychat_notes.json").is_file());
        assert!(p.join("dsh-home/profiles/mychat/package.json").is_file());
        assert!(p.join("files/characters/a.json").is_file());
        assert!(p.join("files/media/gallery/orig/x.png").is_file());
        assert!(p.join("workspace/readme.md").is_file());
        // 应排除
        for excluded in [
            "secrets/vault.json",
            "logs/kernel.log",
            "reports/r.json",
            "updates/u.bin",
            "migration/state.json",
            "backups",
            "dsh-home/cache/blob.bin",
            "dsh-home/agents/agent.json",
        ] {
            assert!(!p.join(excluded).exists(), "备份不得包含 {excluded}");
        }
        // 列表能看到
        let listed = list_backups_at(&dest_root);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["format"], "3");
        assert!(listed[0]["size_mb"].as_f64().unwrap() >= 0.0);
        let _ = std::fs::remove_dir_all(&dest_root);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn create_rejects_dest_inside_v6_or_missing() {
        let base = temp_base("dest");
        let v6 = make_v6(&base);
        let inside = v6.join("files");
        assert!(create_backup_at(&inside, &v6).is_err(), "不能写进 v6 内");
        assert!(
            create_backup_at(&base.join("nope"), &v6).is_err(),
            "目标必须存在"
        );
        // 同名目录已存在时拒绝覆盖
        let dest_root = outside_dir("dest-existing");
        let existing = dest_root.join(format!("{BACKUP_PREFIX}{}", unix_secs()));
        std::fs::create_dir_all(&existing).unwrap();
        assert!(
            create_backup_from(&v6, &existing).is_err(),
            "已存在目录不得被覆盖合并"
        );
        let _ = std::fs::remove_dir_all(&dest_root);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn create_failure_cleans_up_newly_created_partial_dir() {
        let base = temp_base("partial");
        let dest_root = outside_dir("partial-dests");
        // 源 v6 不存在 → 失败前不会建 dest
        let dest = dest_root.join("my-chat-backup-1");
        assert!(create_backup_from(&base.join("missing-v6"), &dest).is_err());
        assert!(!dest.exists());
        let _ = std::fs::remove_dir_all(&dest_root);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn validate_rejects_old_v1_v2_backups_and_non_backups() {
        let base = temp_base("validate");
        let v6 = base.join("v6");
        std::fs::create_dir_all(&v6).unwrap();
        // v2 旧备份
        let v2 = base.join("my-chat-backup-1700000000");
        std::fs::create_dir_all(&v2).unwrap();
        std::fs::write(v2.join("sled_db.export.json"), b"{}").unwrap();
        let err = validate_backup_dir(&v2, &v6).unwrap_err();
        assert!(err.contains("v1/v2") || err.contains("旧格式"), "{err}");
        // 名字不对
        let wrong = base.join("my-folder");
        std::fs::create_dir_all(&wrong).unwrap();
        assert!(validate_backup_dir(&wrong, &v6).is_err());
        // 缺格式标记
        let missing = base.join("my-chat-backup-1700000001");
        std::fs::create_dir_all(missing.join("v6")).unwrap();
        assert!(validate_backup_dir(&missing, &v6).is_err());
        // 格式标记对但缺 v6 载荷
        let no_payload = base.join("my-chat-backup-1700000002");
        std::fs::create_dir_all(&no_payload).unwrap();
        std::fs::write(no_payload.join(BACKUP_FORMAT_FILE), "3").unwrap();
        assert!(validate_backup_dir(&no_payload, &v6).is_err());
        // 不能是 v6 自身或其上级
        assert!(validate_backup_dir(&v6, &v6).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn restore_overwrites_v6_from_backup_keeps_secrets_and_makes_prerestore_snapshot() {
        let base = temp_base("restore");
        let v6 = make_v6(&base);
        let dest_root = outside_dir("restore-dests");
        let backup = PathBuf::from(create_backup_at(&dest_root, &v6).expect("备份"));

        // 备份后改动 v6：改文件、增文件、删文件、换 secrets
        w(&v6, "files/characters/a.json", b"{\"name\":\"CHANGED\"}");
        w(&v6, "files/characters/new.json", b"NEW");
        std::fs::remove_file(v6.join("workspace/readme.md")).unwrap();
        w(&v6, "secrets/vault.json", b"CURRENT-VAULT");
        w(&v6, "logs/kernel.log", b"current-log");

        let snaps = base.join("snapshots");
        let snap = apply_restore_now(&v6, &backup, &snaps, PRE_RESTORE_KEEP).expect("恢复应成功");
        let snap = snap.expect("非空 v6 应生成保护快照");

        // 备份内容回来
        assert_eq!(
            std::fs::read(v6.join("files/characters/a.json")).unwrap(),
            b"{\"name\":\"A\"}"
        );
        assert!(
            !v6.join("files/characters/new.json").exists(),
            "备份之后新增的 files 条目应被移除"
        );
        assert!(v6.join("workspace/readme.md").is_file());
        // secrets/logs 保持当前值（备份不含它们）
        assert_eq!(
            std::fs::read(v6.join("secrets/vault.json")).unwrap(),
            b"CURRENT-VAULT"
        );
        assert_eq!(
            std::fs::read(v6.join("logs/kernel.log")).unwrap(),
            b"current-log"
        );
        // 保护快照里有恢复前的状态
        let snap_v6 = snap.join("v6");
        assert_eq!(
            std::fs::read(snap_v6.join("files/characters/a.json")).unwrap(),
            b"{\"name\":\"CHANGED\"}"
        );
        assert!(snap_v6.join("files/characters/new.json").is_file());
        assert!(!snap_v6.join("secrets/vault.json").exists());
        let _ = std::fs::remove_dir_all(&dest_root);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn restore_rejects_old_v2_backup() {
        let base = temp_base("restore-old");
        let v6 = base.join("v6");
        std::fs::create_dir_all(&v6).unwrap();
        w(&v6, "files/a.txt", b"keep");
        let old = base.join("my-chat-backup-1700000000");
        w(&old, "sled_db.export.json", b"{}");
        let snapshots = base.join("snaps");
        assert!(apply_restore_now(&v6, &old, &snapshots, 3).is_err());
        assert_eq!(
            std::fs::read(v6.join("files/a.txt")).unwrap(),
            b"keep",
            "失败不得改动数据"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn prune_keeps_only_latest_pre_restore_snapshots() {
        let base = temp_base("prune");
        let snap_dir = base.join("pre-restore");
        for ts in [100u64, 200, 300, 400, 500] {
            std::fs::create_dir_all(snap_dir.join(format!("{PRE_RESTORE_PREFIX}{ts}"))).unwrap();
        }
        // 普通备份不受影响
        std::fs::create_dir_all(snap_dir.join("my-chat-backup-999")).unwrap();
        let removed = prune_snapshots(&snap_dir, 3);
        assert_eq!(removed, 2);
        assert!(!snap_dir.join(format!("{PRE_RESTORE_PREFIX}100")).exists());
        assert!(!snap_dir.join(format!("{PRE_RESTORE_PREFIX}200")).exists());
        assert!(snap_dir.join(format!("{PRE_RESTORE_PREFIX}300")).exists());
        assert!(snap_dir.join(format!("{PRE_RESTORE_PREFIX}500")).exists());
        assert!(snap_dir.join("my-chat-backup-999").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn delete_requires_prefix_and_protects_appdata() {
        let base = temp_base("delete");
        let v6 = make_v6(&base);
        let dest_root = outside_dir("delete-dests");
        let backup = PathBuf::from(create_backup_at(&dest_root, &v6).expect("备份"));
        delete_backup_at(&backup, &v6).expect("普通备份可删");
        assert!(!backup.exists());
        // 非备份前缀拒绝
        let other = dest_root.join("not-a-backup");
        std::fs::create_dir_all(&other).unwrap();
        assert!(delete_backup_at(&other, &v6).is_err());
        // v6 的上级（base）不能删：名字也不以前缀开头，双保险
        assert!(delete_backup_at(&base, &v6).is_err());
        let _ = std::fs::remove_dir_all(&dest_root);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn backup_ts_parses_names() {
        assert_eq!(
            backup_ts_from_name("my-chat-backup-1700000000"),
            1_700_000_000
        );
        assert_eq!(
            backup_ts_from_name("my-chat-backup-1700000000-2"),
            1_700_000_000
        );
        assert_eq!(backup_ts_from_name("my-chat-backup-pre-restore-123"), 0);
    }
}
