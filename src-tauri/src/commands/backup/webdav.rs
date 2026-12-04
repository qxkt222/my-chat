//! `WebDAV` 上传：安全校验、目录扫描与流式 PUT。

use super::common::{app_data_dir, MAX_SINGLE_FILE_BYTES, MAX_UPLOAD_BYTES};
use super::validate::validate_backup_dir;
use std::path::{Path, PathBuf};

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
}
