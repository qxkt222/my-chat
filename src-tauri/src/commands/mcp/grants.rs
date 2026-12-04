//! 临时授权：持久化、过期计算与命令。

use super::clock::chrono_now_secs;
use super::constants::KEY_PART_SEP;
use super::permissions::validate_key_parts;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct McpGrant {
    pub server_id: String,
    pub tool: String,
    pub expires_at: i64, // unix 秒;0 = 不自动过期
}

fn grant_key(server_id: &str, tool: &str) -> Vec<u8> {
    crate::db::key("mg", &format!("{server_id}{KEY_PART_SEP}{tool}"))
}

fn legacy_grant_key(server_id: &str, tool: &str) -> Vec<u8> {
    crate::db::key("mg", &format!("{server_id}:{tool}"))
}

/// 读取临时授权并迁移旧版键；过期授权跳过。
fn load_grants_from(t: &sled::Tree) -> Vec<McpGrant> {
    let mut list = Vec::new();
    let now = chrono_now_secs();
    for (raw_key, v) in crate::db::scan_prefix(t, "mg:") {
        let Ok(g) = serde_json::from_slice::<McpGrant>(&v) else {
            continue;
        };
        let expected = grant_key(&g.server_id, &g.tool);
        if raw_key != expected {
            let _ = t.insert(expected, v);
            let _ = t.remove(&raw_key);
        }
        if g.expires_at > 0 && g.expires_at < now {
            continue; // 过期授权跳过
        }
        list.push(g);
    }
    list
}

pub fn list_grants() -> Result<Vec<McpGrant>, String> {
    Ok(load_grants_from(&crate::db::tree("mcp_grants")?))
}

fn save_grant_to(t: &sled::Tree, g: &McpGrant) -> Result<(), String> {
    validate_key_parts(&g.server_id, &g.tool)?;
    let value = serde_json::to_vec(g).map_err(|e| format!("Ser: {e}"))?;
    let key = grant_key(&g.server_id, &g.tool);
    t.insert(key.clone(), value)
        .map_err(|e| format!("Save: {e}"))?;
    let legacy = legacy_grant_key(&g.server_id, &g.tool);
    if legacy != key {
        let _ = t.remove(legacy);
    }
    Ok(())
}

fn save_grant(g: &McpGrant) -> Result<(), String> {
    save_grant_to(&crate::db::tree("mcp_grants")?, g)
}

fn delete_grant(server_id: &str, tool: &str) -> Result<(), String> {
    let t = crate::db::tree("mcp_grants")?;
    t.remove(grant_key(server_id, tool))
        .map_err(|e| format!("Del: {e}"))?;
    let _ = t.remove(legacy_grant_key(server_id, tool));
    Ok(())
}

/// 临时授权上限：365 天。既防止「填个天文数字 = 永久授权」，也让 *60 不溢出。
const MAX_GRANT_MINUTES: i64 = 525_600;

/// 计算授权过期时间（unix 秒；0 = 长期）。负数曾被当成「长期」且 `*60` 可溢出
/// 成负的 `expires_at`，等于永久授权（T-055），这里统一拒绝。
fn grant_expiry_secs(now: i64, grant_minutes: i64) -> Result<i64, String> {
    if !(0..=MAX_GRANT_MINUTES).contains(&grant_minutes) {
        return Err(format!(
            "grant_minutes 必须在 0..={MAX_GRANT_MINUTES} 之间（收到 {grant_minutes}）"
        ));
    }
    if grant_minutes == 0 {
        return Ok(0);
    }
    grant_minutes
        .checked_mul(60)
        .and_then(|secs| now.checked_add(secs))
        .ok_or_else(|| "授权过期时间计算溢出".to_string())
}

/// `临时授权:grant_minutes>0` 时带过期,0 = 长期
#[tauri::command]
pub fn mcp_grant_tool(server_id: String, tool: String, grant_minutes: i64) -> Result<(), String> {
    let expires = grant_expiry_secs(chrono_now_secs(), grant_minutes)?;
    save_grant(&McpGrant {
        server_id,
        tool,
        expires_at: expires,
    })
}

#[tauri::command]
pub fn mcp_revoke_tool(server_id: String, tool: String) -> Result<(), String> {
    delete_grant(&server_id, &tool)
}

#[tauri::command]
pub fn mcp_list_grants() -> Result<Vec<McpGrant>, String> {
    list_grants()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::mcp::test_util::*;
    #[test]
    fn grant_minutes_range_and_overflow_are_rejected() {
        assert_eq!(grant_expiry_secs(1_000, 0).expect("0 = 长期"), 0);
        assert_eq!(
            grant_expiry_secs(1_000, 60).expect("60 分钟"),
            1_000 + 3_600
        );
        assert!(grant_expiry_secs(1_000, -1).is_err(), "负数必须拒绝");
        assert!(
            grant_expiry_secs(1_000, MAX_GRANT_MINUTES + 1).is_err(),
            "超过上限必须拒绝"
        );
        assert!(
            grant_expiry_secs(i64::MAX - 1, MAX_GRANT_MINUTES).is_err(),
            "时间加法溢出必须返回 Err，而不是负的过期时间"
        );
    }

    // ── T-056 权限键编码 ───────────────────────────────

    #[test]
    fn grant_keys_with_colons_do_not_collide() {
        let t = TempSledTree::new("grant-colon", "mcp_grants");
        save_grant_to(
            t.tree(),
            &McpGrant {
                server_id: "a:b".into(),
                tool: "c".into(),
                expires_at: 0,
            },
        )
        .expect("第一组");
        save_grant_to(
            t.tree(),
            &McpGrant {
                server_id: "a".into(),
                tool: "b:c".into(),
                expires_at: 0,
            },
        )
        .expect("第二组");
        assert_eq!(load_grants_from(t.tree()).len(), 2);
    }

    // ── T-054 按值脱敏 ─────────────────────────────────
}
