// panels/companion/index.tsx — AI 陪伴 / 伙伴面板（W9-E 真实实现；替换 W3-C 占位）。
// 沉浸舞台：氛围背景 + 伙伴头像（情绪色环/徽标：valence/arousal/label）+ 顶部（伙伴切换、亲密度心形等级、
// 情绪标签）+ 中间气泡流（与 chat 不同风格）+ 底部输入框/语音按钮/快捷动作/今日心情 + 右抽屉（记忆/日记/
// 心情记录/设置）；空态「认识一位新伙伴」（从角色卡选 or 新建）。
// 数据面只经 PanelProps 的 kernel 客户端：`companion` ns（+ `memory` / `characters` ns）+ 原生 `session` ns
// （create/prompt/cancel/wait/events/state/observeEvent；见 api.ts）。状态与动作集中在 ./useCompanion.ts。
// 宿主只经 PanelProps.host：host.voice.ttsSpeak（朗读回退）、host.components.whisperStatus/transcribe、
// host.dialog.openFile（语音输入降级：无浏览器录音→文件管线时选音频文件转写）。消息分片 src/lib/i18n/v6/companion.ts。
import { useMemo, type ReactNode } from "react";
import clsx from "clsx";
import type { PanelProps } from "../types";
import { createCompanionT } from "./i18n";
import { arousalBand, emotionEmoji, emotionText, emotionTone, levelText } from "./logic";
import { useCompanionController } from "./useCompanion";
import { ErrorBanner, NoticeView } from "./ErrorBanner";
import { StageHeader } from "./StageHeader";
import { BubbleFlow } from "./BubbleFlow";
import { Composer } from "./Composer";
import { RightDrawer } from "./RightDrawer";
import { CreateCompanion } from "./CreateCompanion";
import css from "./companion.module.css";

