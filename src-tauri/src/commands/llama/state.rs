// src/commands/llama.rs :: state (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use serde::{Deserialize, Serialize};
use std::net::TcpListener;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::process::{Child, Command};

use super::config::validate_config;

use super::lifecycle::{start_managed, stop_managed};

use super::process::kill_process_tree_blocking;

use super::types::{HealthOptions, LlamaConfig, LlamaState, LlamaStatus, STOP_WAIT_TIMEOUT};

/// 锁中毒时取回内部值：状态本身没有不变量会被 panic 破坏，继续用比 panic 好。
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl LlamaState {
    /// 启动 `llama-server` 并等待 `/health` 就绪。已有进程会先被停掉。
    ///
    /// # Errors
    /// 路径校验、spawn、健康检查超时/提前退出都会返回可读错误。
    pub async fn start(&self, cfg: LlamaConfig) -> Result<LlamaStatus, String> {
        self.start_with_health(cfg, HealthOptions::DEFAULT).await
    }

    pub(crate) async fn start_with_health(
        &self,
        cfg: LlamaConfig,
        health: HealthOptions,
    ) -> Result<LlamaStatus, String> {
        // 先校验新配置：配置本身不合法时不碰正在运行的旧进程。
        validate_config(&cfg)?;
        let _serial = self.op.lock().await;
        // 重复 start 的语义：先停旧的，再启动新的。
        // 注意：必须先把 Option 取出来再 await —— 让 std MutexGuard 活到 await
        // 之后会让整个 future 变成 !Send，Tauri 命令直接编译失败。
        let old = lock(&self.process).take();
        if let Some(old) = old {
            stop_managed(old).await;
        }
        match start_managed(&cfg, health).await {
            Ok(managed) => {
                let status = managed.status();
                *lock(&self.last_error) = None;
                *lock(&self.process) = Some(managed);
                Ok(status)
            }
            Err(e) => {
                *lock(&self.last_error) = Some(e.clone());
                Err(e)
            }
        }
    }

    /// 停止当前进程（幂等：没有进程时返回 Ok）。
    ///
    /// # Errors
    /// 当前实现不会失败；保留 `Result` 以匹配 Tauri 命令契约。
    #[allow(clippy::unnecessary_wraps)] // Tauri 命令签名强制 Result
    pub async fn stop(&self) -> Result<(), String> {
        let _serial = self.op.lock().await;
        let managed = lock(&self.process).take();
        if let Some(managed) = managed {
            stop_managed(managed).await;
        }
        *lock(&self.last_error) = None;
        Ok(())
    }

    /// 查询运行状态；进程已退出时返回 running=false 并把退出原因放进 error。
    #[must_use]
    pub fn status(&self) -> LlamaStatus {
        let exited = {
            let mut guard = lock(&self.process);
            match guard.as_mut() {
                None => None,
                Some(managed) => match managed.child.try_wait() {
                    Ok(None) => return managed.status(),
                    Ok(Some(status)) => Some(format!("llama-server 已退出（{status}）")),
                    Err(e) => Some(format!("无法查询 llama-server 进程状态: {e}")),
                },
            }
        };
        if let Some(err) = exited {
            let _ = lock(&self.process).take();
            *lock(&self.last_error) = Some(err);
        }
        LlamaStatus {
            running: false,
            port: None,
            pid: None,
            error: lock(&self.last_error).clone(),
        }
    }
}

/// 退出清理（同步）：`RunEvent::Exit` 回调不能 await，这里用同步 taskkill + 轮询回收。
pub fn shutdown_blocking(state: &LlamaState) {
    let Some(managed) = lock(&state.process).take() else {
        return;
    };
    kill_process_tree_blocking(managed.pid);
    let mut child = managed.child;
    let _ = child.start_kill();
    let deadline = Instant::now() + STOP_WAIT_TIMEOUT;
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(_)) | Err(_) => return,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}
