//! gateway — DSH 内核 sidecar 的唯一管理者（supervisor）与唯一出口（本地反代 + WS 透传）。对应 FREEZE §3 F1–F14 / R19 / R27：
//! - [`supervisor`]：spawn sidecar（F1/F2）、profile 自愈（F4）、解析就绪行（F3）、token→cookie 交换（F9）、健康探测（F14）、退避重启、Job Object 回收；
//! - [`proxy`]：`127.0.0.1:<gwPort>` 上的 HTTP/1.1 反代（`/g/<nonce>/api/*` + CORS + cookie 注入 + 401 重换 + 503 kernel_starting），以及 `mcmedia://`/`mcplugin://` 之外的 WS 入口（[`ws`]）；
//! - [`ws`]：`/g/<nonce>/api/remote.mux` 的 WebSocket 透传（校验 Origin、伪造 Host/Cookie、101 后双向字节拷贝）。
//! 安全约束（§12.6）：token / cookie / dshPort 只在 Rust 内存；不进日志、不写盘、不下发前端。前端只拿到 `kernel_info().baseUrl`（含一次性 `gwNonce` 路径前缀）。

pub mod proxy;
pub mod supervisor;
pub mod ws;

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::host_rpc::{
    ConfigChangedHandler, HostCallHandler, HostRpcError, HostRpcRouter, PendingHostCallHandler,
    PendingVaultHandler, VaultHandler,
};
use crate::paths::{self, Paths};

/// 内核状态事件（Rust→前端）。
pub const KERNEL_STATUS_EVENT: &str = "kernel://status";
/// 认证重换仍失败时上报（Rust→前端）。
pub const KERNEL_AUTH_FAILED_EVENT: &str = "kernel://auth-failed";
/// 就绪/健康探测用的上游 RPC 端点（F14）。
pub const HEALTH_ENDPOINT: &str = "/api/permissionPresets/catalog";
/// 就绪超时（F14）。
pub const READY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
/// 健康探测间隔（F14）。
pub const HEALTH_INTERVAL: std::time::Duration = std::time::Duration::from_secs(15);
/// 连续失败多少次判挂（F14）。
pub const HEALTH_MAX_FAILURES: u32 = 2;
/// 60 秒窗口内最多自动重启次数（F14）。
pub const MAX_RESTARTS_PER_WINDOW: usize = 3;
/// 自动重启窗口（F14）。
pub const RESTART_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);
/// 环形缓冲保留的日志行数（`kernel_log_tail`）。
pub const LOG_RING_CAPACITY: usize = 2000;
/// 默认本地 llama-server 端口（F12 / FC-10）。
pub const DEFAULT_LLAMA_PORT: u16 = 8143;

/// 内核状态机（F11）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KernelState {
    Starting,
    Ready,
    Restarting,
    Failed,
}

/// `kernel_info()` 返回体 / `kernel://status` 事件载荷（F11）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KernelStatus {
    pub state: KernelState,
    /// 仅 `ready` 时存在：`http://127.0.0.1:<gwPort>/g/<gwNonce>`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    pub generation: u64,
    pub kernel_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl KernelStatus {
    #[must_use]
    pub fn initial() -> Self {
        Self {
            state: KernelState::Starting,
            base_url: None,
            generation: 0,
            kernel_version: String::new(),
            error: None,
        }
    }
}

/// 当前上游会话（token/cookie 只在 Rust 内存）。`Debug` 重写，防误打日志。
#[derive(Clone, PartialEq, Eq)]
pub struct UpstreamSession {
    pub generation: u64,
    /// `http://127.0.0.1:<port>`（F3 就绪行给定）。
    pub origin: String,
    pub port: u16,
    /// 启动 token（仅用于重换 cookie；永不下发/不落盘）。
    pub token: String,
    /// `dsh-auth-…=v1.…`（Cookie 头值）。
    pub cookie: String,
}

impl std::fmt::Debug for UpstreamSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UpstreamSession")
            .field("generation", &self.generation)
            .field("port", &self.port)
            .field("token", &"<redacted>")
            .field("cookie", &"<redacted>")
            .finish()
    }
}

