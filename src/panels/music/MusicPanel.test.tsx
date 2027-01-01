// @vitest-environment jsdom
// panels/music/MusicPanel.test.tsx — 音乐/播客面板组件测试（W9-C）：空态/添加文件夹、三态、列表/搜索/排序、
// 专辑网格、艺人、歌单、播客、歌词/队列 Inspector、传输条、壳级控制器同步、持久化/恢复、错误码 UI、wire 形状。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import { deferred } from "@/test/helpers";
import { resetShellStoreForTests, useShellStore } from "@/shell/state/shellStore";
import { getNowPlayingController, resetNowPlayingControllerForTests } from "@/shell/nowplaying";
import MusicPanel from "./index";
import type { Album, Artist, Episode, PlayerState, Playlist, Show, Track } from "./types";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

type Handler = (args: JsonObject) => unknown;

interface Fixture {
  roots: string[];
  tracks: Track[];
  albums: Album[];
  artists: Artist[];
  playlists: Playlist[];
  shows: Show[];
  episodes: Episode[];
  lyricsText: string | null;
  playerState: PlayerState;
  scanError: { code: string; message: string } | null;
  bootError: { code: string; message: string } | null;
}

const TRACK_A: Track = {
  id: "t1",
  path: "D:\\Music\\周杰伦\\晴天.flac",
  title: "晴天",
  artist: "周杰伦",
  album: "叶惠美",
  albumArtist: null,
  trackNo: 3,
  year: 2003,
  genre: null,
  durationMs: 269_000,
  coverPath: "media/music/covers/t1.jpg",
  lyricsPath: null,
  addedAt: "2026-12-01T00:00:00.000Z",
  missing: false,
};

const TRACK_B: Track = {
  ...TRACK_A,
  id: "t2",
  path: "D:\\Music\\周杰伦\\七里香.flac",
  title: "七里香",
  album: "七里香",
  durationMs: 299_000,
  coverPath: null,
};

const TRACK_MISSING: Track = {
  ...TRACK_A,
  id: "t3",
  path: "D:\\Music\\gone.mp3",
  title: "丢失的歌",
  missing: true,
};

const ALBUM: Album = {
  name: "叶惠美",
  artist: "周杰伦",
  year: 2003,
  trackCount: 1,
  durationMs: 269_000,
  coverPath: "media/music/covers/t1.jpg",
};

const ARTIST: Artist = { name: "周杰伦", albumCount: 1, trackCount: 1, durationMs: 269_000 };

const PLAYLIST: Playlist = {
  id: "pl1",
  name: "通勤",
  trackIds: ["t1"],
  createdAt: "2027-01-01T00:00:00.000Z",
  updatedAt: "2027-01-01T00:00:00.000Z",
};

const SHOW: Show = {
  id: "show1",
  feedUrl: "https://example.com/feed.xml",
  title: "故事 FM",
  author: "主播",
  imageUrl: null,
  description: null,
  lastFetchedAt: null,
};

const EPISODE: Episode = {
  id: "ep1",
  showId: "show1",
  guid: "g1",
  title: "第 1 期：开端",
  description: null,
  audioUrl: "https://example.com/ep1.mp3",
  durationMs: 120_000,
  publishedAt: "2026-12-30",
  downloadedPath: null,
  playedMs: 0,
  played: false,
};

const LRC = "[00:00.00]晴天\n[00:28.50]故事的小黄花\n[00:32.10]从出生那年就飘着\n";

function baseFixture(overrides?: Partial<Fixture>): Fixture {
  return {
    roots: [],
    tracks: [],
    albums: [],
    artists: [],
    playlists: [],
    shows: [],
    episodes: [],
    lyricsText: null,
    playerState: {
      current: null,
      positionMs: 0,
      queue: [],
      queueIndex: 0,
      mode: "order",
      volume: 1,
      paused: true,
    },
    scanError: null,
    bootError: null,
    ...overrides,
  };
}

function listTracksIn(fx: Fixture, options: JsonObject): Track[] {
  const query = typeof options["query"] === "string" ? options["query"].toLowerCase() : "";
  const album = typeof options["album"] === "string" ? options["album"] : "";
  const artist = typeof options["artist"] === "string" ? options["artist"].toLowerCase() : "";
  const playlistId = typeof options["playlistId"] === "string" ? options["playlistId"] : "";
  const pl = playlistId === "" ? undefined : fx.playlists.find((p) => p.id === playlistId);
  let out = fx.tracks.filter((tr) => {
    if (query !== "" && !`${tr.title} ${tr.artist} ${tr.album}`.toLowerCase().includes(query))
      return false;
    if (album !== "" && tr.album !== album) return false;
    if (artist !== "" && !tr.artist.toLowerCase().includes(artist)) return false;
    if (pl !== undefined && !pl.trackIds.includes(tr.id)) return false;
    return true;
  });
  if (options["sort"] === "title") out = [...out].sort((a, b) => a.title.localeCompare(b.title));
  return out;
}

