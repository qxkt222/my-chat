//! my-chat 0.6.0 · Rust 壳（Tauri 2）。
//!
//! 结构（FREEZE §2.1 / §11）：
//! - [`paths`]：`v6\` 数据根与内核资源路径的唯一来源；
//! - [`gateway`]：DSH 内核 sidecar 监管 + 本地反代 + WS 透传（`kernel_info/kernel_restart/kernel_log_tail`）；
//! - [`host_rpc`]：sidecar ↔ Rust NDJSON 管道协议与路由骨架（处理器由 W4-A 接）；
//! - [`secrets`]：DPAPI 密文库类型与 `secrets_*` stub（W4-A 实现）；
//! - [`host`]：主机桥新命令（fs 扩展 / 次级窗口 / 通知 / 剪贴板 / SAPI TTS）；
//! - [`protocol`]：`mcmedia://` 与 `mcplugin://` 自定义协议；
//! - [`commands`]：保留的旧命令模块（40 条）+ `migrate`（W4-A stub，7 条 `v6_*`）。
//!
//! 命令注册表 = §8.1 保留 40 条 + §8.3 新增 26 条（表头写 27，表列 26 个冻结名；按列名登记，
//! 合计 66 条）。

#![cfg_attr(test, allow(dead_code))]
// W3-B：以下 pedantic 风格 lint 属噪音（与 Cargo.toml 既有 [lints.clippy] 过滤同口径）；
// 逻辑类 lint（correctness/suspicious）不在此列。
#![allow(
    clippy::doc_markdown,
    clippy::format_push_string,
    clippy::duration_suboptimal_units,
    clippy::large_stack_arrays,
    clippy::large_futures,
    clippy::too_many_arguments,
    clippy::missing_fields_in_debug,
    clippy::items_after_statements,
    clippy::doc_lazy_continuation,
    clippy::needless_continue,
    clippy::never_loop,
    clippy::needless_pass_by_ref_mut,
    clippy::single_match_else,
    clippy::manual_let_else,
    clippy::question_mark,
    clippy::match_same_arms,
    clippy::ignored_unit_patterns,
    clippy::let_unit_value
)]

mod commands;
mod compat_store;
mod gateway;
mod guard;
mod host;
mod host_rpc;
mod http;
mod legacy_migration;
mod logging;
mod paths;
mod platform;
mod protocol;
mod secrets;

#[cfg(windows)]
mod single_instance;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::Manager;

#[allow(unused_imports)] // 根模块内与测试经 `super::*` 使用
pub(crate) use guard::{
    app_data_dir, guard_path, guard_path_within, lexical_normalize, resolve_via_existing_ancestor,
    strip_verbatim, verify_write_inside_app_dir,
};

// ── 读令牌（RS-05，沿用 0.5.0）───────────────────────────────
//
// 读类命令不再接受任意路径：只认「应用数据目录内」或「用户刚在原生文件
// 对话框里选过、10 分钟内有效」的路径。令牌放在进程内，重启即失效。

/// 对话框选中后的可读窗口。
pub(crate) const READ_TOKEN_TTL: Duration = Duration::from_mins(10);
/// 单文件读取上限。
pub(crate) const MAX_READ_BYTES: u64 = 50 * 1024 * 1024;

static READ_TOKENS: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();

fn read_tokens() -> &'static Mutex<HashMap<PathBuf, Instant>> {
    READ_TOKENS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 令牌键：能 canonicalize 就用真实路径（同一文件的不同写法归一）。
fn token_key(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).map_or_else(|_| p.to_path_buf(), |c| strip_verbatim(&c))
}

/// 登记一个用户通过文件对话框选中的路径。
pub(crate) fn register_read_token(path: &Path) {
    let key = token_key(path);
    let mut map = read_tokens()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let now = Instant::now();
    map.retain(|_, at| now.saturating_duration_since(*at) < READ_TOKEN_TTL);
    map.insert(key, now);
}

fn read_token_valid_at(path: &Path, now: Instant) -> bool {
    let key = token_key(path);
    // ⚠️ 只读不清理：清理动作放进 `register_read_token`（并行单测互不踩）。
    let map = read_tokens()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    map.get(&key)
        .is_some_and(|at| now.saturating_duration_since(*at) < READ_TOKEN_TTL)
}

