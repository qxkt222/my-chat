//! 恢复安排：校验目标、写待恢复标记与保护性快照清理。

use super::common::{
    app_data_dir, unix_millis, MIGRATION_MARKER, PRE_RESTORE_KEEP, PRE_RESTORE_PREFIX,
    RESTORE_MARKER,
};
use super::create::create_backup_from;
use super::validate::validate_backup_dir;
use std::path::{Path, PathBuf};

/// 恢复前把当前数据目录快照到 `my-chat-backup-pre-restore-<ts>`。
///
/// 放到应用数据目录的**父目录**下：既满足“和备份放一起”的直觉，又避免
/// 快照写进被拷贝的源目录内部造成自我递归。任何失败都向上返回，调用方据此
/// 中止恢复（RS-08：没有退路就不动数据）。
///
/// 与 `create_backup` 用同一套 v2 逻辑（跳过被锁的 `sled_db`、改用逻辑导出）——
/// 否则恢复前快照会在 DB 打开状态下踩同一个 `os error 33`，把恢复整个卡死。
/// `db` 显式注入，便于在临时库上验证。
pub(super) fn snapshot_before_restore(app_data: &Path, db: &sled::Db) -> Result<PathBuf, String> {
    let parent = app_data
        .parent()
        .ok_or_else(|| format!("应用数据目录没有父目录: {}", app_data.display()))?;
    let dest = parent.join(format!("{PRE_RESTORE_PREFIX}{}", unix_millis()));
    create_backup_from(db, app_data, &dest)
        .map_err(|e| format!("恢复前快照失败，已中止恢复: {e}"))?;
    // 只保留最近 N 份，避免每次恢复都多留一整棵数据树。清理失败不影响本次恢复。
    prune_snapshots(parent, PRE_RESTORE_KEEP);
    Ok(dest)
}

/// 保护性快照的排序键：`(名称中的 unix 毫秒, 修改时间)`。
///
/// 名称是主序（同一毫秒内多次恢复也能靠 mtime 稳定分出先后）；
/// 名称解析失败时 ts 记为 0，会优先被清理。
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

/// 清理 `parent` 下旧的保护性快照，只保留最新 `keep` 份，返回实际删除数。
///
/// 只匹配 `my-chat-backup-pre-restore-*` 目录：普通备份（`my-chat-backup-<ts>`）
/// 不受影响。删除失败只记日志、不向上抛出 —— 恢复流程不能因为清理旧快照而中止。
fn prune_snapshots(parent: &Path, keep: usize) -> usize {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return 0;
    };
    let mut snapshots: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(PRE_RESTORE_PREFIX))
        })
        .collect();
    snapshots.sort_by_key(|p| snapshot_sort_key(p));

    let excess = snapshots.len().saturating_sub(keep);
    let mut removed = 0;
    for old in snapshots.into_iter().take(excess) {
        match std::fs::remove_dir_all(&old) {
            Ok(()) => removed += 1,
            Err(e) => crate::commands::chat::log_chat_error(&format!(
                "清理旧快照失败（已忽略）: {} ({e})",
                old.display()
            )),
        }
    }
    removed
}

/// 恢复前确认没有待执行的迁移回滚（两个 marker 互斥）。
///
/// 迁移回滚标记存在时，`run_pending_restore` 之后紧接着的
/// `run_pending_migration_rollback` 会把旧库装回 `sled_db`，与恢复留下的
/// `SLED_IMPORT_PENDING` 组成「非空库 + pending」—— 导入被拒后 marker 已被删，
/// 只剩 pending，此后每次启动都会失败。因此宁可晚一轮恢复，也不能交叉。
pub(super) fn ensure_no_migration_pending_at(app_data: &Path) -> Result<(), String> {
    let marker = app_data.join(MIGRATION_MARKER);
    if marker.exists() {
        return Err(format!(
            "检测到未完成的数据库迁移回滚（{}），已拒绝恢复以免两套待办标记交叉；请先重启应用让回滚完成后再试",
            marker.display()
        ));
    }
    Ok(())
}

