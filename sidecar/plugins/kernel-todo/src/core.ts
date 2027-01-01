/**
 * TodoCore — domain-backed tasks/projects/reminders service (`mychat_tasks`, per-record tables
 * tasks / projects / reminders + global).
 *
 * Owns: tasks CRUD + complete/reopen/move/reschedule, RRULE next-occurrence generation (rrule.ts), reminder
 * receipts (`sweepReminders`, boot sweep + optional interval), task → AI automation through DSH `ctx.schedule`
 * (create/edit/delete/view/history/run), projects CRUD and the `task.created` / `task.completed` app events.
 *
 * Nothing here logs task text; persistence goes through `ctx.storageDomain` only.
 */
import { randomUUID } from 'node:crypto'
import type { ReminderReceiptRecord, TaskProjectRecord, TaskRecord, TasksDomain } from './domain'
import { tasksSpec } from './domain'
import { nextOccurrence, isValidRRule } from './rrule'
import { emitAppEvent } from './events'
import { k } from './keys'

export const PACKAGE = '@mychat/kernel-todo'
export const TASK_STATUSES = ['inbox', 'todo', 'doing', 'done', 'cancelled'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]
export const AI_DELIVERIES = ['session', 'new_once', 'new'] as const
export const MAX_RECEIPTS = 500
export const MAX_AI_RUNS = 20
export const MISSED_GRACE_MS = 60_000

export class TodoError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'TodoError'
    this.code = code
  }
}

export function asObject(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {}
}

function invalid(message: string): TodoError {
  return new TodoError('todo/invalid-argument', message)
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw invalid(`${name} must be a non-empty string`)
  return value.trim()
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1) + '…'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim().slice(0, 64)
    if (tag !== '' && !out.includes(tag)) out.push(tag)
    if (out.length >= 50) break
  }
  return out
}

/** Normalize a due/at instant to an ISO-8601 UTC string, or null for "no date". */
export function normalizeInstant(value: unknown, name: string): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) throw invalid(`${name} must be an ISO date string or null`)
  const ms = new Date(value as any).getTime()
  if (!Number.isFinite(ms)) throw invalid(`${name} is not a valid date`)
  return new Date(ms).toISOString()
}

export function normalizeChecklist(value: unknown): Array<{ id: string; text: string; done: boolean }> {
  if (!Array.isArray(value)) return []
  const out: Array<{ id: string; text: string; done: boolean }> = []
  for (const raw of value) {
    if (raw === null || typeof raw !== 'object') continue
    const item = raw as Record<string, any>
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, 500) : ''
    if (text === '') continue
    out.push({ id: typeof item.id === 'string' && item.id.trim() !== '' ? item.id.trim() : `chk-${randomUUID().slice(0, 8)}`, text, done: item.done === true })
    if (out.length >= 200) break
  }
  return out
}

function normalizeLinks(value: unknown): { sessionId?: string; noteId?: string } | undefined {
  if (value === null || value === undefined) return undefined
  const o = asObject(value)
  const out: { sessionId?: string; noteId?: string } = {}
  if (typeof o.sessionId === 'string' && o.sessionId.trim() !== '') out.sessionId = o.sessionId.trim()
  if (typeof o.noteId === 'string' && o.noteId.trim() !== '') out.noteId = o.noteId.trim()
  return out.sessionId !== undefined || out.noteId !== undefined ? out : undefined
}

export function normalizeAi(value: unknown): Record<string, any> | undefined {
  if (value === null || value === undefined) return undefined
  const o = asObject(value)
  const instruction = typeof o.instruction === 'string' ? o.instruction.trim() : ''
  if (instruction === '') return undefined
  const delivery = typeof o.delivery === 'string' && (AI_DELIVERIES as readonly string[]).includes(o.delivery) ? o.delivery : 'new_once'
  const out: Record<string, any> = { instruction }
  if (delivery !== 'new_once') out.delivery = delivery
  if (typeof o.sessionId === 'string' && o.sessionId.trim() !== '') out.sessionId = o.sessionId.trim()
  if (typeof o.scheduleId === 'string' && o.scheduleId.trim() !== '') out.scheduleId = o.scheduleId.trim()
  if (typeof o.lastRunAt === 'string' && o.lastRunAt !== '') out.lastRunAt = o.lastRunAt
  if (typeof o.lastRunConversationId === 'string' && o.lastRunConversationId !== '') out.lastRunConversationId = o.lastRunConversationId
  if (typeof o.lastError === 'string' && o.lastError !== '') out.lastError = o.lastError
  if (Array.isArray(o.runs)) out.runs = o.runs.filter((r: any) => r !== null && typeof r === 'object' && typeof r.at === 'string').slice(-MAX_AI_RUNS)
  return out
}

export interface TodoConfig {
  now?: () => string
  reminderTimer?: boolean
  reminderTimerMs?: number
  [k: string]: unknown
}

export class TodoCore {
  private readonly ctx: any
  private readonly config: TodoConfig
  private domainPromise: Promise<TasksDomain> | undefined
  private disposed = false
  private receiptSeq = 0
  private timer: any = null
  private lastSweep: { at: string; fired: number } | null = null

  constructor(ctx: any, config: TodoConfig = {}) {
    this.ctx = ctx
    this.config = config ?? {}
  }

  private now(): string {
    return typeof this.config.now === 'function' ? this.config.now() : new Date().toISOString()
  }

