/**
 * @mychat/kernel-video — dependency-free core for the `video` namespace (00-FREEZE §5.1 #22, §5.2 #26,
 * design 03 §4.6): local video library, watch progress, thumbnails, playlists, subtitle registration.
 *
 * Storage: `mychat_video` (per-record) — items / playlists + global `{schemaVersion, libraryRoots}`.
 * Files: thumbnails `<FILES_ROOT>/media/video/thumbs/<id>.<ext>` (written from a caller-provided frame
 * `saveThumb`, or later by ffmpeg when the optional component is installed).
 *
 * Probing: ffprobe is an OPTIONAL component (`%APPDATA%\com.my-chat\components\ffmpeg\ffprobe.exe`, or
 * `MYCHAT_COMPONENTS_DIR` / `MYCHAT_FFPROBE` / explicit path). When it is absent or fails the file is
 * still registered — degraded with `probed:false`, `durationMs:0`, `width/height:0` — never an error.
 */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const PACKAGE = '@mychat/kernel-video'

export const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.wmv', '.flv', '.ts', '.m2ts', '.mts', '.3gp', '.ogv', '.mpg', '.mpeg']
export const SUBTITLE_EXTENSIONS = ['.srt', '.vtt', '.ass', '.ssa'] as const

export const VIDEO_FILTERS = ['all', 'recent', 'continue', 'watched', 'unwatched'] as const
export const MAX_THUMB_BYTES = 5 * 1024 * 1024
export const FFPROBE_TIMEOUT_MS = 15_000
export const MAX_SCAN_ERRORS = 50

// ── key escaping / ids ───────────────────────────────────────────────────────────────────────────

export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') {
      out += ch
    } else {
      out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
    }
  }
  return out
}

export function unk(key: string): string {
  let out = ''
  for (let i = 0; i < key.length; i += 1) {
    if (key[i] === '_' && i + 4 < key.length && /^[0-9A-Fa-f]{4}$/.test(key.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(key.slice(i + 1, i + 5), 16))
      i += 4
    } else {
      out += key[i]
    }
  }
  return out
}

export function sha1Hex(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex')
}

export function pathKey(absPath: string): string {
  const normalized = path.resolve(absPath).replace(/\\/g, '/')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function itemIdFor(absPath: string): string {
  return 'vid-' + sha1Hex(pathKey(absPath)).slice(0, 16)
}

export function isVideoPath(filePath: string): boolean {
  return VIDEO_EXTENSIONS.includes(path.extname(filePath).toLowerCase())
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '')
}

export function videoError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.name = 'VideoError'
  error.code = code
  return error
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw videoError('video/invalid-argument', `${name} must be a non-empty string`)
  return value.trim()
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.min(max, Math.max(min, n))
}

// ── table interfaces ─────────────────────────────────────────────────────────────────────────────

export interface KvTableLike<T = any> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void> | void
  delete(key: string): Promise<unknown> | unknown
  entries(): Iterable<[string, T]>
}

export interface GlobalLike<T = any> {
  get(): T
  set(value: T): Promise<void> | void
}

export interface SubtitleRecord {
  name: string
  path: string
  format: 'srt' | 'vtt' | 'ass' | 'ssa'
  lang?: string
  [k: string]: unknown
}

export interface VideoItemRecord {
  id: string
  path: string
  title: string
  sizeBytes: number
  durationMs: number
  width: number
  height: number
  videoCodec?: string | null
  audioCodec?: string | null
  container?: string | null
  thumbPath?: string | null
  addedAt: string
  tags: string[]
  watched: boolean
  lastPositionMs: number
  lastPlayedAt?: string | null
  playCount: number
  missing: boolean
  probed?: boolean
  probeError?: string | null
  subtitles?: SubtitleRecord[]
  mtimeMs?: number
  [k: string]: unknown
}

export interface VideoPlaylistRecord {
  id: string
  name: string
  itemIds: string[]
  createdAt: string
  updatedAt: string
  [k: string]: unknown
}

export interface VideoGlobal {
  schemaVersion: 1
  libraryRoots: string[]
  [k: string]: unknown
}

// ── ffprobe (optional component) ─────────────────────────────────────────────────────────────────

export interface VideoProbeResult {
  durationMs: number
  width: number
  height: number
  videoCodec: string | null
  audioCodec: string | null
  container: string | null
}

export interface ProbeOutcome {
  available: boolean
  probe?: VideoProbeResult
  error?: string
}

export type VideoProber = (absPath: string, options?: { ffprobePath?: string }) => Promise<ProbeOutcome>

/** Directory holding optional shared components (`MYCHAT_COMPONENTS_DIR`, else `%APPDATA%\com.my-chat\components`). */
export function resolveComponentsDir(env: Record<string, string | undefined> = process.env): string {
  const override = typeof env.MYCHAT_COMPONENTS_DIR === 'string' && env.MYCHAT_COMPONENTS_DIR.trim() !== '' ? env.MYCHAT_COMPONENTS_DIR.trim() : ''
  if (override !== '') return override
  const appData = typeof env.APPDATA === 'string' && env.APPDATA.trim() !== '' ? env.APPDATA.trim() : ''
  if (appData !== '') return path.join(appData, 'com.my-chat', 'components')
  return ''
}

