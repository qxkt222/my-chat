//! gateway::supervisor — 内核 sidecar 的 spawn / 就绪 / 健康 / 退避 / 回收（FREEZE §3 F1–F4、F9、F14、R19、R27）。

use std::collections::VecDeque;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{mpsc, oneshot, Mutex};
use tokio::time::Instant as TokioInstant;

use super::{
    Gateway, KernelState, ProcHandle, UpstreamSession, HEALTH_ENDPOINT, HEALTH_INTERVAL,
    HEALTH_MAX_FAILURES, MAX_RESTARTS_PER_WINDOW, READY_TIMEOUT, RESTART_WINDOW,
};
use crate::host_rpc::{
    self, classify_stdout_line, ConfigChangedHandler, HostCallHandler, HostRpcRouter,
    PendingHostCallHandler, PendingVaultHandler, ReadyInfo, StdoutLine, RES_PREFIX,
};
use crate::paths::{self, Paths};
use crate::platform;

/// F2：spawn 前必须从继承环境里删除的变量（代理、Node 注入、遥测、DeepSeek 专用 key）。
pub const STRIPPED_ENV: &[&str] = &[
    "NODE_OPTIONS",
    "ELECTRON_RUN_AS_NODE",
    "DEEPSEEK_API_KEY",
    "DEEPSEEK_BASE_URL",
    "DSH_TELEMETRY_OTLP_URL",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "GRPC_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "grpc_proxy",
];

/// F2：loopback 直连（本地 llama-server / 内核不能被系统代理接管）。
pub const NO_PROXY_LIST: &str = "127.0.0.1,localhost,::1";
/// F4：profile 唯一 bundle。
pub const PROFILE_BUNDLE: &str = "@mychat/dsh-kernel-bundle";
/// F4：profile 目录下的引导标记文件（记录期望 bundle 列表）。
pub const PROFILE_MARKER_FILE: &str = ".mychat-profile.json";
/// overlay 编译器超时（R19）。
pub const OVERLAY_TIMEOUT: Duration = Duration::from_secs(10);

/// 监管器命令。
pub(crate) enum SupervisorCmd {
    /// 计划内重启（不计退避）：改配置 / 改路由 / 恢复备份 / 手动重试。
    Restart { reason: String },
    /// 停内核并等待确认（备份恢复前）。
    Stop { ack: oneshot::Sender<()> },
    /// 进程退出。
    Shutdown,
}

// ── 纯策略函数（可单测）──────────────────────────────────────

/// F2：sidecar 必设环境变量（按顺序返回；不含任何 provider 密钥）。
#[must_use]
pub fn sidecar_env(generation: u64, paths: &Paths, llama_port: u16) -> Vec<(String, String)> {
    vec![
        (
            "DSH_HOME".to_string(),
            paths.dsh_home().to_string_lossy().into_owned(),
        ),
        (
            "DSH_AGENTS_HOME".to_string(),
            paths.dsh_agents_home().to_string_lossy().into_owned(),
        ),
        ("DSH_TELEMETRY_DISABLED".to_string(), "1".to_string()),
        ("NODE_ENV".to_string(), "production".to_string()),
        ("NO_PROXY".to_string(), NO_PROXY_LIST.to_string()),
        ("no_proxy".to_string(), NO_PROXY_LIST.to_string()),
        ("MYCHAT_GENERATION".to_string(), generation.to_string()),
        (
            "MYCHAT_DATA_ROOT".to_string(),
            paths.v6_root.to_string_lossy().into_owned(),
        ),
        ("MYCHAT_LLAMA_PORT".to_string(), llama_port.to_string()),
    ]
}

/// F14 退避：0.5s → 1s → 2s → 4s（封顶）。
#[must_use]
pub fn backoff_delay(attempt: u32) -> Duration {
    let millis = 500u64.saturating_mul(1u64 << attempt.min(3));
    Duration::from_millis(millis.min(4000))
}

/// 失败后的决策。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FailureDecision {
    Retry { attempt: u32, delay: Duration },
    Failed,
}

/// 60 秒滑动窗口内的自动重启计数（F14：窗口内 ≤3 次重启，超出判 `failed`）。
#[derive(Debug, Default)]
pub struct RestartWindow {
    failures: VecDeque<Instant>,
}

impl RestartWindow {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 记录一次失败并给出决策。`now` 可注入便于单测。
    pub fn record_and_decide(&mut self, now: Instant) -> FailureDecision {
        self.failures.push_back(now);
        while let Some(front) = self.failures.front() {
            if now.saturating_duration_since(*front) > RESTART_WINDOW {
                self.failures.pop_front();
            } else {
                break;
            }
        }
        let count = self.failures.len();
        if count > MAX_RESTARTS_PER_WINDOW {
            FailureDecision::Failed
        } else {
            let attempt = u32::try_from(count.saturating_sub(1)).unwrap_or(0);
            FailureDecision::Retry {
                attempt,
                delay: backoff_delay(attempt),
            }
        }
    }

    /// 清零（手动重启 / 计划内重启 / 就绪成功）。
    pub fn reset(&mut self) {
        self.failures.clear();
    }
}

/// F4：profile 包清单（`package.json` 内容）。
#[must_use]
pub fn profile_package_json() -> serde_json::Value {
    serde_json::json!({
        "name": "dsh-profile-mychat",
        "private": true,
        "dependencies": {},
        "dsh": { "profile": { "bundles": [PROFILE_BUNDLE] } }
    })
}

