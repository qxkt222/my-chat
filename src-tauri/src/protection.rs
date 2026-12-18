// src-tauri/src/protection.rs — 双模式 + 保护程序 + 插件改动暂存/快照/回滚
//
// 契约：docs/mode-protection-baseline-reports-contract.md §1.2 / §2 / §3.1。
// 本模块只依赖 std::fs + serde_json + sha2/hex：启动校验在 `db::init_db()`
// 之前执行，绝不能触碰 `db::db()` / sled。
//
// 所有业务逻辑拆成接收注入根（app_data / app_root）的纯函数 `*_at`，
// 单元测试用临时目录调用它们；顶层函数/命令只负责取真实目录并记日志。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use crate::guard::{
    app_data_dir, lexical_normalize, resolve_via_existing_ancestor, strip_verbatim,
};

// ── 常量 ──────────────────────────────────────────────────

pub(crate) const MODE_NORMAL: &str = "normal";
pub(crate) const MODE_PLUGIN: &str = "plugin";

/// 受保护文件固定清单（相对 `app_root`）。
pub(crate) const PROTECTED_FILES: [&str; 2] =
    ["src-tauri/src/guard.rs", "src-tauri/src/protection.rs"];

/// `status.json` 不存在时的默认状态（契约 §2.5）。
pub(crate) const DEFAULT_STATUS_JSON: &str =
    r#"{"checked_at":0,"ok":true,"readonly":false,"violations":[]}"#;

const ERR_READONLY_WRITE: &str = "保护程序：当前处于只读保护状态，拒绝写入";
const ERR_READONLY_MODE: &str = "保护程序：只读保护状态，请先修复受保护文件";

// ── 数据结构 ──────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Violation {
    pub path: String,
    pub reason: String,
    pub expected: String,
    pub actual: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct ProtectionStatus {
    pub checked_at: u64,
    pub ok: bool,
    pub readonly: bool,
    pub violations: Vec<Violation>,
}

impl ProtectionStatus {
    fn default_ok() -> Self {
        Self {
            checked_at: 0,
            ok: true,
            readonly: false,
            violations: Vec::new(),
        }
    }

