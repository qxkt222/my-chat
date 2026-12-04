//! v1 / v2 备份的应用核心（可注入目录，便于单测）。

use super::common::{
    copy_dir_all, copy_dir_all_excluding, unix_millis, BACKUP_FORMAT_FILE, SLED_DB_DIR,
    SLED_EXPORT_FILE, VOLATILE_FILES,
};
use crate::db::SLED_IMPORT_PENDING;
use std::path::Path;

/// v1 恢复核心（可测）：先复制其余文件，再把旧 `sled_db` 整体换掉。
///
/// 旧实现直接整目录覆盖：备份里没有的旧段文件、旧 `conf` 会和恢复出来的库
/// 混在一起（T-046）。现在与 v2 一样先把旧库 rename 开，再复制备份的
/// `sled_db/`；复制失败则删掉半成品并把旧库 rename 回来，旧数据完好。
/// 易失文件与本机运行状态绑定，仍跳过、不覆盖。
pub(super) fn restore_v1_from(src: &Path, app_data: &Path) -> Result<(), String> {
    let parked = app_data.join(format!("{SLED_DB_DIR}.restore-old-{}", unix_millis()));
    restore_v1_with(src, app_data, &parked)
}

fn restore_v1_with(src: &Path, app_data: &Path, parked: &Path) -> Result<(), String> {
    let mut skip: Vec<&str> = vec![SLED_DB_DIR];
    skip.extend_from_slice(VOLATILE_FILES);
    copy_dir_all_excluding(src, app_data, &skip)?;

    let db_dir = app_data.join(SLED_DB_DIR);
    let had_db = db_dir.exists();
    if had_db {
        std::fs::rename(&db_dir, parked)
            .map_err(|e| format!("挪开旧库失败（现有数据未改动）: {e}"))?;
    }
    if let Err(e) = copy_dir_all(&src.join(SLED_DB_DIR), &db_dir) {
        let _ = std::fs::remove_dir_all(&db_dir);
        if had_db {
            let _ = std::fs::rename(parked, &db_dir);
        }
        return Err(format!("复制 v1 数据库失败，已恢复旧库: {e}"));
    }
    if had_db {
        let _ = std::fs::remove_dir_all(parked);
    }
    Ok(())
}

/// v2 恢复核心（可测：注入备份目录与应用数据目录）。
///
/// 顺序是安全性的核心（T-047）：
/// 1. 先解析导出 JSON —— 坏文件在**动旧库之前**就失败；
/// 2. 把旧 `sled_db` **rename** 开（同卷原子，不会拷到一半失败）—— 必须在
///    覆盖文件之前：这样 rename 失败时文件与 DB 都还是原样，「现有数据未改动」
///    才与事实一致。旧实现先覆盖文件再 rename，失败文案说未改动，实际文件
///    已经换了一半；
/// 3. 复制其余文件（跳过 `sled_db/` 与两个 v2 专用文件）；
/// 4. 写待导入文件；失败则把旧库 rename 回来并报告真实状态；
/// 5. 删除挪开的旧库。
///
/// 这里的删除是安全的：`sled::Db::import` 对已存在的 key 会 panic，所以导入目标
/// 必须是空库；删除发生在 DB 尚未打开的启动早期，且保护快照已先生成。
pub(super) fn restore_v2_from(src: &Path, app_data: &Path) -> Result<(), String> {
    let parked = app_data.join(format!("{SLED_DB_DIR}.restore-old-{}", unix_millis()));
    restore_v2_with(src, app_data, &parked)
}

