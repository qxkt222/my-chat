/**
 * `mychat_video` storage-domain spec (00-FREEZE §5.1 #22, design 03 §4.6) — per-record layout with
 * tables items / playlists + global `{schemaVersion:1, libraryRoots}`. Schemas are `.passthrough()` so
 * unknown fields survive and records open unchanged.
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

export const subtitleSchema = z
  .object({
    name: z.string(),
    path: z.string(),
    format: z.enum(['srt', 'vtt', 'ass', 'ssa']),
    lang: z.string().optional(),
  })
  .passthrough()

export const videoItemSchema = z
  .object({
    id: z.string(),
    path: z.string(),
    title: z.string(),
    sizeBytes: z.number(),
    durationMs: z.number(),
    width: z.number(),
    height: z.number(),
    videoCodec: z.string().nullable().optional(),
    audioCodec: z.string().nullable().optional(),
    container: z.string().nullable().optional(),
    thumbPath: z.string().nullable().optional(),
    addedAt: z.string(),
    tags: z.array(z.string()),
    watched: z.boolean(),
    lastPositionMs: z.number(),
    lastPlayedAt: z.string().nullable().optional(),
    playCount: z.number(),
    missing: z.boolean(),
    probed: z.boolean().optional(),
    probeError: z.string().nullable().optional(),
    subtitles: z.array(subtitleSchema).optional(),
    mtimeMs: z.number().optional(),
  })
  .passthrough()

export const videoPlaylistSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    itemIds: z.array(z.string()),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough()

export const videoGlobalSchema = z
  .object({
    schemaVersion: z.literal(1),
    libraryRoots: z.array(z.string()),
  })
  .passthrough()

export const videoDomainSpec = defineDomain({
  name: 'mychat_video',
  version: 1,
  layout: 'per-record',
  tables: {
    items: domainTable(videoItemSchema),
    playlists: domainTable(videoPlaylistSchema),
  },
  global: {
    schema: videoGlobalSchema,
    initial: { schemaVersion: 1 as const, libraryRoots: [] as string[] },
  },
})
