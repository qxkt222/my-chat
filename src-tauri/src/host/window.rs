//! host::window — 次级窗口 / 置顶 / 画中画迷你模式（FREEZE §8.3「window」3 条）。
//!
//! - `host_window_open_secondary({label, hash, width?, height?, title?})`：打开（或聚焦）
//!   一个次级窗口。label 必须带 `secondary-`、`game-`（旧独立游戏窗）或 `pip-`（画中画）
//!   前缀 —— 与 `capabilities/default.json` 的 windows 列表一致；hash 形如
//!   `#/games?play=snake&standalone=1`（FC-13 深链）。
//! - `host_window_set_always_on_top({label, alwaysOnTop})`
//! - `host_window_set_mini_mode({label, enabled})`：开启 = 置顶 + 缩到 420×236 并记住
//!   原尺寸；关闭 = 取消置顶 + 恢复原尺寸。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, LogicalSize, Manager};

/// 允许的窗口 label 前缀（必须与 capabilities/default.json 的 `windows` 对齐）。
pub const ALLOWED_WINDOW_PREFIXES: [&str; 3] = ["secondary-", "game-", "pip-"];
/// 次级窗口默认尺寸。
pub const DEFAULT_SECONDARY_WIDTH: f64 = 960.0;
pub const DEFAULT_SECONDARY_HEIGHT: f64 = 720.0;
/// 次级窗口尺寸上下限。
pub const MIN_SECONDARY_WIDTH: f64 = 320.0;
pub const MIN_SECONDARY_HEIGHT: f64 = 240.0;
pub const MAX_SECONDARY_SIDE: f64 = 4096.0;
/// 画中画迷你尺寸。
pub const MINI_WIDTH: f64 = 420.0;
pub const MINI_HEIGHT: f64 = 236.0;

/// 迷你模式前的窗口逻辑尺寸（按 label 记住）。
static MINI_PREV_SIZE: OnceLock<Mutex<HashMap<String, (f64, f64)>>> = OnceLock::new();

fn prev_sizes() -> &'static Mutex<HashMap<String, (f64, f64)>> {
    MINI_PREV_SIZE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 校验窗口 label：前缀属于允许列表，其余字符限 `[A-Za-z0-9_-]`，总长 ≤ 64。
pub fn validate_window_label(label: &str) -> Result<(), String> {
    if label.is_empty() || label.len() > 64 {
        return Err("窗口 label 长度非法（1..=64）".to_string());
    }
    let Some(prefix) = ALLOWED_WINDOW_PREFIXES
        .iter()
        .find(|p| label.starts_with(**p))
    else {
        return Err(format!(
            "窗口 label 必须以 {} 之一开头（收到 {label}）",
            ALLOWED_WINDOW_PREFIXES.join(" / ")
        ));
    };
    if label.len() == prefix.len() {
        return Err("窗口 label 在前缀之后还需要唯一名".to_string());
    }
    if !label
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("窗口 label 只允许字母、数字、- 与 _".to_string());
    }
    Ok(())
}

/// 校验深链 hash：可为空、或 `#…` / `?…`；不得含空白/控制字符/引号；≤ 2048 字符。
pub fn validate_hash(hash: &str) -> Result<(), String> {
    if hash.len() > 2048 {
        return Err("hash 过长（≤2048）".to_string());
    }
    if hash.is_empty() {
        return Ok(());
    }
    if !hash.starts_with('#') && !hash.starts_with('?') {
        return Err("hash 必须以 # 或 ? 开头（或为空）".to_string());
    }
    if hash
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || c == '"' || c == '\'' || c == '\\')
    {
        return Err("hash 含非法字符".to_string());
    }
    Ok(())
}

/// 次级窗口加载的 App 路径：`index.html` 或 `index.html#/…`（Tauri `WebviewUrl::App` 相对 base join）。
#[must_use]
pub fn secondary_app_path(hash: &str) -> String {
    if hash.is_empty() {
        "index.html".to_string()
    } else {
        format!("index.html{hash}")
    }
}

/// 次级窗口尺寸：未传用默认值，越界夹到 [MIN, MAX]。
#[must_use]
pub fn secondary_size(width: Option<f64>, height: Option<f64>) -> (f64, f64) {
    let w = width
        .unwrap_or(DEFAULT_SECONDARY_WIDTH)
        .clamp(MIN_SECONDARY_WIDTH, MAX_SECONDARY_SIDE);
    let h = height
        .unwrap_or(DEFAULT_SECONDARY_HEIGHT)
        .clamp(MIN_SECONDARY_HEIGHT, MAX_SECONDARY_SIDE);
    (w, h)
}

