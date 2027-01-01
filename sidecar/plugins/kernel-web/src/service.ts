/**
 * `searchWeb` service core for `@mychat/kernel-web`: reads legacy `search_*` settings from the
 * `mychat_settings` domain and provider API keys from the vault (`ctx.credentials`), runs one provider
 * search over HTTP, and backs the DSH `ctx.web` search provider.
 */
import {
  DEFAULT_SEARCH_CONFIG,
  SEARCH_PLAIN_SETTING_KEYS,
  applyConfigPatch,
  clampMaxResults,
  configFromSettings,
  providerKeyRef,
  resolveSecretTarget,
  secretTargets,
} from './config'
import type { ConfigPatch, SearchConfig } from './config'
import { JUMP_ENGINES } from './engines'
import { executeRequest } from './http'
import {
  SEARCH_PROVIDERS,
  buildRequest,
  finalize,
  formatHttpError,
  getSearchProvider,
  parseResponse,
  sanitizeSecret,
  validateQuery,
} from './providers'
import { checkDdgStatus } from './ddg'
import { acquireSettingsDomain, describeCredential, escapeSettingKey, resolveCredential, storeCredential } from './settings'
import type { SettingsDomainLease } from './settings'

export interface KeyState {
  configured: boolean
  masked?: string
}

export interface KeyStates {
  /** One entry per provider id that has a key ref (15 providers); absent for keyless ones. */
  [providerId: string]: KeyState
  /** SearXNG basic-auth password (`search_searxng_password` → `MYCHAT_SETTING_SEARCH_SEARXNG_PASSWORD`). */
  searxng_password: KeyState
}

export interface SearchOverride {
  apiKey?: string | null
  apiHost?: string | null
  engines?: string | null
  basicAuthUsername?: string | null
  basicAuthPassword?: string | null
}

export interface SearchRunRequest {
  query: string
  provider?: string
  maxResults?: number
  override?: SearchOverride | null
}

function codedError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

function upstreamError(code: string, message: string): Error & { code: string } {
  return codedError(code, message)
}

export class SearchWebService {
  private lease: SettingsDomainLease | undefined
  private opening: Promise<SettingsDomainLease> | undefined

  constructor(private readonly ctx: any) {}

  /** Close the domain only when this plugin opened it. */
  async dispose(): Promise<void> {
    const lease = this.lease
    this.lease = undefined
    if (lease !== undefined && lease.owned) {
      try {
        await lease.close()
      } catch {
        /* best effort */
      }
    }
  }

  private async leaseDomain(): Promise<SettingsDomainLease> {
    if (this.lease !== undefined) return this.lease
    if (this.opening === undefined) {
      this.opening = acquireSettingsDomain(this.ctx)
        .then(lease => {
          this.lease = lease
          return lease
        })
        .finally(() => {
          this.opening = undefined
        })
    }
    return await this.opening
  }

  private async readConfig(): Promise<SearchConfig> {
    const lease = await this.leaseDomain()
    const get = (name: string): string | undefined => {
      const record = lease.table.get(escapeSettingKey(name))
      return record !== null && typeof record === 'object' && record.kind === 'plain' && typeof record.value === 'string' ? record.value : undefined
    }
    return configFromSettings(get)
  }

  private async describeKeys(): Promise<KeyStates> {
    const keys: KeyStates = { searxng_password: { configured: false } }
    for (const meta of SEARCH_PROVIDERS) {
      if (meta.keyRef === null) continue
      keys[meta.id] = await describeCredential(this.ctx, meta.keyRef)
    }
    keys.searxng_password = await describeCredential(this.ctx, 'MYCHAT_SETTING_SEARCH_SEARXNG_PASSWORD')
    return keys
  }

  /** Static catalog for the search panel (providers + jump engines + defaults). */
  listProviders(): Record<string, unknown> {
    return {
      providers: SEARCH_PROVIDERS.map(meta => ({
        id: meta.id,
        name: meta.name,
        needsKey: meta.needsKey,
        keyOptional: meta.keyOptional === true,
        needsHost: meta.needsHost === true,
        ...(meta.defaultHost !== undefined ? { defaultHost: meta.defaultHost } : {}),
        keySetting: meta.keySetting,
        keyRef: meta.keyRef,
      })),
      engines: JUMP_ENGINES.map(e => ({ ...e })),
      secretKeys: secretTargets().map(t => ({ key: t.patchKey, setting: t.settingName })),
      defaults: { ...DEFAULT_SEARCH_CONFIG },
    }
  }

  /** Current non-secret config + configured/masked key states (never a value). */
  async getConfig(): Promise<{ config: SearchConfig; keys: KeyStates }> {
    const config = await this.readConfig()
    const keys = await this.describeKeys()
    return { config, keys }
  }

