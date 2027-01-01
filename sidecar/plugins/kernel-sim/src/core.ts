/**
 * @mychat/kernel-sim — dependency-free engine for the simulation ("推演") plugin (00-FREEZE FR-AGENT-3,
 * §6.1 preset `mychat-sim`; owner W5-E).
 *
 * Ported from v0.5.0 `src/lib/sim-prompt.ts` + `src/stores/useSimulationStore/{after,constants,defaults}.ts`:
 *
 *   injection : stable prefix (type rule + setup + pinned + anchor + pacing + observer + output-format rule)
 *               → world-state block (current time + worldState / stateTable by stateMode)
 *               → summary → author's note, capped at 8KB per injection (FR-AGENT-3)
 *   post-turn : `stateUpdate: 'inline'` parses the assistant reply (【状态】/【状态表】/【时间线】/[时间线]/
 *               【当前时间】) into the conversation record; `every` / `lazy` raise `stateSyncDue` for the
 *               auxiliary state-sync pass (the panel / W8-C drives the sync LLM call and calls
 *               `applyStateSyncJson`); drift-anchor and summary thresholds raise `anchorDue` / `summaryDue`.
 *   rounds    : continue / time-step prompt builders + auto-round plan (`autoRounds` capped 1..10).
 *
 * The engine is pure (no runtime imports): `index.ts` wires it into `agent/pre-step` (injection),
 * `agent/turn-stopping` (post-turn) and the `chat.sim.*` service (persistence). Unit tests import `lib/pure.js`.
 */

export const PACKAGE = '@mychat/kernel-sim'
export const SIM_INJECTION_SOURCE_KIND = 'mychat-sim'
export const SIM_INJECTION_MAX_BYTES = 8192
/** Lazy state-sync interval: after N unsynced turns raise `stateSyncDue` (old `LAZY_SYNC_INTERVAL`). */
export const LAZY_SYNC_INTERVAL = 5
/** Memory-card summary threshold in messages (old `SUMMARIZE_THRESHOLD`). */
export const SUMMARIZE_THRESHOLD = 15
/** Drift re-anchor threshold in messages (old `anchorNow` trigger). */
export const ANCHOR_INTERVAL = 10
export const CONTINUE_PROMPT = '继续推演:基于当前局面自然发展,推进剧情/世界演化。若非战术行动无需掷骰。'

export type SimType = 'story' | 'sandbox' | 'tactical'
export type SimStateMode = 'text' | 'table' | 'none'
export type SimPacing = 'turn' | 'time' | 'auto'
export type SimStateUpdate = 'every' | 'lazy' | 'inline'

export interface TimelineEntry {
  time: string
  event: string
  kind?: 'event' | 'log' | 'milestone'
}

export interface SimulationConversation {
  id?: string
  type: SimType
  stateMode: SimStateMode
  pacing: SimPacing
  stateUpdate: SimStateUpdate
  autoRounds: number
  setup: string
  worldState: string
  stateTable: Record<string, string>
  timeLabel: string
  timeline: TimelineEntry[]
  summary?: string
  summary_msg_count?: number
  stateSyncCount?: number
  note?: string
  pinned?: string
  anchor?: string
  anchor_msg_count?: number
  observerMode?: boolean
  [key: string]: unknown
}

export interface SimDefaults {
  type: SimType
  stateMode: SimStateMode
  pacing: SimPacing
  stateUpdate: SimStateUpdate
  autoRounds: number
  setup: string
}

export const DEFAULT_SIM_DEFAULTS: SimDefaults = {
  type: 'story',
  stateMode: 'text',
  pacing: 'turn',
  stateUpdate: 'every',
  autoRounds: 3,
  setup: '',
}

const TYPES: SimType[] = ['story', 'sandbox', 'tactical']
const STATE_MODES: SimStateMode[] = ['text', 'table', 'none']
const PACINGS: SimPacing[] = ['turn', 'time', 'auto']
const UPDATES: SimStateUpdate[] = ['every', 'lazy', 'inline']

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

