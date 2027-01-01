// panels/roleplay/Sidebar.tsx — 角色扮演侧栏：角色会话列表（按角色分组）+ 搜索 + 新对话/新建群聊 + 当前 Persona。
import { useMemo, useState, type ReactNode } from "react";
import type { CharacterCard } from "@/types";
import {
  conversationTitle,
  filterConversations,
  groupConversations,
  isGroupConversation,
} from "./logic";
import type { RoleplayT, TavernConversation } from "./types";
import css from "./roleplay.module.css";

export interface SidebarProps {
  t: RoleplayT;
  cards: readonly CharacterCard[];
  conversations: readonly TavernConversation[];
  activeSessionId: string | null;
  activePersonaName: string | null;
  onSelect: (sessionId: string) => void;
  onNewChat: () => void;
  onNewGroup: () => void;
  onDelete: (sessionId: string) => void;
  onOpenPersona: () => void;
}

export function Sidebar(props: SidebarProps): ReactNode {
  const { t, cards, conversations, activeSessionId } = props;
  const [query, setQuery] = useState("");
  const filtered = useMemo(
    () => filterConversations(conversations, cards, query),
    [conversations, cards, query]
  );
  const groups = useMemo(
    () => groupConversations(filtered, cards, t("panel.roleplay.unknownCharacter")),
    [filtered, cards, t]
  );

  return (
    <aside className={css.sidebar} data-testid="rp-sidebar">
      <div className={css.sidebarHead}>
        <h2 className={css.sidebarTitle}>{t("panel.roleplay.title")}</h2>
        <div className={css.sidebarActions}>
          <button
            type="button"
            className={css.primaryButton}
            data-testid="rp-new-chat"
            onClick={props.onNewChat}
          >
            {t("panel.roleplay.newChat")}
          </button>
          <button
            type="button"
            className={css.toolButton}
            data-testid="rp-new-group"
            onClick={props.onNewGroup}
          >
            {t("panel.roleplay.newGroup")}
          </button>
        </div>
        <input
          className={css.searchInput}
          data-testid="rp-conv-search"
          value={query}
          placeholder={t("panel.roleplay.searchPlaceholder")}
          aria-label={t("panel.roleplay.searchPlaceholder")}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </div>

      <div className={css.convList} data-testid="rp-conv-list">
        {groups.length === 0 && (
          <p className={css.sidebarEmpty} data-testid="rp-conv-empty">
            {conversations.length === 0
              ? t("panel.roleplay.emptyConversations")
              : t("panel.roleplay.noMatch")}
          </p>
        )}
        {groups.map((group) => (
          <section key={group.key} className={css.convGroup} data-testid={`rp-group-${group.key}`}>
            <h4 className={css.convGroupTitle}>{group.title}</h4>
            <ul className={css.convItems}>
              {group.conversations.map((conv) => {
                const active = conv.sessionId === activeSessionId;
                return (
                  <li
                    key={conv.sessionId}
                    className={`${css.convItem} ${active ? css.convItemActive : ""}`}
                  >
                    <button
                      type="button"
                      className={css.convButton}
                      data-testid={`rp-conv-${conv.sessionId}`}
                      aria-current={active ? "true" : undefined}
                      onClick={() => props.onSelect(conv.sessionId)}
                    >
                      <span className={css.convName}>{conversationTitle(conv, cards)}</span>
                      <span className={css.convMeta}>
                        {isGroupConversation(conv)
                          ? t("panel.roleplay.group.badge", { n: conv.groupCharIds.length })
                          : conv.updated_at.slice(0, 10)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className={css.convDelete}
                      data-testid={`rp-conv-delete-${conv.sessionId}`}
                      aria-label={t("panel.roleplay.deleteConversation")}
                      title={t("panel.roleplay.deleteConversation")}
                      onClick={() => props.onDelete(conv.sessionId)}
                    >
                      ✕
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      <div className={css.sidebarFoot}>
        <span className={css.sidebarPersona} data-testid="rp-active-persona">
          {t("panel.roleplay.persona.activeLine", {
            name: props.activePersonaName ?? t("panel.roleplay.persona.none"),
          })}
        </span>
        <button
          type="button"
          className={css.textButton}
          data-testid="rp-sidebar-persona"
          onClick={props.onOpenPersona}
        >
          {t("panel.roleplay.tool.persona")}
        </button>
      </div>
    </aside>
  );
}
