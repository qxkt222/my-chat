import { invoke } from "@tauri-apps/api/core";
import type { McpServerDto, McpToolDto, McpToolResultDto } from "@/types";

// ── MCP (Model Context Protocol) ─────────────────────────
export function mcpListServers(): Promise<McpServerDto[]> {
  return invoke("mcp_list_servers");
}
export function mcpSaveServer(server: Partial<McpServerDto>): Promise<void> {
  return invoke("mcp_save_server", { server });
}
export function mcpDeleteServer(id: string): Promise<void> {
  return invoke("mcp_delete_server", { id });
}
export function mcpListTools(serverId: string): Promise<McpToolDto[]> {
  return invoke("mcp_list_tools", { serverId });
}
// ── 「对话」模式 MCP 工具白名单（与 allow/ask/deny 权限独立）──────────
/** 列出对话模式可用的工具白名单：`[server_id, tool]`，`tool="*"` 表示整服务器。 */
export function mcpListLiteTools(): Promise<Array<[string, string]>> {
  return invoke("mcp_list_lite_tools");
}
/** 勾选 / 取消对话模式可用的工具（`tool="*"` 表示整服务器）。 */
export function mcpSetLiteTool(serverId: string, tool: string, allowed: boolean): Promise<void> {
  return invoke("mcp_set_lite_tool", { serverId, tool, allowed });
}
/**
 * `scope` 声明当前所处模式：`"chat"` = 对话（Rust 侧同样校验白名单），
 * `"work"` = 工作（不受白名单约束）。缺省 `"work"` 保持既有调用点
 * （设置页的手动「调用」按钮）行为不变；绕过本封装直接 invoke 时，
 * Rust 侧缺省按对话处理并拒绝未授权工具（fail-closed）。
 */
export function mcpCallTool(
  serverId: string,
  toolName: string,
  toolArgs: Record<string, unknown>,
  scope: "chat" | "work" = "work"
): Promise<McpToolResultDto> {
  return invoke("mcp_call_tool", { serverId, toolName, arguments: toolArgs, scope });
}
// ── MCP 权限 + 审计 + 临时授权(18/19)──────────────────
export interface McpPermissionDto {
  server_id: string;
  tool: string;
  action: string; // allow | ask | deny
}
export interface McpGrantDto {
  server_id: string;
  tool: string;
  expires_at: number;
}
export interface McpAuditDto {
  ts: number;
  server_id: string;
  server_name: string;
  tool: string;
  args_preview: string;
  ok: boolean;
}
export function mcpSetPermission(serverId: string, tool: string, action: string): Promise<void> {
  return invoke("mcp_set_permission", { serverId, tool, action });
}
export function mcpListPermissions(): Promise<McpPermissionDto[]> {
  return invoke("mcp_list_permissions");
}
export function mcpGrantTool(serverId: string, tool: string, grantMinutes: number): Promise<void> {
  return invoke("mcp_grant_tool", { serverId, tool, grantMinutes });
}
export function mcpRevokeTool(serverId: string, tool: string): Promise<void> {
  return invoke("mcp_revoke_tool", { serverId, tool });
}
export function mcpListGrants(): Promise<McpGrantDto[]> {
  return invoke("mcp_list_grants");
}
export function mcpAudit(limit: number): Promise<McpAuditDto[]> {
  return invoke("mcp_audit", { limit });
}

/** 后端 → 前端：请求用户对一次 MCP 工具调用授权（全局事件）。 */
export const MCP_PERMISSION_REQUEST_EVENT = "mcp-permission-request";
export interface McpPermissionRequestDto {
  request_id: string;
  server_id: string;
  server_name: string;
  tool: string;
  /** 已脱敏并截断的参数摘要，仅用于展示，不要回传。 */
  args_preview: string;
}
export type McpPermissionAnswer = "allow" | "deny";
/** 回执：`remember=true` 时后端把 allow/deny 写回权限策略（「始终允许」）。 */
export function mcpResolvePermission(
  requestId: string,
  answer: McpPermissionAnswer,
  remember: boolean
): Promise<void> {
  return invoke("mcp_resolve_permission", { requestId, answer, remember });
}
