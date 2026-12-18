// release 构建不带控制台窗口 —— 必须是 crate 级内部属性（带 !），且必须出现在
// 任何条目之前。原先写成挂在 fn main 上的外部属性，rustc 报 unused_attributes：
// 它作用于函数而非 crate，实际不生效。这条只在 release 构建时出现，
// clippy --all-targets（dev profile）看不到它 —— 所以只有真跑 release 才暴露。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adapters;
mod commands;
mod db;
mod guard;
mod net;
mod protection;
mod rag;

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

// ── 读令牌（RS-05）───────────────────────────────────────
//
// 读类命令不再接受任意路径：只认「应用数据目录内」或「用户刚在原生文件
// 对话框里选过、10 分钟内有效」的路径。令牌放在进程内，重启即失效。

/// 对话框选中后的可读窗口。
const READ_TOKEN_TTL: Duration = Duration::from_mins(10);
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
    // ⚠️ 只读不清理：清理动作放进 `register_read_token`。这里若按传入的
    //    `now` 做 retain，单测用「未来时刻」验证过期时会顺手删掉并发的有效令牌
    //    （实测过：并行跑测试时互相踩）。
    let map = read_tokens()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    map.get(&key)
        .is_some_and(|at| now.saturating_duration_since(*at) < READ_TOKEN_TTL)
}

/// 读侧准入：应用数据目录内，或持有未过期的对话框令牌。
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

// ── File system commands ──────────────────────────────────
#[tauri::command]
fn get_app_dir() -> String {
    app_data_dir().to_string_lossy().to_string()
}

/// 重启应用（插件热开启失败后由用户手动触发的「重启启用」）。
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

#[tauri::command]
fn write_file(path: String, content: String) -> Result<(), String> {
    // 写白名单：normal/plugin 双模式 + 只读保护态 + 受保护目录（契约 §2.2）。
    let p = protection::authorize_write(&path)?;
    // plugin 模式可写区直写前自动快照，供一键回滚（契约 §3.1）。
    protection::auto_snapshot_direct(&p)?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Create dir error: {e}"))?;
    }
    std::fs::write(&p, content).map_err(|e| format!("Write error: {e}"))?;
    protection::verify_write_after(&p)
}

#[tauri::command]
fn delete_item(path: String) -> Result<(), String> {
    let p = protection::authorize_write(&path)?;
    // 兜底（契约 §2.2 规则 0）：受保护根目录（app_data / plugins / app_root / src）
    // 不可删除；authorize_write 已拒，这里再确认一次防整树误删。
    if protection::is_protected_root(&p) {
        let msg = format!("保护程序：拒绝删除受保护根目录: {}", p.display());
        crate::commands::chat::log_chat_error(&msg);
        return Err(msg);
    }
    // 删除同样自动快照（含目录），回滚时按快照恢复；目标不存在时不写记录。
    protection::auto_snapshot_delete(&p)?;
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
    let p = protection::authorize_write(&path)?;
    std::fs::create_dir_all(&p).map_err(|e| format!("Create dir error: {e}"))
}

// ── 窗口尺寸自适应小屏 ──────────────────────────────────
//
// `tauri.conf.json` 写死 1200×800；在 1024×768 一类小屏上窗口会超出屏幕，
// 底部「删除」按钮与输入区被裁掉。启动时按主显示器可用区域收拢并居中。

/// 期望窗口尺寸（与 `tauri.conf.json` 的 `width` / `height` 保持一致）。
const DESIRED_WINDOW_WIDTH: f64 = 1200.0;
const DESIRED_WINDOW_HEIGHT: f64 = 800.0;

/// 屏幕放不下期望尺寸时，最多占用可用区域的这个比例。
const SCREEN_USE_RATIO: f64 = 0.9;

/// 期望尺寸不超过屏幕可用区域的 90%；屏幕足够大时原样返回。
///
/// 屏幕放不下期望尺寸时逐轴取 `min(desired, screen * 0.9)`：只收拢放不下
/// 的轴，不会把本来放得下的轴线反向放大。极小屏时 `minWidth/minHeight`
/// 让位于「放得下」，但仍保证返回值恒为正数（不会出现 0 或负数尺寸）。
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

/// 按主显示器可用区域自适应主窗口尺寸并居中（小屏下避免窗口超出屏幕）。
///
/// 取 `work_area()`（已扣除任务栏）而非整屏；个别后端拿不到工作区时退回
/// 整屏尺寸，避免把窗口缩成 1px。任何一步失败都保留配置里的默认窗口。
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

