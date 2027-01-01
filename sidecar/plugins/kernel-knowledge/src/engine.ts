/**
 * Retrieval engine — TypeScript port of v0.5.0 `rag/search.rs` + `rag/mod.rs::search_with_embedding_sync`
 * (git 9ebddc2): CJK-bigram tokenizer, BM25 keyword track (k1 = 1.2, b = 0.75, query-time scan, no
 * persisted inverted index), cosine vector track with dimension/provider-space filtering, RRF fusion
 * (k = 60) and 0..=1 score normalisation. Pure functions; the domain-backed service lives in core.ts.
 */
import { cosineSimilarity, decodeStoredEmbedding, KEYWORD_EMBEDDING_DIM } from './embed'
import type { StoredEmbedding } from './embed'

export const BM25_K1 = 1.2
export const BM25_B = 0.75
export const RRF_K = 60
/** Theoretical RRF maximum for a perfect double-track hit: 2/(K+1). */
export const RRF_PERFECT = 2 / (RRF_K + 1)
export const TOKEN_CACHE_MAX = 20_000

/** Chunk shape consumed by the engine (the mychat_knowledge.chunks record). */
export interface EngineChunk {
  id: string
  kbId: string
  fileId: string
  chunkIndex: number
  content: string
  embedding?: StoredEmbedding
  metadataJson: string
}

export type Ranked = Array<[string, number]>

const WORD_CHAR = /^[\p{Alphabetic}\p{N}]$/u

/** Rust `is_cjk`: CJK Unified Ideographs (+ Ext A/B–H, Compatibility). */
export function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2ebef) ||
    (cp >= 0x30000 && cp <= 0x323af)
  )
}

/** CJK run → adjacent bigrams (pairs from the start; a trailing single character is kept). */
function pushCjkBigrams(run: string[], tokens: string[]): void {
  let i = 0
  while (i < run.length) {
    if (i + 1 < run.length) {
      tokens.push(run[i]! + run[i + 1]!)
      i += 2
    } else {
      tokens.push(run[i]!)
      i += 1
    }
  }
  run.length = 0
}

/**
 * Tokenizer (Rust `tokenize`): lowercase; CJK runs → bigrams; other alphanumeric runs → one lowercase
 * word; punctuation/whitespace separate. Script-segmented so `使用OpenAI接口` yields `使用`, `openai`, `接口`.
 */
export function tokenize(text: string): string[] {
  const lower = String(text ?? '').toLowerCase()
  const tokens: string[] = []
  const cjkRun: string[] = []
  let word = ''
  const flushWord = (): void => {
    if (word !== '') {
      tokens.push(word)
      word = ''
    }
  }
  for (const ch of Array.from(lower)) {
    const cp = ch.codePointAt(0)!
    if (isCjkCodePoint(cp)) {
      flushWord()
      cjkRun.push(ch)
    } else if (WORD_CHAR.test(ch)) {
      pushCjkBigrams(cjkRun, tokens)
      word += ch
    } else {
      pushCjkBigrams(cjkRun, tokens)
      flushWord()
    }
  }
  pushCjkBigrams(cjkRun, tokens)
  flushWord()
  return tokens
}

// ── per-chunk token cache (bounded, self-healing on content change; old TOKEN_CACHE) ─────────────
const tokenCache = new Map<string, { hash: number; tokens: string[] }>()

/** FNV-1a 32-bit content fingerprint (cache validity only — Rust used DefaultHasher). */
export function contentHash(content: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < content.length; i += 1) {
    h ^= content.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

function cachedTokens(chunk: Pick<EngineChunk, 'id' | 'content'>): string[] {
  const hash = contentHash(chunk.content)
  const hit = tokenCache.get(chunk.id)
  if (hit !== undefined && hit.hash === hash) return hit.tokens
  const tokens = tokenize(chunk.content)
  if (tokenCache.size >= TOKEN_CACHE_MAX) tokenCache.clear()
  tokenCache.set(chunk.id, { hash, tokens })
  return tokens
}

/** Drop the in-memory token cache (tests / diagnostics). */
export function clearTokenCache(): void {
  tokenCache.clear()
}

/** BM25 keyword ranking over the given chunks (old `keyword_search`). Returns `[chunkId, score]` desc. */
export function keywordSearch(chunks: readonly EngineChunk[], query: string, topK: number): Ranked {
  const qTokens = tokenize(query)
  if (qTokens.length === 0 || chunks.length === 0 || topK <= 0) return []
  const n = chunks.length
  const docTokens = chunks.map((chunk) => cachedTokens(chunk))
  let totalLen = 0
  for (const toks of docTokens) totalLen += toks.length
  const avgdl = totalLen / n

  const df = new Map<string, number>()
  for (const toks of docTokens) {
    const seen = new Set(toks)
    for (const token of seen) df.set(token, (df.get(token) ?? 0) + 1)
  }

  const scored: Ranked = []
  for (let i = 0; i < chunks.length; i += 1) {
    const toks = docTokens[i]!
    const dl = toks.length
    if (dl === 0) continue
    const tf = new Map<string, number>()
    for (const token of toks) tf.set(token, (tf.get(token) ?? 0) + 1)
    let score = 0
    for (const q of qTokens) {
      const dfv = df.get(q) ?? 0
      if (dfv === 0) continue
      const idf = Math.log((n - dfv + 0.5) / (dfv + 0.5) + 1)
      const tfv = tf.get(q) ?? 0
      if (tfv === 0) continue
      score += (idf * (tfv * (BM25_K1 + 1))) / (tfv + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / avgdl))
    }
    if (score > 0) scored.push([chunks[i]!.id, score])
  }
  scored.sort((a, b) => b[1] - a[1])
  return scored.slice(0, topK)
}

