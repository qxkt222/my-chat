// panels/lorebook/index.tsx — 世界书面板（PanelModule.default；0.6.0 W7-B 真实实现，替换 W3-C 占位）。
//
// 左侧书列表（主世界书 + 独立世界书，独立书可启停/重命名/删除）+ 右侧条目列表（搜索、启停、编辑、
// 上移/下移、删除）+ 条目编辑弹窗 + 导入（酒馆 JSON / 角色卡内嵌 / 角色卡 JSON）/ 导出 JSON。
// 数据经内核 `chat` ns 的 tavern.*Lorebook / getGlobal / patchGlobal（@/panels/lorebook/data.ts）。
// 三态：loading / error（+重试+kernel:ready 自动重拉）/ ready。

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { BookOpen, Download, Pencil, Plus, Trash2, Upload } from "lucide-react";
import type { CharacterBook, LoreEntry } from "@/types";
import { Button, Input, SearchField, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import { uiServices } from "@/shell/ui-services";
import type { PanelProps } from "../types";
import { EntryEditor } from "./EntryEditor";
import {
  MAIN_BOOK_ID,
  createLorebooksClient,
  emptyLorebook,
  parseLorebookImport,
  type LorebookRecord,
} from "./data";
import { makeLorebookT, type LorebookTranslate } from "./i18n";
import css from "./LorebookPanel.module.css";

type LoadState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready" };

type EditorState = { mode: "new" } | { mode: "edit"; index: number };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function entryMatches(entry: LoreEntry, q: string): boolean {
  if (q === "") return true;
  return (
    entry.keys.some((k) => k.toLowerCase().includes(q)) || entry.content.toLowerCase().includes(q)
  );
}

export default function LorebookPanel(props: PanelProps): ReactNode {
  const { host, kernel, i18n, events } = props;
  const t = useMemo<LorebookTranslate>(() => makeLorebookT(i18n), [i18n]);
  const [client] = useState(() => createLorebooksClient({ kernel, host: { fs: host.fs } }));

  const [status, setStatus] = useState<LoadState>({ kind: "loading" });
  const [books, setBooks] = useState<LorebookRecord[]>([]);
  const [globalBook, setGlobalBook] = useState<CharacterBook>({ entries: [] });
  const [enabledIds, setEnabledIds] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string>(MAIN_BOOK_ID);
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [newBookOpen, setNewBookOpen] = useState(false);
  const [newBookName, setNewBookName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameText, setRenameText] = useState("");
  const [importing, setImporting] = useState(false);

  // 不在开头同步 setState（react-hooks/set-state-in-effect）：首跑初始态即 loading；
  // 「重试」在事件处理器里显式置 loading。
  const reload = useCallback(async (): Promise<void> => {
    try {
      const [list, global] = await Promise.all([client.list(), client.getGlobal()]);
      setBooks(list);
      setGlobalBook(global.globalLorebook);
      setEnabledIds(global.enabledLorebookIds);
      setStatus({ kind: "ready" });
    } catch (err) {
      setStatus({ kind: "error", message: errorMessage(err) });
    }
  }, [client]);

  const retry = useCallback((): void => {
    setStatus({ kind: "loading" });
    void reload();
  }, [reload]);

  // 首跑：直接发起请求并在回调里落状态（react-hooks/set-state-in-effect 认可的回调路径）。
  useEffect(() => {
    let alive = true;
    void Promise.all([client.list(), client.getGlobal()]).then(
      ([list, global]) => {
        if (!alive) return;
        setBooks(list);
        setGlobalBook(global.globalLorebook);
        setEnabledIds(global.enabledLorebookIds);
        setStatus({ kind: "ready" });
      },
      (err: unknown) => {
        if (alive) setStatus({ kind: "error", message: errorMessage(err) });
      }
    );
    return () => {
      alive = false;
    };
  }, [client]);

  useEffect(() => {
    return events.on("kernel:ready", () => {
      void reload();
    });
  }, [events, reload]);

  const toast = useCallback((kind: "success" | "error" | "info", message: string): void => {
    uiServices.toast(kind, message);
  }, []);

  // 当前书已不存在（被删/外部变更）时直接派生为主世界书（不再用 effect 回写 state）。
  const rawIsMain = activeId === MAIN_BOOK_ID;
  const activeRecord = rawIsMain ? undefined : books.find((b) => b.id === activeId);
  const isMain = rawIsMain || (status.kind === "ready" && activeRecord === undefined);
  const currentId = isMain ? MAIN_BOOK_ID : activeId;
  const activeBook: CharacterBook | undefined = isMain ? globalBook : activeRecord;
  const activeName = isMain
    ? (globalBook.name ?? t("lore.main"))
    : (activeRecord?.name ?? t("lorebook.panel.untitled"));

  const entries = useMemo<LoreEntry[]>(() => activeBook?.entries ?? [], [activeBook]);
  const q = search.trim().toLowerCase();
  const visible = useMemo(
    () =>
      entries
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => entryMatches(entry, q)),
    [entries, q]
  );

  /** 把新书内容写回内核（主世界书 → globalLorebook；独立书 → tavern.putLorebook）。 */
  const persistBook = useCallback(
    async (next: CharacterBook): Promise<void> => {
      if (isMain) {
        await client.putGlobalLorebook(next);
        setGlobalBook(next);
        return;
      }
      if (activeRecord === undefined) throw new Error(t("lorebook.panel.entryNotFound"));
      const saved = await client.put({ ...activeRecord, ...next, id: activeRecord.id });
      setBooks((prev) => prev.map((b) => (b.id === saved.id ? saved : b)));
    },
    [client, isMain, activeRecord, t]
  );

  const commitEntries = useCallback(
    async (nextEntries: LoreEntry[], successMessage: string): Promise<void> => {
      const next: CharacterBook = { ...(activeBook ?? { entries: [] }), entries: nextEntries };
      await persistBook(next);
      toast("success", successMessage);
    },
    [activeBook, persistBook, toast]
  );

  // ── 条目动作 ────────────────────────────────────────────

  const handleEditorCommit = useCallback(
    async (entry: LoreEntry): Promise<void> => {
      if (editor === null) return;
      const next = [...entries];
      if (editor.mode === "edit") {
        const target = next[editor.index];
        if (target === undefined) throw new Error(t("lorebook.panel.entryNotFound"));
        next[editor.index] = entry;
      } else {
        next.push(entry);
      }
      await commitEntries(next, t("lorebook.panel.entrySaved"));
      setEditor(null);
    },
    [editor, entries, commitEntries, t]
  );

  const handleDeleteEntry = useCallback(
    (index: number): void => {
      void (async () => {
        const ok = await uiServices.confirm({
          title: t("lorebook.panel.entryDeleteConfirmTitle"),
          message: t("lorebook.panel.entryDeleteConfirm"),
          confirmLabel: t("lorebook.panel.delete"),
          cancelLabel: t("lorebook.panel.cancel"),
          danger: true,
        });
        if (!ok) return;
        try {
          const next = entries.filter((_, i) => i !== index);
          await commitEntries(next, t("lorebook.panel.entryDeleted"));
        } catch (err) {
          toast("error", t("lorebook.panel.saveFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [entries, commitEntries, t, toast]
  );

  const handleToggleEntry = useCallback(
    (index: number): void => {
      void (async () => {
        const target = entries[index];
        if (target === undefined) return;
        try {
          const next = entries.map((e, i) =>
            i === index ? { ...e, enabled: e.enabled === false } : e
          );
          await commitEntries(next, t("lorebook.panel.entrySaved"));
        } catch (err) {
          toast("error", t("lorebook.panel.saveFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [entries, commitEntries, t, toast]
  );

  const handleMoveEntry = useCallback(
    (index: number, dir: -1 | 1): void => {
      void (async () => {
        const target = index + dir;
        if (target < 0 || target >= entries.length) return;
        const next = [...entries];
        const a = next[index];
        const b = next[target];
        if (a === undefined || b === undefined) return;
        next[index] = b;
        next[target] = a;
        try {
          await commitEntries(next, t("lorebook.panel.entrySaved"));
        } catch (err) {
          toast("error", t("lorebook.panel.saveFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [entries, commitEntries, t, toast]
  );

  // ── 书动作 ──────────────────────────────────────────────

  const handleCreateBook = useCallback((): void => {
    void (async () => {
      const name = newBookName.trim() === "" ? t("lorebook.panel.untitled") : newBookName.trim();
      const record: LorebookRecord = { ...emptyLorebook(name), id: crypto.randomUUID() };
      try {
        const saved = await client.put(record);
        setBooks((prev) => [...prev, saved]);
        setActiveId(saved.id);
        setNewBookOpen(false);
        setNewBookName("");
        setRenaming(false);
        toast("success", t("lorebook.panel.created", { name: saved.name ?? name }));
      } catch (err) {
        toast("error", t("lorebook.panel.saveFailed", { error: errorMessage(err) }));
      }
    })();
  }, [client, newBookName, t, toast]);

  const handleRenameBook = useCallback((): void => {
    void (async () => {
      const name = renameText.trim();
      if (name === "") {
        setRenaming(false);
        return;
      }
      try {
        await persistBook({ ...(activeBook ?? { entries: [] }), name });
        setRenaming(false);
      } catch (err) {
        toast("error", t("lorebook.panel.saveFailed", { error: errorMessage(err) }));
      }
    })();
  }, [renameText, persistBook, activeBook, t, toast]);

  const handleDeleteBook = useCallback(
    (record: LorebookRecord): void => {
      void (async () => {
        const name = record.name ?? t("lorebook.panel.untitled");
        const ok = await uiServices.confirm({
          title: t("lorebook.panel.deleteBookConfirmTitle"),
          message: t("lorebook.panel.deleteBookConfirm", { name, n: record.entries.length }),
          confirmLabel: t("lorebook.panel.delete"),
          cancelLabel: t("lorebook.panel.cancel"),
          danger: true,
        });
        if (!ok) return;
        try {
          await client.remove(record.id);
          setBooks((prev) => prev.filter((b) => b.id !== record.id));
          if (activeId === record.id) setActiveId(MAIN_BOOK_ID);
          toast("success", t("lorebook.panel.bookDeleted", { name }));
        } catch (err) {
          toast("error", t("lorebook.panel.deleteFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [client, activeId, t, toast]
  );

  const handleToggleEnabled = useCallback(
    (record: LorebookRecord): void => {
      void (async () => {
        const on = enabledIds.includes(record.id);
        const next = on ? enabledIds.filter((x) => x !== record.id) : [...enabledIds, record.id];
        try {
          await client.setEnabledLorebookIds(next);
          setEnabledIds(next);
        } catch (err) {
          toast("error", t("lorebook.panel.enableFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [client, enabledIds, t, toast]
  );

  const handleImport = useCallback((): void => {
    void (async () => {
      try {
        const path = await host.dialog.openFile({
          filters: [{ name: t("lore.import"), extensions: ["json"] }],
        });
        if (path === "") return;
        setImporting(true);
        const text = await host.fs.readText(path);
        const parsed = parseLorebookImport(text);
        if (!parsed.ok) {
          toast("error", `${t("lore.importFail")}（${parsed.error}）`);
          return;
        }
        const name = parsed.book.name ?? t("lorebook.panel.untitled");
        const record: LorebookRecord = { ...parsed.book, name, id: crypto.randomUUID() };
        const saved = await client.put(record);
        setBooks((prev) => [...prev, saved]);
        setActiveId(saved.id);
        setRenaming(false);
        toast(
          "success",
          t(parsed.fromCard ? "lore.importedFromCard" : "lore.imported", {
            n: saved.entries.length,
          })
        );
      } catch (err) {
        toast("error", `${t("lore.importFail")}（${errorMessage(err)}）`);
      } finally {
        setImporting(false);
      }
    })();
  }, [host, client, t, toast]);

  const handleExport = useCallback((): void => {
    void (async () => {
      if (activeBook === undefined || entries.length === 0) {
        toast("info", t("lorebook.panel.exportEmpty"));
        return;
      }
      try {
        const path = await client.exportBook(activeName, activeBook);
        toast("success", t("lorebook.panel.exported", { path }));
      } catch (err) {
        toast("error", t("lorebook.panel.exportFailed", { error: errorMessage(err) }));
      }
    })();
  }, [client, activeName, activeBook, entries.length, t, toast]);

  // ── 渲染 ────────────────────────────────────────────────

  const renderContent = (): ReactNode => {
    if (status.kind === "loading") {
      return <LoadingState label={t("lorebook.panel.loading")} testId="lorebook-loading" />;
    }
    if (status.kind === "error") {
      return (
        <ErrorState
          title={t("lorebook.panel.kernelUnavailable")}
          message={t("lorebook.panel.loadFailed", { error: status.message })}
          testId="lorebook-error"
          actions={
            <Button variant="outline" size="sm" data-testid="lorebook-retry" onClick={retry}>
              {t("lorebook.panel.retry")}
            </Button>
          }
        />
      );
    }
    return (
      <div className={css.body}>
        <aside
          className={css.aside}
          data-testid="lorebook-books"
          aria-label={t("lorebook.panel.booksLabel")}
        >
          <button
            type="button"
            className={css.bookRow}
            data-active={isMain ? "true" : "false"}
            data-testid="lorebook-book-main"
            onClick={() => {
              setActiveId(MAIN_BOOK_ID);
              setRenaming(false);
            }}
          >
            <span className={css.bookName}>{globalBook.name ?? t("lore.main")}</span>
            <span className={css.bookMeta}>
              {t("lorebook.panel.entriesCount", { n: globalBook.entries.length })}
            </span>
          </button>
          {books.length === 0 ? (
            <p className={css.noBooks} data-testid="lorebook-no-books">
              {t("lore.noBooks")}
            </p>
          ) : (
            books.map((b) => {
              const active = activeId === b.id;
              const enabled = enabledIds.includes(b.id);
              return (
                <div
                  key={b.id}
                  className={css.bookItem}
                  data-active={active ? "true" : "false"}
                  data-testid={`lorebook-book-${b.id}`}
                >
                  <button
                    type="button"
                    className={css.bookRow}
                    data-active={active ? "true" : "false"}
                    data-testid={`lorebook-book-select-${b.id}`}
                    onClick={() => {
                      setActiveId(b.id);
                      setRenaming(false);
                    }}
                  >
                    <span className={css.bookName}>{b.name ?? t("lorebook.panel.untitled")}</span>
                    <span className={css.bookMeta}>
                      {t("lorebook.panel.entriesCount", { n: b.entries.length })}
                    </span>
                  </button>
                  <div className={css.bookActions}>
                    <button
                      type="button"
                      className={css.bookToggle}
                      data-on={enabled ? "true" : "false"}
                      data-testid={`lorebook-book-toggle-${b.id}`}
                      aria-pressed={enabled}
                      onClick={() => {
                        handleToggleEnabled(b);
                      }}
                    >
                      {enabled ? t("lorebook.panel.enabled") : t("lorebook.panel.disabled")}
                    </button>
                    <button
                      type="button"
                      className={css.bookIconButton}
                      data-testid={`lorebook-book-delete-${b.id}`}
                      aria-label={t("lorebook.panel.deleteBook")}
                      onClick={() => {
                        handleDeleteBook(b);
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
          {newBookOpen ? (
            <div className={css.newBookForm} data-testid="lorebook-new-form">
              <Input
                data-testid="lorebook-new-name"
                value={newBookName}
                placeholder={t("lore.newBook")}
                onChange={(e) => setNewBookName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreateBook();
                }}
              />
              <div className={css.newBookActions}>
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="lorebook-create"
                  onClick={handleCreateBook}
                >
                  {t("lorebook.panel.create")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="lorebook-new-cancel"
                  onClick={() => {
                    setNewBookOpen(false);
                    setNewBookName("");
                  }}
                >
                  {t("lorebook.panel.cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="outline"
              size="sm"
              data-testid="lorebook-new-book"
              icon={<Plus size={14} aria-hidden="true" />}
              onClick={() => {
                setNewBookOpen(true);
                setNewBookName("");
              }}
            >
              {t("lorebook.panel.newBook")}
            </Button>
          )}
        </aside>

        <section className={css.detail} data-testid="lorebook-detail">
          <header className={css.detailHead}>
            <div className={css.detailHeadText}>
              {renaming ? (
                <div className={css.renameRow}>
                  <Input
                    data-testid="lorebook-rename-input"
                    value={renameText}
                    placeholder={t("lorebook.panel.renamePlaceholder")}
                    onChange={(e) => setRenameText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRenameBook();
                      if (e.key === "Escape") setRenaming(false);
                    }}
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    data-testid="lorebook-rename-save"
                    onClick={handleRenameBook}
                  >
                    {t("lorebook.panel.save")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    data-testid="lorebook-rename-cancel"
                    onClick={() => setRenaming(false)}
                  >
                    {t("lorebook.panel.cancel")}
                  </Button>
                </div>
              ) : (
                <h2 className={css.detailName} data-testid="lorebook-active-name">
                  {activeName}
                </h2>
              )}
              <div className={css.detailMetaRow}>
                {isMain ? (
                  <Tag tone="info">{t("lore.main")}</Tag>
                ) : (
                  <Tag tone={enabledIds.includes(currentId) ? "success" : "neutral"}>
                    {enabledIds.includes(currentId)
                      ? t("lorebook.panel.enabled")
                      : t("lorebook.panel.disabled")}
                  </Tag>
                )}
                <span className={css.detailMeta}>
                  {isMain
                    ? t("lorebook.panel.mainSubtitle")
                    : t("lorebook.panel.entriesSubtitle", { n: entries.length })}
                </span>
              </div>
            </div>
            <div className={css.detailActions}>
              <Button
                variant="ghost"
                size="sm"
                data-testid="lorebook-rename"
                icon={<Pencil size={14} aria-hidden="true" />}
                onClick={() => {
                  setRenameText(activeName);
                  setRenaming(true);
                }}
              >
                {t("lorebook.panel.rename")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                data-testid="lorebook-export"
                icon={<Download size={14} aria-hidden="true" />}
                onClick={handleExport}
              >
                {t("lorebook.panel.export")}
              </Button>
              <Button
                variant="primary"
                size="sm"
                data-testid="lorebook-add-entry"
                icon={<Plus size={14} aria-hidden="true" />}
                onClick={() => setEditor({ mode: "new" })}
              >
                {t("lorebook.panel.addEntry")}
              </Button>
            </div>
          </header>

          <SearchField
            className={css.search}
            placeholder={t("lorebook.panel.searchPlaceholder")}
            value={search}
            onChange={setSearch}
            onClear={() => {
              setSearch("");
            }}
            clearLabel={t("lorebook.panel.cancel")}
            aria-label={t("lorebook.panel.searchPlaceholder")}
          />

          {entries.length === 0 ? (
            <EmptyState
              title={t("lore.title")}
              description={t("lore.empty")}
              icon={<BookOpen size={24} aria-hidden="true" />}
              testId="lorebook-entries-empty"
              action={
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="lorebook-empty-add"
                  onClick={() => setEditor({ mode: "new" })}
                >
                  {t("lorebook.panel.addEntry")}
                </Button>
              }
            />
          ) : visible.length === 0 ? (
            <EmptyState title={t("lorebook.panel.noMatch")} testId="lorebook-no-match" />
          ) : (
            <ul className={css.entryList} data-testid="lorebook-entries">
              {visible.map(({ entry, index }) => {
                const disabled = entry.enabled === false;
                return (
                  <li
                    key={index}
                    className={css.entryRow}
                    data-disabled={disabled ? "true" : "false"}
                    data-testid={`lorebook-entry-${index}`}
                  >
                    <div className={css.entryMain}>
                      <div className={css.entryKeys}>
                        {entry.constant === true && (
                          <Tag tone="info">{t("lorebook.panel.entryConstantBadge")}</Tag>
                        )}
                        {disabled && (
                          <Tag tone="neutral">{t("lorebook.panel.entryDisabledBadge")}</Tag>
                        )}
                        {entry.keys.map((k) => (
                          <Tag key={k} tone="outline">
                            {k}
                          </Tag>
                        ))}
                        <span className={css.entryOrder}>#{entry.insertion_order ?? index}</span>
                      </div>
                      <p className={css.entryContent}>{entry.content}</p>
                    </div>
                    <div className={css.entryActions}>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`lorebook-entry-toggle-${index}`}
                        aria-pressed={!disabled}
                        onClick={() => {
                          handleToggleEntry(index);
                        }}
                      >
                        {disabled ? t("lorebook.panel.enable") : t("lorebook.panel.disable")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`lorebook-entry-edit-${index}`}
                        onClick={() => setEditor({ mode: "edit", index })}
                      >
                        {t("char.edit")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`lorebook-entry-up-${index}`}
                        disabled={index <= 0}
                        onClick={() => {
                          handleMoveEntry(index, -1);
                        }}
                      >
                        {t("lorebook.panel.moveUp")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`lorebook-entry-down-${index}`}
                        disabled={index >= entries.length - 1}
                        onClick={() => {
                          handleMoveEntry(index, 1);
                        }}
                      >
                        {t("lorebook.panel.moveDown")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`lorebook-entry-delete-${index}`}
                        onClick={() => {
                          handleDeleteEntry(index);
                        }}
                      >
                        {t("lorebook.panel.delete")}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    );
  };

  const editingBase = editor?.mode === "edit" ? entries[editor.index] : undefined;

  return (
    <section className={css.root} data-testid="panel-lorebook" data-panel-id="lorebook">
      <header className={css.header}>
        <div className={css.headerText}>
          <h1 className={css.title}>{t("lore.title")}</h1>
          <p className={css.subtitle}>{t("lorebook.panel.importHint")}</p>
        </div>
        <div className={css.headerActions}>
          <Button
            variant="outline"
            size="sm"
            data-testid="lorebook-import"
            disabled={importing}
            icon={<Upload size={14} aria-hidden="true" />}
            onClick={handleImport}
          >
            {t("lore.import")}
          </Button>
        </div>
      </header>

      {renderContent()}

      {editor !== null && (
        <EntryEditor
          key={editor.mode === "edit" ? `edit-${editor.index}` : "new"}
          base={editingBase}
          defaultOrder={entries.length}
          t={t}
          onCancel={() => setEditor(null)}
          onCommit={handleEditorCommit}
        />
      )}
    </section>
  );
}
