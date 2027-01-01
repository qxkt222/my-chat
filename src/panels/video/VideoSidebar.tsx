// panels/video/VideoSidebar.tsx — 左侧资料库（W9-C）：全部/最近添加/继续观看/已看完/未看完 + 标签 + 片单 + 文件夹。

import { useState, type FormEvent, type ReactNode } from "react";
import { VIDEO_FILTERS, type VideoFilter } from "./types";
import type { VideoController } from "./useVideo";
import css from "./video.module.css";

const FILTER_LABEL_KEY: Record<VideoFilter, string> = {
  all: "panel.video.nav.all",
  recent: "panel.video.nav.recent",
  continue: "panel.video.nav.continue",
  watched: "panel.video.nav.watched",
  unwatched: "panel.video.nav.unwatched",
};

export function VideoSidebar({ c }: { c: VideoController }): ReactNode {
  const { t } = c;
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const counts: Record<VideoFilter, number> = {
    all: c.allItems.length,
    recent: 0,
    continue: c.continueQueue.length,
    watched: c.allItems.filter((it) => it.watched).length,
    unwatched: c.allItems.filter((it) => !it.watched).length,
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (submitting || name.trim() === "") return;
    setSubmitting(true);
    void c.createPlaylist(name).then((ok) => {
      if (ok) setName("");
      setSubmitting(false);
    });
  };

  return (
    <nav
      className={css.sidebar}
      aria-label={t("panel.video.nav.label")}
      data-testid="video-sidebar"
    >
      <span className={css.sidebarLabel}>{t("panel.video.nav.label")}</span>
      {VIDEO_FILTERS.map((f) => {
        const active = c.playlistSel === null && c.tag === null && c.filter === f;
        return (
          <button
            key={f}
            type="button"
            className={`${css.navItem} ${active ? css.navItemActive : ""}`}
            aria-current={active ? "page" : undefined}
            data-testid={`video-nav-${f}`}
            data-active={active ? "true" : "false"}
            onClick={() => {
              c.setFilter(f);
            }}
          >
            <span>{t(FILTER_LABEL_KEY[f])}</span>
            {counts[f] > 0 ? <span className={css.navCount}>{counts[f]}</span> : null}
          </button>
        );
      })}

      {c.allTags.length > 0 ? (
        <>
          <span className={css.sidebarLabel}>{t("panel.video.nav.tags")}</span>
          <div className={css.tagList} data-testid="video-tag-list">
            <button
              type="button"
              className={`${css.tagButton} ${c.tag === null && c.playlistSel === null ? css.tagButtonActive : ""}`}
              data-testid="video-tag-all"
              onClick={() => {
                c.selectTag(null);
              }}
            >
              {t("panel.video.nav.allTags")}
            </button>
            {c.allTags.map((entry) => (
              <button
                key={entry.tag}
                type="button"
                className={`${css.tagButton} ${c.tag === entry.tag ? css.tagButtonActive : ""}`}
                data-testid="video-tag"
                data-tag={entry.tag}
                onClick={() => {
                  c.selectTag(c.tag === entry.tag ? null : entry.tag);
                }}
              >
                {entry.tag} ({entry.count})
              </button>
            ))}
          </div>
        </>
      ) : null}

      <span className={css.sidebarLabel}>{t("panel.video.nav.playlists")}</span>
      <form className={css.sideForm} onSubmit={onSubmit} data-testid="video-playlist-form">
        <div className={css.sideFormRow}>
          <input
            className={css.input}
            type="text"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
            placeholder={t("panel.video.playlists.newPlaceholder")}
            aria-label={t("panel.video.playlists.newLabel")}
            data-testid="video-playlist-input"
          />
          <button
            type="submit"
            className={css.button}
            disabled={submitting || name.trim() === ""}
            data-testid="video-playlist-create"
          >
            {t("panel.video.playlists.create")}
          </button>
        </div>
      </form>
      {c.playlists.length === 0 ? (
        <p className={css.sideRootPath} data-testid="video-playlists-empty">
          {t("panel.video.playlists.empty")}
        </p>
      ) : (
        <div data-testid="video-playlist-list">
          {c.playlists.map((playlist) => {
            const active = c.playlistSel === playlist.id;
            return (
              <div
                key={playlist.id}
                className={`${css.sideItem} ${active ? css.sideItemActive : ""}`}
                data-testid="video-playlist-row"
                data-playlist-id={playlist.id}
                data-active={active ? "true" : "false"}
              >
                <button
                  type="button"
                  className={css.sideItemButton}
                  data-testid="video-playlist-open"
                  onClick={() => {
                    c.selectPlaylist(playlist.id);
                  }}
                >
                  <span className={css.sideItemText}>{playlist.name}</span>
                  <span className={css.navCount}>
                    {t("panel.video.playlists.count", { count: playlist.itemIds.length })}
                  </span>
                </button>
                <button
                  type="button"
                  className={css.tagButton}
                  aria-label={t("panel.video.playlists.delete")}
                  data-testid="video-playlist-delete"
                  onClick={() => {
                    void c.deletePlaylist(playlist.id);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}

      <span className={css.sidebarLabel}>{t("panel.video.nav.folders")}</span>
      {c.roots.length === 0 ? (
        <p className={css.sideRootPath} data-testid="video-roots-empty">
          {t("panel.video.folder.none")}
        </p>
      ) : (
        <div data-testid="video-root-list">
          {c.roots.map((root) => (
            <div key={root} className={css.sideItem} data-testid="video-root-row" data-root={root}>
              <span className={`${css.sideItemText} ${css.sideRootPath}`} title={root}>
                {root}
              </span>
              <button
                type="button"
                className={css.tagButton}
                data-testid="video-root-remove"
                onClick={() => {
                  void c.removeFolder(root);
                }}
              >
                {t("panel.video.folder.remove")}
              </button>
            </div>
          ))}
        </div>
      )}
    </nav>
  );
}
