//! 对话模式 MCP 工具白名单。

use super::constants::KEY_PART_SEP;

/// 白名单持久化 tree 名。
pub(super) const LITE_TOOLS_TREE: &str = "mcp_lite_tools";

/// 键内分隔符：用 US(0x1F) 而非 `:`，避免与 `server_id` / `tool` 中的冒号冲突。
const LITE_KEY_SEP: char = KEY_PART_SEP;

/// 白名单条目的值语义：`"1"` = 允许；`"0"` = 在 `*` 通配下的显式排除。
/// 只有允许项才是真正的「白名单」，排除项只用于让逐工具取消生效（T-101）。
const LITE_ALLOW: &[u8] = b"1";
const LITE_DENY: &[u8] = b"0";

fn lite_tool_key(server_id: &str, tool: &str) -> Vec<u8> {
    format!("{server_id}{LITE_KEY_SEP}{tool}").into_bytes()
}

fn lite_value(tree: &sled::Tree, server_id: &str, tool: &str) -> Option<Vec<u8>> {
    tree.get(lite_tool_key(server_id, tool))
        .ok()
        .flatten()
        .map(|v| v.to_vec())
}

fn lite_wildcard_enabled(tree: &sled::Tree, server_id: &str) -> bool {
    lite_value(tree, server_id, "*").as_deref() == Some(LITE_ALLOW)
}

/// 取消整服务器授权时，清掉该服务器的排除墓碑，避免下次勾选 `*` 时旧排除复活。
fn clear_lite_excludes(tree: &sled::Tree, server_id: &str) {
    let prefix = format!("{server_id}{LITE_KEY_SEP}");
    for (k, v) in tree
        .scan_prefix(prefix.as_bytes())
        .filter_map(std::result::Result::ok)
    {
        if v.as_ref() == LITE_DENY {
            let _ = tree.remove(k);
        }
    }
}

/// 空参数（含纯空白）一律拒绝；`server_id` 不得包含键分隔符，否则无法反解。
fn validate_lite_tool(server_id: &str, tool: &str) -> Result<(), String> {
    if server_id.trim().is_empty() {
        return Err("MCP 对话白名单: server_id 不能为空".to_string());
    }
    if tool.trim().is_empty() {
        return Err("MCP 对话白名单: tool 不能为空".to_string());
    }
    if server_id.contains(LITE_KEY_SEP) {
        return Err("MCP 对话白名单: server_id 不能包含分隔符 \\u{1f}".to_string());
    }
    Ok(())
}

/// 写入（allowed=true）或删除（allowed=false）一条白名单项。
/// 注入 tree 便于单测使用临时库，不污染真实用户库。
///
/// `allowed=false` 且该服务器已勾选 `*` 时，不能只是删除精确项——通配仍然会
/// 放行，UI 显示未勾选但实际可用（T-101）。此时写入 `"0"` 显式排除墓碑。
fn set_lite_tool(
    tree: &sled::Tree,
    server_id: &str,
    tool: &str,
    allowed: bool,
) -> Result<(), String> {
    validate_lite_tool(server_id, tool)?;
    let key = lite_tool_key(server_id, tool);
    if allowed {
        // 重新勾选会覆盖此前的排除墓碑。
        tree.insert(key, LITE_ALLOW)
            .map_err(|e| format!("保存对话白名单失败: {e}"))?;
        return Ok(());
    }
    if tool != "*" && lite_wildcard_enabled(tree, server_id) {
        tree.insert(key, LITE_DENY)
            .map_err(|e| format!("保存对话白名单失败: {e}"))?;
        return Ok(());
    }
    tree.remove(key)
        .map_err(|e| format!("删除对话白名单失败: {e}"))?;
    if tool == "*" {
        clear_lite_excludes(tree, server_id);
    }
    Ok(())
}

/// 按值筛选白名单条目（`LITE_ALLOW` / `LITE_DENY`），按 `(server_id, tool)` 排序。
fn collect_lite_entries(tree: &sled::Tree, wanted: &[u8]) -> Vec<(String, String)> {
    let mut list = Vec::new();
    for (k, v) in tree.iter().filter_map(std::result::Result::ok) {
        if v.as_ref() != wanted {
            continue;
        }
        let raw = String::from_utf8_lossy(&k);
        let Some((server_id, tool)) = raw.split_once(LITE_KEY_SEP) else {
            continue; // 非法键（非本模块写入）跳过，避免整表读取失败
        };
        list.push((server_id.to_string(), tool.to_string()));
    }
    list.sort();
    list
}

/// 列出全部「允许」项（排除墓碑不返回给前端：它们不是白名单条目）。
fn list_lite_tools_from(tree: &sled::Tree) -> Vec<(String, String)> {
    collect_lite_entries(tree, LITE_ALLOW)
}

