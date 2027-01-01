/**
 * @mychat/kernel-memory — pure core (no DSH/IO imports; unit-testable on its own).
 *
 * - `keywordEmbed`: exact TypeScript port of the legacy Rust `rag::embedder::keyword_embed`
 *   (v0.5.0 `src-tauri/src/rag/embedder.rs:37-77`): 256-dim f32 vector from Unicode-code-point
 *   bigrams + whitespace words hashed with djb2 (u64 wrapping) mod 256, L2-normalised in f32.
 *   Migrated memories keep their legacy `keyword` embeddings verbatim, so query and stored
 *   vectors must live in the same space (golden digests pinned in test/memory.test.mjs).
 * - Embedding wire form `{encoding:'f32le-b64', dim, provider, data}` (00-FREEZE C7 / 02 §4.6).
 * - Ranking mirrors legacy `db::memory::search_memories` (relevance x freshness x importance).
 * - Injection text builder: ≤8KB UTF-8 per call (00-FREEZE FR-AGENT-3).
 */

export const PACKAGE = '@mychat/kernel-memory'
export const EMBED_DIM = 256
export const INJECT_HEADER = '【长期记忆】'
export const DEFAULT_INJECT_MAX_BYTES = 8192
export const DEFAULT_INJECT_TOP_K = 5
export const DEFAULT_SEARCH_TOP_K = 10

export interface EmbeddingRecord {
  encoding: 'f32le-b64'
  dim: number
  provider: string
  data: string
}

export interface MemoryRecord {
  id: string
  content: string
  tags: string[]
  tagsRaw?: string
  enabled: boolean
  createdAt: string
  updatedAt: string
  weight: number
  embedding?: EmbeddingRecord
}

export interface MemoryView {
  id: string
  content: string
  tags: string[]
  enabled: boolean
  weight: number
  createdAt: string
  updatedAt: string
  hasEmbedding: boolean
}

export interface ScoredMemory {
  id: string
  content: string
  tags: string[]
  weight: number
  updatedAt: string
  similarity: number
  score: number
}

// ── keyword embedding (Rust parity) ─────────────────────────────────────────────────────────────

const ALNUM_CP = /^[\p{L}\p{N}]$/u

/**
 * Legacy `hash_str`: djb2 over the UTF-8 bytes of `s`, wrapping u64. Only `h % 256` is ever
 * consumed, and 256 divides 2^64, so reducing mod 256 after every step is exact.
 */
export function hashStrMod256(s: string): number {
  let h = 5381
  for (const b of Buffer.from(s, 'utf8')) h = (h * 33 + b) & 0xff
  return h
}

/** Legacy `word.trim_matches(|c: char| !c.is_alphanumeric())` over Unicode code points. */
export function trimNonAlnum(word: string): string {
  const cps = Array.from(word)
  let start = 0
  let end = cps.length
  while (start < end && !ALNUM_CP.test(cps[start]!)) start += 1
  while (end > start && !ALNUM_CP.test(cps[end - 1]!)) end -= 1
  return cps.slice(start, end).join('')
}

/** Exact port of the legacy Rust `keyword_embed` (256-dim f32, L2-normalised, zero vector on empty). */
export function keywordEmbed(text: string): Float32Array {
  const vec = new Float32Array(EMBED_DIM)
  const lower = String(text ?? '').toLowerCase()
  const chars = Array.from(lower)
  for (let i = 0; i + 1 < chars.length; i += 1) {
    const h = hashStrMod256(chars[i]! + chars[i + 1]!) % EMBED_DIM
    vec[h] = vec[h]! + 1.0
  }
  for (const raw of lower.split(/\s+/u)) {
    const word = trimNonAlnum(raw)
    if (word.length > 0) {
      const h = hashStrMod256(word) % EMBED_DIM
      vec[h] = vec[h]! + 1.0
    }
  }
  let sum = 0.0
  for (let i = 0; i < EMBED_DIM; i += 1) sum = Math.fround(sum + Math.fround(vec[i]! * vec[i]!))
  const norm = Math.fround(Math.sqrt(sum))
  if (norm > 0) {
    for (let i = 0; i < EMBED_DIM; i += 1) vec[i] = Math.fround(vec[i]! / norm)
  }
  return vec
}

/** Encode a vector as the frozen `f32le-b64` embedding record. */
export function encodeEmbedding(vec: ArrayLike<number>, provider = 'keyword'): EmbeddingRecord {
  const buf = Buffer.alloc(vec.length * 4)
  for (let i = 0; i < vec.length; i += 1) buf.writeFloatLE(Number(vec[i]) || 0, i * 4)
  return { encoding: 'f32le-b64', dim: vec.length, provider, data: buf.toString('base64') }
}

