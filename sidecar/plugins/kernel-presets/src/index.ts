/**
 * @mychat/kernel-presets — `presets` Remote namespace (00-FREEZE §5.2 #2; R14; owner W5-C).
 *
 * Authority (R14):
 *   - `mychat_settings` records: the four frozen preset keys `regex_rules`, `model_wrappers`,
 *     `presets`, `tavern_assistant` (settings-panel persistence that predates 0.6.0), plus generic
 *     plain-text read/write for other settings keys. Secret-backed and moved tombstones are
 *     read-only here (secrets are vault references; moved keys belong to other domains).
 *   - `v6/files/presets/*.json` files (PromptPreset files + roster-index.json) under
 *     `<MYCHAT_DATA_ROOT>/files/presets` (or `<dirname(DSH_HOME)>/files/presets`).
 *   - DSH `tokenMeter` usage: `usage()` aggregates the `tokenUsage` / `contextPressure` session
 *     projections of live and persisted sessions (cacheReadTokens / cacheWriteTokens statistics).
 *
 * `mychat_settings` is a SHARED domain (translate/search settings also live in it), so it is not
 * held open between calls: every operation borrows the domain if another plugin already opened it
 * (`ctx.storageDomain.get('mychat_settings')`), otherwise opens it, runs, and closes it under a
 * per-instance mutex. `mychat_settings` is a single-unit JSON file, so each open is cheap and
 * always sees the latest committed state.
 *
 * All Remote methods use plain identifier parameters (SRC-mode wire names are the parameter names).
 */
import path from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { settingsDomainSpec } from './spec'
import { PresetsFiles } from './files'
import {
  PACKAGE,
  PresetsError,
  addTotals,
  cacheHitRate,
  escapeSettingKey,
  normalizeUsageTotals,
  pressureOf,
  presetsError,
  sortSettingsEntries,
  totalTokensOf,
  unescapeSettingKey,
  validateSettingKey,
  validateSettingValue,
  viewOfSetting,
  zeroTotals,
} from './core'
import type { SettingView, UsageTotals } from './core'

const DEFAULT_USAGE_MAX_SESSIONS = 300
const DEFAULT_USAGE_MAX_ROWS = 100

function isRemoteFailure(error: unknown): error is RemoteError {
  const candidate = error as any
  return candidate !== null && typeof candidate === 'object' && candidate.isDSHRemoteError === true && typeof candidate.code === 'string'
}