/** Resolve the optional ffprobe binary; null when the component is not installed. */
export function resolveFfprobePath(explicit?: unknown, env: Record<string, string | undefined> = process.env): string | null {
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit.trim()
  const fromEnv = typeof env.MYCHAT_FFPROBE === 'string' && env.MYCHAT_FFPROBE.trim() !== '' ? env.MYCHAT_FFPROBE.trim() : ''
  if (fromEnv !== '') return fromEnv
  const dir = resolveComponentsDir(env)
  if (dir === '') return null
  const candidate = path.join(dir, 'ffmpeg', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
  return existsSync(candidate) ? candidate : null
}

/** Parse `ffprobe -print_format json -show_format -show_streams` stdout into a normalized probe. */
export function parseFfprobeJson(text: string): VideoProbeResult | null {
  let doc: any
  try {
    doc = JSON.parse(text)
  } catch {
    return null
  }
  if (doc === null || typeof doc !== 'object') return null
  const streams: any[] = Array.isArray(doc.streams) ? doc.streams : []
  const video = streams.find((s) => s?.codec_type === 'video')
  const audio = streams.find((s) => s?.codec_type === 'audio')
  const format = doc.format !== null && typeof doc.format === 'object' ? doc.format : {}
  const durationSec = Number(format.duration ?? video?.duration ?? 0)
  const durationMs = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec * 1000) : 0
  const width = Number(video?.width)
  const height = Number(video?.height)
  return {
    durationMs,
    width: Number.isFinite(width) && width > 0 ? Math.round(width) : 0,
    height: Number.isFinite(height) && height > 0 ? Math.round(height) : 0,
    videoCodec: typeof video?.codec_name === 'string' ? video.codec_name : null,
    audioCodec: typeof audio?.codec_name === 'string' ? audio.codec_name : null,
    container: typeof format.format_name === 'string' ? format.format_name.split(',')[0]!.trim() : null,
  }
}

/** Default prober: run the optional ffprobe binary. Missing component → `{available:false}` (degrade). */
export async function probeWithFfprobe(absPath: string, options?: { ffprobePath?: string }): Promise<ProbeOutcome> {
  const ffprobe = resolveFfprobePath(options?.ffprobePath)
  if (ffprobe === null) return { available: false }
  return new Promise((resolve) => {
    try {
      execFile(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', absPath], { timeout: FFPROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        if (error) {
          resolve({ available: true, error: errorMessage(error) })
          return
        }
        const parsed = parseFfprobeJson(String(stdout ?? ''))
        if (parsed === null) resolve({ available: true, error: 'ffprobe output is not valid JSON' })
        else resolve({ available: true, probe: parsed })
      })
    } catch (error) {
      resolve({ available: true, error: errorMessage(error) })
    }
  })
}

// ── subtitle helpers (pure) ──────────────────────────────────────────────────────────────────────

function pad2(n: number): string {
  return String(Math.max(0, Math.trunc(n))).padStart(2, '0')
}

/** Normalize one SRT timestamp (`00:01:02,345` or `01:02,345`) to WebVTT form `HH:MM:SS.mmm`. */
function srtTimeToVtt(raw: string): string {
  const m = /^\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*$/.exec(raw)
  if (m !== null) return `${pad2(Number(m[1]))}:${m[2]}:${m[3]}.${m[4]!.padEnd(3, '0')}`
  const m2 = /^\s*(\d{1,2}):(\d{2})[,.](\d{1,3})\s*$/.exec(raw)
  if (m2 !== null) return `00:${pad2(Number(m2[1]))}:${m2[2]}.${m2[3]!.padEnd(3, '0')}`
  return raw.replace(',', '.').trim()
}

