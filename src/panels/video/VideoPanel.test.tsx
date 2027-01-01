// @vitest-environment jsdom
// panels/video/VideoPanel.test.tsx — 视频/播放器面板组件测试（W9-C）：空态添加视频/扫描、三态、海报网格/过滤/搜索/排序/标签、
// 播放页（续看/倍速/拖动/已看完/连播）、字幕（srt→vtt / 延迟微调 / 纯文本）、截帧→gallery、画中画、迷你路由、片单、错误码 UI、wire 形状。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import { deferred } from "@/test/helpers";
import { resetShellStoreForTests, useShellStore } from "@/shell/state/shellStore";
import { getNowPlayingController, resetNowPlayingControllerForTests } from "@/shell/nowplaying";
import VideoPanel from "./index";
import type { VideoItem, VideoPlaylist, VideoSubtitleRecord } from "./types";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

type Handler = (args: JsonObject) => unknown;

interface Fx {
  items: VideoItem[];
  playlists: VideoPlaylist[];
  roots: string[];
  subtitles: Record<string, VideoSubtitleRecord[]>;
  subtitleTexts: Record<string, { format: "vtt" | "text"; text: string }>;
  galleryError: { code: string; message: string } | null;
  bootError: { code: string; message: string } | null;
}

function vitem(overrides?: Partial<VideoItem>): VideoItem {
  return {
    id: "vid-1",
    path: "D:\\Videos\\纪录片 第1集.mp4",
    title: "纪录片 第1集",
    sizeBytes: 1_048_576,
    durationMs: 600_000,
    width: 1920,
    height: 1080,
    videoCodec: "h264",
    audioCodec: "aac",
    container: "mp4",
    thumbPath: "media/video/thumbs/vid-1.jpg",
    addedAt: "2027-01-01T00:00:00.000Z",
    tags: ["纪录片"],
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

const VID_1 = vitem();
const VID_2 = vitem({
  id: "vid-2",
  path: "D:\\Videos\\纪录片 第2集.mp4",
  title: "纪录片 第2集",
  thumbPath: null,
  tags: ["纪录片", "自然"],
  durationMs: 300_000,
  sizeBytes: 2_097_152,
  lastPositionMs: 150_000, // 50%
  lastPlayedAt: "2027-01-01T01:00:00.000Z",
});
const VID_3 = vitem({
  id: "vid-3",
  path: "D:\\Videos\\city.mp4",
  title: "城市夜景",
  durationMs: 120_000,
  thumbPath: null,
  tags: [],
  watched: true,
  lastPositionMs: 120_000,
});

const VTT_TEXT = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n你好世界\n";

function baseFx(overrides?: Partial<Fx>): Fx {
  return {
    items: [],
    playlists: [],
    roots: [],
    subtitles: {},
    subtitleTexts: {},
    galleryError: null,
    bootError: null,
    ...overrides,
  };
}

function listIn(fx: Fx, options: JsonObject): VideoItem[] {
  const filter = typeof options["filter"] === "string" ? options["filter"] : "all";
  const query = typeof options["query"] === "string" ? options["query"].toLowerCase() : "";
  const tag = typeof options["tag"] === "string" ? options["tag"] : "";
  const playlistId = typeof options["playlistId"] === "string" ? options["playlistId"] : "";
  const pl = playlistId === "" ? undefined : fx.playlists.find((p) => p.id === playlistId);
  let out = fx.items.filter((it) => {
    if (filter === "continue" && !(it.lastPositionMs > 0 && !it.watched)) return false;
    if (filter === "watched" && !it.watched) return false;
    if (filter === "unwatched" && it.watched) return false;
    if (query !== "" && !`${it.title} ${it.tags.join(" ")}`.toLowerCase().includes(query))
      return false;
    if (tag !== "" && !it.tags.includes(tag)) return false;
    if (pl !== undefined && !pl.itemIds.includes(it.id)) return false;
    return true;
  });
  const sort =
    typeof options["sort"] === "string"
      ? options["sort"]
      : filter === "recent"
        ? "addedAt"
        : filter === "continue"
          ? "lastPlayedAt"
          : "title";
  const desc = options["order"] === "desc" || (options["order"] === undefined && sort !== "title");
  const cmp = (a: VideoItem, b: VideoItem): number => {
    switch (sort) {
      case "duration":
        return a.durationMs - b.durationMs;
      case "size":
        return a.sizeBytes - b.sizeBytes;
      case "lastPlayedAt":
        return String(a.lastPlayedAt ?? "").localeCompare(String(b.lastPlayedAt ?? ""));
      case "addedAt":
        return a.addedAt.localeCompare(b.addedAt);
      default:
        return a.title.localeCompare(b.title);
    }
  };
  out = [...out].sort((a, b) => (desc ? -cmp(a, b) : cmp(a, b)));
  return out.map((it) => ({ ...it, tags: [...it.tags] }));
}

function makeHandlers(fx: Fx): Record<string, Handler> {
  const find = (id: unknown): VideoItem => {
    const it = fx.items.find((x) => x.id === id);
    if (it === undefined) throw Object.assign(new Error("视频不存在"), { code: "video/not-found" });
    return it;
  };
  return {
    "video/listLibraryRoots": () => {
      if (fx.bootError !== null) throw Object.assign(new Error("boot"), fx.bootError);
      return [...fx.roots];
    },
    "video/list": (args) => listIn(fx, (args["options"] ?? {}) as JsonObject),
    "video/get": (args) => fx.items.find((x) => x.id === args["id"]) ?? null,
    "video/update": (args) => {
      const it = find(args["id"]);
      const patch = (args["patch"] ?? {}) as JsonObject;
      if (typeof patch["title"] === "string") it.title = patch["title"];
      if (Array.isArray(patch["tags"]))
        it.tags = (patch["tags"] as unknown[]).filter((x): x is string => typeof x === "string");
      return { ...it, tags: [...it.tags] };
    },
    "video/probe": (args) => ({
      available: true,
      probed: true,
      error: null,
      item: find(args["id"]),
    }),
    "video/remove": (args) => {
      fx.items = fx.items.filter((x) => x.id !== args["id"]);
      return { id: args["id"], removed: true, removedFromPlaylists: 0 };
    },
    "video/updateProgress": (args) => {
      const it = find(args["id"]);
      const pos = Math.max(0, Number(args["positionMs"]));
      it.lastPositionMs = Math.min(pos, it.durationMs);
      it.lastPlayedAt = "2027-01-01T02:00:00.000Z";
      if (it.durationMs > 0 && pos >= it.durationMs * 0.9) it.watched = true;
      return { ...it };
    },
    "video/markWatched": (args) => {
      const it = find(args["id"]);
      if (args["watched"] === true) {
        it.watched = true;
        it.lastPositionMs = it.durationMs;
      } else {
        it.watched = false;
        it.lastPositionMs = 0;
      }
      return { ...it };
    },
    "video/saveThumb": (args) => {
      const it = find(args["id"]);
      it.thumbPath = `media/video/thumbs/${it.id}.jpg`;
      return { ...it };
    },
    "video/registerSubtitles": (args) => ({
      id: args["id"],
      subtitles: [...(fx.subtitles[String(args["id"])] ?? [])],
    }),
    "video/listSubtitles": (args) => [...(fx.subtitles[String(args["id"])] ?? [])],
    "video/getSubtitle": (args) => {
      const entry = fx.subtitleTexts[String(args["name"])];
      if (entry === undefined)
        throw Object.assign(new Error("subtitle not found"), { code: "video/subtitle-not-found" });
      return { id: args["id"], name: args["name"], format: entry.format, text: entry.text };
    },
    "video/listPlaylists": () => fx.playlists.map((p) => ({ ...p, itemIds: [...p.itemIds] })),
    "video/createPlaylist": (args) => {
      const created: VideoPlaylist = {
        id: `vpl-${fx.playlists.length + 1}`,
        name: String(args["name"]),
        itemIds: [],
        createdAt: "t0",
        updatedAt: "t0",
      };
      fx.playlists.push(created);
      return created;
    },
    "video/deletePlaylist": (args) => {
      fx.playlists = fx.playlists.filter((p) => p.id !== args["id"]);
      return { id: args["id"], deleted: true };
    },
    "video/addPlaylistItems": (args) => {
      const pl = fx.playlists.find((p) => p.id === args["id"]);
      if (pl === undefined)
        throw Object.assign(new Error("nf"), { code: "video/playlist-not-found" });
      const ids = (args["itemIds"] ?? []) as string[];
      pl.itemIds = [...new Set([...pl.itemIds, ...ids])];
      return { ...pl };
    },
    "video/removePlaylistItems": (args) => {
      const pl = fx.playlists.find((p) => p.id === args["id"]);
      if (pl === undefined)
        throw Object.assign(new Error("nf"), { code: "video/playlist-not-found" });
      const ids = (args["itemIds"] ?? []) as string[];
      pl.itemIds = pl.itemIds.filter((id) => !ids.includes(id));
      return { ...pl };
    },
    "video/scan": (args) => {
      const folder = String(args["folder"]);
      if (!fx.roots.includes(folder)) fx.roots.push(folder);
      if (fx.items.length === 0) fx.items.push({ ...VID_1 });
      return {
        folder,
        total: 1,
        added: 1,
        updated: 0,
        unchanged: 0,
        missing: 0,
        skipped: 0,
        probed: 1,
        degraded: 0,
        errors: [],
        durationMs: 7,
        scannedAt: "2027-01-01T00:00:00.000Z",
      };
    },
    "video/add": (args) => {
      const filePath = String(args["filePath"]);
      const existing = fx.items.find((x) => x.path === filePath);
      if (existing !== undefined)
        return { path: filePath, added: false, updated: true, item: existing };
      const added = vitem({
        id: "vid-new",
        path: filePath,
        title: filePath.split("\\").pop() ?? filePath,
      });
      fx.items.push(added);
      return { path: filePath, added: true, updated: false, item: added };
    },
    "video/removeFolder": (args) => {
      fx.roots = fx.roots.filter((r) => r !== args["folder"]);
      return { folder: args["folder"], removedRoot: true, removedItems: 1 };
    },
    "gallery/ingest": (args) => {
      if (fx.galleryError !== null)
        throw Object.assign(new Error("ingest failed"), fx.galleryError);
      const req = (args["request"] ?? {}) as JsonObject;
      if (typeof req["dataBase64"] !== "string" || req["dataBase64"] === "") {
        throw Object.assign(new Error("bad"), { code: "gallery/invalid-argument" });
      }
      return { asset: { id: "ast-9" }, deduped: false };
    },
  };
}

interface Harness {
  kernel: KernelClient;
  host: PanelHostApi;
  calls: Array<{ ns: string; method: string; args: JsonObject }>;
  callsOf: (method: string) => JsonObject[];
  callOf: (ns: string, method: string) => JsonObject;
  openFile: ReturnType<typeof vi.fn>;
  stat: ReturnType<typeof vi.fn>;
  openSecondary: ReturnType<typeof vi.fn>;
  setMiniMode: ReturnType<typeof vi.fn>;
}

function makeHarness(
  fx: Fx,
  opts?: { pick?: string; stat?: () => Promise<unknown>; overrides?: Record<string, Handler> }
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
        /* 视频面板不使用流接口 */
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
  const openFile = vi.fn(async () => opts?.pick ?? "");
  const stat = vi.fn(
    opts?.stat ??
      (async () => ({ exists: true, isDir: true, isFile: false, size: 0, modifiedMs: null }))
  );
  const openSecondary = vi.fn(async () => undefined);
  const setMiniMode = vi.fn(async () => undefined);
  const host = {
    fs: { stat },
    dialog: { openFile },
    window: {
      openSecondary,
      setMiniMode,
      closeSelf: vi.fn(async () => undefined),
      setAlwaysOnTop: vi.fn(),
    },
  } as unknown as PanelHostApi;
  const find = (ns: string, method: string): JsonObject => {
    const hit = [...calls].reverse().find((c) => c.ns === ns && c.method === method);
    if (hit === undefined) throw new Error(`no call to ${ns}/${method}`);
    return hit.args;
  };
  return {
    kernel,
    host,
    calls,
    callsOf: (method) =>
      calls.filter((c) => c.ns === "video" && c.method === method).map((c) => c.args),
    callOf: find,
    openFile,
    stat,
    openSecondary,
    setMiniMode,
  };
}

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};
const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

function renderVideo(h: Harness, params = ""): void {
  const props: PanelProps = {
    panelId: "video",
    params: new URLSearchParams(params),
    navigate: vi.fn(),
    host: h.host,
    kernel: h.kernel,
    i18n: passthroughI18n,
    events,
  };
  render(<VideoPanel {...props} />);
}

function videoEl(testId = "video-el"): HTMLVideoElement {
  return screen.getByTestId(testId) as HTMLVideoElement;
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
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,QUJD");
});

