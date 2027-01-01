/**
 * Legacy draw-history readers + projection into `mychat_gallery.assets` (00-FREEZE R15, §5.1 #10/#23).
 *
 * Two read-only sources describe the pre-0.6.0 `draw_history` entries:
 *  1. `<v6>/migration/derived/gallery-assets.json` — written by `@mychat/kernel-migrate`
 *     (`{v:1, assets:[{id:'draw-<legacyId>', source:'draw', legacyId, sourceRef, relPath, createdAt}]}`);
 *  2. the `mychat_draw` domain (`history` table, single layout at `<DSH_HOME>/data/mychat_draw.json`
 *     written by the migration, or an already-open `storageDomain.get('mychat_draw')`).
 *
 * kernel-gallery NEVER writes `mychat_draw`; it only merges these sources into its own domain/query
 * (`id = 'draw-<legacyId>'`, `source:'draw'`).
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { mimeForExtension } from './image'

export interface LegacyDrawRecord {
  legacyId: string
  prompt: string
  imageFile: string | null
  legacyImagePath: string
  createdAt: string
}

export interface DerivedGalleryAsset {
  id: string
  source: 'draw'
  legacyId: string
  sourceRef: Record<string, unknown>
  relPath: string | null
  createdAt: string
}

export interface LegacyDrawEntry {
  id: string
  legacyId: string
  prompt: string
  relPath: string | null
  legacyImagePath: string
  createdAt: string
  sourceRef: Record<string, unknown>
  fromDerived: boolean
  fromDrawHistory: boolean
}

function asObject(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

/** Parse `<v6>/migration/derived/gallery-assets.json`; missing/invalid → [] (never throws). */
export function readDerivedGalleryAssets(derivedFile: string | null | undefined): DerivedGalleryAsset[] {
  if (typeof derivedFile !== 'string' || derivedFile === '' || !existsSync(derivedFile)) return []
  try {
    const doc = JSON.parse(readFileSync(derivedFile, 'utf8'))
    const assets = Array.isArray(doc?.assets) ? doc.assets : []
    const out: DerivedGalleryAsset[] = []
    for (const raw of assets) {
      const rec = asObject(raw)
      if (rec === null) continue
      const legacyId = asString(rec.legacyId)
      if (legacyId === '') continue
      const relRaw = rec.relPath
      const relPath = typeof relRaw === 'string' && relRaw.trim() !== '' ? relRaw.trim().replace(/\\/g, '/').replace(/^files\//, '') : null
      out.push({
        id: asString(rec.id) || `draw-${legacyId}`,
        source: 'draw',
        legacyId,
        sourceRef: asObject(rec.sourceRef) ?? {},
        relPath,
        createdAt: asString(rec.createdAt),
      })
    }
    return out
  } catch {
    return []
  }
}

function fromHistoryEntries(entries: Iterable<[string, any]>): LegacyDrawRecord[] {
  const out: LegacyDrawRecord[] = []
  for (const [key, raw] of entries) {
    const rec = asObject(raw)
    if (rec === null) continue
    const legacyId = asString(rec.id) || key
    if (legacyId === '') continue
    const imageFileRaw = asString(rec.imageFile).trim().replace(/\\/g, '/').replace(/^files\//, '')
    out.push({
      legacyId,
      prompt: asString(rec.prompt),
      imageFile: imageFileRaw !== '' ? imageFileRaw : null,
      legacyImagePath: asString(rec.legacyImagePath),
      createdAt: asString(rec.createdAt),
    })
  }
  return out
}

/** Read `mychat_draw.history` from an already-open domain handle (`table('history')`). */
export function readMychatDrawFromDomain(domain: any): LegacyDrawRecord[] {
  try {
    const table = domain?.table?.('history')
    if (table === undefined || table === null || typeof table.entries !== 'function') return []
    return fromHistoryEntries(table.entries())
  } catch {
    return []
  }
}

/** Read `mychat_draw.history` from the single-layout unit file `<storageRoot>/mychat_draw.json`. */
export function readMychatDrawFromFile(storageRoot: string | null | undefined): LegacyDrawRecord[] {
  if (typeof storageRoot !== 'string' || storageRoot === '') return []
  const file = path.join(storageRoot, 'mychat_draw.json')
  if (!existsSync(file)) return []
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    const history = asObject(doc?.tables?.history)
    if (history === null) return []
    return fromHistoryEntries(Object.entries(history))
  } catch {
    return []
  }
}

/** Merge derived projections + `mychat_draw.history` records into one de-duplicated list (by legacyId). */
export function collectLegacyDraw(derived: DerivedGalleryAsset[], drawRecords: LegacyDrawRecord[]): LegacyDrawEntry[] {
  const map = new Map<string, LegacyDrawEntry>()
  for (const rec of drawRecords) {
    map.set(rec.legacyId, {
      id: `draw-${rec.legacyId}`,
      legacyId: rec.legacyId,
      prompt: rec.prompt,
      relPath: rec.imageFile,
      legacyImagePath: rec.legacyImagePath,
      createdAt: rec.createdAt,
      sourceRef: { id: rec.legacyId, prompt: rec.prompt, image_path: rec.legacyImagePath, created_at: rec.createdAt, imageFile: rec.imageFile },
      fromDerived: false,
      fromDrawHistory: true,
    })
  }
  for (const d of derived) {
    const existing = map.get(d.legacyId)
    const promptFromRef = asString(d.sourceRef.prompt)
    const imagePathFromRef = asString(d.sourceRef.image_path)
    const createdFromRef = asString(d.sourceRef.created_at)
    if (existing === undefined) {
      map.set(d.legacyId, {
        id: `draw-${d.legacyId}`,
        legacyId: d.legacyId,
        prompt: promptFromRef,
        relPath: d.relPath,
        legacyImagePath: imagePathFromRef,
        createdAt: d.createdAt || createdFromRef,
        sourceRef: { ...d.sourceRef },
        fromDerived: true,
        fromDrawHistory: false,
      })
    } else {
      existing.fromDerived = true
      existing.relPath = existing.relPath ?? d.relPath
      existing.prompt = existing.prompt !== '' ? existing.prompt : promptFromRef
      existing.legacyImagePath = existing.legacyImagePath !== '' ? existing.legacyImagePath : imagePathFromRef
      existing.createdAt = existing.createdAt !== '' ? existing.createdAt : d.createdAt || createdFromRef
      existing.sourceRef = { ...existing.sourceRef, ...d.sourceRef }
    }
  }
  return [...map.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.legacyId.localeCompare(b.legacyId))
}

export interface LegacyAssetRecord {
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
  source: 'draw'
  sourceRef: Record<string, unknown>
  favorite: boolean
  albums: string[]
  tags: string[]
  caption: string | null
  captionModel: string | null
  legacyId: string
  legacy: true
  [k: string]: unknown
}

/** Project one legacy draw entry as a `mychat_gallery.assets` record (R15: `id:'draw-<legacyId>'`, `source:'draw'`). */
export function projectLegacyAsset(entry: LegacyDrawEntry, addedAt: string): LegacyAssetRecord {
  const relPath = entry.relPath ?? ''
  return {
    id: entry.id,
    sha256: '',
    relPath,
    thumbPath: relPath,
    kind: 'image',
    width: 0,
    height: 0,
    mime: (relPath !== '' ? mimeForExtension(relPath) : null) ?? '',
    sizeBytes: 0,
    createdAt: entry.createdAt || addedAt,
    addedAt,
    source: 'draw',
    sourceRef: { ...entry.sourceRef, prompt: entry.prompt, legacyImagePath: entry.legacyImagePath },
    favorite: false,
    albums: [],
    tags: [],
    caption: null,
    captionModel: null,
    legacyId: entry.legacyId,
    legacy: true,
  }
}
