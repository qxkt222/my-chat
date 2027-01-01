//! files — 旧根磁盘文件清单 + sha256（`v6_collect_files`）、文件库字节拷贝（`v6\files`）、
//! adapters 明文 key 入 vault + 脱敏副本（02 §3.4 / §7.3 stage 2）。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::state::{
    load_or_create_state, save_state, MigPaths, PHASE_COLLECTED, PHASE_DUMPED, PHASE_INIT,
};
use super::util;
use crate::secrets::{vault_for_path, RewrapOutcome, VaultKind, STAGING_SECRET_PREFIX};

/// 文件实体（对应 manifest `entity`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Entity {
    Characters,
    Presets,
    Games,
    Plugins,
    Generated,
    Exports,
    Knowledge,
    Adapters,
    Tavern,
    Simulation,
    Lorebooks,
    Reports,
    Protection,
    PluginMode,
    AppMode,
    Misc,
}

impl Entity {
    /// manifest 中的实体名。
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Characters => "characters",
            Self::Presets => "presets",
            Self::Games => "games",
            Self::Plugins => "plugins",
            Self::Generated => "generated",
            Self::Exports => "exports",
            Self::Knowledge => "knowledge",
            Self::Adapters => "adapters",
            Self::Tavern => "tavern",
            Self::Simulation => "simulation",
            Self::Lorebooks => "lorebooks",
            Self::Reports => "reports",
            Self::Protection => "protection",
            Self::PluginMode => "plugin_mode",
            Self::AppMode => "app_mode",
            Self::Misc => "misc",
        }
    }

    /// 是否由 Rust 字节拷贝到 `v6\files\<同相对路径>`。
    #[must_use]
    pub const fn is_copied(self) -> bool {
        matches!(
            self,
            Self::Characters
                | Self::Presets
                | Self::Games
                | Self::Plugins
                | Self::Generated
                | Self::Exports
        )
    }
}

/// 旧根一级目录（非排除项）→ 实体；未知目录归 [`Entity::Misc`]（原样归档，不丢）。
/// 排除项（`components`/`sled_db`/`v6*`/`updates`）由 [`dir_excluded`] 先行判定，不进本函数。
#[must_use]
pub fn dir_entity(name: &str) -> Entity {
    match name {
        "characters" => Entity::Characters,
        "presets" => Entity::Presets,
        "games" => Entity::Games,
        "plugins" => Entity::Plugins,
        "generated" => Entity::Generated,
        "exports" => Entity::Exports,
        "knowledge" => Entity::Knowledge,
        "adapters" => Entity::Adapters,
        "tavern" => Entity::Tavern,
        "simulation" => Entity::Simulation,
        "lorebooks" => Entity::Lorebooks,
        "reports" => Entity::Reports,
        "protection" => Entity::Protection,
        "plugin-mode" => Entity::PluginMode,
        _ => Entity::Misc,
    }
}

/// 旧根一级目录是否排除（共享/新根/sled）。
#[must_use]
pub fn dir_excluded(name: &str) -> bool {
    name == "components"
        || name == "sled_db"
        || name == "v6"
        || name.starts_with("v6.")
        || name == "updates"
}

/// 旧根簿记文件（不迁移，只计数）。
#[must_use]
pub fn is_bookkeeping_root_file(name: &str) -> bool {
    matches!(
        name,
        "schema_version.txt"
            | "migration_pending.txt"
            | "migration_error.log"
            | "restore_error.log"
            | "chat_errors.log"
            | "sled_import.pending.json"
    ) || std::path::Path::new(name)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("log"))
        || name.starts_with("migration-snapshot-")
        || name.starts_with("my-chat-backup-")
        || name.starts_with("v6.rolledback-")
}

/// 遍历得到的一个文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalkedFile {
    /// 相对旧根的正斜杠路径（如 `characters/a.json`）。
    pub rel: String,
    pub path: PathBuf,
    pub entity: Entity,
    pub size: u64,
}

/// 旧根遍历结果。
#[derive(Debug, Default)]
pub struct WalkResult {
    pub files: Vec<WalkedFile>,
    /// `updates/`（可重下）：(文件数, 字节)
    pub updates: (u64, u64),
    /// `components/`（共享二进制，排除）：(文件数, 字节)
    pub components: (u64, u64),
    /// 簿记/快照/日志文件（忽略）
    pub bookkeeping: Vec<String>,
    /// `sled_db/` 体积（字节）
    pub sled_bytes: u64,
    pub warnings: Vec<(String, String)>,
}