/** Convert SubRip (`.srt`) text to WebVTT (`WEBVTT` header + dot-decimal timestamps). */
export function srtToVtt(srt: string): string {
  const text = String(srt ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter((b) => b !== '')
  const out: string[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    const next: string[] = []
    for (const line of lines) {
      const arrow = line.indexOf('-->')
      if (arrow >= 0) {
        const left = line.slice(0, arrow).trim()
        const rightRest = line.slice(arrow + 3).trim()
        const rightParts = rightRest.split(/\s+/)
        const right = srtTimeToVtt(rightParts[0] ?? '')
        const settings = rightParts.slice(1).join(' ')
        next.push(`${srtTimeToVtt(left)} --> ${right}${settings !== '' ? ` ${settings}` : ''}`)
      } else if (/^\d+$/.test(line.trim()) && lines.indexOf(line) === 0) {
        next.push(line.trim())
      } else {
        next.push(line)
      }
    }
    out.push(next.join('\n'))
  }
  return `WEBVTT\n\n${out.join('\n\n')}${out.length > 0 ? '\n' : ''}`
}

/** Strip ASS/SSA override tags + convert escapes to plain text. */
export function assTextToPlain(raw: string): string {
  return String(raw ?? '')
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .trim()
}

/** Extract plain dialogue text from an `.ass`/`.ssa` script (Events section, Text field). */
export function assToText(ass: string): string {
  const lines = String(ass ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  let inEvents = false
  let textIndex = -1
  let fieldCount = 0
  const out: string[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('[') && line.endsWith(']')) {
      inEvents = line.toLowerCase() === '[events]'
      continue
    }
    if (!inEvents) continue
    if (line.toLowerCase().startsWith('format:')) {
      const fields = line.slice('format:'.length).split(',').map((f) => f.trim().toLowerCase())
      textIndex = fields.indexOf('text')
      fieldCount = fields.length
      continue
    }
    if (line.toLowerCase().startsWith('dialogue:')) {
      const payload = raw.slice(raw.indexOf(':') + 1).trimStart()
      const parts = payload.split(',')
      const text = textIndex >= 0 && fieldCount > 0 ? parts.slice(textIndex).join(',') : parts.slice(9).join(',')
      const plain = assTextToPlain(text)
      if (plain !== '') out.push(plain)
    }
  }
  return out.join('\n')
}

// ── filesystem walk ──────────────────────────────────────────────────────────────────────────────

export async function walkVideoFiles(root: string): Promise<string[]> {
  const out: string[] = []
  const visit = async (dir: string): Promise<void> => {
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) await visit(abs)
      else if (entry.isFile() && isVideoPath(entry.name)) out.push(abs)
    }
  }
  await visit(root)
  return out
}

/** Subtitle files next to a video: `<base>.<ext>` or `<base>.<lang>.<ext>` (case-insensitive). */
export async function findSiblingSubtitles(absVideoPath: string): Promise<SubtitleRecord[]> {
  const dir = path.dirname(absVideoPath)
  const base = path.basename(absVideoPath, path.extname(absVideoPath)).toLowerCase()
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  const out: SubtitleRecord[] = []
  for (const name of entries.sort()) {
    const lower = name.toLowerCase()
    const ext = path.extname(lower)
    if (!(SUBTITLE_EXTENSIONS as readonly string[]).includes(ext)) continue
    const stem = lower.slice(0, lower.length - ext.length)
    if (stem === base) out.push({ name, path: path.join(dir, name), format: ext.slice(1) as SubtitleRecord['format'] })
    else if (stem.startsWith(base + '.')) {
      const lang = stem.slice(base.length + 1)
      if (lang !== '' && !lang.includes('.')) out.push({ name, path: path.join(dir, name), format: ext.slice(1) as SubtitleRecord['format'], lang })
    }
  }
  return out
}

export function normalizeTags(tags: unknown): string[] {
  if (tags === undefined || tags === null) return []
  if (!Array.isArray(tags)) throw videoError('video/invalid-argument', 'tags must be an array of strings')
  const out: string[] = []
  for (const raw of tags) {
    if (typeof raw !== 'string') throw videoError('video/invalid-argument', 'tags must be an array of strings')
    const clean = raw.trim().slice(0, 64)
    if (clean !== '' && !out.includes(clean)) out.push(clean)
    if (out.length >= 64) break
  }
  return out
}

// ── scan results ─────────────────────────────────────────────────────────────────────────────────

export interface VideoScanResult {
  folder: string
  total: number
  added: number
  updated: number
  unchanged: number
  missing: number
  skipped: number
  probed: number
  degraded: number
  errors: Array<{ path: string; message: string }>
  durationMs: number
  scannedAt: string
}

export interface VideoCoreDeps {
  items: KvTableLike<VideoItemRecord>
  playlists: KvTableLike<VideoPlaylistRecord>
  global: GlobalLike<VideoGlobal>
  filesRoot: string | null
  now?: () => number
  probeVideo?: VideoProber
  ffprobePath?: string
}

function publicItem(rec: VideoItemRecord): VideoItemRecord {
  return { ...rec, tags: [...(rec.tags ?? [])], ...(rec.subtitles !== undefined ? { subtitles: rec.subtitles.map((s) => ({ ...s })) } : {}) }
}

export class VideoCore {
  private readonly now: () => number
  private readonly prober: VideoProber

  constructor(private readonly deps: VideoCoreDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.prober = deps.probeVideo ?? probeWithFfprobe
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString()
  }

  private fsRoot(what: string): string {
    if (this.deps.filesRoot === null || this.deps.filesRoot === undefined || this.deps.filesRoot === '') {
      throw videoError('video/files-root-unavailable', `文件库目录不可用（MYCHAT_DATA_ROOT / DSH_HOME 未设置），无法${what}`)
    }
    return this.deps.filesRoot
  }

  private globalState(): VideoGlobal {
    const g = this.deps.global.get() as any
    return { schemaVersion: 1, libraryRoots: Array.isArray(g?.libraryRoots) ? g.libraryRoots.filter((r: unknown) => typeof r === 'string' && r !== '') : [], ...(g !== null && typeof g === 'object' ? g : {}) } as VideoGlobal
  }

  private async saveGlobal(next: VideoGlobal): Promise<void> {
    await this.deps.global.set({ ...next, schemaVersion: 1 })
  }

