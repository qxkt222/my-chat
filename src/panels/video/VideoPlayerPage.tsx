// panels/video/VideoPlayerPage.tsx — 视频播放页（W9-C）：大播放器 + 倍速 0.5×–2× / 全屏 / 画中画小窗 + 续看 lastPositionMs
// + 标记已看完 + 字幕（srt→vtt 由内核转换；DOM 叠加层按 cue + 延迟微调显示）+ 截帧→gallery + 信息/操作 + 右侧播放队列/连播。
// 播放元素由本组件持有（key=item.id 每项重挂载）；进度同步与内核写回经 useVideo 的 reportTime / reportPlaying / handleEnded。

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  activeCueText,
  formatBytes,
  formatDelay,
  formatDuration,
  formatMs,
  formatResolution,
  PLAYBACK_RATES,
  videoSourceUrl,
} from "./logic";
import type { VideoItem } from "./types";
import { VideoFeedback } from "./VideoFeedback";
import type { VideoController } from "./useVideo";
import css from "./video.module.css";

export function VideoPlayerPage({ c }: { c: VideoController }): ReactNode {
  const item = c.selectedItem;
  if (item === null) return null;
  return (
    <>
      <VideoFeedback c={c} />
      <VideoPlayerInner key={item.id} c={c} item={item} />
    </>
  );
}

