// panels/companion/BubbleFlow.tsx — 舞台聊天气泡流（与 chat 面板不同风格）：用户 / 伙伴 / 开场白 / 主动问候 /
// 心情回应 / 待送达 / 输入中。伙伴气泡带「朗读」按钮（companion/ttsSpeak → 回退 host.voice.ttsSpeak）。
import { useEffect, useRef, type ReactNode } from "react";
import clsx from "clsx";
import { Button } from "@/ui/primitives";
import type { CompanionT } from "./i18n";
import type { ChatMessage } from "./types";
import type { CompanionController } from "./useCompanion";
import css from "./companion.module.css";

export interface BubbleFlowProps {
  c: CompanionController;
  t: CompanionT;
}

function bubbleTestId(msg: ChatMessage): string {
  if (msg.kind === "greeting") return "companion-bubble-greeting";
  if (msg.role === "user") return "companion-bubble-user";
  if (msg.role === "proactive") return "companion-bubble-proactive";
  return "companion-bubble-assistant";
}

export function BubbleFlow({ c, t }: BubbleFlowProps): ReactNode {
  const listRef = useRef<HTMLDivElement | null>(null);
  const itemCount = c.messages.length + c.moodReplies.length + (c.pendingUser === null ? 0 : 1);
  useEffect(() => {
    const el = listRef.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [itemCount, c.phase]);
  const companionName = c.activeCompanion?.name ?? t("panel.companion.bubble.companion");
  return (
    <div className={css.messages} ref={listRef} data-testid="companion-messages" aria-live="polite">
      {c.messages.length === 0 &&
        c.moodReplies.length === 0 &&
        c.pendingUser === null &&
        c.phase === "idle" && (
          <p className={css.emptyHint} data-testid="companion-chat-empty">
            {t("panel.companion.chat.empty")}
          </p>
        )}
      {c.sessionMissing && (
        <p className={css.inlineHint} data-testid="companion-session-missing">
          {t("panel.companion.chat.sessionMissing")}
        </p>
      )}
      {c.messages.map((msg) => {
        const isAssistant = msg.role === "assistant";
        return (
          <div
            key={msg.id}
            className={clsx(
              css.bubble,
              msg.role === "user" ? css.bubbleUser : css.bubbleAssistant,
              msg.kind === "greeting" && css.bubbleGreeting,
              msg.kind === "proactive" && css.bubbleProactive
            )}
            data-testid={bubbleTestId(msg)}
            data-kind={msg.kind}
            data-message-id={msg.id}
          >
            <span className={css.bubbleTag}>
              {msg.kind === "greeting"
                ? t("panel.companion.bubble.greetingTag")
                : msg.kind === "proactive"
                  ? t("panel.companion.bubble.proactiveTag")
                  : msg.role === "user"
                    ? t("panel.companion.bubble.you")
                    : companionName}
            </span>
            <p className={css.bubbleText}>{msg.text}</p>
            {isAssistant && (
              <div className={css.bubbleActions}>
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid={`companion-speak-${msg.id}`}
                  aria-label={t("panel.companion.bubble.speak")}
                  disabled={c.voiceBusy}
                  onClick={() => {
                    void c.speakText(msg.text);
                  }}
                >
                  {c.voiceBusy
                    ? t("panel.companion.bubble.speaking")
                    : `🔊 ${t("panel.companion.bubble.speak")}`}
                </Button>
              </div>
            )}
          </div>
        );
      })}
      {c.moodReplies.map((m) => (
        <div
          key={m.id}
          className={clsx(css.bubble, css.bubbleAssistant, css.bubbleMood)}
          data-testid="companion-bubble-mood"
          data-score={m.score}
        >
          <span className={css.bubbleTag}>
            {t("panel.companion.mood.replyBadge")} · {m.label}
          </span>
          <p className={css.bubbleText}>{m.reply}</p>
        </div>
      ))}
      {c.pendingUser !== null && (
        <div
          className={clsx(css.bubble, css.bubbleUser, css.bubblePending)}
          data-testid="companion-bubble-pending"
          aria-busy="true"
        >
          <span className={css.bubbleTag}>{t("panel.companion.bubble.pending")}</span>
          <p className={css.bubbleText}>{c.pendingUser}</p>
        </div>
      )}
      {c.phase !== "idle" && (
        <div className={css.typing} data-testid="companion-typing" role="status">
          {t("panel.companion.bubble.typing", { name: companionName })}
        </div>
      )}
    </div>
  );
}
