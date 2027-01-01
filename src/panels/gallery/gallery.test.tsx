// @vitest-environment jsdom
// panels/gallery/gallery.test.tsx — 图库面板组件测试（W9-B，createMockKernel/createMockHost）：
// 三态/内核降级、时间线分组 + mcmedia 缩略图（loading="lazy"）、来源/收藏/相册/搜索/排序筛选、虚拟化窗口、
// 灯箱（缩放/切换/信息/提示词/标签编辑器/相册/收藏/「再来一张」/AI 打标）、`?asset=` 深链（params 事件/deep get）、
// 多选（加相册/打标签/删除→回收站）、回收站（恢复/彻底删除/清空）、导入、错误码 UI、wire 形状断言。

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { deferred, type Deferred } from "@/test/helpers";
import { KernelRpcError, type JsonObject, type JsonValue, type KernelInfo } from "@/kernel/types";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import GalleryPanel from "./index";
import type {
  Album,
  AssetSourceRef,
  GalleryAsset,
  GalleryErrorInfo,
  TagCount,
  TrashEntry,
} from "./types";

type Rec = Record<string, JsonValue>;

const jv = (value: unknown): JsonValue => value as JsonValue;

function rec(v: JsonValue | undefined): Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
}

function createBus(): { bus: PanelEventBus; emit: (event: string, payload: unknown) => void } {
  const map = new Map<string, Set<(payload: unknown) => void>>();
  const bus: PanelEventBus = {
    on: (event, handler) => {
      const set = map.get(event) ?? new Set<(payload: unknown) => void>();
      const h = handler as (payload: unknown) => void;
      set.add(h);
      map.set(event, set);
      return () => {
        set.delete(h);
      };
    },
    off: (event, handler) => {
      map.get(event)?.delete(handler as (payload: unknown) => void);
    },
    emit: (event, payload) => {
      for (const l of [...(map.get(event) ?? [])]) l(payload);
    },
  };
  return {
    bus,
    emit: (event, payload) => {
      for (const l of [...(map.get(event) ?? [])]) l(payload);
    },
  };
}

// ── 夹具（时间相对当前本地日构造）────────────────────────────────────────────

const NOW = new Date();
const TODAY_AT = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 0, 5, 0, 0);
const YESTERDAY_AT = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 1, 12, 0, 0, 0);
const OLD_AT = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 40, 12, 0, 0, 0);
const iso = (d: Date): string => d.toISOString();

function srcRef(over: Partial<AssetSourceRef> = {}): AssetSourceRef {
  return {
    prompt: null,
    negative: null,
    model: null,
    sampler: null,
    size: null,
    steps: null,
    cfg: null,
    seed: null,
    sessionId: null,
    ...over,
  };
}

function mkAsset(over: Partial<GalleryAsset> & { id: string }): GalleryAsset {
  return {
    sha256: "sha",
    relPath: `media/gallery/orig/ab/${over.id}.png`,
    thumbPath: `media/gallery/thumbs/${over.id}.webp`,
    kind: "image",
    width: 1024,
    height: 1024,
    mime: "image/png",
    sizeBytes: 2048,
    createdAt: iso(OLD_AT),
    addedAt: iso(OLD_AT),
    source: "import",
    sourceRef: null,
    favorite: false,
    albums: [],
    tags: [],
    caption: null,
    captionModel: null,
    legacy: false,
    ...over,
  };
}

function fixtureAssets(): GalleryAsset[] {
  return [
    mkAsset({
      id: "a-draw1",
      source: "draw",
      createdAt: iso(TODAY_AT),
      addedAt: iso(TODAY_AT),
      relPath: "generated/gen-1.png",
      thumbPath: "media/gallery/thumbs/a-draw1.webp",
      width: 1024,
      height: 1024,
      sizeBytes: 204800,
      favorite: false,
      albums: ["alb-1"],
      tags: ["风景"],
      caption: "山间日出",
      captionModel: "vision/x",
      sourceRef: srcRef({
        prompt: "a mountain sunrise",
        negative: "blurry",
        model: "sd-xl",
        sampler: "euler",
        size: "1024x1024",
        steps: 20,
        cfg: 7,
        seed: 42,
      }),
    }),
    mkAsset({
      id: "a-imp1",
      source: "import",
      createdAt: iso(YESTERDAY_AT),
      addedAt: iso(YESTERDAY_AT),
      relPath: "media/gallery/orig/cd/photo.jpg",
      thumbPath: "media/gallery/orig/cd/photo.jpg",
      width: 800,
      height: 600,
      mime: "image/jpeg",
      sizeBytes: 10240,
      favorite: true,
      albums: [],
      tags: ["猫"],
      caption: null,
      sourceRef: null,
    }),
    mkAsset({
      id: "a-draw2",
      source: "draw",
      createdAt: iso(OLD_AT),
      addedAt: iso(OLD_AT),
      relPath: "generated/legacy/old.png",
      thumbPath: "generated/legacy/old.png",
      width: 0,
      height: 0,
      sizeBytes: 0,
      favorite: false,
      albums: ["alb-1"],
      tags: [],
      legacy: true,
      sourceRef: srcRef({ prompt: "old prompt" }),
    }),
    mkAsset({
      id: "a-shot1",
      source: "screenshot",
      createdAt: iso(OLD_AT),
      addedAt: iso(OLD_AT),
      relPath: "media/gallery/orig/ef/shot.png",
      thumbPath: "media/gallery/thumbs/a-shot1.webp",
      width: 1920,
      height: 1080,
      sizeBytes: 51200,
      favorite: false,
      albums: [],
      tags: [],
      sourceRef: null,
    }),
  ];
}

function fixtureAlbums(): Album[] {
  return [
    { id: "alb-1", name: "风景集", coverAssetId: null, order: 1, createdAt: iso(OLD_AT), count: 0 },
    { id: "alb-2", name: "随手拍", coverAssetId: null, order: 2, createdAt: iso(OLD_AT), count: 0 },
  ];
}

function fixtureTrash(): TrashEntry[] {
  return [
    {
      assetId: "a-trash1",
      deletedAt: iso(YESTERDAY_AT),
      asset: mkAsset({ id: "a-trash1", caption: "被删的图", source: "import" }),
    },
  ];
}

// ── 内存内核世界（按真实 wire 形状模拟 gallery/*）─────────────────────────────

interface WorldOptions {
  assets?: GalleryAsset[];
  albums?: Album[];
  trash?: TrashEntry[];
  offlist?: GalleryAsset[];
  params?: string;
  locale?: PanelI18n["locale"];
  kernelInfo?: Partial<KernelInfo>;
  latencyMs?: number;
  listGate?: Deferred<void> | null;
  listError?: GalleryErrorInfo | null;
  albumsError?: GalleryErrorInfo | null;
  trashError?: GalleryErrorInfo | null;
  captionError?: GalleryErrorInfo | null;
  openFileResult?: string;
}