fn sorted_entries(dir: &Path) -> Result<Vec<std::fs::DirEntry>, String> {
    let mut entries: Vec<std::fs::DirEntry> = std::fs::read_dir(dir)
        .map_err(|e| format!("读目录失败 {}: {e}", dir.display()))?
        .flatten()
        .collect();
    entries.sort_by_key(std::fs::DirEntry::file_name);
    Ok(entries)
}

fn count_tree(dir: &Path) -> (u64, u64) {
    let mut files = 0u64;
    let mut bytes = 0u64;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return (0, 0);
    };
    for e in entries.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() {
            let (f, b) = count_tree(&e.path());
            files += f;
            bytes += b;
        } else if ft.is_file() {
            files += 1;
            bytes += e.metadata().map_or(0, |m| m.len());
        }
    }
    (files, bytes)
}

/// 遍历旧根（只读；按名字排序保证确定性）。
///
/// # Errors
/// 读目录失败。
pub fn walk_old_root(old_root: &Path) -> Result<WalkResult, String> {
    let mut out = WalkResult::default();
    if !old_root.is_dir() {
        return Ok(out);
    }
    let mut stack_dirs: Vec<(PathBuf, String, Entity)> = Vec::new();
    for entry in sorted_entries(old_root)? {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            out.warnings.push(("symlink-skipped".to_string(), name));
            continue;
        }
        if meta.is_dir() {
            if name == "sled_db" {
                out.sled_bytes = count_tree(&path).1;
            } else if name == "components" {
                out.components = count_tree(&path);
            } else if name == "updates" {
                out.updates = count_tree(&path);
            } else if dir_excluded(&name) {
                // v6 / v6.rolledback-*：新根侧，跳过
            } else {
                let entity = dir_entity(&name);
                stack_dirs.push((path, name, entity));
            }
        } else if meta.is_file() {
            if is_bookkeeping_root_file(&name) {
                out.bookkeeping.push(name);
            } else {
                let entity = if matches!(name.as_str(), "app_mode.txt" | "startup.marker") {
                    Entity::AppMode
                } else {
                    Entity::Misc
                };
                out.files.push(WalkedFile {
                    rel: name,
                    path,
                    entity,
                    size: meta.len(),
                });
            }
        }
    }
    // 递归收集目录内文件（确定性顺序）
    let mut pending = stack_dirs;
    pending.reverse();
    let mut collected: Vec<WalkedFile> = Vec::new();
    while let Some((dir, rel_dir, entity)) = pending.pop() {
        for entry in sorted_entries(&dir)? {
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                out.warnings
                    .push(("symlink-skipped".to_string(), format!("{rel_dir}/{name}")));
                continue;
            }
            let rel = format!("{rel_dir}/{name}");
            if meta.is_dir() {
                pending.push((path, rel, entity));
            } else if meta.is_file() {
                collected.push(WalkedFile {
                    rel,
                    path,
                    entity,
                    size: meta.len(),
                });
            }
        }
    }
    collected.sort_by(|a, b| a.rel.cmp(&b.rel));
    out.files.extend(collected);
    out.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    Ok(out)
}

/// 是否「改写型」文件：`characters/<id>.json`（角色卡顶层 JSON，不含 avatars 下的 PNG）。
/// Node 转换器会把它重写为 `avatarPath` 投影件，故 D3 不以源 sha 对比目标（见 verify）。
#[must_use]
pub fn is_rewrite_kind(rel: &str) -> bool {
    let Some(rest) = rel.strip_prefix("characters/") else {
        return false;
    };
    !rest.contains('/')
        && Path::new(rest)
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("json"))
}

fn suffix_ref(base: &str, salt: &str, attempt: u32) -> String {
    let hash = util::sha1_hex(format!("{salt}#{attempt}").as_bytes());
    let suffix = format!("_{}", hash[..6].to_ascii_uppercase());
    let max_base = 64usize.saturating_sub(suffix.len());
    let trimmed: String = base.chars().take(max_base).collect();
    let trimmed = trimmed.trim_end_matches('_');
    format!("{trimmed}{suffix}")
}

/// adapters 脱敏结果：`(redactedCopyRel, secretEntryOption, warningOption)`。
type AdapterRedact = (String, Option<Value>, Option<(String, String)>);