/// 读侧准入：应用数据目录内（旧根 + v6 都在其下），或持有未过期的对话框令牌。
pub(crate) fn resolve_readable_path(raw: &str) -> Result<PathBuf, String> {
    if guard_path_within(&app_data_dir(), raw).is_ok() {
        return Ok(lexical_normalize(Path::new(raw)));
    }
    let p = PathBuf::from(raw);
    if read_token_valid_at(&p, Instant::now()) {
        return Ok(p);
    }
    Err(format!(
        "拒绝读取未授权路径（需经文件对话框选择，或在应用数据目录内）: {}",
        p.display()
    ))
}

/// 读前体积检查（防止一次 IPC 读进超大文件把内存打满）。
pub(crate) fn check_read_size(path: &Path, limit: u64) -> Result<(), String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Read error: {e}"))?;
    if !meta.is_file() {
        return Err(format!("不是普通文件: {}", path.display()));
    }
    if meta.len() > limit {
        return Err(format!(
            "文件过大: {} 字节（上限 {} MB）",
            meta.len(),
            limit / (1024 * 1024)
        ));
    }
    Ok(())
}

// ── 根 fs/app 命令（保留 7 条，§8.1）────────────────────────

/// 旧数据根 `%APPDATA%\com.my-chat`（新前端只作展示；新写入一律在 `v6\` 下）。
#[tauri::command]
fn get_app_dir() -> String {
    app_data_dir().to_string_lossy().to_string()
}

/// 重启应用。
#[tauri::command]
fn restart_app(app: tauri::AppHandle) -> Result<(), String> {
    app.restart()
}

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    let p = resolve_readable_path(&path)?;
    check_read_size(&p, MAX_READ_BYTES)?;
    std::fs::read_to_string(&p).map_err(|e| format!("Read error: {e}"))
}

/// 受保护根：应用数据根、v6 根及其关键子目录不得经 `delete_item` 删除。
fn is_protected_root(p: &Path) -> bool {
    let paths = paths::default_paths();
    let protected = [
        paths.old_root.clone(),
        paths.v6_root.clone(),
        paths.dsh_home(),
        paths.files_root(),
        paths.secrets_dir(),
        paths.logs_dir(),
        paths.migration_dir(),
        paths.backups_dir(),
    ];
    protected.iter().any(|root| root == p)
}

#[tauri::command]
fn write_file(path: String, content: String) -> Result<(), String> {
    let p = guard_path(&path)?;
    if is_protected_root(&p) {
        return Err(format!("拒绝写入受保护根目录: {}", p.display()));
    }
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Create dir error: {e}"))?;
    }
    std::fs::write(&p, content).map_err(|e| format!("Write error: {e}"))?;
    verify_write_inside_app_dir(&p)
}

#[tauri::command]
fn delete_item(path: String) -> Result<(), String> {
    let p = guard_path(&path)?;
    if is_protected_root(&p) {
        let msg = format!("拒绝删除受保护根目录: {}", p.display());
        logging::log_error(&msg);
        return Err(msg);
    }
    if p.is_dir() {
        std::fs::remove_dir_all(&p).map_err(|e| format!("Delete dir error: {e}"))
    } else {
        std::fs::remove_file(&p).map_err(|e| format!("Delete file error: {e}"))
    }
}

#[tauri::command]
fn list_dir(path: String) -> Result<Vec<String>, String> {
    let p = guard_path(&path)?;
    let entries = std::fs::read_dir(&p).map_err(|e| format!("List dir error: {e}"))?;
    let mut result = Vec::new();
    for e in entries.flatten() {
        result.push(e.file_name().to_string_lossy().to_string());
    }
    Ok(result)
}

#[tauri::command]
fn create_dir(path: String) -> Result<(), String> {
    let p = guard_path(&path)?;
    std::fs::create_dir_all(&p).map_err(|e| format!("Create dir error: {e}"))
}

// ── 窗口尺寸自适应小屏（沿用 0.5.0）─────────────────────────

/// 期望窗口尺寸（与 `tauri.conf.json` 的 `width` / `height` 一致：1280×840）。
const DESIRED_WINDOW_WIDTH: f64 = 1280.0;
const DESIRED_WINDOW_HEIGHT: f64 = 840.0;
/// 屏幕放不下期望尺寸时，最多占用可用区域的这个比例。
const SCREEN_USE_RATIO: f64 = 0.9;