interface World {
  mock: MockKernel;
  host: MockHost;
  navigate: ReturnType<typeof vi.fn>;
  bus: { bus: PanelEventBus; emit: (event: string, payload: unknown) => void };
  assets: GalleryAsset[];
  albums: Album[];
  trash: TrashEntry[];
  offlist: GalleryAsset[];
  params: string;
  locale: PanelI18n["locale"];
  listGate: Deferred<void> | null;
  listError: GalleryErrorInfo | null;
  albumsError: GalleryErrorInfo | null;
  trashError: GalleryErrorInfo | null;
  captionError: GalleryErrorInfo | null;
  callsOf: (ns: string, method: string) => JsonObject[];
  render: () => ReturnType<typeof render>;
  emitParams: (query: string) => void;
}

function createWorld(opts: WorldOptions = {}): World {
  const mock: MockKernel = createMockKernel({
    ...(opts.kernelInfo === undefined ? {} : { info: opts.kernelInfo }),
    ...(opts.latencyMs === undefined ? {} : { latencyMs: opts.latencyMs }),
  });
  const host = createMockHost({
    ...(opts.openFileResult === undefined ? {} : { openFileResult: opts.openFileResult }),
  });
  const navigate = vi.fn();
  const bus = createBus();
  const assets: GalleryAsset[] = (opts.assets ?? fixtureAssets()).map((a) => ({
    ...a,
    albums: [...a.albums],
    tags: [...a.tags],
  }));
  const albums: Album[] = (opts.albums ?? fixtureAlbums()).map((a) => ({ ...a }));
  const trash: TrashEntry[] = (opts.trash ?? fixtureTrash()).map((t) => ({ ...t }));
  const offlist: GalleryAsset[] = (opts.offlist ?? []).map((a) => ({ ...a }));

  let seq = 0;
  let clock = 1_800_000_000_000;
  const stamp = (): string => new Date((clock += 1000)).toISOString();
  const findAsset = (id: string): GalleryAsset | undefined => assets.find((a) => a.id === id);

  const throwIf = (error: GalleryErrorInfo | null): void => {
    if (error !== null) throw new KernelRpcError(error.code, error.message);
  };

  const sortedByDate = (): TagCount[] => {
    const map = new Map<string, number>();
    for (const a of assets) for (const t of a.tags) map.set(t, (map.get(t) ?? 0) + 1);
    return [...map.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => (a.count !== b.count ? b.count - a.count : a.tag.localeCompare(b.tag)));
  };

  const world: World = {
    mock,
    host,
    navigate,
    bus,
    assets,
    albums,
    trash,
    offlist,
    params: opts.params ?? "",
    locale: opts.locale ?? "zh-CN",
    listGate: opts.listGate ?? null,
    listError: opts.listError ?? null,
    albumsError: opts.albumsError ?? null,
    trashError: opts.trashError ?? null,
    captionError: opts.captionError ?? null,
    callsOf: (ns, method) =>
      mock.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args),
    render: () => {
      const props: PanelProps = {
        panelId: "gallery",
        params: new URLSearchParams(world.params),
        navigate,
        host: host.host,
        kernel: mock.client,
        i18n: { locale: world.locale, t: (key) => key },
        events: world.bus.bus,
      };
      return render(<GalleryPanel {...props} />);
    },
    emitParams: (query: string) => {
      world.params = query;
      world.bus.emit("params", new URLSearchParams(query));
    },
  };

  const listHandler = (args: JsonObject): JsonValue => {
    throwIf(world.listError);
    const opt = rec(args["options"]);
    let items = [...assets];
    if (opt["favorite"] === true) items = items.filter((a) => a.favorite);
    const albumId = opt["albumId"];
    if (typeof albumId === "string" && albumId !== "")
      items = items.filter((a) => a.albums.includes(albumId));
    const source = opt["source"];
    if (typeof source === "string" && source !== "")
      items = items.filter((a) => a.source === source);
    const q = opt["q"];
    if (typeof q === "string" && q.trim() !== "") {
      const needle = q.trim().toLowerCase();
      items = items.filter((a) =>
        `${a.tags.join(" ")} ${a.caption ?? ""} ${a.sourceRef?.prompt ?? ""} ${a.sourceRef?.model ?? ""} ${a.source}`
          .toLowerCase()
          .includes(needle)
      );
    }
    const sort = typeof opt["sort"] === "string" ? opt["sort"] : "addedAt";
    const keyOf = (a: GalleryAsset): string | number =>
      sort === "sizeBytes" ? a.sizeBytes : sort === "addedAt" ? a.addedAt : a.createdAt;
    items.sort((a, b) => {
      const ka = keyOf(a);
      const kb = keyOf(b);
      if (ka !== kb) return ka < kb ? 1 : -1;
      return a.id.localeCompare(b.id);
    });
    const limit = typeof opt["limit"] === "number" ? opt["limit"] : 100;
    const offset = typeof opt["offset"] === "number" ? opt["offset"] : 0;
    return jv({ items: items.slice(offset, offset + limit), total: items.length, offset, limit });
  };

  mock.handle("gallery", "list", async (args) => {
    if (world.listGate !== null) await world.listGate.promise;
    return listHandler(args);
  });
  mock.handle("gallery", "query", (args) => listHandler(args));
  mock.handle("gallery", "get", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const hit = findAsset(id) ?? offlist.find((a) => a.id === id);
    return jv(hit ?? null);
  });
  mock.handle("gallery", "update", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const cur = findAsset(id);
    if (cur === undefined)
      throw new KernelRpcError("gallery/asset-not-found", `asset not found: ${id}`);
    const patch = rec(args["patch"]);
    const next: GalleryAsset = { ...cur };
    if (typeof patch["favorite"] === "boolean") next.favorite = patch["favorite"];
    if (patch["caption"] === null || typeof patch["caption"] === "string")
      next.caption = patch["caption"];
    if (patch["captionModel"] === null || typeof patch["captionModel"] === "string")
      next.captionModel = patch["captionModel"];
    if (Array.isArray(patch["tags"]))
      next.tags = patch["tags"].filter((t): t is string => typeof t === "string");
    if (Array.isArray(patch["albums"]))
      next.albums = patch["albums"].filter((t): t is string => typeof t === "string");
    assets.splice(assets.indexOf(cur), 1, next);
    return jv(next);
  });
  mock.handle("gallery", "setFavorite", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const cur = findAsset(id);
    if (cur === undefined)
      throw new KernelRpcError("gallery/asset-not-found", `asset not found: ${id}`);
    cur.favorite = args["favorite"] === true;
    return jv(cur);
  });
  mock.handle("gallery", "addTags", (args) => {
    const ids = Array.isArray(args["ids"])
      ? args["ids"].filter((v): v is string => typeof v === "string")
      : [];
    const tags = Array.isArray(args["tags"])
      ? args["tags"].filter((v): v is string => typeof v === "string")
      : [];
    let updated = 0;
    for (const id of ids) {
      const cur = findAsset(id);
      if (cur === undefined)
        throw new KernelRpcError("gallery/asset-not-found", `asset not found: ${id}`);
      let changed = false;
      for (const t of tags) {
        if (!cur.tags.includes(t)) {
          cur.tags.push(t);
          changed = true;
        }
      }
      if (changed) updated += 1;
    }
    return jv({ updated, ids });
  });
  mock.handle("gallery", "removeTags", (args) => {
    const ids = Array.isArray(args["ids"])
      ? args["ids"].filter((v): v is string => typeof v === "string")
      : [];
    const tags = Array.isArray(args["tags"])
      ? args["tags"].filter((v): v is string => typeof v === "string")
      : [];
    let updated = 0;
    for (const id of ids) {
      const cur = findAsset(id);
      if (cur === undefined)
        throw new KernelRpcError("gallery/asset-not-found", `asset not found: ${id}`);
      const before = cur.tags.length;
      cur.tags = cur.tags.filter((t) => !tags.includes(t));
      if (cur.tags.length !== before) updated += 1;
    }
    return jv({ updated, ids });
  });
  mock.handle("gallery", "listTags", () => jv(sortedByDate()));
  mock.handle("gallery", "listAlbums", () => {
    throwIf(world.albumsError);
    return jv(
      albums.map((al) => ({ ...al, count: assets.filter((a) => a.albums.includes(al.id)).length }))
    );
  });
  mock.handle("gallery", "createAlbum", (args) => {
    const name = typeof args["name"] === "string" ? args["name"].trim() : "";
    if (name === "") throw new KernelRpcError("gallery/invalid-argument", "name must be non-empty");
    const album: Album = {
      id: `alb-new-${++seq}`,
      name,
      coverAssetId: null,
      order: albums.length + 1,
      createdAt: stamp(),
      count: 0,
    };
    albums.push(album);
    return jv(album);
  });
  mock.handle("gallery", "deleteAlbum", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const idx = albums.findIndex((a) => a.id === id);
    if (idx < 0) throw new KernelRpcError("gallery/album-not-found", `album not found: ${id}`);
    albums.splice(idx, 1);
    let updatedAssets = 0;
    for (const a of assets) {
      if (a.albums.includes(id)) {
        a.albums = a.albums.filter((x) => x !== id);
        updatedAssets += 1;
      }
    }
    return jv({ id, deleted: true, updatedAssets });
  });
  mock.handle("gallery", "addToAlbum", (args) => {
    const albumId = typeof args["albumId"] === "string" ? args["albumId"] : "";
    if (!albums.some((a) => a.id === albumId))
      throw new KernelRpcError("gallery/album-not-found", `album not found: ${albumId}`);
    const ids = Array.isArray(args["assetIds"])
      ? args["assetIds"].filter((v): v is string => typeof v === "string")
      : [];
    let updated = 0;
    for (const id of ids) {
      const cur = findAsset(id);
      if (cur === undefined) continue;
      if (!cur.albums.includes(albumId)) {
        cur.albums.push(albumId);
        updated += 1;
      }
    }
    return jv({ albumId, updated, count: assets.filter((a) => a.albums.includes(albumId)).length });
  });
  mock.handle("gallery", "removeFromAlbum", (args) => {
    const albumId = typeof args["albumId"] === "string" ? args["albumId"] : "";
    const ids = Array.isArray(args["assetIds"])
      ? args["assetIds"].filter((v): v is string => typeof v === "string")
      : [];
    let updated = 0;
    for (const id of ids) {
      const cur = findAsset(id);
      if (cur === undefined) continue;
      if (cur.albums.includes(albumId)) {
        cur.albums = cur.albums.filter((x) => x !== albumId);
        updated += 1;
      }
    }
    return jv({ albumId, updated, count: assets.filter((a) => a.albums.includes(albumId)).length });
  });
  mock.handle("gallery", "deleteAssets", (args) => {
    const ids = Array.isArray(args["ids"])
      ? args["ids"].filter((v): v is string => typeof v === "string")
      : [];
    const trashed: string[] = [];
    for (const id of ids) {
      const idx = assets.findIndex((a) => a.id === id);
      if (idx < 0) throw new KernelRpcError("gallery/asset-not-found", `asset not found: ${id}`);
      const [asset] = assets.splice(idx, 1);
      if (asset !== undefined) {
        trash.unshift({ assetId: id, deletedAt: stamp(), asset });
        trashed.push(id);
      }
    }
    return jv({ trashed: trashed.length, ids: trashed });
  });
  mock.handle("gallery", "listTrash", () => {
    throwIf(world.trashError);
    return jv([...trash].map((t) => ({ ...t })));
  });
  mock.handle("gallery", "restoreAssets", (args) => {
    const ids = Array.isArray(args["ids"])
      ? args["ids"].filter((v): v is string => typeof v === "string")
      : [];
    const restored: string[] = [];
    for (const id of ids) {
      const idx = trash.findIndex((t) => t.assetId === id);
      if (idx < 0)
        throw new KernelRpcError("gallery/trash-not-found", `trash record not found: ${id}`);
      const [entry] = trash.splice(idx, 1);
      if (entry?.asset != null) {
        assets.push({ ...entry.asset });
        restored.push(id);
      }
    }
    return jv({ restored: restored.length, ids: restored });
  });
  mock.handle("gallery", "purgeTrash", (args) => {
    const raw = args["ids"];
    const purged: string[] = [];
    if (raw === null || raw === undefined) {
      for (const t of trash) purged.push(t.assetId);
      trash.length = 0;
    } else if (Array.isArray(raw)) {
      for (const id of raw) {
        if (typeof id !== "string") continue;
        const idx = trash.findIndex((t) => t.assetId === id);
        if (idx >= 0) {
          trash.splice(idx, 1);
          purged.push(id);
        }
      }
    }
    return jv({ purged: purged.length, ids: purged });
  });
  mock.handle("gallery", "caption", (args) => {
    throwIf(world.captionError);
    const ids = Array.isArray(args["ids"])
      ? args["ids"].filter((v): v is string => typeof v === "string")
      : [];
    const opt = rec(args["options"]);
    const mode = typeof opt["mode"] === "string" ? opt["mode"] : "both";
    let updated = 0;
    const results: Record<string, unknown>[] = [];
    for (const id of ids) {
      const cur = findAsset(id);
      if (cur === undefined) {
        results.push({ id, ok: false, code: "gallery/asset-not-found", error: "missing" });
        continue;
      }
      if (mode === "both" || mode === "caption") cur.caption = "AI 描述：一只猫";
      if (mode === "both" || mode === "tags") {
        for (const t of ["猫", "可爱"]) if (!cur.tags.includes(t)) cur.tags.push(t);
      }
      cur.captionModel = "vision/model-x";
      updated += 1;
      results.push({
        id,
        ok: true,
        caption: "AI 描述：一只猫",
        tags: ["猫", "可爱"],
        captionModel: "vision/model-x",
      });
    }
    return jv({ updated, failed: ids.length - updated, results });
  });
  mock.handle("gallery", "ingest", (args) => {
    const req = rec(args["request"]);
    const path = typeof req["path"] === "string" ? req["path"] : "";
    const id = `ing-${++seq}`;
    const asset = mkAsset({
      id,
      source: "import",
      relPath: `media/gallery/orig/ff/${id}.png`,
      thumbPath: `media/gallery/orig/ff/${id}.png`,
      createdAt: stamp(),
      addedAt: stamp(),
      width: 640,
      height: 480,
      sizeBytes: 4096,
    });
    assets.push(asset);
    return jv({ asset, deduped: false, echoPath: path });
  });

  return world;
}

