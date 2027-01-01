//! host_rpc.rs — sidecar ↔ Rust 的 stdio NDJSON 行协议（FREEZE §3.2 / R27）与处理器。
//!
//! 传输（UTF-8 NDJSON，行首固定前缀）：
//! - sidecar stdout → Rust：`mychat-ready {…}`（一次）、`mychat-req {id,method,params}`（sidecar 发起
//!   的请求：vault.* / kernel.configChanged / host.call）、`mychat-res {id,ok,result|error}`（对
//!   Rust→sidecar 请求的响应）、`mychat-event {name,payload}`（单向通知）；其它行转日志。
//! - Rust stdin → sidecar：`mychat-req {id,method,params}`（预留 `kernel.stopping`）、
//!   `mychat-res {id,ok,result|error}`（对 sidecar 请求的响应）。
//!
//! 读循环在 `gateway::supervisor::spawn_stdout_pump`（W3-B）：每收到一条 `mychat-req` 调
//! [`HostRpcRouter::route`] 并把响应写回 sidecar stdin。本文件（W4-A）提供三个处理器：
//! - [`VaultRpcHandler`]：`vault.*` 全 9 个方法（[`crate::secrets::Vault`] 的 DPAPI 密文库）；
//! - [`HostCallRpcHandler`]：`host.call` 白名单 9 个函数 → 现有 Tauri 命令语义（ops / llama / sdcpp /
//!   whisper / host::system）；
//! - [`OverlayConfigChangedHandler`]：`kernel.configChanged` → 调 kernel-overlay CLI（未就位跳过并 warn）
//!   → 触发计划内重启。生产路径上 supervisor 用的是 `gateway::GatewayConfigHandler`（投递 Restart，
//!   由 `spawn_sidecar` 在重启前跑 `run_overlay_compiler`，同一语义）；本处理器供直连/单测使用。
//!
//! 约束：`vault.resolve` 等返回值只出现在内存与管道里，绝不写日志（本文件的错误文案
//! 不含 params 值、不含明文/密文）。
//!
//! 并发说明：supervisor 单任务串行处理 sidecar 请求（route 返回后才读下一行）。`host.call`
//! 里的长操作（tts.speak / llama.start / sd.start / components.install / voice.transcribe）会
//! 在独立的 std 线程上驱动异步命令并等待结果，期间管道并行度为 1（与协议设计一致）。

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::secrets::{Vault, VaultKind};

/// F3 就绪行前缀。
pub const READY_PREFIX: &str = "mychat-ready ";
/// 请求行前缀（双向）。
pub const REQ_PREFIX: &str = "mychat-req ";
/// 响应行前缀（双向）。
pub const RES_PREFIX: &str = "mychat-res ";
/// 单向事件前缀（sidecar→Rust）。
pub const EVENT_PREFIX: &str = "mychat-event ";

/// §3.2 `host.call` 白名单（frozen）。
pub const HOST_CALL_WHITELIST: &[&str] = &[
    "components.status",
    "components.install",
    "components.start",
    "components.stop",
    "voice.transcribe",
    "tts.speak",
    "notify",
    "llama.status",
    "sd.status",
];

/// §3.2 sidecar→Rust 方法白名单（frozen；`vault.*` 共 9 个）。
pub const VAULT_METHODS: &[&str] = &[
    "vault.resolve",
    "vault.describe",
    "vault.set",
    "vault.unset",
    "vault.list",
    "vault.record.get",
    "vault.record.list",
    "vault.record.put",
    "vault.record.delete",
];

/// `kernel.configChanged.reason` 白名单：`providers`（模型路由/默认）、`mcp`（MCP 服务器）、
/// `plugins`（Host 半插件启用/停用，W6-C 追加；三者都触发「重编译 overlay → 计划内重启 sidecar」）。
pub const CONFIG_CHANGED_REASONS: &[&str] = &["providers", "mcp", "plugins"];

/// `kernel-overlay` CLI 超时（R19：10s）。
#[allow(dead_code)] // 契约常量（测试/后续直连使用）
pub const OVERLAY_CLI_TIMEOUT: Duration = Duration::from_secs(10);

/// sidecar 发来的请求 `{"id":"<n>","method":"<m>","params":{…}}`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HostRpcRequest {
    pub id: String,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

/// 错误对象 `{"code","message"}`（不含任何密钥/明文）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostRpcError {
    pub code: String,
    pub message: String,
}

impl HostRpcError {
    #[must_use]
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }

    fn arguments_invalid(message: impl Into<String>) -> Self {
        Self::new("rpc/arguments-invalid", message)
    }
}

/// 响应 `{"id","ok":true,"result":…}` / `{"id","ok":false,"error":{…}}`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HostRpcResponse {
    pub id: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub result: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<HostRpcError>,
}

impl HostRpcResponse {
    #[must_use]
    pub fn ok(id: &str, result: Value) -> Self {
        Self {
            id: id.to_string(),
            ok: true,
            result,
            error: None,
        }
    }

    #[must_use]
    pub fn err(id: &str, error: HostRpcError) -> Self {
        Self {
            id: id.to_string(),
            ok: false,
            result: Value::Null,
            error: Some(error),
        }
    }
}

/// 单向通知 `{"name","payload"}`（sidecar→Rust）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HostRpcEvent {
    pub name: String,
    #[serde(default)]
    pub payload: Value,
}

/// F3 就绪载荷。`Debug` 实现重写 `token` 字段，防止误打日志。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadyInfo {
    pub protocol: u32,
    pub origin: String,
    pub token: String,
    #[serde(default)]
    pub pid: Option<u32>,
    #[serde(default)]
    pub kernel: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub home: Option<String>,
    #[serde(default)]
    pub generation: Option<String>,
}

impl fmt::Debug for ReadyInfo {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ReadyInfo")
            .field("protocol", &self.protocol)
            .field("origin", &self.origin)
            .field("token", &"<redacted>")
            .field("pid", &self.pid)
            .field("kernel", &self.kernel)
            .field("profile", &self.profile)
            .field("home", &self.home)
            .field("generation", &self.generation)
            .finish()
    }
}

/// 解析 `mychat-ready ` 前缀后的 JSON 载荷。
///
/// 校验：`protocol == 1`；`origin` 必须是 `http://127.0.0.1:<port>`；`token` 非空。
pub fn parse_ready(payload: &str) -> Result<ReadyInfo, String> {
    let info: ReadyInfo = serde_json::from_str(payload)
        .map_err(|e| format!("mychat-ready 载荷不是合法 JSON: {e}"))?;
    if info.protocol != 1 {
        return Err(format!(
            "mychat-ready 协议版本不支持: {}（期望 1）",
            info.protocol
        ));
    }
    let port = parse_loopback_origin(&info.origin)
        .ok_or_else(|| "mychat-ready origin 必须是 http://127.0.0.1:<port>".to_string())?;
    let _ = port;
    if info.token.is_empty() || info.token.len() > 256 {
        return Err("mychat-ready token 缺失或长度非法".to_string());
    }
    Ok(info)
}

/// 解析 `http://127.0.0.1:<port>`，返回端口（只认 loopback IPv4 + http）。
#[must_use]
pub fn parse_loopback_origin(origin: &str) -> Option<u16> {
    let rest = origin.strip_prefix("http://127.0.0.1:")?;
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port: u16 = rest.parse().ok()?;
    (port > 0).then_some(port)
}

/// stdout 一行的分类结果。
#[derive(Debug, Clone, PartialEq)]
pub enum StdoutLine {
    /// `mychat-ready ` 行（原始 JSON 载荷）。
    Ready(String),
    /// sidecar 发来的请求。
    Request(HostRpcRequest),
    /// 对 Rust→sidecar 请求的响应。
    Response(HostRpcResponse),
    /// 单向通知。
    Event(HostRpcEvent),
    /// 带协议前缀但解析失败（转日志；截断，避免泄密/刷屏）。
    Malformed(String),
    /// 普通日志行。
    Other(String),
}

/// 分类一行 sidecar stdout。行尾 `\r`/`\n` 会先被去掉。
#[must_use]
pub fn classify_stdout_line(raw: &str) -> StdoutLine {
    let line = raw.trim_end_matches(['\r', '\n']);
    if let Some(payload) = line.strip_prefix(READY_PREFIX) {
        return StdoutLine::Ready(payload.trim().to_string());
    }
    if let Some(payload) = line.strip_prefix(REQ_PREFIX) {
        return match serde_json::from_str::<HostRpcRequest>(payload) {
            Ok(req) if !req.id.is_empty() && !req.method.is_empty() => StdoutLine::Request(req),
            _ => StdoutLine::Malformed(format!("mychat-req 解析失败（{} 字节）", payload.len())),
        };
    }
    if let Some(payload) = line.strip_prefix(RES_PREFIX) {
        return match serde_json::from_str::<HostRpcResponse>(payload) {
            Ok(resp) => StdoutLine::Response(resp),
            Err(_) => {
                StdoutLine::Malformed(format!("mychat-res 解析失败（{} 字节）", payload.len()))
            }
        };
    }
    if let Some(payload) = line.strip_prefix(EVENT_PREFIX) {
        return match serde_json::from_str::<HostRpcEvent>(payload) {
            Ok(ev) => StdoutLine::Event(ev),
            Err(_) => {
                StdoutLine::Malformed(format!("mychat-event 解析失败（{} 字节）", payload.len()))
            }
        };
    }
    StdoutLine::Other(line.to_string())
}

