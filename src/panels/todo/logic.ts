// panels/todo/logic.ts — 待办面板的纯函数（W9-B）：智能列表归类/计数、时间分组、月历网格、
// RRULE 组装/解析/预览（与 kernel-todo rrule.ts 同语义：UTC 挂钟、FREQ/INTERVAL/COUNT/UNTIL/BYDAY/BYMONTHDAY/BYMONTH/WKST）、
// 快速添加自然语言日期、时间格式化、错误码/工作流标签映射。无 React、无 I/O，单测直接覆盖。

import type {
  AiDelivery,
  Task,
  TaskAiInput,
  TaskProject,
  TaskStatus,
  TaskUpdateInput,
  TodoErrorInfo,
  TriggerKind,
  Workflow,
  WorkflowRun,
  WorkflowStep,
  WorkflowTrigger,
} from "./types";

export type TodoT = (key: string, vars?: Record<string, string | number>) => string;

// ── 智能列表 / 视图 ─────────────────────────────────────────────────────────

export const SMART_LISTS = ["inbox", "today", "upcoming", "overdue", "done"] as const;
export type SmartList = (typeof SMART_LISTS)[number];

export type TodoView =
  | { kind: "smart"; list: SmartList }
  | { kind: "project"; projectId: string }
  | { kind: "tag"; tag: string };

export const DEFAULT_VIEW: TodoView = { kind: "smart", list: "today" };

export function viewEquals(a: TodoView, b: TodoView): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "smart" && b.kind === "smart") return a.list === b.list;
  if (a.kind === "project" && b.kind === "project") return a.projectId === b.projectId;
  if (a.kind === "tag" && b.kind === "tag") return a.tag === b.tag;
  return false;
}

export function smartListLabelKey(list: SmartList): string {
  switch (list) {
    case "inbox":
      return "panels.todo.list.inbox";
    case "today":
      return "panels.todo.list.today";
    case "upcoming":
      return "panels.todo.list.upcoming";
    case "overdue":
      return "panels.todo.list.overdue";
    case "done":
      return "panels.todo.list.done";
  }
}

// ── 日期工具 ───────────────────────────────────────────────────────────────

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function startOfLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

export function addLocalDays(d: Date, days: number): Date {
  return new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() + days,
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
    d.getMilliseconds()
  );
}

export function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 解析 ISO 时间为毫秒；null/非法 → null。 */
export function parseInstant(value: string | null | undefined): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function taskDueMs(task: Pick<Task, "dueAt">): number | null {
  return parseInstant(task.dueAt);
}

export function isCompleted(task: Pick<Task, "status">): boolean {
  return task.status === "done" || task.status === "cancelled";
}

function sameLocalDay(ms: number, day: Date): boolean {
  const d = new Date(ms);
  return (
    d.getFullYear() === day.getFullYear() &&
    d.getMonth() === day.getMonth() &&
    d.getDate() === day.getDate()
  );
}

// ── 视图匹配 / 计数 ─────────────────────────────────────────────────────────

/** 智能列表归类（含逾期 = 未完成且 dueAt < now；今天 = dueAt 落在本地今天；即将到来 = 明天及以后或未排期的非收件箱任务）。 */
export function matchesSmart(task: Task, list: SmartList, now: Date): boolean {
  const done = isCompleted(task);
  if (list === "done") return done;
  if (done) return false;
  const due = taskDueMs(task);
  const nowMs = now.getTime();
  const tomorrow = startOfLocalDay(now).getTime() + 86_400_000;
  switch (list) {
    case "inbox":
      return task.status === "inbox";
    case "overdue":
      return due !== null && due < nowMs;
    case "today":
      return due !== null && sameLocalDay(due, now);
    case "upcoming":
      return due === null ? task.status !== "inbox" : due >= tomorrow;
  }
}

/** 视图过滤（项目/标签视图只列未完成任务；已完成统一在「已完成」智能列表）。 */
export function matchesView(task: Task, view: TodoView, now: Date): boolean {
  switch (view.kind) {
    case "smart":
      return matchesSmart(task, view.list, now);
    case "project":
      return !isCompleted(task) && task.projectId === view.projectId;
    case "tag":
      return !isCompleted(task) && task.tags.includes(view.tag);
  }
}

export type SmartCounts = Record<SmartList, number>;

export function smartCounts(tasks: readonly Task[], now: Date): SmartCounts {
  const counts: SmartCounts = { inbox: 0, today: 0, upcoming: 0, overdue: 0, done: 0 };
  for (const task of tasks) {
    for (const list of SMART_LISTS) {
      if (matchesSmart(task, list, now)) counts[list] += 1;
    }
  }
  return counts;
}

export interface ProjectCount {
  project: TaskProject;
  count: number;
}

/** 各项目的未完成任务数（按项目 order/名称由入参顺序决定）。 */
export function projectCounts(
  tasks: readonly Task[],
  projects: readonly TaskProject[]
): ProjectCount[] {
  return projects.map((project) => ({
    project,
    count: tasks.filter((t) => !isCompleted(t) && t.projectId === project.id).length,
  }));
}

export interface TagCount {
  tag: string;
  count: number;
}