/// 处理 `adapters/**.json`：明文 `api_key_encrypted` 入 vault，写脱敏副本到 `staging/adapters/`。
fn redact_adapter(m: &MigPaths, wf: &WalkedFile) -> Result<AdapterRedact, String> {
    let sub = wf
        .rel
        .strip_prefix("adapters/")
        .unwrap_or(&wf.rel)
        .to_string();
    let staging_dest = m
        .adapters_staging
        .join(sub.replace('/', std::path::MAIN_SEPARATOR_STR));
    let rel_copy = format!("staging/adapters/{sub}");
    let bytes = std::fs::read(&wf.path).map_err(|e| format!("读 adapter 失败 {}: {e}", wf.rel))?;
    let Ok(text) = String::from_utf8(bytes.clone()) else {
        // 非 UTF-8：原样拷贝（不含可识别 key），记 warning
        write_child(&staging_dest, &bytes)?;
        return Ok((
            rel_copy,
            None,
            Some(("adapter-non-utf8".to_string(), wf.rel.clone())),
        ));
    };
    let Ok(mut value) = serde_json::from_str::<Value>(&text) else {
        // 坏 JSON：原样拷贝，记 warning（raw 归档由 Node 负责）
        write_child(&staging_dest, &bytes)?;
        return Ok((
            rel_copy,
            None,
            Some(("adapter-parse-error".to_string(), wf.rel.clone())),
        ));
    };
    let mut secret_entry: Option<Value> = None;
    if let Some(obj) = value.as_object_mut() {
        let key_field = obj
            .get("api_key_encrypted")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        if key_field.is_empty() {
            write_child(&staging_dest, text.as_bytes())?;
        } else {
            let id = obj
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map_or_else(
                    || {
                        Path::new(&sub)
                            .file_stem()
                            .map_or_else(|| sub.clone(), |s| s.to_string_lossy().into_owned())
                    },
                    ToString::to_string,
                );
            let src = format!("adapters:{sub}");
            let vault = vault_for_path(&m.vault);
            let base = util::template_ref(&id);
            let mut chosen: Option<String> = None;
            for attempt in 0..8u32 {
                let candidate = if attempt == 0 {
                    base.clone()
                } else {
                    suffix_ref(&base, &src, attempt)
                };
                match vault
                    .put_plaintext(&candidate, &key_field, VaultKind::TemplateKey, &src)
                    .map_err(|e| format!("adapter key 入 vault 失败（{}）: {e}", wf.rel))?
                {
                    RewrapOutcome::Stored | RewrapOutcome::Exists => {
                        chosen = Some(candidate);
                        break;
                    }
                    RewrapOutcome::Locked => {
                        return Err(format!("adapter key 加密意外返回 locked（{}）", wf.rel));
                    }
                }
            }
            let Some(ref_name) = chosen else {
                return Err(format!("adapter key 引用名冲突无法消解（{}）", wf.rel));
            };
            obj.insert(
                "api_key_encrypted".to_string(),
                Value::String(format!("{STAGING_SECRET_PREFIX}{ref_name}")),
            );
            secret_entry = Some(json!({
                "ref": ref_name, "k": "template-key", "src": src, "status": "ok"
            }));
            let mut out = serde_json::to_vec_pretty(&value)
                .map_err(|e| format!("序列化脱敏 adapter 失败: {e}"))?;
            out.push(b'\n');
            write_child(&staging_dest, &out)?;
        }
    } else {
        // 合法 JSON 但不是对象：原样拷贝
        write_child(&staging_dest, text.as_bytes())?;
    }
    Ok((rel_copy, secret_entry, None))
}

fn write_child(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("建目录失败 {}: {e}", parent.display()))?;
    }
    util::write_atomic(dest, bytes)
}

