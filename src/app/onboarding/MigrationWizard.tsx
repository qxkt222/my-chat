// app/onboarding/MigrationWizard.tsx — 迁移向导（首启遮罩与「设置 › 数据与迁移」页共用同一组件）。
// 数据面只经 PanelHostApi：host.migration.{preflight,dumpSled,collectFiles,registerLs,run,verify,rollback,onProgress,onDone}
// + host.fs.readText 读取 <v6>/migration/report.json；不 fetch / 不 invoke / 不写盘。
// 契约：docs/migration-contract.md §5–§7（v6_run / v6_verify / v6_rollback；事件 migration://progress / done）。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { PanelHostApi } from "@/host/types";
import {
  formatBytes,
  needsMigration,
  normalizeDone,
  normalizeProgress,
  parseInventory,
  parseReport,
  preflightBlockReason,
  REPORT_CHECK_IDS,
  REPORT_RELATIVE_PATH,
  summarizeEntities,
  type MigrationDone,
  type MigrationInventory,
  type MigrationPhase,
  type MigrationProgress,
  type MigrationReport,
} from "./report";
import type { OnboardingT } from "./i18n";
import type { LegacyStorageEntry } from "./storage";
import css from "./onboarding.module.css";

export interface MigrationWizardProps {
  host: PanelHostApi;
  t: OnboardingT;
  /** onboarding：首启遮罩；settings：设置 › 数据与迁移页。 */
  variant: "onboarding" | "settings";
  /** 读取浏览器存储条目（供 v6_register_ls）；缺省不登记（空数组）。 */
  collectStorage?: () => LegacyStorageEntry[];
  /** 遮罩关闭（进入应用 / 稍后再说）；settings 变体不传。 */
  onClose?: () => void;
  /** 阶段变化回调（每次读取/刷新 inventory 后报告当前 v6 phase；首启遮罩据此在 complete 时启动内核）。 */
  onPhaseChange?: (phase: MigrationPhase | null) => void;
  /** testid 前缀（缺省 migration）。 */
  testIdPrefix?: string;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string") return m;
  }
  return String(err);
}

