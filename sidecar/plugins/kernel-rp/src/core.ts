/**
 * @mychat/kernel-rp — dependency-free engine for the role-play injection plugin (00-FREEZE FR-AGENT-3,
 * §6.1 preset `mychat-tavern`; owner W5-E).
 *
 * Ported verbatim from the v0.5.0 pure prompt modules (`src/lib/rp-prompt/*`, `src/stores/tavern/{assembly,prompt}.ts`,
 * `src/lib/preset-roster.ts`) so the new kernel produces the same role-play context:
 *
 *   stable part : card system_prompt (highest priority) > roster (enabled PromptPreset entries) > single preset > fallback
 *                 + persona block + post_history_instructions + session base system prompt
 *   dynamic tail: pinned, depth prompt (active once history ≥ depth), lorebook hits (scan/recursion/selective/
 *                 probability/min_activations/sticky/cooldown/budget), summary, Data-Bank attachments, author's note
 *   group chat  : all member cards as role definitions + merged lorebooks + speaker queue hint
 *
 * The old engine could splice author notes / depth prompts between history messages; the DSH agent loop
 * appends pre-step injections after the step input and never rewrites committed log events, so the whole
 * role-play context is folded into ONE injected snapshot message (capped at 8KB per injection, FR-AGENT-3).
 *
 * This file has no runtime imports: `index.ts` wires it into `agent/pre-step` and the `mychat/message-meta`
 * receipt; unit tests import the built `lib/pure.js` directly.
 */

export const PACKAGE = '@mychat/kernel-rp'
export const RP_INJECTION_SOURCE_KIND = 'mychat-rp'
export const RP_META_EVENT_TYPE = 'mychat/message-meta'
/** FR-AGENT-3 hard ceiling: injected content ≤ 8KB per injection. */
export const RP_INJECTION_MAX_BYTES = 8192

// ── types (mirrors v0.5.0 src/types/character.ts) ─────────────────────────────

export interface LoreEntry {
  keys: string[]
  keyssecondary?: string[]
  content: string
  constant?: boolean
  selective?: boolean
  insertion_order?: number
  position?: string
  enabled?: boolean
  comment?: string
  case_sensitive?: boolean
  probability?: number
  recursive?: boolean
  regex?: boolean
  match_whole_words?: boolean
  min_activations?: number
  sticky?: boolean
  cooldown?: number
}

export interface CharacterBook {
  name?: string
  description?: string
  scan_depth?: number
  token_budget?: number
  entries: LoreEntry[]
}

export interface CharacterCard {
  id: string
  name: string
  description: string
  personality: string
  scenario: string
  mes_example: string
  first_mes: string
  system_prompt: string
  post_history_instructions: string
  character_book?: CharacterBook
  depth_prompt?: { depth: number; prompt: string }
  lorebookIds?: string[]
  [key: string]: unknown
}

export interface Persona {
  id: string
  name: string
  description: string
  lorebookIds?: string[]
  lorebookId?: string
  [key: string]: unknown
}

export interface PromptPreset {
  id: string
  name?: string
  template: string
  enabled?: boolean
  group?: string
  order?: number
  [key: string]: unknown
}

export interface PresetRosterIndex {
  groupOrder: string[]
  entryOrder: Record<string, string[]>
  updated_at?: string
}

export interface TimedLoreState {
  stickyContents: string[]
  cooldownLeft: Record<string, number>
}

export interface LoreCollectResult {
  text: string
  stickyHits: string[]
  cooldownHits: Record<string, number>
}

export interface RpMessage {
  role: string
  content: string
}

export interface RpConversationMeta {
  variables?: Record<string, string> | null
  timedLore?: TimedLoreState | null
  pinned?: string | null
  summary?: string | null
  note?: string | null
  note_depth?: number | null
  note_position?: 'in_chat' | 'prompt' | null
  note_role?: 'system' | 'user' | 'assistant' | null
  attachments?: Array<{ id?: string; name: string; content: string }> | null
}

// ── macros ────────────────────────────────────────────────────────────────────

const SWAP_VARS_MAX_PASSES = 5

/** Replace `{{key}}` macros iteratively until stable (max 5 passes, T-115: card fields may re-reference macros). */
export function swapVars(text: string, vars: Record<string, string>): string {
  let out = text
  for (let pass = 0; pass < SWAP_VARS_MAX_PASSES; pass++) {
    let next = out
    for (const [key, value] of Object.entries(vars)) {
      next = next.split(`{{${key}}}`).join(value)
    }
    if (next === out) return out
    out = next
  }
  return out
}

/** Session variable macros `{{var::name}}` / `{{getvar::name}}` (undefined variables → empty string). */
export function resolveVarMacros(text: string, vars: Record<string, string> | null | undefined): string {
  if (!text || !vars) return text
  return text.replace(/\{\{var::([^}]+)\}\}|\{\{getvar::([^}]+)\}\}/g, (_m, a: string, b: string) => {
    const key = (a || b || '').trim()
    return key ? (vars[key] ?? '') : ''
  })
}

