//! `WebDAV` 上传 / 远端列表 / 下载恢复：安全校验、目录扫描与流式传输。

use super::common::{
    app_data_dir, unix_millis, BACKUP_PREFIX, MAX_SINGLE_FILE_BYTES, MAX_UPLOAD_BYTES,
};
use super::restore::schedule_restore_at;
use super::validate::validate_backup_dir;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

/// 校验 `WebDAV` 端点（RS-18）。
///
/// Basic 认证会把用户名/密码以 base64 明文随每个请求发出去；只有 HTTPS 才能
/// 保证这段凭据不被同网段的人抓包。因此非 `https://` 一律拒绝，**不做**
/// “http 也能用”的兼容。返回去掉尾部 `/` 的基址。
fn validate_webdav_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if !trimmed.to_ascii_lowercase().starts_with("https://") {
        return Err("拒绝上传：WebDAV 地址必须是 https://（Basic 认证不能走明文）".to_string());
    }
    let host = &trimmed["https://".len()..];
    if host.is_empty() || host.starts_with('/') {
        return Err("WebDAV 地址缺少主机名".to_string());
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

/// 上传前总量校验（RS-18）：超过 2 GiB 直接中止，避免把整盘数据灌进云端。
fn check_upload_size(total: u64) -> Result<(), String> {
    if total > MAX_UPLOAD_BYTES {
        return Err(format!(
            "备份总大小 {:.1} MB 超过上限 2 GiB，已中止上传",
            total as f64 / 1_048_576.0
        ));
    }
    Ok(())
}

/// 单文件上限（T-049）：与总量上限分别限制。
fn check_single_file_size(size: u64, name: &str) -> Result<(), String> {
    if size > MAX_SINGLE_FILE_BYTES {
        return Err(format!(
            "文件 {name} 大小 {:.1} MB 超过单文件上限 1 GiB，已中止上传",
            size as f64 / 1_048_576.0
        ));
    }
    Ok(())
}

/// 上传目标必须是本应用生成的备份目录（T-048）。
///
/// 复用恢复校验：目录名必须 `my-chat-backup-` 开头且含数据库标记。否则用户
/// 可能把 `%APPDATA%/com.my-chat`、`~/.ssh` 等任意目录整个推到云端。
fn validate_upload_root(root: &Path, app_data: &Path) -> Result<PathBuf, String> {
    validate_backup_dir(root, app_data).map_err(|e| format!("拒绝上传：{e}"))
}

/// 把 `rel`（`/` 分隔）按路径段做 percent-encode，保留段间 `/`。
///
/// 文件名里的 `?`、`#`、空格、非 ASCII 不编码会被 URL 解析成 query/fragment
/// 或产生非法请求行，PUT 会落到错误路径（T-048）。
fn encode_rel_path(rel: &str) -> String {
    rel.split('/')
        .map(|segment| {
            let mut out = String::with_capacity(segment.len());
            for b in segment.bytes() {
                match b {
                    b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                        out.push(char::from(b));
                    }
                    _ => {
                        const HEX: &[u8; 16] = b"0123456789ABCDEF";
                        out.push('%');
                        out.push(char::from(HEX[usize::from(b >> 4)]));
                        out.push(char::from(HEX[usize::from(b & 0x0F)]));
                    }
                }
            }
            out
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// 构造流式上传 body（T-049）。
///
/// 旧实现 `std::fs::read` 把整份文件读进内存再交给 reqwest：2 GiB 上限下
/// 单文件就可能吃掉 2 GiB RAM。这里返回按 64 KiB 块读取的流，峰值内存与文件
/// 大小无关。同时给出真实文件长度，供单文件上限校验。
fn stream_file_body(path: &Path) -> Result<(reqwest::Body, u64), String> {
    use tokio::io::AsyncReadExt;

    let file =
        std::fs::File::open(path).map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
    let len = file
        .metadata()
        .map_err(|e| format!("读取 {} 元数据失败: {e}", path.display()))?
        .len();
    let file = tokio::fs::File::from_std(file);
    let stream = futures::stream::try_unfold(file, |mut file| async move {
        let mut buf = vec![0u8; 64 * 1024];
        let n = file.read(&mut buf).await?;
        if n == 0 {
            Ok::<_, std::io::Error>(None)
        } else {
            buf.truncate(n);
            Ok::<_, std::io::Error>(Some((buf, file)))
        }
    });
    Ok((reqwest::Body::wrap_stream(stream), len))
}

/// Upload a backup (directory) to a `WebDAV` server: each file inside is PUT to
/// `url/<relative-path>` with basic auth. Files in a folder root are put at the
/// URL root; subdirectories are created implicitly by many servers, but if the
/// server requires them we create them via MKCOL first (best-effort).
///
/// 安全与并发约束（RS-16 / RS-18 / T-048 / T-049）：
/// - 只允许 https（Basic 认证不落明文）；
/// - 上传目录必须是本应用生成的备份（`my-chat-backup-` + 数据库标记），
///   `.ssh`、应用数据目录等任意目录一律拒绝；
/// - 相对路径按段 percent-encode，文件名含 `?`/`#`/空格时仍 PUT 到正确路径；
/// - 递归列目录 / stat 是同步 IO，全部放进 `spawn_blocking`，不阻塞 runtime；
/// - 总字节数 > 2 GiB 中止，单文件 > 1 GiB 中止；
/// - 文件内容用流式 body 发送，峰值内存与文件大小无关；
/// - 使用 `crate::net::upload_client()`（10s 建连 / **无总超时** / 不跟随重定向）：
///   2 GiB 单文件 PUT 可能超过 120s，不能被 `client()` 的总超时切断。
#[tauri::command]
pub async fn webdav_upload(
    url: String,
    username: String,
    password: String,
    file_path: String,
) -> Result<(), String> {
    let base = validate_webdav_url(&url)?;
    // 只接受本应用生成的备份目录：这是内容物（API key、聊天记录）离开本机前的
    // 最后一道闸门。
    let root = validate_upload_root(&PathBuf::from(&file_path), &app_data_dir())?;
    let client = crate::net::upload_client();

    // 递归列目录 + stat 是同步 IO，挪出 async 线程（RS-16）。
    let (files, total) = tauri::async_runtime::spawn_blocking(move || {
        let mut files: Vec<(PathBuf, String)> = Vec::new();
        let total = collect_files(&root, &root, &mut files)?;
        Ok::<_, String>((files, total))
    })
    .await
    .map_err(|e| format!("扫描备份目录线程错误: {e}"))??;

    if files.is_empty() {
        return Err("备份目录为空".to_string());
    }
    check_upload_size(total)?;

    // Ensure the base directory exists (MKCOL is idempotent-ish; ignore 405/existing)
    let _ = client
        .request(
            reqwest::Method::from_bytes(b"MKCOL").map_err(|e| e.to_string())?,
            &base,
        )
        .basic_auth(&username, Some(&password))
        .send()
        .await;

    for (abs, rel) in files {
        // 流式 body：不在内存里拼整份文件（T-049）。
        let (body, len) = stream_file_body(&abs)?;
        check_single_file_size(len, &rel)?;
        let target = format!("{base}/{}", encode_rel_path(&rel));
        let resp = client
            .put(&target)
            .basic_auth(&username, Some(&password))
            .header("Content-Type", "application/octet-stream")
            .body(body)
            .send()
            .await
            .map_err(|e| format!("上传 {rel} 失败: {e}"))?;
        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("上传 {rel} 失败 HTTP {status}: {text}"));
        }
    }
    Ok(())
}

/// 递归收集普通文件，返回 `(相对路径, 大小)` 并累计总字节数。
///
/// 用 `DirEntry::file_type()` 而不是 `Path::is_dir()`：后者会跟随符号链接 /
/// 目录联接，备份目录里一旦有指回上层的联接就会无限递归。非普通文件
/// （符号链接、设备文件）直接跳过。
fn collect_files(dir: &Path, root: &Path, out: &mut Vec<(PathBuf, String)>) -> Result<u64, String> {
    let mut total = 0u64;
    for entry in std::fs::read_dir(dir).map_err(|e| format!("扫描 {} 失败: {e}", dir.display()))?
    {
        let entry = entry.map_err(|e| format!("读取目录项失败: {e}"))?;
        let ty = entry
            .file_type()
            .map_err(|e| format!("读取文件类型失败: {e}"))?;
        let p = entry.path();
        if ty.is_dir() {
            total += collect_files(&p, root, out)?;
        } else if ty.is_file() {
            let size = entry
                .metadata()
                .map_err(|e| format!("读取 {} 元数据失败: {e}", p.display()))?
                .len();
            let rel = p
                .strip_prefix(root)
                .map_err(|e| format!("计算相对路径失败: {e}"))?
                .to_string_lossy()
                .replace('\\', "/");
            // 单文件与总量分别限制（T-049）：超大文件在扫描阶段就拒绝，
            // 不等到 PUT 开始。
            check_single_file_size(size, &rel)?;
            total += size;
            out.push((p, rel));
        }
    }
    Ok(total)
}

// ══════════════════════════════════════════════════════════
// 远端列表与下载恢复
// ══════════════════════════════════════════════════════════
//
// 契约（冻结）：
//   webdav_list() -> Vec<{name, size, modified}>
//   webdav_download(name) -> ()
//
// 两个命令都不收配置参数，所以地址/账号/密码从设置里读：
//   webdav_url / webdav_username / webdav_password
// `webdav_password` 以 `_password` 结尾，db::settings 会自动走 DPAPI 加密落库。
//
// 恢复语义：现有 `webdav_upload` 把**备份目录里的文件平铺**到 WebDAV 根目录。
// 因此：
//   · 点一个普通文件 → 说明整份备份就在该目录，拉取同级全部文件拼成一份备份；
//   · 点一个目录（别的工具/手工上传的备份文件夹）→ 递归拉取该目录。
// 下载到应用数据目录的**父目录**（`my-chat-backup-webdav-<ms>`），校验备份
// 结构后按现有恢复流程写 marker，下次启动完成覆盖。半成品下载会被删除，
// 不会让用户把一份缺数据库的目录当成备份恢复。

/// 设置键：WebDAV 服务地址（必须 https）。
const SETTING_WEBDAV_URL: &str = "webdav_url";
/// 设置键：Basic 认证用户名。
const SETTING_WEBDAV_USERNAME: &str = "webdav_username";
/// 设置键：Basic 认证密码（`db::settings` 按敏感键加密）。
const SETTING_WEBDAV_PASSWORD: &str = "webdav_password";

/// PROPFIND 请求体：只要列出恢复所需的最小字段。
const PROPFIND_BODY: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:displayname/>
    <d:getcontentlength/>
    <d:getlastmodified/>
    <d:resourcetype/>
  </d:prop>
</d:propfind>"#;

/// 单次恢复最多下载多少个文件 / 多深的目录。正常备份远低于这两个上限，
/// 它们只用来给异常远端（恶意或配置错）兜底。
const MAX_REMOTE_FILES: usize = 5_000;
const MAX_REMOTE_DEPTH: usize = 16;

/// 前端可见的远端条目。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WebdavEntry {
    pub name: String,
    pub size: i64,
    pub modified: String,
}

