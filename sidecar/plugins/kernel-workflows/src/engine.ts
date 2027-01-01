/**
 * @mychat/kernel-workflows — workflow engine (00-FREEZE FC-07 / FR-FLOW-1; 03 §6.2).
 *
 * Owns the `mychat_workflows` domain (per-record: `workflows`, `runs` + `global`). Responsibilities:
 *   - workflow CRUD + trigger arming: `schedule` delegates to the DSH `schedule` service
 *     (`ctx.get('schedule').create/edit`); `event` subscribes to the app-event bus
 *     (`mychat/app-event` + the 7 frozen dot-name cordis events, deduped); `app-start` fires when
 *     the kernel starts (or when an `app.start` app event is emitted); `inbox` polls
 *     `<MYCHAT_DATA_ROOT>/workflows/inbox/<wfId>` for new files; `manual` is run via RPC.
 *   - execution: single-flight per workflow (FIFO queue), steps in order, per-step timeout
 *     (60 s default for deterministic steps; agent steps are bounded by the session), cancel via
 *     `cancelRun` (AbortController → session.cancel / fetch signal / delay / script abort), failures
 *     stop the run unless `continueOnError`, runs persisted with a rolling 200-per-workflow window.
 *   - step executors: P0 `agent.prompt / llm.transform / tool.call / notify / notes.create /
 *     notes.append / todo.add / todo.complete`; switch-gated P1 `http.request / script.run / delay /
 *     rss.digest / run.workflow`. `http.request` is constrained by `global.outboundDomains`.
 *   - templates: `{{path}}` value lookup only (no eval); `when` is a tiny comparison expression.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  EVENT_NAMES,
  LIMITS,
  SCHEDULE_PROMPT_PREFIX,
  PACKAGE,
  buildScope,
  checkOutboundUrl,
  cloneJson,
  errorMessage,
  evaluateWhenAtoms,
  eventMatches,
  extractAssistantText,
  isWorkflowsError,
  newRunId,
  newWorkflowId,
  normalizeOutboundDomains,
  normalizeWorkflowInput,
  parseWhen,
  renderDeep,
  renderTemplate,
  runKey,
  runPrefix,
  summarizeRun,
  truncateText,
  workflowKey,
  workflowsError,
} from './core'
import type { WhenAtom } from './core'

export const APP_EVENT = 'mychat/app-event'

/** App-event dedupe window: the same payload object seen on two channels within this window is one event. */
const DEDUPE_WINDOW_MS = 250

export interface EngineConfig {
  now?: () => number
  features?: Partial<Record<'httpRequest' | 'scriptRun' | 'delay' | 'rssDigest' | 'runWorkflow', boolean>>
  scheduleSessionPreset?: string
  stepTimeoutMs?: number
  inboxPollMs?: number
  maxRunsPerWorkflow?: number
  fetchImpl?: (url: string, init: any) => Promise<any>
  dataRoot?: string
  /** Default `{provider, model}` for `llm.transform` when mychat_models.defaults has no target (tests / embedding). */
  defaultModel?: { provider: string; model: string }
}

interface PendingRun {
  abort: AbortController
  workflowId: string
  state: 'queued' | 'running'
}

interface StepEnv {
  workflow: Record<string, any>
  run: Record<string, any>
  scopeSteps: Record<string, { output?: string; status: string; refs?: Record<string, unknown> }>
  signal: AbortSignal
  runSignal: AbortSignal
  depth: number
  ancestors: string[]
  scope: Record<string, any> | null
}

const DEFAULT_FEATURES = { httpRequest: true, scriptRun: true, delay: true, rssDigest: true, runWorkflow: true }