/** 标签（未完成任务），按次数降序 → 名称升序。 */
export function tagCounts(tasks: readonly Task[]): TagCount[] {
  const map = new Map<string, number>();
  for (const task of tasks) {
    if (isCompleted(task)) continue;
    for (const tag of task.tags) map.set(tag, (map.get(tag) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (a.count !== b.count ? b.count - a.count : a.tag.localeCompare(b.tag)));
}

// ── 任务排序 / 时间分组 ─────────────────────────────────────────────────────

/** 与 kernel-todo list 同序：dueAt 升序（无期限末尾）→ priority 降 → order → id。 */
export function compareTasks(a: Task, b: Task): number {
  const da = taskDueMs(a);
  const db = taskDueMs(b);
  const va = da === null ? Number.POSITIVE_INFINITY : da;
  const vb = db === null ? Number.POSITIVE_INFINITY : db;
  if (va !== vb) return va < vb ? -1 : 1;
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.order !== b.order) return a.order - b.order;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export type DueGroupId = "overdue" | "today" | "tomorrow" | "week" | "later" | "none";
export const DUE_GROUP_ORDER: readonly DueGroupId[] = [
  "overdue",
  "today",
  "tomorrow",
  "week",
  "later",
  "none",
];

export function dueGroupLabelKey(group: DueGroupId): string {
  switch (group) {
    case "overdue":
      return "panels.todo.group.overdue";
    case "today":
      return "panels.todo.group.today";
    case "tomorrow":
      return "panels.todo.group.tomorrow";
    case "week":
      return "panels.todo.group.week";
    case "later":
      return "panels.todo.group.later";
    case "none":
      return "panels.todo.group.none";
  }
}

export interface TaskGroup {
  id: DueGroupId;
  tasks: Task[];
}

/** 按截止时间分组（本地日边界）：已逾期（早于今天）/ 今天 / 明天 / 未来 7 天 / 以后 / 无日期。 */
export function groupTasksByDue(tasks: readonly Task[], now: Date): TaskGroup[] {
  const todayStart = startOfLocalDay(now).getTime();
  const day = 86_400_000;
  const buckets = new Map<DueGroupId, Task[]>();
  for (const id of DUE_GROUP_ORDER) buckets.set(id, []);
  for (const task of tasks) {
    const due = taskDueMs(task);
    let group: DueGroupId;
    if (due === null) group = "none";
    else if (due < todayStart) group = "overdue";
    else if (due < todayStart + day) group = "today";
    else if (due < todayStart + 2 * day) group = "tomorrow";
    else if (due < todayStart + 7 * day) group = "week";
    else group = "later";
    buckets.get(group)?.push(task);
  }
  const out: TaskGroup[] = [];
  for (const id of DUE_GROUP_ORDER) {
    const list = buckets.get(id) ?? [];
    if (list.length === 0) continue;
    list.sort(compareTasks);
    out.push({ id, tasks: list });
  }
  return out;
}

// ── 月历网格 ────────────────────────────────────────────────────────────────

export interface CalendarDay {
  key: string;
  /** 本地日（1..31）。 */
  day: number;
  /** 是否属于本月（false = 前后补齐的邻月日）。 */
  inMonth: boolean;
  isToday: boolean;
  tasks: Task[];
}

export interface CalendarMonth {
  year: number;
  /** 0..11。 */
  month: number;
  /** 6 行 × 7 列（周一起始）。 */
  weeks: CalendarDay[][];
}

/** 生成月历网格（周一起始，固定 6 行 × 7 列）；未完成任务按 dueAt 本地日落到对应格。 */
export function buildMonthGrid(
  year: number,
  month: number,
  tasks: readonly Task[],
  now: Date
): CalendarMonth {
  const first = new Date(year, month, 1);
  // JS getDay(): 0=周日..6=周六 → 周一起始的偏移（周一=0）
  const offset = (first.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - offset);
  const byDay = new Map<string, Task[]>();
  for (const task of tasks) {
    if (isCompleted(task)) continue;
    const due = taskDueMs(task);
    if (due === null) continue;
    const key = localDateKey(new Date(due));
    const list = byDay.get(key) ?? [];
    list.push(task);
    byDay.set(key, list);
  }
  const todayKey = localDateKey(now);
  const weeks: CalendarDay[][] = [];
  for (let w = 0; w < 6; w += 1) {
    const row: CalendarDay[] = [];
    for (let d = 0; d < 7; d += 1) {
      const date = new Date(
        gridStart.getFullYear(),
        gridStart.getMonth(),
        gridStart.getDate() + w * 7 + d
      );
      const key = localDateKey(date);
      const dayTasks = [...(byDay.get(key) ?? [])].sort(compareTasks);
      row.push({
        key,
        day: date.getDate(),
        inMonth: date.getFullYear() === year && date.getMonth() === month,
        isToday: key === todayKey,
        tasks: dayTasks,
      });
    }
    weeks.push(row);
  }
  return { year, month, weeks };
}

/** 月份步进（跨年归一）。 */
export function stepMonth(
  year: number,
  month: number,
  delta: number
): { year: number; month: number } {
  const total = year * 12 + month + delta;
  const y = Math.floor(total / 12);
  return { year: y, month: total - y * 12 };
}

export const WEEKDAY_HEADER_KEYS: readonly string[] = [
  "panels.todo.cal.mon",
  "panels.todo.cal.tue",
  "panels.todo.cal.wed",
  "panels.todo.cal.thu",
  "panels.todo.cal.fri",
  "panels.todo.cal.sat",
  "panels.todo.cal.sun",
];

// ── 显示格式化 ──────────────────────────────────────────────────────────────

/** ISO → 本地 `YYYY-MM-DD HH:mm`；空/非法 → ""。 */
export function formatDateTime(iso: string | null | undefined): string {
  const ms = parseInstant(iso);
  if (ms === null) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** ISO → 本地 `YYYY-MM-DD`；空/非法 → ""。 */
export function formatDate(iso: string | null | undefined): string {
  const ms = parseInstant(iso);
  if (ms === null) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** ISO → 本地 `HH:mm`；空/非法 → ""。 */
export function formatTime(iso: string | null | undefined): string {
  const ms = parseInstant(iso);
  if (ms === null) return "";
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** epoch 毫秒 → 本地 `YYYY-MM-DD HH:mm`。 */
export function formatEpoch(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  return formatDateTime(new Date(ms).toISOString());
}

/** 截止徽标文案：今天只显示时间、明天显示「明天 HH:mm」、其余显示日期；逾期标记。 */
export function dueBadge(
  dueAt: string | null | undefined,
  now: Date,
  t: TodoT
): { text: string; tone: "overdue" | "today" | "soon" | "later" | "none" } {
  const ms = parseInstant(dueAt);
  if (ms === null) return { text: "", tone: "none" };
  const due = new Date(ms);
  const todayStart = startOfLocalDay(now).getTime();
  const day = 86_400_000;
  const hm = formatTime(dueAt);
  if (ms < todayStart) {
    return {
      text: t("panels.todo.due.overdueAt", {
        date: `${pad2(due.getMonth() + 1)}-${pad2(due.getDate())} ${hm}`,
      }),
      tone: "overdue",
    };
  }
  if (ms < todayStart + day) {
    return { text: t("panels.todo.due.todayAt", { time: hm }), tone: "today" };
  }
  if (ms < todayStart + 2 * day) {
    return { text: t("panels.todo.due.tomorrowAt", { time: hm }), tone: "soon" };
  }
  return { text: formatDateTime(dueAt), tone: "later" };
}

/** ISO → `<input type="datetime-local">` 的本地值 `YYYY-MM-DDTHH:mm`；空/非法 → ""。 */
export function toLocalInputValue(iso: string | null | undefined): string {
  const ms = parseInstant(iso);
  if (ms === null) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** `<input type="datetime-local">` 的本地值 → ISO；空/非法 → null。 */
export function fromLocalInputValue(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (m === null) return null;
  const [, y, mo, d, h, mi, s] = m;
  const date = new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s ?? "0"),
    0
  );
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function priorityLabelKey(priority: number): string {
  switch (priority) {
    case 3:
      return "panels.todo.priority.p3";
    case 2:
      return "panels.todo.priority.p2";
    case 1:
      return "panels.todo.priority.p1";
    default:
      return "panels.todo.priority.p0";
  }
}

export function statusLabelKey(status: TaskStatus): string {
  switch (status) {
    case "inbox":
      return "panels.todo.status.inbox";
    case "todo":
      return "panels.todo.status.todo";
    case "doing":
      return "panels.todo.status.doing";
    case "done":
      return "panels.todo.status.done";
    case "cancelled":
      return "panels.todo.status.cancelled";
  }
}

/** 逗号/顿号/空白分隔的标签文本 → 去重标签数组（≤50 个，单个 ≤64 字符）。 */
export function parseTagsInput(raw: string): string[] {
  const out: string[] = [];
  for (const piece of raw.split(/[,，、\n]/)) {
    const tag = piece.trim().slice(0, 64);
    if (tag !== "" && !out.includes(tag)) out.push(tag);
    if (out.length >= 50) break;
  }
  return out;
}

// ── 快速添加（标题 + 自然语言日期）─────────────────────────────────────────

export interface QuickAddResult {
  title: string;
  dueAt: Date | null;
}

const CN_WEEKDAY: Record<string, number> = {
  一: 0,
  二: 1,
  三: 2,
  四: 3,
  五: 4,
  六: 5,
  日: 6,
  天: 6,
};

/** 从文本中剥离识别到的日期/时间片段，返回清洗后的标题。 */
function cleanTitle(original: string, removed: string[]): string {
  let text = original;
  for (const token of removed) {
    if (token !== "") text = text.replace(token, " ");
  }
  const cleaned = text
    .replace(/\s+/g, " ")
    .replace(/^[\s,，、:：\-—]+|[\s,，、:：\-—]+$/g, "")
    .trim();
  return cleaned === "" ? original.trim() : cleaned;
}

/**
 * 简单自然语言快速添加：识别 `今天/明天/后天`、`周X/周X/下周X`、`YYYY-MM-DD`、`M月D日` 与 `HH:mm`/`H点(半)`。
 * 找不到日期或时间 → dueAt=null（原样作标题，落入收件箱）；只有时间 → 今天该时刻；只有日期 → 当天 09:00。
 */
export function parseQuickAdd(input: string, now: Date): QuickAddResult {
  const original = input.trim();
  if (original === "") return { title: "", dueAt: null };
  let text = original;
  const removed: string[] = [];
  let day: Date | null = null;

  const take = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(text);
    if (m !== null) {
      removed.push(m[0]);
      text = text.replace(m[0], " ");
    }
    return m;
  };

  // 1) 绝对日期 YYYY-MM-DD / YYYY/MM/DD
  const abs = take(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (abs !== null) {
    day = new Date(Number(abs[1]), Number(abs[2]) - 1, Number(abs[3]), 0, 0, 0, 0);
  }
  // 2) 今天/明天/后天
  if (day === null) {
    const rel = take(/今天|今日|\btoday\b|明天|明日|\btomorrow\b|后天/);
    if (rel !== null) {
      const token = rel[0].toLowerCase();
      const delta =
        token === "今天" || token === "今日" || token === "today" ? 0 : token === "后天" ? 2 : 1;
      day = addLocalDays(startOfLocalDay(now), delta);
    }
  }
  // 3) 下周X / 周X / 星期X
  if (day === null) {
    const nextWeek = take(/下(?:周|星期)([一二三四五六日天])/);
    if (nextWeek !== null) {
      const target = CN_WEEKDAY[nextWeek[1] ?? ""] ?? 0;
      const todayIdx = (now.getDay() + 6) % 7;
      const monday = addLocalDays(startOfLocalDay(now), 7 - todayIdx);
      day = addLocalDays(monday, target);
    }
  }
  if (day === null) {
    const weekday = take(/(?:这)?(?:周|星期)([一二三四五六日天])/);
    if (weekday !== null) {
      const target = CN_WEEKDAY[weekday[1] ?? ""] ?? 0;
      const todayIdx = (now.getDay() + 6) % 7;
      const delta = (target - todayIdx + 7) % 7;
      day = addLocalDays(startOfLocalDay(now), delta);
    }
  }
  // 4) M月D日/号
  if (day === null) {
    const md = take(/(\d{1,2})月(\d{1,2})[日号]/);
    if (md !== null) {
      const candidate = new Date(now.getFullYear(), Number(md[1]) - 1, Number(md[2]), 0, 0, 0, 0);
      const past = candidate.getTime() < startOfLocalDay(now).getTime();
      day = new Date(
        now.getFullYear() + (past ? 1 : 0),
        Number(md[1]) - 1,
        Number(md[2]),
        0,
        0,
        0,
        0
      );
    }
  }

  // 5) 时间 HH:mm 或 H点(半/MM分)
  let hour: number | null = null;
  let minute = 0;
  const hm = take(/(\d{1,2})[:：](\d{2})/);
  if (hm !== null) {
    hour = Number(hm[1]);
    minute = Number(hm[2]);
  } else {
    const dian = take(/(\d{1,2})点(半|(\d{1,2})分?)?/);
    if (dian !== null) {
      hour = Number(dian[1]);
      if (dian[2] === "半") minute = 30;
      else if (dian[3] !== undefined) minute = Number(dian[3]);
    }
  }
  if (hour !== null && (hour < 0 || hour > 23 || minute < 0 || minute > 59)) {
    hour = null;
    minute = 0;
  }
  // 时段词：从标题里剥掉；下午/晚上 修正为 24 小时制
  if (hour !== null) {
    const noon = /(上午|早上|下午|晚上|凌晨)/.exec(original);
    if (noon !== null) {
      removed.push(noon[0]);
      if ((noon[0] === "下午" || noon[0] === "晚上") && hour < 12) hour += 12;
    }
  }

  if (day === null && hour === null) return { title: original, dueAt: null };
  const base = day ?? startOfLocalDay(now);
  const due = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate(),
    hour ?? 9,
    hour === null ? 0 : minute,
    0,
    0
  );
  return { title: cleanTitle(original, removed), dueAt: due };
}

// ── RRULE：解析 / 预览（与 kernel-todo rrule.ts 同语义）──────────────────────

export type RRuleFreq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export interface ParsedRRule {
  freq: RRuleFreq;
  interval: number;
  count: number | null;
  until: number | null;
  byDay: number[] | null;
  byMonthDay: number[] | null;
  byMonth: number[] | null;
  wkst: number;
  dtstart: number | null;
  text: string;
}

export const RRULE_DAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

function rfcWeekday(jsDay: number): number {
  return (jsDay + 6) % 7;
}

/** 解析 `YYYYMMDD`、`YYYYMMDDTHHMMSS[Z]` 或 ISO 时间为 UTC 毫秒；非法 → null。 */
export function parseRruleDate(raw: string): number | null {
  const value = raw.trim();
  if (value === "") return null;
  const compact = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value);
  if (compact !== null) {
    const [, y, mo, d, h = "00", mi = "00", s = "00"] = compact;
    const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
    return Number.isFinite(ms) ? ms : null;
  }
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      value
    );
  if (iso === null) return null;
  const [, y, mo, d, h = "00", mi = "00", s = "00", frac = "0", zone] = iso;
  let ms = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
    Number(frac.padEnd(3, "0"))
  );
  if (zone !== undefined && zone !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.replace(/[+-]/, "").replace(":", "");
    const offsetMin = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4));
    ms -= sign * offsetMin * 60_000;
  }
  return Number.isFinite(ms) ? ms : null;
}

