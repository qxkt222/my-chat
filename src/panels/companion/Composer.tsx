// panels/companion/Composer.tsx — 舞台底部：输入框 + 发送/停止 + 语音按钮（按住说话 → whisper 转写）+ 快捷动作
// （「抱抱」「早安」= 发送预设消息）+ 今日心情（companion/moodLog）+ 自动朗读开关。
import type { ReactNode } from "react";
import { Switch } from "@/ui/primitives";
import { NoticeView } from "./ErrorBanner";
import type { CompanionT } from "./i18n";
import { QUICK_ACTIONS } from "./logic";
import type { CompanionController } from "./useCompanion";
import css from "./companion.module.css";

export interface ComposerProps {
  c: CompanionController;
  t: CompanionT;
}

export function Composer({ c, t }: ComposerProps): ReactNode {
  const submit = (): void => {
    if (c.phase !== "idle") return;
    const text = c.input;
    if (text.trim() === "") return;
    c.setInput("");
    void c.sendMessage(text);
  };
  return (
    <div className={css.composerWrap} data-testid="companion-composer">
      {c.voiceNotice !== null && (
        <NoticeView notice={c.voiceNotice} t={t} testId="companion-voice-notice" />
      )}
      <div className={css.quickRow}>
        <span className={css.rowLabel}>{t("panel.companion.quick.label")}</span>
        {QUICK_ACTIONS.map((action) => (
          <button
            key={action.id}
            type="button"
            className={css.chip}
            data-testid={`companion-quick-${action.id}`}
            disabled={c.phase !== "idle"}
            onClick={() => {
              void c.sendMessage(t(action.textKey));
            }}
          >
            {t(action.labelKey)}
          </button>
        ))}
        <span className={css.rowDivider} aria-hidden="true" />
        <span className={css.rowLabel}>{t("panel.companion.mood.label")}</span>
        {c.moodOptions.map((option) => (
          <button
            key={option.score}
            type="button"
            className={css.moodChip}
            data-testid={`companion-mood-${option.score}`}
            disabled={c.moodBusy}
            title={t(option.labelKey)}
            onClick={() => {
              void c.recordMood(option.score);
            }}
          >
            <span aria-hidden="true">{option.emoji}</span>
            <span>{t(option.labelKey)}</span>
          </button>
        ))}
      </div>
      <form
        className={css.composer}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <textarea
          className={css.input}
          data-testid="companion-input"
          rows={2}
          value={c.input}
          aria-label={t("panel.companion.chat.inputLabel")}
          placeholder={t("panel.companion.chat.placeholder")}
          onChange={(event) => c.setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className={css.composerButtons}>
          <button
            type="button"
            className={css.voiceButton}
            data-testid="companion-voice"
            aria-label={t("panel.companion.voice.hint")}
            title={t("panel.companion.voice.hint")}
            disabled={c.phase !== "idle" || c.voiceInputStatus === "checking"}
            onPointerDown={(event) => {
              event.preventDefault();
              void c.beginVoiceInput();
            }}
            onClick={(event) => {
              // 键盘激活（Enter/Space → detail === 0）同样触发；指针按下已在 pointerdown 处理，避免重复。
              if (event.detail === 0) void c.beginVoiceInput();
            }}
          >
            {c.voiceInputStatus === "checking"
              ? t("panel.companion.voice.checking")
              : t("panel.companion.voice.button")}
          </button>
          {c.phase === "idle" ? (
            <button
              type="submit"
              className={css.sendButton}
              data-testid="companion-send"
              disabled={c.input.trim() === ""}
            >
              {t("panel.companion.chat.send")}
            </button>
          ) : (
            <button
              type="button"
              className={css.stopButton}
              data-testid="companion-cancel"
              onClick={c.stopRound}
            >
              {t("panel.companion.chat.stop")}
            </button>
          )}
        </div>
      </form>
      <div className={css.composerMeta}>
        <Switch
          checked={c.autoRead}
          onChange={c.setAutoRead}
          label={t("panel.companion.header.autoRead")}
        />
        <span className={css.muted}>{t("panel.companion.header.autoRead")}</span>
      </div>
    </div>
  );
}
