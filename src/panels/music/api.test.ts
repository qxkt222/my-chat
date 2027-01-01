// panels/music/api.test.ts — 音乐面板内核调用面（W9-C）：wire 顶层键逐字对齐 docs/kernel-namespaces.md §5 music + 解析容错 + 错误码。
import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import * as api from "./api";
import { MusicPanelError } from "./api";

type Handler = (args: JsonObject) => unknown;

function makeKernel(handlers: Record<string, Handler | JsonValue>): {
  kernel: KernelClient;
  calls: Array<{ ns: string; method: string; args: JsonObject }>;
  argsOf: (method: string) => JsonObject;
} {
  const calls: Array<{ ns: string; method: string; args: JsonObject }> = [];
  const kernel = {
    async rpc(ns: string, method: string, args: JsonObject = {}): Promise<JsonValue> {
      calls.push({ ns, method, args });
      const handler = handlers[`${ns}/${method}`];
      if (handler === undefined)
        throw Object.assign(new Error(`mock/not-found ${ns}/${method}`), {
          code: "mock/not-found",
        });
      const value = typeof handler === "function" ? await handler(args) : handler;
      return value as JsonValue;
    },
  } as unknown as KernelClient;
  return {
    kernel,
    calls,
    argsOf: (method) => {
      const hit = calls.find((c) => c.method === method);
      if (hit === undefined) throw new Error(`no call to ${method}`);
      return hit.args;
    },
  };
}

const TRACK_RAW = {
  id: "trk-1",
  path: "D:\\Music\\a.flac",
  title: "晴天",
  artist: "周杰伦",
  album: "叶惠美",
  albumArtist: null,
  trackNo: 3,
  year: 2003,
  genre: null,
  durationMs: 269000,
  coverPath: "media/music/covers/trk-1.jpg",
  lyricsPath: "D:\\Music\\a.lrc",
  addedAt: "2027-01-01T00:00:00.000Z",
  missing: false,
};

const PLAYER_STATE_RAW = {
  current: { kind: "track", id: "trk-1" },
  positionMs: 12000,
  queue: [
    { kind: "track", id: "trk-1" },
    { kind: "episode", id: "ep-1" },
  ],
  queueIndex: 0,
  mode: "repeat-all",
  volume: 0.7,
  paused: true,
  updatedAt: "2027-01-01T00:00:00.000Z",
};

