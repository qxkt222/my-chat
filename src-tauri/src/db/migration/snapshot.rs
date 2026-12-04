// src/db/migration.rs :: snapshot (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, try_scan_prefix};
use sled::Db;
use std::path::{Path, PathBuf};

use super::run::migrate_db_at;

use super::version::{
    app_data_dir, file_version_at, marker_path, unix_secs, MIGRATION_SNAPSHOT_KEEP,
    MIGRATION_SNAPSHOT_PREFIX, SCHEMA_VERSION_LATEST,
};

/// 迁移前快照 `sled_db` 到 app_data_dir/migration-snapshot-<unix>,写回滚 marker。
/// **必须在 sled 打开前调用**(打开后 db 文件被 Windows 锁,拷贝会 os error 33)。
pub(crate) fn snapshot_before_migration_at(
    app_data: &Path,
    db_path: &Path,
) -> Result<String, String> {
    if !db_path.is_dir() {
        return Ok(String::new()); // 新库,无需快照
    }
    let snap = app_data.join(format!("{MIGRATION_SNAPSHOT_PREFIX}{}", unix_secs()));
    crate::commands::backup::copy_dir_all(db_path, &snap)?;
    let marker = marker_path(app_data);
    std::fs::write(&marker, snap.to_string_lossy().to_string())
        .map_err(|e| format!("写迁移回滚标记失败: {e}"))?;
    // T-039：只保留最近 N 份。清理失败只记日志，绝不影响本次迁移的退路。
    let removed = prune_old_snapshots_at(app_data, MIGRATION_SNAPSHOT_KEEP);
    if !removed.is_empty() {
        crate::commands::chat::log_chat_error(&format!(
            "MIGRATION_SNAPSHOT: 清理 {} 份旧迁移快照（只保留最近 {MIGRATION_SNAPSHOT_KEEP} 份）: {}",
            removed.len(),
            removed.join(", ")
        ));
    }
    Ok(snap.to_string_lossy().to_string())
}

/// 迁移全部成功 → 删除回滚 marker(快照保留,供人工排查/按保留策略清理)
pub(crate) fn clear_migration_marker() {
    let _ = std::fs::remove_file(marker_path(&app_data_dir()));
}

/// 迁移快照的排序键：`(名称中的 unix 秒, 修改时间)`。
/// 名称是主序，同一秒内多次快照靠 mtime 稳定分出先后；解析失败记 0，优先清理。
pub(crate) fn snapshot_sort_key(path: &Path) -> (u64, std::time::SystemTime) {
    let ts = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .trim_start_matches(MIGRATION_SNAPSHOT_PREFIX)
        .parse::<u64>()
        .unwrap_or(0);
    let mtime = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .unwrap_or(std::time::UNIX_EPOCH);
    (ts, mtime)
}

/// T-039：只清理 `migration-snapshot-*` 目录，保留最新 `keep` 份，返回被删目录名。
///
/// 只认本模块生成的前缀：普通备份、pre-restore 快照、用户自己的目录一律不碰。
/// 删除失败记日志后继续（清理不能反过来阻断快照/迁移）。
pub(crate) fn prune_old_snapshots_at(app_data: &Path, keep: usize) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(app_data) else {
        return Vec::new();
    };
    let mut snapshots: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(MIGRATION_SNAPSHOT_PREFIX))
        })
        .collect();
    snapshots.sort_by_key(|p| snapshot_sort_key(p));

    let excess = snapshots.len().saturating_sub(keep);
    let mut removed = Vec::new();
    for old in snapshots.into_iter().take(excess) {
        match std::fs::remove_dir_all(&old) {
            Ok(()) => removed.push(
                old.file_name()
                    .map_or_else(String::new, |n| n.to_string_lossy().into_owned()),
            ),
            Err(e) => crate::commands::chat::log_chat_error(&format!(
                "清理旧迁移快照失败（已忽略）: {} ({e})",
                old.display()
            )),
        }
    }
    removed
}