/// 打开（或聚焦）次级窗口。
///
/// 必须是 async 命令：Windows 上在同步命令（主线程）里调用
/// `WebviewWindowBuilder::build()` 会死锁（wry#583 / Tauri 2 要求窗口创建放在
/// async command 中），表现为新窗口永远 about:blank 且主线程卡死。
/// 函数体内没有 `.await`，async 只为让 Tauri 把该命令调度到异步运行时而非主线程。
#[allow(clippy::unused_async)]
#[tauri::command]
pub async fn host_window_open_secondary(
    app: AppHandle,
    label: String,
    hash: String,
    width: Option<f64>,
    height: Option<f64>,
    title: Option<String>,
) -> Result<(), String> {
    validate_window_label(&label)?;
    validate_hash(&hash)?;
    let (w, h) = secondary_size(width, height);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return Ok(());
    }
    let title = title
        .map(|t| {
            t.trim()
                .chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect::<String>()
        })
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "My Chat".to_string());
    tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::App(secondary_app_path(&hash).into()),
    )
    .title(title)
    .inner_size(w, h)
    .min_inner_size(MIN_SECONDARY_WIDTH, MIN_SECONDARY_HEIGHT)
    .build()
    .map_err(|e| format!("创建次级窗口失败: {e}"))?;
    Ok(())
}

/// 设置置顶（`alwaysOnTop`）。
#[tauri::command]
pub fn host_window_set_always_on_top(
    app: AppHandle,
    label: String,
    always_on_top: bool,
) -> Result<(), String> {
    validate_window_label(&label)?;
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("窗口不存在: {label}"))?;
    win.set_always_on_top(always_on_top)
        .map_err(|e| format!("设置置顶失败: {e}"))
}

/// 画中画迷你模式：开启 = 置顶 + 缩到 420×236（记住原尺寸）；关闭 = 取消置顶 + 恢复原尺寸。
#[tauri::command]
pub fn host_window_set_mini_mode(
    app: AppHandle,
    label: String,
    enabled: bool,
) -> Result<(), String> {
    validate_window_label(&label)?;
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("窗口不存在: {label}"))?;
    let mut map = prev_sizes()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if enabled {
        if !map.contains_key(&label) {
            let scale = win.scale_factor().unwrap_or(1.0);
            let logical = win
                .inner_size()
                .map(|s| s.to_logical::<f64>(scale))
                .map_or((DEFAULT_SECONDARY_WIDTH, DEFAULT_SECONDARY_HEIGHT), |l| {
                    (l.width, l.height)
                });
            map.insert(label.clone(), logical);
        }
        win.set_always_on_top(true)
            .map_err(|e| format!("设置置顶失败: {e}"))?;
        win.set_size(LogicalSize::new(MINI_WIDTH, MINI_HEIGHT))
            .map_err(|e| format!("设置迷你尺寸失败: {e}"))?;
    } else {
        win.set_always_on_top(false)
            .map_err(|e| format!("取消置顶失败: {e}"))?;
        if let Some((w, h)) = map.remove(&label) {
            win.set_size(LogicalSize::new(w, h))
                .map_err(|e| format!("恢复窗口尺寸失败: {e}"))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn label_prefixes_align_with_capabilities() {
        for ok in [
            "secondary-game-1",
            "game-snake",
            "pip-video-1",
            "secondary-a_b-2",
        ] {
            assert!(validate_window_label(ok).is_ok(), "{ok} 应合法");
        }
        for bad in [
            "main",
            "secondary-",
            "game-",
            "pip-",
            "other-1",
            "secondary-a b",
            "secondary-a/b",
            "secondary-中文",
            "",
            &"secondary-".repeat(10),
        ] {
            assert!(validate_window_label(bad).is_err(), "{bad:?} 应被拒");
        }
        assert_eq!(ALLOWED_WINDOW_PREFIXES, ["secondary-", "game-", "pip-"]);
    }

    #[test]
    fn hash_validation_and_app_path() {
        assert!(validate_hash("").is_ok());
        assert!(validate_hash("#/games?play=snake&standalone=1").is_ok());
        assert!(validate_hash("?tab=installed").is_ok());
        assert!(validate_hash("/games").is_err());
        assert!(validate_hash("#/a b").is_err());
        assert!(validate_hash("#/a\"b").is_err());
        assert!(validate_hash(&format!("#/{}", "x".repeat(3000))).is_err());
        assert_eq!(secondary_app_path(""), "index.html");
        assert_eq!(
            secondary_app_path("#/games?play=x&standalone=1"),
            "index.html#/games?play=x&standalone=1"
        );
    }

    #[test]
    fn secondary_size_defaults_and_clamps() {
        assert_eq!(
            secondary_size(None, None),
            (DEFAULT_SECONDARY_WIDTH, DEFAULT_SECONDARY_HEIGHT)
        );
        assert_eq!(
            secondary_size(Some(100.0), Some(100.0)),
            (MIN_SECONDARY_WIDTH, MIN_SECONDARY_HEIGHT)
        );
        assert_eq!(
            secondary_size(Some(99999.0), Some(99999.0)),
            (MAX_SECONDARY_SIDE, MAX_SECONDARY_SIDE)
        );
        assert_eq!(secondary_size(Some(800.0), Some(600.0)), (800.0, 600.0));
        assert_eq!((MINI_WIDTH, MINI_HEIGHT), (420.0, 236.0));
    }
}
