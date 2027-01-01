// @vitest-environment jsdom
// panels/gallery/gallery.logic.test.tsx — 图库面板纯函数测试（W9-B）：mcmedia URL、视图→查询参数、时间线按日分组、
// 网格行模型/窗口化、灯箱深链与「再来一张」draw 深链、标签解析、错误码与展示映射。

import { describe, expect, it } from "vitest";
import {
  GRID_FALLBACK_COLUMNS,
  GRID_FALLBACK_ROW_HEIGHT,
  HEADER_ROW_HEIGHT,
  MCMEDIA_HTTP_ORIGIN,
  assetDeepLink,
  assetFullUrl,
  assetParamOf,
  assetThumbUrl,
  assetTime,
  buildDrawQuery,
  buildGridRows,
  buildListOptions,
  captionModeLabelKey,
  computeGridWindow,
  computeRowWindow,
  dateLabelKey,
  describeGalleryError,
  errorMessageKey,
  formatDateTime,
  formatDimensions,
  galleryViewEquals,
  galleryViewTitle,
  groupAssetsByDate,
  isAssetSort,
  isKernelUsable,
  layoutGrid,
  localDateKey,
  mediaUrl,
  parseTagsInput,
  sortLabelKey,
  sourceLabelKey,
  viewKey,
} from "./logic";
import type { Album, GalleryAsset } from "./types";

