// panels/gallery/GalleryGrid.tsx — 中栏等高网格（W9-B）：行窗口化虚拟滚动 + loading="lazy" 缩略图（mcmedia URL）+
// 时间线按日分组标题行 + 多选 checkbox + 收藏/来源角标 + 「加载更多」分页。
// 布局：容器宽高经 ResizeObserver 实测（jsdom 量不到 → 回退 4 列 × 220px，与 VirtualList 同策略）。

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  HEADER_ROW_HEIGHT,
  assetThumbUrl,
  buildGridRows,
  computeRowWindow,
  layoutGrid,
  sourceLabelKey,
} from "./logic";
import type { GalleryAsset } from "./types";
import type { GalleryController } from "./useGallery";
import css from "./gallery.module.css";

export interface GalleryGridProps {
  c: GalleryController;
}

export function GalleryGrid({ c }: GalleryGridProps): ReactNode {
  const { t } = c;
  const containerRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(() => layoutGrid(0, 0));
  const [scrollTop, setScrollTop] = useState(0);

  const measure = useCallback((): void => {
    const el = containerRef.current;
    if (el === null) return;
    const next = layoutGrid(el.clientWidth, el.clientHeight);
    setLayout((prev) =>
      prev.columns === next.columns &&
      prev.rowHeight === next.rowHeight &&
      prev.viewportHeight === next.viewportHeight
        ? prev
        : next
    );
  }, []);

  useEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const el = containerRef.current;
    if (el === null) return;
    let observer: ResizeObserver | null = null;
    try {
      observer = new ResizeObserver(() => {
        measure();
      });
      observer.observe(el);
    } catch {
      observer = null;
    }
    return () => {
      observer?.disconnect();
    };
  }, [measure]);

  const grouped = c.view.kind === "timeline";
  const rows = buildGridRows(c.assets, grouped, layout.columns, new Date(), t);

  if (c.assets.length === 0) {
    return (
      <div className={css.emptyBox} data-testid="gallery-empty">
        <p className={css.emptyTitle}>{t("panels.gallery.empty.title")}</p>
        <p className={css.hint}>{t("panels.gallery.empty.hint")}</p>
      </div>
    );
  }

  const win = computeRowWindow({
    count: rows.length,
    heightAt: (row) => (rows[row]?.kind === "header" ? HEADER_ROW_HEIGHT : layout.rowHeight),
    scrollTop,
    viewportHeight: layout.viewportHeight,
    overscan: 2,
  });
  const visible = rows.slice(win.startRow, win.endRow);

  return (
    <div
      ref={containerRef}
      className={css.gridScroll}
      data-testid="gallery-grid"
      data-columns={layout.columns}
      data-row-height={layout.rowHeight}
      data-total-rows={rows.length}
      onScroll={(event) => {
        setScrollTop(event.currentTarget.scrollTop);
      }}
    >
      {win.topSpacer > 0 ? (
        <div aria-hidden="true" style={{ height: win.topSpacer }} data-testid="grid-spacer-top" />
      ) : null}
      {visible.map((row) =>
        row.kind === "header" ? (
          <h3 key={row.key} className={css.dateHeader} data-testid={`date-group-${row.key}`}>
            <span>{row.label}</span>
            <span className={css.dateCount} data-testid={`date-count-${row.key}`}>
              {row.count}
            </span>
          </h3>
        ) : (
          <div
            key={row.key}
            className={css.gridRow}
            style={{
              gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
              height: layout.rowHeight,
            }}
            data-testid={`grid-row-${row.key}`}
          >
            {row.items.map((asset) => (
              <AssetCell key={asset.id} c={c} asset={asset} />
            ))}
            {Array.from({ length: Math.max(0, layout.columns - row.items.length) }, (_, i) => (
              <div key={`pad-${i}`} className={css.cellPad} aria-hidden="true" />
            ))}
          </div>
        )
      )}
      {win.bottomSpacer > 0 ? (
        <div
          aria-hidden="true"
          style={{ height: win.bottomSpacer }}
          data-testid="grid-spacer-bottom"
        />
      ) : null}
      {c.hasMore ? (
        <div className={css.loadMore}>
          <button
            type="button"
            className={css.button}
            data-testid="gallery-load-more"
            disabled={c.loadingMore}
            onClick={c.loadMore}
          >
            {c.loadingMore ? t("panels.gallery.loadingMore") : t("panels.gallery.loadMore")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function AssetCell({ c, asset }: { c: GalleryController; asset: GalleryAsset }): ReactNode {
  const t = c.t;
  const selected = c.selected.has(asset.id);
  const thumb = assetThumbUrl(asset);
  return (
    <div
      className={css.cell}
      data-testid={`gallery-cell-${asset.id}`}
      data-selected={selected ? "true" : "false"}
    >
      <button
        type="button"
        className={css.thumbButton}
        data-testid={`gallery-asset-${asset.id}`}
        aria-label={asset.caption ?? asset.id}
        onClick={() => {
          c.openLightbox(asset.id);
        }}
      >
        {thumb !== null ? (
          <img
            className={css.thumb}
            src={thumb}
            alt={asset.caption ?? ""}
            loading="lazy"
            decoding="async"
            data-testid={`gallery-thumb-${asset.id}`}
          />
        ) : (
          <span className={css.thumbMissing} data-testid={`gallery-nothumb-${asset.id}`}>
            {t("panels.gallery.noPreview")}
          </span>
        )}
        {asset.favorite ? (
          <span className={css.favBadge} data-testid={`gallery-fav-${asset.id}`} aria-hidden="true">
            ★
          </span>
        ) : null}
        <span className={css.sourceBadge} data-source={asset.source}>
          {t(sourceLabelKey(asset.source))}
        </span>
      </button>
      <label className={css.selectBox} title={t("panels.gallery.select")}>
        <input
          type="checkbox"
          className={css.selectCheck}
          data-testid={`gallery-select-${asset.id}`}
          checked={selected}
          aria-label={t("panels.gallery.selectNamed", { id: asset.id })}
          onChange={() => {
            c.toggleSelect(asset.id);
          }}
        />
      </label>
    </div>
  );
}