/// 解析中间态：比 [`WebdavEntry`] 多带 `is_dir` 与服务器相对路径，
/// 供下载时判断「拉整个目录」还是「拉同级文件拼备份」。
#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedEntry {
    name: String,
    size: i64,
    modified: String,
    is_dir: bool,
    rel_path: String,
}

struct WebdavConfig {
    base: String,
    username: String,
    password: String,
}

/// 取一个配置项：调用方显式传了就用（哪怕是空串，语义由调用方负责），
/// 没传就退回设置里持久化的值。
fn pick(given: Option<String>, setting_key: &str) -> String {
    match given {
        Some(value) => value,
        None => crate::db::settings::get_setting(setting_key).unwrap_or_default(),
    }
}

/// 解析连接配置。
///
/// 契约里的命令是 `webdav_list()` / `webdav_download(name)`，连接信息本应从
/// 设置里读；但当前设置页把账号密码做成「仅会话内保留」，于是前端 wrapper
/// 会把 url/username/password 作为**可选**参数一并传进来。这里同时支持两种
/// 调用方式：传了就优先用传入值，没传就回退到设置键。零参调用完全兼容。
fn resolve_config(
    url: Option<String>,
    username: Option<String>,
    password: Option<String>,
) -> Result<WebdavConfig, String> {
    let raw_url = pick(url, SETTING_WEBDAV_URL);
    let base = validate_webdav_url(&raw_url)
        .map_err(|e| format!("{e}（请填写 WebDAV 地址，或在设置中保存 {SETTING_WEBDAV_URL}）"))?;
    let username = pick(username, SETTING_WEBDAV_USERNAME).trim().to_string();
    if username.is_empty() {
        return Err(format!(
            "WebDAV 账号未配置：请在设置中填写账号（或保存 {SETTING_WEBDAV_USERNAME}）"
        ));
    }
    let password = pick(password, SETTING_WEBDAV_PASSWORD);
    Ok(WebdavConfig {
        base,
        username,
        password,
    })
}

