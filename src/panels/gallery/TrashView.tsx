// panels/gallery/TrashView.tsx — 回收站视图（W9-B）：列出已移入回收站的资产 → 恢复 / 彻底删除 / 清空回收站。

import type { ReactNode } from "react";
import { assetThumbUrl, formatDateTime } from "./logic";
import type { GalleryController } from "./useGallery";
import css from "./gallery.module.css";

export interface TrashViewProps {
  c: GalleryController;
}

export function TrashView({ c }: TrashViewProps): ReactNode {
  const { t } = c;
  const state = c.trashState;

  if (state.state === "loading" || state.state === "idle") {
    return (
      <div className={css.stateBox} data-testid="trash-loading" role="status" aria-busy="true">
        <p className={css.hint}>{t("panels.gallery.trash.loading")}</p>
      </div>
    );
  }

  if (state.state === "error") {
    return (
      <div className={css.stateBox} data-testid="trash-error" role="alert">
        <h2 className={css.stateTitle}>{t("panels.gallery.trash.loadFailed")}</h2>
        {state.error !== null && state.error.code !== "" ? (
          <code className={css.errorCode} data-testid="trash-error-code">
            {state.error.code}
          </code>
        ) : null}
        {state.error !== null && state.error.message !== "" ? (
          <p className={css.errorDetail}>{state.error.message}</p>
        ) : null}
        <button
          type="button"
          className={css.button}
          data-testid="trash-retry"
          onClick={c.retryTrash}
        >
          {t("panels.gallery.boot.retry")}
        </button>
      </div>
    );
  }

  return (
    <div className={css.trash} data-testid="trash-view">
      <div className={css.trashBar}>
        <span className={css.hint} data-testid="trash-count">
          {t("panels.gallery.trash.count", { n: state.entries.length })}
        </span>
        <button
          type="button"
          className={css.buttonDanger}
          data-testid="trash-purge-all"
          disabled={state.entries.length === 0}
          onClick={() => {
            c.purgeTrash(null);
          }}
        >
          {t("panels.gallery.trash.purgeAll")}
        </button>
      </div>
      {state.entries.length === 0 ? (
        <div className={css.emptyBox} data-testid="trash-empty">
          <p className={css.emptyTitle}>{t("panels.gallery.trash.empty")}</p>
          <p className={css.hint}>{t("panels.gallery.trash.emptyHint")}</p>
        </div>
      ) : (
        <ul className={css.trashList}>
          {state.entries.map((entry) => {
            const thumb = entry.asset !== null ? assetThumbUrl(entry.asset) : null;
            return (
              <li
                key={entry.assetId}
                className={css.trashItem}
                data-testid={`trash-item-${entry.assetId}`}
              >
                {thumb !== null ? (
                  <img
                    className={css.trashThumb}
                    src={thumb}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <span className={css.trashThumbMissing} aria-hidden="true">
                    ×
                  </span>
                )}
                <div className={css.trashMeta}>
                  <span className={css.trashId}>{entry.asset?.caption ?? entry.assetId}</span>
                  <span className={css.hint}>
                    {t("panels.gallery.trash.deletedAt", {
                      at: formatDateTime(entry.deletedAt) || "—",
                    })}
                  </span>
                </div>
                <button
                  type="button"
                  className={css.button}
                  data-testid={`trash-restore-${entry.assetId}`}
                  onClick={() => {
                    c.restoreTrash([entry.assetId]);
                  }}
                >
                  {t("panels.gallery.trash.restore")}
                </button>
                <button
                  type="button"
                  className={css.buttonDanger}
                  data-testid={`trash-purge-${entry.assetId}`}
                  onClick={() => {
                    c.purgeTrash([entry.assetId]);
                  }}
                >
                  {t("panels.gallery.trash.purge")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
