//! 三态权限策略：持久化、校验与判定。

use super::constants::KEY_PART_SEP;
use super::grants::McpGrant;
use serde::{Deserialize, Serialize};

/// 权限策略:allow / ask / deny(按工具;`*` 为通配服务器级)。存 sled `mcp_permissions`。
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct McpPermission {
    pub server_id: String,
    pub tool: String,   // "*" = 全部工具
    pub action: String, // "allow" | "ask" | "deny"
}

/// 权限键：`mp:` + `server_id` + US + `tool`。`server_id` / `tool` 里的冒号不再
/// 参与拼接，`("a:b","c")` 与 `("a","b:c")` 不会映射到同一个键（T-056）。
fn permission_key(server_id: &str, tool: &str) -> Vec<u8> {
    crate::db::key("mp", &format!("{server_id}{KEY_PART_SEP}{tool}"))
}

/// 旧版冒号拼接键，仅用于迁移与清理。
fn legacy_permission_key(server_id: &str, tool: &str) -> Vec<u8> {
    crate::db::key("mp", &format!("{server_id}:{tool}"))
}

/// 读取权限并把旧版键迁移到 US 分隔格式；迁移失败不阻塞读取。
fn load_permissions_from(t: &sled::Tree) -> Vec<McpPermission> {
    let mut list = Vec::new();
    for (raw_key, v) in crate::db::scan_prefix(t, "mp:") {
        let Ok(p) = serde_json::from_slice::<McpPermission>(&v) else {
            continue;
        };
        let expected = permission_key(&p.server_id, &p.tool);
        if raw_key != expected {
            let _ = t.insert(expected, v);
            let _ = t.remove(&raw_key);
        }
        list.push(p);
    }
    list
}

pub fn list_permissions() -> Result<Vec<McpPermission>, String> {
    Ok(load_permissions_from(&crate::db::tree("mcp_permissions")?))
}

fn save_permission_to(t: &sled::Tree, p: &McpPermission) -> Result<(), String> {
    validate_key_parts(&p.server_id, &p.tool)?;
    let value = serde_json::to_vec(p).map_err(|e| format!("Ser: {e}"))?;
    let key = permission_key(&p.server_id, &p.tool);
    t.insert(key.clone(), value)
        .map_err(|e| format!("Save: {e}"))?;
    let legacy = legacy_permission_key(&p.server_id, &p.tool);
    if legacy != key {
        // 清掉迁移前的旧键，避免删除/覆盖后旧记录「复活」。
        let _ = t.remove(legacy);
    }
    Ok(())
}

pub(super) fn save_permission(p: &McpPermission) -> Result<(), String> {
    save_permission_to(&crate::db::tree("mcp_permissions")?, p)
}

fn delete_permission_from(t: &sled::Tree, server_id: &str, tool: &str) -> Result<(), String> {
    t.remove(permission_key(server_id, tool))
        .map_err(|e| format!("Del: {e}"))?;
    let _ = t.remove(legacy_permission_key(server_id, tool));
    Ok(())
}

fn delete_permission(server_id: &str, tool: &str) -> Result<(), String> {
    delete_permission_from(&crate::db::tree("mcp_permissions")?, server_id, tool)
}

/// 权限 action 白名单。旧实现不校验，拼错（如 `alow`）会静默退化成 Ask，
/// 用户以为设好了策略，实际每次都在弹窗（T-055）。
fn validate_permission_action(action: &str) -> Result<(), String> {
    match action {
        "allow" | "ask" | "deny" | "clear" => Ok(()),
        other => Err(format!(
            "权限 action 只能是 allow / ask / deny / clear（收到 {other}）"
        )),
    }
}

/// `server_id` / `tool` 不得包含键分隔符，否则权限键无法唯一反解。
pub(super) fn validate_key_parts(server_id: &str, tool: &str) -> Result<(), String> {
    if server_id.contains(KEY_PART_SEP) || tool.contains(KEY_PART_SEP) {
        return Err("server_id / tool 不能包含分隔符 \\u{1f}".to_string());
    }
    Ok(())
}

/// 一次调用的授权结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PermissionDecision {
    Allow,
    Ask,
    Deny,
}

/// 纯函数权限判定（便于单测，不触碰 sled）：
///
/// 优先级（高 → 低）：
/// 1. 工具级 deny / 服务器级 `*` deny → Deny（deny 永远最高）
/// 2. 工具级 allow → Allow
/// 3. 工具级 ask → Ask（更具体的策略盖过通配）
/// 4. 服务器级 `*` allow → Allow
/// 5. 服务器级 `*` ask → Ask
/// 6. 有效临时授权（工具级或 `*`）→ Allow
/// 7. 其余（含完全未配置）→ **Ask**
///
/// 第 7 条是本轮行为变更的核心：以前未配置 = 直接放行。
pub(super) fn decide_permission(
    perms: &[McpPermission],
    grants: &[McpGrant],
    server_id: &str,
    tool: &str,
) -> PermissionDecision {
    let hit = |want_tool: &str, action: &str| {
        perms
            .iter()
            .any(|p| p.server_id == server_id && p.tool == want_tool && p.action == action)
    };

    if hit(tool, "deny") || hit("*", "deny") {
        return PermissionDecision::Deny;
    }
    if hit(tool, "allow") {
        return PermissionDecision::Allow;
    }
    if hit(tool, "ask") {
        return PermissionDecision::Ask;
    }
    if hit("*", "allow") {
        return PermissionDecision::Allow;
    }
    if hit("*", "ask") {
        return PermissionDecision::Ask;
    }
    if grants
        .iter()
        .any(|g| g.server_id == server_id && (g.tool == "*" || g.tool == tool))
    {
        return PermissionDecision::Allow;
    }
    PermissionDecision::Ask
}

