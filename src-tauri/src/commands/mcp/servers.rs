//! MCP 服务器配置：持久化、env 加密迁移与命令。

use super::constants::{BLOCKED_ENV_KEYS, ENV_CIPHER_PREFIX};
use crate::db::encryption;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

// ── Server config (persisted in sled) ─────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct McpServer {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    /// Extra environment variables injected into the subprocess (key → value)
    #[serde(default)]
    pub env: HashMap<String, String>,
    /// 是否启用。旧记录没有该字段，升级后默认启用：缺字段时若解析失败，
    /// 整条 server 会在列表里静默消失，用户会以为配置丢了。
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    pub created_at: String,
}

fn default_enabled() -> bool {
    true
}

/// env 值加密：空值与已带前缀的值原样返回（幂等），其余走 DPAPI。
fn encrypt_env_value(value: &str) -> Result<String, String> {
    if value.is_empty() || value.starts_with(ENV_CIPHER_PREFIX) {
        return Ok(value.to_string());
    }
    encryption::encrypt(value).map(|cipher| format!("{ENV_CIPHER_PREFIX}{cipher}"))
}

/// 原地解密 env 值，返回 `true` 表示存在旧版明文（调用方应惰性迁移）。
///
/// 解不开的密文（换 Windows 账户 / 重装系统）按空值处理并落日志：若原样把
/// 密文交给子进程，MCP 服务器只会看到一个「格式怪异的 token」，更难排查。
fn decrypt_env_in_place(env: &mut HashMap<String, String>) -> bool {
    let mut legacy = false;
    for (key, value) in env.iter_mut() {
        if value.is_empty() {
            continue; // 空值不加密，也不算旧数据
        }
        let Some(cipher) = value.strip_prefix(ENV_CIPHER_PREFIX) else {
            legacy = true;
            continue;
        };
        match encryption::decrypt(cipher) {
            Ok(plain) => *value = plain,
            Err(e) => {
                crate::commands::chat::log_chat_error(&format!(
                    "MCP_ENV: 服务器 env「{key}」解密失败，本次按空值处理（需重新填写）: {e}"
                ));
                *value = String::new();
            }
        }
    }
    legacy
}

fn save_server_to(tree: &sled::Tree, s: &McpServer) -> Result<(), String> {
    // 只加密落盘副本；调用方持有的对象继续使用明文（前端编辑 / 启动子进程）。
    let mut stored = s.clone();
    for value in stored.env.values_mut() {
        *value = encrypt_env_value(value)?;
    }
    tree.insert(
        crate::db::key("ms", &s.id),
        serde_json::to_vec(&stored).map_err(|e| format!("Ser: {e}"))?,
    )
    .map_err(|e| format!("Save: {e}"))?;
    Ok(())
}

fn load_servers_from(tree: &sled::Tree) -> Vec<McpServer> {
    let mut list = Vec::new();
    for (_, v) in crate::db::scan_prefix(tree, "ms:") {
        let Ok(mut s) = serde_json::from_slice::<McpServer>(&v) else {
            continue;
        };
        let legacy = decrypt_env_in_place(&mut s.env);
        if legacy {
            // 惰性迁移：旧版明文 env 第一次被读出时就改写为密文。
            if let Err(e) = save_server_to(tree, &s) {
                crate::commands::chat::log_chat_error(&format!(
                    "MCP_ENV: 服务器「{}」env 惰性迁移失败（本次仍按明文使用）: {e}",
                    s.id
                ));
            }
        }
        list.push(s);
    }
    list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    list
}

pub fn list_servers() -> Result<Vec<McpServer>, String> {
    Ok(load_servers_from(&crate::db::tree("mcp_servers")?))
}

fn save_server(s: &McpServer) -> Result<(), String> {
    save_server_to(&crate::db::tree("mcp_servers")?, s)
}

fn delete_server(id: &str) -> Result<(), String> {
    crate::db::tree("mcp_servers")?
        .remove(crate::db::key("ms", id))
        .map_err(|e| format!("Del: {e}"))?;
    Ok(())
}

// ── Tauri commands ────────────────────────────────────────

#[tauri::command]
pub fn mcp_list_servers() -> Result<Vec<McpServer>, String> {
    list_servers()
}

