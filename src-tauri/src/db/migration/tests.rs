// src/db/migration.rs :: `tests` tests (split from the original file)

use super::*;

/// 临时 sled 库(测试后自动清理)
fn temp_db() -> sled::Db {
    let dir = std::env::temp_dir().join(format!("mychat-test-{}", uuid::Uuid::new_v4()));
    let db = sled::open(&dir).expect("open temp db");
    // 清理注册:测试进程退出前删目录
    let d = dir.clone();
    std::mem::forget(std::thread::spawn(move || {
        let _ = std::fs::remove_dir_all(d);
    }));
    db
}

#[test]
fn version_defaults_to_1() {
    let db = temp_db();
    assert_eq!(current_version(&db), 1);
}

#[test]
fn write_and_read_version() {
    let db = temp_db();
    write_version(&db, 3).unwrap();
    assert_eq!(current_version(&db), 3);
}

// ── RS-19: 版本高于最新必须拒绝 ───────────────────────

#[test]
fn newer_schema_is_rejected() {
    let db = temp_db();
    write_version(&db, SCHEMA_VERSION_LATEST + 1).unwrap();
    let err = migrate_db(&db).expect_err("库版本高于最新时必须拒绝");
    assert!(
        err.contains("更新版本"),
        "错误信息应说明数据由更新版本创建: {err}"
    );
    assert!(
        err.contains(&(SCHEMA_VERSION_LATEST + 1).to_string()),
        "错误信息应带上实际版本号: {err}"
    );
    // 拒绝时不得改写版本号
    assert_eq!(current_version(&db), SCHEMA_VERSION_LATEST + 1);
}

#[test]
fn latest_schema_is_noop() {
    let db = temp_db();
    write_version(&db, SCHEMA_VERSION_LATEST).unwrap();
    assert!(migrate_db(&db).is_ok(), "已是新版应当直接通过");
    assert_eq!(current_version(&db), SCHEMA_VERSION_LATEST);
}

// ── RS-19: 回滚中途失败不得损坏原库 ───────────────────

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("mychat-test-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

/// 注入"拷到一半失败":staging 里有半成品,但原库必须毫发无损。
#[test]
fn rollback_copy_failure_keeps_original_db() {
    let root = temp_dir("rollback-fail");
    let snap = root.join("snapshot");
    let dest = root.join("sled_db");
    let staging = root.join("sled_db.rollback-staging");
    std::fs::create_dir_all(&snap).unwrap();
    std::fs::write(snap.join("snap.txt"), b"new").unwrap();
    std::fs::create_dir_all(&dest).unwrap();
    std::fs::write(dest.join("original.txt"), b"keep-me").unwrap();

    let err = swap_in_snapshot(&snap, &dest, &staging, |_src, dst| {
        std::fs::create_dir_all(dst).unwrap();
        std::fs::write(dst.join("half.txt"), b"partial").unwrap();
        Err("injected copy failure".to_string())
    })
    .expect_err("注入的拷贝失败必须向上传递");
    assert!(err.contains("injected"), "{err}");

    // 原库原样保留,半成品不得混入
    assert_eq!(
        std::fs::read(dest.join("original.txt")).unwrap(),
        b"keep-me"
    );
    assert!(!dest.join("half.txt").exists(), "半成品不得落进原库");
    assert!(!staging.exists(), "临时目录应被清理");

    let _ = std::fs::remove_dir_all(&root);
}

/// 正常路径:快照完整替换原库。
#[test]
fn rollback_success_swaps_in_snapshot() {
    let root = temp_dir("rollback-ok");
    let snap = root.join("snapshot");
    let dest = root.join("sled_db");
    let staging = root.join("sled_db.rollback-staging");
    std::fs::create_dir_all(&snap).unwrap();
    std::fs::write(snap.join("snap.txt"), b"new").unwrap();
    std::fs::create_dir_all(&dest).unwrap();
    std::fs::write(dest.join("original.txt"), b"old").unwrap();

    swap_in_snapshot(
        &snap,
        &dest,
        &staging,
        crate::commands::backup::copy_dir_all,
    )
    .expect("回滚应当成功");

    assert!(dest.join("snap.txt").exists(), "快照内容应就位");
    assert!(
        !dest.join("original.txt").exists(),
        "旧库内容不应残留(回滚是替换语义)"
    );
    assert!(!staging.exists(), "临时目录应被清理");
    // 唯一备份名目录也不应残留
    let leftovers = std::fs::read_dir(&root)
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().contains("rollback-old"))
        .count();
    assert_eq!(leftovers, 0, "备份目录应被删除");

    let _ = std::fs::remove_dir_all(&root);
}

