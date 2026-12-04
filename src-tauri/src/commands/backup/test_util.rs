//! 备份测试共用的临时目录与夹具。

use super::common::{MIGRATION_MARKER, PRE_RESTORE_PREFIX, RESTORE_MARKER, SLED_DB_DIR};
use crate::db::{SLED_IMPORT_PENDING, STARTUP_ERROR_LOG};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

pub(super) static SEQ: AtomicU32 = AtomicU32::new(0);

/// 每个测试独立临时目录；`Drop` 时清理。
pub(super) struct TempDir(PathBuf);

impl TempDir {
    pub(super) fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!(
            "mychat-backup-test-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).expect("创建临时目录");
        Self(p)
    }

    pub(super) fn path(&self) -> &Path {
        &self.0
    }

    pub(super) fn child(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) fn make_backup(root: &Path, name: &str, marker: Option<&str>) -> PathBuf {
    let dir = root.join(name);
    std::fs::create_dir_all(&dir).expect("创建备份目录");
    if let Some(m) = marker {
        std::fs::write(dir.join(m), b"1").expect("写标记文件");
    }
    dir
}

/// 在 `app_dir/sled_db` 打开一个临时库，模拟“应用正在运行、文件被锁”。
pub(super) fn open_temp_sled(app_dir: &Path) -> sled::Db {
    sled::open(app_dir.join(SLED_DB_DIR)).expect("打开临时 sled")
}

/// `parent` 下所有恢复前保护快照目录（按名称排序，便于断言「只有一份」）。
pub(super) fn pre_restore_snapshots(parent: &Path) -> Vec<PathBuf> {
    let mut snapshots: Vec<PathBuf> = std::fs::read_dir(parent)
        .expect("读父目录")
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(PRE_RESTORE_PREFIX))
        })
        .collect();
    snapshots.sort_unstable();
    snapshots
}

/// 易失文件清单（顶层名）：恢复时不得被备份里的旧副本覆盖。
pub(super) const VOLATILE_PROBE: &[&str] = &[
    "chat_errors.log",
    "startup.marker",
    RESTORE_MARKER,
    SLED_IMPORT_PENDING,
    "migration_error.log",
    "restore_error.log",
    STARTUP_ERROR_LOG,
    MIGRATION_MARKER,
];

pub(super) fn write_probe_files(dir: &Path, tag: &str) {
    for name in VOLATILE_PROBE {
        std::fs::write(dir.join(name), format!("{tag}:{name}")).expect("写易失文件");
    }
    std::fs::write(dir.join("settings.json"), format!("{tag}:settings.json"))
        .expect("写 settings.json");
}
