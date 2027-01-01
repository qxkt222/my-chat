/** Old message model normalisation shared by the session builder and inverse `toLegacy` (02 §5.1/§5.4): canonical order, id repair, serde defaults. */
import {
  asNumber,
  asString,
  cloneJson,
  isoFromMs,
  parseEpochMs,
  uuidv5,
} from '../util'

export type SessionKind = 'work' | 'tavern' | 'sim'

export const AGENT_PRESET_BY_KIND: Record<SessionKind, string> = {
  work: 'mychat-work',
  tavern: 'mychat-tavern',
  sim: 'mychat-sim',
}

export const SESSION_PREFIX_BY_KIND: Record<SessionKind, string> = {
  work: 'mc-work-',
  tavern: 'mc-tavern-',
  sim: 'mc-sim-',
}

export function sessionIdFor(kind: SessionKind, legacyId: string): string {
  return `${SESSION_PREFIX_BY_KIND[kind]}${legacyId}`
}

export interface NormalizedMessage {
  /** Message id written to the log (`MessageId`, non-empty, unique per session). */
  id: string
  role: string
  content: string
  reasoning: string
  timestamp: string
  epochMs: number | null
  /** Raw legacy `model` string; `undefined` when the old object had no model field. */
  model: string | undefined
  error: string
  errorKind: string
  tokenCount: number | undefined
  seq: number | undefined
  bookmarked: boolean
  translation: string | undefined
  variants: string[] | undefined
  variantIndex: number | undefined
  /** Value reported by the old timestamp parser. */
  timeParsed: boolean
  raw: any
  /** Position in the input list before sorting. */
  index: number
}

const VALID_ROLES = new Set(['user', 'assistant', 'system'])

/** Normalise one raw old message object (work: Rust Message shape; tavern/sim: TS Message shape). */
export function normalizeMessage(kind: SessionKind, raw: any, index: number): NormalizedMessage | { invalid: string } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { invalid: 'message-not-object' }
  const role = typeof raw.role === 'string' ? raw.role : ''
  if (!VALID_ROLES.has(role)) return { invalid: 'message-unknown-role' }
  const timestamp = asString(raw.timestamp)
  const epochMs = parseEpochMs(timestamp)
  const variants = Array.isArray(raw.variants) && raw.variants.every((v: unknown) => typeof v === 'string') ? (raw.variants as string[]).slice() : undefined
  if (kind === 'work') {
    return {
      id: asString(raw.id),
      role,
      content: asString(raw.content),
      reasoning: asString(raw.reasoning),
      timestamp,
      epochMs,
      model: asString(raw.model),
      error: asString(raw.error),
      errorKind: asString(raw.error_kind ?? raw.errorKind),
      tokenCount: asNumber(raw.token_count, 0),
      seq: asNumber(raw.seq, 0),
      bookmarked: raw.bookmarked === true,
      translation: typeof raw.translation === 'string' ? raw.translation : undefined,
      variants,
      variantIndex: typeof raw.variantIndex === 'number' ? raw.variantIndex : undefined,
      timeParsed: epochMs !== null,
      raw,
      index,
    }
  }
  return {
    id: asString(raw.id),
    role,
    content: asString(raw.content),
    reasoning: asString(raw.reasoning),
    timestamp,
    epochMs,
    model: typeof raw.model === 'string' ? raw.model : undefined,
    error: asString(raw.error),
    errorKind: asString(raw.errorKind ?? raw.error_kind),
    tokenCount: typeof raw.token_count === 'number' ? raw.token_count : undefined,
    seq: typeof raw.seq === 'number' ? raw.seq : undefined,
    bookmarked: raw.bookmarked === true,
    translation: typeof raw.translation === 'string' ? raw.translation : undefined,
    variants,
    variantIndex: typeof raw.variantIndex === 'number' ? raw.variantIndex : undefined,
    timeParsed: epochMs !== null,
    raw,
    index,
  }
}

/**
 * Canonical order (02 §5.1): timestamp asc, seq asc, stable with input order as tie-break;
 * then deterministic id repair (missing / duplicate → uuidv5(sessionId + ':' + sortedIndex)).
 */