afterEach(() => {
  cleanup();
});

async function renderReady(w: World): Promise<void> {
  w.render();
  await waitFor(() => {
    expect(screen.getByTestId("gallery-grid")).toBeTruthy();
  });
}

// ── 测试 ────────────────────────────────────────────────────────────────────

describe("gallery panel · 三态与内核降级", () => {
  it("内核 connecting → 占位；切 ready 后自动加载（listAlbums/listTags → list）并渲染网格", async () => {
    const w = createWorld({ kernelInfo: { state: "starting" } });
    w.render();
    expect(screen.getByTestId("gallery-degraded").textContent).toContain("等待内核就绪");
    expect(w.callsOf("gallery", "list")).toHaveLength(0);

    act(() => {
      w.mock.setState("ready");
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-grid")).toBeTruthy();
    });
    expect(w.callsOf("gallery", "listAlbums")[0]).toEqual({});
    expect(w.callsOf("gallery", "listTags")[0]).toEqual({});
    expect(w.callsOf("gallery", "list")[0]).toEqual({
      options: { sort: "createdAt", order: "desc", limit: 100, offset: 0, includeLegacy: true },
    });
    expect(screen.getByTestId("gallery-view-title").textContent).toBe("时间线");
    expect(screen.getByTestId("gallery-total").textContent).toBe("共 4 项");
  });

  it("内核 down → 占位文案；点重试不崩；degraded 显示慢速提示且可用", async () => {
    const w = createWorld({ kernelInfo: { state: "failed" } });
    w.render();
    expect(screen.getByTestId("gallery-degraded").textContent).toContain("内核不可用");
    fireEvent.click(screen.getByTestId("gallery-retry-kernel"));
    expect(screen.getByTestId("gallery-degraded")).toBeTruthy();
    cleanup();

    const w2 = createWorld({ latencyMs: 5000 });
    await renderReady(w2);
    expect(screen.getByTestId("gallery-kernel-degraded")).toBeTruthy();
    expect(screen.getByTestId("panel-gallery").getAttribute("data-kernel-state")).toBe("degraded");
  });

  it("启动失败（listAlbums 抛错）→ 错误态 + 错误码；重试成功 → 渲染网格", async () => {
    const w = createWorld({
      albumsError: { code: "gallery/not-ready", message: "gallery service is not initialised" },
    });
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("gallery-boot-error")).toBeTruthy();
    });
    expect(screen.getByTestId("gallery-boot-error-code").textContent).toBe("gallery/not-ready");
    expect(screen.getByTestId("gallery-boot-error").textContent).toContain("加载图库失败");

    w.albumsError = null;
    fireEvent.click(screen.getByTestId("gallery-boot-retry"));
    await waitFor(() => {
      expect(screen.getByTestId("gallery-grid")).toBeTruthy();
    });
  });

  it("图片列表加载中 → gallery-assets-loading；返回后进入就绪", async () => {
    const gate = deferred<void>();
    const w = createWorld({ listGate: gate });
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("gallery-assets-loading")).toBeTruthy();
    });
    await act(async () => {
      gate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-grid")).toBeTruthy();
    });
  });

  it("图片列表加载失败 → gallery-assets-error + 错误码；重试恢复", async () => {
    const w = createWorld({ listError: { code: "gallery/internal", message: "boom" } });
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("gallery-assets-error")).toBeTruthy();
    });
    expect(screen.getByTestId("gallery-assets-error-code").textContent).toBe("gallery/internal");
    expect(screen.getByTestId("gallery-assets-error").textContent).toContain("加载图片列表失败");
    w.listError = null;
    fireEvent.click(screen.getByTestId("gallery-assets-retry"));
    await waitFor(() => {
      expect(screen.getByTestId("gallery-grid")).toBeTruthy();
    });
  });
});

