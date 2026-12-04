// src/db/mod.rs :: pending (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use sled::Db;
use std::path::{Path, PathBuf};

use super::export::{
    ensure_db_empty, import_export_into, parse_export, SledExport, SLED_IMPORT_PENDING,
};

use super::instance::{db, DB_INSTANCE};

/// 启动错误日志文件名（`app_data/startup_error.log`）。
///
/// release 构建没有控制台，启动失败必须有**用户可读**的现场：本文件与
/// `main.rs` 的原生错误对话框共同承担可见反馈。
pub const STARTUP_ERROR_LOG: &str = "startup_error.log";

/// 把启动期错误追加到 `app_data/startup_error.log`（保留历史，便于排障）。
///
/// 写入失败只忽略 —— 不能让「日志写不进去」掩盖真正的启动错误。
pub fn append_startup_error(app_data: &Path, message: &str) {
    use std::io::Write;
    let line = format!("[{}] {message}\n", unix_millis());
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(app_data.join(STARTUP_ERROR_LOG))
    {
        let _ = f.write_all(line.as_bytes());
    }
}

pub(crate) fn unix_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

pub(crate) fn pending_path(db_dir: &Path) -> PathBuf {
    db_dir.with_file_name(SLED_IMPORT_PENDING)
}

/// 半成品库的隔离目录：与 `sled_db` 同级的 `sled_db.failed-<unix_ms>`。
///
/// **只隔离、不删除**：中断时的库可能仍含用户数据，留给人工抢救。
pub(crate) fn isolated_db_dir(db_dir: &Path) -> PathBuf {
    let name = db_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("sled_db");
    db_dir.with_file_name(format!("{name}.failed-{}", unix_millis()))
}

/// 启动时打开数据库并完成待导入（`DB_INSTANCE` 的唯一初始化入口）。
///
/// 顺序很关键：迁移要读库里的 schema 版本，所以导入必须先于 `run_migrations`。
///
/// 普通路径：库为空 → 导入 pending → 删除 pending。
///
/// 「非空库 + pending」= 上次导入中断（断电/被杀/磁盘满）留下的半成品：
/// 1. 把现有库目录整目录 rename 到 `sled_db.failed-<ms>`（隔离，**不删除**）；
/// 2. 重新打开空库并再次导入 pending，成功后删除 pending；
/// 3. 再次失败则删掉本次新建的半成品、把原库 rename 回原位，pending 原样保留，
///    并把可读原因（含 pending 路径）写进 `startup_error.log` 后返回 Err。
///
/// 因此最坏情况下磁盘状态仍是「原库 + pending」：下次启动会重试同一流程，
/// 即使 `DB_INSTANCE` 缓存了本次的 Err，也不会把用户卡在**不可恢复**状态。
pub(crate) fn open_db_with_pending_at(db_dir: &Path) -> Result<Db, String> {
    open_db_with_pending_using(db_dir, import_export_into)
}

/// [`open_db_with_pending_at`] 的可测核心：`import` 可注入，便于模拟重导失败。
pub(crate) fn open_db_with_pending_using(
    db_dir: &Path,
    import: impl Fn(&Db, SledExport) -> Result<(), String>,
) -> Result<Db, String> {
    std::fs::create_dir_all(db_dir)
        .map_err(|e| format!("创建数据库目录失败: {} ({e})", db_dir.display()))?;
    let db =
        sled::open(db_dir).map_err(|e| format!("打开数据库失败: {} ({e})", db_dir.display()))?;
    let pending = pending_path(db_dir);
    if !pending.exists() {
        return Ok(db);
    }
    let bytes = std::fs::read(&pending).map_err(|e| {
        format!(
            "读取待导入数据失败（文件已保留）: {} ({e})",
            pending.display()
        )
    })?;
    let export = parse_export(&bytes)
        .map_err(|e| format!("待导入数据不可用（文件保留在 {}）: {e}", pending.display()))?;
    // 空库：正常恢复路径（v2 restore 后的首次启动）。失败时 pending 保留，
    // 库可能只写了一半 —— 下次启动会走下面的隔离重导流程。
    if ensure_db_empty(&db).is_ok() {
        import(&db, export)?;
        remove_pending(&pending)?;
        return Ok(db);
    }
    recover_half_import(db_dir, db, &pending, export, &import)
}