    /// `status.json` 损坏/解析失败时的 fail-closed 状态（契约 §2.4）：按只读保护态处理。
    fn corrupt() -> Self {
        Self {
            checked_at: 0,
            ok: false,
            readonly: true,
            violations: vec![Violation {
                path: "protection/status.json".to_string(),
                reason: "status_corrupt".to_string(),
                expected: String::new(),
                actual: String::new(),
            }],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ManifestFile {
    path: String,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Manifest {
    version: u32,
    algorithm: String,
    files: Vec<ManifestFile>,
}

/// 改动记录（插件模式暂存/已接受/直写/回滚共用）。
///
/// 序列化顺序即契约字段顺序；`action` / `accepted_at` / `rolled_back_at`
/// 为 None 时不输出，pending JSON 恰好是 `{id,time,path,old_exists,old_content,new_content}`。
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub(crate) struct ChangeRecord {
    pub id: String,
    pub time: u64,
    pub path: String,
    pub old_exists: bool,
    pub old_content: Option<String>,
    pub new_content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accepted_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rolled_back_at: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WritableRegion {
    Plugins,
    AppSrc,
}

/// `change_id` 单调序号状态（同毫秒递增）。
#[derive(Debug, Default)]
pub(crate) struct ChangeSeq {
    last_ms: u64,
    seq: u32,
}

// ── 路径工具 ──────────────────────────────────────────────

fn app_mode_path_at(app_data: &Path) -> PathBuf {
    app_data.join("app_mode.txt")
}

fn protection_dir(app_data: &Path) -> PathBuf {
    app_data.join("protection")
}

fn manifest_path(app_data: &Path) -> PathBuf {
    protection_dir(app_data).join("protected.json")
}

fn status_path(app_data: &Path) -> PathBuf {
    protection_dir(app_data).join("status.json")
}

fn plugin_mode_dir(app_data: &Path) -> PathBuf {
    app_data.join("plugin-mode")
}

fn pending_dir(app_data: &Path) -> PathBuf {
    plugin_mode_dir(app_data).join("pending")
}

fn changes_dir(app_data: &Path) -> PathBuf {
    plugin_mode_dir(app_data).join("changes")
}

fn snapshots_dir(app_data: &Path) -> PathBuf {
    plugin_mode_dir(app_data).join("snapshots")
}

/// canonicalize 成功则返出去掉 verbatim 前缀的真实路径。
fn canonical_existing(p: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(p).ok().map(|c| strip_verbatim(&c))
}

/// 目标相对 root 的分量（统一小写，避免 Windows 大小写不敏感绕过）。
/// 不在 root 下返回 None。
fn rel_components_lower(target: &Path, root: &Path) -> Option<Vec<String>> {
    let rel = target.strip_prefix(root).ok()?;
    let mut out = Vec::new();
    for comp in rel.components() {
        match comp {
            std::path::Component::Normal(s) => out.push(s.to_string_lossy().to_lowercase()),
            _ => return None,
        }
    }
    Some(out)
}

fn starts_with_segment(rel: &[String], name: &str) -> bool {
    rel.first().is_some_and(|s| s == name)
}

/// 从 exe 路径向上找含 `src-tauri/Cargo.toml` 的目录（开发形态）。
pub(crate) fn detect_app_root(exe: &Path) -> Option<PathBuf> {
    let mut cur = exe.parent()?;
    loop {
        if cur.join("src-tauri").join("Cargo.toml").is_file() {
            return Some(cur.to_path_buf());
        }
        cur = cur.parent()?;
    }
}

/// 当前进程的 `app_root`；已安装形态（找不到）返回 `None`。
pub(crate) fn app_root() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| detect_app_root(&exe))
}

fn epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// 统一把 `保护程序：` 错误写进 `chat_errors.log`，再原样返回。
fn logged<T>(r: Result<T, String>) -> Result<T, String> {
    if let Err(e) = &r {
        crate::commands::chat::log_chat_error(e);
    }
    r
}

// ── 模式读写 ──────────────────────────────────────────────

fn normalize_mode(raw: &str) -> &'static str {
    if raw.trim() == MODE_PLUGIN {
        MODE_PLUGIN
    } else {
        MODE_NORMAL
    }
}

pub(crate) fn read_app_mode_at(app_data: &Path) -> &'static str {
    std::fs::read_to_string(app_mode_path_at(app_data)).map_or(MODE_NORMAL, |s| normalize_mode(&s))
}

pub(crate) fn set_app_mode_at(app_data: &Path, mode: &str) -> Result<(), String> {
    let m = mode.trim();
    if m != MODE_NORMAL && m != MODE_PLUGIN {
        return Err(format!("保护程序：非法模式值: {mode}"));
    }
    if m == MODE_PLUGIN && read_status_parsed_at(app_data).readonly {
        return Err(ERR_READONLY_MODE.to_string());
    }
    std::fs::create_dir_all(app_data)
        .map_err(|e| format!("保护程序：创建应用数据目录失败: {e}"))?;
    std::fs::write(app_mode_path_at(app_data), m)
        .map_err(|e| format!("保护程序：写入模式文件失败: {e}"))
}

// ── 保护状态读取 ──────────────────────────────────────────

const ERR_STATUS_CORRUPT: &str = "保护程序：status.json 损坏或无法解析，按只读保护状态处理";

enum StatusRead {
    /// 文件不存在 → 默认 ok 状态。
    Missing,
    Ok(ProtectionStatus),
    /// 文件存在但不可读 / 不是合法 `ProtectionStatus` JSON → fail-closed。
    Corrupt,
}

fn read_status_file_at(app_data: &Path) -> StatusRead {
    let p = status_path(app_data);
    match std::fs::read_to_string(&p) {
        Ok(s) => match serde_json::from_str::<ProtectionStatus>(&s) {
            Ok(st) => StatusRead::Ok(st),
            Err(_) => StatusRead::Corrupt,
        },
        Err(_) => {
            if p.exists() {
                StatusRead::Corrupt
            } else {
                StatusRead::Missing
            }
        }
    }
}

/// `status.json` 原文；不存在返回默认 JSON；损坏/解析失败返回 fail-closed JSON 并记日志。
pub(crate) fn read_status_raw_at(app_data: &Path) -> String {
    match read_status_file_at(app_data) {
        StatusRead::Ok(st) => {
            // 原文可解析：原样返回（保留磁盘上的字段顺序/空白）。
            std::fs::read_to_string(status_path(app_data))
                .unwrap_or_else(|_| serde_json::to_string(&st).unwrap_or_default())
        }
        StatusRead::Missing => DEFAULT_STATUS_JSON.to_string(),
        StatusRead::Corrupt => {
            crate::commands::chat::log_chat_error(ERR_STATUS_CORRUPT);
            serde_json::to_string(&ProtectionStatus::corrupt())
                .unwrap_or_else(|_| DEFAULT_STATUS_JSON.to_string())
        }
    }
}

/// 解析 `status.json`；缺失按默认（ok=true, readonly=false）；
/// 存在但损坏/解析失败 → fail-closed（`readonly=true, ok=false`）并 `log_chat_error`。
pub(crate) fn read_status_parsed_at(app_data: &Path) -> ProtectionStatus {
    match read_status_file_at(app_data) {
        StatusRead::Ok(st) => st,
        StatusRead::Missing => ProtectionStatus::default_ok(),
        StatusRead::Corrupt => {
            crate::commands::chat::log_chat_error(ERR_STATUS_CORRUPT);
            ProtectionStatus::corrupt()
        }
    }
}

// ── SHA-256 ───────────────────────────────────────────────

/// SHA-256 → hex 小写。
pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    hex::encode(digest)
}

fn sha256_file_hex(path: &Path) -> std::io::Result<String> {
    let bytes = std::fs::read(path)?;
    Ok(sha256_hex(&bytes))
}

// ── 启动哈希校验 ──────────────────────────────────────────

fn manifest_invalid_violation(path: &str, expected: &str, actual: &str) -> Violation {
    Violation {
        path: path.to_string(),
        reason: "manifest_invalid".to_string(),
        expected: expected.to_string(),
        actual: actual.to_string(),
    }
}

