// ui/kit/ToolCallCard.tsx — 工具调用卡（聊天/团队轨迹里的 tool-call 块）：
// 头部 = 状态点 + 工具名 + 摘要/标题 + 状态文案 + 耗时 + 折叠按钮；展开区 = 参数（JsonTree）+ 结果/错误。
// 纯展示（presentational）：数据来自调用方，不直接触达内核。

import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { useT } from "@/lib/i18n";
import { JsonTree } from "./JsonTree";
import css from "./kit.module.css";

export type ToolCallStatus = "pending" | "running" | "success" | "error" | "denied";

export interface ToolCallCardProps {
  /** 工具名（如 `read_file` / `shell`）。 */
  name: string;
  /** 可选的摘要标题（如文件路径/命令）。 */
  title?: string;
  status: ToolCallStatus;
  /** 参数对象（JSON 可序列化）。 */
  args?: unknown;
  /** 结果（字符串或已渲染节点）；未提供且 status = success 时不显示结果区。 */
  result?: ReactNode;
  /** 错误信息（status = error/denied 时显示；优先于 result）。 */
  error?: string;
  /** 耗时（毫秒）。 */
  durationMs?: number;
  /** 默认展开（缺省：pending/running 展开，其余折叠）。 */
  defaultOpen?: boolean;
  labels?: Partial<Record<"args" | "result" | "expand" | "collapse", string>>;
  className?: string;
  testId?: string;
}

const STATUS_LABEL_KEY: Record<ToolCallStatus, string> = {
  pending: "kit.tool.pending",
  running: "kit.tool.running",
  success: "kit.tool.success",
  error: "kit.tool.error",
  denied: "kit.tool.denied",
};

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function ToolCallCard(props: ToolCallCardProps): ReactNode {
  const t = useT();
  const {
    name,
    title,
    status,
    args,
    result,
    error,
    durationMs,
    defaultOpen,
    labels,
    className,
    testId,
  } = props;
  const [open, setOpen] = useState<boolean>(
    defaultOpen ?? (status === "pending" || status === "running")
  );
  const hasBody = args !== undefined || result !== undefined || error !== undefined;
  const labelArgs = labels?.args ?? t("kit.tool.args");
  const labelResult = labels?.result ?? t("kit.tool.result");
  const labelExpand = labels?.expand ?? t("kit.tool.expand");
  const labelCollapse = labels?.collapse ?? t("kit.tool.collapse");

  return (
    <section
      className={clsx(css.toolCard, className)}
      data-status={status}
      data-testid={testId ?? "tool-call-card"}
    >
      <div className={css.toolHeader}>
        <span className={css.toolDot} data-status={status} aria-hidden="true" />
        <span className={css.toolName}>{name}</span>
        {title !== undefined && title !== "" && (
          <span className={css.toolTitle} title={title}>
            {title}
          </span>
        )}
        <span className={css.toolStatus} data-status={status} data-testid="tool-status">
          {t(STATUS_LABEL_KEY[status])}
        </span>
        {durationMs !== undefined && (
          <span className={css.toolDuration} data-testid="tool-duration">
            {formatDuration(durationMs)}
          </span>
        )}
        {hasBody && (
          <button
            type="button"
            className={css.toolToggle}
            aria-expanded={open}
            data-testid="tool-toggle"
            onClick={() => {
              setOpen((v) => !v);
            }}
          >
            {open ? labelCollapse : labelExpand}
          </button>
        )}
      </div>
      {open && hasBody && (
        <div className={css.toolBody}>
          {args !== undefined && (
            <div className={css.toolSection}>
              <div className={css.toolSectionTitle}>{labelArgs}</div>
              <JsonTree data={args} defaultExpandDepth={2} testId="tool-args" />
            </div>
          )}
          {error !== undefined && error !== "" ? (
            <div className={css.toolSection}>
              <div className={css.toolSectionTitle}>{labelResult}</div>
              <pre className={css.toolError} data-testid="tool-error">
                {error}
              </pre>
            </div>
          ) : (
            result !== undefined && (
              <div className={css.toolSection}>
                <div className={css.toolSectionTitle}>{labelResult}</div>
                {typeof result === "string" ? (
                  <pre className={css.toolResult} data-testid="tool-result">
                    {result}
                  </pre>
                ) : (
                  <div data-testid="tool-result">{result}</div>
                )}
              </div>
            )
          )}
        </div>
      )}
    </section>
  );
}
