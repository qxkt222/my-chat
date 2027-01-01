// panels/gallery/api.ts — 图库面板的内核调用面（W9-B）：`gallery` ns（W6-E kernel-gallery）。
// 只经 PanelProps.kernel（rpc）；不直读域文件、不 fetch('/api')、不 invoke。
// ★ wire 契约（W7 P0 教训）：args 顶层键必须与 docs/kernel-namespaces.md §5 gallery 表的 wire args 完全一致——
//   单参 `options`/`request` 方法包一层 `{ options }` / `{ request }`；`gallery/update` 传 `{ id, patch }`；
//   `gallery/addTags` 传 `{ ids, tags }`；`gallery/addToAlbum` 传 `{ albumId, assetIds }`；零参方法传 `{}`。
//   响应一律防御式归一，坏响应给出结构化错误码（gallery/bad-response）。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import type {
  Album,
  AssetListOptions,
  AssetPatch,
  AssetSource,
  AssetSourceRef,
  CaptionItemResult,
  CaptionOptions,
  CaptionResult,
  GalleryAsset,
  GalleryErrorInfo,
  IngestRequest,
  IngestResult,
  TagCount,
  TrashEntry,
} from "./types";

const BAD_RESPONSE = "gallery/bad-response";

/** 面板侧结构化错误（code 为内核业务码或 gallery/bad-response）。 */
export class GalleryPanelError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GalleryPanelError";
    this.code = code;
  }
}

/** 任意抛出物 → {code, message}（DSH 风格错误带 code 字符串）。 */
export function toGalleryError(err: unknown): GalleryErrorInfo {
  if (err instanceof GalleryPanelError) return { code: err.code, message: err.message };
  if (err instanceof Error) {
    const rec = err as unknown as { code?: unknown };
    const code = typeof rec.code === "string" ? rec.code : "";
    return { code, message: err.message };
  }
  if (typeof err === "object" && err !== null) {
    const rec = err as { code?: unknown; message?: unknown };
    return {
      code: typeof rec.code === "string" ? rec.code : "",
      message: typeof rec.message === "string" ? rec.message : String(err),
    };
  }
  return { code: "", message: err === undefined ? "" : String(err) };
}

// ── wire 实参形状 ──────────────────────────────────────────────────────────

/** 把带可选字段的 DTO 归一为纯 JSON 值（丢 undefined 字段；null 保留）。 */
export function toWireValue(input: object): JsonValue {
  return JSON.parse(JSON.stringify(input)) as JsonValue;
}

/** `gallery/list`、`gallery/query` 等单参 options 方法：`{ options }`。 */
export function optionsArgs(options: object): JsonObject {
  return { options: toWireValue(options) };
}

/** `gallery/get`、`gallery/deleteAlbum` 等单参 id 方法：`{ id }`。 */
export function idArgs(id: string): JsonObject {
  return { id };
}

/** `gallery/ingest` 单参 request 方法：`{ request }`。 */
export function requestArgs(request: object): JsonObject {
  return { request: toWireValue(request) };
}

// ── 归一工具 ───────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function nstr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nnum(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item !== "") out.push(item);
  }
  return out;
}

function normalizeRel(value: unknown): string {
  return str(value).replace(/\\/g, "/").replace(/^\/+/, "");
}

// ── 解析器（纯函数，单测直接覆盖）─────────────────────────────────────────

/** 解析 `sourceRef`（绘图参数摘录）；无可识别字段 → null。 */
export function parseSourceRef(raw: unknown): AssetSourceRef | null {
  if (!isRecord(raw)) return null;
  const ref: AssetSourceRef = {
    prompt: nstr(raw.prompt),
    negative: nstr(raw.negative),
    model: nstr(raw.model),
    sampler: nstr(raw.sampler),
    size: nstr(raw.size),
    steps: nnum(raw.steps),
    cfg: nnum(raw.cfg),
    seed: nnum(raw.seed),
    sessionId: nstr(raw.sessionId),
  };
  const empty =
    ref.prompt === null &&
    ref.negative === null &&
    ref.model === null &&
    ref.sampler === null &&
    ref.size === null &&
    ref.steps === null &&
    ref.cfg === null &&
    ref.seed === null &&
    ref.sessionId === null;
  return empty ? null : ref;
}

