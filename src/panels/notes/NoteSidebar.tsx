// panels/notes/NoteSidebar.tsx — 笔记面板左栏：文件夹树 + 标签 + 置顶/收藏筛选 + 虚拟化笔记列表（含搜索态）。
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { EmptyState, LoadingState, VirtualList } from "@/ui/kit";
import type { NotesT } from "./i18n";
import type { FolderNode, NoteFilter, NoteSummary, SearchHit } from "./types";
import { formatRelativeTime } from "./logic";
import { ErrorBanner } from "./ErrorBanner";
import css from "./notes.module.css";

export interface SearchMeta {
  total: number;
  tookMs: number;
}

export interface NoteSidebarProps {
  t: NotesT;
  filter: NoteFilter;
  onSelectFilter: (filter: NoteFilter) => void;
  folderTree: FolderNode[];
  tagCounts: { tag: string; count: number }[];
  notes: NoteSummary[];
  listStatus: "loading" | "ready" | "error";
  listError: unknown;
  onRetryList: () => void;
  query: string;
  onQueryChange: (q: string) => void;
  searchActive: boolean;
  searchResults: SearchHit[];
  searchMeta: SearchMeta | null;
  searchStatus: "idle" | "loading" | "ready" | "error";
  searchError: unknown;
  selectedId: string | null;
  onSelectNote: (id: string) => void;
  onToggleMeta: (id: string, field: "pinned" | "favorite", next: boolean) => void;
  onCreateNote: () => void;
  creating: boolean;
  onCreateFolder: (name: string) => Promise<boolean>;
  onDeleteFolder: (id: string) => void;
}

