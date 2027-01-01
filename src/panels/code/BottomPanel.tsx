// panels/code/BottomPanel.tsx — 中下：面板区（终端 / 输出 / 作业 / 变更）。
//   · 终端：terminal/create + attach（输出只读）+ close + list；命令经「交给助手运行」走 session/prompt（降级路径）。
//   · 输出：面板事件日志。
//   · 作业：job/list 流 + job/follow 输出 + job/kill。
//   · 变更：编辑器保存 / 监视帧 / 助手写文件类工具调用汇入的变更列表。

import type { ReactNode } from "react";
import { EmptyState, LoadingState } from "@/ui/kit";
import { Button, Input } from "@/ui/primitives";
import type { KernelClient } from "@/kernel/types";
import { ErrorBox, InlineError } from "./parts";
import { TerminalView } from "./TerminalView";
import {
  changeKindKey,
  changeSourceKey,
  formatClock,
  jobStatusKey,
  terminalStateKey,
} from "./logic";
import type { BottomTab } from "./types";
import type { CodeController } from "./useCode";
import css from "./code.module.css";

const BOTTOM_TABS: ReadonlyArray<{ value: BottomTab; labelKey: string }> = [
  { value: "terminal", labelKey: "panel.code.bottom.terminal" },
  { value: "output", labelKey: "panel.code.bottom.output" },
  { value: "jobs", labelKey: "panel.code.bottom.jobs" },
  { value: "changes", labelKey: "panel.code.bottom.changes" },
];