/// 列远端根目录（PROPFIND Depth: 1），目录自身不出现在结果里。
#[tauri::command]
pub async fn webdav_list(
    url: Option<String>,
    username: Option<String>,
    password: Option<String>,
) -> Result<Vec<WebdavEntry>, String> {
    let cfg = resolve_config(url, username, password)?;
    let base_url = directory_url(&cfg.base);
    let xml = propfind(&cfg, &base_url, "1").await?;
    let entries = parse_propfind(&xml, &url_path(&cfg.base))?;
    Ok(entries.into_iter().map(WebdavEntry::from).collect())
}

/// 下载远端条目并安排恢复（重启后生效，与 `restore_backup` 语义一致）。
#[tauri::command]
pub async fn webdav_download(
    name: String,
    url: Option<String>,
    username: Option<String>,
    password: Option<String>,
) -> Result<(), String> {
    let name = sanitize_remote_name(&name)?;
    let cfg = resolve_config(url, username, password)?;
    let base_url = directory_url(&cfg.base);
    let base_path = url_path(&cfg.base);

    // 先确认真实存在，同时拿到 is_dir：名字来自前端点击，但仍按服务端
    // 返回的 href 决定行为，避免伪造 `name` 把下载引到别的路径。
    let xml = propfind(&cfg, &base_url, "1").await?;
    let entries = parse_propfind(&xml, &base_path)?;
    let target = entries
        .iter()
        .find(|e| e.name == name)
        .ok_or_else(|| format!("远端目录中找不到「{name}」"))?;

    let app_data = app_data_dir();
    let parent = app_data
        .parent()
        .ok_or_else(|| format!("应用数据目录没有父目录: {}", app_data.display()))?;
    let staging = unique_staging_dir(parent);
    std::fs::create_dir(&staging).map_err(|e| {
        format!(
            "创建下载暂存目录失败（可能已有同名目录）: {} ({e})",
            staging.display()
        )
    })?;

    let start = if target.is_dir {
        RemoteDir {
            url: format!("{}{}/", base_url, encode_rel_path(&target.rel_path)),
            path: join_url_path(&base_path, &target.rel_path),
            local: PathBuf::new(),
            depth: 0,
        }
    } else {
        // 上传把备份内容平铺在根目录：单个文件只是其中一件，恢复必须
        // 把同目录的所有文件一起拉下来。
        RemoteDir {
            url: base_url,
            path: base_path,
            local: PathBuf::new(),
            depth: 0,
        }
    };

    if let Err(e) = download_tree(&cfg, start, &staging).await {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e);
    }
    match validate_backup_dir(&staging, &app_data) {
        Ok(_) => schedule_restore_at(&app_data, &staging).map(|_message| ()),
        Err(e) => {
            let _ = std::fs::remove_dir_all(&staging);
            Err(format!(
                "远端内容不是可恢复的备份（缺数据库导出/备份标记）：{e}"
            ))
        }
    }
}

