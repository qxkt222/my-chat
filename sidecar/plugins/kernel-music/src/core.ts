/**
 * @mychat/kernel-music — dependency-free core for the `music` namespace (00-FREEZE §5.1 #21, §5.2 #25,
 * design 03 §4.5): local music library + podcasts.
 *
 * Storage: `mychat_music` (per-record) — tracks / playlists / shows / episodes + global
 * `{schemaVersion, playerState, libraryRoots}`. Files: covers cache `<FILES_ROOT>/media/music/covers/`,
 * podcast downloads `<FILES_ROOT>/media/podcasts/<showId>/`. Everything here works against a minimal
 * KV-table interface (in-memory maps in unit tests) and a throw-away files root; `index.ts` only wraps
 * it as a TypertRemoteService and registers the agent tools.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { parseFile, selectCover } from 'music-metadata'

export const PACKAGE = '@mychat/kernel-music'

export const AUDIO_EXTENSIONS = ['.mp3', '.flac', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.wma', '.aiff', '.aif', '.ape', '.wv', '.mka']

export const PLAYER_MODES = ['order', 'shuffle', 'repeat-all', 'repeat-one'] as const

export const SCAN_CONCURRENCY = 4
export const MAX_SCAN_ERRORS = 50
export const MAX_FEED_BYTES = 8 * 1024 * 1024
export const MAX_EPISODE_BYTES = 512 * 1024 * 1024
export const FEED_TIMEOUT_MS = 15_000
export const AUDIO_FETCH_TIMEOUT_MS = 120_000

// ── key escaping / ids ───────────────────────────────────────────────────────────────────────────

/** Storage-domain key escaping (identical to kernel-migrate util.k / kernel-games k()). */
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

/** Case/drive-letter-insensitive path identity used for ids and de-duplication. */
export function pathKey(absPath: string): string {
  const normalized = path.resolve(absPath).replace(/\\/g, '/')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function trackIdFor(absPath: string): string {
  return 'tr-' + sha1Hex(pathKey(absPath)).slice(0, 16)
}

export function showIdFor(feedUrl: string): string {
  return 'show-' + sha1Hex(String(feedUrl).trim()).slice(0, 12)
}

export function episodeIdFor(showId: string, guid: string): string {
  return 'ep-' + sha1Hex(`${showId}\u0000${guid}`).slice(0, 16)
}

export function isAudioPath(filePath: string): boolean {
  return AUDIO_EXTENSIONS.includes(path.extname(filePath).toLowerCase())
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '')
}

/** Error with a stable `code` (mapped onto the gateway error envelope). */
export function musicError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.name = 'MusicError'
  error.code = code
  return error
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw musicError('music/invalid-argument', `${name} must be a non-empty string`)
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

export interface Cue {
  kind: 'track' | 'episode'
  id: string
}

export interface PlayerState {
  current: Cue | null
  positionMs: number
  queue: Cue[]
  queueIndex: number
  mode: (typeof PLAYER_MODES)[number]
  volume: number
  paused: boolean
  updatedAt: string
}

export interface TrackRecord {
  id: string
  path: string
  title: string
  artist: string
  album: string
  albumArtist?: string
  trackNo?: number | null
  discNo?: number | null
  year?: number | null
  genre?: string | null
  durationMs: number
  bitrate?: number | null
  sampleRate?: number | null
  coverPath?: string | null
  lyricsPath?: string | null
  addedAt: string
  missing: boolean
  sizeBytes?: number
  mtimeMs?: number
  [k: string]: unknown
}

export interface PlaylistRecord {
  id: string
  name: string
  trackIds: string[]
  createdAt: string
  updatedAt: string
  [k: string]: unknown
}

export interface ShowRecord {
  id: string
  feedUrl: string
  title: string
  author?: string
  imageUrl?: string
  description?: string
  lastFetchedAt?: string
  etag?: string
  lastModified?: string
  [k: string]: unknown
}

export interface EpisodeRecord {
  id: string
  showId: string
  guid: string
  title: string
  description?: string
  audioUrl: string
  durationMs?: number | null
  publishedAt?: string
  downloadedPath?: string | null
  playedMs: number
  played: boolean
  downloadedAt?: string | null
  [k: string]: unknown
}

export interface MusicGlobal {
  schemaVersion: 1
  playerState: PlayerState
  libraryRoots: string[]
  [k: string]: unknown
}

export interface AudioProbe {
  title?: string
  artist?: string
  album?: string
  albumArtist?: string
  trackNo?: number | null
  discNo?: number | null
  year?: number | null
  genre?: string | null
  durationMs: number
  bitrate?: number | null
  sampleRate?: number | null
  pictures?: Array<{ format?: string; data?: Uint8Array | Buffer }>
  embeddedLyrics?: string | null
}

export type AudioParser = (absPath: string) => Promise<AudioProbe>
export type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<any>

// ── metadata probing (music-metadata) ────────────────────────────────────────────────────────────

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>
    for (const key of ['#text', 'text', 'value', 'name', 'title']) {
      if (typeof rec[key] === 'string' || typeof rec[key] === 'number') return textOf(rec[key])
    }
  }
  return ''
}

/** Default probe: music-metadata `parseFile` → the AudioProbe subset the library stores. */
export async function probeWithMusicMetadata(absPath: string): Promise<AudioProbe> {
  const mm: any = await parseFile(absPath, { duration: true, skipCovers: false })
  const common = mm?.common ?? {}
  const format = mm?.format ?? {}
  const duration = typeof format.duration === 'number' && Number.isFinite(format.duration) ? format.duration : 0
  // music-metadata resolves (instead of throwing) for files it cannot decode as audio: treat those as corrupt.
  if (format.hasAudio === false || (Array.isArray(format.trackInfo) && format.trackInfo.length === 0 && !(duration > 0))) {
    throw new Error(`not a decodable audio file: ${path.basename(absPath)}`)
  }
  const genreList = Array.isArray(common.genres) ? common.genres.filter((g: unknown) => typeof g === 'string' && g.trim() !== '') : Array.isArray(common.genre) ? common.genre : []
  const lyricsRaw = common.lyrics
  let embeddedLyrics: string | null = null
  if (Array.isArray(lyricsRaw) && lyricsRaw.length > 0) {
    const first: any = lyricsRaw[0]
    const text = typeof first === 'string' ? first : textOf(first?.text ?? first?.lyrics ?? first)
    if (text !== '') embeddedLyrics = text
  }
  return {
    title: typeof common.title === 'string' ? common.title : undefined,
    artist: typeof common.artist === 'string' ? common.artist : undefined,
    album: typeof common.album === 'string' ? common.album : undefined,
    albumArtist: typeof common.albumartist === 'string' ? common.albumartist : undefined,
    trackNo: typeof common.trackNumber === 'number' && Number.isFinite(common.trackNumber) ? common.trackNumber : typeof common.track?.no === 'number' ? common.track.no : null,
    discNo: typeof common.diskNumber === 'number' && Number.isFinite(common.diskNumber) ? common.diskNumber : typeof common.disk?.no === 'number' ? common.disk.no : null,
    year: typeof common.year === 'number' && Number.isFinite(common.year) ? common.year : null,
    genre: genreList.length > 0 ? String(genreList[0]) : null,
    durationMs: Math.max(0, Math.round(duration * 1000)),
    bitrate: typeof format.bitrate === 'number' && Number.isFinite(format.bitrate) ? Math.round(format.bitrate) : null,
    sampleRate: typeof format.sampleRate === 'number' && Number.isFinite(format.sampleRate) ? Math.round(format.sampleRate) : null,
    pictures: Array.isArray(common.picture) ? common.picture : [],
    embeddedLyrics,
  }
}

