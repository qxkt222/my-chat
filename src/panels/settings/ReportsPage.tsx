// panels/settings/ReportsPage.tsx — 诊断页：内核状态 / 日志尾 / 面板错误 / 诊断报告（读/写/删）。
// 数据面：diagnostics ns（docs/ext-api.md §4）：kernelStatus / listReports / getReport {name} / saveReport {request} /
// deleteReport {name} / listLogFiles / tailLogs {request} / listPanelErrors {request} / clearPanelErrors {request}。
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { JsonObject, KernelClient } from "@/kernel/types";
import {
  diagClearPanelErrors,
  diagDeleteReport,
  diagGetReport,
  diagKernelStatus,
  diagListLogFiles,
  diagListPanelErrors,
  diagListReports,
  diagSaveReport,
  diagTailLogs,
} from "./api";
import {
  buildDiagnosticBody,
  classifyError,
  normalizeKernelStatus,
  normalizeLogFiles,
  normalizePanelErrors,
  normalizeReportContent,
  normalizeReports,
  normalizeSavedReport,
  normalizeTailLogs,
  type ClassifiedError,
  type KernelStatusInfo,
  type KnownErrorCode,
  type LogFilesListing,
  type PanelErrorsListing,
  type ReportContent,
  type ReportsListing,
  type TailLogs,
} from "./logic";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

export interface ReportsPageProps {
  kernel: KernelClient;
  t: SettingsT;
}

interface ReportsData {
  status: KernelStatusInfo;
  reports: ReportsListing | null;
  logFiles: LogFilesListing | null;
  tail: TailLogs | null;
  panelErrors: PanelErrorsListing | null;
}

async function settle<T>(job: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await job();
  } catch {
    return fallback;
  }
}

function reportText(view: ReportContent): string {
  if (view.format === "json" && view.content !== null) {
    try {
      return JSON.stringify(view.content, null, 2);
    } catch {
      return view.text;
    }
  }
  return view.text;
}

