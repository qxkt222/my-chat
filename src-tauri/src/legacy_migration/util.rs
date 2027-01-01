//! util — 迁移公共工具：哈希（sha256 + 纯 Rust SHA-1）、ISO 时间、原子写、引用名派生。

use std::fs::File;
use std::io::{BufWriter, Read as _, Write as _};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest as _, Sha256};

/// SHA-256（hex 小写）。
#[must_use]
pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

/// 流式计算文件 sha256 与字节数。
///
/// # Errors
/// 读文件失败。
pub fn sha256_file(path: &Path) -> Result<(u64, String), String> {
    let mut f = File::open(path).map_err(|e| format!("打开失败 {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| format!("读取失败 {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((total, hex::encode(hasher.finalize())))
}

/// SHA-1（hex 小写）。纯 Rust 实现（不新增 crate；只用于引用名 `_<sha1[:6]>` 后缀，
/// 与 Node 侧 `crypto.createHash('sha1')` 逐位一致）。
#[must_use]
pub fn sha1_hex(data: &[u8]) -> String {
    let mut h: [u32; 5] = [
        0x6745_2301,
        0xEFCD_AB89,
        0x98BA_DCFE,
        0x1032_5476,
        0xC3D2_E1F0,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(data.len() + 72);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for (i, word) in w.iter_mut().take(16).enumerate() {
            let b = &chunk[4 * i..4 * i + 4];
            *word = u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let t = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = t;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }
    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&word.to_be_bytes());
    }
    hex::encode(out)
}

/// 当前 unix 毫秒。
#[must_use]
pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// unix 毫秒 → `YYYY-MM-DDTHH:MM:SS.mmmZ`（UTC）。
#[must_use]
pub fn iso_from_unix_ms(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let millis = ms % 1000;
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let (hh, mm, ss) = (sod / 3600, (sod % 3600) / 60, sod % 60);
    format!("{year:04}-{month:02}-{day:02}T{hh:02}:{mm:02}:{ss:02}.{millis:03}Z")
}

/// 当前时间 ISO（UTC，毫秒）。
#[must_use]
pub fn now_iso() -> String {
    iso_from_unix_ms(now_unix_ms())
}

/// Howard Hinnant civil-from-days（1970-01-01 = day 0）。
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m as u32, d as u32)
}

/// 原子写（同目录临时文件 → fsync → rename 覆盖）。复用 `secrets::write_atomic`。
///
/// # Errors
/// 建目录/写/fsync/rename 失败。
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    crate::secrets::write_atomic(path, bytes).map_err(|e| e.to_string())
}

/// 原子写的流式版本：逐行写临时文件 → flush + `sync_all` → rename。
pub(crate) struct AtomicStream {
    tmp: std::path::PathBuf,
    dest: std::path::PathBuf,
    writer: Option<BufWriter<File>>,
}

