// src-tauri/src/protection_tests.rs — 保护程序单测（全部用临时目录，不碰真实 app_data）

use super::protection::{
    accept_change_at, authorize_write_at, auto_snapshot_delete_at, auto_snapshot_direct_at,
    is_protected_root_at, list_changes_at, next_change_id_with, read_app_mode_at,
    read_status_parsed_at, read_status_raw_at, reject_change_at, rollback_change_at,
    set_app_mode_at, sha256_hex, stage_write_at, startup_check_at, verify_write_after_at,
    ChangeRecord, ChangeSeq, ProtectionStatus, DEFAULT_STATUS_JSON, MODE_NORMAL, MODE_PLUGIN,
};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static FIXTURE_COUNTER: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    base: PathBuf,
    app_data: PathBuf,
    app_root: Option<PathBuf>,
}

impl Fixture {
    fn new(tag: &str, with_app_root: bool) -> Self {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let seq = FIXTURE_COUNTER.fetch_add(1, Ordering::SeqCst);
        let base = std::env::temp_dir().join(format!(
            "my-chat-protect-{tag}-{}-{seq}-{stamp}",
            std::process::id()
        ));
        let app_data = base.join("app-data");
        std::fs::create_dir_all(&app_data).expect("创建临时 app_data");
        let app_root = if with_app_root {
            let root = base.join("repo");
            std::fs::create_dir_all(root.join("src-tauri").join("src")).expect("建 src-tauri/src");
            std::fs::create_dir_all(root.join("src")).expect("建 src");
            std::fs::write(
                root.join("src-tauri").join("src").join("guard.rs"),
                b"// guard",
            )
            .expect("写 guard.rs");
            std::fs::write(
                root.join("src-tauri").join("src").join("protection.rs"),
                b"// protection",
            )
            .expect("写 protection.rs");
            Some(root)
        } else {
            None
        };
        Self {
            base,
            app_data,
            app_root,
        }
    }

    fn root(&self) -> Option<&Path> {
        self.app_root.as_deref()
    }

    fn write_status(&self, readonly: bool) {
        let dir = self.app_data.join("protection");
        std::fs::create_dir_all(&dir).expect("建 protection 目录");
        let status = serde_json::json!({
            "checked_at": 1,
            "ok": !readonly,
            "readonly": readonly,
            "violations": []
        });
        std::fs::write(dir.join("status.json"), status.to_string()).expect("写 status.json");
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn write_text(p: &Path, text: &str) {
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).expect("建父目录");
    }
    std::fs::write(p, text).expect("写测试文件");
}

fn read_text(p: &Path) -> String {
    std::fs::read_to_string(p).expect("读测试文件")
}

// ── SHA-256 ──────────────────────────────────────────────

#[test]
fn sha256_matches_known_vectors() {
    assert_eq!(
        sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}

// ── 写白名单 ──────────────────────────────────────────────

#[test]
fn normal_mode_write_rules() {
    let fx = Fixture::new("normal-rules", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    assert_eq!(read_app_mode_at(data), MODE_NORMAL);

    // app_data 普通路径允许
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("conversations/a.json"))).is_ok());
    // normal 拒 plugins/**
    let err = authorize_write_at(data, fx.root(), &s(&data.join("plugins/p1/main.js")))
        .expect_err("normal 模式应拒 plugins");
    assert!(err.starts_with("保护程序："), "错误文案前缀: {err}");
    // normal 拒 app_root/src/**
    assert!(authorize_write_at(data, fx.root(), &s(&root.join("src/a.ts"))).is_err());
    // 任何模式拒 protection/**
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("protection/x.json"))).is_err());
    // 根外路径拒绝
    let outside = std::env::temp_dir().join("my-chat-protect-outside.txt");
    assert!(authorize_write_at(data, fx.root(), &s(&outside)).is_err());
    // 含 .. 爬出 app_data 的路径拒绝
    let climb = format!("{}/../evil.txt", s(data));
    assert!(authorize_write_at(data, fx.root(), &climb).is_err());
}

#[test]
fn plugin_mode_write_rules() {
    let fx = Fixture::new("plugin-rules", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).expect("切插件模式");

    // plugin 可写 plugins/** 与 app_root/src/**
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("plugins/p1/main.js"))).is_ok());
    assert!(authorize_write_at(data, fx.root(), &s(&root.join("src/features/x.ts"))).is_ok());
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("models/a.json"))).is_ok());
    // src-tauri/src 始终拒写（含 protection.rs / guard.rs）
    assert!(authorize_write_at(data, fx.root(), &s(&root.join("src-tauri/src/guard.rs"))).is_err());
    assert!(authorize_write_at(
        data,
        fx.root(),
        &s(&root.join("src-tauri/src/protection.rs"))
    )
    .is_err());
    assert!(authorize_write_at(data, fx.root(), &s(&root.join("src-tauri/Cargo.toml"))).is_err());
    // protection 目录拒写
    assert!(
        authorize_write_at(data, fx.root(), &s(&data.join("protection/protected.json"))).is_err()
    );
    // 大小写变体不能绕过（Windows 不区分大小写）
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("PROTECTION/x.json"))).is_err());
    // 经 .. 从 plugins 跳到 protection
    let sneaky = format!("{}/plugins/../protection/x.json", s(data));
    assert!(authorize_write_at(data, fx.root(), &sneaky).is_err());
}