/// 列出全部显式排除项。
fn list_lite_excludes_from(tree: &sled::Tree) -> Vec<(String, String)> {
    collect_lite_entries(tree, LITE_DENY)
}

/// 纯函数判定：「对话」模式是否允许调用该工具。
/// 精确 `(server_id, tool)` 命中，或该服务器配置了 `*` 通配；
/// **显式排除优先于两者**（通配下取消某个工具后必须立即失效）。
#[must_use]
pub fn is_lite_allowed(
    allows: &[(String, String)],
    excludes: &[(String, String)],
    server_id: &str,
    tool: &str,
) -> bool {
    let hit = |list: &[(String, String)]| {
        list.iter()
            .any(|(s, t)| s == server_id && (t == tool || t == "*"))
    };
    if hit(excludes) {
        return false;
    }
    hit(allows)
}

/// 从 sled 读取规则并判定；`mcp_call_tool` 的 Rust 侧门禁走这里（T-130）。
pub(super) fn lite_allowed_in(tree: &sled::Tree, server_id: &str, tool: &str) -> bool {
    is_lite_allowed(
        &list_lite_tools_from(tree),
        &list_lite_excludes_from(tree),
        server_id,
        tool,
    )
}

/// `scope` 缺省 / `"chat"` / 任何未知值 → 需要白名单（fail-closed）；
/// 只有显式 `"work"` 才放行整表。
pub(super) fn scope_requires_lite(scope: Option<&str>) -> bool {
    !matches!(scope, Some("work"))
}

/// 勾选 / 取消「对话」模式下可用的 MCP 工具（`tool="*"` 表示整台服务器）。
#[tauri::command]
pub fn mcp_set_lite_tool(server_id: String, tool: String, allowed: bool) -> Result<(), String> {
    let tree = crate::db::tree(LITE_TOOLS_TREE)?;
    set_lite_tool(&tree, &server_id, &tool, allowed)
}

