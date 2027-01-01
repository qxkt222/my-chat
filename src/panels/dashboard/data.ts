// panels/dashboard/data.ts — 工作台 widget 数据源（W7-E）。
// 数据源（04-waves §6 W7-E / 03 §「dashboard」行）：
//   session.list → 继续上次 / 运行中会话；job.list(stream) → 运行中后台作业；schedule.list → 今日日程；
//   notes.list → 最近笔记；companion.list → 伙伴问候；workflows.list + workflows.runs → 最近/运行中工作流；
//   teams.listAgentTeams → 最近团队。
// 每个来源独立成败（Promise.allSettled 风格）：一个源挂掉只让对应 widget 降级，不拖垮整块工作台。
// wire 形状对照：DSH dsh-api-session-controller / dsh-api-job-controller / dsh-schedule 的 typert 定义，
// 以及 docs/kernel-namespaces.md 的 notes/todo/companion/workflows/teams 方法表；全部宽容归一。

import type { KernelClient } from "@/kernel/types";

export interface Source<T> {
  status: "ready" | "error";
  data: T;
  error?: string;
}

export interface SessionRow {
  sessionId: string;
  updatedAt: number;
  running: boolean;
  blank: boolean;
  origin: string | null;
  parentSessionId: string | null;
  title: string | null;
  agentPreset: string | null;
}

export interface TeamRow {
  id: string;
  name: string;
  description: string;
  members: number;
  updatedAt: number;
}

export interface JobRow {
  id: string;
  kind: string;
  label: string;
  status: string;
  progress: string | null;
  sessionId: string | null;
}

export interface ScheduleItem {
  id: string;
  kind: string;
  title: string;
  status: string;
  scheduledAt: string | null;
  time: string | null;
}

export interface NoteSummary {
  id: string;
  title: string;
  updatedAt: string;
  excerpt: string;
  tags: string[];
  pinned: boolean;
}

export interface CompanionRow {
  id: string;
  name: string;
  levelLabel: string;
  affinity: number;
  emotionLabel: string;
}

export interface WorkflowRow {
  id: string;
  name: string;
  enabled: boolean;
  updatedAt: number;
}

export interface WorkflowRunRow {
  id: string;
  workflowId: string;
  workflowName: string;
  status: string;
  startedAt: number;
}

export interface RunningItem {
  id: string;
  kind: "session" | "job" | "workflow";
  label: string;
  detail: string;
}

export interface DashboardData {
  sessions: Source<SessionRow[]>;
  teams: Source<TeamRow[]>;
  running: Source<RunningItem[]>;
  schedules: Source<ScheduleItem[]>;
  notes: Source<NoteSummary[]>;
  companions: Source<CompanionRow[]>;
  workflows: Source<WorkflowRow[]>;
}

export const RECENT_TEAM_LIMIT = 3;
export const RECENT_NOTE_LIMIT = 5;
export const JOB_SESSION_LIMIT = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** ISO 字符串或 epoch 毫秒 → 毫秒；坏值 → 0。 */
export function toMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value !== "") {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

export function describeError(err: unknown): string {
  if (isRecord(err)) {
    const code = str(err["code"]);
    const message = str(err["message"]);
    if (code !== null && code !== "" && message !== null && message !== "") {
      return `${code}: ${message}`;
    }
    if (message !== null && message !== "") return message;
    if (code !== null && code !== "") return code;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

function listFrom(raw: unknown, key: string): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw) && Array.isArray(raw[key])) return raw[key] as unknown[];
  return [];
}

// ── 归一器 ───────────────────────────────────────────────────────────────────

export function normalizeSessions(raw: unknown): SessionRow[] {
  const rows: SessionRow[] = [];
  for (const item of listFrom(raw, "items")) {
    if (!isRecord(item)) continue;
    const sessionId = str(item["sessionId"]) ?? str(item["id"]);
    if (sessionId === null || sessionId === "") continue;
    const projections = isRecord(item["projections"]) ? item["projections"] : null;
    const values =
      projections !== null && isRecord(projections["values"]) ? projections["values"] : null;
    const title = (values !== null ? str(values["title"]) : null) ?? str(item["title"]);
    const agentPreset =
      (values !== null ? str(values["agentPreset"]) : null) ?? str(item["agentPreset"]);
    rows.push({
      sessionId,
      updatedAt: numOrNull(item["updatedAt"]) ?? 0,
      running: item["running"] === true,
      blank: item["blank"] === true,
      origin: str(item["origin"]),
      parentSessionId: str(item["parentSessionId"]),
      title: title !== null && title !== "" ? title : null,
      agentPreset: agentPreset !== null && agentPreset !== "" ? agentPreset : null,
    });
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows;
}

export function normalizeTeams(raw: unknown): TeamRow[] {
  const rows: TeamRow[] = [];
  for (const item of listFrom(raw, "teams")) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === null || id === "") continue;
    const membersRaw = item["members"];
    rows.push({
      id,
      name: str(item["name"]) ?? id,
      description: str(item["description"]) ?? "",
      members: Array.isArray(membersRaw) ? membersRaw.length : 0,
      updatedAt: toMs(item["updatedAt"] ?? item["createdAt"]),
    });
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows;
}

