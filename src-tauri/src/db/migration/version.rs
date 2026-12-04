// src/db/migration.rs :: version (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, try_scan_prefix};
use sled::Db;
use std::path::{Path, PathBuf};

use super::run::{migrate_1_to_2, migrate_2_to_3};

/// 迁移函数签名:把版本 v 升级到 v+1(幂等,内部 flush)
pub type MigrationFn = fn(&Db) -> Result<(), String>;

/// 当前最新 schema 版本(= 初始 1 + 迁移数)
pub const SCHEMA_VERSION_LATEST: i64 = 1 + MIGRATIONS.len() as i64;

/// 迁移注册表:MIGRATIONS[i] 把版本 i+1 升级到 i+2。
/// 新增迁移:在数组末尾追加一个纯函数,版本号自动 +1。
pub const MIGRATIONS: &[MigrationFn] = &[
    migrate_1_to_2, // 回填 memories embedding(替代逐条查询时自愈)
    migrate_2_to_3, // 回填 knowledge_chunks embedding
];

/// 文件侧版本号(`schema_version.txt`,`app_data_dir` 下)。
/// 作用:DB 打开前判断"是否需要迁移/快照",避免打开 sled 才能读版本。
/// 无文件 = 旧库未知 → 视为需迁移(触发快照);迁移成功后与 sled 内版本同步写。
pub(crate) const SCHEMA_FILE: &str = "schema_version.txt";

/// 迁移回滚 marker（指向迁移前快照的普通文本文件）。
pub(crate) const MIGRATION_MARKER: &str = "migration_pending.txt";

/// 迁移快照目录名前缀（与 [`snapshot_before_migration`] 生成的名字一致）。
/// 回滚时只认这个前缀，避免 marker 被改写成任意目录后照样被拷进数据库。
pub(crate) const MIGRATION_SNAPSHOT_PREFIX: &str = "migration-snapshot-";

/// T-039：迁移快照只保留最近 3 份（与 backup.rs 的 pre-restore 快照策略一致）。
/// 旧实现永不清理，每次 schema 升级都多留一份整库拷贝（含已删会话）。
pub(crate) const MIGRATION_SNAPSHOT_KEEP: usize = 3;

pub(crate) fn app_data_dir() -> std::path::PathBuf {
    let base = std::env::var("APPDATA").map_or_else(
        |_| {
            std::path::PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
                .join("AppData")
                .join("Roaming")
        },
        std::path::PathBuf::from,
    );
    base.join("com.my-chat")
}

pub(crate) fn marker_path(app_data: &Path) -> PathBuf {
    app_data.join(MIGRATION_MARKER)
}

/// 文件侧版本(缺省 0 = 无文件/旧库未知 → 需要快照+迁移)
pub(crate) fn file_version_at(app_data: &Path) -> i64 {
    std::fs::read_to_string(app_data.join(SCHEMA_FILE))
        .ok()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(0)
}

pub(crate) fn write_file_version_at(app_data: &Path, v: i64) {
    let _ = std::fs::write(app_data.join(SCHEMA_FILE), v.to_string());
}

pub(crate) fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// 读当前 schema 版本(缺省 1 = 初始库)
pub(crate) fn current_version(db: &Db) -> i64 {
    let t = db.open_tree("db_meta").ok();
    if let Some(t) = t {
        if let Ok(Some(raw)) = t.get(key("meta", "version")) {
            if let Ok(s) = std::str::from_utf8(&raw) {
                if let Ok(v) = s.trim().parse::<i64>() {
                    return v;
                }
            }
        }
    }
    1
}

pub(crate) fn write_version(db: &Db, v: i64) -> Result<(), String> {
    let t = db
        .open_tree("db_meta")
        .map_err(|e| format!("打开 db_meta: {e}"))?;
    t.insert(key("meta", "version"), v.to_string().as_bytes().to_vec())
        .map_err(|e| format!("写版本失败: {e}"))?;
    Ok(())
}
