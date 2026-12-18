// db/mod.rs — Sled embedded database (pure Rust, zero C deps)
#![allow(unused_imports)]

use sled::Db;
use std::path::{Path, PathBuf};

pub mod conversations;
pub mod draw_history;
pub mod encryption;
mod export;
#[cfg(test)]
mod export_tests;
mod instance;
pub mod knowledge;
pub mod memory;
pub mod migration;
mod pending;
#[cfg(test)]
mod pending_import_tests;
pub mod plugin;
#[cfg(test)]
mod scan_tests;
pub mod settings;
pub mod skills;
pub mod team_messages;
pub mod teams;

pub(crate) use export::{ensure_db_empty, validate_collections};
pub use export::{export_all, import_export_into, parse_export, SledExport, SLED_IMPORT_PENDING};
pub(crate) use instance::DB_INSTANCE;
pub use instance::{
    app_db_path, collect_scan, db, init_db, key, log_corrupt_record, scan_prefix, tree,
    try_scan_prefix, ScanKv,
};
pub use pending::{append_startup_error, STARTUP_ERROR_LOG};
pub(crate) use pending::{
    isolated_db_dir, open_db_with_pending_at, open_db_with_pending_using, pending_path,
    recover_half_import, remove_pending, unix_millis,
};