impl From<ParsedEntry> for WebdavEntry {
    fn from(p: ParsedEntry) -> Self {
        Self {
            name: p.name,
            size: p.size,
            modified: p.modified,
        }
    }
}

fn directory_url(base: &str) -> String {
    format!("{}/", base.trim_end_matches('/'))
}

/// 从基址取路径部分（PROPFIND 的 href 是「服务器绝对路径」）。
fn url_path(base: &str) -> String {
    reqwest::Url::parse(base).map_or_else(
        |_| String::new(),
        |u| u.path().trim_end_matches('/').to_string(),
    )
}

fn join_url_path(base_path: &str, rel: &str) -> String {
    let base = base_path.trim_end_matches('/');
    if base.is_empty() {
        format!("/{rel}")
    } else {
        format!("{base}/{rel}")
    }
}

fn join_dir_url(dir_url: &str, rel: &str) -> String {
    format!(
        "{}/{}/",
        dir_url.trim_end_matches('/'),
        encode_rel_path(rel)
    )
}

async fn propfind(cfg: &WebdavConfig, url: &str, depth: &str) -> Result<String, String> {
    let method = reqwest::Method::from_bytes(b"PROPFIND")
        .map_err(|e| format!("PROPFIND 方法构造失败: {e}"))?;
    let resp = crate::net::long_client()
        .request(method, url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Depth", depth)
        .header("Content-Type", "application/xml; charset=utf-8")
        .body(PROPFIND_BODY)
        .send()
        .await
        .map_err(|e| format!("WebDAV 请求失败（{url}）: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "WebDAV 返回 HTTP {}（{url}）: {}",
            status.as_u16(),
            crate::net::truncate_for_error(&text)
        ));
    }
    resp.text()
        .await
        .map_err(|e| format!("读取 WebDAV 响应失败: {e}"))
}

/// 待遍历的远端目录。`local` 是相对暂存根目录的本地前缀。
struct RemoteDir {
    url: String,
    path: String,
    local: PathBuf,
    depth: usize,
}

/// 下载预算：文件数与总字节数双重上限，防止远端配置错时把磁盘写满。
#[derive(Default)]
struct DownloadBudget {
    files: usize,
    bytes: u64,
}

impl DownloadBudget {
    fn start_file(&mut self) -> Result<(), String> {
        self.files += 1;
        if self.files > MAX_REMOTE_FILES {
            return Err(format!(
                "远端文件数超过上限（{MAX_REMOTE_FILES}），已中止恢复"
            ));
        }
        Ok(())
    }

    fn add_bytes(&mut self, n: u64) -> Result<(), String> {
        self.bytes = self
            .bytes
            .checked_add(n)
            .ok_or_else(|| "下载大小溢出".to_string())?;
        if self.bytes > MAX_UPLOAD_BYTES {
            return Err(format!(
                "远端备份总大小超过上限 {} GiB，已中止恢复",
                MAX_UPLOAD_BYTES / 1_073_741_824
            ));
        }
        Ok(())
    }
}

/// 广度优先遍历远端目录（用显式队列而不是 async 递归：递归 future 要
/// `Box::pin`，队列版本更直白，也更容易给深度兜底）。
async fn download_tree(cfg: &WebdavConfig, start: RemoteDir, staging: &Path) -> Result<(), String> {
    let mut queue = vec![start];
    let mut budget = DownloadBudget::default();
    while let Some(dir) = queue.pop() {
        if dir.depth > MAX_REMOTE_DEPTH {
            return Err(format!("远端目录层级超过上限（{MAX_REMOTE_DEPTH}）"));
        }
        let xml = propfind(cfg, &dir.url, "1").await?;
        let entries = parse_propfind(&xml, &dir.path)?;
        for entry in entries {
            let rel = sanitize_relative_path(&entry.rel_path)?;
            let local = dir.local.join(&rel);
            if entry.is_dir {
                std::fs::create_dir_all(staging.join(&local))
                    .map_err(|e| format!("创建暂存目录失败: {e}"))?;
                queue.push(RemoteDir {
                    url: join_dir_url(&dir.url, &entry.rel_path),
                    path: join_url_path(&dir.path, &entry.rel_path),
                    local,
                    depth: dir.depth + 1,
                });
            } else {
                let file_url = format!(
                    "{}{}",
                    if dir.url.ends_with('/') {
                        dir.url.clone()
                    } else {
                        format!("{}/", dir.url)
                    },
                    encode_rel_path(&entry.rel_path)
                );
                download_file(cfg, &file_url, &staging.join(&local), &mut budget).await?;
            }
        }
    }
    Ok(())
}

