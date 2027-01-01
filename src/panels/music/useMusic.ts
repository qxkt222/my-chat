// panels/music/useMusic.ts — 音乐/播客面板控制器（W9-C）：资料库加载 + 扫描 + 播客 + 歌单 + 播放（壳级控制器）+ 歌词 + 持久化。
// 视图组件（index / MusicSidebar / MusicLibrary / MusicInspector / MusicTransport）只读本 hook 并回调动作。
// 竞态约定（W8 教训）：异步动作一律读闭包 state，不在 passive useEffect 里同步「动作要读的 ref」；
// 仅用 alive 标志与串行 tick 防卸载后 setState。

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getNowPlayingController, type NowPlayingSnapshot } from "@/shell/nowplaying";
import type { JsonObject } from "@/kernel/types";
import type { PanelProps } from "../types";
import * as api from "./api";
import { createMusicT } from "./i18n";
import {
  buildLyricsView,
  buildQueue,
  buildTracksOptions,
  episodeToItem,
  musicErrorKey,
  trackToItem,
  type LyricsView,
} from "./logic";
import type {
  Album,
  Artist,
  Cue,
  Episode,
  LibrarySection,
  LyricsResult,
  MusicErrorInfo,
  Playlist,
  ScanStatus,
  Show,
  Track,
  TrackSort,
} from "./types";

export interface LyricsState {
  state: "idle" | "loading" | "ready";
  view: LyricsView;
  source: LyricsResult["source"];
  trackId: string | null;
}

export type CenterView =
  | "tracks"
  | "albums"
  | "albumTracks"
  | "artists"
  | "artistTracks"
  | "playlists"
  | "playlistTracks"
  | "shows"
  | "episodes"
  | "folders";

export interface ScanProgress {
  active: boolean;
  folder: string;
  processed: number;
  total: number;
}

const EMPTY_LYRICS_VIEW: LyricsView = { timed: [], plain: [] };
const INITIAL_LYRICS: LyricsState = {
  state: "idle",
  view: EMPTY_LYRICS_VIEW,
  source: null,
  trackId: null,
};

export function centerViewFor(
  section: LibrarySection,
  albumSel: { name: string; artist: string } | null,
  artistSel: string | null,
  playlistSel: string | null,
  showSel: string | null
): CenterView {
  if (section === "tracks") return "tracks";
  if (section === "albums") return albumSel === null ? "albums" : "albumTracks";
  if (section === "artists") return artistSel === null ? "artists" : "artistTracks";
  if (section === "playlists") return playlistSel === null ? "playlists" : "playlistTracks";
  if (section === "podcasts") return showSel === null ? "shows" : "episodes";
  return "folders";
}

function cueKind(kind: string): "track" | "episode" | null {
  if (kind === "track") return "track";
  if (kind === "episode") return "episode";
  return null;
}

function cueOf(item: { kind: string; id: string }): Cue | null {
  const kind = cueKind(item.kind);
  return kind === null ? null : { kind, id: item.id };
}

/** 按 PlayerState 的队列 cue 解析出可播项（缺失/不可播的项剔除）。 */
async function resolveCueItems(
  kernel: PanelProps["kernel"],
  cues: readonly Cue[]
): Promise<Array<ReturnType<typeof trackToItem>>> {
  const items = await Promise.all(
    cues.map(async (cue) => {
      try {
        if (cue.kind === "track") {
          const track = await api.getTrack(kernel, cue.id);
          return track === null ? null : trackToItem(track);
        }
        const ep = await api.getEpisode(kernel, cue.id);
        return ep === null ? null : episodeToItem(ep);
      } catch {
        return null;
      }
    })
  );
  return items;
}