impl AtomicStream {
    /// 在目标同目录创建临时文件。
    ///
    /// # Errors
    /// 建目录/创建文件失败。
    pub(crate) fn create(dest: &Path) -> Result<Self, String> {
        let parent = dest
            .parent()
            .ok_or_else(|| format!("路径无父目录: {}", dest.display()))?;
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("建目录失败 {}: {e}", parent.display()))?;
        let name = dest
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("staging");
        let tmp = parent.join(format!(
            ".{name}.tmp-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let f =
            File::create(&tmp).map_err(|e| format!("创建临时文件失败 {}: {e}", tmp.display()))?;
        Ok(Self {
            tmp,
            dest: dest.to_path_buf(),
            writer: Some(BufWriter::new(f)),
        })
    }

    /// 写一行（自动补 `\n`）。
    ///
    /// # Errors
    /// 写失败。
    pub(crate) fn write_line(&mut self, line: &str) -> Result<(), String> {
        let w = self
            .writer
            .as_mut()
            .ok_or_else(|| "AtomicStream 已关闭".to_string())?;
        w.write_all(line.as_bytes())
            .and_then(|()| w.write_all(b"\n"))
            .map_err(|e| format!("写临时文件失败: {e}"))
    }

    /// flush → fsync → rename 覆盖目标。失败时清理临时文件。
    ///
    /// # Errors
    /// flush/fsync/rename 失败。
    pub(crate) fn finish(mut self) -> Result<(), String> {
        let res = (|| -> std::io::Result<()> {
            let mut w = self.writer.take().expect("writer 只在 finish 取走一次");
            w.flush()?;
            let f = w
                .into_inner()
                .map_err(std::io::IntoInnerError::into_error)?;
            f.sync_all()?;
            drop(f);
            std::fs::rename(&self.tmp, &self.dest)?;
            Ok(())
        })();
        if let Err(e) = res {
            let _ = std::fs::remove_file(&self.tmp);
            return Err(format!("原子写 {} 失败: {e}", self.dest.display()));
        }
        Ok(())
    }
}

impl Drop for AtomicStream {
    fn drop(&mut self) {
        if self.writer.is_some() {
            let _ = std::fs::remove_file(&self.tmp);
        }
    }
}

// ── 引用名派生（FR-CRED-2 / R18）──────────────────────────────

/// 把任意字符串变成 `[A-Z0-9_]` 的大写片段：非 ASCII 字母数字 → `_`，连续下划线折叠，去首尾 `_`。
#[must_use]
pub fn sanitize_upper(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_us = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_uppercase());
            last_us = false;
        } else if !last_us {
            out.push('_');
            last_us = true;
        }
    }
    out.trim_matches('_').to_string()
}

/// 旧模型 `name` → routeId 的 slug：小写 ASCII 字母数字保留，其它字符 → `-`，折叠/去首尾，
/// 空则 `model`，最长 32 字符。
#[must_use]
pub fn slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    let base = if trimmed.is_empty() {
        "model".to_string()
    } else {
        trimmed
    };
    if base.len() > 32 {
        base[..32].trim_end_matches('-').to_string()
    } else {
        base
    }
}

/// 02 §4.3：`routeId = mc-<slug(name)>-<sha1(name)[:6]>`。
#[must_use]
pub fn route_id(legacy_name: &str) -> String {
    let h = sha1_hex(legacy_name.as_bytes());
    format!("mc-{}-{}", slug(legacy_name), &h[..6])
}

fn with_hash_suffix(prefix: &str, body: &str, hash_source: &str) -> String {
    let hash = sha1_hex(hash_source.as_bytes());
    let suffix = format!("_{}", hash[..6].to_ascii_uppercase());
    // 总长 ≤ 64：prefix + body + suffix
    let max_body = 64usize.saturating_sub(prefix.len() + suffix.len());
    let trimmed: String = body.chars().take(max_body).collect();
    let trimmed = trimmed.trim_end_matches('_');
    format!("{prefix}{trimmed}{suffix}")
}

/// 模型凭据引用名：`MYCHAT_MODEL_<ROUTE_ID 大写，非 [A-Z0-9] → _>`（R18）。
#[must_use]
pub fn model_ref(legacy_name: &str) -> String {
    format!("MYCHAT_MODEL_{}", sanitize_upper(&route_id(legacy_name)))
}

/// 设置类凭据引用名：`MYCHAT_SETTING_<KEY 大写去符号>`；超长追加 `_<sha1[:6]>`。
#[must_use]
pub fn setting_ref(key: &str) -> String {
    let prefix = "MYCHAT_SETTING_";
    let body = sanitize_upper(key);
    let candidate = format!("{prefix}{body}");
    if candidate.len() <= 64 && !body.is_empty() {
        candidate
    } else {
        with_hash_suffix(prefix, &body, key)
    }
}

/// 模板适配器凭据引用名：`MYCHAT_TPL_<ADAPTERID 大写去符号>`；空/超长追加 `_<sha1[:6]>`。
#[must_use]
pub fn template_ref(adapter_id: &str) -> String {
    let prefix = "MYCHAT_TPL_";
    let body = sanitize_upper(adapter_id);
    if body.is_empty() {
        // id 中没有 ASCII 字母数字（如纯中文）：用固定片段；撞名由调用方加 `_<sha1[:6]>` 后缀消解
        return format!("{prefix}ADAPTER");
    }
    let candidate = format!("{prefix}{body}");
    if candidate.len() <= 64 {
        candidate
    } else {
        with_hash_suffix(prefix, &body, adapter_id)
    }
}

