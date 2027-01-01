/**
 * @mychat/kernel-todo — `todo` Remote namespace + agent tools `todo_add / todo_list / todo_update /
 * todo_complete` (00-FREEZE §5.2 #23, 03 §4.2; owner W6-D).
 *
 * Domain: `mychat_tasks` (per-record: tasks / projects / reminders + global). AI automation is delegated to DSH
 * `ctx.schedule` (optional service; failures are recorded on the task, never thrown from create/update).
 * Emits `task.created` / `task.completed` via `mychat/app-event` (+ dot-name channel, same payload object).
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { TodoCore, TodoError, PACKAGE } from './core'
import type { TodoConfig } from './core'
import { createTodoTools, TODO_TOOL_NAMES } from './tool'

export { TodoCore, TodoError, PACKAGE }
export { nextOccurrence, expandOccurrences, parseRRule, isValidRRule } from './rrule'
export { emitAppEvent } from './events'

function toRemoteError(error: unknown, fallbackCode: string, fallbackMessage: string): RemoteError {
  if (error !== null && typeof error === 'object' && (error as { isDSHRemoteError?: unknown }).isDSHRemoteError === true) return error as RemoteError
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (error instanceof TodoError) return new RemoteError(error.code, message.length > 0 ? message : fallbackMessage)
  const rawCode = (error as { code?: unknown } | null | undefined)?.code
  const code = typeof rawCode === 'string' && rawCode.includes('/') ? rawCode : fallbackCode
  return new RemoteError(code, message.length > 0 ? message : fallbackMessage)
}

export class TodoKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core: TodoCore | undefined
  private readonly config: TodoConfig
  private toolsRegistered: string[] = []

  constructor(ctx: Context, config: TodoConfig = {}) {
    super(ctx, 'todo')
    this.config = config !== null && typeof config === 'object' ? config : {}
  }

  private get c(): TodoCore {
    if (this.core === undefined) this.core = new TodoCore(this.ctx as any, this.config)
    return this.core
  }

  async [Service.init](): Promise<void> {
    const ctx = this.ctx as any
    this.c
    ctx.effect(
      () => async () => {
        await this.c.dispose()
      },
      'kernel-todo.dispose'
    )
    // Boot sweep: overdue reminders are summarized once; the interval keeps firing reminders while running.
    await this.c.bootSweep()
    this.c.startReminderLoop()
    try {
      ctx.inject(['tools'], (toolCtx: any) => {
        try {
          if (!toolCtx.tools || typeof toolCtx.tools.register !== 'function') return
          const registered: string[] = []
          for (const tool of createTodoTools(this.c)) {
            const dispose = toolCtx.tools.register(tool)
            registered.push(tool.name)
            toolCtx.effect(
              () => () => {
                try {
                  if (typeof dispose === 'function') dispose()
                } catch {
                  /* best effort */
                }
                this.toolsRegistered = this.toolsRegistered.filter(n => n !== tool.name)
              },
              `kernel-todo.${tool.name}.dispose`
            )
          }
          this.toolsRegistered = registered
        } catch (error) {
          toolCtx.logger?.warn?.(`kernel-todo: cannot register tools: ${String((error as Error)?.message ?? error)}`)
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`kernel-todo: tools service injection failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  ping() {
    return { pong: true, namespace: 'todo', package: PACKAGE, stub: false, implemented: true, tools: this.toolsRegistered.filter(n => (TODO_TOOL_NAMES as readonly string[]).includes(n)) }
  }

  // ── tasks ────────────────────────────────────────────────────────────────────────────────────

  async list(options?: unknown) {
    try {
      return await this.c.list(options)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.list failed')
    }
  }

  async get(id?: unknown) {
    try {
      return await this.c.get(id)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.get failed')
    }
  }

  async create(input?: unknown) {
    try {
      return await this.c.create(input)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.create failed')
    }
  }

  async update(id?: unknown, patch?: unknown) {
    try {
      return await this.c.update(id, patch)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.update failed')
    }
  }

  async complete(id?: unknown, options?: unknown) {
    try {
      return await this.c.complete(id, options)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.complete failed')
    }
  }

  async reopen(id?: unknown) {
    try {
      return await this.c.reopen(id)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.reopen failed')
    }
  }

  async delete(id?: unknown) {
    try {
      return await this.c.delete(id)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.delete failed')
    }
  }

  async move(id?: unknown, options?: unknown) {
    try {
      return await this.c.move(id, options)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.move failed')
    }
  }

  async reschedule(id?: unknown, dueAt?: unknown, options?: unknown) {
    try {
      return await this.c.reschedule(id, dueAt, options)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.reschedule failed')
    }
  }

  // ── AI automation (ctx.schedule) ────────────────────────────────────────────────────────────

  async setAi(id?: unknown, ai?: unknown) {
    try {
      return await this.c.setAi(id, ai)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.setAi failed')
    }
  }

  async armAi(id?: unknown, options?: unknown) {
    try {
      return await this.c.armAi(id, options)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.armAi failed')
    }
  }

  async runAiNow(id?: unknown, options?: unknown) {
    try {
      return await this.c.runAiNow(id, options)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.runAiNow failed')
    }
  }

  async aiRuns(id?: unknown, options?: unknown) {
    try {
      return await this.c.aiRuns(id, options)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.aiRuns failed')
    }
  }

  // ── projects ────────────────────────────────────────────────────────────────────────────────

  async listProjects() {
    try {
      return await this.c.listProjects()
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.listProjects failed')
    }
  }

  async createProject(input?: unknown) {
    try {
      return await this.c.createProject(input)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.createProject failed')
    }
  }

  async updateProject(id?: unknown, patch?: unknown) {
    try {
      return await this.c.updateProject(id, patch)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.updateProject failed')
    }
  }

  async deleteProject(id?: unknown, options?: unknown) {
    try {
      return await this.c.deleteProject(id, options)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.deleteProject failed')
    }
  }

  // ── reminders / stats ───────────────────────────────────────────────────────────────────────

  async reminders(options?: unknown) {
    try {
      return await this.c.reminders(options)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.reminders failed')
    }
  }

  async sweepReminders(now?: unknown) {
    try {
      return await this.c.sweepReminders(now)
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.sweepReminders failed')
    }
  }

  async stats() {
    try {
      return await this.c.stats()
    } catch (error) {
      throw toRemoteError(error, 'todo/internal', 'todo.stats failed')
    }
  }

  // ── in-process aliases (workflow steps / scripts via ctx.get('todo')) ──────────────────────

  async addTask(input?: unknown) {
    return this.create(input)
  }

  async createTask(input?: unknown) {
    return this.create(input)
  }

  async completeTask(id?: unknown, options?: unknown) {
    return this.complete(id, options)
  }

  async getTask(id?: unknown) {
    return this.get(id)
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'list', invocation: { kind: 'direct' } },
      { method: 'get', invocation: { kind: 'direct' } },
      { method: 'create', invocation: { kind: 'direct' } },
      { method: 'update', invocation: { kind: 'direct' } },
      { method: 'complete', invocation: { kind: 'direct' } },
      { method: 'reopen', invocation: { kind: 'direct' } },
      { method: 'delete', invocation: { kind: 'direct' } },
      { method: 'move', invocation: { kind: 'direct' } },
      { method: 'reschedule', invocation: { kind: 'direct' } },
      { method: 'setAi', invocation: { kind: 'direct' } },
      { method: 'armAi', invocation: { kind: 'direct' } },
      { method: 'runAiNow', invocation: { kind: 'direct' } },
      { method: 'aiRuns', invocation: { kind: 'direct' } },
      { method: 'listProjects', invocation: { kind: 'direct' } },
      { method: 'createProject', invocation: { kind: 'direct' } },
      { method: 'updateProject', invocation: { kind: 'direct' } },
      { method: 'deleteProject', invocation: { kind: 'direct' } },
      { method: 'reminders', invocation: { kind: 'direct' } },
      { method: 'sweepReminders', invocation: { kind: 'direct' } },
      { method: 'stats', invocation: { kind: 'direct' } },
    ])
  }
}

export default TodoKernel