  private allItems(): VideoItemRecord[] {
    const out: VideoItemRecord[] = []
    for (const [, rec] of this.deps.items.entries()) if (rec !== null && typeof rec === 'object' && typeof rec.id === 'string') out.push(rec)
    return out
  }

  private allPlaylists(): VideoPlaylistRecord[] {
    const out: VideoPlaylistRecord[] = []
    for (const [, rec] of this.deps.playlists.entries()) if (rec !== null && typeof rec === 'object' && typeof rec.id === 'string') out.push(rec)
    return out
  }

  private async addRoot(root: string): Promise<void> {
    const g = this.globalState()
    const key = pathKey(root)
    if (g.libraryRoots.some((r) => pathKey(r) === key)) return
    g.libraryRoots.push(path.resolve(root))
    await this.saveGlobal(g)
  }

  async listLibraryRoots(): Promise<string[]> {
    return [...this.globalState().libraryRoots]
  }

  /** Register one file: probe (optional ffprobe, degrades) and upsert the item. */
  private async registerFile(abs: string, fstat: any, prev: VideoItemRecord | undefined, options: any, result: VideoScanResult): Promise<void> {
    const id = prev?.id ?? itemIdFor(abs)
    const mtimeMs = Math.trunc(fstat.mtimeMs)
    let probed = false
    let probeError: string | null = prev?.probeError ?? null
    let durationMs = prev?.durationMs ?? 0
    let width = prev?.width ?? 0
    let height = prev?.height ?? 0
    let videoCodec = prev?.videoCodec ?? null
    let audioCodec = prev?.audioCodec ?? null
    let container = prev?.container ?? null
    if (options?.probe !== false) {
      try {
        const outcome = await this.prober(abs, { ffprobePath: this.deps.ffprobePath })
        if (outcome.available && outcome.probe !== undefined) {
          probed = true
          probeError = null
          durationMs = outcome.probe.durationMs
          width = outcome.probe.width
          height = outcome.probe.height
          videoCodec = outcome.probe.videoCodec
          audioCodec = outcome.probe.audioCodec
          container = outcome.probe.container
        } else if (outcome.available) {
          probeError = outcome.error ?? 'probe failed'
          probed = false
        } else {
          probed = false
          probeError = null // ffprobe component not installed: degraded registration, not an error
        }
      } catch (error) {
        probeError = errorMessage(error)
      }
    } else if (prev?.probed === true) {
      probed = true
    }
    result.probed += probed ? 1 : 0
    result.degraded += probed ? 0 : 1
    const rec: VideoItemRecord = {
      id,
      path: abs,
      title: prev?.title ?? path.basename(abs, path.extname(abs)),
      sizeBytes: fstat.size,
      durationMs,
      width,
      height,
      videoCodec,
      audioCodec,
      container,
      thumbPath: prev?.thumbPath ?? null,
      addedAt: prev?.addedAt ?? this.nowIso(),
      tags: [...(prev?.tags ?? [])],
      watched: prev?.watched ?? false,
      lastPositionMs: prev?.lastPositionMs ?? 0,
      lastPlayedAt: prev?.lastPlayedAt ?? null,
      playCount: prev?.playCount ?? 0,
      missing: false,
      probed,
      probeError,
      subtitles: prev?.subtitles ?? [],
      mtimeMs,
    }
    await this.deps.items.put(k(id), rec)
    if (prev === undefined) result.added += 1
    else result.updated += 1
  }

  /** `scan(folder, {force?, probe?, ffprobePath?})` → VideoScanResult (incremental; marks vanished items missing). */
  async scan(folder: unknown, options?: any): Promise<VideoScanResult> {
    const absRoot = path.resolve(requireString(folder, 'folder'))
    let rootStat: any
    try {
      rootStat = await stat(absRoot)
    } catch {
      throw videoError('video/path-not-found', `视频文件夹不存在: ${absRoot}`)
    }
    if (!rootStat.isDirectory()) throw videoError('video/path-not-found', `不是文件夹: ${absRoot}`)
    const startedAt = this.now()
    const result: VideoScanResult = { folder: absRoot, total: 0, added: 0, updated: 0, unchanged: 0, missing: 0, skipped: 0, probed: 0, degraded: 0, errors: [], durationMs: 0, scannedAt: '' }
    const files = await walkVideoFiles(absRoot)
    result.total = files.length
    const existing = new Map<string, VideoItemRecord>()
    for (const rec of this.allItems()) existing.set(pathKey(rec.path), rec)
    const seen = new Set<string>()
    for (const abs of files) {
      const key = pathKey(abs)
      if (seen.has(key)) continue
      seen.add(key)
      let fstat: any
      try {
        fstat = await stat(abs)
      } catch {
        result.skipped += 1
        continue
      }
      const prev = existing.get(key)
      if (options?.force !== true && prev !== undefined && prev.missing === false && prev.sizeBytes === fstat.size && prev.mtimeMs === Math.trunc(fstat.mtimeMs) && prev.probed === true) {
        result.unchanged += 1
        continue
      }
      if (options?.force !== true && prev !== undefined && prev.missing === false && prev.sizeBytes === fstat.size && prev.mtimeMs === Math.trunc(fstat.mtimeMs) && prev.probed === false && options?.probe !== true) {
        result.unchanged += 1
        continue
      }
      try {
        await this.registerFile(abs, fstat, prev, options, result)
      } catch (error) {
        result.skipped += 1
        if (result.errors.length < MAX_SCAN_ERRORS) result.errors.push({ path: abs, message: errorMessage(error) })
      }
    }
    const rootPrefix = pathKey(absRoot).replace(/\/+$/, '') + '/'
    for (const rec of existing.values()) {
      const key = pathKey(rec.path)
      if (!key.startsWith(rootPrefix)) continue
      if (seen.has(key)) continue
      if (rec.missing === true) continue
      await this.deps.items.put(k(rec.id), { ...rec, missing: true })
      result.missing += 1
    }
    await this.addRoot(absRoot)
    result.durationMs = Math.max(0, this.now() - startedAt)
    result.scannedAt = this.nowIso()
    return result
  }

