// panels/video/logic.ts — 视频/播放器面板的纯函数（W9-C）：媒体 URL、画中画 label/hash、字幕（VTT 解析 / 延迟平移 / 当前 cue）、
// 进度/时长/字节格式化、错误码文案、list options 构造。
// 媒体协议（不发明协议；与 src/panels/draw/logic.ts 同形态）：
//   · 本地绝对路径（视频文件）→ `http://mcmedia.localhost/library?path=<percent-encoded 绝对路径>`（库根形态，Rust protocol.rs）；
//   · `<FILES_ROOT>` 相对 posix（缩略图 `media/video/thumbs/<id>.<ext>`）→ `http://mcmedia.localhost/files/<rel>`。

import type { SubtitleCue, VideoFilter, VideoItem, VideoOrder, VideoSort } from "./types";

export const MCMEDIA_ORIGIN = "http://mcmedia.localhost";
const ALLOWED_FILES_TOPS: ReadonlySet<string> = new Set(["media", "generated"]);

/** 画中画窗口尺寸（与 shell/SecondaryWindowHost 的 PIP_WINDOW_SIZE 一致；面板不 import 壳内部）。 */
export const PIP_WINDOW = { width: 480, height: 300 } as const;

/** 倍速档位（0.5×–2×）。 */
export const PLAYBACK_RATES: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2];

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

/** 本地绝对路径 → mcmedia library URL（`?path=<percent-encoded>`）；UNC/相对路径拒绝。 */
export function libraryMediaUrl(absPath: string | null | undefined): string | null {
  if (typeof absPath !== "string") return null;
  const cleaned = absPath.trim();
  if (cleaned === "") return null;
  if (cleaned.startsWith("\\\\") || cleaned.startsWith("//")) return null;
  const isWindowsAbs = /^[A-Za-z]:[\\/]/.test(cleaned);
  const isPosixAbs = cleaned.startsWith("/");
  if (!isWindowsAbs && !isPosixAbs) return null;
  return `${MCMEDIA_ORIGIN}/library?path=${encodeURIComponent(cleaned)}`;
}

/** 视频可播 URL（缺失文件不可播）。 */
export function videoSourceUrl(item: Pick<VideoItem, "path" | "missing">): string | null {
  if (item.missing) return null;
  return libraryMediaUrl(item.path);
}

/** 海报缩略图 URL（thumbPath 为 `<FILES_ROOT>` 相对路径）。 */
export function videoThumbUrl(item: Pick<VideoItem, "thumbPath">): string | null {
  return filesMediaUrl(item.thumbPath);
}

/** 观看进度百分比（0..100；未知时长或未开始 → 0）。 */
export function progressPercent(item: Pick<VideoItem, "lastPositionMs" | "durationMs">): number {
  if (item.lastPositionMs <= 0 || item.durationMs <= 0) return 0;
  return Math.min(100, Math.max(0, (item.lastPositionMs / item.durationMs) * 100));
}

/** 队列中的下一项（按给定列表顺序；末尾 → null）。 */
export function nextInQueue(items: readonly VideoItem[], currentId: string): VideoItem | null {
  const idx = items.findIndex((it) => it.id === currentId);
  if (idx < 0) return null;
  return items[idx + 1] ?? null;
}

// ── 画中画（#/video?mini=<id> → label `pip-<id>`，与 SecondaryWindowHost.detectSecondaryLaunch 同规则）──

/** 把任意 id 净化成 Tauri label 安全片段（[A-Za-z0-9_-]，≤32 字符，非空）。 */
export function sanitizeLabelPart(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned === "" ? "window" : cleaned;
}

/** 画中画窗口 label：`pip-<sanitized id>`（满足 capabilities 的 pip-* 前缀）。 */
export function pipLabel(id: string): string {
  return `pip-${sanitizeLabelPart(id)}`;
}

