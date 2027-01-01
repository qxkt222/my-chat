// panels/video/api.test.ts — 视频面板内核调用面（W9-C）：wire 顶层键逐字对齐 docs/kernel-namespaces.md §5 video / gallery +
// 解析容错 + 错误码。
import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import * as api from "./api";
import { VideoPanelError } from "./api";

type Handler = (args: JsonObject) => unknown;

function makeKernel(handlers: Record<string, Handler | JsonValue>): {
  kernel: KernelClient;
  calls: Array<{ ns: string; method: string; args: JsonObject }>;
  argsOf: (method: string) => JsonObject;
  callOf: (ns: string, method: string) => JsonObject;
} {
  const calls: Array<{ ns: string; method: string; args: JsonObject }> = [];
  const kernel = {
    async rpc(ns: string, method: string, args: JsonObject = {}): Promise<JsonValue> {
      calls.push({ ns, method, args });
      const handler = handlers[`${ns}/${method}`];
      if (handler === undefined) {
        throw Object.assign(new Error(`mock/not-found ${ns}/${method}`), {
          code: "mock/not-found",
        });
      }
      const value = typeof handler === "function" ? await handler(args) : handler;
      return value as JsonValue;
    },
  } as unknown as KernelClient;
  const find = (ns: string, method: string): JsonObject => {
    const hit = [...calls].reverse().find((c) => c.ns === ns && c.method === method);
    if (hit === undefined) throw new Error(`no call to ${ns}/${method}`);
    return hit.args;
  };
  return { kernel, calls, argsOf: (method) => find("video", method), callOf: find };
}

const ITEM_RAW = {
  id: "vid-1",
  path: "D:\\Videos\\纪录片 第1集.mp4",
  title: "纪录片 第1集",
  sizeBytes: 1048576,
  durationMs: 600000,
  width: 1920,
  height: 1080,
  videoCodec: "h264",
  audioCodec: "aac",
  container: "mp4",
  thumbPath: "media/video/thumbs/vid-1.jpg",
  addedAt: "2027-01-01T00:00:00.000Z",
  tags: ["纪录片"],
  watched: false,
  lastPositionMs: 120000,
  lastPlayedAt: "2027-01-01T00:00:00.000Z",
  playCount: 1,
  missing: false,
  probed: true,
  probeError: null,
};

const PLAYLIST_RAW = {
  id: "vpl-1",
  name: "周末",
  itemIds: ["vid-1"],
  createdAt: "t0",
  updatedAt: "t1",
};