/// 序列化带前缀的一行（不含换行符；调用方负责写 `\n`）。
#[must_use]
pub fn encode_line<T: Serialize>(prefix: &str, value: &T) -> String {
    match serde_json::to_string(value) {
        Ok(json) => format!("{prefix}{json}"),
        Err(e) => format!("{prefix}{{\"error\":\"serialize:{e}\"}}"),
    }
}

/// 把 `host.call` 白名单校验独立成纯函数：`Err` 时给出 `host/forbidden`。
pub fn check_host_call_allowed(function: &str) -> Result<(), HostRpcError> {
    if HOST_CALL_WHITELIST.contains(&function) {
        Ok(())
    } else {
        Err(HostRpcError::new(
            "host/forbidden",
            format!("host.call 不在白名单: {function}"),
        ))
    }
}

// ── 处理器 trait ──────────────────────────────────────────────

/// `vault.*` 处理器（FR-CRED-* / §3.2）。返回值经管道回 sidecar，**不得写日志**。
pub trait VaultHandler: Send + Sync {
    fn handle(&self, method: &str, params: &Value) -> Result<Value, HostRpcError>;
}

/// `kernel.configChanged` 处理器（R19：重编译 overlay → 重启 sidecar；reason ∈
/// [`CONFIG_CHANGED_REASONS`] = `providers | mcp | plugins`）。
pub trait ConfigChangedHandler: Send + Sync {
    fn on_config_changed(&self, reason: &str) -> Result<Value, HostRpcError>;
}

/// `host.call` 白名单内函数的处理器（components.* / voice.transcribe / tts.speak / notify /
/// llama.status / sd.status）。
pub trait HostCallHandler: Send + Sync {
    fn call(&self, function: &str, params: &Value) -> Result<Value, HostRpcError>;
}

// ── vault.* 真实处理器（W4-A）────────────────────────────────

/// 取字符串参数；缺字段/类型不符 → `rpc/arguments-invalid`（错误文案只含字段名，不含值）。
fn str_arg<'a>(params: &'a Value, key: &str) -> Result<&'a str, HostRpcError> {
    params
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| HostRpcError::arguments_invalid(format!("缺少字符串参数 {key}")))
}

fn vault_err(e: &crate::secrets::VaultError) -> HostRpcError {
    HostRpcError::new(e.code(), e.to_string())
}

/// `vault.*` 全 9 个方法 → [`Vault`]（FR-CRED-1..5）。
pub struct VaultRpcHandler {
    vault: Arc<Vault>,
}

impl fmt::Debug for VaultRpcHandler {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VaultRpcHandler").finish_non_exhaustive()
    }
}

impl VaultRpcHandler {
    /// 以指定 vault 实例构造（单测/迁移用）。
    #[must_use]
    pub fn new(vault: Arc<Vault>) -> Self {
        Self { vault }
    }

    /// 生产实例：网关已初始化时取 `v6\secrets\vault.json`；未初始化（如无网关的单测）→ `vault/unavailable`。
    ///
    /// # Errors
    /// 网关未初始化 → `vault/unavailable`。
    pub fn production() -> Result<Self, HostRpcError> {
        let gw = crate::gateway::global().ok_or_else(|| {
            HostRpcError::new("vault/unavailable", "内核网关尚未初始化（vault 不可用）")
        })?;
        Ok(Self::new(crate::secrets::vault_for_path(
            &gw.paths.vault_path(),
        )))
    }

    /// 处理一条 `vault.*` 请求。结果只回管道，不写日志。
    ///
    /// # Errors
    /// 参数不合法（`rpc/arguments-invalid`）、引用名非法（`vault/invalid-ref`）、密文解不开
    /// （`vault/locked`）、vault 损坏/IO 错误（`vault/corrupt` / `vault/io` / `vault/crypto`）。
    pub fn handle_request(&self, method: &str, params: &Value) -> Result<Value, HostRpcError> {
        let vault = &self.vault;
        match method {
            "vault.resolve" => {
                let r = str_arg(params, "ref")?;
                let value = vault.resolve(r).map_err(|e| vault_err(&e))?;
                Ok(json!({ "value": value }))
            }
            "vault.describe" => {
                let r = str_arg(params, "ref")?;
                let d = vault.describe(r).map_err(|e| vault_err(&e))?;
                serde_json::to_value(d)
                    .map_err(|e| vault_err(&crate::secrets::VaultError::Io(e.to_string())))
            }
            "vault.set" => {
                let r = str_arg(params, "ref")?;
                let value = str_arg(params, "value")?;
                let kind = match params.get("k") {
                    None | Some(Value::Null) => VaultKind::from_ref_name(r).ok_or_else(|| {
                        HostRpcError::new(
                            "vault/invalid-ref",
                            "引用名非法（需匹配 MYCHAT_(MODEL|TPL|SETTING|MCP)_[A-Z0-9_]+ 且 ≤64 字符）",
                        )
                    })?,
                    Some(Value::String(s)) => VaultKind::parse(s)
                        .ok_or_else(|| HostRpcError::arguments_invalid("k 取值非法"))?,
                    Some(_) => return Err(HostRpcError::arguments_invalid("k 必须是字符串")),
                };
                vault.set(r, value, kind, None).map_err(|e| vault_err(&e))?;
                Ok(json!({}))
            }
            "vault.unset" => {
                let r = str_arg(params, "ref")?;
                vault.unset(r).map_err(|e| vault_err(&e))?;
                Ok(json!({}))
            }
            "vault.list" => {
                let list = vault.list().map_err(|e| vault_err(&e))?;
                serde_json::to_value(list)
                    .map_err(|e| vault_err(&crate::secrets::VaultError::Io(e.to_string())))
            }
            "vault.record.get" => {
                let key = str_arg(params, "key")?;
                let value = vault.record_get(key).map_err(|e| vault_err(&e))?;
                Ok(json!({ "value": value }))
            }
            "vault.record.list" => {
                let keys = vault.record_list().map_err(|e| vault_err(&e))?;
                let items: Vec<Value> = keys.into_iter().map(|k| json!({ "key": k })).collect();
                Ok(Value::Array(items))
            }
            "vault.record.put" => {
                let key = str_arg(params, "key")?;
                let value = str_arg(params, "value")?;
                vault.record_put(key, value).map_err(|e| vault_err(&e))?;
                Ok(json!({}))
            }
            "vault.record.delete" => {
                let key = str_arg(params, "key")?;
                vault.record_delete(key).map_err(|e| vault_err(&e))?;
                Ok(json!({}))
            }
            other => Err(HostRpcError::new(
                "rpc/method-not-found",
                format!("未知的 vault 方法: {other}"),
            )),
        }
    }
}

impl VaultHandler for VaultRpcHandler {
    fn handle(&self, method: &str, params: &Value) -> Result<Value, HostRpcError> {
        self.handle_request(method, params)
    }
}

/// W3 骨架名（supervisor/gateway 引用它）。W4-A 起委派给真实 [`VaultRpcHandler::production`]；
/// 网关未初始化时仍回 `vault/unavailable`。
#[derive(Debug, Default)]
pub struct PendingVaultHandler;

impl VaultHandler for PendingVaultHandler {
    fn handle(&self, method: &str, params: &Value) -> Result<Value, HostRpcError> {
        VaultRpcHandler::production()?.handle_request(method, params)
    }
}

// ── host.call 真实处理器（W4-A）──────────────────────────────

/// 把异步命令放到独立 std 线程、用全局运行时 `block_on` 驱动并等待结果。
///
/// 不能在 supervisor 的 tokio worker 线程里直接 `block_on`（会 panic："Cannot start a runtime
/// from within a runtime"）；独立线程没有 runtime 上下文，安全。
fn block_in_thread<F, T>(fut: F) -> Result<T, HostRpcError>
where
    F: std::future::Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    std::thread::Builder::new()
        .name("mychat-hostcall".to_string())
        .spawn(move || tauri::async_runtime::block_on(fut))
        .map_err(|e| HostRpcError::new("host/failed", format!("启动 host.call 线程失败: {e}")))?
        .join()
        .map_err(|_| HostRpcError::new("host/failed", "host.call 执行线程异常退出"))
}

fn command_err(function: &str, msg: String) -> HostRpcError {
    HostRpcError::new("host/failed", format!("{function}: {msg}"))
}