/** 解析单个 Asset（缺 id → null）。 */
export function parseAsset(raw: unknown): GalleryAsset | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  if (id === "") return null;
  return {
    id,
    sha256: str(raw.sha256),
    relPath: normalizeRel(raw.relPath),
    thumbPath: normalizeRel(raw.thumbPath),
    kind: raw.kind === "gif" ? "gif" : "image",
    width: num(raw.width),
    height: num(raw.height),
    mime: str(raw.mime),
    sizeBytes: num(raw.sizeBytes),
    createdAt: str(raw.createdAt),
    addedAt: str(raw.addedAt),
    source: str(raw.source, "import") || "import",
    sourceRef: parseSourceRef(raw.sourceRef),
    favorite: raw.favorite === true,
    albums: strArray(raw.albums),
    tags: strArray(raw.tags),
    caption: nstr(raw.caption),
    captionModel: nstr(raw.captionModel),
    legacy: raw.legacy === true,
  };
}

/** 解析 `gallery/list|query` → `{ items, total, offset, limit }`（跳过坏条目）。 */
export function parseAssetList(value: unknown): {
  items: GalleryAsset[];
  total: number;
  offset: number;
  limit: number;
} {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    throw new GalleryPanelError(BAD_RESPONSE, "gallery/list 返回格式异常（缺少 items）");
  }
  const items: GalleryAsset[] = [];
  for (const raw of value.items) {
    const asset = parseAsset(raw);
    if (asset !== null) items.push(asset);
  }
  return {
    items,
    total: num(value.total, items.length),
    offset: num(value.offset),
    limit: num(value.limit, items.length),
  };
}

/** 解析 `gallery/get`：`Asset | null`。 */
export function parseAssetOrNull(value: unknown): GalleryAsset | null {
  return parseAsset(value);
}

/** 解析 `gallery/listTags` → `[{tag, count}]`（kernel 直接返回数组）。 */
export function parseTags(value: unknown): TagCount[] {
  if (!Array.isArray(value))
    throw new GalleryPanelError(BAD_RESPONSE, "gallery/listTags 返回格式异常");
  const out: TagCount[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const tag = str(raw.tag);
    if (tag === "") continue;
    out.push({ tag, count: num(raw.count) });
  }
  return out;
}

function parseAlbum(raw: unknown): Album | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  if (id === "") return null;
  return {
    id,
    name: str(raw.name, id) || id,
    coverAssetId: nstr(raw.coverAssetId),
    order: num(raw.order),
    createdAt: str(raw.createdAt),
    count: num(raw.count),
  };
}

/** 解析 `gallery/listAlbums` → `(Album & {count})[]`（kernel 直接返回数组）。 */
export function parseAlbums(value: unknown): Album[] {
  if (!Array.isArray(value))
    throw new GalleryPanelError(BAD_RESPONSE, "gallery/listAlbums 返回格式异常");
  const out: Album[] = [];
  for (const raw of value) {
    const album = parseAlbum(raw);
    if (album !== null) out.push(album);
  }
  return out;
}

/** 解析 `gallery/createAlbum|renameAlbum` 的单相册返回。 */
export function parseAlbumOne(value: unknown): Album {
  const album = parseAlbum(value);
  if (album === null) throw new GalleryPanelError(BAD_RESPONSE, "gallery 返回的相册无效");
  return album;
}

/** 解析 `gallery/listTrash` → `[{assetId, deletedAt, asset}]`（kernel 直接返回数组）。 */
export function parseTrash(value: unknown): TrashEntry[] {
  if (!Array.isArray(value))
    throw new GalleryPanelError(BAD_RESPONSE, "gallery/listTrash 返回格式异常");
  const out: TrashEntry[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const assetId = str(raw.assetId);
    if (assetId === "") continue;
    out.push({
      assetId,
      deletedAt: str(raw.deletedAt),
      asset: parseAsset(raw.asset),
    });
  }
  return out;
}

/** 解析 `{updated, ids}`（addTags/removeTags/deleteAssets/restoreAssets/purgeTrash 同形）。 */
export function parseCountIds(value: unknown, what: string): { count: number; ids: string[] } {
  if (!isRecord(value)) throw new GalleryPanelError(BAD_RESPONSE, `${what} 返回格式异常`);
  const count =
    typeof value.updated === "number"
      ? value.updated
      : typeof value.trashed === "number"
        ? value.trashed
        : typeof value.restored === "number"
          ? value.restored
          : typeof value.purged === "number"
            ? value.purged
            : num(value.count);
  return { count, ids: strArray(value.ids) };
}

function parseCaptionItem(raw: unknown): CaptionItemResult | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  if (id === "") return null;
  return {
    id,
    ok: raw.ok === true,
    caption: nstr(raw.caption),
    tags: strArray(raw.tags),
    captionModel: nstr(raw.captionModel),
    code: nstr(raw.code),
    error: nstr(raw.error),
  };
}

