// lib.rs :: data_dirs_tests（启动预建 v6 数据目录）

use super::ensure_data_dirs;
use crate::paths::Paths;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// `std::env::temp_dir()` 下以进程 id + 时间戳 + 序号命名的唯一目录（不碰真实 `app_data`）。
fn unique_temp_dir(tag: &str) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let seq = COUNTER.fetch_add(1, Ordering::SeqCst);
    std::env::temp_dir().join(format!(
        "my-chat-data-dirs-{tag}-{}-{seq}-{stamp}",
        std::process::id()
    ))
}

/// 预建列表必须覆盖 FREEZE §2.2 的 v6 目录（全部落在 `v6\` 下，不碰旧根其它位置）。
#[test]
fn ensure_data_dirs_creates_all_v6_dirs() {
    let base = unique_temp_dir("all");
    let paths = Paths::new(base.clone());
    ensure_data_dirs(&paths).expect("应创建 v6 目录");

    let v6 = paths.v6_root.clone();
    let expected = [
        v6.join("dsh-home"),
        v6.join("dsh-home").join("agents"),
        v6.join("dsh-home").join("sessions"),
        v6.join("dsh-home").join("data"),
        v6.join("dsh-home").join("attachments"),
        v6.join("dsh-home").join("profiles").join("mychat"),
        v6.join("workspace"),
        v6.join("logs"),
        v6.join("files"),
        v6.join("reports"),
        v6.join("updates"),
        v6.join("migration"),
    ];
    for p in expected {
        assert!(p.is_dir(), "应预建目录: {}", p.display());
    }
    // 不得在旧根（v6 之外）乱建目录
    assert!(!base.join("conversations").exists());
    assert!(!base.join("plugins").exists());

    let _ = std::fs::remove_dir_all(&base);
}

/// 重复调用（目录已存在）幂等，不报错也不破坏已有内容。
#[test]
fn ensure_data_dirs_is_idempotent() {
    let base = unique_temp_dir("idem");
    let paths = Paths::new(base.clone());
    ensure_data_dirs(&paths).expect("首次");
    let marker = paths.files_root().join("keep.txt");
    std::fs::write(&marker, "keep").expect("写标记文件");

    ensure_data_dirs(&paths).expect("二次");
    assert!(paths.files_root().is_dir(), "files 目录应仍存在");
    assert!(marker.is_file(), "已存在的文件不应被覆盖或删除");
    assert!(
        std::fs::read_to_string(&marker).is_ok_and(|s| s == "keep"),
        "已存在的文件内容不应改变"
    );

    let _ = std::fs::remove_dir_all(&base);
}
