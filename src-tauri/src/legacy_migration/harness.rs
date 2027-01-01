//! harness — 测试构建专用的非 GUI 入口（`#[test] fn w4_harness_entry`），供 Node 集成测试
//! （`tests/migration/**`，W4-C）与 kernel-tests 驱动 Rust 侧 `v6_*` 核心逻辑。
//!
//! 运行方式：
//! `cargo test --manifest-path src-tauri/Cargo.toml --lib w4_harness_entry -- --nocapture`
//! （或直接执行已构建的 `src-tauri/target/debug/deps/my_chat_lib-<hash>.exe w4_harness_entry --nocapture`）
//!
//! 环境变量：
//! - `MYCHAT_W4_HARNESS` = `preflight | dump_sled | collect_files | register_ls | run | verify | rollback | all | seed_sled | dpapi_protect`
//! - `MYCHAT_OLD_ROOT`（必填）、`MYCHAT_NEW_ROOT`（缺省 `<OLD>/v6`）、`MYCHAT_HARNESS_FORCE=1`；
//! - `MYCHAT_HARNESS_LS_FILE`、`MYCHAT_HARNESS_SLED_SRC`、`MYCHAT_HARNESS_PLAIN_B64`、`MYCHAT_HARNESS_FREE_BYTES`、`MYCHAT_KERNEL_DIR`。
//!
//! 输出：stdout 恰好一行 `MYCHAT_HARNESS_RESULT {json}`：
//! 成功 `{"ok":true,"command":"…","result":<v>}`；失败 `{"ok":false,"command":"…","error":"…","result"?:<v>}`。

use std::path::PathBuf;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde_json::{json, Map, Value};

use super::cli::MigrateCli;
use super::state::MigPaths;
use super::{pipeline, util};

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|s| !s.trim().is_empty())
}

fn paths_from_env() -> Result<MigPaths, String> {
    let old = env("MYCHAT_OLD_ROOT").ok_or_else(|| "缺少环境变量 MYCHAT_OLD_ROOT".to_string())?;
    let old_root = PathBuf::from(old);
    let v6 = env("MYCHAT_NEW_ROOT").map_or_else(|| old_root.join("v6"), PathBuf::from);
    Ok(MigPaths::from_roots(&old_root, &v6))
}

fn cli_for_harness() -> Result<MigrateCli, String> {
    MigrateCli::production(None)
}

enum Outcome {
    Ok(Value),
    Failed { value: Option<Value>, error: String },
}

fn failed(error: impl Into<String>, value: Option<Value>) -> Outcome {
    Outcome::Failed {
        value,
        error: error.into(),
    }
}

/// 测试入口（env 未设置时是 no-op 通过，不影响普通 `cargo test`）。
#[test]
fn w4_harness_entry() {
    let Some(cmd) = env("MYCHAT_W4_HARNESS") else {
        return;
    };
    let line = match run_harness(&cmd) {
        Ok(Outcome::Ok(v)) => json!({"ok": true, "command": cmd, "result": v}),
        Ok(Outcome::Failed { value, error }) => {
            let mut o = Map::new();
            o.insert("ok".into(), json!(false));
            o.insert("command".into(), json!(cmd));
            o.insert("error".into(), json!(error));
            if let Some(v) = value {
                o.insert("result".into(), v);
            }
            Value::Object(o)
        }
        Err(e) => json!({"ok": false, "command": cmd, "error": e}),
    };
    println!("MYCHAT_HARNESS_RESULT {line}");
}

fn run_harness(cmd: &str) -> Result<Outcome, String> {
    match cmd {
        "preflight" => {
            let m = paths_from_env()?;
            let inv = pipeline::preflight(&m)?;
            if inv["ok"] == true {
                Ok(Outcome::Ok(inv))
            } else {
                Ok(failed("preflight: ok=false", Some(inv)))
            }
        }
        "dump_sled" => Ok(Outcome::Ok(pipeline::dump_sled(&paths_from_env()?)?)),
        "collect_files" => Ok(Outcome::Ok(pipeline::collect_files(&paths_from_env()?)?)),
        "register_ls" => Ok(Outcome::Ok(register_ls()?)),
        "run" => {
            let m = paths_from_env()?;
            let force = env("MYCHAT_HARNESS_FORCE").as_deref() == Some("1");
            let cli = cli_for_harness()?;
            let out = pipeline::run(&m, Some(&cli), force, &|_p| {})?;
            if out["status"] == "failed" {
                let err = out["error"].as_str().unwrap_or("run failed").to_string();
                Ok(failed(err, Some(out)))
            } else {
                Ok(Outcome::Ok(out))
            }
        }
        "verify" => {
            let m = paths_from_env()?;
            let cli = cli_for_harness()?;
            let report = pipeline::verify_report(&m, Some(&cli), &|_p| {})?;
            if report["status"] == "complete" {
                Ok(Outcome::Ok(report))
            } else {
                Ok(failed("verify: status=failed", Some(report)))
            }
        }
        "rollback" => Ok(Outcome::Ok(pipeline::rollback_v6(&paths_from_env()?)?)),
        "all" => run_all(),
        "rust_stage" => run_rust_stage(),
        "vault_list" => Ok(Outcome::Ok(vault_list()?)),
        "seed_sled" => Ok(Outcome::Ok(seed_sled()?)),
        "dpapi_protect" => Ok(Outcome::Ok(dpapi_protect()?)),
        other => Err(format!("未知 MYCHAT_W4_HARNESS 命令: {other}")),
    }
}

