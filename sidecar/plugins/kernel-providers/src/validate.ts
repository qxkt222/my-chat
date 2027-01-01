/**
 * Input validation / normalisation for the `providers` namespace (pure; no I/O, no DSH imports).
 *
 * Every write method (`routes.put`, `defaults.set`, `auxiliary.set`, `runtime.set`) is validated
 * here before it reaches the storage domain. Errors are `ProvidersError` carrying a stable
 * `providers/*` code; messages never include credential values.
 */
import { findPresetCard, matchesPresetBaseUrl, routeFromPresetCard } from './presets'
import { isLocalRouteId, isPlainObject, isValidCredentialRef, modelCredentialRef, TEMPLATE_PROVIDER_ID } from './refs'

export class ProvidersError extends Error {
  readonly code: string
  readonly details?: Record<string, unknown>
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'ProvidersError'
    this.code = code
    this.details = details
  }
}

export const PROTOCOL_APIS = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'] as const
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const AUXILIARY_SLOTS = ['session-title', 'translation', 'timeline-report', 'auto-review'] as const
export const ROUTE_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/
export const AUXILIARY_MODES = ['auto', 'primary', 'specific'] as const
/** Optional pi-ai profile fields carried verbatim on a route record (overlay allowlists them). */
export const ROUTE_EXTRA_FIELDS = [
  'defaultContextWindow',
  'defaultMaxTokens',
  'defaultInput',
  'modelOverrides',
  'retryPolicy',
  'streamIdleTimeoutMs',
  'headers',
  'thinkingBudgets',
  'cacheRetention',
  'transport',
  'timeoutMs',
  'maxRequestImageBytes',
  'maxRequestImages',
  'requestImageBudgetCount',
  'requestImageMaxBytes',
  'requestImageMaxDimension',
  'requestImagePixelBudget',
  'imageOffloadCountQuantum',
] as const
const MODEL_FIELDS_REASONING_LEVELS = new Set<string>(THINKING_LEVELS)
const MODEL_FIELDS_INPUT = new Set(['text', 'image'])

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function assertHttpUrl(value: string, field: string, code = 'providers/invalid-route'): void {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new ProvidersError(code, `${field} must be an absolute http(s) URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProvidersError(code, `${field} must be an absolute http(s) URL`)
  }
}

function normalizeModelEntry(raw: unknown, index: number): Record<string, unknown> {
  if (!isPlainObject(raw)) throw new ProvidersError('providers/invalid-route', `models[${index}] must be an object`)
  const id = asNonEmptyString(raw.id)
  if (id === undefined) throw new ProvidersError('providers/invalid-route', `models[${index}].id must be a non-empty string`)
  const entry: Record<string, unknown> = { id }
  if (typeof raw.name === 'string' && raw.name !== '') entry.name = raw.name
  for (const field of ['contextWindow', 'maxTokens']) {
    if (raw[field] === undefined || raw[field] === null) continue
    const value = raw[field]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      throw new ProvidersError('providers/invalid-route', `models[${index}].${field} must be a positive integer`)
    }
    entry[field] = value
  }
  if (raw.input !== undefined && raw.input !== null) {
    if (!Array.isArray(raw.input) || raw.input.some(item => typeof item !== 'string' || !MODEL_FIELDS_INPUT.has(item))) {
      throw new ProvidersError('providers/invalid-route', `models[${index}].input must be a list of "text" | "image"`)
    }
    if (raw.input.length > 0) entry.input = [...raw.input]
  }
  if (raw.reasoningEfforts === false) entry.reasoningEfforts = false
  else if (raw.reasoningEfforts !== undefined && raw.reasoningEfforts !== null) {
    if (!isPlainObject(raw.reasoningEfforts)) throw new ProvidersError('providers/invalid-route', `models[${index}].reasoningEfforts must be an object or false`)
    const efforts: Record<string, string | null> = {}
    for (const [level, wire] of Object.entries(raw.reasoningEfforts)) {
      if (wire === null) {
        efforts[level] = null
      } else if (typeof wire === 'string' && wire !== '') {
        if (level !== 'off' && !MODEL_FIELDS_REASONING_LEVELS.has(level)) {
          throw new ProvidersError('providers/invalid-route', `models[${index}].reasoningEfforts.${level} is not a thinking level`)
        }
        efforts[level] = wire
      } else {
        throw new ProvidersError('providers/invalid-route', `models[${index}].reasoningEfforts.${level} must be a non-empty string or null`)
      }
    }
    entry.reasoningEfforts = efforts
  }
  if (isPlainObject(raw.compat)) entry.compat = { ...raw.compat }
  return entry
}

/**
 * Normalise a `routes.put` request body into a complete route record.
 * `request.presetId` seeds defaults from the preset card (03 §7.1); explicit fields win.
 */
export function normalizeRouteInput(input: unknown, options: { existing?: Record<string, unknown>; existingRoutes?: Record<string, unknown>; now?: string } = {}): Record<string, unknown> {
  if (!isPlainObject(input)) throw new ProvidersError('providers/invalid-route', 'route request must be an object')
  const now = options.now ?? new Date().toISOString()
  const existing = isPlainObject(options.existing) ? options.existing : undefined

  let base: Record<string, unknown> | undefined
  const presetIdRaw = input.presetId
  if (presetIdRaw !== undefined && presetIdRaw !== null && presetIdRaw !== '') {
    if (typeof presetIdRaw !== 'string') throw new ProvidersError('providers/invalid-route', 'presetId must be a string')
    const card = findPresetCard(presetIdRaw)
    if (card === undefined) throw new ProvidersError('providers/invalid-route', `unknown presetId ${JSON.stringify(presetIdRaw)}`)
    base = routeFromPresetCard(card, undefined, now)
  }

  const rawRouteId = input.routeId ?? base?.routeId ?? existing?.routeId
  if (typeof rawRouteId !== 'string' || !ROUTE_ID_RE.test(rawRouteId)) {
    throw new ProvidersError('providers/invalid-route', 'routeId must match [a-z0-9][a-z0-9-]{0,47}')
  }
  const routeId = rawRouteId
  if (routeId === TEMPLATE_PROVIDER_ID) throw new ProvidersError('providers/invalid-route', `routeId "${TEMPLATE_PROVIDER_ID}" is reserved for the legacy template bridge`)

  const pick = <T>(field: string, fallback: T): T => (input[field] !== undefined ? (input[field] as T) : ((base?.[field] as T | undefined) ?? (existing?.[field] as T | undefined) ?? fallback))

  const displayNameRaw = pick<unknown>('displayName', routeId)
  const displayName = typeof displayNameRaw === 'string' && displayNameRaw.trim() !== '' ? displayNameRaw.trim() : routeId

  const apiRaw = pick<unknown>('api', null)
  let api: string | null
  if (apiRaw === null || apiRaw === undefined || apiRaw === '') api = null
  else if (typeof apiRaw === 'string' && (PROTOCOL_APIS as readonly string[]).includes(apiRaw)) api = apiRaw
  else throw new ProvidersError('providers/invalid-route', `api must be one of ${PROTOCOL_APIS.join(' | ')} or null`)

  const baseURLRaw = pick<unknown>('baseURL', null)
  let baseURL: string | null
  if (baseURLRaw === null || baseURLRaw === undefined || baseURLRaw === '') baseURL = null
  else if (typeof baseURLRaw !== 'string') throw new ProvidersError('providers/invalid-route', 'baseURL must be a string or null')
  else {
    baseURL = baseURLRaw.trim().replace(/\/+$/g, '')
    if (baseURL !== '') assertHttpUrl(baseURL, 'baseURL')
    else baseURL = null
  }

  const modelsRaw = pick<unknown>('models', [])
  if (!Array.isArray(modelsRaw)) throw new ProvidersError('providers/invalid-route', 'models must be an array')
  const models: Array<Record<string, unknown>> = []
  const seenIds = new Set<string>()
  modelsRaw.forEach((raw, index) => {
    const entry = normalizeModelEntry(raw, index)
    const id = String(entry.id)
    if (seenIds.has(id)) throw new ProvidersError('providers/invalid-route', `models lists "${id}" more than once`)
    seenIds.add(id)
    models.push(entry)
  })

  let compat: Record<string, unknown> | undefined
  const compatRaw = pick<unknown>('compat', undefined)
  if (compatRaw !== undefined && compatRaw !== null) {
    if (!isPlainObject(compatRaw)) throw new ProvidersError('providers/invalid-route', 'compat must be an object')
    compat = { ...compatRaw }
  }

  let reasoningEffort: string | undefined
  const reasoningRaw = pick<unknown>('reasoningEffort', undefined)
  if (reasoningRaw !== undefined && reasoningRaw !== null && reasoningRaw !== '') {
    if (typeof reasoningRaw !== 'string' || !MODEL_FIELDS_REASONING_LEVELS.has(reasoningRaw)) {
      throw new ProvidersError('providers/invalid-route', `reasoningEffort must be one of ${THINKING_LEVELS.join(' | ')}`)
    }
    reasoningEffort = reasoningRaw
  }

  const local = isLocalRouteId(routeId)
  const credRaw = input.credentialRef !== undefined ? input.credentialRef : (base?.credentialRef ?? existing?.credentialRef)
  let credentialRef: string | null
  if (local) credentialRef = null
  else if (credRaw === null || credRaw === undefined || credRaw === '') credentialRef = modelCredentialRef(routeId)
  else if (typeof credRaw === 'string' && isValidCredentialRef(credRaw.trim(), 'model')) credentialRef = credRaw.trim()
  else throw new ProvidersError('providers/invalid-route', 'credentialRef must match ^MYCHAT_MODEL_[A-Z0-9_]+$ (≤ 64 chars) or be null')

  const builtin = input.builtin !== undefined ? input.builtin === true : base?.builtin === true || existing?.builtin === true
  if (!builtin) {
    if (api === null) throw new ProvidersError('providers/invalid-route', 'a custom route requires api (pi-ai has no catalog entry to infer the protocol from)')
    if (baseURL === null) throw new ProvidersError('providers/invalid-route', 'a custom route requires baseURL')
    if (models.length === 0) throw new ProvidersError('providers/invalid-route', 'a custom route requires at least one model in models[]')
  }

  const enabled = input.enabled !== undefined ? input.enabled === true : existing?.enabled !== false
  const sourceRaw = input.source ?? existing?.source ?? base?.source
  const source = typeof sourceRaw === 'string' ? sourceRaw : builtin ? 'preset' : 'custom'

  const record: Record<string, unknown> = {
    routeId,
    presetId: (typeof input.presetId === 'string' ? input.presetId : base?.presetId ?? existing?.presetId ?? null) as string | null,
    displayName,
    api,
    baseURL,
    models,
    credentialRef,
    builtin,
    enabled,
    source,
    createdAt: typeof existing?.createdAt === 'string' ? existing.createdAt : now,
    updatedAt: now,
  }
  if (compat !== undefined) record.compat = compat
  if (reasoningEffort !== undefined) record.reasoningEffort = reasoningEffort
  for (const field of ROUTE_EXTRA_FIELDS) {
    const value = input[field] !== undefined ? input[field] : (existing?.[field] ?? base?.[field])
    if (value !== undefined && value !== null) record[field] = value
  }
  return record
}

/** True when `model` may be selected on `route` (listed in models[], or catalog-builtin with empty models). */
export function modelAllowedOnRoute(route: Record<string, unknown>, model: string): boolean {
  if (typeof model !== 'string' || model.trim() === '') return false
  const models = Array.isArray(route.models) ? route.models : []
  if (models.length === 0) return route.builtin === true
  return models.some(entry => isPlainObject(entry) && entry.id === model)
}

/** Route usable as a default / auxiliary target: enabled and either an emitted pi-ai route or the template bridge. */
export function routeSelectable(route: Record<string, unknown> | undefined): route is Record<string, unknown> {
  if (!isPlainObject(route)) return false
  return route.enabled !== false
}

/** Normalise `defaults.set(request)` → the `defaults.default` record. */
export function normalizeDefaultsInput(input: unknown, routes: Record<string, unknown>, now: string = new Date().toISOString()): Record<string, unknown> {
  if (!isPlainObject(input)) throw new ProvidersError('providers/invalid-default', 'defaults request must be an object')
  const routeIdRaw = input.defaultRoute ?? input.routeId ?? null
  const modelRaw = input.defaultModel ?? input.model ?? null
  const record: Record<string, unknown> = {
    key: 'default',
    defaultRoute: null,
    defaultModel: null,
    updatedAt: now,
  }
  if (routeIdRaw === null && (modelRaw === null || modelRaw === undefined)) {
    return record
  }
  const routeId = asNonEmptyString(routeIdRaw)
  const model = asNonEmptyString(modelRaw)
  if (routeId === undefined) throw new ProvidersError('providers/invalid-default', 'defaultRoute is required')
  if (model === undefined) throw new ProvidersError('providers/invalid-default', 'defaultModel is required')
  const route = routes[routeId]
  if (!routeSelectable(route)) throw new ProvidersError('providers/route-not-found', `route "${routeId}" does not exist or is disabled`)
  if (routeId !== TEMPLATE_PROVIDER_ID && !modelAllowedOnRoute(route, model)) {
    throw new ProvidersError('providers/invalid-default', `model "${model}" is not offered by route "${routeId}"`)
  }
  record.defaultRoute = routeId
  record.defaultModel = model
  if (input.reasoningEffort !== undefined && input.reasoningEffort !== null && input.reasoningEffort !== '') {
    if (typeof input.reasoningEffort !== 'string' || !MODEL_FIELDS_REASONING_LEVELS.has(input.reasoningEffort)) {
      throw new ProvidersError('providers/invalid-default', `reasoningEffort must be one of ${THINKING_LEVELS.join(' | ')}`)
    }
    record.reasoningEffort = input.reasoningEffort
  }
  for (const field of ['maxTokens', 'temperature', 'topP'] as const) {
    if (input[field] === undefined || input[field] === null) continue
    const value = input[field]
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new ProvidersError('providers/invalid-default', `${field} must be a finite number`)
    if (field === 'maxTokens' && (!Number.isSafeInteger(value) || value <= 0)) throw new ProvidersError('providers/invalid-default', 'maxTokens must be a positive integer')
    record[field] = value
  }
  if (input.stop !== undefined && input.stop !== null) {
    if (!Array.isArray(input.stop) || input.stop.some(item => typeof item !== 'string')) throw new ProvidersError('providers/invalid-default', 'stop must be a list of strings')
    if (input.stop.length > 0) record.stop = [...input.stop]
  }
  return record
}

/** Normalise `auxiliary.set(request)` → `{ slot, record }` for `mychat_models.auxiliary`. */
export function normalizeAuxiliaryInput(input: unknown, routes: Record<string, unknown>, now: string = new Date().toISOString()): { slot: string; record: Record<string, unknown> } {
  if (!isPlainObject(input)) throw new ProvidersError('providers/invalid-auxiliary', 'auxiliary request must be an object')
  const slot = typeof input.slot === 'string' ? input.slot : ''
  if (!(AUXILIARY_SLOTS as readonly string[]).includes(slot)) {
    throw new ProvidersError('providers/invalid-auxiliary', `slot must be one of ${AUXILIARY_SLOTS.join(' | ')}`)
  }
  const mode = input.mode
  if (typeof mode !== 'string' || !(AUXILIARY_MODES as readonly string[]).includes(mode)) {
    throw new ProvidersError('providers/invalid-auxiliary', `mode must be one of ${AUXILIARY_MODES.join(' | ')}`)
  }
  const record: Record<string, unknown> = { slot, mode, updatedAt: now, routeId: null, model: null }
  if (mode === 'specific') {
    const routeId = asNonEmptyString(input.routeId)
    const model = asNonEmptyString(input.model)
    if (routeId === undefined) throw new ProvidersError('providers/invalid-auxiliary', 'mode "specific" requires routeId')
    if (model === undefined) throw new ProvidersError('providers/invalid-auxiliary', 'mode "specific" requires model')
    const route = routes[routeId]
    if (!routeSelectable(route)) throw new ProvidersError('providers/route-not-found', `route "${routeId}" does not exist or is disabled`)
    if (routeId !== TEMPLATE_PROVIDER_ID && !modelAllowedOnRoute(route, model)) {
      throw new ProvidersError('providers/invalid-auxiliary', `model "${model}" is not offered by route "${routeId}"`)
    }
    record.routeId = routeId
    record.model = model
  }
  if (input.reasoningEffort !== undefined && input.reasoningEffort !== null && input.reasoningEffort !== '') {
    if (typeof input.reasoningEffort !== 'string' || !MODEL_FIELDS_REASONING_LEVELS.has(input.reasoningEffort)) {
      throw new ProvidersError('providers/invalid-auxiliary', `reasoningEffort must be one of ${THINKING_LEVELS.join(' | ')}`)
    }
    record.reasoningEffort = input.reasoningEffort
  }
  return { slot, record }
}

/** Normalise `runtime.set(request)` → the `runtime.llama` record. */
export function normalizeRuntimeInput(input: unknown, now: string = new Date().toISOString()): Record<string, unknown> {
  if (!isPlainObject(input)) throw new ProvidersError('providers/invalid-runtime', 'runtime request must be an object')
  const portRaw = input.llamaPort
  const record: Record<string, unknown> = { key: 'llama', updatedAt: now }
  if (portRaw === undefined || portRaw === null) return record
  if (typeof portRaw !== 'number' || !Number.isSafeInteger(portRaw) || portRaw < 1 || portRaw > 65535) {
    throw new ProvidersError('providers/invalid-runtime', 'llamaPort must be an integer between 1 and 65535')
  }
  record.llamaPort = portRaw
  return record
}

/** Normalise a delete request → routeId. */
export function normalizeRouteIdInput(input: unknown, what = 'route'): string {
  const raw = typeof input === 'string' ? input : isPlainObject(input) ? (input.routeId ?? input.route_id) : undefined
  if (typeof raw !== 'string' || raw.trim() === '') throw new ProvidersError('providers/invalid-argument', `${what} must carry a routeId`)
  return raw.trim()
}

/** Normalise a discover/test request object (shared by `discoverModels`, `testConnection`). */
export interface DiscoveryRequest {
  routeId?: string
  provider?: string
  baseURL?: string
  api?: string
  apiKey?: string
}

export function normalizeDiscoveryRequest(input: unknown): DiscoveryRequest {
  if (!isPlainObject(input)) throw new ProvidersError('providers/invalid-argument', 'request must be an object')
  const out: DiscoveryRequest = {}
  if (typeof input.routeId === 'string' && input.routeId.trim() !== '') out.routeId = input.routeId.trim()
  if (typeof input.provider === 'string' && input.provider.trim() !== '') out.provider = input.provider.trim()
  if (typeof input.baseURL === 'string' && input.baseURL.trim() !== '') out.baseURL = input.baseURL.trim().replace(/\/+$/g, '')
  if (typeof input.api === 'string' && input.api.trim() !== '') out.api = input.api.trim()
  if (typeof input.apiKey === 'string' && input.apiKey !== '') out.apiKey = input.apiKey
  if (out.baseURL !== undefined) assertHttpUrl(out.baseURL, 'baseURL', 'providers/invalid-argument')
  if (out.api !== undefined && !(PROTOCOL_APIS as readonly string[]).includes(out.api)) {
    throw new ProvidersError('providers/invalid-argument', `api must be one of ${PROTOCOL_APIS.join(' | ')}`)
  }
  return out
}

export { matchesPresetBaseUrl }
