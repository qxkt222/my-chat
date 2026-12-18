// src/main.rs :: data_dirs_tests（启动预建数据目录）

use super::ensure_data_dirs;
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

/// 预建列表必须覆盖全部业务目录，且必须包含 `plugins`（保护程序规则 0 拒绝
/// IPC 创建 plugins 根，旧数据目录升级后只能靠启动预建）。
#[test]
fn ensure_data_dirs_creates_all_dirs_including_plugins() {
    let base = unique_temp_dir("all");
    ensure_data_dirs(&base);

    let expected = [
        "conversations",
        "skills",
        "knowledge",
        "adapters",
        "characters",
        "characters/avatars",
        "presets",
        "tavern",
        "simulation",
        "games",
        "plugins",
    ];
    for rel in expected {
        let p = base.join(rel);
        assert!(p.is_dir(), "应预建目录: {}", p.display());
    }

    let _ = std::fs::remove_dir_all(&base);
}

/// 重复调用（目录已存在）幂等，不报错也不破坏已有内容。
#[test]
fn ensure_data_dirs_is_idempotent() {
    let base = unique_temp_dir("idem");
    ensure_data_dirs(&base);
    let marker = base.join("plugins").join("keep.txt");
    std::fs::write(&marker, "keep").expect("写标记文件");

    ensure_data_dirs(&base);
    assert!(base.join("plugins").is_dir(), "plugins 目录应仍存在");
    assert!(marker.is_file(), "已存在的文件不应被覆盖或删除");
    assert!(
        std::fs::read_to_string(&marker).is_ok_and(|s| s == "keep"),
        "已存在的文件内容不应改变"
    );

    let _ = std::fs::remove_dir_all(&base);
}
