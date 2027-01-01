// panels/gallery/logic.ts — 图库面板的纯函数（W9-B）：mcmedia 缩略图/大图 URL、视图→查询参数、
// 时间线按日分组、等高网格窗口化计算、灯箱「再来一张」draw 深链、标签解析、错误码文案。无 React、无 I/O。

import type { Album, AssetListOptions, AssetSource, GalleryAsset, GalleryErrorInfo } from "./types";

export type GalleryT = (key: string, vars?: Record<string, string | number>) => string;

// ── 媒体 URL（不发明协议；与 src/panels/draw/logic.ts 的 mediaUrl 同形态）────────
// WebView2 下自定义协议 `mcmedia://` 的实际可达形态 = `http://mcmedia.localhost/files/<rel>`
// （Rust protocol.rs 只放行 `media/**` 与 `generated/**`；CSP 已放行该源）。绝对路径/空段/`..`/反斜杠逃逸拒绝。

export const MCMEDIA_HTTP_ORIGIN = "http://mcmedia.localhost";

export function mediaUrl(relPath: string | null | undefined): string | null {
  if (typeof relPath !== "string") return null;
  const cleaned = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (cleaned === "") return null;
  const segments = cleaned.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  const top = segments[0];
  if (top !== "media" && top !== "generated") return null;
  if (segments.length < 2) return null;
  return `${MCMEDIA_HTTP_ORIGIN}/files/${segments.map(encodeURIComponent).join("/")}`;
}

/** 网格缩略图 URL：优先 thumbPath，其次原图 relPath；都非法 → null（渲染占位）。 */
export function assetThumbUrl(asset: Pick<GalleryAsset, "thumbPath" | "relPath">): string | null {
  const thumb = mediaUrl(asset.thumbPath);
  if (thumb !== null) return thumb;
  return mediaUrl(asset.relPath);
}

/** 灯箱大图 URL：优先原图 relPath，其次缩略图。 */
export function assetFullUrl(asset: Pick<GalleryAsset, "thumbPath" | "relPath">): string | null {
  const full = mediaUrl(asset.relPath);
  if (full !== null) return full;
  return mediaUrl(asset.thumbPath);
}

// ── 视图 / 查询 ─────────────────────────────────────────────────────────────

export type GalleryView =
  | { kind: "timeline" }
  | { kind: "favorites" }
  | { kind: "album"; albumId: string }
  | { kind: "source"; source: AssetSource }
  | { kind: "trash" };

export const DEFAULT_VIEW: GalleryView = { kind: "timeline" };

export function galleryViewEquals(a: GalleryView, b: GalleryView): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "album" && b.kind === "album") return a.albumId === b.albumId;
  if (a.kind === "source" && b.kind === "source") return a.source === b.source;
  return true;
}

/** 视图的稳定键（作为 effect 依赖 / 列表 key）。 */
export function viewKey(view: GalleryView): string {
  switch (view.kind) {
    case "timeline":
      return "timeline";
    case "favorites":
      return "favorites";
    case "album":
      return `album:${view.albumId}`;
    case "source":
      return `source:${view.source}`;
    case "trash":
      return "trash";
  }
}

export type AssetSort = "createdAt" | "addedAt" | "sizeBytes";
export const ASSET_SORTS: readonly AssetSort[] = ["createdAt", "addedAt", "sizeBytes"];

export function isAssetSort(value: unknown): value is AssetSort {
  return value === "createdAt" || value === "addedAt" || value === "sizeBytes";
}

export interface AssetQueryInput {
  q: string;
  sort: AssetSort;
  limit: number;
  offset: number;
}