describe("video api · wire 形状（args 顶层键 = 文档 wire args）", () => {
  it("资料库：listLibraryRoots {} · list {options} · get {id} · update {id,patch} · probe {id} · remove {id}", async () => {
    const k = makeKernel({
      "video/listLibraryRoots": ["D:\\Videos"],
      "video/list": [ITEM_RAW],
      "video/get": ITEM_RAW,
      "video/update": { ...ITEM_RAW, title: "新标题", tags: ["自然"] },
      "video/probe": { available: true, probed: true, error: null, item: ITEM_RAW },
      "video/remove": { id: "vid-1", removed: true, removedFromPlaylists: 1 },
    });
    expect(await api.listLibraryRoots(k.kernel)).toEqual(["D:\\Videos"]);
    expect(k.argsOf("listLibraryRoots")).toEqual({});
    const list = await api.list(k.kernel, { filter: "continue", sort: "duration", order: "desc" });
    expect(list[0]?.title).toBe("纪录片 第1集");
    expect(list[0]?.lastPositionMs).toBe(120000);
    expect(k.argsOf("list")).toEqual({
      options: { filter: "continue", sort: "duration", order: "desc" },
    });
    await api.list(k.kernel);
    expect(k.argsOf("list")).toEqual({ options: {} });
    expect((await api.get(k.kernel, "vid-1"))?.id).toBe("vid-1");
    expect(k.argsOf("get")).toEqual({ id: "vid-1" });
    const updated = await api.update(k.kernel, "vid-1", { title: "新标题", tags: ["自然"] });
    expect(updated.title).toBe("新标题");
    expect(k.argsOf("update")).toEqual({ id: "vid-1", patch: { title: "新标题", tags: ["自然"] } });
    const probed = await api.probe(k.kernel, "vid-1");
    expect(probed.probed).toBe(true);
    expect(k.argsOf("probe")).toEqual({ id: "vid-1" });
    expect(await api.remove(k.kernel, "vid-1")).toEqual({
      id: "vid-1",
      removed: true,
      removedFromPlaylists: 1,
    });
    expect(k.argsOf("remove")).toEqual({ id: "vid-1" });
    const kNull = makeKernel({ "video/get": null });
    expect(await api.get(kNull.kernel, "none")).toBeNull();
  });

  it("导入：scan {folder,options} · add {filePath,options} · removeFolder {folder,options}", async () => {
    const k = makeKernel({
      "video/scan": {
        folder: "D:\\Videos",
        total: 3,
        added: 2,
        updated: 1,
        unchanged: 0,
        missing: 0,
        skipped: 0,
        probed: 2,
        degraded: 1,
        errors: [{ path: "x.mp4", message: "bad" }],
        durationMs: 20,
        scannedAt: "t",
      },
      "video/add": { path: "D:\\Videos\\a.mp4", added: true, updated: false, item: ITEM_RAW },
      "video/removeFolder": { folder: "D:\\Videos", removedRoot: true, removedItems: 2 },
    });
    const scan = await api.scan(k.kernel, "D:\\Videos", { probe: true });
    expect(scan.added).toBe(2);
    expect(scan.degraded).toBe(1);
    expect(scan.errors).toEqual([{ path: "x.mp4", message: "bad" }]);
    expect(k.argsOf("scan")).toEqual({ folder: "D:\\Videos", options: { probe: true } });
    const added = await api.add(k.kernel, "D:\\Videos\\a.mp4", { probe: true });
    expect(added.added).toBe(true);
    expect(added.item?.id).toBe("vid-1");
    expect(k.argsOf("add")).toEqual({ filePath: "D:\\Videos\\a.mp4", options: { probe: true } });
    expect(await api.removeFolder(k.kernel, "D:\\Videos")).toEqual({
      folder: "D:\\Videos",
      removedRoot: true,
      removedItems: 2,
    });
    expect(k.argsOf("removeFolder")).toEqual({ folder: "D:\\Videos", options: {} });
  });

  it("进度：updateProgress {id,positionMs} · markWatched {id,watched} · saveThumb {id,dataBase64,options}", async () => {
    const k = makeKernel({
      "video/updateProgress": { ...ITEM_RAW, lastPositionMs: 60000 },
      "video/markWatched": { ...ITEM_RAW, watched: true, lastPositionMs: 600000 },
      "video/saveThumb": { ...ITEM_RAW, thumbPath: "media/video/thumbs/vid-1.jpg" },
    });
    expect((await api.updateProgress(k.kernel, "vid-1", 60000.6)).lastPositionMs).toBe(60000);
    expect(k.argsOf("updateProgress")).toEqual({ id: "vid-1", positionMs: 60001 });
    expect((await api.markWatched(k.kernel, "vid-1", true)).watched).toBe(true);
    expect(k.argsOf("markWatched")).toEqual({ id: "vid-1", watched: true });
    await api.saveThumb(k.kernel, "vid-1", "QUJD", { mime: "image/jpeg" });
    expect(k.argsOf("saveThumb")).toEqual({
      id: "vid-1",
      dataBase64: "QUJD",
      options: { mime: "image/jpeg" },
    });
  });

  it("字幕：registerSubtitles {id} · listSubtitles {id} · getSubtitle {id,name}", async () => {
    const k = makeKernel({
      "video/registerSubtitles": {
        id: "vid-1",
        subtitles: [
          { name: "a.srt", path: "D:\\Videos\\a.srt", format: "srt", lang: "zh" },
          "junk",
        ],
      },
      "video/listSubtitles": [{ name: "a.srt", path: "D:\\Videos\\a.srt", format: "srt" }],
      "video/getSubtitle": {
        id: "vid-1",
        name: "a.srt",
        format: "vtt",
        text: "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n你好\n",
      },
    });
    const reg = await api.registerSubtitles(k.kernel, "vid-1");
    expect(reg.subtitles).toEqual([
      { name: "a.srt", path: "D:\\Videos\\a.srt", format: "srt", lang: "zh" },
    ]);
    expect(k.argsOf("registerSubtitles")).toEqual({ id: "vid-1" });
    expect(await api.listSubtitles(k.kernel, "vid-1")).toHaveLength(1);
    expect(k.argsOf("listSubtitles")).toEqual({ id: "vid-1" });
    const sub = await api.getSubtitle(k.kernel, "vid-1", "a.srt");
    expect(sub.format).toBe("vtt");
    expect(sub.text).toContain("WEBVTT");
    expect(k.argsOf("getSubtitle")).toEqual({ id: "vid-1", name: "a.srt" });
  });

  it("片单：listPlaylists {} · getPlaylist {id} · createPlaylist {name,options} · updatePlaylist {id,patch} · deletePlaylist {id} · add/removePlaylistItems {id,itemIds}", async () => {
    const k = makeKernel({
      "video/listPlaylists": [PLAYLIST_RAW],
      "video/getPlaylist": PLAYLIST_RAW,
      "video/createPlaylist": PLAYLIST_RAW,
      "video/updatePlaylist": { ...PLAYLIST_RAW, name: "假期" },
      "video/deletePlaylist": { id: "vpl-1", deleted: true },
      "video/addPlaylistItems": { ...PLAYLIST_RAW, itemIds: ["vid-1", "vid-2"] },
      "video/removePlaylistItems": { ...PLAYLIST_RAW, itemIds: [] },
    });
    expect(await api.listPlaylists(k.kernel)).toHaveLength(1);
    expect(k.argsOf("listPlaylists")).toEqual({});
    expect((await api.getPlaylist(k.kernel, "vpl-1"))?.name).toBe("周末");
    expect(k.argsOf("getPlaylist")).toEqual({ id: "vpl-1" });
    await api.createPlaylist(k.kernel, "周末", { itemIds: ["vid-1"] });
    expect(k.argsOf("createPlaylist")).toEqual({ name: "周末", options: { itemIds: ["vid-1"] } });
    await api.updatePlaylist(k.kernel, "vpl-1", { name: "假期" });
    expect(k.argsOf("updatePlaylist")).toEqual({ id: "vpl-1", patch: { name: "假期" } });
    expect(await api.deletePlaylist(k.kernel, "vpl-1")).toEqual({ id: "vpl-1", deleted: true });
    expect(k.argsOf("deletePlaylist")).toEqual({ id: "vpl-1" });
    expect((await api.addPlaylistItems(k.kernel, "vpl-1", ["vid-2"])).itemIds).toEqual([
      "vid-1",
      "vid-2",
    ]);
    expect(k.argsOf("addPlaylistItems")).toEqual({ id: "vpl-1", itemIds: ["vid-2"] });
    await api.removePlaylistItems(k.kernel, "vpl-1", ["vid-1"]);
    expect(k.argsOf("removePlaylistItems")).toEqual({ id: "vpl-1", itemIds: ["vid-1"] });
  });

  it("截帧入库：gallery/ingest {request:{dataBase64, filename, source:'screenshot', tags, sourceRef, createdAt}}", async () => {
    const k = makeKernel({
      "gallery/ingest": { asset: { id: "ast-1" }, deduped: false },
    });
    const res = await api.ingestFrame(k.kernel, {
      dataBase64: "QUJD",
      filename: "vid-1-frame.jpg",
      sourceRef: "vid-1",
      tags: ["video"],
      createdAt: "2027-01-01T00:00:00.000Z",
    });
    expect(res).toEqual({ assetId: "ast-1", deduped: false });
    expect(k.calls).toHaveLength(1);
    expect(k.calls[0]?.ns).toBe("gallery");
    expect(k.calls[0]?.method).toBe("ingest");
    expect(k.callOf("gallery", "ingest")).toEqual({
      request: {
        dataBase64: "QUJD",
        filename: "vid-1-frame.jpg",
        source: "screenshot",
        tags: ["video"],
        sourceRef: "vid-1",
        createdAt: "2027-01-01T00:00:00.000Z",
      },
    });
  });
});

