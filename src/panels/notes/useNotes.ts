// panels/notes/useNotes.ts — 笔记面板控制器（自定义 hook）：状态 + 加载/保存/搜索/导入导出/AI 动作 + `@笔记` 引用源。
// 设计约束（W8 P1 + react-hooks v7）：
//   · 不在 render 期读写 ref；异步回调一律用「按 noteId 归键的 state + 函数式更新」防陈旧写回（切笔记不串味）。
//   · effect 内不同步 setState（loading 由触发方设置）；自动保存经 useEffectEvent 读最新草稿（无依赖陈旧问题）。
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { uiServices } from "@/shell/ui-services";
import type { PaletteReference } from "@/shell/paletteReferences";
import type { KernelClient, KernelConnState } from "@/kernel/types";
import type { PanelProps } from "../types";
import * as api from "./api";
import { createNotesT } from "./i18n";
import {
  DEFAULT_AUTOSAVE_MS,
  bundleExportFiles,
  buildFolderTree,
  errorMessageOf,
  extractHeadings,
  filterNotes,
  listOptionsFor,
  localDateString,
  mergeAiResult,
  safeSegment,
  uniqueStrings,
} from "./logic";
import type { SearchMeta } from "./NoteSidebar";
import type { EditorMode, SaveState } from "./NoteEditorPane";
import type { AiExtras, AiOutcomeMode } from "./NoteInspector";
import type { EditorJump } from "./MarkdownEditor";
import type {
  AiActionName,
  AiResult,
  AiTodo,
  NoteDetail,
  NoteFilter,
  NoteFolder,
  NotesSettings,
  NoteSummary,
  RevisionSummary,
  SearchHit,
  TagCount,
} from "./types";

/** 订阅内核连接态（connecting → ready 后页面自动进入真实 UI）。 */
function useKernelState(kernel: KernelClient): KernelConnState {
  return useSyncExternalStore(
    (onChange) => kernel.subscribeStatus(() => onChange()),
    () => kernel.status().state,
    () => kernel.status().state
  );
}

export type Notice = { kind: "info" | "error"; text: string };

interface Draft {
  noteId: string;
  title: string;
  contentMd: string;
  tags: string[];
  pinned: boolean;
  favorite: boolean;
}

interface EditState {
  noteId: string | null;
  seq: number;
}

interface SaveMeta {
  noteId: string | null;
  state: SaveState;
  stamp: string | null;
  error: unknown;
}

interface AiState {
  noteId: string | null;
  busy: AiActionName | null;
  error: unknown;
  result: AiResult | null;
  outcome: AiOutcomeMode | null;
  todoAdded: Record<number, boolean>;
  addingTodos: boolean;
}

const EMPTY_AI: AiState = {
  noteId: null,
  busy: null,
  error: null,
  result: null,
  outcome: null,
  todoAdded: {},
  addingTodos: false,
};

