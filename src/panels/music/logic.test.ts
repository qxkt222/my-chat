// panels/music/logic.test.ts — 音乐面板纯函数（W9-C）：媒体 URL、LRC 解析/高亮、时长格式、队列构造、错误码映射。
import { describe, expect, it } from "vitest";
import {
  buildLyricsView,
  buildQueue,
  buildTracksOptions,
  episodeSourceUrl,
  episodeToItem,
  filesMediaUrl,
  findActiveLyricIndex,
  formatDuration,
  formatMs,
  libraryMediaUrl,
  musicErrorKey,
  parseLrc,
  trackSourceUrl,
  trackToItem,
} from "./logic";
import type { Episode, Track } from "./types";

const TRACK: Track = {
  id: "trk-1",
  path: "D:\\Music\\周杰伦\\晴天.flac",
  title: "晴天",
  artist: "周杰伦",
  album: "叶惠美",
  albumArtist: null,
  trackNo: 3,
  year: 2003,
  genre: null,
  durationMs: 269_000,
  coverPath: "media/music/covers/trk-1.jpg",
  lyricsPath: "D:\\Music\\周杰伦\\晴天.lrc",
  addedAt: "2027-01-01T00:00:00.000Z",
  missing: false,
};

const EPISODE: Episode = {
  id: "ep-1",
  showId: "show-1",
  guid: "g1",
  title: "第 1 期",
  description: null,
  audioUrl: "https://example.com/ep1.mp3",
  durationMs: 120_000,
  publishedAt: "2026-12-30",
  downloadedPath: null,
  playedMs: 0,
  played: false,
};

describe("media URL（mcmedia 协议，不发明协议）", () => {
  it("filesMediaUrl：仅放行 media/** 与 generated/**，逐段 percent-encode", () => {
    expect(filesMediaUrl("media/music/covers/trk-1.jpg")).toBe(
      "http://mcmedia.localhost/files/media/music/covers/trk-1.jpg"
    );
    expect(filesMediaUrl("media/podcasts/show-1/ep 1.mp3")).toBe(
      "http://mcmedia.localhost/files/media/podcasts/show-1/ep%201.mp3"
    );
    expect(filesMediaUrl("generated/gen-1.png")).toBe(
      "http://mcmedia.localhost/files/generated/gen-1.png"
    );
    // 非白名单顶层目录 / 穿越 / 空段 / 过短 → null
    expect(filesMediaUrl("gallery/a.png")).toBeNull();
    expect(filesMediaUrl("media/../secrets/a.mp3")).toBeNull();
    expect(filesMediaUrl("media//a.mp3")).toBeNull();
    expect(filesMediaUrl("media")).toBeNull();
    expect(filesMediaUrl("")).toBeNull();
    expect(filesMediaUrl(null)).toBeNull();
  });

  it("libraryMediaUrl：绝对路径 → /library?path=<encoded>；UNC/相对路径拒绝", () => {
    const url = libraryMediaUrl("D:\\Music\\周杰伦\\晴天.flac");
    expect(url).toBe(
      `http://mcmedia.localhost/library?path=${encodeURIComponent("D:\\Music\\周杰伦\\晴天.flac")}`
    );
    expect(libraryMediaUrl("/home/u/a.mp3")).toBe(
      `http://mcmedia.localhost/library?path=${encodeURIComponent("/home/u/a.mp3")}`
    );
    expect(libraryMediaUrl("\\\\server\\share\\a.mp3")).toBeNull();
    expect(libraryMediaUrl("//server/share/a.mp3")).toBeNull();
    expect(libraryMediaUrl("relative/a.mp3")).toBeNull();
    expect(libraryMediaUrl("  ")).toBeNull();
  });

  it("trackSourceUrl：缺失文件不可播；episodeSourceUrl：已下载走 files URL，否则远端 http(s)", () => {
    expect(trackSourceUrl(TRACK)).toContain("mcmedia.localhost/library?path=");
    expect(trackSourceUrl({ ...TRACK, missing: true })).toBeNull();
    expect(episodeSourceUrl(EPISODE)).toBe("https://example.com/ep1.mp3");
    expect(episodeSourceUrl({ ...EPISODE, downloadedPath: "media/podcasts/show-1/ep-1.mp3" })).toBe(
      "http://mcmedia.localhost/files/media/podcasts/show-1/ep-1.mp3"
    );
    expect(episodeSourceUrl({ ...EPISODE, audioUrl: "javascript:alert(1)" })).toBeNull();
  });
});

