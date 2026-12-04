// src/commands/llama.rs :: types (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use serde::{Deserialize, Serialize};
use std::net::TcpListener;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::process::{Child, Command};

/// `ctx_size` 缺省值。
pub const DEFAULT_CTX_SIZE: u32 = 4096;

/// `n_gpu_layers` 缺省值：0 = 纯 CPU。
pub const DEFAULT_N_GPU_LAYERS: i32 = 0;

/// 端口分配失败时的重试次数（总共尝试次数）。
pub(crate) const PORT_ALLOC_ATTEMPTS: usize = 3;

/// 启动等待 `/health` 的总 deadline。
pub(crate) const HEALTH_DEADLINE: Duration = Duration::from_mins(2);

/// 健康检查轮询间隔。
pub(crate) const HEALTH_INTERVAL: Duration = Duration::from_millis(500);

/// 单次健康检查请求上限：本地请求正常毫秒级，慢请求不能吃掉整个 deadline。
pub(crate) const HEALTH_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// `stop` 等待子进程回收的上限，防止 taskkill 异常时卡死调用方。
pub(crate) const STOP_WAIT_TIMEOUT: Duration = Duration::from_secs(10);

/// `CREATE_NO_WINDOW`：避免 Windows 上弹出控制台窗口。
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 前端传入的启动配置。字段名按 camelCase 与前端对齐。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlamaConfig {
    /// `llama-server.exe` 绝对路径。
    pub server_path: String,
    /// `.gguf` 模型绝对路径。
    pub model_path: String,
    /// 上下文长度，缺省 4096。
    #[serde(default)]
    pub ctx_size: Option<u32>,
    /// 卸载到 GPU 的层数，缺省 0（CPU）。
    #[serde(default)]
    pub n_gpu_layers: Option<i32>,
    /// 端口，缺省自动分配。
    #[serde(default)]
    pub port: Option<u16>,
    /// 追加到命令行的额外参数。
    #[serde(default)]
    pub extra_args: Option<Vec<String>>,
}

/// 返回给前端的运行状态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlamaStatus {
    pub running: bool,
    pub port: Option<u16>,
    pub pid: Option<u32>,
    pub error: Option<String>,
}

/// 已托管的子进程。`child` 一定带着 `kill_on_drop(true)` 创建。
pub(crate) struct ManagedLlama {
    pub(crate) child: Child,
    pub(crate) pid: u32,
    pub(crate) port: u16,
}

impl ManagedLlama {
    pub(crate) fn status(&self) -> LlamaStatus {
        LlamaStatus {
            running: true,
            port: Some(self.port),
            pid: Some(self.pid),
            error: None,
        }
    }
}

/// 健康检查参数。抽成结构体是为了单测能注入短 deadline / 短间隔。
#[derive(Debug, Clone, Copy)]
pub(crate) struct HealthOptions {
    pub(crate) deadline: Duration,
    pub(crate) interval: Duration,
    pub(crate) request_timeout: Duration,
}

impl HealthOptions {
    pub(crate) const DEFAULT: Self = Self {
        deadline: HEALTH_DEADLINE,
        interval: HEALTH_INTERVAL,
        request_timeout: HEALTH_REQUEST_TIMEOUT,
    };
}

/// 托管状态：`process` 存当前子进程，`last_error` 存最近一次启动失败/异常退出原因。
///
/// `op` 串行化 start/stop：两个并发 start 不会各自生成一个进程后互相覆盖。
pub struct LlamaState {
    pub(crate) process: Mutex<Option<ManagedLlama>>,
    pub(crate) last_error: Mutex<Option<String>>,
    pub(crate) op: tokio::sync::Mutex<()>,
}

impl Default for LlamaState {
    fn default() -> Self {
        Self {
            process: Mutex::new(None),
            last_error: Mutex::new(None),
            op: tokio::sync::Mutex::new(()),
        }
    }
}