function mkAsset(over: Partial<GalleryAsset> & { id: string }): GalleryAsset {
  return {
    sha256: "",
    relPath: `media/gallery/orig/ab/${over.id}.png`,
    thumbPath: `media/gallery/thumbs/${over.id}.webp`,
    kind: "image",
    width: 1024,
    height: 768,
    mime: "image/png",
    sizeBytes: 1024,
    createdAt: "2027-01-06T12:00:00.000Z",
    addedAt: "2027-01-06T12:00:00.000Z",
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

describe("gallery logic · mcmedia URL", () => {
  it("mediaUrl 只放行 media/** 与 generated/**，编码每段，拒绝逃逸", () => {
    expect(mediaUrl("media/gallery/thumbs/a-1.webp")).toBe(
      `${MCMEDIA_HTTP_ORIGIN}/files/media/gallery/thumbs/a-1.webp`
    );
    expect(mediaUrl("generated/gen 1.png")).toBe(
      `${MCMEDIA_HTTP_ORIGIN}/files/generated/gen%201.png`
    );
    expect(mediaUrl("media\\gallery\\orig\\x.png")).toBe(
      `${MCMEDIA_HTTP_ORIGIN}/files/media/gallery/orig/x.png`
    );
    expect(mediaUrl("/media/gallery/a.png")).toBe(
      `${MCMEDIA_HTTP_ORIGIN}/files/media/gallery/a.png`
    );
    expect(mediaUrl("exports/gallery/a.png")).toBeNull();
    expect(mediaUrl("media/../secret.png")).toBeNull();
    expect(mediaUrl("media//a.png")).toBeNull();
    expect(mediaUrl("media")).toBeNull();
    expect(mediaUrl("")).toBeNull();
    expect(mediaUrl(null)).toBeNull();
  });

  it("assetThumbUrl 优先 thumbPath 再回退 relPath；assetFullUrl 优先 relPath 再回退 thumbPath", () => {
    const a = mkAsset({ id: "a" });
    expect(assetThumbUrl(a)).toBe(`${MCMEDIA_HTTP_ORIGIN}/files/media/gallery/thumbs/a.webp`);
    expect(assetFullUrl(a)).toBe(`${MCMEDIA_HTTP_ORIGIN}/files/media/gallery/orig/ab/a.png`);
    expect(assetThumbUrl({ thumbPath: "", relPath: "generated/g.png" })).toBe(
      `${MCMEDIA_HTTP_ORIGIN}/files/generated/g.png`
    );
    expect(assetThumbUrl({ thumbPath: "bad/x.webp", relPath: "bad/y.png" })).toBeNull();
    expect(assetFullUrl({ thumbPath: "media/t.webp", relPath: "bad/y.png" })).toBe(
      `${MCMEDIA_HTTP_ORIGIN}/files/media/t.webp`
    );
  });
});

describe("gallery logic · 视图与查询参数", () => {
  it("buildListOptions 映射各视图过滤 + 搜索/排序/分页", () => {
    const base = { q: "", sort: "createdAt" as const, limit: 100, offset: 0 };
    expect(buildListOptions({ kind: "timeline" }, base)).toEqual({
      sort: "createdAt",
      order: "desc",
      limit: 100,
      offset: 0,
      includeLegacy: true,
    });
    expect(buildListOptions({ kind: "favorites" }, base)).toMatchObject({ favorite: true });
    expect(buildListOptions({ kind: "album", albumId: "alb-1" }, base)).toMatchObject({
      albumId: "alb-1",
    });
    expect(buildListOptions({ kind: "source", source: "draw" }, base)).toMatchObject({
      source: "draw",
    });
    expect(
      buildListOptions(
        { kind: "timeline" },
        { q: " 猫 ", sort: "sizeBytes", limit: 50, offset: 50 }
      )
    ).toEqual({
      q: "猫",
      sort: "sizeBytes",
      order: "desc",
      limit: 50,
      offset: 50,
      includeLegacy: true,
    });
    expect(buildListOptions({ kind: "trash" }, base)).not.toHaveProperty("favorite");
    expect(buildListOptions({ kind: "trash" }, base)).not.toHaveProperty("albumId");
  });

  it("viewKey / galleryViewEquals / isAssetSort", () => {
    expect(viewKey({ kind: "timeline" })).toBe("timeline");
    expect(viewKey({ kind: "album", albumId: "x" })).toBe("album:x");
    expect(viewKey({ kind: "source", source: "draw" })).toBe("source:draw");
    expect(galleryViewEquals({ kind: "favorites" }, { kind: "favorites" })).toBe(true);
    expect(
      galleryViewEquals({ kind: "album", albumId: "a" }, { kind: "album", albumId: "b" })
    ).toBe(false);
    expect(
      galleryViewEquals({ kind: "source", source: "draw" }, { kind: "source", source: "import" })
    ).toBe(false);
    expect(isAssetSort("sizeBytes")).toBe(true);
    expect(isAssetSort("nope")).toBe(false);
  });
});

describe("gallery logic · 时间线按日分组", () => {
  const NOW = new Date(2027, 0, 6, 15, 0);
  const today = new Date(2027, 0, 6, 9, 0).toISOString();
  const yesterday = new Date(2027, 0, 5, 23, 0).toISOString();
  const older = new Date(2026, 11, 20, 10, 0).toISOString();
  const t = (key: string, vars?: Record<string, string | number>): string =>
    vars === undefined ? key : `${key}(${Object.values(vars).join(",")})`;

  it("groupAssetsByDate 本地日分组：新日期在前、unknown 置末、组内保持顺序", () => {
    const assets = [
      mkAsset({ id: "old-1", createdAt: older }),
      mkAsset({ id: "today-1", createdAt: today }),
      mkAsset({ id: "y-1", createdAt: yesterday }),
      mkAsset({ id: "today-2", createdAt: today }),
      mkAsset({ id: "bad", createdAt: "", addedAt: "not-a-date" }),
      mkAsset({ id: "fallback", createdAt: "", addedAt: yesterday }),
    ];
    const groups = groupAssetsByDate(assets, NOW, t);
    expect(groups.map((g) => g.key)).toEqual(["2027-01-06", "2027-01-05", "2026-12-20", "unknown"]);
    expect(groups[0]?.label).toBe("panels.gallery.date.today(2027-01-06)");
    expect(groups[1]?.label).toBe("panels.gallery.date.yesterday(2027-01-05)");
    expect(groups[2]?.label).toBe("panels.gallery.date.day(2026-12-20)");
    expect(groups[3]?.label).toBe("panels.gallery.date.unknown(unknown)");
    expect(groups[0]?.items.map((a) => a.id)).toEqual(["today-1", "today-2"]);
    expect(groups[1]?.items.map((a) => a.id)).toEqual(["y-1", "fallback"]);
    expect(groups[3]?.items.map((a) => a.id)).toEqual(["bad"]);
  });

  it("localDateKey / assetTime / dateLabelKey 边界", () => {
    expect(localDateKey(new Date(2027, 0, 6))).toBe("2027-01-06");
    expect(assetTime({ createdAt: "", addedAt: "2027-01-02T00:00:00.000Z" })).toBe(
      Date.parse("2027-01-02T00:00:00.000Z")
    );
    expect(assetTime({ createdAt: "x", addedAt: "y" })).toBeNull();
    expect(dateLabelKey("2027-01-06", "2027-01-06", "2027-01-05")).toBe(
      "panels.gallery.date.today"
    );
    expect(dateLabelKey("2027-01-05", "2027-01-06", "2027-01-05")).toBe(
      "panels.gallery.date.yesterday"
    );
    expect(dateLabelKey("unknown", "2027-01-06", "2027-01-05")).toBe("panels.gallery.date.unknown");
  });
});

describe("gallery logic · 网格行模型与窗口化", () => {
  const NOW = new Date(2027, 0, 6, 15, 0);
  const t = (key: string, vars?: Record<string, string | number>): string =>
    vars === undefined ? key : `${key}(${Object.values(vars).join(",")})`;
  const five = Array.from({ length: 5 }, (_, i) =>
    mkAsset({
      id: `x${i}`,
      createdAt:
        i < 3 ? new Date(2027, 0, 6, i).toISOString() : new Date(2027, 0, 5, i).toISOString(),
    })
  );

  it("buildGridRows：不分组按列切行；分组时插入标题行（每组一行起）", () => {
    const flat = buildGridRows(five, false, 4, NOW, t);
    expect(flat.map((r) => r.kind)).toEqual(["cells", "cells"]);
    expect(flat[0]?.kind === "cells" ? flat[0].items.map((a) => a.id) : []).toEqual([
      "x0",
      "x1",
      "x2",
      "x3",
    ]);
    expect(flat[1]?.kind === "cells" ? flat[1].items.map((a) => a.id) : []).toEqual(["x4"]);

    const grouped = buildGridRows(five, true, 2, NOW, t);
    expect(
      grouped.map((r) => (r.kind === "header" ? `H:${r.key}:${r.count}` : `C:${r.items.length}`))
    ).toEqual(["H:2027-01-06:3", "C:2", "C:1", "H:2027-01-05:2", "C:2"]);
    expect(buildGridRows([], true, 3, NOW, t)).toEqual([]);
  });

  it("computeGridWindow：固定行高网格的可见索引区间与上下占位", () => {
    const w = computeGridWindow({
      count: 30,
      columns: 4,
      rowHeight: 220,
      scrollTop: 0,
      viewportHeight: 480,
      overscan: 2,
    });
    expect(w.totalRows).toBe(8);
    expect(w.startRow).toBe(0);
    expect(w.endRow).toBe(5); // 可见 3 行（480/220）+ overscan 2
    expect(w.startIndex).toBe(0);
    expect(w.endIndex).toBe(20);
    expect(w.topSpacer).toBe(0);
    expect(w.bottomSpacer).toBe(3 * 220);
    const scrolled = computeGridWindow({
      count: 30,
      columns: 4,
      rowHeight: 220,
      scrollTop: 1000,
      viewportHeight: 480,
      overscan: 1,
    });
    // top=1000 → 首个可见行 floor(1000/220)=4；末行 ceil(1480/220)=7；overscan 1 → [3, 8)
    expect(scrolled.startRow).toBe(3);
    expect(scrolled.endRow).toBe(8);
    expect(scrolled.topSpacer).toBe(3 * 220);
    // 滚动超出底部 → 夹到最大可滚位置（total 1760 - 480 = 1280）
    const bottom = computeGridWindow({
      count: 30,
      columns: 4,
      rowHeight: 220,
      scrollTop: 99999,
      viewportHeight: 480,
      overscan: 0,
    });
    expect(bottom.endRow).toBe(8);
    expect(bottom.bottomSpacer).toBe(0);
    expect(
      computeGridWindow({ count: 0, columns: 4, rowHeight: 220, scrollTop: 0, viewportHeight: 480 })
    ).toMatchObject({ startRow: 0, endRow: 0, topSpacer: 0, bottomSpacer: 0 });
  });

  it("computeRowWindow：标题行 36px + 网格行 rowHeight 的变高行窗口", () => {
    // 行高：[36, 220, 220, 36, 220]
    const heights = [HEADER_ROW_HEIGHT, 220, 220, HEADER_ROW_HEIGHT, 220];
    const w = computeRowWindow({
      count: 5,
      heightAt: (r) => heights[r] ?? 220,
      scrollTop: 0,
      viewportHeight: 480,
      overscan: 0,
    });
    // top=0, bottom=480: 行0(0..36) 行1(36..256) 行2(256..476) 行3(476..512) → [0,4)
    expect(w.startRow).toBe(0);
    expect(w.endRow).toBe(4);
    expect(w.topSpacer).toBe(0);
    expect(w.bottomSpacer).toBe(220);
    const scrolled = computeRowWindow({
      count: 5,
      heightAt: (r) => heights[r] ?? 220,
      scrollTop: 476,
      viewportHeight: 100,
      overscan: 0,
    });
    // total=732，top 夹到 [0, 632] = 476，bottom=576 → 首个结束 > 476 的行是行3(476..512)；acc < 576 的行 0..4 → last=5 → [3,5)
    expect(scrolled.startRow).toBe(3);
    expect(scrolled.endRow).toBe(5);
    expect(scrolled.topSpacer).toBe(36 + 220 + 220);
    expect(scrolled.bottomSpacer).toBe(0);
    expect(
      computeRowWindow({ count: 0, heightAt: () => 10, scrollTop: 0, viewportHeight: 100 })
    ).toEqual({ startRow: 0, endRow: 0, topSpacer: 0, bottomSpacer: 0 });
  });

  it("layoutGrid：量不到宽高回退 4 列 × 220px；按容器宽推列数并夹在 2..8", () => {
    expect(layoutGrid(0, 0)).toEqual({
      columns: GRID_FALLBACK_COLUMNS,
      rowHeight: GRID_FALLBACK_ROW_HEIGHT,
      viewportHeight: 480,
    });
    const narrow = layoutGrid(300, 500);
    expect(narrow.columns).toBe(2);
    expect(narrow.viewportHeight).toBe(500);
    const wide = layoutGrid(1600, 800);
    expect(wide.columns).toBe(8);
    expect(wide.rowHeight).toBeGreaterThanOrEqual(140);
    expect(wide.rowHeight).toBeLessThanOrEqual(340);
  });
});

describe("gallery logic · 深链与「再来一张」", () => {
  it("buildDrawQuery 生成与 draw applyQueryParams 一致的键；无提示词 → null", () => {
    const draw = mkAsset({
      id: "d",
      source: "draw",
      sourceRef: {
        prompt: "a mountain sunrise",
        negative: "blurry",
        model: "sd-xl",
        sampler: "euler",
        size: "1024x1024",
        steps: 20,
        cfg: 7,
        seed: 42,
        sessionId: null,
      },
    });
    const query = buildDrawQuery(draw);
    expect(query).toBe(
      "#/draw?prompt=a+mountain+sunrise&negative=blurry&size=1024x1024&steps=20&cfg=7&seed=42&sampler=euler&model=sd-xl"
    );
    const params = new URLSearchParams((query ?? "").split("?")[1] ?? "");
    expect(params.get("prompt")).toBe("a mountain sunrise");
    expect(params.get("seed")).toBe("42");
    expect(buildDrawQuery(mkAsset({ id: "plain" }))).toBeNull();
    const onlyPrompt = mkAsset({
      id: "p",
      sourceRef: {
        prompt: "cat",
        negative: null,
        model: null,
        sampler: null,
        size: null,
        steps: null,
        cfg: null,
        seed: null,
        sessionId: null,
      },
    });
    expect(buildDrawQuery(onlyPrompt)).toBe("#/draw?prompt=cat");
  });

  it("assetDeepLink / assetParamOf 往返（含编码）", () => {
    expect(assetDeepLink("drw-9")).toBe("#/gallery?asset=drw-9");
    expect(assetDeepLink("a b/c")).toBe("#/gallery?asset=a%20b%2Fc");
    expect(assetParamOf(new URLSearchParams("asset=drw-9"))).toBe("drw-9");
    expect(assetParamOf(new URLSearchParams("asset="))).toBeNull();
    expect(assetParamOf(new URLSearchParams(""))).toBeNull();
  });
});

describe("gallery logic · 格式化与错误码", () => {
  it("formatDimensions / parseTagsInput / formatDateTime", () => {
    expect(formatDimensions(1024, 768)).toBe("1024 × 768");
    expect(formatDimensions(0, 768)).toBe("");
    expect(parseTagsInput("猫, 可爱，猫、 山 ")).toEqual(["猫", "可爱", "山"]);
    expect(parseTagsInput("  ")).toEqual([]);
    expect(formatDateTime("bad")).toBe("");
    expect(formatDateTime("2027-01-06T09:05:00.000Z")).toMatch(/^2027-01-06 \d{2}:05$/);
  });

  it("标签 key 映射与视图标题", () => {
    expect(sourceLabelKey("draw")).toBe("panels.gallery.source.draw");
    expect(sourceLabelKey("screenshot")).toBe("panels.gallery.source.screenshot");
    expect(sourceLabelKey("weird")).toBe("panels.gallery.source.unknown");
    expect(captionModeLabelKey("caption")).toBe("panels.gallery.caption.mode.caption");
    expect(captionModeLabelKey("tags")).toBe("panels.gallery.caption.mode.tags");
    expect(captionModeLabelKey("both")).toBe("panels.gallery.caption.mode.both");
    expect(sortLabelKey("addedAt")).toBe("panels.gallery.sort.addedAt");
    expect(sortLabelKey("sizeBytes")).toBe("panels.gallery.sort.sizeBytes");
    expect(sortLabelKey("x")).toBe("panels.gallery.sort.createdAt");
    const albums: Album[] = [
      { id: "alb-1", name: "风景集", coverAssetId: null, order: 1, createdAt: "", count: 2 },
    ];
    const t = (key: string): string => `t:${key}`;
    expect(galleryViewTitle({ kind: "timeline" }, albums, t)).toBe(
      "t:panels.gallery.view.timeline"
    );
    expect(galleryViewTitle({ kind: "album", albumId: "alb-1" }, albums, t)).toBe("风景集");
    expect(galleryViewTitle({ kind: "album", albumId: "gone" }, albums, t)).toBe(
      "t:panels.gallery.view.unknownAlbum"
    );
    expect(galleryViewTitle({ kind: "source", source: "draw" }, albums, t)).toBe(
      "t:panels.gallery.source.draw"
    );
    expect(galleryViewTitle({ kind: "trash" }, albums, t)).toBe("t:panels.gallery.view.trash");
  });

  it("errorMessageKey / describeGalleryError：已知码具体文案，未知码通用模板", () => {
    expect(errorMessageKey("gallery/model-unavailable")).toBe(
      "panels.gallery.err.modelUnavailable"
    );
    expect(errorMessageKey("gallery/asset-not-found")).toBe("panels.gallery.err.assetNotFound");
    expect(errorMessageKey("gallery/empty-tags")).toBe("panels.gallery.err.emptyTags");
    expect(errorMessageKey("nope")).toBe("panels.gallery.err.generic");
    const t = (key: string, vars?: Record<string, string | number>): string =>
      vars === undefined ? key : `${key}:${JSON.stringify(vars)}`;
    expect(describeGalleryError(t, { code: "gallery/llm-failed", message: "x" })).toEqual({
      title: "panels.gallery.err.llmFailed",
      code: "gallery/llm-failed",
      detail: "x",
    });
    expect(describeGalleryError(t, { code: "weird", message: "boom" })).toEqual({
      title: 'panels.gallery.err.generic:{"message":"boom"}',
      code: "weird",
      detail: "",
    });
    expect(describeGalleryError(t, null)).toEqual({
      title: 'panels.gallery.err.generic:{"message":""}',
      code: "",
      detail: "",
    });
    expect(isKernelUsable("ready")).toBe(true);
    expect(isKernelUsable("degraded")).toBe(true);
    expect(isKernelUsable("connecting")).toBe(false);
  });
});
