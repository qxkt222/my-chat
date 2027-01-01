// panels/gallery/GallerySidebar.tsx — 左栏（W9-B）：时间线 / 收藏 / 回收站 + 来源筛选（AI 绘图·导入·截帧·头像）+ 相册。

import { useState, type ReactNode } from "react";
import { ASSET_SOURCES, type AssetSource } from "./types";
import { galleryViewEquals, sourceLabelKey, type GalleryView } from "./logic";
import type { GalleryController } from "./useGallery";
import css from "./gallery.module.css";

export interface GallerySidebarProps {
  c: GalleryController;
}

export function GallerySidebar({ c }: GallerySidebarProps): ReactNode {
  const { t } = c;
  const [newAlbum, setNewAlbum] = useState("");

  const submitAlbum = (): void => {
    const name = newAlbum.trim();
    if (name === "") return;
    void (async () => {
      const ok = await c.createAlbum(name);
      if (ok) setNewAlbum("");
    })();
  };

  const smartItem = (view: GalleryView, testId: string, label: string): ReactNode => {
    const active = galleryViewEquals(c.view, view);
    return (
      <li key={testId}>
        <button
          type="button"
          className={css.navItem}
          data-active={active ? "true" : "false"}
          aria-current={active ? "true" : undefined}
          data-testid={testId}
          onClick={() => {
            c.setView(view);
          }}
        >
          <span className={css.navLabel}>{label}</span>
        </button>
      </li>
    );
  };

  return (
    <nav
      className={css.sidebar}
      data-testid="gallery-sidebar"
      aria-label={t("panels.gallery.sidebar.label")}
    >
      <div className={css.sidebarSection}>
        <h3 className={css.sidebarTitle}>{t("panels.gallery.sidebar.library")}</h3>
        <ul className={css.navList}>
          {smartItem({ kind: "timeline" }, "nav-timeline", t("panels.gallery.view.timeline"))}
          {smartItem({ kind: "favorites" }, "nav-favorites", t("panels.gallery.view.favorites"))}
          {smartItem({ kind: "trash" }, "nav-trash", t("panels.gallery.view.trash"))}
        </ul>
      </div>

      <div className={css.sidebarSection}>
        <h3 className={css.sidebarTitle}>{t("panels.gallery.sidebar.sources")}</h3>
        <ul className={css.navList}>
          {ASSET_SOURCES.map((source: AssetSource) =>
            smartItem({ kind: "source", source }, `nav-source-${source}`, t(sourceLabelKey(source)))
          )}
        </ul>
      </div>

      <div className={css.sidebarSection}>
        <h3 className={css.sidebarTitle}>{t("panels.gallery.sidebar.albums")}</h3>
        {c.albums.length === 0 ? (
          <p className={css.hint} data-testid="albums-empty">
            {t("panels.gallery.sidebar.albumsEmpty")}
          </p>
        ) : (
          <ul className={css.navList}>
            {c.albums.map((album) => {
              const view: GalleryView = { kind: "album", albumId: album.id };
              const active = galleryViewEquals(c.view, view);
              return (
                <li key={album.id} className={css.navRow}>
                  <button
                    type="button"
                    className={css.navItem}
                    data-active={active ? "true" : "false"}
                    aria-current={active ? "true" : undefined}
                    data-testid={`album-${album.id}`}
                    onClick={() => {
                      c.setView(view);
                    }}
                  >
                    <span className={css.navLabel}>{album.name}</span>
                    <span className={css.navCount} data-testid={`album-count-${album.id}`}>
                      {album.count}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={css.iconButton}
                    data-testid={`album-delete-${album.id}`}
                    aria-label={t("panels.gallery.album.deleteNamed", { name: album.name })}
                    title={t("panels.gallery.album.delete")}
                    onClick={() => {
                      c.deleteAlbum(album.id);
                    }}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className={css.inlineActions}>
          <input
            className={css.input}
            type="text"
            placeholder={t("panels.gallery.album.namePlaceholder")}
            aria-label={t("panels.gallery.album.namePlaceholder")}
            data-testid="album-new-input"
            value={newAlbum}
            onChange={(e) => {
              setNewAlbum(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitAlbum();
              }
            }}
          />
          <button
            type="button"
            className={css.button}
            data-testid="album-new-add"
            onClick={submitAlbum}
          >
            {t("panels.gallery.album.add")}
          </button>
        </div>
      </div>
    </nav>
  );
}
