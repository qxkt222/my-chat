// panels/mcp/index.tsx — MCP 面板（W8-F 真实实现；PanelModule 默认导出 PanelProps 组件）。
// 五个页签：
//   · 服务器：mcpPolicy CRUD（stdio 配置 + env 凭据引用/掩码 + 启用停用 + 重连/探测透传 mcpManager）；
//   · 工具与策略：managerProbe 工具浏览（mcp__<serverName>__<tool>）+ 策略矩阵（默认/allow/ask/deny）+ 决策预览；
//   · 授权：grants（永久 / 一次性 / 临时含过期与剩余分钟）+ 添加 / 撤销；
//   · 对话白名单：会话级 lite 白名单（允许 / 禁用 / 排除墓碑 / 生效判定）；
//   · 审计：最近 500 条调用审计（已脱敏参数摘要）。
// 内核调用一律经 props.kernel（kernel.rpc，`mcpPolicy` ns + mcpManager 透传）；文案分片 src/lib/i18n/v6/mcp.ts。
// 安全红线：env 只显示 credential ref 与掩码，明文永不回显、不写日志/提示。
import type { ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Button, SegmentedTabs, type SegmentedTab } from "@/ui/primitives";
import type { PanelProps } from "../types";
import { AuditTab } from "./AuditTab";
import { GrantsTab } from "./GrantsTab";
import { LiteTab } from "./LiteTab";
import { ServersTab } from "./ServersTab";
import { ToolsTab } from "./ToolsTab";
import { describeMcpError, isSchemaTooNew } from "./logic";
import { useMcp, type McpTab } from "./useMcp";
import css from "./mcp.module.css";

export default function McpPanel(props: PanelProps): ReactNode {
  const c = useMcp(props);
  const { t } = c;

  const tabs: [SegmentedTab<McpTab>, ...SegmentedTab<McpTab>[]] = [
    {
      value: "servers",
      label: t("panel.mcp.tab.servers"),
      id: "mcp-tab-servers",
      panelId: "mcp-panel-servers",
    },
    {
      value: "tools",
      label: t("panel.mcp.tab.tools"),
      id: "mcp-tab-tools",
      panelId: "mcp-panel-tools",
    },
    {
      value: "grants",
      label: t("panel.mcp.tab.grants"),
      id: "mcp-tab-grants",
      panelId: "mcp-panel-grants",
    },
    {
      value: "lite",
      label: t("panel.mcp.tab.lite"),
      id: "mcp-tab-lite",
      panelId: "mcp-panel-lite",
    },
    {
      value: "audit",
      label: t("panel.mcp.tab.audit"),
      id: "mcp-tab-audit",
      panelId: "mcp-panel-audit",
    },
  ];

  const bootErrorIsSchema = c.boot.error !== null && isSchemaTooNew(c.boot.error.code);

  return (
    <section
      className={css.root}
      data-testid="panel-mcp"
      data-panel-id="mcp"
      data-kernel-state={c.kernelState}
    >
      <header className={css.header}>
        <div className={css.heading}>
          <h1 className={css.title}>{t("panel.mcp.title")}</h1>
          <p className={css.subtitle}>{t("panel.mcp.subtitle")}</p>
        </div>
        <div className={css.headerActions}>
          {c.kernelState === "degraded" ? (
            <span className={css.warnChip} data-testid="mcp-kernel-degraded" role="status">
              {t("panel.mcp.kernel.degraded")}
            </span>
          ) : null}
          {c.kernelUsable ? (
            <Button
              variant="outline"
              size="sm"
              icon={<RefreshCw aria-hidden="true" />}
              onClick={c.refresh}
              disabled={c.boot.state === "loading"}
              data-testid="mcp-refresh"
            >
              {t("panel.mcp.refresh")}
            </Button>
          ) : null}
        </div>
      </header>

      {!c.kernelUsable ? (
        <div className={css.stateBox} data-testid="mcp-degraded" role="status">
          <h2 className={css.stateTitle}>
            {c.kernelState === "down"
              ? t("panel.mcp.kernel.down")
              : t("panel.mcp.kernel.connecting")}
          </h2>
          <p className={css.hint}>{t("panel.mcp.kernel.retryHint")}</p>
          <div>
            <Button variant="outline" onClick={c.retryKernel} data-testid="mcp-retry-kernel">
              {t("panel.mcp.kernel.retry")}
            </Button>
          </div>
        </div>
      ) : c.boot.state === "loading" ? (
        <div className={css.stateBox} data-testid="mcp-loading" role="status" aria-busy="true">
          <p className={css.hint}>{t("panel.mcp.loading")}</p>
        </div>
      ) : c.boot.state === "error" ? (
        <div className={css.stateBox} data-testid="mcp-boot-error" role="alert">
          <h2 className={css.stateTitle}>
            {bootErrorIsSchema ? t("panel.mcp.schemaTooNewTitle") : t("panel.mcp.loadFailed")}
          </h2>
          {c.boot.error !== null && c.boot.error.code !== "" ? (
            <code className={css.errorCode} data-testid="mcp-boot-error-code">
              {c.boot.error.code}
            </code>
          ) : null}
          {c.boot.error !== null ? (
            <p className={css.errorDetail} data-testid="mcp-boot-error-message">
              {describeMcpError(t, c.boot.error)}
            </p>
          ) : null}
          <div>
            <Button variant="outline" onClick={c.refresh} data-testid="mcp-boot-retry">
              {t("panel.mcp.retry")}
            </Button>
          </div>
        </div>
      ) : (
        <div className={css.body}>
          {c.readOnly ? (
            <div className={css.readOnlyBanner} role="alert" data-testid="mcp-readonly">
              {t("panel.mcp.schemaTooNew")}
            </div>
          ) : null}

          <SegmentedTabs
            className={css.tabs ?? ""}
            items={tabs}
            value={c.tab}
            onChange={c.setTab}
            label={t("panel.mcp.tabsLabel")}
            size="sm"
          />

          {c.notice !== null ? (
            <div
              className={css.notice}
              data-kind={c.notice.kind}
              role={c.notice.kind === "error" ? "alert" : "status"}
              data-testid="mcp-notice"
            >
              {c.notice.text}
            </div>
          ) : null}

          <div
            id={`mcp-panel-${c.tab}`}
            role="tabpanel"
            aria-labelledby={`mcp-tab-${c.tab}`}
            className={css.tabPanel}
          >
            {c.tab === "servers" ? <ServersTab c={c} /> : null}
            {c.tab === "tools" ? <ToolsTab c={c} /> : null}
            {c.tab === "grants" ? <GrantsTab c={c} /> : null}
            {c.tab === "lite" ? <LiteTab c={c} /> : null}
            {c.tab === "audit" ? <AuditTab c={c} /> : null}
          </div>
        </div>
      )}
    </section>
  );
}
