/**
 * @mychat/kernel-rp — role-play context injection for `mychat-tavern` sessions (00-FREEZE FR-AGENT-3, §6.1; owner W5-E).
 *
 * Mounted as a plain cordis plugin. On `agent/pre-step` (first step of a turn) for a session whose preset is
 * `mychat-tavern` it:
 *   1. reads the session's tavern record + personas + lorebooks + global switches from kernel-chat's `chat`
 *      service (`chat.tavern.getConversation|listLorebooks|listPersonas|getGlobal|patchConversation`, agreed with
 *      W5-D; kernel-chat is the single writer/owner of `mychat_tavern`, so this plugin never opens the domain),
 *   2. reads character cards through the `characters` service (`characters.get`, W5-D) with a read-only file
 *      fallback at `$MYCHAT_DATA_ROOT/files/characters/<id>.json`,
 *   3. builds ONE injected snapshot message with ./core.ts (card prompt + persona + pinned + depth prompt +
 *      lorebook hits + summary + Data-Bank attachments + author's note, or the group-chat prompt with the
 *      speaker-queue hint; hard-capped at 8KB per injection),
 *   4. appends it to the step's messages with `source.kind = 'mychat-rp'` and the FR-AGENT-3 receipt in
 *      `source.injections`, and writes back timed-lore state / the next group speaker to the tavern record.
 *
 * Failure policy: any lookup failure (kernel-chat not mounted, conversation missing, corrupt card) skips the
 * injection for this step and the turn proceeds without it — the plugin never blocks a turn.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  buildInjectedSource,
  buildRpInjection,
  claimedInputText,
  collectLorebooks,
  messageText,
  nextGroupQueue,
  RP_INJECTION_SOURCE_KIND,
} from './core'
import type { CharacterBook, CharacterCard, LoreEntry, Persona, PresetRosterIndex, PromptPreset, RpConversationMeta, RpInjectionResult } from './core'

export const name = 'kernel-rp'
export const inject = ['sessionProjections']

const MAX_HISTORY = 64
const MAX_PRESET_FILES = 500
const MAX_PRESET_FILE_BYTES = 2 * 1024 * 1024

/** Recent conversation messages folded from the session log (for lorebook keyword scanning + depth prompt). */
export const rpHistoryProjection = {
  key: 'mychatRpHistory',
  stateVersion: 1,
  stateSchema: z.object({ messages: z.array(z.object({ role: z.string(), content: z.string() })) }),
  init: () => ({ messages: [] as Array<{ role: string; content: string }> }),
  apply: (state: { messages: Array<{ role: string; content: string }> }, event: any) => {
    if (event.type === 'user/message') {
      const kind = event.data?.source?.kind
      if (kind === 'runtime-context' || kind === RP_INJECTION_SOURCE_KIND) return state
      const text = messageText(event.data)
      if (!text) return state
      return { messages: [...state.messages, { role: 'user', content: text }].slice(-MAX_HISTORY) }
    }
    if (event.type === 'assistant/message') {
      const text = messageText(event.data?.message)
      if (!text) return state
      return { messages: [...state.messages, { role: 'assistant', content: text }].slice(-MAX_HISTORY) }
    }
    return state
  },
}

function safeGet(ctx: any, key: string): any {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key) : undefined
  } catch {
    return undefined
  }
}

async function callService(service: any, method: string, ...args: unknown[]): Promise<any> {
  if (service === undefined || service === null || typeof service[method] !== 'function') return undefined
  return await service[method](...args)
}

