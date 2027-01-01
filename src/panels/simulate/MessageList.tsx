// panels/simulate/MessageList.tsx — 推演消息流（user / assistant 文本气泡 + 运行中指示 + 本轮错误条）。
// 消息来自 DSH 会话日志（session/events，见 useSimulate 的 refreshMessages）；运行中展示乐观的玩家输入
// （pendingUser）与实时事件提示（session/observeEvent 帧 → liveEventKey）。

import { useEffect, useRef, type ReactNode } from "react";
import { Markdown } from "@/ui/kit";
import { liveEventKey } from "./logic";
import { SimErrorBar } from "./SimErrorBar";
import type { SimController } from "./useSimulate";
import type { SimMessage } from "./types";
import css from "./simulate.module.css";

function MessageItem({ m, c }: { m: SimMessage; c: SimController }): ReactNode {
  const { t } = c;
  const isUser = m.role === "user";
  return (
    <article
      className={isUser ? css.msgUser : css.msgAssistant}
      data-testid={isUser ? "sim-msg-user" : "sim-msg-assistant"}
      data-message-id={m.id}
    >
      <header className={css.msgRole}>
        {t(isUser ? "panel.simulate.role.user" : "panel.simulate.role.assistant")}
      </header>
      {isUser ? (
        <p className={css.msgBody}>{m.text}</p>
      ) : (
        <div className={css.msgBody}>
          <Markdown>{m.text}</Markdown>
        </div>
      )}
      {m.interrupted && (
        <footer className={css.msgMeta}>{t("panel.simulate.messages.interrupted")}</footer>
      )}
    </article>
  );
}

export function MessageList({ c }: { c: SimController }): ReactNode {
  const { t } = c;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastLen = c.messages.length > 0 ? (c.messages[c.messages.length - 1]?.text.length ?? 0) : 0;
  const pendingLen = c.pendingUser === null ? 0 : c.pendingUser.length;

  useEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    el.scrollTop = el.scrollHeight;
  }, [c.activeId, c.messages.length, lastLen, c.running, pendingLen]);

  const liveKey = c.liveEvent === null ? null : liveEventKey(c.liveEvent);
  const phaseKey =
    c.phase === "cancelling" ? "panel.simulate.round.cancelling" : "panel.simulate.round.running";
  // 乐观玩家输入只在会话日志尚未包含同一条 user 消息时显示（轮中刷新 session/events 后避免重复气泡）
  const lastMsg = c.messages.length > 0 ? c.messages[c.messages.length - 1] : undefined;
  const showPending =
    c.pendingUser !== null &&
    !(lastMsg !== undefined && lastMsg.role === "user" && lastMsg.text === c.pendingUser);

  return (
    <div className={css.messages} data-testid="sim-messages" ref={scrollRef}>
      <div className={css.messagesInner}>
        {c.msgState === "loading" && (
          <p className={css.hint} data-testid="sim-messages-loading" role="status">
            {t("panel.simulate.messages.loading")}
          </p>
        )}
        {c.msgState === "error" && c.msgError !== null && (
          <SimErrorBar
            t={t}
            err={c.msgError}
            testId="sim-messages-error"
            onModels={c.goModels}
            onRetry={c.retryBoot}
          />
        )}
        {c.sessionMissing && (
          <div className={css.infoBanner} data-testid="sim-session-missing" role="status">
            {t("panel.simulate.messages.sessionMissing")}
          </div>
        )}
        {c.msgState === "ready" &&
          c.messages.length === 0 &&
          c.pendingUser === null &&
          !c.sessionMissing && (
            <p className={css.emptyHint} data-testid="sim-messages-empty">
              {t("panel.simulate.messages.empty")}
            </p>
          )}
        {c.messages.map((m) => (
          <MessageItem key={m.id} m={m} c={c} />
        ))}
        {showPending && (
          <article className={css.msgUser} data-testid="sim-pending-user">
            <header className={css.msgRole}>{t("panel.simulate.role.user")}</header>
            <p className={css.msgBody}>{c.pendingUser}</p>
          </article>
        )}
        {c.running && (
          <div className={css.running} data-testid="sim-running" role="status">
            <span className={css.runningDot} aria-hidden="true" />
            <span>{t(phaseKey)}</span>
            {liveKey !== null && (
              <span className={css.runningLive} data-testid="sim-live-event">
                · {t(liveKey)}
              </span>
            )}
          </div>
        )}
        {c.cancelled && !c.running && (
          <div className={css.infoBanner} data-testid="sim-cancelled" role="status">
            {t("panel.simulate.round.cancelled")}
          </div>
        )}
        {c.roundError !== null && (
          <SimErrorBar
            t={t}
            err={c.roundError}
            testId="sim-round-error"
            onModels={c.goModels}
            onRetry={() => {
              void c.retryLastRound();
            }}
            retryDisabled={c.running || c.readOnly || c.active?.archived === true}
          />
        )}
      </div>
    </div>
  );
}