/** 解析 RRULE 文本（`FREQ=…;INTERVAL=…`，可带 `RRULE:` 前缀 / 多行 DTSTART）。非法 → null。 */
export function parseRRule(input: string | null | undefined): ParsedRRule | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (text === "") return null;
  let rulePart = "";
  let dtstart: number | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (/^DTSTART[:;=]/i.test(line)) {
      const parsed = parseRruleDate(line.replace(/^DTSTART[:;=]\s*/i, ""));
      if (parsed === null) return null;
      dtstart = parsed;
      continue;
    }
    const body = line.replace(/^RRULE[:;=]\s*/i, "");
    rulePart = rulePart === "" ? body : `${rulePart};${body}`;
  }
  if (rulePart === "") return null;
  const parts: Record<string, string> = {};
  for (const piece of rulePart.split(";")) {
    const trimmed = piece.trim();
    if (trimmed === "") continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) return null;
    parts[trimmed.slice(0, eq).trim().toUpperCase()] = trimmed.slice(eq + 1).trim();
  }
  const freqRaw = (parts["FREQ"] ?? "").toUpperCase();
  if (
    freqRaw !== "DAILY" &&
    freqRaw !== "WEEKLY" &&
    freqRaw !== "MONTHLY" &&
    freqRaw !== "YEARLY"
  ) {
    return null;
  }
  const intOf = (
    key: string,
    min: number,
    max: number,
    fallback: number | null
  ): number | null | undefined => {
    const raw = parts[key];
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw)) return undefined;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min || n > max) return undefined;
    return n;
  };
  const interval = intOf("INTERVAL", 1, 10_000, 1);
  if (interval === undefined || interval === null) return null;
  const count = intOf("COUNT", 1, 1_000_000, null);
  if (count === undefined) return null;
  let until: number | null = null;
  if (parts["UNTIL"] !== undefined) {
    until = parseRruleDate(parts["UNTIL"]);
    if (until === null) return null;
  }
  let byDay: number[] | null = null;
  const byDayRaw = parts["BYDAY"];
  if (byDayRaw !== undefined) {
    const days: number[] = [];
    for (const code of byDayRaw.toUpperCase().split(",")) {
      const idx = RRULE_DAY_CODES.indexOf(code.trim() as (typeof RRULE_DAY_CODES)[number]);
      if (idx < 0) return null;
      if (!days.includes(idx)) days.push(idx);
    }
    days.sort((a, b) => a - b);
    byDay = days.length > 0 ? days : null;
  }
  let byMonthDay: number[] | null = null;
  const byMonthDayRaw = parts["BYMONTHDAY"];
  if (byMonthDayRaw !== undefined) {
    const days: number[] = [];
    for (const piece of byMonthDayRaw.split(",")) {
      const t = piece.trim();
      if (!/^-?\d+$/.test(t)) return null;
      const n = Number(t);
      if (n === 0 || n < -31 || n > 31) return null;
      if (!days.includes(n)) days.push(n);
    }
    byMonthDay = days.length > 0 ? days : null;
  }
  let byMonth: number[] | null = null;
  const byMonthRaw = parts["BYMONTH"];
  if (byMonthRaw !== undefined) {
    const months: number[] = [];
    for (const piece of byMonthRaw.split(",")) {
      const t = piece.trim();
      if (!/^\d+$/.test(t)) return null;
      const n = Number(t);
      if (n < 1 || n > 12) return null;
      if (!months.includes(n)) months.push(n);
    }
    months.sort((a, b) => a - b);
    byMonth = months.length > 0 ? months : null;
  }
  let wkst = 0;
  const wkstRaw = parts["WKST"];
  if (wkstRaw !== undefined) {
    const idx = RRULE_DAY_CODES.indexOf(wkstRaw.toUpperCase() as (typeof RRULE_DAY_CODES)[number]);
    if (idx < 0) return null;
    wkst = idx;
  }
  return {
    freq: freqRaw,
    interval,
    count,
    until,
    byDay,
    byMonthDay,
    byMonth,
    wkst,
    dtstart,
    text,
  };
}

