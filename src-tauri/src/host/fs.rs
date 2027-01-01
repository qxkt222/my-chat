//! host::fs — `host_fs_stat / host_fs_rename / host_fs_read_bytes / host_fs_write_bytes`
//! （FREEZE §8.3「fs 扩展」4 条）。
//!
//! 准入范围（§8.1 注）：`host.fs.*` 限定在 `v6\files\**` 子树与 `v6\reports\**`
//! （即 `FILES_ROOT` 与 `REPORTS` 两个根）。与 `guard.rs` 同一口径：词法规范化 +
//! 沿最近存在祖先 canonicalize（解掉目录联接/符号链接）+ 写入前父目录预建。
//! 字节接口用 base64 字符串（与旧 `read_file_bytes/write_file_bytes` 同风格）。

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::Serialize;

use crate::guard::{lexical_normalize, resolve_via_existing_ancestor, strip_verbatim};
use crate::paths::Paths;

/// `host_fs_read_bytes` / `host_fs_write_bytes` 的单文件上限（100 MiB）。
pub const MAX_HOST_FS_BYTES: usize = 100 * 1024 * 1024;

/// `host_fs_stat` 返回体（camelCase）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostFsStat {
    pub exists: bool,
    pub is_file: bool,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: Option<u64>,
}

/// 允许写的两个根：`v6\files`、`v6\reports`。
#[must_use]
pub fn allowed_roots(paths: &Paths) -> Vec<PathBuf> {
    vec![paths.files_root(), paths.reports_dir()]
}

fn ensure_roots_exist(roots: &[PathBuf]) -> Result<(), String> {
    for r in roots {
        std::fs::create_dir_all(r).map_err(|e| format!("创建目录失败 {}: {e}", r.display()))?;
    }
    Ok(())
}

/// 把前端路径解析为允许根内的真实路径（注入根，便于单测）。
///
/// 返回的是词法规范化后的路径（保留调用方写法，便于回显/落盘），但合法性判定
/// 基于 canonicalize 后的真实路径。
pub fn resolve_within_roots(roots: &[PathBuf], raw: &str) -> Result<PathBuf, String> {
    if raw.trim().is_empty() {
        return Err("路径为空".to_string());
    }
    if raw.contains('\0') {
        return Err("路径含非法字符".to_string());
    }
    let norm = lexical_normalize(Path::new(raw));
    if !norm.is_absolute() {
        return Err(format!("只接受绝对路径: {raw}"));
    }
    let real = resolve_via_existing_ancestor(&norm)
        .ok_or_else(|| format!("无法解析路径: {}", norm.display()))?;
    let real = strip_verbatim(&real);
    for root in roots {
        let Ok(canon) = std::fs::canonicalize(root) else {
            continue;
        };
        let canon = strip_verbatim(&canon);
        if real.starts_with(&canon) {
            return Ok(norm);
        }
    }
    Err(format!(
        "拒绝越界路径（只允许 v6\\files 或 v6\\reports 子树内）: {}",
        norm.display()
    ))
}

fn resolve(raw: &str) -> Result<PathBuf, String> {
    let paths = Paths::from_env();
    let roots = allowed_roots(&paths);
    ensure_roots_exist(&roots)?;
    resolve_within_roots(&roots, raw)
}

