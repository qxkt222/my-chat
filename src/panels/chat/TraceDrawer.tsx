// panels/chat/TraceDrawer.tsx — 轨迹抽屉：工具调用 / 子代理（subagents 中断）/ 压缩（compaction 事件）/
// 用量（tokenMeter 投影：ContextMeter + 明细）+ 审批记录 / 上下文注入 / 命令记录。
import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button, Tag } from "@/ui/primitives";
import { ToolCallCard } from "@/ui/kit";
import { formatTokens } from "@/lib/token-counter";
import { toolCallArgsView, toolCallTitle } from "./conversation";
import { ContextMeter } from "./ContextMeter";
import type {
  ApprovalRecord,
  CommandRecord,
  CompactionRecord,
  ContextUsage,
  InjectionRecord,
  SubagentRecord,
  ToolCallView,
  ToolStatus,
} from "./types";
import type { ChatT } from "./i18n";
import css from "./chat.module.css";

export type TraceTab = "tools" | "subagents" | "compaction" | "usage";

export interface TraceDrawerProps {
  t: ChatT;
  toolCalls: readonly ToolCallView[];
  subagents: readonly SubagentRecord[];
  subagentBusyId: string | null;
  compactions: readonly CompactionRecord[];
  approvals: readonly ApprovalRecord[];
  injections: readonly InjectionRecord[];
  commands: readonly CommandRecord[];
  usage: ContextUsage;
  onInterruptSubagent: (childId: string) => void;
  onClose: () => void;
}

const STATUS: Record<ToolStatus, "pending" | "running" | "success" | "error" | "denied"> = {
  pending: "pending",
  running: "running",
  success: "success",
  error: "error",
  denied: "denied",
};

const TABS: readonly TraceTab[] = ["tools", "subagents", "compaction", "usage"];

function tabLabel(t: ChatT, tab: TraceTab): string {
  switch (tab) {
    case "tools":
      return t("panel.chat.trace.tab.tools");
    case "subagents":
      return t("panel.chat.trace.tab.subagents");
    case "compaction":
      return t("panel.chat.trace.tab.compaction");
    default:
      return t("panel.chat.trace.tab.usage");
  }
}

function subagentStateLabel(t: ChatT, state: SubagentRecord["state"]): string {
  if (state === "running") return t("panel.chat.trace.subagent.running");
  if (state === "completed") return t("panel.chat.trace.subagent.completed");
  if (state === "failed") return t("panel.chat.trace.subagent.failed");
  if (state === "cancelled") return t("panel.chat.trace.subagent.cancelled");
  return "—";
}

function subagentModeLabel(t: ChatT, mode: string): string {
  if (mode === "one-shot") return t("panel.chat.trace.subagent.mode.one-shot");
  if (mode === "continuable") return t("panel.chat.trace.subagent.mode.continuable");
  return mode;
}

function subagentTone(
  state: SubagentRecord["state"]
): "success" | "danger" | "warning" | "neutral" {
  if (state === "completed") return "success";
  if (state === "failed") return "danger";
  if (state === "running") return "warning";
  return "neutral";
}

