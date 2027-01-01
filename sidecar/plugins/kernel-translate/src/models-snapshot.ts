/**
 * Read-only, tolerant snapshot of `mychat_models` for the translation plugin:
 *  - `routes['local-llama']` (baseURL + first model id) for the `local` engine defaults;
 *  - `runtime.llamaPort` (default 8143, also `MYCHAT_LLAMA_PORT`);
 *  - `auxiliary.translation` / `defaults` for the `auxiliary` engine.
 *
 * `mychat_models` is owned (opened + written) by `@mychat/kernel-providers`, so this plugin NEVER opens or
 * writes the domain: it reads the already-open domain handle when present, else the single-unit JSON file
 * `<STORAGE_ROOT>/mychat_models.json` directly (atomic file, read-only). Missing/unreadable → `{}`.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

export interface ModelsSnapshot {
  routes: Record<string, any>
  defaults: Record<string, any>
  auxiliary: Record<string, any>
  runtime: Record<string, any>
}

export interface RouteTarget {
  provider: string
  model: string
}

const EMPTY: ModelsSnapshot = { routes: {}, defaults: {}, auxiliary: {}, runtime: {} }
const TABLES = ['routes', 'defaults', 'auxiliary', 'runtime'] as const

/** `<DSH_HOME>/data` (C1 STORAGE_ROOT). */
export function storageRootDir(env: Record<string, string | undefined> = process.env): string {
  if (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '') return path.join(env.DSH_HOME, 'data')
  if (typeof env.MYCHAT_DATA_ROOT === 'string' && env.MYCHAT_DATA_ROOT.trim() !== '') return path.join(env.MYCHAT_DATA_ROOT, 'dsh-home', 'data')
  return ''
}

function asRecord(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {}
}

function fromOpenDomain(ctx: any): ModelsSnapshot | null {
  try {
    const facility = ctx?.get?.('storageDomain') ?? ctx?.storageDomain
    const domain = typeof facility?.get === 'function' ? facility.get('mychat_models') : undefined
    if (domain === undefined) return null
    const out: ModelsSnapshot = { routes: {}, defaults: {}, auxiliary: {}, runtime: {} }
    for (const tableName of TABLES) {
      try {
        const table = domain.table(tableName)
        if (table !== undefined && typeof table.entries === 'function') {
          out[tableName] = asRecord(Object.fromEntries(table.entries()))
        }
      } catch {
        /* table not declared on the opener's spec */
      }
    }
    return out
  } catch {
    return null
  }
}

function fromFile(): ModelsSnapshot {
  const root = storageRootDir()
  if (root === '') return { ...EMPTY }
  try {
    const text = readFileSync(path.join(root, 'mychat_models.json'), 'utf8')
    const doc = JSON.parse(text) as { tables?: unknown }
    const tables = asRecord(doc?.tables)
    return {
      routes: asRecord(tables.routes),
      defaults: asRecord(tables.defaults),
      auxiliary: asRecord(tables.auxiliary),
      runtime: asRecord(tables.runtime),
    }
  } catch {
    return { ...EMPTY }
  }
}

/** Snapshot of `mychat_models.{routes,defaults,auxiliary,runtime}` — never throws. */
export function readModelsSnapshot(ctx: any): ModelsSnapshot {
  return fromOpenDomain(ctx) ?? fromFile()
}

function pickTargetFromObject(value: unknown): RouteTarget | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const rec = value as Record<string, any>
  if (typeof rec.provider === 'string' && typeof rec.model === 'string' && rec.provider.trim() !== '' && rec.model.trim() !== '') {
    return { provider: rec.provider.trim(), model: rec.model.trim() }
  }
  if (typeof rec.routeId === 'string' && typeof rec.model === 'string' && rec.routeId.trim() !== '' && rec.model.trim() !== '') {
    return { provider: rec.routeId.trim(), model: rec.model.trim() }
  }
  if (rec.model !== null && typeof rec.model === 'object') {
    const inner = pickTargetFromObject(rec.model)
    if (inner !== null) return inner
  }
  for (const key of ['primary', 'main', 'chat', 'work', 'default', 'selected']) {
    if (rec[key] !== undefined) {
      const inner = pickTargetFromObject(rec[key])
      if (inner !== null) return inner
    }
  }
  return null
}

/** Tolerantly extract a `{provider, model}` DSH LLM route target from an unknown record shape. */
export function extractRouteTarget(value: unknown): RouteTarget | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const inner = pickTargetFromObject(entry)
      if (inner !== null) return inner
    }
    return null
  }
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, any>
    for (const key of Object.keys(rec)) {
      const direct = pickTargetFromObject(rec[key])
      if (direct !== null) return direct
    }
  }
  return pickTargetFromObject(value)
}

/** Auxiliary slot target (`mychat_models.auxiliary.translation`), else the primary default target. */
export function resolveAuxiliaryTarget(snapshot: ModelsSnapshot): { translation: RouteTarget | null; primary: RouteTarget | null } {
  let translation: RouteTarget | null = null
  const aux = snapshot.auxiliary
  if (aux.translation !== undefined) translation = extractRouteTarget(aux.translation)
  if (translation === null && (typeof aux.provider === 'string' || typeof aux.routeId === 'string')) translation = pickTargetFromObject(aux)
  let primary: RouteTarget | null = null
  const defaults = snapshot.defaults
  if (defaults.primary !== undefined) primary = extractRouteTarget(defaults.primary)
  if (primary === null) primary = extractRouteTarget(defaults)
  return { translation, primary }
}

/** `local-llama` route defaults: baseURL + first model id; port from `runtime.llamaPort` / `MYCHAT_LLAMA_PORT` (default 8143). */
export function resolveLocalLlama(snapshot: ModelsSnapshot, env: Record<string, string | undefined> = process.env): { baseUrl: string; model: string; port: number } {
  const route = asRecord(snapshot.routes['local-llama'])
  const runtime = asRecord(snapshot.runtime)
  // runtime may be keyed by 'runtime' with a nested record; also accept a direct llamaPort on the table record.
  let portRaw: unknown = runtime.llamaPort
  if (portRaw === undefined) {
    const nested = asRecord(runtime.runtime)
    portRaw = nested.llamaPort
  }
  let port = Number(env.MYCHAT_LLAMA_PORT ?? '')
  if (!Number.isInteger(port) || port <= 0 || port > 65535) port = typeof portRaw === 'number' && Number.isInteger(portRaw) && portRaw > 0 && portRaw <= 65535 ? portRaw : 8143
  const routeBase = typeof route.baseURL === 'string' && route.baseURL.trim() !== '' ? route.baseURL.trim() : `http://127.0.0.1:${port}/v1`
  const firstModel = Array.isArray(route.models) ? route.models.find((m: any) => typeof m?.id === 'string' && m.id.trim() !== '')?.id : undefined
  return { baseUrl: routeBase, model: typeof firstModel === 'string' ? firstModel.trim() : '' }
}
