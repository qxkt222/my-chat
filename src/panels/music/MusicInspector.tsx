// panels/music/MusicInspector.tsx — 右侧 Inspector（W9-C）：播放队列（点击跳转）+ 歌词（LRC 按进度高亮滚动）。

import { useEffect, useRef, type ReactNode } from "react";
import { findActiveLyricIndex } from "./logic";
import type { MusicController } from "./useMusic";
import css from "./music.module.css";

function sourceLabelKey(source: "lrc" | "embedded" | null): string | null {
  if (source === "lrc") return "panel.music.lyrics.source.lrc";
  if (source === "embedded") return "panel.music.lyrics.source.embedded";
  return null;
}

export function MusicInspector({ c }: { c: MusicController }): ReactNode {
  const { t, snapshot, lyrics } = c;
  const timed = lyrics.view.timed;
  const activeIndex = timed.length > 0 ? findActiveLyricIndex(timed, snapshot.positionMs) : -1;
  const lyricsRef = useRef<HTMLDivElement | null>(null);

  // 当前歌词行滚动到可视区域（jsdom 无 scrollIntoView 时跳过）。
  useEffect(() => {
    const box = lyricsRef.current;
    if (box === null || activeIndex < 0) return;
    const el = box.querySelector<HTMLElement>('[data-active="true"]');
    if (el !== null && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "center" });
    }
  }, [activeIndex]);

  const sourceKey = sourceLabelKey(lyrics.source);
  const hasLyrics = timed.length > 0 || lyrics.view.plain.length > 0;

  return (
    <aside
      className={css.inspector}
      aria-label={t("panel.music.inspector.label")}
      data-testid="music-inspector"
    >
      <section className={css.inspectorSection} data-testid="music-queue-panel">
        <div className={css.inspectorHead}>
          <h3 className={css.inspectorTitle}>{t("panel.music.queue.title")}</h3>
          <span className={css.navCount}>
            {snapshot.queue.length > 0 ? snapshot.queue.length : ""}
          </span>
        </div>
        <div className={css.inspectorBody} data-testid="music-queue-list">
          {snapshot.queue.length === 0 ? (
            <p className={css.emptyHint} data-testid="music-queue-empty">
              {t("panel.music.queue.empty")}
            </p>
          ) : (
            snapshot.queue.map((item, index) => {
              const active = index === snapshot.index;
              return (
                <button
                  key={`${item.kind}:${item.id}:${index}`}
                  type="button"
                  className={`${css.queueItem} ${active ? css.queueItemActive : ""}`}
                  data-testid="music-queue-item"
                  data-index={index}
                  data-active={active ? "true" : "false"}
                  title={
                    item.subtitle !== undefined ? `${item.title} — ${item.subtitle}` : item.title
                  }
                  onClick={() => {
                    c.jumpToQueueIndex(index);
                  }}
                >
                  <span className={css.queueIndex}>{index + 1}</span>
                  <span className={css.queueText}>
                    {item.title}
                    {active ? ` · ${t("panel.music.queue.nowPlaying")}` : ""}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </section>

      <section className={css.inspectorSection} data-testid="music-lyrics-panel">
        <div className={css.inspectorHead}>
          <h3 className={css.inspectorTitle}>{t("panel.music.lyrics.title")}</h3>
          {sourceKey !== null ? (
            <span className={`${css.badge} ${css.badgeMuted}`} data-testid="music-lyrics-source">
              {t(sourceKey)}
            </span>
          ) : null}
        </div>
        <div className={css.inspectorBody} ref={lyricsRef} data-testid="music-lyrics">
          {lyrics.state === "loading" ? (
            <p className={css.emptyHint} data-testid="music-lyrics-loading" role="status">
              {t("panel.music.lyrics.loading")}
            </p>
          ) : !hasLyrics ? (
            <p className={css.emptyHint} data-testid="music-lyrics-empty">
              {t("panel.music.lyrics.empty")}
            </p>
          ) : timed.length > 0 ? (
            timed.map((line, index) => {
              const active = index === activeIndex;
              return (
                <p
                  key={`${line.timeMs}:${index}`}
                  className={`${css.lyricLine} ${active ? css.lyricLineActive : ""}`}
                  data-testid="music-lyric-line"
                  data-time={line.timeMs}
                  data-active={active ? "true" : "false"}
                >
                  {line.text}
                </p>
              );
            })
          ) : (
            lyrics.view.plain.map((line, index) => (
              <p key={index} className={css.lyricLine} data-testid="music-lyric-line">
                {line}
              </p>
            ))
          )}
        </div>
      </section>
    </aside>
  );
}