/** Normalize stored/new simulation settings onto safe enums (old `loadSimDefaults` rules: autoRounds 1..10). */
export function normalizeSimDefaults(raw: unknown): SimDefaults {
  const parsed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const rounds = Number(parsed.autoRounds)
  return {
    type: pick(parsed.type, TYPES, DEFAULT_SIM_DEFAULTS.type),
    stateMode: pick(parsed.stateMode, STATE_MODES, DEFAULT_SIM_DEFAULTS.stateMode),
    pacing: pick(parsed.pacing, PACINGS, DEFAULT_SIM_DEFAULTS.pacing),
    stateUpdate: pick(parsed.stateUpdate, UPDATES, DEFAULT_SIM_DEFAULTS.stateUpdate),
    autoRounds: Number.isFinite(rounds) && rounds >= 1 ? Math.min(10, Math.round(rounds)) : 3,
    setup: typeof parsed.setup === 'string' ? parsed.setup : '',
  }
}

/** Pacing rule text (stable prefix). */
export function pacingRule(pacing: SimPacing | string): string {
  switch (pacing) {
    case 'turn':
      return '节奏:回合制。你每轮推演一步剧情,等待玩家下一个指令;玩家可能用「继续推演」让你自主续写,此时自然推进直到玩家介入。'
    case 'time':
      return '节奏:时间步进。玩家会指定时间跨度(如 3 天 / 1 年),你推演该时段内的事件简报;未指定时按一自然时间段推进。'
    case 'auto':
      return '节奏:自动连续推演。玩家可要求你连续推演多轮,你按当前局面自然发展,逐步展开;每轮之间保持因果连贯。'
    default:
      return pacingRule('turn')
  }
}

/** Type rule text (stable prefix). */
export function typeRule(type: SimType | string): string {
  switch (type) {
    case 'story':
      return [
        '这是【剧情推演】模式。你扮演故事导演与推演引擎:',
        '1. 玩家的每条输入(行动/决策/对话)都会推进剧情,你推演出合理的发展与后果,保持因果与人物动机一致。',
        '2. 不要替玩家决定其角色的行动或内心——玩家角色的选择永远由玩家做出。',
        '3. 可以引入新事件、配角、冲突与转折,但不得违背已确立的世界观事实。',
        '4. 每轮推演 1-4 段,语气是叙述体,保留沉浸感。',
      ].join('\n')
    case 'sandbox':
      return [
        '这是【世界沙盒】模式。你负责推演一个世界的宏观演化:',
        '1. 多势力 / 多人物 / 多事件并行发展,每次推演给出该时段内的主要变化(政治、军事、经济、自然、人物命运等)。',
        '2. 玩家可以注入事件(天灾、奇遇、命令)、改变势力行为或提问世界细节,你按设定与既有局势推演其连锁反应。',
        '3. 保持世界自洽:已被设定的发展不得随意反转,除非有明确诱因。',
        '4. 视角宏观,可按时间线/地理/势力分段叙述。',
      ].join('\n')
    case 'tactical':
      return [
        '这是【战术行动】模式。你负责数值裁定与战斗/行动结算:',
        '1. 玩家的每个行动先评估成功率(可明示,如 65%);若玩家提供了骰子结果(🎲 格式),严格按结果结算:通过=行动达成,失败=行动受阻并给出后果。',
        '2. 未掷骰时由你判定:高风险行动用 50-80%,绝境行动 20-50%,稳妥行动 80-95%。',
        '3. 结算时给出数值变化(兵力 / 资源 / 士气 / 状态)与叙事后果,数值更新保持连贯。',
        '4. 每轮输出以「裁定」为主,附 1-3 段结果叙事。',
      ].join('\n')
    default:
      return typeRule('story')
  }
}

