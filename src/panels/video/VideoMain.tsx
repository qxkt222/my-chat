// panels/video/VideoMain.tsx — 视频面板主视图（W9-C）：工具栏 + 海报网格（16:9 / 时长角标 / 进度条）+ 空态「添加视频」+ 播放页切换。

import { useState, type FormEvent, type ReactNode } from "react";
import { formatBytes, formatDuration, progressPercent, videoThumbUrl } from "./logic";
import {
  VIDEO_ORDERS,
  VIDEO_SORTS,
  type VideoFilter,
  type VideoOrder,
  type VideoSort,
} from "./types";
import type { PanelProps } from "../types";
import { VideoFeedback } from "./VideoFeedback";
import { VideoPlayerPage } from "./VideoPlayerPage";
import { VideoSidebar } from "./VideoSidebar";
import { useVideo, type VideoController } from "./useVideo";
import css from "./video.module.css";

const FILTER_LABEL_KEY: Record<VideoFilter, string> = {
  all: "panel.video.nav.all",
  recent: "panel.video.nav.recent",
  continue: "panel.video.nav.continue",
  watched: "panel.video.nav.watched",
  unwatched: "panel.video.nav.unwatched",
};

const SORT_LABEL_KEY: Record<VideoSort, string> = {
  default: "panel.video.sort.default",
  title: "panel.video.sort.title",
  addedAt: "panel.video.sort.addedAt",
  lastPlayedAt: "panel.video.sort.lastPlayedAt",
  duration: "panel.video.sort.duration",
  size: "panel.video.sort.size",
};

const ORDER_LABEL_KEY: Record<VideoOrder, string> = {
  default: "panel.video.order.default",
  asc: "panel.video.order.asc",
  desc: "panel.video.order.desc",
};

/** 扫描文件夹表单：输入绝对路径 → video/scan {folder, options:{probe:true}}（内核校验存在性/目录；不经 host.fs.stat）。 */
export function VideoScanForm({ c }: { c: VideoController }): ReactNode {
  const { t } = c;
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (submitting || c.scanBusy) return;
    setSubmitting(true);
    void c.scanFolder(value).then((ok) => {
      if (ok) setValue("");
      setSubmitting(false);
    });
  };
  return (
    <form className={css.scanForm} onSubmit={onSubmit} data-testid="video-scan-form">
      <input
        className={css.input}
        type="text"
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
        }}
        placeholder={t("panel.video.folder.placeholder")}
        aria-label={t("panel.video.folder.inputLabel")}
        data-testid="video-scan-input"
      />
      <button
        type="submit"
        className={`${css.button} ${css.buttonPrimary}`}
        disabled={submitting || c.scanBusy}
        data-testid="video-scan-submit"
      >
        {c.scanBusy ? t("panel.video.folder.scanning") : t("panel.video.action.scanFolder")}
      </button>
      <span className={css.hint}>{t("panel.video.folder.pickGap")}</span>
    </form>
  );
}

