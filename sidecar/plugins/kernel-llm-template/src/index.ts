/**
 * @mychat/kernel-llm-template — bundle row `kernel-llm-template` (03 §7.1 last row / RUN Q3).
 *
 * When the migrated `mychat_models.legacy_adapters` table is non-empty, registers ONE LlmAdapter
 * (`TemplateAdapter`) on `ctx.llm` for provider route `mychat-llm-template`, so legacy user
 * ApiTemplates keep working next to the pi-ai routes. Adapters are read from the `providers`
 * service owned by `@mychat/kernel-providers` (single opener of the `mychat_models` domain; this
 * package never opens the domain itself).
 *
 * No legacy adapters → the bridge registers nothing (the provider route stays absent). Adapter
 * content is fixed at boot; changes arrive through the normal `kernel.configChanged` → restart path.
 */
import { TemplateAdapter, TEMPLATE_PROVIDER_ID } from './adapter'
import type { TemplateAdapterEntry } from './adapter'

export const name = 'kernel-llm-template'
export const inject = ['llm', 'providers', 'credentials']

export async function apply(ctx: any): Promise<void> {
  const providers = ctx.get?.('providers')
  if (providers === undefined || providers === null) return
  try {
    await providers.ready?.()
  } catch {
    return
  }
  const initial: TemplateAdapterEntry[] = typeof providers.readLegacyAdapters === 'function' ? providers.readLegacyAdapters() : []
  if (!Array.isArray(initial) || initial.length === 0) return
  const llm = ctx.get?.('llm')
  if (llm === undefined || llm === null || typeof llm.registerAdapter !== 'function') return

  const adapter = new TemplateAdapter({
    listAdapters: () => {
      try {
        const current = ctx.get?.('providers')
        return typeof current?.readLegacyAdapters === 'function' ? current.readLegacyAdapters() : []
      } catch {
        return []
      }
    },
    listLegacyModels: () => {
      try {
        const current = ctx.get?.('providers')
        return typeof current?.readLegacyModels === 'function' ? current.readLegacyModels() : []
      } catch {
        return []
      }
    },
    resolveCredential: async (ref: string) => {
      const credentials = ctx.get?.('credentials')
      if (credentials === undefined || credentials === null || typeof credentials.resolve !== 'function') return undefined
      try {
        const resolved = await credentials.resolve(ref)
        return typeof resolved?.value === 'string' ? resolved.value : undefined
      } catch {
        return undefined
      }
    },
  })
  llm.registerAdapter([TEMPLATE_PROVIDER_ID], adapter)
}

export { TemplateAdapter, TEMPLATE_PROVIDER_ID }