function makeHandlers(fx: Fixture): Record<string, Handler> {
  return {
    "music/listLibraryRoots": () => {
      if (fx.bootError !== null) throw Object.assign(new Error("not ready"), fx.bootError);
      return [...fx.roots];
    },
    "music/listTracks": (args) => listTracksIn(fx, (args["options"] ?? {}) as JsonObject),
    "music/listAlbums": () => [...fx.albums],
    "music/listArtists": () => [...fx.artists],
    "music/listPlaylists": () => fx.playlists.map((p) => ({ ...p, trackIds: [...p.trackIds] })),
    "music/listShows": () => [...fx.shows],
    "music/getTrack": (args) => fx.tracks.find((tr) => tr.id === args["id"]) ?? null,
    "music/getAlbum": (args) => ({
      name: String(args["album"]),
      artist: null,
      tracks: fx.tracks.filter((tr) => tr.album === args["album"]),
      durationMs: 0,
    }),
    "music/getLyrics": (args) => ({
      trackId: args["trackId"],
      lyricsPath: fx.lyricsText === null ? null : "D:\\Music\\a.lrc",
      text: fx.lyricsText,
      source: fx.lyricsText === null ? null : "lrc",
    }),
    "music/scanFolder": (args) => {
      if (fx.scanError !== null) throw Object.assign(new Error("scan failed"), fx.scanError);
      const folder = String(args["folder"]);
      if (!fx.roots.includes(folder)) fx.roots.push(folder);
      if (!fx.tracks.some((tr) => tr.id === TRACK_A.id)) fx.tracks.push(TRACK_A);
      return {
        folder,
        total: 1,
        added: 1,
        updated: 0,
        unchanged: 0,
        missing: 0,
        skipped: 0,
        errors: [],
        durationMs: 5,
        scannedAt: "2027-01-01T00:00:00.000Z",
      };
    },
    "music/scanStatus": () => ({
      running: false,
      folder: "",
      phase: "idle",
      processed: 0,
      total: 0,
    }),
    "music/removeFolder": (args) => {
      fx.roots = fx.roots.filter((r) => r !== args["folder"]);
      return { folder: args["folder"], removedRoot: true, removedTracks: 1 };
    },
    "music/createPlaylist": (args) => {
      const created: Playlist = {
        id: `pl-${fx.playlists.length + 1}`,
        name: String(args["name"]),
        trackIds: [],
        createdAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2027-01-01T00:00:00.000Z",
      };
      fx.playlists.push(created);
      return created;
    },
    "music/deletePlaylist": (args) => {
      fx.playlists = fx.playlists.filter((p) => p.id !== args["id"]);
      return { id: args["id"], deleted: true };
    },
    "music/addPlaylistTracks": (args) => {
      const pl = fx.playlists.find((p) => p.id === args["id"]);
      if (pl === undefined)
        throw Object.assign(new Error("nf"), { code: "music/playlist-not-found" });
      const ids = (args["trackIds"] ?? []) as string[];
      pl.trackIds = [...new Set([...pl.trackIds, ...ids])];
      return { ...pl };
    },
    "music/removePlaylistTracks": (args) => {
      const pl = fx.playlists.find((p) => p.id === args["id"]);
      if (pl === undefined)
        throw Object.assign(new Error("nf"), { code: "music/playlist-not-found" });
      const ids = (args["trackIds"] ?? []) as string[];
      pl.trackIds = pl.trackIds.filter((id) => !ids.includes(id));
      return { ...pl };
    },
    "music/subscribePodcast": (args) => {
      if (!fx.shows.some((s) => s.feedUrl === args["feedUrl"]))
        fx.shows.push({ ...SHOW, feedUrl: String(args["feedUrl"]) });
      if (fx.episodes.length === 0) fx.episodes.push(EPISODE);
      return { show: fx.shows[0], created: true, episodesAdded: fx.episodes.length };
    },
    "music/refreshPodcast": () => ({
      show: fx.shows[0],
      added: 1,
      updated: 0,
      total: fx.episodes.length,
    }),
    "music/unsubscribePodcast": (args) => {
      fx.shows = fx.shows.filter((s) => s.id !== args["showId"]);
      return { showId: args["showId"], removed: true, removedEpisodes: 1, removedFiles: 0 };
    },
    "music/listEpisodes": (args) =>
      fx.episodes.filter((ep) => args["showId"] === null || ep.showId === args["showId"]),
    "music/getEpisode": (args) => fx.episodes.find((ep) => ep.id === args["id"]) ?? null,
    "music/downloadEpisode": (args) => {
      const ep = fx.episodes.find((e) => e.id === args["episodeId"]);
      if (ep === undefined)
        throw Object.assign(new Error("nf"), { code: "music/episode-not-found" });
      ep.downloadedPath = `media/podcasts/${ep.showId}/${ep.id}.mp3`;
      return { ...ep };
    },
    "music/markEpisodePlayed": (args) => {
      const ep = fx.episodes.find((e) => e.id === args["episodeId"]);
      if (ep === undefined)
        throw Object.assign(new Error("nf"), { code: "music/episode-not-found" });
      ep.played = args["played"] === true;
      return { ...ep };
    },
    "music/getPlayerState": () => fx.playerState,
    "music/setPlayerState": (args) => {
      const patch = (args["state"] ?? {}) as Partial<PlayerState>;
      fx.playerState = { ...fx.playerState, ...patch };
      return { ...fx.playerState };
    },
  };
}

