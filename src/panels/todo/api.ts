// panels/todo/api.ts — 待办面板的内核调用面（W9-B）：`todo` ns（W6-D）+ `workflows` ns（W6-A）。
// 只经 PanelProps.kernel（rpc）；不直读域文件、不 fetch('/api')、不 invoke。
// ★ wire 契约（W7 P0 教训）：args 顶层键必须与 docs/kernel-namespaces.md 方法表的 wire args 完全一致——
//   单参 `options`/`input` 方法包一层 `{ options }` / `{ input }`；`todo/update` 等传 `{ id, patch }`；
//   零参方法传 `{}`。响应一律防御式归一，坏响应给出结构化错误码（todo/bad-response）。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import type {
  AiDelivery,
  AiRunsResult,
  AiScheduleView,
  ArmAiResult,
  ChecklistItem,
  CompleteResult,
  RunAiResult,
  RunStep,
  RunSummary,
  Task,
  TaskAi,
  TaskAiInput,
  TaskAiRun,
  TaskCreateInput,
  TaskLinks,
  TaskListOptions,
  TaskPriority,
  TaskProject,
  TaskStatus,
  TaskUpdateInput,
  TodoErrorInfo,
  Workflow,
  WorkflowRun,
  WorkflowStep,
  WorkflowTrigger,
} from "./types";

const BAD_RESPONSE = "todo/bad-response";

/** 面板侧结构化错误（code 为内核业务码或 todo/bad-response）。 */
export class TodoPanelError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "TodoPanelError";
    this.code = code;
  }
}

/** 任意抛出物 → {code, message}（DSH 风格错误带 code 字符串）。 */
export function toTodoError(err: unknown): TodoErrorInfo {
  if (err instanceof TodoPanelError) return { code: err.code, message: err.message };
  if (err instanceof Error) {
    const rec = err as unknown as { code?: unknown };
    const code = typeof rec.code === "string" ? rec.code : "";
    return { code, message: err.message };
  }
  if (typeof err === "object" && err !== null) {
    const rec = err as { code?: unknown; message?: unknown };
    return {
      code: typeof rec.code === "string" ? rec.code : "",
      message: typeof rec.message === "string" ? rec.message : String(err),
    };
  }
  return { code: "", message: err === undefined ? "" : String(err) };
}

// ── wire 实参形状 ──────────────────────────────────────────────────────────

/** 把带可选字段的 DTO 归一为纯 JSON 值（丢 undefined 字段；null 保留——dueAt/rrule/ai=null 表示清空）。 */
export function toWireValue(input: object): JsonValue {
  return JSON.parse(JSON.stringify(input)) as JsonValue;
}

/** `todo/list`、`todo/complete` 等单参 options 方法：`{ options }`。 */
export function optionsArgs(options: object): JsonObject {
  return { options: toWireValue(options) };
}

/** `todo/create`、`workflows/create` 等单参 input 方法：`{ input }`。 */
export function inputArgs(input: object): JsonObject {
  return { input: toWireValue(input) };
}

/** `todo/get`、`todo/reopen`、`todo/delete`、`workflows/get` 等单参 id 方法：`{ id }`。 */
export function idArgs(id: string): JsonObject {
  return { id };
}

// ── 归一工具 ───────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function nstr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nnum(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item !== "") out.push(item);
  }
  return out;
}

function toStatus(value: unknown): TaskStatus {
  switch (value) {
    case "inbox":
    case "todo":
    case "doing":
    case "done":
    case "cancelled":
      return value;
    default:
      return "todo";
  }
}

function toPriority(value: unknown): TaskPriority {
  if (value === 1 || value === 2 || value === 3) return value;
  return 0;
}

function toDelivery(value: unknown): AiDelivery {
  switch (value) {
    case "session":
    case "new":
    case "new_once":
      return value;
    default:
      return "new_once";
  }
}

// ── 解析器（纯函数，单测直接覆盖）─────────────────────────────────────────

