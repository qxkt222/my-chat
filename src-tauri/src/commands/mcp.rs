// commands/mcp.rs — MCP (Model Context Protocol) client via stdio subprocesses
//
// Each server is launched on demand: spawn `command args`, run JSON-RPC
// handshake (initialize → notifications/initialized), then serve tools/list
// and tools/call. The process is torn down after each request (simple,
// stateless, no zombie children).
//
// 实现按职责拆到同目录的子模块；本文件只保留入口与再导出，保证
// `commands::mcp::<命令>` 路径不变（main.rs 的 generate_handler! 依赖）。
//
// bin crate 没有外部消费者，原先对外可达的类型再导出会被判「未使用」；
// 用模块级 allow 保留与原文件一致的 pub 可达性。
#![allow(unused_imports)]

mod audit;
mod clock;
mod constants;
mod grants;
mod lite;
mod permissions;
mod process;
mod prompt;
mod rpc;
mod servers;
mod tools;

#[cfg(test)]
mod test_util;

pub use audit::{list_audit, McpAuditEntry};
pub use constants::MCP_PERMISSION_REQUEST_EVENT;
pub use grants::{list_grants, McpGrant};
pub use lite::is_lite_allowed;
pub use permissions::{list_permissions, McpPermission, PermissionDecision};
pub use servers::{list_servers, McpServer};
pub use tools::{McpToolInfo, McpToolResult};

// ── Tauri 命令（含命令宏的再导出；generate_handler! 按模块路径查找）────
pub use audit::{__cmd__mcp_audit, __tauri_command_name_mcp_audit, mcp_audit};
pub use grants::{
    __cmd__mcp_grant_tool, __cmd__mcp_list_grants, __cmd__mcp_revoke_tool,
    __tauri_command_name_mcp_grant_tool, __tauri_command_name_mcp_list_grants,
    __tauri_command_name_mcp_revoke_tool, mcp_grant_tool, mcp_list_grants, mcp_revoke_tool,
};
pub use lite::{
    __cmd__mcp_list_lite_tools, __cmd__mcp_set_lite_tool, __tauri_command_name_mcp_list_lite_tools,
    __tauri_command_name_mcp_set_lite_tool, mcp_list_lite_tools, mcp_set_lite_tool,
};
pub use permissions::{
    __cmd__mcp_list_permissions, __cmd__mcp_set_permission,
    __tauri_command_name_mcp_list_permissions, __tauri_command_name_mcp_set_permission,
    mcp_list_permissions, mcp_set_permission,
};
pub use prompt::{
    __cmd__mcp_resolve_permission, __tauri_command_name_mcp_resolve_permission,
    mcp_resolve_permission,
};
pub use servers::{
    __cmd__mcp_delete_server, __cmd__mcp_list_servers, __cmd__mcp_save_server,
    __tauri_command_name_mcp_delete_server, __tauri_command_name_mcp_list_servers,
    __tauri_command_name_mcp_save_server, mcp_delete_server, mcp_list_servers, mcp_save_server,
};
pub use tools::{
    __cmd__mcp_call_tool, __cmd__mcp_list_tools, __tauri_command_name_mcp_call_tool,
    __tauri_command_name_mcp_list_tools, mcp_call_tool, mcp_list_tools,
};