interface Harness {
  kernel: KernelClient;
  host: PanelHostApi;
  calls: Array<{ ns: string; method: string; args: JsonObject }>;
  stat: ReturnType<typeof vi.fn>;
  callsOf: (method: string) => JsonObject[];
}

function makeHarness(
  fx: Fixture,
  opts?: { stat?: () => Promise<unknown>; overrides?: Record<string, Handler> }
): Harness {
  const handlers = makeHandlers(fx);
  if (opts?.overrides !== undefined) Object.assign(handlers, opts.overrides);
  const calls: Array<{ ns: string; method: string; args: JsonObject }> = [];
  const rpc = vi.fn(async (ns: string, method: string, args: JsonObject = {}) => {
    calls.push({ ns, method, args });
    const handler = handlers[`${ns}/${method}`];
    if (handler === undefined) {
      throw Object.assign(new Error(`unhandled ${ns}/${method}`), { code: "mock/not-found" });
    }
    return (await handler(args)) as JsonValue;
  });
  const kernel = {
    rpc,
    stream: () =>
      (async function* () {
        /* 音乐面板不使用流接口 */
      })(),
    events: () =>
      (async function* () {
        /* 不订阅内核事件 */
      })(),
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  } as unknown as KernelClient;
  const stat = vi.fn(
    opts?.stat ??
      (async () => ({ exists: true, isDir: true, isFile: false, size: 0, modifiedMs: null }))
  );
  const host = {
    fs: { stat },
    dialog: { openFile: vi.fn(async () => "") },
  } as unknown as PanelHostApi;
  return {
    kernel,
    host,
    calls,
    stat,
    callsOf: (method) => calls.filter((c) => c.method === method).map((c) => c.args),
  };
}

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};
const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

function renderMusic(h: Harness): void {
  const props: PanelProps = {
    panelId: "music",
    params: new URLSearchParams(""),
    navigate: vi.fn(),
    host: h.host,
    kernel: h.kernel,
    i18n: passthroughI18n,
    events,
  };
  render(<MusicPanel {...props} />);
}

let playCount = 0;
let pauseCount = 0;

beforeEach(() => {
  playCount = 0;
  pauseCount = 0;
  resetShellStoreForTests();
  resetNowPlayingControllerForTests();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement
  ) {
    playCount += 1;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement
  ) {
    pauseCount += 1;
    this.dispatchEvent(new Event("pause"));
  });
});

afterEach(() => {
  resetNowPlayingControllerForTests();
  vi.restoreAllMocks();
  cleanup();
});

