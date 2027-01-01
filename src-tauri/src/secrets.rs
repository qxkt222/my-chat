//! secrets.rs — DPAPI 密文库 `v6\secrets\vault.json`（FR-CRED-1..7 / R5 / R27）。
//!
//! **归属：W4-A**。W3-B 留的类型骨架由本文件接管为真实实现：
//! - 文件形态（冻结）：`{v:1, scope:'dpapi-user', entries:{<ref>:{ct:<base64 DPAPI blob>, k:<kind>, src?}}, records:{<key>:{ct}}}`；
//! - `ct = CryptProtectData(utf8(value))`（当前用户、`CRYPTPROTECT_UI_FORBIDDEN`、无熵）→ [`crate::platform::protect`]；
//! - 引用名 `^MYCHAT_(MODEL|TPL|SETTING|MCP)_[A-Z0-9_]+$`（≤64 字符，FR-CRED-2）；
//! - 明文只在 Rust 内存 ↔ 管道 ↔ sidecar 内存；绝不进日志/域/报告/错误文案；`vault.resolve` **不是** Tauri 命令；
//! - `secrets_describe` 只回 `{configured, masked?}`（末 4 位掩码），永回明文；
//! - 原子写：同目录临时文件 → `sync_all`（fsync）→ `rename` 覆盖；写失败回滚内存态，不留下半截文件。
//!
//! 迁移期重封装（FR-CRED-4）：[`Vault::put_rewrapped`] 在同一栈帧内 `unprotect(旧密文) → protect(明文)`，
//! 明文只存在于栈上局部变量；解不开时返回 [`RewrapOutcome::Locked`]，不建条目（调用方只记 `{ref, src}`）。

use std::collections::BTreeMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};

/// vault 文件版本。
pub const VAULT_VERSION: u32 = 1;
/// vault 作用域（当前用户 DPAPI）。
pub const VAULT_SCOPE: &str = "dpapi-user";
/// vault 文件相对 `v6\` 的位置。
#[allow(dead_code)] // 契约常量（与 paths::vault_path 对应；供诊断/后续引用）
pub const VAULT_REL_PATH: &str = r"secrets\vault.json";

/// 旧密文前缀：models / settings 树的值（`ENC:<base64 DPAPI blob>`，旧 `db/encryption.rs`）。
pub const LEGACY_ENC_PREFIX: &str = "ENC:";
/// 旧密文前缀：MCP 服务器 env 值（`enc:v1:<base64 DPAPI blob>`）。
pub const LEGACY_MCP_ENC_PREFIX: &str = "enc:v1:";
/// staging 中的凭据占位前缀（`@@secret:<REF>`）。
pub const STAGING_SECRET_PREFIX: &str = "@@secret:";

/// 条目种类（FR-CRED-1 `k`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VaultKind {
    #[serde(rename = "model-key")]
    ModelKey,
    #[serde(rename = "setting")]
    Setting,
    #[serde(rename = "mcp-env")]
    McpEnv,
    #[serde(rename = "template-key")]
    TemplateKey,
    #[serde(rename = "route-key")]
    RouteKey,
}

impl VaultKind {
    /// kebab 字符串（写入 vault / 管道）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ModelKey => "model-key",
            Self::Setting => "setting",
            Self::McpEnv => "mcp-env",
            Self::TemplateKey => "template-key",
            Self::RouteKey => "route-key",
        }
    }

    /// 解析 kebab 字符串。
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "model-key" => Some(Self::ModelKey),
            "setting" => Some(Self::Setting),
            "mcp-env" => Some(Self::McpEnv),
            "template-key" => Some(Self::TemplateKey),
            "route-key" => Some(Self::RouteKey),
            _ => None,
        }
    }

    /// 由引用名前缀推断条目种类（FR-CRED-2）。
    #[must_use]
    pub fn from_ref_name(ref_name: &str) -> Option<Self> {
        if ref_name.starts_with("MYCHAT_MODEL_") {
            Some(Self::ModelKey)
        } else if ref_name.starts_with("MYCHAT_TPL_") {
            Some(Self::TemplateKey)
        } else if ref_name.starts_with("MYCHAT_SETTING_") {
            Some(Self::Setting)
        } else if ref_name.starts_with("MYCHAT_MCP_") {
            Some(Self::McpEnv)
        } else {
            None
        }
    }
}

/// 密文条目：`ct` 为 base64(DPAPI blob)。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultEntry {
    pub ct: String,
    pub k: VaultKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
}

impl fmt::Debug for VaultEntry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VaultEntry")
            .field("ct", &"<redacted>")
            .field("k", &self.k)
            .field("src", &self.src)
            .finish()
    }
}

/// records API 的整块密文（JSON 字符串整体加密）。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultRecord {
    pub ct: String,
}

impl fmt::Debug for VaultRecord {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VaultRecord")
            .field("ct", &"<redacted>")
            .finish()
    }
}

/// `v6\secrets\vault.json` 的完整形态（FR-CRED-1）。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultFile {
    pub v: u32,
    pub scope: String,
    #[serde(default)]
    pub entries: BTreeMap<String, VaultEntry>,
    #[serde(default)]
    pub records: BTreeMap<String, VaultRecord>,
}

impl Default for VaultFile {
    fn default() -> Self {
        Self {
            v: VAULT_VERSION,
            scope: VAULT_SCOPE.to_string(),
            entries: BTreeMap::new(),
            records: BTreeMap::new(),
        }
    }
}

/// `secrets_describe` / `vault.describe` 返回体（只回掩码）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretDescription {
    pub configured: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub masked: Option<String>,
}

