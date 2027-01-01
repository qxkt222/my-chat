/**
 * @mychat/kernel-memory — `memory` Remote namespace (00-FREEZE §5.2 #13; owner W5-C).
 *
 * Owns the `mychat_memory` storage domain (per-record, `memories` table + global, 02 §4.6) and is
 * its only runtime writer. Surfaces:
 *   - Unicode RPCs on ns `memory`: CRUD (`list/get/save/create/delete`), vector + tag retrieval
 *     (`search/tags`), embedding self-heal (`reembed`). Embeddings are the legacy 256-dim
 *     `keyword` vectors (f32 LE base64); migrated memories keep theirs verbatim.
 *   - Agent tools `memory_search` / `memory_write`, registered on `ctx.tools` (global scope, so
 *     `mychat-work` / `mychat-code` — which select the global native root — see them; the
 *     narrative presets that pin `tool-registry-native allow: []` do not).
 *   - `agent/pre-step` injection (FR-AGENT-3): when a step claims human-authored user messages,
 *     the enabled memories most relevant to that text are appended as one snapshot user message
 *     (`source.kind = 'mychat-memory'`), hard-capped at 8KB UTF-8 per call. Injection failures
 *     never block the step.
 *
 * Nothing here logs memory content or touches the filesystem directly; persistence goes through
 * `ctx.storageDomain` only. All Remote methods use plain identifier parameters (SRC-mode wire
 * names are the parameter names).
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { markRemoteMethods } from './remote-marker'
import { memoryDomainSpec, recordKey } from './spec'
import {
  DEFAULT_INJECT_MAX_BYTES,
  DEFAULT_INJECT_TOP_K,
  EMBED_DIM,
  PACKAGE,
  buildInjectionText,
  decodeEmbedding,
  encodeEmbedding,
  extractUserText,
  keywordEmbed,
  normalizeMemoryInput,
  normalizeTags,
  scoreMemories,
  sortByUpdatedDesc,
  toView,
} from './core'
import type { InjectionText, MemoryRecord, ScoredMemory } from './core'

/** Presets whose sessions never receive automatic memory injection (lite chat / diagnostics). */
const DEFAULT_SKIP_PRESETS = ['chat', 'minimal']

/** Structured business failure (the gateway preserves `RemoteError.code` on the wire). */
function remoteError(code: string, message: string, details: Record<string, unknown> = {}): RemoteError {
  return new RemoteError(code, message, details as any)
}

function isRemoteFailure(error: unknown): error is RemoteError {
  const candidate = error as any
  return candidate !== null && typeof candidate === 'object' && candidate.isDSHRemoteError === true && typeof candidate.code === 'string'
}

function wrapFailure(code: string, error: unknown): RemoteError {
  if (isRemoteFailure(error)) return error
  const message = error instanceof Error ? error.message : String(error)
  return remoteError(code, message)
}

interface InjectionConfig {
  enabled: boolean
  topK: number
  maxBytes: number
  skipPresets: Set<string>
}

