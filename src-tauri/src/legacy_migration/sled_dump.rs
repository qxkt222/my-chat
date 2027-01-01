//! sled_dump — 旧 sled 19 棵树（+未知树）逻辑 dump + 脱敏（`v6_dump_sled`）。
//!
//! 每棵树写 `staging/sled/<tree>.jsonl`（sled 键序，一行一条）：
//! `{"tree","key","value","encoding":"utf8"|"base64","valueSha256","redacted"}`；
//! `valueSha256` 是**脱敏前**原始值字节的 sha256。
//!
//! 脱敏规则（02 §6.1 / FR-CRED-4）：
//! - `models`：JSON 字段 `api_key_encrypted`（`ENC:<b64>` 或旧明文）→ `@@secret:<REF>`；
//! - `settings`：敏感键（旧 `is_sensitive_key` 规则）或 `ENC:` 值 → 整值 `@@secret:<REF>`；
//! - `mcp_servers`：JSON `env.<VAR>`（`enc:v1:<b64>` 或旧明文）→ `@@secret:<REF>`；
//! - 其余原样。旧密文在同一栈帧 `unprotect → protect` 重封装入 vault；解不开 → `locked`（不建条目）。

use std::path::Path;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde_json::{json, Map, Value};

use super::files;
use super::state::{load_or_create_state, save_state, MigPaths, PHASE_DUMPED, PHASE_INIT};
use super::util::{self, AtomicStream};
use crate::secrets::{
    vault_for_path, RewrapOutcome, Vault, VaultKind, LEGACY_ENC_PREFIX, LEGACY_MCP_ENC_PREFIX,
    STAGING_SECRET_PREFIX,
};

/// 旧 sled 库的只读快照：把旧 `sled_db\` 整目录复制到系统临时目录后打开副本。
///
/// 为什么要复制：sled 0.34 在打开时会做恢复并可能重写快照文件/创建空的 `blobs\` 目录，
/// 直接打开旧库会改动旧根字节（违反「旧根只读」与回滚哈希断言）。复制到 `%TEMP%\my-chat-sled-snap-*`
/// 后只在副本上打开；`Drop` 时先关闭库再删副本，旧根一个字节都不碰。
pub(crate) struct SledSnapshot {
    db: Option<sled::Db>,
    temp_dir: std::path::PathBuf,
}

impl SledSnapshot {
    /// 打开快照副本。
    ///
    /// # Errors
    /// 旧库不存在、复制失败、副本打开失败（含被旧应用独占）。
    pub(crate) fn open(old_sled: &Path) -> Result<Self, String> {
        if !old_sled.is_dir() {
            return Err(format!("旧 sled 库不存在: {}", old_sled.display()));
        }
        let temp_dir = std::env::temp_dir().join(format!(
            "my-chat-sled-snap-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        if let Err(e) = copy_dir_recursive(old_sled, &temp_dir) {
            let _ = std::fs::remove_dir_all(&temp_dir);
            return Err(format!("复制旧 sled 库快照失败: {e}"));
        }
        let db = sled::Config::new()
            .path(&temp_dir)
            .flush_every_ms(None)
            .open();
        match db {
            Ok(db) => Ok(Self {
                db: Some(db),
                temp_dir,
            }),
            Err(e) => {
                let _ = std::fs::remove_dir_all(&temp_dir);
                Err(format!(
                    "打开旧 sled 库快照失败（旧应用是否仍在运行？）: {e}"
                ))
            }
        }
    }

    /// 快照库句柄。
    pub(crate) fn db(&self) -> &sled::Db {
        self.db
            .as_ref()
            .expect("SledSnapshot 在 drop 前 db 恒为 Some")
    }
}

impl Drop for SledSnapshot {
    fn drop(&mut self) {
        // 先关库（释放 Windows 文件锁）再删副本目录
        self.db.take();
        let _ = std::fs::remove_dir_all(&self.temp_dir);
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("建目录 {} 失败: {e}", dst.display()))?;
    let rd = std::fs::read_dir(src).map_err(|e| format!("读目录 {} 失败: {e}", src.display()))?;
    for entry in rd.flatten() {
        let p = entry.path();
        let target = dst.join(entry.file_name());
        let meta =
            std::fs::symlink_metadata(&p).map_err(|e| format!("stat {} 失败: {e}", p.display()))?;
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            copy_dir_recursive(&p, &target)?;
        } else if meta.is_file() {
            std::fs::copy(&p, &target).map_err(|e| format!("复制 {} 失败: {e}", p.display()))?;
        }
    }
    Ok(())
}