// ── 回滚 marker 校验：判据必须落在数据本体上 ─────────
//
// marker(`migration_pending.txt`)是 app_data_dir 下的普通文本文件，
// 任意本地进程都能改写。旧实现只查 `is_dir()`，改写成
// `C:\Users\<me>` 或应用数据目录后，回滚会把它整个拷进 sled_db。
// 下面四条覆盖：任意目录 / 半份快照 / 应用数据目录自身与祖先 / 合法快照。

/// 临时 app data 目录（`<temp>/com.my-chat`）。
fn temp_app_data(tag: &str) -> std::path::PathBuf {
    let app = temp_dir(tag).join("com.my-chat");
    std::fs::create_dir_all(&app).expect("create app data dir");
    app
}

#[test]
fn rollback_rejects_arbitrary_dir_without_prefix() {
    let app = temp_app_data("marker-arbitrary");
    let evil = app.parent().unwrap().join("user-docs");
    std::fs::create_dir_all(&evil).unwrap();
    std::fs::write(evil.join("db"), b"not-a-sled-db").unwrap();

    let err = validate_rollback_snapshot_at(&evil, &app)
        .expect_err("无 migration-snapshot- 前缀的任意目录必须拒绝");
    assert!(err.contains(MIGRATION_SNAPSHOT_PREFIX), "{err}");

    let _ = std::fs::remove_dir_all(app.parent().unwrap());
}

#[test]
fn rollback_rejects_snapshot_without_db_file() {
    let app = temp_app_data("marker-no-db");
    let snap = app
        .parent()
        .unwrap()
        .join(format!("{MIGRATION_SNAPSHOT_PREFIX}123"));
    // 半份拷贝：只有 conf/blobs，没有 sled 的数据文件 db
    std::fs::create_dir_all(snap.join("blobs")).unwrap();
    std::fs::write(snap.join("conf"), b"{}").unwrap();

    let err = validate_rollback_snapshot_at(&snap, &app).expect_err("缺 db 文件的半份快照必须拒绝");
    assert!(err.contains("db"), "{err}");

    let _ = std::fs::remove_dir_all(app.parent().unwrap());
}

#[test]
fn rollback_rejects_app_data_itself_and_ancestor() {
    let outer = temp_dir("marker-appdata");
    // 祖先：名字带前缀、也含 db，但应用数据目录在它内部 —— 回滚会连用户数据一起拷走
    let ancestor = outer.join(format!("{MIGRATION_SNAPSHOT_PREFIX}root"));
    std::fs::create_dir_all(&ancestor).unwrap();
    std::fs::write(ancestor.join("db"), b"x").unwrap();
    let nested_app = ancestor.join("com.my-chat");
    std::fs::create_dir_all(&nested_app).unwrap();

    let err = validate_rollback_snapshot_at(&ancestor, &nested_app)
        .expect_err("应用数据目录的祖先必须拒绝");
    assert!(err.contains("上级"), "{err}");

    // 自身：应用数据目录名恰好带前缀且含 db
    let self_app = outer.join(format!("{MIGRATION_SNAPSHOT_PREFIX}self"));
    std::fs::create_dir_all(&self_app).unwrap();
    std::fs::write(self_app.join("db"), b"x").unwrap();

    let err =
        validate_rollback_snapshot_at(&self_app, &self_app).expect_err("应用数据目录自身必须拒绝");
    assert!(err.contains("自身"), "{err}");

    let _ = std::fs::remove_dir_all(&outer);
}

