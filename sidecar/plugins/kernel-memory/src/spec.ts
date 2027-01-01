/**
 * `mychat_memory` storage-domain spec (00-FREEZE §5.1 #6; 02 §4.6) — per-record layout, one
 * `memories` table + a trivial global. The shapes mirror kernel-migrate's spec byte-for-byte
 * (`.passthrough()` everywhere) so migrated records validate on open and new records stay
 * round-trippable by the migration verify path.
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { recordKey } from './core'

export { recordKey }

export const embeddingSchema = z
  .object({
    encoding: z.literal('f32le-b64'),
    dim: z.number(),
    provider: z.string(),
    data: z.string(),
  })
  .passthrough()

export const memoryRecordSchema = z
  .object({
    id: z.string(),
    content: z.string(),
    tags: z.array(z.string()),
    tagsRaw: z.string().optional(),
    enabled: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
    weight: z.number(),
    embedding: embeddingSchema.optional(),
  })
  .passthrough()

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()

export const memoryDomainSpec = defineDomain({
  name: 'mychat_memory',
  version: 1,
  layout: 'per-record',
  tables: {
    memories: domainTable(memoryRecordSchema),
  },
  global: {
    schema: globalV1,
    initial: { schemaVersion: 1 as const },
  },
})
