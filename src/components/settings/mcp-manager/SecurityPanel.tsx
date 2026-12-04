import { KeyRound, ShieldCheck, Trash2, Wrench } from "lucide-react";
import { useT } from "@/lib/i18n";
import {
  mcpGrantTool,
  mcpRevokeTool,
  mcpSetPermission,
  type McpAuditDto,
  type McpGrantDto,
  type McpPermissionDto,
} from "@/lib/tauri";
import { showToast } from "@/components/ui/Toast";
import type { McpServerDto as McpServer, McpToolDto as McpTool } from "@/types";

export interface McpSecurityPanelProps {
  servers: McpServer[];
  tools: Record<string, McpTool[]>;
  permissions: McpPermissionDto[];
  grants: McpGrantDto[];
  audit: McpAuditDto[];
  grantServer: string;
  setGrantServer: (value: string) => void;
  grantTool: string;
  setGrantTool: (value: string) => void;
  grantMinutes: number;
  setGrantMinutes: (value: number) => void;
  refreshSecurity: () => Promise<void>;
}

/** 权限 + 临时授权 + 审计日志：allow/ask/deny 策略 + 带过期授权 + 调用回放 */
export function McpSecurityPanel({
  servers,
  tools,
  permissions,
  grants,
  audit,
  grantServer,
  setGrantServer,
  grantTool,
  setGrantTool,
  grantMinutes,
  setGrantMinutes,
  refreshSecurity,
}: McpSecurityPanelProps) {
  const t = useT();

  return (
    <div className="border border-border rounded-md overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 bg-muted/30">
        <ShieldCheck className="w-4 h-4 text-primary" />
        <span className="text-xs font-medium">{t("mcp.securityTitle")}</span>
        <span className="text-[10px] text-muted-foreground">{t("mcp.securityHint")}</span>
        <div className="flex-1" />
        <button
          onClick={refreshSecurity}
          className="p-1 rounded hover:bg-muted text-muted-foreground"
          title={t("mcp.refreshSecurity")}
        >
          <Wrench className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="p-3 space-y-3">
        {/* 权限策略列表 */}
        {permissions.length > 0 && (
          <div className="space-y-1">
            <div className="text-[10px] text-muted-foreground uppercase tracking-wider">
              {t("mcp.permissions")}
            </div>
            {permissions.map((p) => (
              <div key={`${p.server_id}:${p.tool}`} className="flex items-center gap-2 text-[11px]">
                <span className="text-muted-foreground truncate flex-1">
                  {p.server_id}/{p.tool === "*" ? "*" : p.tool}
                </span>
                <select
                  value={p.action}
                  onChange={(e) => {
                    void mcpSetPermission(p.server_id, p.tool, e.target.value).then(
                      refreshSecurity
                    );
                  }}
                  className="px-1.5 py-0.5 text-[11px] bg-background border border-input rounded"
                >
                  <option value="allow">allow</option>
                  <option value="ask">ask</option>
                  <option value="deny">deny</option>
                </select>
                <button
                  onClick={() =>
                    void mcpSetPermission(p.server_id, p.tool, "clear").then(refreshSecurity)
                  }
                  className="p-0.5 rounded hover:bg-destructive/20 text-muted-foreground hover:text-destructive"
                  title={t("mcp.clearPermission")}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
        {/* 临时授权列表 */}
        <div className="space-y-1">
          <div className="text-[10px] text-muted-foreground uppercase tracking-wider flex items-center gap-1">
            <KeyRound className="w-3 h-3" /> {t("mcp.grants")}
          </div>
          {/* 添加授权:服务器 + 工具 + 分钟(带过期,OpenClaw attach 式) */}
          <div className="flex gap-1">
            <select
              value={grantServer}
              onChange={(e) => setGrantServer(e.target.value)}
              className="flex-1 px-1.5 py-1 text-[11px] bg-background border border-input rounded"
            >
              <option value="">{t("mcp.grantServer")}</option>
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              value={grantTool}
              onChange={(e) => setGrantTool(e.target.value)}
              className="flex-1 px-1.5 py-1 text-[11px] bg-background border border-input rounded"
            >
              <option value="*">*</option>
              {(tools[grantServer] || []).map((tl) => (
                <option key={tl.name} value={tl.name}>
                  {tl.name}
                </option>
              ))}
            </select>
            <input
              type="number"
              min={1}
              value={grantMinutes}
              onChange={(e) => setGrantMinutes(+e.target.value || 30)}
              className="w-16 px-1.5 py-1 text-[11px] bg-background border border-input rounded"
              title={t("mcp.grantMinutes")}
            />
            <button
              onClick={() => {
                if (!grantServer) {
                  showToast("error", t("mcp.grantNeedServer"));
                  return;
                }
                void mcpGrantTool(grantServer, grantTool || "*", grantMinutes).then(() => {
                  setGrantServer("");
                  setGrantTool("");
                  refreshSecurity();
                  showToast("success", t("mcp.grantAdded"));
                });
              }}
              className="px-2 py-1 text-[11px] rounded bg-primary/10 text-primary hover:bg-primary/20 shrink-0"
            >
              {t("mcp.grantAdd")}
            </button>
          </div>
          {grants.length === 0 && (
            <p className="text-[10px] text-muted-foreground">{t("mcp.noGrants")}</p>
          )}
          {grants.map((g) => (
            <div key={`${g.server_id}:${g.tool}`} className="flex items-center gap-2 text-[11px]">
              <span className="text-muted-foreground truncate flex-1">
                {g.server_id}/{g.tool === "*" ? "*" : g.tool}
                {g.expires_at > 0 && (
                  <span className="text-[9px] text-primary ml-1">
                    ~{new Date(g.expires_at * 1000).toLocaleTimeString()}
                  </span>
                )}
              </span>
              <button
                onClick={() => void mcpRevokeTool(g.server_id, g.tool).then(refreshSecurity)}
                className="p-0.5 rounded hover:bg-destructive/20 text-muted-foreground hover:text-destructive"
                title={t("mcp.revoke")}
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
        {/* 审计日志 */}
        <div className="space-y-1">
          <div className="text-[10px] text-muted-foreground uppercase tracking-wider">
            {t("mcp.audit")}
          </div>
          {audit.length === 0 && (
            <p className="text-[10px] text-muted-foreground">{t("mcp.noAudit")}</p>
          )}
          {audit.map((a, i) => (
            <div key={i} className="flex items-start gap-1.5 text-[10px]">
              <span
                className={`px-1 py-px rounded-full shrink-0 ${
                  a.ok ? "bg-green-500/15 text-green-500" : "bg-destructive/15 text-destructive"
                }`}
              >
                {a.ok ? "OK" : "ERR"}
              </span>
              <span className="text-muted-foreground shrink-0">
                {new Date(a.ts * 1000).toLocaleTimeString()}
              </span>
              <span className="text-foreground/80 truncate">
                {a.server_name}/{a.tool} {a.args_preview}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