/// 列出「对话」模式 MCP 工具白名单（按 server/tool 排序）。
#[tauri::command]
pub fn mcp_list_lite_tools() -> Result<Vec<(String, String)>, String> {
    let tree = crate::db::tree(LITE_TOOLS_TREE)?;
    Ok(list_lite_tools_from(&tree))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::mcp::test_util::*;
    #[test]
    fn lite_tool_set_list_remove_roundtrip() {
        let t = TempSledTree::new("lite-roundtrip", LITE_TOOLS_TREE);
        assert!(
            list_lite_tools_from(t.tree()).is_empty(),
            "白名单默认必须为空"
        );

        set_lite_tool(t.tree(), "s1", "t1", true).expect("设置成功");
        assert_eq!(
            t.tree()
                .get(lite_tool_key("s1", "t1"))
                .expect("读 key")
                .as_deref(),
            Some(&b"1"[..]),
            "值必须是 \"1\""
        );
        assert_eq!(
            list_lite_tools_from(t.tree()),
            vec![pair("s1", "t1")],
            "列出设置项"
        );

        // 重复设置幂等：同一 key 不会产生重复项。
        set_lite_tool(t.tree(), "s1", "t1", true).expect("重复设置");
        assert_eq!(list_lite_tools_from(t.tree()), vec![pair("s1", "t1")]);

        set_lite_tool(t.tree(), "s1", "t1", false).expect("取消成功");
        assert!(
            list_lite_tools_from(t.tree()).is_empty(),
            "取消后列表应为空"
        );
        assert!(
            t.tree()
                .get(lite_tool_key("s1", "t1"))
                .expect("读 key")
                .is_none(),
            "取消后 key 必须被删除"
        );
    }

    #[test]
    fn lite_tool_same_server_tools_do_not_cross_contaminate() {
        let t = TempSledTree::new("lite-isolation", LITE_TOOLS_TREE);
        set_lite_tool(t.tree(), "s1", "t1", true).expect("s1/t1");
        set_lite_tool(t.tree(), "s1", "t2", true).expect("s1/t2");
        set_lite_tool(t.tree(), "s2", "t1", true).expect("s2/t1");

        assert_eq!(
            list_lite_tools_from(t.tree()),
            vec![pair("s1", "t1"), pair("s1", "t2"), pair("s2", "t1")],
            "必须按 server/tool 排序"
        );

        set_lite_tool(t.tree(), "s1", "t1", false).expect("取消 s1/t1");
        assert_eq!(
            list_lite_tools_from(t.tree()),
            vec![pair("s1", "t2"), pair("s2", "t1")],
            "取消一个工具不得影响同服务器其他工具"
        );
    }

    #[test]
    fn lite_tool_wildcard_covers_whole_server() {
        let t = TempSledTree::new("lite-wildcard", LITE_TOOLS_TREE);
        set_lite_tool(t.tree(), "s1", "*", true).expect("设置整服务器");
        let list = list_lite_tools_from(t.tree());
        assert_eq!(list, vec![pair("s1", "*")]);
        assert!(is_lite_allowed(&list, &[], "s1", "anything"));
        assert!(!is_lite_allowed(&list, &[], "s2", "anything"));
    }

    #[test]
    fn lite_tool_rejects_empty_parameters() {
        let t = TempSledTree::new("lite-empty", LITE_TOOLS_TREE);
        let err = set_lite_tool(t.tree(), "", "t1", true).expect_err("空 server_id 必须拒绝");
        assert!(err.contains("server_id"), "错误应点名 server_id：{err}");
        let err = set_lite_tool(t.tree(), "s1", "", true).expect_err("空 tool 必须拒绝");
        assert!(err.contains("tool"), "错误应点名 tool：{err}");
        let err = set_lite_tool(t.tree(), "   ", "t1", true).expect_err("空白 server_id 必须拒绝");
        assert!(err.contains("server_id"), "{err}");
        let err = set_lite_tool(t.tree(), "s1", " \t ", true).expect_err("空白 tool 必须拒绝");
        assert!(err.contains("tool"), "{err}");
        assert!(
            list_lite_tools_from(t.tree()).is_empty(),
            "被拒绝的参数不得写入任何项"
        );
    }

    #[test]
    fn is_lite_allowed_matrix() {
        let allows = vec![pair("s1", "read"), pair("s2", "*")];
        // 精确匹配
        assert!(is_lite_allowed(&allows, &[], "s1", "read"));
        // 服务器级通配
        assert!(is_lite_allowed(&allows, &[], "s2", "write"));
        assert!(is_lite_allowed(&allows, &[], "s2", "read"));
        // 同服务器、不同工具
        assert!(!is_lite_allowed(&allows, &[], "s1", "write"));
        // 同工具、不同服务器
        assert!(!is_lite_allowed(&allows, &[], "s3", "read"));
        // 空列表
        assert!(!is_lite_allowed(&[], &[], "s1", "read"));
        // 通配只属于 s2，不泄漏到 s1
        assert!(!is_lite_allowed(&allows, &[], "s1", "*"));
        // 显式排除优先于 wildcard（T-101）
        let excludes = vec![pair("s2", "write")];
        assert!(!is_lite_allowed(&allows, &excludes, "s2", "write"));
        assert!(is_lite_allowed(&allows, &excludes, "s2", "read"));
    }

    #[test]
    fn lite_uncheck_under_wildcard_takes_effect() {
        let t = TempSledTree::new("lite-deny", LITE_TOOLS_TREE);
        set_lite_tool(t.tree(), "s1", "*", true).expect("整服务器");
        assert!(lite_allowed_in(t.tree(), "s1", "t1"));

        set_lite_tool(t.tree(), "s1", "t1", false).expect("取消 t1");
        assert!(
            !lite_allowed_in(t.tree(), "s1", "t1"),
            "通配下取消某工具后必须立即不可用"
        );
        assert!(
            lite_allowed_in(t.tree(), "s1", "t2"),
            "取消一个工具不得影响其他工具"
        );
        assert_eq!(
            list_lite_tools_from(t.tree()),
            vec![pair("s1", "*")],
            "排除墓碑不得混进白名单列表"
        );

        set_lite_tool(t.tree(), "s1", "t1", true).expect("重新勾选");
        assert!(lite_allowed_in(t.tree(), "s1", "t1"));
        assert!(list_lite_excludes_from(t.tree()).is_empty());
    }

    #[test]
    fn lite_removing_wildcard_clears_old_excludes() {
        let t = TempSledTree::new("lite-clear", LITE_TOOLS_TREE);
        set_lite_tool(t.tree(), "s1", "*", true).expect("整服务器");
        set_lite_tool(t.tree(), "s1", "t1", false).expect("取消 t1");
        set_lite_tool(t.tree(), "s1", "*", false).expect("取消整服务器");

        assert!(!lite_allowed_in(t.tree(), "s1", "t2"));
        assert!(
            list_lite_excludes_from(t.tree()).is_empty(),
            "取消 * 时必须清理排除墓碑"
        );

        set_lite_tool(t.tree(), "s1", "*", true).expect("重新勾选整服务器");
        assert!(
            lite_allowed_in(t.tree(), "s1", "t1"),
            "旧墓碑不得在重新勾选 * 后复活"
        );
    }

    #[test]
    fn lite_scope_is_fail_closed_by_default() {
        assert!(scope_requires_lite(None), "缺省必须按对话模式校验");
        assert!(scope_requires_lite(Some("chat")));
        assert!(scope_requires_lite(Some("WORK")), "未知值按严格处理");
        assert!(scope_requires_lite(Some("")));
        assert!(!scope_requires_lite(Some("work")));
    }

    // ── T-007 MCP 子进程清理 ────────────────────────────
}
