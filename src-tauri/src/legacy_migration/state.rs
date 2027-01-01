//! state — `v6\migration\state.json` 阶段状态机（02 §7.3）与迁移路径表。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::util;
use crate::paths::Paths;

/// 阶段枚举（02 §7.3，frozen）。
pub const PHASE_INIT: &str = "init";
/// 19 树已 dump。
pub const PHASE_DUMPED: &str = "dumped";
/// 文件清单 + localStorage 已收集。
pub const PHASE_COLLECTED: &str = "collected";
/// Node 转换完成。
pub const PHASE_CONVERTED: &str = "converted";
/// 校验通过（中间态）。
pub const PHASE_VERIFIED: &str = "verified";
/// 迁移完成。
pub const PHASE_COMPLETE: &str = "complete";
/// 失败（可续跑 / 回滚）。
pub const PHASE_FAILED: &str = "failed";
/// 已回滚（写在 `v6.rolledback-<ts>/migration/state.json` 里）。
pub const PHASE_ROLLED_BACK: &str = "rolled_back";

/// 全部合法阶段值。
pub const ALL_PHASES: &[&str] = &[
    PHASE_INIT,
    PHASE_DUMPED,
    PHASE_COLLECTED,
    PHASE_CONVERTED,
    PHASE_VERIFIED,
    PHASE_COMPLETE,
    PHASE_FAILED,
    PHASE_ROLLED_BACK,
];

/// `state.json` 形态（camelCase：`runId/startedAt/updatedAt/inputFingerprint/cursor/error`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationState {
    pub v: u32,
    pub run_id: String,
    pub phase: String,
    pub started_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub input_fingerprint: Option<String>,
    #[serde(default)]
    pub cursor: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl MigrationState {
    /// 新状态（`init`）。
    #[must_use]
    pub fn new_now() -> Self {
        let now = util::now_iso();
        Self {
            v: 1,
            run_id: uuid::Uuid::new_v4().to_string(),
            phase: PHASE_INIT.to_string(),
            started_at: now.clone(),
            updated_at: now,
            input_fingerprint: None,
            cursor: BTreeMap::new(),
            error: None,
        }
    }

    /// 设置阶段并刷新 `updatedAt`。
    pub fn set_phase(&mut self, phase: &str) {
        self.phase = phase.to_string();
        self.updated_at = util::now_iso();
    }
}

/// 迁移目录表（由旧根 + `v6` 根派生；测试可注入任意临时根）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigPaths {
    /// 旧根（v0.5.0；只读）。
    pub old_root: PathBuf,
    /// `v6` 根（唯一写入面）。
    pub v6_root: PathBuf,
    /// `v6\migration`。
    pub migration: PathBuf,
    /// `v6\migration\staging`。
    pub staging: PathBuf,
    /// `v6\migration\staging\sled`。
    pub sled_staging: PathBuf,
    /// `v6\migration\staging\adapters`（脱敏副本）。
    pub adapters_staging: PathBuf,
    /// `v6\migration\state.json`。
    pub state: PathBuf,
    /// `v6\migration\staging\inventory.json`。
    pub inventory: PathBuf,
    /// `v6\migration\staging\files-manifest.json`。
    pub manifest: PathBuf,
    /// `v6\migration\staging\localstorage.json`。
    pub localstorage: PathBuf,
    /// `v6\migration\staging\secrets-index.json`。
    pub secrets_index: PathBuf,
    /// `v6\migration\verify-node.json`（Node `--phase verify` 产出）。
    pub verify_node: PathBuf,
    /// `v6\migration\report.json`（Rust 合并产出）。
    pub report: PathBuf,
    /// `v6\migration\progress.json`（Node 写）。
    pub progress: PathBuf,
    /// `v6\migration\ledger`。
    pub ledger: PathBuf,
    /// `v6\secrets\vault.json`。
    pub vault: PathBuf,
    /// `v6\files`。
    pub files_root: PathBuf,
    /// `v6\dsh-home`。
    pub dsh_home: PathBuf,
    /// `v6\logs\kernel.log`。
    pub kernel_log: PathBuf,
    /// `旧根\sled_db`（v0.5.0 sled 库）。
    pub old_sled: PathBuf,
}

impl MigPaths {
    /// 以旧根 + `v6` 根构造。
    #[must_use]
    pub fn from_roots(old_root: &Path, v6_root: &Path) -> Self {
        let migration = v6_root.join("migration");
        let staging = migration.join("staging");
        Self {
            old_root: old_root.to_path_buf(),
            v6_root: v6_root.to_path_buf(),
            migration: migration.clone(),
            staging: staging.clone(),
            sled_staging: staging.join("sled"),
            adapters_staging: staging.join("adapters"),
            state: migration.join("state.json"),
            inventory: staging.join("inventory.json"),
            manifest: staging.join("files-manifest.json"),
            localstorage: staging.join("localstorage.json"),
            secrets_index: staging.join("secrets-index.json"),
            verify_node: migration.join("verify-node.json"),
            report: migration.join("report.json"),
            progress: migration.join("progress.json"),
            ledger: migration.join("ledger"),
            vault: v6_root.join("secrets").join("vault.json"),
            files_root: v6_root.join("files"),
            dsh_home: v6_root.join("dsh-home"),
            kernel_log: v6_root.join("logs").join("kernel.log"),
            old_sled: old_root.join("sled_db"),
        }
    }