export function normalizeSchedules(raw: unknown): ScheduleItem[] {
  const rows: ScheduleItem[] = [];
  for (const item of listFrom(raw, "items")) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === null || id === "") continue;
    const title = str(item["title"]) ?? str(item["prompt"]) ?? id;
    rows.push({
      id,
      kind: str(item["kind"]) ?? "other",
      title: title !== "" ? title : id,
      status: str(item["status"]) ?? "active",
      scheduledAt: str(item["scheduledAt"]),
      time: str(item["time"]),
    });
  }
  return rows;
}

export function normalizeNotes(raw: unknown): NoteSummary[] {
  const rows: NoteSummary[] = [];
  for (const item of listFrom(raw, "notes")) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === null || id === "") continue;
    const tagsRaw = item["tags"];
    const tags = Array.isArray(tagsRaw)
      ? tagsRaw.filter((t): t is string => typeof t === "string")
      : [];
    rows.push({
      id,
      title: str(item["title"]) ?? "",
      updatedAt: str(item["updatedAt"]) ?? "",
      excerpt: str(item["excerpt"]) ?? "",
      tags,
      pinned: item["pinned"] === true,
    });
  }
  rows.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const da = toMs(a.updatedAt);
    const db = toMs(b.updatedAt);
    return db - da;
  });
  return rows;
}

export function normalizeCompanions(raw: unknown): CompanionRow[] {
  const rows: CompanionRow[] = [];
  for (const item of listFrom(raw, "companions")) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === null || id === "") continue;
    const emotion = isRecord(item["emotion"]) ? item["emotion"] : null;
    rows.push({
      id,
      name: str(item["name"]) ?? id,
      levelLabel: str(item["levelLabel"]) ?? "",
      affinity: numOrNull(item["affinity"]) ?? 0,
      emotionLabel: emotion !== null ? (str(emotion["label"]) ?? "") : "",
    });
  }
  return rows;
}

export function normalizeWorkflows(raw: unknown): WorkflowRow[] {
  const rows: WorkflowRow[] = [];
  for (const item of listFrom(raw, "workflows")) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === null || id === "") continue;
    rows.push({
      id,
      name: str(item["name"]) ?? id,
      enabled: item["enabled"] !== false,
      updatedAt: numOrNull(item["updatedAt"]) ?? 0,
    });
  }
  return rows;
}

export function normalizeWorkflowRuns(
  raw: unknown,
  workflowId: string,
  workflowName: string
): WorkflowRunRow[] {
  const rows: WorkflowRunRow[] = [];
  for (const item of listFrom(raw, "runs")) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === null || id === "") continue;
    rows.push({
      id,
      workflowId: str(item["workflowId"]) ?? workflowId,
      workflowName: str(item["workflowName"]) ?? workflowName,
      status: str(item["status"]) ?? "unknown",
      startedAt: numOrNull(item["startedAt"]) ?? 0,
    });
  }
  return rows;
}

/** `job/list` 流帧 `{type:'rows', jobs:[...]}` → JobRow[]。 */
export function normalizeJobListFrame(frame: unknown, sessionId: string): JobRow[] {
  if (!isRecord(frame)) return [];
  const jobsRaw = frame["jobs"];
  if (!Array.isArray(jobsRaw)) return [];
  const rows: JobRow[] = [];
  for (const item of jobsRaw) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === null || id === "") continue;
    rows.push({
      id,
      kind: str(item["kind"]) ?? "",
      label: str(item["label"]) ?? str(item["description"]) ?? id,
      status: str(item["status"]) ?? "unknown",
      progress: str(item["progress"]),
      sessionId: str(item["owner"]) ?? sessionId,
    });
  }
  return rows;
}

// ── 加载器 ───────────────────────────────────────────────────────────────────

function toSource<T>(result: PromiseSettledResult<T>, fallback: T): Source<T> {
  if (result.status === "fulfilled") return { status: "ready", data: result.value };
  return { status: "error", data: fallback, error: describeError(result.reason) };
}

async function loadSessions(kernel: KernelClient): Promise<SessionRow[]> {
  return normalizeSessions(await kernel.rpc<unknown>("session", "list", { _request: {} }));
}

async function loadTeams(kernel: KernelClient): Promise<TeamRow[]> {
  return normalizeTeams(await kernel.rpc<unknown>("teams", "listAgentTeams", {}));
}

async function loadSchedules(kernel: KernelClient): Promise<ScheduleItem[]> {
  return normalizeSchedules(
    await kernel.rpc<unknown>("schedule", "list", { request: { active: true, limit: 100 } })
  );
}

async function loadNotes(kernel: KernelClient): Promise<NoteSummary[]> {
  return normalizeNotes(await kernel.rpc<unknown>("notes", "list", { options: {} }));
}

