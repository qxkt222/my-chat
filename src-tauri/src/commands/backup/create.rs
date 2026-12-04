//! 备份创建：目标校验、原子占位与 v2 备份落盘。

use super::common::{
    app_data_dir, copy_dir_all_excluding, resolve_app_data, unix_secs, BACKUP_FORMAT_FILE,
    BACKUP_FORMAT_V2, BACKUP_PREFIX, SLED_DB_DIR, SLED_EXPORT_FILE,
};
use std::path::{Path, PathBuf};

/// Create a full snapshot of the app data dir into `dest_dir\my-chat-backup-<unix>`
///
/// `dest_dir` 必须真实存在，且不能是应用数据目录或其子孙（T-043）：旧实现
/// 不做校验，用户选中 `%APPDATA%/com.my-chat` 后备份会把备份目录再拷进源
/// 目录，自我递归复制直到路径超长/磁盘写满。同一秒内的多次备份用序号后缀
/// 区分，每份备份由 [`create_backup_from`] 原子占位（T-044）。
#[tauri::command]
pub fn create_backup(dest_dir: String) -> Result<String, String> {
    create_backup_at(&PathBuf::from(&dest_dir), &app_data_dir())
}

/// [`create_backup`] 的可测核心：校验目标目录并生成唯一的备份目录名。
fn create_backup_at(dest_dir: &Path, app_data: &Path) -> Result<String, String> {
    let dest_root = validate_backup_dest(dest_dir, app_data)?;
    let dest = unique_backup_dest(&dest_root, unix_secs());
    // 运行中也能备份：sled 部分走逻辑导出，不碰被锁的物理文件。
    let db = crate::db::db()?;
    create_backup_from(db, app_data, &dest)?;
    Ok(dest.to_string_lossy().to_string())
}

/// 校验备份目标目录：必须真实存在、是目录，且不在应用数据目录内部。
///
/// canonicalize 顺带解掉 `..`、符号链接与目录联接，比较基于解析后的真实
/// 路径 —— 否则 `dest/../com.my-chat` 这类写法能绕过检查。
fn validate_backup_dest(dest_dir: &Path, app_data: &Path) -> Result<PathBuf, String> {
    let canonical = std::fs::canonicalize(dest_dir).map_err(|e| {
        format!(
            "备份目标目录不存在或不可访问: {} ({e})；请选择一个已存在的目录",
            dest_dir.display()
        )
    })?;
    if !canonical.is_dir() {
        return Err(format!("备份目标是文件而不是目录: {}", canonical.display()));
    }
    if let Some(app) = resolve_app_data(app_data) {
        // 逐组件前缀比较：目标在 app data 内部（含自身）都会自我递归。
        if canonical == app || canonical.starts_with(&app) {
            return Err(format!(
                "拒绝备份：不能把备份写进应用数据目录或其子目录（{}）。\
                 那会把备份目录再拷进源目录，自我递归直到磁盘写满；请改选其它目录",
                canonical.display()
            ));
        }
    }
    Ok(canonical)
}

/// 选一个尚未占用的备份目录名：`my-chat-backup-<secs>`，同秒冲突追加
/// `-2`、`-3`…。
///
/// 这里只是选名字；真正的占位由 [`create_backup_from`] 的 `create_dir`
/// 原子完成。并发下两个调用可能选中同一名字，后者会得到「目标目录已存在」
/// 而不会覆盖已有备份。
fn unique_backup_dest(root: &Path, secs: u64) -> PathBuf {
    let base = format!("{BACKUP_PREFIX}{secs}");
    let mut candidate = root.join(&base);
    let mut seq = 2u32;
    while candidate.exists() {
        candidate = root.join(format!("{base}-{seq}"));
        seq += 1;
    }
    candidate
}

/// v2 备份核心（可测：注入 db 与目录，不依赖真实 `APPDATA`）。
///
/// 产物结构：
/// ```text
/// my-chat-backup-<unix>/
///   backup_format.txt      # "2"（v1 无此文件）
///   sled_db.export.json    # sled 逻辑导出
///   <其余 app data 文件>     # 不含 sled_db/
/// ```
///
/// 失败即**整目录删除**：半截备份比没有备份更危险 —— 它看起来像一个可恢复目录，
/// 但可能缺 `sled_db.export.json`，恢复后就是空库。
///
/// 只有**本次原子创建出来**的目录才会在失败时删除：`dest` 已存在（同秒撞名、
/// 或调用方指向一份已有备份）时直接拒绝，绝不往已有备份里合并文件，也绝不
/// 在失败时删掉别人的目录（T-044）。
pub fn create_backup_from(db: &sled::Db, app_dir: &Path, dest: &Path) -> Result<(), String> {
    claim_and_run(dest, |dest| write_backup_v2(db, app_dir, dest))
}