  /** `add(path, {probe?})` — a single video file (delegates to scan when given a directory). */
  async add(filePath: unknown, options?: any): Promise<{ path: string; added: boolean; updated: boolean; item: VideoItemRecord }> {
    const abs = path.resolve(requireString(filePath, 'path'))
    let fstat: any
    try {
      fstat = await stat(abs)
    } catch {
      throw videoError('video/path-not-found', `视频文件不存在: ${abs}`)
    }
    if (fstat.isDirectory()) {
      const scanned = await this.scan(abs, options)
      const items = this.allItems().filter((it) => pathKey(it.path).startsWith(pathKey(abs).replace(/\/+$/, '') + '/'))
      return { path: abs, added: scanned.added > 0, updated: scanned.updated > 0, item: items[0] ?? (null as any) }
    }
    if (!isVideoPath(abs)) throw videoError('video/unsupported-file', `不是支持的视频文件: ${path.basename(abs)}`)
    const prev = this.deps.items.get(k(itemIdFor(abs)))
    const counter: VideoScanResult = { folder: path.dirname(abs), total: 1, added: 0, updated: 0, unchanged: 0, missing: 0, skipped: 0, probed: 0, degraded: 0, errors: [], durationMs: 0, scannedAt: '' }
    await this.registerFile(abs, fstat, prev, options, counter)
    const rec = this.deps.items.get(k(itemIdFor(abs)))!
    return { path: abs, added: prev === undefined, updated: prev !== undefined, item: publicItem(rec) }
  }

  /** `remove(id)` — drop the library entry (file on disk is untouched) and detach it from playlists. */
  async remove(id: unknown): Promise<{ id: string; removed: boolean; removedFromPlaylists: number }> {
    const iid = requireString(id, 'id')
    const removed = (await this.deps.items.delete(k(iid))) !== false
    let removedFromPlaylists = 0
    for (const pl of this.allPlaylists()) {
      if (!pl.itemIds.includes(iid)) continue
      await this.deps.playlists.put(k(pl.id), { ...pl, itemIds: pl.itemIds.filter((x) => x !== iid), updatedAt: this.nowIso() })
      removedFromPlaylists += 1
    }
    return { id: iid, removed, removedFromPlaylists }
  }

  /** Remove a library root; items under it are dropped unless `options.keepTracks === true` (kept as-is). */
  async removeFolder(folder: unknown, options?: any): Promise<{ folder: string; removedRoot: boolean; removedItems: number }> {
    const absRoot = path.resolve(requireString(folder, 'folder'))
    const rootKey = pathKey(absRoot)
    const g = this.globalState()
    const before = g.libraryRoots.length
    g.libraryRoots = g.libraryRoots.filter((r) => pathKey(r) !== rootKey)
    const removedRoot = g.libraryRoots.length !== before
    if (removedRoot) await this.saveGlobal(g)
    let removedItems = 0
    if (options?.keepTracks !== true) {
      const prefix = rootKey.replace(/\/+$/, '') + '/'
      for (const rec of this.allItems()) {
        if (pathKey(rec.path).startsWith(prefix)) {
          removedItems += 1
          await this.remove(rec.id)
        }
      }
    }
    return { folder: absRoot, removedRoot, removedItems }
  }

  async get(id: unknown): Promise<VideoItemRecord | null> {
    const rec = this.deps.items.get(k(requireString(id, 'id')))
    return rec === undefined ? null : publicItem(rec)
  }

