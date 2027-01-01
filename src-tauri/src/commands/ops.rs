// commands/ops.rs — 性能诊断 / 可选组件安装 / 自研最小自动更新
//
// 契约：docs/ops-update-contract.md §1（已冻结）。
// 本模块的命令全部返回 String（JSON 字符串）或纯 String，前端 wrapper 见 src/lib/ipc/ops.ts。
// 解析 / 校验 / 路径 / 哈希等核心逻辑拆成纯函数，单测不联网、不真实下载。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

/// 整包下载进度事件（前端 `listen("update-download-progress")`）。
pub const UPDATE_DOWNLOAD_PROGRESS_EVENT: &str = "update-download-progress";
/// 组件安装进度事件（前端 `listen("component-install-progress")`）。
pub const COMPONENT_INSTALL_PROGRESS_EVENT: &str = "component-install-progress";
/// 增量更新进度事件（前端 `listen("update-incremental-progress")`）。
pub const UPDATE_INCREMENTAL_PROGRESS_EVENT: &str = "update-incremental-progress";

/// OCR 中文语言包默认下载地址（与 scripts/fetch-runtimes.mjs 同源）。
pub const DEFAULT_OCR_DATA_URL: &str =
    "https://tessdata.projectnaptha.com/4.0.0/chi_sim.traineddata.gz";
/// OCR 中文语言包默认 SHA-256（src/public/tessdata/chi_sim.traineddata.gz 实测值）。
pub const DEFAULT_OCR_DATA_SHA256: &str =
    "59388039851e4d1293d729c183fd8c1fa9bbbb959eed996e945024671e68c1d6";

/// 日志读取只允许这一个文件名。
const LOG_FILE_NAME: &str = "chat_errors.log";
/// 日志尾部默认读取字节数。
const DEFAULT_LOG_TAIL_BYTES: u64 = 262_144;
/// 日志尾部最小读取字节数。
const MIN_LOG_TAIL_BYTES: u64 = 4_096;
/// 日志尾部最大读取字节数。
const MAX_LOG_TAIL_BYTES: u64 = 2_097_152;

/// 更新清单响应体上限（256 KB）。
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
/// 单次下载大小上限（512 MB）。
const MAX_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;

/// 目录体积统计：递归深度上限。
const MAX_DIR_DEPTH: u32 = 8;
/// 目录体积统计：单目录项数上限。
const MAX_DIR_ENTRIES: usize = 5_000;

/// zip 解压：条目数上限。
const MAX_ZIP_ENTRIES: usize = 500;
/// zip 解压：单条目解压后字节上限（256 MB）。
const MAX_ZIP_FILE_BYTES: u64 = 256 * 1024 * 1024;
/// zip 解压：总解压字节上限（512 MB）。
const MAX_ZIP_TOTAL_BYTES: u64 = 512 * 1024 * 1024;

/// 可选组件 id 固定顺序。
const COMPONENT_IDS: [&str; 4] = ["llama", "sdcpp", "whisper", "ocr-data"];

// ── 更新 / 下载专用 HTTP 客户端 ─────────────────────────────
//
// 与 net.rs 的共享客户端分开：更新源（GitHub Release 等）会 301/302 跳转，
// 因此这里允许最多 5 跳重定向；不改变 net.rs 现有「不跟随重定向」语义。

fn updater_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::limited(5))
        .user_agent("my-chat-updater/1.0")
}

/// 清单检查客户端：建连 10s + 总超时 20s。
static MANIFEST_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    updater_builder()
        .timeout(Duration::from_secs(20))
        .build()
        .expect("更新检查 HTTP 客户端初始化失败：TLS 后端不可用")
});

/// 下载客户端：建连 10s、无总超时（大安装包可能下载很久）。
static DOWNLOAD_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    updater_builder()
        .build()
        .expect("更新下载 HTTP 客户端初始化失败：TLS 后端不可用")
});

// ── 基础校验 / 哈希 / 路径安全 ──────────────────────────────

/// 只接受 http/https URL（必须带非空主机部分，且不含空白）。
#[must_use]
pub(crate) fn is_http_url(url: &str) -> bool {
    let trimmed = url.trim();
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"));
    match rest {
        Some(r) => !r.is_empty() && !r.starts_with('/') && !r.chars().any(char::is_whitespace),
        None => false,
    }
}

/// 64 位十六进制（大小写不敏感）。
#[must_use]
pub(crate) fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 增量/组件文件的相对路径安全校验：仅 `[A-Za-z0-9._-]` 段 + `/` 分隔，
/// 拒绝绝对路径、盘符、反斜杠、`..`、`.`、空段。
#[must_use]
pub(crate) fn is_safe_rel_path(p: &str) -> bool {
    if p.is_empty() || p.starts_with('/') || p.ends_with('/') || p.contains('\\') || p.contains(':')
    {
        return false;
    }
    p.split('/').all(|seg| {
        !seg.is_empty()
            && seg != "."
            && seg != ".."
            && seg
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    })
}

/// 整包安装包目标文件名：`^[A-Za-z0-9._-]{1,80}$`（并拒绝 `.` / `..`）。
#[must_use]
pub(crate) fn safe_dest_name(s: &str) -> bool {
    (1..=80).contains(&s.len())
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// 流式计算 SHA-256 → 小写 hex。
pub(crate) fn sha256_reader(mut reader: impl Read) -> Result<String, String> {
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("计算 SHA-256 失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("打开文件失败: {e}"))?;
    sha256_reader(file)
}

async fn sha256_file_async(path: PathBuf) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || sha256_file(&path))
        .await
        .map_err(|e| format!("哈希计算线程错误: {e}"))?
}

fn is_nonempty_file(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 0)
}

/// 从字节尾部取出文本：`from_newline` 时跳过第一个 `\n` 及其之前的内容（截断首行丢弃）。
#[must_use]
pub(crate) fn tail_from_bytes(buf: &[u8], from_newline: bool) -> String {
    let slice = if from_newline {
        buf.iter()
            .position(|&b| b == b'\n')
            .map_or(buf, |i| &buf[i + 1..])
    } else {
        buf
    };
    String::from_utf8_lossy(slice).into_owned()
}

// ── 1. get_app_version ──────────────────────────────────────

#[tauri::command]
#[must_use]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

// ── 2. read_log_tail ────────────────────────────────────────

fn read_log_tail_in(app_data: &Path, file: &str, max_bytes: Option<u32>) -> Result<String, String> {
    if file != LOG_FILE_NAME {
        return Err(format!("只允许读取 {LOG_FILE_NAME}"));
    }
    let path = app_data.join(LOG_FILE_NAME);
    let meta = match std::fs::metadata(&path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(e) => return Err(format!("读取日志失败: {e}")),
    };
    if !meta.is_file() {
        return Ok(String::new());
    }
    let requested = max_bytes.map_or(DEFAULT_LOG_TAIL_BYTES, u64::from);
    let limit = requested.clamp(MIN_LOG_TAIL_BYTES, MAX_LOG_TAIL_BYTES);
    let len = meta.len();
    let start = len.saturating_sub(limit);
    let mut file = std::fs::File::open(&path).map_err(|e| format!("读取日志失败: {e}"))?;
    if start > 0 {
        file.seek(SeekFrom::Start(start))
            .map_err(|e| format!("读取日志失败: {e}"))?;
    }
    let mut buf = Vec::new();
    file.take(limit)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取日志失败: {e}"))?;
    Ok(tail_from_bytes(&buf, start > 0))
}

#[tauri::command]
pub fn read_log_tail(file: String, max_bytes: Option<u32>) -> Result<String, String> {
    read_log_tail_in(&crate::paths::default_paths().logs_dir(), &file, max_bytes)
}

