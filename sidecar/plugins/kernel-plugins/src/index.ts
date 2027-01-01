/**
 * @mychat/kernel-plugins — `plugins` Remote namespace (00-FREEZE FC-04, FR-PLUG-1/2/3, §5.1 #14/#31/#32, §5.2 #7; owner W6-C).
 *
 * Owns the v3 plugin lifecycle and its three domains:
 *   - `mychat_plugins`        (single:    plugins, legacy_v1, kv; `plugins` rows of source `v3` live next to migrated `user-v2` rows)
 *   - `mychat_plugin_storage` (per-record: kv; one record per plugin, ≤1MB quota)
 *   - `mychat_plugin_audit`   (per-record: audit; ring ≤5000, shared with kernel-scripts via `recordAudit`)
 * plus `v6\files\plugins\**`. Host-half plugins get `$DSH_HOME/plugins-overlay/<id>.yml` (FR-PLUG-2) and a
 * `kernel.configChanged {reason:'plugins'}` notification over the host pipe (Rust recompiles the overlay and
 * restarts the sidecar). All rules live in ./pure.ts and ./service.ts; this file only wires domains + RPC.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import { APP_VERSION, PACKAGE, isPlainObject } from './pure'
import { createPluginManager, resolvePluginPaths } from './service'
import type { PluginManager, PluginTables } from './service'

export * from './pure'
export { createPluginManager, renderOverlayFragment, resolvePluginPaths } from './service'
export type { PluginManager, PluginTables, PluginPaths } from './service'

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()
const initialV1 = { schemaVersion: 1 as const }

/**
 * `mychat_plugins` (single, migrated domain from 0.5.0). Lenient row schemas: migrated rows are
 * `{id, source:'user-v2', enabled, manifest, entry, dir, permissions, legacy}` and v3 rows are
 * `{id, source:'v3', …}` — both must open and round-trip losslessly (kernel-migrate verifies the v2 part).
 */
export const pluginsDomainSpec = defineDomain({
  name: 'mychat_plugins',
  version: 1,
  tables: {
    plugins: domainTable(z.object({ id: z.string(), source: z.string() }).passthrough()),
    legacy_v1: domainTable(z.object({ id: z.string() }).passthrough()),
    kv: domainTable(z.object({}).passthrough()),
  },
  global: { schema: globalV1, initial: initialV1 },
})

/** `mychat_plugin_storage` (per-record, new; 00-FREEZE §5.1 #31): v3 plugin private KV, one record per plugin (≤1MB). */
export const pluginStorageDomainSpec = defineDomain({
  name: 'mychat_plugin_storage',
  version: 1,
  layout: 'per-record',
  tables: {
    kv: domainTable(
      z
        .object({
          pluginId: z.string(),
          entries: z.record(z.string(), z.string()),
          updatedAt: z.string(),
        })
        .passthrough(),
    ),
  },
  global: { schema: globalV1, initial: initialV1 },
})

/**
 * `mychat_plugin_audit` (per-record, new; 00-FREEZE §5.1 #32): `{id, ts, pluginId, action, detail, actor}`,
 * ring ≤5000. Shared with kernel-scripts (`permission-deny` records, pluginId `script:<id>`).
 */
export const pluginAuditDomainSpec = defineDomain({
  name: 'mychat_plugin_audit',
  version: 1,
  layout: 'per-record',
  tables: {
    audit: domainTable(
      z
        .object({
          id: z.string(),
          ts: z.string(),
          pluginId: z.string(),
          action: z.string(),
          detail: z.unknown().optional(),
          actor: z.string().optional(),
        })
        .passthrough(),
    ),
  },
  global: { schema: globalV1, initial: initialV1 },
})

/** Re-throw a core validation error as a RemoteError so the gateway keeps its stable `code`. */
function asRemote<T>(promise: Promise<T> | T): Promise<T> {
  return Promise.resolve(promise).catch((error: any) => {
    if (error && error.isDSHRemoteError === true) throw error
    const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'plugins/internal'
    throw new RemoteError(code, String(error?.message ?? error), error?.details ?? {})
  })
}