function abortError(message = 'cancelled'): Error {
  const error = new Error(message) as Error & { code?: string; name?: string }
  error.name = 'AbortError'
  error.code = 'workflows/cancelled'
  return error
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || (error as any).code === 'workflows/cancelled' || (error as any).code === 'ABORT_ERR')
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Reject with the abort reason as soon as `signal` aborts, even if `promise` itself ignores the signal. */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export class WorkflowEngine {
  private readonly ctx: any
  private readonly cfg: Required<Pick<EngineConfig, 'now' | 'stepTimeoutMs' | 'inboxPollMs' | 'maxRunsPerWorkflow'>> & EngineConfig
  private readonly features: Record<string, boolean>
  private domainPromise: Promise<any> | null = null
  private readonly queues = new Map<string, Promise<void>>()
  private readonly pending = new Map<string, PendingRun>()
  private readonly inboxTimers = new Map<string, NodeJS.Timeout>()
  private readonly inboxSeen = new Map<string, Map<string, string>>()
  private readonly inboxBusy = new Set<string>()
  private disposed = false
  private appStartFired = false
  private readonly recentBusPayloads = new WeakMap<object, Map<string, number>>()

  constructor(ctx: any, config: EngineConfig = {}) {
    this.ctx = ctx
    this.cfg = {
      ...config,
      now: typeof config.now === 'function' ? config.now : () => Date.now(),
      stepTimeoutMs: Number.isFinite(config.stepTimeoutMs) ? Math.max(100, Math.trunc(config.stepTimeoutMs!)) : LIMITS.defaultStepTimeoutMs,
      inboxPollMs: Number.isFinite(config.inboxPollMs) ? Math.max(25, Math.trunc(config.inboxPollMs!)) : 250,
      maxRunsPerWorkflow: Number.isFinite(config.maxRunsPerWorkflow) ? Math.max(1, Math.trunc(config.maxRunsPerWorkflow!)) : LIMITS.maxRunsPerWorkflow,
    }
    const f = config.features && typeof config.features === 'object' ? config.features : {}
    this.features = { ...DEFAULT_FEATURES }
    for (const key of Object.keys(this.features)) {
      if (typeof (f as any)[key] === 'boolean') this.features[key] = (f as any)[key]
    }
  }

  // ── plumbing ────────────────────────────────────────────────────────────────────────────────

  /** Attach the opened `mychat_workflows` domain (called by the kernel's Service.init). */
  attach(openDomain: () => Promise<any>): void {
    this.domainPromise = openDomain()
  }

  private async domain(): Promise<any> {
    if (this.domainPromise === null) throw workflowsError('workflows/store-unavailable', 'mychat_workflows domain is not open')
    return this.domainPromise
  }

  private async workflowsTable(): Promise<any> {
    return (await this.domain()).table('workflows')
  }

  private async runsTable(): Promise<any> {
    return (await this.domain()).table('runs')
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
      const logger = this.ctx?.logger
      if (level === 'info') logger?.info?.(`kernel-workflows: ${message}`)
      else if (level === 'warn') logger?.warn?.(`kernel-workflows: ${message}`)
      else logger?.error?.(`kernel-workflows: ${message}`)
    } catch {
      /* logging must never throw */
    }
  }

  private emit(name: string, payload?: unknown): void {
    try {
      this.ctx.emit(name, payload)
    } catch {
      /* listener failures are contained */
    }
  }

  private now(): number {
    return this.cfg.now()
  }

  /** `<MYCHAT_DATA_ROOT>` (v6 root) or `<dirname(DSH_HOME)>`; used for the inbox directory. */
  dataRoot(): string | null {
    const configured = this.cfg.dataRoot ?? (typeof process.env.MYCHAT_DATA_ROOT === 'string' && process.env.MYCHAT_DATA_ROOT.trim() !== '' ? process.env.MYCHAT_DATA_ROOT.trim() : undefined)
    if (configured !== undefined) return path.resolve(configured)
    const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : undefined
    if (home !== undefined) return path.dirname(path.resolve(home))
    return null
  }

  /** Read the primary model target from `mychat_models` (open domain first, then the single-unit file). */
  private primaryModelTarget(): { provider: string; model: string } | null {
    try {
      const configured = this.cfg.defaultModel
      if (configured && typeof configured.provider === 'string' && typeof configured.model === 'string' && configured.provider !== '' && configured.model !== '') return { provider: configured.provider, model: configured.model }
      const facility = this.service('storageDomain')
      const domain = facility && typeof facility.get === 'function' ? facility.get('mychat_models') : undefined
      let defaults: any = undefined
      if (domain !== undefined) {
        try {
          defaults = domain.table('defaults').get('default')
        } catch {
          defaults = undefined
        }
      }
      if (defaults === undefined) {
        const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : undefined
        const root = home !== undefined ? path.join(home, 'data') : (this.dataRoot() !== null ? path.join(this.dataRoot()!, 'dsh-home', 'data') : null)
        if (root !== null) {
          const file = path.join(root, 'mychat_models.json')
          if (existsSync(file)) {
            const doc = JSON.parse(readFileSync(file, 'utf8'))
            defaults = doc?.tables?.defaults?.default
          }
        }
      }
      if (defaults === null || typeof defaults !== 'object') return null
      const provider = typeof defaults.defaultRoute === 'string' ? defaults.defaultRoute : typeof defaults.routeId === 'string' ? defaults.routeId : typeof defaults.provider === 'string' ? defaults.provider : null
      const model = typeof defaults.defaultModel === 'string' ? defaults.defaultModel : typeof defaults.model === 'string' ? defaults.model : null
      if (provider === null || model === null || provider === '' || model === '') return null
      return { provider, model }
    } catch {
      return null
    }
  }

  // ── CRUD ────────────────────────────────────────────────────────────────────────────────────

  async listWorkflows(): Promise<{ workflows: any[]; total: number }> {
    const table = await this.workflowsTable()
    const list: any[] = []
    for (const [, record] of table.entries()) if (record && typeof record === 'object') list.push(cloneJson(record))
    list.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || String(a.id).localeCompare(String(b.id)))
    return { workflows: list, total: list.length }
  }

  async getWorkflow(id: string): Promise<any> {
    if (typeof id !== 'string' || id.trim() === '') throw workflowsError('workflows/invalid-input', 'id must be a non-empty string')
    return this.findWorkflow(id.trim())
  }

  private async findWorkflow(id: string): Promise<any> {
    const table = await this.workflowsTable()
    const direct = table.get(workflowKey(id))
    if (direct !== undefined) return cloneJson(direct)
    for (const [, record] of table.entries()) if (record?.id === id) return cloneJson(record)
    throw workflowsError('workflows/not-found', `workflow "${id}" does not exist`, { id })
  }

  async createWorkflow(input: unknown): Promise<{ workflow: any }> {
    const record = normalizeWorkflowInput(input, this.now(), { newId: () => newWorkflowId() })
    const existing = await (await this.workflowsTable()).get(workflowKey(record.id))
    if (existing !== undefined) throw workflowsError('workflows/already-exists', `workflow "${record.id}" already exists`, { id: record.id })
    if (record.trigger.kind === 'schedule' && record.enabled) {
      record.scheduleId = await this.armSchedule(record)
    }
    await (await this.workflowsTable()).put(workflowKey(record.id), record)
    if (record.trigger.kind === 'inbox' && record.enabled) this.startInboxWatcher(record)
    return { workflow: cloneJson(record) }
  }

  async updateWorkflow(id: string, patch: unknown): Promise<{ workflow: any }> {
    const existing = await this.findWorkflow(id)
    const next = normalizeWorkflowInput(patch, this.now(), { existing })
    const prevTriggerJson = JSON.stringify(existing.trigger)
    const nextTriggerJson = JSON.stringify(next.trigger)
    const scheduleChanged = existing.trigger?.kind === 'schedule' && existing.scheduleId !== undefined && (prevTriggerJson !== nextTriggerJson || existing.enabled !== next.enabled)
    if (scheduleChanged) {
      await this.disarmSchedule(existing.scheduleId)
      delete next.scheduleId
    }
    if (next.trigger.kind === 'schedule' && next.enabled && (next.scheduleId === undefined || scheduleChanged)) {
      try {
        next.scheduleId = await this.armSchedule(next)
      } catch (error) {
        // Re-arm the previous schedule so a failed update does not silently drop the timer.
        if (scheduleChanged && existing.trigger?.kind === 'schedule' && existing.enabled) {
          try {
            existing.scheduleId = await this.armSchedule(existing)
            await (await this.workflowsTable()).put(workflowKey(existing.id), existing)
          } catch {
            /* best effort */
          }
        }
        throw error
      }
    }
    if (next.trigger.kind !== 'schedule' && next.scheduleId !== undefined) delete next.scheduleId
    await (await this.workflowsTable()).put(workflowKey(next.id), next)
    this.stopInboxWatcher(existing.id)
    if (next.trigger.kind === 'inbox' && next.enabled) this.startInboxWatcher(next)
    return { workflow: cloneJson(next) }
  }

  async deleteWorkflow(id: string): Promise<{ deleted: boolean }> {
    const existing = await this.findWorkflow(id)
    if (existing.scheduleId !== undefined) await this.disarmSchedule(existing.scheduleId)
    this.stopInboxWatcher(existing.id)
    const runs = await this.runsTable()
    const prefix = runPrefix(existing.id)
    const keys: string[] = []
    for (const [key] of runs.entries()) if (key.startsWith(prefix)) keys.push(key)
    for (const key of keys) {
      try {
        await runs.delete(key)
      } catch {
        /* best effort */
      }
    }
    await (await this.workflowsTable()).delete(workflowKey(existing.id))
    return { deleted: true }
  }

  async setWorkflowEnabled(id: string, enabled: boolean): Promise<{ workflow: any }> {
    if (typeof enabled !== 'boolean') throw workflowsError('workflows/invalid-input', 'enabled must be a boolean')
    return this.updateWorkflow(id, { enabled })
  }

  // ── schedule delegation (dsh-schedule) ──────────────────────────────────────────────────────

  private async armSchedule(wf: Record<string, any>): Promise<string> {
    const svc = this.service('schedule')
    if (!svc || typeof svc.create !== 'function') throw workflowsError('workflows/schedule-unavailable', 'DSH schedule service is unavailable; cannot arm a schedule trigger')
    const target = wf.trigger.target ?? { kind: 'new_once', create: { agentPreset: this.cfg.scheduleSessionPreset ?? 'minimal' } }
    const request = {
      title: String(wf.name).slice(0, 80) || `workflow ${wf.id}`,
      prompt: `${SCHEDULE_PROMPT_PREFIX}${wf.id}`,
      timing: wf.trigger.timing,
      target,
    }
    let entry: any
    try {
      entry = await svc.create(request)
    } catch (error) {
      if (isWorkflowsError(error)) throw error
      const code = typeof (error as any)?.code === 'string' ? (error as any).code : 'workflows/schedule-failed'
      throw workflowsError('workflows/schedule-failed', `schedule trigger could not be armed: ${errorMessage(error)}`, { cause: code })
    }
    const scheduleId = entry?.record?.id ?? entry?.id
    if (typeof scheduleId !== 'string' || scheduleId === '') throw workflowsError('workflows/schedule-failed', 'schedule service returned no task identity')
    return scheduleId
  }

  private async disarmSchedule(scheduleId: string): Promise<void> {
    const svc = this.service('schedule')
    if (!svc || typeof svc.edit !== 'function') return
    try {
      await svc.edit({ id: scheduleId, action: 'delete' })
    } catch (error) {
      this.log('warn', `could not delete schedule task ${scheduleId}: ${errorMessage(error)}`)
    }
  }

  /**
   * Waterfall `agent/pre-step` listener: dsh-schedule delivers a user message with
   * `source.kind === 'schedule'` whose text carries our marker inside its `[SCHEDULE REMINDER]`
   * framing (`reminder_prompt_json: "[mychat-workflow-run] workflowId=<wf>"`, or the
   * `[SCHEDULE REMINDER BATCH]` `reminders_json` list). We start the workflow run(s) in the
   * background and reject the step so no LLM call happens for the marker turn. Reminders from
   * other producers (todo, companion) carry no marker and pass through untouched.
   */
  async onPreStep(payload: any, next: () => Promise<any>): Promise<any> {
    const decision = await next()
    try {
      if (!decision || decision.kind === 'reject') return decision
      const messages = Array.isArray(decision.messages) ? decision.messages : []
      for (const message of messages) {
        if (message?.role !== 'user' || message?.source?.kind !== 'schedule') continue
        const jobs = extractScheduledWorkflowRuns(extractText(message))
        if (jobs.length === 0) continue
        for (const job of jobs) void this.triggerScheduled(job.workflowId, job.scheduleId)
        return { kind: 'reject' }
      }
      return decision
    } catch (error) {
      this.log('warn', `pre-step schedule interception skipped: ${errorMessage(error)}`)
      return decision
    }
  }

  private async triggerScheduled(workflowId: string, scheduleId?: string): Promise<void> {
    try {
      const wf = await this.findWorkflow(workflowId)
      if (!wf.enabled) return
      await this.enqueueRun(wf, { kind: 'schedule', at: this.now(), ...(scheduleId !== undefined ? { payload: { scheduleId } } : {}) }, 0, [])
    } catch (error) {
      this.log('warn', `scheduled workflow ${workflowId} did not run: ${errorMessage(error)}`)
    }
  }

  // ── app events ──────────────────────────────────────────────────────────────────────────────

  /**
   * Publish an app event on the bus (also used by the Remote `emitEvent`). The same payload object
   * is handed to the `mychat/app-event` bus and dispatched once here; every listener path dedupes
   * by payload identity within DEDUPE_WINDOW_MS so a bus echo or a dot-name re-emit never
   * triggers a workflow twice.
   */
  async emitAppEvent(name: string, payload?: unknown): Promise<{ delivered: number; name: string }> {
    if (typeof name !== 'string' || name.trim() === '') throw workflowsError('workflows/invalid-input', 'event name must be a non-empty string')
    const clean = name.trim()
    const body = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : { value: payload }
    const ev = { name: clean, payload: body, at: new Date(this.now()).toISOString() }
    // Mark first so the bus / dot-name echo of this same payload object is deduped by the listeners.
    this.markSeen(clean, body)
    this.emit(APP_EVENT, ev)
    this.emit(clean, body)
    const delivered = await this.dispatchNow(clean, body)
    return { delivered, name: clean }
  }

  /** Cordis `mychat/app-event` listener. */
  async onAppEvent(ev: any): Promise<void> {
    try {
      if (!ev || typeof ev.name !== 'string' || ev.name === '') return
      await this.dispatchAppEvent(String(ev.name), ev.payload ?? {})
    } catch (error) {
      this.log('warn', `app-event ${String(ev?.name)} dispatch failed: ${errorMessage(error)}`)
    }
  }

  /** Cordis dot-name listener fallback (`ctx.on('task.completed', …)`); deduped against the bus. */
  async onDotEvent(name: string, payload: unknown): Promise<void> {
    try {
      if (!(EVENT_NAMES as readonly string[]).includes(name)) return
      await this.dispatchAppEvent(name, payload ?? {})
    } catch (error) {
      this.log('warn', `dot-event ${name} dispatch failed: ${errorMessage(error)}`)
    }
  }

  /** Record (payload identity, event name) as seen; false when it was already seen within the window. */
  private markSeen(name: string, payload: unknown): boolean {
    const identity = payload !== null && typeof payload === 'object' ? (payload as object) : null
    if (identity === null) return true
    let marks = this.recentBusPayloads.get(identity)
    if (marks === undefined) {
      marks = new Map()
      this.recentBusPayloads.set(identity, marks)
    }
    const seenAt = marks.get(name)
    const nowMs = Date.now()
    if (seenAt !== undefined && Math.abs(nowMs - seenAt) < DEDUPE_WINDOW_MS) return false
    marks.set(name, nowMs)
    return true
  }

  private async dispatchAppEvent(name: string, payload: unknown): Promise<number> {
    if (!this.markSeen(name, payload)) return 0
    return this.dispatchNow(name, payload)
  }

  private async dispatchNow(name: string, payload: unknown): Promise<number> {
    let list: any[] = []
    try {
      const table = await this.workflowsTable()
      for (const [, record] of table.entries()) if (record && typeof record === 'object') list.push(record)
    } catch (error) {
      this.log('warn', `event ${name}: workflows could not be listed: ${errorMessage(error)}`)
      return 0
    }
    let matched = 0
    for (const wf of list) {
      if (!wf || wf.enabled !== true) continue
      if (name === 'app.start' && wf.trigger?.kind === 'app-start') {
        matched += 1
        void this.enqueueRun(wf, { kind: 'app-start', at: this.now(), payload }, 0, []).catch(error => this.log('warn', `app-start workflow ${wf.id} failed to queue: ${errorMessage(error)}`))
        continue
      }
      if (wf.trigger?.kind === 'event' && eventMatches(wf.trigger, name, payload)) {
        matched += 1
        void this.enqueueRun(wf, { kind: 'event', at: this.now(), payload: { event: name, payload } }, 0, []).catch(error => this.log('warn', `event workflow ${wf.id} failed to queue: ${errorMessage(error)}`))
      }
    }
    return matched
  }

  /** Fire `app-start` workflows once per engine lifetime (called from Service.init). */
  async fireAppStart(): Promise<void> {
    if (this.appStartFired) return
    this.appStartFired = true
    try {
      const { workflows } = await this.listWorkflows()
      for (const wf of workflows) {
        if (wf.enabled === true && wf.trigger?.kind === 'app-start') {
          void this.enqueueRun(wf, { kind: 'app-start', at: this.now(), payload: { source: 'boot' } }, 0, []).catch(error => this.log('warn', `app-start workflow ${wf.id} failed to queue: ${errorMessage(error)}`))
        }
      }
      this.emit(APP_EVENT, { name: 'app.start', payload: { source: 'boot' }, at: new Date(this.now()).toISOString() })
    } catch (error) {
      this.log('warn', `fireAppStart skipped: ${errorMessage(error)}`)
    }
  }

  // ── inbox trigger (polling watcher under <dataRoot>/workflows/inbox/<dir>) ──────────────────

  private inboxDir(wf: Record<string, any>): string | null {
    const root = this.dataRoot()
    if (root === null) return null
    const rel = wf.trigger?.kind === 'inbox' && typeof wf.trigger.dir === 'string' && wf.trigger.dir !== '' ? wf.trigger.dir : `workflows/inbox/${wf.id}`
    if (!rel.startsWith('workflows/inbox/') || rel.includes('..')) return null
    return path.join(root, ...rel.split('/'))
  }

  startInboxWatcher(wf: Record<string, any>): void {
    this.stopInboxWatcher(wf.id)
    const dir = this.inboxDir(wf)
    if (dir === null) return
    try {
      mkdirSync(dir, { recursive: true })
    } catch {
      /* the poll below reports nothing while the directory is missing */
    }
    const seen = new Map<string, string>()
    this.inboxSeen.set(wf.id, seen)
    for (const entry of this.safeListDir(dir)) seen.set(entry.name, entry.signature) // existing files are the baseline, not new input
    const timer = setInterval(() => {
      void this.pollInbox(wf.id, dir)
    }, this.cfg.inboxPollMs)
    timer.unref?.()
    this.inboxTimers.set(wf.id, timer)
  }

  stopInboxWatcher(workflowId: string): void {
    const timer = this.inboxTimers.get(workflowId)
    if (timer !== undefined) clearInterval(timer)
    this.inboxTimers.delete(workflowId)
    this.inboxSeen.delete(workflowId)
  }

  /** Scan once (also used by tests and the Remote `pollInbox` helper). Returns how many files were new. */
  async pollInbox(workflowId: string, dirOverride?: string): Promise<number> {
    if (this.inboxBusy.has(workflowId)) return 0
    const seen = this.inboxSeen.get(workflowId)
    if (seen === undefined) return 0
    const wf = await this.findWorkflow(workflowId).catch(() => null)
    if (!wf || wf.enabled !== true || wf.trigger?.kind !== 'inbox') return 0
    const dir = dirOverride ?? this.inboxDir(wf)
    if (dir === null) return 0
    const entries = this.safeListDir(dir)
    const fresh: Array<{ name: string; signature: string }> = []
    for (const entry of entries) {
      if (seen.get(entry.name) !== entry.signature) fresh.push(entry)
    }
    for (const entry of entries) seen.set(entry.name, entry.signature)
    if (fresh.length === 0) return 0
    this.inboxBusy.add(workflowId)
    try {
      for (const entry of fresh) {
        const file = path.join(dir, entry.name)
        let content = ''
        try {
          const stat = statSync(file)
          if (!stat.isFile()) continue
          if (stat.size > LIMITS.maxInboxFileBytes) content = readFileSync(file).subarray(0, LIMITS.maxInboxFileBytes).toString('utf8')
          else content = readFileSync(file, 'utf8')
        } catch {
          continue
        }
        const payload = { file: entry.name, name: entry.name, path: wf.trigger.dir ?? `workflows/inbox/${wf.id}`, content: content.slice(0, LIMITS.maxInboxFileBytes) }
        void this.enqueueRun(wf, { kind: 'inbox', at: this.now(), payload }, 0, []).catch(error => this.log('warn', `inbox workflow ${wf.id} failed to queue: ${errorMessage(error)}`))
      }
    } finally {
      this.inboxBusy.delete(workflowId)
    }
    return fresh.length
  }

  private safeListDir(dir: string): Array<{ name: string; signature: string }> {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return []
    }
    const out: Array<{ name: string; signature: string }> = []
    for (const name of names.sort()) {
      try {
        const stat = statSync(path.join(dir, name))
        if (!stat.isFile()) continue
        out.push({ name, signature: `${stat.size}:${Math.trunc(stat.mtimeMs)}` })
      } catch {
        /* vanished between readdir and stat */
      }
    }
    return out
  }

  // ── global settings ─────────────────────────────────────────────────────────────────────────

  async getGlobal(): Promise<{ outboundDomains: string[]; eventNames: readonly string[]; features: Record<string, boolean> }> {
    const global = (await this.domain()).global
    const value: any = global.get() ?? {}
    return {
      outboundDomains: Array.isArray(value.outboundDomains) ? [...value.outboundDomains] : [],
      eventNames: [...EVENT_NAMES],
      features: { ...this.features },
    }
  }

  async setGlobal(patch: unknown): Promise<{ outboundDomains: string[]; features: Record<string, boolean> }> {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw workflowsError('workflows/invalid-input', 'patch must be an object')
    const global = (await this.domain()).global
    const current: any = global.get() ?? { schemaVersion: 1 }
    const next: any = { ...current, schemaVersion: 1 }
    if ((patch as any).outboundDomains !== undefined) next.outboundDomains = normalizeOutboundDomains((patch as any).outboundDomains)
    if ((patch as any).features !== undefined) {
      const f = (patch as any).features
      if (f === null || typeof f !== 'object' || Array.isArray(f)) throw workflowsError('workflows/invalid-input', 'features must be an object')
      for (const key of Object.keys(this.features)) {
        if (typeof f[key] === 'boolean') this.features[key] = f[key]
      }
    }
    if (!Array.isArray(next.outboundDomains)) next.outboundDomains = []
    await global.set(next)
    return { outboundDomains: [...next.outboundDomains], features: { ...this.features } }
  }

  // ── runs ────────────────────────────────────────────────────────────────────────────────────

  private async enqueueRun(wf: Record<string, any>, trigger: { kind: string; at: number; payload?: unknown }, depth: number, ancestors: string[]): Promise<any> {
    const runId = newRunId()
    const abort = new AbortController()
    const entry: PendingRun = { abort, workflowId: wf.id, state: 'queued' }
    this.pending.set(runId, entry)
    const prev = this.queues.get(wf.id) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const chained = prev.then(() => gate)
    this.queues.set(wf.id, chained)
    await prev.catch(() => {})
    try {
      if (abort.signal.aborted) {
        const run = {
          id: runId,
          workflowId: wf.id,
          trigger: cloneJson(trigger),
          status: 'cancelled',
          startedAt: this.now(),
          finishedAt: this.now(),
          steps: wf.steps.map((s: any) => ({ stepId: s.id, status: 'skipped' })),
        }
        await this.persistRun(wf, run)
        return cloneJson(run)
      }
      entry.state = 'running'
      return await this.executeRun(wf, runId, cloneJson(trigger), abort.signal, depth, ancestors)
    } finally {
      release()
      if (this.queues.get(wf.id) === chained) this.queues.delete(wf.id)
      this.pending.delete(runId)
    }
  }

  /** Public: run a workflow now (manual / api / ext). Awaits completion and returns the Run. */
  async runWorkflow(id: string, trigger?: unknown): Promise<any> {
    const wf = await this.findWorkflow(String(id ?? '').trim())
    const t = this.normalizeRunTrigger(trigger)
    return this.enqueueRun(wf, t, 0, [])
  }

  private normalizeRunTrigger(trigger: unknown): { kind: string; at: number; payload?: unknown } {
    if (typeof trigger === 'string' && trigger.trim() !== '') return { kind: trigger.trim().slice(0, 40), at: this.now() }
    if (trigger !== null && typeof trigger === 'object' && !Array.isArray(trigger)) {
      const t = trigger as Record<string, any>
      const kind = typeof t.kind === 'string' && t.kind.trim() !== '' ? t.kind.trim().slice(0, 40) : 'manual'
      const out: { kind: string; at: number; payload?: unknown } = { kind, at: this.now() }
      if (t.payload !== undefined) out.payload = cloneJson(t.payload)
      return out
    }
    return { kind: 'manual', at: this.now() }
  }

  async cancelRun(runId: string): Promise<{ cancelled: boolean }> {
    if (typeof runId !== 'string' || runId.trim() === '') throw workflowsError('workflows/invalid-input', 'runId must be a non-empty string')
    const entry = this.pending.get(runId.trim())
    if (entry === undefined) return { cancelled: false }
    entry.abort.abort('cancelled')
    return { cancelled: true }
  }

  async listRuns(workflowId: string, options?: unknown): Promise<{ runs: any[]; total: number }> {
    const id = typeof workflowId === 'string' && workflowId.trim() !== '' ? workflowId.trim() : ''
    const opts = options !== null && typeof options === 'object' ? (options as Record<string, any>) : {}
    const limit = Number.isFinite(opts.limit) ? Math.min(Math.max(Math.trunc(opts.limit), 1), 500) : 50
    const offset = Number.isFinite(opts.offset) ? Math.max(Math.trunc(opts.offset), 0) : 0
    const table = await this.runsTable()
    const list: any[] = []
    for (const [key, record] of table.entries()) {
      if (id !== '' && !key.startsWith(runPrefix(id)) && record?.workflowId !== id) continue
      if (opts.status !== undefined && record?.status !== opts.status) continue
      list.push(cloneJson(record))
    }
    list.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0) || String(b.id).localeCompare(String(a.id)))
    return { runs: list.slice(offset, offset + limit), total: list.length }
  }

  async getRun(runId: string): Promise<{ run: any | null }> {
    if (typeof runId !== 'string' || runId.trim() === '') throw workflowsError('workflows/invalid-input', 'runId must be a non-empty string')
    const id = runId.trim()
    const table = await this.runsTable()
    for (const [, record] of table.entries()) if (record?.id === id) return { run: cloneJson(record) }
    return { run: null }
  }

  async clearRuns(workflowId: string): Promise<{ cleared: number }> {
    if (typeof workflowId !== 'string' || workflowId.trim() === '') throw workflowsError('workflows/invalid-input', 'workflowId must be a non-empty string')
    const id = workflowId.trim()
    const table = await this.runsTable()
    const prefix = runPrefix(id)
    let cleared = 0
    for (const [key, record] of [...table.entries()]) {
      if (key.startsWith(prefix) || record?.workflowId === id) {
        try {
          await table.delete(key)
          cleared += 1
        } catch {
          /* best effort */
        }
      }
    }
    return { cleared }
  }

  private async persistRun(wf: Record<string, any>, run: any): Promise<void> {
    try {
      const runs = await this.runsTable()
      await runs.put(runKey(wf.id, run.id), run)
      // Rolling window: keep only the newest `maxRunsPerWorkflow` runs of this workflow.
      const mine: Array<{ key: string; startedAt: number; runId: string }> = []
      const prefix = runPrefix(wf.id)
      for (const [key, record] of runs.entries()) {
        if (key.startsWith(prefix)) mine.push({ key, startedAt: Number(record?.startedAt) || 0, runId: String(record?.id ?? '') })
      }
      if (mine.length > this.cfg.maxRunsPerWorkflow) {
        mine.sort((a, b) => a.startedAt - b.startedAt || a.runId.localeCompare(b.runId))
        for (const stale of mine.slice(0, mine.length - this.cfg.maxRunsPerWorkflow)) {
          try {
            await runs.delete(stale.key)
          } catch {
            /* best effort */
          }
        }
      }
    } catch (error) {
      this.log('warn', `run ${run.id} could not be persisted: ${errorMessage(error)}`)
    }
    try {
      const table = await this.workflowsTable()
      const current = table.get(workflowKey(wf.id))
      if (current !== undefined) {
        const next = { ...current, lastRun: summarizeRun(run) }
        await table.put(workflowKey(wf.id), next)
      }
    } catch (error) {
      this.log('warn', `workflow ${wf.id} lastRun could not be saved: ${errorMessage(error)}`)
    }
  }

  private async executeRun(wf: Record<string, any>, runId: string, trigger: { kind: string; at: number; payload?: unknown }, runSignal: AbortSignal, depth: number, ancestors: string[]): Promise<any> {
    const startedAt = this.now()
    const stepsState: any[] = wf.steps.map((s: any) => ({ stepId: s.id, status: 'pending' }))
    const scopeSteps: Record<string, { output?: string; status: string; refs?: Record<string, unknown> }> = {}
    const run: any = {
      id: runId,
      workflowId: wf.id,
      workflowName: wf.name,
      trigger: cloneJson(trigger),
      status: 'running',
      startedAt,
      steps: stepsState,
    }
    let anyFailed = false
    let cancelled = false
    for (let index = 0; index < wf.steps.length; index += 1) {
      const step = wf.steps[index]
      const state = stepsState[index]
      if (runSignal.aborted) {
        cancelled = true
        break
      }
      let atoms: WhenAtom[] = []
      try {
        atoms = parseWhen(step.when ?? '')
      } catch (error) {
        state.status = 'failed'
        state.error = errorMessage(error)
        anyFailed = true
        if (step.continueOnError !== true) break
        continue
      }
      const scope = buildScope({ workflow: wf, trigger: run.trigger, steps: scopeSteps, now: new Date(this.now()) })
      let shouldRun = true
      try {
        shouldRun = evaluateWhenAtoms(atoms, scope)
      } catch (error) {
        state.status = 'failed'
        state.error = errorMessage(error)
        anyFailed = true
        if (step.continueOnError !== true) break
        continue
      }
      if (!shouldRun) {
        state.status = 'skipped'
        scopeSteps[step.id] = { status: 'skipped', output: '' }
        continue
      }
      state.status = 'running'
      state.startedAt = this.now()
      const timeoutMs = this.stepTimeoutMs(step)
      const controller = new AbortController()
      const onRunAbort = () => controller.abort(runSignal.reason ?? 'cancelled')
      runSignal.addEventListener('abort', onRunAbort, { once: true })
      const timer = setTimeout(() => controller.abort(new Error(`step timed out after ${timeoutMs} ms`)), timeoutMs)
      // NOTE: deliberately not unref()'d — the timeout must fire even when nothing else holds the event loop.
      const env: StepEnv = { workflow: wf, run, scopeSteps, signal: controller.signal, runSignal, depth, ancestors, scope }
      try {
        const result = await this.executeStep(step, env)
        state.status = 'succeeded'
        state.output = truncateText(typeof result.output === 'string' ? result.output : JSON.stringify(result.output ?? ''), LIMITS.maxOutputChars)
        if (result.refs !== undefined) state.refs = result.refs
        if (typeof result.sessionId === 'string' && result.sessionId !== '') state.sessionId = result.sessionId
        scopeSteps[step.id] = { status: 'succeeded', output: state.output, refs: result.refs ?? {}, ...(typeof result.sessionId === 'string' ? { sessionId: result.sessionId } : {}) } as any
      } catch (error) {
        if (runSignal.aborted || controller.signal.aborted) {
          if (runSignal.aborted) {
            state.status = 'skipped'
            scopeSteps[step.id] = { status: 'skipped', output: '' }
            cancelled = true
          } else {
            state.status = 'failed'
            const reason = controller.signal.reason
            state.error = reason instanceof Error ? reason.message : 'step timed out'
            anyFailed = true
          }
        } else {
          state.status = 'failed'
          state.error = errorMessage(error)
          anyFailed = true
        }
        scopeSteps[step.id] = { status: state.status, output: state.output ?? '', ...(state.error !== undefined ? { error: state.error } : {}), refs: state.refs ?? {} }
        if (!cancelled && step.continueOnError !== true) {
          break
        }
      } finally {
        clearTimeout(timer)
        runSignal.removeEventListener('abort', onRunAbort)
        state.finishedAt = this.now()
      }
    }
    for (const state of stepsState) {
      if (state.status === 'pending') state.status = 'skipped'
      if (state.status === 'running') {
        state.status = cancelled ? 'skipped' : 'failed'
        state.finishedAt = this.now()
      }
    }
    const finishedAt = this.now()
    run.finishedAt = finishedAt
    run.status = cancelled ? 'cancelled' : anyFailed ? 'failed' : 'succeeded'
    await this.persistRun(wf, run)
    this.emit('workflows/run-finished', { runId: run.id, workflowId: wf.id, status: run.status })
    return cloneJson(run)
  }

  private stepTimeoutMs(step: Record<string, any>): number {
    if (step.type === 'agent.prompt') {
      const configured = Number.isFinite(step.config?.timeoutMs) ? Math.trunc(step.config.timeoutMs) : 1_800_000
      return Math.min(Math.max(configured, 1000), 1_800_000)
    }
    if (step.type === 'delay') {
      const seconds = Number.isFinite(step.config?.seconds) ? step.config.seconds : LIMITS.maxDelaySeconds
      return Math.min(Math.ceil(seconds * 1000) + 30_000, 3_700_000)
    }
    if (step.type === 'http.request' && Number.isFinite(step.config?.timeoutMs)) return Math.max(1000, Math.trunc(step.config.timeoutMs) + 5000)
    return this.cfg.stepTimeoutMs
  }

  // ── step executors ──────────────────────────────────────────────────────────────────────────

  private async executeStep(step: Record<string, any>, env: StepEnv): Promise<{ output: string; refs?: Record<string, unknown>; sessionId?: string }> {
    const scope = env.scope ?? buildScope({ workflow: env.workflow, trigger: env.run.trigger, steps: env.scopeSteps, now: new Date(this.now()) })
    const config = step.config ?? {}
    switch (step.type) {
      case 'notify':
        return this.stepNotify(step, config, scope, env)
      case 'llm.transform':
        return this.stepLlmTransform(step, config, scope, env)
      case 'agent.prompt':
        return this.stepAgentPrompt(step, config, scope, env)
      case 'tool.call':
        return this.stepToolCall(step, config, scope, env)
      case 'notes.create':
        return this.stepNotesCreate(config, scope)
      case 'notes.append':
        return this.stepNotesAppend(config, scope)
      case 'todo.add':
        return this.stepTodoAdd(config, scope)
      case 'todo.complete':
        return this.stepTodoComplete(config, scope)
      case 'http.request':
        this.requireFeature('httpRequest', step)
        return this.stepHttpRequest(config, scope, env)
      case 'script.run':
        this.requireFeature('scriptRun', step)
        return this.stepScriptRun(step, config, scope, env)
      case 'delay':
        this.requireFeature('delay', step)
        return this.stepDelay(config, scope, env)
      case 'rss.digest':
        this.requireFeature('rssDigest', step)
        return this.stepRssDigest(config, scope, env)
      case 'run.workflow':
        this.requireFeature('runWorkflow', step)
        return this.stepRunWorkflow(config, scope, env)
      default:
        throw workflowsError('workflows/step-failed', `unsupported step type ${JSON.stringify(step.type)}`)
    }
  }

  private requireFeature(feature: string, step: Record<string, any>): void {
    if (this.features[feature] !== true) throw workflowsError('workflows/step-disabled', `step type ${step.type} is disabled by the workflows feature switch (${feature})`)
  }

  private async stepNotify(step: Record<string, any>, config: any, scope: any, _env: StepEnv) {
    const title = renderTemplate(config.title ?? '', scope).slice(0, 500)
    const body = renderTemplate(config.body ?? '', scope).slice(0, 4000)
    const payload = { title, body, workflowId: _env.workflow.id, workflowName: _env.workflow.name, runId: _env.run.id, stepId: step.id, at: new Date(this.now()).toISOString() }
    this.emit('mychat/notify', payload)
    try {
      const host = this.service('mychatHost')
      if (host && typeof host.notify === 'function') host.notify('mychat.notify', payload)
    } catch {
      /* the host pipe is optional in unit tests */
    }
    return { output: body !== '' ? (title !== '' ? `${title} — ${body}` : body) : title, refs: { title, body, notified: true } }
  }

  private async collectAssistantText(options: { provider: string; model: string; maxTokens?: number; prompt: string; input?: string; purpose: string }): Promise<{ text: string; usage?: unknown; provider: string; model: string }> {
    const llm = this.service('llm')
    if (!llm || typeof llm.prepareCall !== 'function') throw workflowsError('workflows/step-failed', 'DSH llm service is unavailable')
    let call: any
    try {
      call = await llm.prepareCall({ provider: options.provider, model: options.model, maxTokens: options.maxTokens ?? 4096 })
    } catch (error) {
      throw workflowsError('workflows/step-failed', `model ${options.provider}/${options.model} is unavailable: ${errorMessage(error)}`)
    }
    const userText = options.input !== undefined && options.input !== '' ? options.input : options.prompt
    const messages = [createUserMessage({ content: [{ type: 'text', text: userText }], source: { kind: 'mychat-workflows' } })]
    const streamOptions: Record<string, unknown> = {
      ...call.config,
      messages,
      purpose: options.purpose,
    }
    if (options.input !== undefined && options.input !== '' && options.prompt !== '') streamOptions.system = options.prompt
    const assembler = new BlockAssembler()
    try {
      for await (const entry of call.stream(streamOptions)) assembler.push(entry)
    } catch (error) {
      throw workflowsError('workflows/step-failed', `model call failed: ${errorMessage(error)}`)
    }
    const finish = (assembler as any).finish as { kind?: string; failure?: { message?: string } }
    if (finish.kind === 'error' || finish.kind === 'aborted') throw workflowsError('workflows/step-failed', `model call failed: ${finish.failure?.message ?? finish.kind}`)
    const blocks = assembler.blocks() as Array<{ type?: string; text?: string }>
    const text = blocks
      .filter(block => block.type === 'text' && typeof block.text === 'string')
      .map(block => block.text as string)
      .join('')
    const usage = (assembler as any).usage
    return { text, ...(usage !== undefined ? { usage } : {}), provider: options.provider, model: options.model }
  }

  private async stepLlmTransform(step: Record<string, any>, config: any, scope: any, env: StepEnv) {
    const prompt = renderTemplate(config.prompt, scope)
    const input = config.input !== undefined ? renderTemplate(config.input, scope) : undefined
    let target: { provider: string; model: string } | null = null
    if (typeof config.provider === 'string' && config.provider !== '' && typeof config.model === 'string' && config.model !== '') {
      target = { provider: config.provider, model: config.model }
    } else if (typeof config.provider === 'string' && config.provider.includes('/') && config.model === undefined) {
      const [provider, ...rest] = config.provider.split('/')
      if (provider && rest.length > 0) target = { provider, model: rest.join('/') }
    } else if (typeof config.model === 'string' && config.model.includes('/') && config.provider === undefined) {
      const [provider, ...rest] = config.model.split('/')
      if (provider && rest.length > 0) target = { provider, model: rest.join('/') }
    }
    if (target === null) target = this.primaryModelTarget()
    if (target === null) throw workflowsError('workflows/step-failed', 'llm.transform: no provider/model configured and no default model is set in mychat_models.defaults')
    const result = await raceAbort(this.collectAssistantText({ provider: target.provider, model: target.model, maxTokens: config.maxTokens ?? 4096, prompt, input, purpose: 'mychat-workflow-llm-transform' }), env.signal)
    if (env.signal.aborted) throw abortError()
    return { output: result.text, refs: { provider: result.provider, model: result.model, ...(result.usage !== undefined ? { usage: result.usage } : {}) } }
  }

  private async stepAgentPrompt(step: Record<string, any>, config: any, scope: any, env: StepEnv) {
    const sc = this.service('sessionController')
    if (!sc || typeof sc.create !== 'function' || typeof sc.prompt !== 'function' || typeof sc.wait !== 'function') {
      throw workflowsError('workflows/step-failed', 'agent.prompt: DSH sessionController service is unavailable')
    }
    const prompt = renderTemplate(config.prompt, scope)
    let sessionId: string | undefined
    if (config.target === 'reuse') {
      sessionId = renderTemplate(config.sessionId ?? '', scope).trim()
      if (sessionId === '') throw workflowsError('workflows/step-failed', 'agent.prompt: target "reuse" requires sessionId')
    } else {
      const created = await sc.create({ agentPreset: config.preset ?? 'mychat-work' })
      sessionId = typeof created?.sessionId === 'string' ? created.sessionId : typeof created?.id === 'string' ? created.id : undefined
      if (sessionId === undefined || sessionId === '') throw workflowsError('workflows/step-failed', 'agent.prompt: session/create returned no sessionId')
    }
    const warnings: string[] = []
    if (config.model !== undefined) {
      let provider: string | undefined
      let model: string | undefined
      if (typeof config.model === 'string') {
        const slash = config.model.indexOf('/')
        if (slash > 0) {
          provider = config.model.slice(0, slash)
          model = config.model.slice(slash + 1)
        }
      } else if (config.model && typeof config.model === 'object') {
        provider = config.model.provider
        model = config.model.model
      }
      if (provider && model && typeof sc.selectModel === 'function') {
        try {
          await sc.selectModel({ sessionId, provider, model })
        } catch (error) {
          warnings.push(`selectModel failed: ${errorMessage(error)}`)
        }
      }
    }
    if (config.tools && typeof config.tools === 'object') {
      try {
        const agents = this.service('agents')
        const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
        const scopedTools = agent?.ctx?.tools
        if (scopedTools && typeof scopedTools.restrict === 'function') {
          const filter: Record<string, string[]> = {}
          if (Array.isArray(config.tools.allow)) filter.allow = config.tools.allow
          if (Array.isArray(config.tools.deny)) filter.deny = config.tools.deny
          if (filter.allow !== undefined || filter.deny !== undefined) scopedTools.restrict(filter)
        } else warnings.push('tools allow/deny not applied (agent scope unavailable)')
      } catch (error) {
        warnings.push(`tools allow/deny not applied: ${errorMessage(error)}`)
      }
    }
    const requestId = `${env.run.id}-${step.id}`.slice(0, 120)
    let beforeSeq = -1
    try {
      const before = await sc.wait({ sessionId, timeoutMs: 50, afterSeq: -1, maxMessages: 1 })
      const cursor = Number(before?.state?.cursor)
      if (Number.isFinite(cursor)) beforeSeq = cursor
    } catch {
      /* a fresh session may have nothing to wait for; afterSeq -1 still returns its newest assistant message */
    }
    const promptSignal = env.signal
    try {
      await sc.prompt({ sessionId, requestId, mode: 'queue', content: [{ type: 'text', text: prompt }] }, promptSignal)
    } catch (error) {
      if (promptSignal.aborted) throw abortError()
      throw workflowsError('workflows/step-failed', `agent.prompt: prompt rejected: ${errorMessage(error)}`)
    }
    let assistantText = ''
    let sawIdle = false
    const deadline = Date.now() + 1_800_000
    while (Date.now() < deadline) {
      if (promptSignal.aborted) {
        try {
          if (typeof sc.cancel === 'function') await sc.cancel({ sessionId })
        } catch {
          /* best effort */
        }
        throw abortError()
      }
      let waited: any
      try {
        waited = await sc.wait({ sessionId, timeoutMs: 2000, afterSeq: beforeSeq, maxMessages: 200 }, promptSignal)
      } catch (error) {
        if (promptSignal.aborted) {
          try {
            if (typeof sc.cancel === 'function') await sc.cancel({ sessionId })
          } catch {
            /* best effort */
          }
          throw abortError()
        }
        if (String((error as any)?.code ?? '').includes('wait-timeout')) continue
        throw workflowsError('workflows/step-failed', `agent.prompt: session wait failed: ${errorMessage(error)}`)
      }
      const records = Array.isArray(waited?.output?.records) ? waited.output.records : []
      // records are newest-first: the first assistant/message carrying text is the newest answer
      for (const record of records) {
        const ev = record?.event
        if (ev?.type !== 'assistant/message') continue
        const text = extractAssistantText(ev.data)
        if (text !== '') {
          assistantText = text
          break
        }
      }
      if (assistantText !== '') break
      if (waited?.reason === 'idle' || waited?.reason === 'input-required') {
        sawIdle = true
        break
      }
    }
    if (assistantText === '' && !sawIdle) throw workflowsError('workflows/step-failed', 'agent.prompt: timed out waiting for the assistant message')
    return { output: assistantText, sessionId, refs: { sessionId, ...(warnings.length > 0 ? { warnings } : {}) } }
  }

  private async stepToolCall(step: Record<string, any>, config: any, scope: any, env: StepEnv) {
    const renderedArgs = renderDeep(config.args ?? {}, scope)
    const result = await this.callTool(config.tool, renderedArgs, env.signal)
    return { output: result, refs: { tool: config.tool } }
  }

  /** Deterministic in-process call of a registered kernel tool (`ctx.tools.get(name).execute(args, exec)`). */
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    if (typeof name !== 'string' || name.trim() === '') throw workflowsError('workflows/step-failed', 'tool.call: tool name is required')
    const tools = this.service('tools')
    if (!tools || typeof tools.get !== 'function') throw workflowsError('workflows/step-failed', 'tool.call: DSH tools service is unavailable')
    let entry: any
    try {
      entry = tools.get(name)
    } catch (error) {
      throw workflowsError('workflows/step-failed', `tool.call: tool registry unavailable: ${errorMessage(error)}`)
    }
    if (entry === undefined || entry === null) throw workflowsError('workflows/step-failed', `tool.call: tool "${name}" is not registered`)
    const execute = entry.execute ?? entry.definition?.execute ?? entry.tool?.execute
    if (typeof execute !== 'function') throw workflowsError('workflows/step-failed', `tool.call: tool "${name}" is not executable here`)
    const exec: Record<string, unknown> = { name, arguments: args, signal: signal ?? new AbortController().signal, callId: `wf-${Date.now().toString(36)}` }
    let value: unknown
    try {
      value = await execute.call(entry, args, exec)
    } catch (error) {
      throw workflowsError('workflows/step-failed', `tool.call ${name} failed: ${errorMessage(error)}`)
    }
    if (typeof value === 'string') return value
    if (value !== null && typeof value === 'object' && Array.isArray((value as any).content)) {
      const text = (value as any).content
        .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
        .map((part: any) => part.text as string)
        .join('\n')
      if (text !== '') return text
    }
    try {
      return JSON.stringify(value ?? null)
    } catch {
      return String(value)
    }
  }

  private async stepNotesCreate(config: any, scope: any) {
    const notes = this.service('notes')
    const fn = notes && (typeof notes.createNote === 'function' ? notes.createNote : typeof notes.create === 'function' ? notes.create : undefined)
    if (fn === undefined) throw workflowsError('workflows/step-failed', 'notes.create: kernel-notes service is unavailable')
    const input: Record<string, unknown> = { title: renderTemplate(config.title ?? '', scope), content: renderTemplate(config.content ?? '', scope) }
    if (typeof config.folder === 'string' && config.folder.trim() !== '') input.folder = renderTemplate(config.folder, scope)
    let result: any
    try {
      result = await fn.call(notes, input)
    } catch (error) {
      throw workflowsError('workflows/step-failed', `notes.create failed: ${errorMessage(error)}`)
    }
    const note = result?.note ?? result
    const noteId = typeof note?.id === 'string' ? note.id : ''
    return { output: noteId !== '' ? noteId : String(note?.title ?? input.title ?? ''), refs: { noteId, title: note?.title ?? input.title ?? '' } }
  }

  private async stepNotesAppend(config: any, scope: any) {
    const notes = this.service('notes')
    const fn = notes && (typeof notes.appendNote === 'function' ? notes.appendNote : typeof notes.append === 'function' ? notes.append : undefined)
    if (fn === undefined) throw workflowsError('workflows/step-failed', 'notes.append: kernel-notes service is unavailable')
    const content = renderTemplate(config.content ?? '', scope)
    const noteId = typeof config.noteId === 'string' && config.noteId !== '' ? renderTemplate(config.noteId, scope).trim() : ''
    const title = typeof config.title === 'string' && config.title !== '' ? renderTemplate(config.title, scope).trim() : ''
    const target = noteId !== '' ? noteId : title
    if (target === '') throw workflowsError('workflows/step-failed', 'notes.append: noteId or title is required')
    const options: Record<string, unknown> = { create: true, title: title !== '' ? title : target }
    if (typeof config.folder === 'string' && config.folder.trim() !== '') options.folder = renderTemplate(config.folder, scope)
    let result: any
    try {
      result = await fn.call(notes, target, content, options)
    } catch (error) {
      throw workflowsError('workflows/step-failed', `notes.append failed: ${errorMessage(error)}`)
    }
    const note = result?.note ?? result
    const resolvedId = typeof note?.id === 'string' ? note.id : target
    return { output: resolvedId, refs: { noteId: resolvedId, created: result?.created === true } }
  }

  private async stepTodoAdd(config: any, scope: any) {
    const todo = this.service('todo')
    const fn = todo && (typeof todo.addTask === 'function' ? todo.addTask : typeof todo.createTask === 'function' ? todo.createTask : typeof todo.create === 'function' ? todo.create : undefined)
    if (fn === undefined) throw workflowsError('workflows/step-failed', 'todo.add: kernel-todo service is unavailable')
    const input: Record<string, unknown> = { title: renderTemplate(config.title ?? '', scope) }
    if (config.notesMd !== undefined) input.notesMd = renderTemplate(config.notesMd, scope)
    if (config.dueAt !== undefined) input.dueAt = renderTemplate(config.dueAt, scope)
    if (config.priority !== undefined) input.priority = config.priority
    if (config.projectId !== undefined) input.projectId = renderTemplate(config.projectId, scope)
    if (Array.isArray(config.tags)) input.tags = config.tags.map((tag: string) => renderTemplate(tag, scope))
    let result: any
    try {
      result = await fn.call(todo, input)
    } catch (error) {
      throw workflowsError('workflows/step-failed', `todo.add failed: ${errorMessage(error)}`)
    }
    const task = result?.task ?? result
    const taskId = typeof task?.id === 'string' ? task.id : ''
    return { output: taskId !== '' ? taskId : String(task?.title ?? input.title ?? ''), refs: { taskId, title: task?.title ?? input.title ?? '' } }
  }

  private async stepTodoComplete(config: any, scope: any) {
    const todo = this.service('todo')
    const fn = todo && (typeof todo.completeTask === 'function' ? todo.completeTask : typeof todo.complete === 'function' ? todo.complete : undefined)
    if (fn === undefined) throw workflowsError('workflows/step-failed', 'todo.complete: kernel-todo service is unavailable')
    let taskId = typeof config.taskId === 'string' && config.taskId !== '' ? renderTemplate(config.taskId, scope).trim() : ''
    const title = typeof config.title === 'string' && config.title !== '' ? renderTemplate(config.title, scope).trim() : ''
    if (taskId === '' && title !== '') {
      // Resolve by exact (case-insensitive) title through todo.list() when available.
      if (typeof todo.list === 'function') {
        try {
          const listed = await todo.list({ includeCompleted: true, limit: 1000, query: title })
          const tasks: any[] = Array.isArray(listed?.tasks) ? listed.tasks : Array.isArray(listed) ? listed : []
          const hit = tasks.find((t: any) => typeof t?.title === 'string' && t.title.trim().toLowerCase() === title.toLowerCase() && t.status !== 'done' && t.status !== 'cancelled')
          if (hit?.id !== undefined) taskId = String(hit.id)
        } catch {
          /* fall through to the explicit error */
        }
      }
      if (taskId === '') throw workflowsError('workflows/step-failed', `todo.complete: no open task titled ${JSON.stringify(title)}`)
    }
    if (taskId === '') throw workflowsError('workflows/step-failed', 'todo.complete: taskId or title is required')
    let result: any
    try {
      result = await fn.call(todo, taskId)
    } catch (error) {
      throw workflowsError('workflows/step-failed', `todo.complete failed: ${errorMessage(error)}`)
    }
    const task = result?.task ?? result
    const nextTask = result?.nextTask ?? null
    return { output: String(task?.id ?? taskId), refs: { taskId: String(task?.id ?? taskId), status: String(task?.status ?? 'done'), nextTaskId: nextTask?.id !== undefined ? String(nextTask.id) : null } }
  }

  private async stepHttpRequest(config: any, scope: any, env: StepEnv) {
    const urlText = renderTemplate(config.url, scope)
    const global = await this.getGlobal()
    const url = checkOutboundUrl(urlText, global.outboundDomains)
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries(config.headers ?? {})) headers[key] = renderTemplate(String(value), scope)
    const method = config.method ?? 'GET'
    const body = config.body !== undefined && method !== 'GET' && method !== 'HEAD' ? renderTemplate(config.body, scope) : undefined
    const fetchImpl = this.cfg.fetchImpl ?? (globalThis as any).fetch
    if (typeof fetchImpl !== 'function') throw workflowsError('workflows/step-failed', 'http.request: fetch is unavailable')
    const timeoutMs = Number.isFinite(config.timeoutMs) ? Math.trunc(config.timeoutMs) : 30_000
    const controller = new AbortController()
    const onAbort = () => controller.abort(abortError())
    env.signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(new Error(`http.request timed out after ${timeoutMs} ms`)), timeoutMs)
    timer.unref?.()
    try {
      const response = await fetchImpl(url.toString(), { method, headers, ...(body !== undefined ? { body } : {}), signal: controller.signal, redirect: 'manual' })
      const status = Number(response.status)
      const text = await readCapped(response, LIMITS.maxHttpResponseBytes)
      const outHeaders: Record<string, string> = {}
      try {
        response.headers?.forEach?.((value: string, key: string) => {
          outHeaders[key] = value
        })
      } catch {
        /* opaque headers */
      }
      return { output: text, refs: { status, ok: status >= 200 && status < 300, url: url.toString(), bytes: Buffer.byteLength(text, 'utf8'), headers: outHeaders } }
    } catch (error) {
      if (env.signal.aborted) throw abortError()
      if (isWorkflowsError(error)) throw error
      throw workflowsError('workflows/step-failed', `http.request failed: ${errorMessage(error)}`)
    } finally {
      clearTimeout(timer)
      env.signal.removeEventListener('abort', onAbort)
    }
  }

  private async stepScriptRun(step: Record<string, any>, config: any, scope: any, env: StepEnv) {
    const scripts = this.service('scripts')
    if (!scripts || typeof scripts.runWorkflowStep !== 'function') throw workflowsError('workflows/step-failed', 'script.run: kernel-scripts service is unavailable')
    const input = config.input !== undefined ? renderTemplate(config.input, scope) : ''
    let result: any
    try {
      result = await scripts.runWorkflowStep(config.scriptId, input, { vars: scope.vars ?? {}, workflowId: env.workflow.id, runId: env.run.id, stepId: step.id, trigger: env.run.trigger })
    } catch (error) {
      throw workflowsError('workflows/step-failed', `script.run failed: ${errorMessage(error)}`)
    }
    if (result === null || typeof result !== 'object') throw workflowsError('workflows/step-failed', 'script.run: scripts service returned no result')
    if (result.ok !== true) throw workflowsError('workflows/step-failed', `script.run ${config.scriptId} failed: ${String(result.error ?? 'unknown error')}`)
    const output = typeof result.output === 'string' ? result.output : String(result.output ?? '')
    if (Buffer.byteLength(output, 'utf8') > 65536) throw workflowsError('workflows/step-failed', 'script.run: output exceeds the 64KB limit')
    return { output, refs: { scriptId: config.scriptId, ...(typeof result.runId === 'string' ? { scriptRunId: result.runId } : {}) } }
  }

  private async stepDelay(config: any, scope: any, env: StepEnv) {
    let ms: number
    if (config.seconds !== undefined) {
      ms = Math.round(Number(config.seconds) * 1000)
    } else {
      const until = renderTemplate(config.until, scope).trim()
      const target = Date.parse(until)
      if (!Number.isFinite(target)) throw workflowsError('workflows/step-failed', `delay: cannot parse until ${JSON.stringify(until)}`)
      ms = Math.max(0, target - this.now())
      if (ms > LIMITS.maxDelaySeconds * 1000) ms = LIMITS.maxDelaySeconds * 1000
    }
    if (!Number.isFinite(ms) || ms < 0) throw workflowsError('workflows/step-failed', 'delay: invalid duration')
    await sleep(ms, env.signal)
    return { output: `delayed ${ms}ms`, refs: { ms } }
  }

  private async stepRssDigest(config: any, scope: any, env: StepEnv) {
    const rss = this.service('rss')
    const fn = rss && (typeof rss.digest === 'function' ? rss.digest : typeof rss.generateDigest === 'function' ? rss.generateDigest : typeof rss.buildDigest === 'function' ? rss.buildDigest : undefined)
    if (fn === undefined) throw workflowsError('workflows/step-failed', 'rss.digest: kernel-rss service is unavailable')
    const options: Record<string, unknown> = {}
    if (Array.isArray(config.feedIds)) options.feedIds = config.feedIds.map((id: string) => renderTemplate(id, scope))
    if (config.sinceHours !== undefined) options.sinceHours = config.sinceHours
    if (config.markdown === true) options.markdown = true
    let result: any
    try {
      result = await fn.call(rss, options)
    } catch (error) {
      if (env.signal.aborted) throw abortError()
      throw workflowsError('workflows/step-failed', `rss.digest failed: ${errorMessage(error)}`)
    }
    const markdown = typeof result === 'string' ? result : typeof result?.markdown === 'string' ? result.markdown : ''
    return { output: markdown, refs: { ...(result?.digest?.id !== undefined ? { digestId: String(result.digest.id) } : {}), length: markdown.length } }
  }

  private async stepRunWorkflow(config: any, scope: any, env: StepEnv) {
    const childId = renderTemplate(config.workflowId, scope).trim()
    if (childId === '') throw workflowsError('workflows/step-failed', 'run.workflow: workflowId is required')
    if (childId === env.workflow.id || env.ancestors.includes(childId)) throw workflowsError('workflows/cycle', `run.workflow: cycle detected (${[...env.ancestors, env.workflow.id, childId].join(' -> ')})`)
    if (env.depth + 1 > LIMITS.maxRunDepth) throw workflowsError('workflows/depth-exceeded', `run.workflow: nesting depth exceeds ${LIMITS.maxRunDepth}`)
    const child = await this.findWorkflow(childId)
    const childRun = await this.enqueueRun(child, { kind: 'workflow', at: this.now(), payload: { parentWorkflowId: env.workflow.id, parentRunId: env.run.id } }, env.depth + 1, [...env.ancestors, env.workflow.id])
    const lastOutput = [...(childRun.steps ?? [])].reverse().map((s: any) => s.output).find((v: any) => typeof v === 'string' && v !== '') ?? ''
    if (childRun.status !== 'succeeded') throw workflowsError('workflows/step-failed', `run.workflow ${childId} finished with status ${childRun.status}`)
    return { output: lastOutput, refs: { workflowId: childId, runId: childRun.id, status: childRun.status } }
  }

  // ── teardown ────────────────────────────────────────────────────────────────────────────────

  dispose(): void {
    this.disposed = true
    for (const id of [...this.inboxTimers.keys()]) this.stopInboxWatcher(id)
    for (const [, entry] of this.pending) {
      try {
        entry.abort.abort('disposed')
      } catch {
        /* ignore */
      }
    }
  }
}

