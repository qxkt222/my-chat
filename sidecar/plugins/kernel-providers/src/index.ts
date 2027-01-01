/**
 * @mychat/kernel-providers — `providers` Remote namespace + owner of the `mychat_models` domain
 * (00-FREEZE §5.2 #11, FC-10, FR-MODEL-1, R18/R19).
 *
 * Storage: the dsh-storage-domain `mychat_models` single unit (`<DSH_HOME>/data/mychat_models.json`).
 *   models / legacy_adapters  written by migration; read here (`legacy.list`, `routes.importLegacy`)
 *   routes                    pi-ai route records  {routeId, presetId, displayName, api, baseURL, models, compat, reasoningEffort, credentialRef, builtin, enabled, …}
 *   defaults                  key `default`: {defaultRoute, defaultModel, reasoningEffort?, …}
 *   auxiliary                 keys `session-title | translation | timeline-report | auto-review`
 *   runtime                   key `llama`: {llamaPort, …}
 *
 * Every mutation of routes / defaults / auxiliary / runtime sends `kernel.configChanged
 * {reason:'providers'}` over the stdio host pipe (`mychatHost.notify`): the Rust supervisor
 * recompiles the home overlay with `@mychat/kernel-overlay` and restarts the sidecar (R19).
 * Credential writes (`credentials.set/unset`) do NOT restart: keys resolve live over the vault pipe
 * on every provider call (R5).
 *
 * Secrets: this namespace never returns, logs or stores a credential value. `credentials.set` only
 * forwards the value to `ctx.credentials.set(ref, value)` (→ kernel-credentials → vault pipe).
 * `credentials.describe` returns `{configured, masked?, writable}` from `ctx.credentials.describe`.
 *
 * Internal (non-Remote) surface used by `@mychat/kernel-llm-template`: `ready()`,
 * `readLegacyAdapters()`.
 */
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Context } from '@deepseek-ai/cordis'
import { markRemoteMethods } from './remote-marker'
import { modelsDomainSpec } from './models-spec'
import { LOCAL_LLAMA_CARD, PRESET_CARDS, TEMPLATE_CARD, presetCardsView } from './presets'
import { effectiveRouteCredentialRef, effectiveTemplateCredentialRef, isPlainObject, TEMPLATE_PROVIDER_ID } from './refs'
import { ProvidersError, AUXILIARY_SLOTS, normalizeAuxiliaryInput, normalizeDefaultsInput, normalizeRouteIdInput, normalizeRouteInput, normalizeRuntimeInput, PROTOCOL_APIS } from './validate'
import { runConnectionTest, runDiscoverModels } from './ops'
import { planLegacyImport } from './legacy-import'
import { LegacyModelAdapter } from './legacy-adapter'
import { legacyRecordId } from './legacy-bridge'

const PACKAGE = '@mychat/kernel-providers'
const NS = 'providers'
const DEFAULT_LLAMA_PORT = 8143
const REMOTE_METHODS = [
  { method: 'ping', invocation: { kind: 'direct' as const } },
  { method: 'presets', invocation: { kind: 'direct' as const } },
  { method: 'reload', invocation: { kind: 'direct' as const } },
  { method: 'routesList', exportName: 'routes.list', invocation: { kind: 'direct' as const } },
  { method: 'routesGet', exportName: 'routes.get', invocation: { kind: 'direct' as const } },
  { method: 'routesPut', exportName: 'routes.put', invocation: { kind: 'direct' as const } },
  { method: 'routesDelete', exportName: 'routes.delete', invocation: { kind: 'direct' as const } },
  { method: 'routesImportLegacy', exportName: 'routes.importLegacy', invocation: { kind: 'direct' as const } },
  { method: 'legacyList', exportName: 'legacy.list', invocation: { kind: 'direct' as const } },
  { method: 'defaultsGet', exportName: 'defaults.get', invocation: { kind: 'direct' as const } },
  { method: 'defaultsSet', exportName: 'defaults.set', invocation: { kind: 'direct' as const } },
  { method: 'auxiliaryGet', exportName: 'auxiliary.get', invocation: { kind: 'direct' as const } },
  { method: 'auxiliarySet', exportName: 'auxiliary.set', invocation: { kind: 'direct' as const } },
  { method: 'auxiliaryClear', exportName: 'auxiliary.clear', invocation: { kind: 'direct' as const } },
  { method: 'runtimeGet', exportName: 'runtime.get', invocation: { kind: 'direct' as const } },
  { method: 'runtimeSet', exportName: 'runtime.set', invocation: { kind: 'direct' as const } },
  { method: 'credentialsDescribe', exportName: 'credentials.describe', invocation: { kind: 'direct' as const } },
  { method: 'credentialsSet', exportName: 'credentials.set', invocation: { kind: 'direct' as const } },
  { method: 'credentialsUnset', exportName: 'credentials.unset', invocation: { kind: 'direct' as const } },
  { method: 'discoverModels', invocation: { kind: 'direct' as const } },
  { method: 'testConnection', invocation: { kind: 'direct' as const } },
]

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