afterEach(() => {
  resetNowPlayingControllerForTests();
  vi.restoreAllMocks();
  cleanup();
});

describe("VideoPanel · 空态 / 添加视频 / 扫描 / 三态", () => {
  it("三态之加载态：库根未返回前显示「正在加载视频库…」，就绪后进入空态", async () => {
    const boot = deferred<unknown>();
    const h = makeHarness(baseFx(), {
      overrides: { "video/listLibraryRoots": () => boot.promise },
    });
    renderVideo(h);
    const loading = await screen.findByTestId("video-loading");
    expect(loading.textContent).toContain("正在加载视频库");
    expect(screen.queryByTestId("video-empty")).toBeNull();
    await act(async () => {
      boot.resolve([]);
      await Promise.resolve();
    });
    await screen.findByTestId("video-empty");
    expect(screen.queryByTestId("video-loading")).toBeNull();
  });

  it("添加视频：内核拒绝不支持的文件（video/unsupported-file）→ 错误码横幅显示对应文案", async () => {
    const fx = baseFx();
    const h = makeHarness(fx, {
      pick: "D:\\Videos\\notes.txt",
      overrides: {
        "video/add": () => {
          throw Object.assign(new Error("不是支持的视频文件"), { code: "video/unsupported-file" });
        },
      },
    });
    renderVideo(h);
    await screen.findByTestId("video-empty");
    fireEvent.click(screen.getByTestId("video-empty-add-file"));
    const banner = await screen.findByTestId("video-banner");
    expect(banner.getAttribute("data-code")).toBe("video/unsupported-file");
    expect(banner.textContent).toContain("不支持的文件类型");
    expect(banner.textContent).toContain("video/unsupported-file");
  });

  it("空态「添加视频」：dialog.openFile → video/add {filePath, options:{probe:true}} → 入库并展示海报墙", async () => {
    const fx = baseFx();
    const h = makeHarness(fx, { pick: "D:\\Videos\\新片.mp4" });
    renderVideo(h);
    const empty = await screen.findByTestId("video-empty");
    expect(within(empty).getByText("还没有视频")).toBeTruthy();
    expect(within(empty).getByTestId("video-empty-add-file").textContent).toBe("添加视频");

    fireEvent.click(screen.getByTestId("video-empty-add-file"));
    await waitFor(() => {
      expect(h.callsOf("add")).toEqual([
        { filePath: "D:\\Videos\\新片.mp4", options: { probe: true } },
      ]);
    });
    expect(h.openFile).toHaveBeenCalledWith({
      filters: [{ name: "Video", extensions: ["mp4", "webm", "mkv", "mov", "m4v", "avi"] }],
    });
    const notice = await screen.findByTestId("video-notice");
    expect(notice.textContent).toContain("已添加视频：新片.mp4");
    await screen.findByTestId("video-grid");
    await waitFor(() => {
      expect(screen.queryByTestId("video-empty")).toBeNull();
    });
    expect(screen.getAllByTestId("video-card")).toHaveLength(1);
    // 取消选择（空串）不调 video/add
    cleanup();
    const h2 = makeHarness(baseFx(), { pick: "" });
    renderVideo(h2);
    await screen.findByTestId("video-empty");
    fireEvent.click(screen.getByTestId("video-empty-add-file"));
    await waitFor(() => {
      expect(h2.openFile).toHaveBeenCalledTimes(1);
    });
    expect(h2.callsOf("add")).toHaveLength(0);
  });

  it("扫描文件夹：用户目录（v6\\files 之外）不经 host.fs.stat 预校验 → video/scan {folder, options:{probe:true}}；目录不存在/不是文件夹由内核 video/path-not-found 横幅显示", async () => {
    const fx = baseFx();
    const h = makeHarness(fx);
    renderVideo(h);
    await screen.findByTestId("video-empty");
    fireEvent.change(screen.getByTestId("video-scan-input"), { target: { value: "D:\\Videos" } });
    fireEvent.click(screen.getByTestId("video-scan-submit"));
    await waitFor(() => {
      expect(h.callsOf("scan")).toEqual([{ folder: "D:\\Videos", options: { probe: true } }]);
    });
    // W9-fix P1-2：host.fs.stat 只允许 v6\files|v6\reports，预校验会误拒真实用户目录；面板必须跳过它。
    expect(h.stat).not.toHaveBeenCalled();
    const notice = await screen.findByTestId("video-notice");
    expect(notice.textContent).toContain("新增 1");
    await screen.findByTestId("video-grid");

    const fx2 = baseFx();
    const h2 = makeHarness(fx2, {
      overrides: {
        "video/scan": () => {
          throw Object.assign(new Error("视频文件夹不存在: D:\\a.txt"), {
            code: "video/path-not-found",
          });
        },
      },
    });
    renderVideo(h2);
    await screen.findByTestId("video-empty");
    fireEvent.change(screen.getByTestId("video-scan-input"), { target: { value: "D:\\a.txt" } });
    fireEvent.click(screen.getByTestId("video-scan-submit"));
    const banner = await screen.findByTestId("video-banner");
    expect(banner.getAttribute("data-code")).toBe("video/path-not-found");
    expect(banner.textContent).toContain("路径不存在");
    expect(h2.stat).not.toHaveBeenCalled();
    expect(h2.callsOf("scan")).toHaveLength(1);
  });

  it("启动失败 → 错误态显示内核错误码与重试；重试成功后展示资料库", async () => {
    const fx = baseFx({ bootError: { code: "video/not-ready", message: "not ready" } });
    const h = makeHarness(fx);
    renderVideo(h);
    const errorBox = await screen.findByTestId("video-error");
    expect(within(errorBox).getByTestId("video-error-code").textContent).toBe("video/not-ready");
    fx.bootError = null;
    fx.roots = ["D:\\Videos"];
    fx.items = [{ ...VID_1 }];
    fireEvent.click(screen.getByTestId("video-retry"));
    await screen.findByTestId("video-layout");
    expect(screen.queryByTestId("video-error")).toBeNull();
    await screen.findByTestId("video-card");
  });
});