/// F4：`$DSH_HOME/profiles/mychat/{package.json, cordis.patch.yml, cordis.yml, .mychat-profile.json}` 启动前自愈写入。
/// - `.mychat-profile.json` 记录的 bundle 列表 ≠ 期望 或 `package.json` 缺失 → 重写 `package.json`、`cordis.patch.yml`（恒 `[]`）；
///   `cordis.yml` 仅在缺失时写 `[]`（由 launcher 负责后续重写）。记录一致 → 不覆盖用户已有的 `cordis.patch.yml`。
/// - **绝不触碰** `$DSH_HOME/cordis.patch.yml`（home 级 overlay 只归 `@mychat/kernel-overlay`）。
pub fn bootstrap_profile(paths: &Paths) -> Result<(), String> {
    let dir = paths.profile_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建 profile 目录失败: {e}"))?;
    let marker_path = dir.join(PROFILE_MARKER_FILE);
    let package_path = dir.join("package.json");
    let patch_path = dir.join("cordis.patch.yml");
    let cordis_path = dir.join("cordis.yml");

    let expected_marker = serde_json::json!({ "schema": 1, "bundles": [PROFILE_BUNDLE] });
    let marker_ok = std::fs::read_to_string(&marker_path)
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .is_some_and(|m| {
            m.get("bundles")
                .and_then(|b| b.as_array())
                .is_some_and(|arr| arr.iter().any(|v| v.as_str() == Some(PROFILE_BUNDLE)))
        });
    let needs_write = !marker_ok || !package_path.is_file() || !patch_path.is_file();

    if needs_write {
        write_atomic(
            &package_path,
            &serde_json::to_string_pretty(&profile_package_json()).unwrap_or_default(),
        )?;
        write_atomic(&patch_path, "[]\n")?;
        write_atomic(
            &marker_path,
            &serde_json::to_string(&expected_marker).unwrap_or_default(),
        )?;
    }
    if !cordis_path.is_file() {
        write_atomic(&cordis_path, "[]\n")?;
    }
    Ok(())
}

fn write_atomic(path: &std::path::Path, content: &str) -> Result<(), String> {
    let tmp = path.with_extension("tmp-mychat");
    std::fs::write(&tmp, content).map_err(|e| format!("写 {} 失败: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("落盘 {} 失败: {e}", path.display())
    })
}

/// overlay 编译器结果（R19）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OverlayOutcome {
    /// 编译器尚未装配（W5-A 产出前）——跳过，不阻断启动。
    Skipped,
    Ok,
    Failed(String),
}

// ── token → cookie 交换 / 健康探测（F9 / F14）─────────────────

/// F9：`GET <origin>/?token=<t>`（Host=上游 authority，不跟随 303）→ 取 `dsh-auth-*` cookie。
/// 错误文案一律不带 URL（URL 含 token）。
pub async fn exchange_cookie(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
) -> Result<String, String> {
    let url = format!("{origin}/?token={token}");
    let resp = client
        .get(&url)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("cookie 交换请求失败: {}", e.without_url()))?;
    let status = resp.status().as_u16();
    if status != 303 && status != 200 && status != 302 {
        return Err(format!("cookie 交换被拒: HTTP {status}"));
    }
    for value in resp.headers().get_all(reqwest::header::SET_COOKIE) {
        let Ok(raw) = value.to_str() else { continue };
        let pair = raw.split(';').next().unwrap_or_default().trim();
        if let Some((name, val)) = pair.split_once('=') {
            if name.starts_with("dsh-auth-") && !val.is_empty() {
                return Ok(format!("{name}={val}"));
            }
        }
    }
    Err("cookie 交换响应未包含 dsh-auth-* Set-Cookie".to_string())
}

/// F14：直连上游健康探测 `POST /api/permissionPresets/catalog`（带 Host+Cookie，无 Origin）。
pub async fn probe_health(client: &reqwest::Client, port: u16, cookie: &str) -> bool {
    let url = format!("http://127.0.0.1:{port}{HEALTH_ENDPOINT}");
    // 标准 DSH 一元 RPC 信封（F7）；裸 `{}` 会被网关判为 bad-request（ok:false）。
    let envelope = serde_json::json!({
        "type": "client-request",
        "rpcId": uuid::Uuid::new_v4().to_string(),
        "method": "permissionPresets/catalog",
        "payload": { "args": {} },
    });
    let Ok(resp) = client
        .post(&url)
        .header(reqwest::header::COOKIE, cookie)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(envelope.to_string())
        .timeout(Duration::from_secs(5))
        .send()
        .await
    else {
        return false;
    };
    if resp.status().as_u16() != 200 {
        return false;
    }
    resp.text()
        .await
        .is_ok_and(|body| body.contains("\"ok\":true"))
}

/// R19：spawn 前调用 `node.exe <kernel>/app/node_modules/@mychat/kernel-overlay/lib/cli.js
/// --home <DSH_HOME> --data-root <v6>`（超时 10s）。CLI 尚未装配 → `Skipped`。
pub async fn run_overlay_compiler(gw: &Gateway) -> OverlayOutcome {
    let cli = paths::kernel_overlay_cli(&gw.resource_dir);
    if !cli.is_file() {
        return OverlayOutcome::Skipped;
    }
    let node = paths::kernel_node_exe(&gw.resource_dir);
    if !node.is_file() {
        return OverlayOutcome::Failed(format!(
            "overlay 编译器存在但 node.exe 缺失: {}",
            node.display()
        ));
    }
    let mut cmd = tokio::process::Command::new(&node);
    cmd.arg(&cli)
        .arg("--home")
        .arg(gw.paths.dsh_home())
        .arg("--data-root")
        .arg(&gw.paths.v6_root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    platform::hide_console_tokio(&mut cmd);
    cmd.kill_on_drop(true);
    let child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return OverlayOutcome::Failed(format!("启动 overlay 编译器失败: {e}")),
    };
    match tokio::time::timeout(OVERLAY_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(out)) if out.status.success() => OverlayOutcome::Ok,
        Ok(Ok(out)) => {
            let tail = String::from_utf8_lossy(&out.stderr);
            let tail: String = tail
                .chars()
                .rev()
                .take(2000)
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            OverlayOutcome::Failed(format!(
                "overlay 编译器退出码 {:?}: {}",
                out.status.code(),
                tail.trim()
            ))
        }
        Ok(Err(e)) => OverlayOutcome::Failed(format!("等待 overlay 编译器失败: {e}")),
        Err(_) => OverlayOutcome::Failed(format!(
            "overlay 编译器超时（{}s）",
            OVERLAY_TIMEOUT.as_secs()
        )),
    }
}