function VideoPlayerInner({ c, item }: { c: VideoController; item: VideoItem }): ReactNode {
  const { t } = c;
  const src = videoSourceUrl(item);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [uiTime, setUiTime] = useState(item.lastPositionMs);
  const [uiDuration, setUiDuration] = useState(item.durationMs);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [titleDraft, setTitleDraft] = useState(item.title);
  const [tagsDraft, setTagsDraft] = useState(item.tags.join(", "));
  const [addPlaylistId, setAddPlaylistId] = useState("");
  const [captureError, setCaptureError] = useState(false);

  // 打开即尝试播放（用户点击卡片属手势；浏览器自动播放策略拒绝时退为暂停态，由用户点播放）
  useEffect(() => {
    const v = videoRef.current;
    if (v === null || src === null) return;
    let alive = true;
    void (async () => {
      try {
        await v.play();
      } catch {
        if (alive) setPlaying(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [src]);

  const onLoadedMetadata = (): void => {
    const v = videoRef.current;
    if (v === null) return;
    const dur =
      Number.isFinite(v.duration) && v.duration > 0
        ? Math.round(v.duration * 1000)
        : item.durationMs;
    setUiDuration(dur);
    v.playbackRate = rate;
    // 续看：未看完且上次位置在有效范围内 → 跳到 lastPositionMs；已看完 → 从头开始
    if (
      !item.watched &&
      item.lastPositionMs > 0 &&
      (dur <= 0 || item.lastPositionMs < dur * 0.95)
    ) {
      try {
        v.currentTime = item.lastPositionMs / 1000;
      } catch {
        /* ignore */
      }
      setUiTime(item.lastPositionMs);
    } else {
      try {
        v.currentTime = 0;
      } catch {
        /* ignore */
      }
      setUiTime(0);
    }
  };

  const onTimeUpdate = (): void => {
    const v = videoRef.current;
    if (v === null) return;
    const sec = Number.isFinite(v.currentTime) ? v.currentTime : 0;
    const ms = Math.max(0, Math.round(sec * 1000));
    setUiTime(ms);
    c.reportTime(ms, uiDuration, true);
  };

  const onPlay = (): void => {
    setPlaying(true);
    c.reportPlaying(true);
  };

  const onPause = (): void => {
    setPlaying(false);
    c.reportPlaying(false);
  };

  const onEnded = (): void => {
    setPlaying(false);
    c.handleEnded();
  };

  const togglePlay = (): void => {
    const v = videoRef.current;
    if (v === null) return;
    if (playing) {
      v.pause();
      return;
    }
    try {
      const p = v.play();
      if (p !== undefined && typeof p.catch === "function") p.catch(() => undefined);
    } catch {
      /* ignore */
    }
  };

  const onSeek = (value: string): void => {
    const ms = Math.max(0, Number(value));
    if (!Number.isFinite(ms)) return;
    const v = videoRef.current;
    if (v !== null) {
      try {
        v.currentTime = ms / 1000;
      } catch {
        /* ignore */
      }
    }
    setUiTime(ms);
    c.reportTime(ms, uiDuration, playing);
  };

  const onChangeRate = (value: string): void => {
    const next = Number(value);
    if (!Number.isFinite(next) || next <= 0) return;
    setRate(next);
    const v = videoRef.current;
    if (v !== null) v.playbackRate = next;
  };

  const onFullscreen = (): void => {
    const el = stageRef.current;
    if (el === null || typeof el.requestFullscreen !== "function") return;
    void el.requestFullscreen().catch(() => undefined);
  };

  const onCapture = (): void => {
    const v = videoRef.current;
    if (v === null) {
      setCaptureError(true);
      return;
    }
    try {
      const w = v.videoWidth > 0 ? v.videoWidth : item.width > 0 ? item.width : 640;
      const h = v.videoHeight > 0 ? v.videoHeight : item.height > 0 ? item.height : 360;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (ctx === null) {
        setCaptureError(true);
        return;
      }
      ctx.drawImage(v, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
      const base64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
      if (base64 === "") {
        setCaptureError(true);
        return;
      }
      setCaptureError(false);
      void c.captureToGallery(base64);
    } catch {
      setCaptureError(true);
    }
  };

  const onSaveTitle = (): void => {
    void c.updateTitle(item.id, titleDraft);
  };

  const onSaveTags = (): void => {
    const tags = tagsDraft
      .split(/[,，]/)
      .map((tg) => tg.trim())
      .filter((tg) => tg !== "");
    void c.setItemTags(item.id, tags);
  };

  const onAddToPlaylist = (): void => {
    if (addPlaylistId === "") return;
    void c.addToPlaylist(addPlaylistId, item.id);
  };

  const queue = c.items.length > 0 ? c.items : c.allItems;
  const position = uiDuration > 0 ? Math.min(uiTime, uiDuration) : uiTime;
  const cueText = activeCueText(c.subtitleCues, uiTime, c.subtitleDelayMs);
  const metaLine = [
    formatResolution(item.width, item.height),
    formatDuration(uiDuration),
    formatBytes(item.sizeBytes),
    item.videoCodec ?? "",
    item.audioCodec ?? "",
  ]
    .filter((part) => part !== "")
    .join(" · ");

  return (
    <div className={css.player} data-testid="video-player-page" data-item-id={item.id}>
      <div className={css.playerHead}>
        <button
          type="button"
          className={css.button}
          data-testid="video-back"
          onClick={c.closePlayer}
        >
          ← {t("panel.video.player.back")}
        </button>
        <h2 className={css.playerTitle} data-testid="video-player-title">
          {item.title}
        </h2>
        <span className={css.navCount} data-testid="video-player-meta">
          {metaLine}
        </span>
      </div>

      <div className={css.playerBody}>
        <div className={css.playerMain}>
          <div className={css.stage} ref={stageRef} data-testid="video-stage">
            {src !== null ? (
              <video
                ref={videoRef}
                className={css.video}
                data-testid="video-el"
                src={src}
                playsInline
                preload="metadata"
                onLoadedMetadata={onLoadedMetadata}
                onTimeUpdate={onTimeUpdate}
                onPlay={onPlay}
                onPause={onPause}
                onEnded={onEnded}
                onClick={togglePlay}
              />
            ) : (
              <div className={css.posterPlaceholder} role="alert" data-testid="video-missing">
                {t("panel.video.badge.missing")}
              </div>
            )}
            <div className={css.subtitleOverlay} aria-live="off">
              {cueText !== "" ? (
                <span className={css.subtitleText} data-testid="video-subtitle-overlay">
                  {cueText}
                </span>
              ) : null}
            </div>
          </div>

          <div className={css.controls} data-testid="video-controls">
            <button
              type="button"
              className={`${css.button} ${css.buttonPrimary}`}
              aria-label={playing ? t("panel.video.player.pause") : t("panel.video.player.play")}
              data-testid="video-play-toggle"
              data-playing={playing ? "true" : "false"}
              onClick={togglePlay}
            >
              {playing ? "⏸" : "▶"}
            </button>
            <input
              className={css.range}
              type="range"
              min={0}
              max={Math.max(1, uiDuration)}
              step={1000}
              value={position}
              aria-label={t("panel.video.player.seek")}
              data-testid="video-seek"
              onChange={(event) => {
                onSeek(event.currentTarget.value);
              }}
            />
            <span className={css.time} data-testid="video-time">
              {formatMs(position)} / {formatMs(uiDuration)}
            </span>
          </div>

          <div className={css.optionRow}>
            <label className={css.fieldLabel}>
              {t("panel.video.player.rate")}
              <select
                className={css.select}
                value={String(rate)}
                data-testid="video-rate"
                aria-label={t("panel.video.player.rate")}
                onChange={(event) => {
                  onChangeRate(event.currentTarget.value);
                }}
              >
                {PLAYBACK_RATES.map((r) => (
                  <option key={r} value={String(r)}>
                    {r}×
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={css.button}
              data-testid="video-fullscreen"
              onClick={onFullscreen}
            >
              {t("panel.video.player.fullscreen")}
            </button>
            <button
              type="button"
              className={css.button}
              data-testid="video-pip"
              onClick={() => {
                void c.openPip();
              }}
            >
              {t("panel.video.player.pip")}
            </button>
            <button
              type="button"
              className={css.button}
              disabled={c.captureBusy}
              data-testid="video-capture"
              onClick={onCapture}
            >
              {c.captureBusy ? t("panel.video.player.capturing") : t("panel.video.player.capture")}
            </button>
            {captureError ? (
              <span className={css.errorCode} role="alert" data-testid="video-capture-error">
                {t("panel.video.player.captureFailed")}
              </span>
            ) : null}
            <button
              type="button"
              className={css.button}
              data-testid="video-mark-watched"
              onClick={() => {
                void c.markWatched(item.id, !item.watched);
              }}
            >
              {item.watched
                ? t("panel.video.player.markUnwatched")
                : t("panel.video.player.markWatched")}
            </button>
            <label className={css.fieldLabel}>
              <input
                type="checkbox"
                checked={c.autoplay}
                data-testid="video-autoplay"
                onChange={(event) => {
                  c.setAutoplay(event.currentTarget.checked);
                }}
              />
              {t("panel.video.player.autoplay")}
            </label>
          </div>

          <div className={css.optionRow} data-testid="video-subtitle-row">
            <label className={css.fieldLabel}>
              {t("panel.video.player.subtitle")}
              <select
                className={css.select}
                value={c.subtitleName}
                data-testid="video-subtitle-select"
                aria-label={t("panel.video.player.subtitle")}
                onChange={(event) => {
                  void c.selectSubtitle(event.currentTarget.value);
                }}
              >
                <option value="">{t("panel.video.player.subtitleOff")}</option>
                {c.subtitles.map((sub) => (
                  <option key={sub.name} value={sub.name}>
                    {sub.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={css.button}
              data-testid="video-subtitle-rescan"
              onClick={c.rescanSubtitles}
            >
              {t("panel.video.player.subtitleRescan")}
            </button>
            <button
              type="button"
              className={css.button}
              data-testid="video-subtitle-delay-minus"
              onClick={() => {
                c.setSubtitleDelay(c.subtitleDelayMs - 500);
              }}
            >
              {t("panel.video.player.subtitleDelayMinus")}
            </button>
            <span
              className={css.time}
              data-testid="video-subtitle-delay"
              data-delay={c.subtitleDelayMs}
            >
              {t("panel.video.player.subtitleDelay")} {formatDelay(c.subtitleDelayMs)}
            </span>
            <button
              type="button"
              className={css.button}
              data-testid="video-subtitle-delay-plus"
              onClick={() => {
                c.setSubtitleDelay(c.subtitleDelayMs + 500);
              }}
            >
              {t("panel.video.player.subtitleDelayPlus")}
            </button>
          </div>
          {c.subtitles.length === 0 ? (
            <p className={css.hint} data-testid="video-subtitle-empty">
              {t("panel.video.player.subtitleEmpty")}
            </p>
          ) : null}
          {c.subtitlePlain.length > 0 ? (
            <>
              <p className={css.hint}>{t("panel.video.player.subtitlePlain")}</p>
              <div className={css.optionRow} data-testid="video-subtitle-plain">
                {c.subtitlePlain.map((line, idx) => (
                  <span key={idx} className={css.time}>
                    {line}
                  </span>
                ))}
              </div>
            </>
          ) : null}

          <div className={css.infoRow}>
            <div className={css.infoLine}>
              <label className={css.fieldLabel}>
                {t("panel.video.player.titleLabel")}
                <input
                  className={css.input}
                  type="text"
                  value={titleDraft}
                  data-testid="video-title-input"
                  onChange={(event) => {
                    setTitleDraft(event.target.value);
                  }}
                />
              </label>
              <button
                type="button"
                className={css.button}
                data-testid="video-title-save"
                onClick={onSaveTitle}
              >
                {t("panel.video.player.titleSave")}
              </button>
            </div>
            <div className={css.infoLine}>
              <label className={css.fieldLabel}>
                {t("panel.video.player.tagsLabel")}
                <input
                  className={css.input}
                  type="text"
                  value={tagsDraft}
                  data-testid="video-tags-input"
                  onChange={(event) => {
                    setTagsDraft(event.target.value);
                  }}
                />
              </label>
              <button
                type="button"
                className={css.button}
                data-testid="video-tags-save"
                onClick={onSaveTags}
              >
                {t("panel.video.player.tagsSave")}
              </button>
            </div>
            <div className={css.infoLine}>
              {c.playlists.length > 0 ? (
                <>
                  <select
                    className={css.select}
                    value={addPlaylistId}
                    aria-label={t("panel.video.playlists.choose")}
                    data-testid="video-add-playlist-select"
                    onChange={(event) => {
                      setAddPlaylistId(event.currentTarget.value);
                    }}
                  >
                    <option value="">{t("panel.video.playlists.choose")}</option>
                    {c.playlists.map((playlist) => (
                      <option key={playlist.id} value={playlist.id}>
                        {playlist.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className={css.button}
                    disabled={addPlaylistId === ""}
                    data-testid="video-add-playlist"
                    onClick={onAddToPlaylist}
                  >
                    {t("panel.video.playlists.add")}
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className={css.button}
                data-testid="video-probe"
                onClick={() => {
                  void c.probeItem(item.id);
                }}
              >
                {t("panel.video.player.probe")}
              </button>
              <button
                type="button"
                className={`${css.button} ${css.buttonDanger}`}
                data-testid="video-remove"
                onClick={() => {
                  void c.removeItem(item.id);
                }}
              >
                {t("panel.video.player.remove")}
              </button>
            </div>
          </div>
        </div>

        <aside className={css.queuePanel} data-testid="video-queue">
          <div className={css.queueHead}>
            <h3 className={css.queueTitle}>{t("panel.video.player.queue")}</h3>
            <span className={css.navCount}>{t("panel.video.player.queueHint")}</span>
          </div>
          <div className={css.queueBody}>
            {queue.length === 0 ? (
              <p className={css.emptyHint}>{t("panel.video.grid.empty")}</p>
            ) : (
              queue.map((entry, index) => {
                const active = entry.id === item.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    className={`${css.queueItem} ${active ? css.queueItemActive : ""}`}
                    data-testid="video-queue-item"
                    data-id={entry.id}
                    data-active={active ? "true" : "false"}
                    onClick={() => {
                      if (!active) c.openItem(entry);
                    }}
                  >
                    <span className={css.queueIndex}>{index + 1}</span>
                    <span className={css.queueText}>{entry.title}</span>
                    <span className={css.queueTag}>
                      {entry.watched
                        ? t("panel.video.badge.watched")
                        : entry.lastPositionMs > 0
                          ? formatDuration(entry.lastPositionMs)
                          : ""}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
