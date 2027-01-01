// panels/dashboard/dashboard.logic.test.ts — 工作台纯函数层 + widget 注册表 + 数据归一器（node 环境）。
import { describe, expect, it, vi } from "vitest";
import {
  buildRunningItems,
  normalizeCompanions,
  normalizeJobListFrame,
  normalizeNotes,
  normalizeSchedules,
  normalizeSessions,
  normalizeTeams,
  normalizeWorkflows,
  normalizeWorkflowRuns,
  toMs,
  type JobRow,
  type ScheduleItem,
  type SessionRow,
  type WorkflowRunRow,
} from "./data";
import {
  BUILTIN_WIDGETS,
  DashboardWidgetRegistry,
  QUICK_ACTIONS,
  dashboardWidgets,
  enabledWorkflows,
  formatClock,
  pickCompanion,
  pickJobSessions,
  pickRecentNotes,
  pickRecentSessions,
  pickRecentTeams,
  pressureRatio,
  registerBuiltinDashboardWidgets,
  scheduleKindKey,
  selectTodaySchedule,
} from "./logic";

describe("widget 注册表", () => {
  it("7 个内置 widget：id/顺序/来源；registerBuiltinDashboardWidgets 幂等可注销", () => {
    expect(BUILTIN_WIDGETS.map((w) => w.id)).toEqual([
      "continue",
      "running",
      "today-schedule",
      "recent-notes",
      "companion-greeting",
      "recent-teams",
      "quick-create",
    ]);
    expect(BUILTIN_WIDGETS.filter((w) => w.wide === true).map((w) => w.id)).toEqual([
      "companion-greeting",
    ]);
    expect(BUILTIN_WIDGETS.find((w) => w.id === "quick-create")?.source).toBe("static");

    const reg = new DashboardWidgetRegistry();
    const off = registerBuiltinDashboardWidgets(reg);
    expect(reg.list().map((w) => w.id)).toEqual(BUILTIN_WIDGETS.map((w) => w.id));
    // 幂等重复登记：仍 7 个
    registerBuiltinDashboardWidgets(reg);
    expect(reg.list()).toHaveLength(7);
    off();
    expect(reg.list()).toHaveLength(0);
  });

  it("register/update/unregister/get/subscribe：order 升序 + 同 order 按 id；返回副本", () => {
    const reg = new DashboardWidgetRegistry();
    const spy = vi.fn();
    const unsub = reg.subscribe(spy);

    const offB = reg.register({ id: "b", titleKey: "B", order: 20, source: "static" });
    reg.register({ id: "a", titleKey: "A", order: 10, source: "notes" });
    reg.register({ id: "c", titleKey: "C", order: 20, source: "static" });
    expect(reg.list().map((w) => w.id)).toEqual(["a", "b", "c"]);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(reg.version()).toBe(3);

    // update 保留 id
    reg.update("b", { order: 5, titleKey: "B2" });
    expect(reg.list().map((w) => w.id)).toEqual(["b", "a", "c"]);
    expect(reg.get("b")?.titleKey).toBe("B2");
    reg.update("ghost", { order: 1 });

    // get 返回副本，改副本不影响注册表
    const copy = reg.get("a");
    if (copy !== undefined) copy.titleKey = "mutated";
    expect(reg.get("a")?.titleKey).toBe("A");

    // 插件 widget 也可以用自定义 titleKey（非 i18n key）
    reg.register({ id: "plugin-weather", titleKey: "Weather", order: 100, source: "static" });
    expect(reg.list().at(-1)?.id).toBe("plugin-weather");

    offB();
    expect(reg.get("b")).toBeUndefined();
    reg.unregister("b"); // 再删无操作
    reg.unregister("c");
    expect(reg.list().map((w) => w.id)).toEqual(["a", "plugin-weather"]);

    unsub();
    reg.unregister("ghost");
    expect(spy).toHaveBeenCalledTimes(7);
    expect(dashboardWidgets.list()).toEqual([]);
  });
});

