/**
 * @mychat/kernel-ext-api — `extTokens` Remote namespace + the `/ext/v1` external API (00-FREEZE FC-09; owner W6-B).
 *
 * Owns the `mychat_ext` storage domain (single layout):
 *   - table `config` key `config` → `{ key:'config', enabled, port, allowOrigins[], rateLimitPerMin }` (default: disabled);
 *   - table `tokens` key `k(id)` → `{ id, label, scopes, hash(sha256), prefix, createdAt, lastUsedAt, requestCount, revokedAt }`
 *     (the plaintext `mcx_…` token is returned exactly once by `createToken` and never stored or logged).
 *
 * The listener is a `node:http` server on 127.0.0.1:<OS-assigned port> that exists ONLY while `enabled` is true
 * (default off → no socket, so the kernel keeps its single-loopback-listener invariant when unused). The port is
 * written back to `mychat_ext.config.port`; disabling closes the listener and clears it.
 *
 * App events: publishes/subscribes the W6-A event-bus contract — cordis event `mychat/app-event` with
 * `{ name, payload, at }`. Siblings may also call `ctx.get('extApi').publishEvent(name, payload)`.
 * The `diagnostics` plugin is probed for `kernelStatus()` behind `GET /ext/v1/admin/status`.
 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import { DEFAULT_RATE_LIMIT_PER_MIN, NAMESPACE, PACKAGE, VERSION, defaultConfig, escapeKey } from './core'
import type { ExtConfig, ExtStore, TokenRecord } from './core'
import { ExtApiServer } from './server'
import { createDshBackend } from './backend'

export * from './core'
export { ExtApiServer, createExtApiServer } from './server'
export { createDshBackend } from './backend'

// ── storage domain `mychat_ext` (00-FREEZE §5.1 #30) ─────────────────────────────────────────────

const configRecordSchema = z
  .object({
    key: z.literal('config'),
    enabled: z.boolean(),
    port: z.number().nullable(),
    allowOrigins: z.array(z.string()),
    rateLimitPerMin: z.number(),
  })
  .passthrough()

const tokenRecordSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    scopes: z.array(z.string()),
    hash: z.string(),
    prefix: z.string(),
    createdAt: z.string(),
    lastUsedAt: z.string().nullable(),
    requestCount: z.number().default(0),
    revokedAt: z.string().nullable().optional(),
  })
  .passthrough()

export const extDomainSpec = defineDomain({
  name: 'mychat_ext',
  version: 1,
  tables: {
    config: domainTable(configRecordSchema),
    tokens: domainTable(tokenRecordSchema),
  },
  global: {
    schema: z.object({ schemaVersion: z.literal(1) }).passthrough(),
    initial: { schemaVersion: 1 as const },
  },
})

/** `ExtStore` over the `mychat_ext` storage domain (single layout; record keys use 02 §4 `k()`). */
export class DomainExtStore implements ExtStore {
  private readonly configTable: any
  private readonly tokensTable: any
  private readonly fallbackRate: number

  constructor(domain: any, fallbackRateLimitPerMin = DEFAULT_RATE_LIMIT_PER_MIN) {
    this.configTable = domain.table('config')
    this.tokensTable = domain.table('tokens')
    this.fallbackRate = fallbackRateLimitPerMin
  }

  async load(): Promise<{ config: ExtConfig; tokens: TokenRecord[] }> {
    const raw = this.configTable.get('config')
    let config: ExtConfig
    if (raw !== undefined && raw !== null && typeof raw === 'object') {
      config = {
        enabled: raw.enabled === true,
        port: typeof raw.port === 'number' ? raw.port : null,
        allowOrigins: Array.isArray(raw.allowOrigins) ? raw.allowOrigins.filter((origin: unknown) => typeof origin === 'string') : [],
        rateLimitPerMin: typeof raw.rateLimitPerMin === 'number' ? raw.rateLimitPerMin : this.fallbackRate,
      }
    } else {
      config = defaultConfig()
    }
    const tokens: TokenRecord[] = []
    for (const [_key, value] of this.tokensTable.entries()) {
      if (value !== null && typeof value === 'object' && typeof value.id === 'string') tokens.push({ ...(value as TokenRecord), scopes: Array.isArray(value.scopes) ? [...value.scopes] : [] })
    }
    return { config, tokens }
  }

  async saveConfig(config: ExtConfig): Promise<void> {
    await this.configTable.put('config', {
      key: 'config',
      enabled: config.enabled === true,
      port: typeof config.port === 'number' ? config.port : null,
      allowOrigins: [...config.allowOrigins],
      rateLimitPerMin: config.rateLimitPerMin,
    })
  }

  async putToken(record: TokenRecord): Promise<void> {
    await this.tokensTable.put(escapeKey(record.id), { ...record, scopes: [...record.scopes], revokedAt: record.revokedAt ?? null })
  }

  async deleteToken(id: string): Promise<void> {
    await this.tokensTable.delete(escapeKey(id))
  }

  async updateToken(id: string, patch: Partial<TokenRecord>): Promise<void> {
    const key = escapeKey(id)
    const current = this.tokensTable.get(key)
    if (current === undefined || current === null) return
    await this.tokensTable.put(key, { ...current, ...patch, id: current.id, hash: current.hash })
  }
}