async fn download_file(
    cfg: &WebdavConfig,
    url: &str,
    dest: &Path,
    budget: &mut DownloadBudget,
) -> Result<(), String> {
    budget.start_file()?;
    let mut resp = crate::net::long_client()
        .get(url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .send()
        .await
        .map_err(|e| format!("下载 {url} 失败: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "下载 {url} 失败 HTTP {}: {}",
            status.as_u16(),
            crate::net::truncate_for_error(&text)
        ));
    }
    if let Some(len) = resp.content_length() {
        if len > MAX_SINGLE_FILE_BYTES {
            return Err(format!(
                "远端文件 {url} 超过单文件上限 {} GiB",
                MAX_SINGLE_FILE_BYTES / 1_073_741_824
            ));
        }
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建暂存目录失败: {e}"))?;
    }
    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|e| format!("创建本地文件 {} 失败: {e}", dest.display()))?;
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取 {url} 失败: {e}"))?
    {
        budget.add_bytes(chunk.len() as u64)?;
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("写入本地文件失败: {e}"))?;
    }
    file.flush()
        .await
        .map_err(|e| format!("写入本地文件失败: {e}"))?;
    Ok(())
}

/// 暂存目录：放在应用数据目录的**父目录**，名字沿用备份前缀（恢复校验认它，
/// 也避免用户误把它当成正式数据）。
fn unique_staging_dir(parent: &Path) -> PathBuf {
    let base = format!("{BACKUP_PREFIX}webdav-{}", unix_millis());
    let mut candidate = parent.join(&base);
    let mut seq = 2u32;
    while candidate.exists() {
        candidate = parent.join(format!("{base}-{seq}"));
        seq += 1;
    }
    candidate
}

/// 前端点击的远端条目名：只允许单段文件名。
///
/// 防目录穿越：`..`、`/`、`\`、Windows 盘符/ADS 冒号、控制字符一律拒绝。
pub(crate) fn sanitize_remote_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err("远端文件名不能为空".to_string());
    }
    if name.len() > 255 {
        return Err("远端文件名过长（上限 255 字符）".to_string());
    }
    if name == "." || name == ".." {
        return Err(format!("远端文件名非法: {raw}"));
    }
    if name
        .chars()
        .any(|c| matches!(c, '/' | '\\' | ':' | '\0') || c.is_control())
    {
        return Err(format!(
            "远端文件名非法（不得包含路径分隔符、冒号或控制字符）: {raw}"
        ));
    }
    Ok(name.to_string())
}

/// 服务端返回的相对路径（可能含子目录）：逐段校验后拼成安全的本地路径。
pub(crate) fn sanitize_relative_path(rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim_matches('/');
    if rel.is_empty() {
        return Err("远端条目的相对路径为空".to_string());
    }
    if rel.len() > 1024 {
        return Err("远端相对路径过长（上限 1024 字符）".to_string());
    }
    let mut out = PathBuf::new();
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(format!("远端路径非法（空段、. 或 ..）: {rel}"));
        }
        if seg.len() > 255
            || seg
                .chars()
                .any(|c| matches!(c, '\\' | ':' | '\0') || c.is_control())
        {
            return Err(format!("远端路径含非法段: {seg}"));
        }
        out.push(seg);
    }
    Ok(out)
}

// ── PROPFIND 解析（不引入 XML 依赖）──────────────────────
//
// 只需要 href / getcontentlength / getlastmodified / resourcetype 四个字段。
// 服务端命名空间前缀五花八门（D:、d:、lp1:），因此一律按「本地名」匹配：
// 取标签名后按最后一个 ':' 截断再比较。

/// 找 `local` 标签的开标签，返回内容起点（`>` 之后）。
fn open_tag_pos(xml: &str, from: usize, local: &str) -> Option<usize> {
    let mut i = from;
    while let Some(rel) = xml.get(i..)?.find('<') {
        let lt = i + rel;
        let rest = xml.get(lt + 1..)?;
        if rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('!') {
            i = lt + 1;
            continue;
        }
        let name_end = rest
            .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
            .unwrap_or(rest.len());
        let name = rest.get(..name_end)?;
        let local_name = name.rsplit(':').next().unwrap_or(name);
        let gt = rest.find('>')?;
        if local_name.eq_ignore_ascii_case(local) {
            return Some(lt + 1 + gt + 1);
        }
        i = lt + 1 + gt + 1;
    }
    None
}

/// 找 `</...local>`，返回结束标签起点。
fn close_tag_pos(xml: &str, from: usize, local: &str) -> Option<usize> {
    let mut i = from;
    while let Some(rel) = xml.get(i..)?.find("</") {
        let start = i + rel;
        let rest = xml.get(start + 2..)?;
        let name_end = rest
            .find(|c: char| c.is_whitespace() || c == '>')
            .unwrap_or(rest.len());
        let name = rest.get(..name_end)?;
        let local_name = name.rsplit(':').next().unwrap_or(name);
        if local_name.eq_ignore_ascii_case(local) {
            return Some(start);
        }
        i = start + 2;
    }
    None
}