function joinPath(root: string, ...parts: readonly string[]): string {
  const sep = root.includes("\\") ? "\\" : "/";
  const base = root.replace(/[\\/]+$/, "");
  return [base, ...parts].join(sep);
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function outcomeStatus(outcome: unknown): string | null {
  const r = recordOf(outcome);
  return r !== null && typeof r["status"] === "string" ? r["status"] : null;
}

function outcomeError(outcome: unknown): string | null {
  const r = recordOf(outcome);
  return r !== null && typeof r["error"] === "string" && r["error"] !== "" ? r["error"] : null;
}

/** 阶段 → i18n key。 */
function phaseKey(phase: MigrationPhase | null): string {
  return phase === null ? "app.onboarding.phase.none" : `app.onboarding.phase.${phase}`;
}

/** 运行中步骤 key → i18n key。 */
const STAGE_KEYS: Readonly<Record<string, string>> = {
  preflight: "app.onboarding.stage.preflight",
  dump: "app.onboarding.stage.dump",
  collect: "app.onboarding.stage.collect",
  registerLs: "app.onboarding.stage.registerLs",
  run: "app.onboarding.stage.run",
  verify: "app.onboarding.stage.verify",
  rollback: "app.onboarding.stage.rollback",
};

const RETRYABLE_PHASES: readonly MigrationPhase[] = ["collected", "converted", "failed"];
const REVIEWABLE_PHASES: readonly MigrationPhase[] = [
  "converted",
  "verified",
  "complete",
  "failed",
];

export function MigrationWizard(props: MigrationWizardProps): ReactNode {
  const { host, t, variant, collectStorage, onClose, onPhaseChange } = props;
  const prefix = props.testIdPrefix ?? "migration";

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState<{ message: string } | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [inventory, setInventory] = useState<MigrationInventory | null>(null);
  const [report, setReport] = useState<MigrationReport | null>(null);
  const [reportError, setReportError] = useState("");
  const [progress, setProgress] = useState<MigrationProgress | null>(null);
  const [done, setDone] = useState<MigrationDone | null>(null);
  const [message, setMessage] = useState("");
  const [confirmingRollback, setConfirmingRollback] = useState(false);

  const loadReport = useCallback(async (): Promise<void> => {
    try {
      const root = await host.fs.dataRoot();
      const text = await host.fs.readText(joinPath(root, ...REPORT_RELATIVE_PATH));
      let raw: unknown;
      try {
        raw = JSON.parse(text) as unknown;
      } catch (err) {
        setReportError(errorMessage(err));
        return;
      }
      const parsed = parseReport(raw);
      if (parsed === null) {
        setReportError(t("app.onboarding.report.loadError", { message: "invalid report" }));
        return;
      }
      setReport(parsed);
      setReportError("");
    } catch {
      // 报告尚未生成（或宿主无此文件）：保持空报告，不算错误。
    }
  }, [host, t]);

  const refresh = useCallback(
    async (initial: boolean): Promise<void> => {
      if (initial) setLoading(true);
      try {
        const inv = parseInventory(await host.migration.preflight());
        setInventory(inv);
        setUnavailable(inv === null ? t("app.onboarding.unavailableNoDetail") : null);
        onPhaseChange?.(inv?.v6.phase ?? null);
        await loadReport();
      } catch (err) {
        setUnavailable(errorMessage(err));
      } finally {
        if (initial) setLoading(false);
      }
    },
    [host, loadReport, onPhaseChange, t]
  );

  useEffect(() => {
    let disposed = false;
    const offs: Array<() => void> = [];
    host.migration
      .onProgress((p) => {
        if (!disposed) setProgress(normalizeProgress(p));
      })
      .then(
        (off) => {
          if (disposed) off();
          else offs.push(off);
        },
        () => undefined
      );
    host.migration
      .onDone((p) => {
        if (!disposed) setDone(normalizeDone(p));
      })
      .then(
        (off) => {
          if (disposed) off();
          else offs.push(off);
        },
        () => undefined
      );
    void host.migration.preflight().then(
      async (value) => {
        if (disposed) return;
        const inv = parseInventory(value);
        setInventory(inv);
        setUnavailable(inv === null ? t("app.onboarding.unavailableNoDetail") : null);
        onPhaseChange?.(inv?.v6.phase ?? null);
        await loadReport();
        if (!disposed) setLoading(false);
      },
      (err: unknown) => {
        if (disposed) return;
        setUnavailable(errorMessage(err));
        setLoading(false);
      }
    );
    return () => {
      disposed = true;
      for (const off of offs) off();
    };
  }, [host, loadReport, onPhaseChange, t]);

  const runExclusive = useCallback(
    async (job: () => Promise<void>): Promise<void> => {
      if (busy) return;
      setBusy(true);
      setError(null);
      setMessage("");
      try {
        await job();
      } catch (err) {
        setError({ message: errorMessage(err) });
      } finally {
        setBusy(false);
        setStage("");
      }
    },
    [busy]
  );

  const finishAfterConvert = useCallback(async (): Promise<void> => {
    setStage("verify");
    await host.migration.verify();
    await refresh(false);
    await loadReport();
    setMessage(t("app.onboarding.verifyNote"));
  }, [host, loadReport, refresh, t]);

  const handleStart = useCallback((): void => {
    void runExclusive(async () => {
      setStage("preflight");
      const inv = parseInventory(await host.migration.preflight());
      if (inv === null) throw new Error(t("app.onboarding.unavailableNoDetail"));
      setInventory(inv);
      if (!inv.ok) throw new Error(t(preflightBlockReason(inv)));
      setProgress(null);
      setDone(null);
      setStage("dump");
      await host.migration.dumpSled();
      setStage("collect");
      await host.migration.collectFiles();
      setStage("registerLs");
      const entries: LegacyStorageEntry[] = collectStorage === undefined ? [] : collectStorage();
      await host.migration.registerLs(entries);
      setStage("run");
      const outcome = await host.migration.run();
      if (outcomeStatus(outcome) === "failed") {
        const msg = outcomeError(outcome) ?? t("app.onboarding.error.done");
        await refresh(false);
        await loadReport();
        throw new Error(msg);
      }
      await finishAfterConvert();
    });
  }, [collectStorage, finishAfterConvert, host, loadReport, refresh, runExclusive, t]);

  const handleRetry = useCallback((): void => {
    void runExclusive(async () => {
      setProgress(null);
      setDone(null);
      setStage("run");
      const outcome = await host.migration.run();
      if (outcomeStatus(outcome) === "failed") {
        const msg = outcomeError(outcome) ?? t("app.onboarding.error.done");
        await refresh(false);
        await loadReport();
        throw new Error(msg);
      }
      await finishAfterConvert();
    });
  }, [finishAfterConvert, host, loadReport, refresh, runExclusive, t]);

  const handleReview = useCallback((): void => {
    void runExclusive(async () => {
      setStage("verify");
      const result = await host.migration.verify();
      const returned = parseReport(result);
      await refresh(false);
      await loadReport();
      if (returned !== null) setReport(returned);
      setMessage(t("app.onboarding.verifyNote"));
    });
  }, [host, loadReport, refresh, runExclusive, t]);

  const handleRollbackConfirm = useCallback((): void => {
    setConfirmingRollback(false);
    void runExclusive(async () => {
      setStage("rollback");
      await host.migration.rollback();
      setProgress(null);
      setReport(null);
      setReportError("");
      await refresh(false);
      setMessage(t("app.onboarding.rollbackDone", { to: "v6.rolledback-*" }));
    });
  }, [host, refresh, runExclusive, t]);

  const phase: MigrationPhase | null = inventory?.v6.phase ?? null;
  const blocked = unavailable !== null;
  const preflightNotOk = inventory !== null && !inventory.ok;
  const startDisabled = busy || blocked || preflightNotOk || phase === "complete";
  const retryDisabled = busy || blocked || phase === null || !RETRYABLE_PHASES.includes(phase);
  const reviewDisabled = busy || blocked || phase === null || !REVIEWABLE_PHASES.includes(phase);
  const rollbackDisabled =
    busy ||
    blocked ||
    inventory === null ||
    !inventory.v6.exists ||
    phase === "complete" ||
    phase === "rolled_back";
  const startLabel =
    phase === null || phase === "rolled_back"
      ? t("app.onboarding.action.start")
      : t("app.onboarding.action.resume");
  const progressPercent = progress?.percent ?? null;
  const showProgress = busy || progress !== null;

  const entitiesSummary = useMemo(
    () => (report === null ? null : summarizeEntities(report)),
    [report]
  );

  if (loading) {
    return (
      <div className={css.wizard} data-testid={`${prefix}-wizard`} data-variant={variant}>
        <p className={css.muted} data-testid={`${prefix}-loading`}>
          {t("app.onboarding.loading")}
        </p>
      </div>
    );
  }

  return (
    <div className={css.wizard} data-testid={`${prefix}-wizard`} data-variant={variant}>
      {variant === "onboarding" && (
        <header className={css.header}>
          <h2 className={css.title}>{t("app.onboarding.overlayTitle")}</h2>
          <p className={css.subtitle}>{t("app.onboarding.desc")}</p>
        </header>
      )}

      {blocked && (
        <div
          className={css.notice}
          data-kind="warn"
          role="status"
          data-testid={`${prefix}-unavailable`}
        >
          <span>{t("app.onboarding.unavailable", { message: unavailable })}</span>
          <Button
            size="sm"
            variant="outline"
            data-testid={`${prefix}-reload`}
            onClick={() => {
              void refresh(true);
            }}
          >
            {t("app.onboarding.action.retryCheck")}
          </Button>
        </div>
      )}

      {error !== null && (
        <div className={css.notice} data-kind="error" role="alert" data-testid={`${prefix}-error`}>
          <span>
            {t("app.onboarding.error.title")}：{error.message}
          </span>
        </div>
      )}

      {message !== "" && (
        <div className={css.notice} data-kind="ok" role="status" data-testid={`${prefix}-message`}>
          <span>{message}</span>
        </div>
      )}

      {inventory !== null && (
        <section className={css.section} data-testid={`${prefix}-inventory`}>
          <h3 className={css.sectionTitle}>{t("app.onboarding.inventory.title")}</h3>
          {!inventory.oldRootExists ? (
            <p className={css.text} data-testid={`${prefix}-no-old-data`}>
              {t("app.onboarding.inventory.noOldData")}
            </p>
          ) : (
            <>
              <p className={css.muted}>
                {t("app.onboarding.inventory.oldRoot", { path: inventory.oldRoot })}
              </p>
              <p className={css.text} data-testid={`${prefix}-inventory-sled`}>
                {t("app.onboarding.inventory.sled", {
                  trees: inventory.sled.treeCount,
                  keys: inventory.sled.totalKeys,
                })}
              </p>
              <p className={css.text} data-testid={`${prefix}-inventory-files`}>
                {t("app.onboarding.inventory.files", {
                  files: inventory.files.totalFiles,
                  bytes: formatBytes(inventory.files.totalBytes),
                })}
              </p>
              <p className={css.text} data-testid={`${prefix}-inventory-space`}>
                {t("app.onboarding.inventory.space", {
                  free: formatBytes(inventory.freeBytes ?? 0),
                  required: formatBytes(inventory.requiredBytes ?? 0),
                })}{" "}
                <span
                  className={css.badge}
                  data-tone={inventory.spaceOk === false ? "error" : "ok"}
                >
                  {inventory.spaceOk === false
                    ? t("app.onboarding.inventory.spaceLow")
                    : t("app.onboarding.inventory.spaceOk")}
                </span>
              </p>
              {!inventory.ok && (
                <div
                  className={css.notice}
                  data-kind="error"
                  role="alert"
                  data-testid={`${prefix}-preflight-not-ok`}
                >
                  <span>
                    {t("app.onboarding.inventory.notOk", {
                      reason: t(preflightBlockReason(inventory)),
                    })}
                  </span>
                </div>
              )}
              {inventory.warnings.length > 0 && (
                <details>
                  <summary className={css.muted}>
                    {t("app.onboarding.inventory.warnings", { n: inventory.warnings.length })}
                  </summary>
                  <ul className={css.warningList}>
                    {inventory.warnings.map((w, i) => (
                      <li key={`${w.code}-${i}`}>
                        {w.code}
                        {w.detail === "" ? "" : `：${w.detail}`}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
          <p className={css.text} data-testid={`${prefix}-phase`} data-phase={phase ?? "none"}>
            {t("app.onboarding.phase.label")}：
            <span
              className={css.badge}
              data-tone={phase === "complete" ? "ok" : phase === "failed" ? "error" : undefined}
            >
              {t(phaseKey(phase))}
            </span>
          </p>
          {phase === "complete" && (
            <p className={css.muted} data-testid={`${prefix}-completed-note`}>
              {t("app.onboarding.completedNote")}
            </p>
          )}
        </section>
      )}

      <section className={css.section} data-testid={`${prefix}-progress-section`}>
        <h3 className={css.sectionTitle}>{t("app.onboarding.progress.title")}</h3>
        {busy && stage !== "" && (
          <p className={css.text} data-testid={`${prefix}-stage`}>
            {t("app.onboarding.running", {
              stage: t(STAGE_KEYS[stage] ?? "app.onboarding.stage.run"),
            })}
          </p>
        )}
        {showProgress ? (
          <>
            <div
              className={css.progressTrack}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent ?? 0}
              data-testid={`${prefix}-progress`}
              data-percent={progressPercent ?? ""}
            >
              <div className={css.progressFill} style={{ width: `${progressPercent ?? 0}%` }} />
            </div>
            <p className={css.muted} data-testid={`${prefix}-progress-text`}>
              {progress === null
                ? t("app.onboarding.progress.waiting")
                : `${t("app.onboarding.progress.phase", { phase: progress.phase })}${
                    progress.entity !== ""
                      ? ` · ${t("app.onboarding.progress.entity", {
                          entity: progress.entity,
                          done: progress.done,
                          total: progress.total,
                        })}`
                      : ""
                  }${progressPercent !== null ? ` · ${t("app.onboarding.progress.percent", { percent: progressPercent })}` : ""}`}
            </p>
          </>
        ) : (
          <p className={css.muted} data-testid={`${prefix}-progress-idle`}>
            {t("app.onboarding.progress.waiting")}
          </p>
        )}
        {done !== null && (
          <p className={css.muted} data-testid={`${prefix}-done`} data-status={done.status}>
            {done.status === "failed"
              ? `${t("app.onboarding.error.done")}${done.error !== "" ? `：${done.error}` : ""}`
              : `${t("app.onboarding.legacyStage.done")}${done.failures > 0 ? `（${done.failures}）` : ""}`}
          </p>
        )}
      </section>

      <section className={css.section} data-testid={`${prefix}-report-section`}>
        <h3 className={css.sectionTitle}>{t("app.onboarding.report.title")}</h3>
        {reportError !== "" && (
          <div className={css.notice} data-kind="error" role="alert">
            <span>{t("app.onboarding.report.loadError", { message: reportError })}</span>
          </div>
        )}
        {report === null ? (
          <p className={css.muted} data-testid={`${prefix}-report-empty`}>
            {t("app.onboarding.report.empty")}
          </p>
        ) : (
          <>
            <p className={css.text}>
              {t("app.onboarding.report.status")}：
              <span
                className={css.badge}
                data-tone={report.status === "complete" ? "ok" : "error"}
                data-testid={`${prefix}-report-status`}
              >
                {t(
                  report.status === "complete"
                    ? "app.onboarding.report.status.complete"
                    : "app.onboarding.report.status.failed"
                )}
              </span>
            </p>
            <p className={css.muted} data-testid={`${prefix}-report-runid`}>
              {t("app.onboarding.report.runId")}：<span className={css.mono}>{report.runId}</span>
            </p>
            <p className={css.muted}>
              {t("app.onboarding.report.time")}：{report.startedAt} → {report.finishedAt}
            </p>
            {entitiesSummary !== null && (
              <p className={css.text} data-testid={`${prefix}-report-entities`}>
                {t("app.onboarding.report.entities", {
                  n: entitiesSummary.count,
                  src: entitiesSummary.src,
                  dst: entitiesSummary.dst,
                  raw: entitiesSummary.raw,
                  skipped: entitiesSummary.skipped,
                })}
              </p>
            )}
            {report.entities.length > 0 && (
              <table className={css.table} data-testid={`${prefix}-report-table`}>
                <thead>
                  <tr>
                    <th>{t("app.onboarding.report.entityHeader.entity")}</th>
                    <th>{t("app.onboarding.report.entityHeader.src")}</th>
                    <th>{t("app.onboarding.report.entityHeader.dst")}</th>
                    <th>{t("app.onboarding.report.entityHeader.raw")}</th>
                    <th>{t("app.onboarding.report.entityHeader.skipped")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.entities.map((e, i) => (
                    <tr key={`${e.entity}-${i}`} data-testid={`${prefix}-entity-${e.entity}`}>
                      <td>{e.entity}</td>
                      <td>{e.srcCount}</td>
                      <td>{e.dstCount}</td>
                      <td>{e.rawArchived}</td>
                      <td>{e.skipped}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div>
              <p className={css.muted}>{t("app.onboarding.report.checks")}</p>
              <ul className={css.checks} data-testid={`${prefix}-report-checks`}>
                {REPORT_CHECK_IDS.map((id) => {
                  const check = report.checks[id] ?? null;
                  return (
                    <li
                      key={id}
                      className={css.checkItem}
                      data-testid={`${prefix}-check-${id}`}
                      data-ok={check === null ? "na" : check.ok ? "ok" : "fail"}
                    >
                      <span className={css.text}>{t(`app.onboarding.report.check.${id}`)}</span>
                      <span
                        className={css.badge}
                        data-tone={check === null ? undefined : check.ok ? "ok" : "error"}
                      >
                        {t(
                          check === null
                            ? "app.onboarding.report.na"
                            : check.ok
                              ? "app.onboarding.report.ok"
                              : "app.onboarding.report.fail"
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
            <p className={css.text} data-testid={`${prefix}-report-secrets`}>
              {t("app.onboarding.report.secrets", {
                entries: report.secrets.entries,
                locked: report.secrets.locked,
                leaks: report.secrets.plaintextLeaks,
              })}
            </p>
            <p className={css.text} data-testid={`${prefix}-report-files`}>
              {t("app.onboarding.report.files", {
                manifest: report.files.manifestEntries,
                copied: report.files.copied,
                verified: report.files.verified,
                mismatches: report.files.mismatches,
              })}
            </p>
            {report.failures.length > 0 && (
              <>
                <p className={css.text}>
                  {t("app.onboarding.report.failures", { n: report.failures.length })}
                </p>
                <ul className={css.failureList} data-testid={`${prefix}-report-failures`}>
                  {report.failures.slice(0, 10).map((f, i) => (
                    <li key={i}>
                      {[f.entity, f.key, f.code]
                        .filter((x) => x !== undefined && x !== "")
                        .join(" · ")}
                      {f.message !== undefined && f.message !== "" ? ` — ${f.message}` : ""}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {report.warnings.length > 0 && (
              <p className={css.muted}>
                {t("app.onboarding.report.warnings", { n: report.warnings.length })}
              </p>
            )}
          </>
        )}
      </section>

      <div className={css.actions} data-testid={`${prefix}-actions`}>
        <Button
          variant="primary"
          size="sm"
          data-testid={`${prefix}-start`}
          title={t("app.onboarding.hint.start")}
          disabled={startDisabled}
          onClick={handleStart}
        >
          {startLabel}
        </Button>
        <Button
          variant="outline"
          size="sm"
          data-testid={`${prefix}-retry`}
          title={t("app.onboarding.hint.retry")}
          disabled={retryDisabled}
          onClick={handleRetry}
        >
          {t("app.onboarding.action.retry")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          data-testid={`${prefix}-review`}
          title={t("app.onboarding.hint.review")}
          disabled={reviewDisabled}
          onClick={handleReview}
        >
          {t("app.onboarding.action.review")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid={`${prefix}-rollback`}
          title={t("app.onboarding.hint.rollback")}
          disabled={rollbackDisabled}
          onClick={() => {
            setConfirmingRollback(true);
          }}
        >
          {t("app.onboarding.action.rollback")}
        </Button>
        {onClose !== undefined && (
          <Button variant="ghost" size="sm" data-testid={`${prefix}-close`} onClick={onClose}>
            {t("app.onboarding.action.continue")}
          </Button>
        )}
      </div>

      {confirmingRollback && (
        <div
          className={css.notice}
          data-kind="warn"
          role="alertdialog"
          data-testid={`${prefix}-rollback-confirm`}
        >
          <span>{t("app.onboarding.rollbackConfirm")}</span>
          <span className={css.row}>
            <Button
              variant="outline"
              size="sm"
              data-testid={`${prefix}-rollback-confirm-yes`}
              onClick={handleRollbackConfirm}
            >
              {t("app.onboarding.rollbackConfirmYes")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid={`${prefix}-rollback-confirm-no`}
              onClick={() => {
                setConfirmingRollback(false);
              }}
            >
              {t("app.onboarding.rollbackConfirmNo")}
            </Button>
          </span>
        </div>
      )}

      <p className={css.muted} data-testid={`${prefix}-hint`}>
        {phase === "failed"
          ? t("app.onboarding.hint.retry")
          : phase === "complete"
            ? t("app.onboarding.completedNote")
            : t("app.onboarding.hint.start")}
      </p>
      {variant === "settings" && inventory !== null && !needsMigration(inventory) && (
        <p className={css.muted} data-testid={`${prefix}-settings-idle-note`}>
          {inventory.oldRootExists
            ? t("app.onboarding.completedNote")
            : t("app.onboarding.inventory.noOldData")}
        </p>
      )}
    </div>
  );
}
