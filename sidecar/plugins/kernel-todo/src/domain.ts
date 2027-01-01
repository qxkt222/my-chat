/**
 * `mychat_tasks` storage-domain spec (00-FREEZE §5.1 #19) — per-record layout, tables
 * `tasks` / `projects` / `reminders` + global `{schemaVersion:1, lastSweepAt?}`.
 * `.passthrough()` everywhere; per-record keys go through `k()` (SAFE_KEY_RE).
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

export const checklistItemSchema = z
  .object({
    id: z.string(),
    text: z.string(),
    done: z.boolean(),
  })
  .passthrough()

export const taskAiSchema = z
  .object({
    instruction: z.string(),
    scheduleId: z.string().nullable().optional(),
    delivery: z.enum(['session', 'new_once', 'new']).optional(),
    sessionId: z.string().nullable().optional(),
    lastRunAt: z.string().nullable().optional(),
    lastRunConversationId: z.string().nullable().optional(),
    lastError: z.string().nullable().optional(),
    runs: z
      .array(
        z
          .object({
            at: z.string(),
            scheduleId: z.string().nullable().optional(),
            ok: z.boolean(),
            conversationId: z.string().nullable().optional(),
            code: z.string().nullable().optional(),
          })
          .passthrough()
      )
      .optional(),
  })
  .passthrough()

export const taskSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    notesMd: z.string(),
    checklist: z.array(checklistItemSchema),
    dueAt: z.string().nullable(),
    tz: z.string(),
    remindBeforeMin: z.number().nullable(),
    rrule: z.string().nullable(),
    priority: z.number(),
    status: z.enum(['inbox', 'todo', 'doing', 'done', 'cancelled']),
    tags: z.array(z.string()),
    projectId: z.string().nullable(),
    links: z.object({ sessionId: z.string().optional(), noteId: z.string().optional() }).passthrough().optional(),
    ai: taskAiSchema.optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
    completedAt: z.string().nullable().optional(),
    order: z.number(),
  })
  .passthrough()

export const taskProjectSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    color: z.string().nullable().optional(),
    order: z.number(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough()

export const reminderReceiptSchema = z
  .object({
    id: z.string(),
    taskId: z.string(),
    firedAt: z.string(),
    kind: z.enum(['due', 'lead']),
    dueAt: z.string().nullable().optional(),
    title: z.string(),
  })
  .passthrough()

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()
const initialV1 = { schemaVersion: 1 as const }

export const tasksSpec = defineDomain({
  name: 'mychat_tasks',
  version: 1,
  layout: 'per-record',
  tables: {
    tasks: domainTable(taskSchema),
    projects: domainTable(taskProjectSchema),
    reminders: domainTable(reminderReceiptSchema),
  },
  global: { schema: globalV1, initial: initialV1 },
})

export interface TaskRecord {
  id: string
  title: string
  notesMd: string
  checklist: Array<{ id: string; text: string; done: boolean; [k: string]: unknown }>
  dueAt: string | null
  tz: string
  remindBeforeMin: number | null
  rrule: string | null
  priority: number
  status: 'inbox' | 'todo' | 'doing' | 'done' | 'cancelled'
  tags: string[]
  projectId: string | null
  links?: { sessionId?: string; noteId?: string; [k: string]: unknown }
  ai?: Record<string, any>
  createdAt: string
  updatedAt: string
  completedAt?: string | null
  order: number
  [k: string]: unknown
}

export interface TaskProjectRecord {
  id: string
  name: string
  color?: string | null
  order: number
  createdAt: string
  updatedAt: string
  [k: string]: unknown
}

export interface ReminderReceiptRecord {
  id: string
  taskId: string
  firedAt: string
  kind: 'due' | 'lead'
  dueAt?: string | null
  title: string
  [k: string]: unknown
}

export interface DomainTable<T> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean>
  deleteMany(keys: string[]): Promise<number>
  keys(): IterableIterator<string>
  entries(): IterableIterator<[string, T]>
  readonly size: number
}

export interface TasksDomain {
  table(name: 'tasks'): DomainTable<TaskRecord>
  table(name: 'projects'): DomainTable<TaskProjectRecord>
  table(name: 'reminders'): DomainTable<ReminderReceiptRecord>
  readonly global: { get(): Record<string, any>; set(value: Record<string, any>): Promise<void> }
  close(): Promise<void>
}
