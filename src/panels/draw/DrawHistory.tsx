// panels/draw/DrawHistory.tsx — 历史区（W7-D）：数据来自 `gallery/drawHistory`（W6-E：已合并
// `mychat_draw.history` 旧记录与图库 `source:'draw'` 资产）；点击条目回填提示词与生成参数（继续编辑）。

import type { ReactNode } from "react";
import type { DrawController } from "./useDraw";
import { describeDrawError } from "./i18n";
import { formatTimestamp, historyThumbRel, mediaUrl } from "./logic";
import css from "./draw.module.css";

function HistoryThumb({ c, index }: { c: DrawController; index: number }): ReactNode {
  const item = c.history.items[index];
  if (item === undefined) return null;
  const src = mediaUrl(historyThumbRel(item));
  if (src === null) {
    return (
      <div className={css.historyThumbMissing} aria-hidden="true">
        {c.t("panels.draw.history.noImage")}
      </div>
    );
  }
  return (
    <img
      className={css.historyThumb}
      data-testid={`draw-history-thumb-${index}`}
      src={src}
      alt=""
      loading="lazy"
    />
  );
}

export function DrawHistory({ c }: { c: DrawController }): ReactNode {
  const h = c.history;
  const ready = h.state === "ready";
  return (
    <section
      className={css.historyPane}
      data-testid="draw-history"
      aria-label={c.t("panels.draw.history.title")}
    >
      <div className={css.historyHeader}>
        <h2 className={css.resultTitle}>{c.t("panels.draw.history.title")}</h2>
        <span className={css.badge} data-testid="draw-history-count">
          {c.t("panels.draw.history.count", { total: h.total })}
        </span>
        <div className={css.spacer} />
        <button
          type="button"
          className={css.buttonGhost}
          data-testid="draw-history-refresh"
          disabled={h.state === "loading" || !c.kernelUsable}
          onClick={c.refreshHistory}
        >
          {c.t("panels.draw.history.refresh")}
        </button>
      </div>

      {h.state === "error" ? (
        <div className={css.historyError} role="alert" data-testid="draw-history-error">
          <span>
            {c.t("panels.draw.history.error")}
            {h.error !== null ? `: ${describeDrawError(c.t, h.error).title}` : ""}
          </span>
          <button
            type="button"
            className={css.button}
            data-testid="draw-history-retry"
            onClick={c.refreshHistory}
          >
            {c.t("panels.draw.history.retry")}
          </button>
        </div>
      ) : null}

      {ready && h.items.length === 0 ? (
        <p className={css.historyEmpty} data-testid="draw-history-empty">
          {c.t("panels.draw.history.empty")}
        </p>
      ) : null}

      {h.state === "loading" && h.items.length === 0 ? (
        <p className={css.historyEmpty} data-testid="draw-history-loading" role="status">
          {c.t("panels.draw.boot.loading")}
        </p>
      ) : null}

      {h.items.length > 0 ? (
        <ul className={css.historyList}>
          {h.items.map((item, i) => (
            <li key={item.id} className={css.historyItem} data-testid={`draw-history-item-${i}`}>
              <HistoryThumb c={c} index={i} />
              <button
                type="button"
                className={css.historyPrompt}
                data-testid={`draw-history-continue-${i}`}
                title={c.t("panels.draw.history.continue")}
                onClick={() => {
                  c.continueFromHistory(item);
                }}
              >
                {item.prompt !== "" ? item.prompt : item.id}
              </button>
              <span
                className={item.origin === "legacy" ? css.originLegacy : css.originGallery}
                data-testid={`draw-history-origin-${i}`}
              >
                {item.origin === "legacy"
                  ? c.t("panels.draw.history.originLegacy")
                  : c.t("panels.draw.history.originGallery")}
              </span>
              <span className={css.historyTime}>{formatTimestamp(item.createdAt)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
