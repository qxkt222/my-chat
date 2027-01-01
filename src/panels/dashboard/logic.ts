// panels/dashboard/logic.ts — 工作台纯函数层：widget 注册表 / 今日日程筛选 / 时间格式化 / 快捷入口。
// 无 React 依赖（node 环境可直接单测）；渲染器在 widgets.tsx。

import {
  RECENT_NOTE_LIMIT,
  RECENT_TEAM_LIMIT,
  JOB_SESSION_LIMIT,
  type CompanionRow,
  type NoteSummary,
  type ScheduleItem,
  type SessionRow,
  type TeamRow,
  type WorkflowRow,
} from "./data";

// ── widget 注册表 ────────────────────────────────────────────────────────────

export interface DashboardWidgetDef {
  /** 全局唯一 id（内置 7 个；插件可贡献自定义 id）。 */
  id: string;
  /** 标题 i18n key（分片未命中时直接显示 key 文本）。 */
  titleKey: string;
  order: number;
  /** 数据来源标签（诊断/测试用；static 表示无内核依赖）。 */
  source: "session" | "teams" | "job" | "schedule" | "notes" | "companion" | "workflows" | "static";
  /** 占整行（宽卡）；缺省半宽。 */
  wide?: boolean;
}

export type WidgetListener = () => void;

/** 工作台 widget 注册表：插件/壳可 register/update/unregister；面板按 order 升序渲染。 */
export class DashboardWidgetRegistry {
  private readonly entries = new Map<string, DashboardWidgetDef>();
  private readonly listeners = new Set<WidgetListener>();
  private rev = 0;

  register(def: DashboardWidgetDef): () => void {
    this.entries.set(def.id, { ...def });
    this.rev += 1;
    this.emit();
    return () => {
      this.unregister(def.id);
    };
  }

  unregister(id: string): void {
    if (!this.entries.has(id)) return;
    this.entries.delete(id);
    this.rev += 1;
    this.emit();
  }

  update(id: string, patch: Partial<Omit<DashboardWidgetDef, "id">>): void {
    const prev = this.entries.get(id);
    if (prev === undefined) return;
    this.entries.set(id, { ...prev, ...patch, id });
    this.rev += 1;
    this.emit();
  }

  get(id: string): DashboardWidgetDef | undefined {
    const hit = this.entries.get(id);
    return hit === undefined ? undefined : { ...hit };
  }

  /** 排序副本：order 升序，同 order 按 id 码点序。 */
  list(): DashboardWidgetDef[] {
    return [...this.entries.values()]
      .map((d) => ({ ...d }))
      .sort((a, b) =>
        a.order !== b.order ? a.order - b.order : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      );
  }