export function parseChecklist(value: unknown): ChecklistItem[] {
  if (!Array.isArray(value)) return [];
  const out: ChecklistItem[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const text = str(raw.text);
    if (text === "") continue;
    out.push({ id: str(raw.id), text, done: raw.done === true });
  }
  return out;
}

export function parseLinks(value: unknown): TaskLinks {
  if (!isRecord(value)) return {};
  const out: TaskLinks = {};
  const sessionId = str(value.sessionId);
  const noteId = str(value.noteId);
  if (sessionId !== "") out.sessionId = sessionId;
  if (noteId !== "") out.noteId = noteId;
  return out;
}

function parseAiRun(raw: unknown): TaskAiRun | null {
  if (!isRecord(raw)) return null;
  const at = str(raw.at);
  if (at === "") return null;
  return {
    at,
    scheduleId: nstr(raw.scheduleId),
    ok: raw.ok === true,
    conversationId: nstr(raw.conversationId),
    code: nstr(raw.code),
  };
}

export function parseAi(value: unknown): TaskAi | null {
  if (!isRecord(value)) return null;
  const instruction = str(value.instruction).trim();
  if (instruction === "") return null;
  const runs: TaskAiRun[] = [];
  if (Array.isArray(value.runs)) {
    for (const raw of value.runs) {
      const run = parseAiRun(raw);
      if (run !== null) runs.push(run);
    }
  }
  return {
    instruction,
    scheduleId: nstr(value.scheduleId),
    delivery: toDelivery(value.delivery),
    sessionId: nstr(value.sessionId),
    lastRunAt: nstr(value.lastRunAt),
    lastRunConversationId: nstr(value.lastRunConversationId),
    lastError: nstr(value.lastError),
    runs,
  };
}

function parseTask(raw: unknown): Task | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  if (id === "") return null;
  return {
    id,
    title: str(raw.title),
    notesMd: str(raw.notesMd),
    checklist: parseChecklist(raw.checklist),
    dueAt: nstr(raw.dueAt),
    tz: str(raw.tz, "UTC") || "UTC",
    remindBeforeMin: nnum(raw.remindBeforeMin),
    rrule: nstr(raw.rrule),
    priority: toPriority(raw.priority),
    status: toStatus(raw.status),
    tags: strArray(raw.tags),
    projectId: nstr(raw.projectId),
    links: parseLinks(raw.links),
    ai: parseAi(raw.ai),
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
    completedAt: nstr(raw.completedAt),
    order: num(raw.order),
  };
}

function requireTask(raw: unknown, what: string): Task {
  const task = parseTask(raw);
  if (task === null) throw new TodoPanelError(BAD_RESPONSE, `${what} 返回格式异常（缺少 task）`);
  return task;
}

/** 解析 `{ task }` 包装（todo/get、create、update、reopen、move、reschedule、setAi）。 */
export function parseTaskResponse(value: unknown): Task {
  if (!isRecord(value)) throw new TodoPanelError(BAD_RESPONSE, "todo 返回格式异常");
  return requireTask(value.task, "todo");
}

/** 解析 `todo/list` → `{ tasks, total }`（跳过坏条目）。 */
export function parseTaskListResponse(value: unknown): { tasks: Task[]; total: number } {
  if (!isRecord(value) || !Array.isArray(value.tasks)) {
    throw new TodoPanelError(BAD_RESPONSE, "todo/list 返回格式异常（缺少 tasks）");
  }
  const tasks: Task[] = [];
  for (const raw of value.tasks) {
    const task = parseTask(raw);
    if (task !== null) tasks.push(task);
  }
  return { tasks, total: num(value.total, tasks.length) };
}

/** 解析 `todo/complete` → `{ task, nextTask, alreadyDone }`。 */
export function parseCompleteResult(value: unknown): CompleteResult {
  if (!isRecord(value)) throw new TodoPanelError(BAD_RESPONSE, "todo/complete 返回格式异常");
  const task = requireTask(value.task, "todo/complete");
  const nextTask =
    value.nextTask === null || value.nextTask === undefined ? null : parseTask(value.nextTask);
  return { task, nextTask, alreadyDone: value.alreadyDone === true };
}