// ── lorebook (src/lib/rp-prompt/lorebook.ts) ─────────────────────────────────

const SCAN_DEPTH_DEFAULT = 8
const CHAR_BUDGET_DEFAULT = 1500
const RECURSION_MAX = 2
const REGEX_MAX_LENGTH = 500
const regexCache = new Map<string, RegExp | null>()

/** Compile a lorebook regex keyword; bad/overlong patterns return null (caller falls back to literal match). */
export function compileRegex(source: string, flags: string): RegExp | null {
  if (typeof source !== 'string' || source.length === 0 || source.length > REGEX_MAX_LENGTH) return null
  const cacheKey = flags + '\u0000' + source
  const cached = regexCache.get(cacheKey)
  if (cached !== undefined) return cached
  let compiled: RegExp | null
  try {
    compiled = new RegExp(source, flags)
  } catch {
    compiled = null
  }
  if (regexCache.size > 2000) regexCache.clear()
  regexCache.set(cacheKey, compiled)
  return compiled
}

/** Deterministic pseudo-random by content hash (DJB2 xor, same input → same decision, keeps prefix caches stable). */
export function deterministicHit(text: string, prob: number): boolean {
  if (prob >= 100) return true
  if (prob <= 0) return false
  let h = 5381
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0
  }
  const v = (h >>> 0) % 100
  return v < prob
}

function literalMatch(key: string, text: string, caseSensitive: boolean, wholeWords?: boolean): boolean {
  if (wholeWords && /^[A-Za-z0-9_]+$/.test(key)) {
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`\\b${esc}\\b`, caseSensitive ? '' : 'i').test(text)
  }
  return caseSensitive ? text.includes(key) : text.toLowerCase().includes(key.toLowerCase())
}

function entryMatches(keys: string[], text: string, caseSensitive: boolean, regex?: boolean, wholeWords?: boolean): boolean {
  if (regex) {
    return keys.some((k) => {
      const t = k.trim()
      if (!t) return false
      const re = compileRegex(t, caseSensitive ? '' : 'i')
      if (!re) return literalMatch(t, text, caseSensitive, wholeWords)
      return re.test(text)
    })
  }
  return keys.some((k) => {
    const t = k.trim()
    return t !== '' && literalMatch(t, text, caseSensitive, wholeWords)
  })
}

function countOccurrences(key: string, text: string, caseSensitive: boolean, wholeWords?: boolean): number {
  if (wholeWords && /^[A-Za-z0-9_]+$/.test(key)) {
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`\\b${esc}\\b`, caseSensitive ? 'g' : 'gi')
    return (text.match(re) || []).length
  }
  // v0.6.0 fix: honour case_sensitive for plain keywords too (v0.5.0 always lower-cased here while
  // literalMatch respected the flag, so the min-activations path disagreed with the basic path).
  const haystack = caseSensitive ? text : text.toLowerCase()
  const needle = caseSensitive ? key : key.toLowerCase()
  let count = 0
  let idx = 0
  while (idx < haystack.length) {
    const at = haystack.indexOf(needle, idx)
    if (at < 0) break
    count++
    idx = at + Math.max(1, needle.length)
  }
  return count
}

/**
 * Merge lorebooks, activate entries by keyword/constant + advanced WI fields, order by insertion_order and
 * truncate to each book's char budget. Ported verbatim from v0.5.0 `collectLorebookTextWithTimed`.
 */
