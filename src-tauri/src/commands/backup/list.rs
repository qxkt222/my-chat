//! 备份列表：扫描备份目录并统计体积。

use super::common::{backup_ts_from_name, BACKUP_PREFIX, MAX_SCAN_DEPTH};
use std::path::{Path, PathBuf};

/// List existing backups under `dest_dir` (name, unix seconds, size in MB)
///
/// 递归统计大小是同步 IO：备份多、单份大时会在 async worker 上跑很久，旧实现
/// 直接卡住 runtime 让 UI 冻结。现在整体挪进 `spawn_blocking`（T-050）。
#[tauri::command]
pub async fn list_backups(dest_dir: String) -> Result<Vec<serde_json::Value>, String> {
    let root = PathBuf::from(dest_dir);
    tauri::async_runtime::spawn_blocking(move || list_backups_at(&root))
        .await
        .map_err(|e| format!("扫描备份目录线程错误: {e}"))
}

/// [`list_backups`] 的可测核心（同步扫描，调用方负责放到阻塞线程）。
fn list_backups_at(root: &Path) -> Vec<serde_json::Value> {
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            // `file_type()` 不跟随符号链接/目录联接；`path().is_dir()` 会跟随。
            let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
            if !name.starts_with(BACKUP_PREFIX) || !is_dir {
                continue;
            }
            let ts = backup_ts_from_name(&name);
            let size = dir_size(&e.path());
            out.push(serde_json::json!({
                "name": name,
                "path": e.path().to_string_lossy().to_string(),
                "ts": ts,
                "size_mb": (size as f64 / 1_048_576.0 * 100.0).round() / 100.0,
            }));
        }
    }
    out.sort_by(|a, b| {
        let ta = a["ts"].as_u64().unwrap_or(0);
        let tb = b["ts"].as_u64().unwrap_or(0);
        tb.cmp(&ta)
    });
    out
}

/// 目录总大小（字节）。
///
/// 用 `DirEntry::file_type()` 判目录：它不跟随符号链接/目录联接。旧实现的
/// `Path::is_dir()` 会跟随，备份目录里一旦有指回上层的 junction 就无限递归
/// 直到爆栈（T-050）；另有深度上限兜底。
fn dir_size(dir: &Path) -> u64 {
    dir_size_at(dir, 0)
}

fn dir_size_at(dir: &Path, depth: usize) -> u64 {
    if depth >= MAX_SCAN_DEPTH {
        return 0;
    }
    let mut total = 0u64;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for e in entries.flatten() {
            let p = e.path();
            let Ok(ty) = e.file_type() else { continue };
            if ty.is_dir() {
                total += dir_size_at(&p, depth + 1);
            } else if ty.is_file() {
                total += e.metadata().map_or(0, |md| md.len());
            }
        }
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::test_util::*;
    /// 扫描只列本应用备份；带序号的历史备份时间戳仍按秒解析。
    #[test]
    fn list_backups_skips_non_backup_entries_and_parses_suffix() {
        let tmp = TempDir::new("list");
        let bak = make_backup(tmp.path(), "my-chat-backup-1700000000-2", None);
        std::fs::write(bak.join("a.bin"), b"1234").expect("写文件");
        make_backup(tmp.path(), "someone-elses-dir", None);
        std::fs::write(tmp.child("my-chat-backup-file"), b"x").expect("写同名文件");

        let items = list_backups_at(tmp.path());
        assert_eq!(items.len(), 1, "只应列出目录形式的备份: {items:?}");
        assert_eq!(items[0]["name"], "my-chat-backup-1700000000-2");
        assert_eq!(items[0]["ts"], 1_700_000_000u64);
        assert_eq!(items[0]["size_mb"], 0.0);
    }

    // ── RS-08 恢复校验 ────────────────────────────────────

    /// T-050：`dir_size` 不得跟随指回上层的目录联接（旧实现会无限递归爆栈）。
    #[cfg(windows)]
    #[test]
    fn dir_size_does_not_follow_junction_cycles() {
        let tmp = TempDir::new("junction-cycle");
        std::fs::write(tmp.child("keep.bin"), vec![0u8; 5]).expect("写文件");
        let link = tmp.child("loop");
        let output = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(tmp.path())
            .output();
        let Ok(output) = output else {
            eprintln!("跳过：无法执行 mklink");
            return;
        };
        if !output.status.success() {
            eprintln!(
                "跳过：当前环境不允许创建 junction: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            return;
        }
        // 跟随联接的话这里会无限递归（旧实现直接爆栈）。
        assert_eq!(dir_size(tmp.path()), 5, "目录联接不得被跟随");
    }
}