    /// 运行期默认路径（`paths::default_paths()`）。
    #[must_use]
    pub fn from_paths(paths: &Paths) -> Self {
        Self::from_roots(&paths.old_root, &paths.v6_root)
    }

    /// 建立迁移暂存目录（`migration/`, `staging/`, `staging/sled/`, `ledger/`）。
    ///
    /// # Errors
    /// 建目录失败。
    pub fn ensure_staging_dirs(&self) -> Result<(), String> {
        for d in [
            &self.migration,
            &self.staging,
            &self.sled_staging,
            &self.ledger,
            &self.adapters_staging,
        ] {
            std::fs::create_dir_all(d).map_err(|e| format!("建目录失败 {}: {e}", d.display()))?;
        }
        Ok(())
    }
}

/// 读 `state.json`（不存在 → `Ok(None)`；损坏 → `Err`）。
///
/// # Errors
/// 读取或解析失败。
pub fn load_state(m: &MigPaths) -> Result<Option<MigrationState>, String> {
    if !m.state.is_file() {
        return Ok(None);
    }
    let raw =
        std::fs::read_to_string(&m.state).map_err(|e| format!("读取 state.json 失败: {e}"))?;
    let state: MigrationState =
        serde_json::from_str(&raw).map_err(|e| format!("state.json 损坏: {e}"))?;
    if state.v != 1 {
        return Err(format!("不支持的 state.json 版本: {}", state.v));
    }
    if !ALL_PHASES.contains(&state.phase.as_str()) {
        return Err(format!("state.json 含未知阶段: {}", state.phase));
    }
    Ok(Some(state))
}

/// 原子写 `state.json`。
///
/// # Errors
/// 序列化或写入失败。
pub fn save_state(m: &MigPaths, state: &MigrationState) -> Result<(), String> {
    let mut bytes =
        serde_json::to_vec_pretty(state).map_err(|e| format!("序列化 state 失败: {e}"))?;
    bytes.push(b'\n');
    util::write_atomic(&m.state, &bytes)
}

/// 读文件（用于 `checkpoint` 等「有则载入、无则新建」的场景）。
pub(crate) fn load_or_create_state(
    m: &MigPaths,
    default_phase: &str,
) -> Result<MigrationState, String> {
    if let Some(s) = load_state(m)? {
        return Ok(s);
    }
    let mut s = MigrationState::new_now();
    s.phase = default_phase.to_string();
    Ok(s)
}

// ── 输入指纹 ─────────────────────────────────────────────────