/// `vault.list` 的单项（`{ref, k}`；只列名，不含值）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultListEntry {
    #[serde(rename = "ref")]
    pub ref_name: String,
    pub k: VaultKind,
}

/// 凭据存储抽象（单测可注入内存实现；生产实现为 [`Vault`]）。
#[allow(dead_code)] // 契约 trait（W3-B 骨架保留；测试覆盖 Vault 的委托实现）
pub trait SecretStore: Send + Sync {
    fn set(&self, ref_name: &str, value: &str) -> Result<(), String>;
    fn unset(&self, ref_name: &str) -> Result<(), String>;
    fn list_ids(&self) -> Result<Vec<String>, String>;
    fn describe(&self, ref_name: &str) -> Result<SecretDescription, String>;
}

/// vault 错误分类（不含任何明文/密文值）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    /// 引用名不满足 FR-CRED-2。
    InvalidRef(String),
    /// 值为空（应使用 unset）。
    EmptyValue,
    /// 记录键为空或过长。
    InvalidRecordKey,
    /// 密文解不开（换账户/重装/损坏）——只记引用名或占位符，不记值。
    Locked(String),
    /// 同一引用名已被不同 `src` 占用（调用方应换名）。
    Conflict(String),
    /// vault 文件损坏/版本不符。
    Corrupt(String),
    /// 文件系统错误。
    Io(String),
    /// DPAPI 保护失败。
    Crypto(String),
}

impl VaultError {
    /// 管道/命令层可用的稳定错误码。
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::InvalidRef(_) => "vault/invalid-ref",
            Self::EmptyValue | Self::InvalidRecordKey => "vault/invalid-arguments",
            Self::Locked(_) => "vault/locked",
            Self::Conflict(_) => "vault/conflict",
            Self::Corrupt(_) => "vault/corrupt",
            Self::Io(_) => "vault/io",
            Self::Crypto(_) => "vault/crypto",
        }
    }
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRef(r) => write!(f, "vault: 引用名非法（需匹配 MYCHAT_(MODEL|TPL|SETTING|MCP)_[A-Z0-9_]+ 且 ≤64 字符）: {r}"),
            Self::EmptyValue => write!(f, "vault: 值不能为空（删除请用 unset）"),
            Self::InvalidRecordKey => write!(f, "vault: record key 非法（非空且 ≤256 字符）"),
            Self::Locked(r) => write!(f, "vault: 密文解不开（ref={r}）"),
            Self::Conflict(r) => write!(f, "vault: 引用名已被其它来源占用（ref={r}）"),
            Self::Corrupt(m) => write!(f, "vault: 文件损坏或版本不符: {m}"),
            Self::Io(m) => write!(f, "vault: 读写失败: {m}"),
            Self::Crypto(m) => write!(f, "vault: DPAPI 加密失败: {m}"),
        }
    }
}

impl std::error::Error for VaultError {}

/// 重封装/脱敏入库的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RewrapOutcome {
    /// 新写入一条（密文在栈内重封装后落盘）。
    Stored,
    /// 同 `src` 已入库（幂等跳过）。
    Exists,
    /// 旧密文解不开：不建条目（调用方记 locked）。
    Locked,
}

/// 参考掩码：只保留末 4 位（长度 < 8 的密钥不露任何字符）。
#[must_use]
pub fn mask_secret(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() < 8 {
        "••••".to_string()
    } else {
        let tail: String = chars[chars.len() - 4..].iter().collect();
        format!("••••{tail}")
    }
}

/// 引用名合法性（FR-CRED-2 完整规则：`^MYCHAT_(MODEL|TPL|SETTING|MCP)_[A-Z0-9_]+$`，≤64 字符）。
#[must_use]
pub fn valid_ref_name(ref_name: &str) -> bool {
    if ref_name.is_empty() || ref_name.len() > 64 {
        return false;
    }
    let Some(rest) = ref_name.strip_prefix("MYCHAT_") else {
        return false;
    };
    let Some((kind, tail)) = rest.split_once('_') else {
        return false;
    };
    if !matches!(kind, "MODEL" | "TPL" | "SETTING" | "MCP") {
        return false;
    }
    !tail.is_empty()
        && tail
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

fn validate_ref(ref_name: &str) -> Result<(), VaultError> {
    if valid_ref_name(ref_name) {
        Ok(())
    } else {
        Err(VaultError::InvalidRef(ref_name.to_string()))
    }
}

fn validate_record_key(key: &str) -> Result<(), VaultError> {
    if key.is_empty() || key.len() > 256 || key.chars().any(char::is_control) {
        Err(VaultError::InvalidRecordKey)
    } else {
        Ok(())
    }
}

// ── 原子写 ────────────────────────────────────────────────────

/// 原子写文件：同目录临时文件 → `sync_all`（fsync）→ rename 覆盖。
///
/// Windows 上 `std::fs::rename` 走 `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`，可覆盖已存在目标。
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), VaultError> {
    use std::io::Write as _;
    let parent = path
        .parent()
        .ok_or_else(|| VaultError::Io(format!("路径无父目录: {}", path.display())))?;
    std::fs::create_dir_all(parent).map_err(|e| VaultError::Io(format!("建目录失败: {e}")))?;
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("vault.json");
    let tmp = parent.join(format!(
        ".{file_name}.tmp-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let write_result = (|| -> std::io::Result<()> {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)?;
        Ok(())
    })();
    if let Err(e) = write_result {
        let _ = std::fs::remove_file(&tmp);
        return Err(VaultError::Io(format!("原子写 {file_name} 失败: {e}")));
    }
    Ok(())
}