/// manifest 结构校验（契约 §2.3 修订）：算法必须 `sha256`，`files` 集合必须
/// **恰好**覆盖 `PROTECTED_FILES` 两项（少条目/多未知条目/重复条目均违规）。
/// 返回 true 表示结构可信、可继续逐项比对哈希。
fn validate_manifest_structure(m: &Manifest, violations: &mut Vec<Violation>) -> bool {
    let mut ok = true;
    if m.algorithm != "sha256" {
        violations.push(manifest_invalid_violation(
            "protection/protected.json",
            "sha256",
            &m.algorithm,
        ));
        ok = false;
    }
    let mut seen: Vec<&str> = Vec::new();
    let mut reported_shape = false;
    for entry in &m.files {
        if !PROTECTED_FILES.contains(&entry.path.as_str()) {
            ok = false;
            if !reported_shape {
                reported_shape = true;
                violations.push(manifest_invalid_violation(
                    "protection/protected.json",
                    "fixed protected file list",
                    &entry.path,
                ));
            }
        } else if seen.contains(&entry.path.as_str()) {
            ok = false;
            if !reported_shape {
                reported_shape = true;
                violations.push(manifest_invalid_violation(
                    &entry.path,
                    "unique protected file entry",
                    &entry.path,
                ));
            }
        } else {
            seen.push(entry.path.as_str());
        }
    }
    for rel in PROTECTED_FILES {
        if !seen.contains(&rel) {
            ok = false;
            violations.push(manifest_invalid_violation(rel, rel, ""));
        }
    }
    ok
}

/// 启动校验纯函数：seed manifest（已存在不覆盖）、逐项比对、写 `status.json`。
///
/// seed 时任一受保护文件缺失 → 不写 manifest（不毒化清单），记 missing 违规 +
/// 只读；下次启动若文件齐全可自愈重试 seed（契约 §2.3）。
pub(crate) fn startup_check_at(
    app_data: &Path,
    app_root: Option<&Path>,
    now_ms: u64,
) -> ProtectionStatus {
    let pdir = protection_dir(app_data);
    let _ = std::fs::create_dir_all(&pdir);
    let manifest_p = manifest_path(app_data);
    let mut violations: Vec<Violation> = Vec::new();

    if let Some(root) = app_root {
        let manifest = if manifest_p.is_file() {
            let parsed = std::fs::read_to_string(&manifest_p)
                .ok()
                .and_then(|s| serde_json::from_str::<Manifest>(&s).ok());
            if let Some(m) = parsed {
                Some(m)
            } else {
                violations.push(manifest_invalid_violation(
                    "protection/protected.json",
                    "",
                    "unparseable",
                ));
                None
            }
        } else {
            // seed：只写一次，不改源文件只读属性；缺文件时不写（避免写入空 hash 毒化清单）。
            let mut files = Vec::with_capacity(PROTECTED_FILES.len());
            let mut any_missing = false;
            for rel in PROTECTED_FILES {
                if let Ok(hash) = sha256_file_hex(&root.join(rel)) {
                    files.push(ManifestFile {
                        path: rel.to_string(),
                        sha256: hash,
                    });
                } else {
                    any_missing = true;
                    violations.push(Violation {
                        path: rel.to_string(),
                        reason: "missing".to_string(),
                        expected: String::new(),
                        actual: String::new(),
                    });
                }
            }
            if any_missing {
                None
            } else {
                let m = Manifest {
                    version: 1,
                    algorithm: "sha256".to_string(),
                    files,
                };
                if let Ok(s) = serde_json::to_string_pretty(&m) {
                    let _ = std::fs::write(&manifest_p, s);
                }
                Some(m)
            }
        };

        if let Some(m) = &manifest {
            if validate_manifest_structure(m, &mut violations) {
                for entry in &m.files {
                    match sha256_file_hex(&root.join(&entry.path)) {
                        Ok(actual) => {
                            if actual != entry.sha256 {
                                violations.push(Violation {
                                    path: entry.path.clone(),
                                    reason: "modified".to_string(),
                                    expected: entry.sha256.clone(),
                                    actual,
                                });
                            }
                        }
                        Err(_) => violations.push(Violation {
                            path: entry.path.clone(),
                            reason: "missing".to_string(),
                            expected: entry.sha256.clone(),
                            actual: String::new(),
                        }),
                    }
                }
            }
        }
    }

    let ok = violations.is_empty();
    let status = ProtectionStatus {
        checked_at: now_ms,
        ok,
        readonly: !ok,
        violations,
    };
    if let Ok(s) = serde_json::to_string_pretty(&status) {
        let _ = std::fs::write(status_path(app_data), s);
    }
    status
}

/// 启动校验入口：真实目录 + 日志（`[protection] startup check ok|violation ...`）。
pub(crate) fn startup_check() -> ProtectionStatus {
    let app_data = app_data_dir();
    let app_root = app_root();
    let status = startup_check_at(&app_data, app_root.as_deref(), epoch_ms());
    if status.ok {
        crate::commands::chat::log_chat_error("[protection] startup check ok");
    } else {
        let detail = status
            .violations
            .iter()
            .map(|v| format!("{} ({})", v.path, v.reason))
            .collect::<Vec<_>>()
            .join(", ");
        crate::commands::chat::log_chat_error(&format!("[protection] startup violation {detail}"));
    }
    status
}

// ── 写白名单（§2.2）──────────────────────────────────────

fn resolve_target_path(raw: &str) -> Result<PathBuf, String> {
    let norm = lexical_normalize(Path::new(raw));
    resolve_via_existing_ancestor(&norm)
        .ok_or_else(|| format!("保护程序：无法解析路径: {}", norm.display()))
}