export class MemoryKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain', 'tools']
  private domainPromise: Promise<any> | null = null
  private ownedDomain: any = null
  private readonly injectConfig: InjectionConfig
  private readonly now: () => string

  constructor(ctx: Context, config: any = {}) {
    super(ctx, 'memory')
    const inject = config && typeof config === 'object' && config.inject && typeof config.inject === 'object' ? config.inject : {}
    const topK = Number.isFinite(inject.topK) ? Math.trunc(inject.topK) : DEFAULT_INJECT_TOP_K
    const maxBytes = Number.isFinite(inject.maxBytes) ? Math.trunc(inject.maxBytes) : DEFAULT_INJECT_MAX_BYTES
    const skip = Array.isArray(inject.skipPresets) ? inject.skipPresets.filter((p: unknown) => typeof p === 'string') : DEFAULT_SKIP_PRESETS
    this.injectConfig = {
      enabled: inject.enabled !== false,
      topK: Math.min(Math.max(topK, 1), 20),
      maxBytes: Math.min(Math.max(maxBytes, 256), DEFAULT_INJECT_MAX_BYTES),
      skipPresets: new Set(skip),
    }
    this.now = typeof config?.now === 'function' ? config.now : () => new Date().toISOString()
  }

  async [Service.init]() {
    const ctx: any = this.ctx
    // Warm the domain at boot (non-fatal: a corrupt store surfaces per RPC instead of killing the kernel).
    try {
      await this.openDomain()
    } catch (error) {
      ctx.logger?.warn?.(`kernel-memory: mychat_memory domain did not open at boot: ${errorMessage(error)}`)
    }
    if (ctx.tools && typeof ctx.tools.register === 'function') {
      try {
        this.registerTools(ctx)
      } catch (error) {
        ctx.logger?.warn?.(`kernel-memory: tool registration failed: ${errorMessage(error)}`)
      }
    }
    ctx.on('agent/pre-step', (payload: any, next: any) => this.onPreStep(payload, next), { prepend: true })
  }

  // ── domain plumbing ──────────────────────────────────────────────────────────────────────────

  private openDomain(): Promise<any> {
    if (this.domainPromise) return this.domainPromise
    const ctx: any = this.ctx
    const pending = (async () => {
      const facility = ctx.storageDomain
      if (!facility || typeof facility.open !== 'function') throw remoteError('memory/store-unavailable', 'mychat_memory storage is unavailable')
      const existing = typeof facility.get === 'function' ? facility.get('mychat_memory') : undefined
      if (existing) return existing
      const domain = await facility.open(memoryDomainSpec)
      this.ownedDomain = domain
      try {
        ctx.effect(
          () => async () => {
            try {
              await domain.close()
            } catch {
              /* best effort on teardown */
            }
          },
          'kernel-memory.domainClose',
        )
      } catch {
        /* effect registration is best-effort outside a live fiber */
      }
      return domain
    })()
    this.domainPromise = pending
    pending.catch(() => {
      if (this.domainPromise === pending) this.domainPromise = null
    })
    return pending
  }

  private async table(): Promise<any> {
    const domain = await this.openDomain()
    return domain.table('memories')
  }

  private records(table: any): MemoryRecord[] {
    const out: MemoryRecord[] = []
    for (const [, value] of table.entries()) out.push(value as MemoryRecord)
    return out
  }

  /** Resolve the stored key for an id (usually `recordKey(id)`; legacy rows may sit under another key). */
  private findKey(table: any, id: string): string | null {
    const direct = recordKey(id)
    if (table.get(direct) !== undefined) return direct
    for (const [key, value] of table.entries()) {
      if ((value as MemoryRecord)?.id === id) return key
    }
    return null
  }

  // ── Remote: ns `memory` ──────────────────────────────────────────────────────────────────────

  /** Liveness probe (W3 S1 contract). */
  ping() {
    return { pong: true, namespace: 'memory', package: PACKAGE, stub: false }
  }

  async list() {
    try {
      const table = await this.table()
      const sorted = sortByUpdatedDesc(this.records(table))
      return { memories: sorted.map(toView), total: sorted.length }
    } catch (error) {
      throw wrapFailure('memory/list-failed', error)
    }
  }

  async get(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('memory/invalid-argument', 'id must be a non-empty string')
    try {
      const table = await this.table()
      const key = this.findKey(table, id)
      const record = key === null ? undefined : (table.get(key) as MemoryRecord | undefined)
      return { memory: record ? toView(record) : null }
    } catch (error) {
      throw wrapFailure('memory/get-failed', error)
    }
  }

  /**
   * Create or update one memory. `memory` = `{id?, content, tags?, enabled?, weight?, createdAt?}`.
   * The keyword embedding is always recomputed from `content` (legacy `mem_save` behaviour).
   */
  async save(memory: any) {
    try {
      if (!memory || typeof memory !== 'object' || Array.isArray(memory)) throw remoteError('memory/invalid-argument', 'memory must be an object')
      const table = await this.table()
      const rawId = typeof memory.id === 'string' && memory.id.trim() !== '' ? memory.id.trim() : null
      const existingKey = rawId === null ? null : this.findKey(table, rawId)
      const existing = existingKey === null ? undefined : (table.get(existingKey) as MemoryRecord | undefined)
      let normalized: MemoryRecord
      try {
        normalized = normalizeMemoryInput({ ...memory, id: rawId ?? undefined }, existing ?? null, this.now())
      } catch (error) {
        throw remoteError('memory/invalid-argument', errorMessage(error))
      }
      const key = recordKey(normalized.id)
      const merged: Record<string, unknown> = existing ? { ...(existing as any), ...normalized } : { ...normalized }
      // A successful tag normalisation supersedes the legacy raw tags text.
      if (existing && typeof (existing as any).tagsRaw === 'string' && Array.isArray(normalized.tags)) delete merged.tagsRaw
      await table.put(key, merged)
      if (existingKey !== null && existingKey !== key) await table.delete(existingKey)
      return { memory: toView(merged as unknown as MemoryRecord), created: existing === undefined }
    } catch (error) {
      throw wrapFailure('memory/save-failed', error)
    }
  }

  /** Convenience create used by simple callers: `create(content, tags)`. */
  async create(content: string, tags: any) {
    return this.save({ content, tags: tags === undefined || tags === null ? [] : tags })
  }

  async delete(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('memory/invalid-argument', 'id must be a non-empty string')
    try {
      const table = await this.table()
      const key = this.findKey(table, id)
      if (key === null) return { deleted: false }
      const removed = await table.delete(key)
      return { deleted: removed !== false }
    } catch (error) {
      throw wrapFailure('memory/delete-failed', error)
    }
  }

  /**
   * Vector + tag retrieval (legacy `mem_search` scoring):
   * `search(query, options)` with `options = {topK?, tags?: string[], includeDisabled?: boolean}`.
   */
  async search(query: string, options: any) {
    if (typeof query !== 'string' || query.trim() === '') throw remoteError('memory/invalid-argument', 'query must be a non-empty string')
    try {
      const table = await this.table()
      const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
      const tags = normalizeTags(opts.tags)
      const topK = Number.isFinite(opts.topK) ? Math.trunc(opts.topK) : undefined
      const ordered = sortByUpdatedDesc(this.records(table))
      const results = scoreMemories(ordered, keywordEmbed(query), { topK: topK ?? undefined, tags, includeDisabled: opts.includeDisabled === true })
      return { query, results, total: results.length }
    } catch (error) {
      throw wrapFailure('memory/search-failed', error)
    }
  }

  /** Tag union with counts across all memories (enabled or not), most frequent first. */
  async tags() {
    try {
      const table = await this.table()
      const counts = new Map<string, number>()
      for (const record of this.records(table)) {
        for (const tag of Array.isArray(record.tags) ? record.tags : []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
      const list = [...counts.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
      return { tags: list }
    } catch (error) {
      throw wrapFailure('memory/tags-failed', error)
    }
  }

  /** Recompute keyword embeddings for records whose embedding is missing or not a 256-dim keyword vector. */
  async reembed() {
    try {
      const table = await this.table()
      let updated = 0
      let total = 0
      for (const [key, value] of [...table.entries()]) {
        total += 1
        const record = value as MemoryRecord
        const decoded = decodeEmbedding(record.embedding)
        const current = record.embedding
        const ok = decoded !== null && current?.provider === 'keyword' && current?.dim === EMBED_DIM && decoded.length === EMBED_DIM
        if (ok) continue
        const next = { ...(record as any), embedding: encodeEmbedding(keywordEmbed(record.content ?? ''), 'keyword') }
        await table.put(key, next)
        updated += 1
      }
      return { total, updated, skipped: total - updated }
    } catch (error) {
      throw wrapFailure('memory/reembed-failed', error)
    }
  }

  // ── agent tools ──────────────────────────────────────────────────────────────────────────────

  private registerTools(ctx: any): void {
    const searchTool = defineTool({
      name: 'memory_search',
      host: 'independent',
      description:
        "Search the user's long-term memories (enabled entries) by meaning and tags. Returns the most relevant memories with a relevance score. Use before answering when the user refers to earlier preferences, facts or history.",
      parameters: {
        query: { type: 'string', required: true, description: 'What to look for (natural language).' },
        topK: { type: 'integer', description: 'Maximum number of memories to return (default 5, max 50).' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tag filter: keep memories carrying at least one of these tags.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            results: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string', required: true },
                  content: { type: 'string', required: true },
                  tags: { type: 'array', required: true, items: { type: 'string' } },
                  score: { type: 'number', required: true },
                  weight: { type: 'number', required: true },
                },
              },
            },
            count: { type: 'integer', required: true },
          },
        },
        render: (_args: any, value: any) => [
          {
            type: 'text',
            text:
              value.count === 0
                ? 'No matching memories.'
                : value.results
                    .map((r: any) => `- [${r.id}] ${r.content}${r.tags.length ? ` (tags: ${r.tags.join(', ')})` : ''} — score ${Number(r.score).toFixed(3)}`)
                    .join('\n'),
          },
        ],
      },
      execute: async (args: any) => {
        const results = await this.toolSearch(args?.query, args?.topK, args?.tags)
        return { results, count: results.length }
      },
      presentCall: (args: any) => ({ card: 'generic', title: 'Search memory', kind: 'other', rawInput: args?.query }),
    })

    const writeTool = defineTool({
      name: 'memory_write',
      host: 'independent',
      description: "Save one durable fact, preference or commitment to the user's long-term memory so later conversations can recall it. Keep each memory short and self-contained; add tags for grouping.",
      parameters: {
        content: { type: 'string', required: true, description: 'The memory text (one self-contained fact).' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags (e.g. 偏好, 工作).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true },
            content: { type: 'string', required: true },
            tags: { type: 'array', required: true, items: { type: 'string' } },
            createdAt: { type: 'string', required: true },
            updatedAt: { type: 'string', required: true },
            weight: { type: 'number', required: true },
          },
        },
        render: (_args: any, value: any) => [{ type: 'text', text: `Saved memory ${value.id}: ${value.content}` }],
      },
      execute: async (args: any) => {
        const saved = await this.save({ content: args?.content, tags: Array.isArray(args?.tags) ? args.tags : [] })
        const view = saved.memory
        return { id: view.id, content: view.content, tags: view.tags, createdAt: view.createdAt, updatedAt: view.updatedAt, weight: view.weight }
      },
      presentCall: (args: any) => ({ card: 'generic', title: 'Save memory', kind: 'other', rawInput: args?.content }),
    })

    ctx.tools.register(searchTool)
    ctx.tools.register(writeTool)
  }

  private async toolSearch(query: unknown, topKRaw: unknown, tagsRaw: unknown): Promise<Array<{ id: string; content: string; tags: string[]; score: number; weight: number }>> {
    if (typeof query !== 'string' || query.trim() === '') throw new Error('memory_search: query must be a non-empty string')
    const topKRawNum = Number.isFinite(topKRaw as number) ? Math.trunc(topKRaw as number) : DEFAULT_INJECT_TOP_K
    const topK = Math.min(Math.max(topKRawNum, 1), 50)
    const tags = normalizeTags(tagsRaw)
    const table = await this.table()
    const ordered = sortByUpdatedDesc(this.records(table))
    const scored: ScoredMemory[] = scoreMemories(ordered, keywordEmbed(query), { topK, tags })
    return scored.map(r => ({ id: r.id, content: r.content, tags: r.tags, score: r.score, weight: r.weight }))
  }

  // ── pre-step injection (FR-AGENT-3, ≤8KB) ────────────────────────────────────────────────────

  /**
   * Waterfall listener: appends one memory snapshot user message when the step claims human
   * prompts. Never mutates the decision on failure and never throws.
   */
  async onPreStep(payload: any, next: () => Promise<any>): Promise<any> {
    const decision = await next()
    try {
      if (!this.injectConfig.enabled) return decision
      if (!decision || decision.kind === 'reject') return decision
      if (payload?.signal?.aborted) return decision
      const preset = payload?.agent?.session?.header?.agentPreset
      if (typeof preset === 'string' && this.injectConfig.skipPresets.has(preset)) return decision
      const query = extractUserText(decision.messages)
      if (query === '') return decision
      const injection = await this.composeInjection(query)
      if (injection === null) return decision
      const message = createUserMessage({
        content: [{ type: 'text', text: injection.text }],
        source: {
          kind: 'mychat-memory',
          form: 'snapshot',
          sections: [{ name: 'mychat-memory', text: injection.text }],
          memoryIds: injection.ids,
          bytes: injection.bytes,
        } as any,
      })
      return { ...decision, messages: [...decision.messages, message] }
    } catch (error) {
      const ctx: any = this.ctx
      ctx.logger?.warn?.(`kernel-memory: pre-step injection skipped: ${errorMessage(error)}`)
      return decision
    }
  }

  /** Build the injection block for a query text (exposed for tests and previews). */
  async composeInjection(query: string): Promise<InjectionText | null> {
    const table = await this.table()
    const ordered = sortByUpdatedDesc(this.records(table))
    const scored = scoreMemories(ordered, keywordEmbed(query), { topK: this.injectConfig.topK })
    if (scored.length === 0) return null
    return buildInjectionText(scored, this.injectConfig.maxBytes)
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'list', invocation: { kind: 'direct' } },
      { method: 'get', invocation: { kind: 'direct' } },
      { method: 'save', invocation: { kind: 'direct' } },
      { method: 'create', invocation: { kind: 'direct' } },
      { method: 'delete', invocation: { kind: 'direct' } },
      { method: 'search', invocation: { kind: 'direct' } },
      { method: 'tags', invocation: { kind: 'direct' } },
      { method: 'reembed', invocation: { kind: 'direct' } },
    ])
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default MemoryKernel

// Pure core surface re-exported for unit tests and diagnostics (not part of the Remote contract).
export * from './core'