/** 解析 `gallery/caption` → `{updated, failed, results}`。 */
export function parseCaptionResult(value: unknown): CaptionResult {
  if (!isRecord(value)) throw new GalleryPanelError(BAD_RESPONSE, "gallery/caption 返回格式异常");
  const results: CaptionItemResult[] = [];
  if (Array.isArray(value.results)) {
    for (const raw of value.results) {
      const item = parseCaptionItem(raw);
      if (item !== null) results.push(item);
    }
  }
  return { updated: num(value.updated), failed: num(value.failed), results };
}

/** 解析 `gallery/ingest` → `{assetId, deduped}`。 */
export function parseIngestResult(value: unknown): IngestResult {
  if (!isRecord(value) || !isRecord(value.asset) || str(value.asset.id) === "") {
    throw new GalleryPanelError(BAD_RESPONSE, "gallery/ingest 返回格式异常");
  }
  return { assetId: str(value.asset.id), deduped: value.deduped === true };
}

// ── 内核调用 ─────────────────────────────────────────────────────────────

/** `gallery/list`。wire args：`['options']` → `{ options }`。 */
export async function listAssets(
  kernel: KernelClient,
  options: AssetListOptions = {}
): Promise<{ items: GalleryAsset[]; total: number; offset: number; limit: number }> {
  return parseAssetList(await kernel.rpc<JsonValue>("gallery", "list", optionsArgs(options)));
}

/** `gallery/query`（与 list 同参；搜索走它）。wire args：`['options']` → `{ options }`。 */
export async function queryAssets(
  kernel: KernelClient,
  options: AssetListOptions = {}
): Promise<{ items: GalleryAsset[]; total: number; offset: number; limit: number }> {
  return parseAssetList(await kernel.rpc<JsonValue>("gallery", "query", optionsArgs(options)));
}

/** `gallery/get`。wire args：`['id']` → `{ id }`。 */
export async function getAsset(kernel: KernelClient, id: string): Promise<GalleryAsset | null> {
  return parseAssetOrNull(await kernel.rpc<JsonValue>("gallery", "get", idArgs(id)));
}

/** `gallery/update`。wire args：`['id','patch']` → `{ id, patch }`。 */
export async function updateAsset(
  kernel: KernelClient,
  id: string,
  patch: AssetPatch
): Promise<GalleryAsset> {
  const value = await kernel.rpc<JsonValue>("gallery", "update", { id, patch: toWireValue(patch) });
  const asset = parseAsset(value);
  if (asset === null) throw new GalleryPanelError(BAD_RESPONSE, "gallery/update 返回格式异常");
  return asset;
}

/** `gallery/setFavorite`。wire args：`['id','favorite']` → `{ id, favorite }`。 */
export async function setFavorite(
  kernel: KernelClient,
  id: string,
  favorite: boolean
): Promise<GalleryAsset> {
  const value = await kernel.rpc<JsonValue>("gallery", "setFavorite", { id, favorite });
  const asset = parseAsset(value);
  if (asset === null) throw new GalleryPanelError(BAD_RESPONSE, "gallery/setFavorite 返回格式异常");
  return asset;
}

/** `gallery/addTags`。wire args：`['ids','tags']` → `{ ids, tags }`。 */
export async function addTags(
  kernel: KernelClient,
  ids: string[],
  tags: string[]
): Promise<{ count: number; ids: string[] }> {
  return parseCountIds(
    await kernel.rpc<JsonValue>("gallery", "addTags", { ids, tags }),
    "gallery/addTags"
  );
}

/** `gallery/removeTags`。wire args：`['ids','tags']` → `{ ids, tags }`。 */
export async function removeTags(
  kernel: KernelClient,
  ids: string[],
  tags: string[]
): Promise<{ count: number; ids: string[] }> {
  return parseCountIds(
    await kernel.rpc<JsonValue>("gallery", "removeTags", { ids, tags }),
    "gallery/removeTags"
  );
}

/** `gallery/listTags` → `[{tag, count}]`。wire args：`[]` → `{}`。 */
export async function listTags(kernel: KernelClient): Promise<TagCount[]> {
  return parseTags(await kernel.rpc<JsonValue>("gallery", "listTags", {}));
}

/** `gallery/listAlbums` → `(Album & {count})[]`。wire args：`[]` → `{}`。 */
export async function listAlbums(kernel: KernelClient): Promise<Album[]> {
  return parseAlbums(await kernel.rpc<JsonValue>("gallery", "listAlbums", {}));
}

/** `gallery/createAlbum`。wire args：`['name','options']` → `{ name, options }`。 */
export async function createAlbum(
  kernel: KernelClient,
  name: string,
  options: { order?: number } = {}
): Promise<Album> {
  return parseAlbumOne(
    await kernel.rpc<JsonValue>("gallery", "createAlbum", { name, options: toWireValue(options) })
  );
}