describe("gallery panel · 网格 / 时间线 / 筛选 / 搜索 / 排序", () => {
  it("时间线按日期分组（今天/昨天/日期），缩略图走 mcmedia 且 loading=lazy，来源/收藏角标", async () => {
    const w = createWorld();
    await renderReady(w);

    const keyOf = (d: Date): string =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const todayHeader = screen.getByTestId(`date-group-${keyOf(TODAY_AT)}`);
    expect(todayHeader.textContent).toContain("今天");
    expect(todayHeader.textContent).toContain("1");
    expect(screen.getByTestId(`date-group-${keyOf(YESTERDAY_AT)}`).textContent).toContain("昨天");
    expect(screen.getByTestId(`date-group-${keyOf(OLD_AT)}`).textContent).toContain(keyOf(OLD_AT));
    // 4 个资产分属 3 个本地日：今天(1) / 昨天(1) / 40 天前(2)
    expect(
      screen.getAllByTestId(/^date-group-/).map((el) => el.getAttribute("data-testid"))
    ).toEqual([
      `date-group-${keyOf(TODAY_AT)}`,
      `date-group-${keyOf(YESTERDAY_AT)}`,
      `date-group-${keyOf(OLD_AT)}`,
    ]);

    const thumb = screen.getByTestId("gallery-thumb-a-draw1");
    expect(thumb.getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/media/gallery/thumbs/a-draw1.webp"
    );
    expect(thumb.getAttribute("loading")).toBe("lazy");
    expect(screen.getByTestId("gallery-thumb-a-imp1").getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/media/gallery/orig/cd/photo.jpg"
    );
    // 收藏角标只出现在 a-imp1
    expect(screen.getByTestId("gallery-fav-a-imp1")).toBeTruthy();
    expect(screen.queryByTestId("gallery-fav-a-draw1")).toBeNull();
    // 来源角标
    expect(screen.getByTestId("gallery-cell-a-draw1").textContent).toContain("AI 绘图");
    expect(screen.getByTestId("gallery-cell-a-shot1").textContent).toContain("截帧");
    expect(screen.getByTestId("gallery-cell-a-imp1").textContent).toContain("导入");
  });

  it("来源筛选 / 收藏 / 相册视图 → gallery/list options 带上 source / favorite / albumId", async () => {
    const w = createWorld();
    await renderReady(w);

    fireEvent.click(screen.getByTestId("nav-source-draw"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "list").length).toBeGreaterThanOrEqual(2);
    });
    expect(w.callsOf("gallery", "list")[1]).toEqual({
      options: {
        source: "draw",
        sort: "createdAt",
        order: "desc",
        limit: 100,
        offset: 0,
        includeLegacy: true,
      },
    });
    await waitFor(() => {
      expect(screen.queryByTestId("gallery-cell-a-imp1")).toBeNull();
    });
    expect(screen.getByTestId("gallery-cell-a-draw1")).toBeTruthy();
    expect(screen.getByTestId("gallery-cell-a-draw2")).toBeTruthy();
    expect(screen.getByTestId("gallery-view-title").textContent).toBe("AI 绘图");

    fireEvent.click(screen.getByTestId("nav-favorites"));
    await waitFor(() => {
      expect(screen.getByTestId("gallery-cell-a-imp1")).toBeTruthy();
    });
    expect(w.callsOf("gallery", "list").at(-1)).toEqual({
      options: {
        favorite: true,
        sort: "createdAt",
        order: "desc",
        limit: 100,
        offset: 0,
        includeLegacy: true,
      },
    });
    expect(screen.queryByTestId("gallery-cell-a-draw1")).toBeNull();

    fireEvent.click(screen.getByTestId("album-alb-1"));
    await waitFor(() => {
      expect(screen.getByTestId("gallery-cell-a-draw1")).toBeTruthy();
    });
    expect(w.callsOf("gallery", "list").at(-1)).toEqual({
      options: {
        albumId: "alb-1",
        sort: "createdAt",
        order: "desc",
        limit: 100,
        offset: 0,
        includeLegacy: true,
      },
    });
    expect(screen.getByTestId("gallery-view-title").textContent).toBe("风景集");
    expect(screen.getByTestId("album-count-alb-1").textContent).toBe("2");
    // 相册视图不分组（无日期标题行）
    expect(screen.queryAllByTestId(/^date-group-/)).toHaveLength(0);
  });

  it("搜索走 gallery/query（带 q）；清除后回到 gallery/list", async () => {
    const w = createWorld();
    await renderReady(w);
    fireEvent.change(screen.getByTestId("gallery-search-input"), { target: { value: " 猫 " } });
    fireEvent.click(screen.getByTestId("gallery-search-submit"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "query")).toHaveLength(1);
    });
    expect(w.callsOf("gallery", "query")[0]).toEqual({
      options: {
        q: "猫",
        sort: "createdAt",
        order: "desc",
        limit: 100,
        offset: 0,
        includeLegacy: true,
      },
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-cell-a-imp1")).toBeTruthy();
    });
    expect(screen.queryByTestId("gallery-cell-a-draw1")).toBeNull();
    expect(screen.getByTestId("gallery-total").textContent).toBe("共 1 项");

    fireEvent.click(screen.getByTestId("gallery-search-clear"));
    await waitFor(() => {
      expect(screen.getByTestId("gallery-cell-a-draw1")).toBeTruthy();
    });
    expect(w.callsOf("gallery", "list").at(-1)).not.toHaveProperty("options.q");
    expect((screen.getByTestId("gallery-search-input") as HTMLInputElement).value).toBe("");
  });

  it("排序切换为 sizeBytes → gallery/list options.sort=sizeBytes，顺序按大小重排", async () => {
    const w = createWorld();
    await renderReady(w);
    const orderBefore = screen
      .getAllByTestId(/^gallery-asset-/)
      .map((el) => el.getAttribute("data-testid"));
    expect(orderBefore).toEqual([
      "gallery-asset-a-draw1",
      "gallery-asset-a-imp1",
      "gallery-asset-a-draw2",
      "gallery-asset-a-shot1",
    ]);

    fireEvent.change(screen.getByTestId("gallery-sort"), { target: { value: "sizeBytes" } });
    await waitFor(() => {
      expect(w.callsOf("gallery", "list").at(-1)).toEqual({
        options: { sort: "sizeBytes", order: "desc", limit: 100, offset: 0, includeLegacy: true },
      });
    });
    await waitFor(() => {
      // 时间线按本地日分组（新日期在前）→ 今天组 a-draw1、昨天组 a-imp1、40 天前组按大小 a-shot1 → a-draw2
      expect(
        screen.getAllByTestId(/^gallery-asset-/).map((el) => el.getAttribute("data-testid"))
      ).toEqual([
        "gallery-asset-a-draw1",
        "gallery-asset-a-imp1",
        "gallery-asset-a-shot1",
        "gallery-asset-a-draw2",
      ]);
    });
  });

  it("虚拟化：30 项只渲染可视窗口内的行（+缓冲），有上下占位与「加载更多」入口", async () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      mkAsset({
        id: `v-${String(i).padStart(2, "0")}`,
        source: "import",
        createdAt: iso(TODAY_AT),
        addedAt: iso(TODAY_AT),
        relPath: `generated/v-${i}.png`,
        thumbPath: `generated/v-${i}.png`,
      })
    );
    const w = createWorld({ assets: many, albums: [] });
    await renderReady(w);
    fireEvent.click(screen.getByTestId("nav-source-import"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "list").length).toBeGreaterThanOrEqual(2);
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-grid").getAttribute("data-total-rows")).not.toBe("0");
    });
    const grid = screen.getByTestId("gallery-grid");
    // 默认回退布局：4 列 × 220px 行高、视口 480 → 8 行里只渲染 5 行（20 项）
    expect(grid.getAttribute("data-columns")).toBe("4");
    expect(grid.getAttribute("data-total-rows")).toBe("8");
    expect(screen.getAllByTestId(/^grid-row-/)).toHaveLength(5);
    expect(screen.getAllByTestId(/^gallery-cell-/)).toHaveLength(20);
    expect(screen.getByTestId("grid-spacer-bottom")).toBeTruthy();
    expect(screen.queryByTestId("grid-spacer-top")).toBeNull();
    // 30 项已全部在一页（每页 100）→ 不显示「加载更多」
    expect(screen.queryByTestId("gallery-load-more")).toBeNull();
    // 滚动到底部 → 窗口下移、出现顶部占位
    fireEvent.scroll(grid, { target: { scrollTop: 1280 } });
    await waitFor(() => {
      expect(screen.getByTestId("grid-spacer-top")).toBeTruthy();
    });
    expect(screen.getAllByTestId(/^grid-row-/)).toHaveLength(5);
    expect(screen.queryByTestId("grid-spacer-bottom")).toBeNull();
  });
});

