//! verify — `v6_verify`：Rust 独立复核（D1 计数对账 / D3 文件字节 / D5 秘密守恒 + 泄漏扫描），
//! 合并 Node `--phase verify` 的 `verify-node.json`（D2 往返 / D4 DSH 合法 / D6 语义抽样），
//! 产出 `v6\migration\report.json`（02 §7.5）并推进状态 `complete|failed`。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde_json::{json, Map, Value};

use super::cli::{self, MigrateCli};
use super::files;
use super::sled_dump;
use super::state::{
    load_state, save_state, MigPaths, PHASE_COMPLETE, PHASE_CONVERTED, PHASE_FAILED, PHASE_VERIFIED,
};
use super::util;
use crate::secrets::{vault_for_path, LEGACY_ENC_PREFIX, LEGACY_MCP_ENC_PREFIX};

/// 泄漏扫描的最小明文长度（更短的明文（如 `"1"`）会在 JSON 计数里误报）。
pub const MIN_LEAK_SCAN_LEN: usize = 4;

/// 旧根中的一条秘密来源（只存在于内存；`plaintext=None` 表示旧密文解不开）。
#[derive(Debug, Clone)]
struct OldSecret {
    src: String,
    plaintext: Option<Vec<u8>>,
}

fn decrypt_old(ct_b64: &str) -> Option<Vec<u8>> {
    let blob = B64.decode(ct_b64.trim()).ok()?;
    crate::platform::unprotect(&blob).ok()
}

/// 重新只读扫描旧根，收集全部旧秘密来源（在内存中解密；绝不落盘）。
fn collect_old_secrets(m: &MigPaths) -> Result<Vec<OldSecret>, String> {
    let mut out: Vec<OldSecret> = Vec::new();
    if m.old_sled.is_dir() {
        let snapshot = sled_dump::SledSnapshot::open(&m.old_sled)?;
        let db = snapshot.db();
        let existing: Vec<String> = sled_dump::tree_names(db);
        if existing.iter().any(|n| n == "models") {
            let tree = db
                .open_tree("models")
                .map_err(|e| format!("打开 models 树失败: {e}"))?;
            for item in &tree {
                let (k, v) = item.map_err(|e| format!("读 models 树失败: {e}"))?;
                let key = String::from_utf8_lossy(&k).into_owned();
                let Ok(val) = serde_json::from_slice::<Value>(&v) else {
                    continue;
                };
                let field = val
                    .get("api_key_encrypted")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if field.is_empty() {
                    continue;
                }
                let plaintext = match field.strip_prefix(LEGACY_ENC_PREFIX) {
                    Some(ct) => decrypt_old(ct),
                    None => Some(field.as_bytes().to_vec()),
                };
                out.push(OldSecret {
                    src: format!("models:{key}"),
                    plaintext,
                });
            }
        }
        if existing.iter().any(|n| n == "settings") {
            let tree = db
                .open_tree("settings")
                .map_err(|e| format!("打开 settings 树失败: {e}"))?;
            for item in &tree {
                let (k, v) = item.map_err(|e| format!("读 settings 树失败: {e}"))?;
                let key = String::from_utf8_lossy(&k).into_owned();
                let text = String::from_utf8_lossy(&v).into_owned();
                if text.is_empty() {
                    continue;
                }
                let key_name = key.strip_prefix("s:").unwrap_or(&key);
                let sensitive =
                    util::is_sensitive_key(key_name) || text.starts_with(LEGACY_ENC_PREFIX);
                if !sensitive {
                    continue;
                }
                let plaintext = match text.strip_prefix(LEGACY_ENC_PREFIX) {
                    Some(ct) => decrypt_old(ct),
                    None => Some(text.into_bytes()),
                };
                out.push(OldSecret {
                    src: format!("settings:{key}"),
                    plaintext,
                });
            }
        }
        if existing.iter().any(|n| n == "mcp_servers") {
            let tree = db
                .open_tree("mcp_servers")
                .map_err(|e| format!("打开 mcp_servers 树失败: {e}"))?;
            for item in &tree {
                let (k, v) = item.map_err(|e| format!("读 mcp_servers 树失败: {e}"))?;
                let key = String::from_utf8_lossy(&k).into_owned();
                let Ok(val) = serde_json::from_slice::<Value>(&v) else {
                    continue;
                };
                let Some(env) = val.get("env").and_then(Value::as_object) else {
                    continue;
                };
                for (var, raw) in env {
                    let text = raw.as_str().unwrap_or_default();
                    if text.is_empty() {
                        continue;
                    }
                    let plaintext = match text.strip_prefix(LEGACY_MCP_ENC_PREFIX) {
                        Some(ct) => decrypt_old(ct),
                        None => Some(text.as_bytes().to_vec()),
                    };
                    out.push(OldSecret {
                        src: format!("mcp_servers:{key}#env.{var}"),
                        plaintext,
                    });
                }
            }
        }
        drop(snapshot);
    }
    // adapters：字段实为明文（旧 `useAdapterStore.ts` 原样写盘）
    if m.old_root.is_dir() {
        let walk = files::walk_old_root(&m.old_root)?;
        for wf in walk
            .files
            .iter()
            .filter(|f| f.entity == files::Entity::Adapters)
        {
            let Ok(text) = std::fs::read_to_string(&wf.path) else {
                continue;
            };
            let Ok(val) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            let field = val
                .get("api_key_encrypted")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if field.is_empty() {
                continue;
            }
            let sub = wf.rel.strip_prefix("adapters/").unwrap_or(&wf.rel);
            out.push(OldSecret {
                src: format!("adapters:{sub}"),
                plaintext: Some(field.as_bytes().to_vec()),
            });
        }
    }
    Ok(out)
}