describe("music api · wire 形状（args 顶层键 = 文档 wire args）", () => {
  it("资料库读面：listLibraryRoots/listTracks/listAlbums/listArtists/listShows/listPlaylists/getPlayerState", async () => {
    const k = makeKernel({
      "music/listLibraryRoots": ["D:\\Music"],
      "music/listTracks": [TRACK_RAW],
      "music/listAlbums": [
        {
          name: "叶惠美",
          artist: "周杰伦",
          year: 2003,
          trackCount: 1,
          durationMs: 269000,
          coverPath: null,
        },
      ],
      "music/listArtists": [{ name: "周杰伦", albumCount: 1, trackCount: 1, durationMs: 269000 }],
      "music/listShows": [
        { id: "show-1", feedUrl: "https://x/feed.xml", title: "故事 FM", author: "主播" },
      ],
      "music/listPlaylists": [
        { id: "pl-1", name: "通勤", trackIds: ["trk-1"], createdAt: "t0", updatedAt: "t1" },
      ],
      "music/getPlayerState": PLAYER_STATE_RAW,
    });

    expect(await api.listLibraryRoots(k.kernel)).toEqual(["D:\\Music"]);
    expect(k.argsOf("listLibraryRoots")).toEqual({});

    const tracks = await api.listTracks(k.kernel, { query: "晴", sort: "title" });
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.title).toBe("晴天");
    expect(tracks[0]?.coverPath).toBe("media/music/covers/trk-1.jpg");
    expect(k.argsOf("listTracks")).toEqual({ options: { query: "晴", sort: "title" } });

    expect((await api.listAlbums(k.kernel))[0]?.trackCount).toBe(1);
    expect(k.argsOf("listAlbums")).toEqual({});
    expect((await api.listArtists(k.kernel))[0]?.albumCount).toBe(1);
    expect(k.argsOf("listArtists")).toEqual({});
    expect((await api.listShows(k.kernel))[0]?.title).toBe("故事 FM");
    expect(k.argsOf("listShows")).toEqual({});
    expect((await api.listPlaylists(k.kernel))[0]?.trackIds).toEqual(["trk-1"]);
    expect(k.argsOf("listPlaylists")).toEqual({});

    const state = await api.getPlayerState(k.kernel);
    expect(state.mode).toBe("repeat-all");
    expect(state.queue).toHaveLength(2);
    expect(state.volume).toBe(0.7);
    expect(state.paused).toBe(true);
    expect(k.argsOf("getPlayerState")).toEqual({});
    expect(k.calls.every((c) => c.ns === "music")).toBe(true);
  });

  it("扫描/文件夹：scanFolder {folder,options} · scanStatus {} · removeFolder {folder,options}", async () => {
    const k = makeKernel({
      "music/scanFolder": {
        folder: "D:\\Music",
        total: 2,
        added: 2,
        updated: 0,
        unchanged: 0,
        missing: 0,
        skipped: 0,
        errors: [],
        durationMs: 12,
        scannedAt: "t",
      },
      "music/scanStatus": {
        running: false,
        folder: "D:\\Music",
        phase: "idle",
        processed: 2,
        total: 2,
      },
      "music/removeFolder": { folder: "D:\\Music", removedRoot: true, removedTracks: 2 },
    });
    const res = await api.scanFolder(k.kernel, "D:\\Music", { force: true });
    expect(res.added).toBe(2);
    expect(k.argsOf("scanFolder")).toEqual({ folder: "D:\\Music", options: { force: true } });
    const st = await api.scanStatus(k.kernel);
    expect(st.running).toBe(false);
    expect(k.argsOf("scanStatus")).toEqual({});
    const removed = await api.removeFolder(k.kernel, "D:\\Music");
    expect(removed).toEqual({ folder: "D:\\Music", removedRoot: true, removedTracks: 2 });
    expect(k.argsOf("removeFolder")).toEqual({ folder: "D:\\Music", options: {} });
  });

  it("曲目/专辑/歌词：getTrack {id} · getAlbum {album,options} · getLyrics {trackId}", async () => {
    const k = makeKernel({
      "music/getTrack": TRACK_RAW,
      "music/getAlbum": {
        name: "叶惠美",
        artist: "周杰伦",
        tracks: [TRACK_RAW],
        durationMs: 269000,
      },
      "music/getLyrics": {
        trackId: "trk-1",
        lyricsPath: "D:\\Music\\a.lrc",
        text: "[00:01.00]晴天",
        source: "lrc",
      },
    });
    expect((await api.getTrack(k.kernel, "trk-1"))?.id).toBe("trk-1");
    expect(k.argsOf("getTrack")).toEqual({ id: "trk-1" });
    const album = await api.getAlbum(k.kernel, "叶惠美", { artist: "周杰伦" });
    expect(album.tracks).toHaveLength(1);
    expect(k.argsOf("getAlbum")).toEqual({ album: "叶惠美", options: { artist: "周杰伦" } });
    const lyrics = await api.getLyrics(k.kernel, "trk-1");
    expect(lyrics.source).toBe("lrc");
    expect(lyrics.text).toContain("晴天");
    expect(k.argsOf("getLyrics")).toEqual({ trackId: "trk-1" });

    const kNull = makeKernel({ "music/getTrack": null });
    expect(await api.getTrack(kNull.kernel, "missing")).toBeNull();
  });

  it("歌单：createPlaylist {name,options} · getPlaylist {id} · updatePlaylist {id,patch} · deletePlaylist {id} · add/removePlaylistTracks {id,trackIds}", async () => {
    const pl = { id: "pl-1", name: "通勤", trackIds: ["trk-1"], createdAt: "t0", updatedAt: "t1" };
    const k = makeKernel({
      "music/createPlaylist": pl,
      "music/getPlaylist": pl,
      "music/updatePlaylist": { ...pl, name: "夜跑" },
      "music/deletePlaylist": { id: "pl-1", deleted: true },
      "music/addPlaylistTracks": pl,
      "music/removePlaylistTracks": { ...pl, trackIds: [] },
    });
    expect((await api.createPlaylist(k.kernel, "通勤", { trackIds: ["trk-1"] })).id).toBe("pl-1");
    expect(k.argsOf("createPlaylist")).toEqual({ name: "通勤", options: { trackIds: ["trk-1"] } });
    expect((await api.getPlaylist(k.kernel, "pl-1"))?.name).toBe("通勤");
    expect(k.argsOf("getPlaylist")).toEqual({ id: "pl-1" });
    expect((await api.updatePlaylist(k.kernel, "pl-1", { name: "夜跑" })).name).toBe("夜跑");
    expect(k.argsOf("updatePlaylist")).toEqual({ id: "pl-1", patch: { name: "夜跑" } });
    expect(await api.deletePlaylist(k.kernel, "pl-1")).toEqual({ id: "pl-1", deleted: true });
    expect(k.argsOf("deletePlaylist")).toEqual({ id: "pl-1" });
    await api.addPlaylistTracks(k.kernel, "pl-1", ["trk-1"]);
    expect(k.argsOf("addPlaylistTracks")).toEqual({ id: "pl-1", trackIds: ["trk-1"] });
    await api.removePlaylistTracks(k.kernel, "pl-1", ["trk-1"]);
    expect(k.argsOf("removePlaylistTracks")).toEqual({ id: "pl-1", trackIds: ["trk-1"] });
  });

  it("播客：subscribePodcast {feedUrl} · refreshPodcast {showId} · listEpisodes {showId} · getEpisode {id} · downloadEpisode {episodeId,options} · updateEpisodeProgress {episodeId,positionMs} · markEpisodePlayed {episodeId,played} · unsubscribePodcast {showId,options}", async () => {
    const show = { id: "show-1", feedUrl: "https://x/feed.xml", title: "故事 FM", author: "主播" };
    const ep = {
      id: "ep-1",
      showId: "show-1",
      guid: "g1",
      title: "第 1 期",
      audioUrl: "https://x/1.mp3",
      durationMs: 120000,
      playedMs: 0,
      played: false,
      downloadedPath: null,
    };
    const k = makeKernel({
      "music/subscribePodcast": { show, created: true, episodesAdded: 2 },
      "music/refreshPodcast": { show, added: 1, updated: 0, total: 3 },
      "music/listEpisodes": [ep],
      "music/getEpisode": ep,
      "music/downloadEpisode": { ...ep, downloadedPath: "media/podcasts/show-1/ep-1.mp3" },
      "music/updateEpisodeProgress": { ...ep, playedMs: 60000 },
      "music/markEpisodePlayed": { ...ep, played: true },
      "music/unsubscribePodcast": {
        showId: "show-1",
        removed: true,
        removedEpisodes: 2,
        removedFiles: 1,
      },
    });
    expect((await api.subscribePodcast(k.kernel, "https://x/feed.xml")).episodesAdded).toBe(2);
    expect(k.argsOf("subscribePodcast")).toEqual({ feedUrl: "https://x/feed.xml" });
    expect((await api.refreshPodcast(k.kernel, "show-1")).total).toBe(3);
    expect(k.argsOf("refreshPodcast")).toEqual({ showId: "show-1" });
    expect(await api.listEpisodes(k.kernel, "show-1")).toHaveLength(1);
    expect(k.argsOf("listEpisodes")).toEqual({ showId: "show-1" });
    await api.listEpisodes(k.kernel, null);
    expect(k.calls.filter((c) => c.method === "listEpisodes")[1]?.args).toEqual({ showId: null });
    expect((await api.getEpisode(k.kernel, "ep-1"))?.id).toBe("ep-1");
    expect(k.argsOf("getEpisode")).toEqual({ id: "ep-1" });
    expect((await api.downloadEpisode(k.kernel, "ep-1", { force: true })).downloadedPath).toContain(
      "media/podcasts/"
    );
    expect(k.argsOf("downloadEpisode")).toEqual({ episodeId: "ep-1", options: { force: true } });
    expect((await api.updateEpisodeProgress(k.kernel, "ep-1", 60000.4)).playedMs).toBe(60000);
    expect(k.argsOf("updateEpisodeProgress")).toEqual({ episodeId: "ep-1", positionMs: 60000 });
    expect((await api.markEpisodePlayed(k.kernel, "ep-1", true)).played).toBe(true);
    expect(k.argsOf("markEpisodePlayed")).toEqual({ episodeId: "ep-1", played: true });
    expect(
      (await api.unsubscribePodcast(k.kernel, "show-1", { deleteDownloads: true })).removedFiles
    ).toBe(1);
    expect(k.argsOf("unsubscribePodcast")).toEqual({
      showId: "show-1",
      options: { deleteDownloads: true },
    });
  });

  it("setPlayerState：{state} 包裹局部 patch，undefined 字段丢弃，null current 保留", async () => {
    const k = makeKernel({ "music/setPlayerState": PLAYER_STATE_RAW });
    await api.setPlayerState(k.kernel, {
      current: null,
      positionMs: 5000.6,
      mode: "shuffle",
      volume: 1.5,
      paused: false,
    });
    expect(k.argsOf("setPlayerState")).toEqual({
      state: { current: null, positionMs: 5001, mode: "shuffle", volume: 1, paused: false },
    });
    await api.setPlayerState(k.kernel, {
      current: { kind: "episode", id: "ep-1" },
      queue: [{ kind: "track", id: "trk-1" }],
      queueIndex: 0,
    });
    expect(k.calls[1]?.args).toEqual({
      state: {
        current: { kind: "episode", id: "ep-1" },
        queue: [{ kind: "track", id: "trk-1" }],
        queueIndex: 0,
      },
    });
    expect(api.toPlayerStateWire({})).toEqual({});
  });
});

