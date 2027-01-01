// panels/todo/AutomationTab.tsx — 「自动化」tab（W9-B；FC-07：工作流 UI 并入 todo 面板）：
// 左：工作流列表；中：纵向步骤画布（只读 + 简单编辑：改名 / 启停 / 立即运行）；右：运行历史（状态/步骤输出/会话链接）。
// 数据面只经 useAutomation → kernel.rpc("workflows", …)。

import { useState, type ReactNode } from "react";
import type { KernelClient } from "@/kernel/types";
import type { PanelNavigate } from "../types";
import {
  describeTodoError,
  formatDuration,
  formatEpoch,
  runDurationMs,
  runStatusLabelKey,
  runStatusTone,
  stepSummary,
  stepTypeLabelKey,
  triggerKindLabelKey,
  triggerSummary,
  type TodoT,
} from "./logic";
import type { WorkflowRun } from "./types";
import { useAutomation } from "./useAutomation";
import css from "./todo.module.css";

export interface AutomationTabProps {
  kernel: KernelClient;
  kernelUsable: boolean;
  t: TodoT;
  navigate: PanelNavigate;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\r/g, "");
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

export function AutomationTab(props: AutomationTabProps): ReactNode {
  const c = useAutomation({
    kernel: props.kernel,
    kernelUsable: props.kernelUsable,
    t: props.t,
  });
  const { t } = c;
  const selected = c.selected;
  // 名称草稿按工作流 id 归属：启停等操作刷新 updatedAt 时不丢未保存的改名输入。
  const [nameState, setNameState] = useState<{ id: string; name: string } | null>(null);
  const nameDraft =
    selected === null
      ? ""
      : nameState !== null && nameState.id === selected.id
        ? nameState.name
        : selected.name;

  const onRename = (id: string, name: string): void => {
    void (async () => {
      const ok = await c.rename(id, name);
      if (ok) setNameState(null);
    })();
  };

  return (
    <div className={css.auto} data-testid="automation-tab">
      {c.actionError !== null ? (
        <div className={css.errorBar} role="alert" data-testid="auto-action-error">
          <span className={css.errorTitle}>{describeTodoError(t, c.actionError).title}</span>
          {c.actionError.code !== "" ? (
            <code className={css.errorCode} data-testid="auto-action-error-code">
              {c.actionError.code}
            </code>
          ) : null}
          {describeTodoError(t, c.actionError).detail !== "" ? (
            <span className={css.errorDetail}>{describeTodoError(t, c.actionError).detail}</span>
          ) : null}
          <button
            type="button"
            className={css.iconButton}
            data-testid="auto-action-error-dismiss"
            aria-label={t("panels.todo.actionError.dismiss")}
            onClick={c.clearActionError}
          >
            ×
          </button>
        </div>
      ) : null}
      {c.notice !== null ? (
        <div className={css.notice} role="status" data-testid="auto-notice">
          {c.notice}
        </div>
      ) : null}

      {c.state.state === "error" ? (
        <div className={css.stateBox} data-testid="auto-error" role="alert">
          <h2 className={css.stateTitle}>{t("panels.todo.auto.err.loadFailed")}</h2>
          {c.state.error !== null && c.state.error.code !== "" ? (
            <code className={css.errorCode} data-testid="auto-error-code">
              {c.state.error.code}
            </code>
          ) : null}
          {c.state.error !== null && c.state.error.message !== "" ? (
            <p className={css.errorDetail}>{c.state.error.message}</p>
          ) : null}
          <button type="button" className={css.button} data-testid="auto-retry" onClick={c.retry}>
            {t("panels.todo.boot.retry")}
          </button>
        </div>
      ) : c.state.state === "loading" && c.workflows.length === 0 ? (
        <div className={css.stateBox} data-testid="auto-loading" role="status" aria-busy="true">
          <p className={css.hint}>{t("panels.todo.auto.loading")}</p>
        </div>
      ) : (
        <div className={css.autoBody}>
          <aside
            className={css.autoList}
            data-testid="auto-list"
            aria-label={t("panels.todo.auto.listLabel")}
          >
            {c.workflows.length === 0 ? (
              <div className={css.emptyBox} data-testid="auto-empty">
                <p className={css.emptyTitle}>{t("panels.todo.auto.empty")}</p>
                <p className={css.hint}>{t("panels.todo.auto.emptyHint")}</p>
              </div>
            ) : (
              <ul className={css.wfList}>
                {c.workflows.map((wf) => {
                  const active = wf.id === c.selectedId;
                  return (
                    <li key={wf.id}>
                      <button
                        type="button"
                        className={css.wfItem}
                        data-active={active ? "true" : "false"}
                        aria-current={active ? "true" : undefined}
                        data-testid={`auto-wf-${wf.id}`}
                        onClick={() => {
                          c.select(wf.id);
                        }}
                      >
                        <span className={css.wfName}>{wf.name}</span>
                        <span className={css.wfMeta}>
                          <span className={css.triggerBadge} data-kind={wf.trigger.kind}>
                            {t(triggerKindLabelKey(wf.trigger.kind))}
                          </span>
                          <span className={css.stepsBadge}>
                            {t("panels.todo.auto.stepsCount", { n: wf.steps.length })}
                          </span>
                          <span
                            className={css.runBadge}
                            data-tone={runStatusTone(wf.lastRun === null ? "" : wf.lastRun.status)}
                            data-testid={`auto-wf-status-${wf.id}`}
                          >
                            {wf.lastRun === null
                              ? t("panels.todo.auto.neverRun")
                              : t(runStatusLabelKey(wf.lastRun.status))}
                          </span>
                          <span
                            className={css.enabledPill}
                            data-enabled={wf.enabled ? "true" : "false"}
                          >
                            {wf.enabled
                              ? t("panels.todo.auto.enabled")
                              : t("panels.todo.auto.disabled")}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>

          <main className={css.autoCanvas} data-testid="auto-canvas">
            {selected === null ? (
              <div className={css.emptyBox} data-testid="auto-canvas-empty">
                <p className={css.emptyTitle}>{t("panels.todo.auto.noSelection")}</p>
              </div>
            ) : (
              <>
                <div className={css.canvasHeader}>
                  <input
                    className={css.input}
                    type="text"
                    aria-label={t("panels.todo.auto.nameLabel")}
                    data-testid="auto-name-input"
                    value={nameDraft}
                    onChange={(e) => {
                      setNameState({ id: selected.id, name: e.target.value });
                    }}
                  />
                  <button
                    type="button"
                    className={css.button}
                    data-testid="auto-rename-save"
                    disabled={
                      c.busy || nameDraft.trim() === "" || nameDraft.trim() === selected.name
                    }
                    onClick={() => {
                      onRename(selected.id, nameDraft);
                    }}
                  >
                    {t("panels.todo.auto.rename")}
                  </button>
                  <button
                    type="button"
                    className={css.button}
                    data-testid="auto-toggle-enabled"
                    disabled={c.busy}
                    onClick={() => {
                      c.toggleEnabled(selected);
                    }}
                  >
                    {selected.enabled
                      ? t("panels.todo.auto.disable")
                      : t("panels.todo.auto.enable")}
                  </button>
                  <button
                    type="button"
                    className={css.buttonPrimary}
                    data-testid="auto-run-now"
                    disabled={c.running || c.busy}
                    onClick={() => {
                      c.runNow(selected.id);
                    }}
                  >
                    {c.running ? t("panels.todo.auto.running") : t("panels.todo.auto.runNow")}
                  </button>
                </div>

                {selected.description !== "" ? (
                  <p className={css.autoDesc} data-testid="auto-description">
                    {selected.description}
                  </p>
                ) : null}

                <div className={css.triggerRow} data-testid="auto-trigger">
                  <span className={css.triggerBadge} data-kind={selected.trigger.kind}>
                    {t(triggerKindLabelKey(selected.trigger.kind))}
                  </span>
                  {triggerSummary(selected.trigger) !== "" ? (
                    <code className={css.triggerSummary} data-testid="auto-trigger-summary">
                      {triggerSummary(selected.trigger)}
                    </code>
                  ) : null}
                  <span
                    className={css.enabledPill}
                    data-enabled={selected.enabled ? "true" : "false"}
                    data-testid="auto-enabled-pill"
                  >
                    {selected.enabled
                      ? t("panels.todo.auto.enabled")
                      : t("panels.todo.auto.disabled")}
                  </span>
                </div>

                {selected.steps.length === 0 ? (
                  <p className={css.hint} data-testid="auto-steps-empty">
                    {t("panels.todo.auto.noSteps")}
                  </p>
                ) : (
                  <ol className={css.canvas} data-testid="auto-steps">
                    {selected.steps.map((step, index) => (
                      <li
                        key={step.id}
                        className={css.stepCard}
                        data-testid={`auto-step-${step.id}`}
                        data-type={step.type}
                      >
                        <div className={css.stepHead}>
                          <span className={css.stepIndex}>{index + 1}</span>
                          <span className={css.stepType} data-testid={`auto-step-type-${step.id}`}>
                            {t(stepTypeLabelKey(step.type))}
                          </span>
                          <code className={css.stepId}>{step.id}</code>
                          {step.name !== undefined && step.name !== "" ? (
                            <span className={css.stepName}>{step.name}</span>
                          ) : null}
                        </div>
                        {stepSummary(step) !== "" ? (
                          <p
                            className={css.stepSummary}
                            data-testid={`auto-step-summary-${step.id}`}
                          >
                            {stepSummary(step)}
                          </p>
                        ) : null}
                        {step.when !== undefined && step.when !== "" ? (
                          <p className={css.hint} data-testid={`auto-step-when-${step.id}`}>
                            {t("panels.todo.auto.when", { expr: step.when })}
                          </p>
                        ) : null}
                        {step.continueOnError === true ? (
                          <span
                            className={css.stepFlag}
                            data-testid={`auto-step-continue-${step.id}`}
                          >
                            {t("panels.todo.auto.continueOnError")}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                )}
              </>
            )}
          </main>

          <aside
            className={css.autoHistory}
            data-testid="auto-history"
            aria-label={t("panels.todo.auto.history")}
          >
            <div className={css.historyHead}>
              <h4 className={css.sectionTitle}>{t("panels.todo.auto.history")}</h4>
              {selected !== null ? (
                <span className={css.hint} data-testid="auto-runs-total">
                  {t("panels.todo.auto.runsTotal", { total: c.runsState.total })}
                </span>
              ) : null}
              {selected !== null ? (
                <button
                  type="button"
                  className={css.button}
                  data-testid="auto-clear-runs"
                  disabled={c.busy || c.runsState.runs.length === 0}
                  onClick={() => {
                    c.clearRuns(selected.id);
                  }}
                >
                  {t("panels.todo.auto.clearRuns")}
                </button>
              ) : null}
            </div>

            {selected === null ? (
              <p className={css.hint}>{t("panels.todo.auto.noSelection")}</p>
            ) : c.runsState.state === "error" ? (
              <div className={css.errorInline} role="alert" data-testid="runs-error">
                <p>{t("panels.todo.auto.runsLoadFailed")}</p>
                {c.runsState.error !== null && c.runsState.error.code !== "" ? (
                  <code className={css.errorCode} data-testid="runs-error-code">
                    {c.runsState.error.code}
                  </code>
                ) : null}
                <button
                  type="button"
                  className={css.button}
                  data-testid="runs-retry"
                  onClick={c.retryRuns}
                >
                  {t("panels.todo.boot.retry")}
                </button>
              </div>
            ) : c.runsState.state === "loading" && c.runsState.runs.length === 0 ? (
              <p className={css.hint} data-testid="runs-loading">
                {t("panels.todo.auto.runsLoading")}
              </p>
            ) : (
              <>
                {c.lastRun !== null ? <LastRunBanner run={c.lastRun} t={t} /> : null}
                {c.runsState.runs.length === 0 ? (
                  <p className={css.hint} data-testid="runs-empty">
                    {t("panels.todo.auto.noRuns")}
                  </p>
                ) : (
                  <ul className={css.runs}>
                    {c.runsState.runs.map((run) => (
                      <RunCard key={run.id} run={run} t={t} navigate={props.navigate} />
                    ))}
                  </ul>
                )}
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

function LastRunBanner({ run, t }: { run: WorkflowRun; t: TodoT }): ReactNode {
  return (
    <div
      className={css.lastRun}
      data-tone={runStatusTone(run.status)}
      data-testid="auto-last-run"
      role="status"
    >
      <span className={css.runBadge} data-tone={runStatusTone(run.status)}>
        {t(runStatusLabelKey(run.status))}
      </span>
      <span className={css.hint}>
        {t("panels.todo.auto.lastRunSummary", { id: run.id, steps: run.steps.length })}
      </span>
    </div>
  );
}

function RunCard({
  run,
  t,
  navigate,
}: {
  run: WorkflowRun;
  t: TodoT;
  navigate: PanelNavigate;
}): ReactNode {
  const dur = runDurationMs(run);
  return (
    <li className={css.runCard} data-testid={`auto-run-${run.id}`} data-status={run.status}>
      <div className={css.runHead}>
        <span
          className={css.runBadge}
          data-tone={runStatusTone(run.status)}
          data-testid={`auto-run-status-${run.id}`}
        >
          {t(runStatusLabelKey(run.status))}
        </span>
        <span className={css.hint}>{t(triggerKindLabelKey(run.triggerKind))}</span>
        <span className={css.hint}>{formatEpoch(run.startedAt)}</span>
        {dur !== null ? <span className={css.hint}>{formatDuration(dur)}</span> : null}
      </div>
      <code className={css.runId}>{run.id}</code>
      {run.steps.length > 0 ? (
        <ol className={css.runSteps}>
          {run.steps.map((step) => (
            <li
              key={step.stepId}
              className={css.runStep}
              data-testid={`run-step-${run.id}-${step.stepId}`}
              data-status={step.status}
            >
              <span className={css.runStepId}>{step.stepId}</span>
              <span className={css.runBadge} data-tone={runStatusTone(step.status)}>
                {t(runStatusLabelKey(step.status))}
              </span>
              {step.error !== "" ? (
                <span
                  className={css.errorText}
                  data-testid={`run-step-error-${run.id}-${step.stepId}`}
                >
                  {step.error}
                </span>
              ) : null}
              {step.output !== "" ? (
                <pre
                  className={css.output}
                  data-testid={`run-step-output-${run.id}-${step.stepId}`}
                >
                  {clip(step.output, 240)}
                </pre>
              ) : null}
              {step.sessionId !== null ? (
                <button
                  type="button"
                  className={css.linkButton}
                  data-testid={`run-step-session-${run.id}-${step.stepId}`}
                  onClick={() => {
                    navigate(`#/chat?conv=${encodeURIComponent(step.sessionId ?? "")}`);
                  }}
                >
                  {t("panels.todo.ai.openConversation")}
                </button>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}