#[test]
fn rollback_accepts_valid_snapshot() {
    let app = temp_app_data("marker-valid");
    let snap = app.join(format!("{MIGRATION_SNAPSHOT_PREFIX}1700000000"));
    std::fs::create_dir_all(&snap).unwrap();
    std::fs::write(snap.join("db"), b"sled").unwrap();
    std::fs::write(snap.join("conf"), b"{}").unwrap();

    let got = validate_rollback_snapshot_at(&snap, &app).expect("合法快照必须通过");
    assert_eq!(got, std::fs::canonicalize(&snap).unwrap());

    let _ = std::fs::remove_dir_all(app.parent().unwrap());
}

// ── T-038：迁移必须有回滚点 ─────────────────────────────

/// 有数据但无 marker（典型：恢复旧备份后 `schema_version.txt` 仍写新版本）：
/// 必须拒绝迁移、不改库内版本，并把文件侧版本修正为库内版本供下次拍快照。
#[test]
fn stale_db_without_snapshot_is_refused_and_file_version_rewritten() {
    let app = temp_app_data("guard-no-snap");
    let db = temp_db();
    write_version(&db, 1).unwrap();
    db.open_tree("conversations")
        .unwrap()
        .insert(b"c:1", b"x")
        .unwrap();

    let err = migrate_db_at(&db, &app).expect_err("有数据但无快照的旧库必须拒绝迁移");
    assert!(err.contains("迁移前快照"), "{err}");
    assert!(err.contains("重启"), "错误应给出可执行的恢复步骤: {err}");
    assert_eq!(current_version(&db), 1, "拒绝迁移不得改写库内版本");
    assert_eq!(
        std::fs::read_to_string(app.join(SCHEMA_FILE))
            .unwrap()
            .trim(),
        "1",
        "文件侧版本必须修正为库内真实版本，供下次 preflight 拍快照"
    );

    drop(db);
    let _ = std::fs::remove_dir_all(app.parent().unwrap());
}

/// marker 存在 = 回滚点齐全，旧库正常迁移。
#[test]
fn stale_db_with_marker_migrates() {
    let app = temp_app_data("guard-with-snap");
    std::fs::write(marker_path(&app), "snapshot-dir").unwrap();
    let db = temp_db();
    write_version(&db, 1).unwrap();

    migrate_db_at(&db, &app).expect("已有回滚点时应允许迁移");
    assert_eq!(current_version(&db), SCHEMA_VERSION_LATEST);

    drop(db);
    let _ = std::fs::remove_dir_all(app.parent().unwrap());
}

/// 全新空库没有可丢的数据：不得因为没有 marker 就拒绝首次启动。
#[test]
fn fresh_empty_db_migrates_without_snapshot() {
    let app = temp_app_data("guard-fresh");
    let db = temp_db();
    migrate_db_at(&db, &app).expect("全新空库无需快照");
    assert_eq!(current_version(&db), SCHEMA_VERSION_LATEST);

    drop(db);
    let _ = std::fs::remove_dir_all(app.parent().unwrap());
}

/// preflight 拍快照并写 marker；第二次不得覆盖已有回滚点。
#[test]
fn preflight_snapshots_and_keeps_existing_marker() {
    let app = temp_app_data("preflight");
    let db_path = app.join("sled_db");
    std::fs::create_dir_all(&db_path).unwrap();
    std::fs::write(db_path.join("db"), b"sled-bytes").unwrap();

    preflight_snapshot_at(&app, &db_path).expect("旧库应拍快照");
    let marker = marker_path(&app);
    assert!(marker.exists(), "必须写回滚 marker");
    let snap = std::fs::read_to_string(&marker).unwrap();
    assert!(Path::new(&snap).is_dir(), "marker 指向的快照目录必须存在");
    assert!(snap.contains(MIGRATION_SNAPSHOT_PREFIX));

    preflight_snapshot_at(&app, &db_path).expect("第二次预检应直接通过");
    assert_eq!(
        std::fs::read_to_string(&marker).unwrap(),
        snap,
        "已有 marker 不得被覆盖（否则丢掉真正的迁移前快照）"
    );

    let _ = std::fs::remove_dir_all(app.parent().unwrap());
}