/** 解析 `todo/delete` → `{ deleted }`。 */
export function parseDeleted(value: unknown): boolean {
  if (!isRecord(value)) throw new TodoPanelError(BAD_RESPONSE, "todo/delete 返回格式异常");
  return value.deleted === true;
}

/** 解析 `todo/listProjects` → `{ projects }`。 */
export function parseProjectsResponse(value: unknown): TaskProject[] {
  if (!isRecord(value) || !Array.isArray(value.projects)) {
    throw new TodoPanelError(BAD_RESPONSE, "todo/listProjects 返回格式异常（缺少 projects）");
  }
  const out: TaskProject[] = [];
  for (const raw of value.projects) {
    if (!isRecord(raw)) continue;
    const id = str(raw.id);
    if (id === "") continue;
    out.push({
      id,
      name: str(raw.name, id) || id,
      color: nstr(raw.color),
      order: num(raw.order),
      createdAt: str(raw.createdAt),
      updatedAt: str(raw.updatedAt),
    });
  }
  return out;
}

/** 解析 `todo/createProject` / `todo/updateProject` → `{ project }`。 */
export function parseProjectResponse(value: unknown): TaskProject {
  if (!isRecord(value) || !isRecord(value.project)) {
    throw new TodoPanelError(BAD_RESPONSE, "todo 返回格式异常（缺少 project）");
  }
  const raw = value.project;
  const id = str(raw.id);
  if (id === "") throw new TodoPanelError(BAD_RESPONSE, "todo 返回的 project 缺少 id");
  return {
    id,
    name: str(raw.name, id) || id,
    color: nstr(raw.color),
    order: num(raw.order),
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

/** 解析 `todo/armAi` → `{ task, ok, scheduleId, error }`。 */
export function parseArmAiResult(value: unknown): ArmAiResult {
  if (!isRecord(value)) throw new TodoPanelError(BAD_RESPONSE, "todo/armAi 返回格式异常");
  return {
    task: requireTask(value.task, "todo/armAi"),
    ok: value.ok === true,
    scheduleId: nstr(value.scheduleId),
    error: nstr(value.error),
  };
}

/** 解析 `todo/runAiNow` → `{ ok, task, run, scheduleId, error? }`。 */
export function parseRunAiResult(value: unknown): RunAiResult {
  if (!isRecord(value)) throw new TodoPanelError(BAD_RESPONSE, "todo/runAiNow 返回格式异常");
  const task = requireTask(value.task, "todo/runAiNow");
  const run = parseAiRun(value.run) ?? {
    at: str(value.run) || task.updatedAt,
    scheduleId: nstr(value.scheduleId),
    ok: value.ok === true,
    conversationId: null,
    code: nstr(value.error),
  };
  return {
    ok: value.ok === true,
    task,
    run,
    scheduleId: nstr(value.scheduleId),
    error: nstr(value.error),
  };
}

function parseScheduleView(value: unknown): AiScheduleView | null {
  if (!isRecord(value)) return null;
  const id = str(value.id);
  if (id === "") return null;
  return {
    id,
    title: str(value.title),
    kind: nstr(value.kind),
    status: str(value.status, "unknown") || "unknown",
    scheduledAt: nstr(value.scheduledAt),
    lastDelivery: nstr(value.lastDelivery),
    nextAt: nstr(value.nextAt),
  };
}

/** 解析 `todo/aiRuns` → `{ task, available, scheduleId, runs, schedule, deliveries, nextAt }`。 */
export function parseAiRunsResult(value: unknown): AiRunsResult {
  if (!isRecord(value)) throw new TodoPanelError(BAD_RESPONSE, "todo/aiRuns 返回格式异常");
  const runs: TaskAiRun[] = [];
  if (Array.isArray(value.runs)) {
    for (const raw of value.runs) {
      const run = parseAiRun(raw);
      if (run !== null) runs.push(run);
    }
  }
  return {
    task: requireTask(value.task, "todo/aiRuns"),
    available: value.available === true,
    scheduleId: nstr(value.scheduleId),
    runs,
    schedule: parseScheduleView(value.schedule),
    deliveries: Array.isArray(value.deliveries) ? value.deliveries : [],
    nextAt: nstr(value.nextAt),
  };
}

// ── todo 内核调用 ──────────────────────────────────────────────────────────

/** `todo/list` → `{ tasks, total }`。wire args：`['options']` → `{ options }`。 */
export async function listTasks(
  kernel: KernelClient,
  options: TaskListOptions = {}
): Promise<{ tasks: Task[]; total: number }> {
  return parseTaskListResponse(await kernel.rpc<JsonValue>("todo", "list", optionsArgs(options)));
}

/** `todo/get`。wire args：`['id']` → `{ id }`。 */
export async function getTask(kernel: KernelClient, id: string): Promise<Task> {
  return parseTaskResponse(await kernel.rpc<JsonValue>("todo", "get", idArgs(id)));
}

/** `todo/create`。wire args：`['input']` → `{ input }`。 */
export async function createTask(kernel: KernelClient, input: TaskCreateInput): Promise<Task> {
  return parseTaskResponse(await kernel.rpc<JsonValue>("todo", "create", inputArgs(input)));
}

/** `todo/update`。wire args：`['id','patch']` → `{ id, patch }`。 */
export async function updateTask(
  kernel: KernelClient,
  id: string,
  patch: TaskUpdateInput
): Promise<Task> {
  return parseTaskResponse(
    await kernel.rpc<JsonValue>("todo", "update", { id, patch: toWireValue(patch) })
  );
}

/** `todo/complete`。wire args：`['id','options']` → `{ id, options }`。 */
export async function completeTask(
  kernel: KernelClient,
  id: string,
  options: { now?: string } = {}
): Promise<CompleteResult> {
  return parseCompleteResult(
    await kernel.rpc<JsonValue>("todo", "complete", { id, options: toWireValue(options) })
  );
}

/** `todo/reopen`。wire args：`['id']` → `{ id }`。 */
export async function reopenTask(kernel: KernelClient, id: string): Promise<Task> {
  return parseTaskResponse(await kernel.rpc<JsonValue>("todo", "reopen", idArgs(id)));
}

/** `todo/delete`。wire args：`['id']` → `{ id }`。 */
export async function deleteTask(kernel: KernelClient, id: string): Promise<boolean> {
  return parseDeleted(await kernel.rpc<JsonValue>("todo", "delete", idArgs(id)));
}

/** `todo/move`。wire args：`['id','options']` → `{ id, options }`。 */
export async function moveTask(
  kernel: KernelClient,
  id: string,
  options: { projectId?: string | null; status?: TaskStatus }
): Promise<Task> {
  return parseTaskResponse(
    await kernel.rpc<JsonValue>("todo", "move", { id, options: toWireValue(options) })
  );
}

/** `todo/reschedule`。wire args：`['id','dueAt','options']` → `{ id, dueAt, options }`。 */
export async function rescheduleTask(
  kernel: KernelClient,
  id: string,
  dueAt: string | null,
  options: { remindBeforeMin?: number | null; rrule?: string | null } = {}
): Promise<Task> {
  return parseTaskResponse(
    await kernel.rpc<JsonValue>("todo", "reschedule", {
      id,
      dueAt,
      options: toWireValue(options),
    })
  );
}

/** `todo/setAi`。wire args：`['id','ai']` → `{ id, ai }`（ai=null 清空）。 */
export async function setTaskAi(
  kernel: KernelClient,
  id: string,
  ai: TaskAiInput | null
): Promise<Task> {
  return parseTaskResponse(
    await kernel.rpc<JsonValue>("todo", "setAi", {
      id,
      ai: ai === null ? null : toWireValue(ai),
    })
  );
}

/** `todo/armAi`。wire args：`['id','options']` → `{ id, options }`。 */
export async function armTaskAi(
  kernel: KernelClient,
  id: string,
  options: { at?: string } = {}
): Promise<ArmAiResult> {
  return parseArmAiResult(
    await kernel.rpc<JsonValue>("todo", "armAi", { id, options: toWireValue(options) })
  );
}

/** `todo/runAiNow`。wire args：`['id','options']` → `{ id, options }`。 */
export async function runTaskAiNow(
  kernel: KernelClient,
  id: string,
  options: { now?: string } = {}
): Promise<RunAiResult> {
  return parseRunAiResult(
    await kernel.rpc<JsonValue>("todo", "runAiNow", { id, options: toWireValue(options) })
  );
}

/** `todo/aiRuns`。wire args：`['id','options']` → `{ id, options }`。 */
export async function getTaskAiRuns(
  kernel: KernelClient,
  id: string,
  options: { limit?: number } = {}
): Promise<AiRunsResult> {
  return parseAiRunsResult(
    await kernel.rpc<JsonValue>("todo", "aiRuns", { id, options: toWireValue(options) })
  );
}

/** `todo/listProjects` → `{ projects }`。wire args：`[]` → `{}`。 */
export async function listProjects(kernel: KernelClient): Promise<TaskProject[]> {
  return parseProjectsResponse(await kernel.rpc<JsonValue>("todo", "listProjects", {}));
}

/** `todo/createProject`。wire args：`['input']` → `{ input }`。 */
export async function createProject(
  kernel: KernelClient,
  input: { name: string; color?: string; order?: number }
): Promise<TaskProject> {
  return parseProjectResponse(
    await kernel.rpc<JsonValue>("todo", "createProject", inputArgs(input))
  );
}

/** `todo/deleteProject`。wire args：`['id','options']` → `{ id, options }`（缺省 = 任务移出项目不删除）。 */
export async function deleteProject(
  kernel: KernelClient,
  id: string,
  options: { deleteTasks?: boolean } = {}
): Promise<{ deleted: boolean; movedTasks: number; deletedTasks: number }> {
  const res = await kernel.rpc<JsonValue>("todo", "deleteProject", {
    id,
    options: toWireValue(options),
  });
  if (!isRecord(res)) throw new TodoPanelError(BAD_RESPONSE, "todo/deleteProject 返回格式异常");
  return {
    deleted: res.deleted === true,
    movedTasks: num(res.movedTasks),
    deletedTasks: num(res.deletedTasks),
  };
}

// ── workflows 内核调用（「自动化」tab）───────────────────────────────────

/** 解析 `workflows/list` → `{ workflows, total }`。 */
export function parseWorkflowsResponse(value: unknown): { workflows: Workflow[]; total: number } {
  if (!isRecord(value) || !Array.isArray(value.workflows)) {
    throw new TodoPanelError(BAD_RESPONSE, "workflows/list 返回格式异常（缺少 workflows）");
  }
  const workflows: Workflow[] = [];
  for (const raw of value.workflows) {
    const wf = parseWorkflow(raw);
    if (wf !== null) workflows.push(wf);
  }
  return { workflows, total: num(value.total, workflows.length) };
}

function parseTrigger(raw: unknown): WorkflowTrigger {
  if (!isRecord(raw)) return { kind: "manual" };
  const trigger: WorkflowTrigger = { kind: str(raw.kind, "manual") || "manual" };
  if (raw.timing !== undefined) trigger.timing = raw.timing;
  if (raw.target !== undefined) trigger.target = raw.target;
  if (typeof raw.event === "string") trigger.event = raw.event;
  if (isRecord(raw.filter)) {
    const filter: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.filter)) if (typeof v === "string") filter[k] = v;
    trigger.filter = filter;
  }
  if (typeof raw.dir === "string") trigger.dir = raw.dir;
  return trigger;
}