/** Output-format rule for inline state updates (empty unless `stateUpdate === 'inline'`). */
export function stateUpdateRule(update: SimStateUpdate | string, stateMode: SimStateMode | string): string {
  if (update !== 'inline') return ''
  if (stateMode === 'table') {
    return '【输出格式要求】每次推演回复末尾必须附【状态表】段(每行一条 `键: 值`,反映当前局势),并在开头或结尾附一行 `[时间线] 时间:事件` 概括本次关键进展。'
  }
  return '【输出格式要求】每次推演回复末尾必须附【状态】段(2-4 句当前世界局面),并在开头或结尾附一行 `[时间线] 时间:事件` 概括本次关键进展。'
}

/** Variable world-state block: current time + world state (by stateMode). */
export function buildStateBlock(conv: Pick<SimulationConversation, 'stateMode' | 'worldState' | 'stateTable' | 'timeLabel'>): string {
  const parts: string[] = []
  if (conv.timeLabel) parts.push(`【当前时间】${conv.timeLabel}`)
  if (conv.stateMode === 'text' && typeof conv.worldState === 'string' && conv.worldState.trim()) {
    parts.push(`【世界状态】\n${conv.worldState.trim()}`)
  } else if (conv.stateMode === 'table') {
    const rows = Object.entries(conv.stateTable || {}).filter(([, v]) => typeof v === 'string' && v.trim() !== '')
    if (rows.length > 0) parts.push(`【状态表】\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}`)
  }
  return parts.join('\n\n')
}

export interface SimSystemParts {
  stableSystem: string
  stateBlock: string
  summary: string
  note: string
}

/** Three-part simulation system prompt (stable prefix + variable state block + summary + author note). */
export function buildSimSystemParts(ctx: { conv: SimulationConversation }): SimSystemParts {
  const { conv } = ctx
  const vars: Record<string, string> = {
    setup: (conv.setup || '').trim(),
    world_state: buildStateBlock(conv),
    time: conv.timeLabel || '初始时间',
  }
  const swap = (s: string) => {
    let out = s
    for (const [k, v] of Object.entries(vars)) out = out.split(`{{${k}}}`).join(v)
    return out
  }
  const blocks: string[] = [typeRule(conv.type), '']
  blocks.push(
    (conv.setup || '').trim()
      ? swap(`【世界设定】\n${conv.setup.trim()}`)
      : '【世界设定】\n(未填写,请基于玩家后续输入自然建立世界观)'
  )
  if (conv.pinned && conv.pinned.trim()) blocks.push(`【钉住】\n${conv.pinned.trim()}`)
  if (conv.anchor && conv.anchor.trim()) blocks.push(`【既定事实锚点】\n${conv.anchor.trim()}`)
  blocks.push(pacingRule(conv.pacing))
  if (conv.observerMode) blocks.push('当前为旁观模式:你自主推进世界演化(可按时间步/事件自然发展),玩家仅观察,不需等待玩家指令。')
  const updateRule = stateUpdateRule(conv.stateUpdate, conv.stateMode)
  if (updateRule) blocks.push(updateRule)
  return {
    stableSystem: blocks.filter(Boolean).join('\n\n'),
    stateBlock: buildStateBlock(conv),
    summary: (conv.summary ?? '').trim(),
    note: (conv.note ?? '').trim(),
  }
}

export function buildSimSystemPrompt(ctx: { conv: SimulationConversation }): string {
  const { stableSystem, stateBlock, summary } = buildSimSystemParts(ctx)
  let s = stableSystem
  if (stateBlock) s = `${s}\n\n${stateBlock}`
  if (summary) s = `${s}\n\n【对话摘要】\n${summary}`
  return s
}