/** 画中画窗口要加载的 hash：`#/video?mini=<id>`（encodeURIComponent 保参）。 */
export function pipHash(id: string): string {
  return `#/video?mini=${encodeURIComponent(id)}`;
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

/** 时长角标（未知/0 → `--:--`）。 */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "--:--";
  return formatMs(ms);
}

/** 字节数 → `B / KB / MB / GB`（1 位小数）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let unit: string = units[0];
  for (let i = 1; i < units.length && value >= 1024; i++) {
    value /= 1024;
    unit = units[i] ?? "TB";
  }
  return `${value.toFixed(1)} ${unit}`;
}

/** 分辨率文案（未知宽高 → 空串）。 */
export function formatResolution(width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return "";
  return `${Math.round(width)}×${Math.round(height)}`;
}

/** 字幕延迟文案（毫秒 → `+0.5s` / `-1.0s` / `0.0s`）。 */
export function formatDelay(ms: number): string {
  const sec = Number.isFinite(ms) ? ms / 1000 : 0;
  if (sec > 0) return `+${sec.toFixed(1)}s`;
  return `${sec.toFixed(1)}s`;
}

// ── 字幕：WebVTT 解析 / 延迟平移 / 当前 cue ─────────────────────────────────

const TIME_TOKEN = /(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
const TIME_TOKEN_GLOBAL = /(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/g;

/** 单个时间 token → 毫秒（支持 `hh:mm:ss.mmm` / `mm:ss.mmm` / `hh:mm:ss,mmm`）。 */
export function parseTimeToken(token: string): number | null {
  const m = TIME_TOKEN.exec(token);
  if (m === null) return null;
  const hours = m[1] !== undefined ? Number(m[1]) : 0;
  const minutes = Number(m[2] ?? "0");
  const seconds = Number(m[3] ?? "0");
  const frac = Number((m[4] ?? "0").padEnd(3, "0").slice(0, 3));
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + frac;
}

/** 毫秒 → WebVTT 时间戳 `hh:mm:ss.mmm`（负值钳到 0）。 */
export function formatVttTime(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
  const h = Math.floor(safe / 3_600_000);
  const m = Math.floor((safe % 3_600_000) / 60_000);
  const s = Math.floor((safe % 60_000) / 1000);
  const milli = safe % 1000;
  const pad = (n: number, len: number): string => String(n).padStart(len, "0");
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}.${pad(milli, 3)}`;
}

/** 去掉内联标记（`<i>` / `<c.color>` 等）并解码常见实体。 */
function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .trim();
}

/** 解析 WebVTT（内核对 .srt 已转 WebVTT）→ cues（按开始时间升序）。NOTE/STYLE/REGION 块忽略。 */
export function parseVttCues(text: string): SubtitleCue[] {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const out: SubtitleCue[] = [];
  for (const block of normalized.split(/\n{2,}/)) {
    const trimmed = block.trim();
    if (trimmed === "") continue;
    const lines = trimmed.split("\n");
    const first = (lines[0] ?? "").trim().toUpperCase();
    if (first.startsWith("WEBVTT") || first.startsWith("NOTE") || first.startsWith("STYLE")) {
      // WEBVTT 头可能带说明行；同一块里若紧跟 cue 行也照常解析
      const arrowIdx = lines.findIndex((line) => line.includes("-->"));
      if (arrowIdx < 0) continue;
      lines.splice(0, arrowIdx);
    }
    const arrowIdx = lines.findIndex((line) => line.includes("-->"));
    if (arrowIdx < 0) continue;
    const timing = lines[arrowIdx] ?? "";
    const arrow = timing.indexOf("-->");
    const left = timing.slice(0, arrow);
    const right = timing.slice(arrow + 3);
    const startMs = parseTimeToken(left);
    const endMs = parseTimeToken(right);
    if (startMs === null || endMs === null) continue;
    const cueText = cleanCueText(lines.slice(arrowIdx + 1).join("\n"));
    if (cueText === "") continue;
    out.push({ startMs, endMs: Math.max(startMs, endMs), text: cueText });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** 纯文本字幕（.ass/.ssa 经内核转纯文本）→ 非空行。 */
export function parsePlainSubtitle(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** 把 WebVTT 的全部时间戳平移 delayMs（正数 = 字幕延后出现；负值钳到 0）。 */
export function shiftVtt(text: string, delayMs: number): string {
  if (!Number.isFinite(delayMs) || delayMs === 0) return text;
  return text.replace(TIME_TOKEN_GLOBAL, (token: string) => {
    const ms = parseTimeToken(token);
    return ms === null ? token : formatVttTime(ms + delayMs);
  });
}

/**
 * 当前应显示的字幕文本：视频时间 positionMs 减去延迟 delayMs（正延迟 → 字幕更晚出现）；
 * 命中 [startMs, endMs) 的 cue；多条命中取第一条；无 → 空串。
 */
export function activeCueText(
  cues: readonly SubtitleCue[],
  positionMs: number,
  delayMs = 0
): string {
  const t = positionMs - delayMs;
  for (const cue of cues) {
    if (t >= cue.startMs && t < cue.endMs) return cue.text;
  }
  return "";
}

// ── 错误码 → 文案 key ─────────────────────────────────────────────────────

const ERROR_KEYS: Record<string, string> = {
  "ui/empty-path": "panel.video.folder.invalid",
  "ui/not-folder": "panel.video.folder.notDir",
  "ui/host-check-failed": "panel.video.folder.checkFailed",
  "ui/pip-failed": "panel.video.err.pipFailed",
  "video/unsupported-file": "panel.video.err.unsupported",
  "video/path-not-found": "panel.video.err.pathNotFound",
  "video/not-found": "panel.video.err.notFound",
  "video/playlist-not-found": "panel.video.err.playlistNotFound",
  "video/subtitle-not-found": "panel.video.err.subtitleNotFound",
  "video/files-root-unavailable": "panel.video.err.filesRoot",
  "video/not-ready": "panel.video.err.notReady",
  "video/invalid-argument": "panel.video.err.invalidArgument",
  "gallery/invalid-argument": "panel.video.err.captureInvalid",
  "gallery/unsupported-image": "panel.video.err.captureInvalid",
  "gallery/image-too-large": "panel.video.err.captureInvalid",
  "gallery/files-root-unavailable": "panel.video.err.filesRoot",
};

/** 内核错误码 → 本分片文案 key；未知码回退通用前缀。 */
export function videoErrorKey(code: string): string {
  return ERROR_KEYS[code] ?? "panel.video.err.prefix";
}

// ── video/list 的 options 构造（只带有值的过滤键）─────────────────────────

export interface VideoListQuery {
  filter?: VideoFilter;
  query?: string;
  playlistId?: string;
  tag?: string;
  sort?: VideoSort;
  order?: VideoOrder;
}

export function buildListOptions(input: VideoListQuery): Record<string, string> {
  const out: Record<string, string> = {};
  if (input.filter !== undefined) out.filter = input.filter;
  const query = input.query?.trim() ?? "";
  if (query !== "") out.query = query;
  if (input.playlistId !== undefined && input.playlistId !== "") out.playlistId = input.playlistId;
  if (input.tag !== undefined && input.tag !== "") out.tag = input.tag;
  if (input.sort !== undefined && input.sort !== "default") out.sort = input.sort;
  if (input.order !== undefined && input.order !== "default") out.order = input.order;
  return out;
}

/** 标签列表里收集去重后的全部标签（按出现次数降序 → 字典序）。 */
export function collectTags(items: readonly VideoItem[]): Array<{ tag: string; count: number }> {
  const map = new Map<string, number>();
  for (const item of items) {
    for (const tag of item.tags) {
      if (tag === "") continue;
      map.set(tag, (map.get(tag) ?? 0) + 1);
    }
  }
  return [...map.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