function parseStep(raw: unknown, index: number): WorkflowStep | null {
  if (!isRecord(raw)) return null;
  const type = str(raw.type);
  if (type === "") return null;
  return {
    id: str(raw.id, `step-${index + 1}`) || `step-${index + 1}`,
    ...(typeof raw.name === "string" && raw.name !== "" ? { name: raw.name } : {}),
    type,
    config: isRecord(raw.config) ? raw.config : {},
    ...(raw.continueOnError === true ? { continueOnError: true } : {}),
    ...(typeof raw.when === "string" && raw.when !== "" ? { when: raw.when } : {}),
  };
}

function parseRunSummary(raw: unknown): RunSummary | null {
  if (!isRecord(raw)) return null;
  const runId = str(raw.runId);
  if (runId === "") return null;
  return {
    runId,
    status: str(raw.status, "unknown") || "unknown",
    startedAt: num(raw.startedAt),
    finishedAt: nnum(raw.finishedAt),
    triggerKind: str(raw.triggerKind, "manual") || "manual",
  };
}

/** 解析单个 Workflow（workflows/get、create、update、setEnabled 的 `workflow` 字段）。 */
export function parseWorkflow(raw: unknown): Workflow | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  if (id === "") return null;
  const steps: WorkflowStep[] = [];
  if (Array.isArray(raw.steps)) {
    raw.steps.forEach((item, index) => {
      const step = parseStep(item, index);
      if (step !== null) steps.push(step);
    });
  }
  const variables: Record<string, string> = {};
  if (isRecord(raw.variables)) {
    for (const [k, v] of Object.entries(raw.variables)) if (typeof v === "string") variables[k] = v;
  }
  return {
    id,
    name: str(raw.name, id) || id,
    description: str(raw.description),
    enabled: raw.enabled !== false,
    trigger: parseTrigger(raw.trigger),
    steps,
    variables,
    createdAt: num(raw.createdAt),
    updatedAt: num(raw.updatedAt),
    scheduleId: nstr(raw.scheduleId),
    lastRun: parseRunSummary(raw.lastRun),
  };
}

