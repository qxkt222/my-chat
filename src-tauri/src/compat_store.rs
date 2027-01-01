//! compat_store.rs — 过渡期 Rust 侧小配置存储（`v6\settings\ui-kv.json`）。
//!
//! 背景：0.6.0 的权威设置域是 sidecar 的 `mychat_settings`（W4/W5 落地）；但保留的
//! 旧 Rust 命令里还有两处需要读写少量配置：
//!   - `whisper.rs`：`whisper_model_size`（用户上次下载的模型档位）；
//!   - `backup/webdav.rs`：`webdav_url / webdav_username / webdav_password`（未由前端
//!     显式传入时的回退值）。
//!
//! 旧实现走 `db::settings`（sled）。sled 在 0.6.0 只允许 `legacy_migration` 打开，
//! 因此这里用一个极小的 JSON KV 文件顶替；**值一律 DPAPI 加密后 base64 落盘**
//! （与旧 `db::settings` 对 `*_password` 的加密口径一致，宁多勿漏），明文只在内存。
//! W4/W5 把设置域接好后应把这两处改走 `mychat_settings` / vault，并删除本模块。

use std::collections::BTreeMap;
use std::path::Path;

use base64::Engine as _;
use serde::{Deserialize, Serialize};

const FILE_VERSION: u32 = 1;

#[derive(Debug, Default, Serialize, Deserialize)]
struct KvFile {
    v: u32,
    #[serde(default)]
    entries: BTreeMap<String, String>,
}

/// 默认位置读取（`v6\settings\ui-kv.json`）。
pub fn get(key: &str) -> Option<String> {
    get_at(&crate::paths::default_paths().ui_kv_path(), key)
}

/// 默认位置写入；失败返回错误文案（调用方通常只记日志）。
pub fn set(key: &str, value: &str) -> Result<(), String> {
    set_at(&crate::paths::default_paths().ui_kv_path(), key, value)
}

/// 注入路径的可测核心：读并解密。
pub fn get_at(path: &Path, key: &str) -> Option<String> {
    let kv = load(path).ok()?;
    let ct = kv.entries.get(key)?;
    decode_value(ct).ok()
}

/// 注入路径的可测核心：加密并原子写（tmp + rename）。
pub fn set_at(path: &Path, key: &str, value: &str) -> Result<(), String> {
    let mut kv = load(path).unwrap_or_default();
    kv.v = FILE_VERSION;
    kv.entries.insert(key.to_string(), encode_value(value)?);
    save(path, &kv)
}

fn load(path: &Path) -> Result<KvFile, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            serde_json::from_str::<KvFile>(&text).map_err(|e| format!("ui-kv.json 解析失败: {e}"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(KvFile::default()),
        Err(e) => Err(format!("读取 ui-kv.json 失败: {e}")),
    }
}

fn save(path: &Path, kv: &KvFile) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建设置目录失败: {e}"))?;
    }
    let body = serde_json::to_vec_pretty(kv).map_err(|e| format!("序列化 ui-kv 失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &body).map_err(|e| format!("写 ui-kv 临时文件失败: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("落盘 ui-kv 失败: {e}")
    })
}

fn encode_value(value: &str) -> Result<String, String> {
    let blob = crate::platform::protect(value.as_bytes())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(blob))
}

fn decode_value(ct: &str) -> Result<String, String> {
    let blob = base64::engine::general_purpose::STANDARD
        .decode(ct.trim())
        .map_err(|e| format!("ui-kv 值不是合法 base64: {e}"))?;
    let plain = crate::platform::unprotect(&blob)?;
    String::from_utf8(plain).map_err(|e| format!("ui-kv 值不是合法 UTF-8: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "my-chat-compat-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        dir.join("ui-kv.json")
    }

    #[cfg(windows)]
    #[test]
    fn set_get_roundtrip_and_encrypted_on_disk() {
        let path = temp_path("roundtrip");
        set_at(&path, "whisper_model_size", "tiny").expect("写入");
        assert_eq!(get_at(&path, "whisper_model_size").as_deref(), Some("tiny"));
        assert_eq!(get_at(&path, "missing"), None);
        let raw = std::fs::read_to_string(&path).expect("读盘");
        assert!(!raw.contains("tiny"), "值不得明文落盘: {raw}");
        // 覆盖写
        set_at(&path, "whisper_model_size", "base").expect("覆盖");
        assert_eq!(get_at(&path, "whisper_model_size").as_deref(), Some("base"));
        let _ = std::fs::remove_dir_all(path.parent().expect("父目录"));
    }

    #[cfg(windows)]
    #[test]
    fn corrupt_file_is_treated_as_empty_for_reads() {
        let path = temp_path("corrupt");
        std::fs::create_dir_all(path.parent().expect("父目录")).expect("建目录");
        std::fs::write(&path, b"not json").expect("写坏文件");
        assert_eq!(get_at(&path, "k"), None);
        let _ = std::fs::remove_dir_all(path.parent().expect("父目录"));
    }
}
