// panels/gallery/GalleryPanel.tsx — 图库面板根组件（W9-B；PanelModule.default）。
// 顶栏（导入 / 搜索 / 排序 / 刷新 + 多选操作条）+ 左栏（时间线/收藏/回收站/来源/相册）+ 中栏等高网格
// （时间线按日分组、虚拟化、懒加载缩略图）或回收站 + 灯箱浮层（`?asset=<id>` 深链）。三态 + 错误码 UI + 内核未就绪占位。

import type { ReactNode } from "react";
import type { PanelProps } from "../types";
import { GalleryGrid } from "./GalleryGrid";
import { GallerySidebar } from "./GallerySidebar";
import { Lightbox } from "./Lightbox";
import { SelectionBar } from "./SelectionBar";
import { TrashView } from "./TrashView";
import {
  ASSET_SORTS,
  describeGalleryError,
  galleryViewTitle,
  isAssetSort,
  sortLabelKey,
} from "./logic";
import { useGallery, type GalleryController } from "./useGallery";
import css from "./gallery.module.css";

function ActionError({ c }: { c: GalleryController }): ReactNode {
  const desc = describeGalleryError(c.t, c.actionError);
  return (
    <div className={css.errorBar} role="alert" data-testid="gallery-action-error">
      <span className={css.errorTitle}>{desc.title}</span>
      {desc.code !== "" ? (
        <code className={css.errorCode} data-testid="gallery-action-error-code">
          {desc.code}
        </code>
      ) : null}
      {desc.detail !== "" ? <span className={css.errorDetail}>{desc.detail}</span> : null}
      <button
        type="button"
        className={css.iconButton}
        data-testid="gallery-action-error-dismiss"
        aria-label={c.t("panels.gallery.actionError.dismiss")}
        onClick={c.clearActionError}
      >
        ×
      </button>
    </div>
  );
}

