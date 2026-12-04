// src/commands/llama.rs :: lifecycle (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use serde::{Deserialize, Serialize};
use std::net::TcpListener;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::process::{Child, Command};

use super::config::allocate_port;

use super::process::kill_process_tree;

use super::types::{
    HealthOptions, LlamaConfig, ManagedLlama, CREATE_NO_WINDOW, DEFAULT_CTX_SIZE,
    DEFAULT_N_GPU_LAYERS, STOP_WAIT_TIMEOUT,
};

/// spawn + 等待就绪；失败路径统一杀进程树并回收。
pub(crate) async fn start_managed(
    cfg: &LlamaConfig,
    health: HealthOptions,
) -> Result<ManagedLlama, String> {
    let port = cfg.port.map_or_else(allocate_port, Ok)?;
    let ctx_size = cfg.ctx_size.unwrap_or(DEFAULT_CTX_SIZE);
    let n_gpu_layers = cfg.n_gpu_layers.unwrap_or(DEFAULT_N_GPU_LAYERS);

    let mut cmd = Command::new(&cfg.server_path);
    cmd.arg("-m")
        .arg(&cfg.model_path)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("-c")
        .arg(ctx_size.to_string())
        .arg("-ngl")
        .arg(n_gpu_layers.to_string())
        .arg("--jinja");
    if let Some(extra) = &cfg.extra_args {
        cmd.args(extra);
    }
    // 不接管道：GUI 进程里没人读 stdout/stderr，接管道反而有写满阻塞的风险。
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let child = cmd
        .spawn()
        .map_err(|e| format!("启动 llama-server 失败（{}）: {e}", cfg.server_path))?;
    let pid = child
        .id()
        .ok_or_else(|| "无法获取 llama-server 的进程 PID".to_string())?;
    let mut managed = ManagedLlama { child, pid, port };
    if let Err(e) = wait_until_healthy(&mut managed.child, port, health).await {
        stop_managed(managed).await;
        return Err(e);
    }
    // 指定端口上可能已有别的服务应答 /health：再确认一次自己的进程还活着。
    if let Ok(Some(status)) = managed.child.try_wait() {
        stop_managed(managed).await;
        return Err(format!(
            "llama-server 在健康检查通过后立即退出（{status}）；端口 {port} 可能已被其他服务占用"
        ));
    }
    Ok(managed)
}

/// 轮询 `/health` 直到 200 或 deadline。503 表示模型仍在加载，继续等。
pub(crate) async fn wait_until_healthy(
    child: &mut Child,
    port: u16,
    opts: HealthOptions,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .timeout(opts.request_timeout)
        // 本机回环地址绝不能被系统代理接管。
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("创建健康检查客户端失败: {e}"))?;
    let url = format!("http://127.0.0.1:{port}/health");
    let started = Instant::now();
    let mut last_status: Option<u16> = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Err(format!(
                    "llama-server 启动过程中退出（{status}）。请检查模型路径、显存/内存与端口 {port} 是否可用"
                ));
            }
            Ok(None) => {}
            Err(e) => return Err(format!("无法查询 llama-server 进程状态: {e}")),
        }
        if let Ok(resp) = client.get(&url).send().await {
            let code = resp.status().as_u16();
            if code == 200 {
                return Ok(());
            }
            last_status = Some(code);
        }
        if started.elapsed() >= opts.deadline {
            return Err(timeout_message(port, last_status, opts.deadline));
        }
        tokio::time::sleep(opts.interval).await;
    }
}

pub(crate) fn timeout_message(port: u16, last_status: Option<u16>, deadline: Duration) -> String {
    let secs = deadline.as_secs();
    last_status.map_or_else(
        || {
            format!(
                "启动 llama-server 超时（{secs} 秒内无法连接 127.0.0.1:{port}/health，进程可能未监听该端口）"
            )
        },
        |code| {
            format!(
                "启动 llama-server 超时（{secs} 秒内 /health 始终返回 HTTP {code}，模型可能仍在加载或参数有误）"
            )
        },
    )
}

/// 杀进程树并回收；超时兜底后由 `kill_on_drop` 再补一刀。
pub(crate) async fn stop_managed(managed: ManagedLlama) {
    kill_process_tree(managed.pid).await;
    let mut child = managed.child;
    let _ = child.start_kill();
    let _ = tokio::time::timeout(STOP_WAIT_TIMEOUT, child.wait()).await;
}
