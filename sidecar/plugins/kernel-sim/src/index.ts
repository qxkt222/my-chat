/**
 * @mychat/kernel-sim — simulation ("推演") turn driver for `mychat-sim` sessions (00-FREEZE FR-AGENT-3, §6.1; owner W5-E).
 *
 * Mounted as a plain cordis plugin. For sessions whose preset is `mychat-sim` (or id `mc-sim-*`):
 *   - `agent/pre-step` (turn step 1): injects ONE snapshot message built by ./core.ts — type rule + setup +
 *     pinned + anchor + pacing + observer + output rule + world-state block (time / worldState / stateTable)
 *     + summary + author's note, capped at 8KB — with the FR-AGENT-3 receipt in `source.injections`;
 *   - `agent/turn-stopping` (every turn end): runs the post-turn plan (`planAfterTurn`) and writes the patch
 *     (inline state/time/timeline parse; `stateSyncDue` for every/lazy; `anchorDue`; `summaryDue`) back to the
 *     `mychat_sim` conversation record through kernel-chat's `chat.sim.patchConversation` (W5-D).
 *
 * The conversation record is read/written exclusively through kernel-chat's `chat` service
 * (`sim.getConversation` / `sim.patchConversation`); this plugin never opens `mychat_sim` itself.
 * Any failure skips the hook for that turn (the turn is never blocked).
 */
import { z } from 'zod'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  buildSimInjectedSource,
  buildSimInjection,
  planAfterTurn,
  SIM_INJECTION_SOURCE_KIND,
  simMessageText,
} from './core'
import type { SimInjectionReceipt, SimulationConversation } from './core'

export const name = 'kernel-sim'
export const inject = ['sessionProjections']

const MAX_HISTORY = 64

/** Conversation history folded from the session log (message count + last assistant reply for post-turn). */
export const simHistoryProjection = {
  key: 'mychatSimHistory',
  stateVersion: 1,
  stateSchema: z.object({
    count: z.number(),
    messages: z.array(z.object({ role: z.string(), content: z.string() })),
    lastAssistant: z.string(),
  }),
  init: () => ({ count: 0, messages: [] as Array<{ role: string; content: string }>, lastAssistant: '' }),
  apply: (state: { count: number; messages: Array<{ role: string; content: string }>; lastAssistant: string }, event: any) => {
    if (event.type === 'user/message') {
      const kind = event.data?.source?.kind
      if (kind === 'runtime-context' || kind === SIM_INJECTION_SOURCE_KIND) return state
      const text = simMessageText(event.data)
      return { count: state.count + 1, messages: [...state.messages, { role: 'user', content: text }].slice(-MAX_HISTORY), lastAssistant: state.lastAssistant }
    }
    if (event.type === 'assistant/message') {
      const text = simMessageText(event.data?.message)
      return { count: state.count + 1, messages: [...state.messages, { role: 'assistant', content: text }].slice(-MAX_HISTORY), lastAssistant: text.slice(0, 16000) }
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

function sessionPreset(agent: any): string | undefined {
  const preset = agent?.session?.header?.agentPreset
  if (typeof preset === 'string') return preset
  const id = String(agent?.session?.id ?? agent?.id ?? '')
  if (id.startsWith('mc-sim-')) return 'mychat-sim'
  return undefined
}

async function readSimConversation(ctx: any, sessionId: string): Promise<SimulationConversation | null> {
  const chat = safeGet(ctx, 'chat')
  if (chat === undefined || typeof chat['sim.getConversation'] !== 'function') return null
  // Service errors propagate to the calling hook, which logs one warning and leaves the turn untouched.
  const conv = await chat['sim.getConversation'](sessionId)
  return conv && typeof conv === 'object' ? (conv as SimulationConversation) : null
}

async function patchSimConversation(ctx: any, sessionId: string, patch: Record<string, unknown>): Promise<void> {
  const chat = safeGet(ctx, 'chat')
  if (chat === undefined || typeof chat['sim.patchConversation'] !== 'function') return
  await chat['sim.patchConversation'](sessionId, patch)
}

export function apply(ctx: any, _config?: unknown): void {
  const ready = ctx.sessionProjections.register(simHistoryProjection)

  ctx.on('agent/pre-step', async (payload: any, next: any) => {
    const decision = await next()
    try {
      if (decision?.kind === 'reject' || payload?.signal?.aborted) return decision
      if (payload?.step !== 1) return decision
      if (sessionPreset(payload.agent) !== 'mychat-sim') return decision
      const session = payload.agent?.session
      if (!session || typeof session.id !== 'string') return decision
      const conv = await readSimConversation(ctx, session.id)
      if (conv === null) return decision
      const built = buildSimInjection({ conv, turn: typeof payload.turn === 'number' ? payload.turn : null })
      if (!built.text) return decision
      const message = createUserMessage({
        content: [{ type: 'text', text: built.text }],
        source: buildSimInjectedSource(built.receipt, built.text) as any,
      })
      return { ...decision, messages: [...decision.messages, message] }
    } catch (error) {
      ctx.logger?.warn?.(`kernel-sim: pre-step injection skipped: ${String((error as Error)?.message ?? error)}`)
      return decision
    }
  })

  ctx.on('agent/turn-stopping', async (payload: any) => {
    try {
      if (payload?.signal?.aborted) return
      if (sessionPreset(payload.agent) !== 'mychat-sim') return
      const session = payload.agent?.session
      if (!session || typeof session.id !== 'string') return
      const conv = await readSimConversation(ctx, session.id)
      if (conv === null) return
      const handle = await ready
      const state = handle.stateOf(session)
      const plan = planAfterTurn(conv, {
        messageCount: typeof state?.count === 'number' ? state.count : 0,
        lastAssistantText: typeof state?.lastAssistant === 'string' ? state.lastAssistant : '',
      })
      if (Object.keys(plan.patch).length > 0) {
        await patchSimConversation(ctx, session.id, plan.patch)
      }
    } catch (error) {
      ctx.logger?.warn?.(`kernel-sim: post-turn update skipped: ${String((error as Error)?.message ?? error)}`)
    }
  })
}

export type { SimInjectionReceipt }