// ── 子进程管理 ────────────────────────────────────────────────

struct Running {
    child: Child,
    pid: u32,
    job: Option<Arc<platform::ProcessGroup>>,
    session: UpstreamSession,
}

/// `taskkill /PID <pid> /T /F` 兜底（Windows）或 `kill -KILL -<pgid>`（Unix）。同步、吞错。
pub fn taskkill_tree_blocking(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        platform::hide_console_std(&mut cmd);
        let _ = cmd.status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-KILL", &format!("-{pid}")])
            .status();
    }
}

async fn kill_running(gw: &Gateway, running: &mut Running) {
    kill_child(gw, &mut running.child, running.pid, running.job.as_ref()).await;
}

async fn kill_child(
    gw: &Gateway,
    child: &mut Child,
    pid: u32,
    job: Option<&Arc<platform::ProcessGroup>>,
) {
    if let Some(j) = job {
        j.terminate();
    }
    let _ = child.start_kill();
    let waited = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
    if waited.is_err() {
        // 2s 内没退出：taskkill /T /F 兜底，再等 1s，最后直接 kill。
        taskkill_tree_blocking(pid);
        let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
        let _ = child.kill().await;
    }
    let mut proc = gw
        .proc
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if proc.as_ref().is_some_and(|p| p.pid == pid) {
        *proc = None;
    }
}

struct Spawned {
    child: Child,
    pid: u32,
    job: Option<Arc<platform::ProcessGroup>>,
    ready_rx: oneshot::Receiver<Result<String, String>>,
}

async fn spawn_sidecar(
    gw: &Arc<Gateway>,
    generation: u64,
) -> Result<(Spawned, Option<String>), String> {
    let node = paths::kernel_node_exe(&gw.resource_dir);
    let bin = paths::kernel_bin_js(&gw.resource_dir);
    if !node.is_file() {
        return Err(format!("内核资源缺失（node）: {}", node.display()));
    }
    if !bin.is_file() {
        return Err(format!("内核资源缺失（dsh bin.js）: {}", bin.display()));
    }
    gw.paths
        .ensure_v6_dirs()
        .map_err(|e| format!("创建 v6 目录失败: {e}"))?;
    bootstrap_profile(&gw.paths)?;

    // R19：预启动 overlay 编译器（失败不阻断，但记入 error 与日志）。
    let overlay_error = match run_overlay_compiler(gw).await {
        OverlayOutcome::Ok | OverlayOutcome::Skipped => None,
        OverlayOutcome::Failed(msg) => {
            gw.push_log(&format!(
                "[supervisor] overlay 编译失败（沿用已有 overlay）: {msg}"
            ));
            Some(format!("overlay 编译失败: {msg}"))
        }
    };

    let mut cmd = tokio::process::Command::new(&node);
    cmd.arg(&bin).arg("--profile").arg("mychat");
    cmd.current_dir(gw.paths.workspace_dir());
    for key in STRIPPED_ENV {
        cmd.env_remove(key);
    }
    for (key, value) in sidecar_env(generation, &gw.paths, gw.llama_port) {
        cmd.env(key, value);
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd.kill_on_drop(true);
    platform::hide_console_tokio(&mut cmd);
    #[cfg(unix)]
    {
        // 预留：非 Windows 让子进程自成进程组，便于整组回收。
        cmd.process_group(0);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("spawn sidecar 失败: {e}"))?;
    let pid = child.id().unwrap_or(0);
    let job = match platform::ProcessGroup::create() {
        Ok(j) => {
            if let Err(e) = j.attach_pid(pid) {
                // 不能加入 Job 不阻止启动；退出兜底还有 taskkill /T /F。
                gw.push_log(&format!(
                    "[supervisor] 加入 Job Object 失败（将用 taskkill 兜底）: {e}"
                ));
            }
            Some(Arc::new(j))
        }
        Err(e) => {
            gw.push_log(&format!(
                "[supervisor] 创建 Job Object 失败（将用 taskkill 兜底）: {e}"
            ));
            None
        }
    };
    *gw.proc
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(ProcHandle {
        pid,
        job: job.clone(),
    });

    let stdin = child.stdin.take().ok_or("sidecar stdin 不可用")?;
    let stdout = child.stdout.take().ok_or("sidecar stdout 不可用")?;
    let stderr = child.stderr.take().ok_or("sidecar stderr 不可用")?;
    let stdin = Arc::new(Mutex::new(stdin));
    let (ready_tx, ready_rx) = oneshot::channel();
    spawn_stdout_pump(gw.clone(), stdout, stdin.clone(), ready_tx);
    spawn_stderr_pump(gw.clone(), stderr);
    Ok((
        Spawned {
            child,
            pid,
            job,
            ready_rx,
        },
        overlay_error,
    ))
}

/// 持续读取 sidecar stdout：就绪行 → `ready_tx`；请求 → 路由并写回 stdin；
/// 响应 → 完成待决表；其余行 → 日志。
fn spawn_stdout_pump(
    gw: Arc<Gateway>,
    stdout: tokio::process::ChildStdout,
    stdin: Arc<Mutex<ChildStdin>>,
    ready_tx: oneshot::Sender<Result<String, String>>,
) {
    tokio::spawn(async move {
        let mut ready_tx = Some(ready_tx);
        let mut lines = BufReader::new(stdout).lines();
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => match classify_stdout_line(&line) {
                    StdoutLine::Ready(payload) => {
                        if let Some(tx) = ready_tx.take() {
                            let _ = tx.send(Ok(payload));
                        } else {
                            gw.push_log("[kernel] 重复的 mychat-ready 行（已忽略）");
                        }
                    }
                    StdoutLine::Request(req) => {
                        let resp = gw.rpc_router().route(&req);
                        let encoded = host_rpc::encode_line(RES_PREFIX, &resp);
                        let mut w = stdin.lock().await;
                        let ok = w.write_all(encoded.as_bytes()).await.is_ok()
                            && w.write_all(b"\n").await.is_ok()
                            && w.flush().await.is_ok();
                        if !ok {
                            gw.push_log("[kernel] 写 stdin（mychat-res）失败");
                            break;
                        }
                    }
                    StdoutLine::Response(resp) => {
                        if !gw.pending.complete(&resp) {
                            gw.push_log(&format!(
                                "[kernel] 收到未知 id 的 mychat-res: {}",
                                resp.id
                            ));
                        }
                    }
                    StdoutLine::Event(ev) => {
                        // 单向通知：`kernel.configChanged` 同时兼容 notify 形态（dsh-host 示例用 notify 发它）——
                        // 走同一 config_changed 处理器（重编译 overlay → 计划内重启）；其余仅记日志。
                        if ev.name == "kernel.configChanged" {
                            if let Err(err) = gw
                                .rpc_router()
                                .dispatch("kernel.configChanged", &ev.payload)
                            {
                                gw.push_log(&format!(
                                    "[kernel-event] kernel.configChanged 被拒: {} {}",
                                    err.code, err.message
                                ));
                            }
                        } else {
                            gw.push_log(&format!("[kernel-event] {}", ev.name));
                        }
                    }
                    StdoutLine::Other(l) => gw.push_log(&format!("[kernel] {l}")),
                    StdoutLine::Malformed(m) => gw.push_log(&format!("[kernel] {m}")),
                },
                Ok(None) => break,
                Err(e) => {
                    gw.push_log(&format!("[kernel] stdout 读取错误: {e}"));
                    break;
                }
            }
        }
        if let Some(tx) = ready_tx.take() {
            let _ = tx.send(Err("内核 stdout 在就绪前结束".to_string()));
        }
    });
}