/** Pick the cover picture (music-metadata `selectCover`, else the first) and its file extension. */
export function pickCoverPicture(pictures: AudioProbe['pictures']): { data: Uint8Array | Buffer; ext: string } | null {
  if (!Array.isArray(pictures) || pictures.length === 0) return null
  let chosen: any = null
  try {
    chosen = selectCover(pictures as any)
  } catch {
    chosen = null
  }
  if (chosen === null || chosen === undefined || chosen.data === undefined) chosen = pictures.find((p) => p && p.data !== undefined) ?? null
  if (chosen === null || chosen.data === undefined || chosen.data === null) return null
  const format = String(chosen.format ?? '').toLowerCase()
  const ext = format.includes('png') ? 'png' : format.includes('webp') ? 'webp' : format.includes('gif') ? 'gif' : format.includes('bmp') ? 'bmp' : 'jpg'
  return { data: chosen.data, ext }
}

/** Recursively list audio files under `root` (sorted, symlinks not followed, dot-dirs skipped). */
export async function walkAudioFiles(root: string): Promise<string[]> {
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
      else if (entry.isFile() && isAudioPath(entry.name)) out.push(abs)
    }
  }
  await visit(root)
  return out
}

/** Sibling lyric file for an audio path: same basename + `.lrc` (case-insensitive on disk). */
export async function findSiblingLyrics(absPath: string): Promise<string | null> {
  const dir = path.dirname(absPath)
  const base = path.basename(absPath, path.extname(absPath))
  try {
    const entries = await readdir(dir)
    const hit = entries.find((name) => name.toLowerCase() === `${base}.lrc`.toLowerCase())
    return hit === undefined ? null : path.join(dir, hit)
  } catch {
    return null
  }
}

// ── podcast feed parsing (fast-xml-parser) ───────────────────────────────────────────────────────

export interface ParsedFeedItem {
  guid: string
  title: string
  description?: string
  audioUrl: string
  durationMs?: number | null
  publishedAt?: string
}

export interface ParsedFeed {
  title: string
  author?: string
  imageUrl?: string
  description?: string
  items: ParsedFeedItem[]
}

/** `itunes:duration` forms: seconds (`1234`), `MM:SS` or `HH:MM:SS` → milliseconds. */
export function parseFeedDuration(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.round(value * 1000))
  const text = textOf(value)
  if (text === '') return null
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000)
  const parts = text.split(':').map((p) => Number(p))
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) return null
  let seconds = 0
  for (const part of parts) seconds = seconds * 60 + part
  return Math.round(seconds * 1000)
}

