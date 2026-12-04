//! 启动期恢复：覆盖前拍保护快照，再按 v1 / v2 格式应用备份。

use super::apply::{restore_v1_from, restore_v2_from};
use super::common::{app_data_dir, RESTORE_MARKER, SLED_DB_DIR, SLED_EXPORT_FILE};
use super::restore::{ensure_no_migration_pending_at, snapshot_before_restore};
use super::validate::validate_backup_dir;
use std::path::{Path, PathBuf};

/// Executed during startup BEFORE the sled database is opened: if a restore
/// marker exists, snapshot the CURRENT data, then apply the marked backup to
/// the app data dir, then remove the marker.
///
/// - v2 备份（有 `sled_db.export.json`）：其余文件照抄，旧 `sled_db` 清空，
///   导出文件改名成待导入标记 —— 由 `db` 的启动导入流程在 sled 打开后导入。
/// - v1 备份（`sled_db/db` 存在、无 `sled_db.export.json`）：整目录复制，
///   此时文件未被锁，安全。
///
/// marker 本身可被第三方改写，所以启动时**重新校验**一次（RS-08），
/// 不信任写入时刻的检查结果。
///
/// 保护快照也在这里拍：[`snapshot_before_pending_restore`]。用户点「恢复」只写
/// marker；从那一刻到真正覆盖之间应用仍可继续使用，这段窗口内新增的数据只有
/// 覆盖前的最后一刻才完整。快照失败即中止并保留 marker —— 没有回滚点绝不覆盖。
pub fn run_pending_restore() -> Result<(), String> {
    run_pending_restore_at(&app_data_dir())
}

/// 启动期、真正覆盖之前，为**当前**数据拍保护快照。
///
/// 此时全局 DB 尚未打开（`db::db()` 不可用），所以这里临时 `sled::open` 当前
/// `sled_db` 做 v2 逻辑导出，随后立刻 drop：Windows 上句柄不释放，下一步
/// `restore_v2_from` rename 旧库必然失败。导出前 flush，保证快照是最新状态。
///
/// 任何失败都向上返回，调用方中止恢复并保留 marker（RS-08：没有退路就不动数据）。
fn snapshot_before_pending_restore(app_data: &Path) -> Result<PathBuf, String> {
    let db_dir = app_data.join(SLED_DB_DIR);
    let db = sled::open(&db_dir).map_err(|e| {
        format!(
            "恢复前快照失败：无法打开当前数据库 {} 以生成保护快照（{e}）；\
             已中止恢复，当前数据未改动，待恢复标记已保留，修正后重启会重试",
            db_dir.display()
        )
    })?;
    // Best-effort flush：快照里应是落盘后的最新状态。
    let _ = db.flush();
    let snapshot = snapshot_before_restore(app_data, &db)
        .map_err(|e| format!("{e}；当前数据未改动，待恢复标记已保留，修正后重启会重试"))?;
    // 必须在 restore_v2_from rename 旧库之前关闭句柄。
    drop(db);
    Ok(snapshot)
}

