// panels/mcp/AuditTab.tsx — 「审计」页签：最近 500 条调用审计（新→旧；OK / DENIED；参数摘要已由内核脱敏）。
import type { ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Button, Tag } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import { auditServerLabel, formatAuditTime } from "./logic";
import type { McpController } from "./useMcp";
import css from "./mcp.module.css";

export function AuditTab({ c }: { c: McpController }): ReactNode {
  const { t } = c;
  return (
    <div className={css.tabBody} data-testid="mcp-audit-tab">
      <div className={css.toolbar}>
        <div className={css.toolbarTitles}>
          <h3 className={css.sectionTitle}>{t("panel.mcp.audit.title")}</h3>
          <p className={css.hint}>{t("panel.mcp.audit.hint")}</p>
        </div>
        <span className={css.count} data-testid="mcp-audit-count">
          {t("panel.mcp.audit.count", { n: c.audit.length })}
        </span>
        <Button
          variant="outline"
          size="sm"
          icon={<RefreshCw aria-hidden="true" />}
          onClick={c.refreshAudit}
          data-testid="mcp-audit-refresh"
        >
          {t("panel.mcp.audit.reload")}
        </Button>
      </div>

      {c.audit.length === 0 ? (
        <EmptyState title={t("panel.mcp.audit.empty")} testId="mcp-audit-empty" />
      ) : (
        <ul className={css.list}>
          {c.audit.map((record, index) => (
            <li
              key={`${record.ts}-${record.serverId}-${record.tool}-${index}`}
              className={css.auditRow}
              data-testid="mcp-audit-row"
              data-ok={record.ok ? "true" : "false"}
            >
              <Tag tone={record.ok ? "success" : "danger"} className={css.statusTag}>
                {record.ok ? t("panel.mcp.audit.ok") : t("panel.mcp.audit.fail")}
              </Tag>
              <span className={css.auditTime} data-testid="mcp-audit-time">
                {formatAuditTime(record.ts)}
              </span>
              <span className={css.auditTarget} data-testid="mcp-audit-target">
                <code className={css.code}>{auditServerLabel(record)}</code>
                <span className={css.arrow} aria-hidden="true">
                  /
                </span>
                <code className={css.code}>{record.tool}</code>
              </span>
              <code className={css.auditArgs} data-testid="mcp-audit-args">
                {record.argsPreview}
              </code>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
