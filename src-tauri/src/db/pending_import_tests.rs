// src/db/mod.rs :: `pending_import_tests` tests (split from the original file)

use super::*;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("mychat-pending-{tag}-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("创建临时目录");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn export_with(kvs: &[(&[u8], &[u8])]) -> SledExport {
    vec![(
        b"tree".to_vec(),
        b"conversations".to_vec(),
        kvs.iter()
            .map(|(k, v)| vec![k.to_vec(), v.to_vec()])
            .collect(),
    )]
}

/// 在 `db_dir` 建一个「导入中断留下的半成品库」。
fn seed(db_dir: &Path, key: &[u8], value: &[u8]) {
    std::fs::create_dir_all(db_dir).expect("建库目录");
    let db = sled::open(db_dir).expect("打开库");
    db.open_tree("conversations")
        .expect("建树")
        .insert(key, value)
        .expect("写 key");
    db.flush().expect("flush");
}

fn failed_dirs(app_data: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(app_data) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("sled_db.failed-"))
        })
        .collect()
}

/// 非空库 + pending（导入途中断电/被杀留下的半成品）：
/// 原库必须被隔离保留，pending 导入新库后删除。
#[test]
fn half_import_is_isolated_and_reimported() {
    let tmp = TempDir::new("isolate");
    let app_data = tmp.path().join("com.my-chat");
    let db_dir = app_data.join("sled_db");
    seed(&db_dir, b"half", b"partial");
    let pending = pending_path(&db_dir);
    std::fs::write(
        &pending,
        serde_json::to_vec(&export_with(&[(b"c:1", b"hello")])).expect("序列化"),
    )
    .expect("写 pending");

    let db = open_db_with_pending_at(&db_dir).expect("隔离后重导应成功");
    let conv = db.open_tree("conversations").expect("建树");
    assert_eq!(
        conv.get(b"c:1").expect("读 key").as_deref(),
        Some(&b"hello"[..]),
        "新库应只含 pending 的数据"
    );
    assert!(
        conv.get(b"half").expect("读 key").is_none(),
        "半成品数据不得混入新库"
    );
    drop(db);

    assert!(!pending.exists(), "导入成功后 pending 必须删除");
    let failed = failed_dirs(&app_data);
    assert_eq!(failed.len(), 1, "必须保留一个隔离目录: {failed:?}");
    let old = sled::open(&failed[0]).expect("隔离库应可打开");
    assert_eq!(
        old.open_tree("conversations")
            .expect("建树")
            .get(b"half")
            .expect("读 key")
            .as_deref(),
        Some(&b"partial"[..]),
        "隔离目录必须原样保留中断时的数据（不得删除）"
    );
}

/// 隔离后重导再次失败（模拟磁盘满）：原库换回原位、pending 保留、
/// 返回可读 Err，并写 `startup_error.log`（含原因与 pending 路径）。
#[test]
fn failed_reimport_restores_original_and_keeps_pending() {
    let tmp = TempDir::new("restore");
    let app_data = tmp.path().join("com.my-chat");
    let db_dir = app_data.join("sled_db");
    seed(&db_dir, b"keep", b"original");
    let pending = pending_path(&db_dir);
    std::fs::write(
        &pending,
        serde_json::to_vec(&export_with(&[(b"c:1", b"hello")])).expect("序列化"),
    )
    .expect("写 pending");

    let err = open_db_with_pending_using(&db_dir, |_, _| Err("模拟磁盘满".to_string()))
        .expect_err("再次失败必须返回 Err");
    assert!(err.contains("模拟磁盘满"), "错误应包含真实原因: {err}");
    assert!(
        err.contains(SLED_IMPORT_PENDING),
        "错误应包含待导入文件路径: {err}"
    );
    assert!(pending.exists(), "失败时 pending 必须保留");
    assert!(
        failed_dirs(&app_data).is_empty(),
        "原库应换回原位，不得留下隔离副本"
    );

    let db = sled::open(&db_dir).expect("原库应已恢复");
    assert_eq!(
        db.open_tree("conversations")
            .expect("建树")
            .get(b"keep")
            .expect("读 key")
            .as_deref(),
        Some(&b"original"[..]),
        "原库数据必须完好"
    );
    drop(db);

    let log = std::fs::read_to_string(app_data.join(STARTUP_ERROR_LOG)).expect("应写启动错误日志");
    assert!(log.contains("模拟磁盘满"), "日志应含原因: {log}");
    assert!(
        log.contains(SLED_IMPORT_PENDING),
        "日志应含 pending 路径: {log}"
    );
}