describe("video api · 解析容错与错误码", () => {
  it("内核业务错误保留 code；toVideoError 归一", async () => {
    const failing = {
      async rpc(): Promise<JsonValue> {
        throw Object.assign(new Error("不是支持的视频文件"), { code: "video/unsupported-file" });
      },
    } as unknown as KernelClient;
    await expect(api.add(failing, "D:\\a.txt")).rejects.toMatchObject({
      code: "video/unsupported-file",
    });
    expect(api.toVideoError(Object.assign(new Error("x"), { code: "video/not-found" }))).toEqual({
      code: "video/not-found",
      message: "x",
    });
    expect(api.toVideoError("boom")).toEqual({ code: "", message: "boom" });
    expect(api.toVideoError(new VideoPanelError("video/bad-response", "bad"))).toEqual({
      code: "video/bad-response",
      message: "bad",
    });
  });

  it("坏响应 → video/bad-response（list 非数组 / item 缺 id / gallery.ingest 缺 asset.id）", async () => {
    await expect(api.list(makeKernel({ "video/list": { nope: 1 } }).kernel)).rejects.toMatchObject({
      code: "video/bad-response",
    });
    await expect(
      api.get(makeKernel({ "video/get": { path: "x" } }).kernel, "a")
    ).rejects.toMatchObject({
      code: "video/bad-response",
    });
    await expect(
      api.ingestFrame(makeKernel({ "gallery/ingest": { asset: {} } }).kernel, {
        dataBase64: "QQ==",
        filename: "f.jpg",
        sourceRef: "v",
        tags: [],
        createdAt: "t",
      })
    ).rejects.toMatchObject({ code: "video/bad-response" });
  });

  it("parseVideoItem：缺省字段容错（tags 非数组 → []、数字兜底 0）；parseVideoScanResult 容错", () => {
    const parsed = api.parseVideoItem({
      id: "x",
      path: "D:\\x.mp4",
      tags: "bad",
      durationMs: "NaN",
    });
    expect(parsed).toMatchObject({
      id: "x",
      title: "D:\\x.mp4",
      tags: [],
      durationMs: 0,
      watched: false,
      missing: false,
      lastPositionMs: 0,
    });
    const scan = api.parseVideoScanResult({
      total: 2,
      added: 1,
      errors: [{ path: "p", message: "m" }, 5],
    });
    expect(scan.total).toBe(2);
    expect(scan.errors).toEqual([{ path: "p", message: "m" }]);
  });
});