export function useNotesController(props: PanelProps) {
  const { kernel, host, navigate, i18n, params, events } = props;
  const t = useMemo(() => createNotesT(i18n), [i18n]);
  const kernelState = useKernelState(kernel);

  // ── 左侧：列表 / 文件夹 / 标签 / 搜索 ──
  const [filter, setFilterState] = useState<NoteFilter>({ kind: "all" });
  const listOptions = useMemo(() => listOptionsFor(filter), [filter]);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [folders, setFolders] = useState<NoteFolder[]>([]);
  const [tagCounts, setTagCounts] = useState<TagCount[]>([]);
  const [settings, setSettings] = useState<NotesSettings>({
    dailyTemplate: "# {{date}}\n\n",
    autoSaveMs: DEFAULT_AUTOSAVE_MS,
    welcomeSeeded: false,
  });
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">("loading");
  const [listError, setListError] = useState<unknown>(null);
  const [listNonce, setListNonce] = useState(0);

  // 深链搜索词（#/notes?q=<词>，命令面板「笔记搜索」→ paletteBuiltin）：进入即预填并处于搜索态；
  // 防抖搜索由下方 query effect 触发（清空由 changeQuery / params 事件同步重置）。
  const initialQuery = params.get("q") ?? "";
  const [query, setQuery] = useState(initialQuery);
  const [searchResults, setSearchResults] = useState<SearchHit[]>([]);
  const [searchMeta, setSearchMeta] = useState<SearchMeta | null>(null);
  const [searchStatus, setSearchStatus] = useState<"idle" | "loading" | "ready" | "error">(
    initialQuery.trim() !== "" ? "loading" : "idle"
  );
  const [searchError, setSearchError] = useState<unknown>(null);

  // ── 中间：选中笔记 / 草稿 / 保存 ──
  const initialId = params.get("id");
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    initialId !== null && initialId !== "" ? initialId : null
  );
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [detailStatus, setDetailStatus] = useState<"idle" | "loading" | "ready" | "error">(() =>
    initialId !== null && initialId !== "" ? "loading" : "idle"
  );
  const [detailError, setDetailError] = useState<unknown>(null);
  const [detailNonce, setDetailNonce] = useState(0);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [editState, setEditState] = useState<EditState>({ noteId: null, seq: 0 });
  const [saveMeta, setSaveMeta] = useState<SaveMeta>({
    noteId: null,
    state: "idle",
    stamp: null,
    error: null,
  });
  const [mode, setMode] = useState<EditorMode>("split");
  const [jump, setJump] = useState<EditorJump | null>(null);

  // ── 右侧：修订 / AI ──
  const [revs, setRevs] = useState<{ noteId: string | null; list: RevisionSummary[] }>({
    noteId: null,
    list: [],
  });
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [ai, setAi] = useState<AiState>(EMPTY_AI);

  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const visibleNotes = useMemo(() => filterNotes(notes, filter), [notes, filter]);
  // 未显式选中时派生首个可见笔记（不靠 effect 里 setState 自动选中）。
  const activeId = selectedId ?? (listStatus === "ready" ? (visibleNotes[0]?.id ?? null) : null);
  const folderTree = useMemo(() => buildFolderTree(folders), [folders]);

  const draftCur = draft !== null && draft.noteId === activeId ? draft : null;
  const draftTitle = draftCur?.title ?? "";
  const draftContent = draftCur?.contentMd ?? "";
  const draftTags = draftCur?.tags ?? [];
  const draftPinned = draftCur?.pinned ?? false;
  const draftFavorite = draftCur?.favorite ?? false;

  const dirty = activeId !== null && editState.noteId === activeId && editState.seq > 0;
  const saveState: SaveState = saveMeta.noteId === activeId ? saveMeta.state : "idle";
  const saveStamp = saveMeta.noteId === activeId ? saveMeta.stamp : null;
  const saveError = saveMeta.noteId === activeId ? saveMeta.error : null;
  const revisions = revs.noteId === activeId ? revs.list : [];
  const aiCur = ai.noteId === activeId ? ai : EMPTY_AI;

  const outline = useMemo(() => extractHeadings(draftContent), [draftContent]);
  const searchActive = query.trim() !== "";
  const effectiveDetail = activeId === null ? null : detail;
  const effectiveDetailStatus = activeId === null ? "idle" : detailStatus;

  const reloadLists = useCallback((): void => {
    setListStatus("loading");
    setListNonce((n) => n + 1);
  }, []);

  // ── 加载：列表 + 文件夹 + 标签统计 + 设置 ──
  useEffect(() => {
    if (kernelState !== "ready") return;
    let stale = false;
    Promise.all([
      api.listNotes(kernel, listOptions),
      api.listFolders(kernel),
      api.stats(kernel),
      api.getSettings(kernel),
    ]).then(
      ([rows, folderRows, st, cfg]) => {
        if (stale) return;
        setNotes(rows);
        setFolders(folderRows);
        setTagCounts(st.tags);
        setSettings(cfg);
        setListError(null);
        setListStatus("ready");
      },
      (err: unknown) => {
        if (stale) return;
        setListError(err);
        setListStatus("error");
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, kernelState, listNonce, listOptions]);

  // ── 搜索（防抖；清空由 changeQuery 同步重置）──
  useEffect(() => {
    if (kernelState !== "ready") return;
    const q = query.trim();
    if (q === "") return;
    let stale = false;
    const timer = setTimeout(() => {
      api.searchNotes(kernel, q, { limit: 50 }).then(
        (res) => {
          if (stale) return;
          setSearchResults(res.results);
          setSearchMeta({ total: res.total, tookMs: res.tookMs });
          setSearchStatus("ready");
        },
        (err: unknown) => {
          if (stale) return;
          setSearchError(err);
          setSearchStatus("error");
        }
      );
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [kernel, kernelState, query]);

  // ── 加载：选中笔记详情 + 修订 ──
  useEffect(() => {
    if (kernelState !== "ready" || activeId === null) return;
    let stale = false;
    Promise.all([
      api.getNote(kernel, activeId),
      api.listRevisions(kernel, activeId, { limit: 20 }),
    ]).then(
      ([d, revsRes]) => {
        if (stale) return;
        if (d === null) {
          setDetailError({ code: "notes/not-found", message: `note ${activeId} not found` });
          setDetailStatus("error");
          return;
        }
        setDetail(d);
        setDraft({
          noteId: activeId,
          title: d.note.title,
          contentMd: d.note.contentMd,
          tags: d.note.tags,
          pinned: d.note.pinned,
          favorite: d.note.favorite,
        });
        setEditState({ noteId: activeId, seq: 0 });
        setSaveMeta({ noteId: activeId, state: "idle", stamp: null, error: null });
        setRevs({ noteId: activeId, list: revsRes.revisions });
        setAi({ ...EMPTY_AI, noteId: activeId });
        setDetailError(null);
        setDetailStatus("ready");
      },
      (err: unknown) => {
        if (stale) return;
        setDetailError(err);
        setDetailStatus("error");
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, kernelState, activeId, detailNonce]);

  // ── 保存后刷新派生链接（W9-fix P2-1：notes/update 只回 note，不含 links/backlinks；Inspector 的
  // 出链/反链取自 notes/get，必须在内容落库后重取，否则要重新点选该笔记才更新）──
  async function refreshDetailLinks(noteId: string): Promise<void> {
    try {
      const fresh = await api.getNote(kernel, noteId);
      if (fresh === null) return;
      setDetail((prev) =>
        prev !== null && prev.note.id === noteId
          ? { ...prev, note: fresh.note, links: fresh.links, backlinks: fresh.backlinks }
          : prev
      );
    } catch {
      /* 出链/反链刷新失败不影响保存结果 */
    }
  }

  // ── 保存核心（按 noteId 归键的函数式更新：切换笔记后迟到的回包不会串味）──
  async function persistSave(noteId: string, snapshot: Draft, seqAtSave: number): Promise<void> {
    setSaveMeta({ noteId, state: "saving", stamp: null, error: null });
    try {
      const res = await api.updateNote(kernel, noteId, {
        title: snapshot.title,
        contentMd: snapshot.contentMd,
        tags: snapshot.tags,
        pinned: snapshot.pinned,
        favorite: snapshot.favorite,
        reason: "edit",
      });
      setDetail((prev) =>
        prev !== null && prev.note.id === noteId ? { ...prev, note: res.note } : prev
      );
      setEditState((prev) =>
        prev.noteId === noteId && prev.seq === seqAtSave ? { noteId, seq: 0 } : prev
      );
      setSaveMeta((prev) =>
        prev.noteId === noteId
          ? { noteId, state: "saved", stamp: new Date().toISOString(), error: null }
          : prev
      );
      try {
        const revsRes = await api.listRevisions(kernel, noteId, { limit: 20 });
        setRevs({ noteId, list: revsRes.revisions });
      } catch {
        /* 修订列表刷新失败不影响保存结果 */
      }
      await refreshDetailLinks(noteId);
      setListNonce((n) => n + 1);
    } catch (err) {
      setSaveMeta((prev) =>
        prev.noteId === noteId ? { noteId, state: "error", stamp: null, error: err } : prev
      );
    }
  }

  // 自动保存：effect 定时触发；useEffectEvent 读取最新草稿（不把回调塞进依赖）。
  const autosaveTick = useEffectEvent(() => {
    if (activeId === null || draftCur === null) return;
    void persistSave(activeId, draftCur, editState.seq);
  });

  useEffect(() => {
    if (!dirty || detailStatus !== "ready" || activeId === null || kernelState !== "ready") return;
    if (saveState === "saving" || saveMeta.noteId !== activeId) return;
    const ms = Math.max(100, settings.autoSaveMs > 0 ? settings.autoSaveMs : DEFAULT_AUTOSAVE_MS);
    const timer = setTimeout(() => {
      autosaveTick();
    }, ms);
    return () => clearTimeout(timer);
  }, [
    dirty,
    detailStatus,
    activeId,
    kernelState,
    settings.autoSaveMs,
    editState,
    saveState,
    saveMeta.noteId,
    draftCur,
  ]);

  async function saveNow(): Promise<void> {
    if (activeId === null || detailStatus !== "ready" || draftCur === null) return;
    if (saveState === "saving") return;
    if (!dirty) return;
    await persistSave(activeId, draftCur, editState.seq);
  }

  function markDirty(): void {
    if (activeId === null) return;
    setEditState((prev) =>
      prev.noteId === activeId
        ? { noteId: activeId, seq: prev.seq + 1 }
        : { noteId: activeId, seq: 1 }
    );
    setSaveMeta((prev) =>
      prev.noteId === activeId && (prev.state === "saved" || prev.state === "error")
        ? { noteId: activeId, state: "idle", stamp: null, error: null }
        : prev
    );
  }

  function handleContentChange(next: string): void {
    if (activeId === null) return;
    setDraft((prev) =>
      prev !== null && prev.noteId === activeId ? { ...prev, contentMd: next } : prev
    );
    markDirty();
  }

  function handleTitleChange(next: string): void {
    if (activeId === null) return;
    setDraft((prev) =>
      prev !== null && prev.noteId === activeId ? { ...prev, title: next } : prev
    );
    markDirty();
  }

  function handleAddTag(tag: string): void {
    const noteId = activeId;
    if (noteId === null || draftCur === null) return;
    const next = uniqueStrings([...draftCur.tags, tag]);
    if (next.length === draftCur.tags.length) return;
    setDraft((prev) => (prev !== null && prev.noteId === noteId ? { ...prev, tags: next } : prev));
    markDirty();
  }

  function handleRemoveTag(tag: string): void {
    const noteId = activeId;
    if (noteId === null || draftCur === null) return;
    const next = draftCur.tags.filter((x) => x !== tag);
    setDraft((prev) => (prev !== null && prev.noteId === noteId ? { ...prev, tags: next } : prev));
    markDirty();
  }

  function changeFilter(next: NoteFilter): void {
    setListStatus("loading");
    setFilterState(next);
  }

  function changeQuery(next: string): void {
    setQuery(next);
    if (next.trim() === "") {
      setSearchResults([]);
      setSearchMeta(null);
      setSearchStatus("idle");
      setSearchError(null);
    } else {
      setSearchStatus("loading");
    }
  }

  // ── 选择笔记（切换前先把未保存草稿落盘）────────────────────────────────────
  function selectNote(id: string): void {
    if (id === activeId) return;
    if (dirty && activeId !== null && draftCur !== null) {
      void persistSave(activeId, draftCur, editState.seq);
    }
    setDetail(null);
    setDetailError(null);
    setDetailStatus("loading");
    setSelectedId(id);
  }

  // ── 新建 / 每日笔记 ────────────────────────────────────────────────────────
  async function handleCreate(): Promise<void> {
    if (busy !== null) return;
    setBusy("create");
    try {
      const folderId = filter.kind === "folder" ? filter.folderId : null;
      const input: { contentMd: string; title: string; folderId?: string } = {
        contentMd: "",
        title: t("panel.notes.untitled"),
      };
      if (folderId !== null) input.folderId = folderId;
      const note = await api.createNote(kernel, input);
      setListNonce((n) => n + 1);
      setDetail(null);
      setDetailStatus("loading");
      setSelectedId(note.id);
      setNotice({ kind: "info", text: t("panel.notes.notice.created", { title: note.title }) });
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
    } finally {
      setBusy(null);
    }
  }

  async function handleDaily(): Promise<void> {
    if (busy !== null) return;
    setBusy("daily");
    try {
      const date = localDateString();
      const res = await api.dailyNote(kernel, date);
      setListNonce((n) => n + 1);
      setDetail(null);
      setDetailStatus("loading");
      setSelectedId(res.note.id);
      setNotice({
        kind: "info",
        text: t(
          res.created ? "panel.notes.notice.dailyCreated" : "panel.notes.notice.dailyOpened",
          { date }
        ),
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
    } finally {
      setBusy(null);
    }
  }

  // ── 删除笔记（软删；乐观移除，派生选中落到下一篇）────────────────────────
  async function handleDelete(): Promise<void> {
    const noteId = activeId;
    if (noteId === null || busy !== null) return;
    setBusy("delete");
    try {
      const title = detail?.note.title ?? draftCur?.title ?? "";
      await api.deleteNote(kernel, noteId, false);
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
      setSelectedId(null);
      setDetail(null);
      setDetailError(null);
      setDetailStatus("loading");
      setDirtyReset(noteId);
      setNotice({ kind: "info", text: t("panel.notes.notice.deleted", { title }) });
      setListNonce((n) => n + 1);
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
    } finally {
      setBusy(null);
    }
  }

  function setDirtyReset(noteId: string): void {
    setEditState((prev) => (prev.noteId === noteId ? { noteId, seq: 0 } : prev));
    setSaveMeta((prev) =>
      prev.noteId === noteId ? { noteId, state: "idle", stamp: null, error: null } : prev
    );
  }

  // ── 置顶 / 收藏 ────────────────────────────────────────────────────────────
  async function handleToggleMeta(
    id: string,
    field: "pinned" | "favorite",
    next: boolean
  ): Promise<void> {
    try {
      const res = await api.updateNote(
        kernel,
        id,
        field === "pinned" ? { pinned: next } : { favorite: next }
      );
      setNotes((prev) =>
        prev.map((n) =>
          n.id === id
            ? {
                ...n,
                pinned: res.note.pinned,
                favorite: res.note.favorite,
                updatedAt: res.note.updatedAt,
              }
            : n
        )
      );
      setDetail((prev) =>
        prev !== null && prev.note.id === id ? { ...prev, note: res.note } : prev
      );
      setDraft((prev) =>
        prev !== null && prev.noteId === id
          ? { ...prev, pinned: res.note.pinned, favorite: res.note.favorite }
          : prev
      );
      const key = !next
        ? field === "pinned"
          ? "panel.notes.notice.unpinned"
          : "panel.notes.notice.unfavorited"
        : field === "pinned"
          ? "panel.notes.notice.pinned"
          : "panel.notes.notice.favorited";
      setNotice({ kind: "info", text: t(key, { title: res.note.title }) });
      setListNonce((n) => n + 1);
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
    }
  }

  // ── 文件夹 ────────────────────────────────────────────────────────────────
  async function handleCreateFolder(name: string): Promise<boolean> {
    try {
      const folder = await api.createFolder(kernel, { name, parentId: null });
      setListNonce((n) => n + 1);
      setNotice({
        kind: "info",
        text: t("panel.notes.notice.folderCreated", { name: folder.name }),
      });
      return true;
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
      return false;
    }
  }

  async function handleDeleteFolder(id: string): Promise<void> {
    try {
      const name = folders.find((f) => f.id === id)?.name ?? "";
      await api.deleteFolder(kernel, id, { strategy: "move" });
      setFilterState((prev) =>
        prev.kind === "folder" && prev.folderId === id ? { kind: "all" } : prev
      );
      setListNonce((n) => n + 1);
      setNotice({ kind: "info", text: t("panel.notes.notice.folderDeleted", { name }) });
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
    }
  }

  // ── 导入 / 导出 ────────────────────────────────────────────────────────────
  async function handleImport(): Promise<void> {
    if (busy !== null) return;
    setBusy("import");
    try {
      const path = await host.dialog.openFile({
        filters: [{ name: "Markdown", extensions: ["md", "markdown", "txt"] }],
      });
      if (path === "") {
        setNotice({ kind: "info", text: t("panel.notes.notice.importCancelled") });
        return;
      }
      const content = await host.fs.readText(path);
      const name = path.split(/[\\/]/).pop() ?? path;
      const input: { files: { path: string; content: string }[]; folderId?: string } = {
        files: [{ path: name, content }],
      };
      if (filter.kind === "folder") input.folderId = filter.folderId;
      const res = await api.importNotes(kernel, input);
      setListNonce((n) => n + 1);
      setNotice({
        kind: "info",
        text: t("panel.notes.notice.imported", {
          imported: res.imported,
          updated: res.updated,
          skipped: res.skipped,
          foldersCreated: res.foldersCreated,
        }),
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
    } finally {
      setBusy(null);
    }
  }

  async function handleExport(): Promise<void> {
    if (busy !== null) return;
    setBusy("export");
    try {
      const options = filter.kind === "folder" ? { folderId: filter.folderId } : {};
      const res = await api.exportNotes(kernel, options);
      if (res.files.length === 0) {
        setNotice({ kind: "info", text: t("panel.notes.notice.exportEmpty") });
        return;
      }
      let writtenDir: string | null = null;
      try {
        const root = await host.fs.filesRoot();
        const dir = `${root}/exports/notes/export-${localDateString()}-${Date.now()}`;
        for (const p of [`${root}/exports`, `${root}/exports/notes`, dir]) {
          try {
            await host.fs.mkdir(p);
          } catch {
            /* 目录已存在 */
          }
        }
        for (const f of res.files) {
          const segments = f.path
            .split("/")
            .filter((s) => s !== "")
            .map(safeSegment);
          const fileName = segments.pop() ?? "note.md";
          let parent = dir;
          for (const seg of segments) {
            parent = `${parent}/${seg}`;
            try {
              await host.fs.mkdir(parent);
            } catch {
              /* 目录已存在 */
            }
          }
          await host.fs.writeText(`${parent}/${fileName}`, f.content);
        }
        writtenDir = dir;
      } catch {
        writtenDir = null;
      }
      try {
        await host.clipboard.writeText(bundleExportFiles(res.files));
      } catch {
        /* 剪贴板不可用不影响导出结果 */
      }
      setNotice({
        kind: "info",
        text:
          writtenDir !== null
            ? t("panel.notes.notice.exported", { count: res.count, dir: writtenDir })
            : t("panel.notes.notice.exportedClipboard", { count: res.count }),
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
    } finally {
      setBusy(null);
    }
  }

  // ── 修订恢复 ───────────────────────────────────────────────────────────────
  async function handleRestore(revisionId: string): Promise<void> {
    const noteId = activeId;
    if (noteId === null || restoringId !== null) return;
    setRestoringId(revisionId);
    try {
      const res = await api.restoreRevision(kernel, noteId, revisionId);
      setDetail((prev) =>
        prev !== null && prev.note.id === noteId ? { ...prev, note: res.note } : prev
      );
      setDraft((prev) =>
        prev !== null && prev.noteId === noteId
          ? {
              noteId,
              title: res.note.title,
              contentMd: res.note.contentMd,
              tags: res.note.tags,
              pinned: res.note.pinned,
              favorite: res.note.favorite,
            }
          : prev
      );
      setEditState((prev) => (prev.noteId === noteId ? { noteId, seq: 0 } : prev));
      setSaveMeta((prev) =>
        prev.noteId === noteId
          ? { noteId, state: "saved", stamp: new Date().toISOString(), error: null }
          : prev
      );
      try {
        const revsRes = await api.listRevisions(kernel, noteId, { limit: 20 });
        setRevs({ noteId, list: revsRes.revisions });
      } catch {
        /* ignore */
      }
      await refreshDetailLinks(noteId);
      setNotice({ kind: "info", text: t("panel.notes.notice.restored", { id: res.revisionId }) });
      setListNonce((n) => n + 1);
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
    } finally {
      setRestoringId(null);
    }
  }

  // ── AI 动作（辅助模型 notes/aiAction；写回 notes/update reason:'ai'）──────────
  async function handleRunAi(action: AiActionName, extras: AiExtras): Promise<void> {
    const noteId = activeId;
    if (noteId === null || detailStatus !== "ready" || draftCur === null || aiCur.busy !== null)
      return;
    const baseContent = draftCur.contentMd;
    const seqAtStart = editState.noteId === noteId ? editState.seq : 0;
    setAi({
      noteId,
      busy: action,
      error: null,
      result: null,
      outcome: null,
      todoAdded: {},
      addingTodos: false,
    });
    try {
      const request: api.AiActionRequest = {
        action,
        noteId,
        contentMd: baseContent,
        apply: false,
      };
      if (extras.instruction !== undefined && extras.instruction !== "")
        request.instruction = extras.instruction;
      if (extras.question !== undefined && extras.question !== "")
        request.question = extras.question;
      if (extras.targetLang !== undefined && extras.targetLang !== "")
        request.targetLang = extras.targetLang;
      const res = await api.runAiAction(kernel, request);
      if (action === "qa") {
        setAi((prev) =>
          prev.noteId === noteId
            ? { ...prev, busy: null, error: null, result: res, outcome: "qa" }
            : prev
        );
        return;
      }
      if (action === "extractTodos") {
        setAi((prev) =>
          prev.noteId === noteId
            ? { ...prev, busy: null, error: null, result: res, outcome: "todos", todoAdded: {} }
            : prev
        );
        return;
      }
      if (res.text.trim() === "") {
        setAi((prev) =>
          prev.noteId === noteId
            ? { ...prev, busy: null, error: null, result: res, outcome: "empty" }
            : prev
        );
        return;
      }
      const nextContent = mergeAiResult(action, baseContent, res.text);
      try {
        const updated = await api.updateNote(kernel, noteId, {
          contentMd: nextContent,
          reason: "ai",
        });
        setDetail((prev) =>
          prev !== null && prev.note.id === noteId ? { ...prev, note: updated.note } : prev
        );
        setDraft((prev) =>
          prev !== null && prev.noteId === noteId && prev.contentMd === baseContent
            ? { ...prev, contentMd: updated.note.contentMd }
            : prev
        );
        setEditState((prev) =>
          prev.noteId === noteId && prev.seq === seqAtStart ? { noteId, seq: 0 } : prev
        );
        setSaveMeta((prev) =>
          prev.noteId === noteId
            ? { noteId, state: "saved", stamp: new Date().toISOString(), error: null }
            : prev
        );
        setAi((prev) =>
          prev.noteId === noteId
            ? {
                ...prev,
                busy: null,
                error: null,
                outcome: "applied",
                result: {
                  ...res,
                  applied: true,
                  note: updated.note,
                  revisionId: updated.revisionId,
                },
              }
            : prev
        );
        try {
          const revsRes = await api.listRevisions(kernel, noteId, { limit: 20 });
          setRevs({ noteId, list: revsRes.revisions });
        } catch {
          /* ignore */
        }
        await refreshDetailLinks(noteId);
        setListNonce((n) => n + 1);
      } catch (applyErr) {
        setAi((prev) =>
          prev.noteId === noteId
            ? { ...prev, busy: null, error: applyErr, result: res, outcome: "notApplied" }
            : prev
        );
      }
    } catch (err) {
      setAi((prev) => (prev.noteId === noteId ? { ...prev, busy: null, error: err } : prev));
    }
  }

  async function handleAddTodo(todo: AiTodo, index: number): Promise<void> {
    const noteId = activeId;
    if (noteId === null || aiCur.addingTodos) return;
    setAi((prev) => (prev.noteId === noteId ? { ...prev, addingTodos: true } : prev));
    try {
      const input: { title: string; dueAt?: string } = { title: todo.title };
      if (todo.dueAt !== null && todo.dueAt !== "") input.dueAt = todo.dueAt;
      await api.createTodo(kernel, input);
      setAi((prev) =>
        prev.noteId === noteId
          ? { ...prev, addingTodos: false, todoAdded: { ...prev.todoAdded, [index]: true } }
          : prev
      );
      setNotice({ kind: "info", text: t("panel.notes.notice.todoAdded", { count: 1 }) });
    } catch (err) {
      setAi((prev) => (prev.noteId === noteId ? { ...prev, addingTodos: false } : prev));
      setNotice({
        kind: "error",
        text: t("panel.notes.error.generic", { message: errorMessageOf(err) }),
      });
    }
  }

  async function handleAddAllTodos(): Promise<void> {
    const noteId = activeId;
    if (noteId === null || aiCur.addingTodos || aiCur.result === null || aiCur.outcome !== "todos")
      return;
    setAi((prev) => (prev.noteId === noteId ? { ...prev, addingTodos: true } : prev));
    const todos = aiCur.result.todos;
    const already = aiCur.todoAdded;
    let added = 0;
    let failed = 0;
    try {
      for (let i = 0; i < todos.length; i += 1) {
        const todo = todos[i];
        if (todo === undefined || already[i] === true) continue;
        try {
          const input: { title: string; dueAt?: string } = { title: todo.title };
          if (todo.dueAt !== null && todo.dueAt !== "") input.dueAt = todo.dueAt;
          await api.createTodo(kernel, input);
          added += 1;
          setAi((prev) =>
            prev.noteId === noteId ? { ...prev, todoAdded: { ...prev.todoAdded, [i]: true } } : prev
          );
        } catch {
          failed += 1;
        }
      }
      setAi((prev) => (prev.noteId === noteId ? { ...prev, addingTodos: false } : prev));
      setNotice({
        kind: failed > 0 ? "error" : "info",
        text:
          failed > 0
            ? t("panel.notes.notice.todosPartial", { added, failed })
            : t("panel.notes.notice.todoAdded", { count: added }),
      });
    } catch {
      setAi((prev) => (prev.noteId === noteId ? { ...prev, addingTodos: false } : prev));
    }
  }

  function handleJump(line: number): void {
    setJump((prev) => ({ line, nonce: (prev?.nonce ?? 0) + 1 }));
  }

  // ── 深链参数（#/notes?id=… / #/notes?q=…）──────────────────────────────────
  useEffect(() => {
    return events.on("params", (p) => {
      const id = p.get("id");
      if (id !== null && id !== "") {
        setDetail(null);
        setDetailStatus("loading");
        setSelectedId(id);
      }
      // q：命令面板「笔记搜索」跳 #/notes?q=<词> → 预填搜索框并进入搜索态（防抖搜索由 query effect 触发）。
      const q = p.get("q");
      if (q !== null) {
        setQuery(q);
        if (q.trim() === "") {
          setSearchResults([]);
          setSearchMeta(null);
          setSearchStatus("idle");
          setSearchError(null);
        } else {
          setSearchStatus("loading");
        }
      }
    });
  }, [events]);

  // ── `@笔记` 引用源注册（命令面板 / 聊天输入框 @ 共用）────────────────────────
  useEffect(() => {
    const off = uiServices.registerReferenceSource({
      id: "notes.list",
      search(queryText: string, signal: AbortSignal): Promise<PaletteReference[]> {
        if (signal.aborted) return Promise.resolve([]);
        const q = queryText.trim();
        const mapRow = (
          id: string,
          title: string,
          subtitle: string,
          keywords: string[]
        ): PaletteReference => ({
          id: `note:${id}`,
          kind: "note",
          title,
          subtitle,
          keywords,
          run: () => {
            navigate(`#/notes?id=${encodeURIComponent(id)}`);
          },
        });
        if (q === "") {
          return api
            .listNotes(kernel, {})
            .then((rows) => rows.slice(0, 10).map((n) => mapRow(n.id, n.title, n.excerpt, n.tags)))
            .catch(() => []);
        }
        return api
          .searchNotes(kernel, q, { limit: 10 })
          .then((res) => res.results.map((r) => mapRow(r.id, r.title, r.snippet, r.tags)))
          .catch(() => []);
      },
    });
    return off;
  }, [kernel, navigate]);

  return {
    kernelState,
    notice,
    setNotice,
    filter,
    changeFilter,
    folderTree,
    tagCounts,
    outline,
    visibleNotes,
    listStatus,
    listError,
    reloadLists,
    query,
    changeQuery,
    searchActive,
    searchResults,
    searchMeta,
    searchStatus,
    searchError,
    activeId,
    detail: effectiveDetail,
    detailStatus: effectiveDetailStatus,
    detailError,
    retryDetail: () => {
      setDetailStatus("loading");
      setDetailNonce((n) => n + 1);
    },
    draftTitle,
    draftContent,
    draftTags,
    draftPinned,
    draftFavorite,
    dirty,
    saveState,
    saveStamp,
    saveError,
    mode,
    setMode,
    jump,
    revisions,
    restoringId,
    aiBusy: aiCur.busy,
    aiError: aiCur.error,
    aiResult: aiCur.result,
    aiOutcome: aiCur.outcome,
    todoAdded: aiCur.todoAdded,
    addingTodos: aiCur.addingTodos,
    busy,
    selectNote,
    handleContentChange,
    handleTitleChange,
    handleAddTag,
    handleRemoveTag,
    handleCreate,
    handleDaily,
    handleDelete,
    handleToggleMeta,
    handleCreateFolder,
    handleDeleteFolder,
    handleImport,
    handleExport,
    handleRestore,
    handleRunAi,
    handleAddTodo,
    handleAddAllTodos,
    handleJump,
    saveNow,
  };
}

export type NotesController = ReturnType<typeof useNotesController>;
