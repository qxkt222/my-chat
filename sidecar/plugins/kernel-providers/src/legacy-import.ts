/**
 * Legacy model import planning (FR-MODEL-1 / 02 §4.3): turns migrated `mychat_models.models`
 * records (old sled `models` tree: `bridge` + `route` draft + `credentialRef`) into entries of the
 * new `mychat_models.routes` table.
 *
 * Rules (03 §7.1 / 00-FREEZE FR-MODEL-1):
 *   - `bridge:'legacy-only'` / no route draft            → skipped (`no-route`);
 *   - `credentialState:'locked'` (DPAPI blob unreadable) → skipped (`credential-locked`);
 *   - old `provider` matches a preset card AND the draft baseURL equals that preset's default
 *     endpoint → the record joins the preset's canonical route (builtin route id, e.g. `deepseek`);
 *   - otherwise → a custom route `custom-<slug(legacyName)>` (collision-safe: `-<sha1[:6]>`);
 *   - the credential ref stored by migration (`MYCHAT_MODEL_MC_…`) is preserved so the vault entry
 *     written during migration keeps naming the same key (R18: refs are vault keys);
 *   - several old models may land on one route: `models[]` is merged by id.
 *
 * Pure (no I/O, no DSH imports).
 */
import { createHash } from 'node:crypto'
import { findPresetCard, matchLegacyModelToPreset } from './presets'
import type { PresetCard } from './presets'
import { isLocalRouteId, isPlainObject, isValidCredentialRef, modelCredentialRef } from './refs'
import { PROTOCOL_APIS } from './validate'

export function slug(raw: string): string {
  let out = ''
  let lastDash = false
  for (const ch of String(raw)) {
    if (/^[A-Za-z0-9]$/.test(ch)) {
      out += ch.toLowerCase()
      lastDash = false
    } else if (!lastDash) {
      out += '-'
      lastDash = true
    }
  }
  const trimmed = out.replace(/^-+|-+$/g, '')
  const base = trimmed === '' ? 'model' : trimmed
  return base.length > 32 ? base.slice(0, 32).replace(/-+$/g, '') : base
}

function normUrl(url: unknown): string {
  return typeof url === 'string' ? url.trim().replace(/\/+$/g, '') : ''
}

function hash6(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 6)
}

function originOf(record: Record<string, unknown>): string {
  return `${String(record.api ?? '')}|${normUrl(record.baseURL)}|${String(record.presetId ?? '')}`
}

export interface LegacyImportSkipped {
  id: string
  reason: 'no-route' | 'legacy-only' | 'credential-locked' | 'unsupported-protocol'
}

export interface LegacyImportPlan {
  /** Route records to write (full records, ready for `routes.put` into the domain). */
  upserts: Array<Record<string, unknown>>
  /** Existing route records whose `models[]` was extended (subset of upserts). */
  updatedRouteIds: string[]
  createdRouteIds: string[]
  skipped: LegacyImportSkipped[]
  summary: { total: number; imported: number; routes: number; skipped: number }
}

function modelIdOf(record: Record<string, unknown>, draft: Record<string, unknown>): string {
  const rawModel = typeof record.model === 'string' ? record.model.trim() : ''
  if (rawModel !== '') return rawModel
  const draftModels = Array.isArray(draft.models) ? draft.models : []
  const first = draftModels.find(isPlainObject)
  if (first !== undefined && typeof first.id === 'string' && first.id.trim() !== '') return first.id.trim()
  return 'legacy'
}

