// panels/video/useVideo.ts — 视频/播放器面板控制器（W9-C）：资料库（过滤/搜索/排序/标签/片单/文件夹）+ 播放页（续看/已看完/
// 连播/字幕/截帧→gallery/画中画）+ 壳条上报（NowPlayingController.reportVideo）。
// 播放页的 <video> 由 VideoPlayerPage 持有；本 hook 持有跨渲染的状态与内核调用（只经 PanelProps.kernel / host）。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getNowPlayingController } from "@/shell/nowplaying";
import type { PanelProps } from "../types";
import * as api from "./api";
import { createVideoT } from "./i18n";
import {
  buildListOptions,
  collectTags,
  formatDuration,
  nextInQueue,
  parsePlainSubtitle,
  parseVttCues,
  PIP_WINDOW,
  pipHash,
  pipLabel,
  videoErrorKey,
} from "./logic";
import type {
  SubtitleCue,
  VideoErrorInfo,
  VideoFilter,
  VideoItem,
  VideoOrder,
  VideoPlaylist,
  VideoSort,
  VideoSubtitleRecord,
} from "./types";

const SAVE_THROTTLE_MS = 5000;

export interface VideoBanner {
  code: string;
  message: string;
}

function applyTo(list: VideoItem[], next: VideoItem): VideoItem[] {
  let changed = false;
  const out = list.map((it) => {
    if (it.id !== next.id) return it;
    changed = true;
    return next;
  });
  return changed ? out : list;
}

