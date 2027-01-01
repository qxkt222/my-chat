// panels/video/logic.test.ts — 视频面板纯函数（W9-C）：媒体 URL、画中画 label/hash、字幕解析/延迟平移/当前 cue、格式化、错误码。
import { describe, expect, it } from "vitest";
import {
  activeCueText,
  buildListOptions,
  collectTags,
  filesMediaUrl,
  formatBytes,
  formatDelay,
  formatDuration,
  formatMs,
  formatResolution,
  formatVttTime,
  libraryMediaUrl,
  nextInQueue,
  parsePlainSubtitle,
  parseTimeToken,
  parseVttCues,
  pipHash,
  pipLabel,
  progressPercent,
  sanitizeLabelPart,
  shiftVtt,
  videoErrorKey,
  videoSourceUrl,
  videoThumbUrl,
} from "./logic";
import type { VideoItem } from "./types";

function item(overrides?: Partial<VideoItem>): VideoItem {
  return {
    id: "v1",
    path: "D:\\Videos\\纪录片 第1集.mp4",
    title: "纪录片 第1集",
    sizeBytes: 1_048_576,
    durationMs: 600_000,
    width: 1920,
    height: 1080,
    videoCodec: "h264",
    audioCodec: "aac",
    container: "mp4",
    thumbPath: "media/video/thumbs/v1.jpg",
    addedAt: "2027-01-01T00:00:00.000Z",
    tags: ["纪录片", "自然"],
    watched: false,
    lastPositionMs: 0,
    lastPlayedAt: null,
    playCount: 0,
    missing: false,
    probed: true,
    probeError: null,
    ...overrides,
  };
}

const VTT = [
  "WEBVTT",
  "",
  "NOTE 这是注释块",
  "",
  "1",
  "00:00:01.000 --> 00:00:04.000",
  "第一句",
  "",
  "00:00:04.500 --> 00:00:07.250 align:center",
  "<i>第二句</i>",
  "第二句续行",
  "",
  "00:01:02.000 --> 00:01:05.000",
  "一分钟以后",
].join("\r\n");

describe("媒体 URL 与画中画路由", () => {
  it("videoSourceUrl / videoThumbUrl / filesMediaUrl / libraryMediaUrl", () => {
    expect(videoSourceUrl(item())).toBe(
      `http://mcmedia.localhost/library?path=${encodeURIComponent("D:\\Videos\\纪录片 第1集.mp4")}`
    );
    expect(videoSourceUrl(item({ missing: true }))).toBeNull();
    expect(videoThumbUrl(item())).toBe("http://mcmedia.localhost/files/media/video/thumbs/v1.jpg");
    expect(videoThumbUrl(item({ thumbPath: null }))).toBeNull();
    expect(filesMediaUrl("media/video/thumbs/v1.jpg")).toContain(
      "/files/media/video/thumbs/v1.jpg"
    );
    expect(filesMediaUrl("gallery/x.png")).toBeNull();
    expect(filesMediaUrl("media/../x")).toBeNull();
    expect(libraryMediaUrl("\\\\nas\\share\\a.mp4")).toBeNull();
    expect(libraryMediaUrl("videos/a.mp4")).toBeNull();
    expect(libraryMediaUrl("/mnt/videos/a.mp4")).toContain("library?path=");
  });

  it("pipLabel / pipHash：label 形如 pip-<id>（净化到 [A-Za-z0-9_-] ≤32），hash 为 #/video?mini=<id>", () => {
    expect(sanitizeLabelPart("vid-1")).toBe("vid-1");
    expect(sanitizeLabelPart("a b/c?d")).toBe("a-b-c-d");
    expect(sanitizeLabelPart("---")).toBe("window");
    expect(sanitizeLabelPart("x".repeat(40))).toHaveLength(32);
    expect(pipLabel("vid-1")).toBe("pip-vid-1");
    expect(pipLabel("a b")).toBe("pip-a-b");
    expect(pipHash("vid-1")).toBe("#/video?mini=vid-1");
    expect(pipHash("a b")).toBe("#/video?mini=a%20b");
  });
});

describe("进度 / 队列 / 格式化", () => {
  it("progressPercent：按 lastPositionMs/durationMs 计算并钳到 0..100；未开始/未知时长 → 0", () => {
    expect(progressPercent(item({ lastPositionMs: 300_000, durationMs: 600_000 }))).toBe(50);
    expect(progressPercent(item({ lastPositionMs: 10_000, durationMs: 0 }))).toBe(0);
    expect(progressPercent(item({ lastPositionMs: 0, durationMs: 600_000 }))).toBe(0);
    expect(progressPercent(item({ lastPositionMs: 900_000, durationMs: 600_000 }))).toBe(100);
  });

  it("nextInQueue：按列表顺序取下一项；末尾/不在列表 → null", () => {
    const list = [item({ id: "a" }), item({ id: "b" }), item({ id: "c" })];
    expect(nextInQueue(list, "a")?.id).toBe("b");
    expect(nextInQueue(list, "c")).toBeNull();
    expect(nextInQueue(list, "zzz")).toBeNull();
  });

  it("formatMs / formatDuration / formatBytes / formatResolution / formatDelay", () => {
    expect(formatMs(0)).toBe("0:00");
    expect(formatMs(62_000)).toBe("1:02");
    expect(formatMs(3_725_000)).toBe("1:02:05");
    expect(formatMs(-1)).toBe("0:00");
    expect(formatDuration(600_000)).toBe("10:00");
    expect(formatDuration(null)).toBe("--:--");
    expect(formatDuration(0)).toBe("--:--");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1_048_576)).toBe("1.0 MB");
    expect(formatBytes(3_221_225_472)).toBe("3.0 GB");
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatResolution(1920, 1080)).toBe("1920×1080");
    expect(formatResolution(0, 1080)).toBe("");
    expect(formatDelay(0)).toBe("0.0s");
    expect(formatDelay(500)).toBe("+0.5s");
    expect(formatDelay(-1500)).toBe("-1.5s");
  });
});