/// 原子占位 + 失败清理的核心：只有本次 `create_dir` 成功的目录才允许删除。
fn claim_and_run(dest: &Path, run: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
    if let Err(e) = std::fs::create_dir(dest) {
        return Err(format!(
            "备份目标目录已存在或无法创建，拒绝覆盖: {} ({e})",
            dest.display()
        ));
    }
    let result = run(dest);
    if result.is_err() {
        discard_partial_backup(dest);
    }
    result
}

fn write_backup_v2(db: &sled::Db, app_dir: &Path, dest: &Path) -> Result<(), String> {
    copy_dir_all_excluding(app_dir, dest, &[SLED_DB_DIR])?;
    let export = crate::db::export_all(db);
    let json = serde_json::to_vec(&export).map_err(|e| format!("序列化 sled 导出失败: {e}"))?;
    std::fs::write(dest.join(SLED_EXPORT_FILE), json)
        .map_err(|e| format!("写 {SLED_EXPORT_FILE}: {e}"))?;
    // 格式标记最后写：它存在即代表本次备份已完整落盘。
    std::fs::write(dest.join(BACKUP_FORMAT_FILE), BACKUP_FORMAT_V2)
        .map_err(|e| format!("写 {BACKUP_FORMAT_FILE}: {e}"))?;
    Ok(())
}