/** Parse timeline lines `[时间线] 时间:事件` / `[里程碑] …` / `[日志] …` (tolerant in-line markers). */
export function parseTimelineLines(content: string, fallbackTime: string): TimelineEntry[] {
  const out: TimelineEntry[] = []
  const re = /\[(时间线|时间|事件|里程碑|日志)\]\s*([^\n]+)|^\s*-?\s*(?:事件|时间)\s*[：:]\s*([^\n]+)/gm
  for (const m of String(content ?? '').matchAll(re)) {
    const marker = m[1]
    const raw = (m[2] || m[3] || '').trim()
    if (!raw) continue
    let kind: TimelineEntry['kind']
    if (marker === '里程碑') kind = 'milestone'
    else if (marker === '日志') kind = 'log'
    const sep = raw.indexOf(':')
    const sepC = raw.indexOf('：')
    const idx = sep >= 0 && (sepC < 0 || sep < sepC) ? sep : sepC
    if (idx > 0 && idx < raw.length - 1) {
      const time = raw.slice(0, idx).trim()
      const event = raw.slice(idx + 1).trim()
      if (event) out.push({ time: time || fallbackTime, event, ...(kind ? { kind } : {}) })
    } else {
      out.push({ time: fallbackTime, event: raw, ...(kind ? { kind } : {}) })
    }
  }
  return out
}

/** Parse the 【状态】 paragraph (until the next marker/heading or end). */
export function parseStateText(content: string): string | null {
  const m = /【状态】\s*\n?([\s\S]*?)(?=\n\s*【|\n\s*\[时间线]|\n\s*\[状态表]|$)/.exec(String(content ?? ''))
  if (!m) return null
  const text = (m[1] ?? '').trim()
  return text || null
}

/** Parse the 【状态表】 paragraph (`键: 值` lines; tolerates `：` and `=` separators). */
export function parseStateTable(content: string): Record<string, string> | null {
  const m = /【状态表】\s*\n?([\s\S]*?)(?=\n\s*【|\n\s*\[时间线]|$)/.exec(String(content ?? ''))
  if (!m) return null
  const table: Record<string, string> = {}
  for (const line of (m[1] ?? '').split('\n')) {
    const idx = line.indexOf(':')
    const idxC = line.indexOf('：')
    const idxEq = line.indexOf('=')
    let sep = -1
    if (idx >= 0 && (idxC < 0 || idx < idxC)) sep = idx
    else if (idxC >= 0) sep = idxC
    else if (idxEq >= 0) sep = idxEq
    if (sep <= 0) continue
    const k = line.slice(0, sep).trim()
    const v = line.slice(sep + 1).trim()
    if (k && v) table[k] = v
  }
  return Object.keys(table).length > 0 ? table : null
}

/** Parse the new time label from 【当前时间】/【时间】 or the first timeline entry. */
export function parseTimeLabel(content: string, fallback: string): string {
  const m = /【(?:当前时间|时间)】\s*[:：]?\s*([^\n【\]]+)/.exec(String(content ?? ''))
  if (m && (m[1] ?? '').trim()) return (m[1] ?? '').trim()
  const tl = parseTimelineLines(content, fallback)
  const first = tl[0]
  if (tl.length > 0 && first?.time && first.time !== fallback) return first.time
  return fallback
}

export interface DiceResult {
  dice: string
  roll: number
  threshold: number | null
  pass: boolean | null
  text: string
}

/** Structured dice roll (tactical mode): `D100`/`D20`/`D6` with optional pass threshold (roll ≥ threshold). */
export function rollDice(dice: string, threshold?: number | null, random: () => number = Math.random): DiceResult {
  const sides = parseInt(String(dice).replace(/\D/g, ''), 10) || 20
  const r = random()
  const roll = Math.min(sides, Math.floor((Number.isFinite(r) ? Math.max(0, Math.min(0.999999999, r)) : 0) * sides) + 1)
  const th = threshold != null && threshold > 0 ? Math.round(threshold) : null
  const pass = th != null ? roll >= th : null
  let text = `🎲 [${String(dice).toUpperCase()}] ${roll}`
  if (th != null) text += ` ${pass ? '≥' : '<'} ${th} → ${pass ? '成功' : '失败'}`
  return { dice: String(dice).toUpperCase(), roll, threshold: th, pass, text }
}