export function ReportsPage({ kernel, t }: ReportsPageProps): ReactNode {
  const load = useCallback(async (): Promise<ReportsData> => {
    // kernelStatus 决定「诊断命名空间是否可用」：它失败 → 整页进入错误态（含重试）。
    const status = normalizeKernelStatus(await diagKernelStatus(kernel));
    const tailRequest: JsonObject = { lines: 200 };
    const errorsRequest: JsonObject = { limit: 50 };
    const [reportsRaw, logFilesRaw, tailRaw, errorsRaw] = await Promise.all([
      settle(() => diagListReports(kernel), null),
      settle(() => diagListLogFiles(kernel), null),
      settle(() => diagTailLogs(kernel, tailRequest), null),
      settle(() => diagListPanelErrors(kernel, errorsRequest), null),
    ]);
    return {
      status,
      reports: reportsRaw === null ? null : normalizeReports(reportsRaw),
      logFiles: logFilesRaw === null ? null : normalizeLogFiles(logFilesRaw),
      tail: tailRaw === null ? null : normalizeTailLogs(tailRaw),
      panelErrors: errorsRaw === null ? null : normalizePanelErrors(errorsRaw),
    };
  }, [kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const data = loader.data;

  const [viewing, setViewing] = useState<ReportContent | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [message, setMessage] = useState("");

  const isReadonly = error?.known === "SCHEMA_TOO_NEW";
  const viewingText = useMemo(() => (viewing === null ? "" : reportText(viewing)), [viewing]);

  const run = useCallback(
    (key: string, job: () => Promise<void>): void => {
      if (busy !== "") return;
      setBusy(key);
      setError(null);
      setMessage("");
      void (async () => {
        try {
          await job();
        } catch (err) {
          setError(classifyError(err));
        } finally {
          setBusy("");
        }
      })();
    },
    [busy]
  );

  const handleGenerate = useCallback((): void => {
    if (isReadonly || data === null) return;
    const body = buildDiagnosticBody(data.status, data.tail, data.panelErrors?.errors ?? []);
    const request: JsonObject = {
      title: t("panel.settings.reports.reportTitle"),
      kind: "diagnostics",
      format: "json",
      body,
    };
    run("generate", async () => {
      const saved = normalizeSavedReport(await diagSaveReport(kernel, request));
      setMessage(t("panel.settings.reports.generated", { name: saved.name }));
      reload();
    });
  }, [data, isReadonly, kernel, reload, run, t]);

  const handleView = useCallback(
    (name: string): void => {
      run("view", async () => {
        const content = normalizeReportContent(await diagGetReport(kernel, name));
        setViewing(content);
      });
    },
    [kernel, run]
  );

  const handleDelete = useCallback(
    (name: string): void => {
      if (isReadonly) return;
      run("delete", async () => {
        await diagDeleteReport(kernel, name);
        setMessage(t("panel.settings.reports.deleted", { name }));
        setViewing((prev) => (prev !== null && prev.name === name ? null : prev));
        reload();
      });
    },
    [isReadonly, kernel, reload, run, t]
  );

  const handleClearErrors = useCallback((): void => {
    if (isReadonly) return;
    const request: JsonObject = {};
    run("clear", async () => {
      const raw = await diagClearPanelErrors(kernel, request);
      const cleared =
        typeof raw === "object" &&
        raw !== null &&
        !Array.isArray(raw) &&
        typeof (raw as Record<string, unknown>)["cleared"] === "number"
          ? ((raw as Record<string, unknown>)["cleared"] as number)
          : 0;
      setMessage(t("panel.settings.reports.cleared", { n: cleared }));
      reload();
    });
  }, [isReadonly, kernel, reload, run, t]);

  const handleFix = useCallback((_known: KnownErrorCode): void => undefined, []);

  if (loader.loading && data === null) {
    return (
      <div className={css.body} data-testid="settings-page-reports">
        <LoadingBlock t={t} />
      </div>
    );
  }

  const status = data?.status ?? null;
  const reports = data?.reports?.reports ?? [];
  const logFiles = data?.logFiles?.files ?? [];
  const tail = data?.tail ?? null;
  const panelErrors = data?.panelErrors ?? null;

  return (
    <div className={css.body} data-testid="settings-page-reports">
      <p className={css.hint}>{t("panel.settings.reports.desc")}</p>
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {error !== null && <ErrorBanner error={error} t={t} onFix={handleFix} />}
      {message !== "" && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="settings-reports-message"
        >
          <span>{message}</span>
        </div>
      )}

      <section className={css.section} data-testid="settings-reports-status">
        <h3 className={css.sectionTitle}>{t("panel.settings.reports.statusTitle")}</h3>
        {status === null ? (
          <p className={css.hint}>{t("panel.settings.about.unknown")}</p>
        ) : (
          <dl className={css.kv}>
            <dt>{t("panel.settings.about.kernelVersion")}</dt>
            <dd data-testid="settings-reports-status-version">
              {status.version}（DSH {status.dshVersion}）
            </dd>
            <dt>{t("panel.settings.about.node")}</dt>
            <dd>
              {status.node} · {status.platform}/{status.arch}
            </dd>
            <dt>{t("panel.settings.reports.mem", { rss: "" })}</dt>
            <dd>{Math.round(status.memory.rss / (1024 * 1024))} MB</dd>
            <dt>{t("panel.settings.reports.reportsDir", { dir: "" })}</dt>
            <dd className={css.mono} data-testid="settings-reports-dir">
              {data?.reports?.dir !== undefined && data.reports.dir !== ""
                ? data.reports.dir
                : status.storage.reportsDir}
            </dd>
            <dt>{t("panel.settings.reports.logsDir", { dir: "" })}</dt>
            <dd className={css.mono}>
              {data?.logFiles?.dir !== undefined && data.logFiles.dir !== ""
                ? data.logFiles.dir
                : status.storage.logsDir}
            </dd>
          </dl>
        )}
        <div className={css.actions}>
          <Button
            size="sm"
            variant="outline"
            data-testid="settings-reports-refresh"
            onClick={reload}
          >
            {t("panel.settings.refresh")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            data-testid="settings-reports-generate"
            disabled={isReadonly || busy !== "" || data === null}
            onClick={handleGenerate}
          >
            {busy === "generate"
              ? t("panel.settings.reports.generating")
              : t("panel.settings.reports.generate")}
          </Button>
        </div>
      </section>

      <section className={css.section} data-testid="settings-reports-list">
        <h3 className={css.sectionTitle}>{t("panel.settings.reports.reports")}</h3>
        {reports.length === 0 ? (
          <p className={css.hint} data-testid="settings-reports-empty">
            {t("panel.settings.reports.reportsEmpty")}
          </p>
        ) : (
          <table className={css.table}>
            <thead>
              <tr>
                <th>{t("panel.settings.reports.col.name")}</th>
                <th>{t("panel.settings.reports.col.kind")}</th>
                <th>{t("panel.settings.reports.col.bytes")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.name} data-testid={`report-row-${r.name}`}>
                  <td className={css.mono}>{r.name}</td>
                  <td>
                    {t(
                      `panel.settings.reports.kind.${["diagnostics", "migration", "crash", "other"].includes(r.kind) ? r.kind : "other"}`
                    )}
                  </td>
                  <td>{r.bytes}</td>
                  <td>
                    <span className={css.row}>
                      <Button
                        size="sm"
                        variant="ghost"
                        data-testid={`report-view-${r.name}`}
                        disabled={busy !== ""}
                        onClick={() => {
                          handleView(r.name);
                        }}
                      >
                        {t("panel.settings.reports.view")}
                      </Button>
                      {r.name.startsWith("diag-") && (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-testid={`report-delete-${r.name}`}
                          disabled={isReadonly || busy !== ""}
                          onClick={() => {
                            handleDelete(r.name);
                          }}
                        >
                          {t("panel.settings.reports.delete")}
                        </Button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {viewing !== null && (
          <div className={css.details} data-testid="report-view-panel">
            <div className={css.row}>
              <span className={css.text}>{viewing.name}</span>
              {viewing.truncated && (
                <span className={css.badge} data-tone="warn">
                  truncated
                </span>
              )}
              <Button
                size="sm"
                variant="ghost"
                data-testid="report-view-close"
                onClick={() => {
                  setViewing(null);
                }}
              >
                {t("panel.settings.reports.close")}
              </Button>
            </div>
            <pre className={css.pre} data-testid="report-view-content">
              {viewingText}
            </pre>
          </div>
        )}
      </section>

      <section className={css.section} data-testid="settings-reports-logs">
        <h3 className={css.sectionTitle}>{t("panel.settings.reports.logs")}</h3>
        {logFiles.length > 0 && (
          <ul className={css.list} data-testid="settings-reports-log-files">
            {logFiles.slice(0, 8).map((f) => (
              <li key={f.name} className={css.listItem}>
                <span className={css.listMain}>
                  <span className={`${css.text} ${css.mono}`}>{f.name}</span>
                  <span className={css.hint}>{f.bytes} B</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {tail === null ? (
          <p className={css.hint} data-testid="settings-reports-logs-empty">
            {t("panel.settings.reports.logsEmpty")}
          </p>
        ) : (
          <>
            <p className={css.hint} data-testid="settings-reports-log-tail-title">
              {t("panel.settings.reports.logTail", { name: tail.name ?? "—" })}
            </p>
            <pre className={css.pre} data-testid="report-log-tail">
              {tail.lines.join("\n")}
            </pre>
          </>
        )}
      </section>

      <section className={css.section} data-testid="settings-reports-panel-errors">
        <h3 className={css.sectionTitle}>{t("panel.settings.reports.panelErrors")}</h3>
        {panelErrors === null || panelErrors.errors.length === 0 ? (
          <p className={css.hint} data-testid="settings-reports-panel-errors-empty">
            {t("panel.settings.reports.panelErrorsEmpty")}
          </p>
        ) : (
          <ul className={css.list} data-testid="settings-reports-panel-errors-list">
            {panelErrors.errors.map((e, i) => (
              <li key={e.id === "" ? `${e.panelId}-${i}` : e.id} className={css.listItem}>
                <span className={css.listMain}>
                  <span className={`${css.text} ${css.mono}`}>{e.panelId}</span>
                  <span className={css.hint}>{e.message}</span>
                </span>
                <span className={css.hint}>{e.receivedAt}</span>
              </li>
            ))}
          </ul>
        )}
        <div className={css.actions}>
          <Button
            size="sm"
            variant="outline"
            data-testid="settings-reports-clear-errors"
            disabled={
              isReadonly || busy !== "" || panelErrors === null || panelErrors.errors.length === 0
            }
            onClick={handleClearErrors}
          >
            {t("panel.settings.reports.clearPanelErrors")}
          </Button>
        </div>
      </section>
    </div>
  );
}