/// 校验 marker 指向的回滚快照，返回规范化后的真实路径。
///
/// marker 是 `app_data_dir` 下的普通文本文件，可被任意本地进程改写。旧实现
/// 只检查 `snap.is_dir()`，于是把 marker 改成 `C:\Users\<me>` 或应用数据
/// 目录本身，回滚就会把那个目录整树 `copy_dir_all` 进 `sled_db`。
/// 判据必须落在数据本体上：
/// 1. `canonicalize` 成功：顺带解掉 `..`、符号链接与目录联接，后续判断
///    一律基于解析后的真实路径；
/// 2. 目录名必须以 [`MIGRATION_SNAPSHOT_PREFIX`] 开头 —— 只认本模块生成的
///    快照名，任意用户目录不能冒充；
/// 3. 必须是目录且含 sled 的数据文件 `db` —— 只有 `conf`/`blobs` 的是半份
///    拷贝，拷回去等于把库换成空库；
/// 4. 不能是应用数据目录本身，也不能是它的**祖先** —— 否则回滚会把用户
///    数据整棵树拷进数据库。
pub(crate) fn validate_rollback_snapshot_at(
    snap: &Path,
    app_data: &Path,
) -> Result<std::path::PathBuf, String> {
    let canonical = std::fs::canonicalize(snap)
        .map_err(|e| format!("回滚快照不存在或不可访问: {} ({e})", snap.display()))?;
    if !canonical.is_dir() {
        return Err(format!("回滚快照不是目录: {}", canonical.display()));
    }
    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !name.starts_with(MIGRATION_SNAPSHOT_PREFIX) {
        return Err(format!(
            "快照目录名必须以 {MIGRATION_SNAPSHOT_PREFIX} 开头（实际 {name}）"
        ));
    }
    if !canonical.join("db").is_file() {
        return Err(format!(
            "快照缺少 sled 数据文件 db（疑似半份拷贝）: {}",
            canonical.display()
        ));
    }
    if let Some(app_canonical) = resolve_app_data(app_data) {
        if canonical == app_canonical {
            return Err("快照不能是应用数据目录自身".to_string());
        }
        // 逐组件前缀比较：目标若是 app data 的祖先，回滚会连用户数据一起拷走。
        if app_canonical.starts_with(&canonical) {
            return Err(format!(
                "{} 是应用数据目录的上级，回滚会覆盖用户数据",
                canonical.display()
            ));
        }
    }
    Ok(canonical)
}

/// 解析应用数据目录的真实路径，**不要求它已存在**。
///
/// 全新安装时 `com.my-chat` 可能还没建出来；此时若直接 `canonicalize`
/// 失败就跳过祖先检查，一个名字恰好带快照前缀的上级目录就能被回滚覆盖。
/// 退路是规范化父目录再拼上末段名字 —— APPDATA 本身几乎总是存在的。
pub(crate) fn resolve_app_data(app_data: &Path) -> Option<std::path::PathBuf> {
    if let Ok(p) = std::fs::canonicalize(app_data) {
        return Some(p);
    }
    let parent = std::fs::canonicalize(app_data.parent()?).ok()?;
    Some(parent.join(app_data.file_name()?))
}

/// 启动时(DB 打开前)执行:若上次迁移失败留下 marker,把 `sled_db` 回滚到迁移前快照。
/// main.rs 在 `run_pending_restore` 之后、`preflight_snapshot`/`init_db` 之前调用。
pub fn run_pending_migration_rollback() -> Result<(), String> {
    let app_data = app_data_dir();
    let marker = marker_path(&app_data);
    if !marker.exists() {
        return Ok(());
    }
    let snap = std::path::PathBuf::from(std::fs::read_to_string(&marker).unwrap_or_default());
    // marker 可被第三方改写：只有通过数据本体校验的快照才允许替换数据库。
    // 不合法时删 marker + 落 chat_errors.log(启动错误最终只写到
    // migration_error.log，用户不一定看得到)，然后以 Err 返回让调用方记录。
    let snap = match validate_rollback_snapshot_at(&snap, &app_data) {
        Ok(p) => p,
        Err(e) => {
            let _ = std::fs::remove_file(&marker);
            crate::commands::chat::log_chat_error(&format!("迁移回滚已取消: {e}"));
            return Err(format!("迁移回滚已取消: {e}"));
        }
    };
    let dest = crate::db::app_db_path();
    let staging = dest.with_file_name(format!(
        "sled_db.rollback-staging-{}-{}",
        unix_secs(),
        std::process::id()
    ));
    // 关键(RS-19):旧实现先 remove_dir_all 再 copy —— 中途失败(断电/磁盘满/
    // 文件被占用)会把唯一的原库连同半份新库一起留下,数据全毁。改为:
    //   快照 → 临时目录(原库不动) → rename 原库到备份名 → rename 临时目录就位
    // 任何一步失败都保留/恢复原库。
    swap_in_snapshot(&snap, &dest, &staging, |src, dst| {
        crate::commands::backup::copy_dir_all(src, dst)
    })?;
    let _ = std::fs::remove_file(&marker);
    Ok(())
}

