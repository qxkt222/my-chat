/**
 * `LegacyModelAdapter` — delegating LlmAdapter for migrated legacy model ids (provider id =
 * `mychat_models.models[].id`, e.g. `mc-deepseek-b99ac4`; model id = the old model name pinned by
 * migrated sessions, e.g. `DeepSeek 主力`).
 *
 * Why: migrated DSH session logs (`kernel-migrate`, frozen by docs/migration-contract.md) record
 * `model/selection {provider:'mc-…', model:'<old name>'}`. The 0.6.0 model system serves pi-ai
 * routes (`deepseek`, `custom-…`, user routes) — neither the legacy provider id nor the old model
 * name exists there, so chat / roleplay / simulate turns on migrated sessions died with
 * `NO_ADAPTER: no adapter registered for provider "mc-…"` even after `routes.importLegacy`.
 *
 * Registration: one adapter instance owns every migrated record id not already registered on
 * `ctx.llm` (fixed at boot, like `@mychat/kernel-llm-template`; record/config changes arrive
 * through the normal `kernel.configChanged` → restart path). Reads go through the providers
 * service (single opener of the `mychat_models` domain).
 *
 * Forwarding: `resolveLegacyTarget` picks the live route (current default model, else the
 * imported route that owns this legacy record). The call is forwarded through `ctx.llm.stream`
 * with the target provider/model so the pi-ai adapter keeps handling streaming, tools, replay
 * and credentials; assistant history authored under the legacy provider id is re-attributed to
 * the target so replay state survives the nested dispatch. When nothing can be resolved the
 * stream fails with `NO_MODEL` (the panels classify it as "未配置可用模型" with a CTA to the
 * models panel).
 */
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import { legacyModelAliases, legacyRecordId, legacyRecordName, mapLegacyHistoryMessages, resolveLegacyTarget } from './legacy-bridge'
import type { LegacyTarget } from './legacy-bridge'

export interface LegacyModelAdapterDeps {
  /** Current migrated model records (`mychat_models.models` snapshot; records carry `id` or `key`). */
  listRecords: () => Array<Record<string, any>>
  /** Current route records (`mychat_models.routes` snapshot). */
  listRoutes: () => Array<Record<string, any>>
  /** Current default record (`mychat_models.defaults.default`), when present. */
  readDefault: () => Record<string, any> | undefined
  /** Provider ids currently registered on `ctx.llm`. */
  registeredProviders: () => string[]
  /** Forward one call through the LLM runtime (`ctx.llm.stream`). */
  stream: (options: any) => AsyncIterable<any>
  /** Optional exact-model metadata of the forwarding target (`ctx.llm.resolveModelInfo`). */
  resolveModelInfo?: (provider: string, model: string) => Promise<any>
}

export class LegacyModelAdapter extends LlmAdapter {
  private readonly deps: LegacyModelAdapterDeps

  constructor(deps: LegacyModelAdapterDeps) {
    super()
    this.deps = deps
  }

  private recordOf(provider: string): Record<string, any> | undefined {
    for (const record of this.deps.listRecords()) {
      if (legacyRecordId(record) === provider) return record
    }
    return undefined
  }

  private targetOf(provider: string, record: Record<string, any>): LegacyTarget | null {
    return resolveLegacyTarget(record, this.deps.listRoutes(), this.deps.readDefault(), this.deps.registeredProviders())
  }

  providerInfo(provider: string) {
    const record = this.recordOf(provider)
    const name = record === undefined ? '' : legacyRecordName(record)
    return { id: provider, name: name === '' ? provider : name }
  }

  async listModels(provider: string) {
    const record = this.recordOf(provider)
    if (record === undefined) return []
    return legacyModelAliases(record).map((id) => ({ provider, id, name: id }))
  }

  async resolveModel(provider: string, model: string) {
    const record = this.recordOf(provider)
    if (record === undefined) throw new LlmError(`legacy model record "${String(provider)}" does not exist`, 'UNKNOWN_MODEL')
    if (!legacyModelAliases(record).includes(model)) {
      throw new LlmError(`legacy model "${String(model)}" is not offered by "${provider}"`, 'UNKNOWN_MODEL')
    }
    const base = { provider, id: model, name: model }
    const target = this.targetOf(provider, record)
    if (target === null || this.deps.resolveModelInfo === undefined) return base
    try {
      const info = await this.deps.resolveModelInfo(target.provider, target.model)
      if (info === null || typeof info !== 'object') return base
      return {
        ...base,
        ...(typeof info.description === 'string' ? { description: info.description } : {}),
        ...(info.context === undefined ? {} : { context: { contextWindow: info.context.contextWindow } }),
        ...(Array.isArray(info.inputModalities) ? { inputModalities: [...info.inputModalities] } : {}),
        ...(info.defaultMaxTokens === undefined ? {} : { defaultMaxTokens: info.defaultMaxTokens }),
        ...(info.reasoning === undefined ? {} : { reasoning: info.reasoning }),
        ...(info.systemPromptUpdate === undefined ? {} : { systemPromptUpdate: info.systemPromptUpdate }),
        ...(info.toolUpdate === undefined ? {} : { toolUpdate: info.toolUpdate }),
      }
    } catch {
      return base
    }
  }

  async *stream(options: any): AsyncGenerator<Record<string, unknown>, void, unknown> {
    if (options === null || typeof options !== 'object') {
      throw new LlmError('legacy model bridge: stream options must be an object', 'INVALID_REQUEST')
    }
    const provider = String(options.provider ?? '')
    const record = this.recordOf(provider)
    if (record === undefined) throw new LlmError(`legacy model record "${provider}" does not exist`, 'UNKNOWN_MODEL')
    const target = this.targetOf(provider, record)
    if (target === null) {
      const label = legacyModelAliases(record)[0] ?? provider
      throw new LlmError(
        `旧模型「${label}」当前没有可用的路由：请先在「模型与服务商」导入旧模型配置，或设置一个默认模型`,
        'NO_MODEL',
      )
    }
    const mapped = mapLegacyHistoryMessages(options.messages, provider, target)
    const forwarded = {
      ...options,
      provider: target.provider,
      model: target.model,
      ...(mapped === undefined ? {} : { messages: mapped }),
    }
    for await (const chunk of this.deps.stream(forwarded)) yield chunk as Record<string, unknown>
  }
}