/** Tolerant JSON extraction: strips ```json fences/prefix/suffix and takes the first `{` … last `}`. */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = String(text ?? '').replace(/```json/gi, '').replace(/```/g, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1)) as unknown
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Apply the auxiliary state-sync JSON (`{world_state, table, time, event}`) to a conversation → patch. */
export function applyStateSyncJson(conv: Pick<SimulationConversation, 'timeline' | 'timeLabel'>, parsed: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!parsed || typeof parsed !== 'object') return null
  const next: Record<string, unknown> = { stateSyncCount: 0 }
  let changed = false
  if (typeof parsed.world_state === 'string' && parsed.world_state.trim()) {
    next.worldState = parsed.world_state.trim()
    changed = true
  }
  if (parsed.table && typeof parsed.table === 'object' && !Array.isArray(parsed.table)) {
    const tbl: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed.table as Record<string, unknown>)) {
      const s = typeof v === 'string' ? v.trim() : JSON.stringify(v)
      if (s && s !== 'undefined') tbl[k] = s
    }
    if (Object.keys(tbl).length > 0) {
      next.stateTable = tbl
      changed = true
    }
  }
  const time = typeof parsed.time === 'string' && parsed.time.trim() ? parsed.time.trim() : ''
  if (time) {
    next.timeLabel = time
    changed = true
  }
  const event = typeof parsed.event === 'string' && parsed.event.trim() ? parsed.event.trim() : ''
  if (event) {
    next.timeline = [...(conv.timeline || []), { time: time || conv.timeLabel || '当前', event }]
    changed = true
  }
  return changed ? next : null
}

/** Inline post-turn parse: update time label / world state / state table / timeline from the assistant reply. */
export function applyInlinePostTurn(
  conv: Pick<SimulationConversation, 'stateMode' | 'timeLabel' | 'timeline' | 'stateUpdate'>,
  assistantText: string
): Record<string, unknown> | null {
  if (conv.stateUpdate !== 'inline' || !assistantText) return null
  const next: Record<string, unknown> = {}
  const time = parseTimeLabel(assistantText, conv.timeLabel || '')
  const timeChanged = time !== '' && time !== (conv.timeLabel || '')
  if (timeChanged) next.timeLabel = time
  const stateText = parseStateText(assistantText)
  if (stateText && conv.stateMode === 'text') next.worldState = stateText
  const table = parseStateTable(assistantText)
  if (table && conv.stateMode === 'table') next.stateTable = table
  const tl = parseTimelineLines(assistantText, time || conv.timeLabel || '当前')
  if (tl.length > 0) next.timeline = [...(conv.timeline || []), ...tl]
  return Object.keys(next).length > 0 ? next : null
}

export interface AfterTurnPlan {
  patch: Record<string, unknown>
  actions: Array<'inline-state' | 'state-sync-due' | 'anchor-due' | 'summary-due'>
}

/**
 * Per-turn post-processing plan (old `afterTurn` + `updateStateAndTimeline` + `summarizeIfNeeded` accounting):
 *  - inline    : parse the reply into state/time/timeline now;
 *  - every     : raise `stateSyncDue` (auxiliary state-sync pass owed);
 *  - lazy      : count turns, raise `stateSyncDue` and reset the counter every {@link LAZY_SYNC_INTERVAL};
 *  - anchor    : raise `anchorDue` when messages since the last anchor ≥ {@link ANCHOR_INTERVAL};
 *  - summary   : raise `summaryDue` when messages since the last summary ≥ {@link SUMMARIZE_THRESHOLD}.
 */