describe("VideoPanel · 海报网格 / 过滤 / 搜索 / 排序 / 标签 / 片单", () => {
  it("海报卡片：16:9 缩略图（mcmedia files URL）、时长角标、进度条百分比、已看完/缺失角标", async () => {
    const fx = baseFx({
      roots: ["D:\\Videos"],
      items: [
        { ...VID_1 },
        { ...VID_2 },
        { ...VID_3 },
        vitem({ id: "vid-4", title: "丢失", missing: true, thumbPath: null, tags: [] }),
      ],
    });
    const h = makeHarness(fx);
    renderVideo(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(4);
    });
    const cards = screen.getAllByTestId("video-card");
    // vid-1：标题排序在「纪录片 第1集」；缩略图 + 时长角标 10:00 + 进度 0
    const card1 = cards.find((c) => c.getAttribute("data-id") === "vid-1") as HTMLElement;
    expect(within(card1).getByTestId("video-thumb").getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/media/video/thumbs/vid-1.jpg"
    );
    expect(within(card1).getByTestId("video-duration-badge").textContent).toBe("10:00");
    expect(within(card1).getByTestId("video-progress-fill").getAttribute("data-percent")).toBe("0");
    // vid-2：进度 50%，无缩略图 → 占位
    const card2 = cards.find((c) => c.getAttribute("data-id") === "vid-2") as HTMLElement;
    expect(within(card2).getByTestId("video-progress-fill").getAttribute("data-percent")).toBe(
      "50"
    );
    expect(within(card2).getByTestId("video-progress-fill").style.width).toBe("50%");
    expect(within(card2).queryByTestId("video-thumb")).toBeNull();
    expect(within(card2).getByTestId("video-duration-badge").textContent).toBe("5:00");
    // vid-3：已看完角标
    const card3 = cards.find((c) => c.getAttribute("data-id") === "vid-3") as HTMLElement;
    expect(card3.getAttribute("data-watched")).toBe("true");
    expect(card3.textContent).toContain("已看完");
    // vid-4：缺失角标
    const card4 = cards.find((c) => c.getAttribute("data-id") === "vid-4") as HTMLElement;
    expect(card4.textContent).toContain("缺失");
  });

  it("左侧过滤（继续观看由 lastPositionMs 驱动）、标签、搜索、排序/方向都按 wire options 调 video/list", async () => {
    const fx = baseFx({
      roots: ["D:\\Videos"],
      items: [{ ...VID_1 }, { ...VID_2 }, { ...VID_3 }],
    });
    const h = makeHarness(fx);
    renderVideo(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(3);
    });
    expect(h.callsOf("list")[0]).toEqual({ options: { filter: "all" } });

    fireEvent.click(screen.getByTestId("video-nav-continue"));
    await waitFor(() => {
      expect(h.callsOf("list").at(-1)).toEqual({ options: { filter: "continue" } });
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(1);
    });
    expect(screen.getByTestId("video-card").getAttribute("data-id")).toBe("vid-2");
    expect(screen.getByTestId("video-heading").textContent).toBe("继续观看");

    fireEvent.click(screen.getByTestId("video-nav-watched"));
    await waitFor(() => {
      expect(h.callsOf("list").at(-1)).toEqual({ options: { filter: "watched" } });
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(1);
    });
    expect(screen.getByTestId("video-card").getAttribute("data-id")).toBe("vid-3");

    // 标签：点击「自然」→ {filter:'all', tag:'自然'}
    fireEvent.click(screen.getByTestId("video-nav-all"));
    await waitFor(() => {
      expect(h.callsOf("list").at(-1)).toEqual({ options: { filter: "all" } });
    });
    const natural = screen
      .getAllByTestId("video-tag")
      .find((el) => el.getAttribute("data-tag") === "自然") as HTMLElement;
    fireEvent.click(natural);
    await waitFor(() => {
      expect(h.callsOf("list").at(-1)).toEqual({ options: { filter: "all", tag: "自然" } });
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(1);
    });
    expect(screen.getByTestId("video-heading").textContent).toBe("#自然");

    // 搜索 + 排序/方向
    fireEvent.click(screen.getByTestId("video-tag-all"));
    fireEvent.change(screen.getByTestId("video-search"), { target: { value: "纪录" } });
    await waitFor(() => {
      expect(h.callsOf("list").at(-1)).toEqual({ options: { filter: "all", query: "纪录" } });
    });
    fireEvent.change(screen.getByTestId("video-sort"), { target: { value: "duration" } });
    await waitFor(() => {
      expect(h.callsOf("list").at(-1)).toEqual({
        options: { filter: "all", query: "纪录", sort: "duration" },
      });
    });
    fireEvent.change(screen.getByTestId("video-order"), { target: { value: "asc" } });
    await waitFor(() => {
      expect(h.callsOf("list").at(-1)).toEqual({
        options: { filter: "all", query: "纪录", sort: "duration", order: "asc" },
      });
    });
  });

  it("片单：侧栏新建 → 打开过滤（playlistId）→ 删除；文件夹根列表可移除", async () => {
    const fx = baseFx({
      roots: ["D:\\Videos"],
      items: [{ ...VID_1 }, { ...VID_2 }],
      playlists: [
        { id: "vpl-1", name: "周末", itemIds: ["vid-1"], createdAt: "t0", updatedAt: "t0" },
      ],
    });
    const h = makeHarness(fx);
    renderVideo(h);
    await screen.findByTestId("video-sidebar");
    await screen.findAllByTestId("video-playlist-row");
    fireEvent.change(screen.getByTestId("video-playlist-input"), { target: { value: "假期" } });
    fireEvent.click(screen.getByTestId("video-playlist-create"));
    await waitFor(() => {
      expect(h.callsOf("createPlaylist")).toEqual([{ name: "假期", options: {} }]);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("video-playlist-row")).toHaveLength(2);
    });
    // 打开「周末」
    const row = screen
      .getAllByTestId("video-playlist-row")
      .find((el) => el.getAttribute("data-playlist-id") === "vpl-1") as HTMLElement;
    fireEvent.click(within(row).getByTestId("video-playlist-open"));
    await waitFor(() => {
      expect(h.callsOf("list").at(-1)).toEqual({ options: { filter: "all", playlistId: "vpl-1" } });
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(1);
    });
    expect(screen.getByTestId("video-heading").textContent).toBe("周末");
    // 删除 vpl-1 → 清空选择并回到全部
    fireEvent.click(within(row).getByTestId("video-playlist-delete"));
    await waitFor(() => {
      expect(h.callsOf("deletePlaylist")).toEqual([{ id: "vpl-1" }]);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("video-playlist-row")).toHaveLength(1);
    });
    // 文件夹移除
    fireEvent.click(screen.getByTestId("video-root-remove"));
    await waitFor(() => {
      expect(h.callsOf("removeFolder")).toEqual([{ folder: "D:\\Videos", options: {} }]);
    });
    await screen.findByTestId("video-roots-empty");
  });
});

