// panels/music/api.ts — 音乐/播客面板的内核调用面（W9-C）。
// 只经 PanelProps.kernel（rpc）访问 `music` ns（docs/kernel-namespaces.md §5 music 节逐字对齐）；
// 不直读域文件、不 fetch('/api')、不 invoke。响应一律防御式归一，坏响应给出结构化错误码（music/bad-response）。
// ★ wire 契约（W7 P0 教训）：args 顶层键 = 文档 wire args；带可选形参的方法始终带上该键（空对象 {}）。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import type {
  Album,
  AlbumDetail,
  Artist,
  Cue,
  Episode,
  LyricsResult,
  MusicErrorInfo,
  PlaybackMode,
  PlayerState,
  PlayerStatePatch,
  Playlist,
  ScanResult,
  ScanStatus,
  Show,
  Track,
} from "./types";

const NS = "music";
const BAD_RESPONSE = "music/bad-response";

/** 面板侧结构化错误（code 为内核业务码或 music/bad-response）。 */
export class MusicPanelError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "MusicPanelError";
    this.code = code;
  }
}

/** 任意抛出物 → {code, message}（DSH 风格错误带 code 字符串）。 */
export function toMusicError(err: unknown): MusicErrorInfo {
  if (err instanceof MusicPanelError) return { code: err.code, message: err.message };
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

function nnum(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function bad(what: string): MusicPanelError {
  return new MusicPanelError(BAD_RESPONSE, `music/${what} 返回格式异常`);
}

// ── 解析器（纯函数；单测直接覆盖）────────────────────────────────────────

export function parseTrack(raw: unknown): Track {
  if (!isRecord(raw) || str(raw.id) === "") throw bad("track");
  return {
    id: str(raw.id),
    path: str(raw.path),
    title: str(raw.title) || str(raw.path),
    artist: str(raw.artist),
    album: str(raw.album),
    albumArtist: nstr(raw.albumArtist),
    trackNo: nnum(raw.trackNo),
    year: nnum(raw.year),
    genre: nstr(raw.genre),
    durationMs: Math.max(0, num(raw.durationMs)),
    coverPath: nstr(raw.coverPath),
    lyricsPath: nstr(raw.lyricsPath),
    addedAt: str(raw.addedAt),
    missing: bool(raw.missing),
  };
}

function parseTrackList(value: unknown): Track[] {
  if (!Array.isArray(value)) throw bad("listTracks");
  return value.map(parseTrack);
}

function parseRoots(value: unknown): string[] {
  if (!Array.isArray(value)) throw bad("listLibraryRoots");
  return value.filter((x): x is string => typeof x === "string" && x !== "");
}

function parseAlbum(raw: unknown): Album {
  if (!isRecord(raw) || str(raw.name) === "") throw bad("album");
  return {
    name: str(raw.name),
    artist: str(raw.artist),
    year: nnum(raw.year),
    trackCount: Math.max(0, num(raw.trackCount)),
    durationMs: Math.max(0, num(raw.durationMs)),
    coverPath: nstr(raw.coverPath),
  };
}

function parseAlbums(value: unknown): Album[] {
  if (!Array.isArray(value)) throw bad("listAlbums");
  return value.map(parseAlbum);
}

function parseArtists(value: unknown): Artist[] {
  if (!Array.isArray(value)) throw bad("listArtists");
  const out: Artist[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || str(raw.name) === "") continue;
    out.push({
      name: str(raw.name),
      albumCount: Math.max(0, num(raw.albumCount)),
      trackCount: Math.max(0, num(raw.trackCount)),
      durationMs: Math.max(0, num(raw.durationMs)),
    });
  }
  return out;
}

function parseAlbumDetail(value: unknown): AlbumDetail {
  if (!isRecord(value) || !Array.isArray(value.tracks)) throw bad("getAlbum");
  return {
    name: str(value.name),
    artist: nstr(value.artist),
    tracks: value.tracks.map(parseTrack),
    durationMs: Math.max(0, num(value.durationMs)),
  };
}

export function parseLyrics(value: unknown, trackId: string): LyricsResult {
  if (!isRecord(value)) throw bad("getLyrics");
  const source = value.source === "lrc" || value.source === "embedded" ? value.source : null;
  return {
    trackId: str(value.trackId) || trackId,
    lyricsPath: nstr(value.lyricsPath),
    text: nstr(value.text),
    source,
  };
}

function parsePlaylist(raw: unknown): Playlist {
  if (!isRecord(raw) || str(raw.id) === "") throw bad("playlist");
  return {
    id: str(raw.id),
    name: str(raw.name),
    trackIds: Array.isArray(raw.trackIds)
      ? raw.trackIds.filter((x): x is string => typeof x === "string")
      : [],
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

function parsePlaylists(value: unknown): Playlist[] {
  if (!Array.isArray(value)) throw bad("listPlaylists");
  return value.map(parsePlaylist);
}

function parseShow(raw: unknown): Show {
  if (!isRecord(raw) || str(raw.id) === "") throw bad("show");
  return {
    id: str(raw.id),
    feedUrl: str(raw.feedUrl),
    title: str(raw.title) || str(raw.feedUrl),
    author: nstr(raw.author),
    imageUrl: nstr(raw.imageUrl),
    description: nstr(raw.description),
    lastFetchedAt: nstr(raw.lastFetchedAt),
  };
}

function parseShows(value: unknown): Show[] {
  if (!Array.isArray(value)) throw bad("listShows");
  return value.map(parseShow);
}

function parseEpisode(raw: unknown): Episode {
  if (!isRecord(raw) || str(raw.id) === "") throw bad("episode");
  return {
    id: str(raw.id),
    showId: str(raw.showId),
    guid: str(raw.guid),
    title: str(raw.title),
    description: nstr(raw.description),
    audioUrl: str(raw.audioUrl),
    durationMs: nnum(raw.durationMs),
    publishedAt: nstr(raw.publishedAt),
    downloadedPath: nstr(raw.downloadedPath),
    playedMs: Math.max(0, num(raw.playedMs)),
    played: bool(raw.played),
  };
}

function parseEpisodes(value: unknown): Episode[] {
  if (!Array.isArray(value)) throw bad("episodes");
  return value.map(parseEpisode);
}

export function parseScanResult(value: unknown): ScanResult {
  if (!isRecord(value)) throw bad("scanFolder");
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
    errors,
    durationMs: num(value.durationMs),
    scannedAt: str(value.scannedAt),
  };
}

export function parseScanStatus(value: unknown): ScanStatus {
  if (!isRecord(value)) throw bad("scanStatus");
  const status: ScanStatus = {
    running: bool(value.running),
    folder: str(value.folder),
    phase: str(value.phase),
    processed: num(value.processed),
    total: num(value.total),
  };
  const lastError = nstr(value.lastError);
  if (lastError !== null) status.lastError = lastError;
  return status;
}

function parseCue(raw: unknown): Cue | null {
  if (!isRecord(raw)) return null;
  if ((raw.kind !== "track" && raw.kind !== "episode") || str(raw.id) === "") return null;
  return { kind: raw.kind, id: str(raw.id) };
}

function parseMode(value: unknown): PlaybackMode {
  if (
    value === "order" ||
    value === "shuffle" ||
    value === "repeat-all" ||
    value === "repeat-one"
  ) {
    return value;
  }
  return "order";
}

export function parsePlayerState(value: unknown): PlayerState {
  if (!isRecord(value)) throw bad("playerState");
  const current = parseCue(value.current);
  const queue: Cue[] = [];
  if (Array.isArray(value.queue)) {
    for (const item of value.queue) {
      const cue = parseCue(item);
      if (cue !== null) queue.push(cue);
    }
  }
  const rawIndex = num(value.queueIndex, -1);
  const queueIndex = Math.max(-1, Math.min(queue.length, Math.trunc(rawIndex)));
  return {
    current,
    positionMs: Math.max(0, num(value.positionMs)),
    queue,
    queueIndex,
    mode: parseMode(value.mode),
    volume: Math.min(1, Math.max(0, num(value.volume, 1))),
    paused: bool(value.paused, true),
  };
}

// ── wire 参数构造（单 return 对象字面量；scripts/audit.mjs 可静态还原顶层键）──

function idArgs(id: string): JsonObject {
  return { id };
}

function idPatchArgs(id: string, patch: JsonObject): JsonObject {
  return { id, patch };
}

function idTrackIdsArgs(id: string, trackIds: string[]): JsonObject {
  return { id, trackIds };
}

function nameOptionsArgs(name: string, options: JsonObject): JsonObject {
  return { name, options };
}

function showIdArgs(showId: string | null): JsonObject {
  return { showId };
}

function showIdOptionsArgs(showId: string, options: JsonObject): JsonObject {
  return { showId, options };
}

function episodePlayedArgs(episodeId: string, played: boolean): JsonObject {
  return { episodeId, played };
}

function episodePosArgs(episodeId: string, positionMs: number): JsonObject {
  return { episodeId, positionMs };
}

function episodeOptionsArgs(episodeId: string, options: JsonObject): JsonObject {
  return { episodeId, options };
}

function feedUrlArgs(feedUrl: string): JsonObject {
  return { feedUrl };
}

function folderOptionsArgs(folder: string, options: JsonObject): JsonObject {
  return { folder, options };
}

function albumOptionsArgs(album: string, options: JsonObject): JsonObject {
  return { album, options };
}

function trackIdArgs(trackId: string): JsonObject {
  return { trackId };
}

function optionsArgs(options: JsonObject): JsonObject {
  return { options };
}

function stateArgs(state: JsonObject): JsonObject {
  return { state };
}

// ── 内核调用 ─────────────────────────────────────────────────────────────

export async function listLibraryRoots(kernel: KernelClient): Promise<string[]> {
  return parseRoots(await kernel.rpc<JsonValue>(NS, "listLibraryRoots", {}));
}

export async function scanFolder(
  kernel: KernelClient,
  folder: string,
  options: JsonObject = {}
): Promise<ScanResult> {
  return parseScanResult(
    await kernel.rpc<JsonValue>(NS, "scanFolder", folderOptionsArgs(folder, options))
  );
}

export async function scanStatus(kernel: KernelClient): Promise<ScanStatus> {
  return parseScanStatus(await kernel.rpc<JsonValue>(NS, "scanStatus", {}));
}

export async function removeFolder(
  kernel: KernelClient,
  folder: string,
  options: JsonObject = {}
): Promise<{ folder: string; removedRoot: boolean; removedTracks: number }> {
  const value = await kernel.rpc<JsonValue>(NS, "removeFolder", folderOptionsArgs(folder, options));
  if (!isRecord(value)) throw bad("removeFolder");
  return {
    folder: str(value.folder),
    removedRoot: bool(value.removedRoot),
    removedTracks: num(value.removedTracks),
  };
}

export async function listTracks(kernel: KernelClient, options: JsonObject = {}): Promise<Track[]> {
  return parseTrackList(await kernel.rpc<JsonValue>(NS, "listTracks", optionsArgs(options)));
}

export async function getTrack(kernel: KernelClient, id: string): Promise<Track | null> {
  const value = await kernel.rpc<JsonValue>(NS, "getTrack", idArgs(id));
  return value === null ? null : parseTrack(value);
}

export async function listAlbums(kernel: KernelClient): Promise<Album[]> {
  return parseAlbums(await kernel.rpc<JsonValue>(NS, "listAlbums", {}));
}

export async function listArtists(kernel: KernelClient): Promise<Artist[]> {
  return parseArtists(await kernel.rpc<JsonValue>(NS, "listArtists", {}));
}

export async function getAlbum(
  kernel: KernelClient,
  album: string,
  options: JsonObject = {}
): Promise<AlbumDetail> {
  return parseAlbumDetail(
    await kernel.rpc<JsonValue>(NS, "getAlbum", albumOptionsArgs(album, options))
  );
}

export async function getLyrics(kernel: KernelClient, trackId: string): Promise<LyricsResult> {
  return parseLyrics(await kernel.rpc<JsonValue>(NS, "getLyrics", trackIdArgs(trackId)), trackId);
}

export async function listPlaylists(kernel: KernelClient): Promise<Playlist[]> {
  return parsePlaylists(await kernel.rpc<JsonValue>(NS, "listPlaylists", {}));
}

export async function getPlaylist(kernel: KernelClient, id: string): Promise<Playlist | null> {
  const value = await kernel.rpc<JsonValue>(NS, "getPlaylist", idArgs(id));
  return value === null ? null : parsePlaylist(value);
}

export async function createPlaylist(
  kernel: KernelClient,
  name: string,
  options: JsonObject = {}
): Promise<Playlist> {
  return parsePlaylist(
    await kernel.rpc<JsonValue>(NS, "createPlaylist", nameOptionsArgs(name, options))
  );
}

export async function updatePlaylist(
  kernel: KernelClient,
  id: string,
  patch: JsonObject
): Promise<Playlist> {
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

export async function addPlaylistTracks(
  kernel: KernelClient,
  id: string,
  trackIds: string[]
): Promise<Playlist> {
  return parsePlaylist(
    await kernel.rpc<JsonValue>(NS, "addPlaylistTracks", idTrackIdsArgs(id, trackIds))
  );
}

export async function removePlaylistTracks(
  kernel: KernelClient,
  id: string,
  trackIds: string[]
): Promise<Playlist> {
  return parsePlaylist(
    await kernel.rpc<JsonValue>(NS, "removePlaylistTracks", idTrackIdsArgs(id, trackIds))
  );
}

export async function subscribePodcast(
  kernel: KernelClient,
  feedUrl: string
): Promise<{ show: Show; created: boolean; episodesAdded: number }> {
  const value = await kernel.rpc<JsonValue>(NS, "subscribePodcast", feedUrlArgs(feedUrl));
  if (!isRecord(value)) throw bad("subscribePodcast");
  return {
    show: parseShow(value.show),
    created: bool(value.created),
    episodesAdded: num(value.episodesAdded),
  };
}

export async function refreshPodcast(
  kernel: KernelClient,
  showId: string
): Promise<{ show: Show; added: number; updated: number; total: number }> {
  const value = await kernel.rpc<JsonValue>(NS, "refreshPodcast", showIdArgs(showId));
  if (!isRecord(value)) throw bad("refreshPodcast");
  return {
    show: parseShow(value.show),
    added: num(value.added),
    updated: num(value.updated),
    total: num(value.total),
  };
}

export async function listShows(kernel: KernelClient): Promise<Show[]> {
  return parseShows(await kernel.rpc<JsonValue>(NS, "listShows", {}));
}

export async function listEpisodes(
  kernel: KernelClient,
  showId: string | null
): Promise<Episode[]> {
  return parseEpisodes(await kernel.rpc<JsonValue>(NS, "listEpisodes", showIdArgs(showId)));
}

export async function getEpisode(kernel: KernelClient, id: string): Promise<Episode | null> {
  const value = await kernel.rpc<JsonValue>(NS, "getEpisode", idArgs(id));
  return value === null ? null : parseEpisode(value);
}

export async function downloadEpisode(
  kernel: KernelClient,
  episodeId: string,
  options: JsonObject = {}
): Promise<Episode> {
  return parseEpisode(
    await kernel.rpc<JsonValue>(NS, "downloadEpisode", episodeOptionsArgs(episodeId, options))
  );
}

export async function updateEpisodeProgress(
  kernel: KernelClient,
  episodeId: string,
  positionMs: number
): Promise<Episode> {
  return parseEpisode(
    await kernel.rpc<JsonValue>(
      NS,
      "updateEpisodeProgress",
      episodePosArgs(episodeId, Math.max(0, Math.round(positionMs)))
    )
  );
}

export async function markEpisodePlayed(
  kernel: KernelClient,
  episodeId: string,
  played: boolean
): Promise<Episode> {
  return parseEpisode(
    await kernel.rpc<JsonValue>(NS, "markEpisodePlayed", episodePlayedArgs(episodeId, played))
  );
}

export async function unsubscribePodcast(
  kernel: KernelClient,
  showId: string,
  options: JsonObject = {}
): Promise<{ showId: string; removed: boolean; removedEpisodes: number; removedFiles: number }> {
  const value = await kernel.rpc<JsonValue>(
    NS,
    "unsubscribePodcast",
    showIdOptionsArgs(showId, options)
  );
  if (!isRecord(value)) throw bad("unsubscribePodcast");
  return {
    showId: str(value.showId) || showId,
    removed: bool(value.removed),
    removedEpisodes: num(value.removedEpisodes),
    removedFiles: num(value.removedFiles),
  };
}

export async function getPlayerState(kernel: KernelClient): Promise<PlayerState> {
  return parsePlayerState(await kernel.rpc<JsonValue>(NS, "getPlayerState", {}));
}

/** 把面板 patch 归一成 JSON 安全的 wire state（丢弃 undefined）。 */
export function toPlayerStateWire(patch: PlayerStatePatch): JsonObject {
  const out: Record<string, JsonValue> = {};
  if (patch.current !== undefined) {
    out.current =
      patch.current === null ? null : { kind: patch.current.kind, id: patch.current.id };
  }
  if (patch.positionMs !== undefined) out.positionMs = Math.max(0, Math.round(patch.positionMs));
  if (patch.queue !== undefined) {
    out.queue = patch.queue.map((c) => ({ kind: c.kind, id: c.id }));
  }
  if (patch.queueIndex !== undefined) out.queueIndex = Math.trunc(patch.queueIndex);
  if (patch.mode !== undefined) out.mode = patch.mode;
  if (patch.volume !== undefined) out.volume = Math.min(1, Math.max(0, patch.volume));
  if (patch.paused !== undefined) out.paused = patch.paused;
  return out;
}

export async function setPlayerState(
  kernel: KernelClient,
  state: PlayerStatePatch
): Promise<PlayerState> {
  return parsePlayerState(
    await kernel.rpc<JsonValue>(NS, "setPlayerState", stateArgs(toPlayerStateWire(state)))
  );
}