/// D5 秘密守恒结果。
struct D5Result {
    entries: u64,
    locked: Vec<Value>,
    mismatches: u64,
    plaintexts: Vec<Vec<u8>>,
    short_skipped: u64,
    checked: u64,
}

fn check_d5(m: &MigPaths) -> Result<D5Result, String> {
    let vault = vault_for_path(&m.vault);
    let index_entries = files::load_secret_entries(m)?;
    let mut by_src: HashMap<String, (String, String)> = HashMap::new();
    for e in &index_entries {
        let src = e
            .get("src")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let ref_name = e
            .get("ref")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let status = e
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        by_src.insert(src, (ref_name, status));
    }
    let old = collect_old_secrets(m)?;
    let mut res = D5Result {
        entries: 0,
        locked: Vec::new(),
        mismatches: 0,
        plaintexts: Vec::new(),
        short_skipped: 0,
        checked: 0,
    };
    for s in &old {
        let Some((ref_name, status)) = by_src.get(&s.src) else {
            res.mismatches += 1;
            continue;
        };
        res.checked += 1;
        match (&s.plaintext, status.as_str()) {
            (Some(pt), "ok") => {
                res.entries += 1;
                if pt.len() < MIN_LEAK_SCAN_LEN {
                    res.short_skipped += 1;
                }
                match vault.resolve(ref_name) {
                    Ok(Some(v)) => {
                        if util::sha256_hex(v.as_bytes()) == util::sha256_hex(pt) {
                            res.plaintexts.push(pt.clone());
                        } else {
                            res.mismatches += 1;
                        }
                    }
                    _ => res.mismatches += 1,
                }
            }
            (None, "locked") => {
                res.locked.push(json!({"ref": ref_name, "src": s.src}));
                // locked 不得入库
                if vault.entry_meta(ref_name).ok().flatten().is_some() {
                    res.mismatches += 1;
                }
            }
            _ => res.mismatches += 1,
        }
    }
    // 索引里多出的条目（旧根里找不到对应来源）也记不一致
    if index_entries.len() != old.len() {
        res.mismatches += index_entries.len().abs_diff(old.len()) as u64;
    }
    Ok(res)
}

fn collect_scan_files(m: &MigPaths) -> Vec<PathBuf> {
    fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.is_file() {
                out.push(p);
            }
        }
    }
    let mut files_to_scan: Vec<PathBuf> = Vec::new();
    walk(&m.migration, &mut files_to_scan);
    if m.v6_root.is_dir() {
        walk(&m.v6_root.join("logs"), &mut files_to_scan);
    }
    // secrets/vault.json 是 DPAPI 密文（允许存在），不扫描
    files_to_scan.retain(|p| !p.starts_with(m.v6_root.join("secrets")));
    files_to_scan.sort();
    files_to_scan
}

