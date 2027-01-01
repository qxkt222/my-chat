/**
 * `mychat_music` storage-domain spec (00-FREEZE §5.1 #21, design 03 §4.5) — per-record layout with
 * tables tracks / playlists / shows / episodes + global `{schemaVersion:1, playerState, libraryRoots}`.
 * Every schema is `.passthrough()` so unknown fields survive and older/newer records open unchanged.
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

export const trackSchema = z
  .object({
    id: z.string(),
    path: z.string(),
    title: z.string(),
    artist: z.string(),
    album: z.string(),
    albumArtist: z.string().optional(),
    trackNo: z.number().nullable().optional(),
    discNo: z.number().nullable().optional(),
    year: z.number().nullable().optional(),
    genre: z.string().nullable().optional(),
    durationMs: z.number(),
    bitrate: z.number().nullable().optional(),
    sampleRate: z.number().nullable().optional(),
    coverPath: z.string().nullable().optional(),
    lyricsPath: z.string().nullable().optional(),
    addedAt: z.string(),
    missing: z.boolean(),
    sizeBytes: z.number().optional(),
    mtimeMs: z.number().optional(),
  })
  .passthrough()

export const playlistSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    trackIds: z.array(z.string()),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough()

export const showSchema = z
  .object({
    id: z.string(),
    feedUrl: z.string(),
    title: z.string(),
    author: z.string().optional(),
    imageUrl: z.string().optional(),
    description: z.string().optional(),
    lastFetchedAt: z.string().optional(),
    etag: z.string().optional(),
    lastModified: z.string().optional(),
  })
  .passthrough()

export const episodeSchema = z
  .object({
    id: z.string(),
    showId: z.string(),
    guid: z.string(),
    title: z.string(),
    description: z.string().optional(),
    audioUrl: z.string(),
    durationMs: z.number().nullable().optional(),
    publishedAt: z.string().optional(),
    downloadedPath: z.string().nullable().optional(),
    playedMs: z.number(),
    played: z.boolean(),
    downloadedAt: z.string().nullable().optional(),
  })
  .passthrough()

const cueSchema = z.object({ kind: z.enum(['track', 'episode']), id: z.string() }).passthrough()

export const playerStateSchema = z
  .object({
    current: cueSchema.nullable(),
    positionMs: z.number(),
    queue: z.array(cueSchema),
    queueIndex: z.number(),
    mode: z.enum(['order', 'shuffle', 'repeat-all', 'repeat-one']),
    volume: z.number(),
    paused: z.boolean(),
    updatedAt: z.string(),
  })
  .passthrough()

export const musicGlobalSchema = z
  .object({
    schemaVersion: z.literal(1),
    playerState: playerStateSchema,
    libraryRoots: z.array(z.string()),
  })
  .passthrough()

export function defaultPlayerState(updatedAt = ''): {
  current: { kind: 'track' | 'episode'; id: string } | null
  positionMs: number
  queue: Array<{ kind: 'track' | 'episode'; id: string }>
  queueIndex: number
  mode: 'order' | 'shuffle' | 'repeat-all' | 'repeat-one'
  volume: number
  paused: boolean
  updatedAt: string
} {
  return { current: null, positionMs: 0, queue: [], queueIndex: -1, mode: 'order', volume: 0.8, paused: true, updatedAt }
}

export const musicDomainSpec = defineDomain({
  name: 'mychat_music',
  version: 1,
  layout: 'per-record',
  tables: {
    tracks: domainTable(trackSchema),
    playlists: domainTable(playlistSchema),
    shows: domainTable(showSchema),
    episodes: domainTable(episodeSchema),
  },
  global: {
    schema: musicGlobalSchema,
    initial: { schemaVersion: 1 as const, playerState: defaultPlayerState(), libraryRoots: [] as string[] },
  },
})