// ── Vault ─────────────────────────────────────────────────────

struct VaultInner {
    loaded: bool,
    file: VaultFile,
}

/// DPAPI 密文库（按文件路径进程内单例；全部操作互斥）。
pub struct Vault {
    path: PathBuf,
    inner: Mutex<VaultInner>,
}

impl fmt::Debug for Vault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Vault").field("path", &self.path).finish()
    }
}

type Registry = Mutex<std::collections::HashMap<PathBuf, Arc<Vault>>>;

static REGISTRY: OnceLock<Registry> = OnceLock::new();

/// 取指定路径的 vault 实例（同一路径共享同一把锁，避免并发写互相覆盖）。
#[must_use]
pub fn vault_for_path(path: &Path) -> Arc<Vault> {
    let key = crate::guard::lexical_normalize(path);
    let registry = REGISTRY.get_or_init(|| Mutex::new(std::collections::HashMap::new()));
    let mut map = registry.lock().unwrap_or_else(PoisonError::into_inner);
    map.entry(key.clone())
        .or_insert_with(|| {
            Arc::new(Vault {
                path: key,
                inner: Mutex::new(VaultInner {
                    loaded: false,
                    file: VaultFile::default(),
                }),
            })
        })
        .clone()
}

/// 生产默认 vault（`%APPDATA%\com.my-chat\v6\secrets\vault.json`）。
#[must_use]
pub fn default_vault() -> Arc<Vault> {
    vault_for_path(&crate::paths::default_paths().vault_path())
}