/// 泄漏扫描：在 staging/ledger/report/progress/state/logs 的字节里找旧明文（内存比对）+
/// 旧密文前缀 `ENC:` / `enc:v1:`（脱敏必须已把它们替换为 `@@secret:REF`）。
/// 返回 `(plaintextHits, patternHits)`。
fn leak_scan(m: &MigPaths, plaintexts: &[Vec<u8>]) -> (u64, u64) {
    let mut plain_hits = 0u64;
    let mut marker_hits = 0u64;
    let mut seen: Vec<&[u8]> = plaintexts
        .iter()
        .map(Vec::as_slice)
        .filter(|p| p.len() >= MIN_LEAK_SCAN_LEN)
        .collect();
    seen.sort_unstable();
    seen.dedup();
    for path in collect_scan_files(m) {
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        for pt in &seen {
            if bytes.windows(pt.len()).any(|w| w == *pt) {
                plain_hits += 1;
            }
        }
        for pat in [
            LEGACY_ENC_PREFIX.as_bytes(),
            LEGACY_MCP_ENC_PREFIX.as_bytes(),
        ] {
            if bytes.windows(pat.len()).any(|w| w == pat) {
                marker_hits += 1;
            }
        }
    }
    (plain_hits, marker_hits)
}

/// D3：文件库字节核对（改写型角色卡另按 ledger/files.jsonl 的 `dstSha256` 核）。
struct D3Result {
    copied: u64,
    ok: u64,
    rewritten: u64,
    mismatches: u64,
    failures: Vec<Value>,
}

fn read_ledger_dst_shas(m: &MigPaths) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let path = m.ledger.join("files.jsonl");
    let Ok(text) = std::fs::read_to_string(path) else {
        return map;
    };
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if let (Some(p), Some(sha)) = (
            v.get("path").and_then(Value::as_str),
            v.get("dstSha256").and_then(Value::as_str),
        ) {
            map.insert(p.to_string(), sha.to_string());
        }
    }
    map
}

fn check_d3(m: &MigPaths) -> Result<D3Result, String> {
    let mut res = D3Result {
        copied: 0,
        ok: 0,
        rewritten: 0,
        mismatches: 0,
        failures: Vec::new(),
    };
    let Some(manifest) = read_json_opt(&m.manifest)? else {
        res.mismatches += 1;
        res.failures.push(json!({"entity":"files","key":"files-manifest.json","code":"missing","message":"缺少 files-manifest.json"}));
        return Ok(res);
    };
    let ledger = read_ledger_dst_shas(m);
    let entries = manifest
        .get("entries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for e in &entries {
        let Some(copied_to) = e.get("copiedTo").and_then(Value::as_str) else {
            continue;
        };
        let rel = e.get("path").and_then(Value::as_str).unwrap_or_default();
        let src_sha = e.get("sha256").and_then(Value::as_str).unwrap_or_default();
        let dest = m
            .v6_root
            .join(copied_to.replace('/', std::path::MAIN_SEPARATOR_STR));
        let rewrite = files::is_rewrite_kind(rel);
        if rewrite {
            res.rewritten += 1;
            if !dest.is_file() {
                res.mismatches += 1;
                res.failures.push(json!({"entity":"files","key":rel,"code":"missing-dest","message":"改写型文件目标缺失"}));
                continue;
            }
            let (_, dst_sha) = util::sha256_file(&dest)?;
            let expected = ledger.get(rel).map(String::as_str);
            let good = match expected {
                Some(exp) => exp == dst_sha,
                None => dst_sha == src_sha, // 尚未改写的原始拷贝也接受
            };
            if good {
                res.ok += 1;
            } else {
                res.mismatches += 1;
                res.failures.push(json!({"entity":"files","key":rel,"code":"sha-mismatch","message":"改写型文件目标 sha 与 ledger/源不符"}));
            }
        } else {
            res.copied += 1;
            if !dest.is_file() {
                res.mismatches += 1;
                res.failures.push(json!({"entity":"files","key":rel,"code":"missing-dest","message":"拷贝目标缺失"}));
                continue;
            }
            let (_, dst_sha) = util::sha256_file(&dest)?;
            if dst_sha == src_sha {
                res.ok += 1;
            } else {
                res.mismatches += 1;
                res.failures.push(json!({"entity":"files","key":rel,"code":"sha-mismatch","message":"目标 sha256 与源不一致"}));
            }
        }
    }
    Ok(res)
}

