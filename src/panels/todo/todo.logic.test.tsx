// @vitest-environment jsdom
// panels/todo/todo.logic.test.tsx — 待办面板纯函数测试（W9-B）：智能列表归类/计数、时间分组、月历网格、
// 快速添加自然语言、RRULE 引擎（解析/下一期/预览/编辑表单/人话描述）、Inspector 草稿→patch、错误码与工作流标签。

import { describe, expect, it } from "vitest";
import {
  buildAiInput,
  buildMonthGrid,
  buildRRule,
  buildTaskPatch,
  compareTasks,
  defaultRruleForm,
  describeRRule,
  describeTodoError,
  draftFromTask,
  dueBadge,
  dueGroupLabelKey,
  errorMessageKey,
  formatDuration,
  fromLocalInputValue,
  groupTasksByDue,
  isCompleted,
  isValidRRule,
  matchesSmart,
  matchesView,
  nextOccurrence,
  nextOccurrences,
  parseQuickAdd,
  parseRRule,
  parseTagsInput,
  pickSelectedWorkflow,
  priorityLabelKey,
  projectCounts,
  rruleFormFrom,
  runStatusLabelKey,
  runStatusTone,
  smartCounts,
  smartListLabelKey,
  stepSummary,
  stepTypeLabelKey,
  tagCounts,
  toLocalInputValue,
  triggerKindLabelKey,
  triggerSummary,
  stepTypeLabelsCovered,
  viewEquals,
  workflowTriggerText,
  formatDateTime,
} from "./logic";
import type { Task, TaskProject, Workflow, WorkflowStep } from "./types";

const T = (over: Partial<Task> & { id: string; title: string }): Task => ({
  notesMd: "",
  checklist: [],
  dueAt: null,
  tz: "Asia/Shanghai",
  remindBeforeMin: null,
  rrule: null,
  priority: 0,
  status: "todo",
  tags: [],
  projectId: null,
  links: {},
  ai: null,
  createdAt: "2027-01-01T00:00:00.000Z",
  updatedAt: "2027-01-01T00:00:00.000Z",
  completedAt: null,
  order: 0,
  ...over,
});

// 固定本地时间：2027-01-06（周三）10:00
const NOW = new Date(2027, 0, 6, 10, 0, 0, 0);
const iso = (d: Date): string => d.toISOString();

const FIXTURES: Task[] = [
  T({ id: "inbox", title: "收件箱任务", status: "inbox", tags: ["杂事"] }),
  T({
    id: "today",
    title: "今天要交报告",
    dueAt: iso(new Date(2027, 0, 6, 18, 0)),
    priority: 2,
    tags: ["工作"],
    projectId: "p1",
  }),
  T({ id: "overdue", title: "逾期任务", dueAt: iso(new Date(2027, 0, 5, 10, 0)), tags: ["工作"] }),
  T({
    id: "tomorrow",
    title: "明天开会",
    dueAt: iso(new Date(2027, 0, 7, 9, 30)),
    projectId: "p1",
  }),
  T({ id: "later", title: "下月续费", dueAt: iso(new Date(2027, 1, 1, 9, 0)) }),
  T({
    id: "done",
    title: "已完成的旧任务",
    status: "done",
    completedAt: iso(new Date(2027, 0, 5, 12, 0)),
  }),
];