/** Plan the legacy-model → routes import (idempotent: re-running merges nothing new). */
export function planLegacyImport(modelsTable: Record<string, unknown> | undefined, existingRoutesTable: Record<string, unknown> | undefined, now: string = new Date().toISOString()): LegacyImportPlan {
  const existing = new Map<string, Record<string, unknown>>()
  if (isPlainObject(existingRoutesTable)) {
    for (const [key, value] of Object.entries(existingRoutesTable)) {
      if (isPlainObject(value)) existing.set(typeof value.routeId === 'string' && value.routeId !== '' ? value.routeId : key, { ...value })
    }
  }
  const planned = new Map<string, Record<string, unknown>>()
  const updated = new Set<string>()
  const skipped: LegacyImportSkipped[] = []

  const records: Array<[string, Record<string, unknown>]> = []
  if (isPlainObject(modelsTable)) {
    for (const [key, value] of Object.entries(modelsTable)) {
      if (isPlainObject(value)) records.push([typeof value.id === 'string' && value.id !== '' ? value.id : key, value])
    }
  }
  records.sort((a, b) => a[0].localeCompare(b[0]))

  const findRoute = (routeId: string): Record<string, unknown> | undefined => planned.get(routeId) ?? existing.get(routeId)

  for (const [id, record] of records) {
    const draft = record.route
    if (!isPlainObject(draft)) {
      skipped.push({ id, reason: record.bridge === 'legacy-only' ? 'legacy-only' : 'no-route' })
      continue
    }
    if (record.bridge === 'legacy-only') {
      skipped.push({ id, reason: 'legacy-only' })
      continue
    }
    if (record.credentialState === 'locked') {
      skipped.push({ id, reason: 'credential-locked' })
      continue
    }
    const api = typeof draft.api === 'string' ? draft.api : ''
    const baseURL = normUrl(draft.baseURL)
    if (baseURL === '' || !(PROTOCOL_APIS as readonly string[]).includes(api)) {
      skipped.push({ id, reason: 'unsupported-protocol' })
      continue
    }
    const modelId = modelIdOf(record, draft)
    const legacyName = typeof record.displayName === 'string' && record.displayName.trim() !== '' ? record.displayName.trim() : typeof record.legacyName === 'string' && record.legacyName.trim() !== '' ? record.legacyName.trim() : id

    // ── where does it land? ─────────────────────────────────────────────────
    const card: PresetCard | undefined = matchLegacyModelToPreset(typeof record.provider === 'string' ? record.provider : '', baseURL)
    let target: string | undefined
    let canonical = false
    if (card !== undefined && card.routeId !== 'ollama') {
      const current = findRoute(card.routeId)
      const compatible = current === undefined || current.presetId === card.id || (current.builtin === true && current.presetId === card.id) || (current.presetId === undefined && current.builtin === true)
      if (compatible) {
        target = card.routeId
        canonical = true
      }
    } else if (card !== undefined && card.routeId === 'ollama') {
      target = 'ollama'
      canonical = true
    }
    if (target === undefined) {
      const base = `custom-${slug(legacyName)}`
      const wanted = { api, baseURL, presetId: null as string | null }
      const candidate = findRoute(base)
      if (candidate === undefined || originOf(candidate) === originOf(wanted)) {
        target = base
      } else {
        const hashed = `custom-${slug(legacyName)}-${hash6(`${id}\u001f${baseURL}\u001f${api}`)}`
        target = hashed
      }
    }

    // ── build or merge the route record ─────────────────────────────────────
    const current = findRoute(target)
    const local = isLocalRouteId(target)
    const legacyRef = typeof record.credentialRef === 'string' && isValidCredentialRef(record.credentialRef, 'model') ? record.credentialRef : null
    const presetCard = canonical ? card ?? findPresetCard(target) : undefined
    const routeApi = presetCard !== undefined ? (presetCard.routeKind === 'builtin' && presetCard.api === null ? api : presetCard.api) : api
    const routeBaseURL = presetCard !== undefined && presetCard.baseURL !== null ? presetCard.baseURL : baseURL

    if (current === undefined) {
      const next: Record<string, unknown> = {
        routeId: target,
        presetId: presetCard?.id ?? null,
        displayName: presetCard?.name ?? legacyName,
        api: routeApi,
        baseURL: routeBaseURL,
        models: [{ id: modelId }],
        credentialRef: local ? null : legacyRef ?? modelCredentialRef(target),
        builtin: presetCard?.routeKind === 'builtin',
        enabled: true,
        source: 'legacy-import',
        legacyModelIds: [id],
        createdAt: typeof record.createdAt === 'string' ? record.createdAt : now,
        updatedAt: now,
      }
      if (presetCard?.compat !== undefined) next.compat = { ...presetCard.compat }
      planned.set(target, next)
      continue
    }

    // existing route (or already planned earlier): merge the model id + credential ref when missing.
    const next: Record<string, unknown> = { ...current }
    let changed = false
    const models = Array.isArray(next.models) ? next.models.filter(isPlainObject).map(entry => ({ ...entry })) : []
    if (!models.some(entry => entry.id === modelId)) {
      models.push({ id: modelId })
      changed = true
    }
    next.models = models
    if (!local && (typeof next.credentialRef !== 'string' || next.credentialRef === '')) {
      next.credentialRef = legacyRef ?? modelCredentialRef(target)
      changed = true
    }
    if (local && next.credentialRef !== null && next.credentialRef !== undefined) {
      next.credentialRef = null
      changed = true
    }
    const legacyIds = Array.isArray(next.legacyModelIds) ? next.legacyModelIds.filter(item => typeof item === 'string') : []
    if (!legacyIds.includes(id)) {
      legacyIds.push(id)
      changed = true
    }
    next.legacyModelIds = legacyIds
    if (!changed) continue
    next.updatedAt = now
    planned.set(target, next)
    updated.add(target)
  }

  const upserts = [...planned.values()].sort((a, b) => String(a.routeId).localeCompare(String(b.routeId)))
  const createdRouteIds = [...planned.keys()].filter(routeId => !existing.has(routeId)).sort()
  const updatedRouteIds = [...updated].filter(routeId => existing.has(routeId)).sort()
  return {
    upserts,
    updatedRouteIds,
    createdRouteIds,
    skipped,
    summary: {
      total: records.length,
      imported: records.length - skipped.length,
      routes: upserts.length,
      skipped: skipped.length,
    },
  }
}