describe("快捷新建", () => {
  it("6 个入口：id/hash/icon 齐备且 hash 指向真实面板", () => {
    expect(QUICK_ACTIONS.map((a) => a.id)).toEqual([
      "chat",
      "notes",
      "todo",
      "team",
      "draw",
      "settings",
    ]);
    expect(QUICK_ACTIONS.map((a) => a.hash)).toEqual([
      "#/chat",
      "#/notes",
      "#/todo",
      "#/team",
      "#/draw",
      "#/settings",
    ]);
    for (const a of QUICK_ACTIONS) {
      expect(a.labelKey.startsWith("panel.dashboard.quick.")).toBe(true);
    }
  });
});

describe("formatClock", () => {
  const now = new Date(2026, 4, 20, 15, 30);
  it("今天 → HH:MM；其它日期 → MM-DD HH:MM；坏值/null → 空串", () => {
    expect(formatClock(new Date(2026, 4, 20, 9, 5).getTime(), now)).toBe("09:05");
    expect(formatClock(new Date(2026, 4, 19, 23, 59).getTime(), now)).toBe("05-19 23:59");
    expect(formatClock(new Date(2025, 11, 31, 0, 0).toISOString(), now)).toBe("12-31 00:00");
    expect(formatClock("2026-05-20T00:00:00", now)).toBe("00:00");
    expect(formatClock(null, now)).toBe("");
    expect(formatClock(Number.NaN, now)).toBe("");
    expect(formatClock("not-a-date", now)).toBe("");
  });
});

describe("今日日程 selectTodaySchedule", () => {
  const now = new Date(2026, 4, 20, 15, 30);
  const at = (d: Date): string => d.toISOString();
  const items: ScheduleItem[] = [
    {
      id: "tomorrow",
      kind: "at",
      title: "明天",
      status: "active",
      scheduledAt: at(new Date(2026, 4, 21, 9, 0)),
      time: null,
    },
    {
      id: "late",
      kind: "at",
      title: "今天晚些",
      status: "active",
      scheduledAt: at(new Date(2026, 4, 20, 18, 45)),
      time: null,
    },
    {
      id: "paused",
      kind: "at",
      title: "暂停",
      status: "paused",
      scheduledAt: at(new Date(2026, 4, 20, 8, 0)),
      time: null,
    },
    {
      id: "daily",
      kind: "daily",
      title: "每日站会",
      status: "active",
      scheduledAt: null,
      time: "07:30",
    },
    {
      id: "early",
      kind: "after",
      title: "今天早",
      status: "active",
      scheduledAt: at(new Date(2026, 4, 20, 8, 0)),
      time: null,
    },
    {
      id: "cron",
      kind: "cron",
      title: "定时清理",
      status: "active",
      scheduledAt: null,
      time: null,
    },
    {
      id: "weekly",
      kind: "weekly",
      title: "周复盘",
      status: "active",
      scheduledAt: null,
      time: "22:00:00",
    },
    {
      id: "bad",
      kind: "at",
      title: "坏时间",
      status: "active",
      scheduledAt: "garbage",
      time: null,
    },
    {
      id: "ended",
      kind: "daily",
      title: "已结束",
      status: "ended",
      scheduledAt: null,
      time: "06:00",
    },
    {
      id: "custom",
      kind: "unknown-kind",
      title: "自定义",
      status: "active",
      scheduledAt: at(new Date(2026, 4, 20, 12, 0)),
      time: null,
    },
    { id: "notime", kind: "every", title: "间隔", status: "active", scheduledAt: null, time: null },
    {
      id: "rrule",
      kind: "rrule",
      title: "重复",
      status: "active",
      scheduledAt: null,
      time: "09:15",
    },
  ];

  it("只取 active：今天的一次性 + 重复类；排序按时刻升序、无时刻最后（保输入序）", () => {
    const out = selectTodaySchedule(items, now);
    expect(out.map((o) => o.id)).toEqual([
      "daily",
      "early",
      "rrule",
      "custom",
      "late",
      "weekly",
      "cron",
      "notime",
    ]);
    expect(out[0]).toEqual({ id: "daily", title: "每日站会", kind: "daily", timeLabel: "07:30" });
    expect(out[1]?.timeLabel).toBe("08:00");
    expect(out[4]?.timeLabel).toBe("18:45");
    expect(out[5]?.timeLabel).toBe("22:00");
    expect(out[6]?.timeLabel).toBe("");
    expect(out[7]?.timeLabel).toBe("");
    expect(out.some((o) => o.id === "tomorrow" || o.id === "paused" || o.id === "ended")).toBe(
      false
    );
    expect(out.some((o) => o.id === "bad")).toBe(false);
  });

  it("空输入 / 全过期 → 空数组", () => {
    expect(selectTodaySchedule([], now)).toEqual([]);
    expect(
      selectTodaySchedule(
        [
          {
            id: "x",
            kind: "at",
            title: "X",
            status: "active",
            scheduledAt: at(new Date(2026, 4, 22, 9, 0)),
            time: null,
          },
        ],
        now
      )
    ).toEqual([]);
  });

  it("scheduleKindKey：已知枚举原样，其余归 other", () => {
    for (const k of ["daily", "weekly", "cron", "every", "rrule", "at", "after"]) {
      expect(scheduleKindKey(k)).toBe(k);
    }
    expect(scheduleKindKey("weird")).toBe("other");
    expect(scheduleKindKey("")).toBe("other");
  });
});