// ── T-039：迁移快照只保留最近 3 份 ─────────────────────

fn snapshot_names(app: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(app)
        .unwrap()
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with(MIGRATION_SNAPSHOT_PREFIX))
        .collect();
    names.sort();
    names
}

/// 5 份快照 → 只留最新 3 份；非快照目录不碰。
#[test]
fn prune_keeps_latest_three_and_leaves_other_dirs() {
    let app = temp_app_data("prune");
    for ts in 1..=5u64 {
        std::fs::create_dir_all(app.join(format!("{MIGRATION_SNAPSHOT_PREFIX}{ts}"))).unwrap();
    }
    let backup = app.join("my-chat-backup-1");
    std::fs::create_dir_all(&backup).unwrap();

    let removed = prune_old_snapshots_at(&app, MIGRATION_SNAPSHOT_KEEP);

    assert_eq!(removed.len(), 2, "5 份快照应只删最旧 2 份: {removed:?}");
    assert_eq!(
        snapshot_names(&app),
        vec![
            format!("{MIGRATION_SNAPSHOT_PREFIX}3"),
            format!("{MIGRATION_SNAPSHOT_PREFIX}4"),
            format!("{MIGRATION_SNAPSHOT_PREFIX}5"),
        ]
    );
    assert!(backup.is_dir(), "普通备份目录不得被清理");

    let _ = std::fs::remove_dir_all(app.parent().unwrap());
}

/// 拍新快照时自动触发保留策略：3 份旧快照 + 1 份新快照 → 只剩 3 份。
#[test]
fn taking_snapshot_prunes_old_snapshots() {
    let app = temp_app_data("snap-prune");
    let db_path = app.join("sled_db");
    std::fs::create_dir_all(&db_path).unwrap();
    std::fs::write(db_path.join("db"), b"x").unwrap();
    for ts in 1..=3u64 {
        std::fs::create_dir_all(app.join(format!("{MIGRATION_SNAPSHOT_PREFIX}{ts}"))).unwrap();
    }

    let snap = snapshot_before_migration_at(&app, &db_path).expect("快照应成功");

    assert_eq!(
        snapshot_names(&app).len(),
        MIGRATION_SNAPSHOT_KEEP,
        "新快照写完后最多保留 {MIGRATION_SNAPSHOT_KEEP} 份"
    );
    assert!(
        !app.join(format!("{MIGRATION_SNAPSHOT_PREFIX}1")).exists(),
        "最旧的一份必须被清理"
    );
    assert!(Path::new(&snap).is_dir(), "本次刚拍的快照绝不能被清理");

    let _ = std::fs::remove_dir_all(app.parent().unwrap());
}

#[test]
fn m2_backfills_memory_embeddings() {
    let db = temp_db();
    // 旧记忆(无 embedding)直接塞 sled
    let t = db.open_tree("memories").unwrap();
    let mem = crate::db::memory::Memory {
        id: "m1".into(),
        content: "用户喜欢简洁回答".into(),
        tags_json: "[]".into(),
        enabled: true,
        created_at: "2026-01-01".into(),
        updated_at: "2026-01-01".into(),
        embedding: None,
        weight: 1.0,
    };
    t.insert(key("mem", "m1"), serde_json::to_vec(&mem).unwrap())
        .unwrap();
    // 执行迁移
    migrate_1_to_2(&db).unwrap();
    // 读回应有 embedding
    let raw = t.get(key("mem", "m1")).unwrap().unwrap();
    let updated: crate::db::memory::Memory = serde_json::from_slice(&raw).unwrap();
    // clippy::map_unwrap_or —— is_some_and 对 None 同样返回 false，语义不变
    assert!(updated.embedding.as_ref().is_some_and(|b| b.len() >= 4));
}