impl Vault {
    /// 指定文件路径新建（不立即读盘；首次操作时加载）。
    #[must_use]
    #[allow(dead_code)] // 单测与独立实例（不经注册表）使用
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            inner: Mutex::new(VaultInner {
                loaded: false,
                file: VaultFile::default(),
            }),
        }
    }

    /// vault 文件路径。
    #[must_use]
    #[allow(dead_code)] // 单测读取落盘位置
    pub fn path(&self) -> &Path {
        &self.path
    }

    fn ensure_loaded(inner: &mut VaultInner, path: &Path) -> Result<(), VaultError> {
        if inner.loaded {
            return Ok(());
        }
        if !path.exists() {
            inner.file = VaultFile::default();
            inner.loaded = true;
            return Ok(());
        }
        let raw = std::fs::read_to_string(path)
            .map_err(|e| VaultError::Io(format!("读取 vault.json 失败: {e}")))?;
        let file: VaultFile = serde_json::from_str(&raw)
            .map_err(|e| VaultError::Corrupt(format!("vault.json 不是合法 JSON: {e}")))?;
        if file.v != VAULT_VERSION {
            return Err(VaultError::Corrupt(format!(
                "不支持的 vault 版本: {}（期望 {VAULT_VERSION}）",
                file.v
            )));
        }
        if file.scope != VAULT_SCOPE {
            return Err(VaultError::Corrupt(format!(
                "不支持的 vault scope: {}（期望 {VAULT_SCOPE}）",
                file.scope
            )));
        }
        inner.file = file;
        inner.loaded = true;
        Ok(())
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, VaultInner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 只读访问（按需加载）。
    fn read<T>(&self, f: impl FnOnce(&VaultFile) -> T) -> Result<T, VaultError> {
        let mut inner = self.lock();
        Self::ensure_loaded(&mut inner, &self.path)?;
        Ok(f(&inner.file))
    }

    /// 事务式修改：在副本上应用 `f`（返回 `(结果, 是否脏)`）；脏则原子落盘，成功后才提交内存态。
    fn mutate<T>(
        &self,
        f: impl FnOnce(&mut VaultFile) -> Result<(T, bool), VaultError>,
    ) -> Result<T, VaultError> {
        let mut inner = self.lock();
        Self::ensure_loaded(&mut inner, &self.path)?;
        let mut next = inner.file.clone();
        let (out, dirty) = f(&mut next)?;
        if dirty {
            let bytes = serde_json::to_vec_pretty(&next)
                .map_err(|e| VaultError::Io(format!("序列化 vault 失败: {e}")))?;
            let mut payload = bytes;
            payload.push(b'\n');
            write_atomic(&self.path, &payload)?;
            inner.file = next;
        }
        Ok(out)
    }

    // ── 条目 API ──────────────────────────────────────────────

    /// 实时解密取明文（`vault.resolve` / CredentialProvider.resolve）。不存在 → `Ok(None)`。
    ///
    /// # Errors
    /// 引用名非法、vault 损坏，或密文解不开（[`VaultError::Locked`]）。
    pub fn resolve(&self, ref_name: &str) -> Result<Option<String>, VaultError> {
        validate_ref(ref_name)?;
        let ct = self.read(|file| file.entries.get(ref_name).map(|e| e.ct.clone()))?;
        let Some(ct) = ct else {
            return Ok(None);
        };
        decrypt_b64(&ct).map(Some)
    }

    /// 只回掩码（`vault.describe` / `secrets_describe`）。
    ///
    /// # Errors
    /// 引用名非法或 vault 损坏。
    pub fn describe(&self, ref_name: &str) -> Result<SecretDescription, VaultError> {
        validate_ref(ref_name)?;
        let ct = self.read(|file| file.entries.get(ref_name).map(|e| e.ct.clone()))?;
        let Some(ct) = ct else {
            return Ok(SecretDescription {
                configured: false,
                masked: None,
            });
        };
        // 密文在但解不开（换账户/重装）：configured 仍为 true（条目存在），不给掩码。
        let masked = decrypt_b64(&ct).ok().map(|v| mask_secret(&v));
        Ok(SecretDescription {
            configured: true,
            masked,
        })
    }

    /// 加密写入/覆盖一条引用（运行时 `vault.set` / `secrets_set`）。
    ///
    /// # Errors
    /// 引用名非法、值为空、DPAPI 失败或落盘失败。
    pub fn set(
        &self,
        ref_name: &str,
        value: &str,
        kind: VaultKind,
        src: Option<&str>,
    ) -> Result<(), VaultError> {
        validate_ref(ref_name)?;
        if value.is_empty() {
            return Err(VaultError::EmptyValue);
        }
        let ct = protect_b64(value)?;
        self.mutate(|file| {
            file.entries.insert(
                ref_name.to_string(),
                VaultEntry {
                    ct,
                    k: kind,
                    src: src.map(ToString::to_string),
                },
            );
            Ok(((), true))
        })
    }

    /// 删除一条引用（不存在时幂等成功）。
    ///
    /// # Errors
    /// 引用名非法、vault 损坏或落盘失败。
    pub fn unset(&self, ref_name: &str) -> Result<(), VaultError> {
        validate_ref(ref_name)?;
        self.mutate(|file| {
            let dirty = file.entries.remove(ref_name).is_some();
            Ok(((), dirty))
        })
    }

    /// 列出全部引用名（排序）。
    ///
    /// # Errors
    /// vault 损坏。
    pub fn list_ids(&self) -> Result<Vec<String>, VaultError> {
        self.read(|file| file.entries.keys().cloned().collect())
    }

    /// 列出 `{ref, k}`。
    ///
    /// # Errors
    /// vault 损坏。
    pub fn list(&self) -> Result<Vec<VaultListEntry>, VaultError> {
        self.read(|file| {
            file.entries
                .iter()
                .map(|(ref_name, e)| VaultListEntry {
                    ref_name: ref_name.clone(),
                    k: e.k,
                })
                .collect()
        })
    }

    /// 条目元信息 `(k, src)`（迁移幂等/冲突检测用）。
    ///
    /// # Errors
    /// 引用名非法或 vault 损坏。
    pub fn entry_meta(
        &self,
        ref_name: &str,
    ) -> Result<Option<(VaultKind, Option<String>)>, VaultError> {
        validate_ref(ref_name)?;
        self.read(|file| file.entries.get(ref_name).map(|e| (e.k, e.src.clone())))
    }

    /// 迁移期重封装：旧密文（base64）在同一栈帧内 `unprotect → protect` 后入库。
    ///
    /// - 同 `src` 已存在 → [`RewrapOutcome::Exists`]（幂等跳过）；
    /// - 解不开 → [`RewrapOutcome::Locked`]（不建条目）；
    /// - 引用名被别的 `src` 占用 → [`VaultError::Conflict`]（调用方换名）。
    ///
    /// # Errors
    /// 引用名非法、冲突、vault 损坏、DPAPI 保护失败或落盘失败。
    pub fn put_rewrapped(
        &self,
        ref_name: &str,
        old_ct_b64: &str,
        kind: VaultKind,
        src: &str,
    ) -> Result<RewrapOutcome, VaultError> {
        validate_ref(ref_name)?;
        // 幂等短路：同 src 已在库里，不必再解密。
        if let Some((_, existing_src)) = self.entry_meta(ref_name)? {
            return if existing_src.as_deref() == Some(src) {
                Ok(RewrapOutcome::Exists)
            } else {
                Err(VaultError::Conflict(ref_name.to_string()))
            };
        }
        let Some(ct) = rewrap_b64(old_ct_b64)? else {
            return Ok(RewrapOutcome::Locked);
        };
        self.insert_protected(ref_name, ct, kind, src)
    }

    /// 迁移期明文入库（旧版明文敏感设置 / adapter 明文 key）：`protect(明文)` 后入库。
    ///
    /// # Errors
    /// 同 [`Vault::put_rewrapped`]。
    pub fn put_plaintext(
        &self,
        ref_name: &str,
        value: &str,
        kind: VaultKind,
        src: &str,
    ) -> Result<RewrapOutcome, VaultError> {
        validate_ref(ref_name)?;
        if let Some((_, existing_src)) = self.entry_meta(ref_name)? {
            if existing_src.as_deref() == Some(src) {
                return Ok(RewrapOutcome::Exists);
            }
            return Err(VaultError::Conflict(ref_name.to_string()));
        }
        let ct = protect_b64(value)?;
        self.insert_protected(ref_name, ct, kind, src)
    }

    fn insert_protected(
        &self,
        ref_name: &str,
        ct: String,
        kind: VaultKind,
        src: &str,
    ) -> Result<RewrapOutcome, VaultError> {
        self.mutate(|file| {
            if let Some(existing) = file.entries.get(ref_name) {
                if existing.src.as_deref() == Some(src) {
                    return Ok((RewrapOutcome::Exists, false));
                }
                return Err(VaultError::Conflict(ref_name.to_string()));
            }
            file.entries.insert(
                ref_name.to_string(),
                VaultEntry {
                    ct,
                    k: kind,
                    src: Some(src.to_string()),
                },
            );
            Ok((RewrapOutcome::Stored, true))
        })
    }

    // ── records API（CredentialProvider 的 records：整块 JSON 字符串加密）──

    /// 读整块记录明文；不存在 → `Ok(None)`。
    ///
    /// # Errors
    /// key 非法、vault 损坏或密文解不开。
    pub fn record_get(&self, key: &str) -> Result<Option<String>, VaultError> {
        validate_record_key(key)?;
        let ct = self.read(|file| file.records.get(key).map(|r| r.ct.clone()))?;
        let Some(ct) = ct else {
            return Ok(None);
        };
        decrypt_b64(&ct).map(Some)
    }

    /// 列出全部 record key（排序）。
    ///
    /// # Errors
    /// vault 损坏。
    pub fn record_list(&self) -> Result<Vec<String>, VaultError> {
        self.read(|file| file.records.keys().cloned().collect())
    }

    /// 写入/覆盖一条记录（整串 DPAPI 加密）。
    ///
    /// # Errors
    /// key 非法、DPAPI 失败或落盘失败。
    pub fn record_put(&self, key: &str, value: &str) -> Result<(), VaultError> {
        validate_record_key(key)?;
        let ct = protect_b64(value)?;
        self.mutate(|file| {
            file.records.insert(key.to_string(), VaultRecord { ct });
            Ok(((), true))
        })
    }

    /// 删除一条记录（不存在时幂等成功）。
    ///
    /// # Errors
    /// key 非法、vault 损坏或落盘失败。
    pub fn record_delete(&self, key: &str) -> Result<(), VaultError> {
        validate_record_key(key)?;
        self.mutate(|file| {
            let dirty = file.records.remove(key).is_some();
            Ok(((), dirty))
        })
    }

    /// 内存中的 vault 快照（只给单测/诊断用；`Debug` 会隐藏密文）。
    ///
    /// # Errors
    /// vault 损坏。
    #[allow(dead_code)] // 单测/诊断
    pub fn snapshot(&self) -> Result<VaultFile, VaultError> {
        self.read(Clone::clone)
    }
}