/// RS-02 最小收口：只拒绝「必然导致子进程失控 / 提权」的配置，不做命令白名单
/// （自定义 MCP server 是产品能力，真正的闸门是三态权限询问）。
pub(super) fn validate_server(server: &McpServer) -> Result<(), String> {
    if server.command.trim().is_empty() {
        return Err("MCP 服务器 command 不能为空（否则无法启动子进程）".to_string());
    }
    for key in server.env.keys() {
        let upper = key.to_ascii_uppercase();
        if BLOCKED_ENV_KEYS.contains(&upper.as_str()) || upper.starts_with("DYLD_") {
            return Err(format!(
                "env 不允许覆盖高危变量 {key}：它会改变子进程的库/模块/解释器搜索路径，可能导致任意代码执行；如确需请直接写进 command"
            ));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn mcp_save_server(server: McpServer) -> Result<(), String> {
    validate_server(&server)?;
    save_server(&server)
}

#[tauri::command]
pub fn mcp_delete_server(id: String) -> Result<(), String> {
    delete_server(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::mcp::test_util::*;
    #[test]
    fn save_rejects_empty_command() {
        let err = validate_server(&mcp_server("   ", &[])).unwrap_err();
        assert!(err.contains("command"), "错误信息应说明 command：{err}");
    }

    #[test]
    fn save_rejects_dangerous_env_case_insensitively() {
        let keys = [
            "PATH",
            "path",
            "Node_Options",
            "NODE_PATH",
            "node_path",
            "LD_PRELOAD",
            "ld_preload",
            "LD_LIBRARY_PATH",
            "PYTHONPATH",
            "pythonpath",
            "PYTHONHOME",
            "PythonStartup",
            "BASH_ENV",
            "bash_env",
            "ENV",
            "RUBYOPT",
            "PERL5OPT",
            "DYLD_INSERT_LIBRARIES",
            "dyld_library_path",
        ];
        for key in keys {
            let s = mcp_server("node", &[(key, "x")]);
            let err = validate_server(&s).expect_err(&format!("高危 env 键 {key} 必须被拒绝"));
            assert!(err.contains(key), "错误信息应点名被拒的键 {key}");
        }
    }

    #[test]
    fn save_accepts_benign_env() {
        let s = mcp_server(
            "node",
            &[("FOO", "bar"), ("MCP_API_URL", "http://localhost")],
        );
        assert!(validate_server(&s).is_ok());
    }

    // ── 启用/禁用字段 ────────────────────────────────

    /// 旧记录没有 `enabled`：必须按启用解析，而不是整条记录读取失败消失。
    #[test]
    fn legacy_server_without_enabled_defaults_to_true() {
        let legacy = r#"{
            "id": "s1",
            "name": "旧服务器",
            "command": "node",
            "args": [],
            "env": {},
            "created_at": "2026-01-01T00:00:00.000Z"
        }"#;
        let parsed: McpServer = serde_json::from_str(legacy).expect("缺 enabled 必须能解析");
        assert!(parsed.enabled, "缺字段默认启用");
    }

    #[test]
    fn disabled_flag_survives_save_and_list() {
        let t = TempSledTree::new("enabled-roundtrip", "mcp_servers");
        let mut s = mcp_server("node", &[]);
        s.enabled = false;
        save_server_to(t.tree(), &s).expect("保存");

        let loaded = load_servers_from(t.tree());
        assert_eq!(loaded.len(), 1);
        assert!(!loaded[0].enabled, "禁用状态必须落库并原样返回");

        // 显式 true 同样保持
        let mut enabled = mcp_server("node", &[]);
        enabled.enabled = true;
        save_server_to(t.tree(), &enabled).expect("保存");
        assert!(load_servers_from(t.tree())[0].enabled);
    }

    // ── RS-15 审计脱敏 + 键唯一 ────────────────────────

    #[test]
    fn env_values_are_encrypted_at_rest_and_roundtrip() {
        let t = TempSledTree::new("env-roundtrip", "mcp_servers");
        let s = mcp_server("node", &[("GITHUB_TOKEN", "ghp_supersecret123")]);
        save_server_to(t.tree(), &s).expect("保存服务器");

        let raw = t
            .tree()
            .get(crate::db::key("ms", "s1"))
            .expect("读 key")
            .expect("记录存在");
        let text = String::from_utf8_lossy(&raw);
        assert!(
            !text.contains("ghp_supersecret123"),
            "env 明文不得落盘: {text}"
        );
        assert!(text.contains(ENV_CIPHER_PREFIX), "应写入密文前缀: {text}");

        let loaded = load_servers_from(t.tree());
        assert_eq!(loaded.len(), 1);
        assert_eq!(
            loaded[0].env.get("GITHUB_TOKEN").map(String::as_str),
            Some("ghp_supersecret123"),
            "启动子进程时必须拿到解密后的 env"
        );
    }

    #[test]
    fn legacy_plaintext_env_is_migrated_on_read() {
        let t = TempSledTree::new("env-migrate", "mcp_servers");
        let legacy = mcp_server("node", &[("GITHUB_TOKEN", "ghp_legacy_plain")]);
        let raw = serde_json::to_vec(&legacy).expect("序列化旧记录");
        t.tree()
            .insert(crate::db::key("ms", "s1"), raw)
            .expect("写入旧记录");

        let loaded = load_servers_from(t.tree());
        assert_eq!(loaded[0].env["GITHUB_TOKEN"], "ghp_legacy_plain");

        let stored = t
            .tree()
            .get(crate::db::key("ms", "s1"))
            .expect("读 key")
            .expect("记录存在");
        let text = String::from_utf8_lossy(&stored);
        assert!(
            !text.contains("ghp_legacy_plain"),
            "惰性迁移后不得残留明文: {text}"
        );
        assert!(text.contains(ENV_CIPHER_PREFIX));

        // 迁移后可反复读取、反复解密。
        let again = load_servers_from(t.tree());
        assert_eq!(again[0].env["GITHUB_TOKEN"], "ghp_legacy_plain");
    }

    #[test]
    fn empty_env_values_stay_empty_without_migration_churn() {
        let t = TempSledTree::new("env-empty", "mcp_servers");
        let s = mcp_server("node", &[("OPTIONAL", "")]);
        save_server_to(t.tree(), &s).expect("保存");
        let loaded = load_servers_from(t.tree());
        assert_eq!(loaded[0].env["OPTIONAL"], "");
    }

    // ── T-055 权限 / 授权参数校验 ─────────────────────
}