/// 受保护根目录判定（契约 §2.2 规则 0）：`<app_data>`、`<app_data>/plugins`、
/// `<app_root>`、`<app_root>/src` 自身都不得作为写/删目标。
pub(crate) fn is_protected_root_at(
    app_data: &Path,
    app_root: Option<&Path>,
    target: &Path,
) -> bool {
    let Ok(resolved) = resolve_target_path(&target.to_string_lossy()) else {
        return false;
    };
    if let Some(data_root) = canonical_existing(app_data) {
        if let Some(rel) = rel_components_lower(&resolved, &data_root) {
            if rel.is_empty() || (rel.len() == 1 && starts_with_segment(&rel, "plugins")) {
                return true;
            }
        }
    }
    if let Some(root) = app_root.and_then(canonical_existing) {
        if let Some(rel) = rel_components_lower(&resolved, &root) {
            if rel.is_empty() || (rel.len() == 1 && starts_with_segment(&rel, "src")) {
                return true;
            }
        }
    }
    false
}

/// 受保护根目录判定入口（真实目录）。
pub(crate) fn is_protected_root(target: &Path) -> bool {
    let app_data = app_data_dir();
    let app_root = app_root();
    is_protected_root_at(&app_data, app_root.as_deref(), target)
}

/// 规则 2（修订）：任何模式下经 IPC 写命令一律拒写的受保护路径。
fn is_protected_ipc_path(rel: &[String]) -> bool {
    starts_with_segment(rel, "protection")
        || starts_with_segment(rel, "plugin-mode")
        || rel.first().is_some_and(|s| s == "app_mode.txt")
}

/// 写白名单核心：`raw` → 规范化 + 祖先 canonicalize → 按契约规则放行/拒绝。
pub(crate) fn authorize_write_at(
    app_data: &Path,
    app_root: Option<&Path>,
    raw: &str,
) -> Result<PathBuf, String> {
    let resolved = resolve_target_path(raw)?;
    let readonly = read_status_parsed_at(app_data).readonly;
    let mode = read_app_mode_at(app_data);

    if let Some(data_root) = canonical_existing(app_data) {
        if let Some(rel) = rel_components_lower(&resolved, &data_root) {
            // 规则 0：`<app_data>` 根自身、`<app_data>/plugins` 根目录拒写/删。
            if rel.is_empty() {
                return Err(format!(
                    "保护程序：拒绝写入应用数据根目录: {}",
                    resolved.display()
                ));
            }
            if rel.len() == 1 && starts_with_segment(&rel, "plugins") {
                return Err(format!(
                    "保护程序：拒绝写入插件根目录: {}",
                    resolved.display()
                ));
            }
            // 规则 1：只读保护态仅允许 <app_data>/reports/**。
            if readonly {
                if starts_with_segment(&rel, "reports") {
                    return Ok(resolved);
                }
                return Err(format!("{ERR_READONLY_WRITE}: {}", resolved.display()));
            }
            // 规则 2：任何模式下 protection/**、app_mode.txt、plugin-mode/** 拒写
            //（app_mode.txt 只经 set_app_mode 改；plugin-mode/** 只经 §3 受控命令管理）。
            if is_protected_ipc_path(&rel) {
                return Err(format!(
                    "保护程序：受保护路径拒绝写入: {}",
                    resolved.display()
                ));
            }
            // 规则 3/4：normal 拒 plugins/**；plugin 允许（根目录已在规则 0 拒）。
            if starts_with_segment(&rel, "plugins") && mode != MODE_PLUGIN {
                return Err(format!(
                    "保护程序：正常模式下拒绝写入插件目录: {}",
                    resolved.display()
                ));
            }
            return Ok(resolved);
        }
    }

    if let Some(root) = app_root.and_then(canonical_existing) {
        if let Some(rel) = rel_components_lower(&resolved, &root) {
            // 规则 0：`<app_root>` 根自身、`<app_root>/src` 根目录拒写/删。
            if rel.is_empty() {
                return Err(format!(
                    "保护程序：拒绝写入应用根目录: {}",
                    resolved.display()
                ));
            }
            if rel.len() == 1 && starts_with_segment(&rel, "src") {
                return Err(format!(
                    "保护程序：拒绝写入应用源码根目录: {}",
                    resolved.display()
                ));
            }
            if readonly {
                return Err(format!("{ERR_READONLY_WRITE}: {}", resolved.display()));
            }
            // src-tauri 核心与保护模块始终拒写。
            if starts_with_segment(&rel, "src-tauri") {
                return Err(format!(
                    "保护程序：拒绝写入应用核心与保护程序目录: {}",
                    resolved.display()
                ));
            }
            if starts_with_segment(&rel, "src") {
                if mode == MODE_PLUGIN {
                    return Ok(resolved);
                }
                return Err(format!(
                    "保护程序：正常模式下拒绝修改应用源码: {}",
                    resolved.display()
                ));
            }
            return Err(format!(
                "保护程序：拒绝写入应用目录: {}",
                resolved.display()
            ));
        }
    }

    Err(format!(
        "保护程序：拒绝写入路径（不在允许范围内）: {}",
        resolved.display()
    ))
}

/// 写白名单入口（真实目录 + 日志）。
pub(crate) fn authorize_write(raw: &str) -> Result<PathBuf, String> {
    let app_data = app_data_dir();
    let app_root = app_root();
    let reduced = authorize_write_at(&app_data, app_root.as_deref(), raw);
    if let Err(e) = &reduced {
        crate::commands::chat::log_chat_error(e);
    }
    reduced
}