/** 解析 `{ workflow }` 包装。 */
export function parseWorkflowResponse(value: unknown): Workflow {
  if (!isRecord(value)) throw new TodoPanelError(BAD_RESPONSE, "workflows 返回格式异常");
  const wf = parseWorkflow(value.workflow);
  if (wf === null) throw new TodoPanelError(BAD_RESPONSE, "workflows 返回的 workflow 无效");
  return wf;
}

function parseRunStep(raw: unknown, index: number): RunStep {
  if (!isRecord(raw)) {
    return {
      stepId: `step-${index + 1}`,
      status: "pending",
      output: "",
      error: "",
      startedAt: null,
      finishedAt: null,
      sessionId: null,
    };
  }
  return {
    stepId: str(raw.stepId, `step-${index + 1}`) || `step-${index + 1}`,
    status: str(raw.status, "pending") || "pending",
    output: str(raw.output),
    error: str(raw.error),
    startedAt: nnum(raw.startedAt),
    finishedAt: nnum(raw.finishedAt),
    sessionId: nstr(raw.sessionId),
  };
}

/** 解析 Run（`workflows/run` 直接返回 Run；`workflows/runs` 的 runs[]；`workflows/getRun` 的 run）。 */
export function parseRun(raw: unknown): WorkflowRun | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  if (id === "") return null;
  const trigger = isRecord(raw.trigger) ? raw.trigger : {};
  const steps: RunStep[] = [];
  if (Array.isArray(raw.steps)) {
    raw.steps.forEach((item, index) => {
      steps.push(parseRunStep(item, index));
    });
  }
  return {
    id,
    workflowId: str(raw.workflowId),
    workflowName: str(raw.workflowName),
    triggerKind: str(trigger.kind, "manual") || "manual",
    triggerAt: nnum(trigger.at),
    status: str(raw.status, "unknown") || "unknown",
    startedAt: num(raw.startedAt),
    finishedAt: nnum(raw.finishedAt),
    steps,
  };
}