export function collectLorebookTextWithTimed(
  lorebooks: CharacterBook[],
  recentMessages: RpMessage[],
  currentInput: string,
  timed?: TimedLoreState
): LoreCollectResult {
  const cooldownLeft: Record<string, number> = {}
  if (timed) {
    for (const [key, value] of Object.entries(timed.cooldownLeft || {})) {
      const next = value - 1
      if (next > 0) cooldownLeft[key] = next
    }
  }
  // Cooldown suppresses the keyword-activated source entries; sticky copies always stay in context
  // (v0.6.0 fix: v0.5.0 filtered the synthetic sticky book with the same cooldown predicate, so a
  // sticky entry vanished for its whole cooldown window).
  const books: CharacterBook[] = lorebooks.map((b) => ({
    ...b,
    entries: (b.entries || []).filter((e) => (cooldownLeft[e.content] ?? 0) <= 0),
  }))
  if (timed && Array.isArray(timed.stickyContents) && timed.stickyContents.length > 0) {
    books.push({
      entries: timed.stickyContents.map((content) => ({ keys: [], content, constant: true, insertion_order: -1000 })),
    })
  }

  const hits: Array<{ order: number; content: string }> = []
  const seen = new Set<string>()
  const stickyHits: string[] = []
  const cooldownHits: Record<string, number> = {}

  for (const book of books) {
    const scanDepth = book.scan_depth ?? SCAN_DEPTH_DEFAULT
    const budget = book.token_budget ?? CHAR_BUDGET_DEFAULT
    // scan_depth <= 0 means "do not scan history" (old T-116 fix: slice(-0) would scan everything).
    const scopedMessages = scanDepth > 0 ? recentMessages.slice(-scanDepth) : []
    const scanText = [...scopedMessages.map((m) => m.content), currentInput].join('\n')
    let roundHits: Array<{ order: number; content: string }> = []
    const matchedContents = new Set<string>()

    for (const e of book.entries) {
      if (e.enabled === false) continue
      const constant = e.constant === true
      const minAct = Math.max(1, e.min_activations ?? 1)
      const matched =
        constant ||
        (() => {
          if (e.regex) return entryMatches(e.keys || [], scanText, e.case_sensitive === true, true, e.match_whole_words === true)
          return (e.keys || []).some((k) => {
            const t = k.trim()
            return t !== '' && countOccurrences(t, scanText, e.case_sensitive === true, e.match_whole_words === true) >= minAct
          })
        })()
      if (!matched) continue
      if (!constant && e.selective && e.keyssecondary && e.keyssecondary.length > 0) {
        if (!entryMatches(e.keyssecondary, scanText, e.case_sensitive === true, e.regex === true, e.match_whole_words === true)) continue
      }
      const prob = e.probability ?? 100
      const keysText = (e.keys || []).join(',')
      if (!deterministicHit(`${scanText}\u0000${e.content}\u0000${keysText}`, prob)) continue
      matchedContents.add(e.content)
      if (!seen.has(e.content)) {
        seen.add(e.content)
        roundHits.push({ order: e.insertion_order ?? 0, content: e.content })
        if (e.sticky === true) stickyHits.push(e.content)
        if (typeof e.cooldown === 'number' && e.cooldown > 0) cooldownHits[e.content] = e.cooldown
      }
    }

    for (let round = 1; round < RECURSION_MAX && roundHits.length > 0; round++) {
      const prevContents = [...matchedContents]
      if (prevContents.length === 0) break
      matchedContents.clear()
      const added: Array<{ order: number; content: string }> = []
      for (const e of book.entries) {
        if (e.enabled === false || e.recursive !== true) continue
        if (seen.has(e.content)) continue
        const matched = entryMatches(e.keys || [], prevContents.join('\n'), e.case_sensitive === true, e.regex === true, e.match_whole_words === true)
        if (!matched) continue
        const prob = e.probability ?? 100
        const keysText = (e.keys || []).join(',')
        if (!deterministicHit(`${prevContents.join('\n')}\u0000${e.content}\u0000${keysText}`, prob)) continue
        seen.add(e.content)
        matchedContents.add(e.content)
        added.push({ order: e.insertion_order ?? 0, content: e.content })
        if (e.sticky === true) stickyHits.push(e.content)
        if (typeof e.cooldown === 'number' && e.cooldown > 0) cooldownHits[e.content] = e.cooldown
      }
      if (added.length === 0) break
      roundHits = roundHits.concat(added)
    }

    roundHits.sort((a, b) => a.order - b.order)
    let total = 0
    for (const h of roundHits) {
      if (total + h.content.length > budget) break
      hits.push(h)
      total += h.content.length
    }
  }

  return {
    text: hits.length === 0 ? '' : `【世界书 / 世界观设定】\n${hits.map((h) => h.content).join('\n\n')}`,
    stickyHits,
    cooldownHits: { ...cooldownLeft, ...cooldownHits },
  }
}

export function collectLorebookText(lorebooks: CharacterBook[], recentMessages: RpMessage[], currentInput: string, timed?: TimedLoreState): string {
  return collectLorebookTextWithTimed(lorebooks, recentMessages, currentInput, timed).text
}

// ── preset roster (src/lib/preset-roster.ts) ─────────────────────────────────

export const UNGROUPED = '__ungrouped__'
const ORDER_LAST = Number.MAX_SAFE_INTEGER