describe("todo logic · 智能列表与计数", () => {
  it("matchesSmart 按本地日/时刻归类 inbox/today/upcoming/overdue/done", () => {
    const byId = new Map(FIXTURES.map((t) => [t.id, t]));
    const get = (id: string): Task => byId.get(id) as Task;
    expect(matchesSmart(get("inbox"), "inbox", NOW)).toBe(true);
    expect(matchesSmart(get("inbox"), "today", NOW)).toBe(false);
    expect(matchesSmart(get("today"), "today", NOW)).toBe(true);
    expect(matchesSmart(get("today"), "overdue", NOW)).toBe(false);
    expect(matchesSmart(get("overdue"), "overdue", NOW)).toBe(true);
    expect(matchesSmart(get("overdue"), "today", NOW)).toBe(false);
    expect(matchesSmart(get("tomorrow"), "upcoming", NOW)).toBe(true);
    expect(matchesSmart(get("later"), "upcoming", NOW)).toBe(true);
    expect(matchesSmart(get("tomorrow"), "today", NOW)).toBe(false);
    expect(matchesSmart(get("done"), "done", NOW)).toBe(true);
    expect(matchesSmart(get("done"), "upcoming", NOW)).toBe(false);
    expect(matchesSmart(get("today"), "done", NOW)).toBe(false);
  });

  it("未完成的非收件箱无日期任务归入 upcoming；今天到期但已过点的任务同时算 today 与 overdue", () => {
    const undatedTodo = T({ id: "u1", title: "无日期待办", status: "todo" });
    const undatedDoing = T({ id: "u2", title: "进行中", status: "doing" });
    expect(matchesSmart(undatedTodo, "upcoming", NOW)).toBe(true);
    expect(matchesSmart(undatedTodo, "inbox", NOW)).toBe(false);
    expect(matchesSmart(undatedDoing, "upcoming", NOW)).toBe(true);
    const morning = T({ id: "m", title: "早上到期", dueAt: iso(new Date(2027, 0, 6, 8, 0)) });
    expect(matchesSmart(morning, "today", NOW)).toBe(true);
    expect(matchesSmart(morning, "overdue", NOW)).toBe(true);
  });

  it("smartCounts / projectCounts / tagCounts 只统计对应集合", () => {
    const counts = smartCounts(FIXTURES, NOW);
    expect(counts).toEqual({ inbox: 1, today: 1, upcoming: 2, overdue: 1, done: 1 });
    const projects: TaskProject[] = [
      { id: "p1", name: "工作", color: null, order: 1, createdAt: "", updatedAt: "" },
      { id: "p2", name: "空项目", color: null, order: 2, createdAt: "", updatedAt: "" },
    ];
    expect(projectCounts(FIXTURES, projects).map((p) => [p.project.id, p.count])).toEqual([
      ["p1", 2],
      ["p2", 0],
    ]);
    expect(tagCounts(FIXTURES)).toEqual([
      { tag: "工作", count: 2 },
      { tag: "杂事", count: 1 },
    ]);
  });

  it("matchesView：项目/标签视图只列未完成；viewEquals 比较三类视图", () => {
    expect(
      FIXTURES.filter((t) => matchesView(t, { kind: "project", projectId: "p1" }, NOW)).map(
        (t) => t.id
      )
    ).toEqual(["today", "tomorrow"]);
    expect(
      FIXTURES.filter((t) => matchesView(t, { kind: "tag", tag: "工作" }, NOW)).map((t) => t.id)
    ).toEqual(["today", "overdue"]);
    expect(viewEquals({ kind: "smart", list: "today" }, { kind: "smart", list: "today" })).toBe(
      true
    );
    expect(viewEquals({ kind: "smart", list: "today" }, { kind: "smart", list: "inbox" })).toBe(
      false
    );
    expect(
      viewEquals({ kind: "project", projectId: "p1" }, { kind: "project", projectId: "p2" })
    ).toBe(false);
    expect(viewEquals({ kind: "tag", tag: "a" }, { kind: "tag", tag: "a" })).toBe(true);
  });

  it("标签与视图的 i18n key 映射", () => {
    expect(smartListLabelKey("inbox")).toBe("panels.todo.list.inbox");
    expect(smartListLabelKey("done")).toBe("panels.todo.list.done");
    expect(dueGroupLabelKey("week")).toBe("panels.todo.group.week");
    expect(priorityLabelKey(3)).toBe("panels.todo.priority.p3");
    expect(priorityLabelKey(0)).toBe("panels.todo.priority.p0");
  });
});