fn register_ls() -> Result<Value, String> {
    let m = paths_from_env()?;
    let file = env("MYCHAT_HARNESS_LS_FILE")
        .ok_or_else(|| "缺少环境变量 MYCHAT_HARNESS_LS_FILE".to_string())?;
    let raw = std::fs::read_to_string(&file).map_err(|e| format!("读 LS 文件失败 {file}: {e}"))?;
    let v: Value = serde_json::from_str(&raw).map_err(|e| format!("LS 文件不是合法 JSON: {e}"))?;
    let entries: Vec<Value> = match v {
        Value::Array(a) => a,
        Value::Object(o) => {
            let mut list: Vec<Value> = Vec::new();
            for (k, val) in o {
                let s = val
                    .as_str()
                    .map_or_else(|| val.to_string(), ToString::to_string);
                list.push(json!({"key": k, "value": s}));
            }
            list
        }
        _ => return Err("LS 文件需为 [{key,value},…] 或 {key:value,…}".to_string()),
    };
    pipeline::register_ls(&m, &entries)
}

fn run_all() -> Result<Outcome, String> {
    let m = paths_from_env()?;
    let mut steps = Map::new();
    // 1) preflight
    let inv = pipeline::preflight(&m)?;
    let pre_ok = inv["ok"] == true;
    steps.insert("preflight".into(), inv);
    if !pre_ok {
        return Ok(failed(
            "preflight: ok=false",
            Some(json!({"steps": Value::Object(steps)})),
        ));
    }
    // 2) dump_sled
    match pipeline::dump_sled(&m) {
        Ok(v) => steps.insert("dump_sled".into(), v),
        Err(e) => {
            return Ok(failed(
                format!("dump_sled: {e}"),
                Some(json!({"steps": Value::Object(steps)})),
            ))
        }
    };
    // 3) collect_files
    match pipeline::collect_files(&m) {
        Ok(v) => steps.insert("collect_files".into(), v),
        Err(e) => {
            return Ok(failed(
                format!("collect_files: {e}"),
                Some(json!({"steps": Value::Object(steps)})),
            ))
        }
    };
    // 4) register_ls（若给了 LS 文件）
    if env("MYCHAT_HARNESS_LS_FILE").is_some() {
        match register_ls() {
            Ok(v) => steps.insert("register_ls".into(), v),
            Err(e) => {
                return Ok(failed(
                    format!("register_ls: {e}"),
                    Some(json!({"steps": Value::Object(steps)})),
                ))
            }
        };
    }
    // 5) run
    let cli = match cli_for_harness() {
        Ok(c) => c,
        Err(e) => {
            return Ok(failed(
                format!("cli: {e}"),
                Some(json!({"steps": Value::Object(steps)})),
            ))
        }
    };
    let force = env("MYCHAT_HARNESS_FORCE").as_deref() == Some("1");
    match pipeline::run(&m, Some(&cli), force, &|_p| {}) {
        Ok(v) => {
            let run_ok = v["status"] != "failed";
            steps.insert("run".into(), v.clone());
            if !run_ok {
                let err = v["error"].as_str().unwrap_or("run failed").to_string();
                return Ok(failed(err, Some(json!({"steps": Value::Object(steps)}))));
            }
        }
        Err(e) => {
            return Ok(failed(
                format!("run: {e}"),
                Some(json!({"steps": Value::Object(steps)})),
            ))
        }
    }
    // 6) verify
    match pipeline::verify_report(&m, Some(&cli), &|_p| {}) {
        Ok(report) => {
            let complete = report["status"] == "complete";
            steps.insert("verify".into(), report);
            if complete {
                Ok(Outcome::Ok(json!({"steps": Value::Object(steps)})))
            } else {
                Ok(failed(
                    "verify: status=failed",
                    Some(json!({"steps": Value::Object(steps)})),
                ))
            }
        }
        Err(e) => Ok(failed(
            format!("verify: {e}"),
            Some(json!({"steps": Value::Object(steps)})),
        )),
    }
}