describe("VideoPanel · 播放页：续看 / 倍速 / 播放 / 已看完 / 连播 / 队列", () => {
  it("点卡片进播放页：video + 续看 lastPositionMs、自动播放、倍速、拖动、壳条上报；暂停/拖动写回 updateProgress", async () => {
    const fx = baseFx({
      roots: ["D:\\Videos"],
      items: [{ ...VID_1, lastPositionMs: 42_000 }, { ...VID_2 }],
    });
    const h = makeHarness(fx);
    renderVideo(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(2);
    });
    fireEvent.click(
      screen
        .getAllByTestId("video-card")
        .find((c) => c.getAttribute("data-id") === "vid-1") as HTMLElement
    );
    const page = await screen.findByTestId("video-player-page");
    expect(page.getAttribute("data-item-id")).toBe("vid-1");
    expect(screen.getByTestId("video-player-title").textContent).toBe("纪录片 第1集");
    const el = videoEl();
    expect(el.getAttribute("src")).toBe(
      `http://mcmedia.localhost/library?path=${encodeURIComponent("D:\\Videos\\纪录片 第1集.mp4")}`
    );
    // 自动播放 → 壳条 nowPlaying 为视频态（kind=video）
    await waitFor(() => {
      expect(playCount).toBe(1);
    });
    expect(useShellStore.getState().nowPlaying).toMatchObject({
      kind: "video",
      title: "纪录片 第1集",
      playing: true,
      durationMs: 600_000,
    });
    // loadedmetadata → 续看位置 42s
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(42);
    // timeupdate → 进度推进 + 首次写回 updateProgress
    el.currentTime = 45;
    fireEvent(el, new Event("timeupdate"));
    await waitFor(() => {
      expect(h.callsOf("updateProgress").length).toBeGreaterThanOrEqual(1);
    });
    expect(h.callsOf("updateProgress")[0]).toEqual({ id: "vid-1", positionMs: 45_000 });
    expect(useShellStore.getState().nowPlaying?.progressMs).toBe(45_000);
    expect(screen.getByTestId("video-time").textContent).toBe("0:45 / 10:00");
    // 倍速 0.5×–2×
    expect(
      within(screen.getByTestId("video-rate"))
        .getAllByRole("option")
        .map((o) => o.textContent)
    ).toEqual(["0.5×", "0.75×", "1×", "1.25×", "1.5×", "2×"]);
    fireEvent.change(screen.getByTestId("video-rate"), { target: { value: "1.5" } });
    expect(el.playbackRate).toBe(1.5);
    // 全屏：对舞台容器调 requestFullscreen（jsdom 无实现，测试注入 spy）
    const stage = screen.getByTestId("video-stage");
    const requestFs = vi.fn(() => Promise.resolve());
    Object.defineProperty(stage, "requestFullscreen", { value: requestFs, configurable: true });
    fireEvent.click(screen.getByTestId("video-fullscreen"));
    expect(requestFs).toHaveBeenCalledTimes(1);
    // 拖动到 120s
    fireEvent.change(screen.getByTestId("video-seek"), { target: { value: "120000" } });
    expect(el.currentTime).toBe(120);
    expect(screen.getByTestId("video-time").textContent).toBe("2:00 / 10:00");
    // 暂停 → 立即写回该位置
    fireEvent.click(screen.getByTestId("video-play-toggle"));
    expect(pauseCount).toBe(1);
    await waitFor(() => {
      expect(h.callsOf("updateProgress").at(-1)).toEqual({ id: "vid-1", positionMs: 120_000 });
    });
    expect(useShellStore.getState().nowPlaying?.playing).toBe(false);
    // 标记已看完
    fireEvent.click(screen.getByTestId("video-mark-watched"));
    await waitFor(() => {
      expect(h.callsOf("markWatched")).toEqual([{ id: "vid-1", watched: true }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("video-mark-watched").textContent).toBe("标记未看完");
    });
    // 右侧播放队列：2 项，当前项高亮；点第二项切换
    const queueItems = screen.getAllByTestId("video-queue-item");
    expect(queueItems).toHaveLength(2);
    expect(queueItems[0]?.getAttribute("data-active")).toBe("true");
    fireEvent.click(queueItems[1] as HTMLElement);
    await waitFor(() => {
      expect(screen.getByTestId("video-player-title").textContent).toBe("纪录片 第2集");
    });
  });

  it("播放结束：写回末尾位置；连播开启 → 自动切下一集；关闭连播 → 留在当前项", async () => {
    const fx = baseFx({ roots: ["D:\\Videos"], items: [{ ...VID_1 }, { ...VID_2 }] });
    const h = makeHarness(fx);
    renderVideo(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(2);
    });
    fireEvent.click(
      screen
        .getAllByTestId("video-card")
        .find((c) => c.getAttribute("data-id") === "vid-1") as HTMLElement
    );
    await screen.findByTestId("video-player-page");
    const el = videoEl();
    fireEvent(el, new Event("loadedmetadata"));
    el.currentTime = 600;
    fireEvent(el, new Event("timeupdate"));
    fireEvent(el, new Event("ended"));
    // 连播默认开启 → 自动切到 vid-2
    await waitFor(() => {
      expect(screen.getByTestId("video-player-title").textContent).toBe("纪录片 第2集");
    });
    expect(
      h.callsOf("updateProgress").some((a) => a["id"] === "vid-1" && a["positionMs"] === 600_000)
    ).toBe(true);
    // 关闭连播后结束当前项 → 留在原地
    fireEvent.click(screen.getByTestId("video-autoplay"));
    const el2 = videoEl();
    fireEvent(el2, new Event("loadedmetadata"));
    fireEvent(el2, new Event("ended"));
    await waitFor(() => {
      expect(h.callsOf("updateProgress").some((a) => a["id"] === "vid-2")).toBe(true);
    });
    expect(screen.getByTestId("video-player-title").textContent).toBe("纪录片 第2集");
    expect(useShellStore.getState().nowPlaying?.playing).toBe(false);
  });

  it("信息与操作：改标题/标签（video/update）、探测（video/probe）、加入片单、移除视频回到资料库", async () => {
    const fx = baseFx({
      roots: ["D:\\Videos"],
      items: [{ ...VID_1 }, { ...VID_2 }],
      playlists: [{ id: "vpl-1", name: "周末", itemIds: [], createdAt: "t0", updatedAt: "t0" }],
    });
    const h = makeHarness(fx);
    renderVideo(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(2);
    });
    fireEvent.click(
      screen
        .getAllByTestId("video-card")
        .find((c) => c.getAttribute("data-id") === "vid-1") as HTMLElement
    );
    await screen.findByTestId("video-player-page");
    fireEvent.change(screen.getByTestId("video-title-input"), { target: { value: "新的标题" } });
    fireEvent.click(screen.getByTestId("video-title-save"));
    await waitFor(() => {
      expect(h.callsOf("update").at(-1)).toEqual({ id: "vid-1", patch: { title: "新的标题" } });
    });
    await waitFor(() => {
      expect(screen.getByTestId("video-player-title").textContent).toBe("新的标题");
    });
    fireEvent.change(screen.getByTestId("video-tags-input"), {
      target: { value: "自然, 高分， 自然" },
    });
    fireEvent.click(screen.getByTestId("video-tags-save"));
    await waitFor(() => {
      expect(h.callsOf("update").at(-1)).toEqual({
        id: "vid-1",
        patch: { tags: ["自然", "高分"] },
      });
    });
    fireEvent.click(screen.getByTestId("video-probe"));
    await waitFor(() => {
      expect(h.callsOf("probe")).toEqual([{ id: "vid-1" }]);
    });
    fireEvent.change(screen.getByTestId("video-add-playlist-select"), {
      target: { value: "vpl-1" },
    });
    fireEvent.click(screen.getByTestId("video-add-playlist"));
    await waitFor(() => {
      expect(h.callsOf("addPlaylistItems")).toEqual([{ id: "vpl-1", itemIds: ["vid-1"] }]);
    });
    expect(fx.playlists[0]?.itemIds).toEqual(["vid-1"]);
    await screen.findByTestId("video-notice");
    fireEvent.click(screen.getByTestId("video-remove"));
    await waitFor(() => {
      expect(h.callsOf("remove")).toEqual([{ id: "vid-1" }]);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("video-player-page")).toBeNull();
    });
    await screen.findByTestId("video-layout");
    expect(getNowPlayingController().getSnapshot().current).toBeNull();
    expect(useShellStore.getState().nowPlaying).toBeNull();
  });
});