export function useVideo(props: Pick<PanelProps, "kernel" | "host" | "i18n">) {
  const { kernel, host, i18n } = props;
  const t = useMemo(() => createVideoT(i18n), [i18n]);
  const [controller] = useState(() => getNowPlayingController());

  // ── 资料库状态 ───────────────────────────────────────────────────────────
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [bootError, setBootError] = useState<VideoErrorInfo | null>(null);
  const [filter, setFilterRaw] = useState<VideoFilter>("all");
  const [tag, setTag] = useState<string | null>(null);
  const [playlistSel, setPlaylistSel] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<VideoSort>("default");
  const [order, setOrder] = useState<VideoOrder>("default");
  const [items, setItems] = useState<VideoItem[]>([]);
  const [allItems, setAllItems] = useState<VideoItem[]>([]);
  const [playlists, setPlaylists] = useState<VideoPlaylist[]>([]);
  const [roots, setRoots] = useState<string[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [allLoaded, setAllLoaded] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [banner, setBanner] = useState<VideoBanner | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dataTick, setDataTick] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);

  // ── 播放页状态 ───────────────────────────────────────────────────────────
  const [selectedItem, setSelectedItem] = useState<VideoItem | null>(null);
  const [autoplay, setAutoplay] = useState(true);
  const [subtitles, setSubtitles] = useState<VideoSubtitleRecord[]>([]);
  const [subtitleName, setSubtitleName] = useState("");
  const [subtitleFormat, setSubtitleFormat] = useState<"vtt" | "text" | null>(null);
  const [subtitleRaw, setSubtitleRaw] = useState("");
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [subtitlePlain, setSubtitlePlain] = useState<string[]>([]);
  const [subtitleDelayMs, setSubtitleDelayMs] = useState(0);
  const [captureBusy, setCaptureBusy] = useState(false);

  // 外部系统桥（refs 只在事件处理器 / effect 中读写；render 期不触碰 —— eslint react-hooks/refs）
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  /** 当前打开的播放项：state 供渲染，ref 供异步回调判定（同一事件处理器内同步写二者，无首帧竞态）。 */
  const selectedItemRef = useRef<VideoItem | null>(null);
  const setSelected = useCallback((next: VideoItem | null): void => {
    selectedItemRef.current = next;
    setSelectedItem(next);
  }, []);
  const lastKnownRef = useRef<{ id: string; posMs: number; durMs: number }>({
    id: "",
    posMs: 0,
    durMs: 0,
  });
  const lastSaveRef = useRef<{ id: string; at: number }>({ id: "", at: 0 });

  // ── 启动：库根 + 片单 ────────────────────────────────────────────────────
  useEffect(() => {
    let alive = true;
    void (async () => {
      setPhase("loading");
      setBootError(null);
      try {
        const [rootsV, playlistsV] = await Promise.all([
          api.listLibraryRoots(kernel),
          api.listPlaylists(kernel),
        ]);
        if (!alive) return;
        setRoots(rootsV);
        setPlaylists(playlistsV);
        setPhase("ready");
      } catch (err) {
        if (!alive) return;
        setBootError(api.toVideoError(err));
        setPhase("error");
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, reloadTick]);

  const reloadPlaylists = useCallback(async (): Promise<void> => {
    try {
      const list = await api.listPlaylists(kernel);
      if (aliveRef.current) setPlaylists(list);
    } catch (err) {
      if (aliveRef.current) setBanner(api.toVideoError(err));
    }
  }, [kernel]);

  // ── 列表（过滤/搜索/排序/片单/标签）──────────────────────────────────────
  useEffect(() => {
    if (phase !== "ready") return;
    let alive = true;
    const options = buildListOptions({
      filter,
      query,
      ...(playlistSel !== null ? { playlistId: playlistSel } : {}),
      ...(tag !== null ? { tag } : {}),
      sort,
      order,
    });
    void (async () => {
      setListLoading(true);
      try {
        const list = await api.list(kernel, options);
        if (!alive) return;
        setItems(list);
        setListLoading(false);
      } catch (err) {
        if (!alive) return;
        const info = api.toVideoError(err);
        setListLoading(false);
        setItems([]);
        setBanner(info);
        if (info.code === "video/playlist-not-found") setPlaylistSel(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [phase, kernel, filter, query, playlistSel, tag, sort, order, dataTick]);

  // ── 全量（标签云 / 继续观看队列 / 空态判定）──────────────────────────────
  useEffect(() => {
    if (phase !== "ready") return;
    let alive = true;
    void (async () => {
      try {
        const list = await api.list(kernel, { filter: "all" });
        if (alive) {
          setAllItems(list);
          setAllLoaded(true);
        }
      } catch {
        /* 全量拉取失败不阻断主列表 */
        if (alive) setAllLoaded(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [phase, kernel, dataTick]);

  // 离开面板：收起壳条上的视频态（不触碰音频控制器）
  useEffect(() => {
    return () => {
      controller.reportVideo(null);
    };
  }, [controller]);

  // ── 条目更新 ─────────────────────────────────────────────────────────────
  const applyItem = useCallback((next: VideoItem): void => {
    setItems((prev) => applyTo(prev, next));
    setAllItems((prev) => applyTo(prev, next));
    if (selectedItemRef.current !== null && selectedItemRef.current.id === next.id) {
      selectedItemRef.current = next;
      setSelectedItem(next);
    }
  }, []);

  const saveProgress = useCallback(
    async (id: string, positionMs: number): Promise<void> => {
      try {
        const next = await api.updateProgress(kernel, id, positionMs);
        if (aliveRef.current) applyItem(next);
      } catch (err) {
        const info = api.toVideoError(err);
        if (aliveRef.current && info.code !== "video/not-found") setBanner(info);
      }
    },
    [applyItem, kernel]
  );

  const loadSubtitlesFor = useCallback(
    async (id: string, rescan: boolean): Promise<void> => {
      try {
        let list = rescan ? [] : await api.listSubtitles(kernel, id);
        if (rescan || list.length === 0) {
          const registered = await api.registerSubtitles(kernel, id);
          list = registered.subtitles;
        }
        if (selectedItemRef.current?.id !== id) return;
        setSubtitles(list);
      } catch {
        if (selectedItemRef.current?.id === id) setSubtitles([]);
      }
    },
    [kernel]
  );

  const resetSubtitleState = useCallback((): void => {
    setSubtitles([]);
    setSubtitleName("");
    setSubtitleFormat(null);
    setSubtitleRaw("");
    setSubtitleCues([]);
    setSubtitlePlain([]);
    setSubtitleDelayMs(0);
  }, []);

  const openItem = useCallback(
    (item: VideoItem): void => {
      setBanner(null);
      setNotice(null);
      setSelected(item);
      lastKnownRef.current = { id: item.id, posMs: item.lastPositionMs, durMs: item.durationMs };
      lastSaveRef.current = { id: "", at: 0 };
      resetSubtitleState();
      void loadSubtitlesFor(item.id, false);
    },
    [loadSubtitlesFor, resetSubtitleState, setSelected]
  );

  const closePlayer = useCallback((): void => {
    const cur = selectedItemRef.current;
    if (cur !== null) {
      const lk = lastKnownRef.current;
      if (lk.id === cur.id) {
        lastSaveRef.current = { id: cur.id, at: Date.now() };
        void saveProgress(cur.id, lk.posMs);
      }
    }
    controller.reportVideo(null);
    setSelected(null);
    resetSubtitleState();
    setDataTick((n) => n + 1);
  }, [controller, resetSubtitleState, saveProgress, setSelected]);

  /** 播放页 timeupdate：同步壳条 + 节流写回 video/updateProgress（续看位置）。 */
  const reportTime = useCallback(
    (positionMs: number, durationMs: number, playing: boolean): void => {
      const cur = selectedItemRef.current;
      if (cur === null) return;
      const pos = Number.isFinite(positionMs) ? Math.max(0, Math.round(positionMs)) : 0;
      const dur = Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0;
      const effectiveDur = dur > 0 ? dur : cur.durationMs;
      lastKnownRef.current = { id: cur.id, posMs: pos, durMs: effectiveDur };
      controller.reportVideo({
        id: cur.id,
        title: cur.title,
        subtitle: formatDuration(effectiveDur),
        playing,
        progressMs: pos,
        durationMs: effectiveDur,
      });
      const last = lastSaveRef.current;
      const now = Date.now();
      if (last.id !== cur.id || now - last.at >= SAVE_THROTTLE_MS) {
        lastSaveRef.current = { id: cur.id, at: now };
        void saveProgress(cur.id, pos);
      }
    },
    [controller, saveProgress]
  );

  /** 播放/暂停事件：更新壳条；暂停时立即写回进度。 */
  const reportPlaying = useCallback(
    (playing: boolean): void => {
      const cur = selectedItemRef.current;
      if (cur === null) return;
      const lk = lastKnownRef.current;
      const pos = lk.id === cur.id ? lk.posMs : cur.lastPositionMs;
      const dur = lk.id === cur.id && lk.durMs > 0 ? lk.durMs : cur.durationMs;
      controller.reportVideo({
        id: cur.id,
        title: cur.title,
        subtitle: formatDuration(dur),
        playing,
        progressMs: pos,
        durationMs: dur,
      });
      if (!playing && lk.id === cur.id) {
        lastSaveRef.current = { id: cur.id, at: Date.now() };
        void saveProgress(cur.id, pos);
      }
    },
    [controller, saveProgress]
  );

  /** 播放结束：写回末尾位置（≥90% 由内核自动标已看完）；连播开启且队列有下一项 → 自动切下一集。 */
  const handleEnded = useCallback((): void => {
    const cur = selectedItemRef.current;
    if (cur === null) return;
    const lk = lastKnownRef.current;
    const endPos =
      lk.id === cur.id && lk.durMs > 0 ? lk.durMs : Math.max(cur.durationMs, cur.lastPositionMs);
    lastSaveRef.current = { id: cur.id, at: Date.now() };
    void saveProgress(cur.id, endPos);
    if (autoplay) {
      const queue = items.length > 0 ? items : allItems;
      const next = nextInQueue(queue.length > 0 ? queue : [cur], cur.id);
      if (next !== null) {
        openItem(next);
        return;
      }
    }
    controller.reportVideo({
      id: cur.id,
      title: cur.title,
      subtitle: formatDuration(endPos),
      playing: false,
      progressMs: endPos,
      durationMs: endPos,
    });
  }, [allItems, autoplay, controller, items, openItem, saveProgress]);

  // ── 播放页动作 ───────────────────────────────────────────────────────────
  const markWatched = useCallback(
    async (id: string, watched: boolean): Promise<void> => {
      setBanner(null);
      try {
        const next = await api.markWatched(kernel, id, watched);
        if (aliveRef.current) applyItem(next);
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      }
    },
    [applyItem, kernel]
  );

  const updateTitle = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      const clean = title.trim();
      if (clean === "") return false;
      setBanner(null);
      try {
        const next = await api.update(kernel, id, { title: clean });
        if (aliveRef.current) applyItem(next);
        return true;
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
        return false;
      }
    },
    [applyItem, kernel]
  );

  const setItemTags = useCallback(
    async (id: string, tags: string[]): Promise<void> => {
      const clean = [...new Set(tags.map((tg) => tg.trim()).filter((tg) => tg !== ""))];
      setBanner(null);
      try {
        const next = await api.update(kernel, id, { tags: clean });
        if (aliveRef.current) applyItem(next);
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      }
    },
    [applyItem, kernel]
  );

  const probeItem = useCallback(
    async (id: string): Promise<void> => {
      setBanner(null);
      try {
        const res = await api.probe(kernel, id);
        if (!aliveRef.current) return;
        applyItem(res.item);
        if (!res.probed) setNotice(t("panel.video.player.unsupported"));
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      }
    },
    [applyItem, kernel, t]
  );

  const removeItem = useCallback(
    async (id: string): Promise<void> => {
      setBanner(null);
      setNotice(null);
      try {
        await api.remove(kernel, id);
        if (!aliveRef.current) return;
        if (selectedItemRef.current?.id === id) {
          controller.reportVideo(null);
          setSelected(null);
          resetSubtitleState();
        }
        setDataTick((n) => n + 1);
        await reloadPlaylists();
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      }
    },
    [controller, kernel, reloadPlaylists, resetSubtitleState, setSelected]
  );

  // ── 字幕 ─────────────────────────────────────────────────────────────────
  const selectSubtitle = useCallback(
    async (name: string): Promise<void> => {
      const id = selectedItemRef.current?.id ?? null;
      if (id === null) return;
      setBanner(null);
      if (name === "") {
        setSubtitleName("");
        setSubtitleFormat(null);
        setSubtitleRaw("");
        setSubtitleCues([]);
        setSubtitlePlain([]);
        return;
      }
      try {
        const res = await api.getSubtitle(kernel, id, name);
        if (selectedItemRef.current?.id !== id) return;
        setSubtitleName(name);
        setSubtitleFormat(res.format);
        setSubtitleRaw(res.text);
        if (res.format === "vtt") {
          setSubtitleCues(parseVttCues(res.text));
          setSubtitlePlain([]);
        } else {
          setSubtitleCues([]);
          setSubtitlePlain(parsePlainSubtitle(res.text));
        }
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      }
    },
    [kernel]
  );

  const rescanSubtitles = useCallback((): void => {
    const id = selectedItemRef.current?.id ?? null;
    if (id !== null) void loadSubtitlesFor(id, true);
  }, [loadSubtitlesFor]);

  const setSubtitleDelay = useCallback((delayMs: number): void => {
    const clamped = Math.max(-30_000, Math.min(30_000, Math.round(delayMs)));
    setSubtitleDelayMs(clamped);
  }, []);

  // ── 截帧 → gallery.ingest（+ video/saveThumb 写海报）─────────────────────
  const captureToGallery = useCallback(
    async (dataBase64: string): Promise<void> => {
      const cur = selectedItemRef.current;
      if (cur === null) return;
      setBanner(null);
      setNotice(null);
      setCaptureBusy(true);
      try {
        const res = await api.ingestFrame(kernel, {
          dataBase64,
          filename: `${cur.id}-frame.jpg`,
          sourceRef: cur.id,
          tags: ["video"],
          createdAt: new Date().toISOString(),
        });
        try {
          const updated = await api.saveThumb(kernel, cur.id, dataBase64, { mime: "image/jpeg" });
          if (aliveRef.current) applyItem(updated);
        } catch {
          /* 写海报失败不影响已入库的截帧 */
        }
        if (aliveRef.current) setNotice(t("panel.video.notice.captured", { id: res.assetId }));
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      } finally {
        if (aliveRef.current) setCaptureBusy(false);
      }
    },
    [applyItem, kernel, t]
  );

  // ── 画中画（#/video?mini=<id>；label pip-<id>；先开次级窗口再 setMiniMode）──
  const openPip = useCallback(async (): Promise<void> => {
    const cur = selectedItemRef.current;
    if (cur === null) return;
    setBanner(null);
    const label = pipLabel(cur.id);
    try {
      await host.window.openSecondary({
        label,
        hash: pipHash(cur.id),
        width: PIP_WINDOW.width,
        height: PIP_WINDOW.height,
        title: `pip · ${cur.id}`,
      });
      await host.window.setMiniMode(label, true);
      if (aliveRef.current) setNotice(t("panel.video.player.pipOpened"));
    } catch (err) {
      if (aliveRef.current) {
        setBanner({ code: "ui/pip-failed", message: api.toVideoError(err).message });
      }
    }
  }, [host, t]);

  // ── 资料库动作：添加文件 / 扫描文件夹 / 移除文件夹 ───────────────────────
  const addFile = useCallback(async (): Promise<void> => {
    setBanner(null);
    setNotice(null);
    try {
      const picked = await host.dialog.openFile({
        filters: [{ name: "Video", extensions: ["mp4", "webm", "mkv", "mov", "m4v", "avi"] }],
      });
      if (picked === "") return;
      const res = await api.add(kernel, picked, { probe: true });
      if (!aliveRef.current) return;
      setNotice(t("panel.video.notice.added", { title: res.item?.title ?? picked }));
      setDataTick((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) setBanner(api.toVideoError(err));
    }
  }, [host, kernel, t]);

  const scanFolder = useCallback(
    async (input: string): Promise<boolean> => {
      const folder = input.trim();
      setBanner(null);
      setNotice(null);
      if (folder === "") {
        setBanner({ code: "ui/empty-path", message: "" });
        return false;
      }
      // W9-fix P1-2：不再经 host.fs.stat 预校验（host.fs 只允许 v6\files|v6\reports，普通用户目录一律
      // 被拒 ui/host-check-failed）。存在性/目录校验由内核 video/scan 负责（video/path-not-found），
      // 用户目录的绝对路径直接交给内核只读扫描。
      setScanBusy(true);
      try {
        const result = await api.scan(kernel, folder, { probe: true });
        if (!aliveRef.current) return true;
        setScanBusy(false);
        setNotice(
          t("panel.video.folder.scanned", {
            added: result.added,
            updated: result.updated,
            skipped: result.skipped,
          })
        );
        try {
          const rootsV = await api.listLibraryRoots(kernel);
          if (aliveRef.current) setRoots(rootsV);
        } catch {
          /* 忽略库根刷新失败 */
        }
        setDataTick((n) => n + 1);
        return true;
      } catch (err) {
        if (aliveRef.current) {
          setScanBusy(false);
          setBanner(api.toVideoError(err));
        }
        return false;
      }
    },
    [kernel, t]
  );

  const removeFolder = useCallback(
    async (folder: string): Promise<void> => {
      setBanner(null);
      setNotice(null);
      try {
        await api.removeFolder(kernel, folder, {});
        if (!aliveRef.current) return;
        const rootsV = await api.listLibraryRoots(kernel);
        if (aliveRef.current) setRoots(rootsV);
        setDataTick((n) => n + 1);
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      }
    },
    [kernel]
  );

  // ── 片单 ─────────────────────────────────────────────────────────────────
  const setFilter = useCallback((next: VideoFilter): void => {
    setFilterRaw(next);
    setPlaylistSel(null);
    setBanner(null);
  }, []);

  const selectPlaylist = useCallback((id: string | null): void => {
    setPlaylistSel(id);
    setFilterRaw("all");
    setTag(null);
    setBanner(null);
  }, []);

  const selectTag = useCallback((next: string | null): void => {
    setTag(next);
    setBanner(null);
  }, []);

  const createPlaylist = useCallback(
    async (name: string): Promise<boolean> => {
      const clean = name.trim();
      if (clean === "") return false;
      setBanner(null);
      try {
        await api.createPlaylist(kernel, clean, {});
        if (!aliveRef.current) return true;
        await reloadPlaylists();
        return true;
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
        return false;
      }
    },
    [kernel, reloadPlaylists]
  );

  const deletePlaylist = useCallback(
    async (id: string): Promise<void> => {
      setBanner(null);
      try {
        await api.deletePlaylist(kernel, id);
        if (!aliveRef.current) return;
        setPlaylistSel((prev) => (prev === id ? null : prev));
        await reloadPlaylists();
        setDataTick((n) => n + 1);
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      }
    },
    [kernel, reloadPlaylists]
  );

  const addToPlaylist = useCallback(
    async (playlistId: string, itemId: string): Promise<void> => {
      setBanner(null);
      setNotice(null);
      try {
        await api.addPlaylistItems(kernel, playlistId, [itemId]);
        if (!aliveRef.current) return;
        await reloadPlaylists();
        if (aliveRef.current) {
          setNotice(t("panel.video.playlists.added"));
          if (playlistSel === playlistId) setDataTick((n) => n + 1);
        }
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      }
    },
    [kernel, playlistSel, reloadPlaylists, t]
  );

  const removeFromPlaylist = useCallback(
    async (playlistId: string, itemId: string): Promise<void> => {
      setBanner(null);
      try {
        await api.removePlaylistItems(kernel, playlistId, [itemId]);
        if (!aliveRef.current) return;
        await reloadPlaylists();
        setDataTick((n) => n + 1);
      } catch (err) {
        if (aliveRef.current) setBanner(api.toVideoError(err));
      }
    },
    [kernel, reloadPlaylists]
  );

  const retry = useCallback((): void => {
    setReloadTick((n) => n + 1);
  }, []);

  const refresh = useCallback((): void => {
    setDataTick((n) => n + 1);
    void reloadPlaylists();
    void api
      .listLibraryRoots(kernel)
      .then((rootsV) => {
        if (aliveRef.current) setRoots(rootsV);
      })
      .catch(() => undefined);
  }, [kernel, reloadPlaylists]);

  const dismissBanner = useCallback((): void => {
    setBanner(null);
  }, []);

  const allTags = useMemo(() => collectTags(allItems), [allItems]);
  const selectedPlaylist =
    playlistSel === null ? null : (playlists.find((p) => p.id === playlistSel) ?? null);
  // 继续观看队列由 video 域 lastPositionMs 驱动（lastPositionMs>0 && !watched，按 lastPlayedAt 倒序）
  const continueQueue = useMemo(
    () =>
      allItems
        .filter((it) => it.lastPositionMs > 0 && !it.watched)
        .sort((a, b) => (b.lastPlayedAt ?? "").localeCompare(a.lastPlayedAt ?? "")),
    [allItems]
  );

  return {
    t,
    phase,
    bootError,
    filter,
    tag,
    playlistSel,
    selectedPlaylist,
    query,
    sort,
    order,
    items,
    allItems,
    playlists,
    roots,
    allTags,
    continueQueue,
    listLoading,
    allLoaded,
    scanBusy,
    banner,
    bannerKey: banner === null ? null : videoErrorKey(banner.code),
    notice,
    selectedId: selectedItem?.id ?? null,
    selectedItem,
    autoplay,
    subtitles,
    subtitleName,
    subtitleFormat,
    subtitleRaw,
    subtitleCues,
    subtitlePlain,
    subtitleDelayMs,
    captureBusy,
    setFilter,
    selectPlaylist,
    selectTag,
    setQuery,
    setSort,
    setOrder,
    setAutoplay,
    retry,
    refresh,
    dismissBanner,
    openItem,
    closePlayer,
    reportTime,
    reportPlaying,
    handleEnded,
    markWatched,
    updateTitle,
    setItemTags,
    probeItem,
    removeItem,
    selectSubtitle,
    rescanSubtitles,
    setSubtitleDelay,
    captureToGallery,
    openPip,
    addFile,
    scanFolder,
    removeFolder,
    createPlaylist,
    deletePlaylist,
    addToPlaylist,
    removeFromPlaylist,
  };
}

export type VideoController = ReturnType<typeof useVideo>;