#[allow(dead_code)] // 契约 trait 实现（见 SecretStore 注释）
impl SecretStore for Vault {
    fn set(&self, ref_name: &str, value: &str) -> Result<(), String> {
        let kind = VaultKind::from_ref_name(ref_name).unwrap_or(VaultKind::Setting);
        Vault::set(self, ref_name, value, kind, None).map_err(|e| e.to_string())
    }

    fn unset(&self, ref_name: &str) -> Result<(), String> {
        Vault::unset(self, ref_name).map_err(|e| e.to_string())
    }

    fn list_ids(&self) -> Result<Vec<String>, String> {
        Vault::list_ids(self).map_err(|e| e.to_string())
    }

    fn describe(&self, ref_name: &str) -> Result<SecretDescription, String> {
        Vault::describe(self, ref_name).map_err(|e| e.to_string())
    }
}

// ── DPAPI 封装（ct = base64(CryptProtectData(utf8(value)))）────────

fn protect_b64(value: &str) -> Result<String, VaultError> {
    crate::platform::protect(value.as_bytes())
        .map(|blob| B64.encode(blob))
        .map_err(VaultError::Crypto)
}

fn decrypt_b64(ct_b64: &str) -> Result<String, VaultError> {
    let blob = B64
        .decode(ct_b64.trim())
        .map_err(|_| VaultError::Locked("<ct-base64>".to_string()))?;
    let plain = crate::platform::unprotect(&blob)
        .map_err(|_| VaultError::Locked("<ct-base64>".to_string()))?;
    String::from_utf8(plain).map_err(|_| VaultError::Locked("<ct-base64>".to_string()))
}

/// 重封装旧密文：`unprotect → protect` 同一栈帧；解不开（含坏 base64）→ `Ok(None)`。
fn rewrap_b64(old_ct_b64: &str) -> Result<Option<String>, VaultError> {
    let Ok(blob) = B64.decode(old_ct_b64.trim()) else {
        return Ok(None);
    };
    let Ok(plain) = crate::platform::unprotect(&blob) else {
        return Ok(None);
    };
    let re = crate::platform::protect(&plain).map_err(VaultError::Crypto)?;
    drop(plain);
    Ok(Some(B64.encode(re)))
}

/// 重封装包装：旧密文解不开时返回 `Ok(None)`（供迁移 dump 直接调用）。
///
/// # Errors
/// DPAPI 保护失败。
pub fn rewrap_ciphertext(old_ct_b64: &str) -> Result<Option<String>, String> {
    rewrap_b64(old_ct_b64).map_err(|e| e.to_string())
}

// ── Tauri 命令（§8.3：4 条；无 vault_resolve 命令）─────────────

/// `secrets_set(refName, value)`：DPAPI 加密后写入 `v6\secrets\vault.json`（原子写 + fsync）。
///
/// # Errors
/// 引用名非法、值为空、DPAPI 失败或落盘失败。错误文案不含值。
#[tauri::command]
pub fn secrets_set(ref_name: String, value: String) -> Result<(), String> {
    let kind = VaultKind::from_ref_name(&ref_name).unwrap_or(VaultKind::Setting);
    default_vault()
        .set(&ref_name, &value, kind, None)
        .map_err(|e| e.to_string())
}

/// `secrets_unset(refName)`：删除一条引用（幂等）。
///
/// # Errors
/// 引用名非法、vault 损坏或落盘失败。
#[tauri::command]
pub fn secrets_unset(ref_name: String) -> Result<(), String> {
    default_vault().unset(&ref_name).map_err(|e| e.to_string())
}

/// `secrets_list_ids()`：列出全部引用名（只列名，不含值）。
///
/// # Errors
/// vault 损坏。
#[tauri::command]
pub fn secrets_list_ids() -> Result<Vec<String>, String> {
    default_vault().list_ids().map_err(|e| e.to_string())
}