export function isValidRRule(input: string | null | undefined): boolean {
  return parseRRule(input) !== null;
}

export interface NextOccurrenceOptions {
  anchor?: string | number | Date | null;
  skip?: number;
  maxIterations?: number;
}

const DAY_MS = 86_400_000;

function toMs(value: string | number | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function resolveMonthDay(year: number, monthIndex: number, spec: number): number | null {
  const dim = daysInMonth(year, monthIndex);
  const day = spec > 0 ? spec : dim + 1 + spec;
  return day >= 1 && day <= dim ? day : null;
}

function enumerate(
  rule: ParsedRRule,
  anchorMs: number,
  maxIterations: number,
  skip: number,
  visit: (ms: number) => boolean
): void {
  const anchor = new Date(anchorMs);
  const timeOfDay =
    ((anchor.getUTCHours() * 60 + anchor.getUTCMinutes()) * 60 + anchor.getUTCSeconds()) * 1000 +
    anchor.getUTCMilliseconds();
  let produced = 0;
  let steps = 0;
  const emit = (ms: number): boolean => {
    produced += 1;
    if (rule.count !== null && produced > rule.count) return true;
    if (produced <= skip) return false;
    return visit(ms);
  };
  if (rule.freq === "DAILY") {
    let k = 0;
    while (steps < maxIterations) {
      steps += 1;
      const dayStart =
        Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate()) +
        k * rule.interval * DAY_MS;
      const ms = dayStart + timeOfDay;
      k += 1;
      if (rule.until !== null && ms > rule.until) return;
      if (emit(ms)) return;
    }
    return;
  }
  if (rule.freq === "WEEKLY") {
    const rawDays = rule.byDay !== null ? rule.byDay : [rfcWeekday(anchor.getUTCDay())];
    const days = [...rawDays].sort((a, b) => ((a - rule.wkst + 7) % 7) - ((b - rule.wkst + 7) % 7));
    const anchorDay = rfcWeekday(anchor.getUTCDay());
    const offsetInWeek = (anchorDay - rule.wkst + 7) % 7;
    const week0 =
      Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate()) -
      offsetInWeek * DAY_MS;
    let w = 0;
    while (steps < maxIterations) {
      for (const day of days) {
        steps += 1;
        if (steps > maxIterations) return;
        const dayOffset = (day - rule.wkst + 7) % 7;
        const ms = week0 + (w * rule.interval * 7 + dayOffset) * DAY_MS + timeOfDay;
        if (ms < anchorMs) continue;
        if (rule.until !== null && ms > rule.until) return;
        if (emit(ms)) return;
      }
      w += 1;
      if (rule.count === null && w > 4000) return;
    }
    return;
  }
  if (rule.freq === "MONTHLY") {
    const daySpecs =
      rule.byMonthDay !== null ? [...rule.byMonthDay].sort((a, b) => a - b) : [anchor.getUTCDate()];
    let k = 0;
    while (steps < maxIterations) {
      const total = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + k * rule.interval;
      const year = Math.floor(total / 12);
      const monthIndex = total - year * 12;
      k += 1;
      for (const spec of daySpecs) {
        const day = resolveMonthDay(year, monthIndex, spec);
        if (day === null) continue;
        steps += 1;
        const ms = Date.UTC(year, monthIndex, day) + timeOfDay;
        if (ms < anchorMs) continue;
        if (rule.until !== null && ms > rule.until) return;
        if (emit(ms)) return;
      }
      if (k > 6000) return;
    }
    return;
  }
  // YEARLY
  const months = rule.byMonth !== null ? rule.byMonth : [anchor.getUTCMonth() + 1];
  const daySpecs =
    rule.byMonthDay !== null ? [...rule.byMonthDay].sort((a, b) => a - b) : [anchor.getUTCDate()];
  let k = 0;
  while (steps < maxIterations) {
    const year = anchor.getUTCFullYear() + k * rule.interval;
    k += 1;
    for (const month of months) {
      for (const spec of daySpecs) {
        const day = resolveMonthDay(year, month - 1, spec);
        if (day === null) continue;
        steps += 1;
        const ms = Date.UTC(year, month - 1, day) + timeOfDay;
        if (ms < anchorMs) continue;
        if (rule.until !== null && ms > rule.until) return;
        if (emit(ms)) return;
      }
    }
    if (k > 400) return;
  }
}