pub(crate) fn remove_pending(pending: &Path) -> Result<(), String> {
    std::fs::remove_file(pending).map_err(|e| {
        format!(
            "导入成功但删除待导入文件失败: {} ({e})；请手动删除，否则下次启动会再次尝试导入",
            pending.display()
        )
    })
}

/// 「非空库 + pending」的恢复：隔离原库 → 空库重导。
///
/// 成功时保留隔离目录（不删用户数据）；失败时把原库换回原位。
/// 任何分支都不删除原库目录本身。
pub(crate) fn recover_half_import(
    db_dir: &Path,
    db: Db,
    pending: &Path,
    export: SledExport,
    import: &impl Fn(&Db, SledExport) -> Result<(), String>,
) -> Result<Db, String> {
    let app_data = db_dir.parent().unwrap_or(db_dir);
    let failed = isolated_db_dir(db_dir);
    // Windows 上库打开时目录被锁，rename 前必须先关闭句柄。
    drop(db);
    if let Err(e) = std::fs::rename(db_dir, &failed) {
        let msg = format!(
            "隔离半成品数据库失败（原库未改动，待导入文件保留在 {}）: {} -> {} ({e})",
            pending.display(),
            db_dir.display(),
            failed.display()
        );
        append_startup_error(app_data, &msg);
        return Err(msg);
    }

    let fresh = match sled::open(db_dir) {
        Ok(d) => d,
        Err(e) => {
            let restored = std::fs::rename(&failed, db_dir);
            let note = if restored.is_ok() {
                "原库已恢复".to_string()
            } else {
                format!(
                    "原库隔离目录保留在 {}（恢复失败，请手动改名回 {}）",
                    failed.display(),
                    db_dir.display()
                )
            };
            let msg = format!(
                "隔离后重新打开空库失败: {e}；{note}；待导入文件保留在 {}",
                pending.display()
            );
            append_startup_error(app_data, &msg);
            return Err(msg);
        }
    };

    match import(&fresh, export) {
        Ok(()) => {
            // 成功也要留痕：用户需要知道旧库被隔离到了哪里。
            append_startup_error(
                app_data,
                &format!(
                    "提示: 检测到半成品数据库，已隔离到 {} 并重新导入成功",
                    failed.display()
                ),
            );
            if let Err(e) = std::fs::remove_file(pending) {
                // 数据已经正确导入，不能因为删不掉 pending 就让应用起不来；
                // 下次启动会重复一次隔离导入，但不会丢数据。
                append_startup_error(
                    app_data,
                    &format!(
                        "警告: 半成品库已隔离到 {} 并重新导入成功，但删除待导入文件失败: {} ({e})",
                        failed.display(),
                        pending.display()
                    ),
                );
            }
            Ok(fresh)
        }
        Err(e) => {
            drop(fresh);
            // 新库是本次导入产生的半成品：删掉它才能把原库换回原位。
            if let Err(rm) = std::fs::remove_dir_all(db_dir) {
                let msg = format!(
                    "半成品库重新导入失败: {e}；原库隔离在 {}（未删除），新库残留于 {}（清理失败: {rm}）；待导入文件保留在 {}",
                    failed.display(),
                    db_dir.display(),
                    pending.display()
                );
                append_startup_error(app_data, &msg);
                return Err(msg);
            }
            let msg = match std::fs::rename(&failed, db_dir) {
                Ok(()) => format!(
                    "恢复待导入数据失败（原库已恢复，待导入文件保留在 {}）: {e}",
                    pending.display()
                ),
                Err(restore_err) => format!(
                    "恢复待导入数据失败: {e}；原库恢复失败，隔离目录保留在 {}（待导入文件保留在 {}）: {restore_err}",
                    failed.display(),
                    pending.display()
                ),
            };
            append_startup_error(app_data, &msg);
            Err(msg)
        }
    }
}