#[test]
fn readonly_state_only_allows_reports() {
    let fx = Fixture::new("readonly-rules", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).expect("切插件模式");
    fx.write_status(true);

    let err = authorize_write_at(data, fx.root(), &s(&data.join("conversations/a.json")))
        .expect_err("只读态应拒写");
    assert!(err.starts_with("保护程序：当前处于只读保护状态"), "{err}");
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("plugins/p1/main.js"))).is_err());
    assert!(authorize_write_at(data, fx.root(), &s(&root.join("src/a.ts"))).is_err());
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("protection/x.json"))).is_err());
    // 只读态仅 reports/** 允许
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("reports/baseline/r.json"))).is_ok());
    // 从 reports 爬去 protection 仍拒
    let climb = format!("{}/reports/../protection/x.json", s(data));
    assert!(authorize_write_at(data, fx.root(), &climb).is_err());
}

#[test]
fn verify_write_after_checks_app_root_and_rejects_core() {
    let fx = Fixture::new("verify", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");

    let ok_file = root.join("src").join("ok.ts");
    write_text(&ok_file, "ok");
    assert!(verify_write_after_at(data, fx.root(), &ok_file).is_ok());

    let bad_file = root.join("src-tauri").join("src").join("sneaky.rs");
    write_text(&bad_file, "bad");
    assert!(verify_write_after_at(data, fx.root(), &bad_file).is_err());
    assert!(!bad_file.exists(), "越界写入应被删除");
}

// ── 模式读写 ──────────────────────────────────────────────

#[test]
fn app_mode_read_write_and_readonly_guard() {
    let fx = Fixture::new("mode", false);
    let data = &fx.app_data;
    // 缺失 → normal
    assert_eq!(read_app_mode_at(data), MODE_NORMAL);
    // 非法值拒绝
    assert!(set_app_mode_at(data, "hacker").is_err());
    // 写入 plugin 并读回
    set_app_mode_at(data, MODE_PLUGIN).expect("写 plugin");
    assert_eq!(
        std::fs::read_to_string(data.join("app_mode.txt")).unwrap(),
        MODE_PLUGIN
    );
    assert_eq!(read_app_mode_at(data), MODE_PLUGIN);
    // 带空白/换行仍识别
    std::fs::write(data.join("app_mode.txt"), " plugin \n").unwrap();
    assert_eq!(read_app_mode_at(data), MODE_PLUGIN);
    // 非法内容归一为 normal
    std::fs::write(data.join("app_mode.txt"), "garbage").unwrap();
    assert_eq!(read_app_mode_at(data), MODE_NORMAL);
    // 切回 normal
    set_app_mode_at(data, MODE_NORMAL).expect("写 normal");
    assert_eq!(read_app_mode_at(data), MODE_NORMAL);
    // 只读保护态拒绝改为 plugin，允许 normal
    fx.write_status(true);
    let err = set_app_mode_at(data, MODE_PLUGIN).expect_err("只读态应拒切 plugin");
    assert_eq!(err, "保护程序：只读保护状态，请先修复受保护文件");
    assert!(set_app_mode_at(data, MODE_NORMAL).is_ok());
}

#[test]
fn protection_status_defaults_and_raw() {
    let fx = Fixture::new("status", false);
    let data = &fx.app_data;
    assert_eq!(read_status_raw_at(data), DEFAULT_STATUS_JSON);
    let parsed = read_status_parsed_at(data);
    assert!(parsed.ok && !parsed.readonly && parsed.violations.is_empty());

    let raw = r#"{"checked_at":123,"ok":false,"readonly":true,"violations":[]}"#;
    fx.write_status(true);
    let got = read_status_raw_at(data);
    assert!(got.contains("\"readonly\":true"));
    assert!(read_status_parsed_at(data).readonly);
    std::fs::write(data.join("protection").join("status.json"), raw).unwrap();
    assert_eq!(read_status_raw_at(data), raw);
}

// ── 启动哈希校验 ──────────────────────────────────────────

#[test]
fn startup_check_seed_then_ok_modified_missing() {
    let fx = Fixture::new("hash", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");

    // seed + ok
    let st = startup_check_at(data, Some(root), 1000);
    assert!(st.ok && !st.readonly && st.violations.is_empty());
    assert_eq!(st.checked_at, 1000);
    let manifest_raw = read_text(&data.join("protection").join("protected.json"));
    let manifest: serde_json::Value = serde_json::from_str(&manifest_raw).unwrap();
    assert_eq!(manifest["version"], 1);
    assert_eq!(manifest["algorithm"], "sha256");
    let files = manifest["files"].as_array().unwrap();
    assert_eq!(files.len(), 2);
    assert_eq!(files[0]["path"], "src-tauri/src/guard.rs");
    assert_eq!(files[1]["path"], "src-tauri/src/protection.rs");
    // status.json 已落盘且可解析
    let persisted = read_status_parsed_at(data);
    assert_eq!(persisted, st);
    // protection_status 原文与落盘一致
    assert_eq!(
        read_status_raw_at(data),
        read_text(&data.join("protection").join("status.json"))
    );

    // modified
    std::fs::write(root.join("src-tauri/src/guard.rs"), b"// tampered").unwrap();
    let st_mod = startup_check_at(data, Some(root), 2000);
    assert!(!st_mod.ok && st_mod.readonly);
    let v = st_mod
        .violations
        .iter()
        .find(|v| v.path == "src-tauri/src/guard.rs")
        .expect("应有 guard.rs 违规");
    assert_eq!(v.reason, "modified");
    assert_ne!(v.expected, v.actual);
    assert_eq!(v.actual, sha256_hex(b"// tampered"));
    assert!(read_status_parsed_at(data).readonly);

    // missing
    std::fs::remove_file(root.join("src-tauri/src/protection.rs")).unwrap();
    let st_missing = startup_check_at(data, Some(root), 3000);
    let vm = st_missing
        .violations
        .iter()
        .find(|v| v.path == "src-tauri/src/protection.rs")
        .expect("应有缺失违规");
    assert_eq!(vm.reason, "missing");

    // app_root 缺失（已安装形态）→ ok
    let fx2 = Fixture::new("hash-none", false);
    let st_none = startup_check_at(&fx2.app_data, None, 4000);
    assert!(st_none.ok && !st_none.readonly && st_none.violations.is_empty());
    assert!(fx2
        .app_data
        .join("protection")
        .join("status.json")
        .is_file());
}

#[test]
fn startup_seed_does_not_overwrite_existing_manifest() {
    let fx = Fixture::new("hash-seed", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    let pdir = data.join("protection");
    std::fs::create_dir_all(&pdir).unwrap();
    let fake = serde_json::json!({
        "version": 1,
        "algorithm": "sha256",
        "files": [{ "path": "src-tauri/src/guard.rs", "sha256": "00" }]
    });
    std::fs::write(pdir.join("protected.json"), fake.to_string()).unwrap();

    let st = startup_check_at(data, Some(root), 100);
    assert!(!st.ok && st.readonly);
    // 契约 §2.3 修订：manifest 必须恰好覆盖 PROTECTED_FILES 两项 ——
    // 少了 protection.rs 条目 → manifest_invalid（而不是静默放行）。
    let missing_entry = st
        .violations
        .iter()
        .find(|v| v.path == "src-tauri/src/protection.rs")
        .expect("应报 protection.rs 缺少 manifest 条目");
    assert_eq!(missing_entry.reason, "manifest_invalid");
    // manifest 未被 seed 覆盖
    let after = read_text(&pdir.join("protected.json"));
    assert!(after.contains("\"00\""));
}

// ── 暂存 / 接受 / 拒绝 / 回滚 ────────────────────────────

#[test]
fn stage_accept_then_rollback_existing_file() {
    let fx = Fixture::new("stage-accept-old", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();

    let target = root.join("src").join("features").join("x.ts");
    write_text(&target, "old-content");

    let pending_json = stage_write_at(data, fx.root(), &s(&target), "new-content", 1000).unwrap();
    let rec: ChangeRecord = serde_json::from_str(&pending_json).unwrap();
    // 全局 seq 在并行测试间单调递增，这里只校验 ID 形态：<毫秒>-<3位数字>
    let id_parts: Vec<&str> = rec.id.split('-').collect();
    assert_eq!(id_parts.len(), 2, "id={}", rec.id);
    assert!(!id_parts[0].is_empty() && id_parts[0].bytes().all(|c| c.is_ascii_digit()));
    assert_eq!(id_parts[1].len(), 3);
    assert_eq!(rec.time, 1000);
    assert!(rec.old_exists);
    assert_eq!(rec.old_content.as_deref(), Some("old-content"));
    assert_eq!(rec.new_content.as_deref(), Some("new-content"));
    assert!(rec.action.is_none());
    assert!(rec.accepted_at.is_none());
    // pending JSON 只含契约字段
    let pv: serde_json::Value = serde_json::from_str(&pending_json).unwrap();
    let mut keys: Vec<&str> = pv.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "id",
            "new_content",
            "old_content",
            "old_exists",
            "path",
            "time"
        ]
    );
    // pending 与快照已落盘
    assert!(data
        .join("plugin-mode/pending")
        .join(format!("{}.json", rec.id))
        .is_file());
    let snap = data
        .join("plugin-mode/snapshots")
        .join(&rec.id)
        .join("content");
    assert_eq!(read_text(&snap), "old-content");
    // 暂存阶段目标文件尚未改动
    assert_eq!(read_text(&target), "old-content");

    let accepted = accept_change_at(data, fx.root(), &rec.id, 2000).unwrap();
    assert!(Path::new(&accepted).ends_with("x.ts"));
    assert_eq!(read_text(&target), "new-content");
    assert!(!data
        .join("plugin-mode/pending")
        .join(format!("{}.json", rec.id))
        .exists());
    let change_file = data
        .join("plugin-mode/changes")
        .join(format!("{}.json", rec.id));
    let accepted_rec: ChangeRecord = serde_json::from_str(&read_text(&change_file)).unwrap();
    assert_eq!(accepted_rec.accepted_at, Some(2000));
    assert_eq!(accepted_rec.action.as_deref(), Some("write"));
    assert!(accepted_rec.rolled_back_at.is_none());

    rollback_change_at(data, fx.root(), &rec.id, 3000).unwrap();
    assert_eq!(read_text(&target), "old-content");
    let rolled: ChangeRecord = serde_json::from_str(&read_text(&change_file)).unwrap();
    assert_eq!(rolled.rolled_back_at, Some(3000));
}

#[test]
fn stage_accept_then_rollback_new_file_deletes_it() {
    let fx = Fixture::new("stage-accept-new", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();

    let target = root.join("src").join("brand-new.ts");
    let pending_json = stage_write_at(data, fx.root(), &s(&target), "hello", 4100).unwrap();
    let rec: ChangeRecord = serde_json::from_str(&pending_json).unwrap();
    assert!(!rec.old_exists);
    assert!(rec.old_content.is_none());
    assert!(!data
        .join("plugin-mode/snapshots")
        .join(&rec.id)
        .join("content")
        .exists());

    accept_change_at(data, fx.root(), &rec.id, 4200).unwrap();
    assert_eq!(read_text(&target), "hello");

    rollback_change_at(data, fx.root(), &rec.id, 4300).unwrap();
    assert!(!target.exists());
}

#[test]
fn reject_restores_existing_and_deletes_new() {
    let fx = Fixture::new("reject", true);
    let data = &fx.app_data;
    set_app_mode_at(data, MODE_PLUGIN).unwrap();

    // 旧文件存在 → 恢复旧内容
    let existing = data.join("plugins").join("p1").join("main.js");
    write_text(&existing, "original");
    let pj = stage_write_at(data, fx.root(), &s(&existing), "proposed", 5000).unwrap();
    let rec: ChangeRecord = serde_json::from_str(&pj).unwrap();
    assert!(rec.old_exists);
    reject_change_at(data, fx.root(), &rec.id).unwrap();
    assert_eq!(read_text(&existing), "original");
    assert!(!data
        .join("plugin-mode/pending")
        .join(format!("{}.json", rec.id))
        .exists());
    assert!(!data.join("plugin-mode/snapshots").join(&rec.id).exists());
    assert!(!data
        .join("plugin-mode/changes")
        .join(format!("{}.json", rec.id))
        .exists());

    // 旧文件不存在 → 若目标被本次新建则删文件
    let fresh = data.join("plugins").join("p2").join("new.js");
    let pj2 = stage_write_at(data, fx.root(), &s(&fresh), "new", 5100).unwrap();
    let rec2: ChangeRecord = serde_json::from_str(&pj2).unwrap();
    assert!(!rec2.old_exists);
    write_text(&fresh, "new"); // 模拟目标被新建
    reject_change_at(data, fx.root(), &rec2.id).unwrap();
    assert!(!fresh.exists());
    assert!(!data
        .join("plugin-mode/pending")
        .join(format!("{}.json", rec2.id))
        .exists());
}

#[test]
fn stage_requires_plugin_mode_and_not_readonly() {
    let fx = Fixture::new("stage-guards", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    let target = root.join("src").join("a.ts");

    // normal 模式拒暂存
    let err = stage_write_at(data, fx.root(), &s(&target), "x", 6000).unwrap_err();
    assert!(err.starts_with("保护程序："));

    set_app_mode_at(data, MODE_PLUGIN).unwrap();
    // 不在可写区（app_data/plugins 与 app_root/src 之外）拒暂存
    assert!(stage_write_at(
        data,
        fx.root(),
        &s(&data.join("conversations/x.json")),
        "x",
        6001
    )
    .is_err());
    assert!(stage_write_at(
        data,
        fx.root(),
        &s(&root.join("src-tauri/src/guard.rs")),
        "x",
        6002
    )
    .is_err());

    // 暂存成功后再进只读态 → accept 被拒
    let pj = stage_write_at(data, fx.root(), &s(&target), "x", 6003).unwrap();
    let rec: ChangeRecord = serde_json::from_str(&pj).unwrap();
    fx.write_status(true);
    let aerr = accept_change_at(data, fx.root(), &rec.id, 6004).unwrap_err();
    assert_eq!(aerr, "保护程序：只读保护状态，请先修复受保护文件");
    let serr = stage_write_at(data, fx.root(), &s(&target), "y", 6005).unwrap_err();
    assert!(serr.starts_with("保护程序："));
}

#[test]
fn invalid_change_id_is_rejected() {
    let fx = Fixture::new("bad-id", true);
    let data = &fx.app_data;
    assert!(accept_change_at(data, fx.root(), "../evil", 1).is_err());
    assert!(reject_change_at(data, fx.root(), "abc").is_err());
    assert!(rollback_change_at(data, fx.root(), "../evil", 1).is_err());
}

// ── 直写自动快照 ──────────────────────────────────────────

#[test]
fn direct_write_auto_snapshot_and_rollback() {
    let fx = Fixture::new("direct", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();

    // 1) 覆盖已有文件
    let file = root.join("src").join("a.ts");
    write_text(&file, "old");
    let id = auto_snapshot_direct_at(data, fx.root(), &file, 7000)
        .unwrap()
        .expect("plugin 可写区应生成快照");
    let change_file = data.join("plugin-mode/changes").join(format!("{id}.json"));
    let rec: ChangeRecord = serde_json::from_str(&read_text(&change_file)).unwrap();
    assert_eq!(rec.action.as_deref(), Some("direct"));
    assert!(rec.old_exists);
    assert!(rec.old_content.is_none());
    assert!(rec.new_content.is_none());
    assert_eq!(
        read_text(&data.join("plugin-mode/snapshots").join(&id).join("content")),
        "old"
    );
    // 模拟直写覆盖，再回滚
    write_text(&file, "new");
    rollback_change_at(data, fx.root(), &id, 7100).unwrap();
    assert_eq!(read_text(&file), "old");
    let rolled: ChangeRecord = serde_json::from_str(&read_text(&change_file)).unwrap();
    assert_eq!(rolled.rolled_back_at, Some(7100));

    // 2) 新建文件：old_exists=false，回滚删除
    let fresh = root.join("src").join("fresh.ts");
    let id2 = auto_snapshot_direct_at(data, fx.root(), &fresh, 7200)
        .unwrap()
        .expect("应生成快照记录");
    let rec2: ChangeRecord = serde_json::from_str(&read_text(
        &data.join("plugin-mode/changes").join(format!("{id2}.json")),
    ))
    .unwrap();
    assert!(!rec2.old_exists);
    assert!(!data
        .join("plugin-mode/snapshots")
        .join(&id2)
        .join("content")
        .exists());
    write_text(&fresh, "brand new");
    rollback_change_at(data, fx.root(), &id2, 7300).unwrap();
    assert!(!fresh.exists());

    // 3) 删除目录：递归快照，回滚整棵恢复
    let dir = data.join("plugins").join("demo");
    write_text(&dir.join("manifest.json"), "{}");
    write_text(&dir.join("sub").join("entry.js"), "console.log(1)");
    let id3 = auto_snapshot_direct_at(data, fx.root(), &dir, 7400)
        .unwrap()
        .expect("目录应生成快照");
    std::fs::remove_dir_all(&dir).unwrap();
    rollback_change_at(data, fx.root(), &id3, 7500).unwrap();
    assert_eq!(read_text(&dir.join("manifest.json")), "{}");
    assert_eq!(
        read_text(&dir.join("sub").join("entry.js")),
        "console.log(1)"
    );

    // 4) 非可写区 / normal 模式不生成快照
    let other = data.join("conversations").join("c.json");
    assert!(auto_snapshot_direct_at(data, fx.root(), &other, 7600)
        .unwrap()
        .is_none());
    set_app_mode_at(data, MODE_NORMAL).unwrap();
    assert!(auto_snapshot_direct_at(data, fx.root(), &file, 7700)
        .unwrap()
        .is_none());
}

// ── 列表与 ID ─────────────────────────────────────────────

#[test]
fn list_changes_sorted_desc_and_skips_bad_files() {
    let fx = Fixture::new("list", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();

    let a = root.join("src").join("a.ts");
    let b = root.join("src").join("b.ts");
    let c = root.join("src").join("c.ts");
    write_text(&a, "a");
    write_text(&b, "b");
    write_text(&c, "c");
    auto_snapshot_direct_at(data, fx.root(), &a, 1000).unwrap();
    auto_snapshot_direct_at(data, fx.root(), &b, 3000).unwrap();
    auto_snapshot_direct_at(data, fx.root(), &c, 2000).unwrap();
    // 坏文件跳过
    write_text(&data.join("plugin-mode/changes/bad.json"), "{not json");
    write_text(&data.join("plugin-mode/changes/notes.txt"), "ignore me");

    let arr: Vec<ChangeRecord> = serde_json::from_str(&list_changes_at(data)).unwrap();
    assert_eq!(arr.len(), 3);
    let times: Vec<u64> = arr.iter().map(|r| r.time).collect();
    assert_eq!(times, vec![3000, 2000, 1000]);

    // 空/不存在目录 → []
    let fx2 = Fixture::new("list-empty", false);
    assert_eq!(list_changes_at(&fx2.app_data), "[]");
}

#[test]
fn change_id_is_monotonic_with_three_digit_seq() {
    let mut seq = ChangeSeq::default();
    assert_eq!(next_change_id_with(&mut seq, 100), "100-001");
    assert_eq!(next_change_id_with(&mut seq, 100), "100-002");
    assert_eq!(next_change_id_with(&mut seq, 100), "100-003");
    assert_eq!(next_change_id_with(&mut seq, 101), "101-001");
    // 时钟回拨仍单调
    assert_eq!(next_change_id_with(&mut seq, 90), "101-002");
}

// ── 复核修复波（W2-F）：根保护 / 受保护路径 / 坏 status / manifest / 只读 ──

#[test]
fn protected_roots_are_rejected_in_all_modes() {
    for plugin in [false, true] {
        let fx = Fixture::new(
            if plugin {
                "roots-plugin"
            } else {
                "roots-normal"
            },
            true,
        );
        let data = &fx.app_data;
        let root = fx.app_root.as_ref().expect("app_root");
        if plugin {
            set_app_mode_at(data, MODE_PLUGIN).unwrap();
        }
        // 规则 0：app_data 根自身
        let e = authorize_write_at(data, fx.root(), &s(data)).expect_err("app_data 根应拒");
        assert!(e.starts_with("保护程序："), "{e}");
        // 规则 0：app_data/plugins 根目录（含尾斜杠写法）
        let e = authorize_write_at(data, fx.root(), &s(&data.join("plugins")))
            .expect_err("plugins 根应拒");
        assert!(e.starts_with("保护程序："), "{e}");
        assert!(authorize_write_at(data, fx.root(), &format!("{}/plugins/", s(data))).is_err());
        // 规则 0：app_root 根自身
        assert!(authorize_write_at(data, fx.root(), &s(root)).is_err());
        // 规则 0：app_root/src 根目录（含尾斜杠写法）
        let e = authorize_write_at(data, fx.root(), &s(&root.join("src"))).expect_err("src 根应拒");
        assert!(e.starts_with("保护程序："), "{e}");
        assert!(authorize_write_at(data, fx.root(), &format!("{}/src/", s(root))).is_err());
        // 兜底判定同口径
        assert!(is_protected_root_at(data, fx.root(), data));
        assert!(is_protected_root_at(data, fx.root(), &data.join("plugins")));
        assert!(is_protected_root_at(data, fx.root(), root));
        assert!(is_protected_root_at(data, fx.root(), &root.join("src")));
        assert!(!is_protected_root_at(
            data,
            fx.root(),
            &root.join("src/a.ts")
        ));
        assert!(!is_protected_root_at(
            data,
            fx.root(),
            &data.join("plugins/p1/main.js")
        ));
    }
}

#[test]
fn ipc_never_writes_app_mode_plugin_mode_or_protection() {
    for plugin in [false, true] {
        let fx = Fixture::new("mode-protect", true);
        let data = &fx.app_data;
        if plugin {
            set_app_mode_at(data, MODE_PLUGIN).unwrap();
        }
        for bad in [
            data.join("app_mode.txt"),
            data.join("APP_MODE.TXT"),
            data.join("plugin-mode"),
            data.join("plugin-mode/changes/1.json"),
            data.join("plugin-mode/pending/1.json"),
            data.join("protection"),
            data.join("protection/status.json"),
        ] {
            let err = authorize_write_at(data, fx.root(), &s(&bad)).unwrap_err();
            assert!(err.starts_with("保护程序："), "{bad:?} → {err}");
        }
        // `..` 绕回同样拒
        let sneaky = format!("{}/reports/../app_mode.txt", s(data));
        assert!(authorize_write_at(data, fx.root(), &sneaky).is_err());
        // app_mode.txt 仍只能经 set_app_mode 修改
        set_app_mode_at(data, MODE_NORMAL).expect("set_app_mode 应正常");
        assert_eq!(read_app_mode_at(data), MODE_NORMAL);
    }
}

#[test]
fn corrupt_status_file_is_fail_closed() {
    let fx = Fixture::new("status-corrupt", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();
    let pdir = data.join("protection");
    std::fs::create_dir_all(&pdir).unwrap();
    std::fs::write(pdir.join("status.json"), "{not json").unwrap();

    let parsed = read_status_parsed_at(data);
    assert!(!parsed.ok && parsed.readonly);
    assert!(parsed
        .violations
        .iter()
        .any(|v| v.reason == "status_corrupt"));

    // protection_status 原文变成可解析的 fail-closed JSON
    let raw = read_status_raw_at(data);
    let raw_parsed: ProtectionStatus =
        serde_json::from_str(&raw).expect("坏 status 应返回 fail-closed JSON");
    assert!(raw_parsed.readonly && !raw_parsed.ok);

    // 写白名单按只读保护态生效：仅 reports/** 允许
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("conversations/a.json"))).is_err());
    assert!(authorize_write_at(data, fx.root(), &s(&root.join("src/a.ts"))).is_err());
    assert!(authorize_write_at(data, fx.root(), &s(&data.join("reports/x.json"))).is_ok());
    assert_eq!(
        set_app_mode_at(data, MODE_PLUGIN).unwrap_err(),
        "保护程序：只读保护状态，请先修复受保护文件"
    );

    // 合法 JSON 但缺少必需字段 → 同样 fail-closed
    std::fs::write(pdir.join("status.json"), r#"{"readonly":false}"#).unwrap();
    assert!(read_status_parsed_at(data).readonly);
    assert!(!read_status_parsed_at(data).ok);
}

#[test]
fn startup_seed_missing_protected_file_does_not_write_manifest_and_self_heals() {
    let fx = Fixture::new("seed-missing", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    let guard = root.join("src-tauri/src/guard.rs");
    let original = std::fs::read(&guard).unwrap();
    std::fs::remove_file(&guard).unwrap();

    let st = startup_check_at(data, Some(root), 100);
    assert!(!st.ok && st.readonly);
    assert!(st
        .violations
        .iter()
        .any(|v| v.path == "src-tauri/src/guard.rs" && v.reason == "missing"));
    // 不写 manifest（不毒化清单），status.json 落盘为只读
    assert!(!data.join("protection/protected.json").exists());
    assert!(read_status_parsed_at(data).readonly);

    // 文件恢复后下次启动自愈：重新 seed 并校验通过
    std::fs::write(&guard, original).unwrap();
    let st2 = startup_check_at(data, Some(root), 200);
    assert!(st2.ok && !st2.readonly && st2.violations.is_empty());
    assert!(data.join("protection/protected.json").is_file());
}

fn write_manifest(data: &Path, m: &serde_json::Value) {
    let pdir = data.join("protection");
    std::fs::create_dir_all(&pdir).unwrap();
    std::fs::write(pdir.join("protected.json"), m.to_string()).unwrap();
}

#[test]
fn startup_manifest_must_exactly_cover_protected_files() {
    let fx = Fixture::new("manifest-shape", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    let g = sha256_hex(b"// guard");
    let p = sha256_hex(b"// protection");
    let pdir = data.join("protection");

    // 非法 JSON → manifest_invalid + 只读，且不覆盖损坏的 manifest
    std::fs::create_dir_all(&pdir).unwrap();
    std::fs::write(pdir.join("protected.json"), "{oops").unwrap();
    let st = startup_check_at(data, Some(root), 1);
    assert!(!st.ok && st.readonly);
    assert!(st.violations.iter().any(|v| v.reason == "manifest_invalid"));
    assert_eq!(read_text(&pdir.join("protected.json")), "{oops");

    // 多了未知条目
    write_manifest(
        data,
        &serde_json::json!({
            "version": 1, "algorithm": "sha256",
            "files": [
                {"path": "src-tauri/src/guard.rs", "sha256": g},
                {"path": "src-tauri/src/protection.rs", "sha256": p},
                {"path": "src-tauri/src/main.rs", "sha256": "00"}
            ]
        }),
    );
    let st = startup_check_at(data, Some(root), 2);
    assert!(!st.ok && st.readonly);
    assert!(st.violations.iter().any(|v| v.reason == "manifest_invalid"));

    // 重复条目
    write_manifest(
        data,
        &serde_json::json!({
            "version": 1, "algorithm": "sha256",
            "files": [
                {"path": "src-tauri/src/guard.rs", "sha256": g},
                {"path": "src-tauri/src/guard.rs", "sha256": g}
            ]
        }),
    );
    let st = startup_check_at(data, Some(root), 3);
    assert!(!st.ok && st.readonly);
    assert!(st.violations.iter().any(|v| v.reason == "manifest_invalid"));

    // 少条目（只有 guard.rs）
    write_manifest(
        data,
        &serde_json::json!({
            "version": 1, "algorithm": "sha256",
            "files": [{"path": "src-tauri/src/guard.rs", "sha256": g}]
        }),
    );
    let st = startup_check_at(data, Some(root), 4);
    assert!(!st.ok && st.readonly);
    assert!(st
        .violations
        .iter()
        .any(|v| v.path == "src-tauri/src/protection.rs" && v.reason == "manifest_invalid"));

    // 算法非 sha256
    write_manifest(
        data,
        &serde_json::json!({
            "version": 1, "algorithm": "md5",
            "files": [
                {"path": "src-tauri/src/guard.rs", "sha256": g},
                {"path": "src-tauri/src/protection.rs", "sha256": p}
            ]
        }),
    );
    let st = startup_check_at(data, Some(root), 5);
    assert!(!st.ok && st.readonly);
    assert!(st
        .violations
        .iter()
        .any(|v| v.reason == "manifest_invalid" && v.actual == "md5"));

    // 恰好两项但哈希不对 → modified
    write_manifest(
        data,
        &serde_json::json!({
            "version": 1, "algorithm": "sha256",
            "files": [
                {"path": "src-tauri/src/guard.rs", "sha256": "deadbeef"},
                {"path": "src-tauri/src/protection.rs", "sha256": p}
            ]
        }),
    );
    let st = startup_check_at(data, Some(root), 6);
    assert!(!st.ok && st.readonly);
    assert_eq!(st.violations.len(), 1);
    assert_eq!(st.violations[0].path, "src-tauri/src/guard.rs");
    assert_eq!(st.violations[0].reason, "modified");
    assert_eq!(st.violations[0].expected, "deadbeef");
}

#[test]
fn readonly_rejects_reject_and_rollback() {
    let fx = Fixture::new("readonly-reject-rollback", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();

    let target = root.join("src").join("a.ts");
    write_text(&target, "old");
    let pj = stage_write_at(data, fx.root(), &s(&target), "new", 9200).unwrap();
    let rec: ChangeRecord = serde_json::from_str(&pj).unwrap();

    let rolled_target = root.join("src").join("b.ts");
    write_text(&rolled_target, "b-old");
    let change_id = auto_snapshot_direct_at(data, fx.root(), &rolled_target, 9201)
        .unwrap()
        .expect("应生成 direct 记录");

    fx.write_status(true);
    assert_eq!(
        reject_change_at(data, fx.root(), &rec.id).unwrap_err(),
        "保护程序：只读保护状态，请先修复受保护文件"
    );
    assert_eq!(
        rollback_change_at(data, fx.root(), &change_id, 9202).unwrap_err(),
        "保护程序：只读保护状态，请先修复受保护文件"
    );
    // 目标未被改动，pending 仍在
    assert_eq!(read_text(&target), "old");
    assert!(data
        .join("plugin-mode/pending")
        .join(format!("{}.json", rec.id))
        .is_file());
}

#[test]
fn plugin_direct_delete_of_writable_entries_snapshots_and_rolls_back() {
    let fx = Fixture::new("delete-snap", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();

    // plugins/x
    let plugin_file = data.join("plugins").join("x").join("main.js");
    write_text(&plugin_file, "plugin-old");
    assert!(authorize_write_at(data, fx.root(), &s(&plugin_file)).is_ok());
    let id = auto_snapshot_delete_at(data, fx.root(), &plugin_file, 8000)
        .unwrap()
        .expect("应生成快照");
    std::fs::remove_file(&plugin_file).unwrap();
    rollback_change_at(data, fx.root(), &id, 8100).unwrap();
    assert_eq!(read_text(&plugin_file), "plugin-old");

    // app_root/src/x
    let src_file = root.join("src").join("x").join("mod.ts");
    write_text(&src_file, "src-old");
    assert!(authorize_write_at(data, fx.root(), &s(&src_file)).is_ok());
    let id2 = auto_snapshot_delete_at(data, fx.root(), &src_file, 8200)
        .unwrap()
        .expect("应生成快照");
    std::fs::remove_file(&src_file).unwrap();
    rollback_change_at(data, fx.root(), &id2, 8300).unwrap();
    assert_eq!(read_text(&src_file), "src-old");
}

#[test]
fn auto_snapshot_fails_closed_for_writable_roots_and_snapshot_errors() {
    let fx = Fixture::new("snap-fail", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();

    // classify 失败的根（plugins / src 根自身）→ Err，不再静默 Ok(None)
    assert!(auto_snapshot_direct_at(data, fx.root(), &data.join("plugins"), 9000).is_err());
    assert!(auto_snapshot_direct_at(data, fx.root(), &root.join("src"), 9001).is_err());
    assert!(auto_snapshot_delete_at(data, fx.root(), &data.join("plugins"), 9002).is_err());
    assert!(auto_snapshot_delete_at(data, fx.root(), &root.join("src"), 9003).is_err());

    // 快照本身失败（snapshots 路径被普通文件占住）→ Err，阻断写入
    let target = root.join("src").join("blocked.ts");
    write_text(&target, "old");
    write_text(&data.join("plugin-mode").join("snapshots"), "not-a-dir");
    let err = auto_snapshot_direct_at(data, fx.root(), &target, 9004).expect_err("快照失败应阻断");
    assert!(err.starts_with("保护程序："), "{err}");
}

#[test]
fn auto_snapshot_delete_skips_nonexistent_target_but_write_records_new_file() {
    let fx = Fixture::new("del-missing", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();

    let ghost = root.join("src").join("ghost.ts");
    assert!(!ghost.exists());
    assert!(auto_snapshot_delete_at(data, fx.root(), &ghost, 9100)
        .unwrap()
        .is_none());
    assert_eq!(list_changes_at(data), "[]");

    // 写路径对新建文件仍留 old_exists=false 记录（回滚可删）
    let fresh = root.join("src").join("fresh.ts");
    let id = auto_snapshot_direct_at(data, fx.root(), &fresh, 9101)
        .unwrap()
        .expect("新建文件应有 direct 记录");
    let arr: Vec<ChangeRecord> = serde_json::from_str(&list_changes_at(data)).unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0].id, id);
    assert!(!arr[0].old_exists);
}

#[test]
fn accept_rejects_tampered_pending_path() {
    let fx = Fixture::new("tampered-pending", true);
    let data = &fx.app_data;
    let root = fx.app_root.as_ref().expect("app_root");
    set_app_mode_at(data, MODE_PLUGIN).unwrap();
    let target = root.join("src").join("real.ts");
    write_text(&target, "old");
    let pj = stage_write_at(data, fx.root(), &s(&target), "new", 9300).unwrap();
    let mut rec: ChangeRecord = serde_json::from_str(&pj).unwrap();
    let pending = data
        .join("plugin-mode/pending")
        .join(format!("{}.json", rec.id));

    // 篡改 pending 的 path：保护目录 / 根外穿越 / app_data 非可写区 / src-tauri
    for evil in [
        s(&data.join("protection").join("evil.json")),
        format!("{}/../escaped.txt", s(root)),
        s(&data.join("conversations").join("evil.json")),
        s(&root.join("src-tauri/src/guard.rs")),
    ] {
        rec.path = evil.clone();
        write_text(&pending, &serde_json::to_string(&rec).unwrap());
        let err = accept_change_at(data, fx.root(), &rec.id, 9301).unwrap_err();
        assert!(err.starts_with("保护程序："), "{evil} → {err}");
    }
    assert_eq!(read_text(&target), "old");
    assert!(!data.join("protection").join("evil.json").exists());
    assert!(!fx.base.join("escaped.txt").exists());
}

#[test]
fn plugin_mode_without_app_root_cannot_write_src() {
    let fx = Fixture::new("no-app-root", false);
    let data = &fx.app_data;
    set_app_mode_at(data, MODE_PLUGIN).unwrap();
    let fake_src = fx.base.join("repo").join("src").join("a.ts");
    std::fs::create_dir_all(fake_src.parent().unwrap()).unwrap();
    let err = authorize_write_at(data, None, &s(&fake_src)).unwrap_err();
    assert!(err.starts_with("保护程序："), "{err}");
    assert!(auto_snapshot_direct_at(data, None, &fake_src, 9400)
        .unwrap()
        .is_none());
    assert!(!fake_src.exists());
}