export function planAfterTurn(conv: SimulationConversation, input: { messageCount: number; lastAssistantText?: string }): AfterTurnPlan {
  const patch: Record<string, unknown> = {}
  const actions: AfterTurnPlan['actions'] = []
  const messageCount = Number.isFinite(input.messageCount) ? Math.max(0, Math.floor(input.messageCount)) : 0

  switch (conv.stateUpdate) {
    case 'inline': {
      const inlinePatch = applyInlinePostTurn(conv, input.lastAssistantText ?? '')
      if (inlinePatch) {
        Object.assign(patch, inlinePatch)
        actions.push('inline-state')
      }
      break
    }
    case 'every': {
      patch.stateSyncDue = true
      actions.push('state-sync-due')
      break
    }
    case 'lazy': {
      const count = (typeof conv.stateSyncCount === 'number' ? conv.stateSyncCount : 0) + 1
      if (count >= LAZY_SYNC_INTERVAL) {
        patch.stateSyncCount = 0
        patch.stateSyncDue = true
        actions.push('state-sync-due')
      } else {
        patch.stateSyncCount = count
      }
      break
    }
  }

  if (messageCount - (conv.anchor_msg_count ?? 0) >= ANCHOR_INTERVAL) {
    patch.anchorDue = true
    actions.push('anchor-due')
  }
  if (messageCount - (conv.summary_msg_count ?? 0) >= SUMMARIZE_THRESHOLD) {
    patch.summaryDue = true
    actions.push('summary-due')
  }
  return { patch, actions }
}

// ── injection assembly (8KB cap) ─────────────────────────────────────────────

export interface SimSection {
  kind: 'instructions' | 'state' | 'summary' | 'note'
  text: string
}

function utf8Length(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const full = utf8Length(text)
  if (full <= maxBytes) return { text, truncated: false }
  if (maxBytes <= 0) return { text: '', truncated: true }
  let bytes = 0
  let end = 0
  while (end < text.length) {
    const code = text.charCodeAt(end)
    let size: number
    let step = 1
    if (code < 0x80) size = 1
    else if (code < 0x800) size = 2
    else if (code >= 0xd800 && code <= 0xdbff && end + 1 < text.length && text.charCodeAt(end + 1) >= 0xdc00 && text.charCodeAt(end + 1) <= 0xdfff) {
      size = 4
      step = 2
    } else if (code >= 0xd800 && code <= 0xdfff) size = 1
    else size = 3
    if (bytes + size > maxBytes) break
    bytes += size
    end += step
  }
  return { text: text.slice(0, end), truncated: true }
}

/** Join sections under a hard UTF-8 byte cap (first overflowing section is truncated, the rest dropped). */
export function capSimSections(sections: SimSection[], maxBytes: number): { text: string; bytes: number; truncated: boolean; included: SimSection['kind'][] } {
  const TRUNC_MARK = '\n…[truncated]'
  const markBytes = utf8Length(TRUNC_MARK)
  let out = ''
  let used = 0
  let truncated = false
  const included: SimSection['kind'][] = []
  for (const section of sections) {
    const text = (section.text ?? '').trim()
    if (!text) continue
    const sep = out.length > 0 ? '\n\n' : ''
    const sepBytes = utf8Length(sep)
    const sectionBytes = utf8Length(text)
    if (used + sepBytes + sectionBytes <= maxBytes) {
      out += sep + text
      used += sepBytes + sectionBytes
      included.push(section.kind)
      continue
    }
    const room = maxBytes - used - sepBytes
    if (room > markBytes + 16) {
      const piece = truncateUtf8(text, room - markBytes)
      out += sep + piece.text + TRUNC_MARK
      used += sepBytes + utf8Length(piece.text) + markBytes
      included.push(section.kind)
    }
    truncated = true
    break
  }
  return { text: out, bytes: used, truncated, included }
}

function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export interface SimInjectionReceipt {
  plugin: 'kernel-sim'
  kind: 'sim'
  bytes: number
  chars: number
  hash: string
  sections: string[]
  truncated: boolean
  type: SimType
  stateMode: SimStateMode
  pacing: SimPacing
  stateUpdate: SimStateUpdate
  turn: number | null
}

export interface SimInjectionResult {
  text: string
  bytes: number
  truncated: boolean
  receipt: SimInjectionReceipt
}