// ── Single instance (T-061) ─────────────────────────────
//
// 未注册单实例时，第二次启动会因 sled 独占锁失败 → `init_db` Err →
// setup Err → Tauri 内部 panic；release 带 `windows_subsystem = "windows"`，
// 用户只看到双击无反应。这里用命名 mutex 判重（不新增依赖），第二个实例
// 通过命名事件请第一个实例把主窗口前置，然后弹提示退出。
#[cfg(windows)]
mod single_instance;

#[cfg(windows)]
static SINGLE_INSTANCE_GUARD: OnceLock<single_instance::InstanceGuard> = OnceLock::new();

/// 第二个实例的提示框：说清楚「已在运行」以及窗口已被切到前台。
fn show_already_running_dialog() {
    let _ = rfd::MessageDialog::new()
        .set_title("my-chat 已在运行")
        .set_description("my-chat 已在运行，已为你切换到已打开的窗口。")
        .set_level(rfd::MessageLevel::Info)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

/// 启动失败的最终提示文案：原因 + 日志路径 + 可恢复说明（T-062）。
fn startup_failure_text(detail: &str, log_path: &Path) -> String {
    format!(
        "my-chat 启动失败，应用无法进入主界面。\n\n{detail}\n\n详细信息已写入：\n{}\n\n本次启动未对数据做破坏性修改；修复数据或升级程序后可重新启动。",
        log_path.display()
    )
}

/// 统一的启动失败出口（T-062）：结构化日志 + 失败 marker + 原生对话框。
///
/// release 构建没有控制台，`expect`/panic 只会让进程静默闪退；这里保证
/// 用户能看到可读原因与日志位置，排障也有文件可查。
fn report_startup_failure(detail: &str) {
    let dir = app_data_dir();
    let _ = std::fs::create_dir_all(&dir);
    let log_path = dir.join(db::STARTUP_ERROR_LOG);
    db::append_startup_error(&dir, detail);
    // 保留 marker：成功时是 `started=`，失败时是 `failed=`，一眼可辨。
    let one_line = detail.replace(['\r', '\n'], " ");
    let _ = std::fs::write(
        dir.join("startup.marker"),
        format!("failed={} error={one_line}\n", chrono_now_secs()),
    );
    let _ = rfd::MessageDialog::new()
        .set_title("my-chat 启动失败")
        .set_description(startup_failure_text(detail, &log_path))
        .set_level(rfd::MessageLevel::Error)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

/// 启动时预建应用数据目录（失败忽略：外部盘/权限问题不应阻止启动）。
///
/// `plugins` 必须在这里预建：保护程序规则 0 永远拒绝 IPC `create_dir` 创建
/// `<app_data>/plugins` 根，若旧数据目录（没有 `plugins\`）升级后由前端首次
/// `createDir` 兜底，会被保护程序拒绝，导致 user 插件扫描永远失败。
fn ensure_data_dirs(dir: &Path) {
    let _ = std::fs::create_dir_all(dir.join("conversations"));
    let _ = std::fs::create_dir_all(dir.join("skills"));
    let _ = std::fs::create_dir_all(dir.join("knowledge"));
    let _ = std::fs::create_dir_all(dir.join("adapters"));
    // Character cards (角色扮演): card JSON + avatar PNGs
    let _ = std::fs::create_dir_all(dir.join("characters"));
    let _ = std::fs::create_dir_all(dir.join("characters").join("avatars"));
    // Custom RP prompt presets
    let _ = std::fs::create_dir_all(dir.join("presets"));
    // Tavern (酒馆模式) RP conversations — completely separate from the
    // work-mode sled storage, so the two modes never mix.
    let _ = std::fs::create_dir_all(dir.join("tavern"));
    // Simulation (酒馆推演子模式) conversations — separate from tavern RP.
    let _ = std::fs::create_dir_all(dir.join("simulation"));
    // Games (小游戏): 内置游戏数据/自定义游戏目录 <app_data>/games/<id>/
    let _ = std::fs::create_dir_all(dir.join("games"));
    // User plugins (<app_data>/plugins/<id>/): 保护程序规则 0 拒绝 IPC 创建
    // plugins 根，必须由 setup 预建；否则旧数据目录升级后没有 plugins\，
    // user 插件扫描永远失败。
    let _ = std::fs::create_dir_all(dir.join("plugins"));
}

// ── Entry point ──────────────────────────────────────────
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 启动埋点（阶段 0）：t0 记在 run() 第一行，后面的 setup 各阶段与 build()
    // 返回都以它为基准。epoch_ms 只写进日志消息体，不改 `[unix秒]` 行前缀。
    let t0 = Instant::now();
    commands::chat::log_chat_error(&format!("[perf] t0 epoch_ms={}", unix_ms()));
    // T-061：第二次启动直接激活已有窗口并退出，避免 sled 独占锁失败
    // → setup Err → Tauri 内部 panic（release 下表现为双击无反应）。
    #[cfg(windows)]
    let focus_event = match single_instance::acquire() {
        single_instance::Instance::Second => {
            single_instance::notify_existing();
            show_already_running_dialog();
            return;
        }
        single_instance::Instance::First(guard) => {
            let event = guard.event();
            // 守卫必须活到进程结束，否则命名对象会随句柄关闭而销毁。
            let _ = SINGLE_INSTANCE_GUARD.set(guard);
            event
        }
    };

    let app = tauri::Builder::default()
        // 内置 llama.cpp 运行时：用户自备 llama-server.exe + GGUF，应用只管生命周期。
        .manage(commands::llama::LlamaState::default())
        // 内置 sd.cpp 运行时：应用自带 sd-server.exe，用户只需提供模型文件。
        .manage(commands::sdcpp::SdState::default())
        // opener：markdown 里的外链改由**系统浏览器**打开。
        // 此前注册的是 shell 插件——前端零引用、capabilities 也没授权，
        // 等于白背一个「能起子进程」的插件，已随本次一并移除。
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            // 启动埋点（阶段 0）：各阶段按相邻 mark 求差；fit_window + 聚焦监听器
            // 的耗时只体现在 setup_total_ms 与各段之和的差里。
            let setup_start = Instant::now();
            // 小屏自适应：窗口放不下时缩小到屏幕可用区域的 90% 并居中。
            fit_window_to_monitor(app);
            // T-061：第一个实例在后台等「聚焦」事件；第二个实例启动时会发。
            #[cfg(windows)]
            single_instance::spawn_focus_listener(focus_event, app.handle().clone());
            let mut mark = Instant::now();
            let dir = app_data_dir();
            ensure_data_dirs(&dir);
            let dirs_ms = elapsed_ms(mark);
            mark = Instant::now();
            // 保护程序启动哈希校验：建目录之后、run_pending_restore 之前，
            // 且必须早于 `db::init_db()`（不得触碰 sled / db::db()）。
            protection::startup_check();
            let protection_ms = elapsed_ms(mark);
            mark = Instant::now();
            // Pending backup restore: MUST run before sled is opened — copying
            // over an open sled (Windows file locks) would corrupt it. On
            // failure keep the marker so the next launch retries, and log why.
            if let Err(e) = commands::backup::run_pending_restore() {
                let _ = std::fs::write(dir.join("restore_error.log"), format!("{e}\n"));
            }
            let restore_ms = elapsed_ms(mark);
            mark = Instant::now();
            // Migration rollback: if a previous schema migration failed, restore
            // the pre-migration snapshot (also before sled is opened). Restore
            // runs first so an explicit user restore wins over migration rollback.
            if let Err(e) = db::migration::run_pending_migration_rollback() {
                let _ = std::fs::write(dir.join("migration_error.log"), format!("{e}\n"));
            }
            let rollback_ms = elapsed_ms(mark);
            mark = Instant::now();
            // Migration preflight: if the schema version is stale, snapshot the
            // sled_db BEFORE it is opened — once open, Windows locks the db files
            // and copying them fails with os error 33. Failure is non-fatal: the
            // migrations themselves are idempotent and can retry next launch.
            if let Err(e) = db::migration::preflight_snapshot() {
                let _ = std::fs::write(dir.join("migration_error.log"), format!("{e}\n"));
            }
            let preflight_ms = elapsed_ms(mark);
            mark = Instant::now();
            // Open the sled database (embedded KV store); runs schema migrations.
            //
            // release 构建带 `windows_subsystem = "windows"`，没有控制台。T-062：
            // setup 返回 Err 会被 Tauri 内部 `panic!("Failed to setup app")`，
            // 用户只看到静默闪退。因此这里**不返回 Err**：写结构化日志 + 失败
            // marker + 原生对话框，然后以非零码正常退出（数据不会被改动）。
            // 覆盖「库版本高于程序」等迁移拒绝场景。
            if let Err(e) = db::init_db() {
                report_startup_failure(&format!("数据库初始化失败: {e}"));
                std::process::exit(1);
            }
            let init_db_ms = elapsed_ms(mark);
            mark = Instant::now();
            // Startup self-heal: repair/keep model records (never silently delete
            // them), remap active_model. Failures must leave a readable trace.
            if let Err(e) = db::settings::sanitize_models() {
                db::append_startup_error(&dir, &format!("模型配置自愈失败（记录未改动）: {e}"));
            }
            let sanitize_ms = elapsed_ms(mark);
            mark = Instant::now();
            // Startup marker: proves this build actually launched (diagnostics)
            let _ = std::fs::write(
                dir.join("startup.marker"),
                format!("started={}\n", chrono_now_secs()),
            );
            let marker_ms = elapsed_ms(mark);
            let setup_total_ms = elapsed_ms(setup_start);
            commands::chat::log_chat_error(&format!(
                "[perf] rust_setup dirs_ms={dirs_ms} protection_ms={protection_ms} restore_ms={restore_ms} rollback_ms={rollback_ms} preflight_ms={preflight_ms} init_db_ms={init_db_ms} sanitize_ms={sanitize_ms} marker_ms={marker_ms} setup_total_ms={setup_total_ms}"
            ));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_dir,
            restart_app,
            read_file,
            write_file,
            delete_item,
            list_dir,
            create_dir,
            protection::get_app_mode,
            protection::set_app_mode,
            protection::protection_status,
            protection::plugin_stage_write,
            protection::plugin_accept_change,
            protection::plugin_reject_change,
            protection::plugin_list_changes,
            protection::plugin_rollback_change,
            commands::chat::stream_chat,
            commands::chat::cancel_chat,
            commands::chat::log_diag,
            commands::db::create_conv,
            commands::db::list_convs,
            commands::db::delete_conv,
            commands::db::load_all,
            commands::db::rename_conv,
            commands::db::update_conv_summary,
            commands::db::batch_delete_convs,
            commands::db::set_msg_bookmark,
            commands::db::add_msg,
            commands::db::batch_add_messages,
            commands::db::list_msgs,
            commands::db::update_msg_content,
            commands::db::update_msg_reasoning,
            commands::db::update_msg_error,
            commands::db::delete_last_asm_msg,
            commands::db::clear_messages,
            commands::db::save_model,
            commands::db::list_models,
            commands::db::list_models_decrypted,
            commands::db::delete_model,
            commands::db::delete_all_models,
            commands::db::get_setting,
            commands::db::get_settings_batch,
            commands::db::save_setting,
            commands::db::create_skill,
            commands::db::list_skills,
            commands::db::update_skill,
            commands::db::delete_skill_cmd,
            commands::rag::rag_search,
            commands::rag::rag_rerank,
            commands::rag::rag_index_document,
            commands::rag::rag_index_with_openai,
            commands::rag::rag_delete_document,
            commands::rag::delete_kb,
            get_db_status,
            commands::backup::create_backup,
            commands::backup::list_backups,
            commands::backup::restore_backup,
            commands::backup::delete_backup,
            commands::backup::webdav_upload,
            commands::backup::webdav_list,
            commands::backup::webdav_download,
            commands::mcp::mcp_list_servers,
            commands::mcp::mcp_save_server,
            commands::mcp::mcp_delete_server,
            commands::mcp::mcp_list_tools,
            commands::mcp::mcp_call_tool,
            commands::mcp::mcp_set_permission,
            commands::mcp::mcp_list_permissions,
            commands::mcp::mcp_grant_tool,
            commands::mcp::mcp_revoke_tool,
            commands::mcp::mcp_list_grants,
            commands::mcp::mcp_audit,
            commands::mcp::mcp_resolve_permission,
            commands::mcp::mcp_set_lite_tool,
            commands::mcp::mcp_list_lite_tools,
            commands::docs::pick_file,
            commands::docs::extract_document_text,
            commands::docs::ocr_image,
            commands::memory::mem_list,
            commands::memory::mem_save,
            commands::memory::mem_delete,
            commands::memory::mem_search,
            commands::draw::generate_image,
            commands::draw::probe_draw_service,
            commands::draw::draw_history_list,
            commands::draw::draw_history_save,
            commands::draw::draw_history_delete,
            commands::card_io::read_file_bytes,
            commands::card_io::write_file_bytes,
            commands::translate::translate_text,
            commands::translate::probe_local_llm,
            commands::llama::llama_start,
            commands::llama::llama_stop,
            commands::llama::llama_status,
            commands::runtime::bundled_runtimes,
            commands::sdcpp::sd_start,
            commands::sdcpp::sd_stop,
            commands::sdcpp::sd_status,
            commands::team::team_list,
            commands::team::team_save,
            commands::team::team_get,
            commands::team::team_delete,
            commands::team::team_save_message,
            commands::team::team_list_messages,
            commands::team::team_run,
            commands::team::team_promote,
            commands::team::team_dismiss_persist,
            commands::plugin::plugin_list,
            commands::plugin::plugin_save,
            commands::plugin::plugin_delete,
            commands::search::web_search,
            commands::whisper::whisper_status,
            commands::whisper::whisper_download_model,
            commands::whisper::whisper_transcribe,
            commands::whisper::whisper_cancel,
            commands::ops::get_app_version,
            commands::ops::read_log_tail,
            commands::ops::bundle_breakdown,
            commands::ops::check_update,
            commands::ops::download_update,
            commands::ops::launch_installer,
            commands::ops::apply_incremental_update,
            commands::ops::components_status,
            commands::ops::install_component,
            commands::ops::ensure_ocr_data,
        ])
        .build(tauri::generate_context!());
    commands::chat::log_chat_error(&format!(
        "[perf] rust_post_build ms={}",
        t0.elapsed().as_millis()
    ));
    // T-062：去掉 `expect` —— 构建/插件初始化失败同样要留下可读现场，
    // 而不是 panic 出一条 release 下看不见的 stderr。
    let app = match app {
        Ok(app) => app,
        Err(e) => {
            report_startup_failure(&format!("应用初始化失败: {e}"));
            return;
        }
    };

    // RS-19: 退出时显式把 sled 内存表刷到磁盘。失败只记日志、不 panic ——
    // 退出路径上的 panic 会给用户弹崩溃窗,而这里最坏只是丢掉最后几秒写入。
    // setup 里 `db::init_db()?` 成功才会走到 `run()`,因此 DB 必已初始化;
    // `db::db()` 不会在这里触发一次新的打开。
    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            // 内置 llama.cpp：退出时确保用户自备的 llama-server 进程树不残留。
            // 退出回调是同步的，这里走同步 taskkill + 轮询回收。
            let llama_state = app_handle.state::<commands::llama::LlamaState>();
            commands::llama::shutdown_blocking(&llama_state);
            // 内置 sd.cpp：同理，退出时确保 sd-server 进程树不残留。
            let sd_state = app_handle.state::<commands::sdcpp::SdState>();
            commands::sdcpp::shutdown_blocking(&sd_state);
            match db::db() {
                Ok(db) => {
                    if let Err(e) = db.flush() {
                        crate::commands::chat::log_chat_error(&format!("EXIT_FLUSH: {e}"));
                    }
                }
                Err(e) => {
                    crate::commands::chat::log_chat_error(&format!(
                        "EXIT_FLUSH: 数据库不可用: {e}"
                    ));
                }
            }
        }
    });
}