/// MCP env 凭据引用名：`MYCHAT_MCP_<ID>_<VAR>`（ID/VAR = 大写去符号）；超长追加 `_<sha1[:6]>`。
#[must_use]
pub fn mcp_ref(server_id: &str, var_name: &str) -> String {
    let id = sanitize_upper(server_id);
    let var = sanitize_upper(var_name);
    let id = if id.is_empty() {
        "SERVER".to_string()
    } else {
        id
    };
    let var = if var.is_empty() {
        "VAR".to_string()
    } else {
        var
    };
    let candidate = format!("MYCHAT_MCP_{id}_{var}");
    if candidate.len() <= 64 {
        candidate
    } else {
        let hash_source = format!("{server_id}\u{1f}{var_name}");
        with_hash_suffix(&format!("MYCHAT_MCP_{id}_"), &var, &hash_source)
    }
}

/// 敏感设置键判定（沿用旧 `db/settings/sanitize.rs:178-191`）：精确 `connection_profiles`，
/// 或后缀 `_key` / `_secret` / `_token` / `_password`（大小写不敏感）。
#[must_use]
pub fn is_sensitive_key(key_name: &str) -> bool {
    let k = key_name.trim().to_ascii_lowercase();
    k == "connection_profiles"
        || ["_key", "_secret", "_token", "_password"]
            .iter()
            .any(|suffix| k.ends_with(suffix))
}

