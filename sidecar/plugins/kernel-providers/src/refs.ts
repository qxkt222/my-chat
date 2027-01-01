/**
 * Credential reference derivation for `@mychat/kernel-providers` (00-FREEZE R18 / FR-CRED-2).
 *
 * Mirrors the Rust migration helpers (src-tauri/src/legacy_migration/util.rs:233-360) so a vault
 * entry written during migration and a ref derived here name the same key: ASCII alphanumerics are
 * upper-cased, every run of other characters collapses to one `_` (trimmed), `MYCHAT_MODEL_` /
 * `MYCHAT_TPL_` prefixed, and refs longer than 64 characters get an upper-case `_<sha1[:6]>` suffix.
 */
import { createHash } from 'node:crypto'

export const MODEL_REF_PREFIX = 'MYCHAT_MODEL_'
export const TEMPLATE_REF_PREFIX = 'MYCHAT_TPL_'
export const MODEL_REF_RE = /^MYCHAT_MODEL_[A-Z0-9_]+$/
export const TEMPLATE_REF_RE = /^MYCHAT_TPL_[A-Z0-9_]+$/
export const LOCAL_ROUTE_IDS = ['ollama', 'local-llama'] as const
export const TEMPLATE_PROVIDER_ID = 'mychat-llm-template'

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function sanitizeUpper(raw: string): string {
  let out = ''
  let lastUnderscore = false
  for (const ch of String(raw)) {
    if (/^[A-Za-z0-9]$/.test(ch)) {
      out += ch.toUpperCase()
      lastUnderscore = false
    } else if (!lastUnderscore) {
      out += '_'
      lastUnderscore = true
    }
  }
  return out.replace(/^_+|_+$/g, '')
}

function withHashSuffix(prefix: string, body: string, hashSource: string): string {
  const suffix = `_${createHash('sha1').update(hashSource, 'utf8').digest('hex').slice(0, 6).toUpperCase()}`
  const maxBody = Math.max(0, 64 - prefix.length - suffix.length)
  const trimmed = [...body].slice(0, maxBody).join('').replace(/_+$/g, '')
  return `${prefix}${trimmed}${suffix}`
}

export function isLocalRouteId(routeId: string): boolean {
  return (LOCAL_ROUTE_IDS as readonly string[]).includes(routeId)
}

/** R18: `MYCHAT_MODEL_<ROUTE_ID upper, non-alnum → _>` (≤ 64 chars). */
export function modelCredentialRef(routeId: string): string {
  const body = sanitizeUpper(routeId) || 'ROUTE'
  const candidate = `${MODEL_REF_PREFIX}${body}`
  return candidate.length <= 64 ? candidate : withHashSuffix(MODEL_REF_PREFIX, body, routeId)
}

/** R18 / Rust `template_ref`: `MYCHAT_TPL_<ADAPTERID>` (empty → `ADAPTER`, long → hash suffix). */
export function templateCredentialRef(adapterId: string): string {
  const body = sanitizeUpper(adapterId)
  if (body === '') return `${TEMPLATE_REF_PREFIX}ADAPTER`
  const candidate = `${TEMPLATE_REF_PREFIX}${body}`
  return candidate.length <= 64 ? candidate : withHashSuffix(TEMPLATE_REF_PREFIX, body, adapterId)
}

/** True when `value` is a syntactically valid vault ref for `kind`. */
export function isValidCredentialRef(value: string, kind: 'model' | 'template'): boolean {
  if (value.length > 64) return false
  return (kind === 'model' ? MODEL_REF_RE : TEMPLATE_REF_RE).test(value)
}

/** The credential ref a route record uses: explicit valid ref → derived for non-local routes → null. */
export function effectiveRouteCredentialRef(route: Record<string, unknown>): string | null {
  const routeId = typeof route.routeId === 'string' ? route.routeId : ''
  if (routeId === '' || isLocalRouteId(routeId) || routeId === TEMPLATE_PROVIDER_ID) return null
  const explicit = route.credentialRef
  if (typeof explicit === 'string' && isValidCredentialRef(explicit, 'model')) return explicit
  return modelCredentialRef(routeId)
}

/** The credential ref a legacy template adapter uses: `record.credentialRef` if valid, else derived. */
export function effectiveTemplateCredentialRef(record: Record<string, unknown>, adapterId: string): string {
  const explicit = record.credentialRef
  if (typeof explicit === 'string' && isValidCredentialRef(explicit, 'template')) return explicit
  return templateCredentialRef(adapterId)
}
