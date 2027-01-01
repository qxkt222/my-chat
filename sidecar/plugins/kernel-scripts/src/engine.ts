/**
 * @mychat/kernel-scripts — ScriptsEngine (00-FREEZE FC-08 / FR-SCRIPT-1; 03 §6.4).
 *
 * Owns `mychat_scripts` (single: records + source), `mychat_script_storage` (per-record KV, 256 KB /
 * script) and `mychat_script_logs` (per-record ring, 200 entries / script); writes `permission-deny`
 * entries to `mychat_plugin_audit` (via kernel-plugins `recordAudit`, else borrow-or-open).
 *
 * Runtime: every hook call runs in a fresh restricted worker_threads Worker (see sandbox.ts). The
 * main thread answers the worker's ctx RPCs after checking the script's granted permissions
 * (`record.permissions`, a subset of the declared set), enforces limits and records denials.
 * Hook failures/timeouts never propagate to the caller: chat hooks degrade to "skip + log".
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { BlockAssembler, createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  HOOKS,
  LIMITS,
  NET_FETCH_PREFIX,
  STATIC_PERMISSIONS,
  byteLength,
  commandNameOf,
  errorMessage,
  eventHookWants,
  isPlainObject,
  isScriptsError,
  k,
  logKey,
  logKeyPrefix,
  normalizePermissions,
  normalizeScriptInput,
  recordHasHook,
  scriptView,
  scriptsError,
  storageKey,
  storageKeyPrefix,
  truncateChars,
  truncateUtf8,
} from './core'
import type { SandboxLog, SandboxResult } from './sandbox'
import { runInSandbox } from './sandbox'

export interface ScriptsEngineConfig {
  now?: () => string
  dataRoot?: string
  defaultTimeoutMs?: number
  memoryMb?: number
  fetchImpl?: (url: string, init: any) => Promise<any>
  defaultModel?: { provider: string; model: string }
  hooks?: { beforeSend?: boolean; afterResponse?: boolean; events?: boolean }
  maxSourceBytes?: number
}

export interface ScriptRunResult {
  ok: boolean
  scriptId: string
  hook: string
  runId: string
  value: unknown
  output: string
  logs: SandboxLog[]
  notifications: string[]
  inputText: string | null
  navigations: Array<{ panelId: string; params: Record<string, unknown> }>
  denied: string[]
  error?: { code: string; message: string }
  durationMs: number
  timedOut: boolean
  cancelled: boolean
  missingHook?: boolean
}

interface RunState {
  logs: SandboxLog[]
  notifications: string[]
  inputText: string | null
  navigations: Array<{ panelId: string; params: Record<string, unknown> }>
  denied: string[]
}

export class ScriptsEngine {
  private readonly ctx: any
  private readonly cfg: ScriptsEngineConfig
  private domainProvider: (() => Promise<any>) | null = null
  private storageDomainPromise: Promise<any> | null = null
  private logsDomainPromise: Promise<any> | null = null
  private auditChain: Promise<unknown> = Promise.resolve()
  private readonly activeRuns = new Map<string, AbortController>()
  private readonly recentPayloads = new WeakMap<object, Map<string, number>>()
  private disposed = false

  constructor(ctx: any, config: ScriptsEngineConfig = {}) {
    this.ctx = ctx
    this.cfg = config
  }

  attach(provider: () => Promise<any>): void {
    this.domainProvider = provider
  }

  dispose(): void {
    this.disposed = true
    for (const [, controller] of this.activeRuns) {
      try {
        controller.abort('disposed')
      } catch {
        /* ignore */
      }
    }
    this.activeRuns.clear()
  }

  private nowIso(): string {
    return typeof this.cfg.now === 'function' ? this.cfg.now() : new Date().toISOString()
  }

  private service(name: string): any {
    try {
      const found = typeof this.ctx.get === 'function' ? this.ctx.get(name) : this.ctx[name]
      return found ?? undefined
    } catch {
      return undefined
    }
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    try {
      this.ctx?.logger?.[level]?.(`kernel-scripts: ${message}`)
    } catch {
      /* logging must never throw */
    }
  }

  private emit(name: string, payload: unknown): void {
    try {
      this.ctx.emit(name, payload)
    } catch {
      /* contained */
    }
  }

  private dataRoot(): string | null {
    if (typeof this.cfg.dataRoot === 'string' && this.cfg.dataRoot !== '') return path.resolve(this.cfg.dataRoot)
    const envData = typeof process.env.MYCHAT_DATA_ROOT === 'string' && process.env.MYCHAT_DATA_ROOT.trim() !== '' ? process.env.MYCHAT_DATA_ROOT.trim() : undefined
    if (envData !== undefined) return path.resolve(envData)
    const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : undefined
    if (home !== undefined) return path.dirname(path.resolve(home))
    return null
  }

  private scriptsDir(): string | null {
    const root = this.dataRoot()
    return root === null ? null : path.join(root, 'files', 'scripts')
  }

  // ── domains ─────────────────────────────────────────────────────────────────────────────────

  private async scriptsDomain(): Promise<any> {
    if (this.domainProvider === null) throw scriptsError('scripts/store-unavailable', 'mychat_scripts domain is not open')
    return this.domainProvider()
  }

  private async scriptsTable(): Promise<any> {
    return (await this.scriptsDomain()).table('scripts')
  }

  private async storageTable(): Promise<any> {
    if (this.storageDomainPromise === null) {
      const facility = this.service('storageDomain')
      if (!facility || typeof facility.open !== 'function') throw scriptsError('scripts/store-unavailable', 'mychat_script_storage storage is unavailable')
      this.storageDomainPromise = (async () => {
        const existing = typeof facility.get === 'function' ? facility.get('mychat_script_storage') : undefined
        if (existing) return existing
        const { scriptStorageDomainSpec } = await import('./spec')
        return facility.open(scriptStorageDomainSpec)
      })()
      this.storageDomainPromise.catch(() => {
        this.storageDomainPromise = null
      })
    }
    return (await this.storageDomainPromise).table('kv')
  }

  private async logsTable(): Promise<any> {
    if (this.logsDomainPromise === null) {
      const facility = this.service('storageDomain')
      if (!facility || typeof facility.open !== 'function') throw scriptsError('scripts/store-unavailable', 'mychat_script_logs storage is unavailable')
      this.logsDomainPromise = (async () => {
        const existing = typeof facility.get === 'function' ? facility.get('mychat_script_logs') : undefined
        if (existing) return existing
        const { scriptLogsDomainSpec } = await import('./spec')
        return facility.open(scriptLogsDomainSpec)
      })()
      this.logsDomainPromise.catch(() => {
        this.logsDomainPromise = null
      })
    }
    return (await this.logsDomainPromise).table('logs')
  }

  // ── audit (mychat_plugin_audit, owner kernel-plugins) ────────────────────────────────────────

  private async recordAudit(scriptId: string, action: string, detail: Record<string, unknown>): Promise<void> {
    const payload = { pluginId: `script:${scriptId}`, action, detail, actor: 'system' }
    const plugins = this.service('plugins')
    if (plugins && typeof plugins.recordAudit === 'function') {
      try {
        await plugins.recordAudit(payload)
        return
      } catch (error) {
        this.log('warn', `plugins.recordAudit failed (${errorMessage(error)}); falling back to the audit domain`)
      }
    }
    const run = this.auditChain.catch(() => undefined).then(async () => {
      const facility = this.service('storageDomain')
      if (!facility || typeof facility.open !== 'function') return
      let domain = typeof facility.get === 'function' ? facility.get('mychat_plugin_audit') : undefined
      let owned = false
      if (!domain) {
        try {
          const { auditDomainSpec } = await import('./spec')
          domain = await facility.open(auditDomainSpec)
          owned = true
        } catch (error: any) {
          if (error?.code === 'already-open' && typeof facility.get === 'function') domain = facility.get('mychat_plugin_audit')
          if (!domain) throw error
        }
      }
      try {
        const id = `script-${randomUUID().replace(/[^a-z0-9]/gi, '').slice(0, 16).toLowerCase()}`
        const record = { id, ts: this.nowIso(), ...payload, scriptId }
        await domain.table('audit').put(k(id), record)
      } finally {
        if (owned) {
          try {
            await domain.close()
          } catch {
            /* best effort */
          }
        }
      }
    })
    this.auditChain = run.catch(() => undefined)
    await run
  }

  // ── CRUD ────────────────────────────────────────────────────────────────────────────────────

  async listScripts(): Promise<{ scripts: any[]; total: number; hooks: readonly string[]; permissions: readonly string[]; limits: typeof LIMITS }> {
    const table = await this.scriptsTable()
    const list: any[] = []
    for (const [, record] of table.entries()) if (record && typeof record === 'object') list.push(scriptView(record, false))
    list.sort((a, b) => String(a.installedAt).localeCompare(String(b.installedAt)) || String(a.id).localeCompare(String(b.id)))
    return { scripts: list, total: list.length, hooks: [...HOOKS], permissions: [...STATIC_PERMISSIONS, `${NET_FETCH_PREFIX}<origin>`], limits: LIMITS }
  }

  async getScript(id: string): Promise<{ script: any }> {
    const record = await this.findScript(id)
    return { script: scriptView(record, true) }
  }

  private async findScript(id: string): Promise<Record<string, any>> {
    if (typeof id !== 'string' || id.trim() === '') throw scriptsError('scripts/invalid-input', 'id must be a non-empty string')
    const table = await this.scriptsTable()
    const record = table.get(id.trim())
    if (record === undefined) throw scriptsError('scripts/not-found', `script "${id}" does not exist`, { id })
    return JSON.parse(JSON.stringify(record))
  }

  private writeScriptFiles(record: Record<string, any>): void {
    const dir = this.scriptsDir()
    if (dir === null) return
    try {
      const scriptDir = path.join(dir, record.id)
      mkdirSync(scriptDir, { recursive: true })
      const manifest = {
        schemaVersion: 1,
        id: record.id,
        name: record.name,
        version: record.version,
        description: record.description ?? '',
        hooks: record.hooks,
        permissions: record.declaredPermissions ?? record.permissions ?? [],
        entry: record.entry ?? 'index.js',
        timeoutMs: record.timeoutMs,
        ...(record.command !== undefined ? { command: record.command } : {}),
        ...(Array.isArray(record.events) ? { events: record.events } : {}),
      }
      const tmpManifest = path.join(scriptDir, `.script.json.${process.pid}.tmp`)
      writeFileSync(tmpManifest, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
      renameSync(tmpManifest, path.join(scriptDir, 'script.json'))
      const entryName = record.entry ?? 'index.js'
      const tmpEntry = path.join(scriptDir, `.${entryName}.${process.pid}.tmp`)
      writeFileSync(tmpEntry, String(record.source ?? ''), 'utf8')
      renameSync(tmpEntry, path.join(scriptDir, entryName))
    } catch (error) {
      this.log('warn', `script files for ${record.id} could not be written: ${errorMessage(error)}`)
    }
  }

  async saveScript(input: unknown): Promise<{ script: any; created: boolean }> {
    const existingId = isPlainObject(input) ? (isPlainObject(input.manifest) ? input.manifest.id : input.id) : undefined
    let existing: Record<string, any> | null = null
    if (typeof existingId === 'string' && existingId.trim() !== '') {
      const table = await this.scriptsTable()
      const found = table.get(existingId.trim())
      if (found !== undefined) existing = JSON.parse(JSON.stringify(found))
    }
    const { record } = normalizeScriptInput(input, this.nowIso(), existing)
    if (existing !== null && record.id !== existing.id) throw scriptsError('scripts/invalid-input', 'id cannot be changed')
    await (await this.scriptsTable()).put(record.id, record)
    this.writeScriptFiles(record)
    return { script: scriptView(record, true), created: existing === null }
  }

  async deleteScript(id: string): Promise<{ deleted: boolean }> {
    const record = await this.findScript(id)
    await (await this.scriptsTable()).delete(record.id)
    try {
      for (const table of [await this.storageTable(), await this.logsTable()]) {
        const prefix = `${record.id}__`
        for (const [key] of [...table.entries()]) if (key.startsWith(prefix)) await table.delete(key).catch(() => undefined)
      }
    } catch (error) {
      this.log('warn', `script ${record.id}: storage/log cleanup failed: ${errorMessage(error)}`)
    }
    const dir = this.scriptsDir()
    if (dir !== null) {
      try {
        rmSync(path.join(dir, record.id), { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    }
    return { deleted: true }
  }

  async setScriptEnabled(id: string, enabled: boolean): Promise<{ script: any }> {
    if (typeof enabled !== 'boolean') throw scriptsError('scripts/invalid-input', 'enabled must be a boolean')
    const record = await this.findScript(id)
    record.enabled = enabled
    record.updatedAt = this.nowIso()
    await (await this.scriptsTable()).put(record.id, record)
    return { script: scriptView(record, true) }
  }

  /** Narrow (or restore) the granted permissions; never beyond the manifest-declared set. */
  async setScriptPermissions(id: string, permissions: unknown): Promise<{ script: any }> {
    const record = await this.findScript(id)
    const next = normalizePermissions(permissions)
    const declared: string[] = Array.isArray(record.declaredPermissions) ? record.declaredPermissions : []
    for (const perm of next) {
      if (!declared.includes(perm)) throw scriptsError('scripts/invalid-permission', `permission ${JSON.stringify(perm)} is not declared by this script's manifest`)
    }
    record.permissions = next
    record.updatedAt = this.nowIso()
    await (await this.scriptsTable()).put(record.id, record)
    return { script: scriptView(record, true) }
  }

  // ── logs & storage views ────────────────────────────────────────────────────────────────────

  async listLogs(id: string, options?: unknown): Promise<{ logs: any[]; total: number; ring: number }> {
    const record = await this.findScript(id)
    const opts = isPlainObject(options) ? options : {}
    const limit = Number.isFinite(opts.limit) ? Math.min(Math.max(Math.trunc(opts.limit), 1), LIMITS.logRing) : LIMITS.logRing
    const table = await this.logsTable()
    const prefix = logKeyPrefix(record.id)
    const all: any[] = []
    for (const [key, value] of table.entries()) if (key.startsWith(prefix)) all.push(value)
    all.sort((a, b) => a.seq - b.seq)
    return { logs: all.slice(Math.max(0, all.length - limit)), total: all.length, ring: LIMITS.logRing }
  }

  async clearLogs(id: string): Promise<{ cleared: number }> {
    const record = await this.findScript(id)
    const table = await this.logsTable()
    const prefix = logKeyPrefix(record.id)
    let cleared = 0
    for (const [key] of [...table.entries()]) {
      if (key.startsWith(prefix)) {
        await table.delete(key).catch(() => undefined)
        cleared += 1
      }
    }
    return { cleared }
  }

  private async appendLogs(scriptId: string, entries: SandboxLog[]): Promise<void> {
    if (entries.length === 0) return
    try {
      const table = await this.logsTable()
      const prefix = logKeyPrefix(scriptId)
      // Keep the newest `logsPerRun` entries of this run (drop the oldest ones when a script floods the console).
      const incoming = entries.slice(-LIMITS.logsPerRun).map(entry => ({ level: String(entry.level ?? 'info').slice(0, 16), message: truncateChars(entry.message, LIMITS.logMessageChars), ts: entry.ts }))
      let maxSeq = 0
      const existing: Array<{ key: string; seq: number }> = []
      for (const [key, value] of table.entries()) {
        if (!key.startsWith(prefix)) continue
        existing.push({ key, seq: value.seq })
        if (value.seq > maxSeq) maxSeq = value.seq
      }
      // The ring keeps the newest `logRing` entries: drop the oldest existing entries that the new ones push out.
      existing.sort((a, b) => a.seq - b.seq)
      const overflow = Math.max(0, existing.length + incoming.length - LIMITS.logRing)
      for (const stale of existing.slice(0, overflow)) await table.delete(stale.key).catch(() => undefined)
      let seq = maxSeq
      for (const entry of incoming) {
        seq += 1
        // seq wraps the 6-digit key only after 999999 entries; keep going with wider keys (string sort still works up to 7 digits after 999999)
        await table.put(logKey(scriptId, seq), { scriptId, seq, ts: entry.ts, level: entry.level, message: entry.message })
      }
      // Hard cap in case concurrent runs raced the ring arithmetic.
      const after: Array<{ key: string; seq: number }> = []
      for (const [key, value] of table.entries()) if (key.startsWith(prefix)) after.push({ key, seq: value.seq })
      after.sort((a, b) => a.seq - b.seq)
      for (const stale of after.slice(0, Math.max(0, after.length - LIMITS.logRing))) await table.delete(stale.key).catch(() => undefined)
    } catch (error) {
      this.log('warn', `script ${scriptId}: logs could not be persisted: ${errorMessage(error)}`)
    }
  }

  async storageSnapshot(id: string): Promise<{ entries: Array<{ key: string; size: number }>; bytes: number; limit: number }> {
    const record = await this.findScript(id)
    const table = await this.storageTable()
    const prefix = storageKeyPrefix(record.id)
    const entries: Array<{ key: string; size: number }> = []
    let bytes = 0
    for (const [storageRecordKey, value] of table.entries()) {
      if (!storageRecordKey.startsWith(prefix)) continue
      const size = byteLength(JSON.stringify({ key: value.key, value: value.value }))
      bytes += size
      entries.push({ key: value.key, size })
    }
    entries.sort((a, b) => a.key.localeCompare(b.key))
    return { entries, bytes, limit: LIMITS.storageBytes }
  }

  async storageGet(id: string, key: string): Promise<{ value: unknown; found: boolean }> {
    const record = await this.findScript(id)
    if (typeof key !== 'string' || key === '') throw scriptsError('scripts/invalid-input', 'key must be a non-empty string')
    const table = await this.storageTable()
    const found = table.get(storageKey(record.id, key))
    return found === undefined ? { value: null, found: false } : { value: found.value, found: true }
  }

  // ── running scripts ─────────────────────────────────────────────────────────────────────────

  private async runRecord(record: Record<string, any>, hook: string, input: unknown, opts: { vars?: Record<string, unknown>; args?: string; session?: { id?: string; title?: string } | null; signal?: AbortSignal } = {}): Promise<ScriptRunResult> {
    const runId = `srun-${randomUUID().replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase()}`
    const controller = new AbortController()
    const onOuterAbort = () => controller.abort('cancelled')
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort('cancelled')
      else opts.signal.addEventListener('abort', onOuterAbort, { once: true })
    }
    this.activeRuns.set(runId, controller)
    const state: RunState = { logs: [], notifications: [], inputText: null, navigations: [], denied: [] }
    const timeoutMs = Math.min(Math.max(Number(record.timeoutMs) || LIMITS.defaultTimeoutMs, LIMITS.minTimeoutMs), LIMITS.maxTimeoutMs)
    let sandboxResult: SandboxResult
    try {
      sandboxResult = await runInSandbox(
        {
          scriptId: record.id,
          hook,
          source: String(record.source ?? ''),
          input: input === undefined ? null : input,
          vars: opts.vars ?? {},
          args: opts.args ?? '',
          session: opts.session ?? null,
          timeoutMs,
          memoryMb: Number.isFinite(this.cfg.memoryMb) ? Math.trunc(this.cfg.memoryMb!) : LIMITS.memoryMb,
        },
        {
          signal: controller.signal,
          nowIso: () => this.nowIso(),
          onRpc: (method, args) => this.handleRpc(record, hook, method, args, state),
        },
      )
    } catch (error) {
      sandboxResult = { ok: false, error: { code: 'scripts/host-error', message: errorMessage(error) }, logs: [], durationMs: 0, timedOut: false, cancelled: false }
    } finally {
      this.activeRuns.delete(runId)
      opts.signal?.removeEventListener('abort', onOuterAbort)
    }
    const logs = [...(sandboxResult.logs ?? [])]
    if (!sandboxResult.ok && sandboxResult.error) {
      logs.push({ level: sandboxResult.timedOut ? 'warn' : 'error', message: `[${sandboxResult.error.code}] ${sandboxResult.error.message}`, ts: this.nowIso() })
    }
    await this.appendLogs(record.id, logs)
    const value = sandboxResult.ok ? sandboxResult.value : null
    let output = ''
    if (sandboxResult.ok && value !== null && value !== undefined) {
      if (typeof value === 'string') output = value
      else if (isPlainObject(value) && typeof value.output === 'string') output = value.output
      else if (isPlainObject(value) && typeof value.text === 'string') output = value.text
      else {
        try {
          output = JSON.stringify(value)
        } catch {
          output = String(value)
        }
      }
    }
    return {
      ok: sandboxResult.ok,
      scriptId: record.id,
      hook,
      runId,
      value,
      output,
      logs,
      notifications: state.notifications,
      inputText: state.inputText,
      navigations: state.navigations,
      denied: state.denied,
      ...(sandboxResult.error !== undefined && !sandboxResult.ok ? { error: sandboxResult.error } : {}),
      durationMs: sandboxResult.durationMs,
      timedOut: sandboxResult.timedOut,
      cancelled: sandboxResult.cancelled,
      ...(sandboxResult.missingHook === true ? { missingHook: true } : {}),
    }
  }

  /** Test bench / generic runner: `scripts/run(id, hook, input)`. Runs even when the script is disabled. */
  async runScript(id: string, hook: string, input: unknown, options?: { signal?: AbortSignal; vars?: Record<string, unknown> }): Promise<ScriptRunResult> {
    if (typeof hook !== 'string' || !(HOOKS as readonly string[]).includes(hook)) throw scriptsError('scripts/invalid-input', `hook must be one of ${HOOKS.join(' | ')}`)
    const record = await this.findScript(id)
    if (!recordHasHook(record, hook)) throw scriptsError('scripts/hook-not-declared', `script "${record.id}" does not declare the ${hook} hook`)
    return this.runRecord(record, hook, input ?? null, { signal: options?.signal, vars: options?.vars })
  }

  async cancelRun(runId: string): Promise<{ cancelled: boolean }> {
    if (typeof runId !== 'string' || runId.trim() === '') throw scriptsError('scripts/invalid-input', 'runId must be a non-empty string')
    const controller = this.activeRuns.get(runId.trim())
    if (controller === undefined) return { cancelled: false }
    controller.abort('cancelled')
    return { cancelled: true }
  }

  // ── hook dispatchers ────────────────────────────────────────────────────────────────────────

  private async enabledRecords(): Promise<Array<Record<string, any>>> {
    const table = await this.scriptsTable()
    const out: Array<Record<string, any>> = []
    for (const [, record] of table.entries()) if (record && record.enabled === true) out.push(JSON.parse(JSON.stringify(record)))
    out.sort((a, b) => String(a.installedAt).localeCompare(String(b.installedAt)) || String(a.id).localeCompare(String(b.id)))
    return out
  }

  /**
   * `chat.beforeSend`: run every enabled script with that hook and merge results.
   * `{text?}`: last script-defined replacement wins; `{addContext?}`: joined, capped at 8 KB UTF-8.
   */
  async beforeSend(input: { sessionId?: string; text: string; attachments?: unknown; meta?: Record<string, unknown> }, signal?: AbortSignal): Promise<{ text?: string; addContext?: string; addContextBytes?: number; scriptIds: string[]; results: ScriptRunResult[] }> {
    const results: ScriptRunResult[] = []
    const scriptIds: string[] = []
    if (this.cfg.hooks?.beforeSend === false) return { scriptIds, results }
    let text: string | undefined
    const contexts: string[] = []
    let records: Array<Record<string, any>> = []
    try {
      records = (await this.enabledRecords()).filter(record => recordHasHook(record, 'chat.beforeSend'))
    } catch (error) {
      this.log('warn', `beforeSend skipped: ${errorMessage(error)}`)
      return { scriptIds, results }
    }
    for (const record of records) {
      if (signal?.aborted) break
      const result = await this.runRecord(record, 'chat.beforeSend', { ...input }, { signal })
      results.push(result)
      if (!result.ok || !isPlainObject(result.value)) continue
      if (typeof result.value.text === 'string' && result.value.text !== '') text = result.value.text
      if (typeof result.value.addContext === 'string' && result.value.addContext.trim() !== '') {
        const piece = truncateUtf8(result.value.addContext, LIMITS.contextBytes)
        contexts.push(piece)
        scriptIds.push(record.id)
      }
    }
    let addContext: string | undefined
    if (contexts.length > 0) addContext = truncateUtf8(contexts.join('\n\n'), LIMITS.contextBytes)
    return { ...(text !== undefined ? { text } : {}), ...(addContext !== undefined ? { addContext, addContextBytes: byteLength(addContext) } : {}), scriptIds, results }
  }

  /** `chat.afterResponse`: run enabled scripts; returns the last `displayText` and emits it on the bus. */
  async afterResponse(input: { sessionId?: string; messageId?: string; text: string; usage?: unknown }): Promise<{ displayText?: string; scriptId?: string; results: ScriptRunResult[] }> {
    const results: ScriptRunResult[] = []
    if (this.cfg.hooks?.afterResponse === false) return { results }
    let records: Array<Record<string, any>> = []
    try {
      records = (await this.enabledRecords()).filter(record => recordHasHook(record, 'chat.afterResponse'))
    } catch (error) {
      this.log('warn', `afterResponse skipped: ${errorMessage(error)}`)
      return { results }
    }
    let displayText: string | undefined
    let scriptId: string | undefined
    for (const record of records) {
      const result = await this.runRecord(record, 'chat.afterResponse', { ...input }, {})
      results.push(result)
      if (!result.ok || !isPlainObject(result.value)) continue
      if (typeof result.value.displayText === 'string' && result.value.displayText !== '') {
        displayText = truncateUtf8(result.value.displayText, LIMITS.outputBytes)
        scriptId = record.id
      }
    }
    if (displayText !== undefined) {
      this.emit('mychat/script-after-response', { sessionId: input.sessionId ?? '', messageId: input.messageId ?? '', displayText, scriptId })
      return { displayText, ...(scriptId !== undefined ? { scriptId } : {}), results }
    }
    return { results }
  }

  /** `event`: run enabled scripts subscribed to an app event (fire-and-forget safe; errors logged). */
  async fireEvent(name: string, payload: unknown): Promise<{ fired: number; results: ScriptRunResult[] }> {
    const results: ScriptRunResult[] = []
    if (this.cfg.hooks?.events === false) return { fired: 0, results }
    let records: Array<Record<string, any>> = []
    try {
      records = (await this.enabledRecords()).filter(record => eventHookWants(record, name))
    } catch (error) {
      this.log('warn', `event hook ${name} skipped: ${errorMessage(error)}`)
      return { fired: 0, results }
    }
    for (const record of records) {
      const result = await this.runRecord(record, 'event', { event: name, payload: payload ?? null }, {})
      results.push(result)
    }
    return { fired: records.length, results }
  }

  /** Cordis `mychat/app-event` listener (dedupe by payload identity against dot-name echoes). */
  async onAppEvent(ev: any): Promise<void> {
    try {
      if (!ev || typeof ev.name !== 'string' || ev.name === '') return
      const payload = ev.payload ?? {}
      const identity = payload !== null && typeof payload === 'object' ? (payload as object) : null
      if (identity !== null) {
        let marks = this.recentPayloads.get(identity)
        if (marks === undefined) {
          marks = new Map()
          this.recentPayloads.set(identity, marks)
        }
        const seenAt = marks.get(ev.name)
        if (seenAt !== undefined && Math.abs(Date.now() - seenAt) < 250) return
        marks.set(ev.name, Date.now())
      }
      await this.fireEvent(ev.name, payload)
    } catch (error) {
      this.log('warn', `app-event ${String(ev?.name)} hooks failed: ${errorMessage(error)}`)
    }
  }

  /** Cordis dot-name listener fallback; deduped against the bus by payload identity. */
  async onDotEvent(name: string, payload: unknown): Promise<void> {
    try {
      const identity = payload !== null && typeof payload === 'object' ? (payload as object) : null
      if (identity !== null) {
        let marks = this.recentPayloads.get(identity)
        if (marks === undefined) {
          marks = new Map()
          this.recentPayloads.set(identity, marks)
        }
        const seenAt = marks.get(name)
        if (seenAt !== undefined && Math.abs(Date.now() - seenAt) < 250) return
        marks.set(name, Date.now())
      }
      await this.fireEvent(name, payload ?? {})
    } catch (error) {
      this.log('warn', `event hook ${name} failed: ${errorMessage(error)}`)
    }
  }

  /** `command` hook: invoked by name (`/name` in the shell, command palette, or the Remote `invoke`). */
  async invokeCommand(name: string, args: string, sessionId?: string): Promise<Record<string, any>> {
    if (typeof name !== 'string' || name.trim() === '') throw scriptsError('scripts/invalid-input', 'name must be a non-empty string')
    const clean = name.trim().replace(/^\//, '')
    let records: Array<Record<string, any>> = []
    try {
      records = (await this.enabledRecords()).filter(record => recordHasHook(record, 'command') && commandNameOf(record) === clean)
    } catch (error) {
      throw scriptsError('scripts/store-unavailable', errorMessage(error))
    }
    if (records.length === 0) return { found: false, name: clean }
    const record = records.sort((a, b) => (a.command === clean ? -1 : 0) - (b.command === clean ? -1 : 0))[0]!
    const session = sessionId !== undefined ? { id: sessionId } : null
    const result = await this.runRecord(record, 'command', { args: typeof args === 'string' ? args : String(args ?? ''), sessionId: sessionId ?? null }, { args: typeof args === 'string' ? args : String(args ?? ''), session })
    const value = result.value
    const text = typeof value === 'string' ? value : isPlainObject(value) && typeof value.text === 'string' ? value.text : undefined
    return {
      found: true,
      scriptId: record.id,
      runId: result.runId,
      ok: result.ok,
      ...(result.error !== undefined ? { error: result.error } : {}),
      value,
      ...(text !== undefined ? { text: truncateUtf8(text, LIMITS.outputBytes) } : {}),
      inputText: result.inputText,
      notifications: result.notifications,
      navigations: result.navigations,
      logs: result.logs,
      durationMs: result.durationMs,
    }
  }

  /** `workflow.step` hook: called by kernel-workflows `script.run` steps. Returns `{ok, output}` (≤ 64 KB). */
  async runWorkflowStep(scriptId: string, input: string, vars?: Record<string, unknown>): Promise<{ ok: boolean; output?: string; error?: string; runId?: string; scriptId: string }> {
    let record: Record<string, any>
    try {
      record = await this.findScript(String(scriptId ?? ''))
    } catch (error) {
      return { ok: false, error: errorMessage(error), scriptId: String(scriptId ?? '') }
    }
    if (record.enabled !== true) return { ok: false, error: `script "${record.id}" is disabled`, scriptId: record.id }
    if (!recordHasHook(record, 'workflow.step')) return { ok: false, error: `script "${record.id}" does not declare the workflow.step hook`, scriptId: record.id }
    const result = await this.runRecord(record, 'workflow.step', { input: typeof input === 'string' ? input : String(input ?? ''), vars: isPlainObject(vars) ? vars : {} }, { vars: isPlainObject(vars) ? vars : {} })
    if (!result.ok) return { ok: false, error: `${result.error?.code ?? 'scripts/runtime-error'}: ${result.error?.message ?? 'script failed'}`, runId: result.runId, scriptId: record.id }
    let output = result.output
    if (isPlainObject(result.value) && result.value.output !== undefined) {
      output = typeof result.value.output === 'string' ? result.value.output : JSON.stringify(result.value.output)
    }
    if (output === '' && isPlainObject(result.value) && result.value.output === undefined) output = ''
    if (byteLength(output) > LIMITS.outputBytes) return { ok: false, error: `workflow.step output exceeds the 64KB limit (${LIMITS.outputBytes} bytes)`, runId: result.runId, scriptId: record.id }
    return { ok: true, output, runId: result.runId, scriptId: record.id }
  }

  // ── ctx RPC handlers (permission-enforced) ──────────────────────────────────────────────────

  private async deny(record: Record<string, any>, hook: string, state: RunState, capability: string, message: string): Promise<never> {
    state.denied.push(capability)
    try {
      await this.recordAudit(record.id, 'permission-deny', { capability, hook, message })
    } catch (error) {
      this.log('warn', `audit write failed for ${record.id}: ${errorMessage(error)}`)
    }
    throw scriptsError('scripts/permission-denied', message, { capability, hook })
  }

  private async handleRpc(record: Record<string, any>, hook: string, method: string, args: unknown[], state: RunState): Promise<unknown> {
    const granted: string[] = Array.isArray(record.permissions) ? record.permissions : []
    const requirePerm = async (perm: string, human: string) => {
      if (!granted.includes(perm)) await this.deny(record, hook, state, perm, `script "${record.id}" called ${human} without the declared "${perm}" permission (hook ${hook})`)
    }
    switch (method) {
      case 'storage.get': {
        await requirePerm('storage', 'ctx.storage.get')
        const key = String(args[0] ?? '')
        if (key === '') throw scriptsError('scripts/invalid-input', 'storage key must be a non-empty string')
        const table = await this.storageTable()
        const found = table.get(storageKey(record.id, key))
        return found === undefined ? null : found.value
      }
      case 'storage.set': {
        await requirePerm('storage', 'ctx.storage.set')
        const key = String(args[0] ?? '')
        const value = args[1] === undefined ? null : args[1]
        if (key === '' || key.length > LIMITS.storageKeyChars) throw scriptsError('scripts/invalid-input', `storage key must be 1..${LIMITS.storageKeyChars} characters`)
        let encoded: string
        try {
          encoded = JSON.stringify({ key, value })
          JSON.parse(encoded)
        } catch {
          throw scriptsError('scripts/invalid-input', 'storage value must be JSON-serialisable')
        }
        const table = await this.storageTable()
        const prefix = storageKeyPrefix(record.id)
        let total = 0
        for (const [recordKey, existing] of table.entries()) {
          if (!recordKey.startsWith(prefix)) continue
          if (existing.key === key) continue
          total += byteLength(JSON.stringify({ key: existing.key, value: existing.value }))
        }
        total += byteLength(encoded)
        if (total > LIMITS.storageBytes) throw scriptsError('scripts/storage-limit', `script storage quota exceeded: ${total} > ${LIMITS.storageBytes} bytes`)
        await table.put(storageKey(record.id, key), { scriptId: record.id, key, value, updatedAt: this.nowIso() })
        return { ok: true, bytes: total, limit: LIMITS.storageBytes }
      }
      case 'storage.delete': {
        await requirePerm('storage', 'ctx.storage.delete')
        const key = String(args[0] ?? '')
        const table = await this.storageTable()
        const removed = await table.delete(storageKey(record.id, key))
        return { deleted: removed !== false }
      }
      case 'storage.list': {
        await requirePerm('storage', 'ctx.storage.list')
        const table = await this.storageTable()
        const prefix = storageKeyPrefix(record.id)
        const keys: string[] = []
        for (const [recordKey, existing] of table.entries()) if (recordKey.startsWith(prefix)) keys.push(existing.key)
        keys.sort()
        return keys
      }
      case 'llm.complete': {
        await requirePerm('llm', 'ctx.llm.complete')
        return this.rpcLlmComplete(args[0])
      }
      case 'notes.get': {
        await requirePerm('notes.read', 'ctx.notes.get')
        const notes = this.service('notes')
        const fn = notes && (typeof notes.getNote === 'function' ? notes.getNote : typeof notes.get === 'function' ? notes.get : undefined)
        if (fn === undefined) throw scriptsError('scripts/service-unavailable', 'kernel-notes service is unavailable')
        return fn.call(notes, String(args[0] ?? ''))
      }
      case 'notes.create': {
        await requirePerm('notes.write', 'ctx.notes.create')
        const notes = this.service('notes')
        const fn = notes && (typeof notes.createNote === 'function' ? notes.createNote : typeof notes.create === 'function' ? notes.create : undefined)
        if (fn === undefined) throw scriptsError('scripts/service-unavailable', 'kernel-notes service is unavailable')
        const input = isPlainObject(args[0]) ? args[0] : {}
        return fn.call(notes, input)
      }
      case 'notes.append': {
        await requirePerm('notes.write', 'ctx.notes.append')
        const notes = this.service('notes')
        const fn = notes && (typeof notes.appendNote === 'function' ? notes.appendNote : typeof notes.append === 'function' ? notes.append : undefined)
        if (fn === undefined) throw scriptsError('scripts/service-unavailable', 'kernel-notes service is unavailable')
        return fn.call(notes, String(args[0] ?? ''), String(args[1] ?? ''), isPlainObject(args[2]) ? args[2] : {})
      }
      case 'todo.add': {
        await requirePerm('todo.write', 'ctx.todo.add')
        const todo = this.service('todo')
        const fn = todo && (typeof todo.addTask === 'function' ? todo.addTask : typeof todo.createTask === 'function' ? todo.createTask : typeof todo.create === 'function' ? todo.create : undefined)
        if (fn === undefined) throw scriptsError('scripts/service-unavailable', 'kernel-todo service is unavailable')
        return fn.call(todo, isPlainObject(args[0]) ? args[0] : {})
      }
      case 'http.fetch': {
        return this.rpcHttpFetch(record, hook, state, args[0], args[1])
      }
      case 'ui.notify': {
        await requirePerm('ui', 'ctx.ui.notify')
        const message = truncateChars(String(args[0] ?? ''), 2000)
        state.notifications.push(message)
        this.emit('mychat/notify', { title: record.name ?? record.id, body: message, source: 'script', scriptId: record.id })
        return { ok: true }
      }
      case 'ui.setInput': {
        await requirePerm('ui', 'ctx.ui.setInput')
        const text = truncateUtf8(String(args[0] ?? ''), LIMITS.contextBytes)
        state.inputText = text
        this.emit('mychat/script-set-input', { scriptId: record.id, text })
        return { ok: true, bytes: byteLength(text) }
      }
      case 'ui.navigate': {
        await requirePerm('ui', 'ctx.ui.navigate')
        const panelId = String(args[0] ?? '').trim().slice(0, 64)
        if (panelId === '') throw scriptsError('scripts/invalid-input', 'ui.navigate: panelId is required')
        const params = isPlainObject(args[1]) ? (args[1] as Record<string, unknown>) : {}
        state.navigations.push({ panelId, params })
        this.emit('mychat/script-navigate', { scriptId: record.id, panelId, params })
        return { ok: true }
      }
      default:
        throw scriptsError('scripts/unknown-rpc', `unknown ctx method ${JSON.stringify(method)}`)
    }
  }

  private primaryModelTarget(): { provider: string; model: string } | null {
    try {
      const configured = this.cfg.defaultModel
      if (configured && typeof configured.provider === 'string' && typeof configured.model === 'string' && configured.provider !== '' && configured.model !== '') return configured
      const facility = this.service('storageDomain')
      const domain = facility && typeof facility.get === 'function' ? facility.get('mychat_models') : undefined
      let defaults: any
      if (domain !== undefined) {
        try {
          defaults = domain.table('defaults').get('default')
        } catch {
          defaults = undefined
        }
      }
      if (defaults === undefined) {
        const root = this.dataRoot()
        const candidates = [
          typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '' ? path.join(process.env.DSH_HOME.trim(), 'data', 'mychat_models.json') : null,
          root !== null ? path.join(root, 'dsh-home', 'data', 'mychat_models.json') : null,
        ].filter((p): p is string => p !== null)
        for (const file of candidates) {
          try {
            const doc = JSON.parse(readFileSync(file, 'utf8'))
            defaults = doc?.tables?.defaults?.default
            if (defaults !== undefined) break
          } catch {
            /* try next */
          }
        }
      }
      if (!isPlainObject(defaults)) return null
      const provider = typeof defaults.defaultRoute === 'string' ? defaults.defaultRoute : typeof defaults.routeId === 'string' ? defaults.routeId : typeof defaults.provider === 'string' ? defaults.provider : null
      const model = typeof defaults.defaultModel === 'string' ? defaults.defaultModel : typeof defaults.model === 'string' ? defaults.model : null
      if (provider === null || model === null || provider === '' || model === '') return null
      return { provider, model }
    } catch {
      return null
    }
  }

  private async rpcLlmComplete(raw: unknown): Promise<{ text: string; usage?: unknown; provider: string; model: string }> {
    const options = isPlainObject(raw) ? raw : {}
    const rawMessages = Array.isArray(options.messages) ? options.messages : []
    if (rawMessages.length === 0) throw scriptsError('scripts/invalid-input', 'ctx.llm.complete: messages must be a non-empty array')
    const llm = this.service('llm')
    if (!llm || typeof llm.prepareCall !== 'function') throw scriptsError('scripts/service-unavailable', 'DSH llm service is unavailable')
    let target: { provider: string; model: string } | null = null
    const modelOption = options.model
    if (isPlainObject(modelOption) && typeof modelOption.provider === 'string' && typeof modelOption.model === 'string') target = { provider: modelOption.provider, model: modelOption.model }
    else if (typeof modelOption === 'string' && modelOption.includes('/')) {
      const slash = modelOption.indexOf('/')
      target = { provider: modelOption.slice(0, slash), model: modelOption.slice(slash + 1) }
    } else if (typeof modelOption === 'string' && modelOption.trim() !== '') {
      const base = this.primaryModelTarget()
      if (base !== null) target = { provider: base.provider, model: modelOption.trim() }
    }
    if (target === null) target = this.primaryModelTarget()
    if (target === null) throw scriptsError('scripts/llm-unavailable', 'ctx.llm.complete: no model target configured (model option or mychat_models.defaults)')
    const systemParts: string[] = []
    if (typeof options.system === 'string' && options.system !== '') systemParts.push(options.system)
    const messages: any[] = []
    for (const message of rawMessages) {
      if (!isPlainObject(message) || typeof message.content !== 'string') throw scriptsError('scripts/invalid-input', 'ctx.llm.complete: each message needs a string content')
      const role = message.role === 'assistant' ? 'assistant' : message.role === 'system' ? 'system' : 'user'
      if (role === 'system') {
        systemParts.push(message.content)
        continue
      }
      if (role === 'assistant') messages.push(createAssistantMessage({ content: [{ type: 'text', text: message.content }], source: { provider: target.provider, model: target.model } }))
      else messages.push(createUserMessage({ content: [{ type: 'text', text: message.content }], source: { kind: 'mychat-script' } }))
    }
    if (messages.length === 0) messages.push(createUserMessage({ content: [{ type: 'text', text: systemParts.length > 0 ? systemParts.join('\n') : ' ' }], source: { kind: 'mychat-script' } }))
    let call: any
    try {
      call = await llm.prepareCall({ provider: target.provider, model: target.model, maxTokens: Number.isFinite(options.maxTokens) ? Math.min(Math.max(Math.trunc(options.maxTokens), 1), 32768) : 4096 })
    } catch (error) {
      throw scriptsError('scripts/llm-failed', `model ${target.provider}/${target.model} is unavailable: ${errorMessage(error)}`)
    }
    const streamOptions: Record<string, unknown> = { ...call.config, messages, purpose: 'mychat-script-llm' }
    if (systemParts.length > 0) streamOptions.system = systemParts.join('\n')
    const assembler = new BlockAssembler()
    try {
      for await (const entry of call.stream(streamOptions)) assembler.push(entry)
    } catch (error) {
      throw scriptsError('scripts/llm-failed', `ctx.llm.complete failed: ${errorMessage(error)}`)
    }
    const finish = (assembler as any).finish as { kind?: string; failure?: { message?: string } }
    if (finish.kind === 'error' || finish.kind === 'aborted') throw scriptsError('scripts/llm-failed', `ctx.llm.complete failed: ${finish.failure?.message ?? finish.kind}`)
    const blocks = assembler.blocks() as Array<{ type?: string; text?: string }>
    const text = blocks
      .filter(block => block.type === 'text' && typeof block.text === 'string')
      .map(block => block.text as string)
      .join('')
    const usage = (assembler as any).usage
    return { text, ...(usage !== undefined ? { usage } : {}), provider: target.provider, model: target.model }
  }

  private async rpcHttpFetch(record: Record<string, any>, hook: string, state: RunState, rawUrl: unknown, rawOptions: unknown): Promise<Record<string, any>> {
    const urlText = typeof rawUrl === 'string' ? rawUrl : ''
    let url: URL
    try {
      url = new URL(urlText)
    } catch {
      throw scriptsError('scripts/invalid-input', `ctx.http.fetch: invalid url ${JSON.stringify(urlText.slice(0, 120))}`)
    }
    const perm = `${NET_FETCH_PREFIX}${url.origin}`
    const granted: string[] = Array.isArray(record.permissions) ? record.permissions : []
    if (!granted.includes(perm)) await this.deny(record, hook, state, perm, `script "${record.id}" called ctx.http.fetch for ${url.origin} without the declared "${perm}" permission`)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw scriptsError('scripts/http-denied', `ctx.http.fetch: protocol ${url.protocol} is not allowed`)
    if (url.protocol === 'http:') {
      const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
      if (!loopback) throw scriptsError('scripts/http-denied', 'ctx.http.fetch: plain http is only allowed for loopback origins')
    }
    const options = isPlainObject(rawOptions) ? rawOptions : {}
    const method = typeof options.method === 'string' ? options.method.toUpperCase() : 'GET'
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) throw scriptsError('scripts/invalid-input', `ctx.http.fetch: method ${method} is not allowed`)
    const headers: Record<string, string> = {}
    if (isPlainObject(options.headers)) {
      for (const [key, value] of Object.entries(options.headers)) if (typeof value === 'string') headers[key] = value
    }
    const body = typeof options.body === 'string' && method !== 'GET' && method !== 'HEAD' ? options.body : undefined
    const fetchImpl = this.cfg.fetchImpl ?? (globalThis as any).fetch
    if (typeof fetchImpl !== 'function') throw scriptsError('scripts/http-failed', 'ctx.http.fetch: fetch is unavailable')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('timeout')), LIMITS.httpTimeoutMs)
    try {
      const response = await fetchImpl(url.toString(), { method, headers, ...(body !== undefined ? { body } : {}), signal: controller.signal, redirect: 'manual' })
      const status = Number(response.status)
      const text = await readCappedText(response, LIMITS.httpMaxBytes)
      const outHeaders: Record<string, string> = {}
      try {
        response.headers?.forEach?.((value: string, key: string) => {
          outHeaders[key] = value
        })
      } catch {
        /* ignore */
      }
      return { status, ok: status >= 200 && status < 300, headers: outHeaders, body: text }
    } catch (error) {
      if (isScriptsError(error)) throw error
      throw scriptsError('scripts/http-failed', `ctx.http.fetch failed: ${errorMessage(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }
}

async function readCappedText(response: any, maxBytes: number): Promise<string> {
  if (response === null || response === undefined) return ''
  const body = response.body
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value === undefined) continue
        const remaining = maxBytes - total
        if (remaining <= 0) break
        const piece = value.length > remaining ? value.subarray(0, remaining) : value
        chunks.push(piece)
        total += piece.length
        if (total >= maxBytes) break
      }
    } finally {
      try {
        await reader.cancel()
      } catch {
        /* ignore */
      }
    }
    return Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf8')
  }
  if (typeof response.text === 'function') {
    const text = String(await response.text())
    return text.length > maxBytes ? text.slice(0, maxBytes) : text
  }
  return ''
}

