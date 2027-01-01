// panels/rss/RssSidebar.tsx — 阅读面板左栏：智能列表（全部/未读/收藏/稍后读）+ 标签 + 订阅源（未读数/错误/添加/刷新/删除）
// + OPML 导入导出 + 今日摘要列表。
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import type { RssT } from "./i18n";
import type { RssController } from "./useRss";
import css from "./rss.module.css";

export interface RssSidebarProps {
  c: RssController;
  t: RssT;
}

const SMART_FILTERS: readonly { kind: "all" | "unread" | "starred" | "readLater"; key: string }[] =
  [
    { kind: "all", key: "all" },
    { kind: "unread", key: "unread" },
    { kind: "starred", key: "starred" },
    { kind: "readLater", key: "readLater" },
  ];

export function RssSidebar({ c, t }: RssSidebarProps): ReactNode {
  const [addUrl, setAddUrl] = useState("");
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const labels = c.stats?.labels ?? [];
  const counts: Record<string, number | undefined> = {
    all: c.stats?.items,
    unread: c.stats?.unread,
    starred: c.stats?.starred,
    readLater: c.stats?.readLater,
  };

  const submitAdd = async (): Promise<void> => {
    const ok = await c.addFeed(addUrl);
    if (ok) setAddUrl("");
  };

  return (
    <aside
      className={css.sidebar}
      data-testid="rss-sidebar"
      aria-label={t("panel.rss.sidebar.label")}
    >
      <div className={css.sideScroll}>
        <section className={css.sideSection} aria-label={t("panel.rss.filter.label")}>
          <h3 className={css.sideHeading}>{t("panel.rss.filter.label")}</h3>
          <nav className={css.filterList} aria-label={t("panel.rss.filter.label")}>
            {SMART_FILTERS.map(({ kind, key }) => {
              const active = c.filter.kind === kind;
              const count = counts[key];
              return (
                <button
                  key={kind}
                  type="button"
                  className={clsx(css.filterItem, active && css.filterItemActive)}
                  data-testid={`rss-filter-${key}`}
                  aria-pressed={active}
                  onClick={() => c.changeFilter({ kind })}
                >
                  <span className={css.filterLabel}>{t(`panel.rss.filter.${key}`)}</span>
                  {count !== undefined && (
                    <span className={css.filterCount} data-testid={`rss-filter-count-${key}`}>
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </section>

        {labels.length > 0 && (
          <section className={css.sideSection} aria-label={t("panel.rss.labels.label")}>
            <h3 className={css.sideHeading}>{t("panel.rss.labels.label")}</h3>
            <div className={css.tagCloud}>
              {labels.map(({ label, count }) => {
                const active = c.filter.kind === "label" && c.filter.label === label;
                return (
                  <button
                    key={label}
                    type="button"
                    className={clsx(css.tagChip, active && css.tagChipActive)}
                    data-testid={`rss-label-${label}`}
                    aria-pressed={active}
                    onClick={() => c.changeFilter({ kind: "label", label })}
                  >
                    {label} <span className={css.tagCount}>{count}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <section className={css.sideSection} aria-label={t("panel.rss.feeds.label")}>
          <div className={css.sideHeadingRow}>
            <h3 className={css.sideHeading}>{t("panel.rss.feeds.label")}</h3>
            <div className={css.inlineActions}>
              <button
                type="button"
                className={css.linkButton}
                data-testid="rss-opml-import"
                disabled={c.busy !== null}
                onClick={() => {
                  void c.importOpml();
                }}
              >
                {t("panel.rss.opml.import")}
              </button>
              <button
                type="button"
                className={css.linkButton}
                data-testid="rss-opml-export"
                disabled={c.busy !== null}
                onClick={() => {
                  void c.exportOpml();
                }}
              >
                {t("panel.rss.opml.export")}
              </button>
            </div>
          </div>
          <form
            className={css.inlineForm}
            onSubmit={(e) => {
              e.preventDefault();
              void submitAdd();
            }}
          >
            <input
              className={css.textInput}
              data-testid="rss-add-feed-input"
              aria-label={t("panel.rss.feed.urlLabel")}
              placeholder={t("panel.rss.feed.urlPlaceholder")}
              value={addUrl}
              onChange={(e) => setAddUrl(e.target.value)}
            />
            <button
              type="submit"
              className={css.smallButton}
              data-testid="rss-add-feed"
              disabled={c.busy !== null || addUrl.trim() === ""}
            >
              {t("panel.rss.feed.add")}
            </button>
          </form>
          {c.feeds.length === 0 ? (
            <p className={css.sideEmpty} data-testid="rss-feeds-empty">
              {t("panel.rss.feeds.empty")}
            </p>
          ) : (
            <nav className={css.feedList} aria-label={t("panel.rss.feeds.label")}>
              {c.feeds.map((feed) => {
                const active = c.filter.kind === "feed" && c.filter.feedId === feed.id;
                return (
                  <div key={feed.id} className={css.feedBlock}>
                    <div className={clsx(css.feedRow, active && css.feedRowActive)}>
                      <button
                        type="button"
                        className={css.feedMain}
                        data-testid={`rss-feed-${feed.id}`}
                        aria-pressed={active}
                        title={feed.url}
                        onClick={() => c.changeFilter({ kind: "feed", feedId: feed.id })}
                      >
                        <span className={css.feedTitle}>{feed.title || feed.url}</span>
                        {feed.unreadCount > 0 && (
                          <span
                            className={css.feedUnread}
                            data-testid={`rss-feed-unread-${feed.id}`}
                          >
                            {feed.unreadCount}
                          </span>
                        )}
                        {feed.lastError !== null && feed.lastError !== "" && (
                          <span className={css.feedErrorBadge} aria-hidden="true">
                            !
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        className={css.iconButton}
                        data-testid={`rss-feed-refresh-${feed.id}`}
                        aria-label={t("panel.rss.feed.refreshOne", { title: feed.title })}
                        title={t("panel.rss.feed.refreshOne", { title: feed.title })}
                        disabled={c.busy !== null}
                        onClick={() => c.refreshFeed(feed.id)}
                      >
                        ↻
                      </button>
                      <button
                        type="button"
                        className={css.iconButton}
                        data-testid={`rss-feed-remove-${feed.id}`}
                        aria-label={t("panel.rss.feed.removeAria", { title: feed.title })}
                        title={t("panel.rss.feed.remove")}
                        disabled={c.busy !== null}
                        onClick={() =>
                          setConfirmRemoveId((cur) => (cur === feed.id ? null : feed.id))
                        }
                      >
                        ×
                      </button>
                    </div>
                    {feed.lastError !== null && feed.lastError !== "" && (
                      <p
                        className={css.feedErrorText}
                        data-testid={`rss-feed-lasterror-${feed.id}`}
                      >
                        {t("panel.rss.feed.lastError", { error: feed.lastError })}
                      </p>
                    )}
                    {confirmRemoveId === feed.id && (
                      <div
                        className={css.confirmBox}
                        data-testid={`rss-feed-remove-box-${feed.id}`}
                      >
                        <span className={css.confirmText}>
                          {t("panel.rss.feed.confirmRemove", { title: feed.title })}
                        </span>
                        <div className={css.confirmActions}>
                          <button
                            type="button"
                            className={css.dangerButton}
                            data-testid={`rss-feed-remove-confirm-${feed.id}`}
                            onClick={() => {
                              setConfirmRemoveId(null);
                              void c.removeFeed(feed.id);
                            }}
                          >
                            {t("panel.rss.feed.remove")}
                          </button>
                          <button
                            type="button"
                            className={css.smallButton}
                            data-testid={`rss-feed-remove-cancel-${feed.id}`}
                            onClick={() => setConfirmRemoveId(null)}
                          >
                            {t("panel.rss.action.cancel")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </nav>
          )}
        </section>

        <section className={css.sideSection} aria-label={t("panel.rss.digests.label")}>
          <h3 className={css.sideHeading}>{t("panel.rss.digests.label")}</h3>
          {c.digests.length === 0 ? (
            <p className={css.sideEmpty} data-testid="rss-digests-empty">
              {t("panel.rss.digests.empty")}
            </p>
          ) : (
            <ul className={css.digestList} data-testid="rss-digests-list">
              {c.digests.map((d) => (
                <li key={d.id} className={css.digestItem}>
                  <button
                    type="button"
                    className={clsx(
                      css.digestMain,
                      c.selectedDigestId === d.id && css.digestActive
                    )}
                    data-testid={`rss-digest-item-${d.id}`}
                    aria-pressed={c.selectedDigestId === d.id}
                    onClick={() => {
                      void c.openDigest(d.id);
                    }}
                  >
                    <span className={css.digestTitle}>{d.title}</span>
                    <span className={css.digestMeta}>
                      {t("panel.rss.digests.meta", {
                        count: d.itemCount,
                        mode: d.aiUsed
                          ? t("panel.rss.digests.aiBadge")
                          : t("panel.rss.digests.deterministic"),
                      })}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={css.iconButton}
                    data-testid={`rss-digest-delete-${d.id}`}
                    aria-label={t("panel.rss.digests.delete")}
                    title={t("panel.rss.digests.delete")}
                    onClick={() => {
                      void c.deleteDigest(d.id);
                    }}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </aside>
  );
}
