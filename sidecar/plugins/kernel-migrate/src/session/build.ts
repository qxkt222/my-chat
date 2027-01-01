/**
 * Forward session builder: old Conversation + Message[] → DSH SessionEvent v4 log (02 §5.2, C4).
 * Per turn: turn/start → [title?] → [model/selection?] → step/start → [system node 0, first turn] →
 * [user/message → (assistant/message → mychat/message-meta)*] → step/end → turn/end.
 */
import { isAbsolute } from 'node:path'
import { normalizeSessionTitle } from '@deepseek-ai/dsh-session-title'
import { AGENT_PRESET_BY_KIND, SESSION_PREFIX_BY_KIND } from './model'
import type { NormalizedMessage, SessionKind } from './model'
import { asString, isoFromMs, parseEpochMs, uuidv5 } from '../util'

export interface BuildSessionInput {
  kind: SessionKind
  legacyId: string
  sessionId: string
  /**
   * Standard app workspace = `<v6>/workspace`, recorded as the DSH session header `cwd` (paths.rs
   * `workspace_dir` = the kernel sidecar's process cwd = `dsh-api-session-controller` defaultCwd).
   * Without it DSH treats the session as not found (resume/events/state/list all reject an absent cwd).
   */
  cwd: string
  /** Raw legacy conversation object (work Conversation, tavern/sim conversation with messages). */
  conversation: any
  /** Messages after `prepareMessages` (canonical order, ids repaired). */
  messages: NormalizedMessage[]
  /** Resolve an old model name to a migrated route id (mychat_models.models[id]); null when unknown. */
  resolveRoute: (modelName: string) => string | null
  nowMs: number
}

export interface BuiltSession {
  header: { version: 4; id: string; createdAt: number; cwd: string; isSeeded: false; agentPreset: string }
  events: any[]
}

const ERROR_CODE_BY_KIND: Record<string, string> = {
  rate_limit: 'RATE_LIMIT',
  timeout: 'TIMEOUT',
  auth: 'AUTH',
  overload: 'SERVER',
  rejected: 'INVALID_REQUEST',
  unknown: 'MYCHAT_LEGACY_ERROR',
}

export function mapErrorCode(errorKind: string): string {
  return ERROR_CODE_BY_KIND[errorKind] ?? 'MYCHAT_LEGACY_ERROR'
}

export const META_EVENT_TYPE = 'mychat/message-meta'
export const NO_REPLY_CODE = 'MYCHAT_LEGACY_NO_REPLY'