function nowIso(): string {
  return new Date().toISOString()
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Result of `providers/reload` (W8-fix2): the domain was reopened from disk and re-bootstrapped. */
export interface ProvidersReloadResult {
  reloaded: true
  /** Route ids created by the FR-MODEL-1 auto-import on the reloaded domain ([] when none). */
  imported: string[]
  /** True when `imported` is non-empty — `kernel.configChanged {reason:'providers'}` was emitted. */
  restartRequired: boolean
  /** Record counts of the reloaded domain state. */
  models: number
  routes: number
  defaults: number
}

export class KernelProviders extends TypertRemoteService {
  static inject: string[] = ['storageDomain', 'credentials', 'llm', 'mychatHost']

  private readonly hostCtx: any
  private domain: any = undefined
  private opening: Promise<void> | undefined
  private initError: string | undefined
  private legacyAdapterHandle: unknown = undefined
  /** Serializes domain reopen/reload against this plugin's domain operations. */
  private domainQueue: Promise<void> = Promise.resolve()
  private disposeRegistered = false
  /**
   * Fingerprint (`mtimeNs:size` / `'absent'`) of `<DSH_HOME>/data/mychat_models.json` as of the moment
   * the in-memory domain snapshot was loaded (or last written by us). `undefined` = not captured yet,
   * `null` = cannot be guarded (no DSH_HOME / unexpected stat failure).
   */
  private diskStamp: string | null | undefined = undefined

  constructor(ctx: Context) {
    super(ctx, NS)
    this.hostCtx = ctx
    // Wrap every Remote method so ProvidersError / unexpected failures cross the wire as a typed
    // RemoteError (`providers/*` code preserved; plain Errors become `providers/internal`).
    for (const entry of REMOTE_METHODS) {
      const original = (this as any)[entry.method]
      if (typeof original !== 'function') continue
      Object.defineProperty(this, entry.method, {
        configurable: true,
        writable: true,
        value: (...args: any[]) => this.guardRemote(() => original.apply(this, args)),
      })
    }
    // Open the domain eagerly; failures are captured (never thrown at boot) and surface as
    // `providers/storage-unavailable` on data methods. Once open, bootstrap the legacy-model
    // compatibility surface (first-boot route import + migrated-session LlmAdapter bridge).
    // W8-fix2: the Rust supervisor starts the kernel at app init, BEFORE first-boot migration has
    // written `mychat_models.json` — `reload()` (migration completion) and the stale-disk guard on
    // every domain operation reopen the domain from disk so the migrated data is never missed and
    // never overwritten by the pre-migration empty snapshot.
    this.opening = this.openDomain().then(() => this.bootstrapLegacyModels().then(() => undefined))
  }

  private async guardRemote<T>(run: () => T | Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (error instanceof RemoteError) throw error
      if (error instanceof ProvidersError) {
        throw new RemoteError(error.code, error.message, error.details ?? {})
      }
      throw new RemoteError('providers/internal', messageOf(error))
    }
  }

  private async openDomain(): Promise<void> {
    try {
      const facility = this.hostCtx.get?.('storageDomain')
      if (facility === undefined || facility === null || typeof facility.open !== 'function') {
        throw new Error('storageDomain service is unavailable')
      }
      const domain = await facility.open(modelsDomainSpec)
      this.domain = domain
      this.initError = undefined
      this.rememberDiskStamp()
      this.registerDispose()
    } catch (error) {
      this.initError = messageOf(error)
      this.domain = undefined
      try {
        this.hostCtx.logger?.warn?.(`kernel-providers: mychat_models domain unavailable: ${this.initError}`)
      } catch {
        /* ignore logging failures */
      }
    }
  }

  /** Close the current domain handle on plugin disposal (one effect for the plugin's lifetime). */
  private registerDispose(): void {
    if (this.disposeRegistered) return
    this.disposeRegistered = true
    try {
      this.hostCtx.effect?.(() => () => {
        try {
          void this.domain?.close?.()
        } catch {
          /* best effort */
        }
      })
    } catch {
      /* diagnostics only */
    }
  }

  /** `<DSH_HOME>/data/mychat_models.json` (dsh-storage-json single unit root = dshHomePath('data')). */
  private modelsUnitPath(): string | null {
    const home = process.env.DSH_HOME
    if (typeof home !== 'string' || home === '') return null
    return join(home, 'data', 'mychat_models.json')
  }

  /** Cheap on-disk fingerprint of the unit file: `'absent'`, `<mtimeNs>:<size>`, or `null` (unguarded). */
  private readDiskStamp(): string | null {
    const file = this.modelsUnitPath()
    if (file === null) return null
    try {
      const stat = statSync(file, { bigint: true })
      return `${stat.mtimeNs}:${stat.size}`
    } catch (error) {
      return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'absent' : null
    }
  }

  /** Record the unit-file fingerprint that matches the current in-memory domain snapshot. */
  private rememberDiskStamp(): void {
    this.diskStamp = this.readDiskStamp()
  }

  /** Run one job serialized with domain reopen/reloads issued by this plugin. */
  private enqueueDomainOp<T>(job: () => Promise<T>): Promise<T> {
    const run = this.domainQueue.then(job, job)
    this.domainQueue = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Reopen the `mychat_models` domain from disk (close → facility.open → fresh `loadAll`) and,
   * depending on `bootstrap`, run the legacy bootstrap (FR-MODEL-1 auto-import + bridge) or only
   * re-register the bridge. Caller must hold the domain queue. Never called while `this.opening`
   * is pending (the queue job awaits `ready()` first).
   */
  private async reopenDomainLocked(bootstrap: boolean): Promise<ProvidersReloadResult> {
    const facility = this.hostCtx.get?.('storageDomain')
    if (facility === undefined || facility === null || typeof facility.open !== 'function') {
      throw new ProvidersError('providers/storage-unavailable', 'storageDomain service is unavailable')
    }
    const previous = this.domain
    this.domain = undefined
    if (previous !== undefined) {
      try {
        await previous.close?.()
      } catch {
        /* best effort: Domain.close() frees the facility name in onClosed */
      }
    }
    let domain: any
    try {
      domain = await facility.open(modelsDomainSpec)
    } catch (error) {
      this.initError = messageOf(error)
      throw new ProvidersError('providers/storage-unavailable', `mychat_models domain reload failed: ${this.initError}`)
    }
    this.domain = domain
    this.initError = undefined
    this.rememberDiskStamp()
    let imported: string[] = []
    if (bootstrap) {
      imported = await this.bootstrapLegacyModels()
    } else {
      try {
        this.registerLegacyModelAdapter()
      } catch (error) {
        this.bootLog('warn', `kernel-providers: legacy model bridge unavailable: ${messageOf(error)}`)
      }
    }
    const result: ProvidersReloadResult = {
      reloaded: true,
      imported,
      restartRequired: imported.length > 0,
      models: this.tableSize('models'),
      routes: this.tableSize('routes'),
      defaults: this.tableSize('defaults'),
    }
    this.bootLog('info', `kernel-providers: mychat_models reloaded from disk (imported=${imported.length}, routes=${result.routes}, models=${result.models})`)
    return result
  }

  private tableSize(name: string): number {
    try {
      let count = 0
      for (const [, value] of this.domain.table(name).entries()) if (isPlainObject(value)) count += 1
      return count
    } catch {
      return 0
    }
  }

  /**
   * Stale-snapshot guard (caller holds the domain queue): if `mychat_models.json` changed on disk
   * after our in-memory snapshot was loaded (e.g. `kernel-migrate` convert wrote the migrated
   * `models`/`legacy_adapters` records while the kernel was already running), reopen the domain from
   * disk BEFORE reading/writing so the next full-unit publish can never clobber the migrated data.
   * Reopen-only (no auto-import/configChanged): the pending operation owns its notification.
   */
  private async refreshIfStaleLocked(): Promise<void> {
    if (this.diskStamp === null || this.diskStamp === undefined) return
    const stamp = this.readDiskStamp()
    if (stamp === null || stamp === this.diskStamp) return
    this.bootLog('info', 'kernel-providers: mychat_models.json changed on disk; reopening the domain before the next operation')
    await this.reopenDomainLocked(false)
  }

  /** Reopen from disk when stale (fast path: no queue hop while the stamp is unchanged). */
  private async refreshIfStale(): Promise<void> {
    if (this.diskStamp === null || this.diskStamp === undefined) return
    const stamp = this.readDiskStamp()
    if (stamp === null || stamp === this.diskStamp) return
    await this.enqueueDomainOp(async () => {
      await this.ready()
      await this.refreshIfStaleLocked()
    })
  }

  /** Serialized read: wait for the initial open, reopen if the unit file changed, then run `job`. */
  private async readOp<T>(job: () => T | Promise<T>): Promise<T> {
    return this.enqueueDomainOp(async () => {
      await this.ready()
      await this.refreshIfStaleLocked()
      return job()
    })
  }

  /** Serialized write: wait for the initial open, reopen if the unit file changed, then run `job`. */
  private async writeOp<T>(job: () => Promise<T>): Promise<T> {
    return this.enqueueDomainOp(async () => {
      await this.ready()
      await this.refreshIfStaleLocked()
      return job()
    })
  }

  /**
   * Legacy bootstrap, run when the domain opens at kernel boot AND again on `reload()` (migration
   * completion in the same kernel session, W8-fix2):
   *  1. first-boot route import — a freshly migrated v6 has `mychat_models.models` (legacy records)
   *     but no `routes` table at all. Run the FR-MODEL-1 plan once (identical to the user-triggered
   *     `routes.importLegacy`) so the old models are immediately available as routes/defaults
   *     instead of an empty model picker; notifies `kernel.configChanged` so the Rust supervisor
   *     recompiles the overlay. Never fires when any route already exists (user-configured routes
   *     are untouched; deleting every route by hand is the only way it could re-run).
   *  2. migrated-session bridge — register `LegacyModelAdapter` for every legacy model record id
   *     (`mc-…`) that no other adapter owns, so session logs pinned to the old model id
   *     (`{provider:'mc-…', model:'<old name>'}`) resolve to a live route in chat/roleplay/simulate.
   * Failures never break boot (logged only). Returns the route ids created by the auto-import.
   */
  private async bootstrapLegacyModels(): Promise<string[]> {
    if (this.domain === undefined) return []
    let imported: string[] = []
    try {
      imported = await this.autoImportLegacyRoutes()
    } catch (error) {
      this.bootLog('warn', `kernel-providers: first-boot legacy route import skipped: ${messageOf(error)}`)
    }
    try {
      this.registerLegacyModelAdapter()
    } catch (error) {
      this.bootLog('warn', `kernel-providers: legacy model bridge unavailable: ${messageOf(error)}`)
    }
    return imported
  }

  private bootLog(level: 'info' | 'warn', message: string): void {
    try {
      const logger = this.hostCtx.logger
      if (level === 'warn') logger?.warn?.(message)
      else logger?.info?.(message)
    } catch {
      /* ignore logging failures */
    }
    try {
      // The cordis logger only buffers in memory in this kernel build (no stdio exporter);
      // stderr is the sidecar log channel (dsh-host pipe.ts) and the Rust supervisor writes it to
      // kernel.log as `[stderr] …`, so legacy auto-import / reload stays visible there.
      process.stderr.write(`${message}\n`)
    } catch {
      /* ignore logging failures */
    }
  }

  private async autoImportLegacyRoutes(): Promise<string[]> {
    if (this.domain === undefined) return []
    const routesTable = this.domain.table('routes')
    let existingRoutes = 0
    for (const [, value] of routesTable.entries()) if (isPlainObject(value)) existingRoutes += 1
    if (existingRoutes > 0) return []
    const modelsTable = Object.fromEntries(this.domain.table('models').entries())
    if (Object.keys(modelsTable).length === 0) return []
    const now = nowIso()
    const plan = planLegacyImport(modelsTable, {}, now)
    if (plan.upserts.length === 0) return []
    for (const record of plan.upserts) await routesTable.put(String(record.routeId), record)
    const defaultsTable = this.domain.table('defaults')
    const currentDefault = defaultsTable.get('default')
    const hasDefault = isPlainObject(currentDefault) && typeof currentDefault.defaultRoute === 'string' && currentDefault.defaultRoute !== ''
    if (!hasDefault) {
      for (const record of plan.upserts) {
        if (record.enabled === false) continue
        const models = Array.isArray(record.models) ? record.models : []
        const first = models.find((entry: any) => isPlainObject(entry) && typeof entry.id === 'string')
        if (first !== undefined) {
          await defaultsTable.put('default', { key: 'default', defaultRoute: record.routeId, defaultModel: first.id, updatedAt: now })
          break
        }
      }
    }
    this.rememberDiskStamp()
    this.bootLog('info', `kernel-providers: legacy auto-import wrote ${plan.upserts.length} route(s) (${plan.createdRouteIds.join(', ')})`)
    this.notifyConfigChanged('providers')
    return [...plan.createdRouteIds]
  }

  private registerLegacyModelAdapter(): string[] {
    const llm = this.hostCtx.get?.('llm')
    if (llm === undefined || llm === null || typeof llm.registerAdapter !== 'function' || typeof llm.listProviders !== 'function') return []
    const registered = new Set<string>()
    for (const provider of llm.listProviders() ?? []) {
      const id = isPlainObject(provider) ? provider.id : undefined
      if (typeof id === 'string' && id !== '') registered.add(id)
    }
    const ids: string[] = []
    let routeIds = new Set<string>()
    try {
      routeIds = new Set(Object.keys(this.routesSnapshot()))
    } catch {
      routeIds = new Set()
    }
    for (const record of this.readLegacyModels()) {
      const id = legacyRecordId(record)
      if (id === null || id === TEMPLATE_PROVIDER_ID || registered.has(id) || routeIds.has(id) || ids.includes(id)) continue
      ids.push(id)
    }
    if (ids.length === 0) return []
    const adapter = new LegacyModelAdapter({
      listRecords: () => this.readLegacyModels(),
      listRoutes: () => {
        try {
          return Object.values(this.routesSnapshot())
        } catch {
          return []
        }
      },
      readDefault: () => {
        try {
          const record = this.domain.table('defaults').get('default')
          return isPlainObject(record) ? (record as Record<string, any>) : undefined
        } catch {
          return undefined
        }
      },
      registeredProviders: () => {
        try {
          return (llm.listProviders() ?? [])
            .map((provider: any) => (isPlainObject(provider) ? provider.id : undefined))
            .filter((id: unknown): id is string => typeof id === 'string' && id !== '')
        } catch {
          return []
        }
      },
      stream: (options: any) => llm.stream(options),
      resolveModelInfo: typeof llm.resolveModelInfo === 'function' ? (provider: string, model: string) => llm.resolveModelInfo(provider, model) : undefined,
    })
    this.legacyAdapterHandle = llm.registerAdapter(ids, adapter)
    return [...ids]
  }

  /** Internal: resolves once the storage domain open attempt settled. */
  async ready(): Promise<void> {
    if (this.opening !== undefined) await this.opening
  }

  private assertReady(): any {
    if (this.domain === undefined) {
      throw new ProvidersError('providers/storage-unavailable', `mychat_models storage is unavailable${this.initError === undefined ? '' : `: ${this.initError}`}`)
    }
    return this.domain
  }

  private table(name: string): any {
    return this.assertReady().table(name)
  }

  private routesSnapshot(): Record<string, Record<string, any>> {
    const table = this.assertReady().table('routes')
    const out: Record<string, Record<string, any>> = {}
    for (const [key, value] of table.entries()) {
      if (isPlainObject(value)) out[typeof value.routeId === 'string' && value.routeId !== '' ? value.routeId : key] = value as Record<string, any>
    }
    return out
  }

  private getRoute(routeId: unknown): Record<string, any> | undefined {
    if (typeof routeId !== 'string' || routeId === '' || this.domain === undefined) return undefined
    const table = this.domain.table('routes')
    const direct = table.get(routeId)
    if (isPlainObject(direct)) return direct as Record<string, any>
    for (const [, value] of table.entries()) {
      if (isPlainObject(value) && value.routeId === routeId) return value as Record<string, any>
    }
    return undefined
  }

  private async putRoute(record: Record<string, any>): Promise<void> {
    const table = this.table('routes')
    await table.put(record.routeId, record)
  }

  private notifyConfigChanged(reason: 'providers' | 'mcp'): void {
    try {
      const pipe = this.hostCtx.get?.('mychatHost')
      pipe?.notify?.('kernel.configChanged', { reason })
    } catch {
      /* no Rust peer reachable (tests) — nothing to notify */
    }
  }

  private effectiveLlamaPort(): number {
    try {
      const table = this.table('runtime')
      const record = table.get('llama')
      if (isPlainObject(record) && typeof record.llamaPort === 'number' && Number.isSafeInteger(record.llamaPort) && record.llamaPort >= 1 && record.llamaPort <= 65535) {
        return record.llamaPort
      }
    } catch {
      /* storage unavailable → env/default */
    }
    const raw = process.env.MYCHAT_LLAMA_PORT
    if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
      const parsed = Number(raw.trim())
      if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 65535) return parsed
    }
    return DEFAULT_LLAMA_PORT
  }

  /** Route view for discovery: local-llama gets its computed baseURL (never stored). */
  private routeForDiscovery(routeId: string): Record<string, unknown> | undefined {
    const record = this.getRoute(routeId)
    if (record === undefined) return undefined
    const copy: Record<string, unknown> = { ...record }
    if (routeId === 'local-llama' && (typeof copy.baseURL !== 'string' || copy.baseURL === '')) {
      copy.baseURL = `http://127.0.0.1:${this.effectiveLlamaPort()}/v1`
    }
    return copy
  }

  private resolveCredentialTarget(input: unknown): { ref: string; kind: 'model' | 'template'; source: string } {
    const request = isPlainObject(input) ? input : {}
    const adapterId = typeof request.adapterId === 'string' ? request.adapterId.trim() : ''
    if (adapterId !== '') {
      const table = this.table('legacy_adapters')
      let record: Record<string, any> | undefined
      const direct = table.get(adapterId)
      if (isPlainObject(direct)) record = direct as Record<string, any>
      if (record === undefined) {
        for (const [key, value] of table.entries()) {
          if (!isPlainObject(value)) continue
          if (value.id === adapterId || value.template?.id === adapterId || key === adapterId) {
            record = value as Record<string, any>
            break
          }
        }
      }
      if (record === undefined) throw new ProvidersError('providers/not-found', `legacy adapter "${adapterId}" does not exist`)
      return { ref: effectiveTemplateCredentialRef(record, adapterId), kind: 'template', source: `adapter:${adapterId}` }
    }
    const routeId = typeof request.routeId === 'string' ? request.routeId.trim() : ''
    if (routeId === '') throw new ProvidersError('providers/invalid-argument', 'request needs a routeId or an adapterId')
    const route = this.getRoute(routeId)
    if (route === undefined) throw new ProvidersError('providers/route-not-found', `route "${routeId}" does not exist`)
    const ref = effectiveRouteCredentialRef(route)
    if (ref === null) throw new ProvidersError('providers/no-credential-ref', `route "${routeId}" uses no credential reference (local or template route)`)
    return { ref, kind: 'model', source: `route:${routeId}` }
  }

  // ── liveness ──────────────────────────────────────────────────────────────

  /** Liveness probe (kept from the W3 stub for kernel-tests/w3-protocol-args.test.mjs). */
  ping() {
    return { pong: true, namespace: NS, package: PACKAGE, stub: false }
  }

  // ── reload from disk (W8-fix2 / W8 accept-3 §5-1) ─────────────────────────

  /**
   * Reopen the `mychat_models` domain from disk (`close()` → `facility.open()` → fresh `loadAll`) and
   * re-run the legacy bootstrap (FR-MODEL-1 auto-import + migrated-session bridge).
   *
   * Why: the Rust supervisor starts the kernel at app init, i.e. BEFORE first-boot migration has
   * written `mychat_models.json`. The domain opened then holds an empty pre-migration snapshot, so
   * the boot-time bootstrap saw no legacy models (no routes imported, no bridge, empty picker) and a
   * later full-unit publish would overwrite the migrated `models`/`legacy_adapters` records.
   * The frontend calls this once migration is `complete` (same kernel session, no app restart):
   * reopening loads the migrated records → auto-import writes routes/defaults and emits
   * `kernel.configChanged {reason:'providers'}` (Rust recompiles the overlay + planned restart →
   * next generation serves the imported routes; the bridge was registered) → return value reports
   * `imported`/`restartRequired`. Idempotent: with any route present, or no legacy models, it only
   * reopens the domain (bridge re-registration is a no-op) and emits nothing.
   * Failures surface as `providers/storage-unavailable` (never swallowed).
   */
  async reload(): Promise<ProvidersReloadResult> {
    await this.ready()
    return this.enqueueDomainOp(() => this.reopenDomainLocked(true))
  }

  // ── preset cards (03 §7.1 as data) ────────────────────────────────────────

  presets() {
    return {
      presets: presetCardsView(),
      extra: [
        {
          id: LOCAL_LLAMA_CARD.id, name: LOCAL_LLAMA_CARD.name, category: LOCAL_LLAMA_CARD.category, routeId: LOCAL_LLAMA_CARD.routeId,
          routeKind: LOCAL_LLAMA_CARD.routeKind, api: LOCAL_LLAMA_CARD.api, baseURL: LOCAL_LLAMA_CARD.baseURL,
          credentialRef: LOCAL_LLAMA_CARD.credentialRef, defaultModels: [], verified: LOCAL_LLAMA_CARD.verified, notes: LOCAL_LLAMA_CARD.notes,
        },
      ],
      template: { ...TEMPLATE_CARD },
      credentialRefRule: 'MYCHAT_MODEL_<ROUTE_ID upper, non-[A-Z0-9] → _>',
      templateRefRule: 'MYCHAT_TPL_<ADAPTER_ID upper, non-[A-Z0-9] → _>',
      auxiliarySlots: [...AUXILIARY_SLOTS],
      protocols: [...PROTOCOL_APIS],
      presetCount: PRESET_CARDS.length,
    }
  }

  // ── routes ────────────────────────────────────────────────────────────────

  async routesList() {
    return this.readOp(() => {
      const routes = Object.values(this.routesSnapshot()).sort((a, b) => String(a.routeId).localeCompare(String(b.routeId)))
      return { routes: clone(routes), templateProviderId: TEMPLATE_PROVIDER_ID }
    })
  }

  async routesGet(routeId: string) {
    return this.readOp(() => {
      const route = this.getRoute(routeId)
      if (route === undefined) throw new ProvidersError('providers/route-not-found', `route "${String(routeId)}" does not exist`)
      return { route: clone(route) }
    })
  }

  async routesPut(request: Record<string, any>) {
    return this.writeOp(async () => {
      const now = nowIso()
      const existing = isPlainObject(request) && typeof request.routeId === 'string' ? this.getRoute(request.routeId) : undefined
      const record = normalizeRouteInput(request, { existing, existingRoutes: this.routesSnapshot(), now })
      const routeId = String(record.routeId)
      await this.putRoute(record)
      // Defaults: the first enabled route with a concrete model becomes the default when none is set;
      // disabling the current default route clears it.
      const defaultsTable = this.table('defaults')
      const currentDefault = defaultsTable.get('default')
      const hasDefault = isPlainObject(currentDefault) && typeof currentDefault.defaultRoute === 'string' && currentDefault.defaultRoute !== ''
      if (record.enabled === false) {
        if (hasDefault && currentDefault.defaultRoute === routeId) {
          await defaultsTable.put('default', { key: 'default', defaultRoute: null, defaultModel: null, updatedAt: now })
        }
      } else if (!hasDefault) {
        const models = Array.isArray(record.models) ? record.models : []
        const firstModel = models.find(entry => isPlainObject(entry) && typeof entry.id === 'string' && entry.id !== '')
        if (firstModel !== undefined) {
          await defaultsTable.put('default', { key: 'default', defaultRoute: routeId, defaultModel: firstModel.id, updatedAt: now })
        }
      }
      this.rememberDiskStamp()
      this.notifyConfigChanged('providers')
      return { route: clone(record), restartRequired: true }
    })
  }

  async routesDelete(request: Record<string, any>) {
    return this.writeOp(async () => {
      const routeId = normalizeRouteIdInput(request)
      const existing = this.getRoute(routeId)
      if (existing === undefined) return { deleted: false, routeId, restartRequired: false }
      const now = nowIso()
      await this.table('routes').delete(routeId)
      const defaultsTable = this.table('defaults')
      const currentDefault = defaultsTable.get('default')
      if (isPlainObject(currentDefault) && currentDefault.defaultRoute === routeId) {
        await defaultsTable.put('default', { key: 'default', defaultRoute: null, defaultModel: null, updatedAt: now })
      }
      const auxiliary = this.table('auxiliary')
      for (const slot of AUXILIARY_SLOTS) {
        const record = auxiliary.get(slot)
        if (isPlainObject(record) && record.routeId === routeId) {
          await auxiliary.put(slot, { slot, mode: 'primary', routeId: null, model: null, updatedAt: now })
        }
      }
      this.rememberDiskStamp()
      this.notifyConfigChanged('providers')
      return { deleted: true, routeId, restartRequired: true }
    })
  }

  /** Read-only view of migrated legacy models + template adapters (`mychat_models.models|legacy_adapters`). */
  async legacyList() {
    return this.readOp(() => {
      const adapters: Array<Record<string, unknown>> = []
      for (const [key, value] of this.table('legacy_adapters').entries()) {
        if (!isPlainObject(value)) continue
        const adapterId = typeof value.id === 'string' && value.id !== '' ? value.id : (typeof value.template?.id === 'string' ? value.template.id : key)
        adapters.push({
          key,
          adapterId,
          name: value.name ?? adapterId,
          mode: value.mode ?? 'simple',
          api_url: value.api_url ?? '',
          needsReview: value.needsReview === true,
          credentialRef: effectiveTemplateCredentialRef(value, adapterId),
          templateModelIdPrefix: `tpl/${encodeURIComponent(adapterId)}/`,
        })
      }
      adapters.sort((a, b) => String(a.key).localeCompare(String(b.key)))
      const models: Array<Record<string, unknown>> = []
      for (const [key, value] of this.table('models').entries()) {
        if (!isPlainObject(value)) continue
        models.push({
          key,
          id: value.id ?? key,
          legacyName: value.legacyName ?? key,
          displayName: value.displayName ?? value.legacyName ?? key,
          provider: value.provider ?? '',
          api_url: value.api_url ?? '',
          model: value.model ?? '',
          bridge: value.bridge ?? 'legacy-only',
          credentialRef: typeof value.credentialRef === 'string' ? value.credentialRef : null,
          credentialState: value.credentialState ?? 'none',
          route: isPlainObject(value.route) ? { api: value.route.api ?? null, baseURL: value.route.baseURL ?? null, models: Array.isArray(value.route.models) ? value.route.models.map((m: any) => (isPlainObject(m) ? m.id : undefined)).filter((x: any) => typeof x === 'string') : [] } : null,
        })
      }
      models.sort((a, b) => String(a.key).localeCompare(String(b.key)))
      return { adapters, models, templateProviderId: TEMPLATE_PROVIDER_ID }
    })
  }

  /** FR-MODEL-1: turn migrated `models` records into `routes` entries (idempotent; `dryRun` plans only). */
  async routesImportLegacy(request: Record<string, any>) {
    return this.writeOp(async () => {
      const req = isPlainObject(request) ? request : {}
      const dryRun = req.dryRun === true
      const now = nowIso()
      const modelsTable = Object.fromEntries(this.table('models').entries())
      const plan = planLegacyImport(modelsTable, this.routesSnapshot(), now)
      if (!dryRun) {
        for (const record of plan.upserts) await this.putRoute(record)
        const defaultsTable = this.table('defaults')
        const currentDefault = defaultsTable.get('default')
        const hasDefault = isPlainObject(currentDefault) && typeof currentDefault.defaultRoute === 'string' && currentDefault.defaultRoute !== ''
        if (!hasDefault) {
          for (const record of plan.upserts) {
            if (record.enabled === false) continue
            const models = Array.isArray(record.models) ? record.models : []
            const first = models.find((entry: any) => isPlainObject(entry) && typeof entry.id === 'string')
            if (first !== undefined) {
              await defaultsTable.put('default', { key: 'default', defaultRoute: record.routeId, defaultModel: first.id, updatedAt: now })
              break
            }
          }
        }
        if (plan.upserts.length > 0) {
          this.rememberDiskStamp()
          this.notifyConfigChanged('providers')
        }
      }
      return {
        dryRun,
        applied: !dryRun && plan.upserts.length > 0,
        restartRequired: !dryRun && plan.upserts.length > 0,
        summary: plan.summary,
        createdRouteIds: plan.createdRouteIds,
        updatedRouteIds: plan.updatedRouteIds,
        skipped: plan.skipped,
        routes: plan.upserts.map(record => ({
          routeId: record.routeId,
          presetId: record.presetId ?? null,
          displayName: record.displayName,
          api: record.api ?? null,
          baseURL: record.baseURL ?? null,
          models: Array.isArray(record.models) ? record.models.map((entry: any) => entry.id) : [],
          credentialRef: record.credentialRef ?? null,
          builtin: record.builtin === true,
        })),
      }
    })
  }

  // ── defaults ──────────────────────────────────────────────────────────────

  async defaultsGet() {
    return this.readOp(() => {
      const record = this.table('defaults').get('default')
      return { defaults: clone(isPlainObject(record) ? record : { key: 'default', defaultRoute: null, defaultModel: null }) }
    })
  }

  async defaultsSet(request: Record<string, any>) {
    return this.writeOp(async () => {
      const record = normalizeDefaultsInput(request, this.routesSnapshot(), nowIso())
      await this.table('defaults').put('default', record)
      this.rememberDiskStamp()
      this.notifyConfigChanged('providers')
      return { defaults: clone(record), restartRequired: true }
    })
  }

  // ── auxiliary model slots (FC-10: session-title / translation / timeline-report / auto-review) ──

  async auxiliaryGet() {
    return this.readOp(() => {
      const table = this.table('auxiliary')
      const slots: Record<string, unknown> = {}
      for (const slot of AUXILIARY_SLOTS) {
        const record = table.get(slot)
        slots[slot] = clone(isPlainObject(record) ? record : { slot, mode: 'auto', routeId: null, model: null })
      }
      return { slots, slotNames: [...AUXILIARY_SLOTS] }
    })
  }

  async auxiliarySet(request: Record<string, any>) {
    return this.writeOp(async () => {
      const { slot, record } = normalizeAuxiliaryInput(request, this.routesSnapshot(), nowIso())
      await this.table('auxiliary').put(slot, record)
      this.rememberDiskStamp()
      this.notifyConfigChanged('providers')
      return { slot, record: clone(record), restartRequired: true }
    })
  }

  async auxiliaryClear(request: Record<string, any>) {
    return this.writeOp(async () => {
      const slot = isPlainObject(request) && typeof request.slot === 'string' ? request.slot : ''
      if (!(AUXILIARY_SLOTS as readonly string[]).includes(slot)) {
        throw new ProvidersError('providers/invalid-auxiliary', `slot must be one of ${AUXILIARY_SLOTS.join(' | ')}`)
      }
      const cleared = await this.table('auxiliary').delete(slot)
      if (cleared) {
        this.rememberDiskStamp()
        this.notifyConfigChanged('providers')
      }
      return { slot, cleared: cleared === true, restartRequired: cleared === true }
    })
  }

  // ── runtime (local llama-server stable port) ──────────────────────────────

  async runtimeGet() {
    return this.readOp(() => {
      const record = this.table('runtime').get('llama')
      const stored = isPlainObject(record) && typeof record.llamaPort === 'number' ? record.llamaPort : null
      return { llamaPort: this.effectiveLlamaPort(), stored: clone(stored) }
    })
  }

  async runtimeSet(request: Record<string, any>) {
    return this.writeOp(async () => {
      const record = normalizeRuntimeInput(request, nowIso())
      if (record.llamaPort === undefined) {
        const existing = this.table('runtime').get('llama')
        if (isPlainObject(existing) && existing.llamaPort !== undefined) record.llamaPort = existing.llamaPort
      }
      await this.table('runtime').put('llama', record)
      this.rememberDiskStamp()
      this.notifyConfigChanged('providers')
      return { runtime: clone(record), llamaPort: this.effectiveLlamaPort(), restartRequired: true }
    })
  }

  // ── credentials (names only; values travel kernel-providers → ctx.credentials → vault pipe) ──

  async credentialsDescribe(request: Record<string, any>) {
    await this.ready()
    await this.refreshIfStale()
    const target = this.resolveCredentialTarget(request)
    const credentials = this.hostCtx.get?.('credentials')
    if (credentials === undefined || credentials === null) {
      return { ref: target.ref, kind: target.kind, configured: false, writable: false }
    }
    let info: any
    try {
      info = await credentials.describe(target.ref)
    } catch (error) {
      throw new ProvidersError('providers/credential-failed', messageOf(error))
    }
    return {
      ref: target.ref,
      kind: target.kind,
      configured: info?.configured === true,
      writable: info?.writable !== false,
      ...(typeof info?.masked === 'string' && info.masked !== '' ? { masked: info.masked } : {}),
    }
  }

  async credentialsSet(request: Record<string, any>) {
    await this.ready()
    if (!isPlainObject(request) || typeof request.value !== 'string' || request.value.length === 0) {
      throw new ProvidersError('providers/invalid-argument', 'credentials.set requires a non-empty string value')
    }
    const target = this.resolveCredentialTarget(request)
    const credentials = this.hostCtx.get?.('credentials')
    if (credentials === undefined || credentials === null) throw new ProvidersError('providers/credential-failed', 'credential provider is unavailable')
    try {
      await credentials.set(target.ref, request.value)
    } catch (error) {
      // Never echo the value: kernel-credentials errors are value-free by contract.
      throw new ProvidersError('providers/credential-failed', messageOf(error))
    }
    return { ref: target.ref, kind: target.kind, configured: true }
  }

  async credentialsUnset(request: Record<string, any>) {
    await this.ready()
    const target = this.resolveCredentialTarget(request)
    const credentials = this.hostCtx.get?.('credentials')
    if (credentials === undefined || credentials === null) throw new ProvidersError('providers/credential-failed', 'credential provider is unavailable')
    try {
      await credentials.unset(target.ref)
    } catch (error) {
      throw new ProvidersError('providers/credential-failed', messageOf(error))
    }
    return { ref: target.ref, kind: target.kind, configured: false }
  }

  // ── model discovery / connection test (delegated to ctx.llm; user-triggered only) ──

  async discoverModels(request: Record<string, any>) {
    await this.ready()
    await this.refreshIfStale()
    const llm = this.hostCtx.get?.('llm')
    if (llm === undefined || llm === null) throw new ProvidersError('providers/llm-unavailable', 'llm service is unavailable')
    const models = await runDiscoverModels(llm, request, routeId => this.routeForDiscovery(routeId))
    return { models }
  }

  async testConnection(request: Record<string, any>) {
    await this.ready()
    await this.refreshIfStale()
    const llm = this.hostCtx.get?.('llm')
    if (llm === undefined || llm === null) throw new ProvidersError('providers/llm-unavailable', 'llm service is unavailable')
    return runConnectionTest(llm, request, routeId => this.routeForDiscovery(routeId))
  }

  // ── internal surface for @mychat/kernel-llm-template (not Remote) ──────────

  /** Synchronous snapshot of `mychat_models.legacy_adapters` for the template LlmAdapter bridge. */
  readLegacyAdapters(): Array<{ key: string; adapterId: string; record: Record<string, any>; credentialRef: string }> {
    if (this.domain === undefined) return []
    const out: Array<{ key: string; adapterId: string; record: Record<string, any>; credentialRef: string }> = []
    try {
      for (const [key, value] of this.domain.table('legacy_adapters').entries()) {
        if (!isPlainObject(value)) continue
        const template = isPlainObject(value.template) ? value.template : {}
        const adapterId = typeof value.id === 'string' && value.id !== '' ? value.id : typeof template.id === 'string' && template.id !== '' ? template.id : key
        out.push({ key, adapterId, record: clone(value) as Record<string, any>, credentialRef: effectiveTemplateCredentialRef(value, adapterId) })
      }
    } catch {
      return []
    }
    out.sort((a, b) => a.key.localeCompare(b.key))
    return out
  }

  /** Synchronous snapshot of `mychat_models.models` (migrated legacy model records) for the template bridge. */
  readLegacyModels(): Array<Record<string, any>> {
    if (this.domain === undefined) return []
    try {
      const out: Array<Record<string, any>> = []
      for (const [key, value] of this.domain.table('models').entries()) {
        if (isPlainObject(value)) out.push({ key, ...clone(value) })
      }
      out.sort((a, b) => String(a.key).localeCompare(String(b.key)))
      return out
    } catch {
      return []
    }
  }

  static {
    markRemoteMethods(this.prototype, REMOTE_METHODS)
  }
}

export default KernelProviders