/// `secrets_describe(refName)`：只回 `{configured, masked?}`（末 4 位掩码），永不回明文。
///
/// # Errors
/// 引用名非法或 vault 损坏。
#[tauri::command]
pub fn secrets_describe(ref_name: String) -> Result<SecretDescription, String> {
    default_vault()
        .describe(&ref_name)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault(tag: &str) -> (PathBuf, Arc<Vault>) {
        let dir = std::env::temp_dir().join(format!(
            "my-chat-vault-test-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let path = dir.join("v6").join("secrets").join("vault.json");
        (dir, vault_for_path(&path))
    }

    #[test]
    fn vault_default_shape_matches_contract() {
        let v = VaultFile::default();
        assert_eq!(v.v, 1);
        assert_eq!(v.scope, "dpapi-user");
        let j = serde_json::to_value(&v).unwrap();
        assert_eq!(j["v"], 1);
        assert_eq!(j["scope"], "dpapi-user");
        assert!(j["entries"].as_object().unwrap().is_empty());
        assert!(j["records"].as_object().unwrap().is_empty());
    }

    #[test]
    fn vault_entry_kind_serializes_kebab_case() {
        let e = VaultEntry {
            ct: "b64".into(),
            k: VaultKind::ModelKey,
            src: Some("old".into()),
        };
        let j = serde_json::to_value(&e).unwrap();
        assert_eq!(j["k"], "model-key");
        assert_eq!(j["src"], "old");
        for (kind, name) in [
            (VaultKind::Setting, "setting"),
            (VaultKind::McpEnv, "mcp-env"),
            (VaultKind::TemplateKey, "template-key"),
            (VaultKind::RouteKey, "route-key"),
        ] {
            assert_eq!(serde_json::to_value(kind).unwrap(), name);
            assert_eq!(VaultKind::parse(name), Some(kind));
        }
        assert_eq!(VaultKind::parse("nope"), None);
        let round: VaultEntry = serde_json::from_value(j).unwrap();
        assert_eq!(round, e);
    }

    #[test]
    fn debug_redacts_ciphertext() {
        let e = VaultEntry {
            ct: "SECRET-CT".into(),
            k: VaultKind::Setting,
            src: None,
        };
        let s = format!("{e:?}");
        assert!(!s.contains("SECRET-CT"), "{s}");
        let r = VaultRecord {
            ct: "SECRET-REC".into(),
        };
        assert!(!format!("{r:?}").contains("SECRET-REC"));
    }

    #[test]
    fn mask_keeps_only_last_four_of_long_secrets() {
        assert_eq!(mask_secret("sk-abcdef123456"), "••••3456");
        assert_eq!(mask_secret("short"), "••••");
        assert_eq!(mask_secret("12345678"), "••••5678");
    }

    #[test]
    fn ref_name_validation_follows_fr_cred_2() {
        assert!(valid_ref_name("MYCHAT_MODEL_OPENAI"));
        assert!(valid_ref_name("MYCHAT_MODEL_MC_DEEPSEEK_A1B2C3"));
        assert!(valid_ref_name("MYCHAT_TPL_MY_ADAPTER"));
        assert!(valid_ref_name("MYCHAT_SETTING_SEARCH_TAVILY_KEY"));
        assert!(valid_ref_name("MYCHAT_MCP_ABC_DEADBEEF"));
        assert!(!valid_ref_name("OPENAI_API_KEY"));
        assert!(!valid_ref_name("MYCHAT_lower"));
        assert!(!valid_ref_name("MYCHAT_ROUTE_X"));
        assert!(!valid_ref_name("MYCHAT_MODEL_"));
        assert!(!valid_ref_name("MYCHAT_MODEL_a"));
        assert!(!valid_ref_name("MYCHAT_MODEL_A-B"));
        assert!(!valid_ref_name(""));
        assert!(!valid_ref_name(&format!("MYCHAT_{}", "A".repeat(60))));
        // 恰好 64 字符合法
        let max = format!("MYCHAT_MODEL_{}", "A".repeat(64 - "MYCHAT_MODEL_".len()));
        assert_eq!(max.len(), 64);
        assert!(valid_ref_name(&max));
        assert_eq!(
            VaultKind::from_ref_name("MYCHAT_TPL_X"),
            Some(VaultKind::TemplateKey)
        );
        assert_eq!(VaultKind::from_ref_name("MYCHAT_NOPE_X"), None);
    }

    #[cfg(windows)]
    #[test]
    fn set_resolve_describe_list_unset_roundtrip_and_file_shape() {
        let (dir, vault) = temp_vault("roundtrip");
        let secret = "sk-vault-roundtrip-0123456789abcd";
        assert_eq!(
            vault.describe("MYCHAT_MODEL_OPENAI").unwrap(),
            SecretDescription {
                configured: false,
                masked: None
            }
        );
        assert_eq!(vault.resolve("MYCHAT_MODEL_OPENAI").unwrap(), None);
        // 初始无文件：直到第一次写入才创建
        assert!(!vault.path().exists());
        vault
            .set("MYCHAT_MODEL_OPENAI", secret, VaultKind::ModelKey, None)
            .unwrap();
        assert_eq!(
            vault.resolve("MYCHAT_MODEL_OPENAI").unwrap().as_deref(),
            Some(secret)
        );
        let desc = vault.describe("MYCHAT_MODEL_OPENAI").unwrap();
        assert!(desc.configured);
        assert_eq!(desc.masked.as_deref(), Some("••••abcd"));
        assert!(!desc.masked.as_deref().unwrap().contains("roundtrip"));
        vault
            .set(
                "MYCHAT_SETTING_DEEPL_KEY",
                "another-secret-value",
                VaultKind::Setting,
                None,
            )
            .unwrap();
        assert_eq!(
            vault.list_ids().unwrap(),
            vec![
                "MYCHAT_MODEL_OPENAI".to_string(),
                "MYCHAT_SETTING_DEEPL_KEY".to_string()
            ]
        );
        assert_eq!(vault.list().unwrap()[0].k, VaultKind::ModelKey);

        // 落盘形态：v/scope/entries{ct,k}；ct 是 base64 密文，文件里不得出现明文
        let raw = std::fs::read_to_string(vault.path()).unwrap();
        assert!(!raw.contains(secret), "vault.json 不得含明文");
        assert!(!raw.contains("another-secret-value"));
        for marker in ["roundtrip", "another-secret"] {
            assert!(!raw.contains(marker), "vault.json 含明文片段 {marker}");
        }
        let on_disk: VaultFile = serde_json::from_str(&raw).unwrap();
        assert_eq!(on_disk.v, 1);
        assert_eq!(on_disk.scope, "dpapi-user");
        let entry = &on_disk.entries["MYCHAT_MODEL_OPENAI"];
        assert_eq!(entry.k, VaultKind::ModelKey);
        assert!(B64.decode(entry.ct.trim()).is_ok(), "ct 必须是 base64");
        // 密文可用 DPAPI 解开回原值
        let blob = B64.decode(entry.ct.trim()).unwrap();
        assert_eq!(
            crate::platform::unprotect(&blob).unwrap(),
            secret.as_bytes()
        );
        // 无残留临时文件
        let leftovers: Vec<_> = std::fs::read_dir(vault.path().parent().unwrap())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty(), "残留临时文件: {leftovers:?}");

        vault.unset("MYCHAT_MODEL_OPENAI").unwrap();
        vault.unset("MYCHAT_MODEL_OPENAI").unwrap(); // 幂等
        assert_eq!(vault.resolve("MYCHAT_MODEL_OPENAI").unwrap(), None);
        assert_eq!(vault.list_ids().unwrap(), vec!["MYCHAT_SETTING_DEEPL_KEY"]);
        // 新实例从磁盘重读，结果一致
        let vault2 = Vault::new(vault.path().to_path_buf());
        assert_eq!(
            vault2
                .resolve("MYCHAT_SETTING_DEEPL_KEY")
                .unwrap()
                .as_deref(),
            Some("another-secret-value")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn invalid_inputs_are_rejected_without_touching_disk() {
        let (dir, vault) = temp_vault("invalid");
        let err = vault
            .set("OPENAI_API_KEY", "sk-x", VaultKind::ModelKey, None)
            .unwrap_err();
        assert!(matches!(err, VaultError::InvalidRef(_)));
        assert_eq!(err.code(), "vault/invalid-ref");
        assert!(vault.resolve("MYCHAT_lower").is_err());
        assert!(vault.describe("not-a-ref").is_err());
        assert!(vault.unset("MYCHAT_ROUTE_X").is_err());
        let err = vault
            .set("MYCHAT_MODEL_OPENAI", "", VaultKind::ModelKey, None)
            .unwrap_err();
        assert_eq!(err.code(), "vault/invalid-arguments");
        assert!(!vault.path().exists(), "非法调用不得创建 vault 文件");
        // 错误文案不得包含值
        let err = vault
            .set("BAD", "sk-should-not-leak-123", VaultKind::ModelKey, None)
            .unwrap_err()
            .to_string();
        assert!(!err.contains("sk-should-not-leak-123"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn corrupt_vault_file_is_reported_and_never_overwritten() {
        let (dir, vault) = temp_vault("corrupt");
        std::fs::create_dir_all(vault.path().parent().unwrap()).unwrap();
        std::fs::write(vault.path(), b"{not json").unwrap();
        let err = vault
            .set(
                "MYCHAT_MODEL_OPENAI",
                "value-12345678",
                VaultKind::ModelKey,
                None,
            )
            .unwrap_err();
        assert!(matches!(err, VaultError::Corrupt(_)), "{err:?}");
        assert_eq!(std::fs::read(vault.path()).unwrap(), b"{not json");
        // 版本不符也拒绝
        std::fs::write(
            vault.path(),
            br#"{"v":2,"scope":"dpapi-user","entries":{},"records":{}}"#,
        )
        .unwrap();
        let vault_b = Vault::new(vault.path().to_path_buf());
        assert!(matches!(vault_b.list_ids(), Err(VaultError::Corrupt(_))));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn rewrap_stores_new_blob_and_locked_is_not_stored() {
        let (dir, vault) = temp_vault("rewrap");
        let plain = "sk-legacy-key-abcdef123456";
        let old_blob = crate::platform::protect(plain.as_bytes()).unwrap();
        let old_b64 = B64.encode(&old_blob);
        let out = vault
            .put_rewrapped(
                "MYCHAT_MODEL_MC_DEEPSEEK_A1B2C3",
                &old_b64,
                VaultKind::ModelKey,
                "models:m:DeepSeek",
            )
            .unwrap();
        assert_eq!(out, RewrapOutcome::Stored);
        assert_eq!(
            vault
                .resolve("MYCHAT_MODEL_MC_DEEPSEEK_A1B2C3")
                .unwrap()
                .as_deref(),
            Some(plain)
        );
        // 新密文与旧密文不同（DPAPI 每次加密带随机盐），但解出同一明文
        let entry = &vault.snapshot().unwrap().entries["MYCHAT_MODEL_MC_DEEPSEEK_A1B2C3"];
        assert_ne!(entry.ct, old_b64);
        assert_eq!(entry.src.as_deref(), Some("models:m:DeepSeek"));
        let new_blob = B64.decode(entry.ct.trim()).unwrap();
        assert_eq!(
            crate::platform::unprotect(&new_blob).unwrap(),
            plain.as_bytes()
        );
        // 幂等：同 src 再调 → Exists
        assert_eq!(
            vault
                .put_rewrapped(
                    "MYCHAT_MODEL_MC_DEEPSEEK_A1B2C3",
                    &old_b64,
                    VaultKind::ModelKey,
                    "models:m:DeepSeek"
                )
                .unwrap(),
            RewrapOutcome::Exists
        );
        // 冲突：别的 src 占用同名 → Conflict
        assert!(matches!(
            vault.put_rewrapped(
                "MYCHAT_MODEL_MC_DEEPSEEK_A1B2C3",
                &old_b64,
                VaultKind::ModelKey,
                "models:m:Other"
            ),
            Err(VaultError::Conflict(_))
        ));
        // 坏 base64 / 杂散字节 → Locked，不建条目
        assert_eq!(
            vault
                .put_rewrapped(
                    "MYCHAT_SETTING_BAD_B64",
                    "!!!not-base64!!!",
                    VaultKind::Setting,
                    "settings:s:bad_b64"
                )
                .unwrap(),
            RewrapOutcome::Locked
        );
        assert_eq!(
            vault
                .put_rewrapped(
                    "MYCHAT_SETTING_GARBAGE",
                    &B64.encode(b"not a dpapi blob at all"),
                    VaultKind::Setting,
                    "settings:s:garbage"
                )
                .unwrap(),
            RewrapOutcome::Locked
        );
        assert_eq!(vault.resolve("MYCHAT_SETTING_BAD_B64").unwrap(), None);
        assert_eq!(vault.resolve("MYCHAT_SETTING_GARBAGE").unwrap(), None);
        assert_eq!(vault.list_ids().unwrap().len(), 1);
        // 明文入库（adapter 明文 key）
        assert_eq!(
            vault
                .put_plaintext(
                    "MYCHAT_TPL_MY_ADAPTER",
                    "sk-plain-adapter-0001",
                    VaultKind::TemplateKey,
                    "adapters:my.json"
                )
                .unwrap(),
            RewrapOutcome::Stored
        );
        assert_eq!(
            vault.resolve("MYCHAT_TPL_MY_ADAPTER").unwrap().as_deref(),
            Some("sk-plain-adapter-0001")
        );
        let raw = std::fs::read_to_string(vault.path()).unwrap();
        assert!(!raw.contains("sk-legacy-key"), "落盘不得含明文");
        assert!(!raw.contains("sk-plain-adapter"), "落盘不得含明文");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn records_put_get_list_delete_roundtrip_encrypted() {
        let (dir, vault) = temp_vault("records");
        let key = "host-authentication-token/browser-session";
        assert_eq!(vault.record_get(key).unwrap(), None);
        let json_value = r#"{"kind":"secret","value":"opaque-record-payload-123456"}"#;
        vault.record_put(key, json_value).unwrap();
        vault
            .record_put("llm-pi-ai/mychat-xxx", r#"{"k":"v2"}"#)
            .unwrap();
        assert_eq!(vault.record_get(key).unwrap().as_deref(), Some(json_value));
        assert_eq!(
            vault.record_list().unwrap(),
            vec![key.to_string(), "llm-pi-ai/mychat-xxx".to_string()]
        );
        let raw = std::fs::read_to_string(vault.path()).unwrap();
        assert!(!raw.contains("opaque-record-payload"), "记录不得明文落盘");
        let on_disk: VaultFile = serde_json::from_str(&raw).unwrap();
        assert!(on_disk.records.contains_key(key));
        assert!(on_disk.entries.is_empty());
        vault.record_delete(key).unwrap();
        vault.record_delete(key).unwrap(); // 幂等
        assert_eq!(vault.record_get(key).unwrap(), None);
        assert_eq!(
            vault.record_list().unwrap(),
            vec!["llm-pi-ai/mychat-xxx".to_string()]
        );
        assert!(matches!(
            vault.record_get(""),
            Err(VaultError::InvalidRecordKey)
        ));
        assert!(matches!(
            vault.record_put("", "x"),
            Err(VaultError::InvalidRecordKey)
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_for_path_shares_one_instance_per_normalized_path() {
        let dir = std::env::temp_dir().join(format!(
            "my-chat-vault-reg-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let a = vault_for_path(&dir.join("v6").join("secrets").join("vault.json"));
        let b = vault_for_path(&dir.join("v6").join("secrets").join(".").join("vault.json"));
        assert!(Arc::ptr_eq(&a, &b), "同一路径应共享同一 Vault 实例");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn secret_store_trait_delegates_to_vault() {
        // 非 Windows 上 DPAPI 不可用：trait 方法返回 Err（绝不降级明文落盘）。
        let dir = std::env::temp_dir().join(format!(
            "my-chat-vault-trait-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let vault: Arc<dyn SecretStore> = vault_for_path(&dir.join("vault.json"));
        #[cfg(windows)]
        {
            vault.set("MYCHAT_MODEL_X", "trait-secret-123456").unwrap();
            assert!(vault.describe("MYCHAT_MODEL_X").unwrap().configured);
            assert_eq!(vault.list_ids().unwrap(), vec!["MYCHAT_MODEL_X"]);
            vault.unset("MYCHAT_MODEL_X").unwrap();
        }
        #[cfg(not(windows))]
        {
            let err = vault
                .set("MYCHAT_MODEL_X", "trait-secret-123456")
                .unwrap_err();
            assert!(err.contains("DPAPI"), "{err}");
            assert!(
                !dir.join("vault.json").exists(),
                "非 Windows 不得降级明文落盘"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