fn spawn_stderr_pump(gw: Arc<Gateway>, stderr: tokio::process::ChildStderr) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => gw.push_log(&format!("[stderr] {line}")),
                Ok(None) => break,
                Err(e) => {
                    gw.push_log(&format!("[stderr] 读取错误: {e}"));
                    break;
                }
            }
        }
    });
}

/// 等就绪（≤30s）→ token→cookie → 首次健康探测。
async fn wait_ready(
    gw: &Arc<Gateway>,
    spawned: &mut Spawned,
) -> Result<(ReadyInfo, String, u16), String> {
    let deadline = TokioInstant::now() + READY_TIMEOUT;
    let ready_payload = tokio::select! {
        r = &mut spawned.ready_rx => match r {
            Ok(Ok(payload)) => Ok(payload),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("内核 stdout 在就绪前关闭".to_string()),
        },
        status = spawned.child.wait() => Err(match status {
            Ok(s) => format!("sidecar 在就绪前退出（{s}）"),
            Err(e) => format!("等待 sidecar 退出失败: {e}"),
        }),
        () = tokio::time::sleep_until(deadline) => Err(format!("就绪超时（{}s）", READY_TIMEOUT.as_secs())),
    };
    let info = host_rpc::parse_ready(&ready_payload?)?;
    let port = host_rpc::parse_loopback_origin(&info.origin)
        .ok_or_else(|| "mychat-ready origin 不是 http://127.0.0.1:<port>".to_string())?;
    let cookie = exchange_cookie(&gw.client, &info.origin, &info.token)
        .await
        .map_err(|e| format!("token→cookie 交换失败: {e}"))?;
    if !probe_health(&gw.client, port, &cookie).await {
        return Err("就绪后首次健康探测失败（POST /api/permissionPresets/catalog）".to_string());
    }
    Ok((info, cookie, port))
}

enum ExitKind {
    Crashed(String),
    PlannedRestart,
    Stopped,
    Shutdown,
}

/// 监管器主循环。启动时由 [`super::init`] 调用。
pub fn start(gw: Arc<Gateway>) {
    let (tx, rx) = mpsc::unbounded_channel();
    *gw.cmd_tx
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(tx.clone());
    // RPC 路由：configChanged → 计划内重启（重编译 overlay + 重启）；vault/host.call 待 W4-A。
    gw.set_rpc_router(HostRpcRouter::new(
        Arc::new(PendingVaultHandler) as Arc<dyn crate::host_rpc::VaultHandler>,
        Arc::new(super::GatewayConfigHandler { tx }) as Arc<dyn ConfigChangedHandler>,
        Arc::new(PendingHostCallHandler) as Arc<dyn HostCallHandler>,
    ));
    tauri::async_runtime::spawn(supervise(gw, rx));
}