describe("gallery panel · 灯箱与深链", () => {
  it("点缩略图打开灯箱：大图 mcmedia URL、信息栏（尺寸/大小/来源/提示词/模型/参数）、收藏、上下张切换与关闭", async () => {
    const w = createWorld();
    await renderReady(w);
    fireEvent.click(screen.getByTestId("gallery-asset-a-draw1"));
    expect(screen.getByTestId("gallery-lightbox").getAttribute("data-asset-id")).toBe("a-draw1");
    expect(w.navigate).toHaveBeenCalledWith("#/gallery?asset=a-draw1", { replace: true });
    expect(screen.getByTestId("lightbox-image").getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/generated/gen-1.png"
    );
    expect(screen.getByTestId("lightbox-source").textContent).toBe("AI 绘图");
    expect(screen.getByTestId("lightbox-dimensions").textContent).toBe("1024 × 1024");
    expect(screen.getByTestId("lightbox-size").textContent).toBe("200.0 KB");
    expect(screen.getByTestId("lightbox-mime").textContent).toBe("image/png");
    expect(screen.getByTestId("lightbox-prompt").textContent).toBe("a mountain sunrise");
    expect(screen.getByTestId("lightbox-negative").textContent).toBe("blurry");
    expect(screen.getByTestId("lightbox-model").textContent).toBe("sd-xl");
    expect(screen.getByTestId("lightbox-params").textContent).toBe(
      "1024x1024 · 20 步 · CFG 7 · seed 42 · euler"
    );
    expect(screen.getByTestId("lightbox-caption").textContent).toBe("山间日出");
    expect(screen.getByTestId("lightbox-caption-model").textContent).toContain("vision/x");

    // 第一张 → 上一张禁用；下一张 → a-imp1
    expect((screen.getByTestId("lightbox-prev") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("lightbox-next"));
    expect(screen.getByTestId("gallery-lightbox").getAttribute("data-asset-id")).toBe("a-imp1");
    expect(w.navigate).toHaveBeenCalledWith("#/gallery?asset=a-imp1", { replace: true });
    expect(screen.getByTestId("lightbox-image").getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/media/gallery/orig/cd/photo.jpg"
    );
    expect(screen.getByTestId("lightbox-source").textContent).toBe("导入");
    expect(screen.queryByTestId("lightbox-geninfo")).toBeNull();
    expect(screen.getByTestId("lightbox-caption-empty")).toBeTruthy();

    fireEvent.click(screen.getByTestId("lightbox-prev"));
    expect(screen.getByTestId("gallery-lightbox").getAttribute("data-asset-id")).toBe("a-draw1");

    fireEvent.click(screen.getByTestId("lightbox-close"));
    expect(screen.queryByTestId("gallery-lightbox")).toBeNull();
    expect(w.navigate).toHaveBeenCalledWith("#/gallery", { replace: true });
  });

  it("灯箱缩放 100% → 125% → 100%，下限禁用；Escape 关闭、方向键切换", async () => {
    const w = createWorld();
    await renderReady(w);
    fireEvent.click(screen.getByTestId("gallery-asset-a-draw1"));
    expect(screen.getByTestId("lightbox-zoom-value").textContent).toBe("100%");
    expect((screen.getByTestId("lightbox-zoom-out") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("lightbox-zoom-in"));
    expect(screen.getByTestId("lightbox-zoom-value").textContent).toBe("125%");
    expect(screen.getByTestId("lightbox-image").style.transform).toBe("scale(1.25)");
    expect((screen.getByTestId("lightbox-zoom-out") as HTMLButtonElement).disabled).toBe(false);
    for (let i = 0; i < 12; i += 1) fireEvent.click(screen.getByTestId("lightbox-zoom-in"));
    expect(screen.getByTestId("lightbox-zoom-value").textContent).toBe("400%");
    expect((screen.getByTestId("lightbox-zoom-in") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("lightbox-zoom-out"));
    expect(screen.getByTestId("lightbox-zoom-value").textContent).toBe("375%");

    // 方向键：→ 下一张；Escape 关闭
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("gallery-lightbox").getAttribute("data-asset-id")).toBe("a-imp1");
    expect(screen.getByTestId("lightbox-zoom-value").textContent).toBe("100%");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("gallery-lightbox")).toBeNull();
  });

  it("深链 ?asset=：在列表内直接打开；不在列表内用 gallery/get 补取；不存在 → 报错并关闭", async () => {
    const offlist = mkAsset({
      id: "a-offlist",
      source: "draw",
      relPath: "generated/off.png",
      thumbPath: "generated/off.png",
      caption: "列表外的图",
      sourceRef: srcRef({ prompt: "off prompt" }),
    });
    const w = createWorld({ params: "asset=a-offlist", offlist: [offlist] });
    w.render();
    // 启动就绪后以 activeId 挂载灯箱；列表里没有该资产 → 先显示 loading 态再用 gallery/get 补取
    await waitFor(() => {
      expect(screen.getByTestId("gallery-lightbox").getAttribute("data-asset-id")).toBe(
        "a-offlist"
      );
    });
    expect(w.callsOf("gallery", "get")).toEqual([{ id: "a-offlist" }]);
    expect(screen.getByTestId("lightbox-prompt").textContent).toBe("off prompt");
    // 不在当前列表 → 无上/下一张
    expect((screen.getByTestId("lightbox-prev") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("lightbox-next") as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    const w2 = createWorld({ params: "asset=a-shot1" });
    w2.render();
    await waitFor(() => {
      expect(screen.getByTestId("gallery-lightbox").getAttribute("data-asset-id")).toBe("a-shot1");
    });
    expect(screen.getByTestId("lightbox-dimensions").textContent).toBe("1920 × 1080");
    cleanup();

    const w3 = createWorld({ params: "asset=nope" });
    w3.render();
    await waitFor(() => {
      expect(screen.getByTestId("gallery-action-error-code").textContent).toBe(
        "gallery/asset-not-found"
      );
    });
    expect(screen.queryByTestId("gallery-lightbox")).toBeNull();
    expect(screen.getByTestId("gallery-action-error").textContent).toContain("图片不存在");
  });

  it("params 事件开关灯箱（draw 面板「在图库中查看」→ #/gallery?asset=<id>）", async () => {
    const w = createWorld();
    await renderReady(w);
    expect(screen.queryByTestId("gallery-lightbox")).toBeNull();
    act(() => {
      w.emitParams("asset=a-imp1");
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-lightbox").getAttribute("data-asset-id")).toBe("a-imp1");
    });
    act(() => {
      w.emitParams("");
    });
    await waitFor(() => {
      expect(screen.queryByTestId("gallery-lightbox")).toBeNull();
    });
  });

  it("收藏切换 / 标签编辑（添加·移除·建议）/ 相册勾选 / 「再来一张」→ draw 深链", async () => {
    const w = createWorld();
    await renderReady(w);
    fireEvent.click(screen.getByTestId("gallery-asset-a-draw1"));
    expect(screen.getByTestId("lightbox-favorite").textContent).toBe("收藏");
    fireEvent.click(screen.getByTestId("lightbox-favorite"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "setFavorite")).toEqual([{ id: "a-draw1", favorite: true }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("lightbox-favorite").textContent).toBe("取消收藏");
    });
    expect(screen.getByTestId("lightbox-favorite").getAttribute("aria-pressed")).toBe("true");

    // 标签：添加「山」
    fireEvent.change(screen.getByTestId("lightbox-tag-input"), { target: { value: "山" } });
    fireEvent.click(screen.getByTestId("lightbox-tag-add"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "addTags")).toEqual([{ ids: ["a-draw1"], tags: ["山"] }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("lightbox-tag-山")).toBeTruthy();
    });
    // 刷新资产走 gallery/get
    expect(w.callsOf("gallery", "get").at(-1)).toEqual({ id: "a-draw1" });
    // 移除「风景」
    fireEvent.click(screen.getByTestId("lightbox-tag-remove-风景"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "removeTags")).toEqual([{ ids: ["a-draw1"], tags: ["风景"] }]);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("lightbox-tag-风景")).toBeNull();
    });
    // 建议标签（来自 listTags，且当前资产没有）：已移除的「风景」在标签计数刷新后不再出现在建议里；点「猫」直接添加
    await waitFor(() => {
      expect(screen.queryByTestId("lightbox-tag-suggest-风景")).toBeNull();
    });
    fireEvent.click(screen.getByTestId("lightbox-tag-suggest-猫"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "addTags").at(-1)).toEqual({ ids: ["a-draw1"], tags: ["猫"] });
    });

    // 相册勾选：alb-2 未选 → 勾选加入；alb-1 已选 → 取消移出
    expect((screen.getByTestId("lightbox-album-alb-2") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId("lightbox-album-alb-2"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "addToAlbum")).toEqual([
        { albumId: "alb-2", assetIds: ["a-draw1"] },
      ]);
    });
    await waitFor(() => {
      expect((screen.getByTestId("lightbox-album-alb-2") as HTMLInputElement).checked).toBe(true);
    });
    fireEvent.click(screen.getByTestId("lightbox-album-alb-1"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "removeFromAlbum")).toEqual([
        { albumId: "alb-1", assetIds: ["a-draw1"] },
      ]);
    });
    await waitFor(() => {
      expect((screen.getByTestId("lightbox-album-alb-1") as HTMLInputElement).checked).toBe(false);
    });

    // 再来一张 → #/draw?prompt=…（键与 draw applyQueryParams 一致）
    fireEvent.click(screen.getByTestId("lightbox-again"));
    expect(w.navigate).toHaveBeenCalledWith(
      "#/draw?prompt=a+mountain+sunrise&negative=blurry&size=1024x1024&steps=20&cfg=7&seed=42&sampler=euler&model=sd-xl"
    );

    // 无提示词的资产：「再来一张」禁用
    fireEvent.click(screen.getByTestId("lightbox-next"));
    expect(screen.getByTestId("gallery-lightbox").getAttribute("data-asset-id")).toBe("a-imp1");
    expect((screen.getByTestId("lightbox-again") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("lightbox-again").getAttribute("title")).toContain(
      "没有可用的提示词"
    );
  });

  it("AI 打标：gallery/caption {ids, options:{mode}} → 通知 + 刷新描述与标签；失败 → 错误码 UI", async () => {
    const w = createWorld();
    await renderReady(w);
    fireEvent.click(screen.getByTestId("gallery-asset-a-draw1"));
    fireEvent.change(screen.getByTestId("lightbox-caption-mode"), { target: { value: "both" } });
    fireEvent.click(screen.getByTestId("lightbox-caption-run"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "caption")).toEqual([
        { ids: ["a-draw1"], options: { mode: "both" } },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-notice").textContent).toBe("AI 打标完成：成功 1，失败 0");
    });
    await waitFor(() => {
      expect(screen.getByTestId("lightbox-caption").textContent).toBe("AI 描述：一只猫");
    });
    expect(screen.getByTestId("lightbox-tag-猫")).toBeTruthy();
    expect(screen.getByTestId("lightbox-tag-可爱")).toBeTruthy();
    expect(screen.getByTestId("lightbox-caption-model").textContent).toContain("vision/model-x");
    cleanup();

    const w2 = createWorld({
      captionError: { code: "gallery/model-unavailable", message: "未配置可用于图像标注的模型" },
    });
    await renderReady(w2);
    fireEvent.click(screen.getByTestId("gallery-asset-a-imp1"));
    fireEvent.click(screen.getByTestId("lightbox-caption-run"));
    await waitFor(() => {
      expect(screen.getByTestId("gallery-action-error-code").textContent).toBe(
        "gallery/model-unavailable"
      );
    });
    expect(screen.getByTestId("gallery-action-error").textContent).toContain(
      "未配置可用于图像标注的模型"
    );
    expect((screen.getByTestId("lightbox-caption-run") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("gallery panel · 多选 / 回收站 / 相册 / 导入", () => {
  it("多选 → 删除（→回收站）→ 回收站恢复 / 彻底删除 / 清空", async () => {
    const w = createWorld();
    await renderReady(w);
    fireEvent.click(screen.getByTestId("gallery-select-a-draw1"));
    expect(screen.getByTestId("selection-count").textContent).toBe("已选 1 项");
    fireEvent.click(screen.getByTestId("gallery-select-a-imp1"));
    expect(screen.getByTestId("selection-count").textContent).toBe("已选 2 项");

    fireEvent.click(screen.getByTestId("selection-delete"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "deleteAssets")).toEqual([{ ids: ["a-draw1", "a-imp1"] }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-notice").textContent).toBe("已移到回收站：2 项");
    });
    expect(screen.queryByTestId("selection-bar")).toBeNull();
    await waitFor(() => {
      expect(screen.queryByTestId("gallery-cell-a-draw1")).toBeNull();
    });
    expect(screen.getByTestId("gallery-total").textContent).toBe("共 2 项");

    // 回收站视图
    fireEvent.click(screen.getByTestId("nav-trash"));
    await waitFor(() => {
      expect(screen.getByTestId("trash-view")).toBeTruthy();
    });
    expect(screen.getByTestId("gallery-view-title").textContent).toBe("回收站");
    expect(screen.getByTestId("trash-count").textContent).toBe("回收站共 3 项");
    expect(screen.getByTestId("trash-item-a-draw1")).toBeTruthy();
    expect(screen.getByTestId("trash-item-a-imp1")).toBeTruthy();

    fireEvent.click(screen.getByTestId("trash-restore-a-draw1"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "restoreAssets")).toEqual([{ ids: ["a-draw1"] }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-notice").textContent).toBe("已恢复 1 项");
    });
    // 恢复成功后回收站重拉（重拉期间 trashState=loading，只渲染 trash-loading；trash-view 仅在就绪态出现）→
    // 等到就绪且列表已更新后再操作下一个按钮（避免全量并发负载下点到 loading 期间不存在的控件）。
    await waitFor(() => {
      expect(screen.getByTestId("trash-view")).toBeTruthy();
      expect(screen.queryByTestId("trash-item-a-draw1")).toBeNull();
      expect(screen.getByTestId("trash-item-a-imp1")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("trash-purge-a-imp1"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "purgeTrash")).toEqual([{ ids: ["a-imp1"] }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-notice").textContent).toBe("已彻底删除 1 项");
    });
    await waitFor(() => {
      expect(screen.getByTestId("trash-view")).toBeTruthy();
      expect(screen.queryByTestId("trash-item-a-imp1")).toBeNull();
    });
    expect(screen.getByTestId("trash-count").textContent).toBe("回收站共 1 项");

    fireEvent.click(screen.getByTestId("trash-purge-all"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "purgeTrash").at(-1)).toEqual({ ids: null });
    });
    await waitFor(() => {
      expect(screen.getByTestId("trash-empty")).toBeTruthy();
    });
    expect(screen.getByTestId("gallery-notice").textContent).toBe("已彻底删除 1 项");
  });

  it("多选加相册 / 打标签（空标签报错）/ 全选 / 取消选择", async () => {
    const w = createWorld();
    await renderReady(w);
    fireEvent.click(screen.getByTestId("gallery-select-a-imp1"));
    fireEvent.click(screen.getByTestId("gallery-select-a-shot1"));
    // 默认目标相册 = 列表第一个（alb-1）
    expect((screen.getByTestId("selection-album") as HTMLSelectElement).value).toBe("alb-1");
    fireEvent.click(screen.getByTestId("selection-add-album"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "addToAlbum")).toEqual([
        { albumId: "alb-1", assetIds: ["a-imp1", "a-shot1"] },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-notice").textContent).toBe("已加入相册：2 项");
    });
    expect(screen.queryByTestId("selection-bar")).toBeNull();

    // 空标签 → 错误条
    fireEvent.click(screen.getByTestId("gallery-select-a-shot1"));
    fireEvent.click(screen.getByTestId("selection-tag-add"));
    await waitFor(() => {
      expect(screen.getByTestId("gallery-action-error-code").textContent).toBe(
        "gallery/empty-tags"
      );
    });
    expect(screen.getByTestId("gallery-action-error").textContent).toContain("请输入至少一个标签");
    fireEvent.click(screen.getByTestId("gallery-action-error-dismiss"));
    expect(screen.queryByTestId("gallery-action-error")).toBeNull();

    fireEvent.change(screen.getByTestId("selection-tag-input"), {
      target: { value: "精选, 合集" },
    });
    fireEvent.click(screen.getByTestId("selection-tag-add"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "addTags").at(-1)).toEqual({
        ids: ["a-shot1"],
        tags: ["精选", "合集"],
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-notice").textContent).toBe("已为 1 项添加标签");
    });
    // 标记成功后清空选择（操作条收起）
    expect(screen.queryByTestId("selection-bar")).toBeNull();

    // 全选 / 取消选择
    fireEvent.click(screen.getByTestId("selection-select-all"));
    expect(screen.getByTestId("selection-count").textContent).toBe("已选 4 项");
    fireEvent.click(screen.getByTestId("selection-clear"));
    expect(screen.queryByTestId("selection-bar")).toBeNull();
  });

  it("新建 / 删除相册；删除当前相册视图回到时间线", async () => {
    const w = createWorld();
    await renderReady(w);
    expect(screen.getByTestId("album-count-alb-1").textContent).toBe("2");
    fireEvent.change(screen.getByTestId("album-new-input"), { target: { value: "旅行" } });
    fireEvent.click(screen.getByTestId("album-new-add"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "createAlbum")).toEqual([{ name: "旅行", options: {} }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("album-alb-new-1")).toBeTruthy();
    });
    expect(screen.getByTestId("gallery-notice").textContent).toBe("已创建相册「旅行」");
    expect((screen.getByTestId("album-new-input") as HTMLInputElement).value).toBe("");

    fireEvent.click(screen.getByTestId("album-alb-new-1"));
    expect(screen.getByTestId("gallery-view-title").textContent).toBe("旅行");
    fireEvent.click(screen.getByTestId("album-delete-alb-new-1"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "deleteAlbum")).toEqual([{ id: "alb-new-1" }]);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("album-alb-new-1")).toBeNull();
    });
    expect(screen.getByTestId("gallery-view-title").textContent).toBe("时间线");
    expect(screen.getByTestId("gallery-notice").textContent).toBe("相册已删除（0 项已移出）");
  });

  it("导入：host.dialog.openFile → gallery/ingest {request:{path}} → 刷新；取消不调用 ingest", async () => {
    const w = createWorld({ openFileResult: "C:/tmp/cat.png" });
    await renderReady(w);
    fireEvent.click(screen.getByTestId("gallery-import"));
    await waitFor(() => {
      expect(w.callsOf("gallery", "ingest")).toEqual([{ request: { path: "C:/tmp/cat.png" } }]);
    });
    expect(w.host.calls.some((c) => c.api === "dialog" && c.method === "openFile")).toBe(true);
    await waitFor(() => {
      expect(screen.getByTestId("gallery-notice").textContent).toBe("已导入图片");
    });
    await waitFor(() => {
      expect(screen.getByTestId("gallery-cell-ing-1")).toBeTruthy();
    });
    cleanup();

    const w2 = createWorld();
    await renderReady(w2);
    fireEvent.click(screen.getByTestId("gallery-import"));
    await waitFor(() => {
      expect(w2.host.calls.some((c) => c.api === "dialog" && c.method === "openFile")).toBe(true);
    });
    expect(w2.callsOf("gallery", "ingest")).toHaveLength(0);
    expect(screen.queryByTestId("gallery-notice")).toBeNull();
  });

  it("回收站加载失败 → trash-error + 错误码，重试后恢复", async () => {
    const w = createWorld({ trashError: { code: "gallery/internal", message: "trash down" } });
    await renderReady(w);
    fireEvent.click(screen.getByTestId("nav-trash"));
    await waitFor(() => {
      expect(screen.getByTestId("trash-error")).toBeTruthy();
    });
    expect(screen.getByTestId("trash-error-code").textContent).toBe("gallery/internal");
    expect(screen.getByTestId("trash-error").textContent).toContain("加载回收站失败");
    w.trashError = null;
    fireEvent.click(screen.getByTestId("trash-retry"));
    await waitFor(() => {
      expect(screen.getByTestId("trash-view")).toBeTruthy();
    });
    expect(screen.getByTestId("trash-item-a-trash1")).toBeTruthy();
  });

  it("英文 locale 走分片 en 文案", async () => {
    const w = createWorld({ locale: "en" });
    await renderReady(w);
    expect(screen.getByTestId("panel-gallery").textContent).toContain("Gallery");
    expect(screen.getByTestId("nav-favorites").textContent).toBe("Favorites");
    expect(screen.getByTestId("gallery-view-title").textContent).toBe("Timeline");
  });
});