/// 读 JSON 文件（不存在 → `Ok(None)`；损坏 → `Err`）。
fn read_json_opt(path: &Path) -> Result<Option<Value>, String> {
    if !path.is_file() {
        return Ok(None);
    }
    let text =
        std::fs::read_to_string(path).map_err(|e| format!("读 {} 失败: {e}", path.display()))?;
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| format!("{} 不是合法 JSON: {e}", path.display()))
}

fn u64_field(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0)
}

/// `v6_verify`：跑 Node `--phase verify` → 合并 Rust 独立检查 → 写 `report.json` → 推进状态。
/// 校验不通过时仍返回 `Ok(report)`（`report.status == "failed"`）。
///
/// # Errors
/// 状态不存在/未到可校验阶段、CLI 启动失败、读 staging 失败、写 report 失败。
pub fn verify(
    m: &MigPaths,
    cli_opt: Option<&MigrateCli>,
    on_progress: &dyn Fn(Value),
) -> Result<Value, String> {
    let Some(mut state) = load_state(m)? else {
        return Err("迁移尚未开始：缺少 migration/state.json".to_string());
    };
    if !matches!(
        state.phase.as_str(),
        PHASE_CONVERTED | PHASE_VERIFIED | PHASE_COMPLETE | PHASE_FAILED
    ) {
        return Err(format!(
            "迁移尚未完成转换（phase={}），无法校验；请先 v6_run",
            state.phase
        ));
    }
    let cli_owned;
    let cli = match cli_opt {
        Some(c) => c,
        None => {
            cli_owned = super::pipeline::resolve_cli(None)?;
            &cli_owned
        }
    };
    let outcome = cli::run_cli(cli, m, "verify", &state.run_id, false, &mut |line| {
        match cli::parse_progress_line(line) {
            Some(p) => on_progress(p),
            None => {
                let truncated: String = line.chars().take(500).collect();
                crate::logging::append_rotating(
                    &m.kernel_log,
                    &format!("[migrate:verify] {truncated}"),
                );
            }
        }
    })?;

    // ── Node 侧结果 ──────────────────────────────────────
    let mut failures: Vec<Value> = Vec::new();
    let node = read_json_opt(&m.verify_node).unwrap_or_else(|e| {
        failures.push(json!({"entity":"verify-node","key":"verify-node.json","code":"unreadable","message": e}));
        None
    });
    let node_status = node
        .as_ref()
        .and_then(|n| n.get("status"))
        .and_then(Value::as_str)
        .unwrap_or("failed")
        .to_string();
    let node_ok = outcome.success && node_status == "ok";
    if !outcome.success {
        failures.push(json!({
            "entity": "kernel-migrate",
            "key": "--phase verify",
            "code": format!("exit-{:?}", outcome.exit_code),
            "message": outcome.stderr_tail.chars().take(300).collect::<String>(),
        }));
    }
    if node.is_none() {
        failures.push(json!({"entity":"verify-node","key":"verify-node.json","code":"missing","message":"Node verify 未产出 verify-node.json"}));
    }
    if let Some(n) = &node {
        if let Some(arr) = n.get("failures").and_then(Value::as_array) {
            failures.extend(arr.iter().cloned());
        }
        if let Some(arr) = n.get("warnings").and_then(Value::as_array) {
            // warnings 合并到 report.warnings
            let _ = arr;
        }
    }

    // ── D1：实体计数对账（来自 Node verify entities）────────
    let mut entities: Vec<Value> = Vec::new();
    let mut unaccounted_total: i64 = 0;
    let mut over_accounted: u64 = 0;
    let mut rt_ok: u64 = 0;
    let mut rt_fail: u64 = 0;
    if let Some(n) = &node {
        if let Some(arr) = n.get("entities").and_then(Value::as_array) {
            for e in arr {
                let src = u64_field(e, "srcCount");
                let dst = u64_field(e, "dstCount");
                let dropped = u64_field(e, "dropped");
                let raw_archived = u64_field(e, "rawArchived");
                let accounted = dst.saturating_add(dropped).saturating_add(raw_archived);
                let unaccounted = src.saturating_sub(accounted);
                if accounted > src {
                    over_accounted += accounted - src;
                }
                unaccounted_total += i64::try_from(unaccounted).unwrap_or(i64::MAX);
                let ent_rt_ok = u64_field(e, "roundtripOk");
                let ent_rt_fail = u64_field(e, "roundtripFail");
                rt_ok += ent_rt_ok;
                rt_fail += ent_rt_fail;
                let mut out = Map::new();
                out.insert(
                    "entity".into(),
                    e.get("entity").cloned().unwrap_or(json!("")),
                );
                if let Some(s) = e.get("source") {
                    out.insert("source".into(), s.clone());
                }
                out.insert("srcCount".into(), json!(src));
                out.insert("dstCount".into(), json!(dst));
                out.insert("skipped".into(), json!(u64_field(e, "skipped")));
                out.insert("rawArchived".into(), json!(raw_archived));
                out.insert("dropped".into(), json!(dropped));
                out.insert("unaccounted".into(), json!(unaccounted));
                out.insert("roundtripOk".into(), json!(ent_rt_ok));
                out.insert("roundtripFail".into(), json!(ent_rt_fail));
                out.insert(
                    "failures".into(),
                    e.get("failures").cloned().unwrap_or_else(|| json!([])),
                );
                entities.push(Value::Object(out));
            }
        }
    }
    if unaccounted_total > 0 {
        failures.push(json!({"entity":"d1","key":"unaccounted","code":"unaccounted","message": format!("{unaccounted_total} 条源记录未被处置")}));
    }
    if over_accounted > 0 {
        failures.push(json!({"entity":"d1","key":"over-accounted","code":"over-accounted","message": format!("{over_accounted} 条目标计数超过源计数")}));
    }
    let d1_ok = unaccounted_total == 0 && over_accounted == 0;

    // ── D3：文件库字节核对 ──────────────────────────────
    let d3 = check_d3(m)?;
    failures.extend(d3.failures.iter().cloned());
    let d3_ok = d3.mismatches == 0;

    // ── D5：秘密守恒 + 泄漏扫描 ─────────────────────────
    let d5 = check_d5(m)?;
    if d5.mismatches > 0 {
        failures.push(json!({"entity":"d5","key":"secrets","code":"secret-mismatch","message": format!("{} 条秘密不一致", d5.mismatches)}));
    }
    let (plain_hits, marker_hits) = leak_scan(m, &d5.plaintexts);
    let plaintext_leaks = plain_hits + marker_hits;
    if plaintext_leaks > 0 {
        failures.push(json!({"entity":"d5","key":"leak-scan","code":"plaintext-leak","message": format!("泄漏扫描命中 {plaintext_leaks} 次（明文 {plain_hits} / 旧密文前缀 {marker_hits}）")}));
    }
    let d5_ok = d5.mismatches == 0 && plaintext_leaks == 0;
    let locked: Vec<Value> = d5.locked.clone();

    // ── Node 检查汇总（D2/D4/D6）─────────────────────────
    let node_checks = node
        .as_ref()
        .and_then(|n| n.get("checks"))
        .and_then(Value::as_object);
    let checks_obj = |key: &str, default: Value| -> Value {
        node_checks
            .and_then(|c| c.get(key))
            .cloned()
            .unwrap_or(default)
    };
    let d2 = checks_obj(
        "d2",
        json!({"ok": node_ok && rt_fail == 0, "checked": rt_ok + rt_fail, "failed": rt_fail}),
    );
    let d2_ok = d2.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let d4 = checks_obj("d4", json!({"ok": node_ok}));
    let d4_ok = d4.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let d6 = checks_obj("d6", json!({"ok": node_ok}));
    let d6_ok = d6.get("ok").and_then(Value::as_bool).unwrap_or(false);

    // ── 源信息 / 归档 / 警告 ─────────────────────────────
    let inventory = read_json_opt(&m.inventory).ok().flatten();
    let manifest = read_json_opt(&m.manifest).ok().flatten();
    let sled_schema = inventory.as_ref().and_then(|i| {
        i["schemaVersion"]
            .as_i64()
            .or_else(|| i["sled"]["schemaVersion"].as_i64())
    });
    let app_mode = inventory
        .as_ref()
        .and_then(|i| i.get("appMode").cloned())
        .unwrap_or(Value::Null);
    let mut warnings: Vec<Value> = Vec::new();
    for src in [&inventory, &manifest, &node] {
        if let Some(arr) = src
            .as_ref()
            .and_then(|v| v.get("warnings"))
            .and_then(Value::as_array)
        {
            warnings.extend(arr.iter().cloned());
        }
    }
    let dropped: Vec<Value> = manifest
        .as_ref()
        .and_then(|mf| mf.get("dropped").and_then(Value::as_array).cloned())
        .unwrap_or_default();
    let derived = node
        .as_ref()
        .and_then(|n| n.get("derived").cloned())
        .unwrap_or_else(|| json!({}));

    let status =
        if node_ok && d1_ok && d2_ok && d3_ok && d4_ok && d5_ok && d6_ok && failures.is_empty() {
            "complete"
        } else {
            "failed"
        };
    let finished_at = util::now_iso();
    let report = json!({
        "v": 1,
        "runId": state.run_id,
        "startedAt": state.started_at,
        "finishedAt": finished_at,
        "status": status,
        "source": {"appVersion": "0.5.0", "sledSchema": sled_schema, "appMode": app_mode},
        "entities": entities,
        "derived": derived,
        "checks": {
            "d1": {"ok": d1_ok, "unaccounted": unaccounted_total, "overAccounted": over_accounted, "entities": entities.len()},
            "d2": d2,
            "d3": {"ok": d3_ok, "copied": d3.copied, "rewritten": d3.rewritten, "okCount": d3.ok, "mismatches": d3.mismatches},
            "d4": d4,
            "d5": {"ok": d5_ok, "checked": d5.checked, "entries": d5.entries, "locked": d5.locked.len(), "mismatches": d5.mismatches, "leaks": plaintext_leaks, "plaintextHits": plain_hits, "patternHits": marker_hits},
            "d6": d6,
        },
        "secrets": {
            "entries": d5.entries,
            "locked": locked,
            "plaintextLeaks": plaintext_leaks,
        },
        "files": {"manifestEntries": manifest.as_ref().and_then(|mf| mf["entries"].as_array().map(Vec::len)).unwrap_or(0), "copied": d3.copied, "rewritten": d3.rewritten, "verified": d3.ok, "mismatches": d3.mismatches},
        "dropped": dropped,
        "warnings": warnings,
        "failures": failures,
    });
    let mut bytes =
        serde_json::to_vec_pretty(&report).map_err(|e| format!("序列化 report 失败: {e}"))?;
    bytes.push(b'\n');
    util::write_atomic(&m.report, &bytes)?;

    if status == "complete" {
        state.set_phase(PHASE_COMPLETE);
        state.error = None;
    } else {
        state.set_phase(PHASE_FAILED);
        state.error = Some(format!(
            "verify failed: node={node_status} d1={d1_ok} d2={d2_ok} d3={d3_ok} d4={d4_ok} d5={d5_ok} d6={d6_ok} failures={}",
            report["failures"].as_array().map_or(0, Vec::len)
        ));
    }
    save_state(m, &state)?;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decrypt_old_rejects_garbage() {
        assert!(decrypt_old("@@@").is_none());
        assert!(decrypt_old(&B64.encode(b"not dpapi")).is_none());
    }

    #[test]
    fn leak_scan_finds_plaintext_and_cipher_prefixes_only_in_outputs() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-leak-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let old = base.join("com.my-chat");
        let m = MigPaths::from_roots(&old, &old.join("v6"));
        m.ensure_staging_dirs().unwrap();
        std::fs::create_dir_all(m.v6_root.join("secrets")).unwrap();
        std::fs::create_dir_all(m.v6_root.join("logs")).unwrap();
        // staging 干净 → 0 命中
        std::fs::write(
            m.sled_staging.join("settings.jsonl"),
            "{\"value\":\"@@secret:MYCHAT_SETTING_X\"}\n",
        )
        .unwrap();
        let pt = b"sk-super-secret-value-123".to_vec();
        assert_eq!(leak_scan(&m, std::slice::from_ref(&pt)), (0, 0));
        // vault（密文目录）不扫描
        std::fs::write(&m.vault, b"{\"ct\":\"sk-super-secret-value-123\"}").unwrap();
        assert_eq!(
            leak_scan(&m, std::slice::from_ref(&pt)),
            (0, 0),
            "secrets/ 不参与泄漏扫描"
        );
        // staging 里出现明文 → 命中
        std::fs::write(
            m.sled_staging.join("models.jsonl"),
            "{\"value\":\"sk-super-secret-value-123\"}\n",
        )
        .unwrap();
        let (plain_hits, pat) = leak_scan(&m, std::slice::from_ref(&pt));
        assert_eq!((plain_hits, pat), (1, 0));
        // 旧密文前缀 → 命中
        std::fs::write(m.ledger.join("x.jsonl"), "ENC:abc\n").unwrap();
        let (_, pat) = leak_scan(&m, std::slice::from_ref(&pt));
        assert_eq!(pat, 1);
        // 日志里出现明文 → 命中
        std::fs::remove_file(m.sled_staging.join("models.jsonl")).unwrap();
        std::fs::write(&m.kernel_log, b"log sk-super-secret-value-123").unwrap();
        let (plain_hits, _) = leak_scan(&m, &[pt]);
        assert_eq!(plain_hits, 1);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn d3_accepts_rewritten_character_cards_only_via_ledger_or_source_sha() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-d3-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let old = base.join("com.my-chat");
        let m = MigPaths::from_roots(&old, &old.join("v6"));
        m.ensure_staging_dirs().unwrap();
        let files_root = m.files_root.clone();
        std::fs::create_dir_all(files_root.join("characters/avatars")).unwrap();
        std::fs::create_dir_all(files_root.join("presets")).unwrap();
        let card_src = b"{\"id\":\"c1\",\"avatarPath\":\"C:/old/characters/avatars/c1.png\"}";
        let avatar = b"\x89PNG-synthetic-avatar-bytes";
        let preset = b"{\"id\":\"p1\"}";
        let (_, sha_card) = (0, util::sha256_hex(card_src));
        let sha_avatar = util::sha256_hex(avatar);
        let sha_preset = util::sha256_hex(preset);
        // 模拟 convert 改写角色卡
        let projected =
            b"{\"id\":\"c1\",\"avatarPath\":\"D:/new/v6/files/characters/avatars/c1.png\"}";
        std::fs::write(files_root.join("characters/c1.json"), projected).unwrap();
        std::fs::write(files_root.join("characters/avatars/c1.png"), avatar).unwrap();
        std::fs::write(files_root.join("presets/p1.json"), preset).unwrap();
        let sha_proj = util::sha256_hex(projected);
        let manifest = json!({
            "v": 1,
            "entries": [
                {"path":"characters/c1.json","entity":"characters","size":card_src.len(),"sha256":sha_card,"copiedTo":"files/characters/c1.json"},
                {"path":"characters/avatars/c1.png","entity":"characters","size":avatar.len(),"sha256":sha_avatar,"copiedTo":"files/characters/avatars/c1.png"},
                {"path":"presets/p1.json","entity":"presets","size":preset.len(),"sha256":sha_preset,"copiedTo":"files/presets/p1.json"},
                {"path":"tavern/t1.json","entity":"tavern","size":1,"sha256":"00"},
            ]
        });
        util::write_atomic(
            &m.manifest,
            serde_json::to_vec(&manifest).unwrap().as_slice(),
        )
        .unwrap();
        // 无 ledger：改写件 dst != src → 不一致
        let r = check_d3(&m).unwrap();
        assert_eq!(
            (r.copied, r.rewritten, r.ok, r.mismatches),
            (2, 1, 2, 1),
            "{:?} {:?}",
            r.ok,
            r.failures
        );
        // 有 ledger 指定 dstSha256 → 一致
        std::fs::create_dir_all(&m.ledger).unwrap();
        std::fs::write(
            m.ledger.join("files.jsonl"),
            format!("{{\"path\":\"characters/c1.json\",\"copiedTo\":\"files/characters/c1.json\",\"srcSha256\":\"{sha_card}\",\"dstSha256\":\"{sha_proj}\"}}\n"),
        )
        .unwrap();
        let r = check_d3(&m).unwrap();
        assert_eq!(
            (r.copied, r.rewritten, r.ok, r.mismatches),
            (2, 1, 3, 0),
            "{:?}",
            r.failures
        );
        // 预置文件被改坏 → 不一致
        std::fs::write(files_root.join("presets/p1.json"), b"tampered").unwrap();
        let r = check_d3(&m).unwrap();
        assert_eq!(r.mismatches, 1);
        assert_eq!(r.failures[0]["key"], "presets/p1.json");
        let _ = std::fs::remove_dir_all(&base);
    }
}