// ── 3. bundle_breakdown ─────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
struct SizeItem {
    name: String,
    bytes: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct DirBreakdown {
    total_bytes: u64,
    items: Vec<SizeItem>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct BundleBreakdown {
    exe_path: String,
    exe_bytes: u64,
    resources: DirBreakdown,
    app_data: DirBreakdown,
}

/// 目录/文件体积上限统计：不跟随符号链接；单目录最多扫 [`MAX_DIR_ENTRIES`] 项；
/// `depth` 为剩余可递归层数（0 时只算当前层文件、不再进入子目录）。
#[must_use]
pub(crate) fn dir_size_limited(path: &Path, depth: u32) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.file_type().is_symlink() {
        return 0;
    }
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() || depth == 0 {
        return 0;
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    let mut total: u64 = 0;
    for (seen, entry) in entries.flatten().enumerate() {
        if seen >= MAX_DIR_ENTRIES {
            break;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_file() {
            let len = match entry.metadata() {
                Ok(m) => m.len(),
                Err(_) => 0,
            };
            total = total.saturating_add(len);
        } else if ft.is_dir() {
            total = total.saturating_add(dir_size_limited(&entry.path(), depth - 1));
        }
    }
    total
}

fn breakdown_dir(dir: &Path) -> DirBreakdown {
    let mut items = Vec::new();
    let mut total: u64 = 0;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for (seen, entry) in entries.flatten().enumerate() {
            if seen >= MAX_DIR_ENTRIES {
                break;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let bytes = if ft.is_file() {
                match entry.metadata() {
                    Ok(m) => m.len(),
                    Err(_) => 0,
                }
            } else if ft.is_dir() {
                dir_size_limited(&entry.path(), MAX_DIR_DEPTH)
            } else {
                0
            };
            total = total.saturating_add(bytes);
            items.push(SizeItem {
                name: entry.file_name().to_string_lossy().into_owned(),
                bytes,
            });
        }
    }
    items.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.name.cmp(&b.name)));
    DirBreakdown {
        total_bytes: total,
        items,
    }
}

#[tauri::command]
pub fn bundle_breakdown(app: AppHandle) -> Result<String, String> {
    let exe_path = std::env::current_exe().unwrap_or_default();
    let exe_bytes = match std::fs::metadata(&exe_path) {
        Ok(m) => m.len(),
        Err(_) => 0,
    };
    let resources_dir = app.path().resource_dir().unwrap_or_default();
    let resources = if resources_dir.is_dir() {
        breakdown_dir(&resources_dir)
    } else {
        DirBreakdown {
            total_bytes: 0,
            items: Vec::new(),
        }
    };
    let payload = BundleBreakdown {
        exe_path: exe_path.to_string_lossy().into_owned(),
        exe_bytes,
        resources,
        app_data: breakdown_dir(&crate::paths::default_paths().v6_root),
    };
    serde_json::to_string(&payload).map_err(|e| format!("序列化包体构成失败: {e}"))
}

// ── 4. 更新清单解析 / 版本比较 ──────────────────────────────

#[derive(Debug, Clone, Deserialize)]
struct RawUpdateFile {
    path: Option<String>,
    sha256: Option<String>,
    url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct RawUpdateManifest {
    version: Option<String>,
    url: Option<String>,
    sha256: Option<String>,
    notes: Option<String>,
    files: Option<Vec<RawUpdateFile>>,
}

/// 增量清单里的单文件项。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UpdateFileSpec {
    pub path: String,
    pub sha256: String,
    pub url: String,
}

/// `check_update` 的返回结构（camelCase 序列化）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManifest {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub notes: String,
    pub url: String,
    pub sha256: String,
    pub files: Vec<UpdateFileSpec>,
}

/// 版本比较：按 `.` 拆段逐段比数字；缺失段按 0；非数字段按 0。
#[must_use]
pub(crate) fn compare_versions(a: &str, b: &str) -> Ordering {
    let mut left = a.split('.');
    let mut right = b.split('.');
    loop {
        match (left.next(), right.next()) {
            (None, None) => return Ordering::Equal,
            (l, r) => {
                let lv = l.map_or(0, |s| s.trim().parse::<u64>().unwrap_or(0));
                let rv = r.map_or(0, |s| s.trim().parse::<u64>().unwrap_or(0));
                match lv.cmp(&rv) {
                    Ordering::Equal => {}
                    other => return other,
                }
            }
        }
    }
}

/// 解析并校验更新清单 JSON（纯函数，不联网）。
pub(crate) fn parse_update_manifest(
    json_str: &str,
    current_version: &str,
) -> Result<UpdateManifest, String> {
    let raw: RawUpdateManifest =
        serde_json::from_str(json_str).map_err(|e| format!("更新清单 JSON 非法: {e}"))?;

    let latest_version = raw.version.unwrap_or_default().trim().to_string();
    if latest_version.is_empty() {
        return Err("更新清单缺少 version".to_string());
    }

    let url = raw.url.unwrap_or_default().trim().to_string();
    if !is_http_url(&url) {
        return Err(format!("更新清单 url 非法（仅支持 http/https）: {url}"));
    }

    let sha256 = raw.sha256.unwrap_or_default().trim().to_ascii_lowercase();
    if !is_hex64(&sha256) {
        return Err("更新清单 sha256 必须为 64 位十六进制".to_string());
    }

    let mut files = Vec::new();
    if let Some(raw_files) = raw.files {
        for (idx, rf) in raw_files.into_iter().enumerate() {
            let path = rf.path.unwrap_or_default().trim().to_string();
            if !is_safe_rel_path(&path) {
                return Err(format!("更新清单 files[{idx}] 路径非法: {path}"));
            }
            let file_sha = rf.sha256.unwrap_or_default().trim().to_ascii_lowercase();
            if !is_hex64(&file_sha) {
                return Err(format!("更新清单 files[{idx}] sha256 必须为 64 位十六进制"));
            }
            let file_url = rf.url.unwrap_or_default().trim().to_string();
            if !is_http_url(&file_url) {
                return Err(format!("更新清单 files[{idx}] url 非法: {file_url}"));
            }
            files.push(UpdateFileSpec {
                path,
                sha256: file_sha,
                url: file_url,
            });
        }
    }

    let has_update = compare_versions(&latest_version, current_version) == Ordering::Greater;
    Ok(UpdateManifest {
        current_version: current_version.to_string(),
        latest_version,
        has_update,
        notes: raw.notes.unwrap_or_default(),
        url,
        sha256,
        files,
    })
}

async fn fetch_manifest_text(url: &str) -> Result<String, String> {
    let url = url.trim();
    if !is_http_url(url) {
        return Err(format!("不支持的 URL（仅支持 http/https）: {url}"));
    }
    let mut resp = MANIFEST_CLIENT
        .get(url)
        .send()
        .await
        .map_err(|e| format!("获取更新清单失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "获取更新清单失败: HTTP {}（{url}）",
            resp.status().as_u16()
        ));
    }
    if let Some(len) = resp.content_length() {
        if len > MAX_MANIFEST_BYTES {
            return Err(format!(
                "更新清单过大（{len} 字节，上限 {MAX_MANIFEST_BYTES} 字节）"
            ));
        }
    }
    let max_usize = usize::try_from(MAX_MANIFEST_BYTES).unwrap_or(usize::MAX);
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取更新清单失败: {e}"))?
    {
        if buf.len().saturating_add(chunk.len()) > max_usize {
            return Err(format!("更新清单超过上限（{MAX_MANIFEST_BYTES} 字节）"));
        }
        buf.extend_from_slice(&chunk);
    }
    String::from_utf8(buf).map_err(|e| format!("更新清单不是合法 UTF-8: {e}"))
}

// ── 5. check_update ─────────────────────────────────────────

#[tauri::command]
pub async fn check_update(manifest_url: String) -> Result<String, String> {
    let text = fetch_manifest_text(&manifest_url).await?;
    let manifest = parse_update_manifest(&text, env!("CARGO_PKG_VERSION"))?;
    serde_json::to_string(&manifest).map_err(|e| format!("序列化更新信息失败: {e}"))
}

// ── 流式下载公共实现 ────────────────────────────────────────

async fn download_to_part_inner<F: FnMut(u64, u64)>(
    client: &reqwest::Client,
    url: &str,
    part_path: &Path,
    max_bytes: u64,
    mut on_progress: F,
) -> Result<u64, String> {
    let url = url.trim();
    if !is_http_url(url) {
        return Err(format!("不支持的 URL（仅支持 http/https）: {url}"));
    }
    let mut resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("下载失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "下载失败: HTTP {}（{url}）",
            resp.status().as_u16()
        ));
    }
    let total = resp.content_length().unwrap_or(0);
    if total > max_bytes {
        return Err(format!(
            "下载内容过大（{total} 字节，上限 {max_bytes} 字节）"
        ));
    }
    if let Some(parent) = part_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建下载目录失败: {e}"))?;
    }
    let mut file =
        std::fs::File::create(part_path).map_err(|e| format!("创建临时文件失败: {e}"))?;
    let mut got: u64 = 0;
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取下载数据失败: {e}"))?
    {
        let len = u64::try_from(chunk.len()).map_err(|_| "下载分块长度溢出".to_string())?;
        got = got.saturating_add(len);
        if got > max_bytes {
            return Err(format!("下载内容超过上限（{max_bytes} 字节）"));
        }
        file.write_all(&chunk)
            .map_err(|e| format!("写入临时文件失败: {e}"))?;
        on_progress(got, total);
    }
    file.flush().map_err(|e| format!("写入临时文件失败: {e}"))?;
    if got == 0 {
        return Err("下载内容为空".to_string());
    }
    if total > 0 && got != total {
        return Err(format!("下载不完整（{got}/{total} 字节）"));
    }
    Ok(got)
}

