// src/commands/sdcpp/lifecycle.rs — spawn、健康检查与停止
#![allow(unused_imports)]

use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::process::{Child, Command};

#[cfg(windows)]
use super::types::CREATE_NO_WINDOW;
use super::types::{HealthOptions, ManagedSd, SdConfig, STOP_WAIT_TIMEOUT};

// 端口分配与进程树清理复用 llama 的实现。
use crate::commands::llama::{allocate_port, kill_process_tree};

/// spawn + 等待就绪；失败路径统一杀进程树并回收。
pub(crate) async fn start_managed(
    cfg: &SdConfig,
    health: HealthOptions,
) -> Result<ManagedSd, String> {
    let server_path = cfg
        .server_path
        .as_deref()
        .ok_or_else(|| "sd-server 路径未解析（内部错误）".to_string())?;
    let port = cfg.port.map_or_else(allocate_port, Ok)?;

    let mut cmd = Command::new(server_path);
    cmd.arg("-m")
        .arg(&cfg.model_path)
        .arg("--listen-ip")
        .arg("127.0.0.1")
        .arg("--listen-port")
        .arg(port.to_string());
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
        .map_err(|e| format!("启动 sd-server 失败（{server_path}）: {e}"))?;
    let pid = child
        .id()
        .ok_or_else(|| "无法获取 sd-server 的进程 PID".to_string())?;
    let mut managed = ManagedSd { child, pid, port };
    if let Err(e) = wait_until_healthy(&mut managed.child, port, health).await {
        stop_managed(managed).await;
        return Err(e);
    }
    // 指定端口上可能已有别的服务应答：再确认一次自己的进程还活着。
    if let Ok(Some(status)) = managed.child.try_wait() {
        stop_managed(managed).await;
        return Err(format!(
            "sd-server 在健康检查通过后立即退出（{status}）；端口 {port} 可能已被其他服务占用"
        ));
    }
    Ok(managed)
}

/// 轮询 `/sdapi/v1/options` 直到 200 或 deadline。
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
    let url = format!("http://127.0.0.1:{port}/sdapi/v1/options");
    let started = Instant::now();
    let mut last_status: Option<u16> = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Err(format!(
                    "sd-server 启动过程中退出（{status}）。请检查模型路径、显存/内存与端口 {port} 是否可用"
                ));
            }
            Ok(None) => {}
            Err(e) => return Err(format!("无法查询 sd-server 进程状态: {e}")),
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
                "启动 sd-server 超时（{secs} 秒内无法连接 127.0.0.1:{port}/sdapi/v1/options，进程可能未监听该端口）"
            )
        },
        |code| {
            format!(
                "启动 sd-server 超时（{secs} 秒内 /sdapi/v1/options 始终返回 HTTP {code}，模型可能仍在加载或参数有误）"
            )
        },
    )
}

/// 杀进程树并回收；超时兜底后由 `kill_on_drop` 再补一刀。
pub(crate) async fn stop_managed(managed: ManagedSd) {
    kill_process_tree(managed.pid).await;
    let mut child = managed.child;
    let _ = child.start_kill();
    let _ = tokio::time::timeout(STOP_WAIT_TIMEOUT, child.wait()).await;
}