export function NoteSidebar(props: NoteSidebarProps): ReactNode {
  const {
    t,
    filter,
    onSelectFilter,
    folderTree,
    tagCounts,
    notes,
    listStatus,
    listError,
    onRetryList,
    query,
    onQueryChange,
    searchActive,
    searchResults,
    searchMeta,
    searchStatus,
    searchError,
    selectedId,
    onSelectNote,
    onToggleMeta,
    onCreateNote,
    creating,
    onCreateFolder,
    onDeleteFolder,
  } = props;

  const [folderFormOpen, setFolderFormOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [confirmFolderId, setConfirmFolderId] = useState<string | null>(null);

  const isTopFilter =
    filter.kind === "all" || filter.kind === "pinned" || filter.kind === "favorite";

  const submitFolder = async (): Promise<void> => {
    const name = folderName.trim();
    if (name === "" || creatingFolder) return;
    setCreatingFolder(true);
    try {
      const ok = await onCreateFolder(name);
      if (ok) {
        setFolderName("");
        setFolderFormOpen(false);
      }
    } finally {
      setCreatingFolder(false);
    }
  };

  const renderSearchRow = (hit: SearchHit): ReactNode => (
    <button
      type="button"
      className={clsx(css.noteRow, css.searchRow, selectedId === hit.id && css.noteRowActive)}
      data-testid={`note-search-row-${hit.id}`}
      data-selected={selectedId === hit.id ? "true" : "false"}
      onClick={() => onSelectNote(hit.id)}
    >
      <span className={css.noteRowTitle}>{hit.title}</span>
      <span className={css.noteRowExcerpt}>{hit.snippet}</span>
      <span className={css.noteRowMeta}>
        {hit.tags.slice(0, 3).map((tag) => (
          <span key={tag} className={css.tagMini}>
            #{tag}
          </span>
        ))}
        <span>{formatRelativeTime(hit.updatedAt)}</span>
      </span>
    </button>
  );

  const renderNoteRow = (n: NoteSummary): ReactNode => (
    <div className={clsx(css.noteRowWrap, selectedId === n.id && css.noteRowWrapActive)}>
      <button
        type="button"
        className={clsx(css.noteRow, selectedId === n.id && css.noteRowActive)}
        data-testid={`note-row-${n.id}`}
        data-selected={selectedId === n.id ? "true" : "false"}
        aria-current={selectedId === n.id ? "true" : undefined}
        onClick={() => onSelectNote(n.id)}
      >
        <span className={css.noteRowTitle}>{n.title || t("panel.notes.untitled")}</span>
        <span className={css.noteRowExcerpt}>{n.excerpt}</span>
        <span className={css.noteRowMeta}>
          {n.pinned && <span className={css.badge}>{t("panel.notes.row.pinned")}</span>}
          {n.favorite && (
            <span className={css.badgeStar} aria-label={t("panel.notes.row.favorite")}>
              ★
            </span>
          )}
          {n.tags.slice(0, 2).map((tag) => (
            <span key={tag} className={css.tagMini}>
              #{tag}
            </span>
          ))}
          <span className={css.noteRowTime}>{formatRelativeTime(n.updatedAt)}</span>
        </span>
      </button>
      <div className={css.noteRowActions}>
        <button
          type="button"
          className={clsx(css.iconButton, n.pinned && css.iconButtonOn)}
          data-testid={`note-row-pin-${n.id}`}
          aria-label={t(n.pinned ? "panel.notes.row.unpin" : "panel.notes.row.pin")}
          aria-pressed={n.pinned}
          title={t(n.pinned ? "panel.notes.row.unpin" : "panel.notes.row.pin")}
          onClick={() => onToggleMeta(n.id, "pinned", !n.pinned)}
        >
          {t(n.pinned ? "panel.notes.row.unpinShort" : "panel.notes.row.pinShort")}
        </button>
        <button
          type="button"
          className={clsx(css.iconButton, n.favorite && css.iconButtonOn)}
          data-testid={`note-row-fav-${n.id}`}
          aria-label={t(n.favorite ? "panel.notes.row.unfavorite" : "panel.notes.row.favorite")}
          aria-pressed={n.favorite}
          title={t(n.favorite ? "panel.notes.row.unfavorite" : "panel.notes.row.favorite")}
          onClick={() => onToggleMeta(n.id, "favorite", !n.favorite)}
        >
          {n.favorite ? "★" : "☆"}
        </button>
      </div>
    </div>
  );

  const listBody = (): ReactNode => {
    if (searchActive) {
      if (searchStatus === "loading" && searchResults.length === 0) {
        return (
          <LoadingState label={t("panel.notes.search.loading")} testId="notes-search-loading" />
        );
      }
      if (searchStatus === "error") {
        return (
          <ErrorBanner
            error={searchError}
            t={t}
            onRetry={() => onQueryChange(query)}
            testId="notes-search-error"
          />
        );
      }
      if (searchResults.length === 0) {
        return (
          <EmptyState
            title={t("panel.notes.search.empty")}
            description={t("panel.notes.search.emptyDesc")}
            testId="notes-search-empty"
          />
        );
      }
      return (
        <VirtualList
          items={searchResults}
          itemKey={(hit) => hit.id}
          estimateHeight={84}
          height="100%"
          className={clsx(css.noteList)}
          testId="notes-search-list"
          ariaLabel={t("panel.notes.search.resultsLabel")}
          renderItem={renderSearchRow}
        />
      );
    }
    if (listStatus === "error" && notes.length === 0) {
      return (
        <ErrorBanner error={listError} t={t} onRetry={onRetryList} testId="notes-list-error" />
      );
    }
    if (listStatus === "loading" && notes.length === 0) {
      return <LoadingState label={t("panel.notes.loading")} testId="notes-list-loading" />;
    }
    if (notes.length === 0) {
      if (filter.kind === "all") {
        return (
          <EmptyState
            title={t("panel.notes.list.empty.title")}
            description={t("panel.notes.list.empty.desc")}
            testId="notes-empty"
            action={
              <button
                type="button"
                className={css.primaryButton}
                data-testid="notes-empty-create"
                disabled={creating}
                onClick={onCreateNote}
              >
                {t("panel.notes.list.empty.cta")}
              </button>
            }
          />
        );
      }
      return <EmptyState title={t("panel.notes.list.emptyFiltered")} testId="notes-filter-empty" />;
    }
    return (
      <VirtualList
        items={notes}
        itemKey={(n) => n.id}
        estimateHeight={88}
        height="100%"
        className={clsx(css.noteList)}
        testId="notes-list"
        ariaLabel={t("panel.notes.list.label")}
        renderItem={renderNoteRow}
      />
    );
  };

  return (
    <aside
      className={css.sidebar}
      data-testid="notes-sidebar"
      aria-label={t("panel.notes.sidebar.label")}
    >
      <div className={css.sidebarScroll}>
        <section className={css.sideSection} aria-label={t("panel.notes.folders.label")}>
          <div className={css.sideHeadingRow}>
            <h3 className={css.sideHeading}>{t("panel.notes.folders.label")}</h3>
            <button
              type="button"
              className={css.linkButton}
              data-testid="notes-new-folder"
              aria-expanded={folderFormOpen}
              onClick={() => setFolderFormOpen((v) => !v)}
            >
              {t("panel.notes.folders.new")}
            </button>
          </div>
          {folderFormOpen && (
            <form
              className={css.inlineForm}
              onSubmit={(e) => {
                e.preventDefault();
                void submitFolder();
              }}
            >
              <input
                className={css.textInput}
                data-testid="notes-new-folder-input"
                aria-label={t("panel.notes.folders.namePlaceholder")}
                placeholder={t("panel.notes.folders.namePlaceholder")}
                value={folderName}
                onChange={(e) => setFolderName(e.target.value)}
              />
              <button
                type="submit"
                className={css.smallButton}
                data-testid="notes-new-folder-submit"
                disabled={creatingFolder || folderName.trim() === ""}
              >
                {t("panel.notes.folders.create")}
              </button>
            </form>
          )}
          <nav className={css.filterList} aria-label={t("panel.notes.folders.label")}>
            <button
              type="button"
              className={clsx(css.filterItem, filter.kind === "all" && css.filterItemActive)}
              data-testid="notes-filter-all"
              aria-pressed={filter.kind === "all"}
              onClick={() => onSelectFilter({ kind: "all" })}
            >
              {t("panel.notes.folders.all")}
            </button>
            <button
              type="button"
              className={clsx(css.filterItem, filter.kind === "pinned" && css.filterItemActive)}
              data-testid="notes-filter-pinned"
              aria-pressed={filter.kind === "pinned"}
              onClick={() => onSelectFilter({ kind: "pinned" })}
            >
              {t("panel.notes.filter.pinned")}
            </button>
            <button
              type="button"
              className={clsx(css.filterItem, filter.kind === "favorite" && css.filterItemActive)}
              data-testid="notes-filter-favorite"
              aria-pressed={filter.kind === "favorite"}
              onClick={() => onSelectFilter({ kind: "favorite" })}
            >
              {t("panel.notes.filter.favorite")}
            </button>
            {folderTree.map((f) => (
              <div key={f.id} className={css.folderRow}>
                <button
                  type="button"
                  className={clsx(
                    css.filterItem,
                    css.folderButton,
                    filter.kind === "folder" && filter.folderId === f.id && css.filterItemActive
                  )}
                  style={{ paddingLeft: `calc(var(--mc-gap) * ${0.75 + f.depth * 1.5})` }}
                  data-testid={`notes-folder-${f.id}`}
                  aria-pressed={filter.kind === "folder" && filter.folderId === f.id}
                  onClick={() => onSelectFilter({ kind: "folder", folderId: f.id })}
                >
                  {f.name}
                </button>
                <button
                  type="button"
                  className={css.iconButton}
                  data-testid={`notes-folder-delete-${f.id}`}
                  aria-label={t("panel.notes.folders.deleteAria", { name: f.name })}
                  title={t("panel.notes.folders.delete")}
                  onClick={() => setConfirmFolderId((cur) => (cur === f.id ? null : f.id))}
                >
                  ×
                </button>
              </div>
            ))}
            {folderTree.length === 0 && (
              <p className={css.sideEmpty}>{t("panel.notes.folders.empty")}</p>
            )}
          </nav>
          {confirmFolderId !== null && (
            <div className={css.confirmBox} data-testid="notes-folder-confirm">
              <span className={css.confirmText}>
                {t("panel.notes.folders.confirmDelete", {
                  name: folderTree.find((f) => f.id === confirmFolderId)?.name ?? "",
                })}
              </span>
              <div className={css.confirmActions}>
                <button
                  type="button"
                  className={css.dangerButton}
                  data-testid={`notes-folder-delete-confirm-${confirmFolderId}`}
                  onClick={() => {
                    const id = confirmFolderId;
                    setConfirmFolderId(null);
                    onDeleteFolder(id);
                  }}
                >
                  {t("panel.notes.folders.delete")}
                </button>
                <button
                  type="button"
                  className={css.smallButton}
                  data-testid="notes-folder-delete-cancel"
                  onClick={() => setConfirmFolderId(null)}
                >
                  {t("panel.notes.action.cancel")}
                </button>
              </div>
            </div>
          )}
        </section>

        <section className={css.sideSection} aria-label={t("panel.notes.tags.label")}>
          <h3 className={css.sideHeading}>{t("panel.notes.tags.label")}</h3>
          {tagCounts.length === 0 ? (
            <p className={css.sideEmpty}>{t("panel.notes.tags.empty")}</p>
          ) : (
            <div className={css.tagCloud}>
              {tagCounts.map(({ tag, count }) => (
                <button
                  key={tag}
                  type="button"
                  className={clsx(
                    css.tagChip,
                    filter.kind === "tag" && filter.tag === tag && css.tagChipActive
                  )}
                  data-testid={`notes-tag-${tag}`}
                  aria-pressed={filter.kind === "tag" && filter.tag === tag}
                  onClick={() => onSelectFilter({ kind: "tag", tag })}
                >
                  {tag} <span className={css.tagCount}>{count}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className={css.listSection} aria-label={t("panel.notes.list.label")}>
          <div className={css.sideHeadingRow}>
            <h3 className={css.sideHeading}>
              {searchActive ? t("panel.notes.search.heading") : t("panel.notes.list.heading")}
            </h3>
            {searchActive && query.trim() !== "" && (
              <button
                type="button"
                className={css.linkButton}
                data-testid="notes-search-clear"
                onClick={() => onQueryChange("")}
              >
                {t("panel.notes.search.clear")}
              </button>
            )}
          </div>
          {searchActive && searchMeta !== null && (
            <p className={css.searchMeta} data-testid="notes-search-meta">
              {t("panel.notes.search.meta", { total: searchMeta.total, tookMs: searchMeta.tookMs })}
            </p>
          )}
          <div className={css.listBody}>{listBody()}</div>
        </section>
      </div>
      {isTopFilter && selectedId !== null && (
        <p className={css.sideHint} data-testid="notes-sidebar-hint">
          {t("panel.notes.sidebar.hint")}
        </p>
      )}
    </aside>
  );
}
