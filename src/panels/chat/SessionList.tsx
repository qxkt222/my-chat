// panels/chat/SessionList.tsx — 会话列表侧栏：筛选（标题/项目/归档）+ 置顶/归档/重命名/项目归属 + 新建/刷新。
// 数据来自 useChat 的 rows（session 原生 × chat 元数据合并）与 projectNames。
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Archive, ArchiveRestore, Pencil, Pin, PinOff, Plus, RefreshCw } from "lucide-react";
import { Button, Input, Tag } from "@/ui/primitives";
import { ALL_PROJECTS, NO_PROJECT, filterConversationRows, formatTimestamp } from "./logic";
import type { ConversationRow } from "./types";
import type { ChatT } from "./i18n";
import css from "./chat.module.css";

export interface SessionListProps {
  t: ChatT;
  rows: readonly ConversationRow[];
  projectNames: readonly string[];
  activeId: string | null;
  onOpen: (sessionId: string) => void;
  onNew: () => void;
  onRefresh: () => void;
  onTogglePin: (sessionId: string) => void;
  onToggleArchive: (sessionId: string) => void;
  onRename: (sessionId: string, title: string) => Promise<boolean>;
  onSetProject: (sessionId: string, project: string | null) => void;
}

export function SessionList(props: SessionListProps): ReactNode {
  const { t, rows, projectNames, activeId } = props;
  const [query, setQuery] = useState("");
  const [project, setProject] = useState<string>(ALL_PROJECTS);
  const [showArchived, setShowArchived] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");

  const visible = useMemo(
    () => filterConversationRows(rows, { query, project, showArchived }),
    [rows, query, project, showArchived]
  );

  const startRename = (row: ConversationRow): void => {
    setEditingId(row.sessionId);
    setEditTitle(row.title);
  };

  const commitRename = (event: FormEvent<HTMLFormElement>, sessionId: string): void => {
    event.preventDefault();
    const title = editTitle.trim();
    if (title === "") {
      setEditingId(null);
      return;
    }
    void props.onRename(sessionId, title).then((ok) => {
      if (ok) setEditingId(null);
    });
  };

  return (
    <aside
      className={css.sidebar}
      data-testid="chat-sidebar"
      aria-label={t("panel.chat.sidebar.label")}
    >
      <div className={css.sidebarHead}>
        <Button
          variant="primary"
          size="sm"
          icon={<Plus size={14} />}
          onClick={props.onNew}
          data-testid="chat-new-conversation"
          className={css.newBtn}
        >
          {t("panel.chat.newConversation")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={<RefreshCw size={14} />}
          onClick={props.onRefresh}
          aria-label={t("panel.chat.refresh")}
          title={t("panel.chat.refresh")}
          data-testid="chat-refresh"
        />
      </div>

      <div className={css.sidebarFilters}>
        <Input
          icon={null}
          className={css.filterInput ?? ""}
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
          }}
          placeholder={t("panel.chat.sidebar.searchPlaceholder")}
          aria-label={t("panel.chat.sidebar.search")}
          data-testid="chat-conv-filter"
        />
        <div className={css.filterRow}>
          <select
            className={css.select}
            value={project}
            onChange={(e) => {
              setProject(e.currentTarget.value);
            }}
            aria-label={t("panel.chat.sidebar.projectFilter")}
            data-testid="chat-project-filter"
          >
            <option value={ALL_PROJECTS}>{t("panel.chat.sidebar.allProjects")}</option>
            <option value={NO_PROJECT}>{t("panel.chat.sidebar.unassigned")}</option>
            {projectNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <label className={css.checkboxLabel}>
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => {
                setShowArchived(e.currentTarget.checked);
              }}
              data-testid="chat-show-archived"
            />
            <span>{t("panel.chat.sidebar.showArchived")}</span>
          </label>
        </div>
      </div>

      {visible.length === 0 ? (
        <p className={css.sidebarEmpty} data-testid="chat-conv-empty">
          {t("panel.chat.sidebar.empty")}
        </p>
      ) : (
        <ul className={css.convList} data-testid="chat-conv-list">
          {visible.map((row) => {
            const active = row.sessionId === activeId;
            const displayTitle = row.title !== "" ? row.title : t("panel.chat.sidebar.untitled");
            return (
              <li
                key={row.sessionId}
                className={css.convItem}
                data-active={active ? "true" : "false"}
                data-pinned={row.pinned ? "true" : "false"}
                data-archived={row.archived ? "true" : "false"}
                data-testid={`chat-conv-${row.sessionId}`}
              >
                {editingId === row.sessionId ? (
                  <form
                    className={css.renameForm}
                    onSubmit={(e) => {
                      commitRename(e, row.sessionId);
                    }}
                  >
                    <input
                      className={css.renameInput}
                      value={editTitle}
                      onChange={(e) => {
                        setEditTitle(e.currentTarget.value);
                      }}
                      aria-label={t("panel.chat.sidebar.renamePrompt")}
                      data-testid="chat-rename-input"
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      type="submit"
                      data-testid="chat-rename-save"
                    >
                      {t("panel.chat.save")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditingId(null);
                      }}
                      data-testid="chat-rename-cancel"
                    >
                      {t("panel.chat.cancel")}
                    </Button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className={css.convTitleBtn}
                    onClick={() => {
                      props.onOpen(row.sessionId);
                    }}
                    aria-current={active ? "true" : undefined}
                    data-testid={`chat-open-${row.sessionId}`}
                  >
                    <span className={css.convTitle}>{displayTitle}</span>
                    <span className={css.convMeta}>
                      {row.running && (
                        <span
                          className={css.runningDot}
                          data-testid={`chat-running-${row.sessionId}`}
                          title={t("panel.chat.sidebar.running")}
                        />
                      )}
                      {row.pinned && <Tag tone="info">{t("panel.chat.sidebar.pinnedBadge")}</Tag>}
                      {row.archived && (
                        <Tag tone="neutral">{t("panel.chat.sidebar.archivedBadge")}</Tag>
                      )}
                      {row.isLegacy && (
                        <span className={css.legacyBadge} data-testid="chat-legacy-badge">
                          {t("panel.chat.sidebar.legacy")}
                        </span>
                      )}
                      {row.updatedAt > 0 && (
                        <span className={css.convTime}>{formatTimestamp(row.updatedAt)}</span>
                      )}
                    </span>
                  </button>
                )}
                <div
                  className={css.rowActions}
                  role="group"
                  aria-label={t("panel.chat.sidebar.actionsLabel")}
                >
                  <button
                    type="button"
                    className={css.iconBtn}
                    onClick={() => {
                      props.onTogglePin(row.sessionId);
                    }}
                    aria-label={
                      row.pinned ? t("panel.chat.sidebar.unpin") : t("panel.chat.sidebar.pin")
                    }
                    title={row.pinned ? t("panel.chat.sidebar.unpin") : t("panel.chat.sidebar.pin")}
                    data-testid={`chat-pin-${row.sessionId}`}
                  >
                    {row.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                  </button>
                  <button
                    type="button"
                    className={css.iconBtn}
                    onClick={() => {
                      props.onToggleArchive(row.sessionId);
                    }}
                    aria-label={
                      row.archived
                        ? t("panel.chat.sidebar.unarchive")
                        : t("panel.chat.sidebar.archive")
                    }
                    title={
                      row.archived
                        ? t("panel.chat.sidebar.unarchive")
                        : t("panel.chat.sidebar.archive")
                    }
                    data-testid={`chat-archive-${row.sessionId}`}
                  >
                    {row.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                  </button>
                  <button
                    type="button"
                    className={css.iconBtn}
                    onClick={() => {
                      startRename(row);
                    }}
                    aria-label={t("panel.chat.sidebar.rename")}
                    title={t("panel.chat.sidebar.rename")}
                    data-testid={`chat-rename-${row.sessionId}`}
                  >
                    <Pencil size={13} />
                  </button>
                  <select
                    className={css.projectSelect}
                    value={row.project ?? ""}
                    onChange={(e) => {
                      const value = e.currentTarget.value;
                      props.onSetProject(row.sessionId, value === "" ? null : value);
                    }}
                    aria-label={t("panel.chat.sidebar.project")}
                    title={t("panel.chat.sidebar.project")}
                    data-testid={`chat-project-${row.sessionId}`}
                  >
                    <option value="">{t("panel.chat.sidebar.projectNone")}</option>
                    {projectNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className={css.sidebarCount} data-testid="chat-conv-count">
        {t("panel.chat.sidebar.count", { count: visible.length })}
      </p>
    </aside>
  );
}