/// 写后复核纯函数：`app_data` 内沿用 `guard::verify_write_inside_app_dir`；
/// `<app_root>/src/**` 同样 canonicalize 复核；其余越界删除。
pub(crate) fn verify_write_after_at(
    app_data: &Path,
    app_root: Option<&Path>,
    p: &Path,
) -> Result<(), String> {
    let actual = std::fs::canonicalize(p)
        .map(|a| strip_verbatim(&a))
        .map_err(|e| format!("保护程序：写入后复核失败: {e}"))?;
    if let Some(data_root) = canonical_existing(app_data) {
        if actual.starts_with(&data_root) {
            return crate::guard::verify_write_inside_app_dir(p);
        }
    }
    if let Some(root) = app_root.and_then(canonical_existing) {
        if let Some(rel) = rel_components_lower(&actual, &root) {
            if starts_with_segment(&rel, "src") {
                return Ok(());
            }
        }
    }
    if actual.is_dir() {
        let _ = std::fs::remove_dir_all(&actual);
    } else {
        let _ = std::fs::remove_file(&actual);
    }
    let _ = std::fs::remove_file(p);
    Err(format!("保护程序：写入目标越界，已删除: {}", p.display()))
}

/// 写后复核入口（真实目录；`保护程序：` 错误额外记日志）。
pub(crate) fn verify_write_after(p: &Path) -> Result<(), String> {
    let app_data = app_data_dir();
    let app_root = app_root();
    let r = verify_write_after_at(&app_data, app_root.as_deref(), p);
    if let Err(e) = &r {
        if e.starts_with("保护程序：") {
            crate::commands::chat::log_chat_error(e);
        }
    }
    r
}

// ── 插件改动：快照 / 记录 / 恢复 ─────────────────────────

/// 可写区判定：仅 `<app_data>/plugins/**` 或 `<app_root>/src/**`。
pub(crate) fn classify_writable_target(
    app_data: &Path,
    app_root: Option<&Path>,
    raw: &str,
) -> Result<(PathBuf, WritableRegion), String> {
    let norm = lexical_normalize(Path::new(raw));
    let resolved = resolve_via_existing_ancestor(&norm)
        .ok_or_else(|| format!("保护程序：无法解析路径: {}", norm.display()))?;

    if let Some(data_root) = canonical_existing(app_data) {
        if let Some(rel) = rel_components_lower(&resolved, &data_root) {
            if starts_with_segment(&rel, "plugins") && rel.len() >= 2 {
                return Ok((resolved, WritableRegion::Plugins));
            }
            if starts_with_segment(&rel, "protection") {
                return Err(format!(
                    "保护程序：受保护目录拒绝写入: {}",
                    resolved.display()
                ));
            }
            return Err(format!(
                "保护程序：路径不在插件/源码可写区内: {}",
                resolved.display()
            ));
        }
    }
    if let Some(root) = app_root.and_then(canonical_existing) {
        if let Some(rel) = rel_components_lower(&resolved, &root) {
            if starts_with_segment(&rel, "src-tauri") {
                return Err(format!(
                    "保护程序：拒绝写入应用核心与保护程序目录: {}",
                    resolved.display()
                ));
            }
            if starts_with_segment(&rel, "src") && rel.len() >= 2 {
                return Ok((resolved, WritableRegion::AppSrc));
            }
            return Err(format!(
                "保护程序：路径不在插件/源码可写区内: {}",
                resolved.display()
            ));
        }
    }
    Err(format!(
        "保护程序：路径不在插件/源码可写区内: {}",
        resolved.display()
    ))
}

/// 改动 ID：`<epoch_ms>-<3位序号>`，同毫秒递增、跨毫秒单调。
pub(crate) fn next_change_id_with(state: &mut ChangeSeq, now_ms: u64) -> String {
    let ms = now_ms.max(state.last_ms);
    if ms == state.last_ms {
        state.seq = state.seq.saturating_add(1);
    } else {
        state.last_ms = ms;
        state.seq = 1;
    }
    format!("{ms}-{:03}", state.seq)
}

static CHANGE_SEQ: OnceLock<Mutex<ChangeSeq>> = OnceLock::new();

fn next_change_id(now_ms: u64) -> String {
    let lock = CHANGE_SEQ.get_or_init(|| Mutex::new(ChangeSeq::default()));
    let mut state = lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    next_change_id_with(&mut state, now_ms)
}

/// 改动 ID 只允许 `<数字>-<数字>`，防 `../` 越出记录目录。
fn validate_id(id: &str) -> Result<(), String> {
    let mut parts = id.split('-');
    let a = parts.next().unwrap_or_default();
    let b = parts.next().unwrap_or_default();
    let ok = parts.next().is_none()
        && !a.is_empty()
        && !b.is_empty()
        && a.bytes().all(|c| c.is_ascii_digit())
        && b.bytes().all(|c| c.is_ascii_digit());
    if ok {
        Ok(())
    } else {
        Err(format!("保护程序：非法改动 ID: {id}"))
    }
}

