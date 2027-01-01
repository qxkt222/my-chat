// ui/kit/ApprovalCard.tsx — 审批卡（FR-AGENT-1：DSH `approval/request` 由壳内 ApprovalCard 作为 answerer 应答）。
// 纯展示 + 回调：聊天面板把事件负载映射成 ApprovalRequestView，并把按钮回调接到 mux `$events/result` 回执。
// 「始终允许」按 W5-D 裁决 = 前端批准后再调 mcpPolicy.setPolicy/grantTool（本组件只触发 onAlwaysAllow）。

import type { ReactNode } from "react";
import clsx from "clsx";
import { useT } from "@/lib/i18n";
import { Button, Tag, type TagTone } from "@/ui/primitives";
import { JsonTree } from "./JsonTree";
import css from "./kit.module.css";

export type ApprovalRisk = "low" | "medium" | "high";

export type ApprovalDecision = "pending" | "approved" | "denied";

export interface ApprovalRequestView {
  id?: string;
  /** 工具名。 */
  tool: string;
  /** 可选的标题/摘要（如命令或路径）。 */
  title?: string;
  /** 参数对象。 */
  args?: unknown;
  risk?: ApprovalRisk;
  /** 需要审批的原因说明。 */
  reason?: string;
}

export interface ApprovalCardProps {
  request: ApprovalRequestView;
  /** 已决状态（缺省 pending）。 */
  decision?: ApprovalDecision;
  /** 发起中（点击后到回执前禁用按钮）。 */
  busy?: boolean;
  onApprove?: () => void;
  onDeny?: () => void;
  /** 提供时显示「始终允许」按钮。 */
  onAlwaysAllow?: () => void;
  className?: string;
  testId?: string;
}

const RISK_TONE: Record<ApprovalRisk, TagTone> = {
  low: "neutral",
  medium: "warning",
  high: "danger",
};

export function ApprovalCard(props: ApprovalCardProps): ReactNode {
  const t = useT();
  const {
    request,
    decision = "pending",
    busy = false,
    onApprove,
    onDeny,
    onAlwaysAllow,
    className,
    testId,
  } = props;
  const risk = request.risk ?? "medium";
  const disabled = busy || decision !== "pending";

  return (
    <section
      className={clsx(css.approvalCard, className)}
      data-decision={decision}
      data-risk={risk}
      data-testid={testId ?? "approval-card"}
      role="group"
      aria-label={t("kit.approval.title")}
    >
      <header className={css.approvalHeader}>
        <span className={css.approvalTitle}>{t("kit.approval.title")}</span>
        <Tag tone={RISK_TONE[risk]}>{`${t("kit.approval.risk")} · ${t(`kit.risk.${risk}`)}`}</Tag>
      </header>
      <div className={css.approvalToolRow}>
        <span className={css.approvalLabel}>{t("kit.approval.tool")}</span>
        <code className={css.approvalTool} data-testid="approval-tool">
          {request.tool}
        </code>
        {request.title !== undefined && request.title !== "" && (
          <span className={css.approvalToolTitle} title={request.title}>
            {request.title}
          </span>
        )}
      </div>
      {request.reason !== undefined && request.reason !== "" && (
        <p className={css.approvalReason} data-testid="approval-reason">
          <span className={css.approvalLabel}>{t("kit.approval.reason")}</span> {request.reason}
        </p>
      )}
      {request.args !== undefined && (
        <div className={css.approvalArgs}>
          <div className={css.toolSectionTitle}>{t("kit.approval.args")}</div>
          <JsonTree data={request.args} defaultExpandDepth={2} testId="approval-args" />
        </div>
      )}
      {decision !== "pending" ? (
        <div className={css.approvalDecision} data-testid="approval-decision">
          {decision === "approved" ? t("kit.approval.approved") : t("kit.approval.denied")}
        </div>
      ) : (
        <div className={css.approvalActions}>
          {busy && <span className={css.approvalPending}>{t("kit.approval.pending")}</span>}
          {onAlwaysAllow !== undefined && (
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              data-testid="approval-always"
              onClick={onAlwaysAllow}
            >
              {t("kit.approval.always")}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            data-testid="approval-deny"
            onClick={onDeny}
          >
            {t("kit.approval.deny")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={disabled}
            data-testid="approval-approve"
            onClick={onApprove}
          >
            {t("kit.approval.approve")}
          </Button>
        </div>
      )}
    </section>
  );
}