/** 解析 `workflows/runs` → `{ runs, total }`（跳过坏条目）。 */
export function parseRunsResponse(value: unknown): { runs: WorkflowRun[]; total: number } {
  if (!isRecord(value) || !Array.isArray(value.runs)) {
    throw new TodoPanelError(BAD_RESPONSE, "workflows/runs 返回格式异常（缺少 runs）");
  }
  const runs: WorkflowRun[] = [];
  for (const raw of value.runs) {
    const run = parseRun(raw);
    if (run !== null) runs.push(run);
  }
  return { runs, total: num(value.total, runs.length) };
}

/** `workflows/list` → `{ workflows, total }`。wire args：`[]` → `{}`。 */
export async function listWorkflows(
  kernel: KernelClient
): Promise<{ workflows: Workflow[]; total: number }> {
  return parseWorkflowsResponse(await kernel.rpc<JsonValue>("workflows", "list", {}));
}

/** `workflows/get`。wire args：`['id']` → `{ id }`。 */
export async function getWorkflow(kernel: KernelClient, id: string): Promise<Workflow> {
  return parseWorkflowResponse(await kernel.rpc<JsonValue>("workflows", "get", idArgs(id)));
}

/** `workflows/update`（部分字段：缺省字段沿用旧值）。wire args：`['id','patch']`。 */
export async function updateWorkflow(
  kernel: KernelClient,
  id: string,
  patch: { name?: string; description?: string; enabled?: boolean }
): Promise<Workflow> {
  return parseWorkflowResponse(
    await kernel.rpc<JsonValue>("workflows", "update", { id, patch: toWireValue(patch) })
  );
}