/// 无返回值的命令结果（`Result<(), String>`）→ `Ok(null)` / `host/failed`。
fn finish_unit(function: &str, res: Result<(), String>) -> Result<Value, HostRpcError> {
    res.map(|()| Value::Null)
        .map_err(|e| command_err(function, e))
}

fn parse_json_value(function: &str, raw: Result<String, String>) -> Result<Value, HostRpcError> {
    let text = raw.map_err(|e| command_err(function, e))?;
    serde_json::from_str(&text)
        .map_err(|e| command_err(function, format!("返回值不是合法 JSON: {e}")))
}

/// `host.call` 白名单函数 → 现有命令语义（FREEZE §3.2）：
///
/// | fn | params | 语义（= 现有 Tauri 命令） |
/// |---|---|---|
/// | `components.status` | `{}` | `ops::components_status`（JSON 数组） |
/// | `components.install` | `{id,url,sha256}` | `ops::install_component` |
/// | `components.start` | `{component:'llama',config:{serverPath,modelPath,ctxSize?,nGpuLayers?,port?,extraArgs?}}` / `{component:'sdcpp',config:{modelPath,serverPath?,port?,extraArgs?}}`（config 为 camelCase 的 LlamaConfig / SdConfig） | `llama_start` / `sd_start` |
/// | `components.stop` | `{component:'llama'|'sdcpp'|'whisper'}` | `llama_stop` / `sd_stop` / whisper 无进程（no-op） |
/// | `voice.transcribe` | `{audioPath}` | `whisper_transcribe` → 文本 |
/// | `tts.speak` | `{text,rate?,volume?,voice?}` | `host_tts_speak`（Windows SAPI） |
/// | `notify` | `{title,body}` | `host_notify_send` |
/// | `llama.status` | `{}` | `llama_status` |
/// | `sd.status` | `{}` | `sd_status` |
pub struct HostCallRpcHandler {
    app: Option<tauri::AppHandle>,
}

impl fmt::Debug for HostCallRpcHandler {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HostCallRpcHandler")
            .field("has_app", &self.app.is_some())
            .finish()
    }
}

impl HostCallRpcHandler {
    /// 以指定 `AppHandle` 构造（生产）。
    #[must_use]
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app: Some(app) }
    }

    /// 无宿主（单测参数校验用）：凡需要 `AppHandle`/`State` 的函数一律 `host/unavailable`。
    #[must_use]
    #[allow(dead_code)] // 单测使用
    pub fn headless() -> Self {
        Self { app: None }
    }

    /// 生产路径：从全局网关取 `AppHandle`；取不到 → `host/unavailable`。
    fn from_global() -> Result<Self, HostRpcError> {
        let app = crate::gateway::global()
            .and_then(|gw| gw.app.get().cloned())
            .ok_or_else(|| {
                HostRpcError::new(
                    "host/unavailable",
                    "宿主 AppHandle 尚未就绪（host.call 不可用）",
                )
            })?;
        Ok(Self::new(app))
    }

    fn app(&self) -> Result<&tauri::AppHandle, HostRpcError> {
        self.app.as_ref().ok_or_else(|| {
            HostRpcError::new(
                "host/unavailable",
                "宿主 AppHandle 尚未就绪（host.call 不可用）",
            )
        })
    }

    /// 解析并执行一个白名单函数。参数先校验（不依赖宿主），再取宿主执行。
    ///
    /// # Errors
    /// `rpc/arguments-invalid`（参数形状/类型不对）、`host/unavailable`（无宿主）、
    /// `host/unsupported`（组件不支持该动作）、`host/failed`（命令自身失败）。
    pub fn call_request(&self, function: &str, params: &Value) -> Result<Value, HostRpcError> {
        // 字符串化后移入各异步块（异步命令需要静态生命周期捕获）。
        let fname = function.to_string();
        match function {
            "components.status" => {
                let app = self.app()?.clone();
                parse_json_value(&fname, crate::commands::ops::components_status(app))
            }
            "components.install" => {
                let id = str_arg(params, "id")?.to_string();
                let url = str_arg(params, "url")?.to_string();
                let sha256 = str_arg(params, "sha256")?.to_string();
                let app = self.app()?.clone();
                block_in_thread(async move {
                    let res = crate::commands::ops::install_component(id, url, sha256, app).await;
                    parse_json_value(&fname, res)
                })?
            }
            "components.start" => {
                let component = str_arg(params, "component")?;
                let config = params.get("config").cloned().unwrap_or(Value::Null);
                match component {
                    "llama" => {
                        let cfg: crate::commands::llama::LlamaConfig =
                            serde_json::from_value(config).map_err(|e| {
                                HostRpcError::arguments_invalid(format!(
                                    "components.start(llama) 需要 config{{serverPath,modelPath,…}}: {e}"
                                ))
                            })?;
                        let app = self.app()?.clone();
                        block_in_thread(async move {
                            use tauri::Manager as _;
                            let state = app.state::<crate::commands::llama::LlamaState>();
                            let res = crate::commands::llama::llama_start(state, cfg).await;
                            finish_json(&fname, res.map(serde_json::to_value))
                        })?
                    }
                    "sdcpp" => {
                        let cfg: crate::commands::sdcpp::SdConfig = serde_json::from_value(config)
                            .map_err(|e| {
                                HostRpcError::arguments_invalid(format!(
                                    "components.start(sdcpp) 需要 config{{modelPath,…}}: {e}"
                                ))
                            })?;
                        let app = self.app()?.clone();
                        block_in_thread(async move {
                            use tauri::Manager as _;
                            let state = app.state::<crate::commands::sdcpp::SdState>();
                            let res =
                                crate::commands::sdcpp::sd_start(app.clone(), cfg, state).await;
                            finish_json(&fname, res.map(serde_json::to_value))
                        })?
                    }
                    "whisper" => Err(HostRpcError::new(
                        "host/unsupported",
                        "whisper 无启动动作（转写请用 voice.transcribe）",
                    )),
                    other => Err(HostRpcError::arguments_invalid(format!(
                        "components.start.component 非法: {other}"
                    ))),
                }
            }
            "components.stop" => {
                let component = str_arg(params, "component")?;
                match component {
                    "llama" => {
                        let app = self.app()?.clone();
                        block_in_thread(async move {
                            use tauri::Manager as _;
                            let state = app.state::<crate::commands::llama::LlamaState>();
                            let res = crate::commands::llama::llama_stop(state).await;
                            finish_unit(&fname, res)
                        })?
                    }
                    "sdcpp" => {
                        let app = self.app()?.clone();
                        block_in_thread(async move {
                            use tauri::Manager as _;
                            let state = app.state::<crate::commands::sdcpp::SdState>();
                            let res = crate::commands::sdcpp::sd_stop(state).await;
                            finish_unit(&fname, res)
                        })?
                    }
                    "whisper" => Ok(Value::Null),
                    other => Err(HostRpcError::arguments_invalid(format!(
                        "components.stop.component 非法: {other}"
                    ))),
                }
            }
            "voice.transcribe" => {
                let audio_path = match params.get("audioPath").and_then(Value::as_str) {
                    Some(p) => p.to_string(),
                    None => str_arg(params, "audio_path")?.to_string(),
                };
                let app = self.app()?.clone();
                block_in_thread(async move {
                    let res = crate::commands::whisper::whisper_transcribe(app, audio_path).await;
                    res.map(Value::String).map_err(|e| command_err(&fname, e))
                })?
            }
            "tts.speak" => {
                let text = str_arg(params, "text")?.to_string();
                let rate = opt_i32(params, "rate")?;
                let volume = opt_i32(params, "volume")?;
                let voice = match params.get("voice") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) => Some(s.clone()),
                    Some(_) => return Err(HostRpcError::arguments_invalid("voice 必须是字符串")),
                };
                let _ = self.app()?;
                block_in_thread(async move {
                    let res = crate::host::system::host_tts_speak(text, rate, volume, voice).await;
                    finish_unit(&fname, res)
                })?
            }
            "notify" => {
                let title = str_arg(params, "title")?.to_string();
                let body = str_arg(params, "body")?.to_string();
                let _ = self.app()?;
                let res = crate::host::system::host_notify_send(title, body);
                finish_unit(&fname, res)
            }
            "llama.status" => {
                let app = self.app()?.clone();
                block_in_thread(async move {
                    use tauri::Manager as _;
                    let state = app.state::<crate::commands::llama::LlamaState>();
                    let res = crate::commands::llama::llama_status(state).await;
                    finish_json(&fname, res.map(serde_json::to_value))
                })?
            }
            "sd.status" => {
                let app = self.app()?.clone();
                block_in_thread(async move {
                    use tauri::Manager as _;
                    let state = app.state::<crate::commands::sdcpp::SdState>();
                    let res = crate::commands::sdcpp::sd_status(state).await;
                    finish_json(&fname, res.map(serde_json::to_value))
                })?
            }
            other => Err(HostRpcError::new(
                "host/forbidden",
                format!("host.call 不在白名单: {other}"),
            )),
        }
    }
}