export function TraceDrawer(props: TraceDrawerProps): ReactNode {
  const { t, usage } = props;
  const [tab, setTab] = useState<TraceTab>("tools");

  return (
    <section
      className={css.trace}
      data-testid="chat-trace-drawer"
      aria-label={t("panel.chat.trace.title")}
    >
      <header className={css.traceHead}>
        <h3 className={css.traceTitle}>{t("panel.chat.trace.title")}</h3>
        <Button
          variant="ghost"
          size="sm"
          icon={<X size={14} />}
          onClick={props.onClose}
          aria-label={t("panel.chat.header.traceClose")}
          title={t("panel.chat.header.traceClose")}
          data-testid="chat-trace-close"
        />
      </header>
      <div className={css.traceTabs} role="tablist" aria-label={t("panel.chat.trace.tabsLabel")}>
        {TABS.map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={tab === item}
            className={css.traceTab}
            data-active={tab === item ? "true" : "false"}
            data-testid={`chat-trace-tab-${item}`}
            onClick={() => {
              setTab(item);
            }}
          >
            {tabLabel(t, item)}
          </button>
        ))}
      </div>

      <div className={css.traceBody} role="tabpanel" data-testid={`chat-trace-panel-${tab}`}>
        {tab === "tools" && (
          <div className={css.traceSection} data-testid="chat-trace-tools">
            <p className={css.traceHint}>
              {t("panel.chat.trace.tools.count", { count: props.toolCalls.length })}
            </p>
            {props.toolCalls.length === 0 ? (
              <p className={css.traceEmpty}>{t("panel.chat.trace.tools.empty")}</p>
            ) : (
              props.toolCalls.map((tc) => (
                <ToolCallCard
                  key={tc.id}
                  name={tc.name}
                  status={STATUS[tc.status]}
                  testId="chat-trace-tool-call"
                  args={toolCallArgsView(tc.arguments)}
                  {...(toolCallTitle(tc.name, tc.arguments) !== undefined
                    ? { title: toolCallTitle(tc.name, tc.arguments) ?? "" }
                    : {})}
                  {...(tc.result !== null ? { result: tc.result } : {})}
                  {...(tc.error !== null ? { error: tc.error } : {})}
                  {...(tc.durationMs !== null ? { durationMs: tc.durationMs } : {})}
                />
              ))
            )}
            {props.approvals.length > 0 && (
              <div className={css.traceGroup} data-testid="chat-trace-approvals">
                <h4 className={css.traceSubTitle}>{t("panel.chat.trace.approval.title")}</h4>
                <ul className={css.traceList}>
                  {props.approvals.map((a) => (
                    <li key={a.id} className={css.traceRow}>
                      <code>{a.toolName}</code>
                      <span className={css.traceMuted}>{a.decision}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {props.commands.length > 0 && (
              <div className={css.traceGroup} data-testid="chat-trace-commands">
                <h4 className={css.traceSubTitle}>{t("panel.chat.trace.commands.title")}</h4>
                <ul className={css.traceList}>
                  {props.commands.map((c) => (
                    <li key={c.id} className={css.traceRow}>
                      <code>/{c.name}</code>
                      <span className={css.traceMuted}>{c.status}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {props.injections.length > 0 && (
              <div className={css.traceGroup} data-testid="chat-trace-injections">
                <h4 className={css.traceSubTitle}>
                  {t("panel.chat.trace.injections.title", { count: props.injections.length })}
                </h4>
                <ul className={css.traceList}>
                  {props.injections.map((inj) => (
                    <li key={`${inj.seq}-${inj.kind}`} className={css.traceRow}>
                      <Tag tone="neutral">{inj.kind}</Tag>
                      <span className={css.traceMuted}>{inj.summary}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {tab === "subagents" && (
          <div className={css.traceSection} data-testid="chat-trace-subagents">
            {props.subagents.length === 0 ? (
              <p className={css.traceEmpty}>{t("panel.chat.trace.subagents.empty")}</p>
            ) : (
              <ul className={css.traceList}>
                {props.subagents.map((s) => (
                  <li
                    key={s.childId}
                    className={css.subagentRow}
                    data-testid={`chat-subagent-${s.childId}`}
                  >
                    <div className={css.subagentMain}>
                      <span className={css.subagentLabel}>{s.label}</span>
                      <code className={css.subagentId}>{s.childId}</code>
                      <div className={css.subagentMeta}>
                        <Tag tone="neutral">{subagentModeLabel(t, s.mode)}</Tag>
                        <Tag tone={subagentTone(s.state)}>{subagentStateLabel(t, s.state)}</Tag>
                        {(s.provider ?? "") !== "" && (
                          <span className={css.traceMuted}>
                            {s.provider}/{s.model ?? ""}
                          </span>
                        )}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={props.subagentBusyId === s.childId}
                      onClick={() => {
                        props.onInterruptSubagent(s.childId);
                      }}
                      data-testid={`chat-subagent-interrupt-${s.childId}`}
                    >
                      {props.subagentBusyId === s.childId
                        ? t("panel.chat.trace.subagent.interrupting")
                        : t("panel.chat.trace.subagent.interrupt")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === "compaction" && (
          <div className={css.traceSection} data-testid="chat-trace-compaction">
            {props.compactions.length === 0 ? (
              <p className={css.traceEmpty}>{t("panel.chat.trace.compaction.empty")}</p>
            ) : (
              <ul className={css.traceList}>
                {props.compactions.map((c) => (
                  <li key={c.id} className={css.compactionRow} data-testid="chat-compaction-row">
                    <div className={css.compactionHead}>
                      <Tag tone={c.kind === "prune" ? "neutral" : "info"}>
                        {c.kind === "prune"
                          ? t("panel.chat.trace.compaction.pruned")
                          : t("panel.chat.trace.compaction.summary")}
                      </Tag>
                      <Tag
                        tone={
                          c.state === "error"
                            ? "danger"
                            : c.state === "done"
                              ? "success"
                              : "warning"
                        }
                      >
                        {c.state === "error"
                          ? t("panel.chat.trace.compaction.error", { message: c.error ?? "" })
                          : c.state === "done"
                            ? t("panel.chat.trace.compaction.done")
                            : t("panel.chat.trace.compaction.running")}
                      </Tag>
                    </div>
                    <div className={css.compactionMeta}>
                      {c.shadowedCount > 0 && (
                        <span>
                          {t("panel.chat.trace.compaction.shadowed", { count: c.shadowedCount })}
                        </span>
                      )}
                      {c.shadowedTokens > 0 && (
                        <span>
                          {t("panel.chat.trace.compaction.tokens", {
                            tokens: formatTokens(c.shadowedTokens),
                          })}
                        </span>
                      )}
                      {c.model !== null && <span className={css.traceMuted}>{c.model}</span>}
                    </div>
                    {c.summary !== "" && <p className={css.compactionSummary}>{c.summary}</p>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === "usage" && (
          <div className={css.traceSection} data-testid="chat-trace-usage">
            <ContextMeter usage={usage} t={t} />
            <dl className={css.usageTable}>
              <dt>{t("panel.chat.trace.tab.usage")}</dt>
              <dd>
                {t("panel.chat.usage.detail", {
                  input: formatTokens(usage.usage.inputTokens),
                  output: formatTokens(usage.usage.outputTokens),
                  cacheRead: formatTokens(usage.usage.cacheReadTokens),
                  cacheWrite: formatTokens(usage.usage.cacheWriteTokens),
                })}
              </dd>
              {usage.contextWindow !== null && (
                <>
                  <dt>{t("panel.chat.usage.label")}</dt>
                  <dd>
                    {formatTokens(usage.usedTokens ?? 0)} / {formatTokens(usage.contextWindow)}
                  </dd>
                </>
              )}
            </dl>
          </div>
        )}
      </div>
    </section>
  );
}
