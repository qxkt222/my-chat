// panels/team/TrajectoryPanel.tsx — 成员消息轨迹：会话日志（session/events 历史页 + session/observeEvent 增量流）、
// 收件箱（session/state 的 queue / pendingInput）、成员用量投影（session/projections 的 tokenUsage / contextPressure）。
// 非根成员：经 subagents/prompt 发送消息到其 inbox、subagents/interruptByUser 中断。
import { useEffect, useState, type ReactNode } from "react";
import { Button, Input, Tag } from "@/ui/primitives";
import { EmptyState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import type { PanelNavigate } from "../types";
import * as api from "./api";
import * as logic from "./logic";
import { ErrorNotice } from "./ErrorNotice";
import type { TeamT } from "./i18n";
import type { SessionAddress, SessionProjectionView, SessionState, TrajectoryRow } from "./types";
import css from "./team.module.css";

export interface TrajectoryPanelProps {
  kernel: KernelClient;
  t: TeamT;
  navigate: PanelNavigate;
  memberId: string;
  address: SessionAddress;
  isRoot: boolean;
}

type StreamState = "idle" | "streaming" | "ended" | "error";

function rowKindKey(kind: TrajectoryRow["kind"]): string {
  switch (kind) {
    case "user":
      return "panel.team.trajectory.kind.user";
    case "assistant":
      return "panel.team.trajectory.kind.assistant";
    case "reasoning":
      return "panel.team.trajectory.kind.reasoning";
    case "tool-call":
      return "panel.team.trajectory.kind.toolCall";
    case "tool-result":
      return "panel.team.trajectory.kind.toolResult";
    case "system":
      return "panel.team.trajectory.kind.system";
    case "event":
      return "panel.team.trajectory.kind.event";
  }
}

function placementKey(placement: string): string {
  if (placement === "steering") return "panel.team.trajectory.placement.steering";
  if (placement === "context") return "panel.team.trajectory.placement.context";
  return "panel.team.trajectory.placement.queued";
}

export function TrajectoryPanel({
  kernel,
  t,
  navigate,
  memberId,
  address,
  isRoot,
}: TrajectoryPanelProps): ReactNode {
  const [nonce, setNonce] = useState(0);
  const [logStatus, setLogStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<unknown>(null);
  const [rows, setRows] = useState<TrajectoryRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [streamState, setStreamState] = useState<StreamState>("idle");
  const [streamError, setStreamError] = useState("");
  const [state, setState] = useState<SessionState | null>(null);
  const [projection, setProjection] = useState<SessionProjectionView | null>(null);
  const [message, setMessage] = useState("");
  const [delivery, setDelivery] = useState<"queue" | "steer">("queue");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [provider, setProvider] = useState("");
  const [modelId, setModelId] = useState("");
  const [modelError, setModelError] = useState<string | null>(null);

  /** 重试：先在事件处理器里清空，再触发 effect 重拉（effect 体内不直接 setState）。 */
  const retry = (): void => {
    setLogStatus("loading");
    setLoadError(null);
    setRows([]);
    setHasMore(false);
    setStreamState("idle");
    setStreamError("");
    setState(null);
    setProjection(null);
    setNonce((n) => n + 1);
  };

  // 历史页 + 收件箱 + 投影 + 增量事件流（组件按成员 key 重挂载；重试走 retry()）。
  useEffect(() => {
    let stale = false;

    api.readSessionEvents(kernel, address, { maxMessages: 100 }).then(
      (page) => {
        if (stale) return;
        setRows(logic.trajectoryRowsFromEvents(page.records));
        setHasMore(page.hasMore);
        setLogStatus("ready");
      },
      (err: unknown) => {
        if (stale) return;
        setLoadError(err);
        setLogStatus("error");
      }
    );
    api.readSessionState(kernel, memberId).then(
      (s) => {
        if (!stale) setState(s);
      },
      () => undefined
    );
    api.readSessionProjections(kernel, memberId).then(
      (p) => {
        if (!stale) setProjection(p);
      },
      () => undefined
    );

    const controller = new AbortController();
    const run = async (): Promise<void> => {
      try {
        for await (const frame of api.observeSessionEvents(kernel, address, controller.signal)) {
          if (stale || controller.signal.aborted) return;
          if ("ready" in frame) {
            setStreamState("streaming");
            continue;
          }
          const added = logic.trajectoryRowsFromEvent(frame.event);
          if (added.length > 0) setRows((prev) => logic.mergeTrajectoryRows(prev, added));
          if (frame.event.type === "turn/end" || frame.event.type === "agent/disposed") {
            api.readSessionState(kernel, memberId).then(
              (s) => {
                if (!stale) setState(s);
              },
              () => undefined
            );
          }
        }
        if (!stale && !controller.signal.aborted) setStreamState("ended");
      } catch (err: unknown) {
        if (stale || controller.signal.aborted) return;
        setStreamError(logic.errorMessageOf(err));
        setStreamState("error");
      }
    };
    void run();
    return () => {
      stale = true;
      controller.abort();
    };
  }, [kernel, address, memberId, nonce]);

  const handleSend = (): void => {
    if (busy || message.trim() === "") return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    const payload = logic.subagentPromptPayload(
      memberId,
      message.trim(),
      delivery,
      api.mintRequestId("team-msg")
    );
    api.promptSubagent(kernel, payload).then(
      (messageId) => {
        setBusy(false);
        setMessage("");
        setNotice(t("panel.team.trajectory.sent", { id: messageId || "?" }));
      },
      (err: unknown) => {
        setBusy(false);
        setActionError(err);
      }
    );
  };

  const handleInterrupt = (): void => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    api.interruptSubagent(kernel, memberId).then(
      () => {
        setBusy(false);
        setNotice(t("panel.team.trajectory.interrupted"));
      },
      (err: unknown) => {
        setBusy(false);
        setActionError(err);
      }
    );
  };

  const handleModel = (): void => {
    if (busy) return;
    if (provider.trim() === "" || modelId.trim() === "") {
      setModelError("panel.team.trajectory.modelRequired");
      return;
    }
    setModelError(null);
    setBusy(true);
    setActionError(null);
    setNotice(null);
    api
      .selectSubagentModel(kernel, {
        childSessionId: memberId,
        provider: provider.trim(),
        model: modelId.trim(),
      })
      .then(
        (selected) => {
          setBusy(false);
          setNotice(
            t("panel.team.trajectory.modelApplied", {
              provider: selected?.provider ?? provider.trim(),
              model: selected?.model ?? modelId.trim(),
            })
          );
        },
        (err: unknown) => {
          setBusy(false);
          setActionError(err);
        }
      );
  };

  const usage = projection?.tokenUsage ?? null;
  const pressure = projection?.contextPressure ?? null;
  const streamLabel =
    streamState === "streaming"
      ? t("panel.team.trajectory.streaming")
      : streamState === "error"
        ? t("panel.team.trajectory.streamError", { message: streamError })
        : streamState === "ended"
          ? t("panel.team.trajectory.streamReady")
          : t("panel.team.trajectory.streaming");

  return (
    <section className={css.card} data-testid="team-trajectory">
      <div className={css.toolbar}>
        <h4 className={css.sectionTitle}>{t("panel.team.trajectory.title")}</h4>
        <code className={css.code} data-testid="team-trajectory-member">
          {memberId}
        </code>
        <span
          className={css.streamBadge}
          data-state={streamState}
          data-testid="team-trajectory-stream"
          role="status"
        >
          {streamLabel}
        </span>
        {state !== null && (
          <Tag tone={state.running ? "info" : "neutral"}>
            <span
              data-testid="team-trajectory-state"
              data-running={state.running ? "true" : "false"}
            >
              {state.running
                ? t("panel.team.trajectory.stateRunning")
                : t("panel.team.trajectory.stateIdle")}
            </span>
          </Tag>
        )}
      </div>
      <p className={css.hint}>{t("panel.team.trajectory.hint")}</p>

      <div className={css.subsection} data-testid="team-inbox">
        <span className={css.label}>{t("panel.team.trajectory.inbox")}</span>
        {state === null || state.queue.length === 0 ? (
          <span className={css.hint} data-testid="team-inbox-empty">
            {t("panel.team.trajectory.inboxEmpty")}
          </span>
        ) : (
          <ul className={css.inboxList}>
            {state.queue.map((item) => (
              <li key={item.id} className={css.inboxItem} data-testid="team-inbox-item">
                <Tag tone="outline">{t(placementKey(item.placement))}</Tag>
                <span className={css.rowSub}>{item.text !== "" ? item.text : item.id}</span>
              </li>
            ))}
          </ul>
        )}
        {state !== null && state.pendingInput.length > 0 && (
          <span className={css.warning} data-testid="team-pending-input">
            {t("panel.team.trajectory.pendingInput", { kinds: state.pendingInput.join(", ") })}
          </span>
        )}
      </div>

      {logStatus === "error" && (
        <ErrorNotice
          error={loadError}
          t={t}
          navigate={navigate}
          onRetry={retry}
          testId="team-trajectory-error"
        />
      )}
      {logStatus === "ready" && rows.length === 0 && (
        <EmptyState
          title={t("panel.team.trajectory.empty")}
          description={t("panel.team.trajectory.emptyHint")}
          testId="team-trajectory-empty"
        />
      )}
      {logStatus === "ready" && rows.length > 0 && (
        <ol className={css.trajectoryList} data-testid="team-trajectory-rows">
          {rows.map((r) => (
            <li
              key={r.key}
              className={css.trajectoryRow}
              data-testid="trajectory-row"
              data-kind={r.kind}
              data-tool={r.toolName ?? undefined}
            >
              <div className={css.rowTitleLine}>
                <Tag
                  tone={
                    r.kind === "user"
                      ? "info"
                      : r.kind === "tool-result" && r.status === "error"
                        ? "danger"
                        : r.status === "ok"
                          ? "success"
                          : "outline"
                  }
                >
                  {t(rowKindKey(r.kind))}
                </Tag>
                {r.toolName !== null && r.toolName !== "" && (
                  <code className={css.code}>{r.toolName}</code>
                )}
                {r.status === "ok" && <Tag tone="success">{t("panel.team.trajectory.toolOk")}</Tag>}
                {r.status === "error" && (
                  <Tag tone="danger">{t("panel.team.trajectory.toolError")}</Tag>
                )}
                <span className={css.rowSub}>{t("panel.team.trajectory.seq", { seq: r.seq })}</span>
                {r.time !== null && <span className={css.rowSub}>{logic.formatClock(r.time)}</span>}
              </div>
              <pre className={css.trajectoryText}>{r.text}</pre>
            </li>
          ))}
        </ol>
      )}
      {logStatus === "loading" && (
        <LoadingState
          label={t("panel.team.trajectory.loadingLog")}
          testId="team-trajectory-loading"
        />
      )}
      {logStatus === "ready" && hasMore && (
        <p className={css.hint} data-testid="team-trajectory-has-more">
          {t("panel.team.trajectory.hasMore")}
        </p>
      )}

      <div className={css.subsection} data-testid="team-member-usage">
        <span className={css.label}>{t("panel.team.trajectory.memberUsage")}</span>
        {usage === null && pressure === null ? (
          <span className={css.hint} data-testid="team-member-usage-empty">
            {t("panel.team.trajectory.usageUnavailable")}
          </span>
        ) : (
          <div className={css.metrics}>
            {usage !== null && (
              <>
                <span className={css.metric}>
                  {t("panel.team.usage.inTokens")}：
                  {logic.formatTokenCount(usage.uncachedInputTokens)}
                </span>
                <span className={css.metric}>
                  {t("panel.team.usage.outTokens")}：{logic.formatTokenCount(usage.outputTokens)}
                </span>
                <span className={css.metric}>
                  {t("panel.team.usage.cacheRead")}：{logic.formatTokenCount(usage.cacheReadTokens)}
                </span>
                <span className={css.metric}>
                  {t("panel.team.usage.cacheWrite")}：
                  {logic.formatTokenCount(usage.cacheWriteTokens)}
                </span>
              </>
            )}
            {pressure !== null && (
              <span className={css.metric} data-testid="team-member-pressure">
                {t("panel.team.trajectory.contextPressure", {
                  used: logic.formatBudgetValue(
                    pressure.projectedTokens ?? pressure.pressureTokens
                  ),
                  window: logic.formatBudgetValue(pressure.contextWindow),
                })}
              </span>
            )}
          </div>
        )}
      </div>

      {isRoot ? (
        <p className={css.hint} data-testid="team-trajectory-root-hint">
          {t("panel.team.runtime.rootNoInbox")}
        </p>
      ) : (
        <div className={css.subsection} data-testid="team-member-controls">
          <label className={css.field}>
            <span className={css.label}>{t("panel.team.trajectory.sendPlaceholder")}</span>
            <textarea
              className={css.textarea}
              data-testid="team-trajectory-message"
              rows={2}
              placeholder={t("panel.team.trajectory.sendPlaceholder")}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          <div className={css.formActions}>
            <label className={css.inlineField}>
              <span className={css.label}>{t("panel.team.trajectory.delivery")}</span>
              <select
                className={css.select}
                data-testid="team-trajectory-delivery"
                value={delivery}
                onChange={(e) => setDelivery(e.target.value === "steer" ? "steer" : "queue")}
              >
                <option value="queue">{t("panel.team.trajectory.delivery.queue")}</option>
                <option value="steer">{t("panel.team.trajectory.delivery.steer")}</option>
              </select>
            </label>
            <Button
              variant="primary"
              size="sm"
              disabled={busy || message.trim() === ""}
              data-testid="team-trajectory-send"
              onClick={handleSend}
            >
              {t("panel.team.trajectory.send")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              data-testid="team-trajectory-interrupt"
              onClick={handleInterrupt}
            >
              {t("panel.team.trajectory.interrupt")}
            </Button>
          </div>
          <div className={css.subsection} data-testid="team-member-model">
            <span className={css.label}>{t("panel.team.trajectory.model")}</span>
            <div className={css.formActions}>
              <label className={css.inlineField}>
                <span className={css.label}>{t("panel.team.trajectory.modelProvider")}</span>
                <Input
                  data-testid="team-member-model-provider"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value)}
                />
              </label>
              <label className={css.inlineField}>
                <span className={css.label}>{t("panel.team.trajectory.modelId")}</span>
                <Input
                  data-testid="team-member-model-id"
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                />
              </label>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                data-testid="team-member-model-apply"
                onClick={handleModel}
              >
                {t("panel.team.trajectory.modelApply")}
              </Button>
            </div>
            {modelError !== null && (
              <p className={css.formError} role="alert" data-testid="team-member-model-error">
                {t(modelError)}
              </p>
            )}
          </div>
        </div>
      )}
      {notice !== null && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="team-trajectory-notice"
        >
          <strong className={css.noticeTitle}>{notice}</strong>
        </div>
      )}
      {actionError !== null && (
        <ErrorNotice
          error={actionError}
          t={t}
          navigate={navigate}
          testId="team-trajectory-send-error"
        />
      )}
    </section>
  );
}