function GalleryToolbar({ c }: { c: GalleryController }): ReactNode {
  const { t } = c;
  return (
    <div className={css.toolbar} data-testid="gallery-toolbar">
      <form
        className={css.searchForm}
        onSubmit={(e) => {
          e.preventDefault();
          c.submitSearch();
        }}
      >
        <input
          className={css.searchInput}
          type="text"
          placeholder={t("panels.gallery.search.placeholder")}
          aria-label={t("panels.gallery.search.label")}
          data-testid="gallery-search-input"
          value={c.searchText}
          onChange={(e) => {
            c.setSearchText(e.target.value);
          }}
        />
        <button type="submit" className={css.button} data-testid="gallery-search-submit">
          {t("panels.gallery.search.submit")}
        </button>
        {c.searchText !== "" || c.appliedSearch !== "" ? (
          <button
            type="button"
            className={css.button}
            data-testid="gallery-search-clear"
            onClick={c.clearSearch}
          >
            {t("panels.gallery.search.clear")}
          </button>
        ) : null}
      </form>
      <label className={css.sortField}>
        <span className={css.label}>{t("panels.gallery.sort.label")}</span>
        <select
          className={css.select}
          data-testid="gallery-sort"
          value={c.sort}
          onChange={(e) => {
            if (isAssetSort(e.target.value)) c.setSort(e.target.value);
          }}
        >
          {ASSET_SORTS.map((sort) => (
            <option key={sort} value={sort}>
              {t(sortLabelKey(sort))}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className={css.buttonPrimary}
        data-testid="gallery-import"
        disabled={c.importing}
        onClick={c.importImage}
      >
        {c.importing ? t("panels.gallery.importing") : t("panels.gallery.import")}
      </button>
      <button
        type="button"
        className={css.button}
        data-testid="gallery-refresh"
        onClick={c.refresh}
      >
        {t("panels.gallery.refresh")}
      </button>
    </div>
  );
}

/** 顶栏搜索/排序（回收站视图仍保留，便于返回后条件仍在；回收站列表本身不受影响）。 */
export function GalleryPanel(props: PanelProps): ReactNode {
  const c = useGallery(props);
  const { t } = c;
  const isTrash = c.view.kind === "trash";

  return (
    <section
      className={css.root}
      data-testid="panel-gallery"
      data-panel-id="gallery"
      data-kernel-state={c.kernelState}
    >
      <header className={css.header}>
        <div className={css.headerTitles}>
          <h1 className={css.title}>{t("panels.gallery.title")}</h1>
          <span className={css.subtitle}>{t("panels.gallery.subtitle")}</span>
        </div>
        {c.kernelState === "degraded" ? (
          <span className={css.warnChip} data-testid="gallery-kernel-degraded" role="status">
            {t("panels.gallery.kernel.degraded")}
          </span>
        ) : null}
      </header>

      {!c.kernelUsable ? (
        <div className={css.stateBox} data-testid="gallery-degraded" role="status">
          <h2 className={css.stateTitle}>
            {c.kernelState === "down"
              ? t("panels.gallery.kernel.down")
              : t("panels.gallery.kernel.connecting")}
          </h2>
          <p className={css.hint}>{t("panels.gallery.kernel.retryHint")}</p>
          <button
            type="button"
            className={css.button}
            data-testid="gallery-retry-kernel"
            onClick={c.retryBoot}
          >
            {t("panels.gallery.kernel.retry")}
          </button>
        </div>
      ) : c.boot.state === "loading" ? (
        <div className={css.stateBox} data-testid="gallery-loading" role="status" aria-busy="true">
          <p className={css.hint}>{t("panels.gallery.boot.loading")}</p>
        </div>
      ) : c.boot.state === "error" ? (
        <div className={css.stateBox} data-testid="gallery-boot-error" role="alert">
          <h2 className={css.stateTitle}>{t("panels.gallery.err.loadFailed")}</h2>
          {c.boot.error !== null && c.boot.error.code !== "" ? (
            <code className={css.errorCode} data-testid="gallery-boot-error-code">
              {c.boot.error.code}
            </code>
          ) : null}
          {c.boot.error !== null && c.boot.error.message !== "" ? (
            <p className={css.errorDetail}>{c.boot.error.message}</p>
          ) : null}
          <button
            type="button"
            className={css.button}
            data-testid="gallery-boot-retry"
            onClick={c.retryBoot}
          >
            {t("panels.gallery.boot.retry")}
          </button>
        </div>
      ) : (
        <div className={css.main}>
          <GalleryToolbar c={c} />
          <SelectionBar c={c} />
          {c.actionError !== null ? <ActionError c={c} /> : null}
          {c.notice !== null ? (
            <div className={css.notice} role="status" data-testid="gallery-notice">
              {c.notice}
            </div>
          ) : null}
          <div className={css.body}>
            <GallerySidebar c={c} />
            <main className={css.content}>
              <div className={css.contentBar}>
                <h2 className={css.viewTitle} data-testid="gallery-view-title">
                  {galleryViewTitle(c.view, c.albums, t)}
                </h2>
                {!isTrash && c.assetsState.state === "ready" ? (
                  <span className={css.hint} data-testid="gallery-total">
                    {t("panels.gallery.total", { n: c.total })}
                  </span>
                ) : null}
                {!isTrash && c.assets.length > 0 ? (
                  <button
                    type="button"
                    className={css.button}
                    data-testid="selection-select-all"
                    onClick={c.selectAllVisible}
                  >
                    {t("panels.gallery.selectAll")}
                  </button>
                ) : null}
              </div>

              {isTrash ? (
                <TrashView c={c} />
              ) : c.assetsState.state === "loading" ? (
                <div
                  className={css.stateBox}
                  data-testid="gallery-assets-loading"
                  role="status"
                  aria-busy="true"
                >
                  <p className={css.hint}>{t("panels.gallery.assets.loading")}</p>
                </div>
              ) : c.assetsState.state === "error" ? (
                <div className={css.stateBox} data-testid="gallery-assets-error" role="alert">
                  <h2 className={css.stateTitle}>{t("panels.gallery.err.listFailed")}</h2>
                  {c.assetsState.error !== null && c.assetsState.error.code !== "" ? (
                    <code className={css.errorCode} data-testid="gallery-assets-error-code">
                      {c.assetsState.error.code}
                    </code>
                  ) : null}
                  {c.assetsState.error !== null && c.assetsState.error.message !== "" ? (
                    <p className={css.errorDetail}>{c.assetsState.error.message}</p>
                  ) : null}
                  <button
                    type="button"
                    className={css.button}
                    data-testid="gallery-assets-retry"
                    onClick={c.refresh}
                  >
                    {t("panels.gallery.boot.retry")}
                  </button>
                </div>
              ) : (
                <GalleryGrid c={c} />
              )}
            </main>
          </div>
          {c.activeId !== null ? (
            <Lightbox key={c.activeId} c={c} navigate={props.navigate} />
          ) : null}
        </div>
      )}
    </section>
  );
}

export default GalleryPanel;