function extractText(message: any): string {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('')
}

const MARKER_RE = /\[mychat-workflow-run\] workflowId=([a-z0-9][a-z0-9-]{0,63})/g

/**
 * Extract `{workflowId, scheduleId?}` jobs from one dsh-schedule reminder text. Handles both the
 * single-reminder framing (`[SCHEDULE REMINDER]` / `reminder_prompt_json`) and the recurring batch
 * framing (`[SCHEDULE REMINDER BATCH]` / `reminders_json`). Returns [] when the text carries no
 * my-chat workflow marker (other schedule producers pass through).
 */
export function extractScheduledWorkflowRuns(text: string): Array<{ workflowId: string; scheduleId?: string }> {
  const raw = typeof text === 'string' ? text : ''
  if (!raw.includes(SCHEDULE_PROMPT_PREFIX)) return []
  const jobs: Array<{ workflowId: string; scheduleId?: string }> = []
  // batch framing: reminders_json: [{schedule_id, occurrence_at, reminder_prompt}]
  const batchMatch = /^reminders_json:\s*(\[.*\])\s*$/m.exec(raw)
  if (batchMatch !== null) {
    try {
      const list = JSON.parse(batchMatch[1]!)
      if (Array.isArray(list)) {
        for (const item of list) {
          if (!item || typeof item.reminder_prompt !== 'string') continue
          const m = new RegExp(MARKER_RE.source).exec(item.reminder_prompt)
          if (m !== null) jobs.push({ workflowId: m[1]!, ...(typeof item.schedule_id === 'string' ? { scheduleId: item.schedule_id } : {}) })
        }
        if (jobs.length > 0) return jobs
      }
    } catch {
      /* fall through to the generic scan */
    }
  }
  const singleSchedule = /^schedule_id_json:\s*"([^"]+)"/m.exec(raw)
  const scheduleId = singleSchedule !== null ? singleSchedule[1] : undefined
  for (const match of raw.matchAll(MARKER_RE)) {
    jobs.push({ workflowId: match[1]!, ...(scheduleId !== undefined ? { scheduleId } : {}) })
  }
  return jobs
}

async function readCapped(response: any, maxBytes: number): Promise<string> {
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

export { hostAllowed } from './core'