/// 流式下载到 `.part`：任何失败都会清理 `.part`。
async fn download_to_part<F: FnMut(u64, u64)>(
    client: &reqwest::Client,
    url: &str,
    part_path: &Path,
    max_bytes: u64,
    on_progress: F,
) -> Result<u64, String> {
    let result = download_to_part_inner(client, url, part_path, max_bytes, on_progress).await;
    if result.is_err() {
        let _ = std::fs::remove_file(part_path);
    }
    result
}

/// 已下载字节占总长的百分比（总长未知时按 0）。
fn percent_of(got: u64, total: u64) -> u64 {
    if total == 0 {
        0
    } else {
        got.saturating_mul(100)
            .checked_div(total)
            .unwrap_or(0)
            .min(100)
    }
}

// ── 6. download_update ──────────────────────────────────────

#[tauri::command]
pub async fn download_update(
    url: String,
    dest: String,
    expected_sha256: String,
    app: AppHandle,
) -> Result<String, String> {
    let url = url.trim().to_string();
    if !is_http_url(&url) {
        return Err(format!("不支持的 URL（仅支持 http/https）: {url}"));
    }
    if !safe_dest_name(&dest) {
        return Err(format!(
            "非法目标文件名（仅允许 1..=80 位字母数字 . _ -）: {dest}"
        ));
    }
    let expected = expected_sha256.trim().to_ascii_lowercase();
    if !is_hex64(&expected) {
        return Err("expected_sha256 必须为 64 位十六进制".to_string());
    }

    let updates_dir = crate::paths::default_paths().updates_dir();
    std::fs::create_dir_all(&updates_dir).map_err(|e| format!("创建更新目录失败: {e}"))?;
    let final_path = updates_dir.join(&dest);
    let part = updates_dir.join(format!("{dest}.part"));
    let _ = std::fs::remove_file(&part);

    let mut last_percent: u64 = u64::MAX;
    let emit_app = app.clone();
    let downloaded = download_to_part(
        &DOWNLOAD_CLIENT,
        &url,
        &part,
        MAX_DOWNLOAD_BYTES,
        |got, total| {
            let percent = percent_of(got, total);
            if percent != last_percent {
                last_percent = percent;
                let _ = emit_app.emit(
                    UPDATE_DOWNLOAD_PROGRESS_EVENT,
                    serde_json::json!({ "percent": percent, "bytes": got, "total": total }),
                );
            }
        },
    )
    .await;
    let got = match downloaded {
        Ok(v) => v,
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            return Err(e);
        }
    };
    if last_percent != 100 {
        let _ = app.emit(
            UPDATE_DOWNLOAD_PROGRESS_EVENT,
            serde_json::json!({ "percent": 100, "bytes": got, "total": 0 }),
        );
    }

    let actual = match sha256_file_async(part.clone()).await {
        Ok(v) => v,
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            return Err(e);
        }
    };
    if !actual.eq_ignore_ascii_case(&expected) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("SHA-256 校验失败：期望 {expected}，实际 {actual}"));
    }
    if let Err(e) = std::fs::rename(&part, &final_path) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("安装包落盘失败: {e}"));
    }
    Ok(final_path.to_string_lossy().into_owned())
}

// ── 7. launch_installer ─────────────────────────────────────

/// 校验安装包路径：canonicalize 后必须位于 `updates_dir` 内，扩展名 .exe / .msi。
pub(crate) fn validate_installer_path(path: &str, updates_dir: &Path) -> Result<PathBuf, String> {
    let updates = std::fs::canonicalize(updates_dir).map_err(|e| format!("更新目录不可用: {e}"))?;
    let updates = crate::strip_verbatim(&updates);
    let resolved =
        std::fs::canonicalize(path).map_err(|e| format!("安装包不存在或不可访问: {e}"))?;
    let resolved = crate::strip_verbatim(&resolved);
    if !resolved.starts_with(&updates) {
        return Err(format!(
            "拒绝越界路径（仅允许更新目录内）: {}",
            resolved.display()
        ));
    }
    let allowed = resolved
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("exe") || e.eq_ignore_ascii_case("msi"));
    if !allowed {
        return Err("安装包扩展名必须是 .exe 或 .msi".to_string());
    }
    Ok(resolved)
}

/// 构造启动安装包的命令（纯函数）：
/// `.msi`（忽略大小写）走 `msiexec.exe /i <path>`；`.exe` 直接执行。
#[cfg(any(windows, test))]
fn installer_command(installer: &Path) -> (String, Vec<String>) {
    let is_msi = installer
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("msi"));
    let path_str = installer.to_string_lossy().into_owned();
    if is_msi {
        ("msiexec.exe".to_string(), vec!["/i".to_string(), path_str])
    } else {
        (path_str, Vec::new())
    }
}

#[tauri::command]
pub fn launch_installer(path: String) -> Result<String, String> {
    let updates_dir = crate::paths::default_paths().updates_dir();
    let installer = validate_installer_path(&path, &updates_dir)?;
    #[cfg(windows)]
    {
        let (program, args) = installer_command(&installer);
        std::process::Command::new(program)
            .args(args)
            .spawn()
            .map_err(|e| format!("启动安装包失败: {e}"))?;
        Ok("ok".to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = installer;
        Err("仅支持 Windows".to_string())
    }
}

// ── 8. apply_incremental_update ─────────────────────────────

#[tauri::command]
pub async fn apply_incremental_update(
    manifest_url: String,
    app: AppHandle,
) -> Result<String, String> {
    let text = fetch_manifest_text(&manifest_url).await?;
    let manifest = parse_update_manifest(&text, env!("CARGO_PKG_VERSION"))?;
    if manifest.files.is_empty() {
        return Err("更新清单缺少 files 增量列表".to_string());
    }

    let components_root = crate::app_data_dir().join("components");
    let total = manifest.files.len();
    let mut updated: Vec<String> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();
    let mut bytes: u64 = 0;
    let mut noop = |_: u64, _: u64| {};

    for (idx, file) in manifest.files.iter().enumerate() {
        if !is_safe_rel_path(&file.path) {
            return Err(format!("增量文件路径非法: {}", file.path));
        }
        let _ = app.emit(
            UPDATE_INCREMENTAL_PROGRESS_EVENT,
            serde_json::json!({ "done": idx, "total": total, "current": file.path }),
        );
        let target = components_root.join(&file.path);
        if target.is_file() {
            let actual = sha256_file_async(target.clone()).await?;
            if actual.eq_ignore_ascii_case(&file.sha256) {
                skipped.push(file.path.clone());
                let _ = app.emit(
                    UPDATE_INCREMENTAL_PROGRESS_EVENT,
                    serde_json::json!({ "done": idx + 1, "total": total, "current": file.path }),
                );
                continue;
            }
        }
        let mut part_name = target
            .file_name()
            .map_or_else(std::ffi::OsString::new, std::ffi::OsString::from);
        part_name.push(".part");
        let part = target.with_file_name(part_name);
        let got = download_to_part(
            &DOWNLOAD_CLIENT,
            &file.url,
            &part,
            MAX_DOWNLOAD_BYTES,
            &mut noop,
        )
        .await
        .map_err(|e| format!("下载 {} 失败: {e}", file.path))?;
        let actual = match sha256_file_async(part.clone()).await {
            Ok(v) => v,
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                return Err(e);
            }
        };
        if !actual.eq_ignore_ascii_case(&file.sha256) {
            let _ = std::fs::remove_file(&part);
            return Err(format!("增量文件 {} SHA-256 校验失败", file.path));
        }
        if let Err(e) = std::fs::rename(&part, &target) {
            let _ = std::fs::remove_file(&part);
            return Err(format!("写入 {} 失败: {e}", file.path));
        }
        bytes = bytes.saturating_add(got);
        updated.push(file.path.clone());
        let _ = app.emit(
            UPDATE_INCREMENTAL_PROGRESS_EVENT,
            serde_json::json!({ "done": idx + 1, "total": total, "current": file.path }),
        );
    }

    serde_json::to_string(&serde_json::json!({
        "updated": updated,
        "skipped": skipped,
        "bytes": bytes,
    }))
    .map_err(|e| format!("序列化增量结果失败: {e}"))
}

