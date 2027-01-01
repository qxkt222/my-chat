/**
 * `mychat_settings` domain access + `ctx.credentials` helpers for `@mychat/kernel-translate`.
 *
 * The `mychat_settings` domain is shared by several kernel plugins (kernel-presets owns the 4 preset keys,
 * kernel-translate owns `translate_*`, kernel-web owns `search_*`, kernel-media owns `draw_*`). `ctx.storageDomain.open()` enforces a
 * single open per domain name, so every plugin uses the same canonical spec and the same acquire rule:
 * reuse the already-open domain (`storageDomain.get`) or open it; an `already-open` race waits briefly and
 * adopts the winner's handle. Only the plugin that actually opened the domain closes it on dispose.
 */
import { createHash } from 'node:crypto'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

export const settingsValueSchema = z.union([
  z.object({ kind: z.literal('plain'), value: z.string() }).passthrough(),
  z.object({ kind: z.literal('secret'), ref: z.string(), present: z.boolean(), locked: z.boolean().optional() }).passthrough(),
  z.object({ kind: z.literal('moved'), to: z.string() }).passthrough(),
])

/** Canonical `mychat_settings` spec (mirrors kernel-migrate's 02 §4.2 spec so migrated records validate). */
export const settingsDomainSpec = defineDomain({
  name: 'mychat_settings',
  version: 1,
  tables: { settings: domainTable(settingsValueSchema) },
  global: {
    schema: z.object({ schemaVersion: z.literal(1) }).passthrough(),
    initial: { schemaVersion: 1 as const },
  },
})

/** Per-record-safe key escape used by the migrated `mychat_settings.settings` table (mirrors kernel-migrate util.k). */
export function escapeSettingKey(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i] as string
    const code = value.charCodeAt(i)
    const keep = (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-'
    out += keep ? ch : `_${code.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

/** R18 ref body: uppercase, non-alphanumerics collapsed to `_`, trimmed. */
export function sanitizeUpper(raw: string): string {
  let out = ''
  let lastUnderscore = false
  for (const ch of raw) {
    if ((ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      out += ch.toUpperCase()
      lastUnderscore = false
    } else if (!lastUnderscore) {
      out += '_'
      lastUnderscore = true
    }
  }
  return out.replace(/^_+|_+$/gu, '')
}

/** `MYCHAT_SETTING_<KEY>`; over-long keys get a `_<sha1[:6]>` suffix (mirrors Rust `setting_ref`). */
export function settingRef(key: string): string {
  const prefix = 'MYCHAT_SETTING_'
  const body = sanitizeUpper(key)
  const candidate = `${prefix}${body}`
  if (candidate.length <= 64 && body.length > 0) return candidate
  const hash = createHash('sha1').update(key, 'utf8').digest('hex').slice(0, 6).toUpperCase()
  const suffix = `_${hash}`
  const maxBody = Math.max(0, 64 - prefix.length - suffix.length)
  const trimmed = body.slice(0, maxBody).replace(/_+$/u, '')
  return `${prefix}${trimmed}${suffix}`
}

export interface SettingsTableHandle {
  get(key: string): any
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<boolean>
}

export interface SettingsDomainLease {
  table: SettingsTableHandle
  /** True when this plugin opened the domain (and must close it on dispose). */
  owned: boolean
  close(): Promise<void>
}

function domainErrorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

/** Open or adopt the `mychat_settings` domain on `ctx.storageDomain`. */
export async function acquireSettingsDomain(ctx: any): Promise<SettingsDomainLease> {
  const facility = ctx?.get?.('storageDomain') ?? ctx?.storageDomain
  if (facility === undefined || typeof facility.open !== 'function') {
    const error = new Error('mychat_settings storage domain is unavailable (storageDomain service missing)') as Error & { code?: string }
    error.code = 'translate/storage-unavailable'
    throw error
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const existing = typeof facility.get === 'function' ? facility.get('mychat_settings') : undefined
    if (existing !== undefined) {
      return { table: existing.table('settings') as SettingsTableHandle, owned: false, close: async () => {} }
    }
    try {
      const domain = await facility.open(settingsDomainSpec)
      return { table: domain.table('settings') as SettingsTableHandle, owned: true, close: async () => domain.close() }
    } catch (error) {
      if (domainErrorCode(error) === 'already-open') {
        await new Promise(resolve => setTimeout(resolve, 25))
        continue
      }
      throw error
    }
  }
  const error = new Error('mychat_settings domain stayed busy (already-open)') as Error & { code?: string }
  error.code = 'translate/storage-unavailable'
  throw error
}

// ── credentials (ctx.credentials = @mychat/kernel-credentials over the DPAPI vault pipe) ──

export interface CredentialServiceLike {
  resolve(ref: string): Promise<{ value?: string; source?: string } | undefined>
  describe(ref: string): Promise<{ configured: boolean; masked?: string; writable?: boolean }>
  set(ref: string, value: string): Promise<void>
  unset(ref: string): Promise<void>
}

export function credentialsOf(ctx: any): CredentialServiceLike | undefined {
  try {
    const service = ctx?.get?.('credentials') ?? ctx?.credentials
    if (service !== undefined && typeof service.resolve === 'function') return service as CredentialServiceLike
  } catch {
    /* service not ready */
  }
  return undefined
}

/** Resolve one vault ref to its plaintext value (never logged, never returned to the frontend). */
export async function resolveCredential(ctx: any, ref: string): Promise<string | null> {
  const credentials = credentialsOf(ctx)
  if (credentials === undefined) return null
  try {
    const result = await credentials.resolve(ref)
    const value = result?.value
    return typeof value === 'string' && value.length > 0 ? value : null
  } catch {
    return null
  }
}

/** Describe one vault ref: `{configured, masked?}` only — never a value. */
export async function describeCredential(ctx: any, ref: string): Promise<{ configured: boolean; masked?: string }> {
  const credentials = credentialsOf(ctx)
  if (credentials === undefined) return { configured: false }
  try {
    const info = await credentials.describe(ref)
    const out: { configured: boolean; masked?: string } = { configured: info?.configured === true }
    if (typeof info?.masked === 'string' && info.masked.length > 0) out.masked = info.masked
    return out
  } catch {
    return { configured: false }
  }
}

/** Store a credential value in the vault. Empty/null means unset. */
export async function storeCredential(ctx: any, ref: string, value: string | null | undefined): Promise<void> {
  const credentials = credentialsOf(ctx)
  if (credentials === undefined) {
    const error = new Error('credential service is unavailable') as Error & { code?: string }
    error.code = 'translate/credentials-unavailable'
    throw error
  }
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (trimmed.length === 0) {
    await credentials.unset(ref)
    return
  }
  await credentials.set(ref, trimmed)
}