export default function CompanionPanel(props: PanelProps): ReactNode {
  const { i18n, navigate } = props;
  const t = useMemo(() => createCompanionT(i18n), [i18n]);
  const c = useCompanionController(props);

  const header = (
    <header className={css.topbar}>
      <div className={css.titleBlock}>
        <h2 className={css.title}>{t("panel.companion.title")}</h2>
        <p className={css.subtitle}>{t("panel.companion.subtitle")}</p>
      </div>
    </header>
  );

  if (c.kernelState !== "ready") {
    return (
      <div className={css.panel} data-panel="companion" data-testid="panel-companion">
        {header}
        <div
          className={css.kernelNotice}
          role="status"
          data-testid="companion-kernel-not-ready"
          data-state={c.kernelState}
        >
          <strong className={css.stateTitle}>{t("panel.companion.kernel.notReady")}</strong>
          <span className={css.stateDesc}>{t("panel.companion.kernel.notReadyHint")}</span>
          <span className={css.muted}>
            {t("panel.companion.kernel.state", { state: c.kernelState })}
          </span>
        </div>
      </div>
    );
  }

  const active = c.activeCompanion;
  const hintText = c.health?.healthHint ?? c.config?.healthHint ?? null;
  const showHealthHint = c.settings.healthHintsEnabled && hintText !== null && hintText !== "";
  const tone = active === null ? "neutral" : emotionTone(active.emotion);
  const arousal = active === null ? "mid" : arousalBand(active.emotion);
  const createHandlers = {
    t,
    cards: c.cards,
    busy: c.createBusy,
    error: c.createError,
    onCreateFromCard: (card: Parameters<typeof c.createFromCard>[0]): void => {
      void c.createFromCard(card);
    },
    onCreateNew: (draft: Parameters<typeof c.createNew>[0]): void => {
      void c.createNew(draft);
    },
    onGoCharacters: (): void => {
      navigate("#/characters");
    },
  };

  return (
    <div className={css.panel} data-panel="companion" data-testid="panel-companion">
      {c.boot.status === "loading" && (
        <div
          className={css.loadingBox}
          role="status"
          aria-busy="true"
          data-testid="companion-loading"
        >
          <span>{t("panel.companion.loading")}</span>
        </div>
      )}

      {c.boot.status === "error" && (
        <div className={css.loadingBox}>
          <ErrorBanner
            error={c.boot.error}
            t={t}
            titleKey="panel.companion.error.title.boot"
            testId="companion-boot-error"
            onRetry={c.retryBoot}
          />
        </div>
      )}

      {c.boot.status === "ready" && active === null && (
        <div className={css.empty} data-testid="companion-empty">
          <h2 className={css.emptyTitle}>{t("panel.companion.empty.title")}</h2>
          <p className={css.emptyDesc}>{t("panel.companion.empty.desc")}</p>
          <CreateCompanion {...createHandlers} />
        </div>
      )}

      {c.boot.status === "ready" && active !== null && (
        <>
          <StageHeader c={c} t={t} />
          <div className={css.stage}>
            <section className={css.stageMain} data-testid="companion-stage">
              {c.configStatus === "error" && (
                <ErrorBanner
                  error={c.configError}
                  t={t}
                  titleKey="panel.companion.error.title.config"
                  testId="companion-config-error"
                  onRetry={c.retryConfig}
                />
              )}
              {c.notice !== null && (
                <NoticeView notice={c.notice} t={t} testId="companion-notice" />
              )}
              {c.configStatus !== "error" && (
                <>
                  <div className={css.ambience}>
                    <div
                      className={clsx(css.avatar, css[`tone_${tone}`], css[`arousal_${arousal}`])}
                      data-testid="companion-avatar"
                      data-tone={tone}
                      data-arousal={arousal}
                      data-label={active.emotion.label}
                      role="img"
                      aria-label={t("panel.companion.emotion.aria", {
                        name: active.name,
                        label: emotionText(active.emotion.label, t),
                        valence: active.emotion.valence.toFixed(2),
                        arousal: active.emotion.arousal.toFixed(2),
                      })}
                    >
                      <span className={css.avatarInitial} aria-hidden="true">
                        {(active.name.trim().charAt(0) || "伴").toUpperCase()}
                      </span>
                      <span
                        className={css.avatarBadge}
                        data-testid="companion-emotion-badge"
                        aria-hidden="true"
                      >
                        {emotionEmoji(active.emotion.label)}
                      </span>
                    </div>
                    <div className={css.heroMeta}>
                      <h3 className={css.heroName} data-testid="companion-name">
                        {active.name}
                      </h3>
                      <p className={css.heroSub}>
                        {t("panel.companion.emotion.label")}：{emotionText(active.emotion.label, t)}{" "}
                        · {t("panel.companion.affinity.level", { level: active.level })}{" "}
                        {levelText(active.level, active.levelLabel, t)}
                      </p>
                      {active.speechStyle !== undefined && active.speechStyle !== "" && (
                        <p className={css.heroSub}>
                          {t("panel.companion.stage.speechStyle", { style: active.speechStyle })}
                        </p>
                      )}
                    </div>
                  </div>

                  {c.health !== null && (
                    <div
                      className={css.dailyRow}
                      data-testid="companion-daily"
                      data-capped={c.health.capped}
                    >
                      <span>
                        {c.health.dailyCap > 0
                          ? t("panel.companion.health.daily", {
                              gained: c.health.dailyGained,
                              cap: c.health.dailyCap,
                            })
                          : t("panel.companion.health.uncapped", { gained: c.health.dailyGained })}
                      </span>
                      {c.health.capped && (
                        <span className={css.tag}>{t("panel.companion.health.capped")}</span>
                      )}
                      <span className={css.muted}>
                        {t("panel.companion.health.interactions", {
                          count: c.health.interactionsToday,
                        })}
                      </span>
                    </div>
                  )}

                  {showHealthHint && (
                    <div className={css.healthHint} role="note" data-testid="companion-health-hint">
                      <strong>{t("panel.companion.health.title")}</strong>
                      <span>{hintText}</span>
                    </div>
                  )}

                  {c.configStatus === "ready" && c.config !== null ? (
                    <>
                      <BubbleFlow c={c} t={t} />
                      {c.eventsStatus === "error" && (
                        <ErrorBanner
                          error={c.eventsError}
                          t={t}
                          titleKey="panel.companion.error.title.history"
                          testId="companion-history-error"
                          onRetry={c.retryEvents}
                        />
                      )}
                      {c.cancelled && (
                        <p
                          className={css.cancelled}
                          role="status"
                          data-testid="companion-cancelled"
                        >
                          {t("panel.companion.chat.cancelled")}
                        </p>
                      )}
                      {c.turnFailure !== null && c.sendError === null && (
                        <ErrorBanner
                          error={{ code: c.turnFailure.code, message: c.turnFailure.message }}
                          t={t}
                          titleKey="panel.companion.error.title.turn"
                          testId="companion-send-error"
                          onRetry={c.retrySend}
                        />
                      )}
                      {c.sendError !== null && (
                        <ErrorBanner
                          error={c.sendError}
                          t={t}
                          titleKey="panel.companion.error.title.send"
                          testId="companion-send-error"
                          onRetry={c.retrySend}
                        />
                      )}
                      <Composer c={c} t={t} />
                    </>
                  ) : (
                    <div
                      className={css.stageLoading}
                      role="status"
                      aria-busy="true"
                      data-testid="companion-stage-loading"
                    >
                      {t("panel.companion.stage.loading")}
                    </div>
                  )}
                </>
              )}
            </section>
            {c.drawerOpen && <RightDrawer key={c.activeId ?? "none"} c={c} t={t} />}
          </div>
        </>
      )}

      {c.createOpen && c.boot.status === "ready" && (
        <div
          className={css.overlay}
          role="dialog"
          aria-modal="true"
          aria-label={t("panel.companion.create.title")}
          data-testid="companion-create-dialog"
        >
          <div className={css.dialog}>
            <header className={css.dialogHead}>
              <div>
                <h3 className={css.dialogTitle}>{t("panel.companion.create.title")}</h3>
                <p className={css.subtitle}>{t("panel.companion.create.subtitle")}</p>
              </div>
              <button
                type="button"
                className={css.iconButton}
                data-testid="companion-create-close"
                aria-label={t("panel.companion.close")}
                onClick={c.closeCreate}
              >
                ✕
              </button>
            </header>
            <CreateCompanion {...createHandlers} />
          </div>
        </div>
      )}
    </div>
  );
}