describe("todo logic · 分组与月历", () => {
  it("groupTasksByDue 按本地日边界分成 逾期/今天/明天/未来7天/以后/无日期，组内按 due→priority→order→id", () => {
    const tasks: Task[] = [
      T({ id: "none-b", title: "无日期 B", order: 2 }),
      T({ id: "none-a", title: "无日期 A", order: 1 }),
      T({
        id: "today-high",
        title: "今天高优",
        dueAt: iso(new Date(2027, 0, 6, 20, 0)),
        priority: 3,
      }),
      T({
        id: "today-low",
        title: "今天低优",
        dueAt: iso(new Date(2027, 0, 6, 9, 0)),
        priority: 1,
      }),
      T({ id: "overdue", title: "逾期", dueAt: iso(new Date(2027, 0, 5, 23, 59)) }),
      T({ id: "tomorrow", title: "明天", dueAt: iso(new Date(2027, 0, 7, 0, 0)) }),
      T({ id: "week", title: "本周", dueAt: iso(new Date(2027, 0, 12, 12, 0)) }),
      T({ id: "later", title: "以后", dueAt: iso(new Date(2027, 0, 13, 0, 0)) }),
    ];
    const groups = groupTasksByDue(tasks, NOW);
    expect(groups.map((g) => g.id)).toEqual([
      "overdue",
      "today",
      "tomorrow",
      "week",
      "later",
      "none",
    ]);
    const byId = new Map(groups.map((g) => [g.id, g.tasks.map((t) => t.id)]));
    expect(byId.get("today")).toEqual(["today-low", "today-high"]);
    expect(byId.get("none")).toEqual(["none-a", "none-b"]);
    expect(byId.get("tomorrow")).toEqual(["tomorrow"]);
    expect(byId.get("week")).toEqual(["week"]);
    // 空组不返回
    expect(
      groupTasksByDue(
        [T({ id: "x", title: "x", dueAt: iso(new Date(2027, 0, 6, 12, 0)) })],
        NOW
      ).map((g) => g.id)
    ).toEqual(["today"]);
  });

  it("compareTasks 与 kernel 同序：dueAt 升序（无期限末尾）→ priority 降 → order → id", () => {
    const list = [
      T({ id: "b", title: "b", order: 2 }),
      T({ id: "a", title: "a", order: 1 }),
      T({ id: "p", title: "p", priority: 3 }),
      T({ id: "early", title: "early", dueAt: iso(new Date(2027, 0, 1, 0, 0)) }),
    ];
    expect([...list].sort(compareTasks).map((t) => t.id)).toEqual(["early", "p", "a", "b"]);
  });

  it("buildMonthGrid：周一起始 6×7，今天标记、跨月日期 inMonth=false、任务落在本地日", () => {
    const grid = buildMonthGrid(2027, 0, FIXTURES, NOW);
    expect(grid.weeks).toHaveLength(6);
    expect(grid.weeks.every((w) => w.length === 7)).toBe(true);
    const flat = grid.weeks.flat();
    expect(flat[0]?.key).toBe("2026-12-28"); // 2027-01-01 是周五，周一起始前面补 12-28..12-31
    expect(flat[0]?.inMonth).toBe(false);
    const todayCell = flat.find((d) => d.key === "2027-01-06");
    expect(todayCell?.isToday).toBe(true);
    expect(todayCell?.inMonth).toBe(true);
    expect(todayCell?.tasks.map((t) => t.id)).toEqual(["today"]);
    const dec31 = flat.find((d) => d.key === "2026-12-31");
    expect(dec31?.inMonth).toBe(false);
    // 已完成任务不进月历
    expect(flat.some((d) => d.tasks.some((t) => t.id === "done"))).toBe(false);
    expect(flat.find((d) => d.key === "2027-01-05")?.tasks.map((t) => t.id)).toEqual(["overdue"]);
    expect(flat.find((d) => d.key === "2027-01-07")?.tasks.map((t) => t.id)).toEqual(["tomorrow"]);
  });

  it("formatDateTime / dueBadge / 本地输入值往返", () => {
    const today = T({ id: "x", title: "x", dueAt: iso(new Date(2027, 0, 6, 18, 30)) });
    expect(dueBadge(today.dueAt, NOW, (k) => k).tone).toBe("today");
    expect(dueBadge(today.dueAt, NOW, (k, v) => `${k}:${JSON.stringify(v)}`).text).toContain(
      "panels.todo.due.todayAt"
    );
    expect(dueBadge(iso(new Date(2027, 0, 5, 10, 0)), NOW, () => "x").tone).toBe("overdue");
    expect(dueBadge(iso(new Date(2027, 0, 7, 9, 0)), NOW, () => "x").tone).toBe("soon");
    expect(dueBadge(null, NOW, () => "x")).toEqual({ text: "", tone: "none" });
    expect(formatDateTime("not-a-date")).toBe("");
    const local = toLocalInputValue(iso(new Date(2027, 0, 6, 18, 30)));
    expect(local).toBe("2027-01-06T18:30");
    expect(fromLocalInputValue(local)).toBe(iso(new Date(2027, 0, 6, 18, 30)));
    expect(fromLocalInputValue("")).toBeNull();
    expect(fromLocalInputValue("garbage")).toBeNull();
  });

  it("parseTagsInput 去重并支持中文逗号/顿号", () => {
    expect(parseTagsInput("工作, 紧急，工作、 家  ")).toEqual(["工作", "紧急", "家"]);
  });
});