/** Parse an ISO/ RFC-822 date into an ISO string ('' when unparseable). */
export function parseFeedDate(value: unknown): string {
  const text = textOf(value)
  if (text === '') return ''
  const ms = Date.parse(text)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : ''
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/** Parse RSS 2.0 (primary) or Atom (minimal fallback) feed XML into a normalized show + episode list. */
export function parseFeedXml(xml: string): ParsedFeed {
  if (typeof xml !== 'string' || xml.trim() === '') throw musicError('music/feed-parse-failed', 'feed XML is empty')
  let doc: any
  try {
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', parseTagValue: false, trimValues: true })
    doc = parser.parse(xml)
  } catch (error) {
    throw musicError('music/feed-parse-failed', `feed XML is not parseable: ${errorMessage(error)}`)
  }
  const rssChannel = doc?.rss?.channel
  if (rssChannel !== undefined) {
    const channel = Array.isArray(rssChannel) ? rssChannel[0] : rssChannel
    const items: ParsedFeedItem[] = []
    for (const raw of asArray<any>(channel?.item)) {
      if (raw === null || typeof raw !== 'object') continue
      const enclosure = Array.isArray(raw.enclosure) ? raw.enclosure[0] : raw.enclosure
      let audioUrl = String(enclosure?.['@_url'] ?? '').trim()
      if (audioUrl === '') {
        // media:content / link rel=enclosure fallbacks
        const media = Array.isArray(raw['media:content']) ? raw['media:content'][0] : raw['media:content']
        if (media !== undefined && typeof media === 'object' && typeof media['@_url'] === 'string') audioUrl = media['@_url'].trim()
      }
      if (audioUrl === '') continue
      const title = textOf(raw.title) || path.basename(audioUrl.split('?')[0]!) || 'Untitled episode'
      const guid = textOf(raw.guid) || audioUrl || title
      const description = textOf(raw.description) || textOf(raw['content:encoded']) || textOf(raw['itunes:summary']) || undefined
      const durationMs = parseFeedDuration(raw['itunes:duration'])
      const publishedAt = parseFeedDate(raw.pubDate ?? raw['dc:date'] ?? raw.published ?? raw.updated)
      items.push({ guid, title, ...(description !== undefined ? { description } : {}), audioUrl, durationMs, ...(publishedAt !== '' ? { publishedAt } : {}) })
    }
    const imageRaw = channel?.['itunes:image']
    const imageUrl = typeof imageRaw?.['@_href'] === 'string' ? imageRaw['@_href'] : textOf(channel?.image?.url) || undefined
    const author = textOf(channel?.['itunes:author']) || textOf(channel?.['dc:creator']) || textOf(channel?.author) || undefined
    const description = textOf(channel?.description) || textOf(channel?.['itunes:summary']) || undefined
    return {
      title: textOf(channel?.title) || 'Untitled podcast',
      ...(author !== undefined ? { author } : {}),
      ...(imageUrl !== undefined ? { imageUrl } : {}),
      ...(description !== undefined ? { description } : {}),
      items,
    }
  }
  const atomFeed = doc?.feed
  if (atomFeed !== undefined) {
    const feed = Array.isArray(atomFeed) ? atomFeed[0] : atomFeed
    const items: ParsedFeedItem[] = []
    for (const raw of asArray<any>(feed?.entry)) {
      if (raw === null || typeof raw !== 'object') continue
      const links = asArray<any>(raw.link)
      const enclosure = links.find((l) => l?.['@_rel'] === 'enclosure' && typeof l?.['@_href'] === 'string') ?? links.find((l) => typeof l?.['@_href'] === 'string' && /audio|mpeg|ogg|mp4/i.test(String(l?.['@_type'] ?? '')))
      const audioUrl = typeof enclosure?.['@_href'] === 'string' ? enclosure['@_href'].trim() : ''
      if (audioUrl === '') continue
      const title = textOf(raw.title) || 'Untitled episode'
      const guid = textOf(raw.id) || audioUrl || title
      const description = textOf(raw.summary) || textOf(raw.content) || undefined
      const publishedAt = parseFeedDate(raw.published ?? raw.updated)
      items.push({ guid, title, ...(description !== undefined ? { description } : {}), audioUrl, durationMs: null, ...(publishedAt !== '' ? { publishedAt } : {}) })
    }
    const authorRaw = feed?.author?.name ?? feed?.author
    const linkRel = asArray<any>(feed?.link).find((l) => l?.['@_rel'] === 'alternate' || l?.['@_rel'] === undefined)
    return {
      title: textOf(feed?.title) || 'Untitled podcast',
      ...(textOf(authorRaw) !== '' ? { author: textOf(authorRaw) } : {}),
      ...(typeof feed?.logo === 'string' ? { imageUrl: feed.logo } : typeof linkRel?.['@_href'] === 'string' ? {} : {}),
      ...(textOf(feed?.subtitle) !== '' ? { description: textOf(feed.subtitle) } : {}),
      items,
    }
  }
  throw musicError('music/feed-parse-failed', 'feed XML has neither <rss><channel> nor <feed>')
}

// ── scan status + results ────────────────────────────────────────────────────────────────────────

export interface ScanError {
  path: string
  message: string
}

export interface ScanResult {
  folder: string
  total: number
  added: number
  updated: number
  unchanged: number
  missing: number
  skipped: number
  errors: ScanError[]
  durationMs: number
  scannedAt: string
}

export interface ScanStatus {
  running: boolean
  folder: string | null
  phase: 'idle' | 'walk' | 'scan' | 'done' | 'failed'
  processed: number
  total: number
  startedAt?: string
  lastResult?: ScanResult
  lastError?: string
}

/** Validate/normalize a persisted player state patch over the current state. */
export function mergePlayerState(current: PlayerState, patch: unknown, nowIso: string): PlayerState {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw musicError('music/invalid-argument', 'playerState must be an object')
  const p = patch as Record<string, unknown>
  const next: PlayerState = { ...current, queue: [...current.queue], updatedAt: nowIso }
  if ('current' in p) {
    if (p.current === null) next.current = null
    else {
      const c = p.current as Record<string, unknown>
      if (c === null || typeof c !== 'object' || (c.kind !== 'track' && c.kind !== 'episode') || typeof c.id !== 'string' || c.id === '') {
        throw musicError('music/invalid-argument', 'playerState.current must be null or {kind:"track"|"episode", id}')
      }
      next.current = { kind: c.kind, id: c.id }
    }
  }
  if ('positionMs' in p) {
    if (typeof p.positionMs !== 'number' || !Number.isFinite(p.positionMs) || p.positionMs < 0) throw musicError('music/invalid-argument', 'playerState.positionMs must be a non-negative number')
    next.positionMs = Math.round(p.positionMs)
  }
  if ('queue' in p) {
    if (!Array.isArray(p.queue)) throw musicError('music/invalid-argument', 'playerState.queue must be an array')
    next.queue = p.queue.map((entry: any) => {
      if (entry === null || typeof entry !== 'object' || (entry.kind !== 'track' && entry.kind !== 'episode') || typeof entry.id !== 'string' || entry.id === '') {
        throw musicError('music/invalid-argument', 'playerState.queue entries must be {kind:"track"|"episode", id}')
      }
      return { kind: entry.kind, id: entry.id }
    })
  }
  if ('queueIndex' in p) {
    if (typeof p.queueIndex !== 'number' || !Number.isInteger(p.queueIndex)) throw musicError('music/invalid-argument', 'playerState.queueIndex must be an integer')
    next.queueIndex = p.queueIndex < -1 ? -1 : p.queueIndex > next.queue.length ? next.queue.length : p.queueIndex
  }
  if ('mode' in p) {
    if (!PLAYER_MODES.includes(p.mode as any)) throw musicError('music/invalid-argument', `playerState.mode must be one of ${PLAYER_MODES.join('|')}`)
    next.mode = p.mode as PlayerState['mode']
  }
  if ('volume' in p) {
    if (typeof p.volume !== 'number' || !Number.isFinite(p.volume)) throw musicError('music/invalid-argument', 'playerState.volume must be a number')
    next.volume = Math.min(1, Math.max(0, p.volume))
  }
  if ('paused' in p) {
    if (typeof p.paused !== 'boolean') throw musicError('music/invalid-argument', 'playerState.paused must be a boolean')
    next.paused = p.paused
  }
  return next
}

// ── core ─────────────────────────────────────────────────────────────────────────────────────────

export interface MusicCoreDeps {
  tracks: KvTableLike<TrackRecord>
  playlists: KvTableLike<PlaylistRecord>
  shows: KvTableLike<ShowRecord>
  episodes: KvTableLike<EpisodeRecord>
  global: GlobalLike<MusicGlobal>
  /** `<v6>/files` (covers → `media/music/covers`, downloads → `media/podcasts`); null → those ops fail soft. */
  filesRoot: string | null
  now?: () => number
  fetchImpl?: FetchLike
  parseAudio?: AudioParser
  scanConcurrency?: number
}

export class MusicCore {
  private readonly now: () => number
  private readonly parseAudio: AudioParser
  private scan: ScanStatus = { running: false, folder: null, phase: 'idle', processed: 0, total: 0 }

  constructor(private readonly deps: MusicCoreDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.parseAudio = deps.parseAudio ?? probeWithMusicMetadata
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString()
  }

  private fsRoot(what: string): string {
    if (this.deps.filesRoot === null || this.deps.filesRoot === undefined || this.deps.filesRoot === '') {
      throw musicError('music/files-root-unavailable', `文件库目录不可用（MYCHAT_DATA_ROOT / DSH_HOME 未设置），无法${what}`)
    }
    return this.deps.filesRoot
  }

  private globalState(): MusicGlobal {
    const g = this.deps.global.get() as any
    return {
      schemaVersion: 1,
      playerState: g?.playerState ?? { current: null, positionMs: 0, queue: [], queueIndex: -1, mode: 'order', volume: 0.8, paused: true, updatedAt: '' },
      libraryRoots: Array.isArray(g?.libraryRoots) ? g.libraryRoots.filter((r: unknown) => typeof r === 'string' && r !== '') : [],
      ...(g !== null && typeof g === 'object' ? g : {}),
    } as MusicGlobal
  }

  private async saveGlobal(next: MusicGlobal): Promise<void> {
    await this.deps.global.set({ ...next, schemaVersion: 1 })
  }

  private allTracks(): TrackRecord[] {
    const out: TrackRecord[] = []
    for (const [, rec] of this.deps.tracks.entries()) {
      if (rec !== null && typeof rec === 'object' && typeof rec.id === 'string') out.push(rec)
    }
    return out
  }

  private allPlaylists(): PlaylistRecord[] {
    const out: PlaylistRecord[] = []
    for (const [, rec] of this.deps.playlists.entries()) if (rec !== null && typeof rec === 'object' && typeof rec.id === 'string') out.push(rec)
    return out
  }

  private allShows(): ShowRecord[] {
    const out: ShowRecord[] = []
    for (const [, rec] of this.deps.shows.entries()) if (rec !== null && typeof rec === 'object' && typeof rec.id === 'string') out.push(rec)
    return out
  }

  private allEpisodes(): EpisodeRecord[] {
    const out: EpisodeRecord[] = []
    for (const [, rec] of this.deps.episodes.entries()) if (rec !== null && typeof rec === 'object' && typeof rec.id === 'string') out.push(rec)
    return out
  }

  // ── library folders / scanning ────────────────────────────────────────────────────────────────

  async listLibraryRoots(): Promise<string[]> {
    return [...this.globalState().libraryRoots]
  }

  async scanStatus(): Promise<ScanStatus> {
    return { ...this.scan, ...(this.scan.lastResult !== undefined ? { lastResult: { ...this.scan.lastResult, errors: [...this.scan.lastResult.errors] } } : {}) }
  }

  private async addRoot(root: string): Promise<void> {
    const g = this.globalState()
    const key = pathKey(root)
    if (g.libraryRoots.some((r) => pathKey(r) === key)) return
    g.libraryRoots.push(safeDisplayPath(root))
    await this.saveGlobal(g)
  }

  private async cacheCover(id: string, pictures: AudioProbe['pictures']): Promise<string | undefined> {
    const picked = pickCoverPicture(pictures)
    if (picked === null) return undefined
    const filesRoot = this.deps.filesRoot
    if (filesRoot === null || filesRoot === undefined || filesRoot === '') return undefined
    try {
      const rel = `media/music/covers/${id}.${picked.ext}`
      const abs = path.join(filesRoot, 'media', 'music', 'covers', `${id}.${picked.ext}`)
      await mkdir(path.dirname(abs), { recursive: true })
      await writeFile(abs, Buffer.from(picked.data as any))
      return rel
    } catch {
      return undefined
    }
  }

  /** `scanFolder(folder, {force?, concurrency?})` → ScanResult (incremental, concurrency 4). */
  async scanFolder(folder: unknown, options?: any): Promise<ScanResult> {
    const absRoot = path.resolve(requireString(folder, 'folder'))
    let rootStat: any
    try {
      rootStat = await stat(absRoot)
    } catch {
      throw musicError('music/folder-not-found', `音乐文件夹不存在: ${absRoot}`)
    }
    if (!rootStat.isDirectory()) throw musicError('music/folder-not-found', `不是文件夹: ${absRoot}`)
    if (this.scan.running) throw musicError('music/scan-busy', '已有扫描在进行中')
    const force = options?.force === true
    const concurrency = clampInt(options?.concurrency ?? this.deps.scanConcurrency ?? SCAN_CONCURRENCY, 1, 8, SCAN_CONCURRENCY)
    const startedAt = this.now()
    this.scan = { running: true, folder: safeDisplayPath(absRoot), phase: 'walk', processed: 0, total: 0, startedAt: new Date(startedAt).toISOString(), lastResult: this.scan.lastResult }
    const result: ScanResult = { folder: safeDisplayPath(absRoot), total: 0, added: 0, updated: 0, unchanged: 0, missing: 0, skipped: 0, errors: [], durationMs: 0, scannedAt: '' }
    try {
      const files = await walkAudioFiles(absRoot)
      result.total = files.length
      this.scan.phase = 'scan'
      this.scan.total = files.length
      const seen = new Set<string>()
      const existing = new Map<string, TrackRecord>()
      for (const rec of this.allTracks()) existing.set(pathKey(rec.path), rec)
      let cursor = 0
      const processOne = async (abs: string): Promise<void> => {
        const key = pathKey(abs)
        if (seen.has(key)) return
        seen.add(key)
        this.scan.processed += 1
        let fstat: any
        try {
          fstat = await stat(abs)
        } catch {
          return
        }
        const prev = existing.get(key)
        const mtimeMs = Math.trunc(fstat.mtimeMs)
        if (!force && prev !== undefined && prev.missing === false && prev.sizeBytes === fstat.size && prev.mtimeMs === mtimeMs) {
          result.unchanged += 1
          return
        }
        try {
          const probe = await this.parseAudio(abs)
          const id = prev?.id ?? trackIdFor(abs)
          const coverRel = await this.cacheCover(id, probe.pictures)
          const lyricsAbs = await findSiblingLyrics(abs)
          const title = (probe.title ?? '').trim() || path.basename(abs, path.extname(abs))
          const rec: TrackRecord = {
            id,
            path: abs,
            title,
            artist: (probe.artist ?? '').trim(),
            album: (probe.album ?? '').trim(),
            ...(probe.albumArtist !== undefined && probe.albumArtist.trim() !== '' ? { albumArtist: probe.albumArtist.trim() } : {}),
            trackNo: probe.trackNo ?? null,
            discNo: probe.discNo ?? null,
            year: probe.year ?? null,
            genre: probe.genre ?? null,
            durationMs: Math.max(0, Math.round(probe.durationMs ?? 0)),
            bitrate: probe.bitrate ?? null,
            sampleRate: probe.sampleRate ?? null,
            coverPath: coverRel ?? prev?.coverPath ?? null,
            lyricsPath: lyricsAbs,
            addedAt: prev?.addedAt ?? this.nowIso(),
            missing: false,
            sizeBytes: fstat.size,
            mtimeMs,
            ...(probe.embeddedLyrics ? { embeddedLyrics: probe.embeddedLyrics } : {}),
          }
          await this.deps.tracks.put(k(id), rec)
          if (prev === undefined) result.added += 1
          else result.updated += 1
        } catch (error) {
          result.skipped += 1
          if (result.errors.length < MAX_SCAN_ERRORS) result.errors.push({ path: abs, message: errorMessage(error) })
        }
      }
      const worker = async (): Promise<void> => {
        while (cursor < files.length) {
          const abs = files[cursor]!
          cursor += 1
          await processOne(abs)
        }
      }
      const workers = Array.from({ length: Math.min(concurrency, Math.max(1, files.length)) }, () => worker())
      await Promise.all(workers)
      // Mark tracks under this root that vanished as missing (files unreadable/corrupt count as missing too: they were not parsed).
      const rootPrefix = pathKey(absRoot).replace(/\/+$/, '') + '/'
      for (const rec of existing.values()) {
        const key = pathKey(rec.path)
        if (!key.startsWith(rootPrefix)) continue
        if (seen.has(key) && rec.missing === false) continue
        if (rec.missing === true) continue
        await this.deps.tracks.put(k(rec.id), { ...rec, missing: true })
        result.missing += 1
      }
      await this.addRoot(absRoot)
      result.durationMs = Math.max(0, this.now() - startedAt)
      result.scannedAt = this.nowIso()
      this.scan = { running: false, folder: safeDisplayPath(absRoot), phase: 'done', processed: this.scan.processed, total: files.length, startedAt: new Date(startedAt).toISOString(), lastResult: { ...result, errors: [...result.errors] } }
      return result
    } catch (error) {
      this.scan = { running: false, folder: safeDisplayPath(absRoot), phase: 'failed', processed: this.scan.processed, total: this.scan.total, startedAt: new Date(startedAt).toISOString(), lastError: errorMessage(error), lastResult: this.scan.lastResult }
      throw error
    }
  }

  /** Remove a library root; tracks under it are dropped unless `options.keepTracks === true`. */
  async removeFolder(folder: unknown, options?: any): Promise<{ folder: string; removedRoot: boolean; removedTracks: number }> {
    const absRoot = path.resolve(requireString(folder, 'folder'))
    const rootKey = pathKey(absRoot)
    const g = this.globalState()
    const before = g.libraryRoots.length
    g.libraryRoots = g.libraryRoots.filter((r) => pathKey(r) !== rootKey)
    const removedRoot = g.libraryRoots.length !== before
    if (removedRoot) await this.saveGlobal(g)
    let removedTracks = 0
    if (options?.keepTracks !== true) {
      const prefix = rootKey.replace(/\/+$/, '') + '/'
      for (const rec of this.allTracks()) {
        if (pathKey(rec.path).startsWith(prefix)) {
          await this.deps.tracks.delete(k(rec.id))
          removedTracks += 1
        }
      }
    }
    return { folder: safeDisplayPath(absRoot), removedRoot, removedTracks }
  }

  // ── tracks ───────────────────────────────────────────────────────────────────────────────────

  async listTracks(options?: any): Promise<TrackRecord[]> {
    const query = typeof options?.query === 'string' ? options.query.trim().toLowerCase() : ''
    const album = typeof options?.album === 'string' ? options.album : ''
    const artist = typeof options?.artist === 'string' ? options.artist.toLowerCase() : ''
    let playlistIds: Set<string> | null = null
    if (typeof options?.playlistId === 'string' && options.playlistId !== '') {
      const playlist = this.deps.playlists.get(k(options.playlistId))
      if (playlist === undefined) throw musicError('music/playlist-not-found', `playlist not found: ${options.playlistId}`)
      playlistIds = new Set(playlist.trackIds)
    }
    const includeMissing = options?.includeMissing !== false
    let items = this.allTracks().filter((t) => {
      if (!includeMissing && t.missing) return false
      if (playlistIds !== null && !playlistIds.has(t.id)) return false
      if (album !== '' && t.album !== album) return false
      if (artist !== '' && !`${t.artist} ${t.albumArtist ?? ''}`.toLowerCase().includes(artist)) return false
      if (query !== '' && !`${t.title} ${t.artist} ${t.album} ${t.albumArtist ?? ''} ${t.genre ?? ''}`.toLowerCase().includes(query)) return false
      return true
    })
    items = sortTracks(items, options?.sort)
    return items
  }

  async getTrack(id: unknown): Promise<TrackRecord | null> {
    const tid = requireString(id, 'id')
    return this.deps.tracks.get(k(tid)) ?? null
  }

  async listAlbums(): Promise<Array<{ name: string; artist: string; year: number | null; trackCount: number; durationMs: number; coverPath: string | null }>> {
    const map = new Map<string, { name: string; artist: string; year: number | null; trackCount: number; durationMs: number; coverPath: string | null }>()
    for (const t of this.allTracks()) {
      if (t.album === '') continue
      const artist = t.albumArtist ?? t.artist
      const key = `${t.album}\u0000${artist}`
      let entry = map.get(key)
      if (entry === undefined) {
        entry = { name: t.album, artist, year: t.year ?? null, trackCount: 0, durationMs: 0, coverPath: null }
        map.set(key, entry)
      }
      entry.trackCount += 1
      entry.durationMs += t.durationMs
      if (entry.coverPath === null && typeof t.coverPath === 'string' && t.coverPath !== '') entry.coverPath = t.coverPath
      if (entry.year === null && typeof t.year === 'number') entry.year = t.year
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name) || a.artist.localeCompare(b.artist))
  }

  async listArtists(): Promise<Array<{ name: string; albumCount: number; trackCount: number; durationMs: number }>> {
    const map = new Map<string, { name: string; albums: Set<string>; trackCount: number; durationMs: number }>()
    for (const t of this.allTracks()) {
      const name = (t.albumArtist ?? t.artist ?? '').trim()
      if (name === '') continue
      let entry = map.get(name)
      if (entry === undefined) {
        entry = { name, albums: new Set(), trackCount: 0, durationMs: 0 }
        map.set(name, entry)
      }
      entry.trackCount += 1
      entry.durationMs += t.durationMs
      if (t.album !== '') entry.albums.add(t.album)
    }
    return [...map.values()].map((e) => ({ name: e.name, albumCount: e.albums.size, trackCount: e.trackCount, durationMs: e.durationMs })).sort((a, b) => a.name.localeCompare(b.name))
  }

  async getAlbum(albumName: unknown, options?: any): Promise<{ name: string; artist: string | null; tracks: TrackRecord[]; durationMs: number }> {
    const name = requireString(albumName, 'album')
    const artist = typeof options?.artist === 'string' && options.artist !== '' ? options.artist.toLowerCase() : null
    const tracks = this.allTracks()
      .filter((t) => t.album === name && (artist === null || (t.albumArtist ?? t.artist).toLowerCase() === artist || t.artist.toLowerCase() === artist))
      .sort((a, b) => (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 1e9) - (b.trackNo ?? 1e9) || a.title.localeCompare(b.title))
    if (tracks.length === 0) throw musicError('music/album-not-found', `album not found: ${name}`)
    return { name, artist: tracks[0]!.albumArtist ?? tracks[0]!.artist ?? null, tracks, durationMs: tracks.reduce((sum, t) => sum + t.durationMs, 0) }
  }

  async getLyrics(trackId: unknown): Promise<{ trackId: string; lyricsPath: string | null; text: string | null; source: 'lrc' | 'embedded' | null }> {
    const track = await this.getTrack(trackId)
    if (track === null) throw musicError('music/track-not-found', `track not found: ${String(trackId)}`)
    if (typeof track.lyricsPath === 'string' && track.lyricsPath !== '') {
      try {
        const text = await readFile(track.lyricsPath, 'utf8')
        return { trackId: track.id, lyricsPath: track.lyricsPath, text, source: 'lrc' }
      } catch {
        /* sibling lyric vanished → fall through to embedded lyrics */
      }
    }
    const embedded = typeof track.embeddedLyrics === 'string' && track.embeddedLyrics !== '' ? track.embeddedLyrics : null
    return { trackId: track.id, lyricsPath: track.lyricsPath ?? null, text: embedded, source: embedded === null ? null : 'embedded' }
  }

  // ── playlists ────────────────────────────────────────────────────────────────────────────────

  async listPlaylists(): Promise<PlaylistRecord[]> {
    return this.allPlaylists().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  async getPlaylist(id: unknown): Promise<PlaylistRecord | null> {
    return this.deps.playlists.get(k(requireString(id, 'id'))) ?? null
  }

  async createPlaylist(name: unknown, options?: any): Promise<PlaylistRecord> {
    const clean = requirePlaylistName(name)
    const nowIso = this.nowIso()
    const trackIds = await this.validateTrackIds(options?.trackIds ?? [], 'trackIds')
    const rec: PlaylistRecord = { id: `pl-${randomUUID().replace(/-/g, '').slice(0, 12)}`, name: clean, trackIds, createdAt: nowIso, updatedAt: nowIso }
    await this.deps.playlists.put(k(rec.id), rec)
    return rec
  }

  async updatePlaylist(id: unknown, patch: unknown): Promise<PlaylistRecord> {
    const existing = await this.getPlaylist(id)
    if (existing === null) throw musicError('music/playlist-not-found', `playlist not found: ${String(id)}`)
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw musicError('music/invalid-argument', 'patch must be an object')
    const p = patch as Record<string, unknown>
    const next: PlaylistRecord = { ...existing, trackIds: [...existing.trackIds], updatedAt: this.nowIso() }
    if ('name' in p) next.name = requirePlaylistName(p.name)
    if ('trackIds' in p) next.trackIds = await this.validateTrackIds(p.trackIds, 'trackIds')
    await this.deps.playlists.put(k(next.id), next)
    return next
  }

  async deletePlaylist(id: unknown): Promise<{ id: string; deleted: boolean }> {
    const pid = requireString(id, 'id')
    const deleted = (await this.deps.playlists.delete(k(pid))) !== false
    return { id: pid, deleted }
  }

  async addPlaylistTracks(id: unknown, trackIds: unknown): Promise<PlaylistRecord> {
    const existing = await this.getPlaylist(id)
    if (existing === null) throw musicError('music/playlist-not-found', `playlist not found: ${String(id)}`)
    const ids = await this.validateTrackIds(trackIds, 'trackIds')
    const merged = [...existing.trackIds]
    for (const tid of ids) if (!merged.includes(tid)) merged.push(tid)
    const next: PlaylistRecord = { ...existing, trackIds: merged, updatedAt: this.nowIso() }
    await this.deps.playlists.put(k(next.id), next)
    return next
  }

  async removePlaylistTracks(id: unknown, trackIds: unknown): Promise<PlaylistRecord> {
    const existing = await this.getPlaylist(id)
    if (existing === null) throw musicError('music/playlist-not-found', `playlist not found: ${String(id)}`)
    if (!Array.isArray(trackIds)) throw musicError('music/invalid-argument', 'trackIds must be an array')
    const drop = new Set(trackIds.filter((t): t is string => typeof t === 'string'))
    const next: PlaylistRecord = { ...existing, trackIds: existing.trackIds.filter((t) => !drop.has(t)), updatedAt: this.nowIso() }
    await this.deps.playlists.put(k(next.id), next)
    return next
  }

  private async validateTrackIds(value: unknown, name: string): Promise<string[]> {
    if (!Array.isArray(value)) throw musicError('music/invalid-argument', `${name} must be an array`)
    const out: string[] = []
    for (const raw of value) {
      if (typeof raw !== 'string' || raw === '') throw musicError('music/invalid-argument', `${name} entries must be track ids`)
      if (this.deps.tracks.get(k(raw)) === undefined) throw musicError('music/track-not-found', `track not found: ${raw}`)
      if (!out.includes(raw)) out.push(raw)
    }
    return out
  }

  // ── podcasts ─────────────────────────────────────────────────────────────────────────────────

  private fetchFn(): FetchLike {
    const impl = this.deps.fetchImpl ?? (globalThis as any).fetch
    if (typeof impl !== 'function') throw musicError('music/feed-fetch-failed', 'fetch is unavailable')
    return impl as FetchLike
  }

  private async fetchBuffer(url: string, opts: { timeoutMs: number; maxBytes: number; accept?: string; failCode: string }): Promise<{ bytes: Buffer; headers: Record<string, string> }> {
    const fetchImpl = this.fetchFn()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs)
    try {
      let res: any
      try {
        res = await fetchImpl(url, { method: 'GET', redirect: 'follow', signal: controller.signal, headers: { 'user-agent': 'my-chat-kernel/0.6', ...(opts.accept ? { accept: opts.accept } : {}) } })
      } catch (error) {
        throw musicError(opts.failCode, `请求失败 ${url}: ${errorMessage(error)}`)
      }
      if (res === null || typeof res !== 'object' || typeof res.arrayBuffer !== 'function') throw musicError(opts.failCode, `无效响应 ${url}`)
      if (typeof res.ok === 'boolean' && !res.ok) throw musicError(opts.failCode, `HTTP ${res.status} ${url}`)
      if (typeof res.status === 'number' && res.status >= 400) throw musicError(opts.failCode, `HTTP ${res.status} ${url}`)
      const lenHeader = typeof res.headers?.get === 'function' ? res.headers.get('content-length') : null
      if (lenHeader !== null && Number(lenHeader) > opts.maxBytes) throw musicError(opts.failCode, `响应过大 (${lenHeader} bytes) ${url}`)
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > opts.maxBytes) throw musicError(opts.failCode, `响应过大 (${buf.length} bytes) ${url}`)
      const headers: Record<string, string> = {}
      for (const key of ['etag', 'last-modified', 'content-type']) {
        const v = typeof res.headers?.get === 'function' ? res.headers.get(key) : null
        if (typeof v === 'string') headers[key] = v
      }
      return { bytes: buf, headers }
    } finally {
      clearTimeout(timer)
    }
  }

  async subscribePodcast(feedUrl: unknown): Promise<{ show: ShowRecord; created: boolean; episodesAdded: number }> {
    const url = requireString(feedUrl, 'feedUrl')
    if (!/^https?:\/\//i.test(url)) throw musicError('music/invalid-argument', 'feedUrl must be an http(s) URL')
    const existing = this.allShows().find((s) => s.feedUrl === url)
    if (existing !== undefined) {
      // already subscribed: keep the stored show (offline-safe); use refreshPodcast to pull new episodes
      return { show: existing, created: false, episodesAdded: 0 }
    }
    const showId = showIdFor(url)
    const clash = this.deps.shows.get(k(showId))
    if (clash !== undefined) throw musicError('music/invalid-argument', `show id already taken by another feed: ${showId}`)
    const { bytes, headers } = await this.fetchBuffer(url, { timeoutMs: FEED_TIMEOUT_MS, maxBytes: MAX_FEED_BYTES, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*', failCode: 'music/feed-fetch-failed' })
    const feed = parseFeedXml(bytes.toString('utf8'))
    const nowIso = this.nowIso()
    const show: ShowRecord = {
      id: showId,
      feedUrl: url,
      title: feed.title,
      ...(feed.author !== undefined ? { author: feed.author } : {}),
      ...(feed.imageUrl !== undefined ? { imageUrl: feed.imageUrl } : {}),
      ...(feed.description !== undefined ? { description: feed.description } : {}),
      lastFetchedAt: nowIso,
      ...(headers.etag !== undefined ? { etag: headers.etag } : {}),
      ...(headers['last-modified'] !== undefined ? { lastModified: headers['last-modified'] } : {}),
    }
    await this.deps.shows.put(k(showId), show)
    let episodesAdded = 0
    for (const item of feed.items) {
      const id = episodeIdFor(showId, item.guid)
      if (this.deps.episodes.get(k(id)) !== undefined) continue
      const ep: EpisodeRecord = {
        id,
        showId,
        guid: item.guid,
        title: item.title,
        ...(item.description !== undefined ? { description: item.description } : {}),
        audioUrl: item.audioUrl,
        durationMs: item.durationMs ?? null,
        ...(item.publishedAt !== undefined ? { publishedAt: item.publishedAt } : {}),
        downloadedPath: null,
        playedMs: 0,
        played: false,
        downloadedAt: null,
      }
      await this.deps.episodes.put(k(id), ep)
      episodesAdded += 1
    }
    return { show, created: true, episodesAdded }
  }

  async refreshPodcast(showId: unknown): Promise<{ show: ShowRecord; added: number; updated: number; total: number }> {
    const sid = requireString(showId, 'showId')
    const show = this.deps.shows.get(k(sid))
    if (show === undefined) throw musicError('music/show-not-found', `show not found: ${sid}`)
    const { bytes, headers } = await this.fetchBuffer(show.feedUrl, { timeoutMs: FEED_TIMEOUT_MS, maxBytes: MAX_FEED_BYTES, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*', failCode: 'music/feed-fetch-failed' })
    const feed = parseFeedXml(bytes.toString('utf8'))
    const nowIso = this.nowIso()
    const nextShow: ShowRecord = {
      ...show,
      title: feed.title || show.title,
      ...(feed.author !== undefined ? { author: feed.author } : {}),
      ...(feed.imageUrl !== undefined ? { imageUrl: feed.imageUrl } : {}),
      ...(feed.description !== undefined ? { description: feed.description } : {}),
      lastFetchedAt: nowIso,
      ...(headers.etag !== undefined ? { etag: headers.etag } : {}),
      ...(headers['last-modified'] !== undefined ? { lastModified: headers['last-modified'] } : {}),
    }
    await this.deps.shows.put(k(sid), nextShow)
    let added = 0
    let updated = 0
    for (const item of feed.items) {
      const id = episodeIdFor(sid, item.guid)
      const prev = this.deps.episodes.get(k(id))
      if (prev === undefined) {
        const ep: EpisodeRecord = {
          id,
          showId: sid,
          guid: item.guid,
          title: item.title,
          ...(item.description !== undefined ? { description: item.description } : {}),
          audioUrl: item.audioUrl,
          durationMs: item.durationMs ?? null,
          ...(item.publishedAt !== undefined ? { publishedAt: item.publishedAt } : {}),
          downloadedPath: null,
          playedMs: 0,
          played: false,
          downloadedAt: null,
        }
        await this.deps.episodes.put(k(id), ep)
        added += 1
      } else {
        const next: EpisodeRecord = {
          ...prev,
          title: item.title || prev.title,
          ...(item.description !== undefined ? { description: item.description } : {}),
          audioUrl: item.audioUrl || prev.audioUrl,
          durationMs: item.durationMs ?? prev.durationMs ?? null,
          ...(item.publishedAt !== undefined ? { publishedAt: item.publishedAt } : {}),
        }
        if (JSON.stringify(next) !== JSON.stringify(prev)) {
          await this.deps.episodes.put(k(id), next)
          updated += 1
        }
      }
    }
    const total = this.allEpisodes().filter((e) => e.showId === sid).length
    return { show: nextShow, added, updated, total }
  }

  async listShows(): Promise<ShowRecord[]> {
    return this.allShows().sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  }

  async listEpisodes(showId?: unknown): Promise<EpisodeRecord[]> {
    const sid = typeof showId === 'string' && showId !== '' ? showId : null
    if (sid !== null && this.deps.shows.get(k(sid)) === undefined) throw musicError('music/show-not-found', `show not found: ${sid}`)
    return this.allEpisodes()
      .filter((e) => sid === null || e.showId === sid)
      .sort((a, b) => String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? '')) || a.title.localeCompare(b.title))
  }

  async getEpisode(id: unknown): Promise<EpisodeRecord | null> {
    return this.deps.episodes.get(k(requireString(id, 'id'))) ?? null
  }

  /** Download an episode's audio into `<FILES_ROOT>/media/podcasts/<showId>/<episodeId>.<ext>`. */
  async downloadEpisode(episodeId: unknown, options?: any): Promise<EpisodeRecord> {
    const ep = await this.getEpisode(episodeId)
    if (ep === null) throw musicError('music/episode-not-found', `episode not found: ${String(episodeId)}`)
    if (typeof ep.downloadedPath === 'string' && ep.downloadedPath !== '' && options?.force !== true && existsSync(path.join(this.fsRoot('下载播客'), ep.downloadedPath))) return ep
    const filesRoot = this.fsRoot('下载播客')
    const { bytes, headers } = await this.fetchBuffer(ep.audioUrl, { timeoutMs: AUDIO_FETCH_TIMEOUT_MS, maxBytes: MAX_EPISODE_BYTES, accept: 'audio/*, */*', failCode: 'music/download-failed' })
    if (bytes.length === 0) throw musicError('music/download-failed', `空响应 ${ep.audioUrl}`)
    const ext = audioExtensionFor(ep.audioUrl, headers['content-type'])
    const rel = `media/podcasts/${ep.showId}/${ep.id}.${ext}`
    const abs = path.join(filesRoot, ...rel.split('/'))
    await mkdir(path.dirname(abs), { recursive: true })
    await writeFile(abs, bytes)
    const next: EpisodeRecord = { ...ep, downloadedPath: rel, downloadedAt: this.nowIso(), downloadedBytes: bytes.length } as EpisodeRecord
    await this.deps.episodes.put(k(ep.id), next)
    return next
  }

  async updateEpisodeProgress(episodeId: unknown, positionMs: unknown): Promise<EpisodeRecord> {
    const ep = await this.getEpisode(episodeId)
    if (ep === null) throw musicError('music/episode-not-found', `episode not found: ${String(episodeId)}`)
    if (typeof positionMs !== 'number' || !Number.isFinite(positionMs) || positionMs < 0) throw musicError('music/invalid-argument', 'positionMs must be a non-negative number')
    const duration = typeof ep.durationMs === 'number' && ep.durationMs > 0 ? ep.durationMs : 0
    const pos = duration > 0 ? Math.min(Math.round(positionMs), duration) : Math.round(positionMs)
    const next: EpisodeRecord = { ...ep, playedMs: pos, played: pos > 0 && (duration > 0 ? pos >= duration * 0.9 : ep.played) }
    await this.deps.episodes.put(k(ep.id), next)
    return next
  }

  async markEpisodePlayed(episodeId: unknown, played: unknown): Promise<EpisodeRecord> {
    const ep = await this.getEpisode(episodeId)
    if (ep === null) throw musicError('music/episode-not-found', `episode not found: ${String(episodeId)}`)
    const flag = played === true
    const duration = typeof ep.durationMs === 'number' && ep.durationMs > 0 ? ep.durationMs : 0
    const next: EpisodeRecord = { ...ep, played: flag, playedMs: flag && duration > 0 ? duration : ep.playedMs }
    await this.deps.episodes.put(k(ep.id), next)
    return next
  }

  /** Unsubscribe: drop the show + its episode records (downloaded files only when `options.deleteDownloads === true`). */
  async unsubscribePodcast(showId: unknown, options?: any): Promise<{ showId: string; removed: boolean; removedEpisodes: number; removedFiles: number }> {
    const sid = requireString(showId, 'showId')
    const removed = (await this.deps.shows.delete(k(sid))) !== false
    let removedEpisodes = 0
    let removedFiles = 0
    for (const ep of this.allEpisodes()) {
      if (ep.showId !== sid) continue
      await this.deps.episodes.delete(k(ep.id))
      removedEpisodes += 1
      if (options?.deleteDownloads === true && typeof ep.downloadedPath === 'string' && ep.downloadedPath !== '' && this.deps.filesRoot) {
        try {
          const abs = path.join(this.deps.filesRoot, ...ep.downloadedPath.split('/'))
          await rm(abs, { force: true })
          removedFiles += 1
        } catch {
          /* best effort */
        }
      }
    }
    return { showId: sid, removed, removedEpisodes, removedFiles }
  }

  // ── player state ─────────────────────────────────────────────────────────────────────────────

  async getPlayerState(): Promise<PlayerState> {
    return { ...this.globalState().playerState }
  }

  async setPlayerState(patch: unknown): Promise<PlayerState> {
    const g = this.globalState()
    const next = mergePlayerState(g.playerState, patch, this.nowIso())
    g.playerState = next
    await this.saveGlobal(g)
    return { ...next }
  }

  // ── agent tools (logic lives here so unit tests can drive it without the tool registry) ───────

  async toolSearch(query: unknown, limit?: unknown): Promise<{ results: Array<{ kind: string; id: string; title: string; detail: string; path: string; durationMs: number }>; count: number }> {
    if (typeof query !== 'string' || query.trim() === '') throw musicError('music/invalid-argument', 'query must be a non-empty string')
    const q = query.trim().toLowerCase()
    const max = clampInt(limit, 1, 50, 10)
    const scored: Array<{ score: number; item: { kind: string; id: string; title: string; detail: string; path: string; durationMs: number } }> = []
    for (const t of this.allTracks()) {
      const hay = `${t.title} ${t.artist} ${t.album} ${t.albumArtist ?? ''}`.toLowerCase()
      const idx = hay.indexOf(q)
      if (idx < 0) continue
      const score = (t.title.toLowerCase() === q ? 100 : 0) + (t.title.toLowerCase().includes(q) ? 50 : 0) + (10 - Math.min(10, idx / 10))
      scored.push({ score, item: { kind: 'track', id: t.id, title: t.title, detail: [t.artist, t.album].filter((x) => x !== '').join(' — '), path: t.path, durationMs: t.durationMs } })
    }
    const showTitles = new Map(this.allShows().map((s) => [s.id, s.title]))
    for (const ep of this.allEpisodes()) {
      const showTitle = showTitles.get(ep.showId) ?? ''
      const hay = `${ep.title} ${showTitle}`.toLowerCase()
      const idx = hay.indexOf(q)
      if (idx < 0) continue
      const score = (ep.title.toLowerCase() === q ? 100 : 0) + (ep.title.toLowerCase().includes(q) ? 50 : 0) + (5 - Math.min(5, idx / 10))
      scored.push({ score, item: { kind: 'episode', id: ep.id, title: ep.title, detail: showTitle, path: ep.audioUrl, durationMs: typeof ep.durationMs === 'number' ? ep.durationMs : 0 } })
    }
    scored.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title))
    const results = scored.slice(0, max).map((s) => s.item)
    return { results, count: results.length }
  }

  /** `music_play({query})`: best match → queue = same album (tracks) or same show (episodes); sets playerState.current. */
  async toolPlay(query: unknown): Promise<{ playing: boolean; reason?: string; current?: Cue; title?: string; queueLength?: number; playerState?: PlayerState }> {
    if (typeof query !== 'string' || query.trim() === '') throw musicError('music/invalid-argument', 'query must be a non-empty string')
    const q = query.trim().toLowerCase()
    const tracks = this.allTracks().filter((t) => !t.missing)
    const exact = tracks.find((t) => t.title.toLowerCase() === q)
    const partial = tracks.find((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q))
    if (exact !== undefined || partial !== undefined) {
      const track = (exact ?? partial)!
      const albumTracks = track.album !== '' ? tracks.filter((t) => t.album === track.album && (t.albumArtist ?? t.artist) === (track.albumArtist ?? track.artist)).sort((a, b) => (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 1e9) - (b.trackNo ?? 1e9)) : [track]
      const queue: Cue[] = (albumTracks.length > 0 ? albumTracks : [track]).map((t) => ({ kind: 'track' as const, id: t.id }))
      const queueIndex = Math.max(0, queue.findIndex((c) => c.id === track.id))
      const state = await this.setPlayerState({ current: { kind: 'track', id: track.id }, positionMs: 0, queue, queueIndex, paused: false })
      return { playing: true, current: { kind: 'track', id: track.id }, title: track.title, queueLength: queue.length, playerState: state }
    }
    const episodes = this.allEpisodes()
    const showTitles = new Map(this.allShows().map((s) => [s.id, s.title]))
    const ep = episodes.find((e) => `${e.title} ${showTitles.get(e.showId) ?? ''}`.toLowerCase().includes(q))
    if (ep !== undefined) {
      const showEps = episodes.filter((e) => e.showId === ep.showId).sort((a, b) => String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? '')))
      const queue: Cue[] = showEps.map((e) => ({ kind: 'episode' as const, id: e.id }))
      const queueIndex = Math.max(0, queue.findIndex((c) => c.id === ep.id))
      const state = await this.setPlayerState({ current: { kind: 'episode', id: ep.id }, positionMs: 0, queue, queueIndex, paused: false })
      return { playing: true, current: { kind: 'episode', id: ep.id }, title: ep.title, queueLength: queue.length, playerState: state }
    }
    return { playing: false, reason: 'no-match' }
  }

  /** `music_control({action, value?})`: play | pause | toggle | next | prev | stop | seek | volume | mode. */
  async toolControl(action: unknown, value?: unknown): Promise<{ ok: boolean; action: string; playerState: PlayerState }> {
    if (typeof action !== 'string' || action.trim() === '') throw musicError('music/invalid-argument', 'action must be a non-empty string')
    const act = action.trim().toLowerCase()
    const state = await this.getPlayerState()
    switch (act) {
      case 'play':
        return { ok: true, action: act, playerState: await this.setPlayerState({ paused: false }) }
      case 'pause':
        return { ok: true, action: act, playerState: await this.setPlayerState({ paused: true }) }
      case 'toggle':
        return { ok: true, action: act, playerState: await this.setPlayerState({ paused: !state.paused }) }
      case 'stop':
        return { ok: true, action: act, playerState: await this.setPlayerState({ paused: true, positionMs: 0, current: null }) }
      case 'seek': {
        const ms = typeof value === 'number' ? value : Number(value)
        if (!Number.isFinite(ms) || ms < 0) throw musicError('music/invalid-argument', 'seek value must be a non-negative number of milliseconds')
        return { ok: true, action: act, playerState: await this.setPlayerState({ positionMs: Math.round(ms) }) }
      }
      case 'volume': {
        const v = typeof value === 'number' ? value : Number(value)
        if (!Number.isFinite(v)) throw musicError('music/invalid-argument', 'volume value must be a number in [0,1]')
        return { ok: true, action: act, playerState: await this.setPlayerState({ volume: v }) }
      }
      case 'mode': {
        if (!PLAYER_MODES.includes(value as any)) throw musicError('music/invalid-argument', `mode must be one of ${PLAYER_MODES.join('|')}`)
        return { ok: true, action: act, playerState: await this.setPlayerState({ mode: value as PlayerState['mode'] }) }
      }
      case 'next':
      case 'prev': {
        if (state.queue.length === 0) return { ok: false, action: act, playerState: state }
        const delta = act === 'next' ? 1 : -1
        let idx = state.queueIndex + delta
        if (state.mode === 'repeat-one' && act === 'next') idx = state.queueIndex
        if (idx >= state.queue.length) idx = state.mode === 'order' ? state.queue.length - 1 : 0
        if (idx < 0) idx = state.queue.length - 1
        const cue = state.queue[idx] ?? null
        return { ok: true, action: act, playerState: await this.setPlayerState({ queueIndex: idx, current: cue, positionMs: 0, paused: false }) }
      }
      default:
        throw musicError('music/invalid-argument', `unknown action: ${act}`)
    }
  }
}