export function isEntryEnabled(p: Pick<PromptPreset, 'enabled'>): boolean {
  return p.enabled === true
}
function orderOf(p: Pick<PromptPreset, 'order'>): number {
  return Number.isFinite(p.order) ? (p.order as number) : ORDER_LAST
}
function groupOf(p: Pick<PromptPreset, 'group'>): string {
  return typeof p.group === 'string' && p.group.length > 0 ? p.group : UNGROUPED
}
function sortByOrderThenId(list: PromptPreset[]): PromptPreset[] {
  return [...list].sort((a, b) => {
    const d = orderOf(a) - orderOf(b)
    if (d !== 0) return d
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}
function orderedGroupKeys(keys: string[], declared: string[]): string[] {
  const rank = new Map<string, number>()
  declared.forEach((k, i) => {
    if (!rank.has(k)) rank.set(k, i)
  })
  return keys.sort((a, b) => {
    if (a === UNGROUPED || b === UNGROUPED) return a === b ? 0 : a === UNGROUPED ? 1 : -1
    const ra = rank.get(a)
    const rb = rank.get(b)
    if (ra !== undefined || rb !== undefined) return (ra ?? declared.length) - (rb ?? declared.length)
    return a < b ? -1 : a > b ? 1 : 0
  })
}

/** Concatenate enabled roster entries in (group → order → id) order, independent of input array order. */
export function assembleRoster(presets: PromptPreset[], index?: PresetRosterIndex | null): string {
  const declared = index?.groupOrder ?? []
  const buckets = new Map<string, PromptPreset[]>()
  for (const p of presets) {
    if (!isEntryEnabled(p)) continue
    const g = groupOf(p)
    const arr = buckets.get(g)
    if (arr) arr.push(p)
    else buckets.set(g, [p])
  }
  if (buckets.size === 0) return ''
  const out: string[] = []
  for (const key of orderedGroupKeys([...buckets.keys()], declared)) {
    for (const p of sortByOrderThenId(buckets.get(key) ?? [])) {
      const t = (p.template ?? '').trim()
      if (t.length > 0) out.push(t)
    }
  }
  return out.join('\n\n')
}

// ── prompt builders (src/lib/rp-prompt/{build,group,inject}.ts, stores/tavern/{assembly,prompt}.ts) ──

const FALLBACK_RP_TEMPLATE = '你扮演 {{char}}。{{description}} {{personality}} {{scenario}} 与 {{user}} 对话,保持角色。'

/** Single-character three-part build (stable prefix / lorebook tail / summary tail). */
export function buildRpSystemParts(ctx: {
  card: CharacterCard
  persona?: Persona | null
  preset?: PromptPreset | PromptPreset[] | null
  rosterIndex?: PresetRosterIndex | null
  baseSystemPrompt?: string
  lorebooks: CharacterBook[]
  recentMessages: RpMessage[]
  currentInput: string
  summary?: string
  timed?: TimedLoreState
  now?: Date
}): { stableSystem: string; lorebook: string; summary: string; depthPrompt?: { depth: number; prompt: string }; timedResult: LoreCollectResult } {
  const { card, persona, preset, baseSystemPrompt, lorebooks, recentMessages, currentInput, timed } = ctx
  const user = persona?.name || 'User'
  const char = card.name || 'Character'
  const personaBlock = persona && persona.description ? `【我的身份】\nYou are ${persona.name}. ${persona.description}` : ''
  const now = ctx.now ?? new Date()

  const vars: Record<string, string> = {
    char,
    user,
    description: card.description || '',
    personality: card.personality || '',
    scenario: card.scenario || '',
    mes_example: card.mes_example || '',
    first_mes: card.first_mes || '',
    system_prompt: baseSystemPrompt || '',
    persona: personaBlock,
    lorebook: '',
    summary: '',
    time: now.toLocaleString('zh-CN'),
  }

  let template = ''
  if (card.system_prompt && card.system_prompt.trim()) {
    template = card.system_prompt
  } else {
    const isArray = Array.isArray(preset)
    const rosterText = isArray ? assembleRoster(preset, ctx.rosterIndex) : ''
    const singleText = isArray ? '' : (preset?.template ?? '')
    template = (rosterText.trim() || singleText || FALLBACK_RP_TEMPLATE) as string
  }

  let stable = swapVars(template, vars)
  if (personaBlock && !/\{\{persona\}\}/.test(template)) stable = `${stable}\n\n${personaBlock}`
  if (card.post_history_instructions && card.post_history_instructions.trim()) {
    stable = `${stable}\n\n${swapVars(card.post_history_instructions, vars)}`
  }
  if (baseSystemPrompt && baseSystemPrompt.trim() && !/\{\{system_prompt\}\}/.test(template)) {
    stable = `${stable}\n\n${baseSystemPrompt}`
  }

  const loreResult = collectLorebookTextWithTimed(lorebooks, recentMessages, currentInput, timed)
  const depthRaw = card.depth_prompt?.prompt?.trim()
  return {
    stableSystem: stable,
    lorebook: loreResult.text,
    summary: (ctx.summary ?? '').trim(),
    timedResult: loreResult,
    depthPrompt: depthRaw ? { depth: Math.max(0, Math.floor(card.depth_prompt!.depth)), prompt: swapVars(card.depth_prompt!.prompt, vars) } : undefined,
  }
}

export function buildRpSystemPrompt(ctx: Parameters<typeof buildRpSystemParts>[0]): string {
  const { stableSystem, lorebook, summary, depthPrompt } = buildRpSystemParts(ctx)
  let rp = stableSystem
  if (depthPrompt) rp = `${rp}\n\n【深度提示词】\n${depthPrompt.prompt}`
  if (lorebook) rp = `${rp}\n\n${lorebook}`
  if (summary) rp = `${rp}\n\n【对话摘要】\n${summary}`
  return rp
}

/** Group-chat multi-character build (cards + merged lorebooks incl. each card's embedded book + queue hint). */
export function buildGroupSystemParts(ctx: {
  cards: CharacterCard[]
  persona?: Persona | null
  personaName?: string
  lorebooks: CharacterBook[]
  recentMessages: RpMessage[]
  currentInput: string
  summary?: string
  timed?: TimedLoreState
  queueCharName?: string
}): { stableSystem: string; lorebook: string; summary: string; timedResult: LoreCollectResult } {
  const { cards, persona, personaName, lorebooks, recentMessages, currentInput, summary } = ctx
  const user = personaName || persona?.name || 'User'
  const roleDefs = cards
    .map((c) => [`### ${c.name}`, `描述: ${c.description}`, `性格: ${c.personality}`, `场景: ${c.scenario}`].filter(Boolean).join('\n'))
    .join('\n\n')
  const ownBooks = cards.map((c) => c.character_book).filter((b): b is CharacterBook => !!b)
  const loreResult = collectLorebookTextWithTimed([...lorebooks, ...ownBooks], recentMessages, currentInput, ctx.timed)
  const personaBlock = persona?.description ? `【我的身份】\nYou are ${persona.name}. ${persona.description}` : ''
  const stable = [
    '这是群聊角色扮演场景。以下是所有在场角色:',
    '',
    roleDefs,
    '',
    personaBlock,
    '',
    '规则:',
    '1. 每次回复由【一个】角色发出,保持该角色的身份与口吻。',
    '2. 回复必须以 `【角色名】` 开头(角色名取自上面的角色列表),然后才是内容。',
    '3. 必要时可描写动作/神态,但不要替其他角色或 {{user}} 说话。',
    `4. 你是 ${user} 的对话对象。`,
    ...(ctx.queueCharName ? [`5. 这一轮轮到 ${ctx.queueCharName} 发言,其他角色不要抢话。`] : []),
  ]
    .filter(Boolean)
    .join('\n')
  return {
    stableSystem: swapVars(stable, { user, char: cards[0]?.name || '角色' }),
    lorebook: loreResult.text,
    summary: (summary ?? '').trim(),
    timedResult: loreResult,
  }
}

/** Depth-prompt injection into an assembled message list (kept for API parity / panel context viewer). */
export function injectDepthPrompt(messages: RpMessage[], depthPrompt: { depth: number; prompt: string } | undefined, historyLen: number): RpMessage[] {
  if (!depthPrompt || !depthPrompt.prompt.trim()) return messages
  if (historyLen < depthPrompt.depth) return messages
  const at = Math.min(1 + depthPrompt.depth, messages.length)
  return [...messages.slice(0, at), { role: 'system', content: `【深度提示词】\n${depthPrompt.prompt.trim()}` }, ...messages.slice(at)]
}

export interface AuthorNoteConfig {
  text: string
  depth?: number
  position?: 'in_chat' | 'prompt'
  role?: 'system' | 'user' | 'assistant'
}

/** Author's-note injection into an assembled message list (kept for API parity / panel context viewer). */
export function injectAuthorNote(messages: RpMessage[], note: AuthorNoteConfig | undefined): RpMessage[] {
  if (!note || !note.text || !note.text.trim()) return messages
  const text = note.text.trim()
  const role = note.role || 'system'
  const content = role === 'system' ? `【作者注】\n${text}` : text
  const base: RpMessage = { role, content }
  if (note.position === 'in_chat') {
    const depth = Math.max(0, note.depth ?? 4)
    const at = Math.min(1 + depth, messages.length)
    return [...messages.slice(0, at), base, ...messages.slice(at)]
  }
  const lastUser = messages.map((m) => m.role).lastIndexOf('user')
  const at = lastUser >= 0 ? lastUser : messages.length
  return [...messages.slice(0, at), base, ...messages.slice(at)]
}

/** Three-part API message assembly: system(stable) → pinned → history → lorebook → summary → attachments → user. */
export function assembleApiMessages(args: {
  stableSystem: string
  pinned?: string
  history: readonly RpMessage[]
  lorebook?: string
  summary?: string
  attachmentBlock?: string
  userContent: string
}): RpMessage[] {
  const out: RpMessage[] = [{ role: 'system', content: args.stableSystem }]
  if (args.pinned && args.pinned.trim()) out.push({ role: 'system', content: `【钉住】\n${args.pinned.trim()}` })
  out.push(...args.history.map((m) => ({ role: m.role, content: m.content })))
  if (args.lorebook) out.push({ role: 'system', content: args.lorebook })
  if (args.summary) out.push({ role: 'system', content: `【对话摘要】\n${args.summary}` })
  if (args.attachmentBlock) out.push({ role: 'system', content: args.attachmentBlock })
  out.push({ role: 'user', content: args.userContent })
  return out
}

/** Apply session `{{var::x}}` macros to message contents (no variables → zero-cost passthrough). */
export function resolveConversationVars(messages: RpMessage[], variables: Record<string, string> | null | undefined): RpMessage[] {
  if (!variables || Object.keys(variables).length === 0) return messages
  return messages.map((m) => ({ role: m.role, content: resolveVarMacros(m.content, variables) }))
}

/** Merge timed-lore state: sticky union + surviving/new cooldowns. */
export function mergeTimedLore(prev: TimedLoreState | null | undefined, result: LoreCollectResult): TimedLoreState {
  return {
    stickyContents: [...new Set([...(prev?.stickyContents || []), ...result.stickyHits])],
    cooldownLeft: { ...result.cooldownHits },
  }
}

/** Data Bank / chat attachments block (injected at the dynamic tail). */
export function buildAttachmentBlock(attachments: Array<{ name: string; content: string }> | null | undefined): string {
  const atts = (attachments || []).filter((a) => a && typeof a.name === 'string' && a.name.trim() && typeof a.content === 'string' && a.content.trim())
  if (atts.length === 0) return ''
  return `【数据银行 / 聊天附件】\n` + atts.map((a) => `--- ${a.name} ---\n${a.content}`).join('\n\n')
}

/** Collect lorebooks from all five v0.5 sources in the fixed order (global → card embedded → by-id set). */
export function collectLorebooks(args: {
  globalLorebook: CharacterBook | null | undefined
  card: Pick<CharacterCard, 'character_book' | 'lorebookIds'>
  enabledIds: readonly string[]
  personaIds: readonly string[]
  convIds: readonly string[]
  byId: Record<string, CharacterBook | undefined>
}): CharacterBook[] {
  const activeIds = new Set<string>([...args.enabledIds, ...args.personaIds, ...args.convIds, ...(args.card.lorebookIds || [])])
  return [args.globalLorebook, args.card.character_book, ...[...activeIds].map((id) => args.byId[id])].filter((b): b is CharacterBook => !!b)
}

// ── injection assembly with the 8KB cap ─────────────────────────────────────

function utf8Length(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

/** Truncate a string so that its UTF-8 encoding fits `maxBytes` (never splits a surrogate pair). */
export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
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

export interface RpSection {
  kind: 'card-prompt' | 'group' | 'pinned' | 'depth-prompt' | 'lorebook' | 'summary' | 'attachments' | 'note'
  text: string
}

/** Join sections with a hard UTF-8 byte cap (first section may be truncated; later ones dropped when no room). */
export function capSections(sections: RpSection[], maxBytes: number): { text: string; bytes: number; truncated: boolean; included: RpSection['kind'][] } {
  const TRUNC_MARK = '\n…[truncated]'
  const markBytes = utf8Length(TRUNC_MARK)
  let out = ''
  let used = 0
  let truncated = false
  const included: RpSection['kind'][] = []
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

/** FNV-1a 32-bit hex (content receipt for `mychat/message-meta.injections`, not a security hash). */
export function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export interface RpInjectionInput {
  kind?: 'single' | 'group'
  card?: CharacterCard | null
  cards?: CharacterCard[]
  speaker?: string | null
  persona?: Persona | null
  presets?: PromptPreset[] | null
  rosterIndex?: PresetRosterIndex | null
  baseSystemPrompt?: string
  lorebooks: CharacterBook[]
  recentMessages: RpMessage[]
  currentInput: string
  conversation?: RpConversationMeta | null
  now?: Date
  maxBytes?: number
}

export interface RpInjectionReceipt {
  plugin: 'kernel-rp'
  kind: 'rp' | 'group'
  bytes: number
  chars: number
  hash: string
  sections: string[]
  truncated: boolean
  lorebookHits: number
  stickyHits: number
  speaker: string | null
}

export interface RpInjectionResult {
  text: string
  bytes: number
  truncated: boolean
  receipt: RpInjectionReceipt
  timedResult: LoreCollectResult
  /** Next persisted timed-lore state when the conversation carries one (null when nothing changed). */
  nextTimedLore: TimedLoreState | null
  /** Next group-chat speaker queue (null for single chat / manual mode). */
  nextQueue: { queueIndex: number; activeCharId: string | null; speaker: string | null } | null
}

/**
 * Build one role-play injection for a `mychat-tavern` step. Pure: no I/O, deterministic for fixed `now`.
 * Never throws for missing/partial cards — returns an empty text when there is nothing to inject.
 */
export function buildRpInjection(input: RpInjectionInput): RpInjectionResult {
  const kind = input.kind ?? 'single'
  const conversation = input.conversation ?? {}
  const now = input.now ?? new Date()
  const maxBytes = typeof input.maxBytes === 'number' && input.maxBytes > 0 ? input.maxBytes : RP_INJECTION_MAX_BYTES
  const timed = conversation.timedLore ?? undefined
  const sections: RpSection[] = []
  let timedResult: LoreCollectResult = { text: '', stickyHits: [], cooldownHits: preserveCooldown(timed) }
  let nextQueue: RpInjectionResult['nextQueue'] = null
  let speaker: string | null = null

  if (kind === 'group') {
    const cards = (input.cards || []).filter(Boolean)
    if (cards.length === 0) {
      return emptyResult('group', timed, maxBytes)
    }
    speaker = input.speaker ?? cards[0]?.name ?? null
    const parts = buildGroupSystemParts({
      cards,
      persona: input.persona ?? null,
      lorebooks: input.lorebooks,
      recentMessages: input.recentMessages,
      currentInput: input.currentInput,
      summary: conversation.summary ?? '',
      timed,
      queueCharName: speaker ?? undefined,
    })
    timedResult = parts.timedResult
    sections.push({ kind: 'group', text: parts.stableSystem })
    pushTailSections(sections, conversation, parts.lorebook, parts.summary, undefined)
  } else {
    const card = input.card
    if (!card) return emptyResult('single', timed, maxBytes)
    const parts = buildRpSystemParts({
      card,
      persona: input.persona ?? null,
      preset: input.presets ?? null,
      rosterIndex: input.rosterIndex ?? null,
      baseSystemPrompt: input.baseSystemPrompt ?? '',
      lorebooks: input.lorebooks,
      recentMessages: input.recentMessages,
      currentInput: input.currentInput,
      summary: conversation.summary ?? '',
      timed,
      now,
    })
    timedResult = parts.timedResult
    sections.push({ kind: 'card-prompt', text: parts.stableSystem })
    pushTailSections(sections, conversation, parts.lorebook, parts.summary, parts.depthPrompt, input.recentMessages.length)
  }

  const capped = capSections(sections, maxBytes)
  let text = capped.text
  if (conversation.variables && Object.keys(conversation.variables).length > 0) {
    text = resolveVarMacros(text, conversation.variables)
    // Re-cap after macro expansion (a variable can be larger than its placeholder).
    const bytesAfter = utf8Length(text)
    if (bytesAfter > maxBytes) {
      const cut = truncateUtf8(text, maxBytes - 20)
      text = `${cut.text}\n…[truncated]`
    }
  }
  const bytes = utf8Length(text)
  const metaChanged = JSON.stringify(timedResult.cooldownHits) !== JSON.stringify(preserveCooldown(timed)) || timedResult.stickyHits.some((c) => !(timed?.stickyContents || []).includes(c))
  const nextTimedLore = timed !== undefined || metaChanged ? mergeTimedLore(timed, timedResult) : null

  return {
    text,
    bytes,
    truncated: capped.truncated,
    receipt: {
      plugin: 'kernel-rp',
      kind: kind === 'group' ? 'group' : 'rp',
      bytes,
      chars: text.length,
      hash: fnv1aHex(text),
      sections: capped.included,
      truncated: capped.truncated,
      lorebookHits: countLoreHits(timedResult),
      stickyHits: timedResult.stickyHits.length,
      speaker,
    },
    timedResult,
    nextTimedLore,
    nextQueue,
  }
}

function preserveCooldown(timed: TimedLoreState | undefined): Record<string, number> {
  if (!timed || !timed.cooldownLeft) return {}
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(timed.cooldownLeft)) {
    const next = v - 1
    if (next > 0) out[k] = next
  }
  return out
}

function countLoreHits(result: LoreCollectResult): number {
  if (!result.text) return 0
  // Every hit contributes one entry separated by a blank line under the single header.
  return result.text.split('\n\n').length
}

function pushTailSections(
  sections: RpSection[],
  conversation: RpConversationMeta,
  lorebook: string,
  summary: string,
  depthPrompt: { depth: number; prompt: string } | undefined,
  historyLen?: number
): void {
  if (conversation.pinned && conversation.pinned.trim()) sections.push({ kind: 'pinned', text: `【钉住】\n${conversation.pinned.trim()}` })
  if (depthPrompt && depthPrompt.prompt.trim() && (historyLen === undefined || historyLen >= depthPrompt.depth)) {
    sections.push({ kind: 'depth-prompt', text: `【深度提示词】\n${depthPrompt.prompt.trim()}` })
  }
  if (lorebook) sections.push({ kind: 'lorebook', text: lorebook })
  if (summary) sections.push({ kind: 'summary', text: `【对话摘要】\n${summary}` })
  const attachmentBlock = buildAttachmentBlock(conversation.attachments ?? undefined)
  if (attachmentBlock) sections.push({ kind: 'attachments', text: attachmentBlock })
  if (conversation.note && conversation.note.trim()) sections.push({ kind: 'note', text: `【作者注】\n${conversation.note.trim()}` })
}

function emptyResult(kind: 'single' | 'group', timed: TimedLoreState | undefined, _maxBytes: number): RpInjectionResult {
  return {
    text: '',
    bytes: 0,
    truncated: false,
    receipt: {
      plugin: 'kernel-rp',
      kind: kind === 'group' ? 'group' : 'rp',
      bytes: 0,
      chars: 0,
      hash: fnv1aHex(''),
      sections: [],
      truncated: false,
      lorebookHits: 0,
      stickyHits: 0,
      speaker: null,
    },
    timedResult: { text: '', stickyHits: [], cooldownHits: preserveCooldown(timed) },
    nextTimedLore: timed !== undefined ? { stickyContents: [...(timed.stickyContents || [])], cooldownLeft: preserveCooldown(timed) } : null,
    nextQueue: null,
  }
}

/**
 * Group-chat speaker queue: who speaks next and the next queue index.
 * Manual mode (`autoRespond === false`): the selected `activeCharId` speaks; queue untouched.
 * Auto mode: `groupCharIds[queueIndex]` speaks and the queue advances (wraps around).
 */
export function nextGroupQueue(input: {
  groupCharIds: string[]
  activeCharId?: string | null
  autoRespond?: boolean
  queueIndex?: number | null
}): { speakerId: string | null; nextQueueIndex: number; nextActiveCharId: string | null; speakerIndex: number } {
  const ids = input.groupCharIds || []
  if (ids.length === 0) return { speakerId: null, nextQueueIndex: 0, nextActiveCharId: null, speakerIndex: -1 }
  if (input.autoRespond === true) {
    const raw = Number.isFinite(input.queueIndex) ? Math.floor(input.queueIndex as number) : 0
    const index = ((raw % ids.length) + ids.length) % ids.length
    const next = (index + 1) % ids.length
    return { speakerId: ids[index]!, nextQueueIndex: next, nextActiveCharId: ids[next]!, speakerIndex: index }
  }
  const active = typeof input.activeCharId === 'string' ? input.activeCharId : null
  const speakerId = active !== null && ids.includes(active) ? active : ids[0]!
  const idx = ids.indexOf(speakerId)
  return { speakerId, nextQueueIndex: typeof input.queueIndex === 'number' ? input.queueIndex : idx, nextActiveCharId: speakerId, speakerIndex: idx }
}

/** Build the `mychat/message-meta` payload recorded with each kernel-rp injection (FR-AGENT-3 `injections`). */
export function buildInjectionMetaEvent(input: { messageId: string; kind: 'tavern'; receipt: RpInjectionReceipt; now?: Date; turn?: number; step?: number }): {
  v: 1
  kind: 'tavern'
  messageId: string
  legacyTimestamp: string
  tokenCount: number
  timeParsed: true
  turn?: number
  step?: number
  /** 0.6.0 additive optional field on `mychat/message-meta` (FR-AGENT-3): receipts of injected dynamic context. */
  injections: RpInjectionReceipt[]
} {
  const now = input.now ?? new Date()
  return {
    v: 1,
    kind: input.kind,
    messageId: input.messageId,
    legacyTimestamp: now.toISOString(),
    tokenCount: 0,
    timeParsed: true,
    ...(typeof input.turn === 'number' ? { turn: input.turn } : {}),
    ...(typeof input.step === 'number' ? { step: input.step } : {}),
    injections: [input.receipt],
  }
}

/**
 * Message `source` for the injected snapshot message. DSH records plugin-injected user-role messages as
 * `{kind, form:'snapshot', sections}`; my-chat adds the FR-AGENT-3 `injections` receipt here because a live
 * Session can only append unknown ignorable events under the `plugin:` namespace (see docs/report).
 */
export function buildInjectedSource(receipt: RpInjectionReceipt, text: string): {
  kind: string
  form: 'snapshot'
  sections: Array<{ name: string; text: string }>
  injections: RpInjectionReceipt[]
} {
  return {
    kind: RP_INJECTION_SOURCE_KIND,
    form: 'snapshot',
    sections: [{ name: RP_INJECTION_SOURCE_KIND, text }],
    injections: [receipt],
  }
}

/** Extract plain text from DSH message content blocks (text blocks only; reasoning/tool blocks ignored). */
export function messageText(message: unknown): string {
  if (!message || typeof message !== 'object') return ''
  const content = (message as any).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block: any) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text)
    .join('')
}

/** Text of the claimed user input in a pre-step (excludes runtime context and our own injections). */
export function claimedInputText(messages: unknown[] | undefined): string {
  if (!Array.isArray(messages)) return ''
  const parts: string[] = []
  for (const message of messages) {
    const source = (message as any)?.source
    if (source && (source.kind === RP_INJECTION_SOURCE_KIND || source.kind === 'runtime-context' || source.kind === 'time-context')) continue
    if ((message as any)?.role !== 'user') continue
    parts.push(messageText(message))
  }
  return parts.join('\n').trim()
}
