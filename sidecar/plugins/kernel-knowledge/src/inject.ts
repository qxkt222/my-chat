/**
 * `agent/pre-step` knowledge injection (00-FREEZE FR-AGENT-3, 02 §9.4): renders the retrieved chunks into a
 * bounded context message (≤ 8 KiB UTF-8 per injection), aligned with the old v0.5.0 `conv_kb` behaviour
 * (mounted KBs are searched on every user send and the passages are prepended to the turn context).
 */
import type { SearchResult } from './engine'

/** Hard cap for one injected knowledge context, in UTF-8 bytes (FR-AGENT-3: 所有注入内容 ≤8KB/次). */
export const KNOWLEDGE_INJECTION_MAX_BYTES = 8192
/** `source.kind` of the injected context message (time-context uses its own kind the same way). */
export const INJECTION_SOURCE_KIND = 'knowledge'
/** Section name inside `source.sections`. */
export const INJECTION_SECTION_NAME = 'knowledge'
/**
 * Live-session injection record type. DSH only admits out-of-tree ignorable events through
 * `appendPluginRecord(session, 'plugin:<segments>', data)` (dsh-session-store: PLUGIN_RECORD_TYPE), so the
 * live record lives in the `plugin:` namespace carrying the frozen `mychat/message-meta` payload with the
 * optional `injections` field. Imported/migrated logs keep using the raw `mychat/message-meta` event type.
 */
export const INJECTION_RECORD_TYPE = 'plugin:mychat/message-meta'

const HEADER = '【知识库检索结果】以下资料来自用户挂载的知识库，按相关度排序。请优先依据这些资料回答；资料不足或与问题无关时请如实说明。\n'
const TRUNCATION_MARK = '\n…（资料过长，已截断）'
const MIN_PARTIAL_CONTENT_BYTES = 64

/** UTF-8 byte length of a string. */
export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/** Truncate a string to at most `maxBytes` UTF-8 bytes without splitting a code point. */
export function truncateUtf8(text: string, maxBytes: number): { text: string; bytes: number; truncated: boolean } {
  if (maxBytes <= 0) return { text: '', bytes: 0, truncated: text.length > 0 }
  if (utf8ByteLength(text) <= maxBytes) return { text, bytes: utf8ByteLength(text), truncated: false }
  let out = ''
  let used = 0
  for (const ch of text) {
    const size = utf8ByteLength(ch)
    if (used + size > maxBytes) break
    out += ch
    used += size
  }
  return { text: out, bytes: used, truncated: true }
}

export interface RenderedKnowledgeContext {
  text: string
  bytes: number
  truncated: boolean
  /** Chunk ids that made it into the rendered text (in order). */
  chunkIds: string[]
}

function formatScore(score: number): string {
  return Number.isFinite(score) ? score.toFixed(3) : '0.000'
}

function entryHead(index: number, hit: SearchResult): string {
  return `\n[资料 ${index}] 知识库：${hit.kb_name} ｜ 文件：${hit.file_name} ｜ 相关度：${formatScore(hit.score)}\n`
}

/**
 * Render hits into the bounded injection text. Always ≤ maxBytes (default 8192) UTF-8 bytes; a hit that
 * does not fit completely has its content truncated to the remaining room (with a truncation marker);
 * hits after that are dropped. Never splits a multi-byte character.
 */
export function renderKnowledgeContext(hits: readonly SearchResult[], maxBytes: number = KNOWLEDGE_INJECTION_MAX_BYTES): RenderedKnowledgeContext {
  const limit = Math.max(0, Math.trunc(maxBytes))
  if (hits.length === 0 || limit === 0) return { text: '', bytes: 0, truncated: false, chunkIds: [] }
  const headerFit = truncateUtf8(HEADER, limit)
  let text = headerFit.text
  let bytes = headerFit.bytes
  let truncated = headerFit.truncated
  const chunkIds: string[] = []
  for (let i = 0; i < hits.length; i += 1) {
    if (truncated) break
    const hit = hits[i]!
    const head = entryHead(i + 1, hit)
    const headBytes = utf8ByteLength(head)
    const remaining = limit - bytes
    if (headBytes >= remaining) {
      truncated = true
      break
    }
    const full = `${head}${hit.content}\n`
    const fullBytes = utf8ByteLength(full)
    if (fullBytes <= remaining) {
      text += full
      bytes += fullBytes
      chunkIds.push(hit.chunk_id)
      continue
    }
    // Partial fit: reserve room for the truncation marker, keep what fits of the content.
    const markBytes = utf8ByteLength(TRUNCATION_MARK)
    const room = remaining - headBytes - markBytes
    if (room >= MIN_PARTIAL_CONTENT_BYTES) {
      const part = truncateUtf8(hit.content, room)
      const piece = `${head}${part.text}${TRUNCATION_MARK}`
      text += piece
      bytes += utf8ByteLength(piece)
      chunkIds.push(hit.chunk_id)
    }
    truncated = true
    break
  }
  return { text, bytes, truncated, chunkIds }
}

/** Extract text from a message content array/string. */
function messageText(message: any): string {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * The query for the pre-step retrieval: the text of the newest real user message among the claimed
 * messages (`role:'user'` and `source.kind:'user'` — injected context snapshots and command/notice
 * messages are ignored). Empty/whitespace-only text yields undefined (skip injection).
 */
export function extractUserQuery(messages: readonly any[] | undefined | null): string | undefined {
  if (!Array.isArray(messages)) return undefined
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    if (message?.source?.kind !== 'user') continue
    const text = messageText(message).trim()
    if (text !== '') return text
    return undefined
  }
  return undefined
}

export interface InjectionRecordItem {
  type: 'knowledge'
  kbIds: string[]
  chunkIds: string[]
  mode: string
  bytes: number
  truncated: boolean
}

/**
 * Payload of the live injection record (`plugin:mychat/message-meta`): the frozen `mychat/message-meta`
 * v1 envelope plus the optional `injections` list (FR-AGENT-3), `kind:'injections'` marking a live
 * injection record (migrated per-message metas carry kind work|tavern|sim and never injections).
 */
export function buildInjectionRecord(input: {
  sessionId?: string
  turn?: number
  step?: number
  injections: InjectionRecordItem[]
}): Record<string, unknown> {
  return {
    v: 1,
    kind: 'injections',
    ...(typeof input.sessionId === 'string' && input.sessionId !== '' ? { sessionId: input.sessionId } : {}),
    ...(typeof input.turn === 'number' ? { turn: input.turn } : {}),
    ...(typeof input.step === 'number' ? { step: input.step } : {}),
    injections: input.injections,
  }
}
