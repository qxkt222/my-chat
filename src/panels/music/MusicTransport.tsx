// panels/music/MusicTransport.tsx — 面板内底部传输条（W9-C）：上一首/播放暂停/下一首、进度、音量、循环模式、睡眠定时、停止。
// 真正驱动声明的长期对象是壳级单例控制器（src/shell/nowplaying）；本组件只发动作并读快照。

import { useState, type ReactNode } from "react";
import { formatMs, SLEEP_OPTIONS } from "./logic";
import type { MusicController } from "./useMusic";
import css from "./music.module.css";

const MODE_LABEL_KEY: Record<string, string> = {
  order: "panel.music.transport.mode.order",
  shuffle: "panel.music.transport.mode.shuffle",
  "repeat-all": "panel.music.transport.mode.repeat-all",
  "repeat-one": "panel.music.transport.mode.repeat-one",
};

export function MusicTransport({ c }: { c: MusicController }): ReactNode {
  const { t, snapshot } = c;
  const [sleepChoice, setSleepChoice] = useState<string>("off");
  if (snapshot.current === null) return null;
  const current = snapshot.current;
  const duration = snapshot.durationMs;
  const position = duration > 0 ? Math.min(snapshot.positionMs, duration) : snapshot.positionMs;
  const modeKey = MODE_LABEL_KEY[snapshot.mode] ?? "panel.music.transport.mode.order";
  const remaining = snapshot.sleepRemainingMs;

  return (
    <footer
      className={css.transport}
      aria-label={t("panel.music.transport.label")}
      data-testid="music-transport"
    >
      <div className={css.transportMeta}>
        <span className={css.transportTitle} data-testid="music-transport-title">
          {current.title}
        </span>
        <span className={css.transportSub} data-testid="music-transport-sub">
          {current.subtitle ?? ""}
        </span>
      </div>

      <div className={css.transportButtons}>
        <button
          type="button"
          className={css.iconButton}
          aria-label={t("panel.music.transport.prev")}
          data-testid="music-prev"
          onClick={c.prevTrack}
        >
          ⏮
        </button>
        <button
          type="button"
          className={css.iconButton}
          aria-label={
            snapshot.playing ? t("panel.music.transport.pause") : t("panel.music.transport.play")
          }
          data-testid="music-toggle"
          onClick={c.togglePlay}
        >
          {snapshot.playing ? "⏸" : "▶"}
        </button>
        <button
          type="button"
          className={css.iconButton}
          aria-label={t("panel.music.transport.next")}
          data-testid="music-next"
          onClick={c.nextTrack}
        >
          ⏭
        </button>
      </div>

      <div className={css.seekWrap}>
        <span className={css.time} data-testid="music-position">
          {formatMs(position)}
        </span>
        <input
          className={css.range}
          type="range"
          min={0}
          max={Math.max(1, duration)}
          step={1000}
          value={position}
          aria-label={t("panel.music.transport.seek")}
          data-testid="music-seek"
          onChange={(event) => {
            c.seek(Number(event.currentTarget.value));
          }}
        />
        <span className={css.time} data-testid="music-duration">
          {formatMs(duration)}
        </span>
      </div>

      <div className={css.volumeWrap}>
        <span className={css.volumeLabel}>{t("panel.music.transport.volume")}</span>
        <input
          className={css.range}
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={snapshot.volume}
          aria-label={t("panel.music.transport.volume")}
          data-testid="music-volume"
          onChange={(event) => {
            c.setVolume(Number(event.currentTarget.value));
          }}
        />
      </div>

      <button
        type="button"
        className={css.rowButton}
        aria-label={t("panel.music.transport.mode")}
        data-testid="music-mode"
        data-mode={snapshot.mode}
        onClick={c.cycleMode}
      >
        {t(modeKey)}
      </button>

      <label className={css.volumeWrap}>
        <span className={css.volumeLabel}>{t("panel.music.transport.sleep")}</span>
        <select
          className={css.select}
          value={sleepChoice}
          data-testid="music-sleep-select"
          aria-label={t("panel.music.transport.sleep")}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setSleepChoice(next);
            c.setSleep(next === "off" ? null : Number(next));
          }}
        >
          <option value="off">{t("panel.music.transport.sleepOff")}</option>
          {SLEEP_OPTIONS.map((minutes) => (
            <option key={minutes} value={String(minutes)}>
              {t("panel.music.transport.sleepMinutes", { minutes })}
            </option>
          ))}
        </select>
      </label>
      {remaining !== null ? (
        <span className={css.sleepMeta} data-testid="music-sleep-remaining">
          {t("panel.music.transport.sleepRemaining", { time: formatMs(remaining) })}
        </span>
      ) : null}

      <button
        type="button"
        className={css.rowButton}
        data-testid="music-stop"
        onClick={c.stopPlayback}
      >
        {t("panel.music.transport.close")}
      </button>
    </footer>
  );
}