describe("todo logic · 快速添加自然语言", () => {
  it("「明天 10:00 交报告」→ 标题剥离日期、到期=明天 10:00", () => {
    const r = parseQuickAdd("明天 10:00 交报告", NOW);
    expect(r.title).toBe("交报告");
    expect(r.dueAt?.getTime()).toBe(new Date(2027, 0, 7, 10, 0, 0, 0).getTime());
  });

  it("今天/下午3点/后天/周五/下周X/YYYY-MM-DD/M月D日", () => {
    expect(parseQuickAdd("今天 18:00 健身", NOW)).toMatchObject({ title: "健身" });
    expect(parseQuickAdd("今天 18:00 健身", NOW).dueAt?.getTime()).toBe(
      new Date(2027, 0, 6, 18, 0).getTime()
    );
    const noon = parseQuickAdd("下午3点 开会", NOW);
    expect(noon.dueAt?.getHours()).toBe(15);
    expect(noon.title).toBe("开会");
    expect(parseQuickAdd("后天 洗车", NOW).dueAt?.getTime()).toBe(
      new Date(2027, 0, 8, 9, 0).getTime()
    );
    // 2027-01-06 是周三 → 「周五」= 01-08；「下周一」= 01-11
    expect(parseQuickAdd("周五 提交材料", NOW).dueAt?.getTime()).toBe(
      new Date(2027, 0, 8, 9, 0).getTime()
    );
    expect(parseQuickAdd("下周一 周会", NOW).dueAt?.getTime()).toBe(
      new Date(2027, 0, 11, 9, 0).getTime()
    );
    expect(parseQuickAdd("2027-03-05 还书", NOW).dueAt?.getTime()).toBe(
      new Date(2027, 2, 5, 9, 0).getTime()
    );
    // 1 月 2 日已过 → 顺延到明年
    expect(parseQuickAdd("1月2日 交房租", NOW).dueAt?.getTime()).toBe(
      new Date(2028, 0, 2, 9, 0).getTime()
    );
  });

  it("无日期 → dueAt=null 且标题原样；只有时间 → 今天该时刻；空串 → 空结果", () => {
    expect(parseQuickAdd("买牛奶", NOW)).toEqual({ title: "买牛奶", dueAt: null });
    const onlyTime = parseQuickAdd("09:30 站会", NOW);
    expect(onlyTime.title).toBe("站会");
    expect(onlyTime.dueAt?.getTime()).toBe(new Date(2027, 0, 6, 9, 30).getTime());
    expect(parseQuickAdd("   ", NOW)).toEqual({ title: "", dueAt: null });
  });
});