/// 仅 Rust 侧四步：preflight → dump_sled → collect_files → (register_ls)。不调用 Node CLI。
fn run_rust_stage() -> Result<Outcome, String> {
    let m = paths_from_env()?;
    let mut steps = Map::new();
    let inv = pipeline::preflight(&m)?;
    let pre_ok = inv["ok"] == true;
    steps.insert("preflight".into(), inv);
    if !pre_ok {
        return Ok(failed(
            "preflight: ok=false",
            Some(json!({"steps": Value::Object(steps)})),
        ));
    }
    match pipeline::dump_sled(&m) {
        Ok(v) => steps.insert("dump_sled".into(), v),
        Err(e) => {
            return Ok(failed(
                format!("dump_sled: {e}"),
                Some(json!({"steps": Value::Object(steps)})),
            ))
        }
    };
    match pipeline::collect_files(&m) {
        Ok(v) => steps.insert("collect_files".into(), v),
        Err(e) => {
            return Ok(failed(
                format!("collect_files: {e}"),
                Some(json!({"steps": Value::Object(steps)})),
            ))
        }
    };
    if env("MYCHAT_HARNESS_LS_FILE").is_some() {
        match register_ls() {
            Ok(v) => steps.insert("register_ls".into(), v),
            Err(e) => {
                return Ok(failed(
                    format!("register_ls: {e}"),
                    Some(json!({"steps": Value::Object(steps)})),
                ))
            }
        };
    }
    let state = super::state::load_state(&m)?;
    Ok(Outcome::Ok(json!({
        "steps": Value::Object(steps),
        "phase": state.as_ref().map(|s| s.phase.clone()),
        "runId": state.as_ref().map(|s| s.run_id.clone()),
        "fingerprint": state.as_ref().and_then(|s| s.input_fingerprint.clone()),
    })))
}

/// 列出 vault 的条目名/种类与 record key（不含任何值）。
fn vault_list() -> Result<Value, String> {
    let m = paths_from_env()?;
    let vault = crate::secrets::vault_for_path(&m.vault);
    let entries = vault.list().map_err(|e| e.to_string())?;
    let records = vault.record_list().map_err(|e| e.to_string())?;
    Ok(json!({
        "entries": entries,
        "records": records,
        "hasVaultFile": m.vault.is_file(),
    }))
}

fn seed_sled() -> Result<Value, String> {
    let m = paths_from_env()?;
    let src = PathBuf::from(
        env("MYCHAT_HARNESS_SLED_SRC")
            .ok_or_else(|| "缺少环境变量 MYCHAT_HARNESS_SLED_SRC".to_string())?,
    );
    if !src.is_dir() {
        return Err(format!(
            "MYCHAT_HARNESS_SLED_SRC 不是目录: {}",
            src.display()
        ));
    }
    if let Some(parent) = m.old_sled.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("建旧根目录失败: {e}"))?;
    }
    let db = sled::Config::new()
        .path(&m.old_sled)
        .flush_every_ms(None)
        .open()
        .map_err(|e| format!("打开/创建 sled 失败: {e}"))?;
    let mut names: Vec<String> = std::fs::read_dir(&src)
        .map_err(|e| format!("读 seed 目录失败: {e}"))?
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| {
            std::path::Path::new(n)
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("jsonl"))
        })
        .collect();
    names.sort();
    let mut trees = Map::new();
    let mut total = 0u64;
    for name in &names {
        let tree_name = name.trim_end_matches(".jsonl");
        if tree_name.starts_with("__sled__") {
            return Err(format!("tree 名不得以 __sled__ 开头: {tree_name}"));
        }
        let text =
            std::fs::read_to_string(src.join(name)).map_err(|e| format!("读 {name} 失败: {e}"))?;
        let tree = db
            .open_tree(tree_name)
            .map_err(|e| format!("打开树 {tree_name} 失败: {e}"))?;
        let mut n = 0u64;
        for (ln, line) in text.lines().enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            let v: Value = serde_json::from_str(line)
                .map_err(|e| format!("{name}:{} 不是合法 JSON: {e}", ln + 1))?;
            let key = v
                .get("key")
                .and_then(Value::as_str)
                .ok_or_else(|| format!("{name}:{} 缺字符串 key", ln + 1))?;
            let value: Vec<u8> = if let Some(s) = v.get("value").and_then(Value::as_str) {
                s.as_bytes().to_vec()
            } else if let Some(b) = v.get("valueB64").and_then(Value::as_str) {
                B64.decode(b.trim())
                    .map_err(|e| format!("{name}:{} valueB64 非法: {e}", ln + 1))?
            } else {
                return Err(format!("{name}:{} 缺 value/valueB64", ln + 1));
            };
            tree.insert(key.as_bytes(), value)
                .map_err(|e| format!("写树 {tree_name} 失败: {e}"))?;
            n += 1;
        }
        trees.insert(tree_name.to_string(), json!(n));
        total += n;
    }
    db.flush().map_err(|e| format!("flush sled 失败: {e}"))?;
    drop(db);
    Ok(
        json!({"trees": Value::Object(trees), "total": total, "sledDir": m.old_sled.to_string_lossy()}),
    )
}

fn dpapi_protect() -> Result<Value, String> {
    let b64 = env("MYCHAT_HARNESS_PLAIN_B64")
        .ok_or_else(|| "缺少环境变量 MYCHAT_HARNESS_PLAIN_B64".to_string())?;
    let plain = B64
        .decode(b64.trim())
        .map_err(|e| format!("MYCHAT_HARNESS_PLAIN_B64 非法: {e}"))?;
    let blob = crate::platform::protect(&plain)?;
    Ok(json!({"ct": B64.encode(blob), "sha256": util::sha256_hex(&plain)}))
}