async function loadCompanions(kernel: KernelClient): Promise<CompanionRow[]> {
  return normalizeCompanions(await kernel.rpc<unknown>("companion", "list", {}));
}

async function loadWorkflows(kernel: KernelClient): Promise<WorkflowRow[]> {
  return normalizeWorkflows(await kernel.rpc<unknown>("workflows", "list", {}));
}

const JOB_LIST_TIMEOUT_MS = 1500;

/** 逐会话拉 `job/list`（stream 一帧 rows）；单会话失败/超时不让整源失败。 */
async function loadJobs(kernel: KernelClient, sessionIds: string[]): Promise<JobRow[]> {
  const jobs: JobRow[] = [];
  for (const sessionId of sessionIds) {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, JOB_LIST_TIMEOUT_MS);
    try {
      const stream = kernel.stream(
        "job",
        "list",
        { request: { sessionId } },
        { signal: controller.signal }
      );
      for await (const frame of stream) {
        jobs.push(...normalizeJobListFrame(frame, sessionId));
        break; // 只取首帧 rows；随后 return() 关闭流
      }
    } catch {
      // 单会话 job/list 失败：静默降级（会话运行态仍可见）
    } finally {
      clearTimeout(timer);
    }
  }
  return jobs;
}

async function loadWorkflowRuns(
  kernel: KernelClient,
  workflows: WorkflowRow[]
): Promise<WorkflowRunRow[]> {
  const runs: WorkflowRunRow[] = [];
  for (const wf of workflows.filter((w) => w.enabled).slice(0, 8)) {
    try {
      const raw = await kernel.rpc<unknown>("workflows", "runs", {
        workflowId: wf.id,
        options: { limit: 10 },
      });
      runs.push(...normalizeWorkflowRuns(raw, wf.id, wf.name));
    } catch {
      // 单个工作流的 runs 读不到：降级跳过
    }
  }
  return runs;
}

/** 运行中任务汇总：运行中会话 + running/stopping 作业 + running/queued 工作流运行。 */
export function buildRunningItems(input: {
  sessions: SessionRow[];
  jobs: JobRow[];
  runs: WorkflowRunRow[];
}): RunningItem[] {
  const items: RunningItem[] = [];
  for (const s of input.sessions) {
    if (!s.running) continue;
    items.push({
      id: `session:${s.sessionId}`,
      kind: "session",
      label: s.title ?? s.sessionId,
      detail: s.agentPreset ?? "",
    });
  }
  for (const j of input.jobs) {
    if (j.status !== "running" && j.status !== "stopping") continue;
    items.push({
      id: `job:${j.id}`,
      kind: "job",
      label: j.label || j.id,
      detail: j.progress ?? j.kind,
    });
  }
  const seenRuns = new Set<string>();
  for (const r of input.runs) {
    if (r.status !== "running" && r.status !== "queued") continue;
    if (seenRuns.has(r.id)) continue;
    seenRuns.add(r.id);
    items.push({
      id: `run:${r.id}`,
      kind: "workflow",
      label: r.workflowName || r.workflowId,
      detail: r.status,
    });
  }
  return items;
}

/**
 * 并行加载全部来源（各源独立成败）。
 * sessions / workflows 先并行取回；job/list（依赖会话）与 workflows/runs（依赖工作流）随后并行补取。
 */
export async function loadDashboardData(
  kernel: KernelClient,
  sessionPicker: (sessions: SessionRow[]) => string[]
): Promise<DashboardData> {
  const [sessR, teamR, schedR, notesR, compR, wfR] = await Promise.allSettled([
    loadSessions(kernel),
    loadTeams(kernel),
    loadSchedules(kernel),
    loadNotes(kernel),
    loadCompanions(kernel),
    loadWorkflows(kernel),
  ]);

  const sessions = toSource(sessR, [] as SessionRow[]);
  const teams = toSource(teamR, [] as TeamRow[]);
  const schedules = toSource(schedR, [] as ScheduleItem[]);
  const notes = toSource(notesR, [] as NoteSummary[]);
  const companions = toSource(compR, [] as CompanionRow[]);
  const workflows = toSource(wfR, [] as WorkflowRow[]);

  const jobSessions = sessions.status === "ready" ? sessionPicker(sessions.data) : [];
  const runsWorkflows = workflows.status === "ready" ? workflows.data : [];
  const [jobs, runs] = await Promise.all([
    jobSessions.length > 0 ? loadJobs(kernel, jobSessions) : Promise.resolve([] as JobRow[]),
    runsWorkflows.length > 0
      ? loadWorkflowRuns(kernel, runsWorkflows)
      : Promise.resolve([] as WorkflowRunRow[]),
  ]);

  let running: Source<RunningItem[]>;
  if (sessions.status === "ready" || workflows.status === "ready") {
    running = {
      status: "ready",
      data: buildRunningItems({ sessions: sessions.data, jobs, runs }),
    };
  } else {
    running = {
      status: "error",
      data: [],
      error: sessions.error ?? workflows.error ?? "",
    };
  }

  return { sessions, teams, running, schedules, notes, companions, workflows };
}
