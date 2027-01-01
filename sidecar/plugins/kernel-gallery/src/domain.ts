/**
 * `mychat_gallery` storage-domain spec (00-FREEZE §5.1 #23, design 03 §4.7) — per-record layout with
 * tables assets / albums / trash + global `{schemaVersion:1, legacyDrawImportedAt}`.
 * Schemas are `.passthrough()` so unknown fields (and R15 legacy draw projections) open unchanged.
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

export const ASSET_SOURCES = ['draw', 'import', 'screenshot', 'avatar'] as const

export const assetSchema = z
  .object({
    id: z.string(),
    sha256: z.string(),
    relPath: z.string(),
    thumbPath: z.string(),
    kind: z.enum(['image', 'gif']),
    width: z.number(),
    height: z.number(),
    mime: z.string(),
    sizeBytes: z.number(),
    createdAt: z.string(),
    addedAt: z.string(),
    source: z.enum(ASSET_SOURCES),
    sourceRef: z.record(z.string(), z.any()).nullable().optional(),
    favorite: z.boolean(),
    albums: z.array(z.string()),
    tags: z.array(z.string()),
    caption: z.string().nullable().optional(),
    captionModel: z.string().nullable().optional(),
    legacyId: z.string().optional(),
    legacy: z.boolean().optional(),
  })
  .passthrough()

export const albumSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    coverAssetId: z.string().nullable().optional(),
    order: z.number(),
    createdAt: z.string(),
  })
  .passthrough()

export const trashSchema = z
  .object({
    assetId: z.string(),
    deletedAt: z.string(),
    asset: assetSchema.optional(),
  })
  .passthrough()

export const galleryGlobalSchema = z
  .object({
    schemaVersion: z.literal(1),
    legacyDrawImportedAt: z.string().nullable().optional(),
  })
  .passthrough()

export const galleryDomainSpec = defineDomain({
  name: 'mychat_gallery',
  version: 1,
  layout: 'per-record',
  tables: {
    assets: domainTable(assetSchema),
    albums: domainTable(albumSchema),
    trash: domainTable(trashSchema),
  },
  global: {
    schema: galleryGlobalSchema,
    initial: { schemaVersion: 1 as const, legacyDrawImportedAt: null as string | null },
  },
})