/// 旧库内的树名（排序；排除 sled 内部 `__sled__*`）。
pub(crate) fn tree_names(db: &sled::Db) -> Vec<String> {
    let mut names: Vec<String> = db
        .tree_names()
        .iter()
        .map(|n| String::from_utf8_lossy(n).into_owned())
        .filter(|n| !n.starts_with("__sled__"))
        .collect();
    names.sort();
    names
}

/// 读 `db_meta` 树里的 schema 版本（不创建树；不存在 → `None`）。
pub(crate) fn sled_schema_version(db: &sled::Db) -> Option<i64> {
    let has_meta = db.tree_names().iter().any(|n| n.as_ref() == b"db_meta");
    if !has_meta {
        return None;
    }
    let tree = db.open_tree("db_meta").ok()?;
    let raw = tree.get("meta:version").ok()??;
    std::str::from_utf8(&raw).ok()?.trim().parse::<i64>().ok()
}

fn suffix_ref(base: &str, salt: &str, attempt: u32) -> String {
    let hash = util::sha1_hex(format!("{salt}#{attempt}").as_bytes());
    let suffix = format!("_{}", hash[..6].to_ascii_uppercase());
    let max_base = 64usize.saturating_sub(suffix.len());
    let trimmed: String = base.chars().take(max_base).collect();
    let trimmed = trimmed.trim_end_matches('_');
    format!("{trimmed}{suffix}")
}

/// 将一条凭据入库（幂等/冲突消解）。返回 `(最终 ref, 是否 ok)`；`ok=false` 表示旧密文解不开（locked）。
fn store_secret(
    vault: &Vault,
    base: &str,
    kind: VaultKind,
    src: &str,
    old_ct_b64: Option<&str>,
    plaintext: Option<&str>,
) -> Result<(String, bool), String> {
    for attempt in 0..16u32 {
        let candidate = if attempt == 0 {
            base.to_string()
        } else {
            suffix_ref(base, src, attempt)
        };
        let meta = vault
            .entry_meta(&candidate)
            .map_err(|e| format!("vault 读取失败（{src}）: {e}"))?;
        match meta {
            Some((_, Some(existing_src))) if existing_src == src => {
                // 之前已入库（重跑幂等）：按旧密文可解性判定 ok/locked
                let ok = if let Some(ct) = old_ct_b64 {
                    crate::secrets::rewrap_ciphertext(ct)?.is_some()
                } else {
                    true
                };
                return Ok((candidate, ok));
            }
            Some(_) => continue, // 被别的 src 占用 → 加后缀
            None => {
                let outcome = if let Some(ct) = old_ct_b64 {
                    vault
                        .put_rewrapped(&candidate, ct, kind, src)
                        .map_err(|e| format!("vault 重封装失败（{src}）: {e}"))?
                } else {
                    vault
                        .put_plaintext(&candidate, plaintext.unwrap_or_default(), kind, src)
                        .map_err(|e| format!("vault 明文入库失败（{src}）: {e}"))?
                };
                return Ok((candidate, !matches!(outcome, RewrapOutcome::Locked)));
            }
        }
    }
    Err(format!("引用名冲突无法消解（{base}）"))
}

fn secret_entry(ref_name: &str, kind: VaultKind, src: &str, ok: bool) -> Value {
    json!({
        "ref": ref_name,
        "k": kind.as_str(),
        "src": src,
        "status": if ok { "ok" } else { "locked" },
    })
}