/// 最近一次 spawn 的子进程句柄（供同步退出路径强杀）。
pub(crate) struct ProcHandle {
    pub pid: u32,
    pub job: Option<Arc<crate::platform::ProcessGroup>>,
}

/// 网关 + 监管器共享状态。
pub struct Gateway {
    pub(crate) paths: Paths,
    pub(crate) resource_dir: PathBuf,
    /// 128-bit 随机能力前缀（base64url 43 字符），只存内存、经 `kernel_info` 交给同进程 WebView。
    pub(crate) nonce: String,
    pub(crate) gw_port: AtomicU16,
    pub(crate) status: RwLock<KernelStatus>,
    pub(crate) session: RwLock<Option<UpstreamSession>>,
    /// 单飞：同一时刻只做一次 token→cookie 重换。
    pub(crate) refresh_lock: tokio::sync::Mutex<()>,
    pub(crate) logs: Mutex<VecDeque<String>>,
    pub(crate) app: OnceLock<AppHandle>,
    pub(crate) cmd_tx: Mutex<Option<tokio::sync::mpsc::UnboundedSender<supervisor::SupervisorCmd>>>,
    /// 仅用于 cookie 交换与健康探测：绕开系统代理、不跟随重定向。
    pub(crate) client: reqwest::Client,
    pub(crate) llama_port: u16,
    /// 是否额外允许 dev origin `http://localhost:1420`。
    pub(crate) dev_origins: bool,
    pub(crate) rpc_router: RwLock<Arc<HostRpcRouter>>,
    pub(crate) proc: Mutex<Option<ProcHandle>>,
    pub(crate) pending: Arc<crate::host_rpc::PendingRequests>,
}

static GATEWAY: OnceLock<Arc<Gateway>> = OnceLock::new();

/// 全局网关实例（未初始化时为 `None`）。
#[must_use]
pub fn global() -> Option<Arc<Gateway>> {
    GATEWAY.get().cloned()
}