impl HostCallHandler for HostCallRpcHandler {
    fn call(&self, function: &str, params: &Value) -> Result<Value, HostRpcError> {
        self.call_request(function, params)
    }
}

fn opt_i32(params: &Value, key: &str) -> Result<Option<i32>, HostRpcError> {
    match params.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let n = v
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .ok_or_else(|| HostRpcError::arguments_invalid(format!("{key} 必须是整数")))?;
            Ok(Some(n))
        }
    }
}

/// 把命令结果（`Result<T, String>`，`T: Serialize`）归一成 `Result<Value, HostRpcError>`。
fn finish_json<T: Serialize>(
    function: &str,
    res: Result<Result<T, serde_json::Error>, String>,
) -> Result<Value, HostRpcError> {
    match res {
        Ok(Ok(v)) => serde_json::to_value(v).map_err(|e| command_err(function, e.to_string())),
        Ok(Err(e)) => Err(command_err(function, e.to_string())),
        Err(e) => Err(command_err(function, e)),
    }
}

/// W3 骨架名（supervisor 引用它）。W4-A 起委派给真实 [`HostCallRpcHandler`]（生产取全局网关的
/// `AppHandle`）；网关/宿主未就绪时回 `host/unavailable`。
#[derive(Debug, Default)]
pub struct PendingHostCallHandler;

impl HostCallHandler for PendingHostCallHandler {
    fn call(&self, function: &str, params: &Value) -> Result<Value, HostRpcError> {
        HostCallRpcHandler::from_global()?.call_request(function, params)
    }
}

// ── kernel.configChanged：overlay CLI + 重启（R19）────────────

/// `kernel-overlay` 预启动编译器的调用规格（R19）：
/// `node.exe <cli.js> --home <DSH_HOME> --data-root <v6>`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverlayCliSpec {
    /// 解释器/可执行文件（生产 = `kernel\node\node.exe`）。
    pub program: PathBuf,
    /// 编译器入口（生产 = `kernel\app\node_modules\@mychat\kernel-overlay\lib\cli.js`）。
    pub cli: PathBuf,
    /// cli 之后的参数（`--home <dsh_home> --data-root <v6_root>`）。
    pub args_after_cli: Vec<String>,
    /// 超时（[`OVERLAY_CLI_TIMEOUT`] = 10s）。
    pub timeout: Duration,
}

#[allow(dead_code)] // 生产路径走 gateway::GatewayConfigHandler；本组类型供直连/单测
impl OverlayCliSpec {
    /// 生产规格（W5-A 未就位时 `cli` 不存在 → 编译时跳过）。
    #[must_use]
    pub fn production(resource_dir: &Path) -> Self {
        let paths = crate::paths::default_paths();
        Self::for_paths(resource_dir, &paths)
    }

    /// 以给定资源目录与数据根构造（单测可注入临时路径）。
    #[must_use]
    pub fn for_paths(resource_dir: &Path, paths: &crate::paths::Paths) -> Self {
        Self {
            program: crate::paths::kernel_node_exe(resource_dir),
            cli: crate::paths::kernel_overlay_cli(resource_dir),
            args_after_cli: vec![
                "--home".to_string(),
                paths.dsh_home().to_string_lossy().into_owned(),
                "--data-root".to_string(),
                paths.v6_root.to_string_lossy().into_owned(),
            ],
            timeout: OVERLAY_CLI_TIMEOUT,
        }
    }
}

/// `kernel-overlay` CLI 运行结果。
#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(dead_code)] // 见 OverlayCliSpec 注释
pub enum OverlayCliOutcome {
    /// 退出码 0。
    Compiled,
    /// 编译器未就位（cli 文件不存在）→ 跳过（不阻断）。
    Skipped(String),
    /// 启动失败 / 非 0 退出 / 超时。
    Failed(String),
}

/// 运行 kernel-overlay 编译器（同步，带超时）。只判定退出码；stdout/stderr 丢弃（不落日志，
/// 避免把配置内容写进日志）。
#[allow(dead_code)] // 见 OverlayCliSpec 注释
pub fn run_overlay_cli(spec: &OverlayCliSpec) -> OverlayCliOutcome {
    if !spec.cli.is_file() {
        return OverlayCliOutcome::Skipped(format!(
            "kernel-overlay 未就位: {}",
            spec.cli.display()
        ));
    }
    if !spec.program.is_file() {
        return OverlayCliOutcome::Failed(format!("解释器缺失: {}", spec.program.display()));
    }
    let mut cmd = std::process::Command::new(&spec.program);
    cmd.arg(&spec.cli).args(&spec.args_after_cli);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    crate::platform::hide_console_std(&mut cmd);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return OverlayCliOutcome::Failed(format!("启动 overlay 编译器失败: {e}")),
    };
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return if status.success() {
                    OverlayCliOutcome::Compiled
                } else {
                    OverlayCliOutcome::Failed(format!("overlay 编译器退出码 {status}"))
                };
            }
            Ok(None) => {
                if started.elapsed() >= spec.timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return OverlayCliOutcome::Failed(format!(
                        "overlay 编译器超时（{}s）",
                        spec.timeout.as_secs()
                    ));
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return OverlayCliOutcome::Failed(format!("等待 overlay 编译器失败: {e}"));
            }
        }
    }
}

/// 重启回调（生产 = `gateway::restart` / 测试注入）。
pub type RestartFn = Arc<dyn Fn(&str) -> bool + Send + Sync>;

/// `kernel.configChanged` 的直接处理器：跑 overlay CLI（未就位跳过并 warn）→ 调重启回调。
///
/// 说明：生产 supervisor 用的是 `gateway::GatewayConfigHandler`（投递 `Restart`，`spawn_sidecar`
/// 在重启前自动跑 `run_overlay_compiler`，语义等价且带 `kernel_info.error` 回传）；本类型用于
/// 无网关场景/单测验证「先编译 overlay，再重启」的顺序。
#[allow(dead_code)] // 生产走 GatewayConfigHandler；此处供直连与单测
pub struct OverlayConfigChangedHandler {
    pub overlay: Option<OverlayCliSpec>,
    pub restart: Option<RestartFn>,
}

impl ConfigChangedHandler for OverlayConfigChangedHandler {
    fn on_config_changed(&self, reason: &str) -> Result<Value, HostRpcError> {
        let overlay_state = match &self.overlay {
            None => {
                crate::logging::log_error(&format!(
                    "KERNEL: configChanged reason={reason}（kernel-overlay 未配置，跳过重编译）"
                ));
                "not-configured"
            }
            Some(spec) => match run_overlay_cli(spec) {
                OverlayCliOutcome::Compiled => {
                    crate::logging::log_error(&format!(
                        "KERNEL: configChanged reason={reason} overlay=compiled"
                    ));
                    "compiled"
                }
                OverlayCliOutcome::Skipped(why) => {
                    crate::logging::log_error(&format!(
                        "KERNEL: configChanged reason={reason} overlay 跳过（W5-A kernel-overlay 未就位）: {why}"
                    ));
                    "skipped"
                }
                OverlayCliOutcome::Failed(why) => {
                    crate::logging::log_error(&format!(
                        "KERNEL: configChanged reason={reason} overlay 编译失败（沿用已有 overlay）: {why}"
                    ));
                    "failed"
                }
            },
        };
        if let Some(restart) = &self.restart {
            let ok = restart(&format!("config:{reason}:{overlay_state}"));
            if !ok {
                crate::logging::log_error(&format!(
                    "KERNEL: configChanged reason={reason} 重启请求未送达（监管器未运行）"
                ));
            }
        }
        // FREEZE §3.2：返回 `{}`（异步：重编译 overlay→重启 sidecar）。
        Ok(json!({}))
    }
}

/// W3 默认 configChanged 处理器：只记日志（测试/无网关场景）。
#[derive(Debug, Default)]
pub struct NoopConfigChangedHandler;

impl ConfigChangedHandler for NoopConfigChangedHandler {
    fn on_config_changed(&self, reason: &str) -> Result<Value, HostRpcError> {
        crate::logging::log_error(&format!(
            "KERNEL: configChanged reason={reason}（无网关处理器，忽略）"
        ));
        Ok(json!({}))
    }
}

// ── 路由 ──────────────────────────────────────────────────────

/// 永远不可用的 vault 处理器（[`HostRpcRouter::stub`] 用；保证单测确定性，不依赖全局网关）。
#[derive(Debug, Default)]
struct UnavailableVault;

impl VaultHandler for UnavailableVault {
    fn handle(&self, _method: &str, _params: &Value) -> Result<Value, HostRpcError> {
        Err(HostRpcError::new(
            "vault/unavailable",
            "vault 处理器未接入（stub 路由）",
        ))
    }
}

/// 永远不可用的 host.call 处理器（[`HostRpcRouter::stub`] 用）。
#[derive(Debug, Default)]
struct UnavailableHostCall;