function requirePlaylistName(name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') throw musicError('music/invalid-argument', 'name must be a non-empty string')
  const clean = name.trim()
  if (clean.length > 200) throw musicError('music/invalid-argument', 'name must be at most 200 characters')
  return clean
}

function safeDisplayPath(absPath: string): string {
  return path.resolve(absPath)
}

function sortTracks(items: TrackRecord[], sort: unknown): TrackRecord[] {
  const mode = typeof sort === 'string' ? sort : 'default'
  const copy = [...items]
  const byTitle = (a: TrackRecord, b: TrackRecord) => a.title.localeCompare(b.title)
  switch (mode) {
    case 'title':
      return copy.sort(byTitle)
    case 'artist':
      return copy.sort((a, b) => a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album) || (a.trackNo ?? 1e9) - (b.trackNo ?? 1e9))
    case 'album':
      return copy.sort((a, b) => a.album.localeCompare(b.album) || (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 1e9) - (b.trackNo ?? 1e9))
    case 'addedAt':
      return copy.sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)) || byTitle(a, b))
    case 'duration':
      return copy.sort((a, b) => b.durationMs - a.durationMs || byTitle(a, b))
    default:
      return copy.sort((a, b) => a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album) || (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 1e9) - (b.trackNo ?? 1e9) || byTitle(a, b))
  }
}

/** File extension for a downloaded episode: URL pathname first, then content-type. */
export function audioExtensionFor(url: string, contentType?: string): string {
  const known = ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'wma']
  try {
    const pathname = new URL(url).pathname
    const ext = path.extname(pathname).replace(/^\./, '').toLowerCase()
    if (known.includes(ext)) return ext === 'oga' ? 'ogg' : ext
  } catch {
    /* malformed URL: fall through to content-type */
  }
  const ct = String(contentType ?? '').toLowerCase()
  if (ct.includes('mpeg')) return 'mp3'
  if (ct.includes('mp4') || ct.includes('m4a')) return 'm4a'
  if (ct.includes('ogg') || ct.includes('opus')) return 'ogg'
  if (ct.includes('wav')) return 'wav'
  if (ct.includes('flac')) return 'flac'
  if (ct.includes('aac')) return 'aac'
  return 'mp3'
}