function VideoGrid({ c }: { c: VideoController }): ReactNode {
  const { t } = c;
  if (c.listLoading && c.items.length === 0) {
    return (
      <p className={css.emptyHint} role="status" data-testid="video-grid-loading">
        {t("panel.video.loading")}
      </p>
    );
  }
  if (c.items.length === 0) {
    return (
      <p className={css.emptyHint} data-testid="video-grid-empty">
        {t("panel.video.grid.empty")}
      </p>
    );
  }
  return (
    <div className={css.grid} data-testid="video-grid">
      {c.items.map((item) => {
        const thumb = videoThumbUrl(item);
        const percent = progressPercent(item);
        return (
          <button
            key={item.id}
            type="button"
            className={css.card}
            data-testid="video-card"
            data-id={item.id}
            data-watched={item.watched ? "true" : "false"}
            onClick={() => {
              c.openItem(item);
            }}
          >
            <div className={css.poster}>
              {thumb !== null ? (
                <img className={css.posterImg} src={thumb} alt="" data-testid="video-thumb" />
              ) : (
                <div className={css.posterPlaceholder} aria-hidden="true">
                  ▶
                </div>
              )}
              <span className={css.durationBadge} data-testid="video-duration-badge">
                {formatDuration(item.durationMs)}
              </span>
              {item.watched ? (
                <span className={css.watchedBadge}>{t("panel.video.badge.watched")}</span>
              ) : null}
              {item.missing ? (
                <span className={css.missingBadge}>{t("panel.video.badge.missing")}</span>
              ) : null}
              <div className={css.progressTrack}>
                <div
                  className={css.progressFill}
                  data-testid="video-progress-fill"
                  data-percent={Math.round(percent)}
                  style={{ width: `${percent}%` }}
                />
              </div>
            </div>
            <span className={css.cardTitle} data-testid="video-card-title">
              {item.title}
            </span>
            <span className={css.cardMeta}>
              {formatDuration(item.durationMs)} · {formatBytes(item.sizeBytes)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function headingFor(c: VideoController): string {
  if (c.selectedPlaylist !== null) return c.selectedPlaylist.name;
  if (c.tag !== null) return `#${c.tag}`;
  return c.t(FILTER_LABEL_KEY[c.filter]);
}

function LibraryView({ c }: { c: VideoController }): ReactNode {
  const { t } = c;
  const [scanOpen, setScanOpen] = useState(false);
  return (
    <div className={css.layout} data-testid="video-layout">
      <VideoSidebar c={c} />
      <main className={css.center}>
        <div className={css.toolbar} data-testid="video-toolbar">
          <h2 className={css.toolbarTitle} data-testid="video-heading">
            {headingFor(c)}
          </h2>
          <span className={css.navCount} data-testid="video-count">
            {t("panel.video.grid.count", { count: c.items.length })}
          </span>
          <span className={css.toolbarSpacer} />
          <input
            className={`${css.input} ${css.searchInput}`}
            type="search"
            value={c.query}
            onChange={(event) => {
              c.setQuery(event.target.value);
            }}
            placeholder={t("panel.video.search.placeholder")}
            aria-label={t("panel.video.search.label")}
            data-testid="video-search"
          />
          <select
            className={css.select}
            value={c.sort}
            aria-label={t("panel.video.sort.label")}
            data-testid="video-sort"
            onChange={(event) => {
              c.setSort(event.target.value as VideoSort);
            }}
          >
            {VIDEO_SORTS.map((sortKey) => (
              <option key={sortKey} value={sortKey}>
                {t(SORT_LABEL_KEY[sortKey])}
              </option>
            ))}
          </select>
          <select
            className={css.select}
            value={c.order}
            aria-label={t("panel.video.order.label")}
            data-testid="video-order"
            onChange={(event) => {
              c.setOrder(event.target.value as VideoOrder);
            }}
          >
            {VIDEO_ORDERS.map((orderKey) => (
              <option key={orderKey} value={orderKey}>
                {t(ORDER_LABEL_KEY[orderKey])}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`${css.button} ${css.buttonPrimary}`}
            data-testid="video-add-file"
            onClick={() => {
              void c.addFile();
            }}
          >
            {t("panel.video.action.addFile")}
          </button>
          <button
            type="button"
            className={css.button}
            aria-expanded={scanOpen}
            data-testid="video-scan-toggle"
            onClick={() => {
              setScanOpen((prev) => !prev);
            }}
          >
            {t("panel.video.action.scanFolder")}
          </button>
          <button
            type="button"
            className={css.button}
            data-testid="video-refresh"
            onClick={c.refresh}
          >
            {t("panel.video.action.refresh")}
          </button>
        </div>
        {scanOpen ? <VideoScanForm c={c} /> : null}
        <VideoFeedback c={c} />
        <div className={css.content} data-testid="video-content">
          <VideoGrid c={c} />
        </div>
      </main>
    </div>
  );
}

function EmptyState({ c }: { c: VideoController }): ReactNode {
  const { t } = c;
  return (
    <div className={css.stateBox} data-testid="video-empty">
      <h2 className={css.stateTitle}>{t("panel.video.empty.title")}</h2>
      <p className={css.hint}>{t("panel.video.empty.hint")}</p>
      <button
        type="button"
        className={`${css.button} ${css.buttonPrimary}`}
        data-testid="video-empty-add-file"
        onClick={() => {
          void c.addFile();
        }}
      >
        {t("panel.video.empty.addFile")}
      </button>
      <VideoScanForm c={c} />
      <VideoFeedback c={c} />
    </div>
  );
}

/** 主窗口（非迷你路由）的视频面板。 */
export function VideoMain(props: PanelProps): ReactNode {
  const c = useVideo(props);
  const { t } = c;
  const isEmpty =
    c.phase === "ready" &&
    c.allLoaded &&
    c.allItems.length === 0 &&
    c.items.length === 0 &&
    c.roots.length === 0 &&
    c.playlists.length === 0;

  return (
    <section
      className={css.root}
      data-testid="panel-video"
      data-panel-id="video"
      data-phase={c.phase}
      data-mode={c.selectedItem !== null ? "player" : "library"}
    >
      <header className={css.header}>
        <div className={css.headerTitles}>
          <h1 className={css.title}>{t("panel.video.title")}</h1>
          <span className={css.subtitle}>{t("panel.video.subtitle")}</span>
        </div>
        {c.scanBusy ? (
          <span className={css.headerMeta} data-testid="video-scan-progress" role="status">
            {t("panel.video.folder.scanning")}
          </span>
        ) : null}
      </header>

      {c.phase === "loading" ? (
        <div className={css.stateBox} data-testid="video-loading" role="status" aria-busy="true">
          <p className={css.hint}>{t("panel.video.loading")}</p>
        </div>
      ) : c.phase === "error" ? (
        <div className={css.stateBox} data-testid="video-error" role="alert">
          <h2 className={css.stateTitle}>{t("panel.video.err.prefix")}</h2>
          {c.bootError !== null && c.bootError.code !== "" ? (
            <code className={css.errorCode} data-testid="video-error-code">
              {c.bootError.code}
            </code>
          ) : null}
          {c.bootError !== null && c.bootError.message !== "" ? (
            <p className={css.hint}>{c.bootError.message}</p>
          ) : null}
          <button type="button" className={css.button} data-testid="video-retry" onClick={c.retry}>
            {t("panel.video.retry")}
          </button>
        </div>
      ) : c.selectedItem !== null ? (
        <VideoPlayerPage c={c} />
      ) : isEmpty ? (
        <EmptyState c={c} />
      ) : (
        <LibraryView c={c} />
      )}
    </section>
  );
}
