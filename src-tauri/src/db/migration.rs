// db/migration.rs — DB Schema 迁移框架
//
// sled KV + JSON 存储天然向后兼容(#[serde(default)]),但加字段只解决
// "旧数据能读",不解决"数据升级"(旧格式错误不会自动修、结构迁移无从谈起)。
// 本框架:版本号 + 迁移链 + 启动顺序执行 + 迁移前快照回滚。
//
// 流程:
//   main.rs setup(DB 打开前):
//     run_pending_restore → run_pending_migration_rollback → preflight_snapshot → init_db
//   preflight_snapshot:读【文件侧】schema_version.txt(不依赖 sled),若 < LATEST 且
//     sled_db 存在 → 在 DB 打开前快照 sled_db(此时文件未被锁,拷贝安全)+ 写回滚 marker
//   init_db → run_migrations:
//     读 db_meta 树 meta:version(缺省 1)
//     若 < LATEST → 顺序执行 MIGRATIONS(幂等)→ 写回版本 → flush → 删 marker → 写文件版本
//   迁移失败 → 保留 marker,下次启动 run_pending_migration_rollback 在 DB 打开前回滚快照
//
// 重要:sled 打开后其 db 文件被 Windows 锁,【迁移前快照必须在 DB 打开前做】——
// 曾经把快照放在 run_migrations 内(DB 已打开)导致 os error 33 启动崩溃,已修。
// 文件侧版本号与 sled 内版本号双写,迁移成功后同步;无文件视为旧库(需快照+迁移)。

#![allow(unused_imports)]

use super::{key, log_corrupt_record, try_scan_prefix};
use sled::Db;
use std::path::{Path, PathBuf};

mod run;
mod snapshot;
#[cfg(test)]
mod tests;
mod version;

pub use run::run_migrations;
pub(crate) use run::{
    ensure_migration_rollback_point, migrate_1_to_2, migrate_2_to_3, migrate_db, migrate_db_at,
};
pub(crate) use snapshot::{
    clear_migration_marker, preflight_snapshot_at, prune_old_snapshots_at, resolve_app_data,
    snapshot_before_migration_at, snapshot_sort_key, swap_in_snapshot,
    validate_rollback_snapshot_at,
};
pub use snapshot::{preflight_snapshot, run_pending_migration_rollback};
pub(crate) use version::{
    app_data_dir, current_version, file_version_at, marker_path, unix_secs, write_file_version_at,
    write_version, MIGRATION_MARKER, MIGRATION_SNAPSHOT_KEEP, MIGRATION_SNAPSHOT_PREFIX,
    SCHEMA_FILE,
};
pub use version::{MigrationFn, MIGRATIONS, SCHEMA_VERSION_LATEST};
