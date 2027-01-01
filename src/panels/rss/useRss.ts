// panels/rss/useRss.ts — 阅读面板控制器（自定义 hook）：订阅源/条目/已读/收藏/稍后读/标签/摘要/存笔记·知识库/OPML/AI。
// 约束（W8 P1 + react-hooks v7）：不在 render 期读写 ref；异步回包按 id 归键的函数式更新；effect 内不同步 setState。
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { KernelClient, KernelConnState } from "@/kernel/types";
import type { PanelProps } from "../types";
import * as api from "./api";
import { createRssT } from "./i18n";
import {
  buildKbDocument,
  buildNotePayload,
  errorMessageOf,
  extractErrorCode,
  isOpenableUrl,
  listItemsOptionsFor,
  localDateString,
  markAllReadFeedId,
  normalizeLabels,
  summaryInputFor,
  translateInputFor,
} from "./logic";
import type {
  DigestSummary,
  DigestView,
  Feed,
  FeedItemDetail,
  FeedItemSummary,
  ItemDetailResponse,
  KnowledgeBaseRow,
  RssFilter,
  RssStats,
} from "./types";

function useKernelState(kernel: KernelClient): KernelConnState {
  return useSyncExternalStore(
    (onChange) => kernel.subscribeStatus(() => onChange()),
    () => kernel.status().state,
    () => kernel.status().state
  );
}

export type Notice = { kind: "info" | "error"; text: string };

interface DetailState {
  itemId: string | null;
  status: "idle" | "loading" | "ready" | "error";
  data: ItemDetailResponse | null;
  error: unknown;
}

interface AiState {
  itemId: string | null;
  kind: "summary" | "translation" | null;
  status: "idle" | "busy" | "ready" | "error";
  text: string;
  error: unknown;
  targetLang: string | null;
}

const EMPTY_AI: AiState = {
  itemId: null,
  kind: null,
  status: "idle",
  text: "",
  error: null,
  targetLang: null,
};

