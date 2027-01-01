// panels/gallery/useGallery.ts — 图库/相册面板控制器（W9-B）：三态 + 内核降级 + 列表/相册/标签/回收站/灯箱/多选动作。
// 只经 PanelProps.kernel（rpc）访问 gallery ns；导入用 host.dialog.openFile 取路径后交 gallery/ingest。
// 状态派生说明（react-hooks v7 + W8 ref 竞态教训）：
//   · effect 里只发请求、在回调里落状态（不在同步段 setState）；「加载中/就绪/错误」由已落库结果 + 当前视图派生；
//   · 动作读闭包里的当前 state（handler 每次渲染重建）；需要「最新值」的归并一律函数式 setState；
//   · 存活标记 aliveRef 只在挂载 effect 里写、异步回调里读。

import { useCallback, useEffect, useRef, useState } from "react";
import type { KernelConnState } from "@/kernel/types";
import * as api from "./api";
import { createGalleryT } from "./i18n";
import {
  DEFAULT_VIEW,
  GALLERY_HASH,
  assetDeepLink,
  assetParamOf,
  buildListOptions,
  isKernelUsable,
  parseTagsInput,
  type AssetSort,
  type GalleryT,
  type GalleryView,
} from "./logic";
import type {
  Album,
  CaptionMode,
  GalleryAsset,
  GalleryErrorInfo,
  TagCount,
  TrashEntry,
} from "./types";
import type { PanelProps } from "../types";

export const PAGE_SIZE = 100;

export interface BootState {
  state: "loading" | "ready" | "error";
  error: GalleryErrorInfo | null;
}

export interface AssetsState {
  state: "loading" | "ready" | "error";
  error: GalleryErrorInfo | null;
}

export interface TrashState {
  state: "idle" | "loading" | "ready" | "error";
  entries: TrashEntry[];
  error: GalleryErrorInfo | null;
}

export interface GalleryController {
  t: GalleryT;
  kernelState: KernelConnState;
  kernelUsable: boolean;
  boot: BootState;
  albums: Album[];
  tags: TagCount[];
  view: GalleryView;
  setView: (view: GalleryView) => void;
  sort: AssetSort;
  setSort: (sort: AssetSort) => void;
  searchText: string;
  setSearchText: (text: string) => void;
  appliedSearch: string;
  submitSearch: () => void;
  clearSearch: () => void;
  assets: GalleryAsset[];
  total: number;
  assetsState: AssetsState;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  refresh: () => void;
  retryBoot: () => void;
  selected: ReadonlySet<string>;
  toggleSelect: (id: string) => void;
  clearSelection: () => void;
  selectAllVisible: () => void;
  addSelectedToAlbum: (albumId: string) => void;
  tagSelected: (raw: string) => Promise<boolean>;
  deleteSelected: () => void;
  createAlbum: (name: string) => Promise<boolean>;
  deleteAlbum: (id: string) => void;
  importing: boolean;
  importImage: () => void;
  activeId: string | null;
  activeAsset: GalleryAsset | null;
  activeIndex: number;
  openLightbox: (id: string) => void;
  closeLightbox: () => void;
  showPrev: () => void;
  showNext: () => void;
  toggleFavorite: (asset: GalleryAsset) => void;
  addAssetTag: (asset: GalleryAsset, raw: string) => Promise<boolean>;
  removeAssetTag: (asset: GalleryAsset, tag: string) => void;
  setAssetAlbum: (asset: GalleryAsset, albumId: string, member: boolean) => void;
  captioning: boolean;
  runCaption: (ids: string[], mode: CaptionMode) => void;
  trashState: TrashState;
  restoreTrash: (ids: string[]) => void;
  purgeTrash: (ids: string[] | null) => void;
  retryTrash: () => void;
  actionError: GalleryErrorInfo | null;
  clearActionError: () => void;
  notice: string | null;
}