describe("MusicPanel · 空态与添加音乐文件夹", () => {
  it("三态之加载态：资料库未返回前显示「正在加载音乐库…」，就绪后进入资料库", async () => {
    const boot = deferred<unknown>();
    const h = makeHarness(baseFixture({ roots: ["D:\\Music"] }), {
      overrides: { "music/listLibraryRoots": () => boot.promise },
    });
    renderMusic(h);
    const loading = await screen.findByTestId("music-loading");
    expect(loading.textContent).toContain("正在加载音乐库");
    expect(screen.queryByTestId("music-sidebar")).toBeNull();
    await act(async () => {
      boot.resolve(["D:\\Music"]);
      await Promise.resolve();
    });
    await screen.findByTestId("music-sidebar");
    expect(screen.queryByTestId("music-loading")).toBeNull();
  });

  it("首次使用空态「添加音乐文件夹」；用户目录（v6\\files 之外）不经 host.fs.stat 预校验，直接交 music/scanFolder 扫描，完成后展示资料库", async () => {
    const fx = baseFixture();
    const h = makeHarness(fx);
    renderMusic(h);
    const empty = await screen.findByTestId("music-empty");
    expect(within(empty).getByText("添加音乐文件夹")).toBeTruthy();
    expect(within(empty).getByText("还没有音乐")).toBeTruthy();

    fireEvent.change(screen.getByTestId("music-folder-input"), {
      target: { value: "  D:\\Music  " },
    });
    fireEvent.click(screen.getByTestId("music-folder-add"));

    await waitFor(() => {
      expect(h.callsOf("scanFolder")).toHaveLength(1);
    });
    // W9-fix P1-2：host.fs.stat 只允许 v6\files|v6\reports，预校验会把真实用户目录误拒；面板必须直接调内核。
    expect(h.stat).not.toHaveBeenCalled();
    expect(h.callsOf("scanFolder")[0]).toEqual({ folder: "D:\\Music", options: {} });
    // 扫描完成后：成功提示 + 重新拉库（资料库布局取代空态）
    const notice = await screen.findByTestId("music-notice");
    expect(notice.textContent).toContain("新增 1");
    await screen.findByTestId("music-track-row");
    await waitFor(() => {
      expect(screen.queryByTestId("music-empty")).toBeNull();
    });
    expect(h.callsOf("listLibraryRoots").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("music-nav-tracks").textContent).toContain("歌曲");
  });

  it("目录不存在/不是文件夹由内核判定：music/folder-not-found 横幅显示内核错误文案（不经 host.fs.stat）；内核错误码 music/scan-busy 显示对应文案", async () => {
    const fx = baseFixture();
    const h = makeHarness(fx);
    renderMusic(h);
    await screen.findByTestId("music-empty");
    fx.scanError = { code: "music/folder-not-found", message: "音乐文件夹不存在: D:\\a.txt" };
    fireEvent.change(screen.getByTestId("music-folder-input"), { target: { value: "D:\\a.txt" } });
    fireEvent.click(screen.getByTestId("music-folder-add"));
    const banner = await screen.findByTestId("music-banner");
    expect(banner.getAttribute("data-code")).toBe("music/folder-not-found");
    expect(banner.textContent).toContain("文件夹不存在或无法读取");
    expect(h.stat).not.toHaveBeenCalled();
    expect(h.callsOf("scanFolder")).toHaveLength(1);
    // 关闭横幅后模拟内核扫描忙
    fx.scanError = null;
    fireEvent.click(screen.getByTestId("music-banner-dismiss"));
    expect(screen.queryByTestId("music-banner")).toBeNull();
    fx.scanError = { code: "music/scan-busy", message: "busy" };
    fireEvent.change(screen.getByTestId("music-folder-input"), { target: { value: "D:\\Music" } });
    fireEvent.click(screen.getByTestId("music-folder-add"));
    await waitFor(() => {
      expect(screen.getByTestId("music-banner").getAttribute("data-code")).toBe("music/scan-busy");
    });
    expect(screen.getByTestId("music-banner").textContent).toContain("已有扫描在进行");
  });

  it("启动失败 → 错误态显示内核错误码与重试；重试成功恢复资料库", async () => {
    const fx = baseFixture({ bootError: { code: "music/not-ready", message: "not ready yet" } });
    const h = makeHarness(fx);
    renderMusic(h);
    const errorBox = await screen.findByTestId("music-error");
    expect(within(errorBox).getByTestId("music-error-code").textContent).toBe("music/not-ready");
    fx.bootError = null;
    fx.roots = ["D:\\Music"];
    fireEvent.click(screen.getByTestId("music-retry"));
    await screen.findByTestId("music-sidebar");
    expect(screen.queryByTestId("music-error")).toBeNull();
  });
});

