/**
 * `mychat_knowledge` storage-domain spec (00-FREEZE §5.1 #5, 02 §4.5) — per-record layout with tables
 * bases / documents / chunks + global `{schemaVersion:1}`. Schemas are identical to the migration
 * converter's (`@mychat/kernel-migrate` domains/specs.ts `knowledgeSpec`): `.passthrough()` so unknown
 * legacy fields survive, so a migrated domain opens here unchanged and records written here open there.
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { StoredEmbedding } from './embed'

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()
const initialV1 = { schemaVersion: 1 as const }

export const embeddingSchema = z
  .object({
    encoding: z.literal('f32le-b64'),
    dim: z.number(),
    provider: z.string(),
    data: z.string(),
  })
  .passthrough()

export const knowledgeBaseSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    createdAt: z.string(),
    meta: z
      .object({
        source_type: z.string().optional(),
        verified: z.boolean().optional(),
        source_url: z.string().optional(),
      })
      .passthrough()
      .optional(),
    dirName: z.string().optional(),
    source: z.enum(['sled', 'dir-only']).optional(),
  })
  .passthrough()

export const knowledgeDocumentSchema = z
  .object({
    id: z.string(),
    kbId: z.string(),
    filename: z.string(),
    content: z.string(),
    contentSha256: z.string(),
    bytes: z.number(),
    source: z.enum(['disk', 'sled', 'both']),
    blobRef: z.object({ attachmentId: z.string(), name: z.string(), bytes: z.number() }).passthrough().optional(),
    legacyFileId: z.string().optional(),
    legacyContentSha256: z.string().nullable().optional(),
    legacyContentMatch: z.boolean().optional(),
  })
  .passthrough()

export const knowledgeChunkSchema = z
  .object({
    id: z.string(),
    kbId: z.string(),
    fileId: z.string(),
    chunkIndex: z.number(),
    content: z.string(),
    embedding: embeddingSchema.optional(),
    metadataJson: z.string(),
  })
  .passthrough()

export const knowledgeSpec = defineDomain({
  name: 'mychat_knowledge',
  version: 1,
  layout: 'per-record',
  tables: {
    bases: domainTable(knowledgeBaseSchema),
    documents: domainTable(knowledgeDocumentSchema),
    chunks: domainTable(knowledgeChunkSchema),
  },
  global: { schema: globalV1, initial: initialV1 },
})

export interface KnowledgeBaseRecord {
  id: string
  name: string
  description: string
  createdAt: string
  meta?: { source_type?: string; verified?: boolean; source_url?: string; [k: string]: unknown }
  dirName?: string
  source?: 'sled' | 'dir-only'
  [k: string]: unknown
}

export interface KnowledgeDocumentRecord {
  id: string
  kbId: string
  filename: string
  content: string
  contentSha256: string
  bytes: number
  source: 'disk' | 'sled' | 'both'
  blobRef?: { attachmentId: string; name: string; bytes: number; [k: string]: unknown }
  legacyFileId?: string
  legacyContentSha256?: string | null
  legacyContentMatch?: boolean
  [k: string]: unknown
}

export interface KnowledgeChunkRecord {
  id: string
  kbId: string
  fileId: string
  chunkIndex: number
  content: string
  embedding?: StoredEmbedding
  metadataJson: string
  [k: string]: unknown
}

/** Minimal table handle surface used from dsh-storage-domain (KvTableImpl). */
export interface DomainTable<T> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean>
  deleteMany(keys: string[]): Promise<number>
  keys(): IterableIterator<string>
  entries(): IterableIterator<[string, T]>
  readonly size: number
}

export interface KnowledgeDomain {
  table(name: 'bases'): DomainTable<KnowledgeBaseRecord>
  table(name: 'documents'): DomainTable<KnowledgeDocumentRecord>
  table(name: 'chunks'): DomainTable<KnowledgeChunkRecord>
  close(): Promise<void>
}