/// [`run_pending_restore`] 的可测核心（`app_data` 注入，便于临时目录单测）。
///
/// 若同时存在迁移回滚标记，则**推迟**本次恢复并返回 Err：标记保留，
/// 待 `run_pending_migration_rollback` 清掉迁移标记后的下一次启动再执行。
fn run_pending_restore_at(app_data: &Path) -> Result<(), String> {
    let marker = app_data.join(RESTORE_MARKER);
    if !marker.exists() {
        return Ok(());
    }
    ensure_no_migration_pending_at(app_data)?;
    let src = PathBuf::from(std::fs::read_to_string(&marker).unwrap_or_default());
    let src = match validate_backup_dir(&src, app_data) {
        Ok(p) => p,
        Err(e) => {
            // Broken/tampered marker — drop it so we don't retry forever
            let _ = std::fs::remove_file(&marker);
            return Err(format!("{e}；待恢复标记已取消"));
        }
    };
    // 覆盖前先为「当前」数据留退路：安排恢复之后新增的数据也在这里面。
    // 失败则整个恢复中止（marker 保留），绝不无快照覆盖。
    snapshot_before_pending_restore(app_data)?;
    if src.join(SLED_EXPORT_FILE).is_file() {
        // v2：sled 部分是逻辑导出，必须先把旧库清空再挂上待导入文件。
        restore_v2_from(&src, app_data)?;
    } else {
        // v1：整目录复制（含 `sled_db/`）。此刻 DB 尚未打开，文件没被锁，安全。
        // 走到这里说明 `validate_backup_dir` 已确认 `sled_db/db` 存在 —— 不存在
        // 的半成品在上面就被拒了，不会出现「只覆盖 conf、不覆盖 db」的空操作。
        restore_v1_from(&src, app_data)?;
    }
    let _ = std::fs::remove_file(&marker);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::common::MIGRATION_MARKER;
    use crate::commands::backup::restore::schedule_restore_at;
    use crate::commands::backup::test_util::*;
    use crate::db::SLED_IMPORT_PENDING;
    /// restore × migration rollback 交叉：`migration_pending.txt` 存在时不得执行已排队的
    /// 恢复，否则 rollback 会把旧库装回，与 pending 组成「非空库 + pending」永久失败。
    #[test]
    fn pending_restore_is_refused_while_migration_pending_exists() {
        let tmp = TempDir::new("restore-migration-cross");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(app_data.join(SLED_DB_DIR)).expect("建旧库目录");
        std::fs::write(app_data.join(SLED_DB_DIR).join("old.bin"), b"old").expect("写旧库文件");
        std::fs::write(app_data.join(MIGRATION_MARKER), b"snapshot").expect("写迁移标记");

        let backup = make_backup(tmp.path(), "my-chat-backup-15", Some(SLED_EXPORT_FILE));
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        std::fs::write(
            app_data.join(RESTORE_MARKER),
            backup.to_string_lossy().as_bytes(),
        )
        .expect("写恢复标记");

        let err = run_pending_restore_at(&app_data).expect_err("迁移标记存在时必须拒绝恢复");
        assert!(err.contains(MIGRATION_MARKER), "错误应点名交叉标记: {err}");
        assert!(
            app_data.join(RESTORE_MARKER).exists(),
            "拒绝时必须保留恢复标记，等回滚完成后的下次启动再执行"
        );
        assert!(
            !app_data.join(SLED_IMPORT_PENDING).exists(),
            "拒绝时不得产生待导入文件"
        );
        assert_eq!(
            std::fs::read(app_data.join(SLED_DB_DIR).join("old.bin")).expect("旧库应完好"),
            b"old",
            "拒绝时不得改动现有数据库"
        );
    }

    /// 没有交叉标记时，启动恢复的正常流程语义不变（v2 清旧库、挂 pending、删 marker）。
    #[test]
    fn pending_restore_still_runs_without_migration_marker() {
        let tmp = TempDir::new("restore-normal");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(app_data.join(SLED_DB_DIR)).expect("建旧库目录");
        std::fs::write(app_data.join(SLED_DB_DIR).join("old.bin"), b"old").expect("写旧库文件");

        let backup = make_backup(tmp.path(), "my-chat-backup-16", Some(SLED_EXPORT_FILE));
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        std::fs::write(
            app_data.join(RESTORE_MARKER),
            backup.to_string_lossy().as_bytes(),
        )
        .expect("写恢复标记");

        run_pending_restore_at(&app_data).expect("无交叉标记时恢复应执行");

        assert!(
            !app_data.join(RESTORE_MARKER).exists(),
            "恢复成功后应删除标记"
        );
        assert_eq!(
            std::fs::read_to_string(app_data.join(SLED_IMPORT_PENDING)).expect("读待导入文件"),
            "[]",
            "v2 恢复应挂上待导入文件"
        );
        assert!(
            !app_data.join(SLED_DB_DIR).exists(),
            "v2 恢复应清空旧库，等待下次启动导入"
        );
    }

    // ── T-006：恢复前快照的时机 ─────────────────────────────
    //
    // 「安排恢复」与「真正覆盖」之间应用仍可继续使用（窗口可长达数小时）。
    // 快照必须在启动期、覆盖之前拍，才能覆盖这段窗口内新增的数据。

    /// 启动执行恢复前才拍快照，且快照必须是「当前」库：
    /// 安排恢复之后新增的数据也在里面，不会被无回滚点地覆盖。
    #[test]
    fn pending_restore_snapshots_current_db_before_overwrite() {
        let tmp = TempDir::new("pending-snapshot-current");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");

        // 安排恢复之前已有的数据
        {
            let db = open_temp_sled(&app_data);
            db.open_tree("conversations")
                .expect("建树")
                .insert(b"c:1", b"before")
                .expect("写 key");
            db.flush().expect("flush");
        }

        let backup = make_backup(tmp.path(), "my-chat-backup-22", Some(SLED_EXPORT_FILE));
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        schedule_restore_at(&app_data, &backup).expect("安排恢复应成功");
        assert!(
            pre_restore_snapshots(tmp.path()).is_empty(),
            "安排恢复时不得拍快照"
        );

        // 安排恢复之后、重启覆盖之前继续使用产生的数据
        {
            let db = open_temp_sled(&app_data);
            db.open_tree("conversations")
                .expect("建树")
                .insert(b"c:2", b"after")
                .expect("写 key");
            db.flush().expect("flush");
        }

        run_pending_restore_at(&app_data).expect("启动时应执行恢复");

        let snapshots = pre_restore_snapshots(tmp.path());
        assert_eq!(snapshots.len(), 1, "启动执行恢复应恰好产生一份保护快照");
        let snap = &snapshots[0];
        let export = crate::db::parse_export(
            &std::fs::read(snap.join(SLED_EXPORT_FILE)).expect("读快照导出"),
        )
        .expect("快照导出应可解析");
        let check_root = TempDir::new("pending-snapshot-check");
        let check_db = sled::open(check_root.child("sled_db")).expect("打开校验库");
        crate::db::import_export_into(&check_db, export).expect("快照应能导入空库");
        let tree = check_db.open_tree("conversations").expect("建树");
        assert_eq!(
            tree.get(b"c:1").expect("读 key").as_deref(),
            Some(&b"before"[..]),
            "快照应包含安排恢复之前的数据"
        );
        assert_eq!(
            tree.get(b"c:2").expect("读 key").as_deref(),
            Some(&b"after"[..]),
            "快照必须包含安排恢复之后新增的数据（它才是真正会被覆盖的当前库）"
        );
        drop(tree);
        drop(check_db);

        assert!(
            !app_data.join(RESTORE_MARKER).exists(),
            "恢复成功后应删除标记"
        );
    }

    /// 快照失败必须中止恢复：原库/文件不动、marker 保留、不挂待导入文件。
    /// 宁可恢复不了，也不能在没有回滚点的情况下覆盖。
    #[test]
    fn pending_restore_aborts_when_snapshot_fails() {
        let tmp = TempDir::new("pending-snapshot-fail");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        std::fs::write(app_data.join("note.txt"), b"live").expect("写用户文件");
        // 把 sled_db 做成普通文件：快照前「临时打开当前库做逻辑导出」必然失败。
        std::fs::write(app_data.join(SLED_DB_DIR), b"not a db dir").expect("写占位文件");

        let backup = make_backup(tmp.path(), "my-chat-backup-23", Some(SLED_EXPORT_FILE));
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        schedule_restore_at(&app_data, &backup).expect("安排恢复应成功");

        let err = run_pending_restore_at(&app_data).expect_err("快照失败必须中止恢复");
        assert!(err.contains("快照"), "错误应点名快照步骤: {err}");
        assert!(
            err.contains("标记已保留"),
            "错误应告知 marker 已保留、下次启动会重试: {err}"
        );

        assert_eq!(
            std::fs::read(app_data.join("note.txt")).expect("读用户文件"),
            b"live",
            "中止时现有用户数据必须未动"
        );
        assert_eq!(
            std::fs::read(app_data.join(SLED_DB_DIR)).expect("读占位文件"),
            b"not a db dir",
            "中止时现有数据库位置必须未动"
        );
        assert!(
            app_data.join(RESTORE_MARKER).is_file(),
            "失败时必须保留 marker 以便下次启动重试"
        );
        assert!(
            !app_data.join(SLED_IMPORT_PENDING).exists(),
            "中止时不得挂待导入文件"
        );
        assert!(
            pre_restore_snapshots(tmp.path()).is_empty(),
            "失败的快照不得留下半截目录"
        );
    }
}
