// panels/music/logic.ts — 音乐/播客面板的纯函数（W9-C）：媒体 URL、LRC 解析/当前行、时长格式、错误码文案、队列项归一。
// 媒体协议（不发明协议；与 src/panels/draw/logic.ts 同形态）：
//   · 库内文件（封面缓存 / 播客下载，rel 以 media/ 或 generated/ 开头）→ `http://mcmedia.localhost/files/<rel>`
//     （Rust protocol.rs 只放行 media/** 与 generated/**）；
//   · 本地绝对路径（扫描到的歌曲 path）→ `http://mcmedia.localhost/library?path=<percent-encoded 绝对路径>`
//     （Rust protocol.rs「库根」形态：路径须落在 mychat_music/mychat_video 域 libraryRoots 内）。

import type { NowPlayingItem } from "@/shell/nowplaying";
import type { Episode, LyricsLine, Track, TrackSort } from "./types";

export const MCMEDIA_ORIGIN = "http://mcmedia.localhost";
const ALLOWED_FILES_TOPS: ReadonlySet<string> = new Set(["media", "generated"]);

/** `<FILES_ROOT>` 相对 posix 路径（media/** 或 generated/**）→ mcmedia files URL；非法返回 null。 */
export function filesMediaUrl(relPath: string | null | undefined): string | null {
  if (typeof relPath !== "string") return null;
  const cleaned = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (cleaned === "") return null;
  const segments = cleaned.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  const top = segments[0] ?? "";
  if (!ALLOWED_FILES_TOPS.has(top)) return null;
  if (segments.length < 2) return null;
  return `${MCMEDIA_ORIGIN}/files/${segments.map(encodeURIComponent).join("/")}`;
}

/** 本地绝对路径（歌曲文件）→ mcmedia library URL（`?path=<percent-encoded>`）；非法/相对路径返回 null。 */
export function libraryMediaUrl(absPath: string | null | undefined): string | null {
  if (typeof absPath !== "string") return null;
  const cleaned = absPath.trim();
  if (cleaned === "") return null;
  // 拒 UNC（\\server\share / //server/share）与相对路径：Rust 侧同样拒绝。
  if (cleaned.startsWith("\\\\") || cleaned.startsWith("//")) return null;
  const isWindowsAbs = /^[A-Za-z]:[\\/]/.test(cleaned);
  const isPosixAbs = cleaned.startsWith("/");
  if (!isWindowsAbs && !isPosixAbs) return null;
  return `${MCMEDIA_ORIGIN}/library?path=${encodeURIComponent(cleaned)}`;
}

/** 歌曲可播 URL：path 绝对路径优先；缺失返回 null。 */
export function trackSourceUrl(track: Pick<Track, "path" | "missing">): string | null {
  if (track.missing) return null;
  return libraryMediaUrl(track.path);
}

/** 播客剧集可播 URL：已下载 → files URL；否则远端 audioUrl（仅 http/https）。 */
export function episodeSourceUrl(ep: Pick<Episode, "audioUrl" | "downloadedPath">): string | null {
  if (ep.downloadedPath !== null && ep.downloadedPath !== "") {
    const local = filesMediaUrl(ep.downloadedPath);
    if (local !== null) return local;
  }
  const url = ep.audioUrl.trim();
  if (/^https?:\/\//i.test(url)) return url;
  return null;
}

function joinSubtitle(parts: Array<string | null | undefined>): string | undefined {
  const text = parts
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter((p) => p !== "")
    .join(" · ");
  return text === "" ? undefined : text;
}

/** Track → NowPlayingItem（不可播/缺失 → null）。 */
export function trackToItem(track: Track): NowPlayingItem | null {
  const src = trackSourceUrl(track);
  if (src === null) return null;
  const subtitle = joinSubtitle([track.artist, track.album]);
  return {
    kind: "track",
    id: track.id,
    title: track.title,
    src,
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(track.durationMs > 0 ? { durationMs: track.durationMs } : {}),
  };
}

/** Episode → NowPlayingItem（无可用 URL → null）。 */
export function episodeToItem(ep: Episode, showTitle?: string): NowPlayingItem | null {
  const src = episodeSourceUrl(ep);
  if (src === null) return null;
  const subtitle = joinSubtitle([showTitle ?? "", ep.publishedAt ?? ""]);
  return {
    kind: "episode",
    id: ep.id,
    title: ep.title,
    src,
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(ep.durationMs !== null && ep.durationMs > 0 ? { durationMs: ep.durationMs } : {}),
  };
}

/** 把可播项列表变成队列 + 与 startTrackId 对应的下标（找不到时退回给的下标）。 */
export function buildQueue(
  items: Array<NowPlayingItem | null>,
  startId: string | null
): { queue: NowPlayingItem[]; index: number } {
  const queue: NowPlayingItem[] = [];
  let index = -1;
  for (const item of items) {
    if (item === null) continue;
    if (item.id === startId) index = queue.length;
    queue.push(item);
  }
  return { queue, index: index >= 0 ? index : 0 };
}

// ── LRC 歌词 ─────────────────────────────────────────────────────────────

const LRC_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

/** 解析 LRC：一行可带多个 `[mm:ss.xx]` 时间标签；元数据标签（[ti:] 等）忽略；结果按时间升序。 */
export function parseLrc(text: string): LyricsLine[] {
  const out: LyricsLine[] = [];
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    const tags: number[] = [];
    LRC_TAG.lastIndex = 0;
    let match: RegExpExecArray | null = LRC_TAG.exec(rawLine);
    let lastEnd = 0;
    while (match !== null) {
      const minutes = Number(match[1] ?? "0");
      const seconds = Number(match[2] ?? "0");
      const fracRaw = match[3] ?? "";
      const frac = fracRaw === "" ? 0 : Number(fracRaw.padEnd(3, "0").slice(0, 3));
      tags.push(minutes * 60_000 + seconds * 1000 + frac);
      lastEnd = match.index + match[0].length;
      match = LRC_TAG.exec(rawLine);
    }
    if (tags.length === 0) continue;
    const lyric = rawLine.slice(lastEnd).trim();
    if (lyric === "") continue;
    for (const timeMs of tags) out.push({ timeMs, text: lyric });
  }
  return out.sort((a, b) => a.timeMs - b.timeMs);
}

