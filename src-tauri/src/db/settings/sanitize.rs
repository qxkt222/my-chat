// src/db/settings.rs :: sanitize (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{encryption, key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

use super::keys::{get_setting_in, save_setting_in};

use super::model::ModelConfig;

/// 一次模型自愈的明细；由调用方据此落日志（自愈本身不得静默）。
#[derive(Debug, Default)]
pub(crate) struct SanitizeReport {
    /// (模型名, 补全后的 `api_url`)
    pub(crate) repaired: Vec<(String, String)>,
    /// 无法修复的模型名 / 损坏记录的键
    pub(crate) unusable: Vec<String>,
    /// `active_model` 因只是首尾空格不同而被重映射时的 (原值, 新值)
    pub(crate) remapped_active: Option<(String, String)>,
    /// `active_model` 因指向不可用模型而被清空时的原值
    pub(crate) cleared_active: Option<String>,
}

/// `api_url` 归一化结果。
pub(crate) enum ModelUrlCheck {
    /// 已是 http(s)，值可能被去掉首尾空白/尾斜杠
    Valid(String),
    /// 缺 scheme，已补 `http://`
    Repaired(String),
    /// 非 http(s) 或格式不可识别
    Unusable,
}

/// 去掉首尾空白与尾斜杠；不改变其余部分。
pub(crate) fn strip_url_tail(url: &str) -> String {
    url.trim().trim_end_matches('/').to_string()
}

/// 取 `scheme://authority...` 中的 authority；空 authority 视为无效。
pub(crate) fn url_authority(url: &str) -> Option<&str> {
    let idx = url.find("://")?;
    let rest = &url[idx + 3..];
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    if host_port.is_empty() || host_port.starts_with(':') {
        return None;
    }
    Some(authority)
}

/// 无 scheme 的输入是否「像主机名」——避免把误贴的 API key（如 `sk-xxx`）
/// 补成 `http://sk-xxx` 后当成可用地址。
pub(crate) fn looks_like_host(authority: &str) -> bool {
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    if let Some(rest) = host_port.strip_prefix('[') {
        // IPv6 字面量：[::1] / [::1]:11434
        return rest.find(']').is_some_and(|end| end > 0);
    }
    let (host, has_port) = host_port
        .rsplit_once(':')
        .map_or((host_port, false), |(h, p)| {
            (h, !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
        });
    !host.is_empty() && (has_port || host.contains('.') || host.eq_ignore_ascii_case("localhost"))
}

/// 把用户输入归一化为可用的 http(s) 地址。
pub(crate) fn normalize_api_url(raw: &str) -> ModelUrlCheck {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return ModelUrlCheck::Unusable;
    }
    if let Some(idx) = trimmed.find("://") {
        let scheme = &trimmed[..idx];
        if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
            return ModelUrlCheck::Unusable;
        }
        if url_authority(trimmed).is_none() {
            return ModelUrlCheck::Unusable;
        }
        return ModelUrlCheck::Valid(strip_url_tail(trimmed));
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return ModelUrlCheck::Unusable;
    }
    let candidate = format!("http://{trimmed}");
    match url_authority(&candidate) {
        Some(authority) if looks_like_host(authority) => {
            ModelUrlCheck::Repaired(strip_url_tail(&candidate))
        }
        _ => ModelUrlCheck::Unusable,
    }
}