describe("列表挑选", () => {
  const s = (patch: Partial<SessionRow> & { sessionId: string }): SessionRow => ({
    updatedAt: 0,
    running: false,
    blank: false,
    origin: null,
    parentSessionId: null,
    title: null,
    agentPreset: null,
    ...patch,
  });

  it("pickRecentSessions：排除空白与 subagent，按 updatedAt 倒序截断", () => {
    const rows = [
      s({ sessionId: "old", updatedAt: 10 }),
      s({ sessionId: "blank", updatedAt: 99, blank: true }),
      s({ sessionId: "sub", updatedAt: 98, origin: "subagent" }),
      s({ sessionId: "new", updatedAt: 50 }),
      s({ sessionId: "mid", updatedAt: 30 }),
    ];
    expect(pickRecentSessions(rows, 2).map((r) => r.sessionId)).toEqual(["new", "mid"]);
    expect(pickRecentSessions(rows).map((r) => r.sessionId)).toEqual(["new", "mid", "old"]);
  });

  it("pickJobSessions：running 优先再按最近；去重、排除空白/subagent、限 4 个", () => {
    const rows = [
      s({ sessionId: "a", updatedAt: 100 }),
      s({ sessionId: "b", updatedAt: 90, running: true }),
      s({ sessionId: "c", updatedAt: 80 }),
      s({ sessionId: "d", updatedAt: 70 }),
      s({ sessionId: "e", updatedAt: 60 }),
      s({ sessionId: "f", updatedAt: 50 }),
      s({ sessionId: "g", updatedAt: 40, blank: true }),
      s({ sessionId: "h", updatedAt: 30, origin: "subagent" }),
    ];
    expect(pickJobSessions(rows)).toEqual(["b", "a", "c", "d"]);
    expect(pickJobSessions(rows, 2)).toEqual(["b", "a"]);
    expect(pickJobSessions([])).toEqual([]);
  });

  it("pickRecentTeams / pickRecentNotes / pickCompanion", () => {
    const teams = [
      { id: "t1", name: "旧", description: "", members: 1, updatedAt: 10 },
      { id: "t2", name: "新", description: "", members: 2, updatedAt: 30 },
      { id: "t3", name: "中", description: "", members: 3, updatedAt: 20 },
      { id: "t4", name: "更旧", description: "", members: 4, updatedAt: 5 },
    ];
    expect(pickRecentTeams(teams).map((t) => t.id)).toEqual(["t2", "t3", "t1"]);
    expect(pickRecentTeams(teams, 1).map((t) => t.id)).toEqual(["t2"]);

    const notes = Array.from({ length: 8 }, (_, i) => ({
      id: `n${i}`,
      title: `N${i}`,
      updatedAt: "",
      excerpt: "",
      tags: [],
      pinned: false,
    }));
    expect(pickRecentNotes(notes)).toHaveLength(5);
    expect(pickRecentNotes(notes)[0]?.id).toBe("n0");

    const companions = [
      { id: "c1", name: "小汐", levelLabel: "朋友", affinity: 30, emotionLabel: "开心" },
      { id: "c2", name: "阿岚", levelLabel: "初识", affinity: 5, emotionLabel: "平静" },
    ];
    expect(pickCompanion(companions)?.id).toBe("c1");
    expect(pickCompanion([])).toBeNull();
  });

  it("pressureRatio / enabledWorkflows", () => {
    expect(pressureRatio(500, 1000)).toBe(50);
    expect(pressureRatio(1500, 1000)).toBe(100);
    expect(pressureRatio(0, 1000)).toBe(0);
    expect(pressureRatio(-10, 1000)).toBe(0);
    expect(pressureRatio(null, 1000)).toBeNull();
    expect(pressureRatio(5, 0)).toBeNull();
    expect(pressureRatio(5, undefined)).toBeNull();

    const wfs = [
      { id: "w1", name: "A", enabled: true, updatedAt: 1 },
      { id: "w2", name: "B", enabled: false, updatedAt: 2 },
    ];
    expect(enabledWorkflows(wfs).map((w) => w.id)).toEqual(["w1"]);
  });
});