impl HostCallHandler for UnavailableHostCall {
    fn call(&self, function: &str, _params: &Value) -> Result<Value, HostRpcError> {
        Err(HostRpcError::new(
            "host/unavailable",
            format!("host.call 处理器未接入（stub 路由）: {function}"),
        ))
    }
}

/// 请求路由：按方法名分发到三个处理器 trait。
pub struct HostRpcRouter {
    pub vault: Arc<dyn VaultHandler>,
    pub config_changed: Arc<dyn ConfigChangedHandler>,
    pub host_call: Arc<dyn HostCallHandler>,
}

impl HostRpcRouter {
    #[must_use]
    pub fn new(
        vault: Arc<dyn VaultHandler>,
        config_changed: Arc<dyn ConfigChangedHandler>,
        host_call: Arc<dyn HostCallHandler>,
    ) -> Self {
        Self {
            vault,
            config_changed,
            host_call,
        }
    }

    /// 固定返回 `vault/unavailable` / `host/unavailable` 的路由（单测用，不触碰全局网关）。
    #[must_use]
    #[allow(dead_code)] // 单测/无网关场景使用
    pub fn stub() -> Self {
        Self::new(
            Arc::new(UnavailableVault),
            Arc::new(NoopConfigChangedHandler),
            Arc::new(UnavailableHostCall),
        )
    }

    /// 路由一条 sidecar 请求，返回待写回 stdin 的响应。
    #[must_use]
    pub fn route(&self, req: &HostRpcRequest) -> HostRpcResponse {
        let result = self.dispatch(&req.method, &req.params);
        match result {
            Ok(value) => HostRpcResponse::ok(&req.id, value),
            Err(error) => HostRpcResponse::err(&req.id, error),
        }
    }

    /// 分发核心（也便于单测直接调用）。
    pub fn dispatch(&self, method: &str, params: &Value) -> Result<Value, HostRpcError> {
        if VAULT_METHODS.contains(&method) {
            return self.vault.handle(method, params);
        }
        match method {
            "kernel.configChanged" => {
                let reason = params
                    .get("reason")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if !CONFIG_CHANGED_REASONS.contains(&reason) {
                    return Err(HostRpcError::new(
                        "rpc/arguments-invalid",
                        "kernel.configChanged.reason 只能是 providers | mcp | plugins",
                    ));
                }
                self.config_changed.on_config_changed(reason)
            }
            "host.call" => {
                let function = params.get("fn").and_then(Value::as_str).ok_or_else(|| {
                    HostRpcError::new("rpc/arguments-invalid", "host.call 缺少 fn")
                })?;
                check_host_call_allowed(function)?;
                let inner = params.get("params").cloned().unwrap_or(Value::Null);
                self.host_call.call(function, &inner)
            }
            other => Err(HostRpcError::new(
                "rpc/method-not-found",
                format!("未知的 sidecar→Rust 方法: {other}"),
            )),
        }
    }
}

/// Rust→sidecar 请求的待决表（例如 `kernel.stopping`）。
#[derive(Default)]
pub struct PendingRequests {
    inner: Mutex<HashMap<String, tokio::sync::oneshot::Sender<Result<Value, HostRpcError>>>>,
    next: AtomicU64,
}

#[allow(dead_code)] // register/len/is_empty 供 Rust→sidecar 请求（kernel.stopping 等）与单测使用
impl PendingRequests {
    /// 登记一个待决请求，返回 `(id, 接收端)`。
    pub fn register(
        &self,
    ) -> (
        String,
        tokio::sync::oneshot::Receiver<Result<Value, HostRpcError>>,
    ) {
        let id = format!("r{}", self.next.fetch_add(1, Ordering::SeqCst) + 1);
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(id.clone(), tx);
        (id, rx)
    }

