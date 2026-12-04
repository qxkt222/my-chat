// src/commands/llama.rs :: process (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use serde::{Deserialize, Serialize};
use std::net::TcpListener;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::process::{Child, Command};

/// `taskkill` 参数：`/T` 连子孙进程一起杀，`/F` 强制终止。
#[cfg(windows)]
pub(crate) fn taskkill_args(pid: u32) -> [String; 4] {
    [
        "/PID".to_string(),
        pid.to_string(),
        "/T".to_string(),
        "/F".to_string(),
    ]
}

/// Windows：`llama-server` 可能自己再拉起子进程，必须按进程树清理。
#[cfg(windows)]
pub(crate) async fn kill_process_tree(pid: u32) {
    let args = taskkill_args(pid);
    let _ = Command::new("taskkill")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;
}

#[cfg(not(windows))]
#[allow(clippy::unused_async)]
pub(crate) async fn kill_process_tree(_pid: u32) {
    // 非 Windows：直接子进程由 start_kill 结束。
}

/// 同步版进程树清理，供 `RunEvent::Exit` 使用。
#[cfg(windows)]
pub(crate) fn kill_process_tree_blocking(pid: u32) {
    let args = taskkill_args(pid);
    let _ = std::process::Command::new("taskkill")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(windows))]
pub(crate) fn kill_process_tree_blocking(_pid: u32) {
    // 非 Windows：直接子进程由 start_kill 结束。
}