async fn supervise(gw: Arc<Gateway>, mut rx: mpsc::UnboundedReceiver<SupervisorCmd>) {
    let mut generation: u64 = 0;
    let mut window = RestartWindow::new();
    let mut kernel_version = String::new();

    'outer: loop {
        let next_gen = generation + 1;
        gw.set_status(KernelState::Starting, generation, &kernel_version, None);

        // ── spawn + 等就绪 ────────────────────────────────────
        let (mut spawned, overlay_error) = match spawn_sidecar(&gw, next_gen).await {
            Ok(pair) => pair,
            Err(e) => {
                match handle_failure(&gw, &mut rx, &mut window, &kernel_version, generation, e)
                    .await
                {
                    FailureNext::Retry => continue 'outer,
                    FailureNext::Exit => return,
                }
            }
        };
        let ready = wait_ready(&gw, &mut spawned).await;
        let (info, cookie, port) = match ready {
            Ok(v) => v,
            Err(e) => {
                kill_child(&gw, &mut spawned.child, spawned.pid, spawned.job.as_ref()).await;
                match handle_failure(&gw, &mut rx, &mut window, &kernel_version, generation, e)
                    .await
                {
                    FailureNext::Retry => continue 'outer,
                    FailureNext::Exit => return,
                }
            }
        };

        // ── 就绪 ──────────────────────────────────────────────
        let kv = info.kernel.clone().unwrap_or_default();
        let session = UpstreamSession {
            generation: next_gen,
            origin: info.origin.clone(),
            port,
            token: info.token.clone(),
            cookie,
        };
        generation = next_gen;
        kernel_version.clone_from(&kv);
        window.reset();
        gw.set_session(Some(session.clone()));
        gw.set_status(
            KernelState::Ready,
            generation,
            &kernel_version,
            overlay_error,
        );
        gw.push_log(&format!(
            "[supervisor] 内核就绪 generation={generation} port={port} version={kv}"
        ));

        // ── 监控 ──────────────────────────────────────────────
        let mut running = Running {
            child: spawned.child,
            pid: spawned.pid,
            job: spawned.job.clone(),
            session,
        };
        let mut health =
            tokio::time::interval_at(TokioInstant::now() + HEALTH_INTERVAL, HEALTH_INTERVAL);
        let mut consecutive_health_failures = 0u32;
        let exit = loop {
            tokio::select! {
                cmd = rx.recv() => {
                    match cmd {
                        Some(SupervisorCmd::Restart { reason }) => {
                            gw.push_log(&format!("[supervisor] 计划内重启: {reason}"));
                            gw.set_session(None);
                            gw.set_status(KernelState::Restarting, generation, &kernel_version, None);
                            kill_running(&gw, &mut running).await;
                            break ExitKind::PlannedRestart;
                        }
                        Some(SupervisorCmd::Stop { ack }) => {
                            gw.push_log("[supervisor] 收到 Stop：停内核（备份恢复）");
                            gw.set_session(None);
                            kill_running(&gw, &mut running).await;
                            let _ = ack.send(());
                            break ExitKind::Stopped;
                        }
                        Some(SupervisorCmd::Shutdown) | None => {
                            gw.set_session(None);
                            kill_running(&gw, &mut running).await;
                            break ExitKind::Shutdown;
                        }
                    }
                }
                status = running.child.wait() => {
                    let msg = match status {
                        Ok(s) => format!("sidecar 退出: {s}"),
                        Err(e) => format!("sidecar wait 错误: {e}"),
                    };
                    break ExitKind::Crashed(msg);
                }
                _ = health.tick() => {
                    if probe_health(&gw.client, running.session.port, &running.session.cookie).await {
                        consecutive_health_failures = 0;
                    } else {
                        consecutive_health_failures += 1;
                        gw.push_log(&format!("[supervisor] 健康探测失败 {consecutive_health_failures}/{HEALTH_MAX_FAILURES}"));
                        if consecutive_health_failures >= HEALTH_MAX_FAILURES {
                            break ExitKind::Crashed("连续健康探测失败".to_string());
                        }
                    }
                }
            }
        };
        gw.set_session(None);

        match exit {
            ExitKind::Shutdown => {
                kill_running(&gw, &mut running).await;
                return;
            }
            ExitKind::Stopped => {
                // 进程已停；等 Restart / Shutdown。期间状态保持 restarting。
                gw.set_status(KernelState::Restarting, generation, &kernel_version, None);
                loop {
                    match rx.recv().await {
                        Some(SupervisorCmd::Restart { reason }) => {
                            gw.push_log(&format!("[supervisor] 恢复启动: {reason}"));
                            window.reset();
                            continue 'outer;
                        }
                        Some(SupervisorCmd::Stop { ack }) => {
                            let _ = ack.send(());
                        }
                        Some(SupervisorCmd::Shutdown) | None => return,
                    }
                }
            }
            ExitKind::PlannedRestart => {
                kill_running(&gw, &mut running).await;
                window.reset();
                continue 'outer;
            }
            ExitKind::Crashed(reason) => {
                kill_running(&gw, &mut running).await;
                match handle_failure(
                    &gw,
                    &mut rx,
                    &mut window,
                    &kernel_version,
                    generation,
                    reason,
                )
                .await
                {
                    FailureNext::Retry => continue 'outer,
                    FailureNext::Exit => return,
                }
            }
        }
    }
}

enum FailureNext {
    Retry,
    Exit,
}