  private warn(message: string): void {
    try {
      const logger = this.ctx?.logger
      if (logger && typeof logger.warn === 'function') logger.warn(`kernel-todo: ${message}`)
    } catch {
      /* logging must never break the turn */
    }
  }

  private emit(name: string, payload: Record<string, unknown>, at?: string): void {
    emitAppEvent(this.ctx, name, payload, at ?? this.now())
  }

  private ctxService(name: string): any {
    try {
      const value = typeof this.ctx?.get === 'function' ? this.ctx.get(name) : undefined
      if (value !== undefined && value !== null) return value
    } catch {
      /* unavailable */
    }
    return undefined
  }

  // ── domain lifecycle ────────────────────────────────────────────────────────────────────────

  private storageDomain(): any {
    const sd = this.ctxService('storageDomain')
    if (sd === undefined || typeof sd.open !== 'function') throw new TodoError('todo/internal', 'storageDomain service is unavailable')
    return sd
  }

  async ensureDomain(): Promise<TasksDomain> {
    if (this.disposed) throw new TodoError('todo/internal', 'todo service is disposed')
    if (this.domainPromise === undefined) {
      this.domainPromise = (async () => {
        const domain = (await this.storageDomain().open(tasksSpec)) as TasksDomain
        if (this.disposed) {
          await domain.close().catch(() => {})
          throw new TodoError('todo/internal', 'todo service is disposed')
        }
        return domain
      })()
    }
    try {
      return await this.domainPromise
    } catch (error) {
      this.domainPromise = undefined
      if (error instanceof TodoError) throw error
      throw new TodoError('todo/internal', `cannot open mychat_tasks: ${String((error as Error)?.message ?? error)}`)
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.timer !== null) {
      try {
        clearInterval(this.timer)
      } catch {
        /* ignore */
      }
      this.timer = null
    }
    const pending = this.domainPromise
    this.domainPromise = undefined
    if (pending === undefined) return
    try {
      const domain = await pending
      await domain.close()
    } catch {
      /* best effort teardown */
    }
  }

  private async tables(): Promise<{ tasks: any; projects: any; reminders: any; global: any }> {
    const domain = await this.ensureDomain()
    return { tasks: domain.table('tasks'), projects: domain.table('projects'), reminders: domain.table('reminders'), global: domain.global } as any
  }

  private allTasks(table: any): TaskRecord[] {
    const out: TaskRecord[] = []
    for (const [, value] of table.entries()) if (value !== null && typeof value === 'object') out.push(value as TaskRecord)
    return out
  }

  private requireTask(table: any, id: unknown): TaskRecord {
    const taskId = requireString(id, 'id')
    const task = table.get(k(taskId)) as TaskRecord | undefined
    if (task === undefined || task === null) throw new TodoError('todo/not-found', `task ${taskId} not found`)
    return task
  }

  private view(task: TaskRecord) {
    return { ...task, dueAt: task.dueAt ?? null, rrule: task.rrule ?? null, remindBeforeMin: task.remindBeforeMin ?? null, projectId: task.projectId ?? null, completedAt: task.completedAt ?? null }
  }

  // ── ctx.schedule integration ────────────────────────────────────────────────────────────────

  private scheduleService(): any {
    const sched = this.ctxService('schedule')
    if (sched === undefined || sched === null) return undefined
    return sched
  }

  private targetFor(ai: Record<string, any>): any {
    const delivery = typeof ai.delivery === 'string' && (AI_DELIVERIES as readonly string[]).includes(ai.delivery) ? ai.delivery : 'new_once'
    if (delivery === 'session' && typeof ai.sessionId === 'string' && ai.sessionId !== '') return { kind: 'session', sessionId: ai.sessionId }
    if (delivery === 'session') return { kind: 'new_once' }
    return { kind: delivery }
  }

  private async deleteSchedule(scheduleId: string | null | undefined): Promise<boolean> {
    if (typeof scheduleId !== 'string' || scheduleId === '') return false
    const sched = this.scheduleService()
    if (sched === undefined) return false
    try {
      if (typeof sched.edit === 'function') await sched.edit({ id: scheduleId, action: 'delete' })
      else if (typeof sched.remoteEdit === 'function') await sched.remoteEdit({ id: scheduleId, action: 'delete' })
      return true
    } catch {
      return false
    }
  }