export function useMusic(props: PanelProps) {
  const { kernel, i18n } = props;
  const t = useMemo(() => createMusicT(i18n), [i18n]);
  const [controller] = useState(() => getNowPlayingController());
  const snapshot: NowPlayingSnapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot
  );

  // ── 状态 ───────────────────────────────────────────────────────────────
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [bootError, setBootError] = useState<MusicErrorInfo | null>(null);
  const [section, setSectionRaw] = useState<LibrarySection>("tracks");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<TrackSort>("default");
  const [albumSel, setAlbumSel] = useState<{ name: string; artist: string } | null>(null);
  const [artistSel, setArtistSel] = useState<string | null>(null);
  const [playlistSel, setPlaylistSel] = useState<string | null>(null);
  const [showSel, setShowSel] = useState<string | null>(null);

  const [roots, setRoots] = useState<string[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [artists, setArtists] = useState<Artist[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [shows, setShows] = useState<Show[]>([]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [tracksLoading, setTracksLoading] = useState(false);

  const [lyrics, setLyrics] = useState<LyricsState>(INITIAL_LYRICS);
  const [banner, setBanner] = useState<MusicErrorInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [scan, setScan] = useState<ScanProgress | null>(null);
  const [dataTick, setDataTick] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);

  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const scanTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopScanPoll = useCallback((): void => {
    if (scanTimerRef.current !== null) {
      clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
  }, []);
  useEffect(() => {
    return () => {
      stopScanPoll();
    };
  }, [stopScanPoll]);

  const view = centerViewFor(section, albumSel, artistSel, playlistSel, showSel);

  // ── 资料库五表 ─────────────────────────────────────────────────────────
  const reloadLibrary = useCallback(async (): Promise<void> => {
    const [rootsV, albumsV, artistsV, playlistsV, showsV] = await Promise.all([
      api.listLibraryRoots(kernel),
      api.listAlbums(kernel),
      api.listArtists(kernel),
      api.listPlaylists(kernel),
      api.listShows(kernel),
    ]);
    if (!aliveRef.current) return;
    setRoots(rootsV);
    setAlbums(albumsV);
    setArtists(artistsV);
    setPlaylists(playlistsV);
    setShows(showsV);
  }, [kernel]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      setPhase("loading");
      setBootError(null);
      try {
        const [rootsV, albumsV, artistsV, playlistsV, showsV] = await Promise.all([
          api.listLibraryRoots(kernel),
          api.listAlbums(kernel),
          api.listArtists(kernel),
          api.listPlaylists(kernel),
          api.listShows(kernel),
        ]);
        if (!alive) return;
        setRoots(rootsV);
        setAlbums(albumsV);
        setArtists(artistsV);
        setPlaylists(playlistsV);
        setShows(showsV);
        setPhase("ready");
      } catch (err) {
        if (!alive) return;
        setBootError(api.toMusicError(err));
        setPhase("error");
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, reloadTick]);

  // ── 中间列表（随分区/过滤变化）─────────────────────────────────────────
  useEffect(() => {
    if (phase !== "ready") return;
    let alive = true;
    if (view === "albumTracks" && albumSel !== null) {
      // 专辑详情走 music/getAlbum {album, options:{artist}}（按碟号/曲号排序的权威顺序）
      void (async () => {
        setTracksLoading(true);
        try {
          const detail = await api.getAlbum(kernel, albumSel.name, { artist: albumSel.artist });
          if (!alive) return;
          setTracks(detail.tracks);
          setTracksLoading(false);
        } catch (err) {
          if (!alive) return;
          const info = api.toMusicError(err);
          setTracks([]);
          setTracksLoading(false);
          if (info.code === "music/album-not-found") setAlbumSel(null);
          else setBanner(info);
        }
      })();
      return () => {
        alive = false;
      };
    }
    const isTracksView =
      view === "tracks" ||
      view === "albumTracks" ||
      view === "artistTracks" ||
      view === "playlistTracks";
    if (isTracksView) {
      const options: JsonObject = buildTracksOptions({
        query,
        sort,
        ...(albumSel !== null ? { album: albumSel.name } : {}),
        ...(artistSel !== null ? { artist: artistSel } : {}),
        ...(playlistSel !== null ? { playlistId: playlistSel } : {}),
      });
      void (async () => {
        setTracksLoading(true);
        try {
          const list = await api.listTracks(kernel, options);
          if (!alive) return;
          setTracks(list);
          setTracksLoading(false);
        } catch (err) {
          if (!alive) return;
          const info = api.toMusicError(err);
          setBanner(info);
          setTracks([]);
          setTracksLoading(false);
          // 歌单被删等 → 回到歌单列表
          if (info.code === "music/playlist-not-found") setPlaylistSel(null);
        }
      })();
      return () => {
        alive = false;
      };
    }
    if (view === "episodes" && showSel !== null) {
      void (async () => {
        try {
          const list = await api.listEpisodes(kernel, showSel);
          if (!alive) return;
          setEpisodes(list);
        } catch (err) {
          if (!alive) return;
          setBanner(api.toMusicError(err));
          setEpisodes([]);
        }
      })();
      return () => {
        alive = false;
      };
    }
    if (view === "shows") {
      void (async () => {
        setEpisodes([]);
      })();
    }
    return () => {
      alive = false;
    };
  }, [phase, view, kernel, query, sort, albumSel, artistSel, playlistSel, showSel, dataTick]);

  // ── 歌词：当前曲目变化时拉取 ─────────────────────────────────────────────
  const current = snapshot.current;
  useEffect(() => {
    if (current === null || current.kind !== "track") {
      void (async () => {
        setLyrics(INITIAL_LYRICS);
      })();
      return;
    }
    let alive = true;
    const trackId = current.id;
    void (async () => {
      setLyrics({ state: "loading", view: EMPTY_LYRICS_VIEW, source: null, trackId });
      try {
        const res = await api.getLyrics(kernel, trackId);
        if (!alive) return;
        setLyrics({
          state: "ready",
          view: buildLyricsView(res.text),
          source: res.source,
          trackId,
        });
      } catch {
        if (!alive) return;
        setLyrics({ state: "ready", view: EMPTY_LYRICS_VIEW, source: null, trackId });
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, current]);

  // ── 持久化：控制器状态变化 → music/setPlayerState（节流；跨面板持续播放由控制器承担）──
  const lastPersistRef = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  useEffect(() => {
    const persist = (snap: NowPlayingSnapshot): void => {
      if (snap.current === null) return;
      const curCue = cueOf(snap.current);
      if (curCue === null) return;
      const key = [
        curCue.kind,
        curCue.id,
        snap.queue.length,
        snap.index,
        snap.mode,
        snap.volume.toFixed(3),
        snap.playing ? "1" : "0",
      ].join("|");
      const now = Date.now();
      const last = lastPersistRef.current;
      if (key === last.key && now - last.at < 5000) return;
      lastPersistRef.current = { key, at: now };
      const queue: Cue[] = [];
      for (const item of snap.queue) {
        const cue = cueOf(item);
        if (cue !== null) queue.push(cue);
      }
      void api
        .setPlayerState(kernel, {
          current: curCue,
          positionMs: snap.positionMs,
          queue,
          queueIndex: Math.max(0, snap.index),
          mode: snap.mode,
          volume: snap.volume,
          paused: !snap.playing,
        })
        .catch(() => undefined);
    };
    persist(controller.getSnapshot());
    return controller.subscribe(persist);
  }, [controller, kernel]);

  // ── 恢复：控制器为空时从 music/getPlayerState 还原上次队列与进度（重启恢复）──
  const restoredRef = useRef(false);
  useEffect(() => {
    if (phase !== "ready" || restoredRef.current) return;
    restoredRef.current = true;
    if (controller.getSnapshot().queue.length > 0) return;
    let alive = true;
    void (async () => {
      try {
        const state = await api.getPlayerState(kernel);
        if (!alive || controller.getSnapshot().queue.length > 0) return;
        if (state.queue.length === 0) return;
        const items = await resolveCueItems(kernel, state.queue);
        if (!alive || controller.getSnapshot().queue.length > 0) return;
        const built = buildQueue(items, state.current?.id ?? null);
        if (built.queue.length === 0) return;
        const index =
          state.current !== null
            ? built.index
            : Math.max(0, Math.min(built.queue.length - 1, state.queueIndex));
        controller.loadQueue(built.queue, index, {
          autoplay: !state.paused,
          positionMs: state.current !== null ? state.positionMs : 0,
          mode: state.mode,
          volume: state.volume,
        });
      } catch {
        /* 恢复失败不阻断资料库使用 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [phase, kernel, controller]);

  // ── 动作：资料库 ───────────────────────────────────────────────────────
  const selectSection = useCallback((next: LibrarySection): void => {
    setSectionRaw(next);
    setAlbumSel(null);
    setArtistSel(null);
    setPlaylistSel(null);
    setShowSel(null);
    setBanner(null);
    setNotice(null);
  }, []);

  const selectAlbum = useCallback((album: Album): void => {
    setAlbumSel({ name: album.name, artist: album.artist });
    setQuery("");
  }, []);

  const selectArtist = useCallback((name: string): void => {
    setArtistSel(name);
    setQuery("");
  }, []);

  const selectPlaylist = useCallback((id: string): void => {
    setPlaylistSel(id);
    setQuery("");
  }, []);

  const selectShow = useCallback((id: string | null): void => {
    setShowSel(id);
    setQuery("");
  }, []);

  const backToParent = useCallback((): void => {
    if (section === "albums") setAlbumSel(null);
    else if (section === "artists") setArtistSel(null);
    else if (section === "playlists") setPlaylistSel(null);
    else if (section === "podcasts") setShowSel(null);
  }, [section]);

  const addFolder = useCallback(
    async (input: string): Promise<boolean> => {
      const folder = input.trim();
      setBanner(null);
      setNotice(null);
      if (folder === "") {
        setBanner({ code: "ui/empty-path", message: "" });
        return false;
      }
      // W9-fix P1-2：不再经 host.fs.stat 预校验（host.fs 只允许 v6\files|v6\reports，普通用户目录一律
      // 被拒 ui/host-check-failed）。存在性/目录校验由内核 music/scanFolder 负责（music/folder-not-found），
      // 用户目录的绝对路径直接交给内核只读扫描。
      setScan({ active: true, folder, processed: 0, total: 0 });
      stopScanPoll();
      scanTimerRef.current = setInterval(() => {
        void api
          .scanStatus(kernel)
          .then((status: ScanStatus) => {
            if (!aliveRef.current) return;
            setScan((prev) =>
              prev === null
                ? prev
                : {
                    active: status.running,
                    folder: prev.folder,
                    processed: status.processed,
                    total: status.total,
                  }
            );
          })
          .catch(() => undefined);
      }, 400);
      try {
        const result = await api.scanFolder(kernel, folder, {});
        stopScanPoll();
        if (!aliveRef.current) return true;
        setScan(null);
        setNotice(
          t("panel.music.folder.scanned", {
            added: result.added,
            updated: result.updated,
            skipped: result.skipped,
          })
        );
        setDataTick((n) => n + 1);
        await reloadLibrary();
        return true;
      } catch (err) {
        stopScanPoll();
        if (!aliveRef.current) return false;
        setScan(null);
        setBanner(api.toMusicError(err));
        return false;
      }
    },
    [kernel, reloadLibrary, stopScanPoll, t]
  );

  const removeFolder = useCallback(
    async (folder: string): Promise<void> => {
      setBanner(null);
      setNotice(null);
      try {
        await api.removeFolder(kernel, folder, {});
        await reloadLibrary();
        setDataTick((n) => n + 1);
      } catch (err) {
        setBanner(api.toMusicError(err));
      }
    },
    [kernel, reloadLibrary]
  );

  // ── 动作：歌单 ─────────────────────────────────────────────────────────
  const createPlaylist = useCallback(
    async (name: string): Promise<boolean> => {
      const clean = name.trim();
      if (clean === "") return false;
      setBanner(null);
      try {
        await api.createPlaylist(kernel, clean, {});
        await reloadLibrary();
        setSectionRaw("playlists");
        setPlaylistSel(null);
        setAlbumSel(null);
        setArtistSel(null);
        setShowSel(null);
        setDataTick((n) => n + 1);
        return true;
      } catch (err) {
        setBanner(api.toMusicError(err));
        return false;
      }
    },
    [kernel, reloadLibrary]
  );

  const deletePlaylist = useCallback(
    async (id: string): Promise<void> => {
      setBanner(null);
      try {
        await api.deletePlaylist(kernel, id);
        await reloadLibrary();
        setPlaylistSel((prev) => (prev === id ? null : prev));
        setDataTick((n) => n + 1);
      } catch (err) {
        setBanner(api.toMusicError(err));
      }
    },
    [kernel, reloadLibrary]
  );

  const addToPlaylist = useCallback(
    async (playlistId: string, track: Track): Promise<void> => {
      setBanner(null);
      setNotice(null);
      try {
        await api.addPlaylistTracks(kernel, playlistId, [track.id]);
        await reloadLibrary();
        setNotice(t("panel.music.playlists.added"));
        setDataTick((n) => n + 1);
      } catch (err) {
        setBanner(api.toMusicError(err));
      }
    },
    [kernel, reloadLibrary, t]
  );

  const removeFromPlaylist = useCallback(
    async (playlistId: string, trackId: string): Promise<void> => {
      setBanner(null);
      try {
        await api.removePlaylistTracks(kernel, playlistId, [trackId]);
        await reloadLibrary();
        setDataTick((n) => n + 1);
      } catch (err) {
        setBanner(api.toMusicError(err));
      }
    },
    [kernel, reloadLibrary]
  );

  // ── 动作：播客 ─────────────────────────────────────────────────────────
  const subscribeShow = useCallback(
    async (feedUrl: string): Promise<boolean> => {
      const url = feedUrl.trim();
      if (url === "") return false;
      setBanner(null);
      setNotice(null);
      try {
        const res = await api.subscribePodcast(kernel, url);
        await reloadLibrary();
        setSectionRaw("podcasts");
        setShowSel(res.show.id);
        setDataTick((n) => n + 1);
        return true;
      } catch (err) {
        setBanner(api.toMusicError(err));
        return false;
      }
    },
    [kernel, reloadLibrary]
  );

  const refreshShow = useCallback(
    async (showId: string): Promise<void> => {
      setBanner(null);
      try {
        await api.refreshPodcast(kernel, showId);
        await reloadLibrary();
        setDataTick((n) => n + 1);
      } catch (err) {
        setBanner(api.toMusicError(err));
      }
    },
    [kernel, reloadLibrary]
  );

  const replaceEpisode = useCallback((next: Episode): void => {
    setEpisodes((prev) => prev.map((ep) => (ep.id === next.id ? next : ep)));
  }, []);

  const downloadEpisode = useCallback(
    async (episodeId: string): Promise<void> => {
      setBanner(null);
      try {
        const ep = await api.downloadEpisode(kernel, episodeId, {});
        replaceEpisode(ep);
      } catch (err) {
        setBanner(api.toMusicError(err));
      }
    },
    [kernel, replaceEpisode]
  );

  const markPlayed = useCallback(
    async (episodeId: string, played: boolean): Promise<void> => {
      setBanner(null);
      try {
        const ep = await api.markEpisodePlayed(kernel, episodeId, played);
        replaceEpisode(ep);
      } catch (err) {
        setBanner(api.toMusicError(err));
      }
    },
    [kernel, replaceEpisode]
  );

  const unsubscribeShow = useCallback(
    async (showId: string): Promise<void> => {
      setBanner(null);
      try {
        await api.unsubscribePodcast(kernel, showId, {});
        await reloadLibrary();
        setShowSel((prev) => (prev === showId ? null : prev));
        setDataTick((n) => n + 1);
      } catch (err) {
        setBanner(api.toMusicError(err));
      }
    },
    [kernel, reloadLibrary]
  );

  // ── 动作：播放（交给壳级控制器；跨面板持续）─────────────────────────────
  const playTracks = useCallback(
    (list: readonly Track[], startId: string | null): void => {
      const built = buildQueue(list.map(trackToItem), startId);
      if (built.queue.length === 0) return;
      controller.loadQueue(built.queue, built.index, { autoplay: true });
    },
    [controller]
  );

  const playAll = useCallback((): void => {
    const first = tracks.find((tr) => trackToItem(tr) !== null)?.id ?? null;
    playTracks(tracks, first);
  }, [playTracks, tracks]);

  const playNext = useCallback(
    (track: Track): void => {
      const item = trackToItem(track);
      if (item !== null) controller.enqueueNext(item);
    },
    [controller]
  );

  const enqueue = useCallback(
    (track: Track): void => {
      const item = trackToItem(track);
      if (item !== null) controller.enqueue(item);
    },
    [controller]
  );

  const playEpisodeList = useCallback(
    (list: readonly Episode[], startId: string): void => {
      const show = shows.find((s) => s.id === list[0]?.showId);
      const showTitle = show?.title;
      const built = buildQueue(
        list.map((ep) => episodeToItem(ep, showTitle)),
        startId
      );
      if (built.queue.length === 0) return;
      controller.loadQueue(built.queue, built.index, { autoplay: true });
    },
    [controller, shows]
  );

  const playEpisode = useCallback(
    (ep: Episode): void => {
      const show = shows.find((s) => s.id === ep.showId);
      const item = episodeToItem(ep, show?.title);
      if (item === null) return;
      controller.loadQueue([item], 0, { autoplay: true });
    },
    [controller, shows]
  );

  const togglePlay = useCallback((): void => {
    controller.toggle();
  }, [controller]);
  const nextTrack = useCallback((): void => {
    controller.next();
  }, [controller]);
  const prevTrack = useCallback((): void => {
    controller.prev();
  }, [controller]);
  const seek = useCallback(
    (positionMs: number): void => {
      controller.seek(positionMs);
    },
    [controller]
  );
  const setVolume = useCallback(
    (volume: number): void => {
      controller.setVolume(volume);
    },
    [controller]
  );
  const cycleMode = useCallback((): void => {
    controller.cycleMode();
  }, [controller]);
  const setSleep = useCallback(
    (minutes: number | null): void => {
      controller.setSleepTimer(minutes);
    },
    [controller]
  );
  const stopPlayback = useCallback((): void => {
    controller.clear();
  }, [controller]);
  const jumpToQueueIndex = useCallback(
    (index: number): void => {
      controller.jumpTo(index);
    },
    [controller]
  );

  const retry = useCallback((): void => {
    setReloadTick((n) => n + 1);
  }, []);

  const dismissBanner = useCallback((): void => {
    setBanner(null);
  }, []);

  const bannerKey = banner === null ? null : musicErrorKey(banner.code);
  const selectedPlaylist =
    playlistSel === null ? null : (playlists.find((p) => p.id === playlistSel) ?? null);
  const selectedShow = showSel === null ? null : (shows.find((s) => s.id === showSel) ?? null);
  const currentTrack: Track | null =
    current !== null && current.kind === "track"
      ? (tracks.find((tr) => tr.id === current.id) ?? null)
      : null;

  return {
    t,
    phase,
    bootError,
    section,
    view,
    query,
    sort,
    albumSel,
    artistSel,
    playlistSel,
    showSel,
    selectedPlaylist,
    selectedShow,
    roots,
    albums,
    artists,
    playlists,
    shows,
    tracks,
    episodes,
    tracksLoading,
    lyrics,
    banner,
    bannerKey,
    notice,
    scan,
    snapshot,
    currentTrack,
    selectSection,
    selectAlbum,
    selectArtist,
    selectPlaylist,
    selectShow,
    backToParent,
    setQuery,
    setSort,
    addFolder,
    removeFolder,
    createPlaylist,
    deletePlaylist,
    addToPlaylist,
    removeFromPlaylist,
    subscribeShow,
    refreshShow,
    downloadEpisode,
    markPlayed,
    unsubscribeShow,
    playTracks,
    playAll,
    playNext,
    enqueue,
    playEpisodeList,
    playEpisode,
    togglePlay,
    nextTrack,
    prevTrack,
    seek,
    setVolume,
    cycleMode,
    setSleep,
    stopPlayback,
    jumpToQueueIndex,
    retry,
    dismissBanner,
  };
}

export type MusicController = ReturnType<typeof useMusic>;
