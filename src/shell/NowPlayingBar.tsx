// shell/NowPlayingBar.tsx — 全局播放条（仅音乐/视频激活时出现；可折叠为迷你条；03 §1.2）。
// 壳级 dock：读 shellStore.nowPlaying 呈现封面占位/标题/副标题/进度与上一首·播放暂停·下一首·关闭。
// 播放控制器与队列归 W9-E `src/shell/nowplaying/**`：控制器经 uiServices / registerNowPlayingControls 注入回调，
// 未注入时传输键禁用（不假装能播放）；关闭始终可用（清空 nowPlaying）。

import type { ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { dispatchNowPlayingAction, hasNowPlayingControl } from "./ui-services";
import { useShellStore } from "./state/shellStore";
import css from "./shell.module.css";

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

export function NowPlayingBar(): ReactNode {
  const t = useT();
  const nowPlaying = useShellStore((s) => s.nowPlaying);
  const collapsed = useShellStore((s) => s.nowPlayingCollapsed);
  const toggleCollapsed = useShellStore((s) => s.toggleNowPlayingCollapsed);
  const setNowPlaying = useShellStore((s) => s.setNowPlaying);
  if (nowPlaying === null) return null;
  const kindLabel = t(`shells.nowplaying.kind.${nowPlaying.kind}`);
  const progress =
    nowPlaying.progressMs !== undefined &&
    nowPlaying.durationMs !== undefined &&
    nowPlaying.durationMs > 0
      ? Math.max(0, Math.min(100, (nowPlaying.progressMs / nowPlaying.durationMs) * 100))
      : null;
  const canPrev = hasNowPlayingControl("prev");
  const canToggle = hasNowPlayingControl("toggle");
  const canNext = hasNowPlayingControl("next");

  if (collapsed) {
    return (
      <section
        className={css.nowplayingMini}
        data-testid="nowplaying-bar"
        data-collapsed="true"
        aria-label={t("shells.nowplaying.title")}
      >
        <button
          type="button"
          className={css.nowplayingArt}
          aria-hidden="true"
          tabIndex={-1}
          data-testid="nowplaying-expand"
          onClick={toggleCollapsed}
        />
        <span className={css.nowplayingTitle} data-testid="nowplaying-title">
          {nowPlaying.title}
        </span>
        <button
          type="button"
          className={css.chip}
          aria-label={t("shells.nowplaying.expand")}
          title={t("shells.nowplaying.expand")}
          data-testid="nowplaying-toggle"
          onClick={toggleCollapsed}
        >
          ▴
        </button>
      </section>
    );
  }

  return (
    <section
      className={css.nowplaying}
      data-testid="nowplaying-bar"
      data-collapsed="false"
      aria-label={t("shells.nowplaying.title")}
    >
      <div className={css.nowplayingArt} aria-hidden="true" />
      <div className={css.nowplayingMeta}>
        <span className={css.nowplayingTitle} data-testid="nowplaying-title">
          {nowPlaying.title}
        </span>
        <span className={css.nowplayingSub} data-testid="nowplaying-sub">
          {kindLabel} · {nowPlaying.subtitle ?? t("shells.nowplaying.title")}
        </span>
      </div>
      {progress !== null && (
        <div
          className={css.nowplayingProgress}
          data-testid="nowplaying-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
          aria-label={t("shells.nowplaying.progress")}
        >
          <div className={css.nowplayingProgressFill} data-progress={Math.round(progress)} />
          <span className={css.nowplayingTime}>{formatMs(nowPlaying.progressMs ?? 0)}</span>
          <span className={css.nowplayingTime}>{formatMs(nowPlaying.durationMs ?? 0)}</span>
        </div>
      )}
      <div className={css.topbarGroup}>
        <button
          type="button"
          className={css.chip}
          disabled={!canPrev}
          aria-label={t("shells.nowplaying.prev")}
          data-testid="nowplaying-prev"
          onClick={() => {
            dispatchNowPlayingAction("prev");
          }}
        >
          ⏮
        </button>
        <button
          type="button"
          className={css.chip}
          disabled={!canToggle}
          aria-label={
            nowPlaying.playing ? t("shells.nowplaying.pause") : t("shells.nowplaying.play")
          }
          data-testid="nowplaying-toggle-play"
          onClick={() => {
            dispatchNowPlayingAction("toggle");
          }}
        >
          {nowPlaying.playing ? "⏸" : "▶"}
        </button>
        <button
          type="button"
          className={css.chip}
          disabled={!canNext}
          aria-label={t("shells.nowplaying.next")}
          data-testid="nowplaying-next"
          onClick={() => {
            dispatchNowPlayingAction("next");
          }}
        >
          ⏭
        </button>
        <button
          type="button"
          className={css.chip}
          aria-label={t("shells.nowplaying.collapse")}
          title={t("shells.nowplaying.collapse")}
          data-testid="nowplaying-toggle"
          onClick={toggleCollapsed}
        >
          ▾
        </button>
        <button
          type="button"
          className={css.chip}
          aria-label={t("shells.nowplaying.close")}
          title={t("shells.nowplaying.close")}
          data-testid="nowplaying-close"
          onClick={() => {
            setNowPlaying(null);
          }}
        >
          ×
        </button>
      </div>
    </section>
  );
}
