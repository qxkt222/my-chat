// panels/music/types.ts — 音乐/播客面板（W9-C）的领域类型（与 kernel-music 返回形状对齐；只经 `music` ns 读写）。

import type { PlaybackMode } from "@/shell/nowplaying";

export type { PlaybackMode };

/** `music/listTracks` 的排序键（★ wire args 逐字对齐 docs/kernel-namespaces.md §5 music）。 */
export type TrackSort = "default" | "title" | "artist" | "album" | "addedAt" | "duration";

export const TRACK_SORTS: readonly TrackSort[] = [
  "default",
  "title",
  "artist",
  "album",
  "addedAt",
  "duration",
];

/** Track（music/listTracks 项；`path` 为绝对本地路径，`coverPath` 为 `<FILES_ROOT>` 相对 posix）。 */
export interface Track {
  id: string;
  path: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string | null;
  trackNo: number | null;
  year: number | null;
  genre: string | null;
  durationMs: number;
  coverPath: string | null;
  lyricsPath: string | null;
  addedAt: string;
  missing: boolean;
}

export interface Album {
  name: string;
  artist: string;
  year: number | null;
  trackCount: number;
  durationMs: number;
  coverPath: string | null;
}

export interface Artist {
  name: string;
  albumCount: number;
  trackCount: number;
  durationMs: number;
}

export interface AlbumDetail {
  name: string;
  artist: string | null;
  tracks: Track[];
  durationMs: number;
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Show {
  id: string;
  feedUrl: string;
  title: string;
  author: string | null;
  imageUrl: string | null;
  description: string | null;
  lastFetchedAt: string | null;
}

export interface Episode {
  id: string;
  showId: string;
  guid: string;
  title: string;
  description: string | null;
  audioUrl: string;
  durationMs: number | null;
  publishedAt: string | null;
  downloadedPath: string | null;
  playedMs: number;
  played: boolean;
}

export interface LyricsResult {
  trackId: string;
  lyricsPath: string | null;
  text: string | null;
  source: "lrc" | "embedded" | null;
}

export interface Cue {
  kind: "track" | "episode";
  id: string;
}

/** `music/getPlayerState` 返回（W6-E 裁决⑤ 增 `paused`）。 */
export interface PlayerState {
  current: Cue | null;
  positionMs: number;
  queue: Cue[];
  queueIndex: number;
  mode: PlaybackMode;
  volume: number;
  paused: boolean;
}

/** `music/setPlayerState` 的局部 patch。 */
export interface PlayerStatePatch {
  current?: Cue | null;
  positionMs?: number;
  queue?: Cue[];
  queueIndex?: number;
  mode?: PlaybackMode;
  volume?: number;
  paused?: boolean;
}

export interface ScanResult {
  folder: string;
  total: number;
  added: number;
  updated: number;
  unchanged: number;
  missing: number;
  skipped: number;
  errors: Array<{ path: string; message: string }>;
  durationMs: number;
  scannedAt: string;
}

export interface ScanStatus {
  running: boolean;
  folder: string;
  phase: string;
  processed: number;
  total: number;
  lastError?: string;
}

export interface LyricsLine {
  timeMs: number;
  text: string;
}

export interface MusicErrorInfo {
  code: string;
  message: string;
}

/** 左侧资料库分区。 */
export type LibrarySection = "tracks" | "albums" | "artists" | "playlists" | "podcasts" | "folders";

export const LIBRARY_SECTIONS: readonly LibrarySection[] = [
  "tracks",
  "albums",
  "artists",
  "playlists",
  "podcasts",
  "folders",
];
