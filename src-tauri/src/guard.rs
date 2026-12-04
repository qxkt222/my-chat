// src/main.rs :: guard (moved verbatim from crate root)
// 应用数据目录守卫 / 词法规范化 / verbatim 前缀处理。

use std::path::{Path, PathBuf};

// ── App data dir ──────────────────────────────────────────
pub(crate) fn app_data_dir() -> PathBuf {
    let base = std::env::var("APPDATA").map_or_else(
        |_| {
            let home = std::env::var("USERPROFILE").unwrap_or_default();
            PathBuf::from(home).join("AppData").join("Roaming")
        },
        PathBuf::from,
    );
    base.join("com.my-chat")
}

/// 守卫：把前端传来的路径限制在应用数据目录内。
///
/// 防的不是外部攻击者（本应用不做公网部署），而是**自己代码把路径拼错**：
/// `delete_item` 走的是 `remove_dir_all`，一次误传就是一棵目录树没了，
/// 而且没有任何二次确认。写文件 / 删文件 / 建目录 / 列目录一律先过它。
///
/// 读类命令走 `resolve_readable_path`：应用数据目录内，或用户刚在原生
/// 文件对话框里选过的路径（10 分钟令牌）。导入仍需读桌面/任意盘的文件，
/// 但不再允许前端凭一段字符串读取任意文件。
pub(crate) fn guard_path(raw: &str) -> Result<PathBuf, String> {
    match guard_path_within(&app_data_dir(), raw) {
        Ok(p) => Ok(p),
        Err(msg) => {
            crate::commands::chat::log_chat_error(&msg);
            Err(msg)
        }
    }
}

/// 守卫的纯函数核心：root 可注入，便于用临时目录单测。
///
/// 关键点（RS-13）：目标**不存在**时不能退回纯词法路径 ——
/// `app_data/link-out/new.txt`（`link-out` 是指向外部的目录联接）整串不存在，
/// 词法检查会放行，写入却落到根外。这里改为 canonicalize「最近存在的祖先」
/// 再拼回不存在的尾部，前缀判断始终基于真实路径。
pub(crate) fn guard_path_within(root: &Path, raw: &str) -> Result<PathBuf, String> {
    let root = std::fs::canonicalize(root).map_err(|e| format!("应用数据目录不可用: {e}"))?;
    // ⚠️ Windows 的 canonicalize 返回 `\\?\C:\...` 形式的 verbatim 路径，
    //    与普通路径做前缀比较会**假失败**（实测踩过：根内的合法路径被判成越界，
    //    而只测「越界被拒」的话它会假绿通过）。两侧统一剥掉此前缀。
    let root = strip_verbatim(&root);

    // 词法规范化：消掉 "." 与 ".."。不能只靠 `canonicalize` ——
    // `create_dir` 的目标必然不存在，`canonicalize` 会直接失败。
    let norm = lexical_normalize(Path::new(raw));

    let resolved = resolve_via_existing_ancestor(&norm)
        .ok_or_else(|| format!("无法解析路径: {}", norm.display()))?;
    if !resolved.starts_with(&root) {
        return Err(format!(
            "拒绝越界路径（只允许应用数据目录内）: {}",
            norm.display()
        ));
    }
    Ok(norm)
}

/// 词法规范化：消掉 `.` 与 `..`（不访问文件系统）。
pub(crate) fn lexical_normalize(p: &Path) -> PathBuf {
    let mut norm = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                norm.pop();
            }
            other => norm.push(other.as_os_str()),
        }
    }
    norm
}

/// 把「最近存在的祖先目录」canonicalize（解掉符号链接 / 目录联接），
/// 再把尚不存在的尾部原样拼回去。返回的是**真实**路径。
pub(crate) fn resolve_via_existing_ancestor(path: &Path) -> Option<PathBuf> {
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path.to_path_buf();
    loop {
        if let Ok(canonical) = std::fs::canonicalize(&cur) {
            let mut resolved = strip_verbatim(&canonical);
            for seg in tail.iter().rev() {
                resolved.push(seg);
            }
            return Some(resolved);
        }
        let name = cur.file_name()?.to_os_string();
        if !cur.pop() {
            return None;
        }
        tail.push(name);
    }
}

/// 写入后复核：写入目标 canonicalize 后再与根比一次，越界就删掉。
///
/// 守卫 + 写入之间仍有 TOCTOU 窗口（祖先目录被换成联接），这一步兜底。
pub(crate) fn verify_write_inside_app_dir(p: &Path) -> Result<(), String> {
    let root =
        std::fs::canonicalize(app_data_dir()).map_err(|e| format!("应用数据目录不可用: {e}"))?;
    let root = strip_verbatim(&root);
    let actual = std::fs::canonicalize(p).map_err(|e| format!("写入后复核失败: {e}"))?;
    let actual = strip_verbatim(&actual);
    if actual.starts_with(&root) {
        return Ok(());
    }
    // 越界：先删真实目标（万一 p 是链接），再删 p 本身。
    let _ = std::fs::remove_file(&actual);
    let _ = std::fs::remove_file(p);
    let msg = format!("写入目标越界，已删除: {}", p.display());
    crate::commands::chat::log_chat_error(&msg);
    Err(msg)
}

/// 剥掉 Windows `canonicalize` 产生的 `\\?\` verbatim 前缀。
pub(crate) fn strip_verbatim(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    s.strip_prefix(r"\\?\")
        .map_or_else(|| p.to_path_buf(), PathBuf::from)
}