fn modified_ms(meta: &std::fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// `host_fs_stat(path) -> {exists, isFile, isDir, size, modifiedMs}`。
///
/// 目标不存在返回 `exists:false`（不报错）；越界路径报错。
#[tauri::command]
pub fn host_fs_stat(path: String) -> Result<HostFsStat, String> {
    let p = resolve(&path)?;
    match std::fs::metadata(&p) {
        Ok(m) => Ok(HostFsStat {
            exists: true,
            is_file: m.is_file(),
            is_dir: m.is_dir(),
            size: if m.is_file() { m.len() } else { 0 },
            modified_ms: modified_ms(&m),
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(HostFsStat {
            exists: false,
            is_file: false,
            is_dir: false,
            size: 0,
            modified_ms: None,
        }),
        Err(e) => Err(format!("读取元数据失败: {e}")),
    }
}

/// 重命名/移动（源与目标都必须在允许根内；目标父目录按需创建）。
#[tauri::command]
pub fn host_fs_rename(from: String, to: String) -> Result<(), String> {
    let src = resolve(&from)?;
    let dst = resolve(&to)?;
    if src == dst {
        return Ok(());
    }
    if dst.starts_with(&src) && src.is_dir() {
        return Err("拒绝：不能把目录移动到自身内部".to_string());
    }
    if !src.exists() {
        return Err(format!("源路径不存在: {}", src.display()));
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目标父目录失败: {e}"))?;
    }
    std::fs::rename(&src, &dst).map_err(|e| format!("重命名失败: {e}"))
}

/// 读原始字节（返回 base64 字符串；上限 100 MiB）。
#[tauri::command]
pub async fn host_fs_read_bytes(path: String) -> Result<String, String> {
    let p = resolve(&path)?;
    tauri::async_runtime::spawn_blocking(move || read_bytes_at(&p))
        .await
        .map_err(|e| format!("读取文件线程错误: {e}"))?
}

fn read_bytes_at(p: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(p).map_err(|e| format!("读取元数据失败: {e}"))?;
    if !meta.is_file() {
        return Err(format!("不是普通文件: {}", p.display()));
    }
    if meta.len() > MAX_HOST_FS_BYTES as u64 {
        return Err(format!(
            "文件过大: {} 字节（上限 {} MiB）",
            meta.len(),
            MAX_HOST_FS_BYTES / (1024 * 1024)
        ));
    }
    let bytes = std::fs::read(p).map_err(|e| format!("读取文件失败: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// 写原始字节（入参 base64 字符串；上限 100 MiB）。父目录按需创建。
#[tauri::command]
pub async fn host_fs_write_bytes(path: String, data_base64: String) -> Result<(), String> {
    let p = resolve(&path)?;
    let bytes = decode_b64(&data_base64)?;
    tauri::async_runtime::spawn_blocking(move || write_bytes_at(&p, &bytes))
        .await
        .map_err(|e| format!("写入文件线程错误: {e}"))?
}

fn decode_b64(data_base64: &str) -> Result<Vec<u8>, String> {
    // 先按字符长度粗判上限（base64 4/3 膨胀）
    if data_base64.len() / 4 * 3 > MAX_HOST_FS_BYTES + 3 {
        return Err(format!(
            "写入内容过大（上限 {} MiB）",
            MAX_HOST_FS_BYTES / (1024 * 1024)
        ));
    }
    base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|e| format!("Base64 解码失败: {e}"))
}

fn write_bytes_at(p: &Path, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_HOST_FS_BYTES {
        return Err(format!(
            "写入内容过大（上限 {} MiB）",
            MAX_HOST_FS_BYTES / (1024 * 1024)
        ));
    }
    if p.is_dir() {
        return Err(format!("目标是目录: {}", p.display()));
    }
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {e}"))?;
    }
    std::fs::write(p, bytes).map_err(|e| format!("写入失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_base(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "my-chat-hostfs-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        std::fs::create_dir_all(p.join("files")).unwrap();
        std::fs::create_dir_all(p.join("reports")).unwrap();
        p
    }

    #[test]
    fn guard_allows_files_and_reports_only() {
        let base = temp_base("guard");
        let roots = vec![base.join("files"), base.join("reports")];
        let outside = base.join("outside.txt");
        std::fs::write(&outside, b"x").unwrap();

        let inside = base.join("files").join("games").join("save.json");
        assert!(resolve_within_roots(&roots, inside.to_string_lossy().as_ref()).is_ok());
        let rep = base.join("reports").join("panel-error.json");
        assert!(resolve_within_roots(&roots, rep.to_string_lossy().as_ref()).is_ok());
        assert!(resolve_within_roots(&roots, outside.to_string_lossy().as_ref()).is_err());

        // .. 爬出
        let climb = format!("{}/../outside.txt", base.join("files").display());
        assert!(resolve_within_roots(&roots, &climb).is_err());
        // 相对路径 / 空
        assert!(resolve_within_roots(&roots, "files/a.txt").is_err());
        assert!(resolve_within_roots(&roots, "").is_err());
        // 旧根其它目录（characters 直接在 v6\files 下是允许的；v6\secrets 不允许）
        let secrets = base.join("secrets").join("vault.json");
        assert!(resolve_within_roots(&roots, secrets.to_string_lossy().as_ref()).is_err());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn guard_rejects_junction_escape() {
        let base = temp_base("junction");
        let outside = base.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), b"s").unwrap();
        let link = base.join("files").join("link-out");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .status();
        if !matches!(&status, Ok(s) if s.success()) || !link.exists() {
            eprintln!("跳过：无法创建目录联接");
            let _ = std::fs::remove_dir_all(&base);
            return;
        }
        let roots = vec![base.join("files"), base.join("reports")];
        let target = link.join("new.txt");
        assert!(resolve_within_roots(&roots, target.to_string_lossy().as_ref()).is_err());
        let _ = std::fs::remove_dir(&link);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn read_write_bytes_roundtrip_and_limits() {
        let base = temp_base("bytes");
        let p = base
            .join("files")
            .join("characters")
            .join("avatars")
            .join("a.png");
        let payload = b"\x89PNG\r\n\x1a\nhello-bytes";
        let b64 = base64::engine::general_purpose::STANDARD.encode(payload);
        write_bytes_at(&p, payload).expect("写入应成功");
        let back = read_bytes_at(&p).expect("读取应成功");
        assert_eq!(back, b64);
        // 非法 base64
        assert!(decode_b64("not base64!!").is_err());
        // 目录不可读作字节
        assert!(read_bytes_at(&base.join("files")).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stat_reports_fields() {
        let base = temp_base("stat");
        let p = base.join("files").join("x.txt");
        std::fs::write(&p, b"12345").unwrap();
        let roots = vec![base.join("files"), base.join("reports")];
        let rp = resolve_within_roots(&roots, p.to_string_lossy().as_ref()).unwrap();
        let m = std::fs::metadata(&rp).unwrap();
        assert!(m.is_file() && m.len() == 5);
        let _ = std::fs::remove_dir_all(&base);
    }
}