// ── 9. components_status / component_probe ──────────────────

/// 单个可选组件的状态（camelCase 序列化）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ComponentStatus {
    pub id: String,
    pub installed: bool,
    pub path: Option<String>,
    pub bytes: u64,
    pub bundled: bool,
}

/// 纯函数：探测单个组件状态（`app_data` / `resource_dir` 可注入，便于单测）。
#[must_use]
pub(crate) fn component_probe(
    component_id: &str,
    app_data: &Path,
    resource_dir: &Path,
) -> ComponentStatus {
    let components_dir = app_data.join("components");
    let builtin = match component_id {
        "llama" => Some(("llama", "llama-server.exe")),
        "sdcpp" => Some(("sdcpp", "sd-server.exe")),
        "whisper" => Some(("whisper", "whisper-cli.exe")),
        _ => None,
    };
    if let Some((dir_name, exe_name)) = builtin {
        let bundled_dir = resource_dir.join("resources").join(dir_name);
        let bundled_exe = bundled_dir.join(exe_name);
        if bundled_exe.is_file() {
            return ComponentStatus {
                id: component_id.to_string(),
                installed: true,
                path: Some(bundled_exe.to_string_lossy().into_owned()),
                bytes: dir_size_limited(&bundled_dir, MAX_DIR_DEPTH),
                bundled: true,
            };
        }
        let installed_dir = components_dir.join(dir_name);
        let installed_exe = installed_dir.join(exe_name);
        if installed_exe.is_file() {
            return ComponentStatus {
                id: component_id.to_string(),
                installed: true,
                path: Some(installed_exe.to_string_lossy().into_owned()),
                bytes: dir_size_limited(&installed_dir, MAX_DIR_DEPTH),
                bundled: false,
            };
        }
        return ComponentStatus {
            id: component_id.to_string(),
            installed: false,
            path: None,
            bytes: 0,
            bundled: false,
        };
    }
    if component_id == "ocr-data" {
        let target = components_dir
            .join("tessdata")
            .join("chi_sim.traineddata.gz");
        if let Ok(meta) = std::fs::metadata(&target) {
            if meta.is_file() && meta.len() > 0 {
                return ComponentStatus {
                    id: "ocr-data".to_string(),
                    installed: true,
                    path: Some(target.to_string_lossy().into_owned()),
                    bytes: meta.len(),
                    bundled: false,
                };
            }
        }
    }
    ComponentStatus {
        id: component_id.to_string(),
        installed: false,
        path: None,
        bytes: 0,
        bundled: false,
    }
}

fn components_status_json(app_data: &Path, resource_dir: &Path) -> Result<String, String> {
    let list: Vec<ComponentStatus> = COMPONENT_IDS
        .iter()
        .map(|id| component_probe(id, app_data, resource_dir))
        .collect();
    serde_json::to_string(&list).map_err(|e| format!("序列化组件状态失败: {e}"))
}

#[tauri::command]
pub fn components_status(app: AppHandle) -> Result<String, String> {
    let app_data = crate::app_data_dir();
    let resource_dir = app.path().resource_dir().unwrap_or_default();
    components_status_json(&app_data, &resource_dir)
}

// ── 10. install_component / ensure_ocr_data ─────────────────

fn url_path_ends_with_zip(url: &str) -> bool {
    let path = url.split(['?', '#']).next().unwrap_or("");
    path.to_ascii_lowercase().ends_with(".zip")
}

fn url_file_name(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next().unwrap_or("");
    let last = path.rsplit('/').next().unwrap_or("");
    let cleaned: String = last
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        None
    } else {
        Some(cleaned)
    }
}

fn file_starts_with_pk(path: &Path) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut head = [0u8; 2];
    file.read_exact(&mut head).is_ok() && head == *b"PK"
}

fn extract_zip_entries<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
    dest_dir: &Path,
    total: &mut u64,
    written: &mut Vec<PathBuf>,
) -> Result<(), String> {
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取压缩包条目失败: {e}"))?;
        // zip 9：`name()` 返回 `Result<Cow<str>, ZipError>`（非 UTF-8 条目名报错而不是静默替换）。
        let raw_name = entry
            .name()
            .map_err(|e| format!("读取压缩包条目名失败: {e}"))?
            .into_owned();
        let trimmed = raw_name.trim_end_matches('/');
        if !is_safe_rel_path(trimmed) {
            return Err(format!("压缩包条目路径非法（疑似 zip-slip）: {raw_name}"));
        }
        let target = dest_dir.join(trimmed);
        if entry.is_dir() {
            std::fs::create_dir_all(&target).map_err(|e| format!("创建解压目录失败: {e}"))?;
            continue;
        }
        if entry.size() > MAX_ZIP_FILE_BYTES {
            return Err(format!(
                "压缩包条目过大（{} 字节，上限 {MAX_ZIP_FILE_BYTES} 字节）: {raw_name}",
                entry.size()
            ));
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建解压目录失败: {e}"))?;
        }
        let mut out =
            std::fs::File::create(&target).map_err(|e| format!("创建解压文件失败: {e}"))?;
        written.push(target.clone());
        let mut buf = vec![0u8; 64 * 1024];
        let mut entry_written: u64 = 0;
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|e| format!("解压读取失败: {e}"))?;
            if n == 0 {
                break;
            }
            let n64 = u64::try_from(n).map_err(|_| "解压分块长度溢出".to_string())?;
            entry_written = entry_written.saturating_add(n64);
            if entry_written > MAX_ZIP_FILE_BYTES {
                return Err(format!(
                    "压缩包条目解压后过大（上限 {MAX_ZIP_FILE_BYTES} 字节）: {raw_name}"
                ));
            }
            *total = total.saturating_add(n64);
            if *total > MAX_ZIP_TOTAL_BYTES {
                return Err(format!(
                    "压缩包解压总量超过上限（{MAX_ZIP_TOTAL_BYTES} 字节）"
                ));
            }
            out.write_all(&buf[..n])
                .map_err(|e| format!("写入解压文件失败: {e}"))?;
        }
    }
    Ok(())
}

/// 安全解压 zip 到 `dest_dir`：拒绝绝对路径、`..`、反斜杠、盘符；
/// 条目数 / 单文件 / 总解压字节均有上限；失败清理已写出的文件。
fn extract_zip_safe(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("打开压缩包失败: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("不是有效的 zip 压缩包: {e}"))?;
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "压缩包条目过多（{}，上限 {MAX_ZIP_ENTRIES}），已拒绝",
            archive.len()
        ));
    }
    std::fs::create_dir_all(dest_dir).map_err(|e| format!("创建解压目录失败: {e}"))?;
    let mut total: u64 = 0;
    let mut written: Vec<PathBuf> = Vec::new();
    let result = extract_zip_entries(&mut archive, dest_dir, &mut total, &mut written);
    if result.is_err() {
        for p in written {
            let _ = std::fs::remove_file(p);
        }
    }
    result
}

/// 生成组件下载临时文件的唯一文件名：`<id>-<pid>-<纳秒>-<seq>.part`。
fn unique_part_file_name(id: &str, pid: u32, nanos: u128, seq: u64) -> String {
    format!("{id}-{pid}-{nanos}-{seq}.part")
}

/// 组件下载临时目录：`<app_data>/components/.tmp`（与解压目标目录分离）。
fn component_tmp_dir(components_dir: &Path) -> PathBuf {
    components_dir.join(".tmp")
}

/// 生成组件下载临时文件的唯一路径：`<app_data>/components/.tmp/<id>-<pid>-<纳秒>-<seq>.part`。
/// 与组件目标目录（`components/<id>/`）分离，避免与 zip 内 `download.part` 条目冲突；
/// 唯一名避免并发安装互相删除/覆盖。
fn component_part_path(components_dir: &Path, id: &str) -> PathBuf {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    component_tmp_dir(components_dir).join(unique_part_file_name(
        id,
        std::process::id(),
        nanos,
        seq,
    ))
}