describe("MusicPanel · 资料库、搜索/排序、专辑/艺人、歌单、播客", () => {
  it("歌曲表：缺失标注；搜索与排序把 query/sort 传给 music/listTracks（wire options）", async () => {
    const fx = baseFixture({
      roots: ["D:\\Music"],
      tracks: [TRACK_A, TRACK_B, TRACK_MISSING],
      albums: [ALBUM],
      artists: [ARTIST],
    });
    const h = makeHarness(fx);
    renderMusic(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("music-track-row")).toHaveLength(3);
    });
    const rows = screen.getAllByTestId("music-track-row");
    expect(rows[0]?.textContent).toContain("晴天");
    expect(rows[0]?.textContent).toContain("4:29");
    expect(rows[2]?.textContent).toContain("缺失");
    // 缺失歌曲的播放按钮禁用
    expect(within(rows[2] as HTMLElement).getByTestId("music-track-play")).toHaveProperty(
      "disabled",
      true
    );

    fireEvent.change(screen.getByTestId("music-search"), { target: { value: "七里" } });
    await waitFor(() => {
      expect(
        h.callsOf("listTracks").some((a) => (a["options"] as JsonObject)["query"] === "七里")
      ).toBe(true);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("music-track-row")).toHaveLength(1);
    });
    expect(h.callsOf("listTracks").at(-1)).toEqual({ options: { query: "七里", sort: "default" } });

    fireEvent.change(screen.getByTestId("music-search"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("music-sort"), { target: { value: "title" } });
    await waitFor(() => {
      expect(h.callsOf("listTracks").at(-1)).toEqual({ options: { sort: "title" } });
    });
    await waitFor(() => {
      const titles = screen.getAllByTestId("music-track-title").map((el) => el.textContent);
      expect(titles).toEqual([...titles].sort((a, b) => (a ?? "").localeCompare(b ?? "")));
    });
  });

  it("专辑网格（封面走 mcmedia files URL）→ 点卡片进入专辑曲目（listTracks album+artist）→ 返回网格；艺人同理", async () => {
    const fx = baseFixture({
      roots: ["D:\\Music"],
      tracks: [TRACK_A, TRACK_B],
      albums: [ALBUM],
      artists: [ARTIST],
    });
    const h = makeHarness(fx);
    renderMusic(h);
    await screen.findByTestId("music-sidebar");
    fireEvent.click(screen.getByTestId("music-nav-albums"));
    const card = await screen.findByTestId("music-album-card");
    expect(card.getAttribute("data-album")).toBe("叶惠美");
    const img = card.querySelector("img");
    expect(img?.getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/media/music/covers/t1.jpg"
    );
    fireEvent.click(card);
    await waitFor(() => {
      expect(h.callsOf("getAlbum").at(-1)).toEqual({
        album: "叶惠美",
        options: { artist: "周杰伦" },
      });
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("music-track-row")).toHaveLength(1);
    });
    expect(screen.getByTestId("music-heading").textContent).toBe("叶惠美");
    fireEvent.click(screen.getByTestId("music-back"));
    await screen.findByTestId("music-album-grid");

    fireEvent.click(screen.getByTestId("music-nav-artists"));
    const artistRow = await screen.findByTestId("music-artist-row");
    expect(artistRow.textContent).toContain("周杰伦");
    fireEvent.click(screen.getByTestId("music-artist-open"));
    await waitFor(() => {
      expect(h.callsOf("listTracks").at(-1)).toEqual({
        options: { sort: "default", artist: "周杰伦" },
      });
    });
    expect(screen.getByTestId("music-heading").textContent).toBe("周杰伦");
  });

  it("歌单：新建 → 打开查看曲目 → 加入歌单 / 从歌单移除 → 删除", async () => {
    const fx = baseFixture({
      roots: ["D:\\Music"],
      tracks: [TRACK_A, TRACK_B],
      playlists: [{ ...PLAYLIST, trackIds: [] }],
    });
    const h = makeHarness(fx);
    renderMusic(h);
    await screen.findByTestId("music-sidebar");
    fireEvent.click(screen.getByTestId("music-nav-playlists"));
    await screen.findByTestId("music-playlist-row");

    fireEvent.change(screen.getByTestId("music-playlist-name"), { target: { value: "夜跑" } });
    fireEvent.click(screen.getByTestId("music-playlist-create"));
    await waitFor(() => {
      expect(h.callsOf("createPlaylist")).toEqual([{ name: "夜跑", options: {} }]);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("music-playlist-row")).toHaveLength(2);
    });

    // 打开「通勤」歌单（空）→ 空提示
    fireEvent.click(screen.getAllByTestId("music-playlist-open")[0] as HTMLElement);
    await waitFor(() => {
      expect(h.callsOf("listTracks").at(-1)).toEqual({
        options: { sort: "default", playlistId: "pl1" },
      });
    });
    await screen.findByTestId("music-tracks-empty");
    // 返回歌单列表 → 在歌曲页把 t2 加入歌单 pl1
    fireEvent.click(screen.getByTestId("music-back"));
    fireEvent.click(screen.getByTestId("music-nav-tracks"));
    await waitFor(() => {
      expect(screen.getAllByTestId("music-track-row")).toHaveLength(2);
    });
    fireEvent.change(screen.getByTestId("music-add-playlist-select"), { target: { value: "pl1" } });
    const rows = screen.getAllByTestId("music-track-row");
    fireEvent.click(within(rows[1] as HTMLElement).getByTestId("music-track-add-playlist"));
    await waitFor(() => {
      expect(h.callsOf("addPlaylistTracks")).toEqual([{ id: "pl1", trackIds: ["t2"] }]);
    });
    expect(fx.playlists.find((p) => p.id === "pl1")?.trackIds).toEqual(["t2"]);

    // 重新进入 pl1 → 显示 t2 → 从歌单移除
    fireEvent.click(screen.getByTestId("music-nav-playlists"));
    await waitFor(() => {
      const rowsNow = screen.getAllByTestId("music-playlist-row");
      expect(rowsNow[0]?.textContent).toContain("1 首");
    });
    fireEvent.click(screen.getAllByTestId("music-playlist-open")[0] as HTMLElement);
    await waitFor(() => {
      expect(screen.getAllByTestId("music-track-row")).toHaveLength(1);
    });
    expect(screen.getByTestId("music-track-title").textContent).toBe("七里香");
    fireEvent.click(screen.getByTestId("music-track-remove-playlist"));
    await waitFor(() => {
      expect(h.callsOf("removePlaylistTracks")).toEqual([{ id: "pl1", trackIds: ["t2"] }]);
    });
    // 删除当前歌单
    fireEvent.click(screen.getByTestId("music-playlist-delete-current"));
    await waitFor(() => {
      expect(h.callsOf("deletePlaylist")).toEqual([{ id: "pl1" }]);
    });
    expect(fx.playlists.map((p) => p.name)).toContain("夜跑");
  });

  it("播客：订阅 → 剧集列表 → 播放/下载/标记已播放/刷新/取消订阅（wire 全对齐）", async () => {
    const fx = baseFixture();
    const h = makeHarness(fx);
    renderMusic(h);
    await screen.findByTestId("music-empty");
    // 空态下没有侧栏，先扫描使资料库非空
    fireEvent.change(screen.getByTestId("music-folder-input"), { target: { value: "D:\\Music" } });
    fireEvent.click(screen.getByTestId("music-folder-add"));
    await screen.findByTestId("music-sidebar");

    fireEvent.click(screen.getByTestId("music-nav-podcasts"));
    await screen.findByTestId("music-shows-empty");
    fireEvent.change(screen.getByTestId("music-feed-input"), {
      target: { value: "https://example.com/feed.xml" },
    });
    fireEvent.click(screen.getByTestId("music-feed-subscribe"));
    await waitFor(() => {
      expect(h.callsOf("subscribePodcast")).toEqual([{ feedUrl: "https://example.com/feed.xml" }]);
    });
    // 订阅成功后直接进入剧集列表
    const row = await screen.findByTestId("music-episode-row");
    expect(row.textContent).toContain("第 1 期：开端");
    expect(h.callsOf("listEpisodes").at(-1)).toEqual({ showId: "show1" });

    // 播放剧集 → 控制器队列（kind=episode），壳条同步
    fireEvent.click(screen.getByTestId("music-episode-play"));
    await waitFor(() => {
      expect(useShellStore.getState().nowPlaying).toMatchObject({
        kind: "episode",
        title: "第 1 期：开端",
        subtitle: "故事 FM · 2026-12-30",
        playing: true,
      });
    });
    // 下载
    fireEvent.click(screen.getByTestId("music-episode-download"));
    await waitFor(() => {
      expect(h.callsOf("downloadEpisode")).toEqual([{ episodeId: "ep1", options: {} }]);
    });
    await screen.findByTestId("music-episode-downloaded");
    // 标记已播放
    fireEvent.click(screen.getByTestId("music-episode-mark"));
    await waitFor(() => {
      expect(h.callsOf("markEpisodePlayed")).toEqual([{ episodeId: "ep1", played: true }]);
    });
    // 刷新
    fireEvent.click(screen.getByTestId("music-show-refresh"));
    await waitFor(() => {
      expect(h.callsOf("refreshPodcast")).toEqual([{ showId: "show1" }]);
    });
    // 下载后播放 URL 改走 mcmedia files
    fireEvent.click(screen.getByTestId("music-episode-play"));
    await waitFor(() => {
      const cur = getNowPlayingController().getSnapshot().current;
      expect(cur?.src).toBe("http://mcmedia.localhost/files/media/podcasts/show1/ep1.mp3");
    });
    // 取消订阅
    fireEvent.click(screen.getByTestId("music-show-unsubscribe"));
    await waitFor(() => {
      expect(h.callsOf("unsubscribePodcast")).toEqual([{ showId: "show1", options: {} }]);
    });
    await screen.findByTestId("music-shows-empty");
  });

  it("文件夹分区：列出库根并可移除（removeFolder {folder, options}）", async () => {
    const fx = baseFixture({ roots: ["D:\\Music", "E:\\Podcasts"] });
    const h = makeHarness(fx);
    renderMusic(h);
    await screen.findByTestId("music-sidebar");
    fireEvent.click(screen.getByTestId("music-nav-folders"));
    expect(await screen.findAllByTestId("music-root-row")).toHaveLength(2);
    expect(screen.getByTestId("music-root-list").textContent).toContain("E:\\Podcasts");
    fireEvent.click(screen.getAllByTestId("music-root-remove")[0] as HTMLElement);
    await waitFor(() => {
      expect(h.callsOf("removeFolder")).toEqual([{ folder: "D:\\Music", options: {} }]);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("music-root-row")).toHaveLength(1);
    });
  });
});