/** Decode an embedding record; returns null when malformed (wrong encoding, bad base64, short). */
export function decodeEmbedding(embedding: EmbeddingRecord | undefined | null): Float32Array | null {
  if (!embedding || embedding.encoding !== 'f32le-b64' || typeof embedding.data !== 'string') return null
  let buf: Buffer
  try {
    buf = Buffer.from(embedding.data, 'base64')
  } catch {
    return null
  }
  if (buf.length < 4 || buf.length % 4 !== 0) return null
  const out = new Float32Array(buf.length / 4)
  for (let i = 0; i < out.length; i += 1) out[i] = buf.readFloatLE(i * 4)
  return out
}

/** f32 cosine similarity (Rust `db::memory::cosine`: 0 on dimension mismatch / empty / zero norm). */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot = Math.fround(dot + Math.fround(a[i]! * b[i]!))
    na = Math.fround(na + Math.fround(a[i]! * a[i]!))
    nb = Math.fround(nb + Math.fround(b[i]! * b[i]!))
  }
  if (!(na > 0) || !(nb > 0)) return 0
  return Math.fround(dot / Math.fround(Math.fround(Math.sqrt(na)) * Math.fround(Math.sqrt(nb))))
}

/** Legacy `normalize_weight`: non-finite or non-positive weights fall back to 1.0. */
export function normalizeWeight(weight: unknown): number {
  const n = typeof weight === 'number' ? weight : Number(weight)
  return Number.isFinite(n) && n > 0 ? n : 1.0
}

/** Legacy `importance_factor`: favourited (weight > 1) memories weigh 1.2. */
export function importanceFactor(weight: number): number {
  return typeof weight === 'number' && weight > 1.0 ? 1.2 : 1.0
}

/** Normalise a tag list: strings only, trimmed, non-empty, de-duplicated in first-seen order. */
export function normalizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of input) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim()
    if (tag.length === 0 || seen.has(tag)) continue
    seen.add(tag)
    out.push(tag)
  }
  return out
}

/** Sort memories newest-first (legacy `list_memories`: updated_at DESC; id ASC as a stable tiebreak). */
export function sortByUpdatedDesc<T extends { updatedAt: string; id: string }>(records: readonly T[]): T[] {
  return [...records].sort((a, b) => {
    const au = String(a.updatedAt ?? '')
    const bu = String(b.updatedAt ?? '')
    if (au !== bu) return au < bu ? 1 : -1
    if (a.id === b.id) return 0
    return a.id < b.id ? -1 : 1
  })
}

/** Stored embedding when usable, otherwise the on-the-fly keyword embedding of the content. */
function effectiveEmbedding(record: MemoryRecord): ArrayLike<number> {
  const stored = decodeEmbedding(record.embedding)
  return stored ?? keywordEmbed(record.content)
}

export interface RankOptions {
  topK?: number
  /** Keep only memories carrying at least one of these tags. */
  tags?: readonly string[]
  includeDisabled?: boolean
}

/**
 * Legacy `search_memories` scoring: cosine(relevance) x freshness x importance.
 * `ordered` must be the full collection sorted by updatedAt DESC (freshness uses list position).
 */
export function scoreMemories(ordered: readonly MemoryRecord[], queryEmbedding: ArrayLike<number>, options: RankOptions = {}): ScoredMemory[] {
  const topKRaw = Number.isFinite(options.topK as number) ? Math.trunc(options.topK as number) : DEFAULT_SEARCH_TOP_K
  const topK = Math.min(Math.max(topKRaw, 1), 100)
  const tagFilter = Array.isArray(options.tags) && options.tags.length > 0 ? new Set(options.tags) : null
  const includeDisabled = options.includeDisabled === true
  const total = Math.max(ordered.length, 1)
  const scored: ScoredMemory[] = []
  ordered.forEach((m, idx) => {
    if (!m.enabled && !includeDisabled) return
    if (tagFilter && !m.tags.some(t => tagFilter.has(t))) return
    const sim = cosine(queryEmbedding, effectiveEmbedding(m))
    if (!(sim > 0)) return
    const freshness = 0.5 + 0.5 * (1.0 - idx / total)
    const importance = importanceFactor(m.weight)
    scored.push({
      id: m.id,
      content: m.content,
      tags: m.tags,
      weight: m.weight,
      updatedAt: m.updatedAt,
      similarity: sim,
      score: sim * freshness * importance,
    })
  })
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, topK)
}