/** 视图 + 搜索/排序/分页 → `gallery/list|query` 的 options（回收站视图不适用）。 */
export function buildListOptions(view: GalleryView, input: AssetQueryInput): AssetListOptions {
  const options: AssetListOptions = {
    sort: input.sort,
    order: "desc",
    limit: input.limit,
    offset: input.offset,
    includeLegacy: true,
  };
  if (input.q.trim() !== "") options.q = input.q.trim();
  switch (view.kind) {
    case "timeline":
    case "trash":
      break;
    case "favorites":
      options.favorite = true;
      break;
    case "album":
      options.albumId = view.albumId;
      break;
    case "source":
      options.source = view.source;
      break;
  }
  return options;
}

// ── 时间线按日分组 ──────────────────────────────────────────────────────────

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseInstant(value: string | null | undefined): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export interface DateGroup {
  /** 本地日期 `YYYY-MM-DD`，或 "unknown"（时间无法解析）。 */
  key: string;
  label: string;
  items: GalleryAsset[];
}

export function dateLabelKey(key: string, todayKey: string, yesterdayKey: string): string {
  if (key === "unknown") return "panels.gallery.date.unknown";
  if (key === todayKey) return "panels.gallery.date.today";
  if (key === yesterdayKey) return "panels.gallery.date.yesterday";
  return "panels.gallery.date.day";
}

/** 资产时间（createdAt 优先，其次 addedAt）→ 本地日 key / 毫秒。 */
export function assetTime(asset: Pick<GalleryAsset, "createdAt" | "addedAt">): number | null {
  const created = parseInstant(asset.createdAt);
  if (created !== null) return created;
  return parseInstant(asset.addedAt);
}

/** 按本地日分组（新日期在前；无法解析时间的归 "unknown" 置末；组内保持入参顺序）。 */
export function groupAssetsByDate(
  assets: readonly GalleryAsset[],
  now: Date,
  t: GalleryT
): DateGroup[] {
  const todayKey = localDateKey(now);
  const yesterdayKey = localDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const buckets = new Map<string, GalleryAsset[]>();
  for (const asset of assets) {
    const ms = assetTime(asset);
    const key = ms === null ? "unknown" : localDateKey(new Date(ms));
    const list = buckets.get(key) ?? [];
    list.push(asset);
    buckets.set(key, list);
  }
  const keys = [...buckets.keys()].sort((a, b) => {
    if (a === "unknown") return 1;
    if (b === "unknown") return -1;
    return a < b ? 1 : a > b ? -1 : 0;
  });
  return keys.map((key) => ({
    key,
    label: t(dateLabelKey(key, todayKey, yesterdayKey), { date: key }),
    items: buckets.get(key) ?? [],
  }));
}

// ── 等高网格窗口化 ──────────────────────────────────────────────────────────

export const GRID_MIN_CELL = 168;
export const GRID_FALLBACK_COLUMNS = 4;
export const GRID_FALLBACK_ROW_HEIGHT = 220;
export const GRID_FALLBACK_VIEWPORT_HEIGHT = 480;

export interface GridLayout {
  columns: number;
  rowHeight: number;
}

/** 由容器像素宽高推出列数/行高（jsdom 量不到 → 回退 4 列 × 220px）。 */
export function layoutGrid(
  containerWidth: number,
  containerHeight: number
): GridLayout & { viewportHeight: number } {
  const width = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 0;
  const height =
    Number.isFinite(containerHeight) && containerHeight > 0
      ? containerHeight
      : GRID_FALLBACK_VIEWPORT_HEIGHT;
  if (width <= 0) {
    return {
      columns: GRID_FALLBACK_COLUMNS,
      rowHeight: GRID_FALLBACK_ROW_HEIGHT,
      viewportHeight: height,
    };
  }
  const columns = Math.max(2, Math.min(8, Math.floor(width / GRID_MIN_CELL)));
  const rowHeight = Math.max(140, Math.min(340, Math.round(width / columns) + 44));
  return { columns, rowHeight, viewportHeight: height };
}

export interface GridWindow {
  startRow: number;
  endRow: number;
  startIndex: number;
  endIndex: number;
  topSpacer: number;
  bottomSpacer: number;
  totalRows: number;
}

