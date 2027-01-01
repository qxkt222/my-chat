// panels/video/types.ts — 视频/播放器面板（W9-C）的领域类型（与 kernel-video 返回形状对齐；只经 `video`/`gallery` ns 读写）。

/** `video/list` 的 filter 词表（wire options.filter）。 */
export type VideoFilter = "all" | "recent" | "continue" | "watched" | "unwatched";

export const VIDEO_FILTERS: readonly VideoFilter[] = [
  "all",
  "recent",
  "continue",
  "watched",
  "unwatched",
];

export type VideoSort = "default" | "title" | "addedAt" | "lastPlayedAt" | "duration" | "size";

export const VIDEO_SORTS: readonly VideoSort[] = [
  "default",
  "title",
  "addedAt",
  "lastPlayedAt",
  "duration",
  "size",
];

export type VideoOrder = "default" | "asc" | "desc";

export const VIDEO_ORDERS: readonly VideoOrder[] = ["default", "asc", "desc"];

/** VideoItem（video/list 项；`path` 绝对本地路径，`thumbPath` 为 `<FILES_ROOT>` 相对 posix）。 */
export interface VideoItem {
  id: string;
  path: string;
  title: string;
  sizeBytes: number;
  durationMs: number;
  width: number;
  height: number;
  videoCodec: string | null;
  audioCodec: string | null;
  container: string | null;
  thumbPath: string | null;
  addedAt: string;
  tags: string[];
  watched: boolean;
  lastPositionMs: number;
  lastPlayedAt: string | null;
  playCount: number;
  missing: boolean;
  probed: boolean;
  probeError: string | null;
}

/** 同目录字幕登记项（format 为源文件格式；getSubtitle 时 srt 由内核转 WebVTT）。 */
export interface VideoSubtitleRecord {
  name: string;
  path: string;
  format: "srt" | "vtt" | "ass" | "ssa";
  lang?: string;
}

/** `video/getSubtitle` 返回：vtt（.srt 已转换）或 text（.ass/.ssa 转纯文本）。 */
export interface SubtitleText {
  id: string;
  name: string;
  format: "vtt" | "text";
  text: string;
}

export interface VideoPlaylist {
  id: string;
  name: string;
  itemIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface VideoScanResult {
  folder: string;
  total: number;
  added: number;
  updated: number;
  unchanged: number;
  missing: number;
  skipped: number;
  probed: number;
  degraded: number;
  errors: Array<{ path: string; message: string }>;
  durationMs: number;
  scannedAt: string;
}

export interface VideoAddResult {
  path: string;
  added: boolean;
  updated: boolean;
  item: VideoItem | null;
}

export interface VideoProbeResult {
  available: boolean;
  probed: boolean;
  error: string | null;
  item: VideoItem;
}

export interface GalleryIngestResult {
  assetId: string;
  deduped: boolean;
}

export interface VideoErrorInfo {
  code: string;
  message: string;
}

/** 解析后的字幕 cue（毫秒）。 */
export interface SubtitleCue {
  startMs: number;
  endMs: number;
  text: string;
}