describe("MusicPanel · 播放、歌词/队列 Inspector、持久化与恢复", () => {
  it("点歌播放：队列进壳级控制器、nowPlaying 同步、传输条可暂停/下一首；歌词按进度高亮并随 seek 切换", async () => {
    const fx = baseFixture({
      roots: ["D:\\Music"],
      tracks: [TRACK_A, TRACK_B],
      lyricsText: LRC,
    });
    const h = makeHarness(fx);
    renderMusic(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("music-track-row")).toHaveLength(2);
    });
    expect(screen.queryByTestId("music-transport")).toBeNull();

    fireEvent.click(
      within(screen.getAllByTestId("music-track-row")[0] as HTMLElement).getByTestId(
        "music-track-play"
      )
    );
    await waitFor(() => {
      expect(useShellStore.getState().nowPlaying).toMatchObject({
        kind: "track",
        title: "晴天",
        subtitle: "周杰伦 · 叶惠美",
        playing: true,
        durationMs: 269_000,
      });
    });
    expect(playCount).toBe(1);
    // 控制器队列 = 当前列表（两首），下标 0
    const snap = getNowPlayingController().getSnapshot();
    expect(snap.queue.map((q) => q.id)).toEqual(["t1", "t2"]);
    expect(snap.index).toBe(0);

    // 传输条出现；暂停 / 播放 / 下一首
    const transport = await screen.findByTestId("music-transport");
    expect(within(transport).getByTestId("music-transport-title").textContent).toBe("晴天");
    fireEvent.click(within(transport).getByTestId("music-toggle"));
    expect(pauseCount).toBe(1);
    expect(getNowPlayingController().getSnapshot().playing).toBe(false);
    expect(useShellStore.getState().nowPlaying?.playing).toBe(false);
    fireEvent.click(within(transport).getByTestId("music-toggle"));
    expect(getNowPlayingController().getSnapshot().playing).toBe(true);
    fireEvent.click(within(transport).getByTestId("music-next"));
    expect(getNowPlayingController().getSnapshot().current?.id).toBe("t2");
    expect(within(transport).getByTestId("music-transport-title").textContent).toBe("七里香");

    // 回到第一首（prev）→ 拉歌词 → LRC 行渲染，首行高亮（source=lrc）
    fireEvent.click(within(transport).getByTestId("music-prev"));
    await waitFor(() => {
      expect(h.callsOf("getLyrics").at(-1)).toEqual({ trackId: "t1" });
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("music-lyric-line")).toHaveLength(3);
    });
    expect(screen.getByTestId("music-lyrics-source").textContent).toBe("LRC");
    const activeText = (): string | undefined =>
      screen
        .getAllByTestId("music-lyric-line")
        .find((el) => el.getAttribute("data-active") === "true")?.textContent ?? undefined;
    expect(activeText()).toBe("晴天");
    getNowPlayingController().seek(30_000);
    await waitFor(() => {
      expect(activeText()).toBe("故事的小黄花");
    });
    expect(screen.getByTestId("music-position").textContent).toBe("0:30");
    getNowPlayingController().seek(35_500);
    await waitFor(() => {
      expect(activeText()).toBe("从出生那年就飘着");
    });

    // 队列 Inspector：2 项，当前项高亮；点击第二项跳转
    const queueItems = screen.getAllByTestId("music-queue-item");
    expect(queueItems).toHaveLength(2);
    expect(queueItems[0]?.getAttribute("data-active")).toBe("true");
    fireEvent.click(queueItems[1] as HTMLElement);
    expect(getNowPlayingController().getSnapshot().index).toBe(1);
    expect(getNowPlayingController().getSnapshot().current?.id).toBe("t2");

    // 停止播放：清空队列并隐藏传输条
    fireEvent.click(screen.getByTestId("music-stop"));
    await waitFor(() => {
      expect(screen.queryByTestId("music-transport")).toBeNull();
    });
    expect(useShellStore.getState().nowPlaying).toBeNull();
    await screen.findByTestId("music-queue-empty");
  });

  it("播放状态持久化到 music/setPlayerState（wire {state}：current/queue/queueIndex/mode/volume/paused）；音量为 0..1、随机/循环切换", async () => {
    const fx = baseFixture({ roots: ["D:\\Music"], tracks: [TRACK_A, TRACK_B] });
    const h = makeHarness(fx);
    renderMusic(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("music-track-row")).toHaveLength(2);
    });
    fireEvent.click(
      within(screen.getAllByTestId("music-track-row")[0] as HTMLElement).getByTestId(
        "music-track-play"
      )
    );
    await waitFor(() => {
      expect(h.callsOf("setPlayerState").length).toBeGreaterThanOrEqual(1);
    });
    const first = h.callsOf("setPlayerState").at(-1);
    expect(first).toEqual({
      state: {
        current: { kind: "track", id: "t1" },
        positionMs: 0,
        queue: [
          { kind: "track", id: "t1" },
          { kind: "track", id: "t2" },
        ],
        queueIndex: 0,
        mode: "order",
        volume: 1,
        paused: false,
      },
    });
    // 切模式（order → repeat-all）与音量
    fireEvent.click(screen.getByTestId("music-mode"));
    await waitFor(() => {
      expect(h.callsOf("setPlayerState").at(-1)?.state).toMatchObject({ mode: "repeat-all" });
    });
    fireEvent.change(screen.getByTestId("music-volume"), { target: { value: "0.4" } });
    await waitFor(() => {
      expect(h.callsOf("setPlayerState").at(-1)?.state).toMatchObject({ volume: 0.4 });
    });
    expect(screen.getByTestId("music-mode").getAttribute("data-mode")).toBe("repeat-all");
    // 睡眠定时选择 → 出现剩余时间
    fireEvent.change(screen.getByTestId("music-sleep-select"), { target: { value: "15" } });
    expect(await screen.findByTestId("music-sleep-remaining")).toBeTruthy();
    expect(getNowPlayingController().getSnapshot().sleepAt).not.toBeNull();
  });

  it("重启恢复：控制器为空时按 music/getPlayerState 还原队列/下标/进度/模式/音量（暂停态不自动播放）", async () => {
    const fx = baseFixture({
      roots: ["D:\\Music"],
      tracks: [TRACK_A, TRACK_B],
      playerState: {
        current: { kind: "track", id: "t2" },
        positionMs: 45_000,
        queue: [
          { kind: "track", id: "t1" },
          { kind: "track", id: "t2" },
        ],
        queueIndex: 1,
        mode: "repeat-all",
        volume: 0.5,
        paused: true,
      },
    });
    const h = makeHarness(fx);
    renderMusic(h);
    await waitFor(() => {
      expect(
        getNowPlayingController()
          .getSnapshot()
          .queue.map((q) => q.id)
      ).toEqual(["t1", "t2"]);
    });
    const snap = getNowPlayingController().getSnapshot();
    expect(snap.index).toBe(1);
    expect(snap.positionMs).toBe(45_000);
    expect(snap.mode).toBe("repeat-all");
    expect(snap.volume).toBe(0.5);
    expect(snap.playing).toBe(false);
    expect(playCount).toBe(0);
    expect(useShellStore.getState().nowPlaying).toMatchObject({
      kind: "track",
      title: "七里香",
      playing: false,
      progressMs: 45_000,
    });
    expect(h.callsOf("getTrack").map((a) => a["id"])).toEqual(["t1", "t2"]);
  });

  it("跨面板持续：卸载面板不销毁控制器；重新挂载沿用控制器现有队列（不再从内核恢复/不覆盖播放）", async () => {
    const fx = baseFixture({ roots: ["D:\\Music"], tracks: [TRACK_A, TRACK_B] });
    const h = makeHarness(fx);
    renderMusic(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("music-track-row")).toHaveLength(2);
    });
    fireEvent.click(
      within(screen.getAllByTestId("music-track-row")[0] as HTMLElement).getByTestId(
        "music-track-play"
      )
    );
    await waitFor(() => {
      expect(useShellStore.getState().nowPlaying?.title).toBe("晴天");
    });
    cleanup(); // 离开音乐面板
    expect(getNowPlayingController().getSnapshot().playing).toBe(true);
    expect(useShellStore.getState().nowPlaying?.title).toBe("晴天");
    const getStateCalls = h.callsOf("getPlayerState").length;

    renderMusic(h); // 回来
    await screen.findByTestId("music-transport");
    expect(screen.getByTestId("music-transport-title").textContent).toBe("晴天");
    expect(h.callsOf("getPlayerState").length).toBe(getStateCalls);
    expect(getNowPlayingController().getSnapshot().playing).toBe(true);
  });
});