  /** `list({filter?, query?, playlistId?, tag?, sort?, order?, includeMissing?})` → VideoItem[]. */
  async list(options?: any): Promise<VideoItemRecord[]> {
    const filter = typeof options?.filter === 'string' ? options.filter : 'all'
    if (!(VIDEO_FILTERS as readonly string[]).includes(filter)) throw videoError('video/invalid-argument', `filter must be one of ${VIDEO_FILTERS.join('|')}`)
    const query = typeof options?.query === 'string' ? options.query.trim().toLowerCase() : ''
    const tag = typeof options?.tag === 'string' ? options.tag : ''
    let playlistIds: Set<string> | null = null
    if (typeof options?.playlistId === 'string' && options.playlistId !== '') {
      const pl = this.deps.playlists.get(k(options.playlistId))
      if (pl === undefined) throw videoError('video/playlist-not-found', `playlist not found: ${options.playlistId}`)
      playlistIds = new Set(pl.itemIds)
    }
    const includeMissing = options?.includeMissing !== false
    let items = this.allItems().filter((it) => {
      if (!includeMissing && it.missing) return false
      if (playlistIds !== null && !playlistIds.has(it.id)) return false
      if (tag !== '' && !(it.tags ?? []).includes(tag)) return false
      if (query !== '' && !`${it.title} ${(it.tags ?? []).join(' ')}`.toLowerCase().includes(query)) return false
      switch (filter) {
        case 'recent':
          return true
        case 'continue':
          return it.lastPositionMs > 0 && it.watched !== true
        case 'watched':
          return it.watched === true
        case 'unwatched':
          return it.watched !== true
        default:
          return true
      }
    })
    const sort = typeof options?.sort === 'string' ? options.sort : filter === 'recent' ? 'addedAt' : filter === 'continue' ? 'lastPlayedAt' : 'title'
    const dir = options?.order === 'desc' ? -1 : options?.order === 'asc' ? 1 : sort === 'title' ? 1 : -1
    const cmp = (a: VideoItemRecord, b: VideoItemRecord): number => {
      switch (sort) {
        case 'addedAt':
          return dir * String(a.addedAt).localeCompare(String(b.addedAt)) || a.title.localeCompare(b.title)
        case 'lastPlayedAt':
          return dir * String(a.lastPlayedAt ?? '').localeCompare(String(b.lastPlayedAt ?? '')) || a.title.localeCompare(b.title)
        case 'duration':
          return dir * (a.durationMs - b.durationMs) || a.title.localeCompare(b.title)
        case 'size':
          return dir * (a.sizeBytes - b.sizeBytes) || a.title.localeCompare(b.title)
        case 'title':
        default:
          return dir * a.title.localeCompare(b.title) || dir * a.id.localeCompare(b.id)
      }
    }
    items = [...items].sort(cmp)
    return items.map(publicItem)
  }

  /** `update(id, {title?, tags?})` → VideoItem. */
  async update(id: unknown, patch: unknown): Promise<VideoItemRecord> {
    const cur = this.deps.items.get(k(requireString(id, 'id')))
    if (cur === undefined) throw videoError('video/not-found', `video item not found: ${String(id)}`)
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw videoError('video/invalid-argument', 'patch must be an object')
    const p = patch as Record<string, unknown>
    const next: VideoItemRecord = { ...cur }
    if ('title' in p) {
      if (typeof p.title !== 'string' || p.title.trim() === '') throw videoError('video/invalid-argument', 'title must be a non-empty string')
      next.title = p.title.trim().slice(0, 300)
    }
    if ('tags' in p) next.tags = normalizeTags(p.tags)
    await this.deps.items.put(k(next.id), next)
    return publicItem(next)
  }

  /**
   * `updateProgress(id, positionMs)` — remember the resume position. `watched` flips on at ≥90% of a known
   * duration; `playCount` increments when playback starts from scratch or seeks backwards (a new play).
   */
  async updateProgress(id: unknown, positionMs: unknown): Promise<VideoItemRecord> {
    const cur = this.deps.items.get(k(requireString(id, 'id')))
    if (cur === undefined) throw videoError('video/not-found', `video item not found: ${String(id)}`)
    if (typeof positionMs !== 'number' || !Number.isFinite(positionMs) || positionMs < 0) throw videoError('video/invalid-argument', 'positionMs must be a non-negative number')
    const duration = cur.durationMs > 0 ? cur.durationMs : 0
    const pos = duration > 0 ? Math.min(Math.round(positionMs), duration) : Math.round(positionMs)
    const watched = duration > 0 ? pos >= duration * 0.9 || cur.watched === true : cur.watched === true
    const prevPos = cur.lastPositionMs ?? 0
    const isNewPlay = pos > 0 && (prevPos === 0 || pos < prevPos)
    const next: VideoItemRecord = {
      ...cur,
      lastPositionMs: pos,
      lastPlayedAt: this.nowIso(),
      watched,
      playCount: (cur.playCount ?? 0) + (isNewPlay ? 1 : 0),
    }
    await this.deps.items.put(k(next.id), next)
    return publicItem(next)
  }

  async markWatched(id: unknown, watched: unknown): Promise<VideoItemRecord> {
    const cur = this.deps.items.get(k(requireString(id, 'id')))
    if (cur === undefined) throw videoError('video/not-found', `video item not found: ${String(id)}`)
    const flag = watched === true
    const duration = cur.durationMs > 0 ? cur.durationMs : 0
    const next: VideoItemRecord = flag
      ? { ...cur, watched: true, lastPositionMs: duration > 0 ? duration : cur.lastPositionMs ?? 0, lastPlayedAt: this.nowIso() }
      : { ...cur, watched: false, lastPositionMs: 0 }
    await this.deps.items.put(k(next.id), next)
    return publicItem(next)
  }

