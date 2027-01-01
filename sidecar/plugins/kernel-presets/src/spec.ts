/**
 * `mychat_settings` storage-domain spec (00-FREEZE §5.1 #2; 02 §4.2/§4 C3) — single layout, one
 * `settings` table keyed by the `k()`-escaped legacy key (`regex_005frules`, `active_005Fmodel_0023chat`, …)
 * exactly as kernel-migrate writes them. Values are `{kind:'plain', value}` |
 * `{kind:'secret', ref, present, locked?}` | `{kind:'moved', to}`.
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

export const settingValueSchema = z.union([
  z.object({ kind: z.literal('plain'), value: z.string() }).passthrough(),
  z.object({ kind: z.literal('secret'), ref: z.string(), present: z.boolean(), locked: z.boolean().optional() }).passthrough(),
  z.object({ kind: z.literal('moved'), to: z.string() }).passthrough(),
])

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()

export const settingsDomainSpec = defineDomain({
  name: 'mychat_settings',
  version: 1,
  tables: {
    settings: domainTable(settingValueSchema),
  },
  global: {
    schema: globalV1,
    initial: { schemaVersion: 1 as const },
  },
})
