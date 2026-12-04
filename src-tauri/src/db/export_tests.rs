// src/db/mod.rs :: `export_tests` tests (split from the original file)

use super::*;

/// 临时 sled 库。字段顺序不重要 —— `Drop` 里显式先关库再删目录，
/// 否则 Windows 上 db 还开着，删目录会静默失败留下垃圾。
struct TempDb {
    dir: PathBuf,
    db: Option<Db>,
}

impl TempDb {
    fn new(tag: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("mychat-dbexport-{tag}-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = sled::open(&dir).expect("打开临时 sled");
        Self { dir, db: Some(db) }
    }

    fn db(&self) -> &Db {
        self.db.as_ref().expect("db 存活")
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        drop(self.db.take());
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn seed(db: &Db) {
    let conv = db.open_tree("conversations").expect("建树");
    conv.insert(b"c:1", b"hello").expect("写 key");
    conv.insert(b"c:2", b"world").expect("写 key");
    db.open_tree("settings")
        .expect("建树")
        .insert(b"s:x", b"7")
        .expect("写 key");
    db.flush().expect("flush");
}

/// 写 key → export → JSON → import 到**空**临时库 → 键值与全库校验和一致。
#[test]
fn export_import_roundtrip_preserves_kv() {
    let src = TempDb::new("rt-src");
    seed(src.db());

    let bytes = serde_json::to_vec(&export_all(src.db())).expect("序列化导出");
    let decoded = parse_export(&bytes).expect("导出的 JSON 应可解析");

    let dst = TempDb::new("rt-dst");
    import_export_into(dst.db(), decoded).expect("空库导入应成功");

    assert_eq!(
        dst.db()
            .open_tree("conversations")
            .expect("建树")
            .get(b"c:1")
            .expect("读 key")
            .as_deref(),
        Some(&b"hello"[..])
    );
    assert_eq!(
        dst.db()
            .open_tree("conversations")
            .expect("建树")
            .get(b"c:2")
            .expect("读 key")
            .as_deref(),
        Some(&b"world"[..])
    );
    assert_eq!(
        dst.db()
            .open_tree("settings")
            .expect("建树")
            .get(b"s:x")
            .expect("读 key")
            .as_deref(),
        Some(&b"7"[..])
    );
    assert_eq!(
        src.db().checksum().expect("src checksum"),
        dst.db().checksum().expect("dst checksum"),
        "全库校验和必须一致"
    );
}

/// 非空库导入：必须返回 Err，而不是走进 sled 的 `assert!(old.is_none())` panic。
#[test]
fn import_into_non_empty_db_returns_err_and_keeps_data() {
    let src = TempDb::new("guard-src");
    src.db()
        .open_tree("conversations")
        .expect("建树")
        .insert(b"c:1", b"new")
        .expect("写 key");
    let decoded =
        parse_export(&serde_json::to_vec(&export_all(src.db())).expect("序列化")).expect("解析");

    let dst = TempDb::new("guard-dst");
    let tree = dst.db().open_tree("conversations").expect("建树");
    tree.insert(b"c:1", b"existing").expect("写 key");
    tree.flush().expect("flush");

    let err = import_export_into(dst.db(), decoded).expect_err("非空库必须拒绝导入");
    assert!(err.contains("非空"), "错误应说明库非空: {err}");
    assert_eq!(
        tree.get(b"c:1").expect("读 key").as_deref(),
        Some(&b"existing"[..]),
        "原有数据不得被覆盖"
    );
}

/// `sled::import` 对未知 collection type 会 panic；必须在进入前拒绝。
#[test]
fn unknown_collection_type_is_rejected() {
    let dst = TempDb::new("bad-ct");
    let bad: SledExport = vec![(b"bogus".to_vec(), b"t".to_vec(), Vec::new())];
    let err = import_export_into(dst.db(), bad).expect_err("未知集合类型必须拒绝");
    assert!(err.contains("未知集合类型"), "{err}");
}

/// 坏 JSON 不得被当成可导入数据。
#[test]
fn malformed_export_json_is_rejected() {
    let err = parse_export(b"{not json").expect_err("坏 JSON 必须拒绝");
    assert!(err.contains("无法解析"), "{err}");
}

// ── T-036：重复 (tree, key) 必须前置拒绝，不能走到 sled 的 assert panic ──

fn kv(k: &[u8], v: &[u8]) -> Vec<Vec<u8>> {
    vec![k.to_vec(), v.to_vec()]
}

/// 同一条目内重复 key。
#[test]
fn duplicate_key_in_same_entry_is_rejected() {
    let dst = TempDb::new("dup-same");
    let export: SledExport = vec![(
        b"tree".to_vec(),
        b"conversations".to_vec(),
        vec![kv(b"c:1", b"a"), kv(b"c:1", b"b")],
    )];
    let err = import_export_into(dst.db(), export).expect_err("重复 key 必须返回 Err");
    assert!(err.contains("重复键"), "错误应说明重复键: {err}");
    assert!(
        dst.db()
            .open_tree("conversations")
            .expect("建树")
            .is_empty(),
        "拒绝必须发生在 import 之前，不得写入任何数据"
    );
}

/// 同一 tree 被拆成多个条目时也要跨条目查重。
#[test]
fn duplicate_key_across_entries_is_rejected() {
    let export: SledExport = vec![
        (
            b"tree".to_vec(),
            b"conversations".to_vec(),
            vec![kv(b"c:1", b"a")],
        ),
        (
            b"tree".to_vec(),
            b"conversations".to_vec(),
            vec![kv(b"c:1", b"b")],
        ),
    ];
    let dst = TempDb::new("dup-cross");
    let err = import_export_into(dst.db(), export).expect_err("跨条目重复 key 必须拒绝");
    assert!(err.contains("重复键"), "{err}");

    // parse_export 同样是入口，也必须拒绝
    let bytes = serde_json::to_vec(&vec![
        (
            b"tree".to_vec(),
            b"conversations".to_vec(),
            vec![kv(b"c:1", b"a")],
        ),
        (
            b"tree".to_vec(),
            b"conversations".to_vec(),
            vec![kv(b"c:1", b"b")],
        ),
    ])
    .expect("序列化");
    assert!(parse_export(&bytes).is_err(), "parse_export 必须同样拒绝");
}

/// 键值项不是 [key, value] 时，sled 的 kv[0]/kv[1] 会越界 panic。
#[test]
fn malformed_kv_arity_is_rejected() {
    let export: SledExport = vec![(
        b"tree".to_vec(),
        b"conversations".to_vec(),
        vec![vec![b"only-key".to_vec()]],
    )];
    let dst = TempDb::new("bad-arity");
    let err = import_export_into(dst.db(), export).expect_err("非法键值项必须拒绝");
    assert!(err.contains("键值项"), "{err}");
}