/** 严格晚于 `after` 的下一期（ISO UTC）；规则非法或耗尽 → null。 */
export function nextOccurrence(
  rrule: string | null | undefined,
  after: string | number | Date,
  options: NextOccurrenceOptions = {}
): string | null {
  if (typeof rrule !== "string" || rrule.trim() === "") return null;
  const rule = parseRRule(rrule);
  if (rule === null) return null;
  const afterMs = toMs(after);
  if (afterMs === null) return null;
  let anchorMs: number | null = rule.dtstart;
  if (anchorMs === null) {
    const explicit = toMs(options.anchor ?? null);
    anchorMs = explicit !== null ? explicit : afterMs;
  }
  const box: { found: number | null } = { found: null };
  const skip =
    typeof options.skip === "number" && Number.isFinite(options.skip)
      ? Math.max(0, Math.trunc(options.skip))
      : 0;
  enumerate(rule, anchorMs, options.maxIterations ?? 20_000, skip, (ms) => {
    if (ms > afterMs) {
      box.found = ms;
      return true;
    }
    return false;
  });
  if (box.found === null) return null;
  return new Date(box.found).toISOString();
}

/**
 * 预览：严格晚于 `after` 的接下来 `limit` 期（ISO 数组）。
 * 链式求值时固定 anchor（缺省 = 首次的 `after`）并逐期递增 skip——与 kernel complete() 的
 * `{anchor, skip: rruleCountOffset}` 同语义，COUNT 跨期严格不超（不会每期重新计数）。
 */
