// @vitest-environment jsdom
// panels/gallery/gallery.api.test.tsx — gallery ns 内核调用面测试（W9-B）：
// 逐端点断言 wire args 顶层键（与 docs/kernel-namespaces.md §5 gallery 表逐字对齐：单参 options/request 包裹、
// {id, patch}、{ids, tags}、{albumId, assetIds}、{ids}（purgeTrash 清空传 null）…），以及坏响应/容错解析。

import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue } from "@/kernel/types";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import * as api from "./api";

const jv = (value: unknown): JsonValue => value as JsonValue;

function rawAsset(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "asset-1",
    sha256: "abc",
    relPath: "media\\gallery\\orig\\ab\\asset-1.png",
    thumbPath: "media/gallery/thumbs/asset-1.webp",
    kind: "image",
    width: 1024,
    height: 768,
    mime: "image/png",
    sizeBytes: 2048,
    createdAt: "2027-01-06T12:00:00.000Z",
    addedAt: "2027-01-06T12:00:00.000Z",
    source: "draw",
    sourceRef: { prompt: "cat", model: "sd-xl", steps: 20, cfg: 7, seed: 42, extra: "ignored" },
    favorite: false,
    albums: ["alb-1"],
    tags: ["猫"],
    caption: null,
    captionModel: null,
    ...over,
  };
}

function lastCall(mock: MockKernel, ns: string, method: string): JsonObject {
  const found = [...mock.calls].reverse().find((c) => c.ns === ns && c.method === method);
  if (found === undefined) throw new Error(`no call recorded for ${ns}/${method}`);
  return found.args;
}