describe("VideoPanel · 字幕 / 截帧 / 画中画 / 迷你路由", () => {
  it("字幕：自动登记同名字幕 → 选择 .srt（内核转 vtt）→ 叠加层按时间显示；延迟 ±0.5s 微调生效；ASS 纯文本字幕回退展示", async () => {
    const fx = baseFx({
      roots: ["D:\\Videos"],
      items: [{ ...VID_1 }],
      subtitles: {
        "vid-1": [
          { name: "纪录片.srt", path: "D:\\Videos\\纪录片.srt", format: "srt", lang: "zh" },
          { name: "纪录片.ass", path: "D:\\Videos\\纪录片.ass", format: "ass" },
        ],
      },
      subtitleTexts: {
        "纪录片.srt": { format: "vtt", text: VTT_TEXT },
        "纪录片.ass": { format: "text", text: "第一句台词\n第二句台词" },
      },
    });
    const h = makeHarness(fx);
    renderVideo(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(1);
    });
    fireEvent.click(screen.getByTestId("video-card"));
    await screen.findByTestId("video-player-page");
    // 进入播放页即扫描同名字幕（listSubtitles 有 → 不调 registerSubtitles）
    await waitFor(() => {
      expect(h.callsOf("listSubtitles")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(
        within(screen.getByTestId("video-subtitle-select")).getAllByRole("option")
      ).toHaveLength(3);
    });
    expect(h.callsOf("registerSubtitles")).toHaveLength(0);

    fireEvent.change(screen.getByTestId("video-subtitle-select"), {
      target: { value: "纪录片.srt" },
    });
    await waitFor(() => {
      expect(h.callOf("video", "getSubtitle")).toEqual({ id: "vid-1", name: "纪录片.srt" });
    });
    const el = videoEl();
    fireEvent(el, new Event("loadedmetadata"));
    el.currentTime = 2;
    fireEvent(el, new Event("timeupdate"));
    expect(await screen.findByTestId("video-subtitle-overlay")).toHaveProperty(
      "textContent",
      "你好世界"
    );

    // +0.5s 延迟：视频 1.1s 处尚未开始（t=0.6s）→ 不显示
    fireEvent.click(screen.getByTestId("video-subtitle-delay-plus"));
    expect(screen.getByTestId("video-subtitle-delay").getAttribute("data-delay")).toBe("500");
    expect(screen.getByTestId("video-subtitle-delay").textContent).toContain("+0.5s");
    el.currentTime = 1.3;
    fireEvent(el, new Event("timeupdate"));
    expect(screen.queryByTestId("video-subtitle-overlay")).toBeNull();
    el.currentTime = 1.6;
    fireEvent(el, new Event("timeupdate"));
    expect((await screen.findByTestId("video-subtitle-overlay")).textContent).toBe("你好世界");
    // -0.5s（两次）→ 视频 0.6s 处已开始显示
    fireEvent.click(screen.getByTestId("video-subtitle-delay-minus"));
    fireEvent.click(screen.getByTestId("video-subtitle-delay-minus"));
    expect(screen.getByTestId("video-subtitle-delay").getAttribute("data-delay")).toBe("-500");
    el.currentTime = 0.7;
    fireEvent(el, new Event("timeupdate"));
    expect((await screen.findByTestId("video-subtitle-overlay")).textContent).toBe("你好世界");
    // 结束后不再显示
    el.currentTime = 9;
    fireEvent(el, new Event("timeupdate"));
    expect(screen.queryByTestId("video-subtitle-overlay")).toBeNull();

    // 切到 ASS 纯文本字幕 → 展示纯文本行 + 提示
    fireEvent.change(screen.getByTestId("video-subtitle-select"), {
      target: { value: "纪录片.ass" },
    });
    await screen.findByTestId("video-subtitle-plain");
    expect(screen.getByTestId("video-subtitle-plain").textContent).toContain("第一句台词");
    expect(screen.getByTestId("video-subtitle-plain").textContent).toContain("第二句台词");
  });

  it("截帧 → gallery/ingest（screenshot + tags + sourceRef）+ video/saveThumb 写海报；截帧失败 → 错误码横幅", async () => {
    const fx = baseFx({ roots: ["D:\\Videos"], items: [{ ...VID_1 }] });
    const h = makeHarness(fx);
    renderVideo(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(1);
    });
    fireEvent.click(screen.getByTestId("video-card"));
    await screen.findByTestId("video-player-page");
    fireEvent.click(screen.getByTestId("video-capture"));
    await waitFor(() => {
      expect(h.callsOf("saveThumb")).toHaveLength(1);
    });
    const req = (h.callOf("gallery", "ingest")["request"] ?? {}) as JsonObject;
    expect(req).toMatchObject({
      dataBase64: "QUJD",
      filename: "vid-1-frame.jpg",
      source: "screenshot",
      tags: ["video"],
      sourceRef: "vid-1",
    });
    expect(typeof req["createdAt"]).toBe("string");
    expect(h.callsOf("saveThumb")).toEqual([
      { id: "vid-1", dataBase64: "QUJD", options: { mime: "image/jpeg" } },
    ]);
    const notice = await screen.findByTestId("video-notice");
    expect(notice.textContent).toContain("ast-9");
    await waitFor(() => {
      expect(fx.items[0]?.thumbPath).toBe("media/video/thumbs/vid-1.jpg");
    });

    // 第二次：gallery 拒绝 → 横幅显示错误码文案
    fx.galleryError = { code: "gallery/files-root-unavailable", message: "no root" };
    fireEvent.click(screen.getByTestId("video-capture"));
    const banner = await screen.findByTestId("video-banner");
    expect(banner.getAttribute("data-code")).toBe("gallery/files-root-unavailable");
    expect(banner.textContent).toContain("文件根目录不可用");
  });

  it("画中画：host.window.openSecondary({label:'pip-<id>', hash:'#/video?mini=<id>', 480×300}) + setMiniMode(label, true)", async () => {
    const fx = baseFx({ roots: ["D:\\Videos"], items: [{ ...VID_1 }] });
    const h = makeHarness(fx);
    renderVideo(h);
    await waitFor(() => {
      expect(screen.getAllByTestId("video-card")).toHaveLength(1);
    });
    fireEvent.click(screen.getByTestId("video-card"));
    await screen.findByTestId("video-player-page");
    fireEvent.click(screen.getByTestId("video-pip"));
    await waitFor(() => {
      expect(h.openSecondary).toHaveBeenCalledTimes(1);
    });
    expect(h.openSecondary).toHaveBeenCalledWith({
      label: "pip-vid-1",
      hash: "#/video?mini=vid-1",
      width: 480,
      height: 300,
      title: "pip · vid-1",
    });
    expect(h.setMiniMode).toHaveBeenCalledWith("pip-vid-1", true);
    expect(h.openSecondary.mock.invocationCallOrder[0]).toBeLessThan(
      h.setMiniMode.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER
    );
    const notice = await screen.findByTestId("video-notice");
    expect(notice.textContent).toContain("画中画");
  });

  it("迷你路由 #/video?mini=<id>：只渲染纯迷你播放页，video/get 加载、续看、字幕叠加、进度写回", async () => {
    const fx = baseFx({
      items: [{ ...VID_1, lastPositionMs: 30_000 }],
      subtitles: { "vid-1": [{ name: "a.vtt", path: "D:\\Videos\\a.vtt", format: "vtt" }] },
      subtitleTexts: { "a.vtt": { format: "vtt", text: VTT_TEXT } },
    });
    const h = makeHarness(fx);
    renderVideo(h, "mini=vid-1");
    const mini = await screen.findByTestId("video-mini");
    expect(mini.getAttribute("data-video-id")).toBe("vid-1");
    expect(screen.queryByTestId("video-sidebar")).toBeNull();
    expect(screen.queryByTestId("video-grid")).toBeNull();
    expect(h.callOf("video", "get")).toEqual({ id: "vid-1" });
    await waitFor(() => {
      expect(screen.getByTestId("video-mini-title").textContent).toBe("纪录片 第1集");
    });
    const el = videoEl("video-mini-el");
    expect(el.getAttribute("src")).toContain("mcmedia.localhost/library?path=");
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(30);
    // 首条字幕自动加载（vtt）→ 叠加显示
    await waitFor(
      () => {
        el.currentTime = 2;
        fireEvent(el, new Event("timeupdate"));
        expect(screen.queryByTestId("video-mini-subtitle")?.textContent).toBe("你好世界");
      },
      { timeout: 2000 }
    );
    await waitFor(() => {
      expect(h.callsOf("updateProgress").length).toBeGreaterThanOrEqual(1);
    });
    expect(h.callsOf("updateProgress")[0]).toEqual({ id: "vid-1", positionMs: 2000 });
  });

  it("迷你路由错误态：video/get 返回 null → 显示 video/not-found 文案", async () => {
    const h = makeHarness(baseFx());
    renderVideo(h, "mini=nope");
    const err = await screen.findByTestId("video-mini-error");
    expect(err.getAttribute("data-code")).toBe("video/not-found");
    expect(err.textContent).toContain("视频不存在");
    expect(h.callOf("video", "get")).toEqual({ id: "nope" });
  });
});
