// commands/llama.rs — 内置 llama.cpp 运行时（用户自备 llama-server.exe + GGUF）
//
// 设计约束（冻结契约见 TRANS-DRAW-RECON.md 第 4 节）：
//  - 应用**不下载**任何二进制或模型，只负责启动/停止/健康检查/退出清理；
//  - 端口未指定时用 `TcpListener::bind("127.0.0.1:0")` 取空闲端口，失败重试 3 次；
//  - 子进程用 `kill_on_drop(true)` 兜底，显式停止走 `taskkill /T /F` 清整棵进程树；
//  - 健康检查轮询 `GET /health`：200=就绪、503=加载中，deadline 120s、间隔 500ms；
//  - 重复 `llama_start`：先停掉旧进程再启动新进程（新配置先做纯校验，校验失败不动旧进程）。

#![allow(unused_imports)]

use serde::{Deserialize, Serialize};
use std::net::TcpListener;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::process::{Child, Command};

mod commands;
mod config;
mod lifecycle;
mod process;
mod state;
#[cfg(test)]
mod tests;
mod types;

pub use commands::{
    __cmd__llama_start, __cmd__llama_status, __cmd__llama_stop, __tauri_command_name_llama_start,
    __tauri_command_name_llama_status, __tauri_command_name_llama_stop, llama_start, llama_status,
    llama_stop,
};
pub(crate) use config::{allocate_port, validate_config, validate_file};
pub(crate) use lifecycle::{start_managed, stop_managed, timeout_message, wait_until_healthy};
pub(crate) use process::{kill_process_tree, kill_process_tree_blocking, taskkill_args};
pub(crate) use state::lock;
pub use state::shutdown_blocking;
pub(crate) use types::{
    HealthOptions, ManagedLlama, CREATE_NO_WINDOW, HEALTH_DEADLINE, HEALTH_INTERVAL,
    HEALTH_REQUEST_TIMEOUT, PORT_ALLOC_ATTEMPTS, STOP_WAIT_TIMEOUT,
};
pub use types::{LlamaConfig, LlamaState, LlamaStatus, DEFAULT_CTX_SIZE, DEFAULT_N_GPU_LAYERS};