export class PluginsKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']

  private manager: PluginManager | null = null
  private pathsError: string | null = null
  private tables: PluginTables | null = null
  private readonly domains: any[] = []

  constructor(ctx: Context) {
    super(ctx, 'plugins')
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    const facility = ctx.storageDomain
    if (!facility || typeof facility.open !== 'function') throw new Error('kernel-plugins: storageDomain is unavailable')
    const openOrGet = async (spec: any): Promise<any> => {
      try {
        const opened = await facility.open(spec)
        this.domains.push(opened)
        return opened
      } catch (error: any) {
        if (error?.code === 'already-open' && typeof facility.get === 'function') {
          const existing = facility.get(spec.name)
          if (existing !== undefined && existing !== null) return existing
        }
        throw error
      }
    }
    const pluginsDomain = await openOrGet(pluginsDomainSpec)
    const storageDomain = await openOrGet(pluginStorageDomainSpec)
    const auditDomain = await openOrGet(pluginAuditDomainSpec)
    // Materialise the frozen `global: {schemaVersion: 1}` header on first write (idempotent; keeps
    // `mychat_plugins.json` identical whether the file was created by migrate or by this package).
    for (const domain of [pluginsDomain, storageDomain, auditDomain]) {
      try {
        // storage-domain exposes the spec `initial` until the global is written, so the only way to
        // materialise the header on disk is an explicit idempotent set (same value migrate writes).
        await domain.global.set({ schemaVersion: 1 })
      } catch {
        /* a foreign opener's global schema may reject the value; the unit header is what matters */
      }
    }
    ctx.effect(
      () => async () => {
        for (const domain of this.domains.splice(0)) {
          try {
            await domain?.close?.()
          } catch {
            /* best effort */
          }
        }
        this.manager = null
        this.tables = null
      },
      'kernel-plugins.domainClose',
    )
    this.tables = {
      plugins: pluginsDomain.table('plugins'),
      storage: storageDomain.table('kv'),
      audit: auditDomain.table('audit'),
    }
    this.ensureManager()
    if (this.manager !== null) {
      try {
        const repair = await this.manager.repairOverlay()
        if (repair.written.length > 0 || repair.removed.length > 0 || repair.warnings.length > 0) {
          this.warn(`overlay reconcile: written=${JSON.stringify(repair.written)} removed=${JSON.stringify(repair.removed)} warnings=${JSON.stringify(repair.warnings)}`)
        }
      } catch (error) {
        this.warn(`overlay reconcile failed: ${String((error as Error)?.message ?? error)}`)
      }
    }
  }

  private get c(): any {
    return (this as any).ctx
  }

  private warn(message: string): void {
    try {
      const logger = this.c?.logger
      if (logger && typeof logger.warn === 'function') logger.warn(`kernel-plugins: ${message}`)
    } catch {
      /* logging must never break the plugin surface */
    }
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

  private ensureManager(): PluginManager {
    if (this.manager !== null) return this.manager
    if (this.tables === null) throw new RemoteError('plugins/storage-unavailable', 'mychat_plugins 存储域尚未就绪', {})
    try {
      const paths = resolvePluginPaths(process.env)
      this.pathsError = null
      this.manager = createPluginManager({
        paths,
        tables: this.tables,
        notify: (name, payload) => {
          const pipe = this.getService('mychatHost')
          if (pipe && typeof pipe.notify === 'function') pipe.notify(name, payload)
        },
      })
      return this.manager
    } catch (error: any) {
      this.pathsError = String(error?.message ?? error)
      throw new RemoteError(error?.code ?? 'plugins/paths-unavailable', this.pathsError, {})
    }
  }

  // ── Remote surface ──────────────────────────────────────────────────────────────────────────

  /** Liveness probe (W3 S1 contract): `{pong, namespace, package}`. */
  ping() {
    return { pong: true, namespace: 'plugins', package: PACKAGE, stub: false, appVersion: APP_VERSION }
  }

  /** Validate a ZIP without installing (confirmation dialog data: sha256, risks, engines, host rows). */
  inspectZip(input: any) {
    return asRemote(this.ensureManager().inspectZip(input))
  }

  /** Install a v3 plugin ZIP (`{zipBase64|zipPath, expectedSha256?, confirmHost?, origin?}`). */
  installFromZip(input: any) {
    return asRemote(this.ensureManager().installFromZip(input))
  }

  /** Update an installed v3 plugin from a ZIP (newer version required; old version kept in `.trash`). */
  updateFromZip(input: any) {
    return asRemote(this.ensureManager().updateFromZip(input))
  }

  /** Uninstall a v3 plugin (`options.purgeData` also drops its KV record). */
  uninstall(id: any, options?: any) {
    return asRemote(this.ensureManager().uninstall(id, options))
  }

  /** Registry rows: v3 records (`format:'v3'`) and migrated v2 records (`format:'v2'`). */
  listInstalled() {
    return asRemote(this.ensureManager().listInstalled())
  }

  getPlugin(id: any) {
    return asRemote(this.ensureManager().getPlugin(id))
  }

  /** UI half enable/disable (takes effect in the shell's plugin runtime immediately). */
  setEnabled(id: any, enabled: any) {
    return asRemote(this.ensureManager().setEnabled(id, enabled))
  }

  /** Host half enable/disable: writes/removes `plugins-overlay/<id>.yml` and emits `kernel.configChanged{plugins}`. */
  setHostEnabled(id: any, enabled: any) {
    return asRemote(this.ensureManager().setHostEnabled(id, enabled))
  }

  /** Reconcile `plugins-overlay/*.yml` with the registry (also runs at kernel boot). */
  repairOverlay() {
    return asRemote(this.ensureManager().repairOverlay())
  }

  kvGet(id: any, key: any) {
    return asRemote(this.ensureManager().kvGet(id, key))
  }

  kvSet(id: any, key: any, value: any) {
    return asRemote(this.ensureManager().kvSet(id, key, value))
  }

  kvDelete(id: any, key: any) {
    return asRemote(this.ensureManager().kvDelete(id, key))
  }

  kvList(id: any) {
    return asRemote(this.ensureManager().kvList(id))
  }

  kvClear(id: any) {
    return asRemote(this.ensureManager().kvClear(id))
  }

  /** Audit trail, newest first (`{limit?≤500, pluginId?}`). */
  listAudit(options: any) {
    return asRemote(this.ensureManager().listAudit(isPlainObject(options) ? options : {}))
  }

  /**
   * In-process audit append (NOT a Remote method): kernel-scripts calls
   * `ctx.get('plugins').recordAudit({pluginId:'script:<id>', action:'permission-deny', detail, actor:'system'})`.
   */
  recordAudit(input: any) {
    return this.ensureManager().recordAudit(input)
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'inspectZip', invocation: { kind: 'direct' } },
      { method: 'installFromZip', invocation: { kind: 'direct' } },
      { method: 'updateFromZip', invocation: { kind: 'direct' } },
      { method: 'uninstall', invocation: { kind: 'direct' } },
      { method: 'listInstalled', invocation: { kind: 'direct' } },
      { method: 'getPlugin', invocation: { kind: 'direct' } },
      { method: 'setEnabled', invocation: { kind: 'direct' } },
      { method: 'setHostEnabled', invocation: { kind: 'direct' } },
      { method: 'repairOverlay', invocation: { kind: 'direct' } },
      { method: 'kvGet', invocation: { kind: 'direct' } },
      { method: 'kvSet', invocation: { kind: 'direct' } },
      { method: 'kvDelete', invocation: { kind: 'direct' } },
      { method: 'kvList', invocation: { kind: 'direct' } },
      { method: 'kvClear', invocation: { kind: 'direct' } },
      { method: 'listAudit', invocation: { kind: 'direct' } },
    ])
  }
}

export default PluginsKernel
