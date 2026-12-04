//! 备份子模块共享的常量与文件系统工具。

use crate::db::{SLED_IMPORT_PENDING, STARTUP_ERROR_LOG};
use std::path::{Path, PathBuf};

/// 本地备份目录的固定前缀（create/list/restore 共用）。
pub(super) const BACKUP_PREFIX: &str = "my-chat-backup-";
/// 恢复前自动生成的安全快照前缀。它同样以 `BACKUP_PREFIX` 开头，因此也可以
/// 作为一个普通备份被再次恢复。
pub(super) const PRE_RESTORE_PREFIX: &str = "my-chat-backup-pre-restore-";
/// 恢复前保护性快照只保留最近这么多份，更旧的自动清理。
pub(super) const PRE_RESTORE_KEEP: usize = 3;
/// `WebDAV` 单次上传的总量上限（2 GiB）。
pub(super) const MAX_UPLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// `WebDAV` 单文件上限（1 GiB）。
///
/// 与总量上限分开限制（T-049）：改成流式 body 后内存不再是瓶颈，但一个超大
/// 文件仍会长时间独占一次 PUT、失败重传成本也高，因此保留明确上限。
pub(super) const MAX_SINGLE_FILE_BYTES: u64 = 1024 * 1024 * 1024;
/// 目录扫描的最大递归深度。正常备份远低于它，用于给异常目录树兜底（T-050）。
pub(super) const MAX_SCAN_DEPTH: usize = 64;
/// v1（旧格式）备份必须齐全的关键目录。
///
/// 旧版 `create_backup` 整目录复制时按 `read_dir` 顺序拷贝，被 sled 文件锁
/// 打断的半成品可能已经拷到 `sled_db/db`、却还没拷到 `characters/`、
/// `presets/`。只凭 `sled_db/db` 会把这种备份当成完整备份恢复，用户数据
/// 静默缺失（T-045）。
pub(super) const V1_REQUIRED_DIRS: &[&str] = &["characters", "presets"];

// ── 备份格式 v2 ──────────────────────────────────────────
//
// v1 = 整棵 app data 目录复制（含 `sled_db/`）。问题：应用运行中 sled 对
// `sled_db` 内的文件持有字节范围锁，`std::fs::copy` 必然
// `os error 33（另一个程序已锁定文件的一部分）`。用户实测点「立即备份」即失败。
//
// v2 = 其余文件照旧复制，**跳过 `sled_db/`**，改用 `sled::Db::export()` 的逻辑导出
// 落成 JSON。恢复时把该 JSON 放成待导入文件，下次启动在 sled 打开后、迁移前导入空库。

/// v2 备份根目录里的格式标记，内容为 [`BACKUP_FORMAT_V2`]。
/// v1 备份没有这个文件（但有 `sled_db/`），据此区分。
pub(super) const BACKUP_FORMAT_FILE: &str = "backup_format.txt";
pub(super) const BACKUP_FORMAT_V2: &str = "2";
/// v2 备份内 sled 逻辑导出的文件名。
pub(super) const SLED_EXPORT_FILE: &str = "sled_db.export.json";
/// sled 数据目录名（v1 备份会整目录复制它）。
pub(super) const SLED_DB_DIR: &str = "sled_db";
/// `sled_db/` 内的默认树数据文件。
///
/// sled 0.34 打开库时，`conf` 与 `blobs/` 会先于它落盘；只有 `db` 出现才说明
/// 默认树真的写入了。旧版 `create_backup` 被文件锁打断时，留下的正是
/// 「只有 `conf`、没有 `db`」的半成品 —— 恢复它只会覆盖 `conf`，不覆盖 `db`。
pub(super) const SLED_DB_DATA_FILE: &str = "db";

pub(super) fn app_data_dir() -> PathBuf {
    let base = std::env::var("APPDATA").map_or_else(
        |_| {
            PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
                .join("AppData")
                .join("Roaming")
        },
        PathBuf::from,
    );
    base.join("com.my-chat")
}

/// Recursively copy a directory tree (source of truth files, no symlink chasing)
pub fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    copy_dir_all_excluding(src, dst, &[])
}