/** Preserve RemoteError / PresetsError codes; everything else becomes `fallbackCode`. */
function mapError(fallbackCode: string, error: unknown): RemoteError {
  if (isRemoteFailure(error)) return error
  if (error instanceof PresetsError) return new RemoteError(error.code, error.message, error.details as any)
  return new RemoteError(fallbackCode, error instanceof Error ? error.message : String(error), {} as any)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `MYCHAT_DATA_ROOT` → `<root>/files`; else `<dirname(DSH_HOME)>/files`; never `~/.dsh` or %APPDATA% by default. */
export function resolveFilesRoot(dataRoot: unknown, dshHome: unknown): string | null {
  const configuredData = typeof dataRoot === 'string' && dataRoot.trim() !== '' ? dataRoot.trim() : undefined
  const envData = typeof process.env.MYCHAT_DATA_ROOT === 'string' && process.env.MYCHAT_DATA_ROOT.trim() !== '' ? process.env.MYCHAT_DATA_ROOT.trim() : undefined
  const root = configuredData ?? envData
  if (root !== undefined) return path.join(path.resolve(root), 'files')
  const configuredHome = typeof dshHome === 'string' && dshHome.trim() !== '' ? dshHome.trim() : undefined
  const envHome = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : undefined
  const home = configuredHome ?? envHome
  if (home !== undefined) return path.join(path.dirname(path.resolve(home)), 'files')
  return null
}

export class PresetsKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private readonly files: PresetsFiles | null
  private readonly now: () => string
  private readonly usageMaxSessions: number
  /** Tail of the settings-operation queue (the shared domain is opened per operation). */
  private settingsChain: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context, config: any = {}) {
    super(ctx, 'presets')
    const filesRoot = resolveFilesRoot(config?.dataRoot, config?.dshHome)
    this.files = filesRoot === null ? null : new PresetsFiles(filesRoot)
    this.now = typeof config?.now === 'function' ? config.now : () => new Date().toISOString()
    const maxSessions = Number.isFinite(config?.usage?.maxSessions) ? Math.trunc(config.usage.maxSessions) : DEFAULT_USAGE_MAX_SESSIONS
    this.usageMaxSessions = Math.min(Math.max(maxSessions, 1), 2000)
  }

  async [Service.init]() {
    // Nothing to warm: the settings domain is borrowed per operation and preset files are created on demand.
  }

  // ── shared settings domain plumbing ──────────────────────────────────────────────────────────

  /**
   * Run one operation against `mychat_settings`: borrow the open domain if someone holds it,
   * otherwise open it, run, and close it. Serialised per kernel instance.
   */
  private withSettings<T>(fn: (domain: any) => Promise<T> | T): Promise<T> {
    const run = this.settingsChain.catch(() => undefined).then(async () => {
      const ctx: any = this.ctx
      const facility = ctx.storageDomain
      if (!facility || typeof facility.open !== 'function') throw new RemoteError('presets/store-unavailable', 'mychat_settings storage is unavailable', {} as any)
      let domain = typeof facility.get === 'function' ? facility.get('mychat_settings') : undefined
      let owned = false
      if (!domain) {
        try {
          domain = await facility.open(settingsDomainSpec)
          owned = true
        } catch (error: any) {
          if (error?.code === 'already-open' && typeof facility.get === 'function') domain = facility.get('mychat_settings')
          if (!domain) throw error
        }
      }
      try {
        return await fn(domain)
      } finally {
        if (owned) {
          try {
            await domain.close()
          } catch {
            /* best effort: the facility also closes leftovers on unmount */
          }
        }
      }
    })
    this.settingsChain = run.catch(() => undefined)
    return run
  }

  private requireFiles(): PresetsFiles {
    if (this.files === null) throw presetsError('presets/files-root-unavailable', 'MYCHAT_DATA_ROOT / DSH_HOME is not configured; the preset files directory is unavailable')
    return this.files
  }

  // ── Remote: ns `presets` — settings ──────────────────────────────────────────────────────────

  /** Liveness probe (W3 S1 contract). */
  ping() {
    return { pong: true, namespace: 'presets', package: PACKAGE, stub: false }
  }

  /** All setting keys (logical, unescaped) with their record kind (no values). */
  async listSettings() {
    try {
      const entries = await this.withSettings(domain => {
        const table = domain.table('settings')
        const out: Array<{ key: string; kind: string }> = []
        for (const [storedKey, record] of table.entries()) {
          out.push({ key: unescapeSettingKey(storedKey), kind: typeof (record as any)?.kind === 'string' ? (record as any).kind : 'unknown' })
        }
        return out
      })
      const settings = sortSettingsEntries(entries)
      return { settings, total: settings.length }
    } catch (error) {
      throw mapError('presets/list-settings-failed', error)
    }
  }

  /**
   * Read one setting. `plain` → `value`; `secret` → `{present, locked}` only (never a value);
   * `moved` → `to`; unknown key → `kind:'missing'`.
   * The table stores records under the 02 C3 `k()`-escaped key (`regex_005frules`), exactly as
   * kernel-migrate writes them; the logical key is escaped here at the storage boundary.
   */
  async getSetting(key: string): Promise<SettingView> {
    try {
      const validKey = validateSettingKey(key)
      const record = await this.withSettings(domain => domain.table('settings').get(escapeSettingKey(validKey)))
      return viewOfSetting(validKey, record)
    } catch (error) {
      throw mapError('presets/get-setting-failed', error)
    }
  }

  /**
   * Write one plain-text setting `{kind:'plain', value}` under its `k()`-escaped table key.
   * Refuses secret-backed and moved keys; the four preset keys must be valid JSON text (empty
   * string clears them).
   */
  async putSetting(key: string, value: string): Promise<SettingView> {
    try {
      const validKey = validateSettingKey(key)
      const validValue = validateSettingValue(validKey, value)
      const storageKey = escapeSettingKey(validKey)
      const record = await this.withSettings(async domain => {
        const table = domain.table('settings')
        const existing: any = table.get(storageKey)
        if (existing && existing.kind === 'secret') {
          throw presetsError('presets/setting-readonly', `setting "${validKey}" is backed by a vault reference and cannot be written as plain text`)
        }
        if (existing && existing.kind === 'moved') {
          throw presetsError('presets/setting-readonly', `setting "${validKey}" was moved to ${String(existing.to)} and is read-only here`)
        }
        const next = { kind: 'plain', value: validValue }
        await table.put(storageKey, next)
        return next
      })
      return viewOfSetting(validKey, record)
    } catch (error) {
      throw mapError('presets/put-setting-failed', error)
    }
  }

  // ── Remote: ns `presets` — v6/files/presets files ────────────────────────────────────────────

  /** List `v6/files/presets/*.json` with a lenient PromptPreset summary per file. */
  async listPresetFiles() {
    try {
      return this.requireFiles().list()
    } catch (error) {
      throw mapError('presets/list-files-failed', error)
    }
  }

  async readPresetFile(name: string) {
    try {
      return this.requireFiles().read(name)
    } catch (error) {
      throw mapError('presets/read-file-failed', error)
    }
  }

  /** Create/replace one `*.json` preset file (valid JSON, ≤2MB, basename only; atomic write). */
  async writePresetFile(name: string, content: string) {
    try {
      return this.requireFiles().write(name, content)
    } catch (error) {
      throw mapError('presets/write-file-failed', error)
    }
  }

  async deletePresetFile(name: string) {
    try {
      return this.requireFiles().remove(name)
    } catch (error) {
      throw mapError('presets/delete-file-failed', error)
    }
  }

  // ── Remote: ns `presets` — DSH tokenMeter usage ──────────────────────────────────────────────

  /**
   * Aggregate provider-reported token usage from DSH's `tokenUsage` / `contextPressure` session
   * projections over the live + persisted session corpus (`ctx.sessionQuery.listSessions`).
   * Sessions without any usage or pressure data are skipped. Never throws on a single bad session.
   */
  async usage() {
    const ctx: any = this.ctx
    const sessionsSvc = safeService(ctx, 'sessions')
    const projections = safeService(ctx, 'sessionProjections')
    const query = safeService(ctx, 'sessionQuery')
    let records: any[] = []
    try {
      if (query && typeof query.listSessions === 'function') {
        const listed = await query.listSessions()
        records = Array.isArray(listed) ? listed : []
      } else if (sessionsSvc && typeof sessionsSvc.list === 'function') {
        records = sessionsSvc.list().map((session: any) => ({ header: session?.header, live: true }))
      }
    } catch (error) {
      ctx.logger?.warn?.(`kernel-presets: usage could not list sessions: ${errorMessage(error)}`)
    }
    const totals = zeroTotals()
    let sessionCount = 0
    const rows: Array<Record<string, unknown>> = []
    for (const record of records.slice(0, this.usageMaxSessions)) {
      const header = record?.header ?? {}
      const sessionId = header.id
      if (typeof sessionId !== 'string' || sessionId === '') continue
      let values: any = null
      try {
        const live = sessionsSvc && typeof sessionsSvc.get === 'function' ? sessionsSvc.get(sessionId) : undefined
        if (live && projections && typeof projections.getProjections === 'function') {
          const snapshot = projections.getProjections(live, ['tokenUsage', 'contextPressure'])
          values = snapshot?.values ?? null
        } else if (query && typeof query.observeSession === 'function') {
          const lease = await query.observeSession(sessionId)
          try {
            values = lease?.projections?.values ?? null
          } finally {
            try {
              lease?.[Symbol.dispose]?.()
            } catch {
              /* lease release is best effort */
            }
          }
        }
      } catch {
        continue
      }
      if (!values || typeof values !== 'object') continue
      const sessionTotals = normalizeUsageTotals(values.tokenUsage)
      const total = totalTokensOf(sessionTotals)
      const pressure = pressureOf(values.contextPressure)
      if (total === 0 && pressure.pressureTokens === null && pressure.contextWindow === null) continue
      sessionCount += 1
      addTotals(totals, sessionTotals)
      rows.push({
        sessionId,
        agentPreset: typeof header.agentPreset === 'string' ? header.agentPreset : null,
        createdAt: typeof header.createdAt === 'number' && Number.isFinite(header.createdAt) ? header.createdAt : null,
        totals: sessionTotals,
        totalTokens: total,
        cacheHitRate: cacheHitRate(sessionTotals),
        pressureTokens: pressure.pressureTokens,
        contextWindow: pressure.contextWindow,
      })
    }
    rows.sort((a, b) => (b.totalTokens as number) - (a.totalTokens as number))
    return {
      generatedAt: this.now(),
      sessions: sessionCount,
      totals: { ...totals, totalTokens: totalTokensOf(totals) } as UsageTotals & { totalTokens: number },
      cacheHitRate: cacheHitRate(totals),
      sessionList: rows.slice(0, DEFAULT_USAGE_MAX_ROWS),
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listSettings', invocation: { kind: 'direct' } },
      { method: 'getSetting', invocation: { kind: 'direct' } },
      { method: 'putSetting', invocation: { kind: 'direct' } },
      { method: 'listPresetFiles', invocation: { kind: 'direct' } },
      { method: 'readPresetFile', invocation: { kind: 'direct' } },
      { method: 'writePresetFile', invocation: { kind: 'direct' } },
      { method: 'deletePresetFile', invocation: { kind: 'direct' } },
      { method: 'usage', invocation: { kind: 'direct' } },
    ])
  }
}

function safeService(ctx: any, name: string): any {
  try {
    return typeof ctx.get === 'function' ? ctx.get(name) : undefined
  } catch {
    return undefined
  }
}

export default PresetsKernel

// Pure core surface re-exported for unit tests and diagnostics (not part of the Remote contract).
export * from './core'

// Domain spec re-exported for coordination tests (shared mychat_settings domain).
export { settingsDomainSpec } from './spec'