/// 非预期失败：退避后重试，或退避耗尽进入 `failed` 等显式重启。
async fn handle_failure(
    gw: &Arc<Gateway>,
    rx: &mut mpsc::UnboundedReceiver<SupervisorCmd>,
    window: &mut RestartWindow,
    kernel_version: &str,
    generation: u64,
    reason: String,
) -> FailureNext {
    gw.set_session(None);
    gw.push_log(&format!("[supervisor] 内核不可用: {reason}"));
    match window.record_and_decide(Instant::now()) {
        FailureDecision::Retry { attempt, delay } => {
            gw.set_status(
                KernelState::Restarting,
                generation,
                kernel_version,
                Some(reason),
            );
            gw.push_log(&format!(
                "[supervisor] 第 {} 次自动重启，退避 {}ms",
                attempt + 1,
                delay.as_millis()
            ));
            let sleep = tokio::time::sleep(delay);
            tokio::pin!(sleep);
            loop {
                tokio::select! {
                    () = &mut sleep => return FailureNext::Retry,
                    cmd = rx.recv() => match cmd {
                        Some(SupervisorCmd::Restart { reason }) => {
                            gw.push_log(&format!("[supervisor] 退避期间收到手动重启: {reason}"));
                            window.reset();
                            return FailureNext::Retry;
                        }
                        Some(SupervisorCmd::Stop { ack }) => {
                            let _ = ack.send(());
                            return FailureNext::Exit;
                        }
                        Some(SupervisorCmd::Shutdown) | None => return FailureNext::Exit,
                    }
                }
            }
        }
        FailureDecision::Failed => {
            gw.set_status(
                KernelState::Failed,
                generation,
                kernel_version,
                Some(reason),
            );
            gw.push_log("[supervisor] 自动重启次数超限（60s 内 >3 次），进入 failed；等待手动重试");
            loop {
                match rx.recv().await {
                    Some(SupervisorCmd::Restart { reason }) => {
                        gw.push_log(&format!("[supervisor] 手动重试: {reason}"));
                        window.reset();
                        return FailureNext::Retry;
                    }
                    Some(SupervisorCmd::Stop { ack }) => {
                        let _ = ack.send(());
                        return FailureNext::Exit;
                    }
                    Some(SupervisorCmd::Shutdown) | None => return FailureNext::Exit,
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_paths(tag: &str) -> (Paths, std::path::PathBuf) {
        let base = std::env::temp_dir().join(format!(
            "my-chat-sup-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        (Paths::new(base.clone()), base)
    }

    #[test]
    fn sidecar_env_sets_required_vars_and_no_provider_keys() {
        let paths = Paths::new(std::path::PathBuf::from(
            r"C:\Users\u\AppData\Roaming\com.my-chat",
        ));
        let env = sidecar_env(7, &paths, 8143);
        let map: std::collections::HashMap<_, _> = env.iter().cloned().collect();
        assert_eq!(
            map.get("DSH_HOME").unwrap(),
            &r"C:\Users\u\AppData\Roaming\com.my-chat\v6\dsh-home"
        );
        assert_eq!(
            map.get("DSH_AGENTS_HOME").unwrap(),
            &r"C:\Users\u\AppData\Roaming\com.my-chat\v6\dsh-home\agents"
        );
        assert_eq!(map.get("DSH_TELEMETRY_DISABLED").unwrap(), "1");
        assert_eq!(map.get("NODE_ENV").unwrap(), "production");
        assert_eq!(map.get("NO_PROXY").unwrap(), "127.0.0.1,localhost,::1");
        assert_eq!(map.get("no_proxy").unwrap(), "127.0.0.1,localhost,::1");
        assert_eq!(map.get("MYCHAT_GENERATION").unwrap(), "7");
        assert_eq!(
            map.get("MYCHAT_DATA_ROOT").unwrap(),
            r"C:\Users\u\AppData\Roaming\com.my-chat\v6"
        );
        assert_eq!(map.get("MYCHAT_LLAMA_PORT").unwrap(), "8143");
        // 不得注入任何 provider 密钥类变量（R5）
        for (key, _) in &env {
            assert!(
                !key.ends_with("_API_KEY") && !key.contains("DEEPSEEK") && !key.contains("OPENAI"),
                "不得注入 provider 密钥变量: {key}"
            );
        }
        // 所有 F2 要求删除的变量都在 STRIPPED_ENV 里
        for k in [
            "NODE_OPTIONS",
            "ELECTRON_RUN_AS_NODE",
            "DEEPSEEK_API_KEY",
            "DEEPSEEK_BASE_URL",
            "DSH_TELEMETRY_OTLP_URL",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "http_proxy",
            "https_proxy",
            "all_proxy",
        ] {
            assert!(STRIPPED_ENV.contains(&k), "缺少待删除 env: {k}");
        }
    }

    #[test]
    fn backoff_follows_freeze_schedule() {
        assert_eq!(backoff_delay(0), Duration::from_millis(500));
        assert_eq!(backoff_delay(1), Duration::from_millis(1000));
        assert_eq!(backoff_delay(2), Duration::from_millis(2000));
        assert_eq!(backoff_delay(3), Duration::from_millis(4000));
        assert_eq!(backoff_delay(9), Duration::from_millis(4000), "封顶 4s");
    }

    #[test]
    fn restart_window_allows_three_restarts_per_minute_then_failed() {
        let mut w = RestartWindow::new();
        let t0 = Instant::now();
        assert_eq!(
            w.record_and_decide(t0),
            FailureDecision::Retry {
                attempt: 0,
                delay: Duration::from_millis(500)
            }
        );
        assert_eq!(
            w.record_and_decide(t0 + Duration::from_secs(1)),
            FailureDecision::Retry {
                attempt: 1,
                delay: Duration::from_millis(1000)
            }
        );
        assert_eq!(
            w.record_and_decide(t0 + Duration::from_secs(3)),
            FailureDecision::Retry {
                attempt: 2,
                delay: Duration::from_millis(2000)
            }
        );
        // 第 4 次落在 60s 窗口内 → failed
        assert_eq!(
            w.record_and_decide(t0 + Duration::from_secs(7)),
            FailureDecision::Failed
        );
        // 62s 时：t0 与 t0+1 已滑出 60s 窗口，但 t0+3、t0+7 仍在 → 第 3 次重试（退避 2s）
        assert_eq!(
            w.record_and_decide(t0 + Duration::from_secs(62)),
            FailureDecision::Retry {
                attempt: 2,
                delay: Duration::from_millis(2000)
            }
        );
        // 70s 时窗口内旧失败全部滑出 → 重新从第 1 次（0.5s）开始
        w.reset();
        assert!(matches!(
            w.record_and_decide(t0 + Duration::from_secs(70)),
            FailureDecision::Retry { attempt: 0, .. }
        ));
    }

    #[test]
    fn bootstrap_profile_writes_required_files_and_respects_user_patch() {
        let (paths, base) = temp_paths("profile");
        bootstrap_profile(&paths).expect("首次引导");
        let dir = paths.profile_dir();
        let pkg: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("package.json")).unwrap())
                .unwrap();
        assert_eq!(pkg["dsh"]["profile"]["bundles"][0], PROFILE_BUNDLE);
        assert_eq!(
            std::fs::read_to_string(dir.join("cordis.patch.yml")).unwrap(),
            "[]\n"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("cordis.yml")).unwrap(),
            "[]\n"
        );
        let marker: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join(PROFILE_MARKER_FILE)).unwrap())
                .unwrap();
        assert_eq!(marker["schema"], 1);
        assert_eq!(marker["bundles"][0], PROFILE_BUNDLE);
        assert!(!paths.home_overlay().exists(), "不得触碰 home 级 overlay");

        // 记录一致时：保留用户 cordis.patch.yml 内容
        std::fs::write(dir.join("cordis.patch.yml"), "- id: user\n").unwrap();
        bootstrap_profile(&paths).expect("二次引导");
        assert_eq!(
            std::fs::read_to_string(dir.join("cordis.patch.yml")).unwrap(),
            "- id: user\n"
        );

        // bundle 列表变了：重写 package.json 与 cordis.patch.yml（恒 []）
        std::fs::write(
            dir.join(PROFILE_MARKER_FILE),
            r#"{"schema":1,"bundles":["@other/bundle"]}"#,
        )
        .unwrap();
        bootstrap_profile(&paths).expect("升级引导");
        assert_eq!(
            std::fs::read_to_string(dir.join("cordis.patch.yml")).unwrap(),
            "[]\n"
        );
        assert!(!paths.home_overlay().exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn bootstrap_profile_rewrites_when_package_missing() {
        let (paths, base) = temp_paths("pkg-missing");
        bootstrap_profile(&paths).expect("首次");
        std::fs::remove_file(paths.profile_dir().join("package.json")).unwrap();
        bootstrap_profile(&paths).expect("package 缺失应重写");
        assert!(paths.profile_dir().join("package.json").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn overlay_compiler_skipped_when_cli_absent() {
        let (paths, base) = temp_paths("overlay");
        // W5 回归：resource_dir 必须指向不存在的**绝对**临时目录。旧夹具用空相对路径，
        // 装配 overlay CLI 后会相对 cwd 命中 src-tauri/resources/kernel 的真编译器而返回 Ok。
        let no_res = super::super::absent_resource_dir();
        let gw = super::super::for_tests_with_resource_dir(paths, "n", None, no_res);
        let cli = paths::kernel_overlay_cli(&gw.resource_dir);
        assert!(
            gw.resource_dir.is_absolute() && cli.is_absolute(),
            "夹具不得依赖 cwd: resource_dir={:?} cli={}",
            gw.resource_dir,
            cli.display()
        );
        assert!(!cli.is_file(), "测试前提：CLI 不应存在: {}", cli.display());
        assert_eq!(run_overlay_compiler(&gw).await, OverlayOutcome::Skipped);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// 假 overlay CLI：把实参写进同目录 `ran.json`；同目录出现 `fail.flag` 时退出码 7 失败。
    const FAKE_OVERLAY_CLI_JS: &str = r"
const fs = require('fs');
const path = require('path');
const here = __dirname;
const argv = process.argv.slice(2);
fs.writeFileSync(path.join(here, 'ran.json'), JSON.stringify({ argv, execPath: process.execPath }));
if (argv.length !== 4 || argv[0] !== '--home' || argv[2] !== '--data-root') {
  console.error('unexpected argv: ' + JSON.stringify(argv));
  process.exit(2);
}
if (fs.existsSync(path.join(here, 'fail.flag'))) {
  console.error('overlay boom (fake)');
  process.exit(7);
}
";

    /// 找一份真实 node 可执行文件：优先仓库装配物（`resources/kernel/node`），其次 PATH。
    fn find_real_node() -> Option<std::path::PathBuf> {
        let name = if cfg!(windows) { "node.exe" } else { "node" };
        let assembled = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("kernel")
            .join("node")
            .join(name);
        if assembled.is_file() {
            return Some(assembled);
        }
        let path = std::env::var_os("PATH")?;
        std::env::split_paths(&path)
            .map(|dir| dir.join(name))
            .find(|cand| cand.is_file())
    }

    /// 优先硬链接 / 符号链接（省去拷贝 ~90MB），失败再退回复制。
    fn link_or_copy(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
        if std::fs::hard_link(src, dst).is_ok() {
            return Ok(());
        }
        #[cfg(unix)]
        if std::os::unix::fs::symlink(src, dst).is_ok() {
            return Ok(());
        }
        std::fs::copy(src, dst).map(|_| ())
    }

    /// 在临时 `resource_dir` 下铺一份假内核装配物：假 overlay `cli.js`，并按需放置真实
    /// `node/node.exe`（`node_src=None` 时不放，用于验证「CLI 在但 node 缺失」）。
    /// 返回 `(base, resource_dir, cli 所在目录)`；调用方负责删除 `base`。
    fn fake_overlay_resources(
        tag: &str,
        node_src: Option<&std::path::Path>,
    ) -> (std::path::PathBuf, std::path::PathBuf, std::path::PathBuf) {
        let (_paths, base) = temp_paths(tag);
        let res = base.join("res");
        let cli = paths::kernel_overlay_cli(&res);
        let cli_dir = cli.parent().expect("cli 应有父目录").to_path_buf();
        std::fs::create_dir_all(&cli_dir).unwrap();
        std::fs::write(&cli, FAKE_OVERLAY_CLI_JS).unwrap();
        if let Some(src) = node_src {
            let node = paths::kernel_node_exe(&res);
            std::fs::create_dir_all(node.parent().expect("node 应有父目录")).unwrap();
            link_or_copy(src, &node).expect("放置假 node.exe");
        }
        (base, res, cli_dir)
    }

    #[tokio::test]
    async fn overlay_compiler_runs_cli_and_reports_ok_or_failed_by_exit_code() {
        let Some(node_src) = find_real_node() else {
            eprintln!(
                "跳过：找不到真实 node 可执行文件（装配物 resources/kernel/node 与 PATH 均无）"
            );
            return;
        };
        let (res_base, res, cli_dir) = fake_overlay_resources("overlay-ok", Some(&node_src));
        let (paths, v6_base) = temp_paths("overlay-ok-v6");
        let dsh_home = paths.dsh_home();
        let v6_root = paths.v6_root.clone();
        let gw = super::super::for_tests_with_resource_dir(paths, "n", None, res);
        let expected_node = paths::kernel_node_exe(&gw.resource_dir);

        // CLI 存在 + node 存在 + 退出码 0 → Ok
        assert_eq!(run_overlay_compiler(&gw).await, OverlayOutcome::Ok);

        // 假 CLI 确实被 node 执行：冻结实参形态；执行的正是临时 resource_dir 里的 node
        let ran: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(cli_dir.join("ran.json")).unwrap())
                .unwrap();
        assert_eq!(
            ran["argv"],
            serde_json::json!([
                "--home",
                dsh_home.to_string_lossy(),
                "--data-root",
                v6_root.to_string_lossy()
            ])
        );
        let exec = std::path::PathBuf::from(ran["execPath"].as_str().expect("execPath"));
        assert_eq!(
            exec.file_name(),
            expected_node.file_name(),
            "execPath={}",
            exec.display()
        );
        assert_eq!(
            std::fs::canonicalize(&exec).unwrap(),
            std::fs::canonicalize(&expected_node).unwrap(),
            "应执行临时 resource_dir 下的 node，而非 PATH 上的其它 node"
        );

        // 非 0 退出 → Failed（带退出码与 stderr 尾部）
        std::fs::write(cli_dir.join("fail.flag"), "1").unwrap();
        match run_overlay_compiler(&gw).await {
            OverlayOutcome::Failed(msg) => {
                assert!(msg.contains("退出码 Some(7)"), "{msg}");
                assert!(msg.contains("overlay boom (fake)"), "{msg}");
            }
            other => panic!("非 0 退出应返回 Failed，实测 {other:?}"),
        }
        let _ = std::fs::remove_dir_all(&res_base);
        let _ = std::fs::remove_dir_all(&v6_base);
    }

    #[tokio::test]
    async fn overlay_compiler_fails_when_cli_present_but_node_missing() {
        let (res_base, res, _cli_dir) = fake_overlay_resources("overlay-nonode", None);
        let (paths, v6_base) = temp_paths("overlay-nonode-v6");
        let gw = super::super::for_tests_with_resource_dir(paths, "n", None, res);
        match run_overlay_compiler(&gw).await {
            OverlayOutcome::Failed(msg) => {
                assert!(msg.contains("node.exe 缺失"), "{msg}");
                assert!(msg.contains("overlay 编译器存在"), "{msg}");
            }
            other => panic!("CLI 在而 node 缺失应返回 Failed，实测 {other:?}"),
        }
        let _ = std::fs::remove_dir_all(&res_base);
        let _ = std::fs::remove_dir_all(&v6_base);
    }

    #[tokio::test]
    async fn exchange_cookie_and_health_probe_against_fake_upstream() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            // 连接 1：cookie 交换
            let (mut s, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let n = s.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req.starts_with("GET /?token=tok123 HTTP/1.1"), "{req}");
            s.write_all(b"HTTP/1.1 303 See Other\r\nSet-Cookie: dsh-auth-abc=v1.sig; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict\r\nLocation: ./\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").await.unwrap();
            drop(s);
            // 连接 2：健康探测（200 且 ok:true）
            let (mut s, _) = listener.accept().await.unwrap();
            let n = s.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(
                req.starts_with("POST /api/permissionPresets/catalog HTTP/1.1"),
                "{req}"
            );
            assert!(
                req.to_ascii_lowercase()
                    .contains("cookie: dsh-auth-abc=v1.sig"),
                "{req}"
            );
            assert!(
                !req.to_ascii_lowercase().contains("origin:"),
                "健康探测不得带 Origin: {req}"
            );
            assert!(
                req.contains("\"type\":\"client-request\"")
                    && req.contains("\"method\":\"permissionPresets/catalog\""),
                "健康探测必须是标准 RPC 信封: {req}"
            );
            let body = "{\"type\":\"server-response\",\"ok\":true}";
            s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let origin = format!("http://127.0.0.1:{port}");
        let cookie = exchange_cookie(&client, &origin, "tok123")
            .await
            .expect("应换到 cookie");
        assert_eq!(cookie, "dsh-auth-abc=v1.sig");
        assert!(probe_health(&client, port, &cookie).await);
        assert!(
            !probe_health(&client, port, "dsh-auth-abc=wrong").await,
            "错误 cookie 应失败（服务端已关）"
        );
        server.await.unwrap();
    }

    #[tokio::test]
    async fn exchange_cookie_reports_http_status_without_leaking_token() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 1024];
            let _ = s.read(&mut buf).await.unwrap();
            let _ = s
                .write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n")
                .await
                .unwrap();
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let err = exchange_cookie(
            &client,
            &format!("http://127.0.0.1:{port}"),
            "SECRET-TOKEN-XYZ",
        )
        .await
        .expect_err("401 应失败");
        assert!(err.contains("401"), "{err}");
        assert!(
            !err.contains("SECRET-TOKEN-XYZ"),
            "错误文案不得含 token: {err}"
        );
    }
}