describe("todo logic · RRULE 引擎", () => {
  it("parseRRule 接受 FREQ/INTERVAL/COUNT/UNTIL/BYDAY/BYMONTHDAY/BYMONTH/WKST/DTSTART，拒绝非法规则", () => {
    const p = parseRRule("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE,MO;COUNT=5;WKST=SU");
    expect(p).not.toBeNull();
    expect(p?.freq).toBe("WEEKLY");
    expect(p?.interval).toBe(2);
    expect(p?.count).toBe(5);
    expect(p?.byDay).toEqual([0, 2]);
    expect(p?.wkst).toBe(6);
    expect(parseRRule("DTSTART:20270101T080000Z\nFREQ=DAILY")).not.toBeNull();
    expect(parseRRule("DTSTART:20270101\nFREQ=DAILY")?.dtstart).toBe(Date.UTC(2027, 0, 1));
    expect(parseRRule("FREQ=HOURLY")).toBeNull();
    expect(parseRRule("FREQ=DAILY;INTERVAL=0")).toBeNull();
    expect(parseRRule("FREQ=WEEKLY;BYDAY=XX")).toBeNull();
    expect(parseRRule("FREQ=DAILY;COUNT=abc")).toBeNull();
    expect(parseRRule("")).toBeNull();
    expect(parseRRule(null)).toBeNull();
    expect(isValidRRule("FREQ=MONTHLY;BYMONTHDAY=-1")).toBe(true);
    expect(isValidRRule("nope")).toBe(false);
  });

  it("nextOccurrence：DAILY INTERVAL/COUNT、WEEKLY BYDAY、MONTHLY -1（月末）、YEARLY BYMONTH、UNTIL 耗尽", () => {
    // 锚点 = after（2027-01-01T08:00Z 计为第 1 次）
    expect(nextOccurrences("FREQ=DAILY;INTERVAL=2;COUNT=3", "2027-01-01T08:00:00.000Z", 3)).toEqual(
      ["2027-01-03T08:00:00.000Z", "2027-01-05T08:00:00.000Z"]
    );
    // 2027-01-05 是周二
    expect(nextOccurrences("FREQ=WEEKLY;BYDAY=MO,WE", "2027-01-05T09:00:00.000Z", 3)).toEqual([
      "2027-01-06T09:00:00.000Z",
      "2027-01-11T09:00:00.000Z",
      "2027-01-13T09:00:00.000Z",
    ]);
    expect(nextOccurrences("FREQ=MONTHLY;BYMONTHDAY=-1", "2027-01-15T10:00:00.000Z", 2)).toEqual([
      "2027-01-31T10:00:00.000Z",
      "2027-02-28T10:00:00.000Z",
    ]);
    expect(nextOccurrence("FREQ=MONTHLY;BYMONTHDAY=15", "2027-01-16T00:00:00.000Z")).toBe(
      "2027-02-15T00:00:00.000Z"
    );
    expect(nextOccurrence("FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=1", "2027-01-01T00:00:00.000Z")).toBe(
      "2027-03-01T00:00:00.000Z"
    );
    expect(nextOccurrence("FREQ=DAILY;UNTIL=20270103T080000Z", "2027-01-01T08:00:00.000Z")).toBe(
      "2027-01-02T08:00:00.000Z"
    );
    expect(nextOccurrence("FREQ=DAILY;INTERVAL=1;COUNT=1", "2027-01-01T08:00:00.000Z")).toBeNull();
    expect(nextOccurrence("bad", "2027-01-01T08:00:00.000Z")).toBeNull();
    expect(nextOccurrence(null, "2027-01-01T08:00:00.000Z")).toBeNull();
  });

  it("nextOccurrence 支持 anchor/skip（与 kernel complete 的 COUNT 跨期语义一致）", () => {
    // 锚定 2027-01-01，已消费 1 次（skip=1），after=01-01 → 下一次是 01-03（COUNT=3 还可产出 01-03/01-05）
    expect(
      nextOccurrence("FREQ=DAILY;INTERVAL=2;COUNT=3", "2027-01-01T08:00:00.000Z", {
        anchor: "2027-01-01T08:00:00.000Z",
        skip: 1,
      })
    ).toBe("2027-01-03T08:00:00.000Z");
  });

  it("buildRRule：结构化表单 → RRULE 文本；非法输入给错误 key", () => {
    expect(buildRRule(defaultRruleForm())).toEqual({ ok: true, rrule: null, errorKey: null });
    expect(
      buildRRule({
        ...defaultRruleForm(),
        freq: "WEEKLY",
        interval: "2",
        byDay: [0, 2],
        count: "10",
      })
    ).toEqual({
      ok: true,
      rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10",
      errorKey: null,
    });
    expect(buildRRule({ ...defaultRruleForm(), freq: "MONTHLY", byMonthDay: "15" }).rrule).toBe(
      "FREQ=MONTHLY;BYMONTHDAY=15"
    );
    expect(
      buildRRule({ ...defaultRruleForm(), freq: "YEARLY", byMonth: "3,9", byMonthDay: "1" }).rrule
    ).toBe("FREQ=YEARLY;BYMONTH=3,9;BYMONTHDAY=1");
    expect(buildRRule({ ...defaultRruleForm(), freq: "DAILY" }).rrule).toBe("FREQ=DAILY");
    expect(buildRRule({ ...defaultRruleForm(), freq: "DAILY", interval: "0" })).toMatchObject({
      ok: false,
      errorKey: "panels.todo.rrule.errInterval",
    });
    expect(buildRRule({ ...defaultRruleForm(), freq: "DAILY", count: "x" })).toMatchObject({
      ok: false,
      errorKey: "panels.todo.rrule.errCount",
    });
    expect(buildRRule({ ...defaultRruleForm(), freq: "MONTHLY", byMonthDay: "0" })).toMatchObject({
      ok: false,
      errorKey: "panels.todo.rrule.errMonthDay",
    });
    expect(buildRRule({ ...defaultRruleForm(), freq: "YEARLY", byMonth: "13" })).toMatchObject({
      ok: false,
      errorKey: "panels.todo.rrule.errMonth",
    });
    expect(
      buildRRule({ ...defaultRruleForm(), freq: "custom", custom: "FREQ=HOURLY" })
    ).toMatchObject({ ok: false, errorKey: "panels.todo.rrule.errCustom" });
    expect(
      buildRRule({ ...defaultRruleForm(), freq: "custom", custom: "FREQ=DAILY;COUNT=3" })
    ).toEqual({ ok: true, rrule: "FREQ=DAILY;COUNT=3", errorKey: null });
  });

  it("rruleFormFrom：可无损表达 → 结构化；含 UNTIL/DTSTART 等 → 自定义；非法 → 自定义", () => {
    const weekly = rruleFormFrom("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4");
    expect(weekly).toMatchObject({ freq: "WEEKLY", interval: "2", byDay: [0, 2], count: "4" });
    expect(rruleFormFrom(null).freq).toBe("none");
    expect(rruleFormFrom("FREQ=DAILY;UNTIL=20270110T000000Z")).toMatchObject({
      freq: "custom",
      custom: "FREQ=DAILY;UNTIL=20270110T000000Z",
    });
    expect(rruleFormFrom("FREQ=MONTHLY;BYMONTHDAY=1,15").freq).toBe("custom");
    expect(rruleFormFrom("FREQ=HOURLY").freq).toBe("custom");
  });

  it("describeRRule 生成人话（含每周星期、每月日、次数与自定义原文）", () => {
    const t = (key: string, vars?: Record<string, string | number>): string =>
      vars === undefined ? key : `${key}(${Object.values(vars).join(",")})`;
    expect(describeRRule("FREQ=DAILY", t)).toBe("panels.todo.rrule.desc.daily");
    expect(describeRRule("FREQ=DAILY;INTERVAL=3", t)).toBe("panels.todo.rrule.desc.dailyN(3)");
    expect(describeRRule("FREQ=WEEKLY;BYDAY=MO,WE;COUNT=5", t)).toBe(
      "panels.todo.rrule.desc.weeklypanels.todo.rrule.detail.weekdays(panels.todo.cal.monpanels.todo.rrule.daySeppanels.todo.cal.wed)panels.todo.rrule.detail.count(5)"
    );
    expect(describeRRule("FREQ=MONTHLY;BYMONTHDAY=15", t)).toBe(
      "panels.todo.rrule.desc.monthlypanels.todo.rrule.detail.monthDay(15)"
    );
    expect(describeRRule("", t)).toBe("");
  });
});

