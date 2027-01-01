// panels/todo/types.ts — 待办（含「自动化」tab）面板领域类型（W9-B）。
// 形状对齐 docs/kernel-namespaces.md §5 `todo` 节（W6-D kernel-todo）与 `workflows` 节（W6-A kernel-workflows）
// 以及 docs/workflow-contract.md §2；所有字段都经 api.ts 防御式归一（坏响应不崩）。

/** 任务状态（kernel-todo TaskStatus）。 */
export type TaskStatus = "inbox" | "todo" | "doing" | "done" | "cancelled";
export const TASK_STATUSES: readonly TaskStatus[] = ["inbox", "todo", "doing", "done", "cancelled"];

/** 优先级 0..3（0 = 无，3 = 最高）。 */
export type TaskPriority = 0 | 1 | 2 | 3;

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

/** AI 自动化的单次运行回执（task.ai.runs[]）。 */
export interface TaskAiRun {
  at: string;
  scheduleId: string | null;
  ok: boolean;
  conversationId: string | null;
  code: string | null;
}

export type AiDelivery = "session" | "new_once" | "new";

/** 任务 → 自动化（交给 AI 执行；kernel-todo 委托 DSH `ctx.schedule`）。 */
export interface TaskAi {
  instruction: string;
  scheduleId: string | null;
  delivery: AiDelivery;
  sessionId: string | null;
  lastRunAt: string | null;
  lastRunConversationId: string | null;
  lastError: string | null;
  runs: TaskAiRun[];
}

export interface TaskLinks {
  sessionId?: string;
  noteId?: string;
}

/** mychat_tasks.tasks 记录（视图）。 */
export interface Task {
  id: string;
  title: string;
  notesMd: string;
  checklist: ChecklistItem[];
  dueAt: string | null;
  tz: string;
  remindBeforeMin: number | null;
  rrule: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  tags: string[];
  projectId: string | null;
  links: TaskLinks;
  ai: TaskAi | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  order: number;
}

/** mychat_tasks.projects 记录。 */
export interface TaskProject {
  id: string;
  name: string;
  color: string | null;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export interface ReminderReceipt {
  id: string;
  taskId: string;
  title: string;
  kind: string;
  dueAt: string | null;
  firedAt: string;
}

/** `todo/list` 的 options。 */
export interface TaskListOptions {
  status?: TaskStatus | TaskStatus[];
  projectId?: string;
  tag?: string;
  hideDone?: boolean;
  from?: string;
  to?: string;
}

/** `todo/create` 的 input。 */
export interface TaskCreateInput {
  title: string;
  notesMd?: string;
  checklist?: Array<{ id?: string; text: string; done?: boolean }>;
  dueAt?: string | null;
  tz?: string;
  remindBeforeMin?: number | null;
  rrule?: string | null;
  priority?: number;
  status?: TaskStatus;
  tags?: string[];
  projectId?: string | null;
  links?: TaskLinks | null;
  ai?: TaskAiInput | null;
}

/** `todo/update` 的 patch（部分字段；null 清空可空字段）。 */
export interface TaskUpdateInput {
  title?: string;
  notesMd?: string;
  checklist?: Array<{ id?: string; text: string; done?: boolean }>;
  dueAt?: string | null;
  tz?: string;
  remindBeforeMin?: number | null;
  rrule?: string | null;
  priority?: number;
  status?: TaskStatus;
  tags?: string[];
  projectId?: string | null;
  links?: TaskLinks | null;
  ai?: TaskAiInput | null;
}

/** `todo/setAi` 的 ai 入参。 */
export interface TaskAiInput {
  instruction: string;
  delivery?: AiDelivery;
  sessionId?: string;
  scheduleId?: string;
}

export interface CompleteResult {
  task: Task;
  nextTask: Task | null;
  alreadyDone: boolean;
}

export interface ArmAiResult {
  task: Task;
  ok: boolean;
  scheduleId: string | null;
  error: string | null;
}

export interface RunAiResult {
  ok: boolean;
  task: Task;
  run: TaskAiRun;
  scheduleId: string | null;
  error: string | null;
}

export interface AiScheduleView {
  id: string;
  title: string;
  kind: string | null;
  status: string;
  scheduledAt: string | null;
  lastDelivery: string | null;
  nextAt: string | null;
}

export interface AiRunsResult {
  task: Task;
  available: boolean;
  scheduleId: string | null;
  runs: TaskAiRun[];
  schedule: AiScheduleView | null;
  deliveries: unknown[];
  nextAt: string | null;
}

/** 面板侧结构化错误（code = 内核业务码 / 传输码 / 面板 bad-response）。 */
export interface TodoErrorInfo {
  code: string;
  message: string;
}

// ── 自动化（workflows ns）───────────────────────────────────────────────────

export type TriggerKind = "schedule" | "manual" | "event" | "app-start" | "inbox";

export interface WorkflowTrigger {
  kind: TriggerKind | string;
  timing?: unknown;
  target?: unknown;
  event?: string;
  filter?: Record<string, string>;
  dir?: string;
}

export interface WorkflowStep {
  id: string;
  name?: string;
  type: string;
  config: Record<string, unknown>;
  continueOnError?: boolean;
  when?: string;
}

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "skipped";

export interface RunSummary {
  runId: string;
  status: RunStatus | string;
  startedAt: number;
  finishedAt: number | null;
  triggerKind: string;
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  steps: WorkflowStep[];
  variables: Record<string, string>;
  createdAt: number;
  updatedAt: number;
  scheduleId: string | null;
  lastRun: RunSummary | null;
}

export interface RunStep {
  stepId: string;
  status: string;
  output: string;
  error: string;
  startedAt: number | null;
  finishedAt: number | null;
  sessionId: string | null;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowName: string;
  triggerKind: string;
  triggerAt: number | null;
  status: RunStatus | string;
  startedAt: number;
  finishedAt: number | null;
  steps: RunStep[];
}

export interface WorkflowEventCatalog {
  eventNames: string[];
  triggerKinds: string[];
  stepTypes: string[];
  features: Record<string, boolean>;
}