fn restore_v2_with(src: &Path, app_data: &Path, parked: &Path) -> Result<(), String> {
    let export_bytes = std::fs::read(src.join(SLED_EXPORT_FILE))
        .map_err(|e| format!("读取 {SLED_EXPORT_FILE} 失败（未改动现有数据）: {e}"))?;
    crate::db::parse_export(&export_bytes)
        .map_err(|e| format!("备份内 sled 导出不可用，已中止恢复（未改动现有数据）: {e}"))?;

    let db_dir = app_data.join(SLED_DB_DIR);
    let had_db = db_dir.exists();
    if had_db {
        std::fs::rename(&db_dir, parked)
            .map_err(|e| format!("挪开旧库失败（现有数据未改动）: {e}"))?;
    }

    // 除 v2 专用文件外，还要跳过易失文件：备份里的旧日志/启动标记不该覆盖本机，
    // 待办标记被拷回更会触发循环恢复。
    let mut skip: Vec<&str> = vec![SLED_DB_DIR, SLED_EXPORT_FILE, BACKUP_FORMAT_FILE];
    skip.extend_from_slice(VOLATILE_FILES);
    if let Err(e) = copy_dir_all_excluding(src, app_data, &skip) {
        // 旧库还没被删、也没被新内容覆盖：rename 回来即可。
        if had_db {
            let _ = std::fs::rename(parked, &db_dir);
        }
        return Err(format!(
            "复制备份文件失败，已把旧数据库放回（已覆盖的文件可能来自本次备份）: {e}"
        ));
    }

    if let Err(e) = std::fs::write(app_data.join(SLED_IMPORT_PENDING), &export_bytes) {
        if had_db {
            let _ = std::fs::rename(parked, &db_dir);
        }
        return Err(format!("写待导入数据失败，已恢复旧库: {e}"));
    }
    if had_db {
        let _ = std::fs::remove_dir_all(parked);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::common::SLED_DB_DATA_FILE;
    use crate::commands::backup::test_util::*;
    /// v2 恢复：删旧库、挂待导入文件、不动格式标记。
    #[test]
    fn restore_v2_replaces_db_dir_and_stages_import() {
        let tmp = TempDir::new("v2-restore");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(app_data.join(SLED_DB_DIR)).expect("建旧库目录");
        std::fs::write(app_data.join(SLED_DB_DIR).join("old.bin"), b"old").expect("写旧库文件");

        let backup = tmp.child("my-chat-backup-9");
        std::fs::create_dir_all(&backup).expect("建备份目录");
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        std::fs::write(backup.join(BACKUP_FORMAT_FILE), b"2").expect("写格式标记");
        std::fs::write(backup.join("schema_version.txt"), b"9").expect("写 schema 标记");

        restore_v2_from(&backup, &app_data).expect("v2 恢复应成功");

        assert!(
            !app_data.join(SLED_DB_DIR).exists(),
            "旧库必须清空（否则 import 会撞已存在 key 触发 panic）"
        );
        assert!(
            app_data.join(SLED_IMPORT_PENDING).is_file(),
            "v2 恢复必须留下待导入文件"
        );
        assert_eq!(
            std::fs::read_to_string(app_data.join("schema_version.txt")).expect("读 schema 标记"),
            "9",
            "其余文件应复制过来"
        );
        assert!(
            !app_data.join(BACKUP_FORMAT_FILE).exists(),
            "备份格式标记不该进 app data"
        );
        assert!(
            !app_data.join(SLED_EXPORT_FILE).exists(),
            "导出文件应改名成待导入标记，而不是留在 app data 里"
        );
        // 没有残留的 .restore-old-* 目录
        let leftovers = std::fs::read_dir(&app_data)
            .expect("读 app data")
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("restore-old"))
            .count();
        assert_eq!(leftovers, 0, "挪开的旧库应被清理");
    }

    /// 坏导出文件：推进恢复前就必须失败，且现有数据一个字节都不能动。
    #[test]
    fn restore_v2_with_broken_export_leaves_data_untouched() {
        let tmp = TempDir::new("v2-broken");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(app_data.join(SLED_DB_DIR)).expect("建旧库目录");
        std::fs::write(app_data.join(SLED_DB_DIR).join("old.bin"), b"old").expect("写旧库文件");

        let backup = tmp.child("my-chat-backup-10");
        std::fs::create_dir_all(&backup).expect("建备份目录");
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"{not json").expect("写坏导出");

        let err = restore_v2_from(&backup, &app_data).expect_err("坏导出必须中止恢复");
        assert!(err.contains("无法解析"), "{err}");
        assert_eq!(
            std::fs::read(app_data.join(SLED_DB_DIR).join("old.bin")).expect("旧库应完好"),
            b"old"
        );
        assert!(
            !app_data.join(SLED_IMPORT_PENDING).exists(),
            "失败时不得留下待导入文件"
        );
    }

    /// T-047：rename 旧库失败必须发生在覆盖文件之前 —— 文件与 DB 都保持原样，
    /// 错误文案「未改动」才与事实一致。注入方式：预先占用 parked 目录名，
    /// 让 rename 的目标已存在（Windows/macOS 均失败）。
    #[test]
    fn restore_v2_rename_failure_leaves_files_and_db_untouched() {
        let tmp = TempDir::new("v2-rename-fail");
        let app_data = tmp.child("com.my-chat");
        let app_db = app_data.join(SLED_DB_DIR);
        std::fs::create_dir_all(&app_db).expect("建旧库");
        std::fs::write(app_db.join("old.bin"), b"old").expect("写旧库文件");
        std::fs::write(app_data.join("settings.json"), b"live").expect("写本机设置");

        let backup = tmp.child("my-chat-backup-17");
        std::fs::create_dir_all(&backup).expect("建备份目录");
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        std::fs::write(backup.join("settings.json"), b"backup").expect("写备份设置");

        // 占住 rename 目标（非空目录在 Windows/Unix 上都不能被 rename 覆盖）。
        let parked = app_data.join("sled_db.restore-old-fixed");
        std::fs::create_dir_all(parked.join("occupied")).expect("占位 parked");
        std::fs::write(parked.join("occupied").join("x"), b"x").expect("写占位文件");

        let err = restore_v2_with(&backup, &app_data, &parked).expect_err("rename 必须失败");
        assert!(err.contains("挪开旧库失败"), "错误应点名失败步骤: {err}");
        assert!(err.contains("未改动"), "错误应如实说明未改动: {err}");
        assert_eq!(
            std::fs::read(app_data.join("settings.json")).expect("读设置"),
            b"live",
            "rename 失败时文件不能被覆盖"
        );
        assert_eq!(
            std::fs::read(app_db.join("old.bin")).expect("旧库应完好"),
            b"old",
            "rename 失败时旧库必须原样"
        );
        assert!(
            !app_data.join(SLED_IMPORT_PENDING).exists(),
            "rename 失败时不得挂待导入文件"
        );
    }

    /// 回归：恢复把备份里的旧日志 / 启动标记 / 待办标记拷进 app data，
    /// 会覆盖本机现存的易失文件（实测：`chat_errors.log` mtime 倒退、日志丢失）。
    #[test]
    fn restore_v2_keeps_local_volatile_files() {
        let tmp = TempDir::new("v2-volatile");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        write_probe_files(&app_data, "live");

        let backup = tmp.child("my-chat-backup-11");
        std::fs::create_dir_all(&backup).expect("建备份目录");
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        write_probe_files(&backup, "backup");

        restore_v2_from(&backup, &app_data).expect("v2 恢复应成功");

        // 待导入标记由恢复流程自己重写，故不在「保持本机内容」之列。
        for name in VOLATILE_PROBE
            .iter()
            .copied()
            .filter(|n| *n != SLED_IMPORT_PENDING)
        {
            assert_eq!(
                std::fs::read_to_string(app_data.join(name)).expect("易失文件应仍在"),
                format!("live:{name}"),
                "{name} 被备份里的旧副本覆盖了"
            );
        }
        // 待导入标记由本次恢复自己写（内容是备份导出），不能沿用备份里的旧标记 —— 否则
        // 恢复完成后再启动会看到旧标记，形成「恢复 → 再恢复」循环。
        assert_eq!(
            std::fs::read_to_string(app_data.join(SLED_IMPORT_PENDING)).expect("待导入文件"),
            "[]",
            "待导入标记应由本次恢复重写"
        );
        assert_eq!(
            std::fs::read_to_string(app_data.join("settings.json")).expect("读 settings"),
            "backup:settings.json",
            "正常文件仍应被备份覆盖"
        );
    }

    /// v1 整目录复制走同一条排除清单：易失文件保留本机版本，普通文件被覆盖，
    /// `sled_db/`（v1 的数据库载体）照常整目录复制。
    #[test]
    fn restore_v1_keeps_local_volatile_files() {
        let tmp = TempDir::new("v1-volatile");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        write_probe_files(&app_data, "live");

        let backup = tmp.child("my-chat-backup-12");
        std::fs::create_dir_all(backup.join(SLED_DB_DIR)).expect("建备份 sled_db");
        std::fs::write(backup.join(SLED_DB_DIR).join("db"), b"v1-db").expect("写 sled_db/db");
        write_probe_files(&backup, "backup");

        restore_v1_from(&backup, &app_data).expect("v1 恢复应成功");

        for name in VOLATILE_PROBE {
            assert_eq!(
                std::fs::read_to_string(app_data.join(name)).expect("易失文件应仍在"),
                format!("live:{name}"),
                "{name} 被备份里的旧副本覆盖了"
            );
        }
        assert_eq!(
            std::fs::read_to_string(app_data.join("settings.json")).expect("读 settings"),
            "backup:settings.json",
            "正常文件仍应被备份覆盖"
        );
        assert_eq!(
            std::fs::read(app_data.join(SLED_DB_DIR).join("db")).expect("读 sled_db/db"),
            b"v1-db",
            "v1 的 sled_db 必须整目录恢复"
        );
    }

    /// T-046：在已有数据的库上恢复 v1 —— 旧库整体换掉，不能和恢复出来的
    /// 库混在一起；备份里没有的旧段文件必须消失。
    #[test]
    fn restore_v1_replaces_old_db_without_mixing_stale_segments() {
        let tmp = TempDir::new("v1-over-existing");
        let app_data = tmp.child("com.my-chat");
        let app_db = app_data.join(SLED_DB_DIR);
        std::fs::create_dir_all(&app_db).expect("建旧库");
        std::fs::write(app_db.join("old-segment.bin"), b"old-seg").expect("写旧段");
        std::fs::write(app_db.join("conf"), b"old-conf").expect("写旧 conf");
        std::fs::write(app_data.join("settings.json"), b"live").expect("写本机设置");

        let backup = tmp.child("my-chat-backup-13");
        let backup_db = backup.join(SLED_DB_DIR);
        std::fs::create_dir_all(&backup_db).expect("建备份库");
        std::fs::write(backup_db.join(SLED_DB_DATA_FILE), b"v1-db").expect("写备份 db");
        std::fs::write(backup_db.join("conf"), b"backup-conf").expect("写备份 conf");
        std::fs::write(backup.join("settings.json"), b"backup").expect("写备份设置");

        restore_v1_from(&backup, &app_data).expect("v1 恢复应成功");

        assert!(
            !app_db.join("old-segment.bin").exists(),
            "旧段文件不得与恢复库混在一起"
        );
        assert_eq!(
            std::fs::read(app_db.join(SLED_DB_DATA_FILE)).expect("读 db"),
            b"v1-db",
            "恢复库必须是备份内容"
        );
        assert_eq!(
            std::fs::read(app_db.join("conf")).expect("读 conf"),
            b"backup-conf",
            "旧 conf 必须被备份里的 conf 替换"
        );
        assert_eq!(
            std::fs::read(app_data.join("settings.json")).expect("读设置"),
            b"backup",
            "其余文件照常覆盖"
        );
        let leftovers = std::fs::read_dir(&app_data)
            .expect("读 app data")
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("restore-old"))
            .count();
        assert_eq!(leftovers, 0, "挪开的旧库应被清理");
    }

    /// T-046：v1 数据库复制失败时，旧库必须 rename 回来，用户数据完好。
    #[test]
    fn restore_v1_rolls_back_old_db_when_copy_fails() {
        let tmp = TempDir::new("v1-rollback");
        let app_data = tmp.child("com.my-chat");
        let app_db = app_data.join(SLED_DB_DIR);
        std::fs::create_dir_all(&app_db).expect("建旧库");
        std::fs::write(app_db.join("old-segment.bin"), b"old-seg").expect("写旧段");

        // 备份的 sled_db 是普通文件：rename 走完之后整目录复制必然失败。
        let backup = tmp.child("my-chat-backup-14");
        std::fs::create_dir_all(&backup).expect("建备份目录");
        std::fs::write(backup.join(SLED_DB_DIR), b"not a dir").expect("写占位文件");

        let err = restore_v1_from(&backup, &app_data).expect_err("复制失败必须上报");
        assert!(err.contains("已恢复旧库"), "错误应说明已回滚: {err}");
        assert_eq!(
            std::fs::read(app_db.join("old-segment.bin")).expect("旧库应完好"),
            b"old-seg",
            "失败时旧库必须 rename 回来"
        );
        let leftovers = std::fs::read_dir(&app_data)
            .expect("读 app data")
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("restore-old"))
            .count();
        assert_eq!(leftovers, 0, "回滚后不得留下 parked 目录");
    }
}