export function prepareMessages(kind: SessionKind, rawMessages: any[], sessionId: string): {
  messages: NormalizedMessage[]
  invalid: Array<{ index: number; code: string; raw: any }>
} {
  const invalid: Array<{ index: number; code: string; raw: any }> = []
  const valid: NormalizedMessage[] = []
  rawMessages.forEach((raw, index) => {
    const normalized = normalizeMessage(kind, raw, index)
    if ('invalid' in normalized) invalid.push({ index, code: normalized.invalid, raw })
    else valid.push(normalized)
  })
  // 02 §5.1 (frozen): canonical order = the legacy Rust read path `sort_by(timestamp asc, seq asc)` on the
  // RAW timestamp string (stable, input/dump order as tie-break). epochMs is only used later for the
  // monotonised event time, never for ordering (an unparsable string like "not-a-date" sorts by its bytes).
  valid.sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp < b.timestamp ? -1 : 1
    const as = a.seq ?? 0
    const bs = b.seq ?? 0
    if (as !== bs) return as - bs
    return a.index - b.index
  })
  const seen = new Set<string>()
  valid.forEach((msg, sortedIndex) => {
    if (msg.id === '' || seen.has(msg.id)) {
      msg.id = uuidv5(`mychat:message:${sessionId}:${sortedIndex}`)
    }
    seen.add(msg.id)
  })
  return { messages: valid, invalid }
}

/** Normalised work message for D2 comparison (serde defaults expanded). */
export function normalizeWorkMessageForCompare(msg: NormalizedMessage, legacyId: string): Record<string, unknown> {
  return {
    id: msg.id,
    conv_id: asString(msg.raw?.conv_id, legacyId) || legacyId,
    role: msg.role,
    content: msg.content,
    timestamp: msg.timestamp,
    token_count: msg.tokenCount ?? 0,
    model: msg.model ?? '',
    reasoning: msg.reasoning,
    seq: msg.seq ?? 0,
    error: msg.error,
    error_kind: msg.errorKind,
    bookmarked: msg.bookmarked,
  }
}

/** Normalised tavern/sim message for D2 comparison (optional TS fields expanded). */
export function normalizeTavernMessageForCompare(msg: NormalizedMessage): Record<string, unknown> {
  return {
    id: msg.id,
    role: msg.role,
    content: msg.content,
    timestamp: msg.timestamp,
    model: msg.model ?? '',
    reasoning: msg.reasoning,
    seq: msg.seq ?? 0,
    error: msg.error,
    errorKind: msg.errorKind,
    bookmarked: msg.bookmarked,
    translation: msg.translation ?? '',
    variants: msg.variants ?? null,
    variantIndex: msg.variantIndex ?? null,
  }
}

/** Normalised work Conversation (Rust serde defaults expanded). */
export function normalizeWorkConversation(raw: any): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: asString(raw.id),
    title: asString(raw.title),
    model_name: asString(raw.model_name),
    system_prompt: asString(raw.system_prompt),
    created_at: asString(raw.created_at),
    updated_at: asString(raw.updated_at),
    character_id: asString(raw.character_id),
    persona_id: asString(raw.persona_id),
    summary: asString(raw.summary),
    summary_msg_count: asNumber(raw.summary_msg_count, 0),
    work_mode: asString(raw.work_mode, 'work') || 'work',
  }
  if (Array.isArray(raw.lorebookIds)) out.lorebookIds = raw.lorebookIds.slice()
  return out
}

/** Normalised tavern/sim Conversation: raw object without `messages`, id filled from the file name. */
export function normalizeTavernConversation(raw: any, fallbackId: string): Record<string, unknown> {
  const out: Record<string, unknown> = cloneJson(raw)
  delete out.messages
  if (typeof out.id !== 'string' || out.id === '') out.id = fallbackId
  return out
}

/** Set of bookmarked message ids for a conversation (from mychat_chat.bookmarks). */
export function bookmarkIdOf(sessionId: string, messageId: string): boolean {
  return messageId !== '' && sessionId !== ''
}

/** Canonical timestamp for a user message whose original string needs no meta event. */
export function canonicalTimestamp(epochMs: number): string {
  return isoFromMs(epochMs)
}
