/**
 * @mychat/kernel-knowledge — `knowledge` Remote namespace + `knowledge_search` tool + `agent/pre-step`
 * knowledge injection (00-FREEZE R9 / C7 / FR-AGENT-3, 02 §9; owner W5-B).
 *
 * Storage: the `mychat_knowledge` domain (bases / documents / chunks, per-record) owned by this package,
 * original bytes via `ctx.attachments.saveFile`, embeddings `{encoding:'f32le-b64', dim, provider, data}`.
 * Wire parameters are plain identifiers (SRC mode); `options` objects are optional (src-json args accept
 * missing fields). Every thrown error is a `RemoteError` with a `knowledge/*` code or the original one.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { KnowledgeCore, KnowledgeError, PACKAGE } from './core'
import { keywordEmbed as computeKeywordEmbed, KEYWORD_EMBEDDING_DIM } from './embed'
import { createKnowledgeSearchTool, KNOWLEDGE_SEARCH_TOOL_NAME } from './tool'

function toRemoteError(error: unknown, fallbackCode: string, fallbackMessage: string): RemoteError {
  if (error !== null && typeof error === 'object' && (error as { isDSHRemoteError?: unknown }).isDSHRemoteError === true) return error as RemoteError
  const rawCode = (error as { code?: unknown } | null | undefined)?.code
  const code = error instanceof KnowledgeError ? error.code : typeof rawCode === 'string' && rawCode.includes('/') ? rawCode : fallbackCode
  const message = error instanceof Error ? error.message : String(error ?? '')
  return new RemoteError(code, message.length > 0 ? message : fallbackMessage)
}

export class KnowledgeKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core: KnowledgeCore | undefined
  /** True once `knowledge_search` is registered on the root ctx.tools (reported by ping for diagnostics). */
  private toolRegistered = false

  constructor(ctx: Context) {
    super(ctx, 'knowledge')
  }

  /** The core exists from construction so Remote methods never race on [Service.init]. */
  private get c(): KnowledgeCore {
    if (this.core === undefined) this.core = new KnowledgeCore(this.ctx as any)
    return this.core
  }

  async [Service.init](): Promise<void> {
    const ctx = this.ctx as any
    this.c
    ctx.effect(
      () => async () => {
        await this.c.dispose()
      },
      'kernel-knowledge.dispose'
    )
    // agent/pre-step: root-context listeners are untagged, so they observe every agent's waterfall.
    try {
      ctx.on('agent/pre-step', (payload: any, next: () => Promise<any>) => this.c.handlePreStep(payload, next))
    } catch (error) {
      ctx.logger?.warn?.(`kernel-knowledge: cannot listen on agent/pre-step: ${String((error as Error)?.message ?? error)}`)
    }
    // knowledge_search tool: registered on the root tool registry once ctx.tools is available.
    try {
      ctx.inject(['tools'], (toolCtx: any) => {
        try {
          const dispose = toolCtx.tools.register(createKnowledgeSearchTool({ search: (query, options) => this.c.search(query, options) }))
          this.toolRegistered = true
          toolCtx.effect(
            () => () => {
              this.toolRegistered = false
              try {
                if (typeof dispose === 'function') dispose()
              } catch {
                /* best effort */
              }
            },
            `kernel-knowledge.${KNOWLEDGE_SEARCH_TOOL_NAME}.dispose`
          )
        } catch (error) {
          toolCtx.logger?.warn?.(`kernel-knowledge: cannot register ${KNOWLEDGE_SEARCH_TOOL_NAME}: ${String((error as Error)?.message ?? error)}`)
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`kernel-knowledge: tools service injection failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  /**
   * Liveness probe (W3 S1 probe contract: `{pong, namespace, package}`). `stub:false` + `implemented:true`
   * mark the real W5-B implementation (the W3 stub returned `stub:true`). NOTE: kernel-tests/w3-smoke.test.mjs
   * S1 still asserts `stub === true` on all 28 namespaces — shared-file request for the wave owner: accept
   * `stub === false` for implemented namespaces (W5-A/C/D return `stub:false` too).
   */
  ping() {
    return { pong: true, namespace: 'knowledge', package: PACKAGE, stub: false, implemented: true, tool: this.toolRegistered ? KNOWLEDGE_SEARCH_TOOL_NAME : null }
  }

  /** Deterministic keyword embedding (256 dim, v0.5.0 `rag/embedder.rs` parity): `{dim, provider, vector:number[]}`. */
  keywordEmbed(text: unknown) {
    try {
      if (typeof text !== 'string') throw new KnowledgeError('knowledge/invalid-argument', 'text must be a string')
      const vector = computeKeywordEmbed(text)
      return { dim: KEYWORD_EMBEDDING_DIM, provider: 'keyword', vector: Array.from(vector) }
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.keywordEmbed failed')
    }
  }

  /** Hybrid / keyword / vector search: `search(query, {kbIds?, mode?, topK?, provider?, embed?}) → SearchResult[]`. */
  async search(query: unknown, options?: unknown) {
    try {
      return await this.c.search(query, options)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.search failed')
    }
  }

  /** Search + render the bounded (≤8 KiB) injection context: `{text, bytes, truncated, sources}`. */
  async buildContext(query: unknown, options?: unknown) {
    try {
      return await this.c.buildContext(query, options)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.buildContext failed')
    }
  }

  async listBases() {
    try {
      return await this.c.listBases()
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.listBases failed')
    }
  }

  async getBase(kbId?: unknown) {
    try {
      return await this.c.getBase(kbId)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.getBase failed')
    }
  }

  async createBase(input?: unknown) {
    try {
      return await this.c.createBase(input)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.createBase failed')
    }
  }

  async updateBase(kbId?: unknown, patch?: unknown) {
    try {
      return await this.c.updateBase(kbId, patch)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.updateBase failed')
    }
  }

  async deleteBase(kbId?: unknown) {
    try {
      return await this.c.deleteBase(kbId)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.deleteBase failed')
    }
  }

  async listDocuments(kbId?: unknown) {
    try {
      return await this.c.listDocuments(kbId)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.listDocuments failed')
    }
  }

  async getDocument(docId?: unknown) {
    try {
      return await this.c.getDocument(docId)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.getDocument failed')
    }
  }

  async listChunks(kbId?: unknown, fileId?: unknown) {
    try {
      return await this.c.listChunks(kbId, fileId)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.listChunks failed')
    }
  }

  /** Chunk + embed + store a document (replaces the document's chunks): `indexDocument(kbId, fileId, content, {chunkSize?, overlap?, provider?, embed?})`. */
  async indexDocument(kbId?: unknown, fileId?: unknown, content?: unknown, options?: unknown) {
    try {
      return await this.c.indexDocument(kbId, fileId, content, options)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.indexDocument failed')
    }
  }

  async deleteDocument(kbId?: unknown, fileId?: unknown) {
    try {
      return await this.c.deleteDocument(kbId, fileId)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.deleteDocument failed')
    }
  }

  /** Recompute keyword-space embeddings with the TS port (tail-difference fallback, 02 §9.5). */
  async reembedKeyword(kbId?: unknown) {
    try {
      return await this.c.reembedKeyword(kbId)
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.reembedKeyword failed')
    }
  }

  async stats() {
    try {
      return await this.c.stats()
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.stats failed')
    }
  }

  /** Knowledge bases mounted on a session (`mychat_chat.conv_kb`), read-only. */
  async sessionKnowledge(sessionId?: unknown) {
    try {
      if (typeof sessionId !== 'string' || sessionId.trim() === '') throw new KnowledgeError('knowledge/invalid-argument', 'sessionId must be a non-empty string')
      const kbIds = await this.c.readConvKbIds(sessionId.trim())
      return { sessionId: sessionId.trim(), kbIds }
    } catch (error) {
      throw toRemoteError(error, 'knowledge/internal', 'knowledge.sessionKnowledge failed')
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'keywordEmbed', invocation: { kind: 'direct' } },
      { method: 'search', invocation: { kind: 'direct' } },
      { method: 'buildContext', invocation: { kind: 'direct' } },
      { method: 'listBases', invocation: { kind: 'direct' } },
      { method: 'getBase', invocation: { kind: 'direct' } },
      { method: 'createBase', invocation: { kind: 'direct' } },
      { method: 'updateBase', invocation: { kind: 'direct' } },
      { method: 'deleteBase', invocation: { kind: 'direct' } },
      { method: 'listDocuments', invocation: { kind: 'direct' } },
      { method: 'getDocument', invocation: { kind: 'direct' } },
      { method: 'listChunks', invocation: { kind: 'direct' } },
      { method: 'indexDocument', invocation: { kind: 'direct' } },
      { method: 'deleteDocument', invocation: { kind: 'direct' } },
      { method: 'reembedKeyword', invocation: { kind: 'direct' } },
      { method: 'stats', invocation: { kind: 'direct' } },
      { method: 'sessionKnowledge', invocation: { kind: 'direct' } },
    ])
  }
}

export default KnowledgeKernel
export { KnowledgeCore, KnowledgeError }
