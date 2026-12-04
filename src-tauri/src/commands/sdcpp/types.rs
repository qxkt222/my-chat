// src/commands/sdcpp/types.rs — sd.cpp 运行时的配置与状态类型
#![allow(unused_imports)]

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::Duration;
use tokio::process::Child;

// 健康检查/停止等待的时间参数与 llama 完全一致：直接复用，避免两套阈值漂移。
#[cfg(windows)]
pub(crate) use crate::commands::llama::CREATE_NO_WINDOW;
pub(crate) use crate::commands::llama::{
    HEALTH_DEADLINE, HEALTH_INTERVAL, HEALTH_REQUEST_TIMEOUT, STOP_WAIT_TIMEOUT,
};

/// 前端传入的启动配置。字段名按 camelCase 与前端对齐。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SdConfig {
    /// `.safetensors` / `.ckpt` / `.gguf` 模型绝对路径（必需）。
    pub model_path: String,
    /// `sd-server.exe` 绝对路径；缺省时由命令层解析内置运行时。
    #[serde(default)]
    pub server_path: Option<String>,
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
pub struct SdStatus {
    pub running: bool,
    pub port: Option<u16>,
    pub pid: Option<u32>,
    pub error: Option<String>,
}

/// 已托管的子进程。`child` 一定带着 `kill_on_drop(true)` 创建。
pub(crate) struct ManagedSd {
    pub(crate) child: Child,
    pub(crate) pid: u32,
    pub(crate) port: u16,
}

impl ManagedSd {
    pub(crate) fn status(&self) -> SdStatus {
        SdStatus {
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

/// 托管状态：`process` 存当前子进程，`last_error` 存最近一次失败原因。
///
/// `op` 串行化 start/stop：两个并发 start 不会各自生成进程后互相覆盖。
#[derive(Default)]
pub struct SdState {
    pub(crate) process: Mutex<Option<ManagedSd>>,
    pub(crate) last_error: Mutex<Option<String>>,
    pub(crate) op: tokio::sync::Mutex<()>,
}