    /// 收到 `mychat-res` 时完成对应待决请求；返回是否命中。
    pub fn complete(&self, resp: &HostRpcResponse) -> bool {
        let Some(tx) = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&resp.id)
        else {
            return false;
        };
        let outcome = if resp.ok {
            Ok(resp.result.clone())
        } else {
            Err(resp
                .error
                .clone()
                .unwrap_or_else(|| HostRpcError::new("rpc/unknown", "sidecar 返回了空错误")))
        };
        // 接收端可能已被 drop（超时），忽略发送失败。
        let _ = tx.send(outcome);
        true
    }

    /// 待决数量（测试/诊断用）。
    #[must_use]
    pub fn len(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn req(id: &str, method: &str, params: Value) -> HostRpcRequest {
        HostRpcRequest {
            id: id.to_string(),
            method: method.to_string(),
            params,
        }
    }

    fn temp_vault(tag: &str) -> (PathBuf, Arc<Vault>) {
        let dir = std::env::temp_dir().join(format!(
            "my-chat-hostrpc-test-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let vault = crate::secrets::vault_for_path(&dir.join("v6/secrets/vault.json"));
        (dir, vault)
    }

    fn router_with_vault(vault: Arc<Vault>) -> HostRpcRouter {
        HostRpcRouter::new(
            Arc::new(VaultRpcHandler::new(vault)),
            Arc::new(NoopConfigChangedHandler),
            Arc::new(HostCallRpcHandler::headless()),
        )
    }

    #[test]
    fn classify_ready_line() {
        let line = format!(
            "{} {{\"protocol\":1,\"origin\":\"http://127.0.0.1:49265\",\"token\":\"abc\",\"pid\":42,\"kernel\":\"0.4.0-rc.2\",\"profile\":\"mychat\",\"home\":\"H\",\"generation\":\"1\"}}\r\n",
            READY_PREFIX.trim_end()
        );
        match classify_stdout_line(&line) {
            StdoutLine::Ready(payload) => {
                let info = parse_ready(&payload).expect("应解析成功");
                assert_eq!(info.protocol, 1);
                assert_eq!(parse_loopback_origin(&info.origin), Some(49265));
                assert_eq!(info.kernel.as_deref(), Some("0.4.0-rc.2"));
                assert_eq!(info.generation.as_deref(), Some("1"));
            }
            other => panic!("应识别为 Ready: {other:?}"),
        }
    }

    #[test]
    fn ready_debug_redacts_token() {
        let info = ReadyInfo {
            protocol: 1,
            origin: "http://127.0.0.1:1".into(),
            token: "SUPER-SECRET-TOKEN".into(),
            pid: None,
            kernel: None,
            profile: None,
            home: None,
            generation: None,
        };
        let shown = format!("{info:?}");
        assert!(!shown.contains("SUPER-SECRET-TOKEN"), "{shown}");
        assert!(shown.contains("<redacted>"));
    }

    #[test]
    fn parse_ready_rejects_bad_protocol_origin_token() {
        assert!(
            parse_ready(r#"{"protocol":2,"origin":"http://127.0.0.1:1","token":"t"}"#).is_err()
        );
        assert!(parse_ready(r#"{"protocol":1,"origin":"http://10.0.0.1:1","token":"t"}"#).is_err());
        assert!(
            parse_ready(r#"{"protocol":1,"origin":"https://127.0.0.1:1","token":"t"}"#).is_err()
        );
        assert!(
            parse_ready(r#"{"protocol":1,"origin":"http://127.0.0.1:0","token":"t"}"#).is_err()
        );
        assert!(parse_ready(r#"{"protocol":1,"origin":"http://127.0.0.1:1","token":""}"#).is_err());
        assert!(parse_ready("not json").is_err());
    }

    #[test]
    fn classify_other_protocol_lines_and_junk() {
        assert_eq!(
            classify_stdout_line("hello log"),
            StdoutLine::Other("hello log".into())
        );
        match classify_stdout_line(&format!(
            "{} {{\"id\":\"7\",\"method\":\"vault.list\"}}",
            REQ_PREFIX.trim_end()
        )) {
            StdoutLine::Request(r) => {
                assert_eq!(r.id, "7");
                assert_eq!(r.method, "vault.list");
                assert_eq!(r.params, Value::Null);
            }
            other => panic!("应为 Request: {other:?}"),
        }
        assert!(matches!(
            classify_stdout_line(&format!("{} not-json", REQ_PREFIX.trim_end())),
            StdoutLine::Malformed(_)
        ));
        assert!(matches!(
            classify_stdout_line(&format!("{} not-json", RES_PREFIX.trim_end())),
            StdoutLine::Malformed(_)
        ));
        assert!(matches!(
            classify_stdout_line(&format!("{} not-json", EVENT_PREFIX.trim_end())),
            StdoutLine::Malformed(_)
        ));
        match classify_stdout_line(&format!(
            "{} {{\"name\":\"kernel.configChanged\",\"payload\":{{\"reason\":\"mcp\"}}}}",
            EVENT_PREFIX.trim_end()
        )) {
            StdoutLine::Event(e) => assert_eq!(e.name, "kernel.configChanged"),
            other => panic!("应为 Event: {other:?}"),
        }
    }

    #[test]
    fn response_serialization_matches_protocol_shape() {
        let ok = HostRpcResponse::ok("1", json!({"value": 1}));
        assert_eq!(
            serde_json::to_string(&ok).unwrap(),
            r#"{"id":"1","ok":true,"result":{"value":1}}"#
        );
        let err = HostRpcResponse::err("2", HostRpcError::new("host/forbidden", "x"));
        assert_eq!(
            serde_json::to_string(&err).unwrap(),
            r#"{"id":"2","ok":false,"error":{"code":"host/forbidden","message":"x"}}"#
        );
        let empty_ok = HostRpcResponse::ok("3", Value::Null);
        assert_eq!(
            serde_json::to_string(&empty_ok).unwrap(),
            r#"{"id":"3","ok":true}"#
        );
    }

    #[test]
    fn stub_router_returns_unavailable_for_whitelisted_vault_and_host_call() {
        let router = HostRpcRouter::stub();
        let r = router.route(&req(
            "1",
            "vault.resolve",
            json!({"ref": "MYCHAT_MODEL_OPENAI"}),
        ));
        assert!(!r.ok);
        assert_eq!(r.error.expect("有 error").code, "vault/unavailable");
        let r = router.route(&req(
            "2",
            "host.call",
            json!({"fn": "llama.status", "params": {}}),
        ));
        assert!(!r.ok);
        assert_eq!(r.error.expect("有 error").code, "host/unavailable");
    }

    #[test]
    fn host_call_rejects_non_whitelisted_fn_with_host_forbidden() {
        let router = HostRpcRouter::stub();
        let r = router.route(&req(
            "1",
            "host.call",
            json!({"fn": "fs.readFile", "params": {}}),
        ));
        assert!(!r.ok);
        let e = r.error.expect("有 error");
        assert_eq!(e.code, "host/forbidden");
        assert!(e.message.contains("fs.readFile"));
        // 缺 fn → arguments-invalid
        let r = router.route(&req("2", "host.call", json!({})));
        assert_eq!(r.error.expect("有 error").code, "rpc/arguments-invalid");
    }

    #[test]
    fn unknown_method_and_bad_config_reason_are_rejected() {
        let router = HostRpcRouter::stub();
        let r = router.route(&req("1", "vault.deleteEverything", json!({})));
        assert_eq!(r.error.expect("有 error").code, "rpc/method-not-found");
        let r = router.route(&req("2", "kernel.configChanged", json!({"reason": "evil"})));
        assert_eq!(r.error.expect("有 error").code, "rpc/arguments-invalid");
        // 合法 reason：默认 no-op 处理器回 ok {}
        let r = router.route(&req(
            "3",
            "kernel.configChanged",
            json!({"reason": "providers"}),
        ));
        assert!(r.ok);
        assert_eq!(r.result, json!({}));
    }

    struct EchoVault;
    impl VaultHandler for EchoVault {
        fn handle(&self, method: &str, params: &Value) -> Result<Value, HostRpcError> {
            Ok(json!({"method": method, "ref": params.get("ref")}))
        }
    }

    struct RecordingHostCall;
    impl HostCallHandler for RecordingHostCall {
        fn call(&self, function: &str, params: &Value) -> Result<Value, HostRpcError> {
            Ok(json!({"fn": function, "params": params}))
        }
    }

    #[test]
    fn custom_handlers_receive_routed_calls() {
        let router = HostRpcRouter::new(
            Arc::new(EchoVault),
            Arc::new(NoopConfigChangedHandler),
            Arc::new(RecordingHostCall),
        );
        let r = router.route(&req("a", "vault.record.get", json!({"key": "k"})));
        assert!(r.ok);
        assert_eq!(r.result, json!({"method": "vault.record.get", "ref": null}));
        let r = router.route(&req(
            "b",
            "host.call",
            json!({"fn": "tts.speak", "params": {"text": "hi"}}),
        ));
        assert!(r.ok);
        assert_eq!(
            r.result,
            json!({"fn": "tts.speak", "params": {"text": "hi"}})
        );
    }

    #[test]
    fn whitelist_contents_are_frozen() {
        assert_eq!(HOST_CALL_WHITELIST.len(), 9);
        assert_eq!(VAULT_METHODS.len(), 9);
        assert!(check_host_call_allowed("components.install").is_ok());
        assert_eq!(
            check_host_call_allowed("components.delete")
                .unwrap_err()
                .code,
            "host/forbidden"
        );
    }

    #[tokio::test]
    async fn pending_requests_complete_by_id() {
        let pending = PendingRequests::default();
        let (id, rx) = pending.register();
        assert_eq!(pending.len(), 1);
        let resp: HostRpcResponse = serde_json::from_str(&format!(
            r#"{{"id":"{id}","ok":true,"result":{{"pong":1}}}}"#
        ))
        .unwrap();
        assert!(pending.complete(&resp));
        assert!(pending.is_empty());
        assert_eq!(rx.await.expect("收到").expect("ok"), json!({"pong": 1}));

        let (id, rx) = pending.register();
        let resp = HostRpcResponse::err(&id, HostRpcError::new("e", "boom"));
        assert!(pending.complete(&resp));
        assert_eq!(rx.await.expect("收到").unwrap_err().code, "e");
        assert!(!pending.complete(&HostRpcResponse::ok("nope", Value::Null)));
    }

    #[test]
    fn encode_line_roundtrips() {
        let line = encode_line(REQ_PREFIX, &req("9", "kernel.stopping", json!({})));
        assert!(line.starts_with(REQ_PREFIX));
        assert!(!line.contains('\n'));
        let parsed: HostRpcRequest =
            serde_json::from_str(line.strip_prefix(REQ_PREFIX).unwrap()).unwrap();
        assert_eq!(parsed.method, "kernel.stopping");
    }

    // ── W4-A：vault.* 全接口 ─────────────────────────────────

    #[cfg(windows)]
    #[test]
    fn vault_rpc_covers_all_nine_methods_through_the_router() {
        let (dir, vault) = temp_vault("all9");
        let router = router_with_vault(vault);
        let call = |id: &str, method: &str, params: Value| router.route(&req(id, method, params));

        // resolve 缺失 → {value:null}
        let r = call("1", "vault.resolve", json!({"ref": "MYCHAT_MODEL_OPENAI"}));
        assert!(r.ok, "{r:?}");
        assert_eq!(r.result, json!({"value": null}));
        // describe 缺失 → {configured:false}
        let r = call("2", "vault.describe", json!({"ref": "MYCHAT_MODEL_OPENAI"}));
        assert_eq!(r.result, json!({"configured": false}));
        // set（ref 推断 kind = model-key）
        let r = call(
            "3",
            "vault.set",
            json!({"ref": "MYCHAT_MODEL_ANTHROPIC", "value": "sk-ant-rpc-0123456789"}),
        );
        assert!(r.ok, "{r:?}");
        assert_eq!(r.result, json!({}));
        // resolve 命中
        let r = call(
            "4",
            "vault.resolve",
            json!({"ref": "MYCHAT_MODEL_ANTHROPIC"}),
        );
        assert_eq!(r.result, json!({"value": "sk-ant-rpc-0123456789"}));
        // describe → configured + masked（末 4 位）
        let r = call(
            "5",
            "vault.describe",
            json!({"ref": "MYCHAT_MODEL_ANTHROPIC"}),
        );
        assert_eq!(r.result, json!({"configured": true, "masked": "••••6789"}));
        // set 带显式 k（route-key）
        let r = call(
            "6",
            "vault.set",
            json!({"ref": "MYCHAT_MODEL_QWEN_DASHSCOPE", "value": "sk-qwen-abcdefgh", "k": "route-key"}),
        );
        assert!(r.ok, "{r:?}");
        // list → [{ref,k}]
        let r = call("7", "vault.list", json!({}));
        assert_eq!(
            r.result,
            json!([
                {"ref": "MYCHAT_MODEL_ANTHROPIC", "k": "model-key"},
                {"ref": "MYCHAT_MODEL_QWEN_DASHSCOPE", "k": "route-key"}
            ])
        );
        // unset
        let r = call("8", "vault.unset", json!({"ref": "MYCHAT_MODEL_ANTHROPIC"}));
        assert!(r.ok);
        let r = call("9", "vault.list", json!({}));
        assert_eq!(
            r.result,
            json!([{"ref": "MYCHAT_MODEL_QWEN_DASHSCOPE", "k": "route-key"}])
        );

        // records：put / get / list / delete
        let r = call("10", "vault.record.list", json!({}));
        assert_eq!(r.result, json!([]));
        let r = call("11", "vault.record.get", json!({"key": "k1"}));
        assert_eq!(r.result, json!({"value": null}));
        let payload = r#"{"kind":"secret","value":"record-body-xyz"}"#;
        let r = call(
            "12",
            "vault.record.put",
            json!({"key": "k1", "value": payload}),
        );
        assert!(r.ok, "{r:?}");
        assert_eq!(r.result, json!({}));
        let r = call("13", "vault.record.get", json!({"key": "k1"}));
        assert_eq!(r.result, json!({"value": payload}));
        let r = call("14", "vault.record.list", json!({}));
        assert_eq!(r.result, json!([{"key": "k1"}]));
        let r = call("15", "vault.record.delete", json!({"key": "k1"}));
        assert!(r.ok);
        let r = call("16", "vault.record.list", json!({}));
        assert_eq!(r.result, json!([]));

        // 响应序列化里不能出现明文
        let raw = std::fs::read_to_string(dir.join("v6/secrets/vault.json")).unwrap();
        assert!(!raw.contains("sk-ant-rpc"), "vault.json 不得含明文");
        assert!(!raw.contains("record-body-xyz"), "records 不得明文落盘");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_rpc_argument_and_ref_errors_never_echo_values() {
        let (dir, vault) = temp_vault("errors");
        let router = router_with_vault(vault);
        // 非法引用名 → vault/invalid-ref（即使带 value 也不回显）
        let r = router.route(&req(
            "1",
            "vault.set",
            json!({"ref": "OPENAI_API_KEY", "value": "sk-must-not-appear-123"}),
        ));
        let e = r.error.expect("有 error");
        assert_eq!(e.code, "vault/invalid-ref");
        assert!(
            !e.message.contains("sk-must-not-appear-123"),
            "{}",
            e.message
        );
        assert!(!e.message.contains("OPENAI_API_KEY"), "{}", e.message);
        // 缺参数 → rpc/arguments-invalid
        let r = router.route(&req("2", "vault.resolve", json!({})));
        assert_eq!(r.error.expect("有 error").code, "rpc/arguments-invalid");
        let r = router.route(&req("3", "vault.set", json!({"ref": "MYCHAT_MODEL_X"})));
        assert_eq!(r.error.expect("有 error").code, "rpc/arguments-invalid");
        let r = router.route(&req("4", "vault.record.put", json!({"key": "k"})));
        assert_eq!(r.error.expect("有 error").code, "rpc/arguments-invalid");
        // 空值 → vault/invalid-arguments
        let r = router.route(&req(
            "5",
            "vault.set",
            json!({"ref": "MYCHAT_MODEL_X", "value": ""}),
        ));
        assert_eq!(r.error.expect("有 error").code, "vault/invalid-arguments");
        // 非法 k
        let r = router.route(&req(
            "6",
            "vault.set",
            json!({"ref": "MYCHAT_MODEL_X", "value": "v12345678", "k": "nope"}),
        ));
        assert_eq!(r.error.expect("有 error").code, "rpc/arguments-invalid");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn vault_rpc_describe_of_undecryptable_entry_stays_configured_without_mask() {
        // 密文存在但解不开：describe 仍 configured=true 且不给掩码；resolve 报 vault/locked。
        let (dir, vault) = temp_vault("locked");
        std::fs::create_dir_all(dir.join("v6/secrets")).unwrap();
        std::fs::write(
            dir.join("v6/secrets/vault.json"),
            r#"{"v":1,"scope":"dpapi-user","entries":{"MYCHAT_MODEL_BAD":{"ct":"bm90LWEtZHBhcGktYmxvYg==","k":"model-key"}},"records":{}}"#,
        )
        .unwrap();
        let vault2 = crate::secrets::vault_for_path(&dir.join("v6/secrets/vault.json"));
        drop(vault);
        let router = router_with_vault(vault2);
        let r = router.route(&req(
            "1",
            "vault.describe",
            json!({"ref": "MYCHAT_MODEL_BAD"}),
        ));
        assert!(r.ok);
        assert_eq!(r.result, json!({"configured": true}));
        let r = router.route(&req(
            "2",
            "vault.resolve",
            json!({"ref": "MYCHAT_MODEL_BAD"}),
        ));
        assert_eq!(r.error.expect("有 error").code, "vault/locked");
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── W4-A：host.call 参数校验（headless = 无宿主）─────────

    #[test]
    fn host_call_validates_arguments_before_needing_a_host() {
        let router = HostRpcRouter::new(
            Arc::new(UnavailableVault),
            Arc::new(NoopConfigChangedHandler),
            Arc::new(HostCallRpcHandler::headless()),
        );
        // 参数不合法 → rpc/arguments-invalid（不需要 AppHandle）
        for (fn_name, params) in [
            ("components.install", json!({"id": "llama"})),
            ("components.start", json!({"component": "nope"})),
            (
                "components.start",
                json!({"component": "llama", "config": {"modelPath": "x"}}),
            ),
            ("components.stop", json!({})),
            ("components.stop", json!({"component": "gpu"})),
            ("voice.transcribe", json!({})),
            ("tts.speak", json!({})),
            ("tts.speak", json!({"text": "hi", "rate": "fast"})),
            ("notify", json!({"title": "t"})),
        ] {
            let r = router.route(&req(
                "x",
                "host.call",
                json!({"fn": fn_name, "params": params}),
            ));
            let e = r.error.expect("有 error");
            assert_eq!(
                e.code, "rpc/arguments-invalid",
                "{fn_name} {params} → {e:?}"
            );
        }
        // 参数合法但无宿主 → host/unavailable
        for (fn_name, params) in [
            ("components.status", json!({})),
            (
                "components.install",
                json!({"id": "llama", "url": "https://example.invalid/x.zip", "sha256": "00"}),
            ),
            (
                "components.start",
                json!({"component": "llama", "config": {"serverPath": "a", "modelPath": "b"}}),
            ),
            (
                "components.start",
                json!({"component": "sdcpp", "config": {"modelPath": "b"}}),
            ),
            ("components.stop", json!({"component": "llama"})),
            ("components.stop", json!({"component": "sdcpp"})),
            ("voice.transcribe", json!({"audioPath": "a.wav"})),
            ("tts.speak", json!({"text": "hi"})),
            ("notify", json!({"title": "t", "body": "b"})),
            ("llama.status", json!({})),
            ("sd.status", json!({})),
        ] {
            let r = router.route(&req(
                "y",
                "host.call",
                json!({"fn": fn_name, "params": params}),
            ));
            let e = r.error.expect("有 error");
            assert_eq!(e.code, "host/unavailable", "{fn_name} → {e:?}");
        }
        // whisper 的 start 不支持；stop 是 no-op（不需要宿主）
        let r = router.route(&req(
            "z1",
            "host.call",
            json!({"fn": "components.start", "params": {"component": "whisper"}}),
        ));
        assert_eq!(r.error.expect("有 error").code, "host/unsupported");
        let r = router.route(&req(
            "z2",
            "host.call",
            json!({"fn": "components.stop", "params": {"component": "whisper"}}),
        ));
        assert!(r.ok, "{r:?}");
        // voice.transcribe 也接受 snake_case audio_path
        let r = router.route(&req(
            "z3",
            "host.call",
            json!({"fn": "voice.transcribe", "params": {"audio_path": "a.wav"}}),
        ));
        assert_eq!(r.error.expect("有 error").code, "host/unavailable");
    }

    // ── W4-A：kernel.configChanged → overlay CLI + 重启 ─────────

    #[test]
    fn overlay_cli_outcomes_compiled_skipped_failed_and_timeout() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-overlay-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).unwrap();
        // cli 缺失 → Skipped
        let missing = OverlayCliSpec {
            program: PathBuf::from("definitely-not-a-real-program"),
            cli: base.join("missing-cli.js"),
            args_after_cli: vec!["--home".into(), "h".into()],
            timeout: Duration::from_millis(200),
        };
        assert!(matches!(
            run_overlay_cli(&missing),
            OverlayCliOutcome::Skipped(_)
        ));
        // 解释器缺失 → Failed
        let no_prog = OverlayCliSpec {
            program: base.join("no-such-node.exe"),
            cli: {
                let p = base.join("cli.js");
                std::fs::write(&p, "// cli").unwrap();
                p
            },
            args_after_cli: vec![],
            timeout: Duration::from_millis(200),
        };
        assert!(matches!(
            run_overlay_cli(&no_prog),
            OverlayCliOutcome::Failed(_)
        ));

        #[cfg(windows)]
        {
            // 用 cmd 脚本模拟：成功时写 marker；失败时 exit 3；超时时 ping 长时间
            let marker = base.join("marker.txt");
            let ok_script = base.join("ok.cmd");
            std::fs::write(
                &ok_script,
                format!(
                    "@echo off\r\n> \"{}\" echo compiled %1 %2\r\nexit /b 0\r\n",
                    marker.display()
                ),
            )
            .unwrap();
            let tok_file = base.join("cli.js");
            std::fs::write(&tok_file, "// cli").unwrap();
            let spec = OverlayCliSpec {
                program: PathBuf::from("cmd.exe"),
                cli: tok_file.clone(),
                args_after_cli: vec!["--home".into(), "H".into()],
                timeout: Duration::from_secs(5),
            };
            // 用 .cmd 当 cli 不行（cli 会被当参数给 cmd /c 前的第一个参数）……改为克隆 spec 让 program 是脚本：
            // Command::new(program).arg(cli).args(...) → 若要执行 ok.cmd，需要 program 可执行。
            // Windows 上 .cmd 可由 CreateProcess 直接拉起（经 cmd.exe 解释）：program = ok.cmd。
            let runnable = OverlayCliSpec {
                program: ok_script.clone(),
                cli: tok_file.clone(),
                args_after_cli: vec!["--home".into(), "H".into()],
                timeout: Duration::from_secs(5),
            };
            assert_eq!(run_overlay_cli(&runnable), OverlayCliOutcome::Compiled);
            let content = std::fs::read_to_string(&marker).unwrap_or_default();
            assert!(content.contains("compiled"), "marker 应被写入: {content:?}");
            let _ = spec;

            let bad_script = base.join("bad.cmd");
            std::fs::write(&bad_script, "@echo off\r\nexit /b 3\r\n").unwrap();
            let bad = OverlayCliSpec {
                program: bad_script,
                cli: tok_file.clone(),
                args_after_cli: vec![],
                timeout: Duration::from_secs(5),
            };
            match run_overlay_cli(&bad) {
                OverlayCliOutcome::Failed(m) => assert!(m.contains("退出码"), "{m}"),
                other => panic!("应 Failed: {other:?}"),
            }

            let slow_script = base.join("slow.cmd");
            std::fs::write(&slow_script, "@echo off\r\nping -n 20 127.0.0.1 > nul\r\n").unwrap();
            let slow = OverlayCliSpec {
                program: slow_script,
                cli: tok_file,
                args_after_cli: vec![],
                timeout: Duration::from_millis(150),
            };
            match run_overlay_cli(&slow) {
                OverlayCliOutcome::Failed(m) => assert!(m.contains("超时"), "{m}"),
                other => panic!("应超时 Failed: {other:?}"),
            }
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn config_changed_handler_reports_overlay_state_and_calls_restart_in_order() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-cfgchanged-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).unwrap();
        let calls = Arc::new(Mutex::new(Vec::<String>::new()));

        // 无 overlay 规格：跳过 + 仍触发重启
        let calls1 = calls.clone();
        let restart1: RestartFn = Arc::new(move |reason: &str| {
            calls1.lock().unwrap().push(reason.to_string());
            true
        });
        let h1 = OverlayConfigChangedHandler {
            overlay: None,
            restart: Some(restart1),
        };
        assert_eq!(h1.on_config_changed("providers").unwrap(), json!({}));
        {
            let got = calls.lock().unwrap().clone();
            assert_eq!(got, vec!["config:providers:not-configured".to_string()]);
        }

        // cli 缺失：overlay=skipped + 仍触发重启
        let calls2 = calls.clone();
        let restart2: RestartFn = Arc::new(move |reason: &str| {
            calls2.lock().unwrap().push(reason.to_string());
            true
        });
        let h2 = OverlayConfigChangedHandler {
            overlay: Some(OverlayCliSpec {
                program: base.join("node.exe"),
                cli: base.join("missing-cli.js"),
                args_after_cli: vec![],
                timeout: Duration::from_millis(100),
            }),
            restart: Some(restart2),
        };
        assert_eq!(h2.on_config_changed("mcp").unwrap(), json!({}));
        {
            let got = calls.lock().unwrap().clone();
            assert_eq!(got.last().map(String::as_str), Some("config:mcp:skipped"));
        }

        // 重启回调返回 false（监管器未运行）仍返回 ok {}（响应形态冻结）
        let h3 = OverlayConfigChangedHandler {
            overlay: None,
            restart: Some(Arc::new(|_| false)),
        };
        assert_eq!(h3.on_config_changed("providers").unwrap(), json!({}));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn overlay_spec_for_paths_uses_frozen_layout() {
        let paths = crate::paths::Paths::new(PathBuf::from(r"C:\data\com.my-chat"));
        let res = Path::new(r"C:\Program Files\My Chat");
        let spec = OverlayCliSpec::for_paths(res, &paths);
        assert_eq!(spec.program, res.join("resources/kernel/node/node.exe"));
        assert_eq!(
            spec.cli,
            res.join("resources/kernel/app/node_modules/@mychat/kernel-overlay/lib/cli.js")
        );
        assert_eq!(spec.args_after_cli[0], "--home");
        assert_eq!(spec.args_after_cli[1], r"C:\data\com.my-chat\v6\dsh-home");
        assert_eq!(spec.args_after_cli[2], "--data-root");
        assert_eq!(spec.args_after_cli[3], r"C:\data\com.my-chat\v6");
        assert_eq!(spec.timeout, Duration::from_secs(10));
    }

    // W6-C 追加：`reason:"plugins"`（Host 半插件启用/停用）必须被接受，并走「重编译 overlay → 重启」路径。
    #[test]
    fn config_changed_accepts_plugins_reason_and_compiles_overlay_before_restart() {
        assert_eq!(CONFIG_CHANGED_REASONS, &["providers", "mcp", "plugins"]);
        let base = std::env::temp_dir().join(format!(
            "my-chat-cfgplugins-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).unwrap();
        let calls = Arc::new(Mutex::new(Vec::<String>::new()));

        #[cfg(windows)]
        let (spec, marker) = {
            // 假 overlay CLI：写 marker 文件后 exit 0（`.cmd` 可被 CreateProcess 直接拉起）。
            let marker = base.join("overlay-ran.txt");
            let script = base.join("fake-overlay.cmd");
            std::fs::write(
                &script,
                format!(
                    "@echo off\r\n> \"{}\" echo overlaid %~1 %~2 %~3 %~4 %~5\r\nexit /b 0\r\n",
                    marker.display()
                ),
            )
            .unwrap();
            let cli = base.join("cli.js");
            std::fs::write(&cli, "// fake kernel-overlay cli").unwrap();
            (
                Some(OverlayCliSpec {
                    program: script,
                    cli,
                    args_after_cli: vec![
                        "--home".into(),
                        "H".into(),
                        "--data-root".into(),
                        "V".into(),
                    ],
                    timeout: Duration::from_secs(5),
                }),
                Some(marker),
            )
        };
        #[cfg(not(windows))]
        let (spec, marker): (Option<OverlayCliSpec>, Option<PathBuf>) = (None, None);

        let calls_for_restart = calls.clone();
        let marker_for_restart = marker.clone();
        let restart: RestartFn = Arc::new(move |reason: &str| {
            // 重启被调用时 overlay 编译器应已跑完（顺序断言）
            let overlay_done = marker_for_restart.as_ref().is_none_or(|m| m.is_file());
            calls_for_restart
                .lock()
                .unwrap()
                .push(format!("{reason}|overlayDone={overlay_done}"));
            true
        });
        let router = HostRpcRouter::new(
            Arc::new(UnavailableVault),
            Arc::new(OverlayConfigChangedHandler {
                overlay: spec,
                restart: Some(restart),
            }),
            Arc::new(UnavailableHostCall),
        );
        // 三个 reason 全部被接受（回冻结形态 `{}`）；未知 reason 仍拒绝
        for (id, reason) in [("p1", "providers"), ("p2", "mcp"), ("p3", "plugins")] {
            let r = router.route(&req(
                id,
                "kernel.configChanged",
                json!({ "reason": reason }),
            ));
            assert!(r.ok, "reason={reason} 应被接受: {r:?}");
            assert_eq!(r.result, json!({}));
        }
        let r = router.route(&req(
            "bad",
            "kernel.configChanged",
            json!({ "reason": "plugins2" }),
        ));
        assert_eq!(r.error.expect("有 error").code, "rpc/arguments-invalid");
        let r = router.route(&req("bad2", "kernel.configChanged", json!({})));
        assert_eq!(r.error.expect("有 error").code, "rpc/arguments-invalid");

        let got = calls.lock().unwrap().clone();
        assert_eq!(got.len(), 3, "{got:?}");
        let expected_plugins = if cfg!(windows) {
            "config:plugins:compiled|overlayDone=true"
        } else {
            "config:plugins:not-configured|overlayDone=true"
        };
        assert_eq!(got[2], expected_plugins, "{got:?}");
        #[cfg(windows)]
        {
            let marker = marker.unwrap();
            let content = std::fs::read_to_string(&marker).unwrap_or_default();
            // `%~1` 去掉 cmd 参数外层引号：Rust 在 Windows 上对 .cmd 参数按规则会加引号
            // （例如临时目录含 `~` 的 8.3 短名 RUNNER~1 时），直接 %1 会把引号写进 marker。
            assert!(
                content.contains("cli.js --home H --data-root V"),
                "假 overlay CLI 应以 <cli.js> --home H --data-root V 调用: {content:?}"
            );
            // 重启请求发出的原因串里 overlay=compiled（R19：先重编译再重启）
            assert!(
                got.iter().all(|c| c.ends_with("|overlayDone=true")),
                "{got:?}"
            );
        }
        let _ = std::fs::remove_dir_all(&base);
    }
}