/** Project a domain record into the panel/tool view (never ships the embedding blob). */
export function toView(record: MemoryRecord): MemoryView {
  return {
    id: record.id,
    content: record.content,
    tags: Array.isArray(record.tags) ? record.tags : [],
    enabled: record.enabled === true,
    weight: record.weight,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    hasEmbedding: decodeEmbedding(record.embedding) !== null,
  }
}

/** Extract text from content blocks of a user message (only `{type:'text'}` blocks contribute). */
export function messageText(message: any): string {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * The human-authored prompt text in a pre-step decision: only `user/message`s whose source kind
 * is `user` (plugin-injected snapshots such as time-context are excluded).
 */
export function extractUserText(messages: unknown, maxChars = 4000): string {
  if (!Array.isArray(messages)) return ''
  const parts: string[] = []
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue
    const m = message as any
    if (m.role !== 'user') continue
    if (m.source?.kind !== undefined && m.source.kind !== 'user') continue
    const text = messageText(m).trim()
    if (text.length > 0) parts.push(text)
  }
  const joined = parts.join('\n').trim()
  return joined.length > maxChars ? joined.slice(0, maxChars) : joined
}

/** Truncate a string to at most `maxBytes` UTF-8 bytes (never splits a surrogate pair). */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let out = ''
  let used = 0
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (used + size > maxBytes) break
    out += ch
    used += size
  }
  return out
}

export interface InjectionText {
  text: string
  ids: string[]
  bytes: number
  truncated: boolean
}

/**
 * Render the memory injection block: `【长期记忆】\n<content>\n<content>…`, hard-capped at
 * `maxBytes` UTF-8 bytes. Returns null when nothing fits.
 */
export function buildInjectionText(results: readonly Pick<ScoredMemory, 'id' | 'content'>[], maxBytes = DEFAULT_INJECT_MAX_BYTES): InjectionText | null {
  const header = INJECT_HEADER
  const headerBytes = Buffer.byteLength(header, 'utf8')
  if (headerBytes + 2 > maxBytes) return null
  const ids: string[] = []
  let text = header
  let truncated = false
  for (const result of results) {
    const content = String(result.content ?? '').replace(/\r\n/g, '\n').trim()
    if (content.length === 0) continue
    const sep = '\n'
    const remaining = maxBytes - Buffer.byteLength(text, 'utf8') - Buffer.byteLength(sep, 'utf8')
    if (remaining <= 0) {
      truncated = true
      break
    }
    const fullBytes = Buffer.byteLength(content, 'utf8')
    if (fullBytes <= remaining) {
      text += sep + content
      ids.push(result.id)
      continue
    }
    // Try to fit a truncated copy of this memory (the ellipsis is 3 UTF-8 bytes).
    if (remaining >= 16) {
      const cut = truncateUtf8(content, remaining - 3) + '…'
      text += sep + cut
      ids.push(result.id)
    }
    truncated = true
    break
  }
  if (ids.length === 0) return null
  return { text, ids, bytes: Buffer.byteLength(text, 'utf8'), truncated }
}

/** Sanitise a save() payload into record fields (legacy `normalize_weight` + tag normalisation). */
export function normalizeMemoryInput(input: any, existing?: MemoryRecord | null, nowIso?: string): MemoryRecord {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('memory must be an object')
  const content = typeof input.content === 'string' ? input.content.trim() : ''
  if (content.length === 0) throw new TypeError('memory.content must be a non-empty string')
  const id = typeof input.id === 'string' && input.id.trim() !== '' ? input.id.trim() : existing?.id ?? newMemoryId()
  const now = nowIso ?? new Date().toISOString()
  const tags = input.tags !== undefined ? normalizeTags(input.tags) : existing?.tags ?? []
  const enabled = input.enabled !== undefined ? input.enabled === true : existing?.enabled ?? true
  const weight = input.weight !== undefined ? normalizeWeight(input.weight) : normalizeWeight(existing?.weight ?? 1)
  const createdAt = typeof input.createdAt === 'string' && input.createdAt !== '' ? input.createdAt : existing?.createdAt ?? now
  const embedding = encodeEmbedding(keywordEmbed(content), 'keyword')
  return { id, content, tags, enabled, createdAt, updatedAt: now, weight, embedding }
}

export function newMemoryId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 02 C3 `k()` key escape shared with kernel-migrate (`kernel-migrate/src/util.ts:k`): a memory id
 * becomes its per-record table key / file name — `[0-9A-Za-z-]` kept, every other UTF-16 code unit
 * → `_XXXX` (uppercase hex). e.g. `mem:旧 1` → `mem_003A_65E7_00201`.
 */
export function recordKey(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    const safe = (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-'
    out += safe ? ch : `_${code.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}