  subscribe(fn: WidgetListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  version(): number {
    return this.rev;
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }
}

export const BUILTIN_WIDGETS: readonly DashboardWidgetDef[] = [
  { id: "continue", titleKey: "panel.dashboard.widget.continue", order: 10, source: "session" },
  { id: "running", titleKey: "panel.dashboard.widget.running", order: 20, source: "job" },
  {
    id: "today-schedule",
    titleKey: "panel.dashboard.widget.todaySchedule",
    order: 30,
    source: "schedule",
  },
  {
    id: "recent-notes",
    titleKey: "panel.dashboard.widget.recentNotes",
    order: 40,
    source: "notes",
  },
  {
    id: "companion-greeting",
    titleKey: "panel.dashboard.widget.companion",
    order: 50,
    source: "companion",
    wide: true,
  },
  {
    id: "recent-teams",
    titleKey: "panel.dashboard.widget.recentTeams",
    order: 60,
    source: "teams",
  },
  {
    id: "quick-create",
    titleKey: "panel.dashboard.widget.quickCreate",
    order: 70,
    source: "static",
  },
];

/** 面板默认使用的模块级注册表。 */
export const dashboardWidgets = new DashboardWidgetRegistry();

/** 向注册表登记 7 个内置 widget（幂等：已存在则覆盖为内置定义）。返回注销函数。 */
export function registerBuiltinDashboardWidgets(
  registry: DashboardWidgetRegistry = dashboardWidgets
): () => void {
  for (const def of BUILTIN_WIDGETS) registry.register(def);
  return () => {
    for (const def of BUILTIN_WIDGETS) registry.unregister(def.id);
  };
}

// ── 快捷新建 ─────────────────────────────────────────────────────────────────

export interface QuickAction {
  id: string;
  labelKey: string;
  hash: string;
  icon: "chat" | "notes" | "todo" | "team" | "draw" | "settings";
}

export const QUICK_ACTIONS: readonly QuickAction[] = [
  { id: "chat", labelKey: "panel.dashboard.quick.chat", hash: "#/chat", icon: "chat" },
  { id: "notes", labelKey: "panel.dashboard.quick.notes", hash: "#/notes", icon: "notes" },
  { id: "todo", labelKey: "panel.dashboard.quick.todo", hash: "#/todo", icon: "todo" },
  { id: "team", labelKey: "panel.dashboard.quick.team", hash: "#/team", icon: "team" },
  { id: "draw", labelKey: "panel.dashboard.quick.draw", hash: "#/draw", icon: "draw" },
  {
    id: "settings",
    labelKey: "panel.dashboard.quick.settings",
    hash: "#/settings",
    icon: "settings",
  },
];

// ── 时间与日程 ───────────────────────────────────────────────────────────────

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 时间展示：今天只给 HH:MM，其它日期补 MM-DD；坏值 → 空串。now 可注入（测试不依赖真实时钟）。 */
export function formatClock(value: number | string | null, now: Date = new Date()): string {
  if (value === null) return "";
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay ? clock : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${clock}`;
}

const RECURRING_KINDS = new Set(["daily", "weekly", "cron", "every", "rrule"]);

function normalizeHms(raw: string | null): string {
  if (raw === null) return "";
  const m = /^(\d{1,2}):(\d{2})/.exec(raw.trim());
  if (m === null) return "";
  return `${m[1]?.padStart(2, "0") ?? "00"}:${m[2] ?? "00"}`;
}

function hmsToMinutes(hms: string): number {
  const [h, m] = hms.split(":");
  const hh = Number(h);
  const mm = Number(m);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return 24 * 60 + 1;
  return hh * 60 + mm;
}

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export interface ScheduleDisplay {
  id: string;
  title: string;
  kind: string;
  /** 时间标签 "HH:MM"；无固定时刻为空串。 */
  timeLabel: string;
}

/**
 * 今日日程筛选：只取 active 条目。
 *   · 一次性（at/after 等有 scheduledAt）：只保留本地日期 = now 当天的；
 *   · 重复类（daily/weekly/cron/every/rrule）：视为今日日程（timeLabel 取 time 字段）。
 * 排序：有时刻的按时刻升序，无时刻的排最后；同时刻保持输入顺序。
 */
export function selectTodaySchedule(
  items: ScheduleItem[],
  now: Date = new Date()
): ScheduleDisplay[] {
  const picked: { display: ScheduleDisplay; minutes: number; order: number }[] = [];
  items.forEach((item, index) => {
    if (item.status !== "active") return;
    if (RECURRING_KINDS.has(item.kind)) {
      const time = normalizeHms(item.time);
      picked.push({
        display: { id: item.id, title: item.title, kind: item.kind, timeLabel: time },
        minutes: time === "" ? 24 * 60 + 1 : hmsToMinutes(time),
        order: index,
      });
      return;
    }
    if (item.scheduledAt === null) return;
    const ms = Date.parse(item.scheduledAt);
    if (!Number.isFinite(ms)) return;
    const d = new Date(ms);
    if (!sameLocalDay(d, now)) return;
    const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    picked.push({
      display: { id: item.id, title: item.title, kind: item.kind, timeLabel: time },
      minutes: d.getHours() * 60 + d.getMinutes(),
      order: index,
    });
  });
  picked.sort((a, b) => a.minutes - b.minutes || a.order - b.order);
  return picked.map((p) => p.display);
}

/** 日程 kind → i18n key 后缀（只认已知枚举，其余归 other）。 */
export function scheduleKindKey(kind: string): string {
  switch (kind) {
    case "daily":
    case "weekly":
    case "cron":
    case "every":
    case "rrule":
    case "at":
    case "after":
      return kind;
    default:
      return "other";
  }
}

// ── 列表挑选 ─────────────────────────────────────────────────────────────────

/** 继续上次：非空白会话（排除 subagent 子会话），按最近活动倒序。 */
export function pickRecentSessions(sessions: SessionRow[], limit = 5): SessionRow[] {
  return sessions
    .filter((s) => !s.blank && s.origin !== "subagent")
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

/** 需要拉 job/list 的会话：运行中优先，其次最近的非空白会话；去重、截断。 */
export function pickJobSessions(sessions: SessionRow[], limit = JOB_SESSION_LIMIT): string[] {
  const ordered = [...sessions].sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
  const out: string[] = [];
  for (const s of ordered) {
    if (s.blank || s.origin === "subagent") continue;
    if (out.includes(s.sessionId)) continue;
    out.push(s.sessionId);
    if (out.length >= limit) break;
  }
  return out;
}

export function pickRecentTeams(teams: TeamRow[], limit = RECENT_TEAM_LIMIT): TeamRow[] {
  return [...teams].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

export function pickRecentNotes(notes: NoteSummary[], limit = RECENT_NOTE_LIMIT): NoteSummary[] {
  return notes.slice(0, limit);
}

/** 伙伴问候：取列表第一个（无 activeCompanion 概念时按创建/返回顺序）。 */
export function pickCompanion(companions: CompanionRow[]): CompanionRow | null {
  return companions[0] ?? null;
}

/** 上下文占用百分比（四舍五入 0..100）；缺值 → null。 */
export function pressureRatio(
  pressureTokens: number | null | undefined,
  contextWindow: number | null | undefined
): number | null {
  if (
    typeof pressureTokens !== "number" ||
    typeof contextWindow !== "number" ||
    !Number.isFinite(pressureTokens) ||
    !Number.isFinite(contextWindow) ||
    contextWindow <= 0
  ) {
    return null;
  }
  const pct = (pressureTokens / contextWindow) * 100;
  if (!Number.isFinite(pct)) return null;
  return Math.min(100, Math.max(0, Math.round(pct)));
}

/** 工作流列表辅助：启用中的工作流（runs 拉取用）。 */
export function enabledWorkflows(workflows: WorkflowRow[]): WorkflowRow[] {
  return workflows.filter((w) => w.enabled);
}