// ── Database commands ────────────────────────────────────

#[tauri::command]
#[allow(clippy::unnecessary_wraps)] // Tauri 命令签名强制 Result
fn get_db_status() -> Result<String, String> {
    let path = db::app_db_path();
    let exists = path.exists();
    let file_count = if exists {
        std::fs::read_dir(&path).map_or(0, std::iter::Iterator::count)
    } else {
        0
    };
    Ok(serde_json::json!({
        "path": path.to_string_lossy(),
        "exists": exists,
        "files": file_count,
        "engine": "sled",
        "initialized": true
    })
    .to_string())
}

fn main() {
    run();
}

fn chrono_now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// 毫秒级 Unix epoch：只用于 `[perf]` 埋点，与前端 `at_ms` 对齐。
fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// 启动埋点的分段耗时（毫秒）。
fn elapsed_ms(since: Instant) -> u128 {
    since.elapsed().as_millis()
}

#[cfg(test)]
mod guard_tests;

#[cfg(test)]
mod protection_tests;

/// T-062：启动失败提示必须给出原因、日志路径与可重试说明。
#[cfg(test)]
mod startup_failure_tests;

/// 小屏窗口自适应：`clamp_window_size` 纯函数的分支覆盖。
#[cfg(test)]
mod window_tests;

/// 启动预建数据目录（`ensure_data_dirs`，含 `plugins`）。
#[cfg(test)]
mod data_dirs_tests;

/// T-061：命名 mutex 判重（同一进程内第二次获取即视为第二实例）。
#[cfg(all(test, windows))]
mod single_instance_tests;