/** 当前应高亮的歌词行下标（最后一个 timeMs ≤ positionMs 的行）；无则 -1。 */
export function findActiveLyricIndex(lines: readonly LyricsLine[], positionMs: number): number {
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line !== undefined && line.timeMs <= positionMs) active = i;
    else break;
  }
  return active;
}

/** 歌词视图：有 LRC 时间标签 → timed；否则拆成纯文本行（不随风滚动）。 */
export interface LyricsView {
  timed: LyricsLine[];
  plain: string[];
}

export function buildLyricsView(text: string | null): LyricsView {
  if (text === null || text.trim() === "") return { timed: [], plain: [] };
  const timed = parseLrc(text);
  if (timed.length > 0) return { timed, plain: [] };
  const plain = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return { timed: [], plain };
}

// ── 格式化 ───────────────────────────────────────────────────────────────

/** 毫秒 → `m:ss`（≥1h → `h:mm:ss`）；非法/负数 → `0:00`。 */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = s < 10 ? `0${s}` : `${s}`;
  if (h > 0) return `${h}:${m < 10 ? "0" : ""}${m}:${ss}`;
  return `${m}:${ss}`;
}

/** 总时长文案（≥1h 用 `h:mm:ss`；未知 → `--:--`）。 */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "--:--";
  return formatMs(ms);
}

// ── 错误码 → 文案 key ─────────────────────────────────────────────────────

const ERROR_KEYS: Record<string, string> = {
  // 面板本地伪码（路径校验）
  "ui/empty-path": "panel.music.folder.invalid",
  "ui/not-folder": "panel.music.folder.notDir",
  "ui/host-check-failed": "panel.music.folder.checkFailed",
  "music/scan-busy": "panel.music.err.scanBusy",
  "music/folder-not-found": "panel.music.err.folderNotFound",
  "music/feed-fetch-failed": "panel.music.err.feedFetch",
  "music/feed-parse-failed": "panel.music.err.feedParse",
  "music/download-failed": "panel.music.err.download",
  "music/playlist-not-found": "panel.music.err.playlistNotFound",
  "music/track-not-found": "panel.music.err.trackNotFound",
  "music/not-ready": "panel.music.err.notReady",
};

/** 内核错误码 → 本分片文案 key；未知码回退通用前缀。 */
export function musicErrorKey(code: string): string {
  return ERROR_KEYS[code] ?? "panel.music.err.prefix";
}

// ── listTracks 的 options 构造（只带有值的过滤键）───────────────────────

export interface TracksQuery {
  query?: string;
  sort?: TrackSort;
  album?: string;
  artist?: string;
  playlistId?: string;
}

export function buildTracksOptions(input: TracksQuery): Record<string, string> {
  const out: Record<string, string> = {};
  const query = input.query?.trim() ?? "";
  if (query !== "") out.query = query;
  if (input.sort !== undefined) out.sort = input.sort;
  if (input.album !== undefined && input.album !== "") out.album = input.album;
  if (input.artist !== undefined && input.artist !== "") out.artist = input.artist;
  if (input.playlistId !== undefined && input.playlistId !== "") out.playlistId = input.playlistId;
  return out;
}

/** 睡眠定时可选项（分钟）。 */
export const SLEEP_OPTIONS: readonly number[] = [15, 30, 60, 90];
