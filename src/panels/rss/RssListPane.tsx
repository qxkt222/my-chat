// panels/rss/RssListPane.tsx — 阅读面板中栏：虚拟化条目列表（已读置灰、未读圆点、收藏/稍后读/标签徽标）+ 全部已读 + 三态。
import type { ReactNode } from "react";
import clsx from "clsx";
import { EmptyState, LoadingState, VirtualList } from "@/ui/kit";
import type { RssT } from "./i18n";
import type { RssController } from "./useRss";
import type { FeedItemSummary } from "./types";
import { formatRelativeTime } from "./logic";
import { ErrorBanner } from "./ErrorBanner";
import css from "./rss.module.css";

export interface RssListPaneProps {
  c: RssController;
  t: RssT;
}

export function RssListPane({ c, t }: RssListPaneProps): ReactNode {
  const renderRow = (item: FeedItemSummary): ReactNode => {
    const selected = c.selectedItemId === item.id && c.selectedDigestId === null;
    return (
      <button
        type="button"
        className={clsx(css.itemRow, item.read && css.itemRowRead, selected && css.itemRowActive)}
        data-testid={`rss-item-row-${item.id}`}
        data-read={item.read ? "true" : "false"}
        data-selected={selected ? "true" : "false"}
        aria-current={selected ? "true" : undefined}
        onClick={() => c.selectItem(item.id)}
      >
        <span className={css.itemTitleRow}>
          {!item.read && (
            <span
              className={css.unreadDot}
              aria-label={t("panel.rss.items.unreadDot")}
              data-testid={`rss-item-unread-${item.id}`}
            />
          )}
          <span className={css.itemTitle}>{item.title || t("panel.rss.items.untitled")}</span>
        </span>
        <span className={css.itemMeta}>
          <span className={css.itemFeed}>{item.feedTitle ?? ""}</span>
          <span>{formatRelativeTime(item.publishedAt)}</span>
          {item.author !== null && item.author !== "" && <span>{item.author}</span>}
          {item.starred && (
            <span className={css.itemStar} aria-label={t("panel.rss.items.starredBadge")}>
              ★
            </span>
          )}
          {item.readLater && (
            <span className={css.itemLater} data-testid={`rss-item-later-${item.id}`}>
              {t("panel.rss.items.readLaterBadge")}
            </span>
          )}
          {item.labels.slice(0, 3).map((label) => (
            <span key={label} className={css.itemLabel}>
              #{label}
            </span>
          ))}
        </span>
        {item.summaryText !== "" && <span className={css.itemSummary}>{item.summaryText}</span>}
      </button>
    );
  };

  return (
    <section
      className={css.listPane}
      data-testid="rss-list-pane"
      aria-label={t("panel.rss.items.label")}
    >
      <div className={css.listHead}>
        <span className={css.listCount} data-testid="rss-items-count">
          {t("panel.rss.items.count", { total: c.itemsMeta.total, unread: c.itemsMeta.unread })}
        </span>
        <button
          type="button"
          className={css.smallButton}
          data-testid="rss-mark-all-read"
          disabled={c.busy !== null}
          onClick={() => {
            void c.markAllRead();
          }}
        >
          {t("panel.rss.action.markAllRead")}
        </button>
      </div>
      <div className={css.listBody}>
        {c.listStatus === "error" && c.items.length === 0 ? (
          <ErrorBanner error={c.listError} t={t} onRetry={c.reload} testId="rss-items-error" />
        ) : c.listStatus === "loading" && c.items.length === 0 ? (
          <LoadingState label={t("panel.rss.loading")} testId="rss-items-loading" />
        ) : c.items.length === 0 ? (
          <EmptyState
            title={t("panel.rss.items.empty.title")}
            description={t("panel.rss.items.empty.desc")}
            testId="rss-items-empty"
          />
        ) : (
          <VirtualList
            items={c.items}
            itemKey={(item) => item.id}
            estimateHeight={104}
            height="100%"
            className={clsx(css.itemList)}
            testId="rss-items-list"
            ariaLabel={t("panel.rss.items.label")}
            renderItem={renderRow}
          />
        )}
      </div>
    </section>
  );
}
