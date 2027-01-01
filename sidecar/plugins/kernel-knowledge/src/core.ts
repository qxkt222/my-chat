/**
 * KnowledgeCore — the domain-backed knowledge service (no cordis Service base; the kernel wrapper in
 * index.ts owns the Remote namespace). Owns everything that touches `mychat_knowledge`: bases / documents /
 * chunks CRUD, chunking + embedding + indexing, hybrid search, `reembedKeyword`, the agent/pre-step
 * injection and the `conv_kb` mount lookup. Pure ranking/embedding math lives in embed.ts / engine.ts.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { chunkText } from './chunk'
import { knowledgeSpec } from './domain'
import type { DomainTable, KnowledgeBaseRecord, KnowledgeChunkRecord, KnowledgeDocumentRecord, KnowledgeDomain } from './domain'
import { embedText, encodeStoredEmbedding, keywordEmbed, normalizeProviderName } from './embed'
import type { EmbedRequestConfig } from './embed'
import { effectiveEmbeddingProvider, normalizeMode, rankChunks, scoreKindOf } from './engine'
import type { EngineChunk, SearchMode, SearchResult } from './engine'
import { buildInjectionRecord, extractUserQuery, INJECTION_RECORD_TYPE, INJECTION_SECTION_NAME, INJECTION_SOURCE_KIND, KNOWLEDGE_INJECTION_MAX_BYTES, renderKnowledgeContext } from './inject'
import { convKbKey, docIdFor, k } from './keys'

export const PACKAGE = '@mychat/kernel-knowledge'
export const DEFAULT_TOP_K = 5
export const MAX_TOP_K = 50
export const DEFAULT_INDEX_CHUNK_SIZE = 500
export const DEFAULT_INDEX_OVERLAP = 50
export const PRE_STEP_TOP_K = 5

export class KnowledgeError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'KnowledgeError'
    this.code = code
  }
}

/**
 * The build inlines `@deepseek-ai/*` (sidecar/tsconfig paths), which is fine for pure helpers but NOT for
 * `appendPluginRecord`: it reaches `session.#appendRecord`, a private method of the runtime Session class,
 * so it must come from the kernel's own copy of `@deepseek-ai/dsh-session-store`. A non-literal dynamic
 * import is left untouched by esbuild and resolved at run time from the assembled `app/node_modules`
 * (same module instance the kernel's SessionStore loaded). Same for `createUserMessage` (dsh-llm).
 */
const runtimeModuleCache = new Map<string, Promise<any>>()

function loadRuntimeModule(specifier: string): Promise<any> {
  let pending = runtimeModuleCache.get(specifier)
  if (pending === undefined) {
    pending = import(specifier).catch((error) => {
      runtimeModuleCache.delete(specifier)
      throw error
    })
    runtimeModuleCache.set(specifier, pending)
  }
  return pending
}

const SESSION_STORE_MODULE = ['@deepseek-ai', 'dsh-session-store'].join('/')
const LLM_MODULE = ['@deepseek-ai', 'dsh-llm'].join('/')

function invalid(message: string): KnowledgeError {
  return new KnowledgeError('knowledge/invalid-argument', message)
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw invalid(`${name} must be a non-empty string`)
  return value
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function cleanIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() !== '' && !out.includes(item.trim())) out.push(item.trim())
  }
  return out
}

function clampTopK(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(MAX_TOP_K, Math.max(1, Math.trunc(n)))
}

interface ParsedSearchOptions {
  kbIds?: string[]
  mode: SearchMode
  topK: number
  provider: 'keyword' | 'openai'
  embed?: Record<string, unknown>
}

export interface SearchResultSummary extends SearchResult {}

export class KnowledgeCore {
  private readonly ctx: any
  private domainPromise: Promise<KnowledgeDomain> | undefined
  private disposed = false

  constructor(ctx: any) {
    this.ctx = ctx
  }

  private warn(message: string): void {
    try {
      const logger = this.ctx?.logger
      if (logger && typeof logger.warn === 'function') logger.warn(`kernel-knowledge: ${message}`)
    } catch {
      /* logging must never break the turn */
    }
  }

  // ── domain lifecycle ────────────────────────────────────────────────────────────────────────