/// 单条脱敏结果：`(新 value 文本, 是否脱敏, 新 secrets 条目)`。
type RedactResult = (String, bool, Vec<Value>);

fn redact_models(vault: &Vault, key: &str, text: &str) -> Result<RedactResult, String> {
    let Ok(mut value) = serde_json::from_str::<Value>(text) else {
        // 坏 JSON：原样保留（raw 归档兜底），不脱敏
        return Ok((text.to_string(), false, Vec::new()));
    };
    let Some(obj) = value.as_object_mut() else {
        return Ok((text.to_string(), false, Vec::new()));
    };
    let key_field = obj
        .get("api_key_encrypted")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if key_field.is_empty() {
        return Ok((text.to_string(), false, Vec::new()));
    }
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map_or_else(
            || key.strip_prefix("m:").unwrap_or(key).to_string(),
            ToString::to_string,
        );
    let src = format!("models:{key}");
    let base = util::model_ref(&name);
    let (ref_name, ok) = match key_field.strip_prefix(LEGACY_ENC_PREFIX) {
        Some(ct) => store_secret(vault, &base, VaultKind::ModelKey, &src, Some(ct), None)?,
        None => store_secret(
            vault,
            &base,
            VaultKind::ModelKey,
            &src,
            None,
            Some(&key_field),
        )?,
    };
    obj.insert(
        "api_key_encrypted".to_string(),
        Value::String(format!("{STAGING_SECRET_PREFIX}{ref_name}")),
    );
    let out =
        serde_json::to_string(&value).map_err(|e| format!("重序列化 models 记录失败: {e}"))?;
    Ok((
        out,
        true,
        vec![secret_entry(&ref_name, VaultKind::ModelKey, &src, ok)],
    ))
}

fn redact_settings(vault: &Vault, key: &str, text: &str) -> Result<RedactResult, String> {
    if text.is_empty() {
        return Ok((text.to_string(), false, Vec::new()));
    }
    let key_name = key.strip_prefix("s:").unwrap_or(key);
    let sensitive = util::is_sensitive_key(key_name) || text.starts_with(LEGACY_ENC_PREFIX);
    if !sensitive {
        return Ok((text.to_string(), false, Vec::new()));
    }
    let src = format!("settings:{key}");
    let base = util::setting_ref(key_name);
    let (ref_name, ok) = match text.strip_prefix(LEGACY_ENC_PREFIX) {
        Some(ct) => store_secret(vault, &base, VaultKind::Setting, &src, Some(ct), None)?,
        None => store_secret(vault, &base, VaultKind::Setting, &src, None, Some(text))?,
    };
    Ok((
        format!("{STAGING_SECRET_PREFIX}{ref_name}"),
        true,
        vec![secret_entry(&ref_name, VaultKind::Setting, &src, ok)],
    ))
}

fn redact_mcp_servers(vault: &Vault, key: &str, text: &str) -> Result<RedactResult, String> {
    let Ok(mut value) = serde_json::from_str::<Value>(text) else {
        return Ok((text.to_string(), false, Vec::new()));
    };
    let Some(obj) = value.as_object_mut() else {
        return Ok((text.to_string(), false, Vec::new()));
    };
    let server_id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map_or_else(
            || key.strip_prefix("ms:").unwrap_or(key).to_string(),
            ToString::to_string,
        );
    let Some(env) = obj.get_mut("env").and_then(Value::as_object_mut) else {
        return Ok((text.to_string(), false, Vec::new()));
    };
    let vars: Vec<String> = env.keys().cloned().collect();
    let mut entries = Vec::new();
    let mut redacted = false;
    for var in vars {
        let val = env
            .get(&var)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        if val.is_empty() {
            continue;
        }
        let src = format!("mcp_servers:{key}#env.{var}");
        let base = util::mcp_ref(&server_id, &var);
        let (ref_name, ok) = match val.strip_prefix(LEGACY_MCP_ENC_PREFIX) {
            Some(ct) => store_secret(vault, &base, VaultKind::McpEnv, &src, Some(ct), None)?,
            None => store_secret(vault, &base, VaultKind::McpEnv, &src, None, Some(&val))?,
        };
        env.insert(
            var,
            Value::String(format!("{STAGING_SECRET_PREFIX}{ref_name}")),
        );
        entries.push(secret_entry(&ref_name, VaultKind::McpEnv, &src, ok));
        redacted = true;
    }
    if !redacted {
        return Ok((text.to_string(), false, Vec::new()));
    }
    let out =
        serde_json::to_string(&value).map_err(|e| format!("重序列化 mcp_servers 记录失败: {e}"))?;
    Ok((out, true, entries))
}

