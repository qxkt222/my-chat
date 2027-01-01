// panels/gallery/Lightbox.tsx — 灯箱浮层（W9-B）：大图（缩放/上一张/下一张/Esc 关闭）+ 信息栏
// （尺寸/大小/来源/AI 绘图提示词与参数/标签编辑器/相册勾选/收藏/AI 打标/「再来一张」→ draw 深链）。
// 由 GalleryPanel 以 `key={activeId}` 挂载：切换资产时缩放/输入等本地状态自然重置。

import { useEffect, useState, type ReactNode } from "react";
import { formatBytes } from "@/ui/kit";
import type { PanelNavigate } from "../types";
import {
  assetFullUrl,
  buildDrawQuery,
  captionModeLabelKey,
  formatDateTime,
  formatDimensions,
  sourceLabelKey,
} from "./logic";
import type { CaptionMode } from "./types";
import type { GalleryController } from "./useGallery";
import css from "./gallery.module.css";

export interface LightboxProps {
  c: GalleryController;
  navigate: PanelNavigate;
}

const CAPTION_MODES: readonly CaptionMode[] = ["both", "caption", "tags"];
const ZOOM_MIN = 1;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;

function clampZoom(value: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 100) / 100));
}

export function Lightbox({ c, navigate }: LightboxProps): ReactNode {
  const { t } = c;
  const [zoom, setZoom] = useState(1);
  const [tagInput, setTagInput] = useState("");
  const [captionMode, setCaptionMode] = useState<CaptionMode>("both");

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        c.closeLightbox();
      } else if (event.key === "ArrowLeft") {
        c.showPrev();
      } else if (event.key === "ArrowRight") {
        c.showNext();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [c]);

  const asset = c.activeAsset;

  if (asset === null) {
    return (
      <div
        className={css.lightbox}
        role="dialog"
        aria-modal="true"
        aria-label={t("panels.gallery.lightbox.label")}
        data-testid="gallery-lightbox"
        data-loading="true"
      >
        <div className={css.lightboxLoading} data-testid="lightbox-loading" role="status">
          {t("panels.gallery.lightbox.loading")}
        </div>
        <button
          type="button"
          className={css.lightboxClose}
          data-testid="lightbox-close"
          aria-label={t("panels.gallery.lightbox.close")}
          onClick={c.closeLightbox}
        >
          ×
        </button>
      </div>
    );
  }

  const full = assetFullUrl(asset);
  const ref = asset.sourceRef;
  const dims = formatDimensions(asset.width, asset.height);
  const drawQuery = buildDrawQuery(asset);
  const canPrev = c.activeIndex > 0;
  const canNext = c.activeIndex >= 0 && c.activeIndex < c.assets.length - 1;
  const suggestions = c.tags.filter((tc) => !asset.tags.includes(tc.tag)).slice(0, 12);
  const hasRef =
    ref !== null &&
    (ref.prompt !== null ||
      ref.negative !== null ||
      ref.model !== null ||
      ref.size !== null ||
      ref.steps !== null ||
      ref.cfg !== null ||
      ref.seed !== null ||
      ref.sampler !== null);
  const paramBits: string[] = [];
  if (ref !== null) {
    if (ref.size !== null) paramBits.push(ref.size);
    if (ref.steps !== null) paramBits.push(`${ref.steps} ${t("panels.gallery.info.stepsUnit")}`);
    if (ref.cfg !== null) paramBits.push(`CFG ${ref.cfg}`);
    if (ref.seed !== null) paramBits.push(`seed ${ref.seed}`);
    if (ref.sampler !== null) paramBits.push(ref.sampler);
  }

  const addTag = (raw: string): void => {
    const text = raw.trim();
    if (text === "") return;
    void (async () => {
      const ok = await c.addAssetTag(asset, text);
      if (ok) setTagInput("");
    })();
  };

  return (
    <div
      className={css.lightbox}
      role="dialog"
      aria-modal="true"
      aria-label={t("panels.gallery.lightbox.label")}
      data-testid="gallery-lightbox"
      data-asset-id={asset.id}
    >
      <div className={css.lightboxStage}>
        <button
          type="button"
          className={css.navButton}
          data-testid="lightbox-prev"
          disabled={!canPrev}
          aria-label={t("panels.gallery.lightbox.prev")}
          onClick={c.showPrev}
        >
          ‹
        </button>
        <div className={css.lightboxImageWrap}>
          {full !== null ? (
            <img
              className={css.lightboxImage}
              data-testid="lightbox-image"
              src={full}
              alt={asset.caption ?? asset.id}
              style={{ transform: `scale(${zoom})` }}
            />
          ) : (
            <div className={css.thumbMissing} data-testid="lightbox-noimage">
              {t("panels.gallery.noPreview")}
            </div>
          )}
        </div>
        <button
          type="button"
          className={css.navButton}
          data-testid="lightbox-next"
          disabled={!canNext}
          aria-label={t("panels.gallery.lightbox.next")}
          onClick={c.showNext}
        >
          ›
        </button>
        <div className={css.zoomBar} data-testid="lightbox-zoom">
          <button
            type="button"
            className={css.button}
            data-testid="lightbox-zoom-out"
            disabled={zoom <= ZOOM_MIN}
            aria-label={t("panels.gallery.lightbox.zoomOut")}
            onClick={() => {
              setZoom((z) => clampZoom(z - ZOOM_STEP));
            }}
          >
            −
          </button>
          <span className={css.zoomValue} data-testid="lightbox-zoom-value">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className={css.button}
            data-testid="lightbox-zoom-in"
            disabled={zoom >= ZOOM_MAX}
            aria-label={t("panels.gallery.lightbox.zoomIn")}
            onClick={() => {
              setZoom((z) => clampZoom(z + ZOOM_STEP));
            }}
          >
            ＋
          </button>
        </div>
      </div>

      <aside
        className={css.lightboxInfo}
        data-testid="lightbox-info"
        aria-label={t("panels.gallery.info.label")}
      >
        <div className={css.lightboxHead}>
          <span
            className={css.sourceBadge}
            data-source={asset.source}
            data-testid="lightbox-source"
          >
            {t(sourceLabelKey(asset.source))}
          </span>
          {asset.legacy ? (
            <span className={css.legacyBadge} data-testid="lightbox-legacy">
              {t("panels.gallery.legacy")}
            </span>
          ) : null}
          <button
            type="button"
            className={css.lightboxClose}
            data-testid="lightbox-close"
            aria-label={t("panels.gallery.lightbox.close")}
            onClick={c.closeLightbox}
          >
            ×
          </button>
        </div>

        <dl className={css.metaList}>
          <div className={css.metaRow}>
            <dt>{t("panels.gallery.info.dimensions")}</dt>
            <dd data-testid="lightbox-dimensions">{dims !== "" ? dims : "—"}</dd>
          </div>
          <div className={css.metaRow}>
            <dt>{t("panels.gallery.info.size")}</dt>
            <dd data-testid="lightbox-size">
              {asset.sizeBytes > 0 ? formatBytes(asset.sizeBytes) : "—"}
            </dd>
          </div>
          <div className={css.metaRow}>
            <dt>{t("panels.gallery.info.mime")}</dt>
            <dd data-testid="lightbox-mime">{asset.mime !== "" ? asset.mime : "—"}</dd>
          </div>
          <div className={css.metaRow}>
            <dt>{t("panels.gallery.info.createdAt")}</dt>
            <dd data-testid="lightbox-created">
              {formatDateTime(asset.createdAt) !== "" ? formatDateTime(asset.createdAt) : "—"}
            </dd>
          </div>
          <div className={css.metaRow}>
            <dt>{t("panels.gallery.info.id")}</dt>
            <dd>
              <code className={css.mono}>{asset.id}</code>
            </dd>
          </div>
        </dl>

        {hasRef && ref !== null ? (
          <section className={css.infoSection} data-testid="lightbox-geninfo">
            <h4 className={css.sectionTitle}>{t("panels.gallery.info.generation")}</h4>
            {ref.prompt !== null ? (
              <div className={css.infoBlock}>
                <span className={css.label}>{t("panels.gallery.info.prompt")}</span>
                <p className={css.prompt} data-testid="lightbox-prompt">
                  {ref.prompt}
                </p>
              </div>
            ) : null}
            {ref.negative !== null && ref.negative.trim() !== "" ? (
              <div className={css.infoBlock}>
                <span className={css.label}>{t("panels.gallery.info.negative")}</span>
                <p className={css.prompt} data-testid="lightbox-negative">
                  {ref.negative}
                </p>
              </div>
            ) : null}
            {ref.model !== null ? (
              <div className={css.infoBlock}>
                <span className={css.label}>{t("panels.gallery.info.model")}</span>
                <p className={css.mono} data-testid="lightbox-model">
                  {ref.model}
                </p>
              </div>
            ) : null}
            {paramBits.length > 0 ? (
              <p className={css.params} data-testid="lightbox-params">
                {paramBits.join(" · ")}
              </p>
            ) : null}
          </section>
        ) : null}

        <div className={css.infoActions}>
          <button
            type="button"
            className={css.button}
            data-testid="lightbox-favorite"
            aria-pressed={asset.favorite}
            data-favorited={asset.favorite ? "true" : "false"}
            onClick={() => {
              c.toggleFavorite(asset);
            }}
          >
            {asset.favorite
              ? t("panels.gallery.lightbox.unfavorite")
              : t("panels.gallery.lightbox.favorite")}
          </button>
          <button
            type="button"
            className={css.buttonPrimary}
            data-testid="lightbox-again"
            disabled={drawQuery === null}
            title={drawQuery ?? t("panels.gallery.lightbox.againDisabled")}
            onClick={() => {
              if (drawQuery !== null) navigate(drawQuery);
            }}
          >
            {t("panels.gallery.lightbox.again")}
          </button>
        </div>

        <section className={css.infoSection} data-testid="lightbox-caption-section">
          <h4 className={css.sectionTitle}>{t("panels.gallery.caption.title")}</h4>
          {asset.caption !== null && asset.caption.trim() !== "" ? (
            <p className={css.caption} data-testid="lightbox-caption">
              {asset.caption}
            </p>
          ) : (
            <p className={css.hint} data-testid="lightbox-caption-empty">
              {t("panels.gallery.caption.empty")}
            </p>
          )}
          {asset.captionModel !== null ? (
            <p className={css.hint} data-testid="lightbox-caption-model">
              {t("panels.gallery.caption.model", { model: asset.captionModel })}
            </p>
          ) : null}
          <div className={css.inlineActions}>
            <select
              className={css.select}
              aria-label={t("panels.gallery.caption.modeLabel")}
              data-testid="lightbox-caption-mode"
              value={captionMode}
              onChange={(e) => {
                setCaptionMode(
                  e.target.value === "caption" || e.target.value === "tags"
                    ? e.target.value
                    : "both"
                );
              }}
            >
              {CAPTION_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {t(captionModeLabelKey(mode))}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={css.button}
              data-testid="lightbox-caption-run"
              disabled={c.captioning}
              onClick={() => {
                c.runCaption([asset.id], captionMode);
              }}
            >
              {c.captioning ? t("panels.gallery.caption.running") : t("panels.gallery.caption.run")}
            </button>
          </div>
        </section>

        <section className={css.infoSection} data-testid="lightbox-tags-section">
          <h4 className={css.sectionTitle}>{t("panels.gallery.tags.title")}</h4>
          {asset.tags.length === 0 ? (
            <p className={css.hint} data-testid="lightbox-tags-empty">
              {t("panels.gallery.tags.empty")}
            </p>
          ) : (
            <div className={css.tagList}>
              {asset.tags.map((tag) => (
                <span key={tag} className={css.tagChip} data-testid={`lightbox-tag-${tag}`}>
                  {tag}
                  <button
                    type="button"
                    className={css.tagRemove}
                    data-testid={`lightbox-tag-remove-${tag}`}
                    aria-label={t("panels.gallery.tags.removeNamed", { tag })}
                    onClick={() => {
                      c.removeAssetTag(asset, tag);
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className={css.inlineActions}>
            <input
              className={css.input}
              type="text"
              placeholder={t("panels.gallery.tags.placeholder")}
              aria-label={t("panels.gallery.tags.placeholder")}
              data-testid="lightbox-tag-input"
              value={tagInput}
              onChange={(e) => {
                setTagInput(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addTag(tagInput);
                }
              }}
            />
            <button
              type="button"
              className={css.button}
              data-testid="lightbox-tag-add"
              onClick={() => {
                addTag(tagInput);
              }}
            >
              {t("panels.gallery.tags.add")}
            </button>
          </div>
          {suggestions.length > 0 ? (
            <div className={css.tagList} data-testid="lightbox-tag-suggestions">
              {suggestions.map((tc) => (
                <button
                  key={tc.tag}
                  type="button"
                  className={css.tagSuggest}
                  data-testid={`lightbox-tag-suggest-${tc.tag}`}
                  onClick={() => {
                    addTag(tc.tag);
                  }}
                >
                  + {tc.tag}
                </button>
              ))}
            </div>
          ) : null}
        </section>

        <section className={css.infoSection} data-testid="lightbox-albums-section">
          <h4 className={css.sectionTitle}>{t("panels.gallery.albums.title")}</h4>
          {c.albums.length === 0 ? (
            <p className={css.hint} data-testid="lightbox-albums-empty">
              {t("panels.gallery.albums.empty")}
            </p>
          ) : (
            <ul className={css.albumChecks}>
              {c.albums.map((album) => {
                const member = asset.albums.includes(album.id);
                return (
                  <li key={album.id} className={css.albumCheck}>
                    <label className={css.checkLabel}>
                      <input
                        type="checkbox"
                        className={css.checkbox}
                        data-testid={`lightbox-album-${album.id}`}
                        checked={member}
                        onChange={() => {
                          c.setAssetAlbum(asset, album.id, !member);
                        }}
                      />
                      <span>{album.name}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
}