  /** Read an optional kernel service without requiring it in `static inject` (cordis ctx.get does not throw). */
  private ctxService(name: string): any {
    try {
      if (typeof this.ctx?.get === 'function') {
        const value = this.ctx.get(name)
        if (value !== undefined && value !== null) return value
      }
    } catch {
      /* unavailable */
    }
    try {
      return this.ctx?.[name]
    } catch {
      return undefined
    }
  }

  private storageDomain(): any {
    const sd = this.ctxService('storageDomain')
    if (sd === undefined || sd === null || typeof sd.open !== 'function') throw new KnowledgeError('knowledge/internal', 'storageDomain service is unavailable')
    return sd
  }

  /** Lazily open `mychat_knowledge` (single open per domain name) and release it on dispose. */
  async ensureDomain(): Promise<KnowledgeDomain> {
    if (this.disposed) throw new KnowledgeError('knowledge/internal', 'knowledge service is disposed')
    if (this.domainPromise === undefined) {
      this.domainPromise = (async () => {
        const domain = (await this.storageDomain().open(knowledgeSpec)) as KnowledgeDomain
        if (this.disposed) {
          await domain.close().catch(() => {})
          throw new KnowledgeError('knowledge/internal', 'knowledge service is disposed')
        }
        return domain
      })()
    }
    try {
      return await this.domainPromise
    } catch (error) {
      this.domainPromise = undefined
      if (error instanceof KnowledgeError) throw error
      throw new KnowledgeError('knowledge/internal', `cannot open mychat_knowledge: ${String((error as Error)?.message ?? error)}`)
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const pending = this.domainPromise
    this.domainPromise = undefined
    if (pending === undefined) return
    try {
      const domain = await pending
      await domain.close()
    } catch {
      /* best effort teardown */
    }
  }

  private attachments(): any {
    const att = this.ctxService('attachments')
    return att !== undefined && att !== null && typeof att.saveFile === 'function' ? att : undefined
  }

  private async resolveCredential(ref: string): Promise<string | undefined> {
    try {
      const creds = this.ctxService('credentials')
      if (creds === undefined || creds === null || typeof creds.resolve !== 'function') return undefined
      const result = await creds.resolve(ref)
      const value = typeof result === 'string' ? result : result?.value
      return typeof value === 'string' && value !== '' ? value : undefined
    } catch {
      return undefined
    }
  }

  // ── bases CRUD ──────────────────────────────────────────────────────────────────────────────

  async listBases(): Promise<KnowledgeBaseRecord[]> {
    const domain = await this.ensureDomain()
    const list = [...domain.table('bases').entries()].map(([, record]) => record)
    list.sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)))
    return list
  }

  async getBase(kbId: unknown): Promise<KnowledgeBaseRecord | null> {
    const id = requireString(kbId, 'kbId')
    const domain = await this.ensureDomain()
    return domain.table('bases').get(k(id)) ?? null
  }

  async createBase(input: unknown): Promise<KnowledgeBaseRecord> {
    const o = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
    const name = typeof o.name === 'string' ? o.name.trim() : ''
    if (name === '') throw invalid('name must be a non-empty string')
    const description = typeof o.description === 'string' ? o.description : ''
    let meta: KnowledgeBaseRecord['meta']
    if (o.meta !== undefined && o.meta !== null) {
      if (typeof o.meta !== 'object' || Array.isArray(o.meta)) throw invalid('meta must be an object')
      meta = JSON.parse(JSON.stringify(o.meta))
    }
    const record: KnowledgeBaseRecord = {
      id: randomUUID(),
      name,
      description,
      createdAt: new Date().toISOString(),
      ...(meta === undefined ? {} : { meta }),
    }
    const domain = await this.ensureDomain()
    await domain.table('bases').put(k(record.id), record)
    return record
  }

  async updateBase(kbId: unknown, patch: unknown): Promise<KnowledgeBaseRecord> {
    const id = requireString(kbId, 'kbId')
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw invalid('patch must be an object')
    const p = patch as Record<string, unknown>
    const domain = await this.ensureDomain()
    const table = domain.table('bases')
    const existing = table.get(k(id))
    if (existing === undefined) throw new KnowledgeError('knowledge/base-not-found', `knowledge base "${id}" does not exist`)
    const next: KnowledgeBaseRecord = { ...existing }
    if (Object.prototype.hasOwnProperty.call(p, 'name')) {
      const name = typeof p.name === 'string' ? p.name.trim() : ''
      if (name === '') throw invalid('name must be a non-empty string')
      next.name = name
    }
    if (Object.prototype.hasOwnProperty.call(p, 'description')) {
      if (typeof p.description !== 'string') throw invalid('description must be a string')
      next.description = p.description
    }
    if (Object.prototype.hasOwnProperty.call(p, 'meta')) {
      if (p.meta === null) delete next.meta
      else if (typeof p.meta === 'object' && !Array.isArray(p.meta)) next.meta = JSON.parse(JSON.stringify(p.meta))
      else throw invalid('meta must be an object or null')
    }
    await table.put(k(id), next)
    return next
  }

  async deleteBase(kbId: unknown): Promise<{ kbId: string; deletedBase: boolean; deletedDocuments: number; deletedChunks: number }> {
    const id = requireString(kbId, 'kbId')
    const domain = await this.ensureDomain()
    const bases = domain.table('bases')
    const documents = domain.table('documents')
    const chunks = domain.table('chunks')
    const chunkKeys = [...chunks.entries()].filter(([, c]) => c.kbId === id).map(([key]) => key)
    const docKeys = [...documents.entries()].filter(([, d]) => d.kbId === id).map(([key]) => key)
    const deletedChunks = chunkKeys.length > 0 ? await chunks.deleteMany(chunkKeys) : 0
    const deletedDocuments = docKeys.length > 0 ? await documents.deleteMany(docKeys) : 0
    const deletedBase = bases.get(k(id)) !== undefined ? await bases.delete(k(id)) : false
    return { kbId: id, deletedBase, deletedDocuments, deletedChunks }
  }

  // ── documents ───────────────────────────────────────────────────────────────────────────────

  private documentSummary(doc: KnowledgeDocumentRecord, chunks: Iterable<KnowledgeChunkRecord>): Record<string, unknown> {
    let chunkCount = 0
    let embeddedChunks = 0
    for (const chunk of chunks) {
      if (chunk.kbId !== doc.kbId) continue
      if (chunk.fileId !== doc.filename && (typeof doc.legacyFileId !== 'string' || chunk.fileId !== doc.legacyFileId)) continue
      chunkCount += 1
      if (chunk.embedding !== undefined && chunk.embedding !== null) embeddedChunks += 1
    }
    const { content: _content, ...rest } = doc
    return { ...rest, contentChars: doc.content.length, chunkCount, embeddedChunks }
  }

  async listDocuments(kbId: unknown): Promise<Array<Record<string, unknown>>> {
    let filter: string | undefined
    if (kbId !== undefined && kbId !== null && kbId !== '') filter = requireString(kbId, 'kbId')
    const domain = await this.ensureDomain()
    const chunks = [...domain.table('chunks').entries()].map(([, c]) => c)
    const docs = [...domain.table('documents').entries()].map(([, d]) => d).filter((d) => filter === undefined || d.kbId === filter)
    docs.sort((a, b) => (a.kbId === b.kbId ? a.filename.localeCompare(b.filename) : a.kbId.localeCompare(b.kbId)))
    return docs.map((doc) => this.documentSummary(doc, chunks))
  }

  async getDocument(docId: unknown): Promise<KnowledgeDocumentRecord | null> {
    const id = requireString(docId, 'docId')
    const domain = await this.ensureDomain()
    return domain.table('documents').get(k(id)) ?? null
  }

  async listChunks(kbId: unknown, fileId: unknown): Promise<Array<Record<string, unknown>>> {
    let kbFilter: string | undefined
    let fileFilter: string | undefined
    if (kbId !== undefined && kbId !== null && kbId !== '') kbFilter = requireString(kbId, 'kbId')
    if (fileId !== undefined && fileId !== null && fileId !== '') fileFilter = requireString(fileId, 'fileId')
    const domain = await this.ensureDomain()
    const list = [...domain.table('chunks').entries()]
      .map(([, c]) => c)
      .filter((c) => (kbFilter === undefined || c.kbId === kbFilter) && (fileFilter === undefined || c.fileId === fileFilter))
    list.sort((a, b) => (a.kbId === b.kbId ? (a.fileId === b.fileId ? a.chunkIndex - b.chunkIndex : a.fileId.localeCompare(b.fileId)) : a.kbId.localeCompare(b.kbId)))
    return list.map((c) => ({
      id: c.id,
      kbId: c.kbId,
      fileId: c.fileId,
      chunkIndex: c.chunkIndex,
      content: c.content,
      metadataJson: c.metadataJson,
      hasEmbedding: c.embedding !== undefined && c.embedding !== null,
      embeddingDim: c.embedding?.dim ?? null,
      embeddingProvider: c.embedding === undefined || c.embedding === null ? null : effectiveEmbeddingProvider(c.embedding),
    }))
  }

  // ── indexing ─────────────────────────────────────────────────────────────────────────────────

  async indexDocument(kbId: unknown, fileId: unknown, content: unknown, options: unknown): Promise<Record<string, unknown>> {
    const kb = requireString(kbId, 'kbId')
    const file = requireString(fileId, 'fileId')
    if (typeof content !== 'string') throw invalid('content must be a string')
    const o = options !== null && typeof options === 'object' && !Array.isArray(options) ? (options as Record<string, any>) : {}
    let provider: 'keyword' | 'openai'
    try {
      provider = normalizeProviderName(o.provider)
    } catch (error) {
      throw invalid(String((error as Error)?.message ?? error))
    }
    const chunkSize = o.chunkSize === undefined || o.chunkSize === null ? DEFAULT_INDEX_CHUNK_SIZE : o.chunkSize
    const overlap = o.overlap === undefined || o.overlap === null ? DEFAULT_INDEX_OVERLAP : o.overlap
    const domain = await this.ensureDomain()
    if (domain.table('bases').get(k(kb)) === undefined) throw new KnowledgeError('knowledge/base-not-found', `knowledge base "${kb}" does not exist`)

    const texts = chunkText(content, chunkSize, overlap)
    // Prepare every embedding BEFORE touching the domain (old RS-09: a failed embedding leaves the old index intact).
    const prepared: Array<{ text: string; embedding: ReturnType<typeof encodeStoredEmbedding>; dim: number; provider: string }> = []
    const embedConfig = { ...(o.embed !== null && typeof o.embed === 'object' ? o.embed : {}), provider } as EmbedRequestConfig
    for (const text of texts) {
      let embedded
      try {
        embedded = await embedText(text, embedConfig, (ref) => this.resolveCredential(ref))
      } catch (error) {
        if (error instanceof KnowledgeError) throw error
        throw new KnowledgeError('knowledge/embed-failed', `embedding failed for chunk ${prepared.length}: ${String((error as Error)?.message ?? error)}`)
      }
      prepared.push({ text, embedding: encodeStoredEmbedding(embedded.vector, embedded.provider), dim: embedded.dim, provider: embedded.provider })
    }

    const chunksTable = domain.table('chunks')
    const docsTable = domain.table('documents')
    const oldKeys: string[] = []
    for (const [key, c] of chunksTable.entries()) {
      if (c.kbId === kb && c.fileId === file) oldKeys.push(key)
    }
    const newIds: string[] = []
    for (let i = 0; i < prepared.length; i += 1) {
      const id = randomUUID()
      newIds.push(id)
      const record: KnowledgeChunkRecord = {
        id,
        kbId: kb,
        fileId: file,
        chunkIndex: i,
        content: prepared[i]!.text,
        embedding: prepared[i]!.embedding,
        metadataJson: '{}',
      }
      // write the replacement chunks before removing stale ones, so an interrupted re-index never loses the document
      await chunksTable.put(k(id), record)
    }
    if (oldKeys.length > 0) await chunksTable.deleteMany(oldKeys)

    const docId = docIdFor(kb, file)
    const existing = docsTable.get(k(docId))
    const bytesBuf = Buffer.from(content, 'utf8')
    let blobRef = existing?.blobRef
    const att = this.attachments()
    if (att !== undefined) {
      try {
        const ref = await att.saveFile({ data: new Uint8Array(bytesBuf.buffer, bytesBuf.byteOffset, bytesBuf.byteLength), name: file })
        if (ref !== null && typeof ref === 'object' && typeof ref.attachmentId === 'string') {
          blobRef = { attachmentId: String(ref.attachmentId), name: String(ref.name ?? file), bytes: Number(ref.bytes ?? bytesBuf.byteLength) }
        }
      } catch (error) {
        this.warn(`attachment save failed for ${file}: ${String((error as Error)?.message ?? error)}`)
      }
    }
    const document: KnowledgeDocumentRecord = {
      ...(existing ?? {}),
      id: docId,
      kbId: kb,
      filename: file,
      content,
      contentSha256: sha256Hex(bytesBuf),
      bytes: bytesBuf.byteLength,
      source: existing?.source ?? 'disk',
      ...(blobRef === undefined ? {} : { blobRef }),
    }
    await docsTable.put(k(docId), document)

    return {
      kbId: kb,
      fileId: file,
      docId,
      chunkCount: prepared.length,
      chunkIds: newIds,
      provider,
      dim: prepared.length > 0 ? prepared[0]!.dim : 0,
    }
  }

  async deleteDocument(kbId: unknown, fileId: unknown): Promise<{ docId: string; deletedDocument: boolean; deletedChunks: number }> {
    const kb = requireString(kbId, 'kbId')
    const file = requireString(fileId, 'fileId')
    const domain = await this.ensureDomain()
    const docs = domain.table('documents')
    const chunks = domain.table('chunks')
    const docId = docIdFor(kb, file)
    const doc = docs.get(k(docId))
    const legacyFileId = typeof doc?.legacyFileId === 'string' ? doc.legacyFileId : undefined
    const chunkKeys: string[] = []
    for (const [key, c] of chunks.entries()) {
      if (c.kbId !== kb) continue
      if (c.fileId === file || (legacyFileId !== undefined && c.fileId === legacyFileId)) chunkKeys.push(key)
    }
    const deletedChunks = chunkKeys.length > 0 ? await chunks.deleteMany(chunkKeys) : 0
    const deletedDocument = doc !== undefined ? await docs.delete(k(docId)) : false
    return { docId, deletedDocument, deletedChunks }
  }

  /** Recompute keyword embeddings (TS port) for keyword-space chunks — the tail-difference fallback (02 §9.5 `reembed_keyword`). */
  async reembedKeyword(kbId: unknown): Promise<{ updated: number; skipped: number }> {
    let filter: string | undefined
    if (kbId !== undefined && kbId !== null && kbId !== '') filter = requireString(kbId, 'kbId')
    const domain = await this.ensureDomain()
    const chunks = domain.table('chunks')
    let updated = 0
    let skipped = 0
    for (const [key, chunk] of [...chunks.entries()]) {
      if (filter !== undefined && chunk.kbId !== filter) continue
      const provider = chunk.embedding === undefined || chunk.embedding === null ? 'keyword' : effectiveEmbeddingProvider(chunk.embedding)
      if (provider !== 'keyword') {
        skipped += 1
        continue
      }
      const embedding = encodeStoredEmbedding(keywordEmbed(chunk.content), 'keyword')
      await chunks.put(key, { ...chunk, embedding })
      updated += 1
    }
    return { updated, skipped }
  }

  // ── search ──────────────────────────────────────────────────────────────────────────────────

  private parseSearchOptions(options: unknown): ParsedSearchOptions {
    const o = options !== null && typeof options === 'object' && !Array.isArray(options) ? (options as Record<string, any>) : {}
    let kbIds: string[] | undefined
    if (o.kbIds !== undefined && o.kbIds !== null) {
      if (!Array.isArray(o.kbIds) || o.kbIds.some((x: unknown) => typeof x !== 'string')) throw invalid('kbIds must be an array of strings')
      const cleaned = cleanIds(o.kbIds)
      if (cleaned.length > 0) kbIds = cleaned
    }
    let provider: 'keyword' | 'openai'
    try {
      provider = normalizeProviderName(o.provider)
    } catch (error) {
      throw invalid(String((error as Error)?.message ?? error))
    }
    const embed = o.embed !== null && typeof o.embed === 'object' && !Array.isArray(o.embed) ? (o.embed as Record<string, unknown>) : undefined
    return { kbIds, mode: normalizeMode(o.mode), topK: clampTopK(o.topK, DEFAULT_TOP_K), provider, embed }
  }

  /**
   * Search (C7): `mode` keyword|bm25 → BM25 only, vector → cosine, hybrid (default) → RRF(k=60) over
   * BM25 top-2K + vector. `kbIds` omitted/empty → every knowledge base. `provider` selects the query
   * embedding space (`keyword` default; `openai` needs `embed:{baseURL, model, credentialRef?}`).
   */
  async search(query: unknown, options: unknown): Promise<SearchResult[]> {
    if (typeof query !== 'string') throw invalid('query must be a string')
    const opts = this.parseSearchOptions(options)
    const domain = await this.ensureDomain()
    const kbFilter = opts.kbIds === undefined ? undefined : new Set(opts.kbIds)
    const chunks: EngineChunk[] = [...domain.table('chunks').entries()]
      .map(([, c]) => c as EngineChunk)
      .filter((c) => kbFilter === undefined || kbFilter.has(c.kbId))
    if (chunks.length === 0) return []

    let queryEmb: Float32Array | undefined
    let queryProvider: string | undefined
    if (opts.mode !== 'bm25') {
      try {
        const embedded = await embedText(query, { ...(opts.embed ?? {}), provider: opts.provider } as EmbedRequestConfig, (ref) => this.resolveCredential(ref))
        queryEmb = embedded.vector
        queryProvider = embedded.provider
      } catch (error) {
        throw new KnowledgeError('knowledge/embed-failed', `query embedding failed: ${String((error as Error)?.message ?? error)}`)
      }
    }

    const ranked = rankChunks(chunks, query, { mode: opts.mode, topK: opts.topK, queryEmb, queryProvider })
    if (ranked.length === 0) return []
    const byId = new Map<string, EngineChunk>(chunks.map((c) => [c.id, c]))
    const baseNames = new Map<string, string>()
    for (const [key, base] of domain.table('bases').entries()) baseNames.set(key, base.name)
    const scoreKind = scoreKindOf(opts.mode)
    const results: SearchResult[] = []
    for (const [id, score] of ranked) {
      const chunk = byId.get(id)
      if (chunk === undefined) continue
      results.push({
        chunk_id: chunk.id,
        content: chunk.content,
        score,
        score_kind: scoreKind,
        kb_name: baseNames.get(k(chunk.kbId)) ?? chunk.kbId,
        kb_id: chunk.kbId,
        file_name: chunk.fileId,
      })
    }
    return results
  }

  /** Retrieval-debug helper + pre-step renderer: search and render the bounded injection context. */
  async buildContext(query: unknown, options: unknown): Promise<{ text: string; bytes: number; truncated: boolean; sources: SearchResult[] }> {
    const results = await this.search(query, options)
    const o = options !== null && typeof options === 'object' && !Array.isArray(options) ? (options as Record<string, any>) : {}
    const maxBytes = typeof o.maxBytes === 'number' && Number.isFinite(o.maxBytes) ? Math.min(o.maxBytes, KNOWLEDGE_INJECTION_MAX_BYTES) : KNOWLEDGE_INJECTION_MAX_BYTES
    const rendered = renderKnowledgeContext(results, maxBytes)
    const byId = new Map(results.map((r) => [r.chunk_id, r]))
    const sources = rendered.chunkIds.map((id) => byId.get(id)).filter((r): r is SearchResult => r !== undefined)
    return { text: rendered.text, bytes: rendered.bytes, truncated: rendered.truncated, sources }
  }

  async stats(): Promise<Record<string, unknown>> {
    const domain = await this.ensureDomain()
    const chunks = [...domain.table('chunks').entries()].map(([, c]) => c)
    const byProvider: Record<string, number> = {}
    let embedded = 0
    for (const chunk of chunks) {
      if (chunk.embedding === undefined || chunk.embedding === null) continue
      embedded += 1
      const provider = effectiveEmbeddingProvider(chunk.embedding)
      byProvider[provider] = (byProvider[provider] ?? 0) + 1
    }
    return {
      bases: domain.table('bases').size,
      documents: domain.table('documents').size,
      chunks: chunks.length,
      embeddedChunks: embedded,
      chunksByProvider: byProvider,
    }
  }

  // ── session knowledge mounts + agent/pre-step injection ─────────────────────────────────────

  /** Storage root of the storage-json backend (`$DSH_HOME/data`; never the real user `~/.dsh`). */
  private storageRoot(): string | undefined {
    try {
      const env = process.env.DSH_HOME
      if (typeof env === 'string' && env.trim() !== '') return path.join(path.resolve(env), 'data')
      const root = dshHomePath('data')
      // defensive: without an explicit DSH_HOME never read the real user profile (~/.dsh)
      if (path.resolve(root).toLowerCase().startsWith(path.resolve(os.homedir(), '.dsh').toLowerCase())) return undefined
      return root
    } catch {
      return undefined
    }
  }

  /**
   * Knowledge bases mounted on a session (`mychat_chat.conv_kb`, key k(sessionId), `{kbIds:[...]}`) — old
   * `conv_kb:<convId>` behaviour. Read through the already-open `mychat_chat` domain when another plugin
   * owns it, else straight from the storage-json per-record document (read-only; atomic file replaces).
   */
  async readConvKbIds(sessionId: string): Promise<string[]> {
    if (typeof sessionId !== 'string' || sessionId === '') return []
    const key = convKbKey(sessionId)
    try {
      const sd = this.ctxService('storageDomain')
      const open = sd && typeof sd.get === 'function' ? sd.get('mychat_chat') : undefined
      if (open && typeof open.table === 'function') {
        const record = open.table('conv_kb').get(key)
        if (record !== undefined && record !== null) return cleanIds(record.kbIds)
        return []
      }
    } catch {
      /* fall through to the document read */
    }
    try {
      const root = this.storageRoot()
      if (root === undefined) return []
      const file = path.join(root, 'mychat_chat', 'conv_kb', `${key}.json`)
      const doc = JSON.parse(readFileSync(file, 'utf8'))
      if (doc !== null && typeof doc === 'object' && typeof doc.version === 'number' && doc.record !== null && typeof doc.record === 'object') {
        return cleanIds(doc.record.kbIds)
      }
    } catch {
      /* absent mount */
    }
    return []
  }

  /**
   * `agent/pre-step` waterfall listener body. On a step that claims a real user message, look up the
   * session's mounted KBs, run the hybrid search and append one context message (source kind
   * `knowledge`, ≤ 8 KiB) when passages are found; record the injection as an ignorable
   * `plugin:mychat/message-meta` record carrying `injections`. Never rejects or throws into the turn.
   */
  async handlePreStep(payload: any, next: () => Promise<any>): Promise<any> {
    const decision = await next()
    try {
      if (decision === null || typeof decision !== 'object' || decision.kind === 'reject') return decision
      const agent = payload?.agent
      const session = agent?.session
      const sessionId = typeof session?.id === 'string' ? session.id : undefined
      const query = extractUserQuery(payload?.messages)
      if (sessionId === undefined || query === undefined) return decision
      const kbIds = await this.readConvKbIds(sessionId)
      if (kbIds.length === 0) return decision
      let results: SearchResult[]
      try {
        results = await this.search(query, { kbIds, mode: 'hybrid', topK: PRE_STEP_TOP_K })
      } catch (error) {
        this.warn(`pre-step search failed for session ${sessionId}: ${String((error as Error)?.message ?? error)}`)
        return decision
      }
      if (results.length === 0) return decision
      const rendered = renderKnowledgeContext(results, KNOWLEDGE_INJECTION_MAX_BYTES)
      if (rendered.text === '' || rendered.chunkIds.length === 0) return decision
      const messageInput = {
        content: [{ type: 'text', text: rendered.text }],
        source: {
          kind: INJECTION_SOURCE_KIND,
          form: 'snapshot',
          sections: [{ name: INJECTION_SECTION_NAME, text: rendered.text }],
        },
      }
      let message: any
      try {
        const llm = await loadRuntimeModule(LLM_MODULE)
        message = llm.createUserMessage(messageInput)
      } catch {
        message = { id: randomUUID(), role: 'user', ...messageInput }
      }
      try {
        const store = await loadRuntimeModule(SESSION_STORE_MODULE)
        const record = buildInjectionRecord({
          sessionId,
          turn: payload?.turn,
          step: payload?.step,
          injections: [
            {
              type: 'knowledge',
              kbIds,
              chunkIds: rendered.chunkIds,
              mode: 'hybrid',
              bytes: rendered.bytes,
              truncated: rendered.truncated,
            },
          ],
        })
        store.appendPluginRecord(session, INJECTION_RECORD_TYPE, record)
      } catch (error) {
        this.warn(`injection record skipped: ${String((error as Error)?.message ?? error)}`)
      }
      const admitted = Array.isArray(decision.messages) ? decision.messages : []
      return { ...decision, messages: [...admitted, message] }
    } catch (error) {
      this.warn(`pre-step injection failed: ${String((error as Error)?.message ?? error)}`)
      return decision
    }
  }
}
