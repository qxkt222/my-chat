/**
 * `auxiliary` engine runner: translate one chunk through the DSH LLM service (`ctx.llm`) using the
 * route target selected from `mychat_models` (auxiliary slot `translation`, else the default primary).
 * The route is selected by the caller (service.ts); this module owns only the one-shot LLM call and
 * text assembly (`BlockAssembler`), mirroring dsh-session-title-llm's prepareCall/stream pattern.
 */
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { RouteTarget } from './models-snapshot'

export const AUXILIARY_MAX_TOKENS = 4096

function coded(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

export interface LlmStreamCallLike {
  config: Record<string, unknown>
  stream(options: Record<string, unknown>): AsyncIterable<any>
}

export interface LlmServiceLike {
  prepareCall(config: { provider: string; model: string; maxTokens?: number }, signal?: AbortSignal): Promise<LlmStreamCallLike>
}

/** One-shot chat completion over `ctx.llm`; returns concatenated text blocks. */
export async function runAuxiliaryChunk(ctx: any, target: RouteTarget, chunk: string, systemPrompt: string, signal?: AbortSignal): Promise<string> {
  const llm = (typeof ctx?.get === 'function' ? ctx.get('llm') : undefined) ?? ctx?.llm
  if (llm === undefined || typeof llm.prepareCall !== 'function') {
    throw coded('translate/llm-unavailable', 'DSH llm 服务不可用（无法使用辅助模型翻译）')
  }
  let call: LlmStreamCallLike
  try {
    call = await (llm as LlmServiceLike).prepareCall({ provider: target.provider, model: target.model, maxTokens: AUXILIARY_MAX_TOKENS }, signal)
  } catch (error) {
    throw coded('translate/llm-failed', `辅助模型不可用（${target.provider}/${target.model}）: ${(error as Error)?.message ?? String(error)}`)
  }
  const messages = [
    createUserMessage({
      content: [{ type: 'text', text: chunk }],
      source: { kind: 'mychat-kernel-translate' },
    }),
  ]
  const options = Object.freeze({
    ...call.config,
    messages,
    system: systemPrompt,
    purpose: 'mychat-translate',
    ...(signal !== undefined ? { signal } : {}),
  })
  const assembler = new BlockAssembler()
  try {
    for await (const entry of call.stream(options as Record<string, unknown>)) {
      assembler.push(entry)
    }
  } catch (error) {
    throw coded('translate/llm-failed', `辅助模型翻译失败: ${(error as Error)?.message ?? String(error)}`)
  }
  const finish = assembler.finish as { kind?: string; failure?: { message?: string } }
  if (finish.kind === 'error' || finish.kind === 'aborted') {
    throw coded('translate/llm-failed', `辅助模型翻译失败: ${finish.failure?.message ?? finish.kind}`)
  }
  const blocks = assembler.blocks() as Array<{ type?: string; text?: string }>
  return blocks
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .join('')
}