describe("todo logic · Inspector 草稿 / AI 入参", () => {
  const base = T({
    id: "t1",
    title: "原标题",
    notesMd: "旧备注",
    dueAt: iso(new Date(2027, 0, 7, 9, 0)),
    priority: 1,
    tags: ["a"],
    projectId: "p1",
    links: { sessionId: "s1" },
  });

  it("draftFromTask 往返后 buildTaskPatch 无变化 → patch=null", () => {
    const draft = draftFromTask(base);
    expect(draft.dueLocal).toBe("2027-01-07T09:00");
    expect(draft.tags).toBe("a");
    expect(buildTaskPatch(base, draft)).toEqual({ ok: true, patch: null, errorKey: null });
  });

  it("buildTaskPatch 只含变化字段（title/notes/priority/tags/rrule/project/links/due）", () => {
    const draft = {
      ...draftFromTask(base),
      title: "  新标题 ",
      notesMd: "新备注",
      priority: 3,
      tags: "a, b",
      projectId: "",
      dueLocal: "2027-01-08T09:00",
      rruleForm: { ...defaultRruleForm(), freq: "DAILY" as const },
      linkSession: "",
      linkNote: "n1",
    };
    const res = buildTaskPatch(base, draft);
    expect(res.ok).toBe(true);
    expect(res.patch).toEqual({
      title: "新标题",
      notesMd: "新备注",
      dueAt: iso(new Date(2027, 0, 8, 9, 0)),
      priority: 3,
      projectId: null,
      tags: ["a", "b"],
      rrule: "FREQ=DAILY",
      links: { noteId: "n1" },
    });
  });

  it("buildTaskPatch 校验：空标题 / 非法提醒 / 非法 RRULE；清空 rrule 与 links 传 null", () => {
    const draft = draftFromTask(base);
    expect(buildTaskPatch(base, { ...draft, title: "   " })).toMatchObject({
      ok: false,
      errorKey: "panels.todo.inspector.errTitle",
    });
    expect(buildTaskPatch(base, { ...draft, remind: "-5" })).toMatchObject({
      ok: false,
      errorKey: "panels.todo.inspector.errRemind",
    });
    expect(
      buildTaskPatch(base, {
        ...draft,
        rruleForm: { ...defaultRruleForm(), freq: "DAILY", interval: "0" },
      })
    ).toMatchObject({
      ok: false,
      errorKey: "panels.todo.rrule.errInterval",
    });
    const clear = buildTaskPatch(
      { ...base, rrule: "FREQ=DAILY", links: { sessionId: "s1" } },
      {
        ...draftFromTask({ ...base, rrule: "FREQ=DAILY" }),
        rruleForm: defaultRruleForm(),
        linkSession: "",
      }
    );
    expect(clear.patch).toEqual({ rrule: null, links: null });
  });

  it("buildAiInput：new_once 省略 delivery；session 带 sessionId；new 保留 delivery", () => {
    expect(
      buildAiInput({ instruction: "  整理纪要 ", delivery: "new_once", sessionId: "s" })
    ).toEqual({ instruction: "整理纪要" });
    expect(
      buildAiInput({ instruction: "跑一下", delivery: "session", sessionId: " sess-1 " })
    ).toEqual({
      instruction: "跑一下",
      delivery: "session",
      sessionId: "sess-1",
    });
    expect(buildAiInput({ instruction: "跑一下", delivery: "new", sessionId: "" })).toEqual({
      instruction: "跑一下",
      delivery: "new",
    });
  });
});