describe("gallery api · wire 形状（逐端点）", () => {
  it("gallery/list 与 gallery/query：单参 options 包裹；解析归一（relPath 反斜杠→/、sourceRef 摘录、跳过坏条目）", async () => {
    const mock = createMockKernel();
    mock.handle("gallery", "list", () =>
      jv({ items: [rawAsset(), { id: "" }, "junk"], total: 3, offset: 0, limit: 100 })
    );
    mock.handle("gallery", "query", () =>
      jv({
        items: [
          rawAsset({
            id: "asset-2",
            source: "import",
            sourceRef: null,
            caption: "一只猫",
            captionModel: "vision/m",
          }),
        ],
        total: 1,
        offset: 0,
        limit: 50,
      })
    );
    const res = await api.listAssets(mock.client);
    expect(lastCall(mock, "gallery", "list")).toEqual({ options: {} });
    expect(res.total).toBe(3);
    expect(res.items.map((a) => a.id)).toEqual(["asset-1"]);
    const asset = res.items[0];
    expect(asset?.relPath).toBe("media/gallery/orig/ab/asset-1.png");
    expect(asset?.sourceRef).toEqual({
      prompt: "cat",
      negative: null,
      model: "sd-xl",
      sampler: null,
      size: null,
      steps: 20,
      cfg: 7,
      seed: 42,
      sessionId: null,
    });
    expect(asset?.favorite).toBe(false);
    expect(asset?.legacy).toBe(false);

    const q = await api.queryAssets(mock.client, { q: "猫", favorite: true, limit: 50 });
    expect(lastCall(mock, "gallery", "query")).toEqual({
      options: { q: "猫", favorite: true, limit: 50 },
    });
    expect(q.items[0]).toMatchObject({
      id: "asset-2",
      source: "import",
      sourceRef: null,
      caption: "一只猫",
      captionModel: "vision/m",
    });
  });

  it("gallery/get|update|setFavorite：{id} / {id, patch} / {id, favorite}", async () => {
    const mock = createMockKernel();
    mock.handle("gallery", "get", (args) => (args["id"] === "missing" ? jv(null) : jv(rawAsset())));
    mock.handle("gallery", "update", (args) =>
      jv(rawAsset({ ...(args["patch"] as Record<string, unknown>) }))
    );
    mock.handle("gallery", "setFavorite", (args) =>
      jv(rawAsset({ favorite: args["favorite"] === true }))
    );
    const got = await api.getAsset(mock.client, "asset-1");
    expect(lastCall(mock, "gallery", "get")).toEqual({ id: "asset-1" });
    expect(got?.id).toBe("asset-1");
    expect(await api.getAsset(mock.client, "missing")).toBeNull();

    const updated = await api.updateAsset(mock.client, "asset-1", {
      caption: "新描述",
      tags: ["猫", "可爱"],
    });
    expect(lastCall(mock, "gallery", "update")).toEqual({
      id: "asset-1",
      patch: { caption: "新描述", tags: ["猫", "可爱"] },
    });
    expect(updated).toMatchObject({ caption: "新描述", tags: ["猫", "可爱"] });

    const fav = await api.setFavorite(mock.client, "asset-1", true);
    expect(lastCall(mock, "gallery", "setFavorite")).toEqual({ id: "asset-1", favorite: true });
    expect(fav.favorite).toBe(true);
  });

  it("gallery/addTags|removeTags|listTags：{ids, tags} 与零参 {}", async () => {
    const mock = createMockKernel();
    mock.handle("gallery", "addTags", () => jv({ updated: 2, ids: ["a", "b"] }));
    mock.handle("gallery", "removeTags", () => jv({ updated: 1, ids: ["a"] }));
    mock.handle("gallery", "listTags", () =>
      jv([{ tag: "猫", count: 3 }, { tag: "", count: 1 }, "junk"])
    );
    expect(await api.addTags(mock.client, ["a", "b"], ["猫", "可爱"])).toEqual({
      count: 2,
      ids: ["a", "b"],
    });
    expect(lastCall(mock, "gallery", "addTags")).toEqual({ ids: ["a", "b"], tags: ["猫", "可爱"] });
    expect(await api.removeTags(mock.client, ["a"], ["猫"])).toEqual({ count: 1, ids: ["a"] });
    expect(lastCall(mock, "gallery", "removeTags")).toEqual({ ids: ["a"], tags: ["猫"] });
    expect(await api.listTags(mock.client)).toEqual([{ tag: "猫", count: 3 }]);
    expect(lastCall(mock, "gallery", "listTags")).toEqual({});
  });

  it("相册：listAlbums {} / createAlbum {name, options} / renameAlbum {id, name} / deleteAlbum {id} / addToAlbum|removeFromAlbum {albumId, assetIds}", async () => {
    const mock = createMockKernel();
    const album = {
      id: "alb-1",
      name: "风景集",
      coverAssetId: null,
      order: 1,
      createdAt: "2027-01-01T00:00:00.000Z",
      count: 2,
    };
    mock.handle("gallery", "listAlbums", () => jv([album, { id: "" }]));
    mock.handle("gallery", "createAlbum", (args) =>
      jv({
        id: "alb-new",
        name: (args["name"] as string) ?? "",
        coverAssetId: null,
        order: 2,
        createdAt: "2027-01-02T00:00:00.000Z",
      })
    );
    mock.handle("gallery", "renameAlbum", (args) =>
      jv({ ...album, name: (args["name"] as string) ?? "" })
    );
    mock.handle("gallery", "deleteAlbum", () =>
      jv({ id: "alb-1", deleted: true, updatedAssets: 3 })
    );
    mock.handle("gallery", "addToAlbum", () => jv({ albumId: "alb-1", updated: 2, count: 4 }));
    mock.handle("gallery", "removeFromAlbum", () => jv({ albumId: "alb-1", updated: 1, count: 1 }));

    expect(await api.listAlbums(mock.client)).toEqual([{ ...album }]);
    expect(lastCall(mock, "gallery", "listAlbums")).toEqual({});
    const created = await api.createAlbum(mock.client, "新相册");
    expect(lastCall(mock, "gallery", "createAlbum")).toEqual({ name: "新相册", options: {} });
    expect(created).toMatchObject({ id: "alb-new", name: "新相册", count: 0 });
    const renamed = await api.renameAlbum(mock.client, "alb-1", "改名");
    expect(lastCall(mock, "gallery", "renameAlbum")).toEqual({ id: "alb-1", name: "改名" });
    expect(renamed.name).toBe("改名");
    expect(await api.deleteAlbum(mock.client, "alb-1")).toEqual({
      id: "alb-1",
      deleted: true,
      updatedAssets: 3,
    });
    expect(lastCall(mock, "gallery", "deleteAlbum")).toEqual({ id: "alb-1" });
    expect(await api.addToAlbum(mock.client, "alb-1", ["a", "b"])).toEqual({
      albumId: "alb-1",
      updated: 2,
      count: 4,
    });
    expect(lastCall(mock, "gallery", "addToAlbum")).toEqual({
      albumId: "alb-1",
      assetIds: ["a", "b"],
    });
    expect(await api.removeFromAlbum(mock.client, "alb-1", ["a"])).toEqual({
      albumId: "alb-1",
      updated: 1,
      count: 1,
    });
    expect(lastCall(mock, "gallery", "removeFromAlbum")).toEqual({
      albumId: "alb-1",
      assetIds: ["a"],
    });
  });

  it("回收站与删除：deleteAssets {ids} / listTrash {} / restoreAssets {ids} / purgeTrash {ids}（清空传 null）", async () => {
    const mock = createMockKernel();
    mock.handle("gallery", "deleteAssets", () => jv({ trashed: 2, ids: ["a", "b"] }));
    mock.handle("gallery", "listTrash", () =>
      jv([
        { assetId: "a", deletedAt: "2027-01-05T00:00:00.000Z", asset: rawAsset({ id: "a" }) },
        { assetId: "" },
        "junk",
      ])
    );
    mock.handle("gallery", "restoreAssets", () => jv({ restored: 1, ids: ["a"] }));
    mock.handle("gallery", "purgeTrash", (args) =>
      jv({
        purged: args["ids"] === null ? 2 : Array.isArray(args["ids"]) ? args["ids"].length : 0,
        ids: [],
      })
    );
    expect(await api.deleteAssets(mock.client, ["a", "b"])).toEqual({ count: 2, ids: ["a", "b"] });
    expect(lastCall(mock, "gallery", "deleteAssets")).toEqual({ ids: ["a", "b"] });
    const trash = await api.listTrash(mock.client);
    expect(lastCall(mock, "gallery", "listTrash")).toEqual({});
    expect(trash.map((t) => t.assetId)).toEqual(["a"]);
    expect(trash[0]?.asset?.id).toBe("a");
    expect(await api.restoreAssets(mock.client, ["a"])).toEqual({ count: 1, ids: ["a"] });
    expect(lastCall(mock, "gallery", "restoreAssets")).toEqual({ ids: ["a"] });
    expect(await api.purgeTrash(mock.client, ["a"])).toEqual({ count: 1, ids: [] });
    expect(lastCall(mock, "gallery", "purgeTrash")).toEqual({ ids: ["a"] });
    expect(await api.purgeTrash(mock.client, null)).toEqual({ count: 2, ids: [] });
    expect(lastCall(mock, "gallery", "purgeTrash")).toEqual({ ids: null });
  });

  it("gallery/caption：{ids, options} → {updated, failed, results}（容错解析）", async () => {
    const mock = createMockKernel();
    mock.handle("gallery", "caption", () =>
      jv({
        updated: 1,
        failed: 1,
        results: [
          { id: "a", ok: true, caption: "一只猫", tags: ["猫", "可爱"], captionModel: "vision/m" },
          { id: "b", ok: false, code: "gallery/file-not-found", error: "missing" },
          { id: "" },
        ],
      })
    );
    const res = await api.captionAssets(mock.client, ["a", "b"], { mode: "tags" });
    expect(lastCall(mock, "gallery", "caption")).toEqual({
      ids: ["a", "b"],
      options: { mode: "tags" },
    });
    expect(res).toEqual({
      updated: 1,
      failed: 1,
      results: [
        {
          id: "a",
          ok: true,
          caption: "一只猫",
          tags: ["猫", "可爱"],
          captionModel: "vision/m",
          code: null,
          error: null,
        },
        {
          id: "b",
          ok: false,
          caption: null,
          tags: [],
          captionModel: null,
          code: "gallery/file-not-found",
          error: "missing",
        },
      ],
    });
  });

  it("gallery/ingest：{request} → {assetId, deduped}", async () => {
    const mock = createMockKernel();
    mock.handle("gallery", "ingest", (args) =>
      jv({
        asset: rawAsset({ id: `ing-${(args["request"] as { path?: string }).path?.length ?? 0}` }),
        deduped: true,
      })
    );
    const res = await api.ingestFile(mock.client, { path: "C:/tmp/cat.png" });
    expect(lastCall(mock, "gallery", "ingest")).toEqual({ request: { path: "C:/tmp/cat.png" } });
    expect(res).toEqual({ assetId: `ing-${"C:/tmp/cat.png".length}`, deduped: true });
  });

  it("坏响应 → gallery/bad-response（list / listAlbums / listTags / listTrash / ingest / update）", async () => {
    const mock = createMockKernel();
    mock.handle("gallery", "list", () => jv({ nope: true }));
    await expect(api.listAssets(mock.client)).rejects.toMatchObject({
      code: "gallery/bad-response",
    });
    mock.handle("gallery", "listAlbums", () => jv({ albums: [] }));
    await expect(api.listAlbums(mock.client)).rejects.toMatchObject({
      code: "gallery/bad-response",
    });
    mock.handle("gallery", "listTags", () => jv(null));
    await expect(api.listTags(mock.client)).rejects.toMatchObject({ code: "gallery/bad-response" });
    mock.handle("gallery", "listTrash", () => jv({}));
    await expect(api.listTrash(mock.client)).rejects.toMatchObject({
      code: "gallery/bad-response",
    });
    mock.handle("gallery", "ingest", () => jv({ deduped: false }));
    await expect(api.ingestFile(mock.client, { path: "x" })).rejects.toMatchObject({
      code: "gallery/bad-response",
    });
    mock.handle("gallery", "update", () => jv({}));
    await expect(api.updateAsset(mock.client, "a", { favorite: true })).rejects.toMatchObject({
      code: "gallery/bad-response",
    });
    expect(api.isAssetSource("draw")).toBe(true);
    expect(api.isAssetSource("nope")).toBe(false);
    expect(api.toGalleryError(new Error("boom"))).toEqual({ code: "", message: "boom" });
  });
});