/// 读 secrets-index.json 现有 entries（无则空）。
pub(crate) fn load_secret_entries(m: &MigPaths) -> Result<Vec<Value>, String> {
    if !m.secrets_index.is_file() {
        return Ok(Vec::new());
    }
    let v: Value = serde_json::from_str(
        &std::fs::read_to_string(&m.secrets_index)
            .map_err(|e| format!("读 secrets-index 失败: {e}"))?,
    )
    .map_err(|e| format!("secrets-index.json 损坏: {e}"))?;
    Ok(v.get("entries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

/// 写 secrets-index.json + ledger/secrets.jsonl（合并去重，按 ref 排序）。
pub(crate) fn write_secret_index(m: &MigPaths, entries: &[Value]) -> Result<(), String> {
    let mut map: BTreeMap<String, Value> = BTreeMap::new();
    for e in entries {
        if let Some(r) = e.get("ref").and_then(Value::as_str) {
            map.insert(r.to_string(), e.clone());
        }
    }
    let list: Vec<Value> = map.into_values().collect();
    let ok = list.iter().filter(|e| e["status"] == "ok").count();
    let locked = list.iter().filter(|e| e["status"] == "locked").count();
    let index = json!({
        "v": 1,
        "secretPrefix": STAGING_SECRET_PREFIX,
        "entries": list,
        "counts": {"ok": ok, "locked": locked},
    });
    let mut bytes =
        serde_json::to_vec_pretty(&index).map_err(|e| format!("序列化 secrets-index 失败: {e}"))?;
    bytes.push(b'\n');
    util::write_atomic(&m.secrets_index, &bytes)?;
    // ledger/secrets.jsonl：只含 ref/k/src/status（不含任何值或哈希）
    std::fs::create_dir_all(&m.ledger).map_err(|e| format!("建 ledger 目录失败: {e}"))?;
    let mut text = String::new();
    for e in &list {
        let line = json!({
            "ref": e.get("ref").cloned().unwrap_or(Value::Null),
            "k": e.get("k").cloned().unwrap_or(Value::Null),
            "src": e.get("src").cloned().unwrap_or(Value::Null),
            "status": e.get("status").cloned().unwrap_or(Value::Null),
        });
        text.push_str(
            &serde_json::to_string(&line).map_err(|e| format!("序列化 ledger 失败: {e}"))?,
        );
        text.push('\n');
    }
    util::write_atomic(&m.ledger.join("secrets.jsonl"), text.as_bytes())
}

/// `v6_collect_files`：旧根文件清单 + sha256 + 文件库字节拷贝 + adapters 明文 key 入 vault。
///
/// # Errors
/// 遍历/哈希/拷贝/入 vault/写 staging 失败。
pub fn collect(m: &MigPaths) -> Result<Value, String> {
    m.ensure_staging_dirs()?;
    let walk = walk_old_root(&m.old_root)?;
    let mut entries: Vec<Value> = Vec::new();
    let mut counts: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    let mut warnings: Vec<Value> = walk
        .warnings
        .iter()
        .map(|(code, detail)| json!({"code": code, "detail": detail}))
        .collect();
    let mut copied = 0u64;
    let mut skipped_copy = 0u64;
    let mut adapters_redacted = 0u64;
    let mut new_secrets: Vec<Value> = Vec::new();

    for wf in &walk.files {
        let (size, sha) = util::sha256_file(&wf.path)?;
        let entity = wf.entity.name();
        let c = counts.entry(entity.to_string()).or_insert((0, 0));
        c.0 += 1;
        c.1 += size;

        let mut entry = serde_json::Map::new();
        entry.insert("path".to_string(), json!(wf.rel));
        entry.insert("entity".to_string(), json!(entity));
        entry.insert("size".to_string(), json!(size));
        entry.insert("sha256".to_string(), json!(sha));

        if wf.entity.is_copied() {
            let dest = m
                .files_root
                .join(wf.rel.replace('/', std::path::MAIN_SEPARATOR_STR));
            let rewrite = is_rewrite_kind(&wf.rel);
            let needs_copy = if dest.is_file() {
                if rewrite {
                    // 改写型：已存在即保留（可能是 Node 的 avatarPath 投影件）
                    false
                } else {
                    util::sha256_file(&dest).map_or(true, |(_, d)| d != sha)
                }
            } else {
                true
            };
            if needs_copy {
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent)
                        .map_err(|e| format!("建目录失败 {}: {e}", parent.display()))?;
                }
                std::fs::copy(&wf.path, &dest)
                    .map_err(|e| format!("拷贝 {} → {} 失败: {e}", wf.rel, dest.display()))?;
                let (_, dst_sha) = util::sha256_file(&dest)?;
                if dst_sha != sha {
                    return Err(format!("拷贝校验失败（sha256 不一致）: {}", wf.rel));
                }
                copied += 1;
            } else {
                skipped_copy += 1;
            }
            entry.insert("copiedTo".to_string(), json!(format!("files/{}", wf.rel)));
        } else if wf.entity == Entity::Adapters {
            let (rel_copy, secret_entry, warning) = redact_adapter(m, wf)?;
            entry.insert("redactedCopy".to_string(), json!(rel_copy));
            if let Some(se) = secret_entry {
                new_secrets.push(se);
                adapters_redacted += 1;
            }
            if let Some((code, detail)) = warning {
                warnings.push(json!({"code": code, "detail": detail}));
            }
        }
        entries.push(Value::Object(entry));
    }

    // 合并 secrets-index（dump 的 + adapters 的）
    if !new_secrets.is_empty() {
        let mut all = load_secret_entries(m)?;
        all.extend(new_secrets);
        write_secret_index(m, &all)?;
    }

    let dropped = vec![
        json!({"entity": "updates", "reason": "re-downloadable", "count": walk.updates.0, "bytes": walk.updates.1}),
        json!({"entity": "components", "reason": "shared-binaries-not-migrated", "count": walk.components.0, "bytes": walk.components.1}),
        json!({"entity": "legacy-bookkeeping", "reason": "engine-bookkeeping", "count": walk.bookkeeping.len()}),
    ];
    let counts_json: serde_json::Map<String, Value> = counts
        .iter()
        .map(|(k, (f, b))| (k.clone(), json!({"files": f, "bytes": b})))
        .collect();
    let total_files: u64 = counts.values().map(|(f, _)| *f).sum();
    let total_bytes: u64 = counts.values().map(|(_, b)| *b).sum();
    let manifest = json!({
        "v": 1,
        "generatedAt": util::now_iso(),
        "oldRoot": m.old_root.to_string_lossy(),
        "entries": entries,
        "counts": counts_json,
        "totals": {"files": total_files, "bytes": total_bytes},
        "dropped": dropped,
        "warnings": warnings,
        "stats": {"copied": copied, "skippedCopy": skipped_copy, "adaptersRedacted": adapters_redacted},
    });
    let mut bytes =
        serde_json::to_vec_pretty(&manifest).map_err(|e| format!("序列化 manifest 失败: {e}"))?;
    bytes.push(b'\n');
    util::write_atomic(&m.manifest, &bytes)?;

    // 状态推进：init/dumped/collected → collected（有 sled 暂存时）；不回退已转换/完成状态
    let mut state = load_or_create_state(m, PHASE_INIT)?;
    if matches!(
        state.phase.as_str(),
        PHASE_INIT | PHASE_DUMPED | PHASE_COLLECTED
    ) {
        if m.sled_staging.is_dir() {
            state.set_phase(PHASE_COLLECTED);
        }
    } else {
        state.updated_at = util::now_iso();
    }
    if let Some(fp) = super::state::compute_fingerprint(m)? {
        state.input_fingerprint = Some(fp);
    }
    save_state(m, &state)?;

    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrite_kind_matches_only_top_level_character_cards() {
        assert!(is_rewrite_kind("characters/abc.json"));
        assert!(!is_rewrite_kind("characters/avatars/abc.png"));
        assert!(!is_rewrite_kind(
            "characters/avatars/emotions/abc/happy.png"
        ));
        assert!(!is_rewrite_kind("characters/sub/abc.json"));
        assert!(!is_rewrite_kind("presets/p.json"));
    }

    #[test]
    fn dir_classification_and_bookkeeping() {
        assert_eq!(dir_entity("lorebooks"), Entity::Lorebooks);
        assert_eq!(dir_entity("plugin-mode"), Entity::PluginMode);
        assert_eq!(dir_entity("conversations"), Entity::Misc);
        assert_eq!(dir_entity("unknown-dir"), Entity::Misc);
        for n in ["components", "sled_db", "v6", "v6.rolledback-1", "updates"] {
            assert!(dir_excluded(n), "{n}");
        }
        for n in [
            "app_mode.txt",
            "startup.marker",
            "schema_version.txt",
            "migration_pending.txt",
        ] {
            assert!(!dir_excluded(n));
        }
        assert!(is_bookkeeping_root_file("schema_version.txt"));
        assert!(is_bookkeeping_root_file("chat_errors.log"));
        assert!(is_bookkeeping_root_file("migration-snapshot-123"));
        assert!(is_bookkeeping_root_file("my-chat-backup-123"));
        assert!(!is_bookkeeping_root_file("app_mode.txt"));
        assert!(Entity::Characters.is_copied());
        assert!(Entity::Exports.is_copied());
        assert!(!Entity::Knowledge.is_copied());
        assert!(!Entity::Adapters.is_copied());
        assert!(!Entity::Misc.is_copied());
    }
}
