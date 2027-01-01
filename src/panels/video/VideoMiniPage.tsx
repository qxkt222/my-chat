// panels/video/VideoMiniPage.tsx — 迷你路由 `#/video?mini=<id>`（W9-C；SecondaryWindowHost 的 pip-<id> 次级窗口）。
// 参数存在时只渲染纯迷你播放页：加载 video/get + 同名字幕（取首条 VTT 叠加显示）+ 播放并续看 lastPositionMs / 写回进度。
// 不渲染资料库/工具栏（无壳级导航）；关闭窗口由 SecondaryWindowHost 的标题条提供。

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getNowPlayingController } from "@/shell/nowplaying";
import type { PanelI18n } from "../types";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import { createVideoT } from "./i18n";
import {
  activeCueText,
  formatMs,
  formatDuration,
  parseVttCues,
  videoErrorKey,
  videoSourceUrl,
} from "./logic";
import type { SubtitleCue, VideoErrorInfo, VideoItem, VideoSubtitleRecord } from "./types";
import css from "./video.module.css";

const SAVE_THROTTLE_MS = 5000;

export interface VideoMiniPageProps {
  kernel: KernelClient;
  i18n: PanelI18n;
  videoId: string;
}

export function VideoMiniPage({ kernel, i18n, videoId }: VideoMiniPageProps): ReactNode {
  const t = useMemo(() => createVideoT(i18n), [i18n]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [item, setItem] = useState<VideoItem | null>(null);
  const [error, setError] = useState<VideoErrorInfo | null>(null);
  const [subs, setSubs] = useState<VideoSubtitleRecord[]>([]);
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [uiTime, setUiTime] = useState(0);
  const [uiDuration, setUiDuration] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSaveRef = useRef(0);
  // 最后已知播放位置（事件处理器里写；卸载 cleanup 里读 → 尽力写回进度）
  const latestRef = useRef<{ id: string; pos: number }>({ id: "", pos: 0 });

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const found = await api.get(kernel, videoId);
        if (!alive) return;
        if (found === null) {
          setError({ code: "video/not-found", message: videoId });
          setPhase("error");
          return;
        }
        setItem(found);
        setUiDuration(found.durationMs);
        setUiTime(found.lastPositionMs);
        latestRef.current = { id: found.id, pos: found.lastPositionMs };
        setPhase("ready");
        try {
          let list = await api.listSubtitles(kernel, videoId);
          if (list.length === 0) {
            list = (await api.registerSubtitles(kernel, videoId)).subtitles;
          }
          if (!alive) return;
          setSubs(list);
          const first = list[0];
          if (first !== undefined) {
            try {
              const sub = await api.getSubtitle(kernel, videoId, first.name);
              if (alive && sub.format === "vtt") setCues(parseVttCues(sub.text));
            } catch {
              /* 字幕失败不影响播放 */
            }
          }
        } catch {
          /* 扫描字幕失败不影响播放 */
        }
      } catch (err) {
        if (!alive) return;
        setError(api.toVideoError(err));
        setPhase("error");
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, videoId]);

  const persist = useCallback(
    (positionMs: number): void => {
      if (item === null) return;
      lastSaveRef.current = Date.now();
      void api
        .updateProgress(kernel, item.id, Math.max(0, Math.round(positionMs)))
        .catch(() => undefined);
    },
    [item, kernel]
  );

  // 迷你窗口卸载（关闭/切走）时尽力写回最后位置；同时收起壳条上的视频态（若同窗有壳条）
  useEffect(() => {
    return () => {
      const last = latestRef.current;
      if (last.id !== "" && last.pos > 0) {
        void api.updateProgress(kernel, last.id, last.pos).catch(() => undefined);
      }
      getNowPlayingController().reportVideo(null);
    };
  }, [kernel]);

  const onLoadedMetadata = (): void => {
    const v = videoRef.current;
    if (v === null || item === null) return;
    const dur =
      Number.isFinite(v.duration) && v.duration > 0
        ? Math.round(v.duration * 1000)
        : item.durationMs;
    setUiDuration(dur);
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
    }
    try {
      const p = v.play();
      if (p !== undefined && typeof p.catch === "function") p.catch(() => undefined);
    } catch {
      /* ignore */
    }
  };

  const onTimeUpdate = (): void => {
    const v = videoRef.current;
    if (v === null) return;
    const ms = Math.max(0, Math.round((Number.isFinite(v.currentTime) ? v.currentTime : 0) * 1000));
    setUiTime(ms);
    if (item !== null) latestRef.current = { id: item.id, pos: ms };
    const now = Date.now();
    if (lastSaveRef.current === 0 || now - lastSaveRef.current >= SAVE_THROTTLE_MS) persist(ms);
  };

  const onPause = (): void => {
    if (item !== null) latestRef.current = { id: item.id, pos: uiTime };
    persist(uiTime);
  };

  const onEnded = (): void => {
    const endPos = uiDuration > 0 ? uiDuration : uiTime;
    if (item !== null) latestRef.current = { id: item.id, pos: endPos };
    persist(endPos);
  };

  const src = item === null ? null : videoSourceUrl(item);
  const cueText = activeCueText(cues, uiTime, 0);
  const errorKey = videoErrorKey(error?.code ?? "");

  return (
    <div
      className={css.mini}
      data-testid="video-mini"
      data-video-id={videoId}
      data-phase={phase}
      data-subs={subs.length}
    >
      {phase === "loading" ? (
        <div className={css.miniState} role="status" data-testid="video-mini-loading">
          {t("panel.video.mini.loading")}
        </div>
      ) : phase === "error" || item === null ? (
        <div
          className={css.miniState}
          role="alert"
          data-testid="video-mini-error"
          data-code={error?.code ?? ""}
        >
          {t(errorKey)}
          {error !== null && error.code !== "" ? ` (${error.code})` : ""}
        </div>
      ) : (
        <>
          <div className={css.miniBar}>
            <span className={css.miniTitle} data-testid="video-mini-title">
              {item.title}
            </span>
            <span className={css.miniTime} data-testid="video-mini-time">
              {formatMs(uiTime)} / {formatMs(uiDuration)}
            </span>
          </div>
          <div className={css.miniStage} data-testid="video-mini-stage">
            {src !== null ? (
              <video
                ref={videoRef}
                className={css.video}
                data-testid="video-mini-el"
                src={src}
                controls
                autoPlay
                playsInline
                preload="metadata"
                onLoadedMetadata={onLoadedMetadata}
                onTimeUpdate={onTimeUpdate}
                onPause={onPause}
                onEnded={onEnded}
              />
            ) : (
              <div className={css.miniState} role="alert">
                {t("panel.video.badge.missing")}
              </div>
            )}
            <div className={css.miniOverlay}>
              {cueText !== "" ? (
                <span className={css.miniOverlayText} data-testid="video-mini-subtitle">
                  {cueText}
                </span>
              ) : null}
            </div>
          </div>
          <span hidden data-testid="video-mini-duration">
            {formatDuration(uiDuration)}
          </span>
        </>
      )}
    </div>
  );
}