/** 固定行高网格的可视窗口（闭开区间 [startIndex, endIndex) 与上下占位高度）。 */
export function computeGridWindow(input: {
  count: number;
  columns: number;
  rowHeight: number;
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
}): GridWindow {
  const columns = Math.max(1, Math.floor(input.columns));
  const rowHeight = input.rowHeight > 0 ? input.rowHeight : GRID_FALLBACK_ROW_HEIGHT;
  const overscan = Math.max(0, input.overscan ?? 2);
  const count = Math.max(0, Math.floor(input.count));
  const totalRows = Math.ceil(count / columns);
  if (count === 0) {
    return {
      startRow: 0,
      endRow: 0,
      startIndex: 0,
      endIndex: 0,
      topSpacer: 0,
      bottomSpacer: 0,
      totalRows: 0,
    };
  }
  const total = totalRows * rowHeight;
  const viewport = Math.max(1, input.viewportHeight);
  const top = Math.max(0, Math.min(input.scrollTop, Math.max(0, total - viewport)));
  const firstVisibleRow = Math.floor(top / rowHeight);
  const lastVisibleRow = Math.ceil((top + viewport) / rowHeight);
  const startRow = Math.max(0, Math.min(totalRows, firstVisibleRow - overscan));
  const endRow = Math.max(startRow, Math.min(totalRows, lastVisibleRow + overscan));
  return {
    startRow,
    endRow,
    startIndex: startRow * columns,
    endIndex: Math.min(count, endRow * columns),
    topSpacer: startRow * rowHeight,
    bottomSpacer: Math.max(0, (totalRows - endRow) * rowHeight),
    totalRows,
  };
}

/** 时间线分组标题行高（px；与网格行高一起用于行窗口化）。 */
export const HEADER_ROW_HEIGHT = 36;

/** 网格渲染行模型：日期分组标题行 或 一行等高单元格（≤ columns 个资产）。 */
export type GridRow =
  | { kind: "header"; key: string; label: string; count: number }
  | { kind: "cells"; key: string; items: GalleryAsset[] };

/** 资产 → 网格行（grouped=true 时按日期分组插标题行：时间线视图）。 */
export function buildGridRows(
  assets: readonly GalleryAsset[],
  grouped: boolean,
  columns: number,
  now: Date,
  t: GalleryT
): GridRow[] {
  const cols = Math.max(1, Math.floor(columns));
  const rows: GridRow[] = [];
  if (!grouped) {
    for (let i = 0; i < assets.length; i += cols) {
      rows.push({ kind: "cells", key: `row-${i}`, items: assets.slice(i, i + cols) });
    }
    return rows;
  }
  for (const group of groupAssetsByDate(assets, now, t)) {
    rows.push({ kind: "header", key: group.key, label: group.label, count: group.items.length });
    for (let i = 0; i < group.items.length; i += cols) {
      rows.push({ kind: "cells", key: `${group.key}-${i}`, items: group.items.slice(i, i + cols) });
    }
  }
  return rows;
}

export interface RowWindow {
  startRow: number;
  endRow: number;
  topSpacer: number;
  bottomSpacer: number;
}