  /**
   * Apply a validated patch to the plain `search_*` settings and optionally store/unset API keys in the vault.
   * `request.keys` maps a patch key (`<providerId>_key`, `searxng_password`) to a new value (string) or null/'' to unset.
   */
  async saveConfig(request: any): Promise<{ config: SearchConfig; keys: KeyStates }> {
    const req = request !== null && typeof request === 'object' ? request : {}
    const patch = (req.patch ?? null) as ConfigPatch | null
    const keyPatch = (req.keys ?? null) as Record<string, unknown> | null
    const lease = await this.leaseDomain()
    const current = await this.readConfig()
    const { config, writes } = applyConfigPatch(current, patch)
    for (const [name, value] of Object.entries(writes)) {
      await lease.table.put(escapeSettingKey(name), { kind: 'plain', value })
    }
    if (keyPatch !== null && typeof keyPatch === 'object' && !Array.isArray(keyPatch)) {
      for (const [patchKey, rawValue] of Object.entries(keyPatch)) {
        const target = resolveSecretTarget(patchKey)
        if (target === null) throw codedError('searchWeb/invalid-argument', `未知的密钥配置键: ${patchKey}`)
        if (rawValue !== null && typeof rawValue !== 'string') throw codedError('searchWeb/invalid-argument', `${patchKey} 必须是字符串或 null`)
        await storeCredential(this.ctx, target.ref, rawValue)
        const settingKey = escapeSettingKey(target.settingName)
        if (rawValue !== null && rawValue.trim().length > 0) {
          await lease.table.put(settingKey, { kind: 'secret', ref: target.ref, present: true })
        } else if (lease.table.get(settingKey) !== undefined) {
          await lease.table.delete(settingKey)
        }
      }
    }
    const keys = await this.describeKeys()
    return { config, keys }
  }

  /**
   * Run one provider search. `request` = `{query, provider?, maxResults?, override?}`.
   * Returns `{provider, query, results, rawCount, truncated, tookMs}`.
   */
  async search(request: SearchRunRequest, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const req = request !== null && typeof request === 'object' ? request : ({} as SearchRunRequest)
    let query: string
    try {
      query = validateQuery(req.query)
    } catch (error) {
      throw codedError('searchWeb/invalid-argument', (error as Error).message)
    }
    const config = await this.readConfig()
    const provider = String(req.provider ?? config.provider).trim().toLowerCase()
    if (getSearchProvider(provider) === undefined) throw codedError('searchWeb/invalid-argument', `不支持的搜索服务商: ${String(req.provider)}`)
    const maxResults = clampMaxResults(req.maxResults ?? config.maxResults)
    const override: SearchOverride = req.override !== null && typeof req.override === 'object' ? (req.override as SearchOverride) : {}

    const keyRef = providerKeyRef(provider)
    let apiKey: string | null = null
    if (override.apiKey !== undefined) apiKey = typeof override.apiKey === 'string' ? override.apiKey : null
    else if (keyRef !== null) apiKey = await resolveCredential(this.ctx, keyRef)

    const isSearx = provider === 'searxng'
    const apiHost = override.apiHost !== undefined ? override.apiHost : isSearx && config.searxngUrl !== '' ? config.searxngUrl : null
    const engines = override.engines !== undefined ? override.engines : isSearx && config.searxngEngines !== '' ? config.searxngEngines : null
    let basicAuthUsername: string | null = override.basicAuthUsername !== undefined ? override.basicAuthUsername : null
    let basicAuthPassword: string | null = override.basicAuthPassword !== undefined ? override.basicAuthPassword : null
    if (isSearx && override.basicAuthUsername === undefined && config.searxngUsername !== '') {
      basicAuthUsername = config.searxngUsername
      if (override.basicAuthPassword === undefined) basicAuthPassword = await resolveCredential(this.ctx, 'MYCHAT_SETTING_SEARCH_SEARXNG_PASSWORD')
    }

    const started = Date.now()
    let spec
    try {
      spec = buildRequest({
        provider,
        query,
        apiKey,
        maxResults,
        apiHost,
        engines,
        basicAuthUsername,
        basicAuthPassword,
      })
    } catch (error) {
      throw codedError('searchWeb/invalid-argument', sanitizeSecret((error as Error).message, apiKey))
    }
    let response: { status: number; body: string }
    try {
      response = await executeRequest(spec, provider, { signal })
    } catch (error) {
      throw codedError('searchWeb/request-failed', sanitizeSecret((error as Error).message, apiKey))
    }
    try {
      if (provider === 'duckduckgo') checkDdgStatus(response.status)
      if (response.status < 200 || response.status >= 300) {
        throw new Error(formatHttpError(response.status, response.body))
      }
      const raw = parseResponse(provider, response.body)
      const results = finalize(raw, maxResults)
      return {
        provider,
        query,
        results,
        rawCount: raw.length,
        truncated: raw.length > results.length,
        tookMs: Date.now() - started,
      }
    } catch (error) {
      throw codedError('searchWeb/upstream-error', sanitizeSecret((error as Error).message, apiKey))
    }
  }
}

export { SEARCH_PLAIN_SETTING_KEYS, upstreamError }