/// Restore a backup snapshot back into the app data dir (overwrites current data).
///
/// We cannot copy over the sled database while it is open — Windows locks the
/// open tree files and a half-copied sled is corrupt. So this command only
/// writes a pending marker (the backup path); the actual copy happens on the
/// NEXT startup, in main.rs setup, BEFORE sled is opened.
///
/// **快照不在这里拍**：安排恢复与真正覆盖之间应用仍在运行，用户可能继续使用
/// 数小时；此刻的快照会漏掉这段窗口内新增的数据，而覆盖会把它删掉。保护快照
/// 改在启动期、覆盖前的那一刻拍（[`run_pending_restore`]），拿到的才是真正
/// 将被覆盖的当前库。
#[tauri::command]
pub fn restore_backup(backup_dir: String) -> Result<String, String> {
    let app_data = app_data_dir();
    // 数据仍在运行中的库内；先尽力落盘，确保重启时快照拿到的是最新状态。
    // （这不是快照，只是把已写入的数据持久化。）
    let db = crate::db::db()?;
    let _ = db.flush();
    schedule_restore_at(&app_data, &PathBuf::from(&backup_dir))
}

/// [`restore_backup`] 的可测核心：只校验并写 marker —— 不拍快照、不动数据。
pub(super) fn schedule_restore_at(app_data: &Path, backup_dir: &Path) -> Result<String, String> {
    // 恢复 × 迁移回滚的交叉会让应用此后每次启动都失败：先拒绝，再动任何数据。
    ensure_no_migration_pending_at(app_data)?;
    let src = validate_backup_dir(backup_dir, app_data)?;
    let marker = app_data.join(RESTORE_MARKER);
    std::fs::write(&marker, src.to_string_lossy().as_bytes())
        .map_err(|e| format!("写入恢复标记失败: {e}"))?;
    Ok(
        "恢复已安排，重启应用后自动完成（重启时会先为当前数据生成保护快照，再执行覆盖）"
            .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::common::{SLED_DB_DIR, SLED_EXPORT_FILE};
    use crate::commands::backup::test_util::*;
    /// v2 保护快照：DB **打开着**（文件被锁）也必须成功，且产物不含 `sled_db/`。
    /// 旧实现整目录复制，走到这里就是 `os error 33`。
    #[test]
    fn snapshot_before_restore_uses_v2_and_skips_locked_sled() {
        let tmp = TempDir::new("snapshot");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        std::fs::write(app_data.join("schema_version.txt"), b"7").expect("写标记");
        std::fs::write(app_data.join("note.txt"), b"hi").expect("写普通文件");

        let db = open_temp_sled(&app_data);
        db.open_tree("conversations")
            .expect("建树")
            .insert(b"c:1", b"hello")
            .expect("写 key");
        db.flush().expect("flush");

        let snap = snapshot_before_restore(&app_data, &db).expect("DB 打开时快照也必须成功");
        assert_eq!(snap.parent(), Some(tmp.path()), "快照必须在源目录之外");
        let name = snap.file_name().unwrap_or_default().to_string_lossy();
        assert!(
            name.starts_with("my-chat-backup-pre-restore-"),
            "实际命名: {name}"
        );
        assert!(
            snap.join(SLED_EXPORT_FILE).is_file(),
            "v2 快照必须带 sled 逻辑导出"
        );
        assert!(
            !snap.join(SLED_DB_DIR).exists(),
            "v2 快照不得含被锁的 sled_db 目录"
        );
        assert_eq!(
            std::fs::read_to_string(snap.join("schema_version.txt")).expect("读快照标记"),
            "7"
        );
        assert_eq!(
            std::fs::read_to_string(snap.join("note.txt")).expect("读快照文件"),
            "hi"
        );
        // 快照目录本身也应该能通过恢复校验
        assert!(validate_backup_dir(&snap, tmp.path()).is_ok());
        // 导出内容必须真的包含库里的键
        let export =
            crate::db::parse_export(&std::fs::read(snap.join(SLED_EXPORT_FILE)).expect("读导出"))
                .expect("导出应可解析");
        let found = export.iter().any(|(_, _, kvs)| {
            kvs.iter()
                .any(|kv| kv.len() == 2 && kv[1].as_slice() == b"hello")
        });
        assert!(found, "快照里的导出必须包含运行中写入的键值");
    }

    /// 安排恢复只写 marker：不得产生任何 pre-restore 快照。
    #[test]
    fn scheduling_restore_writes_marker_without_snapshot() {
        let tmp = TempDir::new("schedule-no-snapshot");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        std::fs::write(app_data.join("note.txt"), b"live").expect("写用户数据");

        let backup = make_backup(tmp.path(), "my-chat-backup-21", Some(SLED_EXPORT_FILE));
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");

        let msg = schedule_restore_at(&app_data, &backup).expect("安排恢复应成功");

        assert!(
            app_data.join(RESTORE_MARKER).is_file(),
            "安排恢复必须写待恢复标记"
        );
        // marker 存的是 `validate_backup_dir` 解析后的 canonical 路径
        // （Windows 上会带 `\\?\` 前缀，用于解掉符号链接/目录联接）。
        let canonical = std::fs::canonicalize(&backup).expect("canonicalize 备份路径");
        assert_eq!(
            std::fs::read_to_string(app_data.join(RESTORE_MARKER)).expect("读标记"),
            canonical.to_string_lossy(),
            "标记内容应是备份目录路径"
        );
        assert!(
            pre_restore_snapshots(tmp.path()).is_empty(),
            "安排恢复时不得拍快照（真正覆盖发生在下次启动）"
        );
        assert!(msg.contains("重启"), "提示应明确要求重启后执行: {msg}");
    }

    #[test]
    fn snapshot_name_uses_millisecond_timestamp() {
        let tmp = TempDir::new("snapshot-ms");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");

        let db = open_temp_sled(&app_data);
        let snap = snapshot_before_restore(&app_data, &db).expect("快照应成功");
        let name = snap.file_name().unwrap_or_default().to_string_lossy();
        let ts: u64 = name
            .trim_start_matches(PRE_RESTORE_PREFIX)
            .parse()
            .expect("快照名后缀应为纯数字时间戳");
        // 秒级时间戳当前约 1.7e9，毫秒级约 1.7e12；> 1e12 即证明粒度是毫秒。
        assert!(ts > 1_000_000_000_000, "快照名应使用毫秒时间戳: {name}");
    }

    // ── RS-18 WebDAV ─────────────────────────────────────

    #[test]
    fn prune_snapshots_keeps_newest_three_and_spares_normal_backups() {
        let tmp = TempDir::new("prune");
        for ts in 1..=5u64 {
            make_backup(
                tmp.path(),
                &format!("{PRE_RESTORE_PREFIX}{ts}"),
                Some("schema_version.txt"),
            );
        }
        let normal = make_backup(
            tmp.path(),
            "my-chat-backup-1700000000",
            Some("schema_version.txt"),
        );

        let removed = prune_snapshots(tmp.path(), PRE_RESTORE_KEEP);

        assert_eq!(removed, 2, "5 份快照只保留 3 份，应删除最旧 2 份");
        let mut left: Vec<String> = std::fs::read_dir(tmp.path())
            .expect("读临时目录")
            .flatten()
            .filter(|e| e.path().is_dir())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with(PRE_RESTORE_PREFIX))
            .collect();
        left.sort_unstable();
        assert_eq!(
            left,
            (3..=5)
                .map(|ts| format!("{PRE_RESTORE_PREFIX}{ts}"))
                .collect::<Vec<_>>(),
            "留下的必须是最新的 3 份"
        );
        assert!(normal.is_dir(), "普通备份不能被快照清理误删");
    }

    #[test]
    fn prune_snapshots_is_noop_when_at_or_below_limit() {
        let tmp = TempDir::new("prune-noop");
        for ts in 1..=3u64 {
            make_backup(
                tmp.path(),
                &format!("{PRE_RESTORE_PREFIX}{ts}"),
                Some("schema_version.txt"),
            );
        }
        assert_eq!(prune_snapshots(tmp.path(), PRE_RESTORE_KEEP), 0);
        assert_eq!(
            std::fs::read_dir(tmp.path())
                .expect("读临时目录")
                .flatten()
                .filter(|e| e
                    .file_name()
                    .to_string_lossy()
                    .starts_with(PRE_RESTORE_PREFIX))
                .count(),
            3
        );
    }
}