export function buildSessionEvents(input: BuildSessionInput): BuiltSession {
  const { kind, legacyId, sessionId, cwd, conversation: conv, messages, resolveRoute, nowMs } = input
  if (typeof cwd !== 'string' || cwd.trim() === '' || !isAbsolute(cwd)) {
    throw new Error(`buildSessionEvents requires an absolute workspace cwd (<v6>/workspace), got ${JSON.stringify(cwd ?? null)}`)
  }
  const convMs = parseEpochMs(conv?.created_at)
  const firstMs = messages[0]?.epochMs ?? null
  const createdAtRaw = convMs ?? firstMs ?? nowMs
  const createdAt = Math.max(0, Math.trunc(createdAtRaw))
  const header = {
    version: 4 as const,
    id: sessionId,
    createdAt,
    cwd,
    isSeeded: false as const,
    agentPreset: AGENT_PRESET_BY_KIND[kind],
  }

  const events: any[] = []
  let cursor = 0
  const emit = (type: string, data: unknown, extra: Record<string, unknown> = {}): void => {
    events.push({ type, seq: events.length, time: cursor, data, ...extra })
  }
  const advanceTo = (ms: number | null | undefined): void => {
    if (typeof ms === 'number' && Number.isFinite(ms)) {
      const t = Math.max(0, Math.trunc(ms))
      if (t > cursor) cursor = t
    }
  }

  const systemPrompt = asString(conv?.system_prompt)
  const convModelName = asString(conv?.model_name)
  const titleText = normalizeSessionTitle(asString(conv?.title), 80)
  const sysId = uuidv5(`mychat:system0:${sessionId}`)
  const routeForConv = convModelName !== '' ? resolveRoute(convModelName) : null
  const modelSelection = routeForConv !== null && convModelName !== '' ? { provider: routeForConv, model: convModelName } : null

  let titleEmitted = false
  let modelEmitted = false
  const emitPrologue = (): void => {
    if (!titleEmitted) {
      if (titleText !== '') emit('session/title', { title: titleText, messageSeqs: [], source: { kind: 'user' } })
      titleEmitted = true
    }
    if (!modelEmitted && modelSelection !== null) {
      emit('model/selection', modelSelection)
      modelEmitted = true
    }
  }

  const makeMeta = (m: NormalizedMessage, extra: Record<string, unknown>): Record<string, unknown> => {
    const meta: Record<string, unknown> = {
      v: 1,
      kind,
      messageId: m.id,
      legacyTimestamp: m.timestamp,
    }
    if (!m.timeParsed) meta.timeParsed = false
    if (m.tokenCount !== undefined) meta.tokenCount = m.tokenCount
    if (m.model !== undefined) meta.model = m.model
    if (m.seq !== undefined) meta.legacySeq = m.seq
    if (m.error !== '') meta.error = m.error
    if (m.errorKind !== '') meta.errorKind = m.errorKind
    if (m.reasoning !== '') meta.reasoning = m.reasoning
    if (m.translation !== undefined) meta.translation = m.translation
    if (m.variants !== undefined) {
      meta.variants = m.variants
      meta.variantIndex = m.variantIndex ?? 0
      // The current variant may drift from `content` (old UI let them diverge); keep both verbatim.
      meta.contentDrift = m.variants[m.variantIndex ?? 0] !== m.content
    } else if (m.variantIndex !== undefined) {
      meta.variantIndex = m.variantIndex
    }
    return { ...meta, ...extra }
  }

  if (messages.length === 0) {
    // No messages: only a non-empty legacy system_prompt needs a log position (surface node 0).
    if (systemPrompt !== '') {
      const turn = 1
      emit('turn/start', { turn })
      emitPrologue()
      emit('step/start', { turn, step: 1 })
      emit(
        'system/message',
        { turn, step: 1, message: { id: sysId, role: 'system', content: [{ type: 'text', text: systemPrompt }], source: { kind: 'system-prompt' } } },
        { surfaceOp: 'append' },
      )
      emit('step/end', { turn, step: 1 })
      emit('turn/end', { turn, reason: { kind: 'completed' } })
    }
    return { header, events }
  }

  interface Segment {
    user?: NormalizedMessage
    members: NormalizedMessage[]
  }
  const segments: Segment[] = []
  for (const m of messages) {
    if (m.role === 'user') segments.push({ user: m, members: [] })
    else if (segments.length === 0) segments.push({ members: [m] })
    else segments[segments.length - 1]!.members.push(m)
  }

  let turnNo = 0
  for (const seg of segments) {
    turnNo += 1
    const turn = turnNo
    const firstMsg = seg.user ?? seg.members[0]
    advanceTo(firstMsg?.epochMs ?? null)
    emit('turn/start', { turn })
    emitPrologue()
    let step = 0
    const openStep = (): void => {
      step += 1
      emit('step/start', { turn, step })
    }
    const closeStep = (): void => {
      emit('step/end', { turn, step })
    }
    openStep()

    let members = seg.members
    if (turn === 1) {
      if (systemPrompt !== '') {
        emit(
          'system/message',
          { turn, step, message: { id: sysId, role: 'system', content: [{ type: 'text', text: systemPrompt }], source: { kind: 'system-prompt' } } },
          { surfaceOp: 'append' },
        )
      } else if (seg.user === undefined && members.length > 0 && members[0]!.role === 'system') {
        // A legacy leading system message doubles as the surface's system head (node 0).
        const head = members[0]!
        members = members.slice(1)
        advanceTo(head.epochMs)
        emit(
          'system/message',
          { turn, step, message: { id: head.id, role: 'system', content: [{ type: 'text', text: head.content }], source: { kind: 'system-prompt' } } },
          { surfaceOp: 'append' },
        )
        emit(META_EVENT_TYPE, makeMeta(head, { legacyRole: 'system' }), { ignorable: true })
      } else {
        // Empty system head keeps surface node 0 so a resumed agent can replace it with the real prompt.
        emit(
          'system/message',
          { turn, step, message: { id: sysId, role: 'system', content: [], source: { kind: 'system-prompt' } } },
          { surfaceOp: 'append' },
        )
      }
    }

    if (seg.user !== undefined) {
      const u = seg.user
      advanceTo(u.epochMs)
      emit('user/message', { id: u.id, role: 'user', content: [{ type: 'text', text: u.content }], source: { kind: 'user' } }, { surfaceOp: 'append' })
      // The user message carries a meta event only when its raw fields cannot be re-derived from the
      // user/message event alone (non-canonical/clamped timestamp, or non-default token_count/seq/
      // model/reasoning/error/variant fields) — keeps the frozen grammar for ordinary data, lossless otherwise.
      const metaNeeded =
        !u.timeParsed ||
        u.timestamp !== isoFromMs(cursor) ||
        (u.tokenCount !== undefined && u.tokenCount !== 0) ||
        (u.seq !== undefined && u.seq !== 0) ||
        (u.model !== undefined && u.model !== '') ||
        u.reasoning !== '' ||
        u.error !== '' ||
        u.errorKind !== '' ||
        u.translation !== undefined ||
        u.variants !== undefined ||
        u.variantIndex !== undefined
      if (metaNeeded) {
        emit(META_EVENT_TYPE, makeMeta(u, {}), { ignorable: true })
      }
    }

    let assistantCount = 0
    for (const m of members) {
      if (m.role === 'assistant') {
        if (assistantCount > 0) {
          closeStep()
          openStep()
        }
        assistantCount += 1
        advanceTo(m.epochMs)
        const content: any[] = []
        if (m.reasoning !== '') content.push({ type: 'reasoning', text: m.reasoning })
        if (m.content !== '') content.push({ type: 'text', text: m.content })
        if (content.length === 0) content.push({ type: 'text', text: '' })
        const modelLookup = m.model !== undefined && m.model !== '' ? m.model : convModelName
        const provider = (modelLookup !== '' ? resolveRoute(modelLookup) : null) ?? 'mychat-legacy'
        const modelForSource = (m.model ?? '') !== '' ? (m.model as string) : convModelName !== '' ? convModelName : 'legacy'
        emit(
          'assistant/message',
          { turn, step, message: { id: m.id, role: 'assistant', content, source: { kind: 'model', provider, model: modelForSource } }, stream: [] },
          { surfaceOp: 'append' },
        )
        emit(META_EVENT_TYPE, makeMeta(m, {}), { ignorable: true })
      } else {
        // Legacy system message in the middle of (or after) a turn: its own step.
        closeStep()
        openStep()
        advanceTo(m.epochMs)
        emit(
          'system/message',
          { turn, step, message: { id: m.id, role: 'system', content: [{ type: 'text', text: m.content }], source: { kind: 'system-prompt' } } },
          { surfaceOp: 'append' },
        )
        emit(META_EVENT_TYPE, makeMeta(m, { legacyRole: 'system' }), { ignorable: true })
      }
    }

    closeStep()
    const assistants = members.filter(m => m.role === 'assistant')
    const lastAssistant = assistants[assistants.length - 1]
    let reason: Record<string, unknown>
    if (seg.user !== undefined && members.length === 0) {
      reason = { kind: 'error', error: { code: NO_REPLY_CODE, message: 'legacy turn has no reply' } }
    } else if (lastAssistant !== undefined && lastAssistant.error !== '') {
      reason = { kind: 'error', error: { code: mapErrorCode(lastAssistant.errorKind), message: lastAssistant.error } }
    } else {
      reason = { kind: 'completed' }
    }
    emit('turn/end', { turn, reason })
  }

  void legacyId
  void SESSION_PREFIX_BY_KIND
  return { header, events }
}