/** 变高行（标题行 36px + 网格行 rowHeight）的可视窗口：返回 [startRow, endRow) 与上下占位高度。 */
export function computeRowWindow(input: {
  count: number;
  heightAt: (row: number) => number;
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
}): RowWindow {
  const count = Math.max(0, Math.floor(input.count));
  const overscan = Math.max(0, input.overscan ?? 2);
  if (count === 0) return { startRow: 0, endRow: 0, topSpacer: 0, bottomSpacer: 0 };
  const heights: number[] = [];
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    const h = Math.max(1, input.heightAt(i));
    heights.push(h);
    total += h;
  }
  const viewport = Math.max(1, input.viewportHeight);
  const top = Math.max(0, Math.min(input.scrollTop, Math.max(0, total - viewport)));
  const bottom = top + viewport;
  let acc = 0;
  let first = -1;
  let last = 0;
  for (let i = 0; i < count; i += 1) {
    const h = heights[i] ?? 0;
    if (first < 0 && acc + h > top) first = i;
    if (acc < bottom) last = i + 1;
    acc += h;
  }
  if (first < 0) first = count - 1;
  const startRow = Math.max(0, Math.min(count, first - overscan));
  const endRow = Math.max(startRow, Math.min(count, last + overscan));
  let topSpacer = 0;
  for (let i = 0; i < startRow; i += 1) topSpacer += heights[i] ?? 0;
  let bottomSpacer = 0;
  for (let i = endRow; i < count; i += 1) bottomSpacer += heights[i] ?? 0;
  return { startRow, endRow, topSpacer, bottomSpacer };
}

// ── 深链 / 导航 hash ────────────────────────────────────────────────────────

export const GALLERY_HASH = "#/gallery";

/** 灯箱深链：`#/gallery?asset=<id>`（与 draw 面板「在图库中查看」同一形态）。 */
export function assetDeepLink(assetId: string): string {
  return `${GALLERY_HASH}?asset=${encodeURIComponent(assetId)}`;
}