export function useRssController(props: PanelProps) {
  const { kernel, host, i18n } = props;
  const t = useMemo(() => createRssT(i18n), [i18n]);
  const kernelState = useKernelState(kernel);

  const [filter, setFilterState] = useState<RssFilter>({ kind: "all" });
  const [queryInput, setQueryInput] = useState("");
  const [itemQuery, setItemQuery] = useState("");

  const [feeds, setFeeds] = useState<Feed[]>([]);
  const [stats, setStats] = useState<RssStats | null>(null);
  const [digests, setDigests] = useState<DigestSummary[]>([]);
  const [items, setItems] = useState<FeedItemSummary[]>([]);
  const [itemsMeta, setItemsMeta] = useState<{ total: number; unread: number; hasMore: boolean }>({
    total: 0,
    unread: 0,
    hasMore: false,
  });
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">("loading");
  const [listError, setListError] = useState<unknown>(null);
  const [listNonce, setListNonce] = useState(0);

  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedDigestId, setSelectedDigestId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DetailState>({
    itemId: null,
    status: "idle",
    data: null,
    error: null,
  });
  const [detailNonce, setDetailNonce] = useState(0);
  const [digestView, setDigestView] = useState<DigestView | null>(null);
  const [ai, setAi] = useState<AiState>(EMPTY_AI);

  const [kbBases, setKbBases] = useState<KnowledgeBaseRow[]>([]);
  const [kbStatus, setKbStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [kbError, setKbError] = useState<unknown>(null);
  const [kbId, setKbId] = useState("");
  const [kbBusy, setKbBusy] = useState(false);

  const [digestAi, setDigestAi] = useState(true);
  const [extracting, setExtracting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  // ── 派生（按 id 归键，切换条目后旧异步回包不会串味）──
  const detailForSelected = detail.itemId === selectedItemId ? detail : null;
  const effectiveDetailStatus: DetailState["status"] =
    selectedItemId === null ? "idle" : (detailForSelected?.status ?? "loading");
  const effectiveDetailData = detailForSelected?.status === "ready" ? detailForSelected.data : null;
  const effectiveDetailError = detailForSelected?.error ?? null;
  const aiCur = ai.itemId === selectedItemId ? ai : EMPTY_AI;

  function currentItem(): (FeedItemSummary & Partial<Pick<FeedItemDetail, "contentText">>) | null {
    if (selectedItemId === null) return null;
    if (effectiveDetailData !== null) return effectiveDetailData.item;
    return items.find((n) => n.id === selectedItemId) ?? null;
  }

  function noticeForError(err: unknown): Notice {
    const code = extractErrorCode(err);
    const message = errorMessageOf(err);
    if (code !== "")
      return { kind: "error", text: t("panel.rss.notice.errorWithCode", { code, message }) };
    return { kind: "error", text: t("panel.rss.notice.errorWithMessage", { message }) };
  }

  // ── 主数据加载：订阅源 + 统计 + 条目 + 摘要列表 ──
  useEffect(() => {
    if (kernelState !== "ready") return;
    let stale = false;
    const options = listItemsOptionsFor(filter, itemQuery, 0);
    Promise.all([
      api.listFeeds(kernel),
      api.stats(kernel),
      api.listItems(kernel, options),
      api.digestList(kernel, { limit: 20 }).catch(() => ({ digests: [], total: 0 })),
    ]).then(
      ([feedsRes, st, page, dig]) => {
        if (stale) return;
        setFeeds(feedsRes.feeds);
        setStats(st);
        setItems(page.items);
        setItemsMeta({ total: page.total, unread: page.unread, hasMore: page.hasMore });
        setDigests(dig.digests);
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
  }, [kernel, kernelState, listNonce, filter, itemQuery]);

  // 搜索输入防抖 200ms → 提交服务端 listItems(query)。
  useEffect(() => {
    const q = queryInput.trim();
    if (q === itemQuery) return;
    const timer = setTimeout(() => {
      setListStatus("loading");
      setItemQuery(q);
    }, 200);
    return () => clearTimeout(timer);
  }, [queryInput, itemQuery]);

  // 选中条目详情（getItem extract:false）。
  useEffect(() => {
    if (kernelState !== "ready" || selectedItemId === null) return;
    let stale = false;
    api.getItem(kernel, selectedItemId, { extract: false }).then(
      (res) => {
        if (stale) return;
        setDetail({ itemId: selectedItemId, status: "ready", data: res, error: null });
      },
      (err: unknown) => {
        if (stale) return;
        setDetail({ itemId: selectedItemId, status: "error", data: null, error: err });
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, kernelState, selectedItemId, detailNonce]);

  function reload(): void {
    setListStatus("loading");
    setListNonce((n) => n + 1);
  }

  function changeFilter(next: RssFilter): void {
    setListStatus("loading");
    setFilterState(next);
  }

  function changeQuery(next: string): void {
    setQueryInput(next);
  }

  async function refreshCounters(): Promise<void> {
    try {
      const [feedsRes, st] = await Promise.all([api.listFeeds(kernel), api.stats(kernel)]);
      setFeeds(feedsRes.feeds);
      setStats(st);
    } catch {
      /* 计数刷新失败不阻断主流程 */
    }
  }

  // ── 知识库列表（懒加载）──
  async function loadKbBases(): Promise<void> {
    setKbStatus("loading");
    setKbError(null);
    try {
      const bases = await api.listKnowledgeBases(kernel);
      setKbBases(bases);
      setKbId((prev) => (bases.some((b) => b.id === prev) ? prev : (bases[0]?.id ?? "")));
      setKbStatus("ready");
    } catch (err) {
      setKbError(err);
      setKbStatus("error");
    }
  }

  // ── 已读 ──
  async function markReadIds(ids: string[], read: boolean, unreadDelta: number): Promise<void> {
    try {
      await api.markRead(kernel, ids, read);
      setItems((prev) => prev.map((n) => (ids.includes(n.id) ? { ...n, read } : n)));
      setDetail((prev) =>
        prev.data !== null && ids.includes(prev.data.item.id)
          ? { ...prev, data: { ...prev.data, item: { ...prev.data.item, read } } }
          : prev
      );
      if (unreadDelta !== 0) {
        setItemsMeta((prev) => ({ ...prev, unread: Math.max(0, prev.unread + unreadDelta) }));
      }
      await refreshCounters();
    } catch (err) {
      setNotice(noticeForError(err));
    }
  }

  function selectItem(id: string): void {
    setSelectedDigestId(null);
    setDigestView(null);
    if (selectedItemId !== id) {
      setSelectedItemId(id);
      setDetail({ itemId: id, status: "loading", data: null, error: null });
      setAi({ itemId: id, kind: null, status: "idle", text: "", error: null, targetLang: null });
    }
    if (kbStatus === "idle") void loadKbBases();
    const target = items.find((n) => n.id === id);
    if (target !== undefined && !target.read) {
      void markReadIds([id], true, -1);
    }
  }

  async function toggleRead(): Promise<void> {
    const item = effectiveDetailData?.item ?? items.find((n) => n.id === selectedItemId);
    if (item === undefined || selectedItemId === null) return;
    const next = !item.read;
    await markReadIds([selectedItemId], next, next ? -1 : 1);
  }

  async function toggleStar(id: string): Promise<void> {
    try {
      const res = await api.toggleStar(kernel, id);
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, starred: res.starred } : n)));
      setDetail((prev) =>
        prev.data !== null && prev.data.item.id === id
          ? { ...prev, data: { ...prev.data, item: { ...prev.data.item, starred: res.starred } } }
          : prev
      );
      await refreshCounters();
    } catch (err) {
      setNotice(noticeForError(err));
    }
  }

  async function toggleReadLater(id: string): Promise<void> {
    try {
      const res = await api.toggleReadLater(kernel, id);
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, readLater: res.readLater } : n)));
      setDetail((prev) =>
        prev.data !== null && prev.data.item.id === id
          ? {
              ...prev,
              data: { ...prev.data, item: { ...prev.data.item, readLater: res.readLater } },
            }
          : prev
      );
      await refreshCounters();
    } catch (err) {
      setNotice(noticeForError(err));
    }
  }

  async function markAllRead(): Promise<void> {
    if (busy !== null) return;
    setBusy("mark-all-read");
    try {
      const res = await api.markAllRead(kernel, markAllReadFeedId(filter));
      setDetail((prev) =>
        prev.data !== null
          ? { ...prev, data: { ...prev.data, item: { ...prev.data.item, read: true } } }
          : prev
      );
      setNotice({
        kind: "info",
        text: t("panel.rss.notice.markedAllRead", { updated: res.updated }),
      });
      setListNonce((n) => n + 1);
    } catch (err) {
      setNotice(noticeForError(err));
    } finally {
      setBusy(null);
    }
  }

  // ── 标签 ──
  async function setItemLabels(id: string, labels: string[]): Promise<void> {
    try {
      const res = await api.setLabels(kernel, id, normalizeLabels(labels));
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, labels: res.labels } : n)));
      setDetail((prev) =>
        prev.data !== null && prev.data.item.id === id
          ? { ...prev, data: { ...prev.data, item: { ...prev.data.item, labels: res.labels } } }
          : prev
      );
      await refreshCounters();
    } catch (err) {
      setNotice(noticeForError(err));
    }
  }

  async function addLabel(id: string, label: string): Promise<void> {
    const item =
      items.find((n) => n.id === id) ??
      (effectiveDetailData?.item.id === id ? effectiveDetailData.item : undefined);
    const current = item?.labels ?? [];
    const next = normalizeLabels([...current, label]);
    if (next.length === current.length) return;
    await setItemLabels(id, next);
  }

  async function removeLabel(id: string, label: string): Promise<void> {
    const item =
      items.find((n) => n.id === id) ??
      (effectiveDetailData?.item.id === id ? effectiveDetailData.item : undefined);
    const current = item?.labels ?? [];
    await setItemLabels(
      id,
      current.filter((x) => x !== label)
    );
  }

  // ── 订阅源：添加 / 删除 / 刷新 ──
  async function addFeed(url: string): Promise<boolean> {
    const trimmed = url.trim();
    if (trimmed === "" || busy !== null) return false;
    setBusy("add-feed");
    try {
      const res = await api.addFeed(kernel, { url: trimmed }, { fetch: true });
      if (res.existed) {
        setNotice({
          kind: "info",
          text: t("panel.rss.notice.feedExisted", { title: res.feed.title }),
        });
      } else if (res.fetched !== null && !res.fetched.ok) {
        setNotice({
          kind: "error",
          text: t("panel.rss.notice.feedAddedFetchFailed", {
            title: res.feed.title,
            error: res.fetched.error ?? "",
          }),
        });
      } else {
        setNotice({
          kind: "info",
          text: t("panel.rss.notice.feedAdded", {
            title: res.feed.title,
            added: res.fetched?.added ?? 0,
          }),
        });
      }
      setListNonce((n) => n + 1);
      return true;
    } catch (err) {
      setNotice(noticeForError(err));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function removeFeed(id: string): Promise<void> {
    if (busy !== null) return;
    setBusy("remove-feed");
    try {
      const name = feeds.find((f) => f.id === id)?.title ?? "";
      const res = await api.removeFeed(kernel, id, { keepItems: false });
      setFilterState((prev) =>
        prev.kind === "feed" && prev.feedId === id ? { kind: "all" } : prev
      );
      setNotice({
        kind: "info",
        text: t("panel.rss.notice.feedRemoved", { title: name, items: res.removedItems }),
      });
      setListNonce((n) => n + 1);
    } catch (err) {
      setNotice(noticeForError(err));
    } finally {
      setBusy(null);
    }
  }

  async function runRefresh(feedId: string | null): Promise<void> {
    if (busy !== null) return;
    setBusy("refresh");
    try {
      const res = await api.refresh(kernel, feedId === null ? null : [feedId], {});
      setNotice({
        kind: res.failCount > 0 ? "error" : "info",
        text: t("panel.rss.notice.refreshed", {
          ok: res.okCount,
          fail: res.failCount,
          added: res.added,
        }),
      });
      setListNonce((n) => n + 1);
    } catch (err) {
      setNotice(noticeForError(err));
    } finally {
      setBusy(null);
    }
  }

  // ── OPML ──
  async function importOpml(): Promise<void> {
    if (busy !== null) return;
    setBusy("opml-import");
    try {
      const path = await host.dialog.openFile({
        filters: [{ name: "OPML", extensions: ["opml", "xml"] }],
      });
      if (path === "") {
        setNotice({ kind: "info", text: t("panel.rss.notice.opmlCancelled") });
        return;
      }
      const xml = await host.fs.readText(path);
      const res = await api.importOpml(kernel, xml, { fetch: false });
      setNotice({
        kind: "info",
        text: t("panel.rss.notice.opmlImported", {
          parsed: res.parsed,
          added: res.added,
          skipped: res.skipped,
          invalid: res.invalid,
        }),
      });
      setListNonce((n) => n + 1);
    } catch (err) {
      setNotice(noticeForError(err));
    } finally {
      setBusy(null);
    }
  }

  async function exportOpml(): Promise<void> {
    if (busy !== null) return;
    setBusy("opml-export");
    try {
      const res = await api.exportOpml(kernel);
      let written: string | null = null;
      try {
        const root = await host.fs.filesRoot();
        const dir = `${root}/exports/rss`;
        try {
          await host.fs.mkdir(`${root}/exports`);
        } catch {
          /* 已存在 */
        }
        try {
          await host.fs.mkdir(dir);
        } catch {
          /* 已存在 */
        }
        const file = `${dir}/subscriptions-${localDateString()}.opml`;
        await host.fs.writeText(file, res.xml);
        written = file;
      } catch {
        written = null;
      }
      try {
        await host.clipboard.writeText(res.xml);
      } catch {
        /* 剪贴板不可用不影响导出 */
      }
      setNotice({
        kind: "info",
        text:
          written !== null
            ? t("panel.rss.notice.opmlExported", { count: res.count, path: written })
            : t("panel.rss.notice.opmlExportedClipboard", { count: res.count }),
      });
    } catch (err) {
      setNotice(noticeForError(err));
    } finally {
      setBusy(null);
    }
  }

  // ── 今日摘要 ──
  async function generateDigest(): Promise<void> {
    if (busy !== null) return;
    setBusy("digest");
    try {
      const res = await api.digest(kernel, { ai: digestAi, sinceHours: 24, limit: 30 });
      setDigestView(res);
      setSelectedDigestId(res.digest.id);
      setSelectedItemId(null);
      try {
        const list = await api.digestList(kernel, { limit: 20 });
        setDigests(list.digests);
      } catch {
        /* 列表刷新失败不影响本次摘要展示 */
      }
      setNotice({
        kind: "info",
        text: res.aiUsed
          ? t("panel.rss.notice.digestAi")
          : res.aiError !== null
            ? t("panel.rss.notice.digestFallback", { reason: res.aiError })
            : t("panel.rss.notice.digestDone"),
      });
    } catch (err) {
      setNotice(noticeForError(err));
    } finally {
      setBusy(null);
    }
  }

  async function openDigest(id: string): Promise<void> {
    setSelectedItemId(null);
    setSelectedDigestId(id);
    try {
      const rec = await api.getDigest(kernel, id);
      setDigestView({ digest: rec, markdown: rec.markdown, aiUsed: rec.aiUsed, aiError: null });
    } catch (err) {
      setDigestView(null);
      setNotice(noticeForError(err));
    }
  }

  async function deleteDigest(id: string): Promise<void> {
    try {
      await api.deleteDigest(kernel, id);
      setDigests((prev) => prev.filter((d) => d.id !== id));
      if (selectedDigestId === id) {
        setSelectedDigestId(null);
        setDigestView(null);
      }
      setNotice({ kind: "info", text: t("panel.rss.notice.digestDeleted") });
    } catch (err) {
      setNotice(noticeForError(err));
    }
  }

  // ── 阅读动作：提取全文 / AI 摘要 / 翻译 / 存笔记 / 存知识库 / 打开原文 ──
  async function extractCurrent(): Promise<void> {
    const id = selectedItemId;
    if (id === null || extracting) return;
    setExtracting(true);
    try {
      const res = await api.getItem(kernel, id, { extract: true });
      setDetail((prev) =>
        prev.itemId === id ? { itemId: id, status: "ready", data: res, error: null } : prev
      );
      setItems((prev) =>
        prev.map((n) =>
          n.id === id
            ? {
                ...n,
                hasContent: res.item.hasContent,
                readabilityAt: res.item.readabilityAt,
                summaryText: res.item.summaryText,
              }
            : n
        )
      );
      if (res.extractError !== null) {
        setNotice({
          kind: "error",
          text: t("panel.rss.notice.extractFailed", { error: res.extractError }),
        });
      } else if (res.extracted) {
        setNotice({ kind: "info", text: t("panel.rss.notice.extracted") });
      }
    } catch (err) {
      setNotice(noticeForError(err));
    } finally {
      setExtracting(false);
    }
  }

  async function summarize(): Promise<void> {
    const id = selectedItemId;
    const item = currentItem();
    if (id === null || item === null || aiCur.status === "busy") return;
    setAi({ itemId: id, kind: "summary", status: "busy", text: "", error: null, targetLang: null });
    try {
      const text = await api.summarizeWithAi(kernel, summaryInputFor(item));
      setAi((prev) =>
        prev.itemId === id ? { ...prev, status: "ready", text, error: null } : prev
      );
    } catch (err) {
      setAi((prev) =>
        prev.itemId === id ? { ...prev, status: "error", error: err, text: "" } : prev
      );
    }
  }

  async function translate(targetLang: string): Promise<void> {
    const id = selectedItemId;
    const item = currentItem();
    if (id === null || item === null || aiCur.status === "busy") return;
    setAi({ itemId: id, kind: "translation", status: "busy", text: "", error: null, targetLang });
    try {
      const text = await api.translateText(kernel, translateInputFor(item), targetLang);
      setAi((prev) =>
        prev.itemId === id ? { ...prev, status: "ready", text, error: null, targetLang } : prev
      );
    } catch (err) {
      setAi((prev) =>
        prev.itemId === id ? { ...prev, status: "error", error: err, text: "", targetLang } : prev
      );
    }
  }

  async function saveNote(): Promise<void> {
    const item = currentItem();
    if (item === null || busy !== null) return;
    setBusy("save-note");
    try {
      const payload = buildNotePayload(item);
      const noteId = await api.createNoteFromItem(kernel, payload);
      setNotice({
        kind: "info",
        text: t("panel.rss.notice.savedNote", { title: payload.title, id: noteId }),
      });
    } catch (err) {
      setNotice(noticeForError(err));
    } finally {
      setBusy(null);
    }
  }

  async function saveKb(createNew: boolean): Promise<void> {
    const item = currentItem();
    if (item === null || kbBusy) return;
    setKbBusy(true);
    try {
      let targetId = kbId;
      let targetName = kbBases.find((b) => b.id === kbId)?.name ?? kbId;
      if (createNew) {
        const base = await api.createKnowledgeBase(kernel, t("panel.rss.kb.defaultName"));
        targetId = base.id;
        targetName = base.name;
        setKbBases((prev) => [...prev, base]);
        setKbId(base.id);
        setKbStatus("ready");
      }
      if (targetId === "") {
        setNotice({ kind: "error", text: t("panel.rss.notice.kbNoBase") });
        return;
      }
      const doc = buildKbDocument(item);
      const res = await api.indexKnowledgeDocument(kernel, targetId, doc.fileId, doc.content);
      setNotice({
        kind: "info",
        text: t("panel.rss.notice.savedKb", { name: targetName, chunks: res.chunkCount }),
      });
    } catch (err) {
      setNotice(noticeForError(err));
    } finally {
      setKbBusy(false);
    }
  }

  async function openOriginal(url: string | null): Promise<void> {
    const safe = isOpenableUrl(url);
    if (safe === null) {
      setNotice({ kind: "error", text: t("panel.rss.notice.invalidUrl") });
      return;
    }
    try {
      await host.opener.openUrl(safe);
    } catch (err) {
      setNotice(noticeForError(err));
    }
  }

  function dismissNotice(): void {
    setNotice(null);
  }

  return {
    kernelState,
    t,
    notice,
    dismissNotice,
    filter,
    changeFilter,
    queryInput,
    changeQuery,
    itemQuery,
    feeds,
    stats,
    digests,
    items,
    itemsMeta,
    listStatus,
    listError,
    reload,
    selectedItemId,
    selectedDigestId,
    detailStatus: effectiveDetailStatus,
    detailData: effectiveDetailData,
    detailError: effectiveDetailError,
    retryDetail: () => {
      setDetail((prev) => ({ ...prev, status: "loading", error: null }));
      setDetailNonce((n) => n + 1);
    },
    digestView,
    ai: aiCur,
    kbBases,
    kbStatus,
    kbError,
    kbId,
    setKbId,
    kbBusy,
    retryKb: () => {
      void loadKbBases();
    },
    digestAi,
    setDigestAi,
    extracting,
    busy,
    selectItem,
    toggleRead,
    toggleStar,
    toggleReadLater,
    markAllRead,
    addLabel,
    removeLabel,
    addFeed,
    removeFeed,
    refreshAll: () => {
      void runRefresh(null);
    },
    refreshFeed: (id: string) => {
      void runRefresh(id);
    },
    importOpml,
    exportOpml,
    generateDigest,
    openDigest,
    deleteDigest,
    extractCurrent,
    summarize,
    translate,
    saveNote,
    saveKb,
    openOriginal,
  };
}

export type RssController = ReturnType<typeof useRssController>;