  /** Store a caller-provided thumbnail frame (base64) at `media/video/thumbs/<id>.<ext>`. */
  async saveThumb(id: unknown, dataBase64: unknown, options?: any): Promise<VideoItemRecord> {
    const cur = this.deps.items.get(k(requireString(id, 'id')))
    if (cur === undefined) throw videoError('video/not-found', `video item not found: ${String(id)}`)
    if (typeof dataBase64 !== 'string' || dataBase64.trim() === '') throw videoError('video/invalid-argument', 'dataBase64 must be a non-empty base64 string')
    const filesRoot = this.fsRoot('保存缩略图')
    const raw = dataBase64.trim().replace(/^data:[^;]+;base64,/, '')
    if (!/^[A-Za-z0-9+/=\s]+$/.test(raw)) throw videoError('video/invalid-argument', 'dataBase64 is not valid base64')
    const bytes = Buffer.from(raw.replace(/\s+/g, ''), 'base64')
    if (bytes.length === 0) throw videoError('video/invalid-argument', 'thumbnail data is empty')
    if (bytes.length > MAX_THUMB_BYTES) throw videoError('video/invalid-argument', `thumbnail exceeds ${MAX_THUMB_BYTES} bytes`)
    const mime = typeof options?.mime === 'string' ? options.mime.toLowerCase() : 'image/jpeg'
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg'
    const rel = `media/video/thumbs/${cur.id}.${ext}`
    const abs = path.join(filesRoot, 'media', 'video', 'thumbs', `${cur.id}.${ext}`)
    await mkdir(path.dirname(abs), { recursive: true })
    await writeFile(abs, bytes)
    const next: VideoItemRecord = { ...cur, thumbPath: rel }
    await this.deps.items.put(k(next.id), next)
    return publicItem(next)
  }

  /** Rescan sibling subtitle files for an item and persist the registered list. */
  async registerSubtitles(id: unknown): Promise<{ id: string; subtitles: SubtitleRecord[] }> {
    const cur = this.deps.items.get(k(requireString(id, 'id')))
    if (cur === undefined) throw videoError('video/not-found', `video item not found: ${String(id)}`)
    const subtitles = await findSiblingSubtitles(cur.path)
    await this.deps.items.put(k(cur.id), { ...cur, subtitles })
    return { id: cur.id, subtitles: subtitles.map((s) => ({ ...s })) }
  }

  async listSubtitles(id: unknown): Promise<SubtitleRecord[]> {
    const cur = this.deps.items.get(k(requireString(id, 'id')))
    if (cur === undefined) throw videoError('video/not-found', `video item not found: ${String(id)}`)
    return (cur.subtitles ?? []).map((s) => ({ ...s }))
  }

  /** Read a registered subtitle as WebVTT (`.srt`/`.vtt`) or plain text (`.ass`/`.ssa`). */
  async getSubtitle(id: unknown, name: unknown): Promise<{ id: string; name: string; format: 'vtt' | 'text'; text: string }> {
    const cur = this.deps.items.get(k(requireString(id, 'id')))
    if (cur === undefined) throw videoError('video/not-found', `video item not found: ${String(id)}`)
    const subtitleName = requireString(name, 'name')
    const sub = (cur.subtitles ?? []).find((s) => s.name === subtitleName)
    if (sub === undefined) throw videoError('video/subtitle-not-found', `subtitle not registered: ${subtitleName}`)
    let raw: string
    try {
      raw = await readFile(sub.path, 'utf8')
    } catch {
      throw videoError('video/subtitle-not-found', `subtitle file is unreadable: ${sub.name}`)
    }
    if (sub.format === 'vtt') return { id: cur.id, name: sub.name, format: 'vtt', text: raw }
    if (sub.format === 'srt') return { id: cur.id, name: sub.name, format: 'vtt', text: srtToVtt(raw) }
    return { id: cur.id, name: sub.name, format: 'text', text: assToText(raw) }
  }

  // ── playlists ────────────────────────────────────────────────────────────────────────────────