/** 从查询参数读取灯箱资产 id（空 → null）。 */
export function assetParamOf(params: URLSearchParams): string | null {
  const raw = params.get("asset");
  if (raw === null) return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * 「再来一张」→ draw 面板深链：`#/draw?prompt=…&negative=…&size=…&steps=…&cfg=…&seed=…&sampler=…&model=…`
 * （键与 draw/logic.ts applyQueryParams 接受的一致）。无提示词 → null（按钮禁用）。
 */
export function buildDrawQuery(asset: Pick<GalleryAsset, "sourceRef">): string | null {
  const ref = asset.sourceRef;
  if (ref === null || ref.prompt === null || ref.prompt.trim() === "") return null;
  const params = new URLSearchParams();
  params.set("prompt", ref.prompt);
  if (ref.negative !== null && ref.negative.trim() !== "") params.set("negative", ref.negative);
  if (ref.size !== null && ref.size.trim() !== "") params.set("size", ref.size.trim());
  if (ref.steps !== null) params.set("steps", String(ref.steps));
  if (ref.cfg !== null) params.set("cfg", String(ref.cfg));
  if (ref.seed !== null) params.set("seed", String(ref.seed));
  if (ref.sampler !== null && ref.sampler.trim() !== "") params.set("sampler", ref.sampler.trim());
  if (ref.model !== null && ref.model.trim() !== "") params.set("model", ref.model.trim());
  return `#/draw?${params.toString()}`;
}

// ── 展示格式化 ──────────────────────────────────────────────────────────────

export function sourceLabelKey(source: string): string {
  switch (source) {
    case "draw":
      return "panels.gallery.source.draw";
    case "import":
      return "panels.gallery.source.import";
    case "screenshot":
      return "panels.gallery.source.screenshot";
    case "avatar":
      return "panels.gallery.source.avatar";
    default:
      return "panels.gallery.source.unknown";
  }
}

export function captionModeLabelKey(mode: string): string {
  switch (mode) {
    case "caption":
      return "panels.gallery.caption.mode.caption";
    case "tags":
      return "panels.gallery.caption.mode.tags";
    default:
      return "panels.gallery.caption.mode.both";
  }
}

export function sortLabelKey(sort: string): string {
  switch (sort) {
    case "addedAt":
      return "panels.gallery.sort.addedAt";
    case "sizeBytes":
      return "panels.gallery.sort.sizeBytes";
    default:
      return "panels.gallery.sort.createdAt";
  }
}

/** 尺寸文案：`1024 × 1024`（宽高未知 → ""）。 */
export function formatDimensions(width: number, height: number): string {
  if (width <= 0 || height <= 0) return "";
  return `${Math.round(width)} × ${Math.round(height)}`;
}

/** 逗号/顿号/空白分隔的标签文本 → 去重非空标签数组。 */
export function parseTagsInput(raw: string): string[] {
  const out: string[] = [];
  for (const piece of raw.split(/[,，、\n]/)) {
    const tag = piece.trim().slice(0, 64);
    if (tag !== "" && !out.includes(tag)) out.push(tag);
    if (out.length >= 64) break;
  }
  return out;
}

/** ISO → 本地 `YYYY-MM-DD HH:mm`；空/非法 → ""。 */
export function formatDateTime(iso: string | null | undefined): string {
  const ms = parseInstant(iso);
  if (ms === null) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 视图标题（相册视图查相册名；找不到回退通用文案）。 */
export function galleryViewTitle(view: GalleryView, albums: readonly Album[], t: GalleryT): string {
  switch (view.kind) {
    case "timeline":
      return t("panels.gallery.view.timeline");
    case "favorites":
      return t("panels.gallery.view.favorites");
    case "album": {
      const album = albums.find((a) => a.id === view.albumId);
      return album !== undefined ? album.name : t("panels.gallery.view.unknownAlbum");
    }
    case "source":
      return t(sourceLabelKey(view.source));
    case "trash":
      return t("panels.gallery.view.trash");
  }
}

// ── 错误码 → 文案 ───────────────────────────────────────────────────────────

const ERROR_KEYS: Record<string, string> = {
  "gallery/invalid-argument": "panels.gallery.err.invalidArgument",
  "gallery/unsupported-image": "panels.gallery.err.unsupportedImage",
  "gallery/image-too-large": "panels.gallery.err.imageTooLarge",
  "gallery/file-not-found": "panels.gallery.err.fileNotFound",
  "gallery/asset-not-found": "panels.gallery.err.assetNotFound",
  "gallery/album-not-found": "panels.gallery.err.albumNotFound",
  "gallery/trash-not-found": "panels.gallery.err.trashNotFound",
  "gallery/files-root-unavailable": "panels.gallery.err.filesRootUnavailable",
  "gallery/model-unavailable": "panels.gallery.err.modelUnavailable",
  "gallery/llm-unavailable": "panels.gallery.err.llmUnavailable",
  "gallery/llm-failed": "panels.gallery.err.llmFailed",
  "gallery/attachment-failed": "panels.gallery.err.attachmentFailed",
  "gallery/not-ready": "panels.gallery.err.notReady",
  "gallery/internal": "panels.gallery.err.internal",
  "gallery/bad-response": "panels.gallery.err.badResponse",
  "gallery/ingest-failed": "panels.gallery.err.ingestFailed",
  "gallery/empty-tags": "panels.gallery.err.emptyTags",
  "kernel/not-ready": "panels.gallery.err.kernelNotReady",
  "kernel/starting": "panels.gallery.err.kernelNotReady",
  "kernel/timeout": "panels.gallery.err.kernelNotReady",
  "kernel/transport": "panels.gallery.err.kernelNotReady",
};

export function errorMessageKey(code: string): string {
  return ERROR_KEYS[code] ?? "panels.gallery.err.generic";
}

export function isGenericErrorKey(key: string): boolean {
  return key === "panels.gallery.err.generic";
}

export function isKernelUsable(state: string): boolean {
  return state === "ready" || state === "degraded";
}

export interface ErrorDescription {
  title: string;
  code: string;
  detail: string;
}

/** 结构化错误 → 展示文本（已知错误码给具体提示；未知给带原始消息的通用模板）。 */
export function describeGalleryError(t: GalleryT, err: GalleryErrorInfo | null): ErrorDescription {
  const code = err?.code ?? "";
  const message = err?.message ?? "";
  const key = errorMessageKey(code);
  const generic = isGenericErrorKey(key);
  const title = generic ? t(key, { message }) : t(key);
  return { title, code, detail: generic || code === "" ? "" : message };
}
