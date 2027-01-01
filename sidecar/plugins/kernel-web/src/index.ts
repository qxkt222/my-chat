/**
 * @mychat/kernel-web — `searchWeb` Remote namespace + DSH `ctx.web` search provider (owner W5-F).
 *
 * Owns the legacy `search_*` settings inside the shared `mychat_settings` domain (provider/mode/host/
 * engines/jump engine/custom engines/AI summary/max results) and the provider API keys in the DPAPI
 * vault via `ctx.credentials` (R18 refs `MYCHAT_SETTING_SEARCH_<ID>_KEY`), the 17-provider TS port of
 * the v0.5.0 Rust search aggregator (pure logic in ./providers.ts, ./ddg.ts, ./engines.ts, ./config.ts),
 * and registers the my-chat aggregator as a DSH `ctx.web` search provider for the `web_search` tool.
 *
 * Wire parameters are plain identifiers (SRC mode); `signal` is the optional cancellation last parameter.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { SearchWebService } from './service'
import { createWebSearchProvider, WEB_PROVIDER_ID } from './web-provider'

const PACKAGE = '@mychat/kernel-web'

function toRemoteError(error: unknown, fallbackCode: string, fallbackMessage: string): RemoteError {
  if (error !== null && typeof error === 'object' && (error as { isDSHRemoteError?: unknown }).isDSHRemoteError === true) {
    return error as RemoteError
  }
  const code = (error as { code?: unknown } | null | undefined)?.code
  const message = error instanceof Error ? error.message : String(error ?? '')
  const normalizedCode = typeof code === 'string' && code.includes('/') ? code : fallbackCode
  return new RemoteError(normalizedCode, message.length > 0 ? message : fallbackMessage)
}

export class WebKernel extends TypertRemoteService {
  static inject: string[] = ['web']
  private service!: SearchWebService
  private unregisterWeb: (() => void) | undefined
  private webProviderId = WEB_PROVIDER_ID

  constructor(ctx: Context) {
    super(ctx, 'searchWeb')
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    this.service = new SearchWebService(ctx)
    ctx.effect(() => async () => {
      try {
        this.unregisterWeb?.()
      } catch {
        /* best effort */
      }
      await this.service.dispose()
    }, 'kernel-web.dispose')
    try {
      const web = (typeof ctx.get === 'function' ? ctx.get('web') : undefined) ?? ctx.web
      if (web !== undefined && typeof web.registerSearchProvider === 'function') {
        const provider = createWebSearchProvider(this.service)
        this.webProviderId = provider.id
        this.unregisterWeb = web.registerSearchProvider(provider)
      } else {
        ctx.logger?.warn?.('kernel-web: ctx.web service is unavailable; searchWeb Remote methods still work but web_search will not use my-chat')
      }
    } catch (error) {
      ctx.logger?.warn?.(`kernel-web: failed to register ctx.web search provider: ${(error as Error)?.message ?? String(error)}`)
    }
  }

  /** Liveness probe (W3 S1 contract; `stub:true` kept for w3-smoke compatibility, `implemented` marks the real service). */
  ping() {
    return { pong: true, namespace: 'searchWeb', package: PACKAGE, stub: true, implemented: true, webProvider: this.webProviderId }
  }

  /** Static catalog: 17 providers, 11 jump engines, 15+1 secret keys, defaults. */
  listProviders() {
    return this.service.listProviders()
  }

  /** Current non-secret search config + `{configured, masked?}` per provider key (never a value). */
  async getConfig() {
    try {
      return await this.service.getConfig()
    } catch (error) {
      throw toRemoteError(error, 'searchWeb/internal', 'searchWeb.getConfig failed')
    }
  }

  /** Save config: `request = {patch?: ConfigPatch, keys?: {<providerId>_key|searxng_password: string|null}}`. */
  async saveConfig(request: any) {
    try {
      return await this.service.saveConfig(request)
    } catch (error) {
      throw toRemoteError(error, 'searchWeb/internal', 'searchWeb.saveConfig failed')
    }
  }

  /** Run one search: `request = {query, provider?, maxResults?, override?: {apiKey?, apiHost?, engines?, basicAuthUsername?, basicAuthPassword?}}`. */
  async search(request: any, signal?: AbortSignal) {
    try {
      return await this.service.search(request, signal)
    } catch (error) {
      throw toRemoteError(error, 'searchWeb/internal', 'searchWeb.search failed')
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listProviders', invocation: { kind: 'direct' } },
      { method: 'getConfig', invocation: { kind: 'direct' } },
      { method: 'saveConfig', invocation: { kind: 'direct' } },
      { method: 'search', invocation: { kind: 'direct' } },
    ])
  }
}

export default WebKernel