fn copy_tree(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&from, &to)?;
        } else {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

fn remove_target(target: &Path) -> Result<(), String> {
    let Ok(meta) = std::fs::symlink_metadata(target) else {
        return Ok(());
    };
    if meta.is_dir() {
        std::fs::remove_dir_all(target).map_err(|e| format!("保护程序：删除目标目录失败: {e}"))
    } else {
        std::fs::remove_file(target).map_err(|e| format!("保护程序：删除目标文件失败: {e}"))
    }
}

/// 把 target 当前状态（文件或目录）存入 `snap_content`；不存在返回 `Ok(false)`。
fn snapshot_current_state(target: &Path, snap_content: &Path) -> Result<bool, String> {
    if !target.exists() {
        return Ok(false);
    }
    if target.is_dir() {
        copy_tree(target, snap_content).map_err(|e| format!("保护程序：保存目录快照失败: {e}"))?;
        return Ok(true);
    }
    if let Some(parent) = snap_content.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("保护程序：创建快照目录失败: {e}"))?;
    }
    std::fs::copy(target, snap_content).map_err(|e| format!("保护程序：保存文件快照失败: {e}"))?;
    Ok(true)
}

/// 用 `snap_content` 覆盖恢复 target（先删当前目标，再复制回）。
fn restore_snapshot_to(target: &Path, snap_content: &Path) -> Result<(), String> {
    remove_target(target)?;
    if !snap_content.exists() {
        return Err(format!(
            "保护程序：快照内容缺失: {}",
            snap_content.display()
        ));
    }
    if snap_content.is_dir() {
        copy_tree(snap_content, target).map_err(|e| format!("保护程序：恢复快照目录失败: {e}"))
    } else {
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("保护程序：创建目标目录失败: {e}"))?;
        }
        std::fs::copy(snap_content, target)
            .map_err(|e| format!("保护程序：恢复快照文件失败: {e}"))?;
        Ok(())
    }
}

fn write_change_record(dir: &Path, id: &str, rec: &ChangeRecord) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("保护程序：创建改动记录目录失败: {e}"))?;
    let json =
        serde_json::to_string(rec).map_err(|e| format!("保护程序：序列化改动记录失败: {e}"))?;
    std::fs::write(dir.join(format!("{id}.json")), json)
        .map_err(|e| format!("保护程序：写入改动记录失败: {e}"))
}

/// 目标是否位于 plugin 模式可写区（含 `plugins` / `src` 根自身，用于 fail-closed）。
fn in_plugin_writable_region(app_data: &Path, app_root: Option<&Path>, target: &Path) -> bool {
    let Ok(resolved) = resolve_target_path(&target.to_string_lossy()) else {
        return false;
    };
    if let Some(data_root) = canonical_existing(app_data) {
        if let Some(rel) = rel_components_lower(&resolved, &data_root) {
            if starts_with_segment(&rel, "plugins") {
                return true;
            }
        }
    }
    if let Some(root) = app_root.and_then(canonical_existing) {
        if let Some(rel) = rel_components_lower(&resolved, &root) {
            if starts_with_segment(&rel, "src") {
                return true;
            }
        }
    }
    false
}

fn auto_snapshot_at(
    app_data: &Path,
    app_root: Option<&Path>,
    target: &Path,
    now_ms: u64,
    require_existing: bool,
) -> Result<Option<String>, String> {
    if read_app_mode_at(app_data) != MODE_PLUGIN {
        return Ok(None);
    }
    let target_str = target.to_string_lossy();
    let (resolved, _region) = match classify_writable_target(app_data, app_root, &target_str) {
        Ok(v) => v,
        Err(e) => {
            // fail-closed（契约 §3.1 修订）：目标位于 plugins/** 或 app_root/src/**
            // （含根自身）但 classify 失败 → 返回 Err 阻断写入/删除，绝不跳过快照；
            // 只有明确不在可写区才 Ok(None)。
            if in_plugin_writable_region(app_data, app_root, target) {
                return Err(e);
            }
            return Ok(None);
        }
    };
    if require_existing && !resolved.exists() {
        // 删除不存在的目标：不写无意义记录。
        return Ok(None);
    }
    let id = next_change_id(now_ms);
    let snap_content = snapshots_dir(app_data).join(&id).join("content");
    let old_exists = snapshot_current_state(&resolved, &snap_content)?;
    let record = ChangeRecord {
        id: id.clone(),
        time: now_ms,
        path: resolved.to_string_lossy().into_owned(),
        old_exists,
        old_content: None,
        new_content: None,
        action: Some("direct".to_string()),
        accepted_at: None,
        rolled_back_at: None,
    };
    write_change_record(&changes_dir(app_data), &id, &record)?;
    Ok(Some(id))
}

/// 直写路径自动快照（§3.1）：仅 plugin 模式且目标命中可写区时生效。
/// 返回 `Ok(None)` 表示无需快照（normal 模式 / 非可写区）。
pub(crate) fn auto_snapshot_direct_at(
    app_data: &Path,
    app_root: Option<&Path>,
    target: &Path,
    now_ms: u64,
) -> Result<Option<String>, String> {
    auto_snapshot_at(app_data, app_root, target, now_ms, false)
}

/// 删除路径自动快照：目标不存在时不生成记录（删不存在目标无意义）。
pub(crate) fn auto_snapshot_delete_at(
    app_data: &Path,
    app_root: Option<&Path>,
    target: &Path,
    now_ms: u64,
) -> Result<Option<String>, String> {
    auto_snapshot_at(app_data, app_root, target, now_ms, true)
}

