/**
 * @mychat/kernel-gallery — dependency-free core for the `gallery` namespace (00-FREEZE R15, §5.1 #23,
 * §5.2 #27; design 03 §4.7): unified image asset library.
 *
 * Storage: `mychat_gallery` (per-record) — assets / albums / trash + global `{schemaVersion,
 * legacyDrawImportedAt}`. Object directory under `<FILES_ROOT>/media/gallery/`:
 *   orig/<sha[0:2]>/<sha>.<ext>   content-addressed originals (imports, screenshots, avatars, draw outputs)
 *   thumbs/<id>.<ext>             caller-provided thumbnails (frontend canvas); falls back to the original
 *   .trash/<id>/{orig,thumb}.*    deleted assets (restorable)
 * Exports go to `<FILES_ROOT>/exports/gallery/<exportId>/`.
 *
 * Legacy draw linkage (R15): `mychat_draw.history` (read-only) and `<v6>/migration/derived/gallery-assets.json`
 * are merged into queries immediately and can be materialised into `mychat_gallery.assets` via
 * `syncLegacyDraw()` (id `draw-<legacyId>`, `source:'draw'`, `legacy:true`).
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ASSET_SOURCES } from './domain'
import type { ImageMime } from './image'
import {
  extensionForMime,
  mimeForExtension,
  normalizeTags,
  probeImage,
  decodeBase64Image,
  sniffImageMime,
  toStringArray,
} from './image'
import {
  collectLegacyDraw,
  projectLegacyAsset,
  readDerivedGalleryAssets,
  readMychatDrawFromDomain,
  readMychatDrawFromFile,
} from './legacy'
import type { LegacyDrawEntry } from './legacy'
import { captionSystemPrompt, normalizeCaptionMode, parseCaptionResponse, type CaptionMode, type CaptionTarget } from './caption'

export const PACKAGE = '@mychat/kernel-gallery'

export const MAX_INGEST_BYTES = 200 * 1024 * 1024
export const MAX_THUMB_BYTES = 10 * 1024 * 1024
export const LIST_DEFAULT_LIMIT = 100
export const LIST_MAX_LIMIT = 1000
export const EXPORT_LIMIT = 5000

export type AssetSource = 'draw' | 'import' | 'screenshot' | 'avatar'

// ── key escaping ─────────────────────────────────────────────────────────────────────────────────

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

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '')
}

export function galleryError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.name = 'GalleryError'
  error.code = code
  return error
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw galleryError('gallery/invalid-argument', `${name} must be a non-empty string`)
  return value.trim()
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.min(max, Math.max(min, n))
}

function asObject(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : null
}

function safeSegment(value: string, fallback: string): string {
  const clean = value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  return clean === '' || clean === '.' || clean === '..' ? fallback : clean
}

/** Normalize a relative path inside the files root; rejects absolute paths and `..` traversal. */
export function safeRelPath(rel: string): string | null {
  const norm = String(rel ?? '').replace(/\\/g, '/').trim()
  if (norm === '' || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return null
  const parts = norm.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null
  return parts.join('/')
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

export interface AssetRecord {
  id: string
  sha256: string
  relPath: string
  thumbPath: string
  kind: 'image' | 'gif'
  width: number
  height: number
  mime: string
  sizeBytes: number
  createdAt: string
  addedAt: string
  source: AssetSource
  sourceRef?: Record<string, any> | null
  favorite: boolean
  albums: string[]
  tags: string[]
  caption?: string | null
  captionModel?: string | null
  legacyId?: string
  legacy?: boolean
  [key: string]: unknown
}

export interface AlbumRecord {
  id: string
  name: string
  coverAssetId?: string | null
  order: number
  createdAt: string
  [key: string]: unknown
}

export interface TrashRecord {
  assetId: string
  deletedAt: string
  asset?: AssetRecord
  files?: { orig?: string; thumb?: string }
  [key: string]: unknown
}

export interface GalleryGlobal {
  schemaVersion: 1
  legacyDrawImportedAt?: string | null
  [key: string]: unknown
}

export interface CaptionRunnerInput {
  asset: AssetRecord
  bytes: Buffer
  mime: string
  target: CaptionTarget
  mode: CaptionMode
  systemPrompt: string
}

export type CaptionRunner = (input: CaptionRunnerInput) => Promise<string>

export interface GalleryCoreDeps {
  assets: KvTableLike<AssetRecord>
  albums: KvTableLike<AlbumRecord>
  trash: KvTableLike<TrashRecord>
  global: GlobalLike<GalleryGlobal>
  /** `<v6>/files` — orig/thumbs/.trash/exports live under `media/gallery/` and `exports/gallery/`. */
  filesRoot: string | null
  /** `<v6>` root (MYCHAT_DATA_ROOT): migration derived file at `<dataRoot>/migration/derived/gallery-assets.json`. */
  dataRoot?: string | null
  /** `<DSH_HOME>/data`: legacy single-layout `mychat_draw.json`. */
  storageRoot?: string | null
  /** `storageDomain.get(name)` — optional access to an already-open `mychat_draw` domain. */
  getOpenDomain?: (name: string) => any
  now?: () => number
  /** Resolve the LLM target for captioning (`null` when no model is configured). */
  resolveTarget?: (override: { provider?: unknown; model?: unknown } | null | undefined) => CaptionTarget | null
  /** One multimodal LLM round-trip (index.ts wires DSH attachments + llm; unit tests inject a stub). */
  captionRunner?: CaptionRunner | null
}

function publicAsset(rec: AssetRecord): AssetRecord {
  return {
    ...rec,
    tags: Array.isArray(rec.tags) ? [...rec.tags] : [],
    albums: Array.isArray(rec.albums) ? [...rec.albums] : [],
    sourceRef: rec.sourceRef ?? null,
    caption: rec.caption ?? null,
    captionModel: rec.captionModel ?? null,
  }
}

function summarizeAsset(a: AssetRecord): Record<string, unknown> {
  return {
    id: a.id,
    source: a.source,
    kind: a.kind,
    relPath: a.relPath,
    thumbPath: a.thumbPath,
    width: a.width,
    height: a.height,
    mime: a.mime,
    sizeBytes: a.sizeBytes,
    createdAt: a.createdAt,
    addedAt: a.addedAt,
    favorite: a.favorite === true,
    albums: Array.isArray(a.albums) ? [...a.albums] : [],
    tags: Array.isArray(a.tags) ? [...a.tags] : [],
    caption: a.caption ?? null,
    captionModel: a.captionModel ?? null,
    prompt: typeof a.sourceRef?.prompt === 'string' ? a.sourceRef.prompt : null,
    legacy: a.legacy === true,
  }
}

/** Move a file across directories on the same volume, falling back to copy + unlink. */
async function moveFile(from: string, to: string): Promise<void> {
  await mkdir(path.dirname(to), { recursive: true })
  try {
    await rename(from, to)
  } catch {
    await copyFile(from, to)
    await rm(from, { force: true })
  }
}

export class GalleryCore {
  private readonly now: () => number

  constructor(private readonly deps: GalleryCoreDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString()
  }

  private fsRoot(what: string): string {
    if (this.deps.filesRoot === null || this.deps.filesRoot === undefined || this.deps.filesRoot === '') {
      throw galleryError('gallery/files-root-unavailable', `文件库目录不可用（MYCHAT_DATA_ROOT / DSH_HOME 未设置），无法${what}`)
    }
    return this.deps.filesRoot
  }

  private absOf(relPath: string): string {
    return path.join(this.fsRoot('访问图库文件'), ...relPath.split('/'))
  }

  private globalState(): GalleryGlobal {
    const g = this.deps.global.get() as any
    return { schemaVersion: 1, legacyDrawImportedAt: typeof g?.legacyDrawImportedAt === 'string' ? g.legacyDrawImportedAt : null, ...(g !== null && typeof g === 'object' ? g : {}) } as GalleryGlobal
  }

  private allAssets(): AssetRecord[] {
    const out: AssetRecord[] = []
    for (const [, rec] of this.deps.assets.entries()) if (rec !== null && typeof rec === 'object' && typeof rec.id === 'string') out.push(rec)
    return out
  }

  private allAlbums(): AlbumRecord[] {
    const out: AlbumRecord[] = []
    for (const [, rec] of this.deps.albums.entries()) if (rec !== null && typeof rec === 'object' && typeof rec.id === 'string') out.push(rec)
    return out
  }

  private allTrash(): TrashRecord[] {
    const out: TrashRecord[] = []
    for (const [, rec] of this.deps.trash.entries()) if (rec !== null && typeof rec === 'object' && typeof rec.assetId === 'string') out.push(rec)
    return out
  }

  // ── legacy draw linkage ──────────────────────────────────────────────────────────────────────

  private derivedFile(): string | null {
    const root = typeof this.deps.dataRoot === 'string' && this.deps.dataRoot !== '' ? this.deps.dataRoot : ''
    if (root === '') return null
    return path.join(root, 'migration', 'derived', 'gallery-assets.json')
  }

  private legacySources(): { derived: ReturnType<typeof readDerivedGalleryAssets>; drawRecords: ReturnType<typeof readMychatDrawFromFile> } {
    const derived = readDerivedGalleryAssets(this.derivedFile())
    let domainRecords: ReturnType<typeof readMychatDrawFromDomain> = []
    try {
      const domain = this.deps.getOpenDomain?.('mychat_draw')
      if (domain !== undefined && domain !== null) domainRecords = readMychatDrawFromDomain(domain)
    } catch {
      domainRecords = []
    }
    const fileRecords = readMychatDrawFromFile(this.deps.storageRoot)
    // the open domain and the unit file describe the same table; file reads only add missing ids
    const seen = new Set(domainRecords.map((r) => r.legacyId))
    const drawRecords = [...domainRecords, ...fileRecords.filter((r) => !seen.has(r.legacyId))]
    return { derived, drawRecords }
  }

  /** All legacy draw entries from the derived sidecar + `mychat_draw.history` (read-only). */
  legacyEntries(): LegacyDrawEntry[] {
    const { derived, drawRecords } = this.legacySources()
    return collectLegacyDraw(derived, drawRecords)
  }

  /**
   * Materialise legacy draw entries into `mychat_gallery.assets` (R15: `id:'draw-<legacyId>'`, `source:'draw'`,
   * `legacy:true`). Idempotent; existing assets are never overwritten (user edits win).
   */
  async syncLegacyDraw(): Promise<{ imported: number; existing: number; total: number; derived: number; drawHistory: number; importedAt: string }> {
    const { derived, drawRecords } = this.legacySources()
    const entries = collectLegacyDraw(derived, drawRecords)
    let imported = 0
    let existing = 0
    for (const entry of entries) {
      const key = k(entry.id)
      if (this.deps.assets.get(key) !== undefined) {
        existing += 1
        continue
      }
      const rec = projectLegacyAsset(entry, this.nowIso())
      // best-effort enrich from the copied file when it is present under the files root
      if (rec.relPath !== '' && this.deps.filesRoot) {
        try {
          const abs = path.join(this.deps.filesRoot, ...rec.relPath.split('/'))
          if (existsSync(abs)) {
            const st = await stat(abs)
            rec.sizeBytes = st.size
            if (st.size <= 32 * 1024 * 1024) {
              const bytes = await readFile(abs)
              rec.sha256 = sha256Hex(bytes)
              const info = probeImage(bytes)
              if (info !== null) {
                rec.width = info.width
                rec.height = info.height
                rec.mime = info.mime
                rec.kind = info.kind
              }
            }
          }
        } catch {
          /* keep the bare projection */
        }
      }
      rec.sourceRef = { ...(rec.sourceRef ?? {}), entry_derived: entry.fromDerived, entry_draw_history: entry.fromDrawHistory }
      await this.deps.assets.put(key, rec)
      imported += 1
    }
    const importedAt = this.nowIso()
    const g = this.globalState()
    g.legacyDrawImportedAt = importedAt
    await this.deps.global.set(g)
    return { imported, existing, total: entries.length, derived: derived.length, drawHistory: drawRecords.length, importedAt }
  }

  /** Domain assets + legacy draw projections not yet materialised (dedup by id). */
  private mergedAssets(includeLegacy = true): AssetRecord[] {
    const domain = this.allAssets()
    if (!includeLegacy) return domain
    const ids = new Set(domain.map((a) => a.id))
    const projected: AssetRecord[] = []
    for (const entry of this.legacyEntries()) {
      if (ids.has(entry.id)) continue
      const rec = projectLegacyAsset(entry, entry.createdAt || this.nowIso())
      projected.push({ ...rec, legacy: true })
    }
    return [...domain, ...projected]
  }

  /** Return the domain asset for `id`, materialising a legacy draw projection on demand. */
  private async ensureMaterialized(id: string): Promise<AssetRecord | null> {
    const existing = this.deps.assets.get(k(id))
    if (existing !== undefined) return existing
    const entry = this.legacyEntries().find((e) => e.id === id)
    if (entry === undefined) return null
    const rec = projectLegacyAsset(entry, this.nowIso())
    await this.deps.assets.put(k(rec.id), rec)
    return rec
  }

  private validateAlbumIds(value: unknown): string[] {
    const ids = toStringArray(value, 'albums')
    for (const albumId of ids) {
      if (this.deps.albums.get(k(albumId)) === undefined) throw galleryError('gallery/album-not-found', `album not found: ${albumId}`)
    }
    return ids
  }

  // ── ingest ───────────────────────────────────────────────────────────────────────────────────

  private async readInputBytes(request: Record<string, any>, allowRelPath: boolean): Promise<{ bytes: Buffer; filename: string | null }> {
    if (typeof request.dataBase64 === 'string' && request.dataBase64.trim() !== '') {
      let bytes: Buffer
      try {
        bytes = decodeBase64Image(request.dataBase64)
      } catch {
        throw galleryError('gallery/invalid-argument', 'dataBase64 is not valid base64')
      }
      return { bytes, filename: typeof request.filename === 'string' ? request.filename : null }
    }
    if (allowRelPath && typeof request.relPath === 'string' && request.relPath.trim() !== '') {
      const rel = safeRelPath(request.relPath)
      if (rel === null) throw galleryError('gallery/invalid-argument', 'relPath must be a relative path inside the files root')
      const abs = this.absOf(rel)
      let st: any
      try {
        st = await stat(abs)
      } catch {
        throw galleryError('gallery/file-not-found', `source file not found: ${rel}`)
      }
      if (!st.isFile()) throw galleryError('gallery/file-not-found', `source path is not a file: ${rel}`)
      if (st.size > MAX_INGEST_BYTES) throw galleryError('gallery/image-too-large', `image exceeds ${MAX_INGEST_BYTES} bytes`)
      return { bytes: await readFile(abs), filename: path.basename(abs) }
    }
    if (typeof request.path === 'string' && request.path.trim() !== '') {
      const abs = path.resolve(request.path.trim())
      let st: any
      try {
        st = await stat(abs)
      } catch {
        throw galleryError('gallery/file-not-found', `source file not found: ${abs}`)
      }
      if (!st.isFile()) throw galleryError('gallery/file-not-found', `source path is not a file: ${abs}`)
      if (st.size > MAX_INGEST_BYTES) throw galleryError('gallery/image-too-large', `image exceeds ${MAX_INGEST_BYTES} bytes`)
      return { bytes: await readFile(abs), filename: path.basename(abs) }
    }
    throw galleryError('gallery/invalid-argument', 'one of path, relPath or dataBase64 is required')
  }

  private async writeOrig(bytes: Buffer, sha256: string, ext: string): Promise<string> {
    const rel = `media/gallery/orig/${sha256.slice(0, 2)}/${sha256}.${ext}`
    const abs = this.absOf(rel)
    if (!existsSync(abs)) {
      await mkdir(path.dirname(abs), { recursive: true })
      await writeFile(abs, bytes)
    }
    return rel
  }

  private async writeProvidedThumb(id: string, thumbBase64: unknown, thumbMime: unknown): Promise<string | null> {
    if (typeof thumbBase64 !== 'string' || thumbBase64.trim() === '') return null
    let bytes: Buffer
    try {
      bytes = decodeBase64Image(thumbBase64)
    } catch {
      throw galleryError('gallery/invalid-argument', 'thumbBase64 is not valid base64')
    }
    if (bytes.length === 0) throw galleryError('gallery/invalid-argument', 'thumbBase64 is empty')
    if (bytes.length > MAX_THUMB_BYTES) throw galleryError('gallery/invalid-argument', `thumbnail exceeds ${MAX_THUMB_BYTES} bytes`)
    const mime = typeof thumbMime === 'string' && thumbMime !== '' ? thumbMime : 'image/webp'
    const ext = extensionForMime(mime) ?? 'webp'
    const rel = `media/gallery/thumbs/${id}.${ext}`
    const abs = this.absOf(rel)
    await mkdir(path.dirname(abs), { recursive: true })
    await writeFile(abs, bytes)
    return rel
  }

  /**
   * `ingest({path?|dataBase64?, filename?, source?: 'import'|'screenshot'|'avatar', tags?, albums?, sourceRef?,
   * createdAt?, thumbBase64?, thumbMime?, dedupe?})` → `{asset, deduped}`.
   * Copies the image into `media/gallery/orig/<sha[0:2]>/<sha>.<ext>` (content-addressed, dedup by sha256).
   */
  async ingest(request: unknown): Promise<{ asset: AssetRecord; deduped: boolean }> {
    const req = asObject(request)
    if (req === null) throw galleryError('gallery/invalid-argument', 'request must be an object')
    const source: AssetSource = req.source === undefined || req.source === null || req.source === '' ? 'import' : (req.source as AssetSource)
    if (source === 'draw' || !(ASSET_SOURCES as readonly string[]).includes(source)) throw galleryError('gallery/invalid-argument', "source must be one of import|screenshot|avatar (use ingestDraw for draw outputs)")
    this.fsRoot('导入图片')
    const { bytes, filename } = await this.readInputBytes(req, false)
    if (bytes.length === 0) throw galleryError('gallery/unsupported-image', 'image bytes are empty')
    const info = probeImage(bytes)
    if (info === null) throw galleryError('gallery/unsupported-image', 'unsupported or malformed image (png/jpg/webp/gif/bmp/avif expected)')
    const sha256 = sha256Hex(bytes)
    const tags = normalizeTags(req.tags)
    const albums = this.validateAlbumIds(req.albums)
    const dedupe = req.dedupe !== false
    if (dedupe) {
      const existing = this.allAssets().find((a) => a.sha256 === sha256 && a.sha256 !== '')
      if (existing !== undefined) {
        const mergedTags = [...existing.tags]
        for (const t of tags) if (!mergedTags.includes(t)) mergedTags.push(t)
        const mergedAlbums = [...(existing.albums ?? [])]
        for (const a of albums) if (!mergedAlbums.includes(a)) mergedAlbums.push(a)
        if (mergedTags.length !== existing.tags.length || mergedAlbums.length !== (existing.albums ?? []).length) {
          const next: AssetRecord = { ...existing, tags: mergedTags, albums: mergedAlbums }
          await this.deps.assets.put(k(next.id), next)
          return { asset: publicAsset(next), deduped: true }
        }
        return { asset: publicAsset(existing), deduped: true }
      }
    }
    let id = `ast-${sha256.slice(0, 16)}`
    if (this.deps.assets.get(k(id)) !== undefined) id = `ast-${sha256.slice(0, 16)}-${randomUUID().slice(0, 4)}`
    const origRel = await this.writeOrig(bytes, sha256, info.ext)
    const thumbRel = await this.writeProvidedThumb(id, req.thumbBase64, req.thumbMime)
    const nowIso = this.nowIso()
    const sourceRef = asObject(req.sourceRef)
    const asset: AssetRecord = {
      id,
      sha256,
      relPath: origRel,
      thumbPath: thumbRel ?? origRel,
      kind: info.kind,
      width: info.width,
      height: info.height,
      mime: info.mime,
      sizeBytes: bytes.length,
      createdAt: typeof req.createdAt === 'string' && req.createdAt.trim() !== '' ? req.createdAt.trim() : nowIso,
      addedAt: nowIso,
      source,
      sourceRef,
      favorite: false,
      albums,
      tags,
      caption: null,
      captionModel: null,
    }
    await this.deps.assets.put(k(id), asset)
    return { asset: publicAsset(asset), deduped: false }
  }

  /**
   * `ingestDraw({relPath?: 'generated/<name>'|path?|dataBase64?, prompt, negative?, model?, steps?, cfg?, seed?,
   * sessionId?, legacyId?, tags?, thumbBase64?, thumbMime?, createdAt?})` → `{asset, deduped}`.
   * New draw outputs land in `mychat_gallery` with `source:'draw'` and prompt/seed metadata in `sourceRef`
   * (R15: `legacyId` → id `draw-<legacyId>`; otherwise `drw-<sha16>`).
   */
  async ingestDraw(request: unknown): Promise<{ asset: AssetRecord; deduped: boolean }> {
    const req = asObject(request)
    if (req === null) throw galleryError('gallery/invalid-argument', 'request must be an object')
    this.fsRoot('保存绘图产物')
    const { bytes } = await this.readInputBytes(req, true)
    if (bytes.length === 0) throw galleryError('gallery/unsupported-image', 'image bytes are empty')
    const info = probeImage(bytes)
    if (info === null) throw galleryError('gallery/unsupported-image', 'unsupported or malformed image (png/jpg/webp/gif/bmp/avif expected)')
    const sha256 = sha256Hex(bytes)
    const legacyId = typeof req.legacyId === 'string' && req.legacyId.trim() !== '' ? req.legacyId.trim() : null
    const id = legacyId !== null ? `draw-${legacyId}` : `drw-${sha256.slice(0, 16)}`
    const existing = this.deps.assets.get(k(id))
    if (existing !== undefined) return { asset: publicAsset(existing), deduped: true }
    const origRel = await this.writeOrig(bytes, sha256, info.ext)
    const thumbRel = await this.writeProvidedThumb(id, req.thumbBase64, req.thumbMime)
    const nowIso = this.nowIso()
    const sourceRef: Record<string, any> = {}
    for (const field of ['prompt', 'negative', 'model', 'steps', 'cfg', 'seed', 'sessionId', 'sampler', 'size', 'source']) {
      if (req[field] !== undefined && req[field] !== null) sourceRef[field] = req[field]
    }
    if (typeof req.relPath === 'string' && req.relPath.trim() !== '') sourceRef.generatedRelPath = req.relPath.trim().replace(/\\/g, '/')
    if (typeof req.prompt === 'string' && req.prompt !== '' && sourceRef.prompt === undefined) sourceRef.prompt = req.prompt
    const asset: AssetRecord = {
      id,
      sha256,
      relPath: origRel,
      thumbPath: thumbRel ?? origRel,
      kind: info.kind,
      width: info.width,
      height: info.height,
      mime: info.mime,
      sizeBytes: bytes.length,
      createdAt: typeof req.createdAt === 'string' && req.createdAt.trim() !== '' ? req.createdAt.trim() : nowIso,
      addedAt: nowIso,
      source: 'draw',
      sourceRef,
      favorite: false,
      albums: this.validateAlbumIds(req.albums),
      tags: normalizeTags(req.tags),
      caption: null,
      captionModel: null,
      ...(legacyId !== null ? { legacyId } : {}),
    }
    await this.deps.assets.put(k(id), asset)
    return { asset: publicAsset(asset), deduped: false }
  }

  // ── query / list ─────────────────────────────────────────────────────────────────────────────

  /** `list({q?, source?, albumId?, tag?, favorite?, kind?, from?, to?, includeLegacy?, sort?, order?, limit?, offset?})`. */
  async list(options?: any): Promise<{ items: AssetRecord[]; total: number; offset: number; limit: number }> {
    const opt = options ?? {}
    if (asObject(opt) === null) throw galleryError('gallery/invalid-argument', 'options must be an object')
    const q = typeof opt.q === 'string' ? opt.q.trim().toLowerCase() : ''
    const source = typeof opt.source === 'string' && opt.source !== '' ? opt.source : null
    if (source !== null && !(ASSET_SOURCES as readonly string[]).includes(source)) throw galleryError('gallery/invalid-argument', `source must be one of ${ASSET_SOURCES.join('|')}`)
    const albumId = typeof opt.albumId === 'string' && opt.albumId !== '' ? opt.albumId : null
    const tag = typeof opt.tag === 'string' && opt.tag !== '' ? opt.tag : null
    const kind = typeof opt.kind === 'string' && opt.kind !== '' ? opt.kind : null
    if (kind !== null && kind !== 'image' && kind !== 'gif') throw galleryError('gallery/invalid-argument', 'kind must be image|gif')
    const from = typeof opt.from === 'string' && opt.from !== '' ? opt.from : null
    const to = typeof opt.to === 'string' && opt.to !== '' ? opt.to : null
    const includeLegacy = opt.includeLegacy !== false
    const sort = typeof opt.sort === 'string' ? opt.sort : 'addedAt'
    const order = opt.order === 'asc' ? 1 : -1
    const limit = clampInt(opt.limit, 1, LIST_MAX_LIMIT, LIST_DEFAULT_LIMIT)
    const offset = clampInt(opt.offset, 0, Number.MAX_SAFE_INTEGER, 0)

    let items = this.mergedAssets(includeLegacy).filter((a) => {
      if (source !== null && a.source !== source) return false
      if (albumId !== null && !(a.albums ?? []).includes(albumId)) return false
      if (tag !== null && !(a.tags ?? []).includes(tag)) return false
      if (typeof opt.favorite === 'boolean' && (a.favorite === true) !== opt.favorite) return false
      if (kind !== null && a.kind !== kind) return false
      if (from !== null && String(a.createdAt ?? '') < from) return false
      if (to !== null && String(a.createdAt ?? '') > to) return false
      if (q !== '') {
        const prompt = typeof a.sourceRef?.prompt === 'string' ? a.sourceRef.prompt : ''
        const model = typeof a.sourceRef?.model === 'string' ? a.sourceRef.model : ''
        const hay = `${(a.tags ?? []).join(' ')} ${a.caption ?? ''} ${prompt} ${model} ${a.source}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    items = [...items].sort((a, b) => {
      switch (sort) {
        case 'createdAt':
          return order * String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id.localeCompare(b.id)
        case 'sizeBytes':
          return order * (num(a.sizeBytes) - num(b.sizeBytes)) || a.id.localeCompare(b.id)
        case 'width':
          return order * (num(a.width) - num(b.width)) || a.id.localeCompare(b.id)
        case 'height':
          return order * (num(a.height) - num(b.height)) || a.id.localeCompare(b.id)
        case 'addedAt':
        default:
          return order * String(a.addedAt ?? '').localeCompare(String(b.addedAt ?? '')) || a.id.localeCompare(b.id)
      }
    })
    const total = items.length
    const page = items.slice(offset, offset + limit).map(publicAsset)
    return { items: page, total, offset, limit }
  }

  /** Alias of `list` (design 03 §4.7 names both `list` and `query`). */
  async query(options?: any): Promise<{ items: AssetRecord[]; total: number; offset: number; limit: number }> {
    return this.list(options)
  }

  async get(id: unknown): Promise<AssetRecord | null> {
    const aid = requireString(id, 'id')
    const rec = this.deps.assets.get(k(aid))
    if (rec !== undefined) return publicAsset(rec)
    const entry = this.legacyEntries().find((e) => e.id === aid)
    if (entry === undefined) return null
    return publicAsset(projectLegacyAsset(entry, entry.createdAt || this.nowIso()))
  }

  /** `update(id, {favorite?, caption?, captionModel?, tags?, albums?, sourceRef?})` → AssetRecord. */
  async update(id: unknown, patch: unknown): Promise<AssetRecord> {
    const aid = requireString(id, 'id')
    const p = asObject(patch)
    if (p === null) throw galleryError('gallery/invalid-argument', 'patch must be an object')
    const cur = await this.ensureMaterialized(aid)
    if (cur === null) throw galleryError('gallery/asset-not-found', `asset not found: ${aid}`)
    const next: AssetRecord = { ...cur, tags: [...(cur.tags ?? [])], albums: [...(cur.albums ?? [])] }
    if ('favorite' in p) {
      if (typeof p.favorite !== 'boolean') throw galleryError('gallery/invalid-argument', 'favorite must be a boolean')
      next.favorite = p.favorite
    }
    if ('caption' in p) {
      if (p.caption !== null && typeof p.caption !== 'string') throw galleryError('gallery/invalid-argument', 'caption must be a string or null')
      next.caption = p.caption === null ? null : p.caption.slice(0, 4000)
    }
    if ('captionModel' in p) {
      if (p.captionModel !== null && typeof p.captionModel !== 'string') throw galleryError('gallery/invalid-argument', 'captionModel must be a string or null')
      next.captionModel = p.captionModel
    }
    if ('tags' in p) next.tags = normalizeTags(p.tags)
    if ('albums' in p) next.albums = this.validateAlbumIds(p.albums)
    if ('sourceRef' in p) next.sourceRef = p.sourceRef === null ? null : asObject(p.sourceRef) ?? next.sourceRef
    await this.deps.assets.put(k(next.id), next)
    return publicAsset(next)
  }

  async setFavorite(id: unknown, favorite: unknown): Promise<AssetRecord> {
    if (typeof favorite !== 'boolean') throw galleryError('gallery/invalid-argument', 'favorite must be a boolean')
    return this.update(id, { favorite })
  }

  private requireIds(ids: unknown, name = 'ids'): string[] {
    if (!Array.isArray(ids) || ids.length === 0) throw galleryError('gallery/invalid-argument', `${name} must be a non-empty array`)
    for (const id of ids) if (typeof id !== 'string' || id.trim() === '') throw galleryError('gallery/invalid-argument', `${name} entries must be asset ids`)
    return ids as string[]
  }

  /** `addTags(ids, tags)` → `{updated, ids}`. */
  async addTags(ids: unknown, tags: unknown): Promise<{ updated: number; ids: string[] }> {
    const idList = this.requireIds(ids)
    const incoming = normalizeTags(tags)
    if (incoming.length === 0) throw galleryError('gallery/invalid-argument', 'tags must contain at least one non-empty tag')
    let updated = 0
    for (const id of idList) {
      const cur = await this.ensureMaterialized(id)
      if (cur === null) throw galleryError('gallery/asset-not-found', `asset not found: ${id}`)
      const merged = [...(cur.tags ?? [])]
      let changed = false
      for (const t of incoming) {
        if (!merged.includes(t) && merged.length < 64) {
          merged.push(t)
          changed = true
        }
      }
      if (changed) {
        await this.deps.assets.put(k(cur.id), { ...cur, tags: merged })
        updated += 1
      }
    }
    return { updated, ids: idList }
  }

  /** `removeTags(ids, tags)` → `{updated, ids}`. */
  async removeTags(ids: unknown, tags: unknown): Promise<{ updated: number; ids: string[] }> {
    const idList = this.requireIds(ids)
    if (!Array.isArray(tags) || tags.some((t) => typeof t !== 'string')) throw galleryError('gallery/invalid-argument', 'tags must be an array of strings')
    const drop = new Set(tags as string[])
    let updated = 0
    for (const id of idList) {
      const cur = await this.ensureMaterialized(id)
      if (cur === null) throw galleryError('gallery/asset-not-found', `asset not found: ${id}`)
      const kept = (cur.tags ?? []).filter((t) => !drop.has(t))
      if (kept.length !== (cur.tags ?? []).length) {
        await this.deps.assets.put(k(cur.id), { ...cur, tags: kept })
        updated += 1
      }
    }
    return { updated, ids: idList }
  }

  /** Tag counts across every asset (incl. legacy projections): `[{tag, count}]` by count desc then tag. */
  async listTags(): Promise<Array<{ tag: string; count: number }>> {
    const counts = new Map<string, number>()
    for (const a of this.mergedAssets(true)) {
      for (const t of a.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    return [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
  }

  // ── albums ───────────────────────────────────────────────────────────────────────────────────

  async listAlbums(): Promise<Array<AlbumRecord & { count: number }>> {
    const assets = this.mergedAssets(true)
    return this.allAlbums()
      .map((album) => ({ ...album, count: assets.filter((a) => (a.albums ?? []).includes(album.id)).length }))
      .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  async getAlbum(id: unknown): Promise<(AlbumRecord & { count: number }) | null> {
    const album = this.deps.albums.get(k(requireString(id, 'id')))
    if (album === undefined) return null
    const count = this.mergedAssets(true).filter((a) => (a.albums ?? []).includes(album.id)).length
    return { ...album, count }
  }

  async createAlbum(name: unknown, options?: any): Promise<AlbumRecord> {
    const clean = requireAlbumName(name)
    const nowIso = this.nowIso()
    const maxOrder = this.allAlbums().reduce((m, a) => Math.max(m, typeof a.order === 'number' ? a.order : 0), 0)
    const order = Number.isFinite(options?.order) ? Math.trunc(options.order) : maxOrder + 1
    const rec: AlbumRecord = { id: `alb-${randomUUID().replace(/-/g, '').slice(0, 12)}`, name: clean, coverAssetId: null, order, createdAt: nowIso }
    await this.deps.albums.put(k(rec.id), rec)
    return { ...rec }
  }

  async renameAlbum(id: unknown, name: unknown): Promise<AlbumRecord> {
    const existing = this.deps.albums.get(k(requireString(id, 'id')))
    if (existing === undefined) throw galleryError('gallery/album-not-found', `album not found: ${String(id)}`)
    const next: AlbumRecord = { ...existing, name: requireAlbumName(name) }
    await this.deps.albums.put(k(next.id), next)
    return { ...next }
  }

  async deleteAlbum(id: unknown): Promise<{ id: string; deleted: boolean; updatedAssets: number }> {
    const albumId = requireString(id, 'id')
    const deleted = (await this.deps.albums.delete(k(albumId))) !== false
    let updatedAssets = 0
    for (const a of this.allAssets()) {
      if (!(a.albums ?? []).includes(albumId)) continue
      await this.deps.assets.put(k(a.id), { ...a, albums: (a.albums ?? []).filter((x) => x !== albumId) })
      updatedAssets += 1
    }
    return { id: albumId, deleted, updatedAssets }
  }

  async setAlbumCover(albumId: unknown, assetId: unknown): Promise<AlbumRecord> {
    const album = this.deps.albums.get(k(requireString(albumId, 'albumId')))
    if (album === undefined) throw galleryError('gallery/album-not-found', `album not found: ${String(albumId)}`)
    const aid = requireString(assetId, 'assetId')
    const asset = await this.ensureMaterialized(aid)
    if (asset === null) throw galleryError('gallery/asset-not-found', `asset not found: ${aid}`)
    const next: AlbumRecord = { ...album, coverAssetId: aid }
    await this.deps.albums.put(k(next.id), next)
    return { ...next }
  }

  private async mutateAlbumMembership(albumId: unknown, assetIds: unknown, add: boolean): Promise<{ albumId: string; updated: number; count: number }> {
    const album = this.deps.albums.get(k(requireString(albumId, 'albumId')))
    if (album === undefined) throw galleryError('gallery/album-not-found', `album not found: ${String(albumId)}`)
    const idList = this.requireIds(assetIds, 'assetIds')
    let updated = 0
    for (const id of idList) {
      const cur = await this.ensureMaterialized(id)
      if (cur === null) throw galleryError('gallery/asset-not-found', `asset not found: ${id}`)
      const albums = [...(cur.albums ?? [])]
      if (add) {
        if (albums.includes(album.id)) continue
        albums.push(album.id)
      } else {
        if (!albums.includes(album.id)) continue
      }
      const nextAlbums = add ? albums : albums.filter((x) => x !== album.id)
      await this.deps.assets.put(k(cur.id), { ...cur, albums: nextAlbums })
      updated += 1
    }
    const count = this.mergedAssets(true).filter((a) => (a.albums ?? []).includes(album.id)).length
    return { albumId: album.id, updated, count }
  }

  async addToAlbum(albumId: unknown, assetIds: unknown) {
    return this.mutateAlbumMembership(albumId, assetIds, true)
  }

  async removeFromAlbum(albumId: unknown, assetIds: unknown) {
    return this.mutateAlbumMembership(albumId, assetIds, false)
  }

  // ── trash: delete → restore / purge ──────────────────────────────────────────────────────────

  /** `deleteAssets(ids)` — soft delete: files move to `media/gallery/.trash/<id>/`, restorable. */
  async deleteAssets(ids: unknown): Promise<{ trashed: number; ids: string[] }> {
    const idList = this.requireIds(ids)
    const filesRoot = this.fsRoot('移入回收站')
    const trashRoot = path.join(filesRoot, 'media', 'gallery', '.trash')
    const deletedAt = this.nowIso()
    let trashed = 0
    for (const id of idList) {
      const cur = await this.ensureMaterialized(id)
      if (cur === null) throw galleryError('gallery/asset-not-found', `asset not found: ${id}`)
      const othersRefs = this.allAssets().filter((a) => a.id !== cur.id)
      const sharesOrig = cur.relPath !== '' && othersRefs.some((a) => a.relPath === cur.relPath)
      const sharesThumb = cur.thumbPath !== '' && cur.thumbPath !== cur.relPath && othersRefs.some((a) => a.thumbPath === cur.thumbPath)
      const trashDir = path.join(trashRoot, safeSegment(cur.id, 'asset'))
      await rm(trashDir, { recursive: true, force: true })
      await mkdir(trashDir, { recursive: true })
      const moved: { orig?: string; thumb?: string } = {}
      if (!sharesOrig && cur.relPath !== '') {
        const origAbs = path.join(filesRoot, ...cur.relPath.split('/'))
        if (existsSync(origAbs)) {
          const ext = path.extname(origAbs) || '.bin'
          const name = `orig${ext}`
          await moveFile(origAbs, path.join(trashDir, name))
          moved.orig = name
        }
      }
      if (!sharesThumb && cur.thumbPath !== '' && cur.thumbPath !== cur.relPath) {
        const thumbAbs = path.join(filesRoot, ...cur.thumbPath.split('/'))
        if (existsSync(thumbAbs)) {
          const ext = path.extname(thumbAbs) || '.bin'
          const name = `thumb${ext}`
          await moveFile(thumbAbs, path.join(trashDir, name))
          moved.thumb = name
        }
      }
      const record: TrashRecord = { assetId: cur.id, deletedAt, asset: { ...cur }, files: moved }
      await this.deps.trash.put(k(cur.id), record)
      await this.deps.assets.delete(k(cur.id))
      trashed += 1
    }
    return { trashed, ids: idList }
  }

  async listTrash(): Promise<Array<{ assetId: string; deletedAt: string; asset: AssetRecord | null }>> {
    return this.allTrash()
      .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)) || a.assetId.localeCompare(b.assetId))
      .map((t) => ({ assetId: t.assetId, deletedAt: t.deletedAt, asset: t.asset !== undefined ? publicAsset(t.asset) : null }))
  }

  /** `restoreAssets(ids)` — move files back from `.trash/<id>/` and re-insert the asset. */
  async restoreAssets(ids: unknown): Promise<{ restored: number; ids: string[] }> {
    const idList = this.requireIds(ids)
    const filesRoot = this.deps.filesRoot
    let restored = 0
    for (const id of idList) {
      const trec = this.deps.trash.get(k(id))
      if (trec === undefined) throw galleryError('gallery/trash-not-found', `trash record not found: ${id}`)
      if (trec.asset === undefined) throw galleryError('gallery/trash-not-found', `trash record has no asset snapshot: ${id}`)
      const asset = trec.asset
      if (filesRoot) {
        const trashDir = path.join(filesRoot, 'media', 'gallery', '.trash', safeSegment(id, 'asset'))
        const files = trec.files ?? {}
        if (files.orig !== undefined && existsSync(path.join(trashDir, files.orig)) && asset.relPath !== '') {
          const dest = path.join(filesRoot, ...asset.relPath.split('/'))
          if (!existsSync(dest)) await moveFile(path.join(trashDir, files.orig), dest)
          else await rm(path.join(trashDir, files.orig), { force: true })
        }
        if (files.thumb !== undefined && existsSync(path.join(trashDir, files.thumb)) && asset.thumbPath !== '') {
          const dest = path.join(filesRoot, ...asset.thumbPath.split('/'))
          if (!existsSync(dest)) await moveFile(path.join(trashDir, files.thumb), dest)
          else await rm(path.join(trashDir, files.thumb), { force: true })
        }
        await rm(trashDir, { recursive: true, force: true })
      }
      await this.deps.assets.put(k(asset.id), asset)
      await this.deps.trash.delete(k(id))
      restored += 1
    }
    return { restored, ids: idList }
  }

  /** `purgeTrash(ids?)` — permanently delete trash records + files (all when `ids` is omitted). */
  async purgeTrash(ids?: unknown): Promise<{ purged: number; ids: string[] }> {
    let targets: string[]
    if (ids === undefined || ids === null) {
      targets = this.allTrash().map((t) => t.assetId)
    } else {
      if (!Array.isArray(ids)) throw galleryError('gallery/invalid-argument', 'ids must be an array of strings')
      targets = ids.filter((id): id is string => typeof id === 'string' && this.deps.trash.get(k(id)) !== undefined)
    }
    const filesRoot = this.deps.filesRoot
    const purgedIds: string[] = []
    for (const id of targets) {
      if (filesRoot) {
        const trashDir = path.join(filesRoot, 'media', 'gallery', '.trash', safeSegment(id, 'asset'))
        await rm(trashDir, { recursive: true, force: true })
      }
      await this.deps.trash.delete(k(id))
      purgedIds.push(id)
    }
    return { purged: purgedIds.length, ids: purgedIds }
  }

  // ── export ───────────────────────────────────────────────────────────────────────────────────

  /** `exportAssets(ids, {name?})` — copy originals + `manifest.json` into `exports/gallery/<exportId>/`. */
  async exportAssets(ids: unknown, options?: any): Promise<{ dir: string; manifestRelPath: string; count: number; files: string[]; missing: string[] }> {
    const idList = this.requireIds(ids)
    if (idList.length > EXPORT_LIMIT) throw galleryError('gallery/invalid-argument', `at most ${EXPORT_LIMIT} assets per export`)
    const filesRoot = this.fsRoot('导出图库')
    const stamp = new Date(this.now()).toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const baseName = typeof options?.name === 'string' && options.name.trim() !== '' ? safeSegment(options.name.trim(), 'export') : 'export'
    let exportId = `${baseName}-${stamp}`
    let exportDir = path.join(filesRoot, 'exports', 'gallery', exportId)
    for (let n = 2; existsSync(exportDir); n += 1) {
      exportId = `${baseName}-${stamp}-${n}`
      exportDir = path.join(filesRoot, 'exports', 'gallery', exportId)
    }
    await mkdir(exportDir, { recursive: true })
    const manifest: Array<Record<string, unknown>> = []
    const files: string[] = []
    const missing: string[] = []
    for (const id of idList) {
      const cur = await this.ensureMaterialized(id)
      if (cur === null) throw galleryError('gallery/asset-not-found', `asset not found: ${id}`)
      const srcAbs = cur.relPath !== '' ? path.join(filesRoot, ...cur.relPath.split('/')) : ''
      let file: string | null = null
      if (srcAbs !== '' && existsSync(srcAbs)) {
        const ext = path.extname(srcAbs) || '.bin'
        file = `${safeSegment(cur.id, 'asset')}${ext}`
        await copyFile(srcAbs, path.join(exportDir, file))
        files.push(file)
      } else {
        missing.push(cur.id)
      }
      manifest.push({
        id: cur.id,
        file,
        sha256: cur.sha256,
        relPath: cur.relPath,
        source: cur.source,
        kind: cur.kind,
        width: cur.width,
        height: cur.height,
        mime: cur.mime,
        sizeBytes: cur.sizeBytes,
        createdAt: cur.createdAt,
        addedAt: cur.addedAt,
        favorite: cur.favorite === true,
        albums: cur.albums ?? [],
        tags: cur.tags ?? [],
        caption: cur.caption ?? null,
        captionModel: cur.captionModel ?? null,
        sourceRef: cur.sourceRef ?? null,
      })
    }
    const manifestRelPath = `exports/gallery/${exportId}/manifest.json`
    await writeFile(path.join(exportDir, 'manifest.json'), JSON.stringify({ v: 1, exportedAt: this.nowIso(), count: manifest.length, assets: manifest }, null, 2) + '\n', 'utf8')
    return { dir: `exports/gallery/${exportId}`, manifestRelPath, count: manifest.length, files, missing }
  }

  // ── draw panel history (merged view) ─────────────────────────────────────────────────────────

  /** Merged draw history for the draw panel: legacy `mychat_draw.history` + new `source:'draw'` gallery assets. */
  async drawHistory(options?: any): Promise<{ items: Array<Record<string, unknown>>; total: number }> {
    const limit = clampInt(options?.limit, 1, 2000, 200)
    const offset = clampInt(options?.offset, 0, Number.MAX_SAFE_INTEGER, 0)
    const items: Array<Record<string, unknown>> = []
    const legacyIds = new Set<string>()
    for (const entry of this.legacyEntries()) {
      legacyIds.add(`draw-${entry.legacyId}`)
      const asset = this.deps.assets.get(k(`draw-${entry.legacyId}`))
      items.push({
        id: `draw-${entry.legacyId}`,
        legacyId: entry.legacyId,
        prompt: entry.prompt !== '' ? entry.prompt : typeof asset?.sourceRef?.prompt === 'string' ? asset.sourceRef.prompt : '',
        image_path: entry.legacyImagePath !== '' ? entry.legacyImagePath : entry.relPath ?? '',
        relPath: entry.relPath,
        createdAt: entry.createdAt,
        origin: 'legacy',
        assetId: `draw-${entry.legacyId}`,
        favorite: asset?.favorite === true,
        ...(asset !== undefined ? { asset: summarizeAsset(asset) } : {}),
      })
    }
    for (const a of this.allAssets()) {
      if (a.source !== 'draw') continue
      if (a.legacy === true || legacyIds.has(a.id)) continue
      const ref = a.sourceRef ?? {}
      items.push({
        id: a.id,
        legacyId: null,
        prompt: typeof ref.prompt === 'string' ? ref.prompt : '',
        image_path: a.relPath,
        relPath: a.relPath,
        createdAt: a.createdAt,
        origin: 'gallery',
        assetId: a.id,
        model: typeof ref.model === 'string' ? ref.model : null,
        favorite: a.favorite === true,
        asset: summarizeAsset(a),
      })
    }
    items.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) || String(a.id).localeCompare(String(b.id)))
    return { items: items.slice(offset, offset + limit), total: items.length }
  }

  // ── AI caption / auto-tag (multimodal via DSH llm) ───────────────────────────────────────────

  /**
   * `caption(ids, {mode?: 'both'|'caption'|'tags', provider?, model?})` → `{updated, failed, results}`.
   * Each asset is sent as an image block + prompt through the injected caption runner; the JSON reply
   * `{caption, tags}` updates `caption`/`captionModel`/merged `tags`.
   */
  async caption(ids: unknown, options?: any): Promise<{ updated: number; failed: number; results: Array<Record<string, unknown>> }> {
    const idList = this.requireIds(ids, 'ids')
    const opt = options ?? {}
    const mode = normalizeCaptionMode(opt.mode)
    let target: CaptionTarget | null = null
    try {
      target = this.deps.resolveTarget?.({ provider: opt.provider, model: opt.model }) ?? null
    } catch {
      target = null
    }
    if (target === null) throw galleryError('gallery/model-unavailable', '未配置可用于图像标注的模型（mychat_models.defaults / 请求的 provider+model）')
    if (typeof this.deps.captionRunner !== 'function') throw galleryError('gallery/llm-unavailable', 'DSH llm / attachments 服务不可用，无法进行 AI 标注')
    this.fsRoot('AI 标注')
    const systemPrompt = captionSystemPrompt(mode)
    const results: Array<Record<string, unknown>> = []
    let updated = 0
    let failed = 0
    for (const id of idList) {
      try {
        const asset = await this.ensureMaterialized(id)
        if (asset === null) throw galleryError('gallery/asset-not-found', `asset not found: ${id}`)
        const origAbs = asset.relPath !== '' ? path.join(this.fsRoot('AI 标注'), ...asset.relPath.split('/')) : ''
        if (origAbs === '' || !existsSync(origAbs)) throw galleryError('gallery/file-not-found', `image file is missing: ${asset.relPath}`)
        const bytes = await readFile(origAbs)
        const mime = (asset.mime !== '' ? asset.mime : sniffImageMime(bytes) ?? '') as ImageMime | ''
        const text = await this.deps.captionRunner({ asset: publicAsset(asset), bytes, mime: mime !== '' ? mime : 'image/png', target, mode, systemPrompt })
        const parsed = parseCaptionResponse(text)
        const fresh = this.deps.assets.get(k(asset.id)) ?? asset
        const next: AssetRecord = { ...fresh, tags: [...(fresh.tags ?? [])], captionModel: `${target.provider}/${target.model}` }
        const wantCaption = mode === 'caption' || mode === 'both'
        const wantTags = mode === 'tags' || mode === 'both'
        if (wantCaption && parsed.caption !== null) next.caption = parsed.caption
        if (wantTags) {
          for (const t of parsed.tags) {
            if (!next.tags.includes(t) && next.tags.length < 64) next.tags.push(t)
          }
        }
        await this.deps.assets.put(k(next.id), next)
        updated += 1
        results.push({ id: next.id, ok: true, caption: wantCaption ? parsed.caption : null, tags: wantTags ? parsed.tags : [], captionModel: next.captionModel })
      } catch (error) {
        failed += 1
        const code = typeof (error as { code?: unknown })?.code === 'string' && String((error as { code?: unknown }).code).includes('/') ? String((error as { code?: unknown }).code) : 'gallery/llm-failed'
        results.push({ id, ok: false, code, error: errorMessage(error) })
      }
    }
    return { updated, failed, results }
  }

  // ── agent tools ──────────────────────────────────────────────────────────────────────────────

  async toolSearch(query?: unknown, options?: any): Promise<{ results: Array<{ id: string; source: string; detail: string; relPath: string; createdAt: string }>; count: number }> {
    const opt = asObject(options) ?? {}
    const q = typeof query === 'string' ? query.trim() : ''
    if (q === '' && opt.source === undefined && opt.tag === undefined && opt.albumId === undefined) throw galleryError('gallery/invalid-argument', 'query must be a non-empty string (or pass source/tag/albumId filters)')
    const limit = clampInt(opt.limit, 1, 50, 10)
    const page = await this.list({
      q,
      source: opt.source ?? null,
      tag: opt.tag ?? null,
      albumId: opt.albumId ?? null,
      favorite: opt.favorite,
      limit,
      sort: 'createdAt',
      order: 'desc',
    })
    return {
      results: page.items.map((a) => ({
        id: a.id,
        source: a.source,
        detail: (a.caption !== null && a.caption !== undefined && a.caption !== '' ? a.caption : typeof a.sourceRef?.prompt === 'string' ? a.sourceRef.prompt : (a.tags ?? []).join(', ')).slice(0, 200),
        relPath: a.relPath,
        createdAt: a.createdAt,
      })),
      count: page.items.length,
    }
  }

  async toolTag(id: unknown, tags: unknown): Promise<{ id: string; tags: string[] }> {
    const aid = requireString(id, 'id')
    const res = await this.addTags([aid], tags)
    const asset = this.deps.assets.get(k(aid))
    return { id: aid, tags: asset !== undefined ? [...(asset.tags ?? [])] : [] }
  }
}

function requireAlbumName(name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') throw galleryError('gallery/invalid-argument', 'name must be a non-empty string')
  const clean = name.trim().slice(0, 200)
  return clean
}