  /**
   * Arm / re-arm / drop the task's AI schedule so it matches `task.dueAt` + `task.ai`. Never throws: failures are
   * recorded on `task.ai.lastError` and leave `scheduleId` null.
   */
  private async syncAiSchedule(task: TaskRecord, previous: TaskRecord | null): Promise<TaskRecord> {
    const ai = task.ai
    const prevSched = typeof previous?.ai?.scheduleId === 'string' && previous.ai.scheduleId !== '' ? previous.ai.scheduleId : null
    if (ai === undefined || ai === null || typeof ai.instruction !== 'string' || ai.instruction.trim() === '') {
      if (prevSched !== null) await this.deleteSchedule(prevSched)
      if (task.ai !== undefined) delete task.ai
      return task
    }
    let scheduleId: string | null = typeof ai.scheduleId === 'string' && ai.scheduleId !== '' ? ai.scheduleId : null
    const changed =
      previous === null ||
      previous.dueAt !== task.dueAt ||
      previous.title !== task.title ||
      previous.ai?.instruction !== ai.instruction ||
      previous.ai?.delivery !== ai.delivery ||
      previous.ai?.sessionId !== ai.sessionId
    if (scheduleId !== null && changed) {
      await this.deleteSchedule(scheduleId)
      scheduleId = null
    }
    if (scheduleId !== null) {
      task.ai = { ...ai, scheduleId }
      return task
    }
    const dueMs = typeof task.dueAt === 'string' && task.dueAt !== '' ? Date.parse(task.dueAt) : NaN
    if (!Number.isFinite(dueMs)) {
      task.ai = { ...ai, scheduleId: null }
      delete task.ai.lastError
      return task
    }
    const sched = this.scheduleService()
    if (sched === undefined || (typeof sched.create !== 'function' && typeof sched.remoteCreate !== 'function')) {
      task.ai = { ...ai, scheduleId: null, lastError: 'schedule service unavailable' }
      return task
    }
    try {
      const request = {
        title: truncate(task.title || 'my-chat task', 80),
        prompt: ai.instruction,
        timing: { kind: 'at', at: new Date(dueMs).toISOString() },
        target: this.targetFor(ai),
      }
      const created = typeof sched.create === 'function' ? await sched.create(request) : await sched.remoteCreate(request)
      scheduleId = typeof created?.id === 'string' ? created.id : typeof created?.record?.id === 'string' ? created.record.id : null
      if (scheduleId === null) throw new Error('schedule.create returned no id')
      task.ai = { ...ai, scheduleId }
      delete task.ai.lastError
    } catch (error) {
      task.ai = { ...ai, scheduleId: null, lastError: truncate(errorMessage(error), 200) }
    }
    return task
  }

  // ── tasks CRUD ──────────────────────────────────────────────────────────────────────────────