/// 直写自动快照入口（真实目录 + 日志）。
pub(crate) fn auto_snapshot_direct(p: &Path) -> Result<(), String> {
    let app_data = app_data_dir();
    let app_root = app_root();
    let r = auto_snapshot_direct_at(&app_data, app_root.as_deref(), p, epoch_ms()).map(|_| ());
    logged(r)
}

/// 删除自动快照入口（真实目录 + 日志）。
pub(crate) fn auto_snapshot_delete(p: &Path) -> Result<(), String> {
    let app_data = app_data_dir();
    let app_root = app_root();
    let r = auto_snapshot_delete_at(&app_data, app_root.as_deref(), p, epoch_ms()).map(|_| ());
    logged(r)
}

// ── 插件改动暂存 / 接受 / 拒绝 / 列表 / 回滚（§3.1）────

/// 暂存一次写入：生成 pending 记录 + 原文件快照，返回 pending JSON 字符串。
pub(crate) fn stage_write_at(
    app_data: &Path,
    app_root: Option<&Path>,
    raw_path: &str,
    content: &str,
    now_ms: u64,
) -> Result<String, String> {
    if read_app_mode_at(app_data) != MODE_PLUGIN {
        return Err("保护程序：仅插件模式允许暂存改动".to_string());
    }
    if read_status_parsed_at(app_data).readonly {
        return Err(ERR_READONLY_MODE.to_string());
    }
    let (resolved, _region) = classify_writable_target(app_data, app_root, raw_path)?;
    if resolved.is_dir() {
        return Err(format!("保护程序：目标路径是目录: {}", resolved.display()));
    }
    if resolved.exists() && !resolved.is_file() {
        return Err(format!(
            "保护程序：目标路径不是普通文件: {}",
            resolved.display()
        ));
    }
    let id = next_change_id(now_ms);
    let snap_content = snapshots_dir(app_data).join(&id).join("content");
    let old_exists = if resolved.is_file() {
        if let Some(parent) = snap_content.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("保护程序：创建快照目录失败: {e}"))?;
        }
        std::fs::copy(&resolved, &snap_content)
            .map_err(|e| format!("保护程序：保存文件快照失败: {e}"))?;
        true
    } else {
        false
    };
    let old_content = if old_exists {
        std::fs::read_to_string(&resolved).ok()
    } else {
        None
    };
    let record = ChangeRecord {
        id: id.clone(),
        time: now_ms,
        path: resolved.to_string_lossy().into_owned(),
        old_exists,
        old_content,
        new_content: Some(content.to_string()),
        action: None,
        accepted_at: None,
        rolled_back_at: None,
    };
    write_change_record(&pending_dir(app_data), &id, &record)?;
    serde_json::to_string(&record).map_err(|e| format!("保护程序：序列化改动记录失败: {e}"))
}

/// 接受暂存改动：写目标文件、pending → changes（加 `accepted_at`）、返回目标路径。
pub(crate) fn accept_change_at(
    app_data: &Path,
    app_root: Option<&Path>,
    id: &str,
    now_ms: u64,
) -> Result<String, String> {
    validate_id(id)?;
    if read_status_parsed_at(app_data).readonly {
        return Err(ERR_READONLY_MODE.to_string());
    }
    let pending_file = pending_dir(app_data).join(format!("{id}.json"));
    let text = std::fs::read_to_string(&pending_file)
        .map_err(|e| format!("保护程序：待接受改动不存在或不可读: {e}"))?;
    let mut rec: ChangeRecord =
        serde_json::from_str(&text).map_err(|e| format!("保护程序：待接受改动记录损坏: {e}"))?;
    let (resolved, _region) = classify_writable_target(app_data, app_root, &rec.path)?;
    if let Some(parent) = resolved.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("保护程序：创建目标目录失败: {e}"))?;
    }
    let content = rec.new_content.clone().unwrap_or_default();
    std::fs::write(&resolved, content.as_bytes())
        .map_err(|e| format!("保护程序：写入目标文件失败: {e}"))?;
    verify_write_after_at(app_data, app_root, &resolved)?;
    rec.accepted_at = Some(now_ms);
    rec.action = Some("write".to_string());
    write_change_record(&changes_dir(app_data), id, &rec)?;
    let _ = std::fs::remove_file(&pending_file);
    Ok(resolved.to_string_lossy().into_owned())
}

/// 拒绝暂存改动：有旧文件则按快照恢复；否则删除本次新建目标；清 pending 与快照。
pub(crate) fn reject_change_at(
    app_data: &Path,
    app_root: Option<&Path>,
    id: &str,
) -> Result<(), String> {
    validate_id(id)?;
    // 只读保护态：拒绝/回滚同样返回 Err（契约 §2.4 修订，避免绕过规则 1 写回）。
    if read_status_parsed_at(app_data).readonly {
        return Err(ERR_READONLY_MODE.to_string());
    }
    let pending_file = pending_dir(app_data).join(format!("{id}.json"));
    let text = std::fs::read_to_string(&pending_file)
        .map_err(|e| format!("保护程序：待拒绝改动不存在或不可读: {e}"))?;
    let rec: ChangeRecord =
        serde_json::from_str(&text).map_err(|e| format!("保护程序：待拒绝改动记录损坏: {e}"))?;
    let (resolved, _region) = classify_writable_target(app_data, app_root, &rec.path)?;
    if rec.old_exists {
        let snap_content = snapshots_dir(app_data).join(id).join("content");
        if snap_content.exists() {
            restore_snapshot_to(&resolved, &snap_content)?;
        } else if let Some(old) = &rec.old_content {
            if let Some(parent) = resolved.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("保护程序：创建目标目录失败: {e}"))?;
            }
            std::fs::write(&resolved, old.as_bytes())
                .map_err(|e| format!("保护程序：恢复旧文件失败: {e}"))?;
        } else {
            return Err("保护程序：快照缺失，无法恢复".to_string());
        }
    } else if resolved.is_file() {
        let _ = std::fs::remove_file(&resolved);
    }
    let _ = std::fs::remove_file(&pending_file);
    let _ = std::fs::remove_dir_all(snapshots_dir(app_data).join(id));
    Ok(())
}

