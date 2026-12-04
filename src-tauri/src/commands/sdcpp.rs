// commands/sdcpp.rs — 内置 sd.cpp 运行时（应用自带 sd-server.exe）
//
// 出图仍走上层已有的 `sdwebui` 协议（`POST /sdapi/v1/txt2img`）：
// 内置 sd-server 兼容该 API，所以这里只负责「起/停/查/退出清理」。
//
// 与 llama 模块的分工：
//  - 端口分配、进程树清理、互斥锁工具**直接复用** `commands::llama`；
//  - 健康检查因端点（`/sdapi/v1/options`）与错误文案不同，单独实现，
//    避免为了复用去改动已稳定的 llama 代码。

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
    __cmd__sd_start, __cmd__sd_status, __cmd__sd_stop, __tauri_command_name_sd_start,
    __tauri_command_name_sd_status, __tauri_command_name_sd_stop, sd_start, sd_status, sd_stop,
};
pub(crate) use config::{resolve_server_path, validate_config, validate_model_file};
pub(crate) use lifecycle::{start_managed, stop_managed, timeout_message, wait_until_healthy};
#[cfg(windows)]
pub(crate) use process::taskkill_args;
pub(crate) use state::lock;
pub use state::shutdown_blocking;
pub(crate) use types::{
    HealthOptions, ManagedSd, CREATE_NO_WINDOW, HEALTH_DEADLINE, HEALTH_INTERVAL,
    HEALTH_REQUEST_TIMEOUT, STOP_WAIT_TIMEOUT,
};
pub use types::{SdConfig, SdState, SdStatus};