/// best-effort 删除半截备份目录。删不掉只记日志（原始错误更值得上报）。
fn discard_partial_backup(dest: &Path) {
    if let Err(e) = std::fs::remove_dir_all(dest) {
        // 从未创建过（例如复制第一步就失败）不算问题，不刷日志。
        if dest.exists() {
            crate::commands::chat::log_chat_error(&format!(
                "清理失败的备份目录失败（已忽略）: {} ({e})",
                dest.display()
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::common::{backup_ts_from_name, copy_dir_all, SLED_DB_DATA_FILE};
    use crate::commands::backup::restore::snapshot_before_restore;
    use crate::commands::backup::test_util::*;
    use crate::commands::backup::validate::validate_backup_dir;
    /// RED 探针：证明「运行中的 sled 目录整目录复制」在本机确实失败。
    /// 这正是必须改用 `export()` 逻辑导出的原因（os error 33）。
    #[test]
    fn whole_dir_copy_of_running_sled_fails_with_lock_error() {
        let tmp = TempDir::new("lock-probe");
        let app = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app).expect("建 app data");
        let db = sled::open(app.join("sled_db")).expect("打开临时 sled");
        db.open_tree("t")
            .expect("建树")
            .insert(b"k", b"v")
            .expect("写 key");
        db.flush().expect("flush");

        let err = copy_dir_all(&app.join("sled_db"), &tmp.child("copy"))
            .expect_err("运行中的 sled 目录整目录复制必须失败（否则本 bug 不存在）");
        eprintln!("实测锁错误: {err}");
        drop(db);
    }

    // ── T-043 / T-044 备份目标与命名 ───────────────────────

    /// 选中应用数据目录或其子目录必须拒绝：否则备份会拷进源目录自我递归。
    #[test]
    fn backup_dest_rejects_app_data_and_its_subdirs() {
        let tmp = TempDir::new("dest-guard");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(app_data.join("conversations")).expect("建 app data");
        let outside = tmp.child("backups");
        std::fs::create_dir_all(&outside).expect("建外部目录");

        let err = validate_backup_dest(&app_data, &app_data).expect_err("应用数据目录自身必须拒绝");
        assert!(err.contains("拒绝备份"), "错误应明确拒绝: {err}");
        assert!(err.contains("自我递归"), "错误应说明递归风险: {err}");

        let err = validate_backup_dest(&app_data.join("conversations"), &app_data)
            .expect_err("应用数据子目录必须拒绝");
        assert!(err.contains("拒绝备份"), "错误应明确拒绝: {err}");

        assert_eq!(
            validate_backup_dest(&outside, &app_data).expect("外部目录应通过"),
            std::fs::canonicalize(&outside).expect("canonicalize")
        );
    }

    /// 同秒两次备份：第二次自动加 `-2` 序号，第一份保持完整。
    #[test]
    fn same_second_backups_get_unique_suffix_and_first_survives() {
        let tmp = TempDir::new("same-second");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        std::fs::write(app_data.join("note.txt"), b"live").expect("写文件");
        let db = open_temp_sled(&app_data);

        let first = unique_backup_dest(tmp.path(), 1_700_000_000);
        assert_eq!(
            first.file_name().unwrap_or_default().to_string_lossy(),
            "my-chat-backup-1700000000"
        );
        create_backup_from(&db, &app_data, &first).expect("第一份备份应成功");

        let second = unique_backup_dest(tmp.path(), 1_700_000_000);
        assert_eq!(
            second.file_name().unwrap_or_default().to_string_lossy(),
            "my-chat-backup-1700000000-2",
            "同秒第二份备份必须加序号"
        );
        create_backup_from(&db, &app_data, &second).expect("同秒第二份备份应成功");

        assert!(first.is_dir() && second.is_dir(), "两份备份都必须存在");
        assert!(first.join(SLED_EXPORT_FILE).is_file(), "第一份必须完整保留");
        assert!(second.join(SLED_EXPORT_FILE).is_file(), "第二份也必须完整");
        assert_eq!(
            backup_ts_from_name(&first.file_name().unwrap_or_default().to_string_lossy()),
            1_700_000_000
        );
        assert_eq!(
            backup_ts_from_name(&second.file_name().unwrap_or_default().to_string_lossy()),
            1_700_000_000,
            "带序号后缀的备份仍应解析出同一秒时间戳"
        );
    }

    /// 目标目录已存在时拒绝覆盖，且失败清理绝不删已有目录（T-044）。
    #[test]
    fn backup_refuses_existing_dest_without_deleting_it() {
        let tmp = TempDir::new("dest-exists");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        std::fs::write(app_data.join("note.txt"), b"live").expect("写文件");
        let db = open_temp_sled(&app_data);

        // 模拟上一份成功备份恰好占用了这个名字
        let dest = tmp.child("my-chat-backup-1700000000");
        std::fs::create_dir_all(&dest).expect("建已有备份");
        std::fs::write(dest.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        std::fs::write(dest.join("sentinel.txt"), b"keep").expect("写哨兵文件");

        let err = create_backup_from(&db, &app_data, &dest)
            .expect_err("已存在的目标目录必须拒绝，不能覆盖");
        assert!(err.contains("已存在"), "错误应说明撞名: {err}");
        assert!(
            dest.join("sentinel.txt").is_file(),
            "已有备份里的文件绝不能被删除"
        );
        assert!(
            dest.join(SLED_EXPORT_FILE).is_file(),
            "已有备份必须原样保留"
        );
    }

    /// sled 0.34 的物理布局：默认树的 `db` 文件直接落在 `sled_db/` 根下，
    /// `conf` 与 `blobs/` 先于它出现。v1 判据必须与这个真实布局一致。
    #[test]
    fn sled_layout_has_db_file_at_root() {
        let tmp = TempDir::new("sled-layout");
        let app = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app).expect("建 app data");
        let db = open_temp_sled(&app);
        db.flush().expect("flush");
        let entries: Vec<String> = std::fs::read_dir(app.join(SLED_DB_DIR))
            .expect("读 sled_db")
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        eprintln!("sled_db 实际布局: {entries:?}");
        assert!(
            app.join(SLED_DB_DIR).join(SLED_DB_DATA_FILE).is_file(),
            "sled 0.34 应在 sled_db/ 下产生 {SLED_DB_DATA_FILE} 文件，实际: {entries:?}"
        );
        drop(db);
    }

    /// `create_backup_from`：DB 打开着也能备份；产物含导出、不含 `sled_db/`。
    #[test]
    fn create_backup_from_works_with_open_db() {
        let tmp = TempDir::new("v2-backup");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(app_data.join("conversations")).expect("建目录");
        std::fs::write(app_data.join("schema_version.txt"), b"3").expect("写标记");
        std::fs::write(app_data.join("conversations").join("c.json"), b"{}").expect("写文件");

        let db = open_temp_sled(&app_data);
        db.open_tree("conversations")
            .expect("建树")
            .insert(b"c:1", b"hello")
            .expect("写 key");
        db.flush().expect("flush");

        let dest = tmp.child("my-chat-backup-1700000000");
        create_backup_from(&db, &app_data, &dest).expect("运行中的 DB 必须能备份");

        assert!(dest.join(SLED_EXPORT_FILE).is_file(), "必须写 sled 导出");
        assert!(
            !dest.join(SLED_DB_DIR).exists(),
            "备份不得包含被锁的 sled_db 目录"
        );
        assert_eq!(
            std::fs::read_to_string(dest.join(BACKUP_FORMAT_FILE)).expect("读格式标记"),
            BACKUP_FORMAT_V2
        );
        assert_eq!(
            std::fs::read_to_string(dest.join("schema_version.txt")).expect("读 schema 标记"),
            "3"
        );
        assert!(
            dest.join("conversations").join("c.json").is_file(),
            "其余文件应照常复制"
        );
        // 产物本身就是一个合法备份
        assert!(validate_backup_dir(&dest, tmp.path()).is_ok());
    }

    /// 备份中途失败不得留下半截目录（它会看起来像一个可恢复的备份）。
    ///
    /// 用真实 IO 错误注入：源目录不存在，`copy_dir_all_excluding` 在目录已
    /// 原子创建之后失败 —— 半截 dest 必须被整棵删除。
    #[test]
    fn failed_backup_leaves_no_partial_directory() {
        let tmp = TempDir::new("v2-cleanup");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");

        let db = open_temp_sled(&app_data);
        db.open_tree("t")
            .expect("建树")
            .insert(b"k", b"v")
            .expect("写 key");
        db.flush().expect("flush");

        let dest = tmp.child("my-chat-backup-1700000001");
        let missing_source = tmp.child("missing-source");
        let err =
            create_backup_from(&db, &missing_source, &dest).expect_err("源目录不存在必须失败");
        assert!(err.contains("Not a dir"), "错误应指向失败步骤: {err}");
        assert!(
            !dest.exists(),
            "失败后必须删除半截备份目录: {}",
            dest.display()
        );
    }

    /// T-044：复制已经开始（dest 里已有半截文件）后失败，也只清本次目录。
    #[test]
    fn failed_claimed_backup_is_fully_discarded() {
        let tmp = TempDir::new("claim-cleanup");
        let dest = tmp.child("my-chat-backup-1700000002");

        let err = claim_and_run(&dest, |dest| {
            std::fs::write(dest.join("copied.bin"), b"partial").expect("写半截文件");
            Err("注入失败".to_string())
        })
        .expect_err("注入错误必须上报");

        assert!(err.contains("注入失败"), "{err}");
        assert!(!dest.exists(), "本次创建的半截目录必须整棵删除");
    }

    /// T-044：目标目录已存在时连闭包都不能执行，更不会删除已有内容。
    #[test]
    fn claim_refuses_existing_dir_without_running() {
        let tmp = TempDir::new("claim-existing");
        let dest = tmp.child("my-chat-backup-1700000003");
        std::fs::create_dir_all(&dest).expect("建已有目录");
        std::fs::write(dest.join("sentinel.txt"), b"keep").expect("写哨兵");

        let err = claim_and_run(&dest, |_| panic!("目标已存在时不得执行写入"))
            .expect_err("已存在的目录必须拒绝");
        assert!(err.contains("已存在"), "{err}");
        assert!(
            dest.join("sentinel.txt").is_file(),
            "已有目录内容绝不能被删除"
        );
    }

    /// 恢复前快照的导出必须能原样导入空库（端到端：备份 → 导入）。
    #[test]
    fn snapshot_export_can_be_imported_into_empty_db() {
        let tmp = TempDir::new("snapshot-import");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");

        let src = open_temp_sled(&app_data);
        src.open_tree("conversations")
            .expect("建树")
            .insert(b"c:1", b"hello")
            .expect("写 key");
        src.flush().expect("flush");

        let snap = snapshot_before_restore(&app_data, &src).expect("快照应成功");
        let export =
            crate::db::parse_export(&std::fs::read(snap.join(SLED_EXPORT_FILE)).expect("读导出"))
                .expect("导出应可解析");

        let other = TempDir::new("snapshot-import-dst");
        let dst_dir = other.child("sled_db");
        let dst = sled::open(&dst_dir).expect("打开目标库");
        crate::db::import_export_into(&dst, export).expect("导入空库应成功");
        assert_eq!(
            dst.open_tree("conversations")
                .expect("建树")
                .get(b"c:1")
                .expect("读 key")
                .as_deref(),
            Some(&b"hello"[..])
        );
    }
}
