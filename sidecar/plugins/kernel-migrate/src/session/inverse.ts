/**
 * Inverse session conversion `toLegacy` — the single inverse of ./build.ts (02 §5.4, C4); node 0 rule: a
 * system/message at turn 1 step 1 with mychat/message-meta{legacyRole:'system'} is a legacy system message, else conv.system_prompt.
 */
import { cloneJson, isoFromMs } from '../util'
import { META_EVENT_TYPE } from './build'
import type { SessionKind } from './model'

export interface ToLegacyInput {
  kind: SessionKind
  legacyId: string
  /** Domain record (mychat_chat.conversations / mychat_tavern.conversations / mychat_sim.conversations). */
  record: any
  bookmarks?: Set<string>
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((b: any) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b: any) => b.text as string)
    .join('')
}

function reasoningOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((b: any) => b && b.type === 'reasoning' && typeof b.text === 'string')
    .map((b: any) => b.text as string)
    .join('')
}

function metaAfter(events: any[], index: number, messageId: string): any | undefined {
  const next = events[index + 1]
  if (next !== undefined && next.type === META_EVENT_TYPE && next.data?.messageId === messageId) return next.data
  return undefined
}

function buildWorkMessage(id: string, role: string, content: any, meta: any, eventTime: number, legacyId: string, bookmarked: Set<string>): Record<string, unknown> {
  const text = textOf(content)
  const reasoningBlocks = reasoningOf(content)
  const timestamp = meta && typeof meta.legacyTimestamp === 'string' ? meta.legacyTimestamp : isoFromMs(eventTime)
  return {
    id,
    conv_id: legacyId,
    role,
    content: text,
    timestamp,
    token_count: typeof meta?.tokenCount === 'number' ? meta.tokenCount : 0,
    model: meta && typeof meta.model === 'string' ? meta.model : '',
    reasoning: meta && typeof meta.reasoning === 'string' ? meta.reasoning : reasoningBlocks,
    seq: typeof meta?.legacySeq === 'number' ? meta.legacySeq : 0,
    error: typeof meta?.error === 'string' ? meta.error : '',
    error_kind: typeof meta?.errorKind === 'string' ? meta.errorKind : '',
    bookmarked: bookmarked.has(id),
  }
}

function buildTavernMessage(id: string, role: string, content: any, meta: any, eventTime: number, bookmarked: Set<string>): Record<string, unknown> {
  const text = textOf(content)
  const reasoningBlocks = reasoningOf(content)
  const timestamp = meta && typeof meta.legacyTimestamp === 'string' ? meta.legacyTimestamp : isoFromMs(eventTime)
  const msg: Record<string, unknown> = { id, role, content: text, timestamp }
  if (meta && typeof meta.model === 'string') msg.model = meta.model
  if (meta && typeof meta.reasoning === 'string') msg.reasoning = meta.reasoning
  else if (reasoningBlocks !== '') msg.reasoning = reasoningBlocks
  if (meta && typeof meta.legacySeq === 'number') msg.seq = meta.legacySeq
  if (meta && typeof meta.error === 'string') msg.error = meta.error
  if (meta && typeof meta.errorKind === 'string') msg.errorKind = meta.errorKind
  if (bookmarked.has(id)) msg.bookmarked = true
  if (meta && typeof meta.translation === 'string') msg.translation = meta.translation
  if (meta && Array.isArray(meta.variants)) msg.variants = meta.variants.slice()
  if (meta && typeof meta.variantIndex === 'number') msg.variantIndex = meta.variantIndex
  return msg
}

export function toLegacy(events: any[], input: ToLegacyInput): { conversation: any; messages: any[] } {
  const { kind, legacyId, record } = input
  const bookmarks = input.bookmarks ?? new Set<string>()
  let systemPrompt = ''
  let headIndex = -1
  let headIsLegacySystem = false
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]
    if (ev?.type === 'system/message' && ev.data?.turn === 1 && ev.data?.step === 1 && ev.surfaceOp === 'append') {
      const meta = metaAfter(events, i, ev.data.message.id)
      headIndex = i
      headIsLegacySystem = meta?.legacyRole === 'system'
      if (!headIsLegacySystem) systemPrompt = textOf(ev.data.message.content)
      break
    }
  }

  const messages: any[] = []
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]
    if (ev === undefined) continue
    if (i === headIndex && !headIsLegacySystem) continue
    if (ev.type === 'user/message') {
      const id = ev.data.id
      const meta = metaAfter(events, i, id)
      if (kind === 'work') messages.push(buildWorkMessage(id, 'user', ev.data.content, meta, ev.time, legacyId, bookmarks))
      else messages.push(buildTavernMessage(id, 'user', ev.data.content, meta, ev.time, bookmarks))
      if (meta !== undefined) i += 1
    } else if (ev.type === 'assistant/message') {
      const msg = ev.data.message
      const meta = metaAfter(events, i, msg.id)
      const role = kind === 'work' ? 'assistant' : msg.role
      if (kind === 'work') messages.push(buildWorkMessage(msg.id, role, msg.content, meta, ev.time, legacyId, bookmarks))
      else messages.push(buildTavernMessage(msg.id, role, msg.content, meta, ev.time, bookmarks))
      if (meta !== undefined) i += 1
    } else if (ev.type === 'system/message') {
      const msg = ev.data.message
      const meta = metaAfter(events, i, msg.id)
      if (kind === 'work') messages.push(buildWorkMessage(msg.id, 'system', msg.content, meta, ev.time, legacyId, bookmarks))
      else messages.push(buildTavernMessage(msg.id, 'system', msg.content, meta, ev.time, bookmarks))
      if (meta !== undefined) i += 1
    }
  }

  if (kind === 'work') {
    const conversation: Record<string, unknown> = {
      id: legacyId,
      title: record.title,
      model_name: record.modelName,
      system_prompt: systemPrompt,
      created_at: record.createdAt,
      updated_at: record.updatedAt,
      character_id: record.characterId,
      persona_id: record.personaId,
      summary: record.summary,
      summary_msg_count: record.summaryMsgCount,
      work_mode: record.workMode,
    }
    if (Array.isArray(record.lorebookIds)) conversation.lorebookIds = record.lorebookIds.slice()
    return { conversation, messages }
  }
  return { conversation: { ...cloneJson(record), messages }, messages }
}
