/**
 * Auxiliary-model runner for note AI actions (continue / rewrite / summarize / translate / extractTodos / qa).
 *
 * Route selection: `config.aiTarget = {provider, model}` (tests / explicit override) else a read-only snapshot of
 * `mychat_models` (`auxiliary.notes` → `auxiliary.auto-review` → `auxiliary.translation` → `defaults.primary`
 * → first route's first model). The call goes through DSH `ctx.llm.prepareCall(...).stream(...)`, assembled with
 * `BlockAssembler` — the same one-shot pattern as `@mychat/kernel-translate`.
 *
 * NEVER logs note content or credentials.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'

export const AUXILIARY_MAX_TOKENS = 2048

export interface AiTarget {
  provider: string
  model: string
}

export interface ModelsSnapshot {
  routes: Record<string, any>
  defaults: Record<string, any>
  auxiliary: Record<string, any>
  runtime: Record<string, any>
}

function asRecord(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {}
}

export function storageRootDir(env: Record<string, string | undefined> = process.env): string {
  if (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '') return path.join(env.DSH_HOME, 'data')
  if (typeof env.MYCHAT_DATA_ROOT === 'string' && env.MYCHAT_DATA_ROOT.trim() !== '') return path.join(env.MYCHAT_DATA_ROOT, 'dsh-home', 'data')
  return ''
}

/** Snapshot of the `mychat_models` single-unit tables (open domain handle first, else the JSON file). */
export function readModelsSnapshot(ctx: any): ModelsSnapshot {
  const empty: ModelsSnapshot = { routes: {}, defaults: {}, auxiliary: {}, runtime: {} }
  try {
    const facility = ctx?.get?.('storageDomain') ?? ctx?.storageDomain
    const domain = typeof facility?.get === 'function' ? facility.get('mychat_models') : undefined
    if (domain !== undefined) {
      const out: ModelsSnapshot = { routes: {}, defaults: {}, auxiliary: {}, runtime: {} }
      for (const tableName of ['routes', 'defaults', 'auxiliary', 'runtime'] as const) {
        try {
          const table = domain.table(tableName)
          if (table !== undefined && typeof table.entries === 'function') out[tableName] = asRecord(Object.fromEntries(table.entries()))
        } catch {
          /* table not declared */
        }
      }
      return out
    }
  } catch {
    /* fall through to file */
  }
  const root = storageRootDir()
  if (root === '') return empty
  try {
    const doc = JSON.parse(readFileSync(path.join(root, 'mychat_models.json'), 'utf8')) as { tables?: unknown }
    const tables = asRecord(doc?.tables)
    return { routes: asRecord(tables.routes), defaults: asRecord(tables.defaults), auxiliary: asRecord(tables.auxiliary), runtime: asRecord(tables.runtime) }
  } catch {
    return empty
  }
}

function pickTarget(value: unknown): AiTarget | null {
  if (value === null || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const entry of value) {
      const inner = pickTarget(entry)
      if (inner !== null) return inner
    }
    return null
  }
  const rec = value as Record<string, any>
  if (rec.mode === 'primary' && typeof rec.provider !== 'string' && typeof rec.routeId !== 'string') return null
  if (typeof rec.provider === 'string' && typeof rec.model === 'string' && rec.provider.trim() !== '' && rec.model.trim() !== '') return { provider: rec.provider.trim(), model: rec.model.trim() }
  if (typeof rec.routeId === 'string' && typeof rec.model === 'string' && rec.routeId.trim() !== '' && rec.model.trim() !== '') return { provider: rec.routeId.trim(), model: rec.model.trim() }
  for (const key of ['primary', 'default', 'main', 'chat', 'work', 'selected', 'model']) {
    if (rec[key] !== undefined) {
      const inner = pickTarget(rec[key])
      if (inner !== null) return inner
    }
  }
  return null
}

/** Resolve the auxiliary LLM target (`slots` are tried in order inside `mychat_models.auxiliary`). */
export function resolveAiTarget(snapshot: ModelsSnapshot, slots: string[] = ['notes']): AiTarget | null {
  const aux = asRecord(snapshot.auxiliary)
  for (const slot of slots) {
    const hit = pickTarget(aux[slot])
    if (hit !== null) return hit
  }
  for (const key of ['translation', 'auto-review']) {
    const hit = pickTarget(aux[key])
    if (hit !== null) return hit
  }
  const direct = pickTarget(aux)
  if (direct !== null) return direct
  const primary = pickTarget(snapshot.defaults.primary) ?? pickTarget(snapshot.defaults)
  if (primary !== null) return primary
  for (const route of Object.values(asRecord(snapshot.routes))) {
    const routeRec = asRecord(route)
    if (routeRec.enabled === false) continue
    const models = Array.isArray(routeRec.models) ? routeRec.models : []
    const first = models.find((m: any) => typeof m?.id === 'string' && m.id.trim() !== '')
    if (first !== undefined) return { provider: String(routeRec.routeId ?? routeRec.id ?? 'unknown'), model: String(first.id).trim() }
  }
  return null
}

export function resolveTargetFor(ctx: any, config: any, slots: string[]): AiTarget | null {
  const override = config?.aiTarget
  if (override !== null && typeof override === 'object' && typeof override.provider === 'string' && typeof override.model === 'string' && override.provider !== '' && override.model !== '') {
    return { provider: override.provider, model: override.model }
  }
  return resolveAiTarget(readModelsSnapshot(ctx), slots)
}

export class AIUnavailableError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'AIUnavailableError'
    this.code = code
  }
}

/** One-shot chat completion over `ctx.llm`; returns the concatenated text blocks. */
export async function runAuxiliary(ctx: any, target: AiTarget, systemPrompt: string, userText: string, options: { maxTokens?: number; signal?: AbortSignal } = {}): Promise<string> {
  // ctx.get() returns undefined for an unprovided service; never touch ctx.llm directly (cordis throws without inject).
  const llm = typeof ctx?.get === 'function' ? ctx.get('llm') : undefined
  if (llm === undefined || llm === null || typeof llm.prepareCall !== 'function') {
    throw new AIUnavailableError('llm-unavailable', 'DSH llm 服务不可用（无法使用辅助模型）')
  }
  let call: any
  try {
    call = await llm.prepareCall({ provider: target.provider, model: target.model, maxTokens: options.maxTokens ?? AUXILIARY_MAX_TOKENS }, options.signal)
  } catch (error) {
    throw new AIUnavailableError('llm-unavailable', `辅助模型不可用（${target.provider}/${target.model}）: ${(error as Error)?.message ?? String(error)}`)
  }
  const messages = [
    createUserMessage({
      content: [{ type: 'text', text: userText }],
      source: { kind: 'mychat-kernel-notes' },
    }),
  ]
  const streamOptions: Record<string, unknown> = {
    ...(call.config ?? {}),
    messages,
    system: systemPrompt,
    purpose: 'mychat-notes',
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  }
  const assembler = new BlockAssembler()
  try {
    for await (const entry of call.stream(streamOptions)) assembler.push(entry)
  } catch (error) {
    throw new AIUnavailableError('llm-failed', `辅助模型调用失败: ${(error as Error)?.message ?? String(error)}`)
  }
  const finish = (assembler as any).finish as { kind?: string; failure?: { message?: string } } | undefined
  if (finish !== undefined && (finish.kind === 'error' || finish.kind === 'aborted')) {
    throw new AIUnavailableError('llm-failed', `辅助模型调用失败: ${finish.failure?.message ?? finish.kind}`)
  }
  const blocks = (assembler as any).blocks() as Array<{ type?: string; text?: string }>
  return blocks
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .join('')
}
