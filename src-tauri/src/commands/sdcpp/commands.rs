// src/commands/sdcpp/commands.rs — Tauri 命令入口
#![allow(unused_imports)]

use std::path::Path;
use tauri::{Manager, State};

use super::config::resolve_server_path;
use super::types::{SdConfig, SdState, SdStatus};
use crate::commands::runtime;

/// 解析内置 sd-server 路径（资源目录优先，开发目录回退）。
fn bundled_sd_server(app: &tauri::AppHandle) -> Option<String> {
    let resource_dir = app.path().resource_dir().unwrap_or_default();
    runtime::resolve_bundled(&resource_dir, Path::new(env!("CARGO_MANIFEST_DIR"))).sd_server
}

/// 启动（或重启）内置 sd.cpp 运行时。
///
/// # Errors
/// 配置不合法、找不到 sd-server、进程无法启动或 120 秒内未就绪时返回可读错误。
#[tauri::command]
pub async fn sd_start(
    app: tauri::AppHandle,
    cfg: SdConfig,
    state: State<'_, SdState>,
) -> Result<SdStatus, String> {
    let bundled = bundled_sd_server(&app);
    let server_path = resolve_server_path(cfg.server_path.as_deref(), bundled.as_deref())?;
    let cfg = SdConfig {
        server_path: Some(server_path),
        ..cfg
    };
    state.start(cfg).await
}

/// 停止内置 sd.cpp 运行时（幂等）。
///
/// # Errors
/// 当前实现不会失败；保留 `Result` 以匹配前端契约。
#[tauri::command]
pub async fn sd_stop(state: State<'_, SdState>) -> Result<(), String> {
    state.stop().await
}

/// 查询内置 sd.cpp 运行状态。
///
/// # Errors
/// 当前实现不会失败；保留 `Result` 以匹配前端契约。
#[tauri::command]
#[allow(clippy::unused_async)] // 契约要求 async 命令
pub async fn sd_status(state: State<'_, SdState>) -> Result<SdStatus, String> {
    Ok(state.status())
}