/// 清理自己的临时文件；`.tmp` 目录为空时顺带删掉（并发安装占用时删不掉，忽略）。
fn cleanup_part_file(part: &Path) {
    let _ = std::fs::remove_file(part);
    if let Some(parent) = part.parent() {
        let _ = std::fs::remove_dir(parent);
    }
}

/// 组件安装单飞锁：同一组件同一时刻只允许一个安装流程（按组件 id 分槽，不同组件可并行）。
static INSTALL_LOCKS: [AtomicBool; COMPONENT_IDS.len()] = [
    AtomicBool::new(false),
    AtomicBool::new(false),
    AtomicBool::new(false),
    AtomicBool::new(false),
];

fn component_index(id: &str) -> Option<usize> {
    COMPONENT_IDS.iter().position(|c| *c == id)
}

/// RAII 单飞 guard：占用失败（已有同组件安装在跑）返回错误；Drop 时一定释放（含 panic / Err）。
#[derive(Debug)]
struct InstallGuard {
    index: usize,
}

impl InstallGuard {
    fn acquire(index: usize) -> Result<Self, String> {
        INSTALL_LOCKS[index]
            .compare_exchange(
                false,
                true,
                std::sync::atomic::Ordering::AcqRel,
                std::sync::atomic::Ordering::Acquire,
            )
            .map_err(|_| "正在安装中，请稍候再试".to_string())?;
        Ok(Self { index })
    }
}

impl Drop for InstallGuard {
    fn drop(&mut self) {
        INSTALL_LOCKS[self.index].store(false, std::sync::atomic::Ordering::Release);
    }
}

async fn install_component_impl(
    id: &str,
    url: &str,
    sha256: &str,
    app: &AppHandle,
) -> Result<(), String> {
    let Some(lock_index) = component_index(id) else {
        return Err(format!("未知组件 id: {id}"));
    };
    let _install_guard = InstallGuard::acquire(lock_index)?;
    let trimmed_url = url.trim();
    let mut download_url = trimmed_url.to_string();
    let mut expected = sha256.trim().to_ascii_lowercase();
    if id == "ocr-data" && trimmed_url.is_empty() {
        download_url = DEFAULT_OCR_DATA_URL.to_string();
        if expected.is_empty() {
            expected = DEFAULT_OCR_DATA_SHA256.to_string();
        }
    }
    if download_url.is_empty() {
        return Err("缺少组件下载地址".to_string());
    }
    if !is_http_url(&download_url) {
        return Err(format!("不支持的 URL（仅支持 http/https）: {download_url}"));
    }
    if !expected.is_empty() && !is_hex64(&expected) {
        return Err("sha256 必须为 64 位十六进制".to_string());
    }

    let components_dir = crate::app_data_dir().join("components");
    let id_dir = components_dir.join(id);
    std::fs::create_dir_all(&id_dir).map_err(|e| format!("创建组件目录失败: {e}"))?;
    let tmp_dir = component_tmp_dir(&components_dir);
    std::fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时目录失败: {e}"))?;
    let part = component_part_path(&components_dir, id);

    let mut last_percent: u64 = u64::MAX;
    let emit_id = id.to_string();
    let emit_app = app.clone();
    let downloaded = download_to_part(
        &DOWNLOAD_CLIENT,
        &download_url,
        &part,
        MAX_DOWNLOAD_BYTES,
        |got, total| {
            let percent = percent_of(got, total);
            if percent != last_percent {
                last_percent = percent;
                let _ = emit_app.emit(
                    COMPONENT_INSTALL_PROGRESS_EVENT,
                    serde_json::json!({
                        "id": emit_id,
                        "percent": percent,
                        "bytes": got,
                        "total": total,
                    }),
                );
            }
        },
    )
    .await;
    let got = match downloaded {
        Ok(v) => v,
        Err(e) => {
            cleanup_part_file(&part);
            return Err(e);
        }
    };
    if last_percent != 100 {
        let _ = app.emit(
            COMPONENT_INSTALL_PROGRESS_EVENT,
            serde_json::json!({ "id": id, "percent": 100, "bytes": got, "total": 0 }),
        );
    }

    if !expected.is_empty() {
        let actual = match sha256_file_async(part.clone()).await {
            Ok(v) => v,
            Err(e) => {
                cleanup_part_file(&part);
                return Err(e);
            }
        };
        if !actual.eq_ignore_ascii_case(&expected) {
            cleanup_part_file(&part);
            return Err(format!(
                "组件 SHA-256 校验失败：期望 {expected}，实际 {actual}"
            ));
        }
    }

    let is_zip = url_path_ends_with_zip(&download_url) || file_starts_with_pk(&part);
    if is_zip {
        let part_for_zip = part.clone();
        let dest = id_dir.clone();
        let extracted = match tauri::async_runtime::spawn_blocking(move || {
            extract_zip_safe(&part_for_zip, &dest)
        })
        .await
        {
            Ok(r) => r,
            Err(e) => {
                cleanup_part_file(&part);
                return Err(format!("解压线程错误: {e}"));
            }
        };
        cleanup_part_file(&part);
        extracted?;
    } else {
        let target = if id == "ocr-data" {
            components_dir
                .join("tessdata")
                .join("chi_sim.traineddata.gz")
        } else {
            let Some(name) = url_file_name(&download_url) else {
                cleanup_part_file(&part);
                return Err(format!("无法从 URL 解析组件文件名: {download_url}"));
            };
            id_dir.join(name)
        };
        if let Some(parent) = target.parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                cleanup_part_file(&part);
                return Err(format!("创建目标目录失败: {e}"));
            }
        }
        if let Err(e) = std::fs::rename(&part, &target) {
            cleanup_part_file(&part);
            return Err(format!("组件落盘失败: {e}"));
        }
        // 非 zip 分支 rename 成功后临时文件已不在 .tmp，仍尝试清理空目录。
        cleanup_part_file(&part);
    }
    Ok(())
}

#[tauri::command]
pub async fn install_component(
    id: String,
    url: String,
    sha256: String,
    app: AppHandle,
) -> Result<String, String> {
    install_component_impl(&id, &url, &sha256, &app).await?;
    let app_data = crate::app_data_dir();
    let resource_dir = app.path().resource_dir().unwrap_or_default();
    components_status_json(&app_data, &resource_dir)
}

#[tauri::command]
pub async fn ensure_ocr_data(app: AppHandle) -> Result<String, String> {
    let tess_dir = crate::app_data_dir().join("components").join("tessdata");
    let target = tess_dir.join("chi_sim.traineddata.gz");
    if is_nonempty_file(&target) {
        return Ok(tess_dir.to_string_lossy().into_owned());
    }
    install_component_impl("ocr-data", "", "", &app).await?;
    if !is_nonempty_file(&target) {
        return Err("OCR 数据安装后仍不可用".to_string());
    }
    Ok(tess_dir.to_string_lossy().into_owned())
}