interface FetchedAsset {
  id: string;
  asset: GalleryAsset | null;
}

interface TrashLoaded {
  tick: number;
  entries: TrashEntry[];
  error: GalleryErrorInfo | null;
}

const IDLE_TRASH: TrashState = { state: "idle", entries: [], error: null };

export function useGallery(props: PanelProps): GalleryController {
  const { kernel, i18n, host, navigate, events } = props;
  const t = createGalleryT(i18n);

  // ── 内核连接状态 ──
  const [kernelState, setKernelState] = useState<KernelConnState>(() => kernel.status().state);
  useEffect(() => {
    const unsubscribe = kernel.subscribeStatus((s) => {
      setKernelState(s.state);
    });
    return unsubscribe;
  }, [kernel]);
  const kernelUsable = isKernelUsable(kernelState);

  // ── 状态 ──
  const [boot, setBoot] = useState<BootState>({ state: "loading", error: null });
  const [albums, setAlbums] = useState<Album[]>([]);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [view, setViewState] = useState<GalleryView>(DEFAULT_VIEW);
  const [sort, setSortState] = useState<AssetSort>("createdAt");
  const [searchText, setSearchText] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [assets, setAssets] = useState<GalleryAsset[]>([]);
  const [total, setTotal] = useState(0);
  const [assetsState, setAssetsState] = useState<AssetsState>({ state: "loading", error: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [importing, setImporting] = useState(false);
  const [captioning, setCaptioning] = useState(false);
  const [actionError, setActionError] = useState<GalleryErrorInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(() => assetParamOf(props.params));
  const [fetched, setFetched] = useState<FetchedAsset | null>(null);
  const [trashLoaded, setTrashLoaded] = useState<TrashLoaded | null>(null);
  const [bootTick, setBootTick] = useState(0);
  const [assetsTick, setAssetsTick] = useState(0);
  const [albumsTick, setAlbumsTick] = useState(0);
  const [trashTick, setTrashTick] = useState(0);

  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const fail = useCallback((err: unknown): void => {
    setActionError(api.toGalleryError(err));
  }, []);

  // 壳派发 params 事件（如 draw 的「在图库中查看」navigate `#/gallery?asset=<id>`）→ 开关灯箱。
  useEffect(() => {
    const off = events.on("params", (next) => {
      setActiveId(assetParamOf(next));
    });
    return off;
  }, [events]);

  // ── 启动：相册 + 标签（boot 三态）──
  useEffect(() => {
    if (!kernelUsable) return;
    let alive = true;
    void (async () => {
      try {
        const [albumList, tagList] = await Promise.all([
          api.listAlbums(kernel),
          api.listTags(kernel),
        ]);
        if (!alive) return;
        setAlbums(albumList);
        setTags(tagList);
        setBoot({ state: "ready", error: null });
      } catch (err) {
        if (!alive) return;
        setBoot({ state: "error", error: api.toGalleryError(err) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelUsable, bootTick]);

  // ── 相册/标签静默刷新（变更之后；失败不打断主区）──
  useEffect(() => {
    if (!kernelUsable || albumsTick === 0) return;
    let alive = true;
    void (async () => {
      try {
        const [albumList, tagList] = await Promise.all([
          api.listAlbums(kernel),
          api.listTags(kernel),
        ]);
        if (!alive) return;
        setAlbums(albumList);
        setTags(tagList);
      } catch {
        /* 静默：侧栏计数留待下次刷新 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelUsable, albumsTick]);

  // ── 资产列表：视图 / 搜索 / 排序变化或静默刷新（回收站视图不拉）──
  useEffect(() => {
    if (!kernelUsable || boot.state !== "ready" || view.kind === "trash") return;
    let alive = true;
    const options = buildListOptions(view, { q: appliedSearch, sort, limit: PAGE_SIZE, offset: 0 });
    void (async () => {
      try {
        const res =
          appliedSearch.trim() !== ""
            ? await api.queryAssets(kernel, options)
            : await api.listAssets(kernel, options);
        if (!alive) return;
        setAssets(res.items);
        setTotal(res.total);
        setAssetsState({ state: "ready", error: null });
        setSelected((prev) => {
          if (prev.size === 0) return prev;
          const keep = new Set<string>();
          for (const id of prev) if (res.items.some((a) => a.id === id)) keep.add(id);
          return keep.size === prev.size ? prev : keep;
        });
      } catch (err) {
        if (!alive) return;
        setAssetsState({ state: "error", error: api.toGalleryError(err) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelUsable, boot.state, view, appliedSearch, sort, assetsTick]);

  // ── 深链灯箱：`?asset=<id>` 不在当前列表时用 gallery/get 补取 ──
  const activeInList = activeId !== null && assets.some((a) => a.id === activeId);
  useEffect(() => {
    if (!kernelUsable || activeId === null || activeInList) return;
    let alive = true;
    const id = activeId;
    void (async () => {
      try {
        const asset = await api.getAsset(kernel, id);
        if (!alive) return;
        setFetched({ id, asset });
        if (asset === null) {
          setActiveId(null);
          setActionError({ code: "gallery/asset-not-found", message: "" });
        }
      } catch (err) {
        if (!alive) return;
        setActiveId(null);
        setActionError(api.toGalleryError(err));
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelUsable, activeId, activeInList]);

  // ── 回收站列表（仅回收站视图）──
  const isTrashView = view.kind === "trash";
  useEffect(() => {
    if (!kernelUsable || !isTrashView) return;
    let alive = true;
    const tick = trashTick;
    void (async () => {
      try {
        const entries = await api.listTrash(kernel);
        if (!alive) return;
        setTrashLoaded({ tick, entries, error: null });
      } catch (err) {
        if (!alive) return;
        setTrashLoaded({ tick, entries: [], error: api.toGalleryError(err) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelUsable, isTrashView, trashTick]);

  let trashState: TrashState;
  if (!isTrashView) trashState = IDLE_TRASH;
  else if (trashLoaded === null || trashLoaded.tick !== trashTick) {
    trashState = { state: "loading", entries: [], error: null };
  } else if (trashLoaded.error !== null) {
    trashState = { state: "error", entries: [], error: trashLoaded.error };
  } else {
    trashState = { state: "ready", entries: trashLoaded.entries, error: null };
  }

  // ── 派生：灯箱当前资产 / 序号 ──
  const activeInListAsset =
    activeId === null ? null : (assets.find((a) => a.id === activeId) ?? null);
  const fetchedAsset =
    activeId !== null && fetched !== null && fetched.id === activeId ? fetched.asset : null;
  const activeAsset = activeInListAsset ?? fetchedAsset;
  const activeIndex = activeId === null ? -1 : assets.findIndex((a) => a.id === activeId);
  const hasMore = view.kind !== "trash" && assets.length < total;

  // ── 本地归并 ──
  const replaceAsset = useCallback((updated: GalleryAsset): void => {
    setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    setFetched((prev) =>
      prev !== null && prev.id === updated.id ? { id: updated.id, asset: updated } : prev
    );
  }, []);

  const refreshAsset = useCallback(
    async (id: string): Promise<void> => {
      try {
        const fresh = await api.getAsset(kernel, id);
        if (aliveRef.current && fresh !== null) replaceAsset(fresh);
      } catch {
        /* 静默：列表稍后刷新 */
      }
    },
    [kernel, replaceAsset]
  );

  /** 查询条件变化：清选择 + 进入加载态 + 触发重拉（handler 内调用，不在 effect 同步段）。 */
  const beginQueryReset = useCallback((): void => {
    setSelected(new Set<string>());
    setAssetsState({ state: "loading", error: null });
    setAssetsTick((n) => n + 1);
  }, []);

  const refreshQuiet = useCallback((): void => {
    setAssetsTick((n) => n + 1);
    setAlbumsTick((n) => n + 1);
  }, []);

  // ── 视图 / 搜索 / 排序 ──
  const setView = (next: GalleryView): void => {
    setViewState(next);
    beginQueryReset();
  };

  const setSort = (next: AssetSort): void => {
    setSortState(next);
    beginQueryReset();
  };

  const submitSearch = (): void => {
    setAppliedSearch(searchText.trim());
    beginQueryReset();
  };

  const clearSearch = (): void => {
    setSearchText("");
    if (appliedSearch !== "") {
      setAppliedSearch("");
      beginQueryReset();
    }
  };

  const refresh = (): void => {
    setAssetsState({ state: "loading", error: null });
    setAssetsTick((n) => n + 1);
    setAlbumsTick((n) => n + 1);
    if (isTrashView) setTrashTick((n) => n + 1);
  };

  const retryBoot = (): void => {
    setBoot({ state: "loading", error: null });
    setAssetsState({ state: "loading", error: null });
    setBootTick((n) => n + 1);
  };

  // ── 分页 ──
  const loadMore = (): void => {
    // hasMore 已含「非回收站视图」条件（回收站视图不适用分页）
    if (loadingMore || !hasMore) return;
    const offset = assets.length;
    const options = buildListOptions(view, { q: appliedSearch, sort, limit: PAGE_SIZE, offset });
    setLoadingMore(true);
    void (async () => {
      try {
        const res =
          appliedSearch.trim() !== ""
            ? await api.queryAssets(kernel, options)
            : await api.listAssets(kernel, options);
        if (!aliveRef.current) return;
        setAssets((prev) => [...prev, ...res.items]);
        setTotal(res.total);
        setAssetsState({ state: "ready", error: null });
      } catch (err) {
        if (aliveRef.current) fail(err);
      } finally {
        if (aliveRef.current) setLoadingMore(false);
      }
    })();
  };

  // ── 多选 ──
  const toggleSelect = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const clearSelection = (): void => {
    setSelected(new Set<string>());
  };

  const selectAllVisible = (): void => {
    setSelected(new Set(assets.map((a) => a.id)));
  };

  const addSelectedToAlbum = (albumId: string): void => {
    const ids = [...selected];
    if (ids.length === 0) return;
    setActionError(null);
    void (async () => {
      try {
        const res = await api.addToAlbum(kernel, albumId, ids);
        if (!aliveRef.current) return;
        setSelected(new Set<string>());
        setNotice(t("panels.gallery.notice.addedToAlbum", { count: res.updated }));
        refreshQuiet();
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  const tagSelected = async (raw: string): Promise<boolean> => {
    const ids = [...selected];
    if (ids.length === 0) return false;
    const tagsToAdd = parseTagsInput(raw);
    if (tagsToAdd.length === 0) {
      setActionError({ code: "gallery/empty-tags", message: "" });
      return false;
    }
    setActionError(null);
    try {
      const res = await api.addTags(kernel, ids, tagsToAdd);
      if (!aliveRef.current) return true;
      setSelected(new Set<string>());
      setNotice(t("panels.gallery.notice.tagged", { count: res.ids.length }));
      refreshQuiet();
      return true;
    } catch (err) {
      if (aliveRef.current) fail(err);
      return false;
    }
  };

  const deleteSelected = (): void => {
    const ids = [...selected];
    if (ids.length === 0) return;
    setActionError(null);
    void (async () => {
      try {
        const res = await api.deleteAssets(kernel, ids);
        if (!aliveRef.current) return;
        setSelected(new Set<string>());
        setNotice(t("panels.gallery.notice.deleted", { count: res.count }));
        setActiveId((prev) => (prev !== null && ids.includes(prev) ? null : prev));
        refreshQuiet();
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  // ── 相册 CRUD ──
  const createAlbum = async (name: string): Promise<boolean> => {
    const trimmed = name.trim();
    if (trimmed === "") return false;
    setActionError(null);
    try {
      const album = await api.createAlbum(kernel, trimmed, {});
      if (!aliveRef.current) return true;
      setAlbums((prev) => (prev.some((a) => a.id === album.id) ? prev : [...prev, album]));
      setAlbumsTick((n) => n + 1);
      setNotice(t("panels.gallery.notice.albumCreated", { name: album.name }));
      return true;
    } catch (err) {
      if (aliveRef.current) fail(err);
      return false;
    }
  };

  const deleteAlbum = (id: string): void => {
    setActionError(null);
    void (async () => {
      try {
        const res = await api.deleteAlbum(kernel, id);
        if (!aliveRef.current) return;
        setAlbums((prev) => prev.filter((a) => a.id !== id));
        setViewState((prev) =>
          prev.kind === "album" && prev.albumId === id ? DEFAULT_VIEW : prev
        );
        setNotice(t("panels.gallery.notice.albumDeleted", { count: res.updatedAssets }));
        refreshQuiet();
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  // ── 导入 ──
  const importImage = (): void => {
    void (async () => {
      setActionError(null);
      let path = "";
      try {
        path = await host.dialog.openFile({
          filters: [
            {
              name: t("panels.gallery.import.filterName"),
              extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif"],
            },
          ],
        });
      } catch (err) {
        if (aliveRef.current) fail(err);
        return;
      }
      if (path.trim() === "") return; // 用户取消
      setImporting(true);
      try {
        const res = await api.ingestFile(kernel, { path });
        if (!aliveRef.current) return;
        setNotice(
          res.deduped
            ? t("panels.gallery.notice.importDeduped")
            : t("panels.gallery.notice.imported")
        );
        refreshQuiet();
        beginQueryReset();
      } catch (err) {
        if (aliveRef.current) fail(err);
      } finally {
        if (aliveRef.current) setImporting(false);
      }
    })();
  };

  // ── 灯箱 ──
  const openLightbox = (id: string): void => {
    setActiveId(id);
    navigate(assetDeepLink(id), { replace: true });
  };

  const closeLightbox = (): void => {
    setActiveId(null);
    navigate(GALLERY_HASH, { replace: true });
  };

  const showPrev = (): void => {
    if (activeIndex <= 0) return;
    const target = assets[activeIndex - 1];
    if (target === undefined) return;
    setActiveId(target.id);
    navigate(assetDeepLink(target.id), { replace: true });
  };

  const showNext = (): void => {
    if (activeIndex < 0 || activeIndex >= assets.length - 1) return;
    const target = assets[activeIndex + 1];
    if (target === undefined) return;
    setActiveId(target.id);
    navigate(assetDeepLink(target.id), { replace: true });
  };

  const toggleFavorite = (asset: GalleryAsset): void => {
    setActionError(null);
    void (async () => {
      try {
        const updated = await api.setFavorite(kernel, asset.id, !asset.favorite);
        if (!aliveRef.current) return;
        replaceAsset(updated);
        if (view.kind === "favorites") refreshQuiet();
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  const addAssetTag = async (asset: GalleryAsset, raw: string): Promise<boolean> => {
    const tagsToAdd = parseTagsInput(raw);
    if (tagsToAdd.length === 0) return false;
    setActionError(null);
    try {
      await api.addTags(kernel, [asset.id], tagsToAdd);
      if (!aliveRef.current) return true;
      await refreshAsset(asset.id);
      setAlbumsTick((n) => n + 1);
      setNotice(t("panels.gallery.notice.tagsAdded", { tags: tagsToAdd.join(", ") }));
      return true;
    } catch (err) {
      if (aliveRef.current) fail(err);
      return false;
    }
  };

  const removeAssetTag = (asset: GalleryAsset, tag: string): void => {
    setActionError(null);
    void (async () => {
      try {
        await api.removeTags(kernel, [asset.id], [tag]);
        if (!aliveRef.current) return;
        await refreshAsset(asset.id);
        setAlbumsTick((n) => n + 1);
        setNotice(t("panels.gallery.notice.tagRemoved", { tag }));
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  const setAssetAlbum = (asset: GalleryAsset, albumId: string, member: boolean): void => {
    setActionError(null);
    void (async () => {
      try {
        if (member) {
          await api.addToAlbum(kernel, albumId, [asset.id]);
        } else {
          await api.removeFromAlbum(kernel, albumId, [asset.id]);
        }
        if (!aliveRef.current) return;
        await refreshAsset(asset.id);
        setAlbumsTick((n) => n + 1);
        // 相册视图里移出成员 / 各视图的相册角标 → 静默重拉列表
        setAssetsTick((n) => n + 1);
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  // ── AI 打标 / 描述（gallery/caption）──
  const runCaption = (ids: string[], mode: CaptionMode): void => {
    if (ids.length === 0 || captioning) return;
    setActionError(null);
    setCaptioning(true);
    void (async () => {
      try {
        const res = await api.captionAssets(kernel, ids, { mode });
        if (!aliveRef.current) return;
        setNotice(t("panels.gallery.caption.notice", { updated: res.updated, failed: res.failed }));
        if (res.updated === 0 && res.failed > 0) {
          const firstFail = res.results.find((r) => !r.ok);
          if (firstFail !== undefined && firstFail.code !== null) {
            setActionError({ code: firstFail.code, message: firstFail.error ?? "" });
          }
        }
        const active = activeId;
        if (active !== null && ids.includes(active)) await refreshAsset(active);
        setAssetsTick((n) => n + 1);
        setAlbumsTick((n) => n + 1);
      } catch (err) {
        if (aliveRef.current) fail(err);
      } finally {
        if (aliveRef.current) setCaptioning(false);
      }
    })();
  };

  // ── 回收站 ──
  const restoreTrash = (ids: string[]): void => {
    if (ids.length === 0) return;
    setActionError(null);
    void (async () => {
      try {
        const res = await api.restoreAssets(kernel, ids);
        if (!aliveRef.current) return;
        setNotice(t("panels.gallery.notice.restored", { count: res.count }));
        setTrashTick((n) => n + 1);
        refreshQuiet();
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  const purgeTrash = (ids: string[] | null): void => {
    setActionError(null);
    void (async () => {
      try {
        const res = await api.purgeTrash(kernel, ids);
        if (!aliveRef.current) return;
        setNotice(t("panels.gallery.notice.purged", { count: res.count }));
        setTrashTick((n) => n + 1);
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  const retryTrash = (): void => {
    setTrashLoaded(null);
    setTrashTick((n) => n + 1);
  };

  return {
    t,
    kernelState,
    kernelUsable,
    boot,
    albums,
    tags,
    view,
    setView,
    sort,
    setSort,
    searchText,
    setSearchText,
    appliedSearch,
    submitSearch,
    clearSearch,
    assets,
    total,
    assetsState,
    hasMore,
    loadingMore,
    loadMore,
    refresh,
    retryBoot,
    selected,
    toggleSelect,
    clearSelection,
    selectAllVisible,
    addSelectedToAlbum,
    tagSelected,
    deleteSelected,
    createAlbum,
    deleteAlbum,
    importing,
    importImage,
    activeId,
    activeAsset,
    activeIndex,
    openLightbox,
    closeLightbox,
    showPrev,
    showNext,
    toggleFavorite,
    addAssetTag,
    removeAssetTag,
    setAssetAlbum,
    captioning,
    runCaption,
    trashState,
    restoreTrash,
    purgeTrash,
    retryTrash,
    actionError,
    clearActionError: () => {
      setActionError(null);
    },
    notice,
  };
}