describe("数据归一器", () => {
  it("normalizeSessions：取 projections.values.title/agentPreset，缺 projections 容错，按 updatedAt 倒序", () => {
    const rows = normalizeSessions({
      items: [
        {
          sessionId: "s1",
          updatedAt: 100,
          running: true,
          blank: false,
          projections: {
            kind: "sequenced",
            values: { title: "写作会话", agentPreset: "mychat-work" },
          },
        },
        { sessionId: "s2", updatedAt: 300, blank: true, title: "顶层标题", agentPreset: "chat" },
        { sessionId: "", updatedAt: 5 },
        { updatedAt: 1 },
        "junk",
      ],
    });
    expect(rows.map((r) => r.sessionId)).toEqual(["s2", "s1"]);
    expect(rows[0]).toMatchObject({
      sessionId: "s2",
      updatedAt: 300,
      blank: true,
      title: "顶层标题",
      agentPreset: "chat",
    });
    expect(rows[1]).toMatchObject({
      sessionId: "s1",
      running: true,
      title: "写作会话",
      agentPreset: "mychat-work",
    });
    // 也接受裸数组
    expect(normalizeSessions([{ sessionId: "x", updatedAt: 1 }])).toHaveLength(1);
    expect(normalizeSessions(null)).toEqual([]);
  });

  it("normalizeTeams：AgentTeam[] / {teams} 两种形态；成员数；ISO updatedAt", () => {
    const raw = [
      {
        id: "t1",
        name: "写作组",
        description: "d",
        members: [{ id: "m1" }, { id: "m2" }],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      { id: "t2", name: "较新组", members: [], updatedAt: Date.parse("2026-02-01T00:00:00.000Z") },
      { name: "no-id" },
    ];
    const rows = normalizeTeams(raw);
    expect(rows.map((r) => r.id)).toEqual(["t2", "t1"]);
    expect(rows[1]).toMatchObject({ name: "写作组", members: 2, description: "d" });
    expect(rows[1]?.updatedAt).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
    expect(normalizeTeams({ teams: raw })).toHaveLength(2);
    expect(normalizeTeams(undefined)).toEqual([]);
  });

  it("normalizeSchedules：items 归一；title 回退 prompt → id；status 缺省 active", () => {
    const rows = normalizeSchedules({
      items: [
        {
          id: "a",
          kind: "at",
          title: "开会",
          status: "active",
          scheduledAt: "2026-05-20T01:00:00Z",
          prompt: "p",
        },
        { id: "b", kind: "daily", prompt: "提醒喝水", time: "07:30" },
        { kind: "at", title: "无 id" },
      ],
    });
    expect(rows).toEqual([
      {
        id: "a",
        kind: "at",
        title: "开会",
        status: "active",
        scheduledAt: "2026-05-20T01:00:00Z",
        time: null,
      },
      {
        id: "b",
        kind: "daily",
        title: "提醒喝水",
        status: "active",
        scheduledAt: null,
        time: "07:30",
      },
    ]);
    expect(normalizeSchedules({ items: [{ id: "c" }] })[0]).toEqual({
      id: "c",
      kind: "other",
      title: "c",
      status: "active",
      scheduledAt: null,
      time: null,
    });
  });

  it("normalizeNotes：pinned 优先再 updatedAt 倒序；tags 过滤非字符串；缺 id 跳过", () => {
    const rows = normalizeNotes({
      notes: [
        {
          id: "n1",
          title: "旧",
          updatedAt: "2026-01-01T00:00:00Z",
          excerpt: "e1",
          tags: ["a", 1, "b"],
          pinned: false,
        },
        {
          id: "n2",
          title: "新",
          updatedAt: "2026-01-03T00:00:00Z",
          excerpt: "e2",
          tags: [],
          pinned: false,
        },
        {
          id: "n3",
          title: "置顶旧",
          updatedAt: "2025-12-01T00:00:00Z",
          excerpt: "",
          tags: [],
          pinned: true,
        },
        { title: "无 id" },
      ],
      total: 99,
    });
    expect(rows.map((r) => r.id)).toEqual(["n3", "n2", "n1"]);
    expect(rows[2]).toEqual({
      id: "n1",
      title: "旧",
      updatedAt: "2026-01-01T00:00:00Z",
      excerpt: "e1",
      tags: ["a", "b"],
      pinned: false,
    });
    expect(normalizeNotes({ notes: [{ id: "n4" }] })[0]).toEqual({
      id: "n4",
      title: "",
      updatedAt: "",
      excerpt: "",
      tags: [],
      pinned: false,
    });
  });

  it("normalizeCompanions / normalizeWorkflows / normalizeWorkflowRuns", () => {
    const companions = normalizeCompanions({
      companions: [
        {
          id: "c1",
          name: "小汐",
          levelLabel: "朋友",
          affinity: 30,
          emotion: { label: "开心", valence: 0.5, arousal: 0.3, updatedAt: "x" },
        },
        { id: "c2", name: "阿岚" },
        { name: "无 id" },
      ],
      total: 2,
    });
    expect(companions).toEqual([
      { id: "c1", name: "小汐", levelLabel: "朋友", affinity: 30, emotionLabel: "开心" },
      { id: "c2", name: "阿岚", levelLabel: "", affinity: 0, emotionLabel: "" },
    ]);

    const workflows = normalizeWorkflows({
      workflows: [
        { id: "wf-1", name: "晨间简报", enabled: true, updatedAt: 123 },
        { id: "wf-2", enabled: false },
        { name: "no-id" },
      ],
      total: 2,
    });
    expect(workflows).toEqual([
      { id: "wf-1", name: "晨间简报", enabled: true, updatedAt: 123 },
      { id: "wf-2", name: "wf-2", enabled: false, updatedAt: 0 },
    ]);

    const runs = normalizeWorkflowRuns(
      {
        runs: [
          { id: "run-1", workflowId: "wf-1", status: "running", startedAt: 500 },
          { id: "run-2", workflowId: "wf-1", status: "succeeded", startedAt: 400 },
          { status: "running" },
        ],
        total: 2,
      },
      "wf-1",
      "晨间简报"
    );
    expect(runs).toEqual([
      {
        id: "run-1",
        workflowId: "wf-1",
        workflowName: "晨间简报",
        status: "running",
        startedAt: 500,
      },
      {
        id: "run-2",
        workflowId: "wf-1",
        workflowName: "晨间简报",
        status: "succeeded",
        startedAt: 400,
      },
    ]);
    expect(
      normalizeWorkflowRuns(
        [{ id: "r", workflowName: "自定义名", status: "queued" }],
        "wf-x",
        "兜底"
      )
    ).toEqual([
      { id: "r", workflowId: "wf-x", workflowName: "自定义名", status: "queued", startedAt: 0 },
    ]);
  });

  it("normalizeJobListFrame：只认 {type:'rows', jobs}；其它帧/垃圾 → []", () => {
    expect(
      normalizeJobListFrame(
        {
          type: "rows",
          jobs: [
            {
              id: "job-1",
              kind: "bash",
              label: "npm test",
              status: "running",
              progress: "3/10",
              owner: "s1",
            },
            { id: "job-2", kind: "pwsh", description: "长任务", status: "completed" },
            { label: "no-id" },
          ],
        },
        "s1"
      )
    ).toEqual([
      {
        id: "job-1",
        kind: "bash",
        label: "npm test",
        status: "running",
        progress: "3/10",
        sessionId: "s1",
      },
      {
        id: "job-2",
        kind: "pwsh",
        label: "长任务",
        status: "completed",
        progress: null,
        sessionId: "s1",
      },
    ]);
    expect(normalizeJobListFrame({ type: "other", jobs: [] }, "s1")).toEqual([]);
    expect(normalizeJobListFrame("x", "s1")).toEqual([]);
  });

  it("buildRunningItems：运行中会话 + running/stopping 作业 + running/queued 工作流运行（去重/排除终态）", () => {
    const sessions: SessionRow[] = [
      {
        sessionId: "s1",
        updatedAt: 1,
        running: true,
        blank: false,
        origin: null,
        parentSessionId: null,
        title: "写报告",
        agentPreset: "mychat-work",
      },
      {
        sessionId: "s2",
        updatedAt: 2,
        running: false,
        blank: false,
        origin: null,
        parentSessionId: null,
        title: null,
        agentPreset: null,
      },
      {
        sessionId: "s3",
        updatedAt: 3,
        running: true,
        blank: false,
        origin: null,
        parentSessionId: null,
        title: null,
        agentPreset: null,
      },
    ];
    const jobs: JobRow[] = [
      {
        id: "j1",
        kind: "bash",
        label: "npm test",
        status: "running",
        progress: "3/10",
        sessionId: "s1",
      },
      {
        id: "j2",
        kind: "bash",
        label: "停止中",
        status: "stopping",
        progress: null,
        sessionId: "s1",
      },
      {
        id: "j3",
        kind: "bash",
        label: "完成",
        status: "completed",
        progress: null,
        sessionId: "s1",
      },
      {
        id: "j4",
        kind: "bash",
        label: "被终止",
        status: "killed",
        progress: null,
        sessionId: "s1",
      },
      { id: "j5", kind: "bash", label: "失败", status: "failed", progress: null, sessionId: "s1" },
    ];
    const runs: WorkflowRunRow[] = [
      { id: "r1", workflowId: "wf-1", workflowName: "晨间简报", status: "running", startedAt: 1 },
      { id: "r2", workflowId: "wf-1", workflowName: "", status: "queued", startedAt: 2 },
      { id: "r3", workflowId: "wf-2", workflowName: "失败运行", status: "failed", startedAt: 3 },
      { id: "r1", workflowId: "wf-1", workflowName: "重复", status: "running", startedAt: 1 },
    ];
    const items = buildRunningItems({ sessions, jobs, runs });
    expect(items).toEqual([
      { id: "session:s1", kind: "session", label: "写报告", detail: "mychat-work" },
      { id: "session:s3", kind: "session", label: "s3", detail: "" },
      { id: "job:j1", kind: "job", label: "npm test", detail: "3/10" },
      { id: "job:j2", kind: "job", label: "停止中", detail: "bash" },
      { id: "run:r1", kind: "workflow", label: "晨间简报", detail: "running" },
      { id: "run:r2", kind: "workflow", label: "wf-1", detail: "queued" },
    ]);
    expect(buildRunningItems({ sessions: [], jobs: [], runs: [] })).toEqual([]);
  });

  it("toMs：数字/ISO 字符串 → ms；坏值 → 0", () => {
    expect(toMs(1500)).toBe(1500);
    expect(toMs("2026-01-01T00:00:00.000Z")).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
    expect(toMs("")).toBe(0);
    expect(toMs("nope")).toBe(0);
    expect(toMs(null)).toBe(0);
    expect(toMs(Number.NaN)).toBe(0);
  });
});
