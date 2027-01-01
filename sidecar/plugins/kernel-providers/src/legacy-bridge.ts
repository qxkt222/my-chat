/**
 * Legacy-model compatibility bridge — pure planning helpers (no I/O, no DSH imports).
 *
 * Migrated DSH sessions pin their model as `{provider: 'mc-<slug>-<hash>', model: '<legacy model name>'}`
 * (kernel-migrate `session/build.ts`, frozen by docs/migration-contract.md). Those ids are NOT pi-ai
 * route ids: `providers/routes.importLegacy` (FR-MODEL-1) turns the same `mychat_models.models`
 * record into a route `deepseek` / `custom-<slug>` whose model id is the vendor `record.model`
 * (`deepseek-chat`). So a migrated session keeps failing with `NO_ADAPTER … mc-…` even AFTER the
 * legacy import, and roleplay/simulate have no model picker to re-select one.
 *
 * `@mychat/kernel-providers` therefore registers a delegating LlmAdapter for every migrated model
 * record id (see legacy-adapter.ts). `resolveLegacyTarget` decides which live route a legacy
 * binding is forwarded to:
 *   1. the current default model (`defaults.default`) when it is a user-chosen (non legacy-import)
 *      route — the user configured a new primary model, old sessions follow it;
 *   2. else the imported route that lists this legacy model id in `legacyModelIds` (its own model);
 *   3. else the default model even when it is itself a legacy-import route (records skipped by the
 *      import, e.g. `credential-locked`, still have a working fallback);
 *   4. else `null` → the adapter fails with `NO_MODEL` and an actionable message.
 */

export interface LegacyTarget {
  provider: string
  model: string
  via: 'default' | 'imported'
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** Provider id of a migrated legacy model record (`id` ‖ table `key`). */
export function legacyRecordId(record: unknown): string | null {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return null
  const r = record as Record<string, unknown>
  return nonEmptyString(r['id']) ?? nonEmptyString(r['key'])
}

/** Display/legacy name of a migrated legacy model record. */
export function legacyRecordName(record: unknown): string {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return ''
  const r = record as Record<string, unknown>
  return nonEmptyString(r['legacyName']) ?? nonEmptyString(r['displayName']) ?? nonEmptyString(r['name']) ?? nonEmptyString(r['id']) ?? nonEmptyString(r['key']) ?? ''
}

/**
 * Model ids a migrated session or old client may pin for this legacy record: the old model name
 * (`legacyName`, which is what kernel-migrate writes into `model/selection.model`), the alias
 * `displayName`, and the vendor `model` id. Non-empty, de-duplicated, stable order.
 */
export function legacyModelAliases(record: unknown): string[] {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return []
  const r = record as Record<string, unknown>
  const out: string[] = []
  for (const candidate of [r['legacyName'], r['displayName'], r['model']]) {
    const value = nonEmptyString(candidate)
    if (value !== null && !out.includes(value)) out.push(value)
  }
  return out
}

function routeModels(route: Record<string, unknown>): string[] {
  const models = Array.isArray(route['models']) ? route['models'] : []
  const out: string[] = []
  for (const entry of models) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const id = nonEmptyString((entry as Record<string, unknown>)['id'])
    if (id !== null && !out.includes(id)) out.push(id)
  }
  return out
}

function defaultTarget(
  defaultRecord: Record<string, unknown> | undefined,
  routes: readonly Record<string, unknown>[],
  registered: ReadonlySet<string>,
  self: string,
): { provider: string; model: string; route: Record<string, unknown> | undefined } | null {
  if (defaultRecord === undefined || defaultRecord === null) return null
  const routeId = nonEmptyString(defaultRecord['defaultRoute'])
  const model = nonEmptyString(defaultRecord['defaultModel'])
  if (routeId === null || model === null || routeId === self) return null
  if (!registered.has(routeId)) return null
  const route = routes.find((entry) => nonEmptyString(entry['routeId']) === routeId || nonEmptyString(entry['id']) === routeId)
  if (route === undefined) return null
  if (route['enabled'] === false) return null
  const models = routeModels(route)
  // A builtin route may legitimately leave models[] empty (pi-ai catalog); otherwise the model must be listed.
  if (models.length > 0 && !models.includes(model)) return null
  return { provider: routeId, model, route }
}

/**
 * Resolve which registered route a legacy-model provider id should be forwarded to.
 * @param record migrated `mychat_models.models` record (needs `id`).
 * @param routes current `mychat_models.routes` records.
 * @param defaultRecord `mychat_models.defaults.default` record (or undefined).
 * @param registeredProviders provider ids currently registered on `ctx.llm`.
 */
export function resolveLegacyTarget(
  record: Record<string, unknown>,
  routes: readonly Record<string, unknown>[],
  defaultRecord: Record<string, unknown> | undefined,
  registeredProviders: Iterable<string>,
): LegacyTarget | null {
  const self = legacyRecordId(record)
  if (self === null) return null
  const registered = new Set<string>()
  for (const id of registeredProviders) if (typeof id === 'string' && id !== '') registered.add(id)

  const def = defaultTarget(defaultRecord, routes, registered, self)
  const defaultIsLegacyImport = def?.route !== undefined && def.route['source'] === 'legacy-import'

  // 1) user-chosen default model (not one of the auto-imported legacy routes)
  if (def !== null && !defaultIsLegacyImport) return { provider: def.provider, model: def.model, via: 'default' }

  // 2) the imported route that owns this legacy model record
  const vendorModel = nonEmptyString(record['model'])
  for (const route of routes) {
    if (route === null || typeof route !== 'object' || Array.isArray(route)) continue
    if (route['enabled'] === false) continue
    const routeId = nonEmptyString(route['routeId']) ?? nonEmptyString(route['id'])
    if (routeId === null || routeId === self || !registered.has(routeId)) continue
    const legacyIds = Array.isArray(route['legacyModelIds']) ? route['legacyModelIds'] : []
    if (!legacyIds.includes(self)) continue
    const models = routeModels(route)
    let model: string | null = null
    if (vendorModel !== null && (models.length === 0 || models.includes(vendorModel))) model = vendorModel
    else if (models.length > 0) model = models[0] ?? null
    else model = vendorModel
    if (model === null) continue
    return { provider: routeId, model, via: 'imported' }
  }

  // 3) fallback: default model even when it is a legacy-import route (skipped records, e.g. locked key)
  if (def !== null) return { provider: def.provider, model: def.model, via: 'default' }
  return null
}

/**
 * Re-attribute assistant history authored under the legacy provider id to the forwarding target.
 * Keeps pi-ai replay state attached to the adapter that produced it (the outer call would strip
 * replayState from messages whose `source.provider` is owned by a different adapter).
 */
export function mapLegacyHistoryMessages<T>(messages: readonly T[] | undefined, legacyProvider: string, target: LegacyTarget): T[] | undefined {
  if (!Array.isArray(messages)) return undefined
  return messages.map((message) => {
    if (message === null || typeof message !== 'object') return message
    const m = message as Record<string, unknown>
    const source = m['source']
    if (source === null || typeof source !== 'object' || Array.isArray(source)) return message
    const s = source as Record<string, unknown>
    if (s['kind'] !== 'model' || s['provider'] !== legacyProvider) return message
    return { ...m, source: { ...s, provider: target.provider, model: target.model } } as unknown as T
  })
}