describe("todo logic · 错误码与工作流展示", () => {
  it("errorMessageKey / describeTodoError：已知码给具体文案，未知码走通用模板（带原始消息）", () => {
    expect(errorMessageKey("todo/not-found")).toBe("panels.todo.err.notFound");
    expect(errorMessageKey("workflows/schedule-unavailable")).toBe(
      "panels.todo.auto.err.scheduleUnavailable"
    );
    expect(errorMessageKey("weird/code")).toBe("panels.todo.err.generic");
    const t = (key: string, vars?: Record<string, string | number>): string =>
      vars === undefined ? key : `${key}:${JSON.stringify(vars)}`;
    expect(describeTodoError(t, { code: "todo/not-found", message: "x" })).toEqual({
      title: "panels.todo.err.notFound",
      code: "todo/not-found",
      detail: "x",
    });
    expect(describeTodoError(t, { code: "weird/code", message: "boom" })).toEqual({
      title: 'panels.todo.err.generic:{"message":"boom"}',
      code: "weird/code",
      detail: "",
    });
    expect(describeTodoError(t, { code: "todo/empty-title", message: "" })).toEqual({
      title: "panels.todo.quick.errEmpty",
      code: "todo/empty-title",
      detail: "",
    });
  });

  it("步骤类型 / 触发方式 / 运行状态标签 key 全覆盖", () => {
    for (const type of [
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
      "nope",
    ]) {
      expect(stepTypeLabelKey(type)).toMatch(/^panels\.todo\.auto\.stepType\./);
    }
    expect(stepTypeLabelsCovered()).toBe(13);
    for (const kind of ["schedule", "manual", "event", "app-start", "inbox", "x"]) {
      expect(triggerKindLabelKey(kind)).toMatch(/^panels\.todo\.auto\.trigger\./);
    }
    expect(runStatusLabelKey("succeeded")).toBe("panels.todo.auto.status.succeeded");
    expect(runStatusLabelKey("pending")).toBe("panels.todo.auto.status.pending");
    expect(runStatusLabelKey("weird")).toBe("panels.todo.auto.status.unknown");
    expect(runStatusTone("succeeded")).toBe("ok");
    expect(runStatusTone("failed")).toBe("bad");
    expect(runStatusTone("running")).toBe("busy");
    expect(runStatusTone("cancelled")).toBe("muted");
    expect(formatDuration(350)).toBe("350ms");
    expect(formatDuration(1234)).toBe("1.2s");
    expect(formatDuration(null)).toBe("");
  });

  it("stepSummary / triggerSummary / pickSelectedWorkflow / workflowTriggerText", () => {
    const step = (
      over: Partial<WorkflowStep> & { type: string; config: Record<string, unknown> }
    ): WorkflowStep => ({
      id: "s",
      ...over,
    });
    expect(stepSummary(step({ type: "notify", config: { title: "标题", body: "正文" } }))).toBe(
      "标题 — 正文"
    );
    expect(
      stepSummary(
        step({ type: "http.request", config: { method: "POST", url: "https://example.com" } })
      )
    ).toBe("POST https://example.com");
    expect(
      stepSummary(step({ type: "http.request", config: { url: "https://example.com" } }))
    ).toBe("GET https://example.com");
    expect(
      stepSummary(
        step({ type: "todo.add", config: { title: "写周报", dueAt: "2027-01-07T09:00:00.000Z" } })
      )
    ).toBe("写周报 · 2027-01-07T09:00:00.000Z");
    expect(stepSummary(step({ type: "delay", config: { seconds: 5 } }))).toBe("5s");
    expect(
      stepSummary(step({ type: "agent.prompt", config: { preset: "mychat-work", prompt: "总结" } }))
    ).toBe("[mychat-work] 总结");
    expect(
      stepSummary(step({ type: "tool.call", config: { tool: "note_search", args: { q: "x" } } }))
    ).toBe('note_search({"q":"x"})');
    expect(
      triggerSummary({ kind: "event", event: "task.completed", filter: { projectId: "p1" } })
    ).toBe("task.completed projectId=p1");
    expect(triggerSummary({ kind: "inbox", dir: "workflows/inbox/a" })).toBe("workflows/inbox/a");
    expect(triggerSummary({ kind: "manual" })).toBe("");
    expect(
      triggerSummary({
        kind: "schedule",
        timing: { kind: "daily", daily: { time: "08:00", time_zone: "UTC" } },
      })
    ).toContain('"daily"');
    const wf = (id: string, name: string): Workflow => ({
      id,
      name,
      description: "",
      enabled: true,
      trigger: { kind: "manual" },
      steps: [],
      variables: {},
      createdAt: 0,
      updatedAt: 0,
      scheduleId: null,
      lastRun: null,
    });
    expect(pickSelectedWorkflow([], null)).toBeNull();
    expect(pickSelectedWorkflow([wf("a", "A"), wf("b", "B")], null)).toBe("a");
    expect(pickSelectedWorkflow([wf("a", "A"), wf("b", "B")], "b")).toBe("b");
    expect(pickSelectedWorkflow([wf("a", "A")], "gone")).toBe("a");
    expect(workflowTriggerText({ kind: "manual" }, (k) => `t:${k}`)).toBe(
      "t:panels.todo.auto.trigger.manual"
    );
    expect(isCompleted(T({ id: "c", title: "c", status: "cancelled" }))).toBe(true);
  });
});