/// 可测试的核心：`models` / `settings` 由调用方传入（生产环境是全局 sled tree）。
pub(crate) fn sanitize_models_in(
    models: &sled::Tree,
    settings: &sled::Tree,
) -> Result<SanitizeReport, String> {
    let mut report = SanitizeReport::default();
    let mut usable: Vec<String> = Vec::new();
    // T-037：扫描 IO 错误向上传播，不能拿半份模型列表做自愈
    for (k, v) in try_scan_prefix(models, "m:")? {
        let Ok(mut m) = serde_json::from_slice::<ModelConfig>(&v) else {
            // 解析失败的记录也保留：删除等于静默销毁用户可能还能手工抢救的数据
            report
                .unusable
                .push(String::from_utf8_lossy(&k).into_owned());
            continue;
        };
        match normalize_api_url(&m.api_url) {
            ModelUrlCheck::Valid(url) => {
                if url != m.api_url {
                    m.api_url = url;
                    let bytes = serde_json::to_vec(&m).map_err(|e| format!("Ser: {e}"))?;
                    models.insert(k, bytes).map_err(|e| format!("Heal: {e}"))?;
                }
                usable.push(m.name);
            }
            ModelUrlCheck::Repaired(url) => {
                m.api_url.clone_from(&url);
                let bytes = serde_json::to_vec(&m).map_err(|e| format!("Ser: {e}"))?;
                models.insert(k, bytes).map_err(|e| format!("Heal: {e}"))?;
                report.repaired.push((m.name.clone(), url));
                usable.push(m.name);
            }
            ModelUrlCheck::Unusable => report.unusable.push(m.name),
        }
    }
    // active_model 只指向可用模型；指向不可用/不存在的记录时清空，
    // 并把原值带回报告 —— 调用方必须落日志，不能静默清空。
    let active = get_setting_in(settings, "active_model").unwrap_or_default();
    if !active.is_empty() && !usable.iter().any(|n| n == &active) {
        if let Some(found) = usable.iter().find(|n| n.as_str() == active.trim()) {
            save_setting_in(settings, "active_model", found)?;
            report.remapped_active = Some((active.clone(), found.clone()));
        } else {
            save_setting_in(settings, "active_model", "")?;
            report.cleared_active = Some(active.clone());
        }
    }
    Ok(report)
}

/// 启动自愈：修复 / 保留模型记录，**绝不静默整条删除**。
///
/// - 缺 scheme（`localhost:11434/v1`）→ 补 `http://` 并写回，落
///   `chat_errors.log`（与 `log_diag` 同一出口）；
/// - 非 http(s) / JSON 损坏 → 记录保留但跳过，不参与 `active_model` 校验；
/// - `active_model` 指向不可用记录 → 清空，并在日志里写明原值与原因。
pub fn sanitize_models() -> Result<(), String> {
    let models = tree("models")?;
    let settings = tree("settings")?;
    let report = sanitize_models_in(&models, &settings)?;
    for (name, url) in &report.repaired {
        crate::commands::chat::log_chat_error(&format!(
            "MODEL_URL_HEAL: 模型「{name}」缺少 http(s) scheme，已自动补全为 {url}（记录已保留）"
        ));
    }
    for name in &report.unusable {
        crate::commands::chat::log_chat_error(&format!(
            "MODEL_URL_HEAL: 模型「{name}」的 api_url 不是 http(s) 或记录损坏，记录已保留但不可用"
        ));
    }
    if let Some((from, to)) = &report.remapped_active {
        crate::commands::chat::log_chat_error(&format!(
            "MODEL_URL_HEAL: active_model「{from}」已修正为「{to}」"
        ));
    }
    if let Some(name) = &report.cleared_active {
        crate::commands::chat::log_chat_error(&format!(
            "MODEL_URL_HEAL: active_model「{name}」指向不可用模型，已清空 active_model；模型记录保留，请在设置中重新选择"
        ));
    }
    Ok(())
}

/// 某个设置键是否承载敏感数据（API key / token / 密码等）。
///
/// 规则（大小写不敏感）：
/// - 精确匹配 `connection_profiles`（内含各连接的 `api_key`）
/// - 后缀匹配 `_key` / `_secret` / `_token` / `_password`
#[must_use]
pub fn is_sensitive_key(key_name: &str) -> bool {
    let k = key_name.trim().to_ascii_lowercase();
    k == "connection_profiles"
        || ["_key", "_secret", "_token", "_password"]
            .iter()
            .any(|suffix| k.ends_with(suffix))
}

/// 旧版本把敏感键当普通 KV 明文存；读到时就地重写为密文（best-effort，
/// 失败不影响本次返回——数据仍在，只是这次没迁移成功）。
pub(crate) fn migrate_plaintext_sensitive(t: &sled::Tree, key_name: &str, stored: &str) {
    if !is_sensitive_key(key_name) || stored.is_empty() {
        return;
    }
    if let Ok(enc) = encryption::encrypt(stored) {
        let _ = t.insert(key("s", key_name), format!("ENC:{enc}").as_bytes());
    }
}
