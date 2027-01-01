/** Pure primitives shared by converters, inverse functions and verify (00-FREEZE §5 / 02 §4 `k()`); no I/O beyond hashing. */
import { createHash } from 'node:crypto'

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

export function sha1Hex(data: string | Uint8Array): string {
  return createHash('sha1').update(data).digest('hex')
}

/**
 * Deterministic JSON: object keys sorted (code-unit order), undefined object fields dropped,
 * no whitespace. Arrays keep their order. Used for hashing and deep comparison of legacy values.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value))
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => (item === undefined ? null : sortValue(item)))
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const child = (value as Record<string, unknown>)[key]
      if (child === undefined) continue
      out[key] = sortValue(child)
    }
    return out
  }
  return value
}

export function canonicalEqual(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b)
}

/** Deep JSON clone (structuredClone semantics for JSON data). */
export function cloneJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * Per-record key escaping (02 §4): `A-Z a-z 0-9 -` pass through; every other UTF-16 code unit
 * becomes `_<4 uppercase hex>`. Injective; output always matches `^[a-zA-Z0-9_-]+$`.
 */
export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') {
      out += ch
    } else {
      out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
    }
  }
  return out
}

/** Inverse of {@link k} (used by inverse functions and tests). */
export function unk(escaped: string): string {
  let out = ''
  for (let i = 0; i < escaped.length; i += 1) {
    if (escaped[i] === '_' && i + 5 <= escaped.length && /^[0-9A-F]{4}$/.test(escaped.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(escaped.slice(i + 1, i + 5), 16))
      i += 4
    } else {
      out += escaped[i]!
    }
  }
  return out
}

/** Per-record storage key for an arbitrary logical key; very long keys are shortened with a hash tail. */
export function recordKey(raw: string): string {
  const full = k(raw)
  if (full.length <= 160) return full
  return k(raw.slice(0, 64)) + '_007E' + sha1Hex(raw).slice(0, 10)
}

/** Lowercase ASCII slug (Rust W4-A naming parity): [a-z0-9] kept, everything else → '-', collapsed/trimmed. */
export function slugify(input: string, fallback = 'model', maxLen = 32): string {
  let slug = String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
  if (slug.length > maxLen) slug = slug.slice(0, maxLen).replace(/-+$/g, '')
  return slug.length === 0 ? fallback : slug
}

/** Model route id: `mc-<slug(name)>-<sha1(name)[:6]>` (02 §3.2). */
export function routeIdFor(name: string): string {
  return `mc-${slugify(name, 'model', 32)}-${sha1Hex(name).slice(0, 6)}`
}

/** UUID v5 (RFC 4122, SHA-1) over a fixed namespace, for deterministic generated ids. */
const UUID_NS = Buffer.from('6ba7b8109dad11d180b400c04fd430c8', 'hex')
export function uuidv5(name: string): string {
  const hash = createHash('sha1').update(UUID_NS).update(Buffer.from(name, 'utf8')).digest()
  hash[6] = (hash[6]! & 0x0f) | 0x50
  hash[8] = (hash[8]! & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Parse an old timestamp string into epoch ms, or `null` when unparsable. */
export function parseEpochMs(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

export function isoFromMs(ms: number): string {
  return new Date(ms).toISOString()
}

export function nowIso(): string {
  return new Date().toISOString()
}

/** Old `is_sensitive_key` rule (db/settings/sanitize.rs): exact `connection_profiles` or suffix. */
export function isSensitiveSettingKey(key: string): boolean {
  const lower = key.trim().toLowerCase()
  return lower === 'connection_profiles' || ['_key', '_secret', '_token', '_password'].some(suffix => lower.endsWith(suffix))
}

export const SECRET_PREFIX = '@@secret:'

/** Parse a redaction marker produced by the Rust dump; `null` when the string is not one. */
export function parseSecretMarker(value: unknown): { ref: string } | null {
  if (typeof value !== 'string' || !value.startsWith(SECRET_PREFIX)) return null
  const ref = value.slice(SECRET_PREFIX.length)
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(ref)) return null
  return { ref }
}

/** Encode raw little-endian f32 bytes (old `Vec<u8>` embedding) as the frozen f32le-b64 shape. */
export function encodeEmbedding(bytes: Uint8Array, provider: string): { encoding: 'f32le-b64'; dim: number; provider: string; data: string } {
  return {
    encoding: 'f32le-b64',
    dim: Math.floor(bytes.byteLength / 4),
    provider,
    data: Buffer.from(bytes).toString('base64'),
  }
}

/** Decode f32le-b64 back to the old byte array (numbers 0..255). */
export function decodeEmbedding(embedding: { data: string }): number[] {
  return Array.from(Buffer.from(embedding.data, 'base64'))
}

/** Old `Vec<u8>` embeddings serialize as number arrays in JSON; anything else is not an embedding. */
export function byteArrayFrom(value: unknown): Uint8Array | null {
  if (!Array.isArray(value)) return null
  const out = new Uint8Array(value.length)
  for (let i = 0; i < value.length; i += 1) {
    const n = value[i]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 255) return null
    out[i] = n
  }
  return out
}

/** Old `[% and :]` key-component escaping (draw_history / plugin / team_messages keys). */
export function decodeEscapedComponent(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '%' && raw.slice(i + 1, i + 3).toUpperCase() === '3A') {
      out += ':'
      i += 2
    } else if (raw[i] === '%' && raw.slice(i + 1, i + 3) === '25') {
      out += '%'
      i += 2
    } else {
      out += raw[i]!
    }
  }
  return out
}

/** POSIX-style relative path with forward slashes. */
export function toPosix(p: string): string {
  return p.replace(/\\/g, '/')
}

/** Human-safe short hash of a key for progress lines (no user content). */
export function keyHash(key: string): string {
  return sha256Hex(key).slice(0, 12)
}

/** Base64 encode/decode helpers tolerant of Buffer input. */
export function b64Encode(data: Uint8Array | string): string {
  return (typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)).toString('base64')
}
