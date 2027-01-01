/**
 * `mychat_workflows` storage-domain spec (00-FREEZE §5.1 #25; FC-07) — per-record layout:
 *   workflows  key = k(workflowId) -> Workflow record (passthrough: fields are only-add)
 *   runs       key = k(workflowId)__k(runId) -> Run record (rolling 200 per workflow)
 *   global     { schemaVersion: 1, outboundDomains: string[] }  (FR-FLOW-1 `net:outbound` whitelist)
 *
 * All record schemas are `.passthrough()` so fields added by later versions (or by the UI) survive
 * a read/write round trip; the structural fields the engine relies on are required.
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

const stepRunSchema = z
  .object({
    stepId: z.string(),
    status: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped']),
  })
  .passthrough()

export const workflowRecordSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    trigger: z.object({ kind: z.string() }).passthrough(),
    steps: z.array(z.object({ id: z.string(), type: z.string() }).passthrough()),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .passthrough()

export const runRecordSchema = z
  .object({
    id: z.string(),
    workflowId: z.string(),
    trigger: z.object({ kind: z.string(), at: z.number() }).passthrough(),
    status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'skipped']),
    startedAt: z.number(),
    steps: z.array(stepRunSchema),
  })
  .passthrough()

const globalSchema = z
  .object({
    schemaVersion: z.literal(1),
    outboundDomains: z.array(z.string()).optional(),
  })
  .passthrough()

export const workflowsDomainSpec = defineDomain({
  name: 'mychat_workflows',
  version: 1,
  layout: 'per-record',
  tables: {
    workflows: domainTable(workflowRecordSchema),
    runs: domainTable(runRecordSchema),
  },
  global: {
    schema: globalSchema,
    initial: { schemaVersion: 1 as const, outboundDomains: [] as string[] },
  },
})
