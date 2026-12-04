//! MCP 工具列举与调用（三态权限 + 对话白名单门禁）。

use super::audit::log_audit;
use super::grants::list_grants;
use super::lite::{lite_allowed_in, scope_requires_lite, LITE_TOOLS_TREE};
use super::permissions::{decide_permission, list_permissions, PermissionDecision};
use super::prompt::request_permission;
use super::rpc::rpc_call;
use super::servers::list_servers;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct McpToolResult {
    pub ok: bool,
    pub content: String,
    /// MCP Apps 富 UI:工具声明的 ui:// 资源 HTML(沙箱 iframe 渲染)
    #[serde(default)]
    pub ui_html: Option<String>,
}

/// `rpc_call` 的超时参数。生产路径用 [`RpcTimeouts::DEFAULT`]；测试注入毫秒级

#[tauri::command]
pub async fn mcp_list_tools(server_id: String) -> Result<Vec<McpToolInfo>, String> {
    let server = list_servers()?
        .into_iter()
        .find(|s| s.id == server_id)
        .ok_or("服务器不存在")?;
    if !server.enabled {
        return Err("服务器未启用".to_string());
    }
    let result = rpc_call(&server, "tools/list", serde_json::json!({})).await?;
    let tools = result["tools"].as_array().cloned().unwrap_or_default();
    Ok(tools
        .into_iter()
        .map(|t| McpToolInfo {
            name: t["name"].as_str().unwrap_or("?").to_string(),
            description: t["description"].as_str().unwrap_or("").to_string(),
            input_schema: t["inputSchema"].clone(),
        })
        .collect())
}

/// `scope` 由前端声明当前所处模式：`"chat"` = 对话（受白名单约束），
/// `"work"` = 工作（不受约束）。**缺省按对话处理**（fail-closed）：绕过前端
/// 直接 `invoke("mcp_call_tool", ...)` 的调用同样会被「对话可用」白名单拦住（T-130）。
#[tauri::command]
pub async fn mcp_call_tool(
    app: tauri::AppHandle,
    server_id: String,
    tool_name: String,
    arguments: serde_json::Value,
    scope: Option<String>,
) -> Result<McpToolResult, String> {
    let server = list_servers()?
        .into_iter()
        .find(|s| s.id == server_id)
        .ok_or("服务器不存在")?;
    if !server.enabled {
        return Err("服务器未启用".to_string());
    }
    if scope_requires_lite(scope.as_deref()) {
        let lite_tree = crate::db::tree(LITE_TOOLS_TREE)?;
        if !lite_allowed_in(&lite_tree, &server_id, &tool_name) {
            return Err(format!(
                "工具 {tool_name} 不在「对话可用」白名单中：请先在设置 → MCP 勾选该工具，或切换到工作模式"
            ));
        }
    }
    // 三态权限:deny 直接拒绝；allow 放行；未配置/显式 ask → 弹窗询问用户。
    let decision = decide_permission(
        &list_permissions()?,
        &list_grants()?,
        &server_id,
        &tool_name,
    );
    match decision {
        PermissionDecision::Deny => {
            return Err(format!("工具 {tool_name} 已被权限策略拒绝（deny）"));
        }
        PermissionDecision::Ask => {
            if !request_permission(&app, &server, &tool_name, &arguments).await? {
                return Err(format!(
                    "工具 {tool_name} 的调用未获授权（用户拒绝或等待超时）"
                ));
            }
        }
        PermissionDecision::Allow => {}
    }
    let result = rpc_call(
        &server,
        "tools/call",
        serde_json::json!({
            "name": tool_name,
            "arguments": arguments,
        }),
    )
    .await?;

    let mut text = String::new();
    if let Some(content) = result["content"].as_array() {
        for item in content {
            match item["type"].as_str() {
                Some("text") => text.push_str(item["text"].as_str().unwrap_or("")),
                Some("image") => text.push_str("[图片]"),
                _ => {}
            }
            text.push('\n');
        }
    }
    // MCP Apps 富 UI(17):工具可声明 `_meta.ui.resourceUri`(ui:// 资源),
    // 客户端经 resources/read 取 HTML,沙箱 iframe 渲染(对齐 MCP Apps 标准)。
    let mut ui_html: Option<String> = None;
    let ui_uri = result["_meta"]["ui"]["resourceUri"]
        .as_str()
        .or_else(|| result["_meta"]["ui"]["resource_uri"].as_str())
        .map(std::string::ToString::to_string);
    if let Some(uri) = ui_uri {
        if let Ok(resp) =
            rpc_call(&server, "resources/read", serde_json::json!({ "uri": uri })).await
        {
            if let Some(contents) = resp["contents"].as_array() {
                let mut html = String::new();
                for c in contents {
                    if let Some(t) = c["text"].as_str() {
                        html.push_str(t);
                    }
                }
                if !html.trim().is_empty() {
                    ui_html = Some(html);
                }
            }
        }
    }
    // 审计日志:每次工具调用写 sled(可回放,含时间/服务器/工具/参数摘要/结果)
    let ok = !result["isError"].as_bool().unwrap_or(false);
    log_audit(&server_id, &server.name, &tool_name, &arguments, ok);
    if !ok {
        return Err(format!("工具执行错误: {}", text.trim()));
    }
    Ok(McpToolResult {
        ok: true,
        content: text.trim().to_string(),
        ui_html,
    })
}

// ── 权限策略 + 审计日志 + 临时授权(18/19)──────────────
