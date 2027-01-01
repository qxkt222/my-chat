// panels/gallery/SelectionBar.tsx — 多选操作条（W9-B）：已选 N 项 → 加入相册 / 打标签 / 删除（→回收站）/ 取消选择。

import { useState, type ReactNode } from "react";
import type { GalleryController } from "./useGallery";
import css from "./gallery.module.css";

export interface SelectionBarProps {
  c: GalleryController;
}

export function SelectionBar({ c }: SelectionBarProps): ReactNode {
  const { t } = c;
  const count = c.selected.size;
  const [albumId, setAlbumId] = useState("");
  const [tagText, setTagText] = useState("");
  if (count === 0) return null;

  const targetAlbum =
    albumId !== "" && c.albums.some((a) => a.id === albumId) ? albumId : (c.albums[0]?.id ?? "");

  const submitTags = (): void => {
    void (async () => {
      const ok = await c.tagSelected(tagText);
      if (ok) setTagText("");
    })();
  };

  return (
    <div
      className={css.selectionBar}
      data-testid="selection-bar"
      role="toolbar"
      aria-label={t("panels.gallery.selection.label")}
    >
      <span className={css.selectionCount} data-testid="selection-count">
        {t("panels.gallery.selection.count", { count })}
      </span>

      <div className={css.selectionGroup}>
        <select
          className={css.select}
          aria-label={t("panels.gallery.selection.albumLabel")}
          data-testid="selection-album"
          value={targetAlbum}
          disabled={c.albums.length === 0}
          onChange={(e) => {
            setAlbumId(e.target.value);
          }}
        >
          {c.albums.length === 0 ? (
            <option value="">{t("panels.gallery.selection.noAlbums")}</option>
          ) : (
            c.albums.map((album) => (
              <option key={album.id} value={album.id}>
                {album.name}
              </option>
            ))
          )}
        </select>
        <button
          type="button"
          className={css.button}
          data-testid="selection-add-album"
          disabled={targetAlbum === ""}
          onClick={() => {
            if (targetAlbum !== "") c.addSelectedToAlbum(targetAlbum);
          }}
        >
          {t("panels.gallery.selection.addToAlbum")}
        </button>
      </div>

      <div className={css.selectionGroup}>
        <input
          className={css.input}
          type="text"
          placeholder={t("panels.gallery.selection.tagPlaceholder")}
          aria-label={t("panels.gallery.selection.tagPlaceholder")}
          data-testid="selection-tag-input"
          value={tagText}
          onChange={(e) => {
            setTagText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submitTags();
            }
          }}
        />
        <button
          type="button"
          className={css.button}
          data-testid="selection-tag-add"
          onClick={submitTags}
        >
          {t("panels.gallery.selection.addTags")}
        </button>
      </div>

      <div className={css.selectionGroup}>
        <button
          type="button"
          className={css.buttonDanger}
          data-testid="selection-delete"
          onClick={c.deleteSelected}
        >
          {t("panels.gallery.selection.delete")}
        </button>
        <button
          type="button"
          className={css.button}
          data-testid="selection-clear"
          onClick={c.clearSelection}
        >
          {t("panels.gallery.selection.clear")}
        </button>
      </div>
    </div>
  );
}