/// 按树名分派脱敏。
fn redact_value(vault: &Vault, tree: &str, key: &str, text: &str) -> Result<RedactResult, String> {
    match tree {
        "models" => redact_models(vault, key, text),
        "settings" => redact_settings(vault, key, text),
        "mcp_servers" => redact_mcp_servers(vault, key, text),
        _ => Ok((text.to_string(), false, Vec::new())),
    }
}

/// `v6_dump_sled`：dump 全部树并脱敏。返回 `{path, counts, total, redacted, secrets, unknownTrees}`。
///
/// # Errors
/// 旧库缺失/打开失败、读树失败、vault 写入失败、写 staging 失败。
pub fn dump(m: &MigPaths) -> Result<Value, String> {
    if !m.old_sled.is_dir() {
        return Err(format!("旧 sled 库不存在: {}", m.old_sled.display()));
    }
    m.ensure_staging_dirs()?;
    let vault = vault_for_path(&m.vault);
    let snapshot = SledSnapshot::open(&m.old_sled)?;
    let db = snapshot.db();
    let names = tree_names(db);
    let mut counts: Map<String, Value> = Map::new();
    let mut redacted_counts: Map<String, Value> = Map::new();
    let mut secret_entries: Vec<Value> = Vec::new();
    let mut warnings: Vec<Value> = Vec::new();
    let mut unknown_trees: Vec<String> = Vec::new();
    let mut total = 0u64;

    for name in &names {
        if !super::KNOWN_TREES.contains(&name.as_str()) {
            unknown_trees.push(name.clone());
        }
        let tree = db
            .open_tree(name)
            .map_err(|e| format!("打开树 {name} 失败: {e}"))?;
        let dest = m.sled_staging.join(format!("{name}.jsonl"));
        let mut stream = AtomicStream::create(&dest)?;
        let mut n = 0u64;
        let mut red_n = 0u64;
        for item in &tree {
            let (k, v) = item.map_err(|e| format!("读树 {name} 失败: {e}"))?;
            n += 1;
            // 原始值哈希（脱敏前）
            let value_sha = util::sha256_hex(&v);
            let mut obj = Map::new();
            obj.insert("tree".to_string(), json!(name));
            match std::str::from_utf8(&k) {
                Ok(key_str) => {
                    obj.insert("key".to_string(), json!(key_str));
                }
                Err(_) => {
                    obj.insert(
                        "key".to_string(),
                        json!(String::from_utf8_lossy(&k).into_owned()),
                    );
                    obj.insert("keyEncoding".to_string(), json!("base64"));
                    obj.insert("keyB64".to_string(), json!(B64.encode(&k)));
                }
            }
            obj.insert("valueSha256".to_string(), json!(value_sha));
            match std::str::from_utf8(&v) {
                Ok(text) => {
                    let key_str = std::str::from_utf8(&k).unwrap_or_default();
                    let (new_text, redacted, entries) = redact_value(&vault, name, key_str, text)?;
                    obj.insert("value".to_string(), json!(new_text));
                    obj.insert("encoding".to_string(), json!("utf8"));
                    obj.insert("redacted".to_string(), json!(redacted));
                    if redacted {
                        red_n += 1;
                    }
                    secret_entries.extend(entries);
                }
                Err(_) => {
                    obj.insert("value".to_string(), json!(B64.encode(&v)));
                    obj.insert("encoding".to_string(), json!("base64"));
                    obj.insert("redacted".to_string(), json!(false));
                    warnings.push(json!({"code": "non-utf8-value", "detail": format!("{name}:{}", util::sha256_hex(&k))}));
                }
            }
            let line = serde_json::to_string(&Value::Object(obj))
                .map_err(|e| format!("序列化 staging 行失败: {e}"))?;
            stream.write_line(&line)?;
        }
        stream.finish()?;
        counts.insert(name.clone(), json!(n));
        if red_n > 0 {
            redacted_counts.insert(name.clone(), json!(red_n));
        }
        total += n;
    }
    drop(snapshot);

    // 保留上次 collect 写入的 adapters 条目（重跑 dump 不丢）
    let existing = files::load_secret_entries(m)?;
    for e in existing {
        if e.get("src")
            .and_then(Value::as_str)
            .is_some_and(|s| s.starts_with("adapters:"))
        {
            secret_entries.push(e);
        }
    }
    files::write_secret_index(m, &secret_entries)?;

    let ok = secret_entries
        .iter()
        .filter(|e| e["status"] == "ok")
        .count();
    let locked = secret_entries
        .iter()
        .filter(|e| e["status"] == "locked")
        .count();

    // 状态推进：init/dumped → dumped；不回退 collected/converted/verified/complete/failed
    let mut state = load_or_create_state(m, PHASE_DUMPED)?;
    if matches!(state.phase.as_str(), PHASE_INIT | PHASE_DUMPED) {
        state.set_phase(PHASE_DUMPED);
    } else {
        state.updated_at = util::now_iso();
    }
    save_state(m, &state)?;

    Ok(json!({
        "path": m.sled_staging.to_string_lossy(),
        "counts": Value::Object(counts),
        "total": total,
        "redacted": Value::Object(redacted_counts),
        "unknownTrees": unknown_trees,
        "secrets": {"ok": ok, "locked": locked},
        "warnings": warnings,
    }))
}

