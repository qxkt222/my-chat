//! tests — legacy_migration 的合成 fixture 测试（临时目录 + 假 migrate CLI；不碰真机数据）。

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde_json::{json, Value};

use super::cli::MigrateCli;
use super::state::*;
use super::{pipeline, util};

struct TempRoot {
    base: PathBuf,
    old: PathBuf,
    m: MigPaths,
}

impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

fn temp_root(tag: &str) -> TempRoot {
    let base = std::env::temp_dir().join(format!(
        "my-chat-migtest-{tag}-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let old = base.join("com.my-chat");
    std::fs::create_dir_all(&old).unwrap();
    let m = MigPaths::from_roots(&old, &old.join("v6"));
    TempRoot { base, old, m }
}

fn write_file(path: &Path, bytes: &[u8]) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(path, bytes).unwrap();
}

fn seed_tree(m: &MigPaths, tree: &str, kvs: &[(&str, &str)]) {
    let db = sled::Config::new()
        .path(&m.old_sled)
        .flush_every_ms(None)
        .open()
        .unwrap();
    let t = db.open_tree(tree).unwrap();
    for (k, v) in kvs {
        t.insert(k.as_bytes(), v.as_bytes()).unwrap();
    }
    db.flush().unwrap();
    drop(db);
}

/// 旧根全部普通文件（相对路径 → (size, sha256)）。
fn hash_old_root(old: &Path) -> BTreeMap<String, (u64, String)> {
    fn walk(dir: &Path, base: &Path, out: &mut BTreeMap<String, (u64, String)>) {
        let mut entries: Vec<_> = std::fs::read_dir(dir).unwrap().flatten().collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for e in entries {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if p.is_dir() {
                // 新根 v6 / 回滚产物 v6.rolledback-* 位于旧根内，但不属于旧数据
                if p.parent() == Some(base) && (name == "v6" || name.starts_with("v6.")) {
                    continue;
                }
                walk(&p, base, out);
            } else if p.is_file() {
                let rel = util::forward_slashes(p.strip_prefix(base).unwrap());
                out.insert(rel, util::sha256_file(&p).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(old, old, &mut out);
    out
}

fn read_json(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn fake_cli(base: &Path, verify_json: &str, verify_exit: i32) -> MigrateCli {
    #[cfg(windows)]
    {
        let script = base.join(format!(
            "fake-migrate-{}.cmd",
            uuid::Uuid::new_v4().simple()
        ));
        let text = format!(
            "@echo off\r\nif \"%2\"==\"convert\" goto convert\r\nif \"%2\"==\"verify\" goto verify\r\nexit /b 2\r\n:convert\r\necho {{\"type\":\"progress\",\"phase\":\"convert\",\"entity\":\"messages\",\"done\":1,\"total\":2}}\r\necho {{\"type\":\"result\",\"phase\":\"convert\",\"ok\":true,\"status\":\"ok\"}}\r\nexit /b 0\r\n:verify\r\n> \"%MYCHAT_MIGRATION_DIR%\\verify-node.json\" echo {verify_json}\r\nexit /b {verify_exit}\r\n"
        );
        std::fs::write(&script, text).unwrap();
        MigrateCli {
            program: PathBuf::from("cmd.exe"),
            base_args: vec!["/C".to_string(), script.to_string_lossy().into_owned()],
        }
    }
    #[cfg(not(windows))]
    {
        let script = base.join(format!("fake-migrate-{}.sh", uuid::Uuid::new_v4().simple()));
        let text = format!(
            "#!/bin/sh\nif [ \"$2\" = \"convert\" ]; then echo '{{\"type\":\"progress\",\"phase\":\"convert\",\"entity\":\"messages\",\"done\":1,\"total\":2}}'; exit 0; fi\nif [ \"$2\" = \"verify\" ]; then printf '%s\\n' '{verify_json}' > \"$MYCHAT_MIGRATION_DIR/verify-node.json\"; exit {verify_exit}; fi\nexit 2\n"
        );
        std::fs::write(&script, text).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        MigrateCli {
            program: script,
            base_args: Vec::new(),
        }
    }
}

const OK_VERIFY_NODE: &str = r#"{"v":1,"status":"ok","entities":[{"entity":"conversations","srcCount":1,"dstCount":1,"skipped":0,"rawArchived":0,"dropped":0,"roundtripOk":1,"roundtripFail":0,"failures":[]},{"entity":"messages","srcCount":2,"dstCount":2,"skipped":0,"rawArchived":0,"dropped":0,"roundtripOk":2,"roundtripFail":0,"failures":[]},{"entity":"unknown:zzz_unknown","srcCount":1,"dstCount":0,"skipped":0,"rawArchived":1,"dropped":0,"roundtripOk":0,"roundtripFail":0,"failures":[]}],"failures":[],"warnings":[],"derived":{"galleryAssets":2}}"#;

const FAIL_VERIFY_NODE: &str = r#"{"v":1,"status":"failed","entities":[{"entity":"messages","srcCount":2,"dstCount":1,"skipped":0,"rawArchived":0,"dropped":0,"roundtripOk":1,"roundtripFail":1,"failures":[{"key":"m:c2:m2","code":"roundtrip"}]}],"failures":[{"entity":"messages","key":"m:c2:m2","code":"roundtrip","message":"roundtrip mismatch"}],"warnings":[],"derived":{}}"#;

/// 构造合成旧根（Windows 上含 DPAPI 密文与明文 adapter key）。返回各明文/引用期望。
#[cfg(windows)]
struct Fixture {
    model_secret: String,
    setting_secret: String,
    mcp_secret: String,
    adapter_secret: String,
    locked_setting: String,
}

#[cfg(windows)]
fn build_fixture(t: &TempRoot) -> Fixture {
    let protect = |s: &str| B64.encode(crate::platform::protect(s.as_bytes()).unwrap());
    let model_secret = "sk-model-legacy-secret-111111".to_string();
    let setting_secret = "tavily-secret-value-222222".to_string();
    let mcp_secret = "mcp-env-token-secret-333333".to_string();
    let adapter_secret = "adapter-plaintext-key-444444".to_string();
    let locked_setting = "ENC:@@@this-is-not-valid-base64@@@".to_string();

    let model = json!({
        "name": "DeepSeek", "provider": "deepseek", "api_url": "https://api.deepseek.com",
        "api_key_encrypted": format!("ENC:{}", protect(&model_secret)),
        "model": "deepseek-chat", "params_json": "{\"temperature\":0.7}"
    });
    let model_no_key = json!({"name":"Local","provider":"llama","api_url":"http://127.0.0.1:8080","api_key_encrypted":"","model":"qwen","params_json":"{}"});
    let mcp = json!({
        "id": "3f2a", "name": "my mcp", "command": "npx", "args": ["-y", "srv"],
        "env": {"TOKEN": format!("enc:v1:{}", protect(&mcp_secret)), "EMPTY": ""},
        "enabled": true, "created_at": "2026-01-01T00:00:00Z"
    });
    seed_tree(
        &t.m,
        "models",
        &[
            ("m:DeepSeek", &model.to_string()),
            ("m:Local", &model_no_key.to_string()),
        ],
    );
    seed_tree(
        &t.m,
        "settings",
        &[
            (
                "s:search_tavily_key",
                &format!("ENC:{}", protect(&setting_secret)),
            ),
            ("s:theme", "dark"),
            ("s:webdav_password", "legacy-plain-password-555555"),
            ("s:deepl_key", &locked_setting),
            ("s:active_model", "DeepSeek"),
        ],
    );
    seed_tree(&t.m, "mcp_servers", &[("ms:3f2a", &mcp.to_string())]);
    seed_tree(
        &t.m,
        "conversations",
        &[(
            "c:c1",
            r#"{"id":"c1","title":"会话一","model_name":"DeepSeek","system_prompt":"sys","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z","work_mode":"work"}"#,
        )],
    );
    seed_tree(
        &t.m,
        "messages",
        &[
            (
                "m:c1:m1",
                r#"{"id":"m1","conv_id":"c1","role":"user","content":"你好","timestamp":"2026-01-01T00:00:01Z","token_count":2,"seq":0}"#,
            ),
            (
                "m:c1:m2",
                r#"{"id":"m2","conv_id":"c1","role":"assistant","content":"你好！","timestamp":"2026-01-01T00:00:02Z","token_count":3,"seq":1}"#,
            ),
        ],
    );
    seed_tree(&t.m, "db_meta", &[("meta:version", "3")]);
    seed_tree(
        &t.m,
        "zzz_unknown",
        &[("u:1", r#"{"note":"unknown tree stays raw"}"#)],
    );

    // 文件库实体
    write_file(
        &t.old.join("characters/c1.json"),
        br#"{"id":"c1","name":"Card","avatarPath":"C:\\old\\characters\\avatars\\c1.png"}"#,
    );
    write_file(
        &t.old.join("characters/avatars/c1.png"),
        b"\x89PNG\r\n\x1a\nsynthetic-avatar",
    );
    write_file(
        &t.old.join("characters/avatars/emotions/c1/happy.png"),
        b"\x89PNG\r\n\x1a\nemotion",
    );
    write_file(
        &t.old.join("presets/p1.json"),
        br#"{"id":"p1","name":"Preset"}"#,
    );
    write_file(
        &t.old.join("games/g1/manifest.json"),
        br#"{"schemaVersion":1,"id":"g1"}"#,
    );
    write_file(&t.old.join("plugins/u1/manifest.json"), br#"{"id":"u1"}"#);
    write_file(&t.old.join("generated/img1.png"), b"\x89PNG\r\n\x1a\ngen");
    write_file(&t.old.join("exports/e1.json"), br#"{"export":true}"#);
    // 仅列清单实体
    write_file(&t.old.join("knowledge/kb1/doc.txt"), "知识原文".as_bytes());
    write_file(
        &t.old.join("tavern/t1.json"),
        br#"{"id":"t1","messages":[]}"#,
    );
    write_file(
        &t.old.join("simulation/s1.json"),
        br#"{"id":"s1","messages":[]}"#,
    );
    write_file(&t.old.join("lorebooks/lb1.json"), br#"{"id":"lb1"}"#);
    write_file(&t.old.join("lorebook.json"), br#"{"entries":[]}"#);
    write_file(&t.old.join("reports/baseline/1.json"), br#"{"ok":true}"#);
    write_file(&t.old.join("protection/status.json"), br#"{"ok":true}"#);
    write_file(&t.old.join("plugin-mode/pending/p.json"), br"{}");
    write_file(&t.old.join("app_mode.txt"), b"normal");
    write_file(&t.old.join("startup.marker"), b"1");
    let adapter = json!({"id":"my-adapter.1","name":"My Adapter","mode":"simple","api_url":"https://api.example.invalid/v1","api_key_encrypted": adapter_secret});
    write_file(
        &t.old.join("adapters/my-adapter.1.json"),
        adapter.to_string().as_bytes(),
    );
    write_file(&t.old.join("adapters/broken.json"), b"{not json");
    // 排除/丢弃
    write_file(&t.old.join("updates/setup.exe"), b"old-update-binary");
    write_file(
        &t.old.join("components/llama/llama-server.exe"),
        b"MZ-binary",
    );
    write_file(&t.old.join("schema_version.txt"), b"3");
    write_file(&t.old.join("chat_errors.log"), b"log line");
    // 旧根 v6 目录之外的 rolledback 兄弟不应存在；新根由 pipeline 创建

    Fixture {
        model_secret,
        setting_secret,
        mcp_secret,
        adapter_secret,
        locked_setting,
    }
}

#[cfg(windows)]
#[test]
fn full_pipeline_complete_is_lossless_idempotent_and_never_leaks_plaintext() {
    let t = temp_root("full");
    let fx = build_fixture(&t);
    let before = hash_old_root(&t.old);

    // 1) preflight 只读
    let inv = pipeline::preflight(&t.m).unwrap();
    assert_eq!(inv["ok"], true, "{inv}");
    assert_eq!(inv["sled"]["trees"]["models"], 2);
    assert_eq!(inv["sled"]["trees"]["messages"], 2);
    assert_eq!(inv["sled"]["trees"]["settings"], 5);
    assert_eq!(inv["sled"]["unknownTrees"], json!(["zzz_unknown"]));
    assert_eq!(inv["schemaVersion"], 3);
    assert_eq!(inv["appMode"], "normal");
    assert_eq!(inv["files"]["counts"]["characters"]["files"], 3);
    assert_eq!(inv["files"]["counts"]["adapters"]["files"], 2);
    assert_eq!(inv["dropped"]["updates"]["files"], 1);
    assert_eq!(inv["dropped"]["components"]["files"], 1);
    assert!(!t.old.join("v6").exists(), "preflight 不得创建 v6");
    assert!(!t.m.inventory.exists(), "preflight 不得写 inventory.json");

    // 2) dump_sled
    let dump = pipeline::dump_sled(&t.m).unwrap();
    assert_eq!(dump["counts"]["models"], 2);
    let _ = &fx.locked_setting;
    assert_eq!(dump["counts"]["zzz_unknown"], 1);
    assert_eq!(dump["redacted"]["models"], 1);
    assert_eq!(dump["redacted"]["settings"], 3); // search_tavily_key / webdav_password / deepl_key
    assert_eq!(dump["redacted"]["mcp_servers"], 1);
    assert_eq!(dump["secrets"]["ok"], 4); // model + tavily + webdav + mcp
    assert_eq!(dump["secrets"]["locked"], 1); // deepl_key（坏 base64）
    assert!(t.m.inventory.is_file(), "dump 落盘 inventory.json");

    // staging 行形态 + 脱敏
    let models = super::sled_dump::read_staging_tree(&t.m, "models").unwrap();
    let ds = models.iter().find(|l| l["key"] == "m:DeepSeek").unwrap();
    let local = models.iter().find(|l| l["key"] == "m:Local").unwrap();
    assert_eq!(ds["tree"], "models");
    assert_eq!(ds["encoding"], "utf8");
    assert_eq!(ds["redacted"], true);
    let v: Value = serde_json::from_str(ds["value"].as_str().unwrap()).unwrap();
    let model_ref = v["api_key_encrypted"].as_str().unwrap();
    assert!(
        model_ref.starts_with("@@secret:MYCHAT_MODEL_MC_DEEPSEEK_"),
        "{model_ref}"
    );
    assert_eq!(local["redacted"], false);
    assert!(!local["value"].as_str().unwrap().contains("@@secret:"));
    // valueSha256 是脱敏前原始值字节的 sha256（64 位 hex；与脱敏后的 value 不同）
    assert_eq!(ds["valueSha256"].as_str().unwrap().len(), 64);
    assert_ne!(
        util::sha256_hex(ds["value"].as_str().unwrap().as_bytes()),
        ds["valueSha256"].as_str().unwrap()
    );

    let settings = super::sled_dump::read_staging_tree(&t.m, "settings").unwrap();
    let by_key = |k: &str| settings.iter().find(|l| l["key"] == k).unwrap();
    assert_eq!(
        by_key("s:search_tavily_key")["value"],
        "@@secret:MYCHAT_SETTING_SEARCH_TAVILY_KEY"
    );
    assert_eq!(by_key("s:search_tavily_key")["redacted"], true);
    assert_eq!(
        by_key("s:webdav_password")["value"],
        "@@secret:MYCHAT_SETTING_WEBDAV_PASSWORD"
    );
    assert_eq!(
        by_key("s:deepl_key")["value"],
        "@@secret:MYCHAT_SETTING_DEEPL_KEY"
    );
    assert_eq!(by_key("s:theme")["value"], "dark");
    assert_eq!(by_key("s:theme")["redacted"], false);
    assert_eq!(by_key("s:active_model")["value"], "DeepSeek");
    // 非 UTF-8 思维：settings 的顺序是 sled 字节序
    let mcp = super::sled_dump::read_staging_tree(&t.m, "mcp_servers").unwrap();
    let mcp_v: Value = serde_json::from_str(mcp[0]["value"].as_str().unwrap()).unwrap();
    assert_eq!(mcp_v["env"]["TOKEN"], "@@secret:MYCHAT_MCP_3F2A_TOKEN");
    assert_eq!(mcp_v["env"]["EMPTY"], "");
    let unknown = super::sled_dump::read_staging_tree(&t.m, "zzz_unknown").unwrap();
    assert_eq!(unknown[0]["redacted"], false);
    assert_eq!(unknown[0]["value"], r#"{"note":"unknown tree stays raw"}"#);

    // secrets-index
    let sidx = read_json(&t.m.secrets_index);
    assert_eq!(sidx["secretPrefix"], "@@secret:");
    assert_eq!(sidx["counts"]["ok"], 4);
    assert_eq!(sidx["counts"]["locked"], 1);
    let entries = sidx["entries"].as_array().unwrap();
    let locked = entries.iter().find(|e| e["status"] == "locked").unwrap();
    assert_eq!(locked["ref"], "MYCHAT_SETTING_DEEPL_KEY");
    assert_eq!(locked["src"], "settings:s:deepl_key");
    // vault：ok 的能解回原明文；locked 不入库
    let vault = crate::secrets::vault_for_path(&t.m.vault);
    let ds_ref = model_ref.strip_prefix("@@secret:").unwrap();
    assert_eq!(
        vault.resolve(ds_ref).unwrap().as_deref(),
        Some(fx.model_secret.as_str())
    );
    assert_eq!(
        vault
            .resolve("MYCHAT_SETTING_SEARCH_TAVILY_KEY")
            .unwrap()
            .as_deref(),
        Some(fx.setting_secret.as_str())
    );
    assert_eq!(
        vault
            .resolve("MYCHAT_SETTING_WEBDAV_PASSWORD")
            .unwrap()
            .as_deref(),
        Some("legacy-plain-password-555555")
    );
    assert_eq!(
        vault.resolve("MYCHAT_MCP_3F2A_TOKEN").unwrap().as_deref(),
        Some(fx.mcp_secret.as_str())
    );
    assert_eq!(
        vault.resolve("MYCHAT_SETTING_DEEPL_KEY").unwrap(),
        None,
        "locked 不得入库"
    );
    assert_eq!(vault.list_ids().unwrap().len(), 4);

    // 3) collect_files
    let manifest = pipeline::collect_files(&t.m).unwrap();
    let entries = manifest["entries"].as_array().unwrap();
    let find = |p: &str| entries.iter().find(|e| e["path"] == p).unwrap();
    assert_eq!(
        find("characters/c1.json")["copiedTo"],
        "files/characters/c1.json"
    );
    assert!(t.m.files_root.join("characters/c1.json").is_file());
    assert!(t.m.files_root.join("characters/avatars/c1.png").is_file());
    assert!(t.m.files_root.join("presets/p1.json").is_file());
    assert!(t.m.files_root.join("games/g1/manifest.json").is_file());
    assert!(t.m.files_root.join("plugins/u1/manifest.json").is_file());
    assert!(t.m.files_root.join("generated/img1.png").is_file());
    assert!(t.m.files_root.join("exports/e1.json").is_file());
    for listed in [
        "knowledge/kb1/doc.txt",
        "tavern/t1.json",
        "simulation/s1.json",
        "lorebooks/lb1.json",
        "lorebook.json",
        "reports/baseline/1.json",
        "protection/status.json",
        "plugin-mode/pending/p.json",
        "app_mode.txt",
    ] {
        let e = find(listed);
        assert!(
            e.get("copiedTo").is_none(),
            "{listed} 不应拷贝到 files: {e}"
        );
    }
    assert_eq!(find("app_mode.txt")["entity"], "app_mode");
    assert_eq!(find("characters/avatars/c1.png")["entity"], "characters");
    // 拷贝字节一致
    let (_, src_sha) = util::sha256_file(&t.old.join("characters/avatars/c1.png")).unwrap();
    assert_eq!(
        find("characters/avatars/c1.png")["sha256"],
        src_sha.as_str()
    );
    let (_, dst_sha) =
        util::sha256_file(&t.m.files_root.join("characters/avatars/c1.png")).unwrap();
    assert_eq!(dst_sha, src_sha);
    // adapters：明文 key 入 vault + 脱敏副本
    assert_eq!(
        find("adapters/my-adapter.1.json")["redactedCopy"],
        "staging/adapters/my-adapter.1.json"
    );
    let redacted = read_json(&t.m.adapters_staging.join("my-adapter.1.json"));
    assert_eq!(
        redacted["api_key_encrypted"],
        "@@secret:MYCHAT_TPL_MY_ADAPTER_1"
    );
    assert_eq!(
        vault.resolve("MYCHAT_TPL_MY_ADAPTER_1").unwrap().as_deref(),
        Some(fx.adapter_secret.as_str())
    );
    let redacted_text =
        std::fs::read_to_string(t.m.adapters_staging.join("my-adapter.1.json")).unwrap();
    assert!(!redacted_text.contains(&fx.adapter_secret) && !redacted_text.contains("ENC:"));
    assert!(manifest["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["code"] == "adapter-parse-error"));
    // 排除/丢弃
    assert!(entries
        .iter()
        .all(|e| !e["path"].as_str().unwrap().starts_with("components/")
            && !e["path"].as_str().unwrap().starts_with("updates/")
            && e["path"] != "schema_version.txt"));
    assert!(!t.m.files_root.join("updates").exists());
    // secrets-index 合并了 adapters 条目
    let sidx2 = read_json(&t.m.secrets_index);
    assert_eq!(sidx2["counts"]["ok"], 5);
    assert!(sidx2["entries"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["ref"] == "MYCHAT_TPL_MY_ADAPTER_1" && e["k"] == "template-key"));

    // 4) register_ls
    let r = pipeline::register_ls(
        &t.m,
        &[
            json!({"key": "theme", "value": "dark"}),
            json!(["fav_convs", "[\"c1\"]"]),
            json!({"key": "games_scores_v1", "value": "{\"snake\":{\"best\":5}}"}),
        ],
    )
    .unwrap();
    assert_eq!(r["count"], 3);
    let st = load_state(&t.m).unwrap().unwrap();
    assert_eq!(st.phase, PHASE_COLLECTED);
    assert!(st.input_fingerprint.as_ref().is_some_and(|f| f.len() == 64));

    // 5) run（假 convert）
    let cli = fake_cli(&t.base, OK_VERIFY_NODE, 0);
    let progress: RefCell<Vec<Value>> = RefCell::new(Vec::new());
    let out = pipeline::run(&t.m, Some(&cli), false, &|p| progress.borrow_mut().push(p)).unwrap();
    let progress = progress.into_inner();
    assert_eq!(out["status"], "converted", "{out}");
    assert_eq!(out["exitCode"], 0);
    assert_eq!(progress.len(), 1);
    assert_eq!(progress[0]["entity"], "messages");
    assert_eq!(progress[0]["percent"], 50);
    assert_eq!(load_state(&t.m).unwrap().unwrap().phase, PHASE_CONVERTED);

    // 6) verify（假 verify 写 verify-node.json）
    let report = pipeline::verify_report(&t.m, Some(&cli), &|_p| {}).unwrap();
    assert_eq!(
        report["status"], "complete",
        "verify 应通过: {}",
        report["failures"]
    );
    assert_eq!(report["checks"]["d1"]["ok"], true);
    assert_eq!(report["checks"]["d1"]["unaccounted"], 0);
    assert_eq!(report["checks"]["d2"]["ok"], true);
    assert_eq!(report["checks"]["d3"]["ok"], true);
    assert_eq!(report["checks"]["d3"]["mismatches"], 0);
    assert_eq!(report["checks"]["d4"]["ok"], true);
    assert_eq!(report["checks"]["d5"]["ok"], true);
    assert_eq!(report["checks"]["d6"]["ok"], true);
    assert_eq!(report["secrets"]["entries"], 5);
    assert_eq!(report["secrets"]["plaintextLeaks"], 0);
    let locked = report["secrets"]["locked"].as_array().unwrap();
    assert_eq!(locked.len(), 1);
    assert_eq!(locked[0]["ref"], "MYCHAT_SETTING_DEEPL_KEY");
    assert_eq!(report["entities"].as_array().unwrap().len(), 3);
    assert_eq!(report["entities"][2]["unaccounted"], 0);
    assert_eq!(report["derived"]["galleryAssets"], 2);
    assert_eq!(report["source"]["appVersion"], "0.5.0");
    assert_eq!(report["source"]["sledSchema"], 3);
    assert_eq!(report["source"]["appMode"], "normal");
    assert_eq!(report["failures"], json!([]));
    assert!(t.m.report.is_file());
    let st = load_state(&t.m).unwrap().unwrap();
    assert_eq!(st.phase, PHASE_COMPLETE);
    assert!(st.error.is_none());

    // 7) 幂等：完成后再 run → alreadyComplete，skipped == srcCount
    let vault_bytes_before = std::fs::read(&t.m.vault).unwrap();
    let out2 = pipeline::run(&t.m, Some(&cli), false, &|_p| {}).unwrap();
    assert_eq!(out2["alreadyComplete"], true, "{out2}");
    assert_eq!(out2["status"], "complete");
    let ents = out2["entities"].as_array().unwrap();
    assert_eq!(ents.len(), 3);
    for e in ents {
        assert_eq!(e["skipped"], e["srcCount"], "{e}");
    }
    assert_eq!(out2["srcTotal"], 4);
    // 重跑 dump/collect：vault 不重封装（字节不变），拷贝跳过，secrets 不重复
    let dump2 = pipeline::dump_sled(&t.m).unwrap();
    assert_eq!(
        dump2["secrets"]["ok"], 5,
        "dump 合并 index：4 条 sled + 1 条 adapter 保留"
    );
    assert_eq!(
        std::fs::read(&t.m.vault).unwrap(),
        vault_bytes_before,
        "vault 不得重写（无重新 DPAPI 加密）"
    );
    let m2 = pipeline::collect_files(&t.m).unwrap();
    assert_eq!(m2["stats"]["copied"], 0, "全部拷贝应跳过: {}", m2["stats"]);
    assert!(m2["stats"]["skippedCopy"].as_u64().unwrap() >= 7);
    let st = load_state(&t.m).unwrap().unwrap();
    assert_eq!(
        st.phase, PHASE_COMPLETE,
        "重跑 dump/collect 不回退 complete"
    );

    // 8) 旧根字节完全未变（含 sled_db 现有文件）
    assert_eq!(
        hash_old_root(&t.old),
        before,
        "旧根文件不得被修改/新增/删除"
    );

    // 9) complete 状态拒绝回滚
    let err = pipeline::rollback_v6(&t.m).unwrap_err();
    assert!(err.contains("complete"), "{err}");
}

#[cfg(windows)]
#[test]
fn fingerprint_change_refuses_rerun_unless_forced_and_failure_rollback_restores_old_root() {
    let t = temp_root("fail-rollback");
    let fx = build_fixture(&t);
    let before = hash_old_root(&t.old);
    pipeline::dump_sled(&t.m).unwrap();
    pipeline::collect_files(&t.m).unwrap();
    pipeline::register_ls(&t.m, &[json!({"key": "theme", "value": "dark"})]).unwrap();
    assert!(!fx.model_secret.is_empty());

    // 改旧根一个文件 → 指纹变化 → run 拒绝（未 force）；state 保持 collected
    let card = t.old.join("characters/c1.json");
    let original = std::fs::read(&card).unwrap();
    write_file(&card, br#"{"id":"c1","name":"Card-CHANGED"}"#);
    let cli_ok = fake_cli(&t.base, OK_VERIFY_NODE, 0);
    let err = pipeline::run(&t.m, Some(&cli_ok), false, &|_p| {}).unwrap_err();
    assert!(err.contains("fingerprint"), "{err}");
    assert_eq!(load_state(&t.m).unwrap().unwrap().phase, PHASE_COLLECTED);
    // 恢复文件；重新 collect 后指纹回到一致
    write_file(&card, &original);
    pipeline::collect_files(&t.m).unwrap();
    let out = pipeline::run(&t.m, Some(&cli_ok), false, &|_p| {}).unwrap();
    assert_eq!(out["status"], "converted");

    // verify 失败（Node 报 roundtrip 失败 + D1 unaccounted>0）
    let cli_bad = fake_cli(&t.base, FAIL_VERIFY_NODE, 0);
    let report = pipeline::verify_report(&t.m, Some(&cli_bad), &|_p| {}).unwrap();
    assert_eq!(report["status"], "failed");
    assert_eq!(
        report["checks"]["d1"]["ok"], false,
        "messages 2 源只处置 1 → unaccounted=1"
    );
    assert_eq!(report["checks"]["d2"]["ok"], false);
    assert!(!report["failures"].as_array().unwrap().is_empty());
    let st = load_state(&t.m).unwrap().unwrap();
    assert_eq!(st.phase, PHASE_FAILED);
    assert!(st
        .error
        .as_deref()
        .unwrap_or_default()
        .contains("verify failed"));

    // 回滚：v6 改名，state=rolled_back，旧根哈希不变
    let rb = pipeline::rollback_v6(&t.m).unwrap();
    let target = PathBuf::from(rb["rolledBackTo"].as_str().unwrap());
    assert!(target.is_dir());
    assert!(!t.m.v6_root.exists());
    let rstate = read_json(&target.join("migration/state.json"));
    assert_eq!(rstate["phase"], "rolled_back");
    assert_eq!(hash_old_root(&t.old), before, "回滚后旧根哈希必须一致");
    // 回滚后可重新开始（新 runId）
    let inv = pipeline::preflight(&t.m).unwrap();
    assert_eq!(inv["ok"], true);
    assert_eq!(inv["v6"]["exists"], false);
}

#[cfg(windows)]
#[test]
fn run_returns_failed_outcome_when_cli_exits_nonzero_and_resume_is_allowed() {
    let t = temp_root("cli-fail");
    let _fx = build_fixture(&t);
    pipeline::dump_sled(&t.m).unwrap();
    pipeline::collect_files(&t.m).unwrap();
    pipeline::register_ls(&t.m, &[]).unwrap();
    // verify 脚本以 exit 3 失败（把 verify 入口复用为失败脚本：phase=convert 走 verify 分支? 用 FAIL 脚本的 verify_exit=3 只影响 verify；这里造一个 convert 失败的脚本）
    let script = t.base.join("convert-fail.cmd");
    std::fs::write(&script, "@echo off\r\nif \"%2\"==\"convert\" ( echo convert exploded 1>&2 & exit /b 7 )\r\nexit /b 0\r\n").unwrap();
    let cli_fail = MigrateCli {
        program: PathBuf::from("cmd.exe"),
        base_args: vec!["/C".to_string(), script.to_string_lossy().into_owned()],
    };
    let out = pipeline::run(&t.m, Some(&cli_fail), false, &|_p| {}).unwrap();
    assert_eq!(out["status"], "failed");
    assert_eq!(out["exitCode"], 7);
    assert!(out["stderrTail"]
        .as_str()
        .unwrap()
        .contains("convert exploded"));
    let st = load_state(&t.m).unwrap().unwrap();
    assert_eq!(st.phase, PHASE_FAILED);
    assert!(st.error.as_deref().unwrap_or_default().contains("convert"));
    // failed 状态可续跑：再跑成功 → converted
    let cli_ok = fake_cli(&t.base, OK_VERIFY_NODE, 0);
    let out2 = pipeline::run(&t.m, Some(&cli_ok), false, &|_p| {}).unwrap();
    assert_eq!(out2["status"], "converted");
    assert_eq!(load_state(&t.m).unwrap().unwrap().phase, PHASE_CONVERTED);
}

#[cfg(windows)]
#[test]
fn forced_rerun_after_old_file_change_refreshes_manifest_copy_and_fingerprint() {
    let t = temp_root("force-refresh");
    let _fx = build_fixture(&t);
    pipeline::dump_sled(&t.m).unwrap();
    pipeline::collect_files(&t.m).unwrap();
    pipeline::register_ls(&t.m, &[json!({"key": "theme", "value": "dark"})]).unwrap();
    let fp_before = load_state(&t.m)
        .unwrap()
        .unwrap()
        .input_fingerprint
        .unwrap();
    let vault_before = std::fs::read(&t.m.vault).unwrap();
    // 篡改旧根文件（exports/e1.json）→ 未 force 拒绝
    let src = t.old.join("exports/e1.json");
    write_file(&src, br#"{"export":true,"changed":true}"#);
    let cli = fake_cli(&t.base, OK_VERIFY_NODE, 0);
    let err = pipeline::run(&t.m, Some(&cli), false, &|_p| {}).unwrap_err();
    assert!(err.contains("fingerprint"), "{err}");
    // force：先刷新 sled staging + manifest + v6/files 拷贝，再以 --force 调 convert
    let out = pipeline::run(&t.m, Some(&cli), true, &|_p| {}).unwrap();
    assert_eq!(out["status"], "converted", "{out}");
    let st = load_state(&t.m).unwrap().unwrap();
    assert_ne!(st.input_fingerprint.as_deref(), Some(fp_before.as_str()));
    assert_eq!(st.phase, PHASE_CONVERTED);
    // 目标拷贝已刷新为篡改后的字节；manifest sha 同步更新
    let (_, src_sha) = util::sha256_file(&src).unwrap();
    let (_, dst_sha) = util::sha256_file(&t.m.files_root.join("exports/e1.json")).unwrap();
    assert_eq!(
        dst_sha, src_sha,
        "forced rerun must refresh v6/files copies"
    );
    let manifest = read_json(&t.m.manifest);
    let e = manifest["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["path"] == "exports/e1.json")
        .unwrap();
    assert_eq!(e["sha256"], src_sha.as_str());
    // 强制刷新不重加密 vault（无重新 DPAPI）
    assert_eq!(
        std::fs::read(&t.m.vault).unwrap(),
        vault_before,
        "forced rerun must not re-encrypt vault"
    );
    // verify 通过
    let report = pipeline::verify_report(&t.m, Some(&cli), &|_p| {}).unwrap();
    assert_eq!(report["status"], "complete", "{}", report["failures"]);
    assert_eq!(report["checks"]["d3"]["mismatches"], 0);
    assert_eq!(load_state(&t.m).unwrap().unwrap().phase, PHASE_COMPLETE);
    // 旧根被篡改的文件保持篡改内容（迁移不写旧根）
    assert_eq!(
        std::fs::read(&src).unwrap(),
        br#"{"export":true,"changed":true}"#
    );
}

#[test]
fn run_preconditions_and_verify_preconditions_report_clear_errors() {
    let t = temp_root("precond");
    // 无 state → run/verify 都 Err
    let err = pipeline::run(&t.m, None, false, &|_p| {}).unwrap_err();
    assert!(err.contains("state.json"), "{err}");
    let err = pipeline::verify_report(&t.m, None, &|_p| {}).unwrap_err();
    assert!(err.contains("state.json"), "{err}");
    // 只有 init 状态 → run 拒绝（前置阶段未完成）
    std::fs::create_dir_all(&t.m.migration).unwrap();
    let mut st = MigrationState::new_now();
    st.set_phase(PHASE_INIT);
    save_state(&t.m, &st).unwrap();
    let err = pipeline::run(&t.m, None, false, &|_p| {}).unwrap_err();
    assert!(err.contains("前置阶段未完成"), "{err}");
    let err = pipeline::verify_report(&t.m, None, &|_p| {}).unwrap_err();
    assert!(err.contains("尚未完成转换"), "{err}");
    // 只有 dumped 状态 → run 拒绝（需先 collect/register_ls）
    st.set_phase(PHASE_DUMPED);
    save_state(&t.m, &st).unwrap();
    let err = pipeline::run(&t.m, None, false, &|_p| {}).unwrap_err();
    assert!(err.contains("前置阶段未完成"), "{err}");
    // collected 但缺 staging → 明确缺啥
    st.set_phase(PHASE_COLLECTED);
    save_state(&t.m, &st).unwrap();
    let err = pipeline::run(&t.m, None, false, &|_p| {}).unwrap_err();
    assert!(err.contains("staging/sled"), "{err}");
    std::fs::create_dir_all(&t.m.sled_staging).unwrap();
    let err = pipeline::run(&t.m, None, false, &|_p| {}).unwrap_err();
    assert!(err.contains("files-manifest.json"), "{err}");
    std::fs::write(&t.m.manifest, br#"{"v":1,"entries":[]}"#).unwrap();
    // 前置齐了，但 fingerprint 为 None + 无 CLI → 解析 CLI 失败（仓库未装配 CLI 时）或启动失败
    let bad_cli = MigrateCli {
        program: t.base.join("no-such-node.exe"),
        base_args: vec![],
    };
    let err = pipeline::run(&t.m, Some(&bad_cli), false, &|_p| {}).unwrap_err();
    assert!(err.contains("启动 kernel-migrate 子进程失败"), "{err}");
}
