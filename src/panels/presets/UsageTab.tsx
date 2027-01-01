// panels/presets/UsageTab.tsx — 「用量」页签：presets/usage（DSH tokenMeter 投影聚合；W5-C）。
// 展示总会话数、token 明细、缓存命中率与会话级明细；空数据/错误/加载三态齐备。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BarChart3, RefreshCw } from "lucide-react";
import { Button, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import * as logic from "./logic";
import css from "./presets.module.css";
import type { PresetsT } from "./i18n";

interface UsageTabProps {
  kernel: KernelClient;
  t: PresetsT;
}

interface MetricDef {
  key: string;
  labelKey: string;
  value: string;
  tone?: "success" | "warning" | "danger" | "neutral";
}

export function UsageTab({ kernel, t }: UsageTabProps): ReactNode {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [report, setReport] = useState<api.UsageReport | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const hasReport = useRef(false);
  const [nonce, setNonce] = useState(0);

  // 拉取 usage：promise 回调里回填（effect 内不直接同步 setState）。
  useEffect(() => {
    let stale = false;
    const mine = ++seq.current;
    api.getUsage(kernel).then(
      (res) => {
        if (stale || seq.current !== mine) return;
        hasReport.current = true;
        setReport(res);
        setError("");
        setStatus("ready");
        setBusy(false);
      },
      (err: unknown) => {
        if (stale || seq.current !== mine) return;
        setError(api.describeError(err));
        setStatus(hasReport.current ? "ready" : "error");
        setBusy(false);
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  const refresh = (): void => {
    setBusy(true);
    setNonce((n) => n + 1);
  };

  const retry = (): void => {
    hasReport.current = false;
    setReport(null);
    setStatus("loading");
    setBusy(true);
    setNonce((n) => n + 1);
  };

  const metrics: MetricDef[] =
    report === null
      ? []
      : [
          {
            key: "sessions",
            labelKey: "panel.presets.usage.sessions",
            value: logic.formatTokenCount(report.sessions),
          },
          {
            key: "totalTokens",
            labelKey: "panel.presets.usage.totalTokens",
            value: logic.formatTokenCount(report.totals.totalTokens),
          },
          {
            key: "cacheHitRate",
            labelKey: "panel.presets.usage.cacheHitRate",
            value: logic.formatPercent(report.cacheHitRate),
            tone: logic.cacheHitTone(report.cacheHitRate),
          },
          {
            key: "uncachedInput",
            labelKey: "panel.presets.usage.uncachedInput",
            value: logic.formatTokenCount(report.totals.uncachedInputTokens),
          },
          {
            key: "output",
            labelKey: "panel.presets.usage.output",
            value: logic.formatTokenCount(report.totals.outputTokens),
          },
          {
            key: "cacheRead",
            labelKey: "panel.presets.usage.cacheRead",
            value: logic.formatTokenCount(report.totals.cacheReadTokens),
          },
          {
            key: "cacheWrite",
            labelKey: "panel.presets.usage.cacheWrite",
            value: logic.formatTokenCount(report.totals.cacheWriteTokens),
          },
        ];

  return (
    <div className={css.body} data-testid="presets-usage-tab">
      <div className={css.toolbar}>
        <p className={css.hint}>{t("panel.presets.usage.hint")}</p>
        {report !== null && report.generatedAt !== "" && (
          <span className={css.count} data-testid="presets-usage-generated">
            {t("panel.presets.usage.generatedAt", {
              time: logic.formatIsoDateTime(report.generatedAt),
            })}
          </span>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={<RefreshCw size={14} />}
          onClick={refresh}
          disabled={busy || status === "loading"}
          data-testid="presets-usage-refresh"
        >
          {t("panel.presets.refresh")}
        </Button>
      </div>

      {status === "error" && (
        <ErrorState
          title={t("panel.presets.loadFailed")}
          message={error}
          testId="presets-usage-error"
          actions={
            <Button size="sm" variant="outline" onClick={retry}>
              {t("panel.presets.retry")}
            </Button>
          }
        />
      )}

      {status === "loading" && report === null && (
        <LoadingState label={t("panel.presets.loading")} testId="presets-usage-loading" />
      )}

      {status === "ready" && error !== "" && (
        <div
          className={css.notice}
          data-kind="error"
          role="status"
          data-testid="presets-usage-refresh-error"
        >
          <span>{t("panel.presets.usage.refreshFailed", { message: error })}</span>
        </div>
      )}

      {status === "ready" && report !== null && (
        <>
          <div className={css.metrics} data-testid="presets-usage-metrics">
            {metrics.map((m) => (
              <div key={m.key} className={css.metric} data-testid={`usage-metric-${m.key}`}>
                <span className={css.metricLabel}>{t(m.labelKey)}</span>
                <span
                  className={css.metricValue}
                  data-tone={m.tone ?? "neutral"}
                  data-testid={`usage-metric-${m.key}-value`}
                >
                  {m.value}
                </span>
              </div>
            ))}
          </div>

          {report.sessions === 0 && report.sessionList.length === 0 ? (
            <EmptyState
              icon={<BarChart3 size={20} />}
              title={t("panel.presets.usage.empty")}
              description={t("panel.presets.usage.emptyHint")}
              testId="presets-usage-empty"
            />
          ) : (
            <section className={css.list} aria-label={t("panel.presets.usage.colSession")}>
              <div className={css.tableHead}>
                <span>{t("panel.presets.usage.colSession")}</span>
                <span>{t("panel.presets.usage.colPreset")}</span>
                <span className={css.cellNum}>{t("panel.presets.usage.colTotal")}</span>
                <span className={css.cellNum}>{t("panel.presets.usage.colHit")}</span>
                <span className={css.cellNum}>{t("panel.presets.usage.colPressure")}</span>
                <span>{t("panel.presets.usage.colCreated")}</span>
              </div>
              {report.sessionList.map((row) => {
                const pressure = logic.pressurePercent(row);
                return (
                  <div
                    key={row.sessionId}
                    className={css.tableRow}
                    data-testid={`usage-row-${row.sessionId}`}
                  >
                    <span className={`${css.cell} ${css.cellMuted}`} title={row.sessionId}>
                      {logic.shortSessionId(row.sessionId)}
                    </span>
                    <span className={css.cell}>
                      {row.agentPreset !== null && row.agentPreset !== "" ? (
                        <Tag tone="neutral">{row.agentPreset}</Tag>
                      ) : (
                        <Tag tone="outline">{t("panel.presets.usage.unknownPreset")}</Tag>
                      )}
                    </span>
                    <span className={`${css.cell} ${css.cellNum}`}>
                      {logic.formatTokenCount(row.totalTokens)}
                    </span>
                    <span className={`${css.cell} ${css.cellNum}`}>
                      {logic.formatPercent(row.cacheHitRate)}
                    </span>
                    <span className={`${css.cell} ${css.cellNum}`}>
                      {pressure === null ? "—" : `${pressure}%`}
                    </span>
                    <span className={`${css.cell} ${css.cellMuted}`}>
                      {logic.formatDateTime(row.createdAt)}
                    </span>
                  </div>
                );
              })}
            </section>
          )}
        </>
      )}
    </div>
  );
}