/** `workflows/setEnabled`。wire args：`['id','enabled']` → `{ id, enabled }`。 */
export async function setWorkflowEnabled(
  kernel: KernelClient,
  id: string,
  enabled: boolean
): Promise<Workflow> {
  return parseWorkflowResponse(
    await kernel.rpc<JsonValue>("workflows", "setEnabled", { id, enabled })
  );
}

/** `workflows/run`（等待完成后返回 Run）。wire args：`['id','trigger']` → `{ id, trigger }`。 */
export async function runWorkflow(
  kernel: KernelClient,
  id: string,
  trigger: null | string | { kind?: string; payload?: JsonValue } = null
): Promise<WorkflowRun> {
  const value = await kernel.rpc<JsonValue>("workflows", "run", { id, trigger });
  const run = parseRun(value);
  if (run === null)
    throw new TodoPanelError(BAD_RESPONSE, "workflows/run 返回格式异常（缺少 run.id）");
  return run;
}

/** `workflows/cancel`。wire args：`['runId']` → `{ runId }`。 */
export async function cancelWorkflowRun(
  kernel: KernelClient,
  runId: string
): Promise<{ cancelled: boolean }> {
  const value = await kernel.rpc<JsonValue>("workflows", "cancel", { runId });
  if (!isRecord(value)) throw new TodoPanelError(BAD_RESPONSE, "workflows/cancel 返回格式异常");
  return { cancelled: value.cancelled === true };
}

/** `workflows/runs`。wire args：`['workflowId','options']` → `{ workflowId, options }`。 */
export async function listWorkflowRuns(
  kernel: KernelClient,
  workflowId: string,
  options: { limit?: number; offset?: number; status?: string } = {}
): Promise<{ runs: WorkflowRun[]; total: number }> {
  return parseRunsResponse(
    await kernel.rpc<JsonValue>("workflows", "runs", {
      workflowId,
      options: toWireValue(options),
    })
  );
}

/** `workflows/clearRuns`。wire args：`['workflowId']` → `{ workflowId }`。 */
export async function clearWorkflowRuns(kernel: KernelClient, workflowId: string): Promise<number> {
  const value = await kernel.rpc<JsonValue>("workflows", "clearRuns", { workflowId });
  if (!isRecord(value)) throw new TodoPanelError(BAD_RESPONSE, "workflows/clearRuns 返回格式异常");
  return num(value.cleared);
}