describe("队列项归一", () => {
  it("trackToItem：kind=track、subtitle=艺人 · 专辑、带 durationMs", () => {
    const item = trackToItem(TRACK);
    expect(item).not.toBeNull();
    expect(item?.kind).toBe("track");
    expect(item?.id).toBe("trk-1");
    expect(item?.title).toBe("晴天");
    expect(item?.subtitle).toBe("周杰伦 · 叶惠美");
    expect(item?.durationMs).toBe(269_000);
    expect(item?.src).toContain("http://mcmedia.localhost/library?path=");
    expect(item?.src).toContain(encodeURIComponent("晴天.flac"));
    // 无艺人/专辑时不写 subtitle；缺失文件 → null
    const bare = trackToItem({ ...TRACK, artist: "", album: "" });
    expect(bare !== null && "subtitle" in bare).toBe(false);
    expect(trackToItem({ ...TRACK, missing: true })).toBeNull();
  });

  it("episodeToItem 带节目名；buildQueue 跳过不可播项并按 startId 定位", () => {
    const item = episodeToItem(EPISODE, "故事 FM");
    expect(item?.kind).toBe("episode");
    expect(item?.subtitle).toBe("故事 FM · 2026-12-30");
    const missingTrack = { ...TRACK, id: "trk-missing", missing: true };
    const items = [
      trackToItem(missingTrack),
      trackToItem(TRACK),
      trackToItem({ ...TRACK, id: "trk-2", title: "七里香" }),
    ];
    const built = buildQueue(items, "trk-2");
    expect(built.queue.map((q) => q.id)).toEqual(["trk-1", "trk-2"]);
    expect(built.index).toBe(1);
    // 找不到 startId → 退回 0
    expect(buildQueue(items, "nope").index).toBe(0);
  });
});

describe("LRC 歌词解析与高亮", () => {
  const LRC = [
    "[ti:晴天]",
    "[ar:周杰伦]",
    "[00:00.00]晴天",
    "[00:28.50][01:05.20]故事的小黄花",
    "[00:32.10]从出生那年就飘着",
    "[01:08.900]童年的荡秋千",
  ].join("\r\n");

  it("parseLrc：多时间标签行展开、元数据行忽略、按时间升序", () => {
    const lines = parseLrc(LRC);
    expect(lines).toEqual([
      { timeMs: 0, text: "晴天" },
      { timeMs: 28_500, text: "故事的小黄花" },
      { timeMs: 32_100, text: "从出生那年就飘着" },
      { timeMs: 65_200, text: "故事的小黄花" },
      { timeMs: 68_900, text: "童年的荡秋千" },
    ]);
  });

  it("findActiveLyricIndex：取最后一个 timeMs ≤ positionMs 的行；早于首行 → -1", () => {
    const lines = parseLrc(LRC);
    expect(findActiveLyricIndex(lines, -1)).toBe(-1);
    expect(findActiveLyricIndex(lines, 0)).toBe(0);
    expect(findActiveLyricIndex(lines, 28_499)).toBe(0);
    expect(findActiveLyricIndex(lines, 28_500)).toBe(1);
    expect(findActiveLyricIndex(lines, 32_100)).toBe(2);
    expect(findActiveLyricIndex(lines, 65_199)).toBe(2);
    expect(findActiveLyricIndex(lines, 90_000)).toBe(4);
  });

  it("buildLyricsView：带时间标签 → timed；无时间标签 → plain；空 → 空", () => {
    expect(buildLyricsView(LRC).timed).toHaveLength(5);
    expect(buildLyricsView(LRC).plain).toEqual([]);
    expect(buildLyricsView("第一行\n\n第二行\r\n第三行")).toEqual({
      timed: [],
      plain: ["第一行", "第二行", "第三行"],
    });
    expect(buildLyricsView(null)).toEqual({ timed: [], plain: [] });
    expect(buildLyricsView("   ")).toEqual({ timed: [], plain: [] });
  });
});

describe("格式 / 错误码 / 查询参数", () => {
  it("formatMs / formatDuration", () => {
    expect(formatMs(0)).toBe("0:00");
    expect(formatMs(9_000)).toBe("0:09");
    expect(formatMs(269_000)).toBe("4:29");
    expect(formatMs(3_665_000)).toBe("1:01:05");
    expect(formatMs(-5)).toBe("0:00");
    expect(formatMs(Number.NaN)).toBe("0:00");
    expect(formatDuration(120_000)).toBe("2:00");
    expect(formatDuration(null)).toBe("--:--");
    expect(formatDuration(0)).toBe("--:--");
  });

  it("musicErrorKey：已知内核码映射到专属文案；未知回退通用前缀", () => {
    expect(musicErrorKey("music/scan-busy")).toBe("panel.music.err.scanBusy");
    expect(musicErrorKey("music/feed-fetch-failed")).toBe("panel.music.err.feedFetch");
    expect(musicErrorKey("music/download-failed")).toBe("panel.music.err.download");
    expect(musicErrorKey("ui/not-folder")).toBe("panel.music.folder.notDir");
    expect(musicErrorKey("music/something-new")).toBe("panel.music.err.prefix");
  });

  it("buildTracksOptions：空值过滤键省略；sort 恒带", () => {
    expect(buildTracksOptions({ sort: "default" })).toEqual({ sort: "default" });
    expect(
      buildTracksOptions({
        query: "  晴天 ",
        sort: "title",
        album: "叶惠美",
        artist: "",
        playlistId: "",
      })
    ).toEqual({ query: "晴天", sort: "title", album: "叶惠美" });
  });
});
