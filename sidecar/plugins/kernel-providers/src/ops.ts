/**
 * `providers` operations that delegate to the kernel's `llm` service (pure orchestration; the `llm`
 * and route lookup are injected so the logic is unit-testable without a cordis context).
 *
 *   discoverModels(request)  → ctx.llm.discoverModels('llm-pi-ai', {provider?, baseURL?, api?, apiKey?})
 *   testConnection(request)  → user-triggered only; never called implicitly, no built-in network
 *
 * Both accept either a stored `routeId` (stored route profile supplies provider/baseURL/api and,
 * for pi-ai routes, the credential ref resolves through ctx.credentials) or a draft
 * `{provider, baseURL, api, apiKey}` for "test before save". Template routes
 * (`mychat-llm-template`) do not support model discovery.
 */
import { isPlainObject, TEMPLATE_PROVIDER_ID } from './refs'
import { normalizeDiscoveryRequest, ProvidersError } from './validate'
import type { DiscoveryRequest } from './validate'

export const LLM_PI_AI_SETTINGS_NS = 'llm-pi-ai'

export interface LlmDiscoveryLike {
  discoverModels(settingsNs: string, request: Record<string, unknown>, signal?: AbortSignal): Promise<unknown[]>
  listProviders?(): Array<{ id: string; name: string }>
  listModels?(provider: string): Promise<Array<Record<string, unknown>>>
}

export interface DiscoveryPlan {
  settingsNs: string
  request: { provider?: string; baseURL?: string; api?: string; apiKey?: string }
  provider?: string
  template: boolean
}

/**
 * Turn a stored-route or draft discovery request into the exact wire request that
 * `llm/discoverModels(settingsNs, request)` accepts (only provider/baseURL/api/apiKey keys).
 */
export function planDiscovery(input: unknown, getRoute: (routeId: string) => Record<string, unknown> | undefined): DiscoveryPlan {
  const request: DiscoveryRequest = normalizeDiscoveryRequest(input)
  const target: DiscoveryPlan = { settingsNs: LLM_PI_AI_SETTINGS_NS, request: {}, template: false }
  if (request.routeId !== undefined) {
    if (request.routeId === TEMPLATE_PROVIDER_ID) {
      target.template = true
      target.provider = TEMPLATE_PROVIDER_ID
      return target
    }
    const route = getRoute(request.routeId)
    if (!isPlainObject(route)) throw new ProvidersError('providers/route-not-found', `route "${request.routeId}" does not exist`)
    target.provider = request.routeId
    target.request.provider = request.routeId
    const baseURL = request.baseURL ?? (typeof route.baseURL === 'string' && route.baseURL !== '' ? route.baseURL.replace(/\/+$/g, '') : undefined)
    if (baseURL !== undefined) target.request.baseURL = baseURL
    const api = request.api ?? (typeof route.api === 'string' && route.api !== '' ? route.api : undefined)
    if (api !== undefined) target.request.api = api
    if (request.apiKey !== undefined) target.request.apiKey = request.apiKey
    return target
  }
  if (request.provider === undefined && request.baseURL === undefined) {
    throw new ProvidersError('providers/invalid-argument', 'request needs a routeId, a provider, or a baseURL')
  }
  target.provider = request.provider
  if (request.provider !== undefined) target.request.provider = request.provider
  if (request.baseURL !== undefined) target.request.baseURL = request.baseURL
  if (request.api !== undefined) target.request.api = request.api
  if (request.apiKey !== undefined) target.request.apiKey = request.apiKey
  return target
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

/** Run `llm.discoverModels` for a normalised request; throws ProvidersError('providers/discover-failed'). */
export async function runDiscoverModels(llm: LlmDiscoveryLike, input: unknown, getRoute: (routeId: string) => Record<string, unknown> | undefined, signal?: AbortSignal): Promise<Array<Record<string, unknown>>> {
  const plan = planDiscovery(input, getRoute)
  if (plan.template) {
    throw new ProvidersError('providers/discover-unsupported', 'legacy template routes (mychat-llm-template) do not support model discovery')
  }
  try {
    const models = signal === undefined ? await llm.discoverModels(plan.settingsNs, plan.request) : await llm.discoverModels(plan.settingsNs, plan.request, signal)
    return (Array.isArray(models) ? models : []) as Array<Record<string, unknown>>
  } catch (error) {
    if (error instanceof ProvidersError) throw error
    const code = errorCode(error)
    throw new ProvidersError('providers/discover-failed', errorMessage(error), code === undefined ? undefined : { upstreamCode: code })
  }
}

export interface ConnectionTestResult {
  ok: boolean
  kind: 'pi-ai' | 'template'
  provider?: string
  models?: Array<Record<string, unknown>>
  latencyMs: number
  error?: { code: string; message: string }
}

/** User-triggered connection test: discover models on the endpoint (or list template models). Never throws for upstream failures. */
export async function runConnectionTest(llm: LlmDiscoveryLike, input: unknown, getRoute: (routeId: string) => Record<string, unknown> | undefined, signal?: AbortSignal): Promise<ConnectionTestResult> {
  const started = Date.now()
  const plan = planDiscovery(input, getRoute)
  if (plan.template) {
    const registered = (llm.listProviders?.() ?? []).some(item => item.id === TEMPLATE_PROVIDER_ID)
    if (!registered) {
      return { ok: false, kind: 'template', provider: TEMPLATE_PROVIDER_ID, latencyMs: Date.now() - started, error: { code: 'providers/template-bridge-inactive', message: 'the legacy template bridge is not registered (no adapters imported)' } }
    }
    try {
      const models = (await llm.listModels?.(TEMPLATE_PROVIDER_ID)) ?? []
      return { ok: true, kind: 'template', provider: TEMPLATE_PROVIDER_ID, models: models.map(item => ({ ...item })), latencyMs: Date.now() - started }
    } catch (error) {
      return { ok: false, kind: 'template', provider: TEMPLATE_PROVIDER_ID, latencyMs: Date.now() - started, error: { code: errorCode(error) ?? 'providers/test-failed', message: errorMessage(error) } }
    }
  }
  try {
    const models = signal === undefined ? await llm.discoverModels(plan.settingsNs, plan.request) : await llm.discoverModels(plan.settingsNs, plan.request, signal)
    return { ok: true, kind: 'pi-ai', ...(plan.provider === undefined ? {} : { provider: plan.provider }), models: (Array.isArray(models) ? models : []) as Array<Record<string, unknown>>, latencyMs: Date.now() - started }
  } catch (error) {
    return {
      ok: false,
      kind: 'pi-ai',
      ...(plan.provider === undefined ? {} : { provider: plan.provider }),
      latencyMs: Date.now() - started,
      error: { code: errorCode(error) ?? (error instanceof ProvidersError ? error.code : 'providers/test-failed'), message: errorMessage(error) },
    }
  }
}