/// 列出全部改动记录（changes/ 下坏文件跳过），按 time 降序的 JSON 数组字符串。
pub(crate) fn list_changes_at(app_data: &Path) -> String {
    let dir = changes_dir(app_data);
    let mut records: Vec<ChangeRecord> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(text) = std::fs::read_to_string(&p) {
                if let Ok(rec) = serde_json::from_str::<ChangeRecord>(&text) {
                    records.push(rec);
                }
            }
        }
    }
    records.sort_by(|a, b| b.time.cmp(&a.time).then_with(|| b.id.cmp(&a.id)));
    serde_json::to_string(&records).unwrap_or_else(|_| "[]".to_string())
}

/// 回滚一条已记录改动（accepted 或 direct）：恢复旧内容 / 删除新建目标，写 `rolled_back_at`。
pub(crate) fn rollback_change_at(
    app_data: &Path,
    app_root: Option<&Path>,
    id: &str,
    now_ms: u64,
) -> Result<(), String> {
    validate_id(id)?;
    // 只读保护态：回滚同样返回 Err（契约 §2.4 修订）。
    if read_status_parsed_at(app_data).readonly {
        return Err(ERR_READONLY_MODE.to_string());
    }
    let change_file = changes_dir(app_data).join(format!("{id}.json"));
    let text = std::fs::read_to_string(&change_file)
        .map_err(|e| format!("保护程序：改动记录不存在或不可读: {e}"))?;
    let mut rec: ChangeRecord =
        serde_json::from_str(&text).map_err(|e| format!("保护程序：改动记录损坏: {e}"))?;
    let (resolved, _region) = classify_writable_target(app_data, app_root, &rec.path)?;
    if rec.old_exists {
        let snap_content = snapshots_dir(app_data).join(id).join("content");
        if snap_content.exists() {
            restore_snapshot_to(&resolved, &snap_content)?;
        } else if let Some(old) = &rec.old_content {
            if let Some(parent) = resolved.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("保护程序：创建目标目录失败: {e}"))?;
            }
            std::fs::write(&resolved, old.as_bytes())
                .map_err(|e| format!("保护程序：恢复旧文件失败: {e}"))?;
        } else {
            return Err("保护程序：快照缺失，无法回滚".to_string());
        }
    } else {
        remove_target(&resolved)?;
    }
    rec.rolled_back_at = Some(now_ms);
    write_change_record(&changes_dir(app_data), id, &rec)
}

// ── Tauri 命令（§1.2 / §2.5 / §3.1）─────────────────────

#[tauri::command]
#[allow(clippy::unnecessary_wraps)] // Tauri 命令签名强制 Result
pub fn get_app_mode() -> Result<String, String> {
    Ok(read_app_mode_at(&app_data_dir()).to_string())
}

#[tauri::command]
pub fn set_app_mode(mode: String) -> Result<(), String> {
    logged(set_app_mode_at(&app_data_dir(), &mode))
}

#[tauri::command]
#[allow(clippy::unnecessary_wraps)] // Tauri 命令签名强制 Result
pub fn protection_status() -> Result<String, String> {
    Ok(read_status_raw_at(&app_data_dir()))
}

#[tauri::command]
pub fn plugin_stage_write(path: String, content: String) -> Result<String, String> {
    let app_data = app_data_dir();
    let app_root = app_root();
    logged(stage_write_at(
        &app_data,
        app_root.as_deref(),
        &path,
        &content,
        epoch_ms(),
    ))
}

#[tauri::command]
pub fn plugin_accept_change(id: String) -> Result<String, String> {
    let app_data = app_data_dir();
    let app_root = app_root();
    logged(accept_change_at(
        &app_data,
        app_root.as_deref(),
        &id,
        epoch_ms(),
    ))
}

#[tauri::command]
pub fn plugin_reject_change(id: String) -> Result<(), String> {
    let app_data = app_data_dir();
    let app_root = app_root();
    logged(reject_change_at(&app_data, app_root.as_deref(), &id))
}

#[tauri::command]
#[allow(clippy::unnecessary_wraps)] // Tauri 命令签名强制 Result
pub fn plugin_list_changes() -> Result<String, String> {
    Ok(list_changes_at(&app_data_dir()))
}

#[tauri::command]
pub fn plugin_rollback_change(id: String) -> Result<(), String> {
    let app_data = app_data_dir();
    let app_root = app_root();
    logged(rollback_change_at(
        &app_data,
        app_root.as_deref(),
        &id,
        epoch_ms(),
    ))
}