export function nextOccurrences(
  rrule: string | null | undefined,
  after: string | number | Date,
  limit = 3,
  options: NextOccurrenceOptions = {}
): string[] {
  const out: string[] = [];
  const anchor = options.anchor ?? after;
  const startSkip =
    typeof options.skip === "number" && Number.isFinite(options.skip)
      ? Math.max(0, Math.trunc(options.skip))
      : 0;
  let cursor: string | number | Date = after;
  for (let i = 0; i < limit; i += 1) {
    const next = nextOccurrence(rrule, cursor, { ...options, anchor, skip: startSkip + i });
    if (next === null) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

// ── RRULE 编辑器表单 ────────────────────────────────────────────────────────

export type RruleFreqChoice = "none" | RRuleFreq | "custom";

export interface RruleForm {
  freq: RruleFreqChoice;
  interval: string;
  /** 0=MO..6=SU（仅 WEEKLY 有意义）。 */
  byDay: number[];
  byMonthDay: string;
  byMonth: string;
  count: string;
  custom: string;
}

export function defaultRruleForm(): RruleForm {
  return {
    freq: "none",
    interval: "1",
    byDay: [],
    byMonthDay: "",
    byMonth: "",
    count: "",
    custom: "",
  };
}

/** 交互式表单可无损表达的规则才映射为结构化表单；其余（UNTIL/DTSTART/WKST/多值等）落到「自定义」。 */
export function rruleFormFrom(rrule: string | null | undefined): RruleForm {
  if (typeof rrule !== "string" || rrule.trim() === "") return defaultRruleForm();
  const raw = rrule.trim();
  const parsed = parseRRule(raw);
  if (parsed === null) return { ...defaultRruleForm(), freq: "custom", custom: raw };
  const lossy =
    parsed.until !== null ||
    parsed.dtstart !== null ||
    parsed.wkst !== 0 ||
    (parsed.byDay !== null && parsed.freq !== "WEEKLY") ||
    (parsed.byMonth !== null && parsed.freq !== "YEARLY") ||
    (parsed.byMonthDay !== null && parsed.freq !== "MONTHLY" && parsed.freq !== "YEARLY") ||
    (parsed.byMonthDay !== null && parsed.byMonthDay.length > 1) ||
    (parsed.byMonth !== null && parsed.byMonth.length > 1);
  if (lossy) return { ...defaultRruleForm(), freq: "custom", custom: raw };
  return {
    freq: parsed.freq,
    interval: String(parsed.interval),
    byDay: parsed.byDay !== null ? [...parsed.byDay] : [],
    byMonthDay: parsed.byMonthDay !== null ? parsed.byMonthDay.join(",") : "",
    byMonth: parsed.byMonth !== null ? parsed.byMonth.join(",") : "",
    count: parsed.count !== null ? String(parsed.count) : "",
    custom: "",
  };
}

export interface BuildRruleResult {
  ok: boolean;
  rrule: string | null;
  errorKey: string | null;
}

function parseIntStrict(raw: string): number | null {
  const t = raw.trim();
  if (!/^-?\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}

function parseIntList(raw: string): number[] | null {
  const out: number[] = [];
  for (const piece of raw.split(/[,，\s]+/)) {
    const t = piece.trim();
    if (t === "") continue;
    const n = parseIntStrict(t);
    if (n === null) return null;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** 表单 → RRULE 文本（none → null；非法 → ok:false + 错误文案 key）。 */
export function buildRRule(form: RruleForm): BuildRruleResult {
  if (form.freq === "none") return { ok: true, rrule: null, errorKey: null };
  if (form.freq === "custom") {
    const raw = form.custom.trim();
    if (raw === "" || parseRRule(raw) === null) {
      return { ok: false, rrule: null, errorKey: "panels.todo.rrule.errCustom" };
    }
    return { ok: true, rrule: raw, errorKey: null };
  }
  const interval = parseIntStrict(form.interval);
  if (interval === null || interval < 1 || interval > 999) {
    return { ok: false, rrule: null, errorKey: "panels.todo.rrule.errInterval" };
  }
  let count: number | null = null;
  if (form.count.trim() !== "") {
    count = parseIntStrict(form.count);
    if (count === null || count < 1 || count > 100000) {
      return { ok: false, rrule: null, errorKey: "panels.todo.rrule.errCount" };
    }
  }
  const parts: string[] = [`FREQ=${form.freq}`];
  if (interval > 1) parts.push(`INTERVAL=${interval}`);
  if (form.freq === "WEEKLY") {
    const days = [...new Set(form.byDay)]
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort((a, b) => a - b);
    if (days.length > 0)
      parts.push(`BYDAY=${days.map((d) => RRULE_DAY_CODES[d] ?? "MO").join(",")}`);
  }
  if (form.freq === "YEARLY" && form.byMonth.trim() !== "") {
    const months = parseIntList(form.byMonth);
    if (months === null || months.length === 0 || months.some((m) => m < 1 || m > 12)) {
      return { ok: false, rrule: null, errorKey: "panels.todo.rrule.errMonth" };
    }
    months.sort((a, b) => a - b);
    parts.push(`BYMONTH=${months.join(",")}`);
  }
  if (form.freq === "MONTHLY" || form.freq === "YEARLY") {
    if (form.byMonthDay.trim() !== "") {
      const days = parseIntList(form.byMonthDay);
      if (days === null || days.length === 0 || days.some((d) => d === 0 || d < -31 || d > 31)) {
        return { ok: false, rrule: null, errorKey: "panels.todo.rrule.errMonthDay" };
      }
      parts.push(`BYMONTHDAY=${days.join(",")}`);
    }
  }
  if (count !== null) parts.push(`COUNT=${count}`);
  return { ok: true, rrule: parts.join(";"), errorKey: null };
}

export function rruleWeekdayLabelKey(day: number): string {
  switch (day) {
    case 0:
      return "panels.todo.cal.mon";
    case 1:
      return "panels.todo.cal.tue";
    case 2:
      return "panels.todo.cal.wed";
    case 3:
      return "panels.todo.cal.thu";
    case 4:
      return "panels.todo.cal.fri";
    case 5:
      return "panels.todo.cal.sat";
    default:
      return "panels.todo.cal.sun";
  }
}

/** RRULE → 人话（列表徽标 / 编辑器摘要）。非法或空 → ""。 */
export function describeRRule(rrule: string | null | undefined, t: TodoT): string {
  const parsed = parseRRule(rrule);
  if (parsed === null) return typeof rrule === "string" ? rrule.trim() : "";
  const n = parsed.interval;
  let base: string;
  if (parsed.freq === "DAILY") {
    base = n === 1 ? t("panels.todo.rrule.desc.daily") : t("panels.todo.rrule.desc.dailyN", { n });
  } else if (parsed.freq === "WEEKLY") {
    base =
      n === 1 ? t("panels.todo.rrule.desc.weekly") : t("panels.todo.rrule.desc.weeklyN", { n });
  } else if (parsed.freq === "MONTHLY") {
    base =
      n === 1 ? t("panels.todo.rrule.desc.monthly") : t("panels.todo.rrule.desc.monthlyN", { n });
  } else {
    base =
      n === 1 ? t("panels.todo.rrule.desc.yearly") : t("panels.todo.rrule.desc.yearlyN", { n });
  }
  const sep = t("panels.todo.rrule.daySep");
  let detail = "";
  if (parsed.freq === "WEEKLY" && parsed.byDay !== null && parsed.byDay.length > 0) {
    const days = parsed.byDay.map((d) => t(rruleWeekdayLabelKey(d))).join(sep);
    detail = t("panels.todo.rrule.detail.weekdays", { days });
  } else if (parsed.freq === "MONTHLY" && parsed.byMonthDay !== null) {
    detail = t("panels.todo.rrule.detail.monthDay", { days: parsed.byMonthDay.join(sep) });
  } else if (parsed.freq === "YEARLY") {
    const bits: string[] = [];
    if (parsed.byMonth !== null)
      bits.push(t("panels.todo.rrule.detail.month", { month: parsed.byMonth.join(sep) }));
    if (parsed.byMonthDay !== null)
      bits.push(t("panels.todo.rrule.detail.monthDay", { days: parsed.byMonthDay.join(sep) }));
    detail = bits.join("");
  }
  let suffix = "";
  if (parsed.count !== null) suffix += t("panels.todo.rrule.detail.count", { n: parsed.count });
  if (parsed.until !== null)
    suffix += t("panels.todo.rrule.detail.until", {
      date: formatDate(new Date(parsed.until).toISOString()),
    });
  return `${base}${detail}${suffix}`;
}

// ── 错误码 → 文案 ───────────────────────────────────────────────────────────

const ERROR_KEYS: Record<string, string> = {
  "todo/invalid-argument": "panels.todo.err.invalidArgument",
  "todo/not-found": "panels.todo.err.notFound",
  "todo/project-not-found": "panels.todo.err.projectNotFound",
  "todo/already-exists": "panels.todo.err.alreadyExists",
  "todo/no-ai-instruction": "panels.todo.err.noAiInstruction",
  "todo/internal": "panels.todo.err.internal",
  "todo/bad-response": "panels.todo.err.badResponse",
  "todo/empty-title": "panels.todo.quick.errEmpty",
  "todo/empty-instruction": "panels.todo.ai.errEmpty",
  "workflows/not-found": "panels.todo.auto.err.notFound",
  "workflows/already-exists": "panels.todo.auto.err.alreadyExists",
  "workflows/invalid-input": "panels.todo.auto.err.invalidInput",
  "workflows/invalid-trigger": "panels.todo.auto.err.invalidTrigger",
  "workflows/invalid-when": "panels.todo.auto.err.invalidWhen",
  "workflows/invalid-outbound-domains": "panels.todo.auto.err.invalidOutboundDomains",
  "workflows/schedule-unavailable": "panels.todo.auto.err.scheduleUnavailable",
  "workflows/schedule-failed": "panels.todo.auto.err.scheduleFailed",
  "workflows/store-unavailable": "panels.todo.auto.err.storeUnavailable",
  "workflows/outbound-denied": "panels.todo.auto.err.outboundDenied",
  "workflows/step-disabled": "panels.todo.auto.err.stepDisabled",
  "workflows/cycle": "panels.todo.auto.err.cycle",
  "workflows/depth-exceeded": "panels.todo.auto.err.depthExceeded",
  "kernel/not-ready": "panels.todo.err.kernelNotReady",
  "kernel/starting": "panels.todo.err.kernelNotReady",
  "kernel/timeout": "panels.todo.err.kernelNotReady",
  "kernel/transport": "panels.todo.err.kernelNotReady",
};

export function errorMessageKey(code: string): string {
  return ERROR_KEYS[code] ?? "panels.todo.err.generic";
}

export function isGenericErrorKey(key: string): boolean {
  return key === "panels.todo.err.generic";
}

export interface ErrorDescription {
  title: string;
  code: string;
  detail: string;
}

/** 结构化错误 → 展示文本（已知错误码给具体提示；未知给带原始消息的通用模板）。 */
export function describeTodoError(t: TodoT, err: TodoErrorInfo | null): ErrorDescription {
  const code = err?.code ?? "";
  const message = err?.message ?? "";
  const key = errorMessageKey(code);
  const generic = isGenericErrorKey(key);
  const title = generic ? t(key, { message }) : t(key);
  return { title, code, detail: generic || code === "" ? "" : message };
}

// ── 工作流（自动化 tab）展示映射 ─────────────────────────────────────────────

export function isKernelUsable(state: string): boolean {
  return state === "ready" || state === "degraded";
}

export function triggerKindLabelKey(kind: string): string {
  switch (kind) {
    case "schedule":
      return "panels.todo.auto.trigger.schedule";
    case "manual":
      return "panels.todo.auto.trigger.manual";
    case "event":
      return "panels.todo.auto.trigger.event";
    case "app-start":
      return "panels.todo.auto.trigger.appStart";
    case "inbox":
      return "panels.todo.auto.trigger.inbox";
    default:
      return "panels.todo.auto.trigger.unknown";
  }
}

export function triggerKindOf(trigger: WorkflowTrigger): TriggerKind | "unknown" {
  switch (trigger.kind) {
    case "schedule":
    case "manual":
    case "event":
    case "app-start":
    case "inbox":
      return trigger.kind;
    default:
      return "unknown";
  }
}

export function stepTypeLabelKey(type: string): string {
  switch (type) {
    case "agent.prompt":
      return "panels.todo.auto.stepType.agentPrompt";
    case "llm.transform":
      return "panels.todo.auto.stepType.llmTransform";
    case "tool.call":
      return "panels.todo.auto.stepType.toolCall";
    case "http.request":
      return "panels.todo.auto.stepType.httpRequest";
    case "notes.append":
      return "panels.todo.auto.stepType.notesAppend";
    case "notes.create":
      return "panels.todo.auto.stepType.notesCreate";
    case "todo.add":
      return "panels.todo.auto.stepType.todoAdd";
    case "todo.complete":
      return "panels.todo.auto.stepType.todoComplete";
    case "rss.digest":
      return "panels.todo.auto.stepType.rssDigest";
    case "notify":
      return "panels.todo.auto.stepType.notify";
    case "script.run":
      return "panels.todo.auto.stepType.scriptRun";
    case "delay":
      return "panels.todo.auto.stepType.delay";
    case "run.workflow":
      return "panels.todo.auto.stepType.runWorkflow";
    default:
      return "panels.todo.auto.stepType.unknown";
  }
}

export function runStatusLabelKey(status: string): string {
  switch (status) {
    case "queued":
      return "panels.todo.auto.status.queued";
    case "running":
      return "panels.todo.auto.status.running";
    case "succeeded":
      return "panels.todo.auto.status.succeeded";
    case "failed":
      return "panels.todo.auto.status.failed";
    case "cancelled":
      return "panels.todo.auto.status.cancelled";
    case "skipped":
      return "panels.todo.auto.status.skipped";
    case "pending":
      return "panels.todo.auto.status.pending";
    default:
      return "panels.todo.auto.status.unknown";
  }
}

/** 运行状态 → 色调族（仅用于 data-tone 属性，颜色由 CSS token 决定）。 */
export function runStatusTone(status: string): "ok" | "bad" | "busy" | "muted" {
  switch (status) {
    case "succeeded":
      return "ok";
    case "failed":
      return "bad";
    case "running":
    case "queued":
      return "busy";
    default:
      return "muted";
  }
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** 触发器一句话摘要（画布头部显示；无摘要返回 ""）。 */
export function triggerSummary(trigger: WorkflowTrigger): string {
  switch (trigger.kind) {
    case "schedule":
      return trigger.timing === undefined ? "" : truncate(JSON.stringify(trigger.timing), 160);
    case "event": {
      const base = trigger.event ?? "";
      const filter = trigger.filter ?? {};
      const entries = Object.entries(filter);
      if (entries.length === 0) return base;
      return `${base} ${entries.map(([k, v]) => `${k}=${v}`).join(" & ")}`;
    }
    case "inbox":
      return trigger.dir ?? "";
    default:
      return "";
  }
}

function cfgStr(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === undefined || value === null) return "";
  return truncate(JSON.stringify(value), 120);
}

/** 步骤配置摘要（画布卡片的一行说明）。 */
export function stepSummary(step: WorkflowStep): string {
  const c = step.config;
  switch (step.type) {
    case "agent.prompt": {
      const preset = cfgStr(c, "preset");
      const prompt = cfgStr(c, "prompt");
      return truncate(preset !== "" ? `[${preset}] ${prompt}` : prompt, 140);
    }
    case "llm.transform":
      return truncate(cfgStr(c, "prompt") || cfgStr(c, "input"), 140);
    case "tool.call": {
      const tool = cfgStr(c, "tool");
      const args = c["args"] === undefined ? "" : truncate(JSON.stringify(c["args"]), 100);
      return truncate(`${tool}(${args})`, 140);
    }
    case "notify":
      return truncate(
        [cfgStr(c, "title"), cfgStr(c, "body")].filter((s) => s !== "").join(" — "),
        140
      );
    case "notes.create":
      return [cfgStr(c, "title"), cfgStr(c, "folder")].filter((s) => s !== "").join(" · ");
    case "notes.append":
      return truncate(
        [cfgStr(c, "title") || cfgStr(c, "noteId"), cfgStr(c, "content")]
          .filter((s) => s !== "")
          .join(" · "),
        140
      );
    case "todo.add":
      return truncate(
        [cfgStr(c, "title"), cfgStr(c, "dueAt")].filter((s) => s !== "").join(" · "),
        140
      );
    case "todo.complete":
      return truncate(cfgStr(c, "title") || cfgStr(c, "taskId"), 140);
    case "http.request":
      return truncate(`${cfgStr(c, "method") || "GET"} ${cfgStr(c, "url")}`.trim(), 140);
    case "script.run":
      return cfgStr(c, "scriptId");
    case "delay":
      return cfgStr(c, "seconds") !== "" ? `${cfgStr(c, "seconds")}s` : cfgStr(c, "until");
    case "rss.digest": {
      const ids = c["feedIds"];
      return Array.isArray(ids) ? ids.filter((v) => typeof v === "string").join(", ") : "";
    }
    case "run.workflow":
      return cfgStr(c, "workflowId");
    default:
      return truncate(JSON.stringify(c), 120);
  }
}

/** 工作流一句话摘要（列表副标题）：触发方式 · N 步。 */
export function workflowTriggerText(trigger: WorkflowTrigger, t: TodoT): string {
  return t(triggerKindLabelKey(trigger.kind));
}

/** 选择默认工作流：保持当前选择（若仍在列表内），否则取第一个。 */
export function pickSelectedWorkflow(
  workflows: readonly Workflow[],
  currentId: string | null
): string | null {
  if (workflows.length === 0) return null;
  if (currentId !== null && workflows.some((w) => w.id === currentId)) return currentId;
  return workflows[0]?.id ?? null;
}

/** 运行耗时（毫秒）；未结束 → null。 */
export function runDurationMs(run: Pick<WorkflowRun, "startedAt" | "finishedAt">): number | null {
  if (run.finishedAt === null) return null;
  return Math.max(0, run.finishedAt - run.startedAt);
}

/** 毫秒 → `1.2s` / `350ms`。 */
export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

// ── Inspector 草稿 ↔ patch（纯函数；组件只做受控输入）──────────────────────

export interface TaskDraft {
  title: string;
  notesMd: string;
  /** `<input type="datetime-local">` 本地值；空 = 无期限。 */
  dueLocal: string;
  priority: number;
  /** "" = 无项目。 */
  projectId: string;
  /** 逗号/顿号分隔的标签文本。 */
  tags: string;
  /** 提醒提前分钟数（字符串；空 = 不提醒）。 */
  remind: string;
  rruleForm: RruleForm;
  linkSession: string;
  linkNote: string;
}

export function draftFromTask(task: Task): TaskDraft {
  return {
    title: task.title,
    notesMd: task.notesMd,
    dueLocal: toLocalInputValue(task.dueAt),
    priority: task.priority,
    projectId: task.projectId ?? "",
    tags: task.tags.join(", "),
    remind: task.remindBeforeMin === null ? "" : String(task.remindBeforeMin),
    rruleForm: rruleFormFrom(task.rrule),
    linkSession: task.links.sessionId ?? "",
    linkNote: task.links.noteId ?? "",
  };
}

export interface BuildPatchResult {
  ok: boolean;
  /** null = 无字段变化（不发 RPC）。 */
  patch: TaskUpdateInput | null;
  errorKey: string | null;
}

/** Inspector 草稿 → `todo/update` patch（只含变化字段；无变化 → patch=null）。 */
export function buildTaskPatch(task: Task, draft: TaskDraft): BuildPatchResult {
  const title = draft.title.trim();
  if (title === "") return { ok: false, patch: null, errorKey: "panels.todo.inspector.errTitle" };
  const built = buildRRule(draft.rruleForm);
  if (!built.ok) {
    return { ok: false, patch: null, errorKey: built.errorKey ?? "panels.todo.rrule.errCustom" };
  }
  let remind: number | null = null;
  const remindRaw = draft.remind.trim();
  if (remindRaw !== "") {
    const n = parseIntStrict(remindRaw);
    if (n === null || n < 0 || n > 100000) {
      return { ok: false, patch: null, errorKey: "panels.todo.inspector.errRemind" };
    }
    remind = n;
  }
  const patch: TaskUpdateInput = {};
  let changed = false;
  if (title !== task.title) {
    patch.title = title;
    changed = true;
  }
  if (draft.notesMd !== task.notesMd) {
    patch.notesMd = draft.notesMd;
    changed = true;
  }
  const dueAt = fromLocalInputValue(draft.dueLocal);
  const newDueMs = parseInstant(dueAt);
  const oldDueMs = parseInstant(task.dueAt);
  const dueChanged =
    newDueMs === null
      ? oldDueMs !== null
      : oldDueMs === null || Math.abs(newDueMs - oldDueMs) > 500;
  if (dueChanged) {
    patch.dueAt = dueAt;
    changed = true;
  }
  if (remind !== task.remindBeforeMin) {
    patch.remindBeforeMin = remind;
    changed = true;
  }
  const priority = Math.max(0, Math.min(3, Math.trunc(draft.priority)));
  if (priority !== task.priority) {
    patch.priority = priority;
    changed = true;
  }
  const projectId = draft.projectId === "" ? null : draft.projectId;
  if (projectId !== task.projectId) {
    patch.projectId = projectId;
    changed = true;
  }
  const tags = parseTagsInput(draft.tags);
  if (tags.join("\u0000") !== task.tags.join("\u0000")) {
    patch.tags = tags;
    changed = true;
  }
  if ((built.rrule ?? "") !== (task.rrule ?? "")) {
    patch.rrule = built.rrule;
    changed = true;
  }
  const sessionId = draft.linkSession.trim();
  const noteId = draft.linkNote.trim();
  if ((task.links.sessionId ?? "") !== sessionId || (task.links.noteId ?? "") !== noteId) {
    if (sessionId !== "" || noteId !== "") {
      const links: { sessionId?: string; noteId?: string } = {};
      if (sessionId !== "") links.sessionId = sessionId;
      if (noteId !== "") links.noteId = noteId;
      patch.links = links;
    } else {
      patch.links = null;
    }
    changed = true;
  }
  return { ok: true, patch: changed ? patch : null, errorKey: null };
}

export interface AiDraft {
  instruction: string;
  delivery: AiDelivery;
  sessionId: string;
}

export function aiDraftFromTask(task: Task): AiDraft {
  const ai = task.ai;
  if (ai === null) return { instruction: "", delivery: "new_once", sessionId: "" };
  return {
    instruction: ai.instruction,
    delivery: ai.delivery,
    sessionId: ai.sessionId ?? "",
  };
}

/** AI 表单 → `todo/setAi` 入参（与 kernel normalizeAi 的存储形状一致：new_once 省略 delivery）。 */
export function buildAiInput(draft: AiDraft): TaskAiInput {
  const input: TaskAiInput = { instruction: draft.instruction.trim() };
  if (draft.delivery !== "new_once") input.delivery = draft.delivery;
  if (draft.delivery === "session" && draft.sessionId.trim() !== "") {
    input.sessionId = draft.sessionId.trim();
  }
  return input;
}

/** 已映射专属文案的步骤类型数量（应为 13 种冻结步骤类型；测试用）。 */
export function stepTypeLabelsCovered(): number {
  const frozen = [
    "agent.prompt",
    "llm.transform",
    "tool.call",
    "http.request",
    "notes.append",
    "notes.create",
    "todo.add",
    "todo.complete",
    "rss.digest",
    "notify",
    "script.run",
    "delay",
    "run.workflow",
  ];
  return frozen.filter((type) => stepTypeLabelKey(type) !== "panels.todo.auto.stepType.unknown")
    .length;
}