// ── 单测（不联网、不真下载）─────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "my-chat-ops-test-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).expect("创建临时目录");
        dir
    }

    const SHA_ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const HEX64: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = std::fs::File::create(path).expect("创建 zip 文件");
        let mut writer = zip::ZipWriter::new(file);
        for (name, data) in entries {
            writer
                .start_file(*name, zip::write::SimpleFileOptions::default())
                .expect("写入条目");
            writer.write_all(data).expect("写入条目内容");
        }
        writer.finish().expect("完成 zip");
    }

    // ── 版本比较 ──

    #[test]
    fn compare_versions_orders_numeric_segments() {
        assert_eq!(compare_versions("0.9.0", "0.10.0"), Ordering::Less);
        assert_eq!(compare_versions("0.10.0", "0.9.0"), Ordering::Greater);
        assert_eq!(compare_versions("1.0.0", "0.9.9"), Ordering::Greater);
        assert_eq!(compare_versions("0.3.0", "0.3.0"), Ordering::Equal);
    }

    #[test]
    fn compare_versions_missing_and_non_numeric_segments_are_zero() {
        assert_eq!(compare_versions("1.2", "1.2.0"), Ordering::Equal);
        assert_eq!(compare_versions("1.2.0.0", "1.2"), Ordering::Equal);
        assert_eq!(compare_versions("1.x.0", "1.0.0"), Ordering::Equal);
        assert_eq!(compare_versions("1.2.0-beta", "1.2.0"), Ordering::Equal);
        assert_eq!(compare_versions("v1", "1"), Ordering::Less);
        assert_eq!(compare_versions("2", "10"), Ordering::Less);
    }

    // ── manifest 解析 ──

    #[test]
    fn parse_manifest_valid_with_update_and_files() {
        let json = format!(
            r#"{{
                "version": "0.4.0",
                "notes": "修复若干问题",
                "url": "https://example.com/app-setup.exe",
                "sha256": "{}",
                "files": [
                    {{"path": "llama/llama-server.exe", "sha256": "{}", "url": "https://example.com/llama/llama-server.exe"}}
                ]
            }}"#,
            HEX64.to_uppercase(),
            HEX64
        );
        let m = parse_update_manifest(&json, "0.3.0").expect("应能解析合法清单");
        assert_eq!(m.current_version, "0.3.0");
        assert_eq!(m.latest_version, "0.4.0");
        assert!(m.has_update);
        assert_eq!(m.notes, "修复若干问题");
        assert_eq!(m.url, "https://example.com/app-setup.exe");
        assert_eq!(m.sha256, HEX64, "sha256 应规范化为小写");
        assert_eq!(m.files.len(), 1);
        assert_eq!(m.files[0].path, "llama/llama-server.exe");
    }

    #[test]
    fn parse_manifest_same_or_older_version_has_no_update() {
        let json = format!(
            r#"{{"version": "0.3.0", "url": "https://example.com/a.exe", "sha256": "{HEX64}"}}"#
        );
        let same = parse_update_manifest(&json, "0.3.0").expect("合法清单");
        assert!(!same.has_update);
        assert_eq!(same.notes, "");
        assert!(same.files.is_empty());

        let older = parse_update_manifest(&json, "0.10.0").expect("合法清单");
        assert!(!older.has_update);
    }

    #[test]
    fn parse_manifest_rejects_missing_or_empty_version() {
        let json = format!(r#"{{"url": "https://example.com/a.exe", "sha256": "{HEX64}"}}"#);
        assert!(parse_update_manifest(&json, "0.3.0").is_err());

        let empty = format!(
            r#"{{"version": "   ", "url": "https://example.com/a.exe", "sha256": "{HEX64}"}}"#
        );
        assert!(parse_update_manifest(&empty, "0.3.0").is_err());
    }

    #[test]
    fn parse_manifest_rejects_bad_url() {
        let ftp = format!(
            r#"{{"version": "0.4.0", "url": "ftp://example.com/a.exe", "sha256": "{HEX64}"}}"#
        );
        assert!(parse_update_manifest(&ftp, "0.3.0").is_err());
        let missing = format!(r#"{{"version": "0.4.0", "sha256": "{HEX64}"}}"#);
        assert!(parse_update_manifest(&missing, "0.3.0").is_err());
    }

    #[test]
    fn parse_manifest_rejects_bad_sha256() {
        let short = r#"{"version": "0.4.0", "url": "http://example.com/a.exe", "sha256": "abc"}"#;
        assert!(parse_update_manifest(short, "0.3.0").is_err());
        let non_hex = format!(
            r#"{{"version": "0.4.0", "url": "http://example.com/a.exe", "sha256": "{}"}}"#,
            "z".repeat(64)
        );
        assert!(parse_update_manifest(&non_hex, "0.3.0").is_err());
    }

    #[test]
    fn parse_manifest_rejects_bad_files() {
        let base = format!(
            r#"{{"version": "0.4.0", "url": "https://example.com/a.exe", "sha256": "{HEX64}", "files": [{{"path": "{path}", "sha256": "{sha}", "url": "{url}"}}]}}"#,
            path = "../evil.exe",
            sha = HEX64,
            url = "https://example.com/evil.exe"
        );
        assert!(
            parse_update_manifest(&base, "0.3.0").is_err(),
            "路径穿越应拒绝"
        );

        let bad_sha = format!(
            r#"{{"version": "0.4.0", "url": "https://example.com/a.exe", "sha256": "{HEX64}", "files": [{{"path": "assets/a.png", "sha256": "bad", "url": "https://example.com/a.png"}}]}}"#
        );
        assert!(parse_update_manifest(&bad_sha, "0.3.0").is_err());

        let bad_url = format!(
            r#"{{"version": "0.4.0", "url": "https://example.com/a.exe", "sha256": "{HEX64}", "files": [{{"path": "assets/a.png", "sha256": "{HEX64}", "url": "file:///c:/a.png"}}]}}"#
        );
        assert!(parse_update_manifest(&bad_url, "0.3.0").is_err());

        let missing_path = format!(
            r#"{{"version": "0.4.0", "url": "https://example.com/a.exe", "sha256": "{HEX64}", "files": [{{"sha256": "{HEX64}", "url": "https://example.com/a.png"}}]}}"#
        );
        assert!(parse_update_manifest(&missing_path, "0.3.0").is_err());
    }

    #[test]
    fn parse_manifest_rejects_non_object_json() {
        assert!(parse_update_manifest("[]", "0.3.0").is_err());
        assert!(parse_update_manifest("not json", "0.3.0").is_err());
    }

    // ── 路径 / 名称 / URL 校验 ──

    #[test]
    fn is_safe_rel_path_accepts_normal_paths() {
        assert!(is_safe_rel_path("assets/a.png"));
        assert!(is_safe_rel_path("llama/llama-server.exe"));
        assert!(is_safe_rel_path("a-b_c.d/e"));
        assert!(is_safe_rel_path("file.bin"));
    }

    #[test]
    fn is_safe_rel_path_rejects_traversal_and_absolute() {
        for bad in [
            "",
            "../a",
            "a/../b",
            "/abs/path",
            "C:/windows/x",
            "a\\b",
            "a//b",
            "a/",
            "./a",
            "a/b/",
            "a:b",
            "a/..",
        ] {
            assert!(!is_safe_rel_path(bad), "应拒绝非法路径: {bad:?}");
        }
    }

    #[test]
    fn is_hex64_checks_length_and_characters() {
        assert!(is_hex64(HEX64));
        assert!(is_hex64(&HEX64.to_uppercase()));
        assert!(!is_hex64(&HEX64[..63]));
        assert!(!is_hex64(&format!("{HEX64}a")));
        assert!(!is_hex64(&"g".repeat(64)));
        assert!(!is_hex64(""));
    }

    #[test]
    fn safe_dest_name_enforces_regex_and_blocks_dots() {
        assert!(safe_dest_name("My-Chat_0.4.0_x64-setup.exe"));
        assert!(safe_dest_name("a"));
        assert!(!safe_dest_name(""));
        assert!(!safe_dest_name("a/b"));
        assert!(!safe_dest_name("a\\b"));
        assert!(!safe_dest_name("a b"));
        assert!(!safe_dest_name(".."));
        assert!(!safe_dest_name("."));
        assert!(!safe_dest_name(&"a".repeat(81)));
        assert!(safe_dest_name(&"a".repeat(80)));
    }

    #[test]
    fn is_http_url_accepts_and_rejects() {
        assert!(is_http_url("http://example.com/a.json"));
        assert!(is_http_url("https://example.com/a.json"));
        assert!(!is_http_url("ftp://example.com/a"));
        assert!(!is_http_url("file:///c:/a"));
        assert!(!is_http_url("http://"));
        assert!(!is_http_url("https:///path"));
        assert!(!is_http_url(""));
        assert!(!is_http_url("https://exa mple.com"));
    }

    // ── SHA-256 ──

    #[test]
    fn sha256_reader_matches_known_vector() {
        let got = sha256_reader(Cursor::new(b"abc")).expect("计算哈希");
        assert_eq!(got, SHA_ABC);
    }

    #[test]
    fn sha256_file_streams_matches_reader() {
        let dir = temp_dir("sha-file");
        let path = dir.join("data.bin");
        std::fs::write(&path, b"abc").expect("写测试文件");
        assert_eq!(sha256_file(&path).expect("哈希文件"), SHA_ABC);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── 日志尾部 ──

    #[test]
    fn tail_from_bytes_skips_first_partial_line() {
        let buf = b"garbage-tail\nline1\nline2\n";
        assert_eq!(tail_from_bytes(buf, true), "line1\nline2\n");
        assert_eq!(tail_from_bytes(buf, false), "garbage-tail\nline1\nline2\n");
    }

    #[test]
    fn tail_from_bytes_without_newline_returns_whole_buffer() {
        assert_eq!(tail_from_bytes(b"no newline here", true), "no newline here");
        assert_eq!(tail_from_bytes(b"", true), "");
    }

    #[test]
    fn tail_from_bytes_is_lossy_for_invalid_utf8() {
        let buf = [0xff, 0xfe, b'\n', b'o', b'k'];
        assert_eq!(tail_from_bytes(&buf, true), "ok");
        assert!(tail_from_bytes(&buf[..2], false).contains('\u{FFFD}'));
    }

    #[test]
    fn read_log_tail_rejects_other_files() {
        let dir = temp_dir("log-reject");
        let err = read_log_tail_in(&dir, "other.log", None).expect_err("只允许 chat_errors.log");
        assert!(err.contains("chat_errors.log"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_log_tail_missing_file_is_empty_string() {
        let dir = temp_dir("log-missing");
        assert_eq!(
            read_log_tail_in(&dir, "chat_errors.log", None).expect("缺失返回空串"),
            ""
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_log_tail_reads_whole_small_file() {
        let dir = temp_dir("log-small");
        std::fs::write(dir.join("chat_errors.log"), "line1\nline2\n").expect("写日志");
        assert_eq!(
            read_log_tail_in(&dir, "chat_errors.log", Some(100)).expect("读取"),
            "line1\nline2\n",
            "未截断时应返回完整文件内容"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_log_tail_truncates_and_starts_after_newline() {
        use std::fmt::Write as _;
        let dir = temp_dir("log-tail");
        let mut content = String::from("HEAD\n");
        for i in 0..2000 {
            let _ = writeln!(content, "line-{i:04}");
        }
        content.push_str("TAIL-MARKER\n");
        std::fs::write(dir.join("chat_errors.log"), &content).expect("写日志");

        let got = read_log_tail_in(&dir, "chat_errors.log", Some(4096)).expect("读取尾部");
        assert!(got.len() <= 4096, "尾部大小不应超过上限: {}", got.len());
        assert!(!got.starts_with("HEAD"), "截断时应丢弃首个不完整行");
        assert!(
            got.ends_with("TAIL-MARKER\n"),
            "应包含文件末尾内容: {got:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── 目录体积 ──

    #[test]
    fn dir_size_limited_sums_nested_files() {
        let dir = temp_dir("size");
        std::fs::write(dir.join("a.bin"), vec![0u8; 100]).expect("写文件");
        std::fs::create_dir_all(dir.join("sub/deep")).expect("建目录");
        std::fs::write(dir.join("sub/b.bin"), vec![0u8; 200]).expect("写文件");
        std::fs::write(dir.join("sub/deep/c.bin"), vec![0u8; 300]).expect("写文件");
        assert_eq!(dir_size_limited(&dir, MAX_DIR_DEPTH), 600);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dir_size_limited_respects_depth_limit() {
        let dir = temp_dir("depth");
        std::fs::write(dir.join("top.bin"), vec![0u8; 10]).expect("写文件");
        std::fs::create_dir_all(dir.join("sub")).expect("建目录");
        std::fs::write(dir.join("sub/child.bin"), vec![0u8; 20]).expect("写文件");
        assert_eq!(dir_size_limited(&dir, 0), 0, "depth 0 不进入目录");
        assert_eq!(dir_size_limited(&dir, 1), 10, "depth 1 只算顶层文件");
        assert_eq!(dir_size_limited(&dir, 2), 30);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dir_size_limited_missing_path_is_zero() {
        assert_eq!(
            dir_size_limited(Path::new("Z:/definitely/not/exist/my-chat"), 8),
            0
        );
    }

    // ── 组件探测 ──

    #[test]
    fn component_probe_detects_bundled_installed_and_missing() {
        let root = temp_dir("probe");
        let app_data = root.join("app_data");
        let resource = root.join("resource");
        std::fs::create_dir_all(&app_data).expect("建 app_data");
        std::fs::create_dir_all(&resource).expect("建 resource");

        let missing = component_probe("llama", &app_data, &resource);
        assert!(!missing.installed);
        assert!(missing.path.is_none());
        assert_eq!(missing.bytes, 0);
        assert!(!missing.bundled);

        // app_data/components/llama 存在 → installed，bundled=false
        let comp_dir = app_data.join("components/llama");
        std::fs::create_dir_all(&comp_dir).expect("建组件目录");
        std::fs::write(comp_dir.join("llama-server.exe"), vec![1u8; 50]).expect("写 exe");
        std::fs::write(comp_dir.join("llama.dll"), vec![2u8; 70]).expect("写 dll");
        let installed = component_probe("llama", &app_data, &resource);
        assert!(installed.installed);
        assert!(!installed.bundled);
        assert_eq!(installed.bytes, 120);
        assert!(installed
            .path
            .as_deref()
            .is_some_and(|p| p.ends_with("llama-server.exe")));

        // resource_dir/resources/llama 存在 → bundled=true 且优先
        let res_dir = resource.join("resources/llama");
        std::fs::create_dir_all(&res_dir).expect("建资源目录");
        std::fs::write(res_dir.join("llama-server.exe"), vec![3u8; 9]).expect("写 bundled exe");
        let bundled = component_probe("llama", &app_data, &resource);
        assert!(bundled.installed);
        assert!(bundled.bundled);
        assert_eq!(bundled.bytes, 9);
        assert!(bundled
            .path
            .as_deref()
            .is_some_and(|p| p.starts_with(&resource.to_string_lossy().into_owned())));

        // sdcpp / whisper 未安装
        assert!(!component_probe("sdcpp", &app_data, &resource).installed);
        assert!(!component_probe("whisper", &app_data, &resource).installed);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn component_probe_ocr_data_requires_nonempty_file() {
        let root = temp_dir("probe-ocr");
        let app_data = root.join("app");
        let resource = root.join("res");
        std::fs::create_dir_all(&app_data).expect("建目录");
        std::fs::create_dir_all(&resource).expect("建目录");

        assert!(!component_probe("ocr-data", &app_data, &resource).installed);

        let tess = app_data.join("components/tessdata");
        std::fs::create_dir_all(&tess).expect("建 tessdata");
        std::fs::write(tess.join("chi_sim.traineddata.gz"), b"").expect("写空文件");
        assert!(
            !component_probe("ocr-data", &app_data, &resource).installed,
            "0 字节文件不算已安装"
        );

        std::fs::write(tess.join("chi_sim.traineddata.gz"), vec![7u8; 321]).expect("写数据");
        let ok = component_probe("ocr-data", &app_data, &resource);
        assert!(ok.installed);
        assert!(!ok.bundled);
        assert_eq!(ok.bytes, 321);
        assert!(ok
            .path
            .as_deref()
            .is_some_and(|p| p.ends_with("chi_sim.traineddata.gz")));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn components_status_json_has_fixed_order_and_camel_case() {
        let root = temp_dir("status-json");
        let app_data = root.join("app");
        let resource = root.join("res");
        std::fs::create_dir_all(&app_data).expect("建目录");
        std::fs::create_dir_all(&resource).expect("建目录");
        let json = components_status_json(&app_data, &resource).expect("序列化");
        let value: serde_json::Value = serde_json::from_str(&json).expect("解析 JSON");
        let arr = value.as_array().expect("应为数组");
        let ids: Vec<&str> = arr
            .iter()
            .filter_map(|v| v.get("id").and_then(serde_json::Value::as_str))
            .collect();
        assert_eq!(ids, vec!["llama", "sdcpp", "whisper", "ocr-data"]);
        assert!(arr[0].get("installed").is_some());
        assert!(arr[0].get("bundled").is_some());
        assert!(arr[0].get("path").is_some());
        assert!(arr[0].get("bytes").is_some());
        let _ = std::fs::remove_dir_all(&root);
    }

    // ── 安装包路径校验 ──

    #[test]
    fn validate_installer_path_accepts_exe_and_msi_inside_updates() {
        let root = temp_dir("installer-ok");
        let updates = root.join("updates");
        std::fs::create_dir_all(&updates).expect("建 updates");
        let exe = updates.join("setup.exe");
        let msi = updates.join("setup.MSI");
        std::fs::write(&exe, b"x").expect("写 exe");
        std::fs::write(&msi, b"x").expect("写 msi");

        let ok_exe = validate_installer_path(&exe.to_string_lossy(), &updates).expect("exe 合法");
        assert!(ok_exe.ends_with("setup.exe"));
        let ok_msi = validate_installer_path(&msi.to_string_lossy(), &updates).expect("msi 合法");
        assert!(ok_msi.ends_with("setup.MSI"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_installer_path_rejects_outside_and_bad_extension() {
        let root = temp_dir("installer-bad");
        let updates = root.join("updates");
        std::fs::create_dir_all(&updates).expect("建 updates");
        let outside = root.join("evil.exe");
        std::fs::write(&outside, b"x").expect("写 outside");
        let bad_ext = updates.join("notes.txt");
        std::fs::write(&bad_ext, b"x").expect("写 txt");

        assert!(validate_installer_path(&outside.to_string_lossy(), &updates).is_err());
        assert!(validate_installer_path(&bad_ext.to_string_lossy(), &updates).is_err());
        assert!(
            validate_installer_path(&updates.join("missing.exe").to_string_lossy(), &updates)
                .is_err()
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    // ── zip 解压安全 ──

    #[test]
    fn extract_zip_safe_extracts_normal_entries() {
        let root = temp_dir("zip-ok");
        let zip_path = root.join("pkg.zip");
        write_zip(
            &zip_path,
            &[
                ("llama-server.exe", b"exe-data"),
                ("sub/extra.dll", b"dll-data"),
            ],
        );
        let dest = root.join("out");
        extract_zip_safe(&zip_path, &dest).expect("应正常解压");
        assert_eq!(
            std::fs::read(dest.join("llama-server.exe")).expect("读"),
            b"exe-data"
        );
        assert_eq!(
            std::fs::read(dest.join("sub/extra.dll")).expect("读"),
            b"dll-data"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn extract_zip_safe_rejects_zip_slip_and_cleans_up() {
        let root = temp_dir("zip-slip");
        let zip_path = root.join("evil.zip");
        write_zip(&zip_path, &[("good.txt", b"ok"), ("../evil.txt", b"pwned")]);
        let dest = root.join("out");
        let err = extract_zip_safe(&zip_path, &dest).expect_err("路径穿越必须拒绝");
        assert!(err.contains("zip-slip"), "{err}");
        assert!(!root.join("evil.txt").exists(), "不得写出目标目录之外");
        assert!(
            !dest.join("good.txt").exists(),
            "解压失败后应清理已写出的文件"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn extract_zip_safe_rejects_backslash_and_absolute_names() {
        let root = temp_dir("zip-abs");
        let dest = root.join("out");
        for bad in ["/abs.txt", "a\\b.txt", "C:/x.txt"] {
            let zip_path = root.join("bad.zip");
            write_zip(&zip_path, &[(bad, b"x")]);
            assert!(
                extract_zip_safe(&zip_path, &dest).is_err(),
                "应拒绝 zip 条目 {bad:?}"
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn url_helpers_parse_zip_and_filename() {
        assert!(url_path_ends_with_zip(
            "https://example.com/llama-bin.zip?download=1"
        ));
        assert!(!url_path_ends_with_zip("https://example.com/llama.exe"));
        assert_eq!(
            url_file_name("https://example.com/path/whisper-cli.exe?x=1#frag").as_deref(),
            Some("whisper-cli.exe")
        );
        assert_eq!(url_file_name("https://example.com/path/").as_deref(), None);
        assert_eq!(
            url_file_name("https://example.com/a b%20c.exe").as_deref(),
            Some("ab20c.exe")
        );
    }

    // ── 安装包启动命令（P3-3）──

    #[test]
    fn installer_command_exe_and_msi() {
        let exe = Path::new(r"C:\updates\setup.exe");
        let (program, args) = installer_command(exe);
        assert_eq!(program, r"C:\updates\setup.exe");
        assert!(args.is_empty(), "exe 应直接启动，无额外参数");

        let msi = Path::new(r"C:\updates\My Chat Setup.msi");
        let (program, args) = installer_command(msi);
        assert_eq!(program, "msiexec.exe");
        assert_eq!(
            args,
            vec![
                r"/i".to_string(),
                r"C:\updates\My Chat Setup.msi".to_string()
            ]
        );

        let upper = Path::new(r"C:\updates\SETUP.MSI");
        let (program, args) = installer_command(upper);
        assert_eq!(program, "msiexec.exe");
        assert_eq!(args.len(), 2);
        assert_eq!(args[0], "/i");
        assert!(args[1].ends_with("SETUP.MSI"), "{args:?}");
    }

    // ── 临时文件唯一名 / .tmp 分离（P3-6、P3-11）──

    #[test]
    fn component_part_path_uses_unique_tmp_name() {
        assert_eq!(
            unique_part_file_name("ocr-data", 1234, 99, 7),
            "ocr-data-1234-99-7.part"
        );
        let components = Path::new(r"C:\app\components");
        let tmp = component_tmp_dir(components);
        assert_eq!(tmp, components.join(".tmp"));

        let a = component_part_path(components, "ocr-data");
        let b = component_part_path(components, "ocr-data");
        assert_eq!(a.parent(), Some(tmp.as_path()));
        let name = a
            .file_name()
            .expect("文件名")
            .to_string_lossy()
            .into_owned();
        assert!(name.starts_with("ocr-data-"), "{name}");
        assert_eq!(
            a.extension().and_then(|e| e.to_str()),
            Some("part"),
            "{name}"
        );
        assert!(name.contains(&std::process::id().to_string()), "{name}");
        assert_ne!(a, b, "并发调用应得到不同临时路径");
        assert!(
            !a.starts_with(components.join("ocr-data")),
            "临时文件不得位于解压目标目录内"
        );
        assert!(
            !a.starts_with(components.join("llama")),
            "临时文件不得位于任何组件目标目录内"
        );
    }

    #[test]
    fn cleanup_part_file_removes_file_and_empty_tmp_dir() {
        let root = temp_dir("part-cleanup");
        let components = root.join("components");
        let tmp = component_tmp_dir(&components);
        std::fs::create_dir_all(&tmp).expect("建 .tmp");
        let part = component_part_path(&components, "llama");
        std::fs::write(&part, b"x").expect("写临时文件");
        cleanup_part_file(&part);
        assert!(!part.exists(), "临时文件应清理");
        assert!(!tmp.exists(), "空的 .tmp 目录应一并清理");

        // 另一路安装仍占用 .tmp 时：只删自己的文件，目录与别人的文件保留
        std::fs::create_dir_all(&tmp).expect("重建 .tmp");
        let other = component_part_path(&components, "sdcpp");
        let mine = component_part_path(&components, "llama");
        std::fs::write(&other, b"o").expect("写 other");
        std::fs::write(&mine, b"m").expect("写 mine");
        cleanup_part_file(&mine);
        assert!(!mine.exists());
        assert!(other.exists(), "不得删除别人的临时文件");
        assert!(tmp.exists(), "非空 .tmp 应保留");
        cleanup_part_file(&other);
        assert!(!tmp.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn extract_zip_allows_download_part_entry_when_tmp_part_is_separate() {
        let root = temp_dir("zip-part-entry");
        let components = root.join("components");
        let tmp = component_tmp_dir(&components);
        std::fs::create_dir_all(&tmp).expect("建 .tmp");
        let part = component_part_path(&components, "llama");
        write_zip(
            &part,
            &[("download.part", b"from-zip"), ("llama-server.exe", b"exe")],
        );
        let dest = components.join("llama");
        extract_zip_safe(&part, &dest).expect("zip 内含 download.part 条目应正常解压");
        assert_eq!(
            std::fs::read(dest.join("download.part")).expect("读条目"),
            b"from-zip"
        );
        assert_eq!(
            std::fs::read(dest.join("llama-server.exe")).expect("读 exe"),
            b"exe"
        );
        assert!(part.exists(), "解压过程不得覆盖或删除 .tmp 下的临时 zip");
        cleanup_part_file(&part);
        assert!(!tmp.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn install_guard_blocks_same_component_and_releases_on_drop() {
        let idx = component_index("ocr-data").expect("ocr-data 应存在");
        assert!(component_index("unknown").is_none());
        {
            let guard = InstallGuard::acquire(idx).expect("首次占用应成功");
            let err = InstallGuard::acquire(idx).expect_err("同组件重复占用应被拒绝");
            assert!(err.contains("正在安装中"), "{err}");
            let other = component_index("llama").expect("llama 应存在");
            let _other_guard = InstallGuard::acquire(other).expect("不同组件可并行");
            drop(guard);
            let again = InstallGuard::acquire(idx).expect("释放后应可再次占用");
            drop(again);
        }
        let final_guard = InstallGuard::acquire(idx).expect("最终应已释放");
        drop(final_guard);
    }
}