describe("music api · 解析容错与错误码", () => {
  it("内核业务错误保留 code；toMusicError 归一非 Error / 无 code 抛出物", async () => {
    const failing = {
      async rpc(): Promise<JsonValue> {
        throw Object.assign(new Error("folder not found: X"), { code: "music/folder-not-found" });
      },
    } as unknown as KernelClient;
    await expect(api.scanFolder(failing, "X")).rejects.toMatchObject({
      code: "music/folder-not-found",
    });
    expect(api.toMusicError(Object.assign(new Error("busy"), { code: "music/scan-busy" }))).toEqual(
      {
        code: "music/scan-busy",
        message: "busy",
      }
    );
    expect(api.toMusicError("boom")).toEqual({ code: "", message: "boom" });
    expect(api.toMusicError(new MusicPanelError("music/bad-response", "bad"))).toEqual({
      code: "music/bad-response",
      message: "bad",
    });
  });

  it("坏响应 → music/bad-response（track 缺 id / listTracks 非数组 / playerState 非对象）", async () => {
    const k1 = makeKernel({ "music/listTracks": { nope: true } });
    await expect(api.listTracks(k1.kernel)).rejects.toMatchObject({ code: "music/bad-response" });
    const k2 = makeKernel({ "music/getTrack": { path: "x" } });
    await expect(api.getTrack(k2.kernel, "a")).rejects.toMatchObject({
      code: "music/bad-response",
    });
    const k3 = makeKernel({ "music/getPlayerState": "oops" });
    await expect(api.getPlayerState(k3.kernel)).rejects.toMatchObject({
      code: "music/bad-response",
    });
  });

  it("parsePlayerState：缺字段容错、非法 mode 回退 order、坏 queue 项剔除、queueIndex 钳制", () => {
    const state = api.parsePlayerState({
      current: { kind: "video", id: "x" },
      queue: [
        { kind: "track", id: "a" },
        { kind: "bogus", id: "b" },
        null,
        { kind: "episode", id: "c" },
      ],
      queueIndex: 99,
      mode: "weird",
      volume: 9,
    });
    expect(state.current).toBeNull();
    expect(state.queue).toEqual([
      { kind: "track", id: "a" },
      { kind: "episode", id: "c" },
    ]);
    expect(state.queueIndex).toBe(2);
    expect(state.mode).toBe("order");
    expect(state.volume).toBe(1);
    expect(state.paused).toBe(true);
    expect(state.positionMs).toBe(0);
  });

  it("parseScanStatus / parseScanResult / parseLyrics 容错", () => {
    const status = api.parseScanStatus({
      running: true,
      folder: "D:/M",
      phase: "scan",
      processed: 3,
      total: 10,
      lastError: "x",
    });
    expect(status).toEqual({
      running: true,
      folder: "D:/M",
      phase: "scan",
      processed: 3,
      total: 10,
      lastError: "x",
    });
    const result = api.parseScanResult({
      total: 4,
      added: 2,
      errors: [{ path: "a", message: "bad" }, "junk"],
    });
    expect(result.added).toBe(2);
    expect(result.errors).toEqual([{ path: "a", message: "bad" }]);
    expect(api.parseLyrics({ text: "歌词", source: "embedded" }, "t1")).toEqual({
      trackId: "t1",
      lyricsPath: null,
      text: "歌词",
      source: "embedded",
    });
  });
});