/** Effective embedding dimension of a stored chunk embedding (missing dim → keyword default 256). */
export function effectiveEmbeddingDim(embedding: StoredEmbedding | undefined): number | undefined {
  if (embedding === undefined || embedding === null) return undefined
  return typeof embedding.dim === 'number' ? embedding.dim : KEYWORD_EMBEDDING_DIM
}

/** Effective embedding provider of a stored chunk embedding (missing provider → `keyword`). */
export function effectiveEmbeddingProvider(embedding: StoredEmbedding | undefined): string {
  if (embedding === undefined || embedding === null) return 'keyword'
  return typeof embedding.provider === 'string' && embedding.provider !== '' ? embedding.provider : 'keyword'
}

/**
 * Cosine ranking of chunks against a query vector (old `rank_vector`): chunks without an embedding are
 * skipped; a chunk in another vector space (declared dim ≠ query dim, decoded length ≠ query length, or —
 * when the query provider is known — a different provider) is skipped entirely, never scored 0 and fed to
 * RRF. Only positive similarities are returned, sorted descending.
 */
export function rankVector(chunks: readonly EngineChunk[], queryEmb: ArrayLike<number> | null | undefined, queryProvider?: string): Ranked {
  const scored: Ranked = []
  if (queryEmb === null || queryEmb === undefined || queryEmb.length === 0) return scored
  for (const chunk of chunks) {
    const emb = chunk.embedding
    if (emb === undefined || emb === null) continue
    const declaredDim = effectiveEmbeddingDim(emb)
    if (declaredDim !== undefined && declaredDim !== queryEmb.length) continue
    if (queryProvider !== undefined && effectiveEmbeddingProvider(emb) !== queryProvider) continue
    const vec = decodeStoredEmbedding(emb)
    if (vec === null) continue
    const score = cosineSimilarity(queryEmb, vec)
    if (score === null) continue
    if (score > 0) scored.push([chunk.id, score])
  }
  scored.sort((a, b) => b[1] - a[1])
  return scored
}

/** Reciprocal Rank Fusion (old `rrf_fuse`): Σ 1/(k + rank + 1) over both tracks, topK desc. */
export function rrfFuse(keyword: readonly (readonly [string, number])[], vector: readonly (readonly [string, number])[], topK: number): Ranked {
  const scores = new Map<string, number>()
  keyword.forEach(([id], i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + i + 1)))
  vector.forEach(([id], i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + i + 1)))
  const list: Ranked = [...scores.entries()]
  list.sort((a, b) => b[1] - a[1])
  return list.slice(0, Math.max(0, topK))
}

export type SearchMode = 'bm25' | 'vector' | 'hybrid'

/** Map wire mode names onto the three engine tracks (design C7 `keyword` ≡ old `bm25`; default hybrid). */
export function normalizeMode(mode: unknown): SearchMode {
  const value = typeof mode === 'string' ? mode.trim().toLowerCase() : ''
  if (value === 'keyword' || value === 'bm25') return 'bm25'
  if (value === 'vector') return 'vector'
  return 'hybrid'
}

/** Score kind label reported to clients (old `score_kind`). */
export function scoreKindOf(mode: SearchMode): 'bm25' | 'cosine' | 'rrf' {
  return mode === 'bm25' ? 'bm25' : mode === 'vector' ? 'cosine' : 'rrf'
}

/**
 * Normalise raw scores into 0..=1 relative relevance (old `normalize_scores`):
 * bm25 → divide by the top score; vector → clamp cosine; hybrid → divide by RRF_PERFECT 2/(K+1).
 */
export function normalizeScores(mode: SearchMode, results: Ranked): void {
  if (results.length === 0) return
  if (mode === 'bm25') {
    let max = 0
    for (const [, score] of results) if (score > max) max = score
    if (max > 0) for (const item of results) item[1] = Math.min(1, Math.max(0, item[1] / max))
  } else if (mode === 'vector') {
    for (const item of results) item[1] = Math.min(1, Math.max(0, item[1]))
  } else {
    for (const item of results) item[1] = Math.min(1, Math.max(0, item[1] / RRF_PERFECT))
  }
}

/** One search hit on the wire (old `SearchResultDto` shape + kb_id). */
export interface SearchResult {
  chunk_id: string
  content: string
  score: number
  score_kind: 'bm25' | 'cosine' | 'rrf'
  kb_name: string
  kb_id: string
  file_name: string
}

export interface RankOptions {
  mode: SearchMode
  topK: number
  /** Query vector for vector/hybrid tracks; ignored on the bm25 track. */
  queryEmb?: ArrayLike<number> | null
  /** Provider of the query vector (vector-space guard); undefined disables the provider check. */
  queryProvider?: string
}

/**
 * Combined ranking (old `search_with_embedding_sync`): bm25 | vector | hybrid (BM25 top 2K + vector → RRF),
 * then normalisation. Returns raw chunk ids + normalised scores; the caller maps ids to records.
 */
export function rankChunks(chunks: readonly EngineChunk[], query: string, options: RankOptions): Ranked {
  const topK = Math.max(0, Math.trunc(options.topK))
  if (chunks.length === 0 || topK === 0) return []
  let ranked: Ranked
  if (options.mode === 'bm25') {
    ranked = keywordSearch(chunks, query, topK)
  } else if (options.mode === 'vector') {
    ranked = rankVector(chunks, options.queryEmb, options.queryProvider).slice(0, topK)
  } else {
    const kw = keywordSearch(chunks, query, topK * 2)
    const vec = rankVector(chunks, options.queryEmb, options.queryProvider)
    ranked = rrfFuse(kw, vec, topK)
  }
  normalizeScores(options.mode, ranked)
  return ranked
}