function TerminalPane(props: { c: CodeController; kernel: KernelClient }): ReactNode {
  const { c, kernel } = props;
  const t = c.t;
  const active = c.terminals.find((x) => x.id === c.activeTerminalId) ?? c.terminals[0] ?? null;
  return (
    <div className={css.terminalPane} data-testid="code-bottom-terminal">
      <div className={css.terminalToolbar}>
        <Button
          variant="outline"
          size="sm"
          data-testid="code-terminal-new"
          onClick={() => {
            void c.createTerminal();
          }}
        >
          {t("panel.code.terminal.new")}
        </Button>
        <div
          className={css.terminalTabs}
          role="tablist"
          aria-label={t("panel.code.terminal.tabsLabel")}
        >
          {c.terminals.map((tab) => {
            const selected = active !== null && tab.id === active.id;
            return (
              <div
                key={tab.id}
                className={selected ? css.terminalTabActive : css.terminalTab}
                data-testid="code-terminal-tab"
                data-id={tab.id}
                data-status={tab.status}
                data-active={selected ? "true" : "false"}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={css.terminalTabLabel}
                  onClick={() => {
                    c.selectTerminal(tab.id);
                  }}
                >
                  {tab.title}
                </button>
                <span className={css.terminalState} data-status={tab.status}>
                  {t(terminalStateKey(tab.status))}
                </span>
                <button
                  type="button"
                  className={css.tabClose}
                  aria-label={t("panel.code.terminal.close")}
                  data-testid="code-terminal-close"
                  onClick={() => {
                    void c.closeTerminal(tab.id);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
        {active?.info?.shellName != null && active.info.shellName !== "" && (
          <span className={css.hint}>
            {t("panel.code.terminal.shellHint", { name: active.info.shellName })}
          </span>
        )}
      </div>
      {c.terminalError !== null && (
        <InlineError error={c.terminalError} testId="code-terminal-error" />
      )}
      <div className={css.terminalBody}>
        {active === null ? (
          <EmptyState
            title={t("panel.code.terminal.empty")}
            description={t("panel.code.terminal.emptyHint")}
            testId="code-terminal-empty"
          />
        ) : active.status === "creating" ? (
          <LoadingState
            label={t("panel.code.terminal.state.creating")}
            testId="code-terminal-creating"
          />
        ) : active.status === "failed" ? (
          <ErrorBox
            title={t("panel.code.terminal.state.failed")}
            error={active.error}
            testId="code-terminal-failed"
          />
        ) : c.sessionId !== null ? (
          <TerminalView
            key={`${c.sessionId}:${active.id}`}
            kernel={kernel}
            sessionId={c.sessionId}
            terminalId={active.id}
            t={t}
            onInfo={(info) => {
              c.onTerminalInfo(active.id, info);
            }}
            onError={(message) => {
              c.onTerminalError(active.id, message);
            }}
          />
        ) : (
          <p className={css.hint} data-testid="code-terminal-waiting">
            {t("panel.code.assistant.noSession")}
          </p>
        )}
      </div>
      <div className={css.terminalCmdRow}>
        <Input
          className={css.terminalCmdInput ?? ""}
          value={c.terminalCmd}
          placeholder={t("panel.code.terminal.cmdPlaceholder")}
          aria-label={t("panel.code.terminal.cmdLabel")}
          data-testid="code-terminal-cmd-input"
          onChange={(e) => {
            c.setTerminalCmd(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            void c.runTerminalCmd();
          }}
        />
        <Button
          variant="primary"
          size="sm"
          data-testid="code-terminal-cmd-run"
          disabled={c.sessionId === null || c.sending || c.terminalCmd.trim() === ""}
          onClick={() => {
            void c.runTerminalCmd();
          }}
        >
          {t("panel.code.terminal.cmdRun")}
        </Button>
      </div>
    </div>
  );
}

function OutputPane(props: { c: CodeController }): ReactNode {
  const { c } = props;
  const t = c.t;
  if (c.output.length === 0) {
    return (
      <div className={css.outputPane} data-testid="code-bottom-output">
        <EmptyState
          title={t("panel.code.output.empty")}
          description={t("panel.code.output.emptyHint")}
          testId="code-output-empty"
        />
      </div>
    );
  }
  return (
    <div className={css.outputPane} data-testid="code-bottom-output">
      <ol
        className={css.outputList}
        aria-label={t("panel.code.output.listLabel")}
        data-testid="code-output-list"
      >
        {c.output.map((line) => (
          <li
            key={line.id}
            className={css.outputLine}
            data-level={line.level}
            data-testid="code-output-line"
          >
            <span className={css.outputTime}>{formatClock(line.at)}</span>
            <span className={css.outputLevel} data-level={line.level}>
              {line.level}
            </span>
            <span className={css.outputText}>{line.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function JobsPane(props: { c: CodeController }): ReactNode {
  const { c } = props;
  const t = c.t;
  if (c.jobs.length === 0) {
    return (
      <div className={css.jobsPane} data-testid="code-bottom-jobs">
        {c.jobsError !== null && <InlineError error={c.jobsError} testId="code-jobs-error" />}
        <EmptyState
          title={t("panel.code.jobs.empty")}
          description={t("panel.code.jobs.emptyHint")}
          testId="code-jobs-empty"
        />
      </div>
    );
  }
  return (
    <div className={css.jobsPane} data-testid="code-bottom-jobs">
      {c.jobsError !== null && <InlineError error={c.jobsError} testId="code-jobs-error" />}
      <div className={css.jobsLayout}>
        <ul
          className={css.jobsList}
          aria-label={t("panel.code.jobs.listLabel")}
          data-testid="code-jobs-list"
        >
          {c.jobs.map((job) => {
            const detailText =
              job.progress ?? job.detail ?? (job.exitCode !== null ? `exit ${job.exitCode}` : null);
            const active = job.id === c.selectedJobId;
            return (
              <li
                key={job.id}
                className={active ? css.jobRowActive : css.jobRow}
                data-testid="code-job-row"
                data-job-id={job.id}
                data-status={job.status}
              >
                <div className={css.jobMain}>
                  <span className={css.jobLabel} title={job.label}>
                    {job.description ?? job.label}
                  </span>
                  <span className={css.jobKind}>{job.kind}</span>
                  <span className={css.jobStatus} data-status={job.status}>
                    {t(jobStatusKey(job.status))}
                  </span>
                  {detailText !== null && detailText !== "" && (
                    <span className={css.jobDetail}>{detailText}</span>
                  )}
                </div>
                <div className={css.jobActions}>
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="code-job-select"
                    onClick={() => {
                      c.selectJob(job.id);
                    }}
                  >
                    {t("panel.code.jobs.open")}
                  </Button>
                  {job.status === "running" || job.status === "stopping" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      data-testid="code-job-kill"
                      disabled={c.killingJobId === job.id}
                      onClick={() => {
                        void c.killJob(job.id);
                      }}
                    >
                      {c.killingJobId === job.id
                        ? t("panel.code.jobs.killing")
                        : t("panel.code.jobs.kill")}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
        {c.selectedJobId !== null && (
          <div
            className={css.jobOutput}
            data-testid="code-job-detail"
            data-job-id={c.selectedJobId}
          >
            <h4 className={css.jobOutputTitle}>{t("panel.code.jobs.outputTitle")}</h4>
            {c.jobFollowError !== null && (
              <InlineError error={c.jobFollowError} testId="code-job-follow-error" />
            )}
            {c.jobOutput === "" ? (
              <p className={css.hint} data-testid="code-job-output-empty">
                {c.jobFollowStatus === "loading"
                  ? t("panel.code.loading")
                  : t("panel.code.jobs.outputEmpty")}
              </p>
            ) : (
              <pre className={css.jobOutputPre} data-testid="code-job-output">
                {c.jobOutput}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ChangesPane(props: { c: CodeController }): ReactNode {
  const { c } = props;
  const t = c.t;
  if (c.changes.length === 0) {
    return (
      <div className={css.changesPane} data-testid="code-bottom-changes">
        <EmptyState
          title={t("panel.code.changes.empty")}
          description={t("panel.code.changes.emptyHint")}
          testId="code-changes-empty"
        />
      </div>
    );
  }
  return (
    <div className={css.changesPane} data-testid="code-bottom-changes">
      <ul
        className={css.changesList}
        aria-label={t("panel.code.changes.listLabel")}
        data-testid="code-changes-list"
      >
        {c.changes.map((row) => (
          <li
            key={row.path}
            className={css.changeRow}
            data-testid="code-change-row"
            data-path={row.path}
            data-rel={row.rel}
            data-kind={row.kind}
          >
            <button
              type="button"
              className={css.changeOpen}
              aria-label={t("panel.code.changes.open", { path: row.rel })}
              data-testid="code-change-open"
              onClick={() => {
                c.openFile(row.rel);
              }}
            >
              {row.rel}
            </button>
            <span className={css.changeKind} data-kind={row.kind}>
              {t(changeKindKey(row.kind))}
            </span>
            {row.sources.map((s) => (
              <span key={s} className={css.changeSource}>
                {t(changeSourceKey(s))}
              </span>
            ))}
            <span className={css.changeTime}>{formatClock(row.at)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BottomPanel(props: { c: CodeController; kernel: KernelClient }): ReactNode {
  const { c, kernel } = props;
  const t = c.t;
  return (
    <section
      className={css.bottom}
      data-testid="code-bottom-panel"
      aria-label={t("panel.code.bottom.label")}
    >
      <div className={css.bottomTabs} role="tablist" aria-label={t("panel.code.bottom.tabsLabel")}>
        {BOTTOM_TABS.map((item) => {
          const active = c.bottomTab === item.value;
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? css.bottomTabActive : css.bottomTab}
              data-testid={`code-bottom-tab-${item.value}`}
              onClick={() => {
                c.setBottomTab(item.value);
              }}
            >
              {t(item.labelKey)}
              {item.value === "changes" && c.changes.length > 0 && (
                <span className={css.tabCount} data-testid="code-changes-count">
                  {c.changes.length}
                </span>
              )}
              {item.value === "jobs" && c.jobs.length > 0 && (
                <span className={css.tabCount} data-testid="code-jobs-count">
                  {c.jobs.length}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className={css.bottomBody} role="tabpanel">
        {c.bottomTab === "terminal" && <TerminalPane c={c} kernel={kernel} />}
        {c.bottomTab === "output" && <OutputPane c={c} />}
        {c.bottomTab === "jobs" && <JobsPane c={c} />}
        {c.bottomTab === "changes" && <ChangesPane c={c} />}
      </div>
    </section>
  );
}