function readDshVersion(): string {
  const candidates: string[] = []
  try {
    const require = createRequire(import.meta.url)
    candidates.push(require.resolve('@deepseek-ai/dsh/package.json'))
  } catch {
    /* fall through to the launcher-derived path */
  }
  // The kernel launcher runs <app>/node_modules/@deepseek-ai/dsh/lib/bin.js; derive package.json from it.
  try {
    const entry = typeof process.argv[1] === 'string' ? process.argv[1] : ''
    if (entry.length > 0) candidates.push(path.resolve(path.dirname(entry), '..', 'package.json'))
  } catch {
    /* ignore */
  }
  for (const manifestPath of candidates) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown; version?: unknown }
      if (manifest.name === '@deepseek-ai/dsh' && typeof manifest.version === 'string') return manifest.version
    } catch {
      /* try the next candidate */
    }
  }
  return 'unknown'
}

/** Map a core CodedError to a DSH RemoteError (`extTokens/<kebab-code>`). */
function asRemote<T>(promise: Promise<T>): Promise<T> {
  return Promise.resolve(promise).catch((error: any) => {
    if (error && error.isDSHRemoteError === true) throw error
    const raw = typeof error?.code === 'string' && error.code.length > 0 ? error.code : 'internal_error'
    throw new RemoteError(`extTokens/${raw.replace(/_/g, '-')}`, String(error?.message ?? error), {})
  })
}

export class ExtApiKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']

  private server: ExtApiServer | null = null
  private initFailure: string | null = null

  constructor(ctx: Context) {
    super(ctx, NAMESPACE)
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    try {
      const domain = await ctx.storageDomain.open(extDomainSpec)
      const store = new DomainExtStore(domain)
      const backend = createDshBackend({
        ctx,
        env: process.env,
        log: (message: string) => {
          try {
            process.stderr.write(`mychat-ext-api: ${message}\n`)
          } catch {
            /* ignore */
          }
        },
      })
      const server = new ExtApiServer({
        backend,
        store,
        dshVersion: readDshVersion(),
        onError: (message: string) => {
          try {
            process.stderr.write(`mychat-ext-api: ${message}\n`)
          } catch {
            /* ignore */
          }
        },
      })
      this.server = server
      await server.init()
      ctx.effect(() => async () => {
        try {
          await server.close()
        } catch {
          /* ignore */
        }
        try {
          await domain.close()
        } catch {
          /* ignore */
        }
      }, 'kernel-ext-api.close')

      // Start the listener only when the persisted config says enabled (default: disabled).
      if (server.getState().enabled) {
        try {
          await server.start()
        } catch (error) {
          process.stderr.write(`mychat-ext-api: could not start the external API listener: ${String((error as Error)?.message ?? error)}\n`)
        }
      }

      // App event bus (W6-A contract): cordis event 'mychat/app-event' { name, payload, at?|ts? }.
      const onAppEvent = (event: any): void => {
        try {
          if (event !== null && typeof event === 'object' && typeof event.name === 'string') server.publishEvent(event.name, event.payload ?? {})
        } catch {
          /* ignore */
        }
      }
      try {
        if (typeof ctx.on === 'function') ctx.on('mychat/app-event', onAppEvent)
      } catch {
        /* bus not available */
      }

      const publishEvent = (name: string, payload?: unknown): boolean => {
        if (typeof name !== 'string' || name.length === 0 || name.length > 100) return false
        const safePayload = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {}
        server.publishEvent(name, safePayload)
        try {
          if (typeof ctx.emit === 'function') ctx.emit('mychat/app-event', { name, payload: safePayload, at: new Date().toISOString() })
        } catch {
          /* ignore */
        }
        return true
      }
      try {
        ctx.provide('extApi', {
          version: VERSION,
          publishEvent,
          getState: () => server.getState(),
        })
      } catch {
        /* service name already taken: RPC surface still works */
      }
    } catch (error) {
      this.initFailure = String((error as Error)?.message ?? error)
      process.stderr.write(`mychat-ext-api: initialization failed: ${this.initFailure}\n`)
    }
  }

  private requireServer(): ExtApiServer {
    if (this.server === null) {
      throw new RemoteError('extTokens/not-initialized', this.initFailure === null ? 'ext api server is not initialized yet' : `ext api server failed to initialize: ${this.initFailure}`, {})
    }
    return this.server
  }

  /** Liveness probe (W3 S1 contract): `{pong, namespace, package, stub:false, implemented:true}`. */
  ping() {
    return { pong: true, namespace: NAMESPACE, package: PACKAGE, stub: false, implemented: true }
  }

  /** External API state: `{enabled, listening, port, baseUrl, allowOrigins, rateLimitPerMin, tokenCount, totalTokens, uptimeMs, version, dshVersion, service}`. */
  getState() {
    return this.requireServer().getState()
  }

  /** Patch the external API config (`{enabled?, allowOrigins?, rateLimitPerMin?}`); enabling starts the listener, disabling stops it. */
  setConfig(patch: Record<string, unknown>) {
    return asRemote(this.requireServer().applyConfig(patch))
  }

  /** Create a token `{label?, scopes}` → `{token:'mcx_…' (shown once), record}`. Only sha256(token) is stored. */
  createToken(request: Record<string, unknown>) {
    const input = request !== null && typeof request === 'object' ? request : {}
    return asRemote(this.requireServer().createToken({ label: (input as any).label, scopes: (input as any).scopes }))
  }

  /** List tokens (public records only: no hash, no plaintext). */
  listTokens() {
    return this.requireServer().listTokens()
  }

  /** Revoke a token by id; revocation takes effect immediately (later requests → 401). */
  revokeToken(id: string) {
    return asRemote(this.requireServer().revokeToken(id))
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'getState', invocation: { kind: 'direct' } },
      { method: 'setConfig', invocation: { kind: 'direct' } },
      { method: 'createToken', invocation: { kind: 'direct' } },
      { method: 'listTokens', invocation: { kind: 'direct' } },
      { method: 'revokeToken', invocation: { kind: 'direct' } },
    ])
  }
}

export default ExtApiKernel
