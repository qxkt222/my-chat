/**
 * Storage-domain specs for @mychat/kernel-scripts (00-FREEZE §5.1 #26–#28; FC-08):
 *   - `mychat_scripts`        single      table `scripts`  key = script id → ScriptRecord (+ source)
 *   - `mychat_script_storage` per-record  table `kv`       key = <scriptId>__k(key) → {scriptId, key, value, updatedAt}
 *   - `mychat_script_logs`    per-record  table `logs`     key = <scriptId>__<seq6> → {scriptId, seq, ts, level, message}
 *   - `mychat_plugin_audit`   per-record  table `audit`    (owned by kernel-plugins; written borrow-or-open for permission-deny)
 *
 * Record schemas are `.passthrough()` (only-add). The audit spec matches the kernel-plugins contract
 * agreed with W6-C in this wave (table `audit`, `{id, ts, pluginId, action, detail, actor}`).
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

const anyRecord = z.object({}).passthrough()

const scriptRecordSchema = z
  .object({
    id: z.string(),
    schemaVersion: z.literal(1),
    name: z.string(),
    version: z.string(),
    hooks: z.array(z.string()),
    declaredPermissions: z.array(z.string()),
    permissions: z.array(z.string()),
    entry: z.string(),
    timeoutMs: z.number(),
    enabled: z.boolean(),
    installedAt: z.string(),
    updatedAt: z.string(),
    source: z.string(),
  })
  .passthrough()

const scriptsGlobal = z.object({ schemaVersion: z.literal(1) }).passthrough()

export const scriptsDomainSpec = defineDomain({
  name: 'mychat_scripts',
  version: 1,
  layout: 'single',
  tables: {
    scripts: domainTable(scriptRecordSchema),
  },
  global: { schema: scriptsGlobal, initial: { schemaVersion: 1 as const } },
})

const kvRecordSchema = z
  .object({
    scriptId: z.string(),
    key: z.string(),
    updatedAt: z.string(),
  })
  .passthrough()

const storageGlobal = z.object({ schemaVersion: z.literal(1) }).passthrough()

export const scriptStorageDomainSpec = defineDomain({
  name: 'mychat_script_storage',
  version: 1,
  layout: 'per-record',
  tables: {
    kv: domainTable(kvRecordSchema),
  },
  global: { schema: storageGlobal, initial: { schemaVersion: 1 as const } },
})

const logRecordSchema = z
  .object({
    scriptId: z.string(),
    seq: z.number(),
    ts: z.string(),
    level: z.string(),
    message: z.string(),
  })
  .passthrough()

const logsGlobal = z.object({ schemaVersion: z.literal(1) }).passthrough()

export const scriptLogsDomainSpec = defineDomain({
  name: 'mychat_script_logs',
  version: 1,
  layout: 'per-record',
  tables: {
    logs: domainTable(logRecordSchema),
  },
  global: { schema: logsGlobal, initial: { schemaVersion: 1 as const } },
})

const auditRecordSchema = z
  .object({
    id: z.string(),
    ts: z.string(),
    pluginId: z.string(),
    action: z.string(),
    detail: z.unknown(),
    actor: z.string(),
  })
  .passthrough()

const auditGlobal = z.object({ schemaVersion: z.literal(1) }).passthrough()

export const auditDomainSpec = defineDomain({
  name: 'mychat_plugin_audit',
  version: 1,
  layout: 'per-record',
  tables: {
    audit: domainTable(auditRecordSchema),
  },
  global: { schema: auditGlobal, initial: { schemaVersion: 1 as const } },
})

export { anyRecord }