  async listPlaylists(): Promise<VideoPlaylistRecord[]> {
    return this.allPlaylists().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  async getPlaylist(id: unknown): Promise<VideoPlaylistRecord | null> {
    return this.deps.playlists.get(k(requireString(id, 'id'))) ?? null
  }

  async createPlaylist(name: unknown, options?: any): Promise<VideoPlaylistRecord> {
    const clean = requirePlaylistName(name)
    const nowIso = this.nowIso()
    const itemIds = this.validateItemIds(options?.itemIds ?? [])
    const rec: VideoPlaylistRecord = { id: `vpl-${randomUUID().replace(/-/g, '').slice(0, 12)}`, name: clean, itemIds, createdAt: nowIso, updatedAt: nowIso }
    await this.deps.playlists.put(k(rec.id), rec)
    return rec
  }

  async updatePlaylist(id: unknown, patch: unknown): Promise<VideoPlaylistRecord> {
    const existing = this.deps.playlists.get(k(requireString(id, 'id')))
    if (existing === undefined) throw videoError('video/playlist-not-found', `playlist not found: ${String(id)}`)
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw videoError('video/invalid-argument', 'patch must be an object')
    const p = patch as Record<string, unknown>
    const next: VideoPlaylistRecord = { ...existing, itemIds: [...existing.itemIds], updatedAt: this.nowIso() }
    if ('name' in p) next.name = requirePlaylistName(p.name)
    if ('itemIds' in p) next.itemIds = this.validateItemIds(p.itemIds)
    await this.deps.playlists.put(k(next.id), next)
    return next
  }

  async deletePlaylist(id: unknown): Promise<{ id: string; deleted: boolean }> {
    const pid = requireString(id, 'id')
    const deleted = (await this.deps.playlists.delete(k(pid))) !== false
    return { id: pid, deleted }
  }

  async addPlaylistItems(id: unknown, itemIds: unknown): Promise<VideoPlaylistRecord> {
    const existing = this.deps.playlists.get(k(requireString(id, 'id')))
    if (existing === undefined) throw videoError('video/playlist-not-found', `playlist not found: ${String(id)}`)
    const ids = this.validateItemIds(itemIds)
    const merged = [...existing.itemIds]
    for (const iid of ids) if (!merged.includes(iid)) merged.push(iid)
    const next: VideoPlaylistRecord = { ...existing, itemIds: merged, updatedAt: this.nowIso() }
    await this.deps.playlists.put(k(next.id), next)
    return next
  }

  async removePlaylistItems(id: unknown, itemIds: unknown): Promise<VideoPlaylistRecord> {
    const existing = this.deps.playlists.get(k(requireString(id, 'id')))
    if (existing === undefined) throw videoError('video/playlist-not-found', `playlist not found: ${String(id)}`)
    if (!Array.isArray(itemIds)) throw videoError('video/invalid-argument', 'itemIds must be an array')
    const drop = new Set(itemIds.filter((x): x is string => typeof x === 'string'))
    const next: VideoPlaylistRecord = { ...existing, itemIds: existing.itemIds.filter((x) => !drop.has(x)), updatedAt: this.nowIso() }
    await this.deps.playlists.put(k(next.id), next)
    return next
  }

  private validateItemIds(value: unknown): string[] {
    if (!Array.isArray(value)) throw videoError('video/invalid-argument', 'itemIds must be an array')
    const out: string[] = []
    for (const raw of value) {
      if (typeof raw !== 'string' || raw === '') throw videoError('video/invalid-argument', 'itemIds entries must be video ids')
      if (this.deps.items.get(k(raw)) === undefined) throw videoError('video/not-found', `video item not found: ${raw}`)
      if (!out.includes(raw)) out.push(raw)
    }
    return out
  }

  // ── agent tools ──────────────────────────────────────────────────────────────────────────────

  async toolSearch(query: unknown, limit?: unknown): Promise<{ results: Array<{ id: string; title: string; detail: string; path: string; durationMs: number }>; count: number }> {
    if (typeof query !== 'string' || query.trim() === '') throw videoError('video/invalid-argument', 'query must be a non-empty string')
    const q = query.trim().toLowerCase()
    const max = clampInt(limit, 1, 50, 10)
    const scored = this.allItems()
      .filter((it) => `${it.title} ${(it.tags ?? []).join(' ')}`.toLowerCase().includes(q))
      .map((it) => ({
        score: (it.title.toLowerCase() === q ? 100 : 0) + (it.title.toLowerCase().includes(q) ? 50 : 0) + (it.watched ? 0 : 1),
        item: { id: it.id, title: it.title, detail: `${it.watched ? 'watched' : it.lastPositionMs > 0 ? `resume ${Math.round(it.lastPositionMs / 1000)}s` : 'unwatched'}${(it.tags ?? []).length ? ` · ${it.tags.join(', ')}` : ''}`, path: it.path, durationMs: it.durationMs },
      }))
      .sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title))
      .slice(0, max)
      .map((s) => s.item)
    return { results: scored, count: scored.length }
  }

  /** `video_play({query})`: match by id, then exact title, then substring; records a play start. */
  async toolPlay(query: unknown): Promise<{ found: boolean; id: string; title: string; path: string; resumePositionMs: number; watched: boolean }> {
    if (typeof query !== 'string' || query.trim() === '') throw videoError('video/invalid-argument', 'query must be a non-empty string')
    const q = query.trim()
    const lower = q.toLowerCase()
    const items = this.allItems().filter((it) => !it.missing)
    const hit = items.find((it) => it.id === q) ?? items.find((it) => it.title.toLowerCase() === lower) ?? items.find((it) => `${it.title} ${(it.tags ?? []).join(' ')}`.toLowerCase().includes(lower))
    if (hit === undefined) return { found: false, id: '', title: '', path: '', resumePositionMs: 0, watched: false }
    const next: VideoItemRecord = { ...hit, lastPlayedAt: this.nowIso(), playCount: (hit.playCount ?? 0) + 1 }
    await this.deps.items.put(k(next.id), next)
    return { found: true, id: next.id, title: next.title, path: next.path, resumePositionMs: next.lastPositionMs ?? 0, watched: next.watched === true }
  }
}

function requirePlaylistName(name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') throw videoError('video/invalid-argument', 'name must be a non-empty string')
  const clean = name.trim()
  if (clean.length > 200) throw videoError('video/invalid-argument', 'name must be at most 200 characters')
  return clean
}