/** Build one simulation injection (≤8KB) for a `mychat-sim` step. Pure & deterministic. */
export function buildSimInjection(input: { conv: SimulationConversation; maxBytes?: number; turn?: number | null }): SimInjectionResult {
  const maxBytes = typeof input.maxBytes === 'number' && input.maxBytes > 0 ? input.maxBytes : SIM_INJECTION_MAX_BYTES
  const parts = buildSimSystemParts({ conv: input.conv })
  const sections: SimSection[] = [
    { kind: 'instructions', text: parts.stableSystem },
    { kind: 'state', text: parts.stateBlock },
    { kind: 'summary', text: parts.summary ? `【对话摘要】\n${parts.summary}` : '' },
    { kind: 'note', text: parts.note ? `【作者注】\n${parts.note}` : '' },
  ]
  const capped = capSimSections(sections, maxBytes)
  return {
    text: capped.text,
    bytes: capped.bytes,
    truncated: capped.truncated,
    receipt: {
      plugin: 'kernel-sim',
      kind: 'sim',
      bytes: capped.bytes,
      chars: capped.text.length,
      hash: fnv1aHex(capped.text),
      sections: capped.included,
      truncated: capped.truncated,
      type: input.conv.type,
      stateMode: input.conv.stateMode,
      pacing: input.conv.pacing,
      stateUpdate: input.conv.stateUpdate,
      turn: typeof input.turn === 'number' ? input.turn : null,
    },
  }
}

/** Message `source` for the injected simulation snapshot (kind `mychat-sim`, receipt in `source.injections`). */
export function buildSimInjectedSource(receipt: SimInjectionReceipt, text: string): {
  kind: string
  form: 'snapshot'
  sections: Array<{ name: string; text: string }>
  injections: SimInjectionReceipt[]
} {
  return {
    kind: SIM_INJECTION_SOURCE_KIND,
    form: 'snapshot',
    sections: [{ name: SIM_INJECTION_SOURCE_KIND, text }],
    injections: [receipt],
  }
}

/** Prompt for a time-step round (`【时间推进】经过 <duration>…`). */
export function timeStepPrompt(duration: string): string {
  return `【时间推进】经过 ${String(duration ?? '').trim()},请推演此间发生的事件,并更新当前时间。`
}

/** Auto-round plan: requested rounds (or the conversation's `autoRounds`), clamped to 1..10. */
export function planAutoRounds(conv: Pick<SimulationConversation, 'autoRounds'> | null | undefined, requested?: number | null): number {
  const raw = requested != null ? requested : conv?.autoRounds ?? 1
  const n = Math.floor(Number(raw))
  if (!Number.isFinite(n) || n < 1) return 1
  return Math.min(10, n)
}

/** System prompt for the auxiliary state-sync pass (old `updateStateAndTimeline` system text). */
export const STATE_SYNC_SYSTEM_PROMPT =
  '你是推演世界状态同步器。根据最近的推演内容,提取当前世界状态与关键事件。只输出一个 JSON 对象,不要任何其他文字或 markdown 包裹。格式:' +
  '{"world_state":"2-4句当前局面概括","table":{"键":"值"},"time":"当前时间标签","event":"本次关键事件一句话"}。' +
  'world_state 用中文;table 只在存在明确数值/状态(兵力、资源、士气等)时给出,否则为 {};time 与上一时间不同则更新,相同可省略;event 概括本次最重要进展。'

/** Transcript builder for the auxiliary state-sync / summary passes (last N messages, 800 chars each, ≤9000). */
export function buildSimTranscript(messages: Array<{ role: string; content: string }>, limit = 10): string {
  return messages
    .slice(-limit)
    .map((m) => `${m.role === 'user' ? '玩家' : '推演'}：\n${String(m.content ?? '').slice(0, 800)}`)
    .join('\n\n---\n\n')
    .slice(0, 9000)
}

/** Extract plain text from a DSH message (text blocks only). */
export function simMessageText(message: unknown): string {
  if (!message || typeof message !== 'object') return ''
  const content = (message as any).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block: any) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text)
    .join('')
}