/** `gallery/renameAlbum`。wire args：`['id','name']` → `{ id, name }`。 */
export async function renameAlbum(kernel: KernelClient, id: string, name: string): Promise<Album> {
  return parseAlbumOne(await kernel.rpc<JsonValue>("gallery", "renameAlbum", { id, name }));
}

/** `gallery/deleteAlbum`。wire args：`['id']` → `{ id }`。 */
export async function deleteAlbum(
  kernel: KernelClient,
  id: string
): Promise<{ id: string; deleted: boolean; updatedAssets: number }> {
  const value = await kernel.rpc<JsonValue>("gallery", "deleteAlbum", idArgs(id));
  if (!isRecord(value))
    throw new GalleryPanelError(BAD_RESPONSE, "gallery/deleteAlbum 返回格式异常");
  return {
    id: str(value.id, id),
    deleted: value.deleted === true,
    updatedAssets: num(value.updatedAssets),
  };
}

/** `gallery/addToAlbum`。wire args：`['albumId','assetIds']` → `{ albumId, assetIds }`。 */
export async function addToAlbum(
  kernel: KernelClient,
  albumId: string,
  assetIds: string[]
): Promise<{ albumId: string; updated: number; count: number }> {
  const value = await kernel.rpc<JsonValue>("gallery", "addToAlbum", { albumId, assetIds });
  if (!isRecord(value))
    throw new GalleryPanelError(BAD_RESPONSE, "gallery/addToAlbum 返回格式异常");
  return {
    albumId: str(value.albumId, albumId),
    updated: num(value.updated),
    count: num(value.count),
  };
}

/** `gallery/removeFromAlbum`。wire args：`['albumId','assetIds']` → `{ albumId, assetIds }`。 */
export async function removeFromAlbum(
  kernel: KernelClient,
  albumId: string,
  assetIds: string[]
): Promise<{ albumId: string; updated: number; count: number }> {
  const value = await kernel.rpc<JsonValue>("gallery", "removeFromAlbum", { albumId, assetIds });
  if (!isRecord(value))
    throw new GalleryPanelError(BAD_RESPONSE, "gallery/removeFromAlbum 返回格式异常");
  return {
    albumId: str(value.albumId, albumId),
    updated: num(value.updated),
    count: num(value.count),
  };
}

/** `gallery/deleteAssets`（移入回收站，可恢复）。wire args：`['ids']` → `{ ids }`。 */
export async function deleteAssets(
  kernel: KernelClient,
  ids: string[]
): Promise<{ count: number; ids: string[] }> {
  return parseCountIds(
    await kernel.rpc<JsonValue>("gallery", "deleteAssets", { ids }),
    "gallery/deleteAssets"
  );
}

/** `gallery/listTrash` → `[{assetId, deletedAt, asset}]`。wire args：`[]` → `{}`。 */
export async function listTrash(kernel: KernelClient): Promise<TrashEntry[]> {
  return parseTrash(await kernel.rpc<JsonValue>("gallery", "listTrash", {}));
}

/** `gallery/restoreAssets`。wire args：`['ids']` → `{ ids }`。 */
export async function restoreAssets(
  kernel: KernelClient,
  ids: string[]
): Promise<{ count: number; ids: string[] }> {
  return parseCountIds(
    await kernel.rpc<JsonValue>("gallery", "restoreAssets", { ids }),
    "gallery/restoreAssets"
  );
}

/** `gallery/purgeTrash`（永久删除；ids=null = 清空回收站）。wire args：`['ids']` → `{ ids }`。 */
export async function purgeTrash(
  kernel: KernelClient,
  ids: string[] | null
): Promise<{ count: number; ids: string[] }> {
  return parseCountIds(
    await kernel.rpc<JsonValue>("gallery", "purgeTrash", { ids }),
    "gallery/purgeTrash"
  );
}

/** `gallery/caption`（AI 打标/描述）。wire args：`['ids','options']` → `{ ids, options }`。 */
export async function captionAssets(
  kernel: KernelClient,
  ids: string[],
  options: CaptionOptions = {}
): Promise<CaptionResult> {
  return parseCaptionResult(
    await kernel.rpc<JsonValue>("gallery", "caption", { ids, options: toWireValue(options) })
  );
}

/** `gallery/ingest`（导入图片：`request={path}` 等）。wire args：`['request']` → `{ request }`。 */
export async function ingestFile(
  kernel: KernelClient,
  request: IngestRequest
): Promise<IngestResult> {
  return parseIngestResult(await kernel.rpc<JsonValue>("gallery", "ingest", requestArgs(request)));
}

/** 来源 id 是否合法（ASSET_SOURCES）。 */
export function isAssetSource(value: unknown): value is AssetSource {
  return value === "draw" || value === "import" || value === "screenshot" || value === "avatar";
}
