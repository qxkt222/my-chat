/**
 * `mychat_models` storage domain declaration (00-FREEZE §5.1 #3 / R7: 16 migration domains + 4 new
 * tables). `models` and `legacy_adapters` are written by migration (W4-B) and read here; `routes`,
 * `defaults`, `auxiliary`, `runtime` are the 0.6.0 provider tables owned by this package.
 *
 * Table value schemas are deliberately permissive (`Record<string, unknown>`): a single malformed
 * or future-shaped record must never prevent the domain from opening at kernel boot (storage-domain
 * validates every stored record on open and a failure would otherwise take the plugin down).
 * Semantic validation happens on every write in ./validate.ts.
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

export const MODELS_DOMAIN_NAME = 'mychat_models'
export const MODELS_DOMAIN_TABLES = ['models', 'legacy_adapters', 'routes', 'defaults', 'auxiliary', 'runtime'] as const

const anyRecord = z.record(z.string(), z.unknown())

export const modelsDomainSpec = defineDomain({
  name: MODELS_DOMAIN_NAME,
  version: 1,
  layout: 'single',
  tables: {
    models: domainTable(anyRecord),
    legacy_adapters: domainTable(anyRecord),
    routes: domainTable(anyRecord),
    defaults: domainTable(anyRecord),
    auxiliary: domainTable(anyRecord),
    runtime: domainTable(anyRecord),
  },
  global: {
    schema: anyRecord,
    initial: { schemaVersion: 1 },
  },
})