#[tauri::command]
pub fn mcp_set_permission(server_id: String, tool: String, action: String) -> Result<(), String> {
    validate_permission_action(&action)?;
    if action == "clear" {
        return delete_permission(&server_id, &tool);
    }
    save_permission(&McpPermission {
        server_id,
        tool,
        action,
    })
}

#[tauri::command]
pub fn mcp_list_permissions() -> Result<Vec<McpPermission>, String> {
    list_permissions()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::mcp::test_util::*;
    #[test]
    fn unconfigured_tool_is_ask_not_allow() {
        // 行为变更核心：没配权限 = 每次询问，而不是旧的「默认放行」。
        assert_eq!(
            decide_permission(&[], &[], "s1", "t1"),
            PermissionDecision::Ask
        );
    }

    #[test]
    fn explicit_ask_is_ask() {
        assert_eq!(
            decide_permission(&[perm("s1", "t1", "ask")], &[], "s1", "t1"),
            PermissionDecision::Ask
        );
    }

    #[test]
    fn tool_deny_beats_server_allow() {
        assert_eq!(
            decide_permission(
                &[perm("s1", "t1", "deny"), perm("s1", "*", "allow")],
                &[grant("s1", "t1")],
                "s1",
                "t1"
            ),
            PermissionDecision::Deny
        );
    }

    #[test]
    fn server_deny_beats_tool_allow() {
        assert_eq!(
            decide_permission(
                &[perm("s1", "t1", "allow"), perm("s1", "*", "deny")],
                &[],
                "s1",
                "t1"
            ),
            PermissionDecision::Deny
        );
    }

    #[test]
    fn tool_allow_allows() {
        assert_eq!(
            decide_permission(&[perm("s1", "t1", "allow")], &[], "s1", "t1"),
            PermissionDecision::Allow
        );
    }

    #[test]
    fn server_wildcard_allow_allows() {
        assert_eq!(
            decide_permission(&[perm("s1", "*", "allow")], &[], "s1", "t1"),
            PermissionDecision::Allow
        );
    }

    #[test]
    fn explicit_tool_ask_beats_server_allow() {
        // 更具体的工具级 ask 必须盖过服务器级 allow，否则用户设的「询问」是摆设。
        assert_eq!(
            decide_permission(
                &[perm("s1", "t1", "ask"), perm("s1", "*", "allow")],
                &[],
                "s1",
                "t1"
            ),
            PermissionDecision::Ask
        );
    }

    #[test]
    fn valid_grant_allows() {
        assert_eq!(
            decide_permission(&[], &[grant("s1", "t1")], "s1", "t1"),
            PermissionDecision::Allow
        );
        assert_eq!(
            decide_permission(&[], &[grant("s1", "*")], "s1", "t1"),
            PermissionDecision::Allow
        );
    }

    #[test]
    fn permission_of_other_server_or_tool_does_not_leak() {
        assert_eq!(
            decide_permission(
                &[
                    perm("other", "t1", "allow"),
                    perm("s1", "other-tool", "allow")
                ],
                &[grant("other", "t1")],
                "s1",
                "t1"
            ),
            PermissionDecision::Ask
        );
    }

    // ── RS-02 保存校验 ─────────────────────────────────

    #[test]
    fn permission_action_whitelist() {
        for ok in ["allow", "ask", "deny", "clear"] {
            assert!(
                validate_permission_action(ok).is_ok(),
                "{ok} 应为合法 action"
            );
        }
        let err = validate_permission_action("alow").expect_err("拼错的 action 必须报错");
        assert!(err.contains("alow"), "错误应点名非法值：{err}");
    }

    #[test]
    fn permission_keys_with_colons_do_not_collide() {
        let t = TempSledTree::new("perm-colon", "mcp_permissions");
        let a = perm("a:b", "c", "allow");
        let b = perm("a", "b:c", "deny");
        save_permission_to(t.tree(), &a).expect("保存第一组");
        save_permission_to(t.tree(), &b).expect("保存第二组");

        let list = load_permissions_from(t.tree());
        assert_eq!(list.len(), 2, "两组权限不得互相覆盖: {list:?}");
        assert!(list.iter().any(|p| p == &a));
        assert!(list.iter().any(|p| p == &b));
    }

    #[test]
    fn legacy_permission_key_is_migrated() {
        let t = TempSledTree::new("perm-migrate", "mcp_permissions");
        let p = perm("s1", "t1", "allow");
        t.tree()
            .insert(
                legacy_permission_key("s1", "t1"),
                serde_json::to_vec(&p).expect("序列化"),
            )
            .expect("写入旧键");

        let list = load_permissions_from(t.tree());
        assert_eq!(list.len(), 1);
        assert!(t
            .tree()
            .get(legacy_permission_key("s1", "t1"))
            .expect("读旧键")
            .is_none());
        assert!(t
            .tree()
            .get(permission_key("s1", "t1"))
            .expect("读新键")
            .is_some());
    }
}
