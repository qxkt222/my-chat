// panels/simulate/Sidebar.tsx — 推演侧栏（W8-C）：新建 / 搜索 / 按类型分组的推演会话列表 / 删除入口。
// 会话元数据来自 chat/sim.listConversations（mychat_sim.conversations）；点击切换当前推演并写深链 ?conv=。

import { useMemo, type ReactNode } from "react";
import { Lock, PanelLeftClose, Plus, Search, Trash2 } from "lucide-react";
import { SIM_TYPES, filterSimConversations, groupSimByType } from "./logic";
import type { SimController } from "./useSimulate";
import css from "./simulate.module.css";

export function Sidebar({ c }: { c: SimController }): ReactNode {
  const { t } = c;
  const filtered = useMemo(
    () => filterSimConversations(c.conversations, c.search),
    [c.conversations, c.search]
  );
  const grouped = useMemo(() => groupSimByType(filtered), [filtered]);

  return (
    <aside
      className={css.sidebar}
      data-testid="sim-sidebar"
      aria-label={t("panel.simulate.sidebar.label")}
    >
      <div className={css.sidebarHead}>
        <h2 className={css.sidebarTitle}>{t("panel.simulate.title")}</h2>
        <div className={css.spacer} />
        <button
          type="button"
          className={css.iconButton}
          data-testid="sim-sidebar-collapse"
          title={t("panel.simulate.sidebar.collapse")}
          aria-label={t("panel.simulate.sidebar.collapse")}
          onClick={c.toggleSidebar}
        >
          <PanelLeftClose className={css.iconSm} aria-hidden="true" />
        </button>
      </div>

      <button
        type="button"
        className={css.newButton}
        data-testid="sim-new-button"
        onClick={c.openNewModal}
      >
        <Plus className={css.icon} aria-hidden="true" />
        {t("panel.simulate.sidebar.new")}
      </button>

      <div className={css.searchWrap}>
        <Search className={css.searchIcon} aria-hidden="true" />
        <input
          type="search"
          className={css.searchInput}
          data-testid="sim-search"
          value={c.search}
          onChange={(e) => {
            c.setSearch(e.target.value);
          }}
          placeholder={t("panel.simulate.sidebar.search")}
          aria-label={t("panel.simulate.sidebar.searchLabel")}
        />
      </div>

      <div className={css.convList}>
        {c.conversations.length === 0 && (
          <p className={css.sidebarEmpty} data-testid="sim-sidebar-empty">
            <span className={css.sidebarEmptyTitle}>{t("panel.simulate.sidebar.empty")}</span>
            <span>{t("panel.simulate.sidebar.emptyHint")}</span>
          </p>
        )}
        {c.conversations.length > 0 && filtered.length === 0 && (
          <p className={css.sidebarEmpty} data-testid="sim-search-empty">
            {t("panel.simulate.sidebar.noMatch")}
          </p>
        )}
        {SIM_TYPES.map((type) => {
          const items = grouped[type];
          if (items.length === 0) return null;
          return (
            <section key={type} className={css.group} data-testid={`sim-group-${type}`}>
              <h3 className={css.groupTitle}>
                {t("panel.simulate.sidebar.groupLabel", {
                  type: t(`panel.simulate.type.${type}`),
                  count: items.length,
                })}
              </h3>
              {items.map((conv) => {
                const active = conv.sessionId === c.activeId;
                return (
                  <div
                    key={conv.sessionId}
                    className={css.convRow}
                    data-active={active ? "true" : "false"}
                  >
                    <button
                      type="button"
                      className={css.convButton}
                      data-testid={`sim-conv-${conv.sessionId}`}
                      aria-current={active ? "true" : undefined}
                      title={conv.setup !== "" ? conv.setup : conv.title}
                      onClick={() => {
                        c.selectConversation(conv.sessionId);
                      }}
                    >
                      <span className={css.convTitle}>{conv.title}</span>
                      {conv.archived && (
                        <Lock
                          className={css.convLock}
                          aria-label={t("panel.simulate.archivedTag")}
                        />
                      )}
                      {conv.timeLabel !== "" && (
                        <span className={css.convTime}>{conv.timeLabel}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      className={css.convDelete}
                      data-testid={`sim-delete-${conv.sessionId}`}
                      title={t("panel.simulate.action.delete")}
                      aria-label={`${t("panel.simulate.action.delete")} ${conv.title}`}
                      onClick={() => {
                        c.requestDelete(conv);
                      }}
                    >
                      <Trash2 className={css.iconSm} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </aside>
  );
}
