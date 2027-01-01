// panels/video/api.ts — 视频/播放器面板的内核调用面（W9-C）。
// 只经 PanelProps.kernel（rpc）访问 `video` ns（docs/kernel-namespaces.md §5 video 节逐字对齐）与
// `gallery/ingest`（截帧存图库，§5 gallery 节）；不直读域文件、不 fetch('/api')、不 invoke。
// 响应一律防御式归一；坏响应给出结构化错误码（video/bad-response）。
// ★ wire 契约：args 顶层键 = 文档 wire args；带可选形参的方法始终带上该键（空对象 {} / null）。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import type {
  GalleryIngestResult,
  SubtitleText,
  VideoAddResult,
  VideoErrorInfo,
  VideoItem,
  VideoPlaylist,
  VideoProbeResult,
  VideoScanResult,
  VideoSubtitleRecord,
} from "./types";

const NS = "video";
const GALLERY_NS = "gallery";
const BAD_RESPONSE = "video/bad-response";

/** 面板侧结构化错误（code 为内核业务码或 video/bad-response）。 */
export class VideoPanelError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "VideoPanelError";
    this.code = code;
  }
}

/** 任意抛出物 → {code, message}。 */
export function toVideoError(err: unknown): VideoErrorInfo {
  if (err instanceof VideoPanelError) return { code: err.code, message: err.message };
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

// ── 归一工具 ─────────────────────────────────────────────────────────────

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

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function bad(what: string): VideoPanelError {
  return new VideoPanelError(BAD_RESPONSE, `video/${what} 返回格式异常`);
}

// ── 解析器（纯函数；单测直接覆盖）────────────────────────────────────────

export function parseVideoItem(raw: unknown): VideoItem {
  if (!isRecord(raw) || str(raw.id) === "") throw bad("item");
  return {
    id: str(raw.id),
    path: str(raw.path),
    title: str(raw.title) || str(raw.path),
    sizeBytes: Math.max(0, num(raw.sizeBytes)),
    durationMs: Math.max(0, num(raw.durationMs)),
    width: Math.max(0, num(raw.width)),
    height: Math.max(0, num(raw.height)),
    videoCodec: nstr(raw.videoCodec),
    audioCodec: nstr(raw.audioCodec),
    container: nstr(raw.container),
    thumbPath: nstr(raw.thumbPath),
    addedAt: str(raw.addedAt),
    tags: Array.isArray(raw.tags) ? raw.tags.filter((x): x is string => typeof x === "string") : [],
    watched: bool(raw.watched),
    lastPositionMs: Math.max(0, num(raw.lastPositionMs)),
    lastPlayedAt: nstr(raw.lastPlayedAt),
    playCount: Math.max(0, num(raw.playCount)),
    missing: bool(raw.missing),
    probed: bool(raw.probed),
    probeError: nstr(raw.probeError),
  };
}

function parseItemList(value: unknown): VideoItem[] {
  if (!Array.isArray(value)) throw bad("list");
  return value.map(parseVideoItem);
}

function parseRoots(value: unknown): string[] {
  if (!Array.isArray(value)) throw bad("listLibraryRoots");
  return value.filter((x): x is string => typeof x === "string" && x !== "");
}

function parsePlaylist(raw: unknown): VideoPlaylist {
  if (!isRecord(raw) || str(raw.id) === "") throw bad("playlist");
  return {
    id: str(raw.id),
    name: str(raw.name),
    itemIds: Array.isArray(raw.itemIds)
      ? raw.itemIds.filter((x): x is string => typeof x === "string")
      : [],
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

function parsePlaylists(value: unknown): VideoPlaylist[] {
  if (!Array.isArray(value)) throw bad("listPlaylists");
  return value.map(parsePlaylist);
}

export function parseVideoScanResult(value: unknown): VideoScanResult {
  if (!isRecord(value)) throw bad("scan");
  const errors: Array<{ path: string; message: string }> = [];
  if (Array.isArray(value.errors)) {
    for (const e of value.errors) {
      if (isRecord(e)) errors.push({ path: str(e.path), message: str(e.message) });
    }
  }
  return {
    folder: str(value.folder),
    total: num(value.total),
    added: num(value.added),
    updated: num(value.updated),
    unchanged: num(value.unchanged),
    missing: num(value.missing),
    skipped: num(value.skipped),
    probed: num(value.probed),
    degraded: num(value.degraded),
    errors,
    durationMs: num(value.durationMs),
    scannedAt: str(value.scannedAt),
  };
}

function parseAddResult(value: unknown): VideoAddResult {
  if (!isRecord(value)) throw bad("add");
  let item: VideoItem | null = null;
  if (isRecord(value.item)) {
    item = parseVideoItem(value.item);
  }
  return {
    path: str(value.path),
    added: bool(value.added),
    updated: bool(value.updated),
    item,
  };
}

function parseProbeResult(value: unknown): VideoProbeResult {
  if (!isRecord(value) || !isRecord(value.item)) throw bad("probe");
  return {
    available: bool(value.available),
    probed: bool(value.probed),
    error: nstr(value.error),
    item: parseVideoItem(value.item),
  };
}

function parseSubtitleRecord(raw: unknown): VideoSubtitleRecord | null {
  if (!isRecord(raw) || str(raw.name) === "") return null;
  const format = raw.format;
  if (format !== "srt" && format !== "vtt" && format !== "ass" && format !== "ssa") return null;
  const lang = nstr(raw.lang);
  return {
    name: str(raw.name),
    path: str(raw.path),
    format,
    ...(lang !== null ? { lang } : {}),
  };
}

function parseSubtitleList(value: unknown): VideoSubtitleRecord[] {
  if (!Array.isArray(value)) throw bad("subtitles");
  const out: VideoSubtitleRecord[] = [];
  for (const raw of value) {
    const rec = parseSubtitleRecord(raw);
    if (rec !== null) out.push(rec);
  }
  return out;
}

function parseSubtitleText(value: unknown, id: string, name: string): SubtitleText {
  if (!isRecord(value)) throw bad("getSubtitle");
  const format = value.format === "text" ? "text" : "vtt";
  return { id: str(value.id) || id, name: str(value.name) || name, format, text: str(value.text) };
}

function parseGalleryIngest(value: unknown): GalleryIngestResult {
  if (!isRecord(value) || !isRecord(value.asset) || str(value.asset.id) === "") {
    throw bad("gallery/ingest");
  }
  return { assetId: str(value.asset.id), deduped: bool(value.deduped) };
}

// ── wire 参数构造（单 return 对象字面量；scripts/audit.mjs 可静态还原顶层键）──

function idArgs(id: string): JsonObject {
  return { id };
}

function idPatchArgs(id: string, patch: JsonObject): JsonObject {
  return { id, patch };
}

function idItemIdsArgs(id: string, itemIds: string[]): JsonObject {
  return { id, itemIds };
}

function nameOptionsArgs(name: string, options: JsonObject): JsonObject {
  return { name, options };
}

function folderOptionsArgs(folder: string, options: JsonObject): JsonObject {
  return { folder, options };
}

function filePathOptionsArgs(filePath: string, options: JsonObject): JsonObject {
  return { filePath, options };
}

function idPositionArgs(id: string, positionMs: number): JsonObject {
  return { id, positionMs };
}

function idWatchedArgs(id: string, watched: boolean): JsonObject {
  return { id, watched };
}

function saveThumbArgs(id: string, dataBase64: string, options: JsonObject): JsonObject {
  return { id, dataBase64, options };
}

function idNameArgs(id: string, name: string): JsonObject {
  return { id, name };
}

function optionsArgs(options: JsonObject): JsonObject {
  return { options };
}

function requestArgs(request: JsonObject): JsonObject {
  return { request };
}

// ── 内核调用：video ns ───────────────────────────────────────────────────

export async function listLibraryRoots(kernel: KernelClient): Promise<string[]> {
  return parseRoots(await kernel.rpc<JsonValue>(NS, "listLibraryRoots", {}));
}

export async function scan(
  kernel: KernelClient,
  folder: string,
  options: JsonObject = {}
): Promise<VideoScanResult> {
  return parseVideoScanResult(
    await kernel.rpc<JsonValue>(NS, "scan", folderOptionsArgs(folder, options))
  );
}

export async function add(
  kernel: KernelClient,
  filePath: string,
  options: JsonObject = {}
): Promise<VideoAddResult> {
  return parseAddResult(
    await kernel.rpc<JsonValue>(NS, "add", filePathOptionsArgs(filePath, options))
  );
}

export async function remove(
  kernel: KernelClient,
  id: string
): Promise<{ id: string; removed: boolean; removedFromPlaylists: number }> {
  const value = await kernel.rpc<JsonValue>(NS, "remove", idArgs(id));
  if (!isRecord(value)) throw bad("remove");
  return {
    id: str(value.id) || id,
    removed: bool(value.removed),
    removedFromPlaylists: num(value.removedFromPlaylists),
  };
}

export async function removeFolder(
  kernel: KernelClient,
  folder: string,
  options: JsonObject = {}
): Promise<{ folder: string; removedRoot: boolean; removedItems: number }> {
  const value = await kernel.rpc<JsonValue>(NS, "removeFolder", folderOptionsArgs(folder, options));
  if (!isRecord(value)) throw bad("removeFolder");
  return {
    folder: str(value.folder),
    removedRoot: bool(value.removedRoot),
    removedItems: num(value.removedItems),
  };
}

export async function get(kernel: KernelClient, id: string): Promise<VideoItem | null> {
  const value = await kernel.rpc<JsonValue>(NS, "get", idArgs(id));
  return value === null ? null : parseVideoItem(value);
}

export async function list(kernel: KernelClient, options: JsonObject = {}): Promise<VideoItem[]> {
  return parseItemList(await kernel.rpc<JsonValue>(NS, "list", optionsArgs(options)));
}

export async function update(
  kernel: KernelClient,
  id: string,
  patch: JsonObject
): Promise<VideoItem> {
  return parseVideoItem(await kernel.rpc<JsonValue>(NS, "update", idPatchArgs(id, patch)));
}

export async function probe(kernel: KernelClient, id: string): Promise<VideoProbeResult> {
  return parseProbeResult(await kernel.rpc<JsonValue>(NS, "probe", idArgs(id)));
}

export async function updateProgress(
  kernel: KernelClient,
  id: string,
  positionMs: number
): Promise<VideoItem> {
  return parseVideoItem(
    await kernel.rpc<JsonValue>(
      NS,
      "updateProgress",
      idPositionArgs(id, Math.max(0, Math.round(positionMs)))
    )
  );
}

export async function markWatched(
  kernel: KernelClient,
  id: string,
  watched: boolean
): Promise<VideoItem> {
  return parseVideoItem(await kernel.rpc<JsonValue>(NS, "markWatched", idWatchedArgs(id, watched)));
}

export async function saveThumb(
  kernel: KernelClient,
  id: string,
  dataBase64: string,
  options: JsonObject = {}
): Promise<VideoItem> {
  return parseVideoItem(
    await kernel.rpc<JsonValue>(NS, "saveThumb", saveThumbArgs(id, dataBase64, options))
  );
}

export async function registerSubtitles(
  kernel: KernelClient,
  id: string
): Promise<{ id: string; subtitles: VideoSubtitleRecord[] }> {
  const value = await kernel.rpc<JsonValue>(NS, "registerSubtitles", idArgs(id));
  if (!isRecord(value)) throw bad("registerSubtitles");
  return { id: str(value.id) || id, subtitles: parseSubtitleList(value.subtitles) };
}

export async function listSubtitles(
  kernel: KernelClient,
  id: string
): Promise<VideoSubtitleRecord[]> {
  return parseSubtitleList(await kernel.rpc<JsonValue>(NS, "listSubtitles", idArgs(id)));
}

export async function getSubtitle(
  kernel: KernelClient,
  id: string,
  name: string
): Promise<SubtitleText> {
  return parseSubtitleText(
    await kernel.rpc<JsonValue>(NS, "getSubtitle", idNameArgs(id, name)),
    id,
    name
  );
}

export async function listPlaylists(kernel: KernelClient): Promise<VideoPlaylist[]> {
  return parsePlaylists(await kernel.rpc<JsonValue>(NS, "listPlaylists", {}));
}

export async function getPlaylist(kernel: KernelClient, id: string): Promise<VideoPlaylist | null> {
  const value = await kernel.rpc<JsonValue>(NS, "getPlaylist", idArgs(id));
  return value === null ? null : parsePlaylist(value);
}

export async function createPlaylist(
  kernel: KernelClient,
  name: string,
  options: JsonObject = {}
): Promise<VideoPlaylist> {
  return parsePlaylist(
    await kernel.rpc<JsonValue>(NS, "createPlaylist", nameOptionsArgs(name, options))
  );
}

export async function updatePlaylist(
  kernel: KernelClient,
  id: string,
  patch: JsonObject
): Promise<VideoPlaylist> {
  return parsePlaylist(await kernel.rpc<JsonValue>(NS, "updatePlaylist", idPatchArgs(id, patch)));
}

export async function deletePlaylist(
  kernel: KernelClient,
  id: string
): Promise<{ id: string; deleted: boolean }> {
  const value = await kernel.rpc<JsonValue>(NS, "deletePlaylist", idArgs(id));
  if (!isRecord(value)) throw bad("deletePlaylist");
  return { id: str(value.id) || id, deleted: bool(value.deleted) };
}

export async function addPlaylistItems(
  kernel: KernelClient,
  id: string,
  itemIds: string[]
): Promise<VideoPlaylist> {
  return parsePlaylist(
    await kernel.rpc<JsonValue>(NS, "addPlaylistItems", idItemIdsArgs(id, itemIds))
  );
}

export async function removePlaylistItems(
  kernel: KernelClient,
  id: string,
  itemIds: string[]
): Promise<VideoPlaylist> {
  return parsePlaylist(
    await kernel.rpc<JsonValue>(NS, "removePlaylistItems", idItemIdsArgs(id, itemIds))
  );
}

// ── 内核调用：gallery/ingest（截帧 → 图库；wire {request}）─────────────────

export interface VideoFrameIngestInput {
  dataBase64: string;
  filename: string;
  sourceRef: string;
  tags: string[];
  createdAt: string;
}

export async function ingestFrame(
  kernel: KernelClient,
  input: VideoFrameIngestInput
): Promise<GalleryIngestResult> {
  const request: JsonObject = {
    dataBase64: input.dataBase64,
    filename: input.filename,
    source: "screenshot",
    tags: input.tags,
    sourceRef: input.sourceRef,
    createdAt: input.createdAt,
  };
  return parseGalleryIngest(
    await kernel.rpc<JsonValue>(GALLERY_NS, "ingest", requestArgs(request))
  );
}
