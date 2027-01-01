/**
 * @mychat/kernel-workflows — `workflows` Remote namespace (00-FREEZE §5.2 #14; FC-07 / FR-FLOW-1; owner W6-A).
 *
 * Service `workflows` (cordis TypertRemoteService). Wire surface (`POST /api/workflows/<method>`):
 *   ping() · list() · get(id) · create(input) · update(id, patch) · delete(id) · setEnabled(id, enabled)
 *   run(id, trigger) · cancel(runId) · runs(workflowId, options) · getRun(runId) · clearRuns(workflowId)
 *   emitEvent(name, payload) · listEvents() · getGlobal() · setGlobal(patch) · previewTemplate(template, scope)
 *
 * The same object is reachable in-process as `ctx.get('workflows')` with descriptive method names
 * (`listWorkflows`, `getWorkflow`, `createWorkflow`, `updateWorkflow`, `deleteWorkflow`,
 * `setWorkflowEnabled`, `runWorkflow`, `cancelRun`, `listRuns`, `getRun`, `clearRuns`,
 * `emitAppEvent`, `listEvents`, `getGlobal`, `setGlobal`, `previewTemplate`, plus the `trigger`
 * alias for `runWorkflow`).
 *
 * Side effects on the cordis bus:
 *   - listens `mychat/app-event` ({name, payload, at}) and the 7 frozen dot-name events (dedupe by
 *     payload identity, 250 ms window); `session/event` `turn/end` is projected to `session.finished`;
 *   - `agent/pre-step` (prepend) intercepts the dsh-schedule marker prompt and starts the workflow;
 *   - emits `workflows/run-finished` and `mychat/notify` (for the `notify` step).
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { workflowsDomainSpec } from './spec'
import { WorkflowEngine, APP_EVENT, extractScheduledWorkflowRuns } from './engine'
import { EVENT_NAMES, PACKAGE, STEP_TYPES, TRIGGER_KINDS, isWorkflowsError, renderTemplate, workflowsError } from './core'
import type { EngineConfig } from './engine'

function isRemoteFailure(error: unknown): error is RemoteError {
  const candidate = error as any
  return candidate !== null && typeof candidate === 'object' && candidate.isDSHRemoteError === true && typeof candidate.code === 'string'
}

function mapError(fallbackCode: string, error: unknown): RemoteError {
  if (isRemoteFailure(error)) return error
  if (isWorkflowsError(error)) return new RemoteError(error.code, error.message, error.details as any)
  const message = error instanceof Error ? error.message : String(error)
  return new RemoteError(fallbackCode, message, {} as any)
}

export class WorkflowsKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private domainPromise: Promise<any> | null = null
  private engine!: WorkflowEngine

  constructor(ctx: Context, config: any = {}) {
    super(ctx, 'workflows')
    const own: any = (this as any).ctx ?? ctx
    this.engine = new WorkflowEngine(own, normalizeEngineConfig(config))
  }

  private openDomain(): Promise<any> {
    if (this.domainPromise !== null) return this.domainPromise
    const ctx: any = (this as any).ctx
    const pending = (async () => {
      const facility = ctx.storageDomain
      if (!facility || typeof facility.open !== 'function') throw workflowsError('workflows/store-unavailable', 'mychat_workflows storage is unavailable')
      const existing = typeof facility.get === 'function' ? facility.get('mychat_workflows') : undefined
      if (existing) return existing
      return facility.open(workflowsDomainSpec)
    })()
    this.domainPromise = pending
    pending.catch(() => {
      if (this.domainPromise === pending) this.domainPromise = null
    })
    return pending
  }

  async [Service.init]() {
    const ctx: any = (this as any).ctx
    try {
      const domain = await this.openDomain()
      try {
        ctx.effect(
          () => async () => {
            try {
              await domain.close()
            } catch {
              /* best effort on teardown */
            }
          },
          'kernel-workflows.domainClose',
        )
      } catch {
        /* effect registration is best-effort outside a live fiber */
      }
    } catch (error) {
      ctx.logger?.warn?.(`kernel-workflows: mychat_workflows domain did not open at boot: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.engine.attach(() => this.openDomain())
    if (typeof ctx.on === 'function') {
      ctx.on(APP_EVENT, (ev: any) => this.engine.onAppEvent(ev))
      for (const name of EVENT_NAMES) {
        ctx.on(name, (payload: any) => this.engine.onDotEvent(name, payload))
      }
      ctx.on('agent/pre-step', (payload: any, next: any) => this.engine.onPreStep(payload, next), { prepend: true })
      ctx.on('session/event', (session: any, event: any) => this.onSessionEvent(session, event))
    }
    try {
      ctx.effect(() => () => this.engine.dispose(), 'kernel-workflows.engineDispose')
    } catch {
      /* best effort */
    }
    const timer = setTimeout(() => {
      void this.engine.fireAppStart()
    }, 0)
    timer.unref?.()
  }

  /** Project DSH `turn/end` session events to the frozen `session.finished` app event. */
  private onSessionEvent(session: any, event: any): void {
    try {
      if (!event || event.type !== 'turn/end') return
      const sessionId = typeof session?.id === 'string' ? session.id : typeof session?.header?.id === 'string' ? session.header.id : ''
      const reason = event.data?.reason
      const status = typeof reason === 'string' ? reason : typeof reason?.kind === 'string' ? reason.kind : 'completed'
      const payload = { sessionId, status, turn: event.data?.turn ?? null }
      void this.engine.emitAppEvent('session.finished', payload).catch(() => undefined)
    } catch {
      /* listener failures never disturb the agent loop */
    }
  }

  // ── Remote: ns `workflows` ──────────────────────────────────────────────────────────────────

  ping() {
    return { pong: true, namespace: 'workflows', package: PACKAGE, stub: false, implemented: true, triggerKinds: [...TRIGGER_KINDS], stepTypes: [...STEP_TYPES], eventNames: [...EVENT_NAMES] }
  }

  /** `workflows/list` → { workflows, total }. */
  async listWorkflows() {
    try {
      return await this.engine.listWorkflows()
    } catch (error) {
      throw mapError('workflows/list-failed', error)
    }
  }

  /** `workflows/get` → { workflow }. */
  async getWorkflow(id: string) {
    try {
      return { workflow: await this.engine.getWorkflow(id) }
    } catch (error) {
      throw mapError('workflows/get-failed', error)
    }
  }

  /** `workflows/create` → { workflow }. Arms the schedule / inbox watcher for enabled triggers. */
  async createWorkflow(input: any) {
    try {
      return await this.engine.createWorkflow(input)
    } catch (error) {
      throw mapError('workflows/create-failed', error)
    }
  }

  /** `workflows/update` → { workflow }. Re-arms schedule triggers when the trigger or enabled flag changes. */
  async updateWorkflow(id: string, patch: any) {
    try {
      return await this.engine.updateWorkflow(id, patch)
    } catch (error) {
      throw mapError('workflows/update-failed', error)
    }
  }

  /** `workflows/delete` → { deleted }. Removes the schedule task, inbox watcher and stored runs. */
  async deleteWorkflow(id: string) {
    try {
      return await this.engine.deleteWorkflow(id)
    } catch (error) {
      throw mapError('workflows/delete-failed', error)
    }
  }

  /** `workflows/setEnabled` → { workflow }. */
  async setWorkflowEnabled(id: string, enabled: boolean) {
    try {
      return await this.engine.setWorkflowEnabled(id, enabled)
    } catch (error) {
      throw mapError('workflows/set-enabled-failed', error)
    }
  }

  /** `workflows/run` → Run (awaits completion). `trigger` may be null, a kind string, or {kind?, payload?}. */
  async runWorkflow(id: string, trigger: any) {
    try {
      return await this.engine.runWorkflow(id, trigger)
    } catch (error) {
      throw mapError('workflows/run-failed', error)
    }
  }

  /** Alias used by in-process callers (ext-api): trigger a workflow with an optional payload. */
  async trigger(id: string, payload?: any) {
    return this.runWorkflow(id, payload === undefined ? null : { kind: 'api', payload })
  }

  /** `workflows/cancel` → { cancelled }. Cancels the current step (session.cancel / fetch signal / delay / script abort). */
  async cancelRun(runId: string) {
    try {
      return await this.engine.cancelRun(runId)
    } catch (error) {
      throw mapError('workflows/cancel-failed', error)
    }
  }

  /** `workflows/runs` → { runs, total } (newest first; options = {limit?, offset?, status?} or null). */
  async listRuns(workflowId: string, options: any) {
    try {
      return await this.engine.listRuns(workflowId, options)
    } catch (error) {
      throw mapError('workflows/runs-failed', error)
    }
  }

  /** `workflows/getRun` → { run | null }. */
  async getRun(runId: string) {
    try {
      return await this.engine.getRun(runId)
    } catch (error) {
      throw mapError('workflows/get-run-failed', error)
    }
  }

  /** `workflows/clearRuns` → { cleared }. */
  async clearRuns(workflowId: string) {
    try {
      return await this.engine.clearRuns(workflowId)
    } catch (error) {
      throw mapError('workflows/clear-runs-failed', error)
    }
  }

  /** `workflows/emitEvent` → { delivered, name }. Publishes on the app-event bus and triggers matching workflows. */
  async emitAppEvent(name: string, payload: any) {
    try {
      return await this.engine.emitAppEvent(name, payload)
    } catch (error) {
      throw mapError('workflows/emit-event-failed', error)
    }
  }

  /** `workflows/listEvents` → the 7 frozen app-event names, trigger kinds and step types. */
  listEvents() {
    return { eventNames: [...EVENT_NAMES], triggerKinds: [...TRIGGER_KINDS], stepTypes: [...STEP_TYPES], stepPhases: stepPhases() }
  }

  /** `workflows/getGlobal` → { outboundDomains, eventNames, features }. */
  async getGlobal() {
    try {
      return await this.engine.getGlobal()
    } catch (error) {
      throw mapError('workflows/get-global-failed', error)
    }
  }

  /** `workflows/setGlobal` → { outboundDomains, features }. patch = { outboundDomains?, features? }. */
  async setGlobal(patch: any) {
    try {
      return await this.engine.setGlobal(patch)
    } catch (error) {
      throw mapError('workflows/set-global-failed', error)
    }
  }

  /** `workflows/previewTemplate` → { rendered } — render `{{path}}` against a sample scope (no eval). */
  previewTemplate(template: string, scope: any) {
    return { rendered: renderTemplate(template, scope ?? {}) }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listWorkflows', exportName: 'list', invocation: { kind: 'direct' } },
      { method: 'getWorkflow', exportName: 'get', invocation: { kind: 'direct' } },
      { method: 'createWorkflow', exportName: 'create', invocation: { kind: 'direct' } },
      { method: 'updateWorkflow', exportName: 'update', invocation: { kind: 'direct' } },
      { method: 'deleteWorkflow', exportName: 'delete', invocation: { kind: 'direct' } },
      { method: 'setWorkflowEnabled', exportName: 'setEnabled', invocation: { kind: 'direct' } },
      { method: 'runWorkflow', exportName: 'run', invocation: { kind: 'direct' } },
      { method: 'cancelRun', exportName: 'cancel', invocation: { kind: 'direct' } },
      { method: 'listRuns', exportName: 'runs', invocation: { kind: 'direct' } },
      { method: 'getRun', exportName: 'getRun', invocation: { kind: 'direct' } },
      { method: 'clearRuns', exportName: 'clearRuns', invocation: { kind: 'direct' } },
      { method: 'emitAppEvent', exportName: 'emitEvent', invocation: { kind: 'direct' } },
      { method: 'listEvents', exportName: 'listEvents', invocation: { kind: 'direct' } },
      { method: 'getGlobal', exportName: 'getGlobal', invocation: { kind: 'direct' } },
      { method: 'setGlobal', exportName: 'setGlobal', invocation: { kind: 'direct' } },
      { method: 'previewTemplate', exportName: 'previewTemplate', invocation: { kind: 'direct' } },
    ])
  }
}

function stepPhases(): Record<string, string> {
  const phases: Record<string, string> = {}
  for (const type of STEP_TYPES) {
    phases[type] = ['agent.prompt', 'llm.transform', 'tool.call', 'notify', 'notes.create', 'notes.append', 'todo.add', 'todo.complete'].includes(type) ? 'P0' : 'P1'
  }
  return phases
}

function normalizeEngineConfig(config: any): EngineConfig {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const out: EngineConfig = {}
  if (typeof raw.now === 'function') out.now = raw.now
  if (raw.features && typeof raw.features === 'object') out.features = raw.features
  if (typeof raw.scheduleSessionPreset === 'string' && raw.scheduleSessionPreset !== '') out.scheduleSessionPreset = raw.scheduleSessionPreset
  if (Number.isFinite(raw.stepTimeoutMs)) out.stepTimeoutMs = Math.trunc(raw.stepTimeoutMs)
  if (Number.isFinite(raw.inboxPollMs)) out.inboxPollMs = Math.trunc(raw.inboxPollMs)
  if (Number.isFinite(raw.maxRunsPerWorkflow)) out.maxRunsPerWorkflow = Math.trunc(raw.maxRunsPerWorkflow)
  if (typeof raw.fetchImpl === 'function') out.fetchImpl = raw.fetchImpl
  if (typeof raw.dataRoot === 'string' && raw.dataRoot !== '') out.dataRoot = raw.dataRoot
  if (raw.defaultModel && typeof raw.defaultModel === 'object' && typeof raw.defaultModel.provider === 'string' && typeof raw.defaultModel.model === 'string') {
    out.defaultModel = { provider: raw.defaultModel.provider, model: raw.defaultModel.model }
  }
  return out
}

export default WorkflowsKernel

// Pure core surface re-exported for unit tests and diagnostics (not part of the Remote contract).
export * from './core'
export { workflowsDomainSpec } from './spec'
export { WorkflowEngine, APP_EVENT, extractScheduledWorkflowRuns }