/// 测试辅助：读 staging 里某树的全部行（解析为 JSON）。
#[cfg(test)]
pub(crate) fn read_staging_tree(m: &MigPaths, tree: &str) -> Result<Vec<Value>, String> {
    let path = m.sled_staging.join(format!("{tree}.jsonl"));
    let text =
        std::fs::read_to_string(&path).map_err(|e| format!("读 {} 失败: {e}", path.display()))?;
    let mut out = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        out.push(
            serde_json::from_str::<Value>(line).map_err(|e| format!("staging 行不是 JSON: {e}"))?,
        );
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ref_suffix_stays_valid_and_deterministic() {
        let base = "MYCHAT_MODEL_MC_X_ABCDEF";
        let a = suffix_ref(base, "models:m:X", 1);
        let b = suffix_ref(base, "models:m:X", 1);
        let c = suffix_ref(base, "models:m:X", 2);
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(crate::secrets::valid_ref_name(&a), "{a}");
        let long = format!("MYCHAT_SETTING_{}", "A".repeat(50));
        let s = suffix_ref(&long, "settings:s:x", 1);
        assert!(s.len() <= 64 && crate::secrets::valid_ref_name(&s), "{s}");
    }

    #[cfg(windows)]
    #[test]
    fn redaction_rules_for_models_settings_mcp_and_locked() {
        let dir = std::env::temp_dir().join(format!(
            "my-chat-redact-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let vault = vault_for_path(&dir.join("vault.json"));
        let protect = |s: &str| B64.encode(crate::platform::protect(s.as_bytes()).unwrap());

        // models：ENC: 密文 → 重封装；空 key 原样；坏 JSON 原样；旧明文 → 入 vault
        let model_enc = json!({"name":"DeepSeek","provider":"deepseek","api_url":"https://api.deepseek.com","api_key_encrypted": format!("ENC:{}", protect("sk-model-old-secret-1111")),"model":"deepseek-chat","params_json":"{}"}).to_string();
        let (out, red, entries) = redact_models(&vault, "m:DeepSeek", &model_enc).unwrap();
        assert!(red);
        assert_eq!(entries.len(), 1);
        let ref_name = entries[0]["ref"].as_str().unwrap().to_string();
        assert!(
            ref_name.starts_with("MYCHAT_MODEL_MC_DEEPSEEK_"),
            "{ref_name}"
        );
        assert_eq!(entries[0]["k"], "model-key");
        assert_eq!(entries[0]["src"], "models:m:DeepSeek");
        assert_eq!(entries[0]["status"], "ok");
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["api_key_encrypted"], format!("@@secret:{ref_name}"));
        assert_eq!(v["name"], "DeepSeek");
        assert!(
            !out.contains("ENC:") && !out.contains("sk-model-old"),
            "{out}"
        );
        assert_eq!(
            vault.resolve(&ref_name).unwrap().as_deref(),
            Some("sk-model-old-secret-1111")
        );

        let model_empty = json!({"name":"m2","api_key_encrypted":""}).to_string();
        let (out, red, entries) = redact_models(&vault, "m:m2", &model_empty).unwrap();
        assert!(!red && entries.is_empty());
        assert_eq!(out, model_empty, "无 key 的记录必须逐字节原样");
        let (out, red, _) = redact_models(&vault, "m:bad", "{not json").unwrap();
        assert!(!red);
        assert_eq!(out, "{not json");

        let model_plain =
            json!({"name":"我的模型 A","api_key_encrypted":"sk-plaintext-legacy-2222"}).to_string();
        let (out, red, entries) = redact_models(&vault, "m:我的模型 A", &model_plain).unwrap();
        assert!(red);
        let r2 = entries[0]["ref"].as_str().unwrap().to_string();
        assert!(r2.starts_with("MYCHAT_MODEL_MC_"), "{r2}");
        assert!(crate::secrets::valid_ref_name(&r2));
        assert_eq!(
            vault.resolve(&r2).unwrap().as_deref(),
            Some("sk-plaintext-legacy-2222")
        );
        assert!(out.contains("@@secret:"));

        // settings：敏感键 ENC → vault；明文敏感 → vault；非敏感原样；空值原样；locked（坏 base64）
        let enc = format!("ENC:{}", protect("sk-tavily-secret-3333"));
        let (out, red, entries) = redact_settings(&vault, "s:search_tavily_key", &enc).unwrap();
        assert!(red);
        assert_eq!(entries[0]["ref"], "MYCHAT_SETTING_SEARCH_TAVILY_KEY");
        assert_eq!(entries[0]["status"], "ok");
        assert_eq!(out, "@@secret:MYCHAT_SETTING_SEARCH_TAVILY_KEY");
        assert_eq!(
            vault
                .resolve("MYCHAT_SETTING_SEARCH_TAVILY_KEY")
                .unwrap()
                .as_deref(),
            Some("sk-tavily-secret-3333")
        );

        let (_out, red, entries) =
            redact_settings(&vault, "s:webdav_password", "plain-password-4444").unwrap();
        assert!(red);
        assert_eq!(entries[0]["status"], "ok");
        assert_eq!(
            vault
                .resolve("MYCHAT_SETTING_WEBDAV_PASSWORD")
                .unwrap()
                .as_deref(),
            Some("plain-password-4444")
        );

        let (out, red, entries) = redact_settings(&vault, "s:theme", "dark").unwrap();
        assert!(!red && entries.is_empty());
        assert_eq!(out, "dark");
        let (out, red, _) = redact_settings(&vault, "s:deepl_key", "").unwrap();
        assert!(!red);
        assert_eq!(out, "");
        // ENC: 但键名不敏感也按 secret 处理
        let (_, red, entries) = redact_settings(&vault, "s:mystery_blob", &enc).unwrap();
        assert!(red);
        assert_eq!(entries[0]["k"], "setting");
        // locked：坏 base64 / 杂散字节 → 仍替换为 @@secret:REF，但 status=locked 且不入库
        let (out, red, entries) =
            redact_settings(&vault, "s:draw_api_key", "ENC:@@@not-base64@@@").unwrap();
        assert!(red);
        assert_eq!(entries[0]["status"], "locked");
        assert_eq!(entries[0]["ref"], "MYCHAT_SETTING_DRAW_API_KEY");
        assert_eq!(out, "@@secret:MYCHAT_SETTING_DRAW_API_KEY");
        assert_eq!(vault.resolve("MYCHAT_SETTING_DRAW_API_KEY").unwrap(), None);
        let garbage = format!("ENC:{}", B64.encode(b"not-dpapi"));
        let (_, _, entries) = redact_settings(&vault, "s:connection_profiles", &garbage).unwrap();
        assert_eq!(entries[0]["status"], "locked");
        assert_eq!(
            vault.resolve("MYCHAT_SETTING_CONNECTION_PROFILES").unwrap(),
            None
        );

        // mcp_servers：env 值 enc:v1: → 重封装；空值原样；旧明文 → 入 vault
        let mcp = json!({"id":"3f2a","name":"srv","command":"npx","args":["x"],"env":{"TOKEN": format!("enc:v1:{}", protect("mcp-token-secret-5555")), "EMPTY": "", "LEGACY_PLAIN": "legacy-mcp-value-6666"},"enabled":true,"created_at":"2026-01-01"});
        let mcp_text = serde_json::to_string(&mcp).unwrap();
        let (out, red, entries) = redact_mcp_servers(&vault, "ms:3f2a", &mcp_text).unwrap();
        assert!(red);
        assert_eq!(entries.len(), 2);
        let first_mcp_ref = entries[0]["ref"].clone();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["env"]["TOKEN"], "@@secret:MYCHAT_MCP_3F2A_TOKEN");
        assert_eq!(
            v["env"]["LEGACY_PLAIN"],
            "@@secret:MYCHAT_MCP_3F2A_LEGACY_PLAIN"
        );
        assert_eq!(v["env"]["EMPTY"], "");
        assert!(
            !out.contains("enc:v1:")
                && !out.contains("mcp-token-secret")
                && !out.contains("legacy-mcp-value")
        );
        assert_eq!(
            vault.resolve("MYCHAT_MCP_3F2A_TOKEN").unwrap().as_deref(),
            Some("mcp-token-secret-5555")
        );
        assert_eq!(
            vault
                .resolve("MYCHAT_MCP_3F2A_LEGACY_PLAIN")
                .unwrap()
                .as_deref(),
            Some("legacy-mcp-value-6666")
        );
        // 无 env / 无秘密 → 原样
        let plain_mcp = json!({"id":"x","env":{"A":""}}).to_string();
        let (out, red, entries) = redact_mcp_servers(&vault, "ms:x", &plain_mcp).unwrap();
        assert!(!red && entries.is_empty());
        assert_eq!(out, plain_mcp);
        // 重跑幂等：同 src 再脱敏 → 同一 ref
        let (_, _, entries2) = redact_mcp_servers(&vault, "ms:3f2a", &mcp_text).unwrap();
        assert_eq!(entries2[0]["ref"], first_mcp_ref);

        // 其它树原样
        let (out, red, entries) = redact_value(
            &vault,
            "messages",
            "m:c:m",
            r#"{"id":"m","content":"ENC:not-touched"}"#,
        )
        .unwrap();
        assert!(!red && entries.is_empty());
        assert!(out.contains("ENC:not-touched"), "非敏感树不脱敏");

        let raw = std::fs::read_to_string(vault.path()).unwrap();
        assert!(
            !raw.contains("sk-model-old")
                && !raw.contains("mcp-token-secret")
                && !raw.contains("plain-password")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
