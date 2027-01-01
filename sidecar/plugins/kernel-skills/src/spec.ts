/**
 * `mychat_skills` storage-domain spec (00-FREEZE §5.1 #7; 02 §4.7) — single layout, one `skills`
 * table keyed by `recordKey(id)`. Shapes mirror kernel-migrate's spec (`.passthrough()`), plus
 * optional `*Raw` fields that preserve corrupt legacy JSON-array text without losing the record.
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

export const skillRecordSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    description: z.string(),
    systemPrompt: z.string(),
    model: z.string(),
    temperature: z.number().nullable(),
    category: z.string(),
    tags: z.array(z.string()),
    tagsRaw: z.string().optional(),
    tools: z.array(z.string()),
    toolsRaw: z.string().optional(),
    memoryTags: z.array(z.string()),
    memoryTagsRaw: z.string().optional(),
    liteEnabled: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
    dshSkillFile: z.string(),
    legacy: z.record(z.string(), z.any()),
  })
  .passthrough()

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()

export const skillsDomainSpec = defineDomain({
  name: 'mychat_skills',
  version: 1,
  tables: {
    skills: domainTable(skillRecordSchema),
  },
  global: {
    schema: globalV1,
    initial: { schemaVersion: 1 as const },
  },
})