/// 相对路径统一为正斜杠（写入 manifest / ledger）。
#[must_use]
#[allow(dead_code)] // 单测辅助
pub fn forward_slashes(rel: &Path) -> String {
    rel.components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha1_matches_known_vectors() {
        assert_eq!(sha1_hex(b""), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(sha1_hex(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(
            sha1_hex(b"The quick brown fox jumps over the lazy dog"),
            "2fd4e1c67a2d28fced849ee1bb76e7391b93eb12"
        );
        // 两个块 + 长度 56 边界
        assert_eq!(
            sha1_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
        );
        assert_eq!(
            sha1_hex(&vec![b'a'; 1_000_000]),
            "34aa973cd4c4daa4f61eeb2bdbad27316534016f"
        );
    }

    #[test]
    fn sha256_matches_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn iso_formatting_is_utc_with_millis() {
        assert_eq!(iso_from_unix_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            iso_from_unix_ms(1_700_000_000_123),
            "2023-11-14T22:13:20.123Z"
        );
        assert_eq!(
            iso_from_unix_ms(1_709_164_800_000),
            "2024-02-29T00:00:00.000Z"
        );
        assert_eq!(
            iso_from_unix_ms(1_735_689_599_999),
            "2024-12-31T23:59:59.999Z"
        );
        let now = now_iso();
        assert_eq!(now.len(), 24, "{now}");
        assert!(now.ends_with('Z'));
    }

    #[test]
    fn ref_names_follow_frozen_rules() {
        // R18 内置路由例
        let rid = route_id("DeepSeek");
        assert!(
            rid.starts_with("mc-deepseek-") && rid.len() == "mc-deepseek-".len() + 6,
            "{rid}"
        );
        let rid2 = route_id("qwen-dashscope");
        assert!(rid2.starts_with("mc-qwen-dashscope-"), "{rid2}");
        assert_eq!(route_id("DeepSeek"), route_id("DeepSeek"), "确定性");
        // 中文/符号 name
        let rid_cn = route_id("我的模型 A");
        assert!(
            rid_cn.starts_with("mc-") && rid_cn.len() <= "mc-".len() + 32 + 7,
            "{rid_cn}"
        );
        assert_eq!(slug("   "), "model");
        assert_eq!(slug("a".repeat(40).as_str()).len(), 32);
        assert_eq!(slug("A_B..c"), "a-b-c");

        // model ref
        let mr = model_ref("DeepSeek");
        assert!(mr.starts_with("MYCHAT_MODEL_MC_DEEPSEEK_"), "{mr}");
        assert!(crate::secrets::valid_ref_name(&mr));
        assert_eq!(mr, format!("MYCHAT_MODEL_{}", sanitize_upper(&rid)));
        assert!(crate::secrets::valid_ref_name(&model_ref("我的模型 A")));
        // setting ref
        assert_eq!(
            setting_ref("search_tavily_key"),
            "MYCHAT_SETTING_SEARCH_TAVILY_KEY"
        );
        assert_eq!(
            setting_ref("webdav.password"),
            "MYCHAT_SETTING_WEBDAV_PASSWORD"
        );
        assert!(crate::secrets::valid_ref_name(&setting_ref(
            "connection_profiles"
        )));
        let long_key = format!("x_{}", "y".repeat(80));
        let lr = setting_ref(&long_key);
        assert!(
            lr.len() <= 64 && crate::secrets::valid_ref_name(&lr),
            "{lr} ({})",
            lr.len()
        );
        // template ref
        assert_eq!(template_ref("my-adapter.1"), "MYCHAT_TPL_MY_ADAPTER_1");
        assert_eq!(template_ref(""), "MYCHAT_TPL_ADAPTER");
        assert!(crate::secrets::valid_ref_name(&template_ref("")));
        // mcp ref
        assert_eq!(mcp_ref("3f2a", "TOKEN"), "MYCHAT_MCP_3F2A_TOKEN");
        assert_eq!(
            mcp_ref("my-server", "apiKey"),
            "MYCHAT_MCP_MY_SERVER_APIKEY"
        );
        assert!(crate::secrets::valid_ref_name(&mcp_ref("3f2a", "TOKEN")));
        let long_var = format!("VAR_{}", "Z".repeat(80));
        let lm = mcp_ref("srv", &long_var);
        assert!(
            lm.len() <= 64 && crate::secrets::valid_ref_name(&lm),
            "{lm} ({})",
            lm.len()
        );
        // sanitize
        assert_eq!(sanitize_upper("--a__b..C9--"), "A_B_C9");
        assert_eq!(sanitize_upper("中文"), "");
    }

    #[test]
    fn sensitive_key_rule_matches_legacy() {
        for k in [
            "connection_profiles",
            "Connection_Profiles",
            "deepl_key",
            "draw_api_key",
            "search_tavily_key",
            "search_searxng_password",
            "webdav_password",
            "foo_token",
            "foo_SECRET",
        ] {
            assert!(is_sensitive_key(k), "{k}");
        }
        for k in [
            "active_model",
            "regex_rules",
            "theme",
            "keyboard",
            "api_key_name",
            "secretary",
        ] {
            assert!(!is_sensitive_key(k), "{k}");
        }
    }

    #[test]
    fn atomic_stream_replaces_destination_and_cleans_temp() {
        let dir = std::env::temp_dir().join(format!(
            "my-chat-atomic-stream-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let dest = dir.join("nested").join("out.jsonl");
        let mut s = AtomicStream::create(&dest).unwrap();
        s.write_line("{\"a\":1}").unwrap();
        s.write_line("{\"b\":2}").unwrap();
        s.finish().unwrap();
        assert_eq!(
            std::fs::read_to_string(&dest).unwrap(),
            "{\"a\":1}\n{\"b\":2}\n"
        );
        // 覆盖写
        let mut s = AtomicStream::create(&dest).unwrap();
        s.write_line("x").unwrap();
        s.finish().unwrap();
        assert_eq!(std::fs::read_to_string(&dest).unwrap(), "x\n");
        let names: Vec<_> = std::fs::read_dir(dest.parent().unwrap())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(
            names,
            vec!["out.jsonl".to_string()],
            "不得残留临时文件: {names:?}"
        );
        // 未 finish 的 drop 清理临时文件
        {
            let mut s = AtomicStream::create(&dir.join("drop-me.jsonl")).unwrap();
            s.write_line("partial").unwrap();
        }
        assert!(!dir.join("drop-me.jsonl").exists());
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert!(names.iter().all(|n| !n.contains(".tmp-")), "{names:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
