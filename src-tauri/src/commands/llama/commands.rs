// src/commands/llama.rs :: commands (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use serde::{Deserialize, Serialize};
use std::net::TcpListener;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::process::{Child, Command};

use super::types::{LlamaConfig, LlamaState, LlamaStatus};

/// 启动（或重启）内置 llama.cpp 运行时。
///
/// # Errors
/// 配置不合法、进程无法启动或 120 秒内未就绪时返回可读错误。
#[tauri::command]
pub async fn llama_start(
    state: State<'_, LlamaState>,
    cfg: LlamaConfig,
) -> Result<LlamaStatus, String> {
    state.start(cfg).await
}

/// 停止内置 llama.cpp 运行时（幂等）。
///
/// # Errors
/// 当前实现不会失败；保留 `Result` 以匹配前端契约。
#[tauri::command]
pub async fn llama_stop(state: State<'_, LlamaState>) -> Result<(), String> {
    state.stop().await
}

/// 查询内置 llama.cpp 运行状态。
///
/// # Errors
/// 当前实现不会失败；保留 `Result` 以匹配前端契约。
#[tauri::command]
#[allow(clippy::unused_async)] // 契约要求 async 命令
pub async fn llama_status(state: State<'_, LlamaState>) -> Result<LlamaStatus, String> {
    Ok(state.status())
}