/// 取一个元素（首个命中）的文本内容。
fn element_text(xml: &str, from: usize, local: &str) -> Option<String> {
    let start = open_tag_pos(xml, from, local)?;
    let end = xml.get(start..)?.find('<')? + start;
    let raw = xml.get(start..end)?;
    Some(html_unescape(raw.trim()))
}

/// 元素是否存在（用于 `<D:collection/>` 这种自闭合标记）。
fn has_tag(xml: &str, from: usize, local: &str) -> bool {
    open_tag_pos(xml, from, local).is_some()
}

fn html_unescape(raw: &str) -> String {
    raw.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// href → 服务器绝对路径。绝对 URL（部分服务端会返回）取 `/` 之后的部分。
fn href_to_path(href: &str) -> Option<String> {
    let href = html_unescape(href.trim());
    if href.is_empty() {
        return None;
    }
    let cut = href.find(['?', '#']).map_or(href.len(), |i| i);
    let href = href.get(..cut)?;
    if let Some(rest) = href
        .strip_prefix("http://")
        .or_else(|| href.strip_prefix("https://"))
    {
        let slash = rest.find('/')?;
        return Some(rest.get(slash..)?.to_string());
    }
    Some(href.to_string())
}

fn parse_propfind(xml: &str, base_path: &str) -> Result<Vec<ParsedEntry>, String> {
    let base = base_path.trim_end_matches('/');
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(start) = open_tag_pos(xml, pos, "response") {
        let end = close_tag_pos(xml, start, "response")
            .ok_or_else(|| "WebDAV 响应格式异常：<response> 没有对应的结束标签".to_string())?;
        let block = xml
            .get(start..end)
            .ok_or_else(|| "WebDAV 响应切片失败".to_string())?;
        pos = end + 1;
        if let Some(entry) = parse_entry(block, base) {
            out.push(entry);
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

fn parse_entry(block: &str, base_path: &str) -> Option<ParsedEntry> {
    let href = element_text(block, 0, "href")?; // 没有 href 的 response 无法定位，跳过
    let path = href_to_path(&href)?;
    let decoded = percent_decode(&path);
    let trimmed = decoded.trim_end_matches('/');
    let rel = if base_path.is_empty() {
        trimmed.trim_start_matches('/')
    } else {
        let rest = trimmed.strip_prefix(base_path)?;
        // 不在请求目录下（服务端返回越界条目）或前缀只差半个路径段
        // （`/dav` 不能匹配 `/davish/...`）都丢弃，绝不下载。
        if !(rest.is_empty() || rest.starts_with('/')) {
            return None;
        }
        rest.trim_start_matches('/')
    };
    if rel.is_empty() {
        return None; // 集合自身
    }
    let is_dir = has_tag(block, 0, "collection");
    let size = element_text(block, 0, "getcontentlength")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0)
        .max(0);
    let modified = element_text(block, 0, "getlastmodified").unwrap_or_default();
    let name = rel.rsplit('/').next().unwrap_or(rel).to_string();
    Some(ParsedEntry {
        name,
        size: if is_dir { 0 } else { size },
        modified,
        is_dir,
        rel_path: rel.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::common::SLED_EXPORT_FILE;
    use crate::commands::backup::test_util::*;
    #[test]
    fn webdav_url_must_be_https() {
        assert!(validate_webdav_url("http://dav.example.com/backup").is_err());
        assert!(validate_webdav_url("ftp://dav.example.com/backup").is_err());
        assert!(validate_webdav_url("dav.example.com/backup").is_err());
        assert!(validate_webdav_url("https:///nohost").is_err());
        assert_eq!(
            validate_webdav_url(" HTTPS://dav.example.com/backup/ ").expect("https 应通过"),
            "HTTPS://dav.example.com/backup"
        );
    }

    #[test]
    fn upload_size_limit_is_2gib() {
        // 只断言常量与边界，不实际分配 2 GiB 内存。
        assert_eq!(
            MAX_UPLOAD_BYTES,
            2 * 1024 * 1024 * 1024,
            "WebDAV 备份上限已定为 2 GiB"
        );
        assert!(check_upload_size(0).is_ok());
        assert!(check_upload_size(MAX_UPLOAD_BYTES - 1).is_ok());
        assert!(
            check_upload_size(MAX_UPLOAD_BYTES).is_ok(),
            "恰好 2 GiB 应放行"
        );
        assert!(check_upload_size(MAX_UPLOAD_BYTES + 1).is_err());
    }

    /// T-048：非备份目录（`.ssh`、应用数据目录）不得上传。
    #[test]
    fn webdav_upload_only_accepts_backup_dirs() {
        let tmp = TempDir::new("upload-root");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(app_data.join("adapters")).expect("建 app data");
        let ssh = tmp.child(".ssh");
        std::fs::create_dir_all(&ssh).expect("建 .ssh");
        std::fs::write(ssh.join("id_rsa"), b"secret").expect("写密钥");

        let err = validate_upload_root(&ssh, &app_data).expect_err(".ssh 必须拒绝上传");
        assert!(err.contains("拒绝上传"), "错误应说明拒绝上传: {err}");
        let err =
            validate_upload_root(&app_data, &app_data).expect_err("应用数据目录自身必须拒绝上传");
        assert!(err.contains("拒绝上传"), "错误应说明拒绝上传: {err}");

        let backup = make_backup(tmp.path(), "my-chat-backup-20", Some(SLED_EXPORT_FILE));
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        assert!(
            validate_upload_root(&backup, &app_data).is_ok(),
            "合法备份目录应允许上传"
        );
    }

    /// T-048：相对路径按段 percent-encode，`?`/`#`/空格/中文都不能破坏 URL。
    #[test]
    fn webdav_rel_path_is_percent_encoded_per_segment() {
        assert_eq!(encode_rel_path("a.bin"), "a.bin");
        assert_eq!(
            encode_rel_path("sub dir/?#.txt"),
            "sub%20dir/%3F%23.txt",
            "空格、?、# 必须编码，分隔符 / 保留"
        );
        assert_eq!(
            encode_rel_path("会话/1.json"),
            "%E4%BC%9A%E8%AF%9D/1.json",
            "非 ASCII 按 UTF-8 字节编码"
        );
    }

    /// T-049：单文件上限与总量上限分开，边界可测。
    #[test]
    fn single_file_limit_is_one_gib() {
        assert_eq!(MAX_SINGLE_FILE_BYTES, 1024 * 1024 * 1024);
        assert!(check_single_file_size(0, "a").is_ok());
        assert!(check_single_file_size(MAX_SINGLE_FILE_BYTES, "a").is_ok());
        let err = check_single_file_size(MAX_SINGLE_FILE_BYTES + 1, "big.bin")
            .expect_err("超过单文件上限必须拒绝");
        assert!(err.contains("big.bin"), "错误应点名文件: {err}");
    }

    /// T-049：流式 body 不预读整份文件，但必须报告真实长度。
    #[test]
    fn stream_file_body_reports_real_length() {
        let tmp = TempDir::new("stream-body");
        let f = tmp.child("payload.bin");
        std::fs::write(&f, vec![7u8; 200_000]).expect("写文件");
        let (_body, len) = stream_file_body(&f).expect("构造流式 body 应成功");
        assert_eq!(len, 200_000, "body 必须报告真实文件长度");
    }

    #[test]
    fn collect_files_reports_total_size_and_posix_relative_paths() {
        let tmp = TempDir::new("collect");
        std::fs::create_dir_all(tmp.child("sub")).expect("建子目录");
        std::fs::write(tmp.child("a.bin"), b"12345").expect("写 a");
        std::fs::write(tmp.child("sub").join("b.bin"), b"789").expect("写 b");

        let root = tmp.path();
        let mut files = Vec::new();
        let total = collect_files(root, root, &mut files).expect("扫描应成功");
        assert_eq!(total, 8, "5 + 3 字节");
        assert_eq!(files.len(), 2);
        let mut rels: Vec<&str> = files.iter().map(|(_, r)| r.as_str()).collect();
        rels.sort_unstable();
        assert_eq!(rels, vec!["a.bin", "sub/b.bin"]);
    }

    // ── 远端列表解析 ──────────────────────────────────

    const SAMPLE_PROPFIND: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/dav/backups/</D:href>
    <D:propstat><D:prop>
      <D:displayname>backups</D:displayname>
      <D:resourcetype><D:collection/></D:resourcetype>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/backups/One%20File.zip</D:href>
    <D:propstat><D:prop>
      <D:getcontentlength>1234</D:getcontentlength>
      <D:getlastmodified>Wed, 06 Dec 2026 10:00:00 GMT</D:getlastmodified>
      <D:resourcetype/>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/backups/%E4%BC%9A%E8%AF%9D.bin</D:href>
    <D:propstat><D:prop>
      <D:getcontentlength>7</D:getcontentlength>
      <D:resourcetype/>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/backups/sub/</D:href>
    <D:propstat><D:prop>
      <D:resourcetype><D:collection/></D:resourcetype>
    </D:prop></D:propstat>
  </D:response>
</D:multistatus>"#;

    #[test]
    fn propfind_parser_reads_files_and_skips_the_collection_itself() {
        let entries = parse_propfind(SAMPLE_PROPFIND, "/dav/backups").expect("解析");
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["One File.zip", "sub", "会话.bin"],
            "按名称排序，自身不在列表里"
        );

        let file = entries
            .iter()
            .find(|e| e.name == "One File.zip")
            .expect("文件");
        assert_eq!(file.size, 1234);
        assert_eq!(file.modified, "Wed, 06 Dec 2026 10:00:00 GMT");
        assert!(!file.is_dir);
        assert_eq!(file.rel_path, "One File.zip");

        let dir = entries.iter().find(|e| e.name == "sub").expect("目录");
        assert!(dir.is_dir);
        assert_eq!(dir.size, 0, "目录大小统一报 0");

        let unicode = entries
            .iter()
            .find(|e| e.name == "会话.bin")
            .expect("中文名");
        assert_eq!(unicode.rel_path, "会话.bin", "href 必须按 UTF-8 解码");
    }

    #[test]
    fn propfind_parser_accepts_lowercase_namespace_and_absolute_href() {
        let xml = r#"<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>https://dav.example.com/dav/a.txt?token=1</d:href>
    <d:propstat><d:prop>
      <d:getcontentlength>9</d:getcontentlength>
      <d:resourcetype/>
    </d:prop></d:propstat>
  </d:response>
</d:multistatus>"#;
        let entries = parse_propfind(xml, "/dav").expect("解析");
        assert_eq!(entries.len(), 1, "集合自身不存在时只剩文件");
        assert_eq!(entries[0].name, "a.txt");
        assert_eq!(entries[0].size, 9);
    }

    /// 服务端若返回越界 href（不在请求目录下），解析必须丢弃而不是下载。
    #[test]
    fn propfind_parser_drops_entries_outside_the_requested_directory() {
        let xml = r#"<m:multistatus xmlns:m="DAV:">
  <m:response><m:href>/other/secret.txt</m:href><m:propstat><m:prop>
    <m:getcontentlength>1</m:getcontentlength><m:resourcetype/>
  </m:prop></m:propstat></m:response>
</m:multistatus>"#;
        let entries = parse_propfind(xml, "/dav").expect("解析");
        assert!(entries.is_empty(), "越界条目必须丢弃");
    }

    #[test]
    fn unclosed_response_is_an_error_not_silent_partial_data() {
        let xml = r"<D:multistatus><D:response><D:href>/dav/a</D:href>";
        assert!(
            parse_propfind(xml, "/dav").is_err(),
            "截断响应不能被当成空列表"
        );
    }

    // ── 路径校验（防目录穿越）────────────────────────────

    #[test]
    fn remote_name_rejects_path_traversal_and_separators() {
        for bad in [
            "",
            "   ",
            "..",
            ".",
            "../../etc/passwd",
            "sub/file",
            "sub\\file",
            "C:evil",
            "a/b",
            "a\0b",
        ] {
            assert!(
                sanitize_remote_name(bad).is_err(),
                "必须拒绝远端名: {bad:?}"
            );
        }
        assert_eq!(
            sanitize_remote_name(" One File.zip ").expect("合法"),
            "One File.zip"
        );
        assert_eq!(
            sanitize_remote_name("会话.bin").expect("中文合法"),
            "会话.bin"
        );
    }

    #[test]
    fn relative_paths_are_sanitised_segment_by_segment() {
        assert_eq!(
            sanitize_relative_path("sub/dir/a.bin").expect("合法"),
            PathBuf::from("sub").join("dir").join("a.bin")
        );
        assert_eq!(
            sanitize_relative_path("/leading/").expect("两端斜杠可忽略"),
            PathBuf::from("leading")
        );
        for bad in ["", "..", "a/../b", "a//b", "a/./b", "a\\b", "C:/x", "a\0b"] {
            assert!(sanitize_relative_path(bad).is_err(), "必须拒绝: {bad:?}");
        }
    }

    #[test]
    fn url_helpers_join_paths_without_double_slashes() {
        assert_eq!(directory_url("https://h/dav"), "https://h/dav/");
        assert_eq!(directory_url("https://h/dav/"), "https://h/dav/");
        assert_eq!(url_path("https://h/dav/backups/"), "/dav/backups");
        assert_eq!(join_url_path("/dav", "sub"), "/dav/sub");
        assert_eq!(join_url_path("/", "sub"), "/sub");
        assert_eq!(join_url_path("", "sub"), "/sub");
        assert_eq!(
            join_dir_url("https://h/dav/", "sub dir"),
            "https://h/dav/sub%20dir/"
        );
        assert_eq!(join_dir_url("https://h/dav", "sub"), "https://h/dav/sub/");
    }

    #[test]
    fn percent_decode_handles_utf8_and_malformed_sequences() {
        assert_eq!(percent_decode("a%20b"), "a b");
        assert_eq!(percent_decode("%E4%BC%9A"), "会");
        // 非法序列原样保留，不能把路径吞掉
        assert_eq!(percent_decode("a%zzb"), "a%zzb");
        assert_eq!(percent_decode("a%2"), "a%2");
    }

    #[test]
    fn download_budget_enforces_file_and_size_limits() {
        let mut budget = DownloadBudget::default();
        assert!(budget.start_file().is_ok());
        assert!(budget.add_bytes(10).is_ok());
        assert_eq!(budget.files, 1);
        assert_eq!(budget.bytes, 10);

        let err = budget
            .add_bytes(MAX_UPLOAD_BYTES)
            .expect_err("总量超限必须拒绝");
        assert!(err.contains("上限"), "{err}");

        let mut many = DownloadBudget::default();
        for _ in 0..MAX_REMOTE_FILES {
            many.start_file().expect("未到上限");
        }
        assert!(many.start_file().is_err(), "文件数超限必须拒绝");
    }
}