describe("字幕：WebVTT 解析 / 延迟平移 / 当前 cue", () => {
  it("parseVttCues：解析时间、剥内联标签、忽略 NOTE 块、支持 align 设置、保持多行文本", () => {
    const cues = parseVttCues(VTT);
    expect(cues).toEqual([
      { startMs: 1000, endMs: 4000, text: "第一句" },
      { startMs: 4500, endMs: 7250, text: "第二句\n第二句续行" },
      { startMs: 62_000, endMs: 65_000, text: "一分钟以后" },
    ]);
  });

  it("parseTimeToken / formatVttTime：hh:mm:ss.mmm 与 mm:ss,mmm 都接受", () => {
    expect(parseTimeToken("00:00:01.000")).toBe(1000);
    expect(parseTimeToken("01:02:03.450")).toBe(3_723_450);
    expect(parseTimeToken("02:03,500")).toBe(123_500);
    expect(parseTimeToken("nonsense")).toBeNull();
    expect(formatVttTime(0)).toBe("00:00:00.000");
    expect(formatVttTime(3_723_450)).toBe("01:02:03.450");
    expect(formatVttTime(-100)).toBe("00:00:00.000");
  });

  it("shiftVtt：正延迟整体后移；负延迟钳到 0；0 原样返回", () => {
    const plus = shiftVtt(VTT, 500);
    expect(plus).toContain("00:00:01.500 --> 00:00:04.500");
    expect(plus).toContain("00:00:05.000 --> 00:00:07.750 align:center");
    expect(plus).toContain("00:01:02.500 --> 00:01:05.500");
    expect(plus).toContain("第一句");
    const minus = shiftVtt("WEBVTT\n\n00:00:00.400 --> 00:00:02.000\n早\n", -1000);
    expect(minus).toContain("00:00:00.000 --> 00:00:01.000");
    expect(shiftVtt(VTT, 0)).toBe(VTT);
  });

  it("activeCueText：按 [start,end) 命中 cue；正延迟让字幕更晚出现、负延迟更早", () => {
    const cues = parseVttCues(VTT);
    expect(activeCueText(cues, 0)).toBe("");
    expect(activeCueText(cues, 1000)).toBe("第一句");
    expect(activeCueText(cues, 3999)).toBe("第一句");
    expect(activeCueText(cues, 4000)).toBe("");
    expect(activeCueText(cues, 4500)).toBe("第二句\n第二句续行");
    // 延迟 +500ms：500ms 时字幕还未出现（等价于视频时间 0ms）
    expect(activeCueText(cues, 500, 500)).toBe("");
    expect(activeCueText(cues, 1500, 500)).toBe("第一句");
    // 延迟 -500ms：视频 500ms 时已显示第一句
    expect(activeCueText(cues, 500, -500)).toBe("第一句");
    expect(activeCueText(cues, 70_000)).toBe("");
  });

  it("parsePlainSubtitle：ASS 转纯文本后按非空行切分", () => {
    expect(parsePlainSubtitle("第一行\r\n\r\n  第二行  \n")).toEqual(["第一行", "第二行"]);
  });
});

describe("错误码 / list options / 标签", () => {
  it("videoErrorKey：已知内核码与本地伪码映射；未知回退通用前缀", () => {
    expect(videoErrorKey("video/unsupported-file")).toBe("panel.video.err.unsupported");
    expect(videoErrorKey("video/path-not-found")).toBe("panel.video.err.pathNotFound");
    expect(videoErrorKey("video/subtitle-not-found")).toBe("panel.video.err.subtitleNotFound");
    expect(videoErrorKey("gallery/invalid-argument")).toBe("panel.video.err.captureInvalid");
    expect(videoErrorKey("ui/not-folder")).toBe("panel.video.folder.notDir");
    expect(videoErrorKey("ui/pip-failed")).toBe("panel.video.err.pipFailed");
    expect(videoErrorKey("video/brand-new")).toBe("panel.video.err.prefix");
  });

  it("buildListOptions：空值省略、default 排序/方向不下发；collectTags 计数降序", () => {
    expect(buildListOptions({ filter: "all" })).toEqual({ filter: "all" });
    expect(
      buildListOptions({
        filter: "continue",
        query: " 纪录 ",
        playlistId: "pl1",
        tag: "自然",
        sort: "duration",
        order: "desc",
      })
    ).toEqual({
      filter: "continue",
      query: "纪录",
      playlistId: "pl1",
      tag: "自然",
      sort: "duration",
      order: "desc",
    });
    expect(buildListOptions({ filter: "recent", sort: "default", order: "default" })).toEqual({
      filter: "recent",
    });
    expect(
      collectTags([
        item({ tags: ["a", "b"] }),
        item({ id: "v2", tags: ["b", ""] }),
        item({ id: "v3", tags: ["b", "c"] }),
      ])
    ).toEqual([
      { tag: "b", count: 3 },
      { tag: "a", count: 1 },
      { tag: "c", count: 1 },
    ]);
  });
});
