/**
 * Agent tools for todo (04-waves §5 W6-D): `todo_add`, `todo_list`, `todo_update`, `todo_complete`.
 * Registered on the root tool registry by kernel-todo; writes follow the session's tool approval policy.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const TODO_TOOL_NAMES = ['todo_add', 'todo_list', 'todo_update', 'todo_complete'] as const

export interface TodoToolDeps {
  create(input: unknown): Promise<any>
  list(options?: unknown): Promise<any>
  update(id: string, patch: unknown): Promise<any>
  complete(id: string, options?: unknown): Promise<any>
  reopen(id: string): Promise<any>
}

const str = (description: string, required = false): Record<string, unknown> => (required ? { type: 'string', required: true, description } : { type: 'string', description })
const strArray = (description: string): Record<string, unknown> => ({ type: 'array', items: { type: 'string' }, description })
const int = (description: string): Record<string, unknown> => ({ type: 'integer', description })

function briefTask(task: any) {
  return {
    id: String(task.id),
    title: String(task.title ?? ''),
    status: String(task.status ?? 'todo'),
    ...(task.dueAt ? { dueAt: String(task.dueAt) } : {}),
    priority: Number(task.priority) || 0,
    ...(task.projectId ? { projectId: String(task.projectId) } : {}),
    tags: Array.isArray(task.tags) ? task.tags.map(String) : [],
  }
}

function taskLine(task: any, nowMs: number): string {
  const due = task.dueAt ? Date.parse(task.dueAt) : NaN
  const flag = Number.isFinite(due) && due < nowMs && task.status !== 'done' && task.status !== 'cancelled' ? ' [OVERDUE]' : ''
  const dueText = task.dueAt ? ` due ${task.dueAt}` : ''
  const prio = Number(task.priority) > 0 ? ` P${task.priority}` : ''
  return `- [${task.id}] ${task.title} (${task.status}${dueText}${prio})${flag}${task.tags?.length ? ` #${task.tags.join(' #')}` : ''}`
}

function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function createTodoTools(deps: TodoToolDeps): any[] {
  const addTool = defineTool({
    name: 'todo_add',
    host: 'independent',
    description:
      "Create one task in the user's my-chat planner (todo). Use when the user asks to remember a task, deadline or reminder (e.g. '帮我记一下明天十点交报告'). Provide dueAt as an ISO-8601 date-time when a date/time is mentioned; optional rrule makes it recurring.",
    parameters: {
      title: str('Short task title.', true),
      notesMd: str('Optional longer note / details in Markdown.'),
      dueAt: str('Optional due date-time as ISO-8601 (e.g. 2027-01-05T10:00:00+08:00 or ...Z).'),
      priority: int('Optional priority: 0 none (default), 1 low, 2 medium, 3 high.'),
      tags: strArray('Optional tags.'),
      projectId: str('Optional project id to place the task in.'),
      rrule: str('Optional RFC 5545 recurrence rule (e.g. "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10").'),
      remindBeforeMin: int('Optional reminder lead time in minutes before dueAt (0 = at due time).'),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          title: { type: 'string', required: true },
          status: { type: 'string', required: true },
          dueAt: { type: 'string' },
          priority: { type: 'integer', required: true },
          tags: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: `Added task ${value.id}: ${value.title}${value.dueAt ? ` (due ${value.dueAt})` : ''}${value.tags.length ? ` #${value.tags.join(' #')}` : ''}` }],
    },
    async execute(args: any) {
      const input: Record<string, unknown> = { title: args?.title }
      if (typeof args?.notesMd === 'string' && args.notesMd !== '') input.notesMd = args.notesMd
      if (typeof args?.dueAt === 'string' && args.dueAt.trim() !== '') input.dueAt = args.dueAt.trim()
      if (args?.priority !== undefined && args?.priority !== null) input.priority = args.priority
      if (Array.isArray(args?.tags)) input.tags = args.tags
      if (typeof args?.projectId === 'string' && args.projectId !== '') input.projectId = args.projectId
      if (typeof args?.rrule === 'string' && args.rrule.trim() !== '') input.rrule = args.rrule.trim()
      if (args?.remindBeforeMin !== undefined && args?.remindBeforeMin !== null) input.remindBeforeMin = args.remindBeforeMin
      const created = await deps.create(input)
      const task = created.task
      return { id: String(task.id), title: String(task.title), status: String(task.status), ...(task.dueAt ? { dueAt: String(task.dueAt) } : {}), priority: Number(task.priority) || 0, tags: Array.isArray(task.tags) ? task.tags.map(String) : [] }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Add task', kind: 'write', rawInput: args?.title }),
  })

  const listTool = defineTool({
    name: 'todo_list',
    host: 'independent',
    description: "List the user's my-chat tasks. `scope`: inbox (unprocessed), today (due today), upcoming (due after today), overdue (past due and still open), done (completed), all (default). Both open and completed counts are visible; ids can be passed to todo_update/todo_complete.",
    parameters: {
      scope: str('Optional filter: inbox | today | upcoming | overdue | done | all (default all).'),
      projectId: str('Optional project id filter.'),
      tag: str('Optional exact tag filter.'),
      limit: int('Maximum number of tasks to return (default 30, max 100).'),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tasks: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                status: { type: 'string', required: true },
                dueAt: { type: 'string' },
                priority: { type: 'integer', required: true },
                projectId: { type: 'string' },
                tags: { type: 'array', required: true, items: { type: 'string' } },
              },
            },
          },
          count: { type: 'integer', required: true },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: value.count === 0 ? 'todo_list: no tasks.' : value.tasks.map((t: any) => taskLine(t, Date.now())).join('\n') }],
    },
    async execute(args: any) {
      const scope = typeof args?.scope === 'string' ? args.scope.trim().toLowerCase() : 'all'
      const limit = Number.isFinite(args?.limit) ? Math.min(Math.max(Math.trunc(args.limit), 1), 100) : 30
      const options: Record<string, unknown> = {}
      if (typeof args?.projectId === 'string' && args.projectId !== '') options.projectId = args.projectId
      if (typeof args?.tag === 'string' && args.tag !== '') options.tag = args.tag
      const listed = await deps.list(options)
      const nowMs = Date.now()
      const dayStart = startOfDay(nowMs)
      const dayEnd = dayStart + 86_400_000
      const all = listed.tasks ?? []
      let filtered = all
      if (scope === 'inbox') filtered = all.filter((t: any) => t.status === 'inbox')
      else if (scope === 'done') filtered = all.filter((t: any) => t.status === 'done')
      else if (scope === 'overdue') filtered = all.filter((t: any) => t.status !== 'done' && t.status !== 'cancelled' && t.dueAt && Date.parse(t.dueAt) < nowMs)
      else if (scope === 'today') filtered = all.filter((t: any) => t.status !== 'done' && t.status !== 'cancelled' && t.dueAt && Date.parse(t.dueAt) >= dayStart && Date.parse(t.dueAt) < dayEnd)
      else if (scope === 'upcoming') filtered = all.filter((t: any) => t.status !== 'done' && t.status !== 'cancelled' && t.dueAt && Date.parse(t.dueAt) >= dayEnd)
      const tasks = filtered.slice(0, limit).map(briefTask)
      return { tasks, count: tasks.length }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'List tasks', kind: 'read', rawInput: args?.scope }),
  })

  const updateTool = defineTool({
    name: 'todo_update',
    host: 'independent',
    description: "Update an existing my-chat task by id: title, notes, due date (ISO-8601; empty string clears it), status (inbox|todo|doing|done|cancelled), priority (0-3), tags, project, recurrence rule (empty string clears it) or reminder lead time.",
    parameters: {
      id: str('The task id to update.', true),
      title: str('New title.'),
      notesMd: str('New notes (Markdown, replaces the existing notes).'),
      dueAt: str('New due date-time as ISO-8601, or "" to clear the due date.'),
      status: str('New status: inbox | todo | doing | done | cancelled.'),
      priority: int('New priority 0-3.'),
      tags: strArray('New full tag list.'),
      projectId: str('Project id to move to, or "" to remove from a project.'),
      rrule: str('New RFC 5545 recurrence rule, or "" to stop recurring.'),
      remindBeforeMin: int('New reminder lead time in minutes (0 = at due time).'),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          title: { type: 'string', required: true },
          status: { type: 'string', required: true },
          dueAt: { type: 'string' },
          priority: { type: 'integer', required: true },
          updatedAt: { type: 'string', required: true },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: `Updated task ${value.id}: ${value.title} (${value.status}${value.dueAt ? `, due ${value.dueAt}` : ''})` }],
    },
    async execute(args: any) {
      const patch: Record<string, unknown> = {}
      if (typeof args?.title === 'string' && args.title.trim() !== '') patch.title = args.title
      if (typeof args?.notesMd === 'string') patch.notesMd = args.notesMd
      if (typeof args?.dueAt === 'string') patch.dueAt = args.dueAt.trim() === '' ? null : args.dueAt.trim()
      if (typeof args?.status === 'string' && args.status.trim() !== '') patch.status = args.status.trim()
      if (args?.priority !== undefined && args?.priority !== null) patch.priority = args.priority
      if (Array.isArray(args?.tags)) patch.tags = args.tags
      if (typeof args?.projectId === 'string') patch.projectId = args.projectId.trim() === '' ? null : args.projectId.trim()
      if (typeof args?.rrule === 'string') patch.rrule = args.rrule.trim() === '' ? null : args.rrule.trim()
      if (args?.remindBeforeMin !== undefined && args?.remindBeforeMin !== null) patch.remindBeforeMin = args.remindBeforeMin
      const updated = await deps.update(args.id, patch)
      const task = updated.task
      return { id: String(task.id), title: String(task.title), status: String(task.status), ...(task.dueAt ? { dueAt: String(task.dueAt) } : {}), priority: Number(task.priority) || 0, updatedAt: String(task.updatedAt ?? '') }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Update task', kind: 'write', rawInput: args?.id }),
  })

  const completeTool = defineTool({
    name: 'todo_complete',
    host: 'independent',
    description: "Mark one my-chat task as done (or reopen it with reopen=true). Recurring tasks (rrule) automatically produce their next occurrence, whose id is returned as nextTaskId.",
    parameters: {
      id: str('The task id to complete.', true),
      reopen: { type: 'boolean', description: 'When true, reopen a completed task instead of completing it.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          title: { type: 'string', required: true },
          status: { type: 'string', required: true },
          completedAt: { type: 'string' },
          nextTaskId: { type: 'string' },
          nextDueAt: { type: 'string' },
        },
      },
      render: (_args: any, value: any) => [
        {
          type: 'text',
          text:
            value.status === 'done'
              ? `Completed task ${value.id}: ${value.title}${value.nextTaskId ? ` — next occurrence ${value.nextTaskId}${value.nextDueAt ? ` due ${value.nextDueAt}` : ''}` : ''}`
              : `Reopened task ${value.id}: ${value.title}`,
        },
      ],
    },
    async execute(args: any) {
      if (args?.reopen === true) {
        const reopened = await deps.reopen(args.id)
        return { id: String(reopened.task.id), title: String(reopened.task.title), status: String(reopened.task.status) }
      }
      const result = await deps.complete(args.id)
      const task = result.task
      const next = result.nextTask
      return {
        id: String(task.id),
        title: String(task.title),
        status: String(task.status),
        ...(task.completedAt ? { completedAt: String(task.completedAt) } : {}),
        ...(next ? { nextTaskId: String(next.id) } : {}),
        ...(next && next.dueAt ? { nextDueAt: String(next.dueAt) } : {}),
      }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Complete task', kind: 'write', rawInput: args?.id }),
  })

  return [addTool, listTool, updateTool, completeTool]
}