  async list(options?: unknown) {
    const opts = asObject(options)
    const { tasks } = await this.tables()
    const statuses = opts.status !== undefined && opts.status !== null ? (Array.isArray(opts.status) ? opts.status : [opts.status]).filter((s: unknown) => typeof s === 'string') : null
    const projectId = typeof opts.projectId === 'string' ? opts.projectId : null
    const tag = typeof opts.tag === 'string' && opts.tag.trim() !== '' ? opts.tag.trim() : null
    const hideDone = opts.hideDone === true
    const fromMs = typeof opts.from === 'string' && Number.isFinite(Date.parse(opts.from)) ? Date.parse(opts.from) : null
    const toMs = typeof opts.to === 'string' && Number.isFinite(Date.parse(opts.to)) ? Date.parse(opts.to) : null
    const list = this.allTasks(tasks).filter(task => {
      if (statuses !== null && statuses.length > 0 && !statuses.includes(task.status)) return false
      if (hideDone && (task.status === 'done' || task.status === 'cancelled')) return false
      if (projectId !== null && (task.projectId ?? null) !== projectId) return false
      if (tag !== null && !(Array.isArray(task.tags) && task.tags.includes(tag))) return false
      if (fromMs !== null || toMs !== null) {
        const due = task.dueAt ? Date.parse(task.dueAt) : NaN
        if (!Number.isFinite(due)) return false
        if (fromMs !== null && due < fromMs) return false
        if (toMs !== null && due > toMs) return false
      }
      return true
    })
    list.sort((a, b) => {
      const da = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY
      const db = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY
      if (da !== db) return da < db ? -1 : 1
      const pa = Number(a.priority) || 0
      const pb = Number(b.priority) || 0
      if (pa !== pb) return pb - pa
      const oa = Number(a.order) || 0
      const ob = Number(b.order) || 0
      if (oa !== ob) return oa - ob
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    return { tasks: list.map(t => this.view(t)), total: list.length }
  }

  async get(id?: unknown) {
    const { tasks } = await this.tables()
    const task = this.requireTask(tasks, id)
    return { task: this.view(task) }
  }

  async create(input?: unknown) {
    const o = asObject(input)
    const { tasks, projects } = await this.tables()
    const title = typeof o.title === 'string' ? o.title.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
    if (title === '') throw invalid('title must be a non-empty string')
    let projectId: string | null = null
    if (o.projectId !== undefined && o.projectId !== null && o.projectId !== '') {
      if (typeof o.projectId !== 'string') throw invalid('projectId must be a string or null')
      if (projects.get(k(o.projectId)) === undefined) throw new TodoError('todo/project-not-found', `project ${o.projectId} not found`)
      projectId = o.projectId
    }
    const dueAt = normalizeInstant(o.dueAt, 'dueAt')
    let rrule: string | null = null
    if (o.rrule !== undefined && o.rrule !== null && o.rrule !== '') {
      if (!isValidRRule(o.rrule)) throw invalid('rrule is not a supported RRULE')
      rrule = String(o.rrule).trim()
    }
    let remindBeforeMin: number | null = null
    if (o.remindBeforeMin !== undefined && o.remindBeforeMin !== null && o.remindBeforeMin !== '') {
      const n = Number(o.remindBeforeMin)
      if (!Number.isFinite(n) || n < 0 || n > 100000) throw invalid('remindBeforeMin must be a number between 0 and 100000')
      remindBeforeMin = Math.trunc(n)
    }
    const status: TaskStatus = typeof o.status === 'string' && (TASK_STATUSES as readonly string[]).includes(o.status) ? o.status : 'todo'
    const ts = this.now()
    let order = 0
    for (const t of this.allTasks(tasks)) order = Math.max(order, Number(t.order) || 0)
    const task: TaskRecord = {
      id: typeof o.id === 'string' && o.id.trim() !== '' ? o.id.trim() : `task-${randomUUID()}`,
      title,
      notesMd: typeof o.notesMd === 'string' ? o.notesMd : '',
      checklist: normalizeChecklist(o.checklist),
      dueAt,
      tz: typeof o.tz === 'string' && o.tz.trim() !== '' ? o.tz.trim() : this.defaultTz(),
      remindBeforeMin,
      rrule,
      priority: clampInt(o.priority, 0, 0, 3),
      status,
      tags: normalizeTags(o.tags),
      projectId,
      links: normalizeLinks(o.links),
      ai: normalizeAi(o.ai),
      createdAt: ts,
      updatedAt: ts,
      completedAt: status === 'done' ? ts : null,
      order: order + 1,
    }
    if (tasks.get(k(task.id)) !== undefined) throw new TodoError('todo/already-exists', `task ${task.id} already exists`)
    await this.syncAiSchedule(task, null)
    await tasks.put(k(task.id), task)
    this.emit('task.created', { taskId: task.id, title: task.title, projectId: task.projectId ?? null, status: task.status, dueAt: task.dueAt ?? null, priority: task.priority, tags: [...task.tags] }, ts)
    return { task: this.view(task) }
  }

  private defaultTz(): string {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    } catch {
      return 'UTC'
    }
  }

  async update(id?: unknown, patch?: unknown) {
    const p = asObject(patch)
    const { tasks, projects } = await this.tables()
    const current = this.requireTask(tasks, id)
    const next: TaskRecord = { ...current }
    if (p.title !== undefined) {
      const title = typeof p.title === 'string' ? p.title.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
      if (title === '') throw invalid('title must be a non-empty string')
      next.title = title
    }
    if (p.notesMd !== undefined) {
      if (typeof p.notesMd !== 'string') throw invalid('notesMd must be a string')
      next.notesMd = p.notesMd
    }
    if (p.checklist !== undefined) next.checklist = normalizeChecklist(p.checklist)
    if (p.dueAt !== undefined) next.dueAt = normalizeInstant(p.dueAt, 'dueAt')
    if (p.tz !== undefined && typeof p.tz === 'string' && p.tz.trim() !== '') next.tz = p.tz.trim()
    if (p.remindBeforeMin !== undefined) {
      if (p.remindBeforeMin === null || p.remindBeforeMin === '') next.remindBeforeMin = null
      else {
        const n = Number(p.remindBeforeMin)
        if (!Number.isFinite(n) || n < 0 || n > 100000) throw invalid('remindBeforeMin must be a number between 0 and 100000')
        next.remindBeforeMin = Math.trunc(n)
      }
    }
    const duePatched = p.dueAt !== undefined && next.dueAt !== current.dueAt
    if (p.rrule !== undefined) {
      if (p.rrule === null || p.rrule === '') next.rrule = null
      else {
        if (!isValidRRule(p.rrule)) throw invalid('rrule is not a supported RRULE')
        next.rrule = String(p.rrule).trim()
      }
      delete next.rruleAnchor
      delete next.rruleCountOffset
    } else if (duePatched && typeof next.rrule === 'string' && next.rrule !== '') {
      // Manual reschedule restarts the recurrence series from the new due date.
      delete next.rruleAnchor
      delete next.rruleCountOffset
    }
    if (p.priority !== undefined) next.priority = clampInt(p.priority, Number(current.priority) || 0, 0, 3)
    if (p.tags !== undefined) next.tags = normalizeTags(p.tags)
    if (p.projectId !== undefined) {
      if (p.projectId === null || p.projectId === '') next.projectId = null
      else if (typeof p.projectId === 'string') {
        if (projects.get(k(p.projectId)) === undefined) throw new TodoError('todo/project-not-found', `project ${p.projectId} not found`)
        next.projectId = p.projectId
      } else throw invalid('projectId must be a string or null')
    }
    if (p.links !== undefined) next.links = p.links === null ? undefined : normalizeLinks(p.links)
    if (p.ai !== undefined) {
      if (p.ai === null) next.ai = undefined
      else next.ai = normalizeAi({ ...(current.ai ?? {}), ...asObject(p.ai) })
    }
    const ts = this.now()
    if (p.status !== undefined) {
      if (typeof p.status !== 'string' || !(TASK_STATUSES as readonly string[]).includes(p.status)) throw invalid(`status must be one of ${TASK_STATUSES.join(' | ')}`)
      next.status = p.status as TaskStatus
    }
    if (next.status === 'done' && current.status !== 'done') next.completedAt = ts
    if (next.status !== 'done') next.completedAt = null
    next.updatedAt = ts
    await this.syncAiSchedule(next, current)
    await tasks.put(k(current.id), next)
    return { task: this.view(next) }
  }

  async complete(id?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { tasks } = await this.tables()
    const task = this.requireTask(tasks, id)
    if (task.status === 'done') return { task: this.view(task), nextTask: null, alreadyDone: true }
    const nowIso = opts.now !== undefined ? normalizeInstant(opts.now, 'now') : this.now()
    const nowMs = Date.parse(nowIso as string)
    const done: TaskRecord = { ...task, status: 'done', completedAt: nowIso, updatedAt: nowIso }
    let nextTask: TaskRecord | null = null
    if (typeof task.rrule === 'string' && task.rrule !== '') {
      const dueMs = task.dueAt && Number.isFinite(Date.parse(task.dueAt)) ? Date.parse(task.dueAt) : NaN
      const anchorIso = typeof task.rruleAnchor === 'string' && task.rruleAnchor !== '' && Number.isFinite(Date.parse(task.rruleAnchor)) ? task.rruleAnchor : task.dueAt && Number.isFinite(dueMs as number) ? (task.dueAt as string) : nowIso
      const anchorMs = Date.parse(anchorIso)
      const consumed = Number.isFinite(Number(task.rruleCountOffset)) ? Math.max(0, Math.trunc(Number(task.rruleCountOffset))) : 0
      const afterMs = Math.max(Number.isFinite(dueMs) ? dueMs : anchorMs, nowMs)
      const nextIso = nextOccurrence(task.rrule, afterMs, { anchor: anchorMs, skip: consumed })
      if (nextIso !== null) {
        let order = 0
        for (const t of this.allTasks(tasks)) order = Math.max(order, Number(t.order) || 0)
        const ai = task.ai && typeof task.ai.instruction === 'string' && task.ai.instruction.trim() !== '' ? { instruction: task.ai.instruction, ...(task.ai.delivery ? { delivery: task.ai.delivery } : {}), ...(task.ai.sessionId ? { sessionId: task.ai.sessionId } : {}), scheduleId: null } : undefined
        nextTask = {
          ...task,
          id: `task-${randomUUID()}`,
          status: 'todo',
          dueAt: nextIso,
          completedAt: null,
          checklist: (task.checklist ?? []).map(item => ({ ...item, done: false })),
          ai,
          rruleAnchor: anchorIso,
          rruleCountOffset: consumed + 1,
          order: order + 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      }
    }
    // The completed occurrence's armed schedule is ended with it.
    await this.deleteSchedule(task.ai?.scheduleId)
    if (done.ai !== undefined) done.ai = { ...done.ai, scheduleId: null }
    await tasks.put(k(done.id), done)
    if (nextTask !== null) {
      await this.syncAiSchedule(nextTask, null)
      await tasks.put(k(nextTask.id), nextTask)
    }
    if (nextTask !== null) {
      this.emit(
        'task.created',
        { taskId: nextTask.id, title: nextTask.title, projectId: nextTask.projectId ?? null, status: nextTask.status, dueAt: nextTask.dueAt ?? null, priority: nextTask.priority, tags: [...nextTask.tags], source: 'recurrence', parentTaskId: done.id },
        nowIso as string
      )
    }
    this.emit(
      'task.completed',
      { taskId: done.id, title: done.title, completedAt: nowIso, nextTaskId: nextTask?.id ?? null, recurring: nextTask !== null, projectId: done.projectId ?? null },
      nowIso as string
    )
    return { task: this.view(done), nextTask: nextTask !== null ? this.view(nextTask) : null }
  }

  async reopen(id?: unknown) {
    const { tasks } = await this.tables()
    const current = this.requireTask(tasks, id)
    if (current.status === 'done') {
      const ts = this.now()
      const next: TaskRecord = { ...current, status: 'todo', completedAt: null, updatedAt: ts }
      await this.syncAiSchedule(next, current)
      await tasks.put(k(current.id), next)
      return { task: this.view(next) }
    }
    return { task: this.view(current), unchanged: true }
  }

  async delete(id?: unknown) {
    const { tasks, reminders } = await this.tables()
    const task = this.requireTask(tasks, id)
    await this.deleteSchedule(task.ai?.scheduleId)
    const removed = await tasks.delete(k(task.id))
    for (const [key, receipt] of [...reminders.entries()]) if (receipt.taskId === task.id) await reminders.delete(key)
    return { deleted: removed !== false }
  }

  async move(id?: unknown, options?: unknown) {
    const opts = asObject(options)
    const patch: Record<string, unknown> = {}
    if (opts.projectId !== undefined) patch.projectId = opts.projectId
    if (opts.status !== undefined) patch.status = opts.status
    return this.update(id, patch)
  }

  async reschedule(id?: unknown, dueAt?: unknown, options?: unknown) {
    const opts = asObject(options)
    const patch: Record<string, unknown> = { dueAt: dueAt === undefined ? null : dueAt }
    if (opts.remindBeforeMin !== undefined) patch.remindBeforeMin = opts.remindBeforeMin
    if (opts.rrule !== undefined) patch.rrule = opts.rrule
    return this.update(id, patch)
  }

  // ── AI automation ───────────────────────────────────────────────────────────────────────────

  async setAi(id?: unknown, ai?: unknown) {
    return this.update(id, { ai: ai === undefined ? null : ai })
  }

  /** Force (re)arm the schedule for a task with an AI instruction. */
  async armAi(id?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { tasks } = await this.tables()
    const current = this.requireTask(tasks, id)
    if (!current.ai || typeof current.ai.instruction !== 'string' || current.ai.instruction.trim() === '') throw new TodoError('todo/no-ai-instruction', 'task has no ai.instruction')
    const next: TaskRecord = { ...current, ai: { ...current.ai, scheduleId: null }, updatedAt: this.now() }
    if (opts.at !== undefined) next.dueAt = normalizeInstant(opts.at, 'at')
    await this.deleteSchedule(current.ai.scheduleId)
    await this.syncAiSchedule(next, null)
    await tasks.put(k(current.id), next)
    return { task: this.view(next), ok: typeof next.ai?.scheduleId === 'string' && next.ai.scheduleId !== '', scheduleId: next.ai?.scheduleId ?? null, error: next.ai?.lastError ?? null }
  }

  /**
   * Run the task's AI instruction now: delivers through DSH `ctx.schedule` (`run` on the armed schedule, else an
   * immediate one-shot `after:1s` schedule is created and run). Records the run receipt on `task.ai.runs`.
   */
  async runAiNow(id?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { tasks } = await this.tables()
    const task = this.requireTask(tasks, id)
    const ai = task.ai
    if (!ai || typeof ai.instruction !== 'string' || ai.instruction.trim() === '') throw new TodoError('todo/no-ai-instruction', 'task has no ai.instruction')
    const nowIso = opts.now !== undefined ? (normalizeInstant(opts.now, 'now') as string) : this.now()
    const sched = this.scheduleService()
    const run: { at: string; scheduleId: string | null; ok: boolean; conversationId: string | null; code: string | null } = { at: nowIso, scheduleId: null, ok: false, conversationId: null, code: null }
    let errorText: string | null = null
    if (sched === undefined || typeof sched.run !== 'function') {
      run.code = 'schedule-unavailable'
      errorText = 'schedule service unavailable'
    } else {
      let scheduleId: string | null = typeof ai.scheduleId === 'string' && ai.scheduleId !== '' ? ai.scheduleId : null
      let result: any = null
      let needCreate = scheduleId === null
      const runOnce = async (sid: string): Promise<any> => await sched.run({ id: sid })
      if (scheduleId !== null) {
        try {
          result = await runOnce(scheduleId)
          if (result?.code === 'schedule_not_found') needCreate = true
        } catch (error) {
          errorText = errorMessage(error)
          run.code = 'schedule-run-failed'
        }
      }
      if (needCreate) {
        // No armed schedule (or it vanished): create an immediate one-shot and run it.
        try {
          const request = { title: truncate(task.title || 'my-chat task', 80), prompt: ai.instruction, timing: { kind: 'after', after_seconds: 1 }, target: this.targetFor(ai) }
          const made = typeof sched.create === 'function' ? await sched.create(request) : await sched.remoteCreate(request)
          const madeId = typeof made?.id === 'string' ? made.id : typeof made?.record?.id === 'string' ? made.record.id : null
          if (madeId === null) throw new Error('schedule.create returned no id')
          scheduleId = madeId
          result = await runOnce(madeId)
        } catch (error) {
          errorText = errorMessage(error)
          run.code = run.code ?? 'schedule-create-failed'
        }
      }
      const ok = result !== null && result !== undefined && typeof result === 'object' && result.code === undefined
      if (ok) {
        run.ok = true
        run.code = null
        run.scheduleId = scheduleId
        run.conversationId = result?.lastDelivery?.sessionId ?? result?.lastDelivery?.targetSessionId ?? result?.target?.sessionId ?? null
        errorText = null
      } else if (run.code === null && result && typeof result.code === 'string') {
        run.code = result.code
        errorText = result.code
      }
      run.scheduleId = scheduleId
      const next: TaskRecord = {
        ...task,
        updatedAt: nowIso,
        ai: {
          ...ai,
          scheduleId,
          lastRunAt: nowIso,
          ...(run.conversationId !== null ? { lastRunConversationId: run.conversationId } : {}),
          runs: [...(Array.isArray(ai.runs) ? ai.runs : []), { ...run }].slice(-MAX_AI_RUNS),
          ...(errorText !== null ? { lastError: truncate(errorText, 200) } : { lastError: null }),
        },
      }
      if (next.ai && next.ai.lastError === null) delete next.ai.lastError
      await tasks.put(k(task.id), next)
      return { ok: run.ok, task: this.view(next), run, scheduleId: run.scheduleId, ...(errorText !== null ? { error: errorText } : {}) }
    }
    const next: TaskRecord = {
      ...task,
      updatedAt: nowIso,
      ai: { ...ai, runs: [...(Array.isArray(ai.runs) ? ai.runs : []), { ...run }].slice(-MAX_AI_RUNS), lastRunAt: nowIso, lastError: truncate(errorText ?? 'schedule unavailable', 200) },
    }
    await tasks.put(k(task.id), next)
    return { ok: false, task: this.view(next), run, scheduleId: null, error: errorText ?? 'schedule service unavailable' }
  }

  /** Schedule state + delivery receipts for a task's AI automation (read-only). */
  async aiRuns(id?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { tasks } = await this.tables()
    const task = this.requireTask(tasks, id)
    const sched = this.scheduleService()
    const scheduleId = typeof task.ai?.scheduleId === 'string' && task.ai.scheduleId !== '' ? task.ai.scheduleId : null
    const runs = Array.isArray(task.ai?.runs) ? task.ai.runs : []
    const base = { task: this.view(task), available: sched !== undefined, scheduleId, runs }
    if (sched === undefined || scheduleId === null) return { ...base, schedule: null, deliveries: [], nextAt: null }
    try {
      const view = typeof sched.view === 'function' ? await sched.view({ id: scheduleId }) : null
      if (view === null || view === undefined || typeof view.code === 'string') return { ...base, schedule: null, deliveries: [], missing: true }
      let deliveries: any[] = []
      if (typeof sched.history === 'function') {
        const history = await sched.history({ id: scheduleId, limit: clampInt(opts.limit, 10, 1, 50) })
        if (history && Array.isArray(history.records)) deliveries = history.records
      }
      return {
        ...base,
        schedule: {
          id: view.id,
          title: view.title ?? '',
          kind: view.kind ?? null,
          status: view.status ?? 'unknown',
          scheduledAt: view.scheduledAt ?? null,
          target: view.target ?? null,
          lastDelivery: view.lastDelivery ?? null,
        },
        deliveries,
        nextAt: view.status === 'active' ? view.scheduledAt ?? null : null,
      }
    } catch (error) {
      return { ...base, schedule: null, deliveries: [], nextAt: null, error: truncate(errorMessage(error), 200) }
    }
  }

  // ── projects ────────────────────────────────────────────────────────────────────────────────

  async listProjects() {
    const { projects } = await this.tables()
    const list = [...projects.entries()].map(([, p]) => p as TaskProjectRecord)
    list.sort((a, b) => (Number(a.order) !== Number(b.order) ? Number(a.order) - Number(b.order) : a.name.localeCompare(b.name)))
    return { projects: list.map(p => ({ ...p, color: p.color ?? null })) }
  }

  async createProject(input?: unknown) {
    const o = asObject(input)
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, 120) : ''
    if (name === '') throw invalid('name must be a non-empty string')
    const { projects } = await this.tables()
    const existing = [...projects.entries()].map(([, p]) => p as TaskProjectRecord)
    const order = Number.isFinite(Number(o.order)) && o.order !== undefined && o.order !== null ? Math.trunc(Number(o.order)) : existing.reduce((m, p) => Math.max(m, Number(p.order) || 0), 0) + 1
    const ts = this.now()
    const project: TaskProjectRecord = {
      id: typeof o.id === 'string' && o.id.trim() !== '' ? o.id.trim() : `project-${randomUUID()}`,
      name,
      color: typeof o.color === 'string' && o.color.trim() !== '' ? o.color.trim() : null,
      order,
      createdAt: ts,
      updatedAt: ts,
    }
    if (projects.get(k(project.id)) !== undefined) throw new TodoError('todo/already-exists', `project ${project.id} already exists`)
    await projects.put(k(project.id), project)
    return { project }
  }

  async updateProject(id?: unknown, patch?: unknown) {
    const p = asObject(patch)
    const { projects } = await this.tables()
    const pid = requireString(id, 'id')
    const current = projects.get(k(pid)) as TaskProjectRecord | undefined
    if (current === undefined) throw new TodoError('todo/project-not-found', `project ${pid} not found`)
    const next: TaskProjectRecord = { ...current }
    if (p.name !== undefined) {
      const name = typeof p.name === 'string' ? p.name.trim().slice(0, 120) : ''
      if (name === '') throw invalid('name must be a non-empty string')
      next.name = name
    }
    if (p.color !== undefined) next.color = typeof p.color === 'string' && p.color.trim() !== '' ? p.color.trim() : null
    if (p.order !== undefined && Number.isFinite(Number(p.order))) next.order = Math.trunc(Number(p.order))
    next.updatedAt = this.now()
    await projects.put(k(pid), next)
    return { project: next }
  }

  async deleteProject(id?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { projects, tasks } = await this.tables()
    const pid = requireString(id, 'id')
    if (projects.get(k(pid)) === undefined) throw new TodoError('todo/project-not-found', `project ${pid} not found`)
    const ts = this.now()
    let movedTasks = 0
    let deletedTasks = 0
    for (const [key, task] of [...tasks.entries()]) {
      if ((task.projectId ?? null) !== pid) continue
      if (opts.deleteTasks === true) {
        await this.deleteSchedule(task.ai?.scheduleId)
        await tasks.delete(key)
        deletedTasks += 1
      } else {
        await tasks.put(key, { ...task, projectId: null, updatedAt: ts })
        movedTasks += 1
      }
    }
    await projects.delete(k(pid))
    return { deleted: true, movedTasks, deletedTasks }
  }

  // ── reminders ───────────────────────────────────────────────────────────────────────────────

  /**
   * Fire the reminders that are due at `now`: one `lead` receipt when `now >= dueAt - remindBeforeMin` and still
   * before `dueAt`, one `due` receipt once `now >= dueAt`. Each (task, dueAt, kind) fires at most once. Receipts
   * are kept as the newest MAX_RECEIPTS entries. Returns the newly fired receipts.
   */
  async sweepReminders(now?: unknown) {
    const nowIso = now !== undefined ? (normalizeInstant(now, 'now') as string) : this.now()
    const nowMs = Date.parse(nowIso)
    const { tasks, reminders, global } = await this.tables()
    const receipts = [...reminders.entries()].map(([, r]) => r as ReminderReceiptRecord)
    const has = (taskId: string, dueAt: string, kind: string): boolean => receipts.some(r => r.taskId === taskId && r.dueAt === dueAt && r.kind === kind)
    const fired: ReminderReceiptRecord[] = []
    for (const task of this.allTasks(tasks)) {
      if (task.status === 'done' || task.status === 'cancelled') continue
      if (typeof task.dueAt !== 'string' || task.dueAt === '') continue
      const dueMs = Date.parse(task.dueAt)
      if (!Number.isFinite(dueMs)) continue
      const leadMin = Number(task.remindBeforeMin)
      const leadMs = Number.isFinite(leadMin) && leadMin > 0 ? dueMs - leadMin * 60_000 : null
      let kind: 'due' | 'lead' | null = null
      if (nowMs >= dueMs) {
        if (!has(task.id, task.dueAt, 'due')) kind = 'due'
      } else if (leadMs !== null && nowMs >= leadMs) {
        if (!has(task.id, task.dueAt, 'lead')) kind = 'lead'
      }
      if (kind === null) continue
      this.receiptSeq = (this.receiptSeq + 1) % 46656
      const stamp = Date.parse(nowIso).toString(36).padStart(9, '0')
      const receipt: ReminderReceiptRecord = {
        id: `rem-${stamp}-${this.receiptSeq.toString(36).padStart(3, '0')}-${randomUUID().slice(0, 4)}`,
        taskId: task.id,
        firedAt: nowIso,
        kind,
        dueAt: task.dueAt,
        title: task.title ?? '',
      }
      await reminders.put(k(receipt.id), receipt)
      receipts.push(receipt)
      fired.push(receipt)
    }
    if (receipts.length > MAX_RECEIPTS) {
      const sorted = receipts.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      for (const r of sorted.slice(0, receipts.length - MAX_RECEIPTS)) await reminders.delete(k(r.id))
    }
    await global.set({ ...(global.get() ?? {}), schemaVersion: 1, lastSweepAt: nowIso })
    this.lastSweep = { at: nowIso, fired: fired.length }
    return {
      now: nowIso,
      firedCount: fired.length,
      fired: fired.map(r => ({ id: r.id, taskId: r.taskId, title: r.title, kind: r.kind, dueAt: r.dueAt ?? null, firedAt: r.firedAt })),
    }
  }

  /** Recent reminder receipts (newest first) + the missed-during-downtime summary (due receipts fired late). */
  async reminders(options?: unknown) {
    const opts = asObject(options)
    const { reminders, global } = await this.tables()
    const limit = clampInt(opts.limit, 50, 1, 500)
    let list = [...reminders.entries()].map(([, r]) => r as ReminderReceiptRecord)
    if (typeof opts.taskId === 'string' && opts.taskId !== '') list = list.filter(r => r.taskId === opts.taskId)
    list.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    const g = global.get() ?? {}
    const missed = list
      .filter(r => {
        if (r.kind !== 'due' || !r.dueAt) return false
        const due = Date.parse(r.dueAt)
        const fired = Date.parse(r.firedAt)
        return Number.isFinite(due) && Number.isFinite(fired) && fired - due > MISSED_GRACE_MS
      })
      .map(r => ({ id: r.id, taskId: r.taskId, title: r.title, dueAt: r.dueAt ?? null, firedAt: r.firedAt }))
    return {
      receipts: list.slice(0, limit).map(r => ({ ...r, dueAt: r.dueAt ?? null })),
      total: list.length,
      lastSweepAt: typeof g.lastSweepAt === 'string' ? g.lastSweepAt : this.lastSweep?.at ?? null,
      missed,
    }
  }

  /** Boot sweep (once, awaited by Service.init): overdue reminders are summarized into receipts. Never throws. */
  async bootSweep(): Promise<{ firedCount: number }> {
    try {
      const result = await this.sweepReminders()
      return { firedCount: result.firedCount }
    } catch (error) {
      this.warn(`boot reminder sweep failed: ${errorMessage(error)}`)
      return { firedCount: 0 }
    }
  }

  /** Optional interval sweep while the app runs (default every 30s; unref'd; `reminderTimer:false` disables). */
  startReminderLoop(): void {
    try {
      if (this.config.reminderTimer === false) return
      const ms = Number.isFinite(Number(this.config.reminderTimerMs)) ? Math.max(1000, Math.trunc(Number(this.config.reminderTimerMs))) : 30_000
      const timer = setInterval(() => {
        try {
          Promise.resolve(this.sweepReminders()).catch(error => this.warn(`reminder sweep failed: ${errorMessage(error)}`))
        } catch (error) {
          this.warn(`reminder sweep failed: ${errorMessage(error)}`)
        }
      }, ms)
      if (typeof timer.unref === 'function') timer.unref()
      this.timer = timer
    } catch (error) {
      this.warn(`reminder loop not started: ${errorMessage(error)}`)
    }
  }

  // ── stats ───────────────────────────────────────────────────────────────────────────────────

  async stats() {
    const { tasks, projects, reminders } = await this.tables()
    const nowMs = Date.parse(this.now())
    const counts: Record<string, number> = { inbox: 0, todo: 0, doing: 0, done: 0, cancelled: 0 }
    let overdue = 0
    let withReminders = 0
    const tags = new Map<string, number>()
    for (const task of this.allTasks(tasks)) {
      if (typeof task.status === 'string' && counts[task.status] !== undefined) counts[task.status] += 1
      if ((task.status === 'todo' || task.status === 'doing' || task.status === 'inbox') && task.dueAt) {
        const due = Date.parse(task.dueAt)
        if (Number.isFinite(due) && due < nowMs) overdue += 1
      }
      if (Number(task.remindBeforeMin) > 0 && task.dueAt) withReminders += 1
      for (const tag of Array.isArray(task.tags) ? task.tags : []) tags.set(tag, (tags.get(tag) ?? 0) + 1)
    }
    return {
      total: Object.values(counts).reduce((a, b) => a + b, 0),
      counts,
      overdue,
      withReminders,
      projects: projects.size,
      receipts: reminders.size,
      tags: [...tags.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => (b.count !== a.count ? b.count - a.count : a.tag.localeCompare(b.tag))),
    }
  }
}