/// 同 [`copy_dir_all`]，但跳过 `src` **顶层**名为 `skip` 中任一项的条目。
///
/// v2 备份用它跳过 `sled_db`：运行中的 sled 对库文件持有字节范围锁，整目录复制
/// 必然 `os error 33`。只匹配顶层，避免误伤子目录里同名的用户数据。
pub(super) fn copy_dir_all_excluding(src: &Path, dst: &Path, skip: &[&str]) -> Result<(), String> {
    if !src.is_dir() {
        return Err(format!("Not a dir: {}", src.display()));
    }
    std::fs::create_dir_all(dst).map_err(|e| format!("Create: {e}"))?;
    for entry in std::fs::read_dir(src).map_err(|e| format!("Read: {e}"))? {
        let entry = entry.map_err(|e| format!("Entry: {e}"))?;
        let name = entry.file_name();
        if skip
            .iter()
            .any(|s| name.as_os_str() == std::ffi::OsStr::new(s))
        {
            continue;
        }
        let ty = entry.file_type().map_err(|e| format!("Type: {e}"))?;
        let from = entry.path();
        let to = dst.join(&name);
        if ty.is_dir() {
            copy_dir_all(&from, &to)?;
        } else {
            std::fs::copy(&from, &to).map_err(|e| format!("Copy {}: {}", from.display(), e))?;
        }
    }
    Ok(())
}

pub(super) fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// 毫秒级时间戳：用于保护性快照目录名，避免同一秒内两次恢复撞名后合并目录。
pub(super) fn unix_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// 从备份目录名解析时间戳，容忍同秒序号后缀（`...-1700000000-2`）。
/// 解析不出数字（例如 pre-restore 快照）时返回 0。
pub(super) fn backup_ts_from_name(name: &str) -> u64 {
    name.trim_start_matches(BACKUP_PREFIX)
        .split('-')
        .next()
        .and_then(|d| d.parse().ok())
        .unwrap_or(0)
}

/// 解析应用数据目录的真实路径，**不要求它已存在**。
///
/// 全新安装时 `com.my-chat` 可能还没建出来；此时若直接 `canonicalize(app_data)`
/// 失败并跳过祖先检查，一个名字恰好带备份前缀的上级目录就能被删掉。
/// 退路是规范化父目录再拼上末段名字 —— APPDATA 本身几乎总是存在的。
pub(super) fn resolve_app_data(app_data: &Path) -> Option<PathBuf> {
    if let Ok(p) = std::fs::canonicalize(app_data) {
        return Some(p);
    }
    let parent = std::fs::canonicalize(app_data.parent()?).ok()?;
    Some(parent.join(app_data.file_name()?))
}

pub(super) const RESTORE_MARKER: &str = "restore_pending.txt";

/// 迁移回滚待办标记（`db::migration` 在迁移前快照后写入、迁移成功后删除）。
///
/// 与恢复交叉会让启动序变成「restore 删库并挂 pending → rollback 把旧库装回」，
/// 结果是「非空库 + pending」；两个 marker 随后被删，pending 却还在，
/// 此后每次启动都导入失败。两个标记必须互斥：恢复只要看到它就拒绝。
pub(super) const MIGRATION_MARKER: &str = "migration_pending.txt";

/// 恢复时**不得**用备份里的副本覆盖的易失文件（只匹配 app data 顶层名）。
///
/// - `chat_errors.log`：本机实时诊断日志。备份里是导出那一刻的旧副本，覆盖它
///   会把备份之后产生的日志整段吞掉（实测：mtime 倒退、19:13–19:28 记录丢失）。
/// - `startup.marker`：本次启动的证据，覆盖等于伪造启动时间。
/// - `restore_pending.txt`：恢复待办标记。从备份拷回来会让下次启动再次执行恢复。
/// - `sled_import.pending.json`：sled 导入待办标记。同上，会让下次启动再次导入。
/// - `migration_error.log` / `restore_error.log` / `startup_error.log`：启动期故障
///   现场。被旧副本覆盖后，本次迁移/恢复失败的原因就查不到了。
/// - `migration_pending.txt`：迁移回滚待办标记。从备份拷回来会让下次启动对旧快照
///   再跑一次无效回滚（校验通常拒绝，但会留下误导性的错误日志）。
///
/// 备份侧（[`write_backup_v2`]）不排除这些文件 —— 日志留在备份里对排障有用，
/// 只是恢复时忽略它们。
pub(super) const VOLATILE_FILES: &[&str] = &[
    "chat_errors.log",
    "startup.marker",
    RESTORE_MARKER,
    SLED_IMPORT_PENDING,
    "migration_error.log",
    "restore_error.log",
    STARTUP_ERROR_LOG,
    MIGRATION_MARKER,
];