/// 生成 128-bit 随机 nonce：base64url 无填充 43 字符（两个 UUIDv4 拼接 32 字节）。
#[must_use]
pub fn generate_nonce() -> String {
    use base64::Engine as _;
    let mut bytes = [0u8; 32];
    bytes[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// 网关的 `kernel.configChanged` 处理器：经监管器触发重新编译 overlay + 重启 sidecar。
pub(crate) struct GatewayConfigHandler {
    pub(crate) tx: tokio::sync::mpsc::UnboundedSender<supervisor::SupervisorCmd>,
}

impl ConfigChangedHandler for GatewayConfigHandler {
    fn on_config_changed(&self, reason: &str) -> Result<serde_json::Value, HostRpcError> {
        // 不在管道读任务里同步等待重启：只投递计划内重启信号。
        let _ = self.tx.send(supervisor::SupervisorCmd::Restart {
            reason: format!("config:{reason}"),
        });
        Ok(serde_json::json!({}))
    }
}

/// 测试用空的 vault 处理器类型别名（W4-A 接入前默认实现）。
pub(crate) fn stub_router(
    _tx: Option<tokio::sync::mpsc::UnboundedSender<supervisor::SupervisorCmd>>,
) -> HostRpcRouter {
    HostRpcRouter::new(
        Arc::new(PendingVaultHandler) as Arc<dyn VaultHandler>,
        Arc::new(crate::host_rpc::NoopConfigChangedHandler),
        Arc::new(PendingHostCallHandler) as Arc<dyn HostCallHandler>,
    )
}

/// 应用启动时调用一次（幂等）：绑定网关端口、启动 accept 循环与监管器；由 Tauri `.setup` 主线程
///（**无 Tokio runtime 上下文**）调用——需要 reactor 的工作一律放进 `async_runtime::spawn`（F-1）。
pub fn init(app: &AppHandle) -> Arc<Gateway> {
    let resource_dir = app.path().resource_dir().unwrap_or_default();
    init_with(Paths::from_env(), resource_dir, Some(app.clone()))
}

/// [`init`] 的启动主体（不依赖 `AppHandle`，测试可注入临时路径直接调用）。
fn init_with(paths: Paths, resource_dir: PathBuf, app: Option<AppHandle>) -> Arc<Gateway> {
    if let Some(existing) = GATEWAY.get() {
        return existing.clone();
    }
    let listener = match std::net::TcpListener::bind(("127.0.0.1", 0)) {
        Ok(l) => Some(l),
        Err(e) => {
            crate::logging::log_error(&format!("GATEWAY: 绑定 127.0.0.1:0 失败: {e}"));
            None
        }
    };
    let gw_port = listener
        .as_ref()
        .and_then(|l| l.local_addr().ok())
        .map_or(0, |a| a.port());
    if let Some(l) = &listener {
        let _ = l.set_nonblocking(true);
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(3))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let gw = Arc::new(Gateway {
        paths,
        resource_dir,
        nonce: generate_nonce(),
        gw_port: AtomicU16::new(gw_port),
        status: RwLock::new(KernelStatus::initial()),
        session: RwLock::new(None),
        refresh_lock: tokio::sync::Mutex::new(()),
        logs: Mutex::new(VecDeque::with_capacity(LOG_RING_CAPACITY)),
        app: OnceLock::new(),
        cmd_tx: Mutex::new(None),
        client,
        llama_port: DEFAULT_LLAMA_PORT,
        dev_origins: cfg!(debug_assertions),
        rpc_router: RwLock::new(Arc::new(stub_router(None))),
        proc: Mutex::new(None),
        pending: Arc::new(crate::host_rpc::PendingRequests::default()),
    });
    if let Some(app) = app {
        let _ = gw.app.set(app);
    }
    let _ = GATEWAY.set(gw.clone());
    gw.push_log(&format!(
        "[gateway] 监听 127.0.0.1:{gw_port}；数据根 {}",
        gw.paths.v6_root.display()
    ));
    if let Some(listener) = listener {
        // F-1：`from_std` 需 Tokio reactor（`Handle::current()`）；转换 + accept 循环整体放进
        // `async_runtime::spawn` 任务体（spawn 自身会进入全局 handle），无 runtime 的主线程不 panic。
        let accept_gw = gw.clone();
        tauri::async_runtime::spawn(async move {
            match tokio::net::TcpListener::from_std(listener) {
                Ok(tokio_listener) => accept_loop(accept_gw, tokio_listener).await,
                Err(e) => accept_gw.push_log(&format!("[gateway] 注册 accept 监听失败: {e}")),
            }
        });
    }
    supervisor::start(gw.clone());
    gw
}

async fn accept_loop(gw: Arc<Gateway>, listener: tokio::net::TcpListener) {
    loop {
        match listener.accept().await {
            Ok((stream, _peer)) => {
                let _ = stream.set_nodelay(true);
                let gw = gw.clone();
                tokio::spawn(async move {
                    proxy::handle_connection(gw, stream).await;
                });
            }
            Err(e) => {
                // EMFILE 等瞬时错误：稍等再继续，不让 accept 循环退出。
                gw.push_log(&format!("[gateway] accept 失败: {e}"));
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        }
    }
}

impl Gateway {
    /// 当前状态快照。
    #[must_use]
    pub fn status(&self) -> KernelStatus {
        self.status
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// 对外 base URL（仅 ready 时）。
    #[must_use]
    #[allow(dead_code)] // 供后续波/诊断使用（当前由 kernel_info.baseUrl 承担）
    pub fn base_url(&self) -> Option<String> {
        let s = self.status();
        (s.state == KernelState::Ready)
            .then_some(s.base_url)
            .flatten()
    }

    /// `http://127.0.0.1:<gwPort>/g/<nonce>`。
    #[must_use]
    pub fn base_url_string(&self) -> String {
        format!(
            "http://127.0.0.1:{}/g/{}",
            self.gw_port.load(Ordering::SeqCst),
            self.nonce
        )
    }

    #[must_use]
    #[allow(dead_code)] // 供后续波/诊断使用
    pub fn gw_port(&self) -> u16 {
        self.gw_port.load(Ordering::SeqCst)
    }

    /// 当前上游会话（克隆）。
    #[must_use]
    pub(crate) fn current_session(&self) -> Option<UpstreamSession> {
        self.session
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn set_session(&self, session: Option<UpstreamSession>) {
        *self
            .session
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = session;
    }

    /// 往环形日志缓冲追加一行（同时写 `v6\logs\kernel.log`）。
    pub(crate) fn push_log(&self, line: &str) {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            return;
        }
        {
            let mut ring = self
                .logs
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if ring.len() >= LOG_RING_CAPACITY {
                ring.pop_front();
            }
            ring.push_back(trimmed.to_string());
        }
        crate::logging::append_rotating(&self.paths.kernel_log(), trimmed);
    }

    /// 最近 `n` 行内核日志（`kernel_log_tail`）。
    #[must_use]
    pub fn log_tail(&self, n: usize) -> Vec<String> {
        let ring = self
            .logs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let start = ring.len().saturating_sub(n);
        ring.iter().skip(start).cloned().collect()
    }

    /// 更新状态并发 `kernel://status` 事件。
    pub(crate) fn set_status(
        &self,
        state: KernelState,
        generation: u64,
        kernel_version: &str,
        error: Option<String>,
    ) {
        let status = KernelStatus {
            state,
            base_url: (state == KernelState::Ready).then(|| self.base_url_string()),
            generation,
            kernel_version: kernel_version.to_string(),
            error,
        };
        *self
            .status
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = status.clone();
        if let Some(app) = self.app.get() {
            let _ = app.emit(KERNEL_STATUS_EVENT, &status);
        }
    }

    /// 上游 401 且重换 cookie 重放后仍 401：上报 `kernel://auth-failed`。
    pub(crate) fn report_auth_failed(&self, generation: u64) {
        if let Some(app) = self.app.get() {
            let _ = app.emit(
                KERNEL_AUTH_FAILED_EVENT,
                serde_json::json!({ "generation": generation }),
            );
        }
        self.push_log("[gateway] 上游 401：cookie 重换后仍被拒（kernel://auth-failed）");
    }

    /// 计划内重启（不计退避）。
    pub fn restart(&self, reason: &str) -> bool {
        let tx = self
            .cmd_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        match tx {
            Some(tx) => tx
                .send(supervisor::SupervisorCmd::Restart {
                    reason: reason.to_string(),
                })
                .is_ok(),
            None => false,
        }
    }

    /// 备份恢复前停内核并等待监管器确认已停（未初始化时是 no-op）。
    pub async fn stop_for_restore(&self) {
        let tx = self
            .cmd_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        if let Some(tx) = tx {
            let (ack_tx, ack_rx) = tokio::sync::oneshot::channel();
            if tx
                .send(supervisor::SupervisorCmd::Stop { ack: ack_tx })
                .is_ok()
            {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(8), ack_rx).await;
            }
        }
    }

    /// 备份恢复后重新拉起内核（未初始化时是 no-op）。
    pub fn resume_after_restore(&self) {
        let _ = self.restart("restore");
    }

    /// 同步退出路径：终止 Job / 进程树（`RunEvent::Exit`）。
    pub fn shutdown_blocking(&self) {
        let tx = self
            .cmd_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        if let Some(tx) = tx {
            let _ = tx.send(supervisor::SupervisorCmd::Shutdown);
        }
        let handle = self
            .proc
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(h) = handle {
            if let Some(job) = &h.job {
                job.terminate();
            }
            supervisor::taskkill_tree_blocking(h.pid);
        }
    }

    /// 替换 RPC 路由（W4-A 或测试注入处理器用）。
    pub fn set_rpc_router(&self, router: HostRpcRouter) {
        *self
            .rpc_router
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Arc::new(router);
    }

    #[must_use]
    pub(crate) fn rpc_router(&self) -> Arc<HostRpcRouter> {
        self.rpc_router
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

/// 401 后重换 cookie（单飞）。若别的请求已经换过（cookie 变了）直接返回新会话。
pub(crate) async fn refresh_cookie(
    gw: &Gateway,
    stale: &UpstreamSession,
) -> Option<UpstreamSession> {
    let _guard = gw.refresh_lock.lock().await;
    let cur = gw.current_session()?;
    if cur.generation != stale.generation {
        // 连接代际已变：调用方应重取会话重试
        return Some(cur);
    }
    if cur.cookie != stale.cookie {
        return Some(cur);
    }
    let cookie = supervisor::exchange_cookie(&gw.client, &cur.origin, &cur.token)
        .await
        .ok()?;
    let updated = UpstreamSession {
        cookie,
        ..cur.clone()
    };
    gw.set_session(Some(updated.clone()));
    Some(updated)
}

// ── Tauri 命令（F11：kernel 3 条）────────────────────────────

/// `kernel_info() -> {state, baseUrl?, generation, kernelVersion, error?}`。
#[tauri::command]
#[must_use]
pub fn kernel_info() -> KernelStatus {
    global().map_or_else(KernelStatus::initial, |gw| gw.status())
}

/// `kernel_restart(reason?)`：计划内重启（清零退避计数）。
#[tauri::command]
pub fn kernel_restart(reason: Option<String>) -> Result<(), String> {
    let gw = global().ok_or_else(|| "内核网关尚未初始化".to_string())?;
    let why = reason.unwrap_or_else(|| "manual".to_string());
    if gw.restart(&why) {
        Ok(())
    } else {
        Err("监管器未运行，无法重启内核".to_string())
    }
}

/// `kernel_log_tail(n?)`：最近 n 行内核日志（默认 200，上限 2000）。
#[tauri::command]
#[must_use]
pub fn kernel_log_tail(n: Option<u32>) -> Vec<String> {
    let count = usize::try_from(n.unwrap_or(200))
        .unwrap_or(200)
        .clamp(1, LOG_RING_CAPACITY);
    match global() {
        Some(gw) => {
            let tail = gw.log_tail(count);
            if tail.is_empty() {
                crate::logging::tail_lines(&gw.paths.kernel_log(), count)
            } else {
                tail
            }
        }
        None => crate::logging::tail_lines(&paths::default_paths().kernel_log(), count),
    }
}

/// 测试夹具默认 `resource_dir`：**不存在的绝对临时目录**。
///
/// 不能用 `PathBuf::new()`（空相对路径）——那样 `paths::kernel_*` 会解析成相对 cwd 的
/// `resources/kernel/...`，装配物就位（W5-A 的 overlay `cli.js` + `node.exe`）后，任何走
/// `resource_dir` 的测试都会意外命中真实装配物、依赖运行目录。
#[cfg(test)]
pub(crate) fn absent_resource_dir() -> PathBuf {
    std::env::temp_dir().join(format!("my-chat-no-resources-{}", std::process::id()))
}

#[cfg(test)]
pub(crate) fn for_tests(
    paths: Paths,
    nonce: &str,
    session: Option<UpstreamSession>,
) -> Arc<Gateway> {
    for_tests_with_resource_dir(paths, nonce, session, absent_resource_dir())
}

/// [`for_tests`] 的可注入 `resource_dir` 版本（overlay 编译器 Skipped/Ok/Failed 路径测试用）。
#[cfg(test)]
pub(crate) fn for_tests_with_resource_dir(
    paths: Paths,
    nonce: &str,
    session: Option<UpstreamSession>,
    resource_dir: PathBuf,
) -> Arc<Gateway> {
    Arc::new(Gateway {
        paths,
        resource_dir,
        nonce: nonce.to_string(),
        gw_port: AtomicU16::new(0),
        status: RwLock::new(KernelStatus {
            state: if session.is_some() {
                KernelState::Ready
            } else {
                KernelState::Starting
            },
            base_url: None,
            generation: session.as_ref().map_or(0, |s| s.generation),
            kernel_version: "0.4.0-rc.2".to_string(),
            error: None,
        }),
        session: RwLock::new(session),
        refresh_lock: tokio::sync::Mutex::new(()),
        logs: Mutex::new(VecDeque::with_capacity(LOG_RING_CAPACITY)),
        app: OnceLock::new(),
        cmd_tx: Mutex::new(None),
        client: reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("测试客户端"),
        llama_port: DEFAULT_LLAMA_PORT,
        dev_origins: true,
        rpc_router: RwLock::new(Arc::new(HostRpcRouter::stub())),
        proc: Mutex::new(None),
        pending: Arc::new(crate::host_rpc::PendingRequests::default()),
    })
}

/// 真实内核冒烟用构造（`#[ignore]` 测试）：带真实 `resource_dir`，其余同 [`for_tests`]。
#[cfg(test)]
pub(crate) fn for_real_kernel(paths: Paths, nonce: &str, resource_dir: PathBuf) -> Arc<Gateway> {
    for_tests_with_resource_dir(paths, nonce, None, resource_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nonce_is_43_char_base64url_and_unique() {
        let a = generate_nonce();
        let b = generate_nonce();
        assert_eq!(a.len(), 43, "128-bit base64url 无填充应为 43 字符");
        assert_ne!(a, b);
        assert!(a
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
    }

    #[test]
    fn kernel_status_serializes_camel_case_with_optional_fields() {
        let s = KernelStatus::initial();
        let j = serde_json::to_value(&s).unwrap();
        assert_eq!(j["state"], "starting");
        assert_eq!(j["generation"], 0);
        assert!(j.get("baseUrl").is_none());
        assert!(j.get("error").is_none());
        let ready = KernelStatus {
            state: KernelState::Ready,
            base_url: Some("http://127.0.0.1:1/g/x".into()),
            generation: 2,
            kernel_version: "0.4.0-rc.2".into(),
            error: None,
        };
        let j = serde_json::to_value(&ready).unwrap();
        assert_eq!(j["state"], "ready");
        assert_eq!(j["baseUrl"], "http://127.0.0.1:1/g/x");
        assert_eq!(j["kernelVersion"], "0.4.0-rc.2");
        let failed = KernelStatus {
            state: KernelState::Failed,
            base_url: None,
            generation: 2,
            kernel_version: String::new(),
            error: Some("boom".into()),
        };
        assert_eq!(serde_json::to_value(&failed).unwrap()["error"], "boom");
    }

    #[test]
    fn upstream_session_debug_never_leaks_token_or_cookie() {
        let s = UpstreamSession {
            generation: 1,
            origin: "http://127.0.0.1:9".into(),
            port: 9,
            token: "TOKEN-SHOULD-NOT-APPEAR".into(),
            cookie: "dsh-auth-x=COOKIE-SHOULD-NOT-APPEAR".into(),
        };
        let shown = format!("{s:?}");
        assert!(!shown.contains("TOKEN-SHOULD-NOT-APPEAR"), "{shown}");
        assert!(!shown.contains("COOKIE-SHOULD-NOT-APPEAR"), "{shown}");
    }

    #[test]
    fn log_ring_is_bounded_and_tail_returns_last_lines() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-gw-ring-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        let gw = for_tests(Paths::new(base.clone()), "n", None);
        for i in 0..(LOG_RING_CAPACITY + 10) {
            gw.push_log(&format!("line-{i}"));
        }
        assert_eq!(gw.logs.lock().unwrap().len(), LOG_RING_CAPACITY);
        let tail = gw.log_tail(3);
        assert_eq!(
            tail,
            vec![
                format!("line-{}", LOG_RING_CAPACITY + 7),
                format!("line-{}", LOG_RING_CAPACITY + 8),
                format!("line-{}", LOG_RING_CAPACITY + 9)
            ]
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn set_status_only_exposes_base_url_when_ready() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-gw-status-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        let gw = for_tests(Paths::new(base.clone()), "nonce123", None);
        gw.set_status(KernelState::Restarting, 4, "", Some("x".into()));
        let s = gw.status();
        assert_eq!(s.state, KernelState::Restarting);
        assert!(s.base_url.is_none());
        assert_eq!(s.generation, 4);
        gw.set_status(KernelState::Ready, 5, "0.4.0-rc.2", None);
        let s = gw.status();
        assert!(gw.base_url().is_some());
        assert!(s.base_url.unwrap().ends_with("/g/nonce123"));
        let _ = std::fs::remove_dir_all(&base);
    }

    // 回归（W5-close）：`for_tests` 的 resource_dir 必须是绝对路径且不含装配内核，
    // 否则 kernel 资源路径会相对 cwd 解析到 src-tauri/resources/kernel（装配后测试意外命真装配物）。
    #[test]
    fn for_tests_resource_dir_is_absolute_and_has_no_assembled_kernel() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-gw-resdir-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        let gw = for_tests(Paths::new(base.clone()), "n", None);
        assert!(
            gw.resource_dir.is_absolute(),
            "resource_dir 必须是绝对路径: {:?}",
            gw.resource_dir
        );
        assert!(paths::kernel_node_exe(&gw.resource_dir).is_absolute());
        assert!(!paths::kernel_node_exe(&gw.resource_dir).is_file());
        assert!(!paths::kernel_bin_js(&gw.resource_dir).is_file());
        assert!(!paths::kernel_overlay_cli(&gw.resource_dir).is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    // F-1 回归：Tauri `.setup` 主线程无 Tokio runtime，旧实现直接调 `TcpListener::from_std`
    // 会 panic（there is no reactor running）。普通线程走同一启动主体：不 panic、网关可服务。
    #[test]
    fn init_without_tokio_runtime_starts_gateway_listener() {
        assert!(tokio::runtime::Handle::try_current().is_err());
        let base = std::env::temp_dir().join("my-chat-gw-init-test");
        let gw = init_with(Paths::new(base.clone()), base.join("res"), None);
        let port = gw.gw_port();
        assert_ne!(port, 0);
        use std::io::{Read, Write};
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        let dur = std::time::Duration::from_secs(10);
        s.set_read_timeout(Some(dur)).unwrap();
        let req = b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
        s.write_all(req).unwrap();
        let mut resp = Vec::new();
        s.read_to_end(&mut resp).unwrap();
        assert!(resp.starts_with(b"HTTP/1.1 404"), "网关应已就绪");
        gw.shutdown_blocking();
        std::thread::sleep(std::time::Duration::from_millis(150));
        let _ = std::fs::remove_dir_all(&base);
    }

    // ── 真实内核冒烟（#[ignore]：需先 `node scripts/assemble-kernel.mjs` 产出 resources/kernel）──
    // 走真实链路：supervisor spawn node.exe → `mychat-ready` → token→cookie → 健康探测 → ready；经网关端口发 HTTP RPC（Origin=http://tauri.localhost）；
    // WS 升级 `/api/remote.mux` 并发 `$events` open → 首帧 item.value.type=="ready"；最后 Shutdown 并确认无残留进程。
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "需要已装配的 src-tauri/resources/kernel（scripts/assemble-kernel.mjs）"]
    async fn real_kernel_smoke() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpStream;

        // tauri `resource_dir()` 口径：exe 目录（dev = crate 根），kernel 在 <resource_dir>/resources/kernel
        let res_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        if !paths::kernel_assets_present(&res_dir) {
            eprintln!(
                "跳过：resources/kernel 未装配（{}）",
                paths::kernel_dir(&res_dir).display()
            );
            return;
        }
        let base = std::env::temp_dir().join(format!(
            "my-chat-real-smoke-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        let gw = for_real_kernel(Paths::new(base.clone()), "SMOKE-NONCE_0123456789", res_dir);
        // 起真实 accept 循环
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind");
        let port = listener.local_addr().unwrap().port();
        gw.gw_port.store(port, Ordering::SeqCst);
        let accept_gw = gw.clone();
        tokio::spawn(async move {
            accept_loop(accept_gw, listener).await;
        });
        supervisor::start(gw.clone());

        // 等就绪（≤45s）
        let mut st = gw.status();
        for _ in 0..225 {
            st = gw.status();
            if st.state == KernelState::Ready || st.state == KernelState::Failed {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        let logs = gw.log_tail(30).join("\n");
        assert_eq!(
            st.state,
            KernelState::Ready,
            "内核未就绪: state={:?} error={:?}\n--- logs ---\n{logs}",
            st.state,
            st.error
        );
        assert_eq!(st.generation, 1);
        assert_eq!(st.kernel_version, "0.4.0-rc.2", "就绪行 kernel 版本");
        let base_url = st.base_url.clone().expect("baseUrl");
        assert!(base_url.ends_with("/g/SMOKE-NONCE_0123456789"));

        // 1) HTTP RPC：经网关（带 tauri Origin）→ 200 + ok:true
        {
            let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let body = r#"{"type":"client-request","rpcId":"r-1","method":"permissionPresets/catalog","payload":{"args":{}}}"#;
            let req = format!(
                "POST /g/SMOKE-NONCE_0123456789/api/permissionPresets/catalog HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://tauri.localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            c.write_all(req.as_bytes()).await.unwrap();
            let mut out = Vec::new();
            let _ =
                tokio::time::timeout(std::time::Duration::from_secs(10), c.read_to_end(&mut out))
                    .await;
            let text = String::from_utf8_lossy(&out).to_string();
            assert!(
                text.starts_with("HTTP/1.1 200 OK\r\n"),
                "RPC 响应异常:\n{text}"
            );
            assert!(
                text.contains("access-control-allow-origin: http://tauri.localhost"),
                "{text}"
            );
            assert!(text.contains("\"ok\":true"), "RPC 结果应 ok:true:\n{text}");
        }

        // 2) WS mux：升级 + $events open → ready 帧
        {
            let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let req = format!(
                "GET /g/SMOKE-NONCE_0123456789/api/remote.mux HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://tauri.localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
            );
            c.write_all(req.as_bytes()).await.unwrap();
            let mut resp = Vec::new();
            let mut tmp = [0u8; 4096];
            let head_end = loop {
                let n = tokio::time::timeout(std::time::Duration::from_secs(10), c.read(&mut tmp))
                    .await
                    .expect("WS 升级超时")
                    .unwrap();
                assert!(n > 0, "WS 升级连接被关闭");
                resp.extend_from_slice(&tmp[..n]);
                if let Some(i) = resp.windows(4).position(|w| w == b"\r\n\r\n") {
                    break i + 4;
                }
            };
            let head = String::from_utf8_lossy(&resp[..head_end]).to_string();
            assert!(
                head.starts_with("HTTP/1.1 101 Switching Protocols\r\n"),
                "WS 未 101:\n{head}"
            );
            // 发 masked 文本帧：open $events
            let payload =
                br#"{"type":"open","streamId":"s1","endpoint":"$events","payload":{"args":{}}}"#;
            let mask = [0x12u8, 0x34, 0x56, 0x78];
            let mut frame = vec![0x81u8];
            assert!(payload.len() < 126);
            frame.push(0x80 | payload.len() as u8);
            frame.extend_from_slice(&mask);
            for (i, b) in payload.iter().enumerate() {
                frame.push(b ^ mask[i % 4]);
            }
            c.write_all(&frame).await.unwrap();
            // 读服务端帧（未掩码）：直到看到 "ready"
            let mut got = resp[head_end..].to_vec();
            let mut found = false;
            for _ in 0..20 {
                if String::from_utf8_lossy(&got).contains("\"ready\"") {
                    found = true;
                    break;
                }
                let n = tokio::time::timeout(std::time::Duration::from_secs(5), c.read(&mut tmp))
                    .await
                    .expect("等待 $events ready 超时")
                    .unwrap_or(0);
                if n == 0 {
                    break;
                }
                got.extend_from_slice(&tmp[..n]);
            }
            assert!(
                found,
                "$events 未收到 ready 帧: {}",
                String::from_utf8_lossy(&got)
            );
        }

        // 3) 关闭：无残留
        let pid_before = gw.proc.lock().unwrap().as_ref().map(|p| p.pid);
        gw.shutdown_blocking();
        let mut gone = false;
        for _ in 0..50 {
            if pid_before.is_none_or(|p| !crate::platform::pid_alive(p)) {
                gone = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(gone, "关闭后 sidecar 进程应退出（pid={pid_before:?}）");
        let _ = std::fs::remove_dir_all(&base);
    }
}