/// 期望尺寸不超过屏幕可用区域的 90%；屏幕足够大时原样返回。
#[must_use]
pub(crate) fn clamp_window_size(screen: (f64, f64), desired: (f64, f64)) -> (f64, f64) {
    let fits = desired.0 <= screen.0 && desired.1 <= screen.1;
    if fits {
        return desired;
    }
    let clamp_axis = |want: f64, available: f64| (available * SCREEN_USE_RATIO).min(want).max(1.0);
    (
        clamp_axis(desired.0, screen.0),
        clamp_axis(desired.1, screen.1),
    )
}

fn fit_window_to_monitor(app: &tauri::App) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(Some(monitor)) = window.current_monitor() else {
        return;
    };
    let scale = monitor.scale_factor();
    let work = monitor.work_area().size;
    let physical = if work.width > 0 && work.height > 0 {
        work
    } else {
        *monitor.size()
    };
    let logical = physical.to_logical::<f64>(scale);
    let (width, height) = clamp_window_size(
        (logical.width, logical.height),
        (DESIRED_WINDOW_WIDTH, DESIRED_WINDOW_HEIGHT),
    );
    let _ = window.set_size(tauri::LogicalSize::new(width, height));
    let _ = window.center();
}

// ── Single instance (T-061) ─────────────────────────────────
// 第二个实例只聚焦已有主窗口并退出，绝不再 spawn 一个内核（F14 / §4.6）。

#[cfg(windows)]
static SINGLE_INSTANCE_GUARD: OnceLock<single_instance::InstanceGuard> = OnceLock::new();

