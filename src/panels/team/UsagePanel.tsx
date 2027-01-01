// panels/team/UsagePanel.tsx — 预算与用量：预算上限来自团队配置（生效预算 = min(团队上限, 启用成员之和)）；
// 实际用量来自 presets/usage（DSH tokenMeter 投影聚合），只统计团队会话（根会话 + 成员子代理）。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Button, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import * as logic from "./logic";
import type { TeamT } from "./i18n";
import type { EffectiveBudget, UsageReport } from "./types";
import css from "./team.module.css";

export interface UsagePanelProps {
  kernel: KernelClient;
  t: TeamT;
  /** 生效预算（board.budget.total 优先，缺省由团队配置本地计算）。 */
  budget: EffectiveBudget | null;
  /** 团队会话 id（根会话 + 成员子代理）。 */
  sessionIds: string[];
}

interface UsageState {
  status: "loading" | "ready" | "error";
  report: UsageReport | null;
  error: unknown;
}

export function UsagePanel({ kernel, t, budget, sessionIds }: UsagePanelProps): ReactNode {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<UsageState>({ status: "loading", report: null, error: null });

  useEffect(() => {
    let stale = false;
    api.getUsage(kernel).then(
      (res) => {
        if (stale) return;
        setState({ status: "ready", report: res, error: null });
      },
      (err: unknown) => {
        if (stale) return;
        setState((prev) => ({
          status: prev.report === null ? "error" : prev.status,
          report: prev.report,
          error: err,
        }));
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  const refresh = (): void => {
    setNonce((n) => n + 1);
  };

  const retry = (): void => {
    setState({ status: "loading", report: null, error: null });
    setNonce((n) => n + 1);
  };

  const summary = useMemo(
    () => (state.report === null ? null : logic.aggregateTeamUsage(state.report, sessionIds)),
    [state.report, sessionIds]
  );

  const cap = budget?.total.maxTokens ?? null;
  const spent = summary?.totals.totalTokens ?? 0;
  const ratio = logic.budgetRatio(spent, cap);
  const over = ratio !== null && ratio > 1;
  const remaining = cap === null ? null : Math.max(0, cap - spent);

  return (
    <section className={css.card} data-testid="team-usage-panel">
      <div className={css.toolbar}>
        <h4 className={css.sectionTitle}>{t("panel.team.usage.title")}</h4>
        <Button
          variant="ghost"
          size="sm"
          icon={<RefreshCw size={14} />}
          data-testid="team-usage-refresh"
          onClick={refresh}
        >
          {t("panel.team.usage.refresh")}
        </Button>
      </div>
      <p className={css.hint}>{t("panel.team.usage.source")}</p>

      {state.status === "loading" && state.report === null && (
        <LoadingState label={t("panel.team.loading")} testId="team-usage-loading" />
      )}
      {state.status === "error" && (
        <ErrorState
          title={t("panel.team.usage.loadFailed")}
          message={logic.errorMessageOf(state.error)}
          {...(logic.extractErrorCode(state.error) !== ""
            ? { code: logic.extractErrorCode(state.error) }
            : {})}
          testId="team-usage-error"
          actions={
            <Button variant="outline" size="sm" data-testid="team-usage-retry" onClick={retry}>
              {t("panel.team.retry")}
            </Button>
          }
        />
      )}
      {state.status === "ready" && summary !== null && (
        <>
          <div className={css.metrics} data-testid="team-usage-metrics">
            <span className={css.metric} data-testid="team-usage-budget">
              {t("panel.team.usage.budget")}：{logic.formatBudgetValue(cap)}
            </span>
            <span className={css.metric} data-testid="team-usage-spent">
              {t("panel.team.usage.spent")}：{logic.formatTokenCount(spent)}
            </span>
            <span className={css.metric} data-testid="team-usage-remaining">
              {t("panel.team.usage.remaining")}：
              {remaining === null
                ? t("panel.team.usage.unlimited")
                : logic.formatTokenCount(remaining)}
            </span>
            <span className={css.metric}>
              {t("panel.team.usage.turns")}：
              {logic.formatBudgetValue(budget?.total.maxTurns ?? null)}
            </span>
            <span className={css.metric}>
              {t("panel.team.usage.cost")}：
              {budget?.total.maxCostUsd === null || budget?.total.maxCostUsd === undefined
                ? t("panel.team.usage.unlimited")
                : `$${String(budget.total.maxCostUsd)}`}
            </span>
            <span className={css.metric} data-testid="team-usage-sessions">
              {t("panel.team.usage.sessions")}：{summary.rows.length}
            </span>
            <span className={css.metric} data-testid="team-usage-cache-hit">
              {t("panel.team.usage.cacheHit")}：{logic.formatPercent(summary.cacheHitRate)}
            </span>
            <span className={css.metric}>
              {t("panel.team.usage.pressure")}：
              {summary.pressureTokens === null
                ? t("panel.team.usage.na")
                : `${logic.formatTokenCount(summary.pressureTokens)} / ${
                    summary.contextWindow === null
                      ? "—"
                      : logic.formatTokenCount(summary.contextWindow)
                  }`}
            </span>
          </div>
          {ratio !== null && (
            <div
              className={css.budgetBar}
              data-over={over ? "true" : "false"}
              data-testid="team-usage-bar"
            >
              <div
                className={css.budgetFill}
                style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }}
              />
              {over && (
                <Tag tone="danger">
                  <span data-testid="team-usage-over-budget">
                    {t("panel.team.usage.overBudget")}
                  </span>
                </Tag>
              )}
            </div>
          )}
          <div className={css.metrics} data-testid="team-usage-breakdown">
            <span className={css.metric}>
              {t("panel.team.usage.inTokens")}：
              {logic.formatTokenCount(summary.totals.uncachedInputTokens)}
            </span>
            <span className={css.metric}>
              {t("panel.team.usage.outTokens")}：
              {logic.formatTokenCount(summary.totals.outputTokens)}
            </span>
            <span className={css.metric}>
              {t("panel.team.usage.cacheRead")}：
              {logic.formatTokenCount(summary.totals.cacheReadTokens)}
            </span>
            <span className={css.metric}>
              {t("panel.team.usage.cacheWrite")}：
              {logic.formatTokenCount(summary.totals.cacheWriteTokens)}
            </span>
          </div>
          {summary.rows.length === 0 ? (
            <EmptyState
              title={t("panel.team.usage.empty")}
              description={t("panel.team.usage.emptyHint")}
              testId="team-usage-empty"
            />
          ) : (
            <table className={css.table} data-testid="team-usage-table">
              <thead>
                <tr>
                  <th>{t("panel.team.usage.colSession")}</th>
                  <th>{t("panel.team.usage.preset")}</th>
                  <th>{t("panel.team.usage.tokens")}</th>
                  <th>{t("panel.team.usage.cacheHit")}</th>
                </tr>
              </thead>
              <tbody>
                {summary.rows.map((row) => (
                  <tr key={row.sessionId} data-testid={`team-usage-row-${row.sessionId}`}>
                    <td>
                      <code className={css.code}>{row.sessionId}</code>
                    </td>
                    <td>{row.agentPreset ?? t("panel.team.usage.na")}</td>
                    <td>{logic.formatTokenCount(row.totalTokens)}</td>
                    <td>{logic.formatPercent(row.cacheHitRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