function dataRoot(): string | undefined {
  const root = process.env.MYCHAT_DATA_ROOT
  return typeof root === 'string' && root.length > 0 ? root : undefined
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function normalizeCard(raw: any, id: string): CharacterCard {
  const card: any = raw && typeof raw === 'object' ? { ...raw } : {}
  card.id = typeof card.id === 'string' && card.id !== '' ? card.id : id
  for (const field of ['name', 'description', 'personality', 'scenario', 'mes_example', 'first_mes', 'system_prompt', 'post_history_instructions']) {
    card[field] = str(card[field])
  }
  return card as CharacterCard
}

/** Read-only character card lookup: `characters.get` service first, then `$MYCHAT_DATA_ROOT/files/characters/<id>.json`. */
export async function lookupCharacter(ctx: any, id: string): Promise<CharacterCard | null> {
  if (typeof id !== 'string' || id.length === 0 || id.length > 128) return null
  const characters = safeGet(ctx, 'characters')
  const viaService = await (async () => {
    for (const method of ['characters.get', 'get', 'getCharacter']) {
      if (characters && typeof characters[method] === 'function') {
        try {
          const found = await characters[method](id)
          if (found && typeof found === 'object') return normalizeCard(found, id)
        } catch {
          /* fall through to the file fallback */
        }
      }
    }
    return null
  })()
  if (viaService !== null) return viaService
  const root = dataRoot()
  if (root === undefined) return null
  if (path.basename(id) !== id || id === '.' || id === '..' || /[\\/:*?"<>|]/.test(id)) return null
  try {
    const file = path.join(root, 'files', 'characters', `${id}.json`)
    if (!statSync(file).isFile()) return null
    return normalizeCard(JSON.parse(readFileSync(file, 'utf8')), id)
  } catch {
    return null
  }
}

/** Load legacy RP prompt presets (`v6/files/presets/*.json` + `roster-index.json`) if present. Read-only. */
export function loadPresetFiles(root: string | undefined): { presets: PromptPreset[]; rosterIndex: PresetRosterIndex | null } {
  if (root === undefined) return { presets: [], rosterIndex: null }
  const dir = path.join(root, 'files', 'presets')
  let names: string[]
  try {
    names = readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.json')).sort()
  } catch {
    return { presets: [], rosterIndex: null }
  }
  let rosterIndex: PresetRosterIndex | null = null
  const presets: PromptPreset[] = []
  for (const fileName of names.slice(0, MAX_PRESET_FILES)) {
    try {
      const file = path.join(dir, fileName)
      const stat = statSync(file)
      if (!stat.isFile() || stat.size > MAX_PRESET_FILE_BYTES) continue
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (fileName.toLowerCase() === 'roster-index.json') {
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.groupOrder)) {
          rosterIndex = { groupOrder: parsed.groupOrder.filter((g: unknown) => typeof g === 'string'), entryOrder: parsed.entryOrder && typeof parsed.entryOrder === 'object' ? parsed.entryOrder : {} }
        }
        continue
      }
      if (parsed && typeof parsed === 'object' && typeof parsed.template === 'string') {
        presets.push({ ...parsed, id: typeof parsed.id === 'string' && parsed.id !== '' ? parsed.id : fileName.replace(/\.json$/i, '') } as PromptPreset)
      }
    } catch {
      /* skip corrupt preset files */
    }
  }
  return { presets, rosterIndex }
}

function personaLorebookIds(persona: Persona | null): string[] {
  if (!persona) return []
  const ids: string[] = []
  if (Array.isArray(persona.lorebookIds)) for (const id of persona.lorebookIds) if (typeof id === 'string' && id) ids.push(id)
  if (typeof persona.lorebookId === 'string' && persona.lorebookId) ids.push(persona.lorebookId)
  return ids
}

function toConversationMeta(conv: any): RpConversationMeta {
  return {
    variables: conv?.variables && typeof conv.variables === 'object' ? conv.variables : null,
    timedLore: conv?.timedLore && typeof conv.timedLore === 'object' ? { stickyContents: Array.isArray(conv.timedLore.stickyContents) ? conv.timedLore.stickyContents : [], cooldownLeft: conv.timedLore.cooldownLeft && typeof conv.timedLore.cooldownLeft === 'object' ? conv.timedLore.cooldownLeft : {} } : null,
    pinned: typeof conv?.pinned === 'string' ? conv.pinned : null,
    summary: typeof conv?.summary === 'string' ? conv.summary : null,
    note: typeof conv?.note === 'string' ? conv.note : null,
    note_depth: typeof conv?.note_depth === 'number' ? conv.note_depth : null,
    note_position: conv?.note_position ?? null,
    note_role: conv?.note_role ?? null,
    attachments: Array.isArray(conv?.attachments) ? conv.attachments : null,
  }
}

export interface RpStepInput {
  sessionId: string
  history: Array<{ role: string; content: string }>
  currentInput: string
  now?: Date
}

export interface RpStepOutcome {
  result: RpInjectionResult
  /** Patch written back to the tavern conversation record (timedLore / group queue). */
  patch: Record<string, unknown> | null
}

/** Assemble the injection for one tavern session (reads via kernel-chat service; null when unavailable). */
export async function buildRpInjectionForSession(ctx: any, input: RpStepInput): Promise<RpStepOutcome | null> {
  const chat = safeGet(ctx, 'chat')
  if (chat === undefined || typeof chat['tavern.getConversation'] !== 'function') return null
  const conv = await callService(chat, 'tavern.getConversation', input.sessionId)
  if (!conv || typeof conv !== 'object') return null

  const [lorebookRows, personaRows, global] = await Promise.all([
    callService(chat, 'tavern.listLorebooks').catch(() => []),
    callService(chat, 'tavern.listPersonas').catch(() => []),
    callService(chat, 'tavern.getGlobal').catch(() => null),
  ])
  const byId: Record<string, CharacterBook | undefined> = {}
  for (const row of Array.isArray(lorebookRows) ? lorebookRows : []) {
    if (row && typeof row === 'object' && typeof row.id === 'string') {
      const { id: _id, ...book } = row
      byId[row.id] = { ...book, entries: Array.isArray(book.entries) ? (book.entries as LoreEntry[]) : [] } as CharacterBook
    }
  }
  const personas: Persona[] = Array.isArray(personaRows) ? personaRows.filter((p: any) => p && typeof p === 'object') : []
  const persona: Persona | null =
    personas.find((p) => p.id === conv.persona_id) ?? personas.find((p) => p.id === (global as any)?.activePersonaId) ?? null
  const enabledIds: string[] = Array.isArray((global as any)?.enabledLorebookIds) ? (global as any).enabledLorebookIds.filter((id: unknown) => typeof id === 'string') : []
  const globalLorebook = (global as any)?.globalLorebook && typeof (global as any).globalLorebook === 'object' ? ((global as any).globalLorebook as CharacterBook) : null
  const convIds: string[] = Array.isArray(conv.lorebookIds) ? conv.lorebookIds.filter((id: unknown) => typeof id === 'string') : []

  const now = input.now ?? new Date()
  const meta = toConversationMeta(conv)
  const history = Array.isArray(input.history) ? input.history : []
  const isGroup = Array.isArray(conv.groupCharIds) && conv.groupCharIds.length >= 2

  if (isGroup) {
    const groupCharIds: string[] = conv.groupCharIds.filter((id: unknown) => typeof id === 'string')
    const queue = nextGroupQueue({ groupCharIds, activeCharId: conv.activeCharId, autoRespond: conv.autoRespond === true, queueIndex: typeof conv.queueIndex === 'number' ? conv.queueIndex : 0 })
    const cards = (await Promise.all(groupCharIds.map((id) => lookupCharacter(ctx, id)))).filter((c): c is CharacterCard => c !== null)
    if (cards.length === 0) return null
    const speakerCard = cards.find((c) => c.id === queue.speakerId) ?? null
    const cardIds = cards.flatMap((c) => (Array.isArray(c.lorebookIds) ? c.lorebookIds : []))
    const lorebooks = collectLorebooks({
      globalLorebook,
      card: { character_book: undefined, lorebookIds: (speakerCard?.lorebookIds as string[]) ?? [] },
      enabledIds,
      personaIds: personaLorebookIds(persona),
      convIds: [...convIds, ...cardIds],
      byId,
    })
    const result = buildRpInjection({ kind: 'group', cards, speaker: speakerCard?.name ?? null, persona, lorebooks, recentMessages: history, currentInput: input.currentInput, conversation: meta, now })
    const patch: Record<string, unknown> = {}
    if (result.nextTimedLore && (result.timedResult.stickyHits.length > 0 || Object.keys(result.timedResult.cooldownHits).length > 0 || conv.timedLore)) patch.timedLore = result.nextTimedLore
    if (conv.autoRespond === true) {
      patch.queueIndex = queue.nextQueueIndex
      patch.activeCharId = queue.nextActiveCharId
    }
    return { result, patch: Object.keys(patch).length > 0 ? patch : null }
  }

  const card = await lookupCharacter(ctx, str(conv.character_id))
  if (card === null) return null
  const lorebooks = collectLorebooks({ globalLorebook, card, enabledIds, personaIds: personaLorebookIds(persona), convIds, byId })
  const { presets, rosterIndex } = loadPresetFiles(dataRoot())
  const result = buildRpInjection({
    kind: 'single',
    card,
    persona,
    presets,
    rosterIndex,
    baseSystemPrompt: str(conv.system_prompt),
    lorebooks,
    recentMessages: history,
    currentInput: input.currentInput,
    conversation: meta,
    now,
  })
  if (!result.text) return null
  const patch: Record<string, unknown> = {}
  if (result.nextTimedLore && (result.timedResult.stickyHits.length > 0 || Object.keys(result.timedResult.cooldownHits).length > 0 || conv.timedLore)) patch.timedLore = result.nextTimedLore
  return { result, patch: Object.keys(patch).length > 0 ? patch : null }
}

function sessionPreset(agent: any): string | undefined {
  const header = agent?.session?.header
  const preset = header?.agentPreset
  if (typeof preset === 'string') return preset
  const id = String(agent?.session?.id ?? agent?.id ?? '')
  if (id.startsWith('mc-tavern-')) return 'mychat-tavern'
  return undefined
}

export function apply(ctx: any, _config?: unknown): void {
  const ready = ctx.sessionProjections.register(rpHistoryProjection)
  ctx.on('agent/pre-step', async (payload: any, next: any) => {
    const decision = await next()
    try {
      if (decision?.kind === 'reject' || payload?.signal?.aborted) return decision
      if (payload?.step !== 1) return decision
      if (sessionPreset(payload.agent) !== 'mychat-tavern') return decision
      const session = payload.agent?.session
      if (!session || typeof session.id !== 'string') return decision
      const handle = await ready
      const state = handle.stateOf(session)
      const history = Array.isArray(state?.messages) ? state.messages : []
      const currentInput = claimedInputText(payload.messages)
      const outcome = await buildRpInjectionForSession(ctx, { sessionId: session.id, history, currentInput, now: new Date() })
      if (outcome === null || !outcome.result.text) return decision
      const { result } = outcome
      const message = createUserMessage({
        content: [{ type: 'text', text: result.text }],
        source: buildInjectedSource(result.receipt, result.text) as any,
      })
      if (outcome.patch !== null) {
        const chat = safeGet(ctx, 'chat')
        try {
          await callService(chat, 'tavern.patchConversation', session.id, outcome.patch)
        } catch (error) {
          ctx.logger?.warn?.(`kernel-rp: tavern.patchConversation failed: ${String((error as Error)?.message ?? error)}`)
        }
      }
      return { ...decision, messages: [...decision.messages, message] }
    } catch (error) {
      ctx.logger?.warn?.(`kernel-rp: pre-step injection skipped: ${String((error as Error)?.message ?? error)}`)
      return decision
    }
  })
}