#[cfg(not(test))]
fn show_already_running_dialog() {
    let _ = rfd::MessageDialog::new()
        .set_title("my-chat 已在运行")
        .set_description("my-chat 已在运行，已为你切换到已打开的窗口。")
        .set_level(rfd::MessageLevel::Info)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

/// 启动失败的最终提示文案：原因 + 日志路径 + 可恢复说明。
fn startup_failure_text(detail: &str, log_path: &Path) -> String {
    format!(
        "my-chat 启动失败，应用无法进入主界面。\n\n{detail}\n\n详细信息已写入：\n{}\n\n本次启动未对数据做破坏性修改；修复问题后可重新启动。",
        log_path.display()
    )
}

/// 统一的启动失败出口：结构化日志 + 原生对话框。
#[cfg(not(test))]
fn report_startup_failure(detail: &str) {
    let log_path = paths::default_paths().app_log();
    logging::log_error(&format!("STARTUP: {detail}"));
    let _ = rfd::MessageDialog::new()
        .set_title("my-chat 启动失败")
        .set_description(startup_failure_text(detail, &log_path))
        .set_level(rfd::MessageLevel::Error)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

/// 启动预建 v6 数据目录（幂等；失败只记日志，不阻止启动）。
fn ensure_data_dirs(paths: &paths::Paths) -> Result<(), String> {
    paths
        .ensure_v6_dirs()
        .map_err(|e| format!("创建 v6 目录失败: {e}"))
}

// ── Entry point ──────────────────────────────────────────────

/// 构建并运行 Tauri 应用（`main.rs` 与移动端入口都调它）。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[cfg(not(test))]
pub fn run() {
    let t0 = Instant::now();
    #[cfg(windows)]
    let focus_event = match single_instance::acquire() {
        single_instance::Instance::Second => {
            single_instance::notify_existing();
            show_already_running_dialog();
            return;
        }
        single_instance::Instance::First(guard) => {
            let event = guard.event();
            let _ = SINGLE_INSTANCE_GUARD.set(guard);
            event
        }
    };

    let app = tauri::Builder::default()
        .manage(commands::llama::LlamaState::default())
        .manage(commands::sdcpp::SdState::default())
        .plugin(tauri_plugin_opener::init())
        // 自定义协议（FR-MEDIA-1 / F15）：mcmedia:// 与 mcplugin:// 均为只读、白名单前缀校验。
        .register_uri_scheme_protocol("mcmedia", |_ctx, req| {
            protocol::mcmedia_request(&paths::default_paths(), &req)
        })
        .register_uri_scheme_protocol("mcplugin", |_ctx, req| {
            protocol::mcplugin_request(&paths::default_paths(), &req)
        })
        .setup(move |app| {
            fit_window_to_monitor(app);
            #[cfg(windows)]
            single_instance::spawn_focus_listener(focus_event, app.handle().clone());
            let gw_paths = paths::default_paths();
            if let Err(e) = ensure_data_dirs(&gw_paths) {
                crate::logging::log_error(&format!("SETUP: {e}"));
            }
            // 网关 + 内核监管器（spawn sidecar / 反代 / WS / 健康 / 退避）。
            let _ = gateway::init(app.handle());
            crate::logging::log_error(&format!(
                "[perf] rust_setup_total_ms={}",
                t0.elapsed().as_millis()
            ));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // ── 根 fs/app（7）──
            get_app_dir,
            restart_app,
            read_file,
            write_file,
            delete_item,
            list_dir,
            create_dir,
            // ── card_io（2）──
            commands::card_io::read_file_bytes,
            commands::card_io::write_file_bytes,
            // ── docs（3）──
            commands::docs::pick_file,
            commands::docs::extract_document_text,
            commands::docs::ocr_image,
            // ── backup（7）──
            commands::backup::create_backup,
            commands::backup::list_backups,
            commands::backup::restore_backup,
            commands::backup::delete_backup,
            commands::backup::webdav_upload,
            commands::backup::webdav_list,
            commands::backup::webdav_download,
            // ── llama（3）──
            commands::llama::llama_start,
            commands::llama::llama_stop,
            commands::llama::llama_status,
            // ── sdcpp（3）──
            commands::sdcpp::sd_start,
            commands::sdcpp::sd_stop,
            commands::sdcpp::sd_status,
            // ── runtime（1）──
            commands::runtime::bundled_runtimes,
            // ── whisper（4）──
            commands::whisper::whisper_status,
            commands::whisper::whisper_download_model,
            commands::whisper::whisper_transcribe,
            commands::whisper::whisper_cancel,
            // ── ops（10）──
            commands::ops::get_app_version,
            commands::ops::check_update,
            commands::ops::download_update,
            commands::ops::launch_installer,
            commands::ops::apply_incremental_update,
            commands::ops::bundle_breakdown,
            commands::ops::read_log_tail,
            commands::ops::components_status,
            commands::ops::install_component,
            commands::ops::ensure_ocr_data,
            // ── 新增 · kernel（3）──
            gateway::kernel_info,
            gateway::kernel_restart,
            gateway::kernel_log_tail,
            // ── 新增 · secrets（4；W4-A stub）──
            secrets::secrets_set,
            secrets::secrets_unset,
            secrets::secrets_list_ids,
            secrets::secrets_describe,
            // ── 新增 · host fs 扩展（4）──
            host::fs::host_fs_stat,
            host::fs::host_fs_rename,
            host::fs::host_fs_read_bytes,
            host::fs::host_fs_write_bytes,
            // ── 新增 · host window（3）──
            host::window::host_window_open_secondary,
            host::window::host_window_set_always_on_top,
            host::window::host_window_set_mini_mode,
            // ── 新增 · notify（1）──
            host::system::host_notify_send,
            // ── 新增 · clipboard（3）──
            host::system::host_clipboard_read_text,
            host::system::host_clipboard_write_text,
            host::system::host_clipboard_read_image,
            // ── 新增 · voice（1）──
            host::system::host_tts_speak,
            // ── 新增 · migration（7；W4-A stub）──
            commands::migrate::v6_preflight,
            commands::migrate::v6_dump_sled,
            commands::migrate::v6_collect_files,
            commands::migrate::v6_register_ls,
            commands::migrate::v6_run,
            commands::migrate::v6_verify,
            commands::migrate::v6_rollback,
        ])
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(e) => {
            report_startup_failure(&format!("应用初始化失败: {e}"));
            return;
        }
    };

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            // 退出清理：内核 sidecar（Job Object + taskkill 兜底）→ llama → sdcpp。
            if let Some(gw) = gateway::global() {
                gw.shutdown_blocking();
            }
            let llama_state = app_handle.state::<commands::llama::LlamaState>();
            commands::llama::shutdown_blocking(&llama_state);
            let sd_state = app_handle.state::<commands::sdcpp::SdState>();
            commands::sdcpp::shutdown_blocking(&sd_state);
        }
    });
}

#[cfg(test)]
mod guard_tests;

/// 小屏窗口自适应：`clamp_window_size` 纯函数的分支覆盖。
#[cfg(test)]
mod window_tests;

/// 启动失败提示必须给出原因、日志路径与可重试说明。
#[cfg(test)]
mod startup_failure_tests;

/// 启动预建 v6 数据目录。
#[cfg(test)]
mod data_dirs_tests;

/// T-061：命名 mutex 判重。
#[cfg(all(test, windows))]
mod single_instance_tests;