/// 回滚的原子交换核心(可注入 copy,便于测试中途失败)。
///
/// 前置:`snap` 是完整快照目录。步骤:
/// 1. `copy(snap, staging)` —— 只动临时目录,原库不变;失败则清临时目录返回 Err。
/// 2. 原 `dest` rename 到唯一备份名(同卷,原子)。
/// 3. `staging` rename 到 `dest`;失败则把备份 rename 回 `dest` 后返回 Err。
/// 4. 删除备份。
///
/// 返回 Err 时保证 `dest` 仍是调用前的原库(或根本不存在)。
pub(crate) fn swap_in_snapshot<F>(
    snap: &Path,
    dest: &Path,
    staging: &Path,
    copy: F,
) -> Result<(), String>
where
    F: Fn(&Path, &Path) -> Result<(), String>,
{
    // 清理上次失败残留的临时目录(只清理本函数命名空间内的路径)
    if staging.exists() {
        std::fs::remove_dir_all(staging).map_err(|e| format!("清理回滚临时目录失败: {e}"))?;
    }
    if let Err(e) = copy(snap, staging) {
        let _ = std::fs::remove_dir_all(staging);
        return Err(format!("回滚快照拷贝失败,原库未改动: {e}"));
    }

    let backup = dest.with_file_name(format!(
        "{}.rollback-old-{}-{}",
        dest.file_name()
            .map_or_else(String::new, |n| n.to_string_lossy().to_string()),
        unix_secs(),
        std::process::id()
    ));
    let had_dest = dest.exists();
    if had_dest {
        if let Err(e) = std::fs::rename(dest, &backup) {
            let _ = std::fs::remove_dir_all(staging);
            return Err(format!("回滚时挪开原库失败(原库未改动): {e}"));
        }
    }
    if let Err(e) = std::fs::rename(staging, dest) {
        // 恢复原库:把备份 rename 回去
        if had_dest {
            let _ = std::fs::rename(&backup, dest);
        }
        let _ = std::fs::remove_dir_all(staging);
        return Err(format!("回滚交换失败,已恢复原库: {e}"));
    }
    if had_dest {
        let _ = std::fs::remove_dir_all(&backup);
    }
    Ok(())
}

/// 启动预检(DB 打开前):文件版本 < `LATEST` 且 `sled_db` 存在 → 迁移前快照。
/// 必须在 `init_db`(打开 sled)之前调用;失败不阻止启动(迁移幂等,可后续重试)。
pub fn preflight_snapshot() -> Result<(), String> {
    preflight_snapshot_at(&app_data_dir(), &crate::db::app_db_path())
}

/// [`preflight_snapshot`] 的可测核心。
///
/// T-038：已有 marker 时**绝不重拍** —— marker 指向的才是真正的迁移前快照，
/// 覆盖它会丢掉唯一的回滚点。文件侧版本与库内版本不一致的情况由
/// [`migrate_db_at`] 的守卫兜住（拒绝迁移并把文件版本修正回库内版本）。
pub(crate) fn preflight_snapshot_at(app_data: &Path, db_path: &Path) -> Result<(), String> {
    if file_version_at(app_data) >= SCHEMA_VERSION_LATEST {
        return Ok(()); // 已是最新,无需快照/迁移
    }
    if !db_path.is_dir() {
        return Ok(()); // 全新安装,无旧库
    }
    if marker_path(app_data).exists() {
        return Ok(()); // 已有回滚点,不得覆盖
    }
    snapshot_before_migration_at(app_data, db_path)?;
    Ok(())
}