/// 计算 `inputFingerprint = sha256(旧根清单 + localStorage dump)`（02 §7.3）。
///
/// 输入 = `{sled:{tree:旧库当前键数}, files:[{path,size,sha256}](旧根当前磁盘内容), ls:[{key,sha256(value)}]}`；
/// **每次都从旧根重新读取/哈希**（不是读 staging），所以改了旧根任一文件或 sled 记录都会改变指纹。
/// `files-manifest.json` 不存在（尚未 collect）→ `Ok(None)`。
///
/// # Errors
/// 遍历/哈希旧根失败。
pub fn compute_fingerprint(m: &MigPaths) -> Result<Option<String>, String> {
    if !m.manifest.is_file() {
        return Ok(None);
    }
    // 1) 旧根文件：按当前磁盘内容重新哈希
    let walk = super::files::walk_old_root(&m.old_root)?;
    let mut files: Vec<Value> = Vec::with_capacity(walk.files.len());
    for wf in &walk.files {
        let (size, sha) = util::sha256_file(&wf.path)?;
        files.push(serde_json::json!({"path": wf.rel, "size": size, "sha256": sha}));
    }
    files.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));

    // 2) 旧 sled 库：经只读快照重新计数
    let mut sled_map = serde_json::Map::new();
    if m.old_sled.is_dir() {
        match super::sled_dump::SledSnapshot::open(&m.old_sled) {
            Ok(snapshot) => {
                let db = snapshot.db();
                for name in super::sled_dump::tree_names(db) {
                    let mut n = 0u64;
                    let mut failed = false;
                    if let Ok(tree) = db.open_tree(&name) {
                        for item in &tree {
                            if item.is_err() {
                                failed = true;
                                break;
                            }
                            n += 1;
                        }
                    } else {
                        failed = true;
                    }
                    sled_map.insert(
                        name,
                        if failed {
                            Value::String("unreadable".to_string())
                        } else {
                            Value::from(n)
                        },
                    );
                }
            }
            Err(e) => {
                sled_map.insert("__unopenable__".to_string(), Value::String(e));
            }
        }
    }

    // 3) localStorage 暂存（旧 WebView 数据由前端经 v6_register_ls 交来）
    let mut ls_entries: Vec<Value> = Vec::new();
    if m.localstorage.is_file() {
        let ls: Value = serde_json::from_str(
            &std::fs::read_to_string(&m.localstorage)
                .map_err(|e| format!("读 localstorage 失败: {e}"))?,
        )
        .map_err(|e| format!("localstorage.json 损坏: {e}"))?;
        if let Some(arr) = ls.get("entries").and_then(Value::as_array) {
            let mut rows: Vec<(String, String)> = arr
                .iter()
                .map(|e| {
                    (
                        e.get("key")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                        e.get("value")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                    )
                })
                .collect();
            rows.sort();
            ls_entries = rows
                .into_iter()
                .map(|(k, v)| serde_json::json!({"key": k, "sha256": util::sha256_hex(v.as_bytes())}))
                .collect();
        }
    }

    let canonical = serde_json::json!({
        "sled": Value::Object(sled_map),
        "files": files,
        "ls": ls_entries,
    });
    let bytes = serde_json::to_vec(&canonical).map_err(|e| format!("序列化指纹失败: {e}"))?;
    Ok(Some(util::sha256_hex(&bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_serializes_camel_case_and_roundtrips() {
        let mut s = MigrationState::new_now();
        assert_eq!(s.v, 1);
        assert_eq!(s.phase, "init");
        s.set_phase(PHASE_DUMPED);
        s.input_fingerprint = Some("abc".into());
        let j = serde_json::to_value(&s).unwrap();
        assert_eq!(j["v"], 1);
        assert_eq!(j["runId"], s.run_id);
        assert_eq!(j["phase"], "dumped");
        assert!(j["startedAt"].as_str().unwrap().ends_with('Z'));
        assert!(j["updatedAt"].as_str().unwrap().ends_with('Z'));
        assert_eq!(j["inputFingerprint"], "abc");
        assert_eq!(j["cursor"], serde_json::json!({}));
        assert!(j.get("error").is_none(), "error 为 None 时不序列化");
        s.error = Some("boom".into());
        let j = serde_json::to_value(&s).unwrap();
        assert_eq!(j["error"], "boom");
        let round: MigrationState = serde_json::from_value(j).unwrap();
        assert_eq!(round, s);
    }

    #[test]
    fn mig_paths_follow_v6_layout() {
        let m = MigPaths::from_roots(
            Path::new(r"C:\d\com.my-chat"),
            Path::new(r"C:\d\com.my-chat\v6"),
        );
        assert_eq!(m.migration, Path::new(r"C:\d\com.my-chat\v6\migration"));
        assert_eq!(
            m.sled_staging,
            Path::new(r"C:\d\com.my-chat\v6\migration\staging\sled")
        );
        assert_eq!(
            m.state,
            Path::new(r"C:\d\com.my-chat\v6\migration\state.json")
        );
        assert_eq!(
            m.manifest,
            Path::new(r"C:\d\com.my-chat\v6\migration\staging\files-manifest.json")
        );
        assert_eq!(
            m.localstorage,
            Path::new(r"C:\d\com.my-chat\v6\migration\staging\localstorage.json")
        );
        assert_eq!(
            m.secrets_index,
            Path::new(r"C:\d\com.my-chat\v6\migration\staging\secrets-index.json")
        );
        assert_eq!(
            m.verify_node,
            Path::new(r"C:\d\com.my-chat\v6\migration\verify-node.json")
        );
        assert_eq!(
            m.report,
            Path::new(r"C:\d\com.my-chat\v6\migration\report.json")
        );
        assert_eq!(
            m.vault,
            Path::new(r"C:\d\com.my-chat\v6\secrets\vault.json")
        );
        assert_eq!(m.files_root, Path::new(r"C:\d\com.my-chat\v6\files"));
        assert_eq!(m.dsh_home, Path::new(r"C:\d\com.my-chat\v6\dsh-home"));
        assert_eq!(m.old_sled, Path::new(r"C:\d\com.my-chat\sled_db"));
        // 与 Paths 保持一致
        let p = Paths::new(PathBuf::from(r"C:\d\com.my-chat"));
        assert_eq!(MigPaths::from_paths(&p), m);
    }

    #[test]
    fn load_save_state_roundtrip_and_rejects_corrupt() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-state-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let m = MigPaths::from_roots(&base.join("old"), &base.join("old").join("v6"));
        assert_eq!(load_state(&m).unwrap(), None);
        m.ensure_staging_dirs().unwrap();
        let mut s = MigrationState::new_now();
        s.set_phase(PHASE_COLLECTED);
        save_state(&m, &s).unwrap();
        assert_eq!(load_state(&m).unwrap(), Some(s.clone()));
        // 损坏
        std::fs::write(&m.state, "{oops").unwrap();
        assert!(load_state(&m).is_err());
        // 未知阶段
        std::fs::write(
            &m.state,
            r#"{"v":1,"runId":"r","phase":"weird","startedAt":"a","updatedAt":"b"}"#,
        )
        .unwrap();
        assert!(load_state(&m).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}
