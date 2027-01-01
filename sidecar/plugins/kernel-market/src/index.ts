/**
 * @mychat/kernel-market — `market` Remote namespace (00-FREEZE FC-06, FR-PLUG-3, §5.1 #29, §5.2 #8; owner W6-C).
 *
 * Owns domain `mychat_market` (single: `sources`, `installed`) and the market install/update flow.
 * No bundled official source and no phone-home: nothing is fetched until the user adds an index
 * source (https URL, or a local JSON index file). Packages are downloaded (or read locally),
 * sha256/size checked, and handed to `@mychat/kernel-plugins` (`ctx.get('plugins')`), which owns
 * `v6\files\plugins\**`, the registry, the audit ring and the Host-half overlay fragments.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import { APP_VERSION, PACKAGE, isPlainObject } from './pure'
import { createMarketManager } from './service'
import type { MarketManager, PluginsServiceLike } from './service'

export * from './pure'
export { createMarketManager } from './service'
export type { MarketManager, MarketTables, PluginsServiceLike } from './service'

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()
const initialV1 = { schemaVersion: 1 as const }

/** `mychat_market` (single, new; 00-FREEZE §5.1 #29): user-added index sources + market-installed records. */
export const marketDomainSpec = defineDomain({
  name: 'mychat_market',
  version: 1,
  tables: {
    sources: domainTable(z.object({ id: z.string(), kind: z.enum(['url', 'local']) }).passthrough()),
    installed: domainTable(z.object({ id: z.string(), version: z.string() }).passthrough()),
  },
  global: { schema: globalV1, initial: initialV1 },
})

function asRemote<T>(promise: Promise<T> | T): Promise<T> {
  return Promise.resolve(promise).catch((error: any) => {
    if (error && error.isDSHRemoteError === true) throw error
    const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'market/internal'
    throw new RemoteError(code, String(error?.message ?? error), error?.details ?? {})
  })
}

export class MarketKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']

  private manager: MarketManager | null = null
  private readonly domains: any[] = []

  constructor(ctx: Context) {
    super(ctx, 'market')
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    const facility = ctx.storageDomain
    if (!facility || typeof facility.open !== 'function') throw new Error('kernel-market: storageDomain is unavailable')
    let domain: any
    try {
      domain = await facility.open(marketDomainSpec)
      this.domains.push(domain)
    } catch (error: any) {
      if (error?.code === 'already-open' && typeof facility.get === 'function') {
        domain = facility.get('mychat_market')
        if (domain === undefined || domain === null) throw error
      } else {
        throw error
      }
    }
    try {
      // materialise the frozen `global: {schemaVersion: 1}` header on disk (idempotent)
      await domain.global.set({ schemaVersion: 1 })
    } catch {
      /* optional header materialisation */
    }
    ctx.effect(
      () => async () => {
        for (const opened of this.domains.splice(0)) {
          try {
            await opened?.close?.()
          } catch {
            /* best effort */
          }
        }
        this.manager = null
      },
      'kernel-market.domainClose',
    )
    const plugins = (): PluginsServiceLike | undefined => {
      const service = this.getService('plugins')
      return service as PluginsServiceLike | undefined
    }
    this.manager = createMarketManager({
      tables: { sources: domain.table('sources'), installed: domain.table('installed') },
      plugins,
    })
  }

  private get c(): any {
    return (this as any).ctx
  }

  private getService(name: string): any {
    try {
      const ctx = this.c
      if (ctx && typeof ctx.get === 'function') return ctx.get(name)
    } catch {
      /* absent */
    }
    return undefined
  }

  private ensureManager(): MarketManager {
    if (this.manager === null) throw new RemoteError('market/storage-unavailable', 'mychat_market 存储域尚未就绪', {})
    return this.manager
  }

  // ── Remote surface ──────────────────────────────────────────────────────────────────────────

  /** Liveness probe (W3 S1 contract): `{pong, namespace, package}`. */
  ping() {
    return { pong: true, namespace: 'market', package: PACKAGE, stub: false, appVersion: APP_VERSION }
  }

  listSources() {
    return asRemote(this.ensureManager().listSources())
  }

  /** Add an index source: `{url: 'https://…/index.json'}` or `{path: '<absolute local index.json>', title?}`. */
  addSource(input: any) {
    return asRemote(this.ensureManager().addSource(input))
  }

  removeSource(id: any) {
    return asRemote(this.ensureManager().removeSource(id))
  }

  setSourceEnabled(id: any, enabled: any) {
    return asRemote(this.ensureManager().setSourceEnabled(id, enabled))
  }

  /** Fetch + validate one source's index now (`{sourceId}`); returns the normalised index. */
  fetchIndex(input: any) {
    return asRemote(this.ensureManager().fetchIndex(input))
  }

  /** Merged catalogue with installed/update state (`{sourceId?, q?, category?, tag?, refresh?}`). */
  browse(input: any) {
    return asRemote(this.ensureManager().browse(isPlainObject(input) ? input : {}))
  }

  /** Detail for one plugin id (`{id, sourceId?, refresh?}`) or null. */
  getPlugin(input: any) {
    return asRemote(this.ensureManager().getPlugin(input))
  }

  /** Newer compatible versions for installed plugins. */
  checkUpdates() {
    return asRemote(this.ensureManager().checkUpdates())
  }

  /** Download + verify + install (`{id, version?, sourceId?, confirmHost?}`) through kernel-plugins. */
  install(input: any) {
    return asRemote(this.ensureManager().install(input))
  }

  /** Update an installed plugin to a newer version (`{id, version?, sourceId?, confirmHost?}`). */
  update(input: any) {
    return asRemote(this.ensureManager().update(input))
  }

  /** Uninstall (`{id, purgeData?}`) through kernel-plugins and drop the market record. */
  uninstall(input: any) {
    return asRemote(this.ensureManager().uninstall(input))
  }

  /** Market-installed records reconciled against the plugins registry. */
  listInstalled() {
    return asRemote(this.ensureManager().listInstalled())
  }

  setEnabled(id: any, enabled: any) {
    return asRemote(this.ensureManager().setEnabled(id, enabled))
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listSources', invocation: { kind: 'direct' } },
      { method: 'addSource', invocation: { kind: 'direct' } },
      { method: 'removeSource', invocation: { kind: 'direct' } },
      { method: 'setSourceEnabled', invocation: { kind: 'direct' } },
      { method: 'fetchIndex', invocation: { kind: 'direct' } },
      { method: 'browse', invocation: { kind: 'direct' } },
      { method: 'getPlugin', invocation: { kind: 'direct' } },
      { method: 'checkUpdates', invocation: { kind: 'direct' } },
      { method: 'install', invocation: { kind: 'direct' } },
      { method: 'update', invocation: { kind: 'direct' } },
      { method: 'uninstall', invocation: { kind: 'direct' } },
      { method: 'listInstalled', invocation: { kind: 'direct' } },
      { method: 'setEnabled', invocation: { kind: 'direct' } },
    ])
  }
}

export default MarketKernel
