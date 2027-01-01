// @vitest-environment jsdom
// panels/todo/todo.test.tsx — 待办面板组件测试（W9-B，createMockKernel/createMockHost）：
// 三态/内核降级、智能列表/分组/月历、任务 CRUD/完成/重开/重复生成、Inspector/checklist/RRULE 预览、
// 快速添加自然语言、交给 AI 执行与运行结果、项目、「自动化」tab（列表/步骤画布/运行历史/立即运行/启停/改名/清空）、
// 错误码 UI、深链 ?tab=automation、wire 形状断言。

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { deferred, type Deferred } from "@/test/helpers";
import { KernelRpcError, type JsonObject, type JsonValue, type KernelInfo } from "@/kernel/types";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import TodoPanel from "./index";
import { nextOccurrences, parseQuickAdd } from "./logic";
import type { Task, TaskAi, TaskProject, TodoErrorInfo, Workflow, WorkflowRun } from "./types";

type Rec = Record<string, JsonValue>;

const jv = (value: unknown): JsonValue => value as JsonValue;

function rec(v: JsonValue | undefined): Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
}

function createBus(): { bus: PanelEventBus; emit: (event: string, payload: unknown) => void } {
  const map = new Map<string, Set<(payload: unknown) => void>>();
  const bus: PanelEventBus = {
    on: (event, handler) => {
      const set = map.get(event) ?? new Set<(payload: unknown) => void>();
      const h = handler as (payload: unknown) => void;
      set.add(h);
      map.set(event, set);
      return () => {
        set.delete(h);
      };
    },
    off: (event, handler) => {
      map.get(event)?.delete(handler as (payload: unknown) => void);
    },
    emit: (event, payload) => {
      for (const l of [...(map.get(event) ?? [])]) l(payload);
    },
  };
  return {
    bus,
    emit: (event, payload) => {
      for (const l of [...(map.get(event) ?? [])]) l(payload);
    },
  };
}

// ── 夹具（时间相对当前本地日构造，避免跨日/跨时区脆弱）──────────────────────

const NOW = new Date();
const DUE_TODAY = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 23, 59, 0, 0);
const DUE_YESTERDAY = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 1, 12, 0, 0, 0);
const DUE_TOMORROW = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + 1, 9, 30, 0, 0);
const DUE_LATER = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + 20, 9, 0, 0, 0);

function mkTask(over: Partial<Task> & { id: string; title: string }): Task {
  return {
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
  };
}

function fixtureTasks(): Task[] {
  return [
    mkTask({ id: "t-inbox", title: "收件箱任务", status: "inbox", tags: ["杂事"], order: 1 }),
    mkTask({
      id: "t-today",
      title: "今天要交报告",
      dueAt: DUE_TODAY.toISOString(),
      priority: 2,
      tags: ["工作"],
      projectId: "p1",
      order: 2,
    }),
    mkTask({
      id: "t-overdue",
      title: "逾期任务",
      dueAt: DUE_YESTERDAY.toISOString(),
      tags: ["工作"],
      order: 3,
    }),
    mkTask({
      id: "t-tomorrow",
      title: "明天开会",
      dueAt: DUE_TOMORROW.toISOString(),
      projectId: "p1",
      order: 4,
    }),
    mkTask({ id: "t-later", title: "下月续费", dueAt: DUE_LATER.toISOString(), order: 5 }),
    mkTask({
      id: "t-done",
      title: "已完成的旧任务",
      status: "done",
      completedAt: DUE_YESTERDAY.toISOString(),
      order: 6,
    }),
    mkTask({
      id: "t-recur",
      title: "每天喝水",
      dueAt: new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 0, 30, 0, 0).toISOString(),
      rrule: "FREQ=DAILY",
      order: 7,
    }),
    mkTask({
      id: "t-ai",
      title: "AI 任务",
      dueAt: DUE_TOMORROW.toISOString(),
      order: 8,
      ai: {
        instruction: "整理会议纪要",
        scheduleId: "sched-1",
        delivery: "new_once",
        sessionId: null,
        lastRunAt: null,
        lastRunConversationId: null,
        lastError: null,
        runs: [
          {
            at: "2027-01-02T00:00:00.000Z",
            scheduleId: "sched-1",
            ok: true,
            conversationId: "sess-old",
            code: null,
          },
        ],
      },
    }),
  ];
}

function fixtureProjects(): TaskProject[] {
  return [{ id: "p1", name: "工作", color: null, order: 1, createdAt: "", updatedAt: "" }];
}

function fixtureWorkflows(): Workflow[] {
  return [
    {
      id: "wf-1",
      name: "每日日报",
      description: "每天早上汇总待办",
      enabled: true,
      trigger: {
        kind: "schedule",
        timing: { kind: "daily", daily: { time: "08:00", time_zone: "Asia/Shanghai" } },
      },
      steps: [
        { id: "step-1", type: "llm.transform", config: { prompt: "总结未完成任务" } },
        {
          id: "step-2",
          name: "发通知",
          type: "notify",
          config: { title: "日报", body: "已生成" },
          when: "steps.step-1.status == 'succeeded'",
        },
        {
          id: "step-3",
          type: "http.request",
          config: { method: "POST", url: "https://example.com/hook" },
          continueOnError: true,
        },
      ],
      variables: {},
      createdAt: 1,
      updatedAt: 2,
      scheduleId: "dsh-sched-1",
      lastRun: {
        runId: "run-old",
        status: "succeeded",
        startedAt: 50,
        finishedAt: 60,
        triggerKind: "manual",
      },
    },
    {
      id: "wf-2",
      name: "手动整理",
      description: "",
      enabled: false,
      trigger: { kind: "manual" },
      steps: [{ id: "only", type: "todo.add", config: { title: "整理周报" } }],
      variables: {},
      createdAt: 3,
      updatedAt: 4,
      scheduleId: null,
      lastRun: null,
    },
  ];
}

function fixtureRuns(): Record<string, WorkflowRun[]> {
  return {
    "wf-1": [
      {
        id: "run-old",
        workflowId: "wf-1",
        workflowName: "每日日报",
        triggerKind: "manual",
        triggerAt: 50,
        status: "succeeded",
        startedAt: 50,
        finishedAt: 60,
        steps: [
          {
            stepId: "step-1",
            status: "succeeded",
            output: "要点 1；要点 2",
            error: "",
            startedAt: 50,
            finishedAt: 55,
            sessionId: null,
          },
          {
            stepId: "step-2",
            status: "succeeded",
            output: "日报 — 已生成",
            error: "",
            startedAt: 55,
            finishedAt: 60,
            sessionId: null,
          },
        ],
      },
    ],
  };
}

// ── 内存内核世界（按真实 wire 形状模拟 todo/* + workflows/*）──────────────────

interface WorldOptions {
  tasks?: Task[];
  projects?: TaskProject[];
  workflows?: Workflow[];
  runs?: Record<string, WorkflowRun[]>;
  params?: string;
  locale?: PanelI18n["locale"];
  kernelInfo?: Partial<KernelInfo>;
  latencyMs?: number;
  listGate?: Deferred<void> | null;
  listError?: TodoErrorInfo | null;
  workflowsError?: TodoErrorInfo | null;
}

interface World {
  mock: MockKernel;
  host: MockHost;
  navigate: ReturnType<typeof vi.fn>;
  bus: { bus: PanelEventBus; emit: (event: string, payload: unknown) => void };
  store: Map<string, Task>;
  projects: TaskProject[];
  workflows: Workflow[];
  runs: Map<string, WorkflowRun[]>;
  params: string;
  locale: PanelI18n["locale"];
  listGate: Deferred<void> | null;
  listError: TodoErrorInfo | null;
  workflowsError: TodoErrorInfo | null;
  callsOf: (ns: string, method: string) => JsonObject[];
  render: () => ReturnType<typeof render>;
  emitParams: (query: string) => void;
}

function createWorld(opts: WorldOptions = {}): World {
  const mock = createMockKernel({
    ...(opts.kernelInfo === undefined ? {} : { info: opts.kernelInfo }),
    ...(opts.latencyMs === undefined ? {} : { latencyMs: opts.latencyMs }),
  });
  const host = createMockHost();
  const navigate = vi.fn();
  const bus = createBus();
  const store = new Map<string, Task>();
  for (const task of opts.tasks ?? fixtureTasks()) store.set(task.id, task);
  const projects = (opts.projects ?? fixtureProjects()).map((p) => ({ ...p }));
  const workflows = (opts.workflows ?? fixtureWorkflows()).map((w) => ({
    ...w,
    steps: [...w.steps],
  }));
  const runs = new Map<string, WorkflowRun[]>();
  for (const [id, list] of Object.entries(opts.runs ?? fixtureRuns())) runs.set(id, [...list]);

  let clock = 1_800_000_000_000;
  let chkSeq = 0;
  let nextSeq = 0;
  const stamp = (): string => new Date((clock += 1000)).toISOString();

  const throwIf = (error: TodoErrorInfo | null): void => {
    if (error !== null) throw new KernelRpcError(error.code, error.message);
  };

  const requireTask = (args: JsonObject): Task => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const task = store.get(id);
    if (task === undefined) throw new KernelRpcError("todo/not-found", `task ${id} not found`);
    return task;
  };

  const applyAi = (input: unknown, prev: TaskAi | null): TaskAi | null => {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
    const o = input as Record<string, unknown>;
    const instruction = typeof o.instruction === "string" ? o.instruction.trim() : "";
    if (instruction === "") return null;
    const delivery =
      o.delivery === "session" || o.delivery === "new" || o.delivery === "new_once"
        ? o.delivery
        : "new_once";
    return {
      instruction,
      scheduleId: typeof prev?.scheduleId === "string" ? prev.scheduleId : null,
      delivery,
      sessionId: typeof o.sessionId === "string" && o.sessionId !== "" ? o.sessionId : null,
      lastRunAt: prev?.lastRunAt ?? null,
      lastRunConversationId: prev?.lastRunConversationId ?? null,
      lastError: prev?.lastError ?? null,
      runs: prev?.runs ?? [],
    };
  };

  const world: World = {
    mock,
    host,
    navigate,
    bus,
    store,
    projects,
    workflows,
    runs,
    params: opts.params ?? "",
    locale: opts.locale ?? "zh-CN",
    listGate: opts.listGate ?? null,
    listError: opts.listError ?? null,
    workflowsError: opts.workflowsError ?? null,
    callsOf: (ns, method) =>
      mock.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args),
    render: () => {
      const props: PanelProps = {
        panelId: "todo",
        params: new URLSearchParams(world.params),
        navigate,
        host: host.host,
        kernel: mock.client,
        i18n: { locale: world.locale, t: (key) => key },
        events: world.bus.bus,
      };
      return render(<TodoPanel {...props} />);
    },
    emitParams: (query: string) => {
      world.params = query;
      world.bus.emit("params", new URLSearchParams(query));
    },
  };

  // ── todo/* ──
  mock.handle("todo", "list", async () => {
    if (world.listGate !== null) await world.listGate.promise;
    throwIf(world.listError);
    const tasks = [...store.values()];
    return jv({ tasks, total: tasks.length });
  });
  mock.handle("todo", "listProjects", () => jv({ projects }));
  mock.handle("todo", "create", (args) => {
    const input = rec(args["input"]);
    const title = typeof input["title"] === "string" ? input["title"] : "";
    if (title.trim() === "") throw new KernelRpcError("todo/invalid-argument", "title required");
    const ts = stamp();
    const task = mkTask({
      id: `created-${++nextSeq}`,
      title,
      dueAt: typeof input["dueAt"] === "string" ? input["dueAt"] : null,
      status: input["status"] === "inbox" ? "inbox" : "todo",
      createdAt: ts,
      updatedAt: ts,
      order: 100 + nextSeq,
    });
    store.set(task.id, task);
    return jv({ task });
  });
  mock.handle("todo", "update", (args) => {
    const cur = requireTask(args);
    const patch = rec(args["patch"]);
    const next: Task = { ...cur, updatedAt: stamp() };
    if (typeof patch["title"] === "string") next.title = patch["title"];
    if (typeof patch["notesMd"] === "string") next.notesMd = patch["notesMd"];
    if (typeof patch["priority"] === "number")
      next.priority = Math.min(3, Math.max(0, patch["priority"])) as Task["priority"];
    if (Array.isArray(patch["tags"]))
      next.tags = patch["tags"].filter((t): t is string => typeof t === "string");
    if (patch["projectId"] === null || typeof patch["projectId"] === "string")
      next.projectId = patch["projectId"];
    if (patch["dueAt"] === null || typeof patch["dueAt"] === "string") next.dueAt = patch["dueAt"];
    if (patch["rrule"] === null || typeof patch["rrule"] === "string")
      next.rrule = patch["rrule"] === "" ? null : patch["rrule"];
    if (patch["remindBeforeMin"] === null || typeof patch["remindBeforeMin"] === "number")
      next.remindBeforeMin = patch["remindBeforeMin"];
    if (Array.isArray(patch["checklist"])) {
      const list: Task["checklist"] = [];
      for (const raw of patch["checklist"]) {
        const item = rec(raw);
        const text = typeof item["text"] === "string" ? item["text"] : "";
        if (text === "") continue;
        list.push({
          id: typeof item["id"] === "string" && item["id"] !== "" ? item["id"] : `chk-${++chkSeq}`,
          text,
          done: item["done"] === true,
        });
      }
      next.checklist = list;
    }
    if (patch["links"] === null || typeof patch["links"] === "object") {
      const l = patch["links"] === null ? {} : rec(patch["links"]);
      const links: Task["links"] = {};
      if (typeof l["sessionId"] === "string") links.sessionId = l["sessionId"];
      if (typeof l["noteId"] === "string") links.noteId = l["noteId"];
      next.links = links;
    }
    if ("ai" in patch) next.ai = applyAi(patch["ai"], cur.ai);
    if (typeof patch["status"] === "string") next.status = patch["status"] as Task["status"];
    store.set(next.id, next);
    return jv({ task: next });
  });
  mock.handle("todo", "complete", (args) => {
    const cur = requireTask(args);
    if (cur.status === "done") return jv({ task: cur, nextTask: null, alreadyDone: true });
    const ts = stamp();
    const done: Task = { ...cur, status: "done", completedAt: ts, updatedAt: ts };
    let nextTask: Task | null = null;
    if (cur.rrule !== null && cur.dueAt !== null) {
      const anchor = cur.dueAt;
      const after = Math.max(Date.parse(anchor), Date.now());
      const nextIso = nextOccurrences(cur.rrule, after, 1, { anchor })[0];
      if (nextIso !== undefined) {
        nextTask = mkTask({
          ...cur,
          id: `task-next-${++nextSeq}`,
          status: "todo",
          dueAt: nextIso,
          completedAt: null,
          checklist: cur.checklist.map((item) => ({ ...item, done: false })),
          createdAt: ts,
          updatedAt: ts,
          order: 200 + nextSeq,
        });
        store.set(nextTask.id, nextTask);
      }
    }
    store.set(done.id, done);
    return jv({ task: done, nextTask });
  });
  mock.handle("todo", "reopen", (args) => {
    const cur = requireTask(args);
    const next: Task = { ...cur, status: "todo", completedAt: null, updatedAt: stamp() };
    store.set(next.id, next);
    return jv({ task: next });
  });
  mock.handle("todo", "delete", (args) => {
    const cur = requireTask(args);
    const deleted = store.delete(cur.id);
    return jv({ deleted });
  });
  mock.handle("todo", "setAi", (args) => {
    const cur = requireTask(args);
    const next: Task = {
      ...cur,
      ai: args["ai"] === null ? null : applyAi(args["ai"], cur.ai),
      updatedAt: stamp(),
    };
    store.set(next.id, next);
    return jv({ task: next });
  });
  mock.handle("todo", "armAi", (args) => {
    const cur = requireTask(args);
    if (cur.ai === null)
      throw new KernelRpcError("todo/no-ai-instruction", "task has no ai.instruction");
    const next: Task = {
      ...cur,
      ai: { ...cur.ai, scheduleId: "sched-rearmed" },
      updatedAt: stamp(),
    };
    store.set(next.id, next);
    return jv({ task: next, ok: true, scheduleId: "sched-rearmed", error: null });
  });
  mock.handle("todo", "runAiNow", (args) => {
    const cur = requireTask(args);
    if (cur.ai === null)
      throw new KernelRpcError("todo/no-ai-instruction", "task has no ai.instruction");
    const at = "2027-06-01T08:00:00.000Z";
    const run = {
      at,
      scheduleId: cur.ai.scheduleId,
      ok: true,
      conversationId: "sess-ai-new",
      code: null,
    };
    const next: Task = {
      ...cur,
      updatedAt: stamp(),
      ai: {
        ...cur.ai,
        lastRunAt: at,
        lastRunConversationId: "sess-ai-new",
        runs: [...cur.ai.runs, run],
      },
    };
    store.set(next.id, next);
    return jv({ ok: true, task: next, run, scheduleId: cur.ai.scheduleId });
  });
  mock.handle("todo", "aiRuns", (args) => {
    const cur = requireTask(args);
    if (cur.ai === null) {
      return jv({
        task: cur,
        available: true,
        scheduleId: null,
        runs: [],
        schedule: null,
        deliveries: [],
        nextAt: null,
      });
    }
    return jv({
      task: cur,
      available: true,
      scheduleId: cur.ai.scheduleId,
      runs: cur.ai.runs,
      schedule:
        cur.ai.scheduleId === null
          ? null
          : {
              id: cur.ai.scheduleId,
              title: cur.title,
              kind: "at",
              status: "active",
              scheduledAt: cur.dueAt,
              lastDelivery: null,
              nextAt: cur.dueAt,
            },
      deliveries: [],
      nextAt: cur.dueAt,
    });
  });
  mock.handle("todo", "createProject", (args) => {
    const input = rec(args["input"]);
    const name = typeof input["name"] === "string" ? input["name"] : "";
    if (name.trim() === "") throw new KernelRpcError("todo/invalid-argument", "name required");
    const project: TaskProject = {
      id: `proj-${++nextSeq}`,
      name,
      color: null,
      order: projects.length + 1,
      createdAt: stamp(),
      updatedAt: stamp(),
    };
    projects.push(project);
    return jv({ project });
  });
  mock.handle("todo", "deleteProject", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const idx = projects.findIndex((p) => p.id === id);
    if (idx < 0) throw new KernelRpcError("todo/project-not-found", `project ${id} not found`);
    projects.splice(idx, 1);
    let moved = 0;
    for (const [key, task] of store.entries()) {
      if (task.projectId === id) {
        store.set(key, { ...task, projectId: null });
        moved += 1;
      }
    }
    return jv({ deleted: true, movedTasks: moved, deletedTasks: 0 });
  });

  // ── workflows/* ──
  mock.handle("workflows", "list", () => {
    throwIf(world.workflowsError);
    return jv({ workflows, total: workflows.length });
  });
  mock.handle("workflows", "runs", (args) => {
    const id = typeof args["workflowId"] === "string" ? args["workflowId"] : "";
    const list = [...(runs.get(id) ?? [])].sort((a, b) => b.startedAt - a.startedAt);
    return jv({ runs: list, total: list.length });
  });
  mock.handle("workflows", "run", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const wf = workflows.find((w) => w.id === id);
    if (wf === undefined)
      throw new KernelRpcError("workflows/not-found", `workflow ${id} does not exist`);
    const startedAt = Date.now();
    const run: WorkflowRun = {
      id: `run-new-${++nextSeq}`,
      workflowId: wf.id,
      workflowName: wf.name,
      triggerKind: "manual",
      triggerAt: startedAt,
      status: "succeeded",
      startedAt,
      finishedAt: startedAt + 1234,
      steps: wf.steps.map((s) => ({
        stepId: s.id,
        status: "succeeded",
        output: s.type === "notify" ? "日报 — 已生成" : "done",
        error: "",
        startedAt,
        finishedAt: startedAt + 100,
        sessionId: null,
      })),
    };
    runs.set(wf.id, [run, ...(runs.get(wf.id) ?? [])]);
    wf.lastRun = {
      runId: run.id,
      status: run.status,
      startedAt,
      finishedAt: run.finishedAt,
      triggerKind: "manual",
    };
    return jv(run);
  });
  mock.handle("workflows", "setEnabled", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const wf = workflows.find((w) => w.id === id);
    if (wf === undefined)
      throw new KernelRpcError("workflows/not-found", `workflow ${id} does not exist`);
    wf.enabled = args["enabled"] === true;
    wf.updatedAt += 10;
    return jv({ workflow: wf });
  });
  mock.handle("workflows", "update", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const wf = workflows.find((w) => w.id === id);
    if (wf === undefined)
      throw new KernelRpcError("workflows/not-found", `workflow ${id} does not exist`);
    const patch = rec(args["patch"]);
    if (typeof patch["name"] === "string" && patch["name"].trim() !== "")
      wf.name = patch["name"].trim();
    wf.updatedAt += 10;
    return jv({ workflow: wf });
  });
  mock.handle("workflows", "clearRuns", (args) => {
    const id = typeof args["workflowId"] === "string" ? args["workflowId"] : "";
    const cleared = (runs.get(id) ?? []).length;
    runs.set(id, []);
    return jv({ cleared });
  });

  return world;
}

afterEach(() => {
  cleanup();
});

// ── 测试 ────────────────────────────────────────────────────────────────────

describe("todo panel · 三态与内核降级", () => {
  it("内核 connecting → 占位；切到 ready 后自动加载并渲染任务列表", async () => {
    const w = createWorld({ kernelInfo: { state: "starting" } });
    w.render();
    expect(screen.getByTestId("todo-degraded").textContent).toContain("等待内核就绪");
    expect(screen.getByTestId("panel-todo").getAttribute("data-kernel-state")).toBe("connecting");
    expect(w.callsOf("todo", "list")).toHaveLength(0);

    act(() => {
      w.mock.setState("ready");
    });
    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeTruthy();
    });
    expect(w.callsOf("todo", "list")[0]).toEqual({ options: {} });
    expect(w.callsOf("todo", "listProjects")[0]).toEqual({});
    expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    expect(screen.getByTestId("task-row-t-recur")).toBeTruthy();
    expect(screen.getByTestId("todo-view-title").textContent).toBe("今天");
  });

  it("内核 down → 占位文案；点重试不崩", () => {
    const w = createWorld({ kernelInfo: { state: "failed" } });
    w.render();
    const box = screen.getByTestId("todo-degraded");
    expect(box.textContent).toContain("内核不可用");
    fireEvent.click(screen.getByTestId("todo-retry-kernel"));
    expect(screen.getByTestId("todo-degraded")).toBeTruthy();
  });

  it("degraded（高延迟）→ 仍可用并显示慢速提示", async () => {
    const w = createWorld({ latencyMs: 5000 });
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeTruthy();
    });
    expect(screen.getByTestId("todo-kernel-degraded")).toBeTruthy();
    expect(screen.getByTestId("panel-todo").getAttribute("data-kernel-state")).toBe("degraded");
  });

  it("加载中（todo/list 未返回）→ todo-loading；返回后进入就绪", async () => {
    const gate = deferred<void>();
    const w = createWorld({ listGate: gate });
    w.render();
    expect(screen.getByTestId("todo-loading")).toBeTruthy();
    await act(async () => {
      gate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeTruthy();
    });
    expect(screen.queryByTestId("todo-loading")).toBeNull();
  });

  it("启动失败 → 错误态 + 错误码；重试成功 → 渲染列表", async () => {
    const w = createWorld({
      listError: { code: "todo/internal", message: "storageDomain unavailable" },
    });
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("todo-boot-error")).toBeTruthy();
    });
    expect(screen.getByTestId("todo-boot-error-code").textContent).toBe("todo/internal");
    expect(screen.getByTestId("todo-boot-error").textContent).toContain("加载待办失败");
    expect(screen.getByTestId("todo-boot-error").textContent).toContain(
      "storageDomain unavailable"
    );

    w.listError = null;
    fireEvent.click(screen.getByTestId("todo-boot-retry"));
    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeTruthy();
    });
    expect(screen.queryByTestId("todo-boot-error")).toBeNull();
  });
});

describe("todo panel · 智能列表 / 分组 / 月历", () => {
  it("左栏计数 + 各智能列表过滤正确", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeTruthy();
    });
    expect(screen.getByTestId("smart-count-inbox").textContent).toBe("1");
    expect(screen.getByTestId("smart-count-today").textContent).toBe("2");
    expect(screen.getByTestId("smart-count-upcoming").textContent).toBe("3");
    // 逾期 = 未完成且 dueAt < now（t-overdue 昨天 + t-recur 今天 00:30；最后一分钟内 t-today 也可能落进来）
    expect(Number(screen.getByTestId("smart-count-overdue").textContent)).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("smart-count-done").textContent).toBe("1");

    fireEvent.click(screen.getByTestId("smart-inbox"));
    expect(screen.getByTestId("task-row-t-inbox")).toBeTruthy();
    expect(screen.queryByTestId("task-row-t-today")).toBeNull();
    expect(screen.getByTestId("group-none")).toBeTruthy();

    fireEvent.click(screen.getByTestId("smart-overdue"));
    expect(screen.getByTestId("group-overdue")).toBeTruthy();
    expect(screen.getByTestId("task-row-t-overdue")).toBeTruthy();
    expect(screen.getByTestId("task-row-t-recur")).toBeTruthy();
    expect(screen.queryByTestId("task-row-t-inbox")).toBeNull();
    expect(screen.queryByTestId("task-row-t-tomorrow")).toBeNull();

    fireEvent.click(screen.getByTestId("smart-upcoming"));
    expect(screen.getByTestId("group-tomorrow").textContent).toContain("明天");
    expect(screen.getByTestId("task-row-t-tomorrow")).toBeTruthy();
    expect(screen.getByTestId("task-row-t-ai")).toBeTruthy();
    expect(screen.getByTestId("group-later")).toBeTruthy();

    fireEvent.click(screen.getByTestId("smart-done"));
    expect(screen.getByTestId("task-row-t-done")).toBeTruthy();
    expect(screen.getByTestId("task-row-t-done").getAttribute("data-done")).toBe("true");
  });

  it("项目 / 标签视图过滤；空列表显示空态", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("project-p1")).toBeTruthy();
    });
    expect(screen.getByTestId("project-count-p1").textContent).toBe("2");
    fireEvent.click(screen.getByTestId("project-p1"));
    expect(screen.getByTestId("todo-view-title").textContent).toBe("工作");
    expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    expect(screen.getByTestId("task-row-t-tomorrow")).toBeTruthy();
    expect(screen.queryByTestId("task-row-t-inbox")).toBeNull();

    fireEvent.click(screen.getByTestId("tag-工作"));
    expect(screen.getByTestId("todo-view-title").textContent).toBe("#工作");
    expect(screen.getByTestId("task-row-t-overdue")).toBeTruthy();
    expect(screen.queryByTestId("task-row-t-tomorrow")).toBeNull();

    fireEvent.click(screen.getByTestId("tag-杂事"));
    expect(screen.getByTestId("task-row-t-inbox")).toBeTruthy();
    fireEvent.click(screen.getByTestId("task-checkbox-t-inbox"));
    await waitFor(() => {
      expect(screen.getByTestId("todo-empty")).toBeTruthy();
    });
  });

  it("月历网格：今天有标记、任务落到对应日、切换月份；点任务条选中", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("mode-calendar"));
    expect(screen.getByTestId("calendar-view")).toBeTruthy();
    const todayKey = `${NOW.getFullYear()}-${String(NOW.getMonth() + 1).padStart(2, "0")}-${String(NOW.getDate()).padStart(2, "0")}`;
    const todayCell = screen.getByTestId(`cal-day-${todayKey}`);
    expect(todayCell.getAttribute("data-today")).toBe("true");
    expect(screen.getByTestId("cal-chip-t-today")).toBeTruthy();
    expect(screen.getByTestId("cal-chip-t-recur")).toBeTruthy();

    const title = screen.getByTestId("cal-title").textContent;
    fireEvent.click(screen.getByTestId("cal-next"));
    expect(screen.getByTestId("cal-title").textContent).not.toBe(title);
    fireEvent.click(screen.getByTestId("cal-today"));
    expect(screen.getByTestId("cal-title").textContent).toBe(title);

    fireEvent.click(screen.getByTestId("cal-chip-t-today"));
    expect(screen.getByTestId("todo-inspector").getAttribute("data-task-id")).toBe("t-today");

    fireEvent.click(screen.getByTestId("mode-list"));
    expect(screen.getByTestId("task-list")).toBeTruthy();
  });
});

describe("todo panel · 完成 / 重开 / 重复任务", () => {
  it("行内 checkbox 完成 → todo/complete wire {id, options:{}}；任务移入已完成并提示", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-checkbox-t-today"));
    await waitFor(() => {
      expect(screen.getByTestId("todo-notice").textContent).toBe("任务已完成");
    });
    expect(w.callsOf("todo", "complete")).toEqual([{ id: "t-today", options: {} }]);
    expect(screen.queryByTestId("task-row-t-today")).toBeNull();
    expect(screen.getByTestId("smart-count-done").textContent).toBe("2");
    fireEvent.click(screen.getByTestId("smart-done"));
    expect(screen.getByTestId("task-row-t-today").getAttribute("data-done")).toBe("true");
  });

  it("完成重复任务 → nextTask 进入列表并提示下一期", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-recur")).toBeTruthy();
    });
    expect(screen.getByTestId("task-rule-t-recur").textContent).toBe("每天");
    fireEvent.click(screen.getByTestId("task-checkbox-t-recur"));
    await waitFor(() => {
      expect(screen.getByTestId("todo-notice").textContent).toContain("下一期");
    });
    expect(screen.queryByTestId("task-row-t-recur")).toBeNull();
    fireEvent.click(screen.getByTestId("smart-upcoming"));
    expect(screen.getByTestId("task-row-task-next-1")).toBeTruthy();
    expect(screen.getByTestId("task-rule-task-next-1").textContent).toBe("每天");
  });

  it("已完成任务点 checkbox → todo/reopen {id}；状态回到待办", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("smart-done")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("smart-done"));
    fireEvent.click(screen.getByTestId("task-checkbox-t-done"));
    await waitFor(() => {
      expect(screen.getByTestId("todo-notice").textContent).toBe("任务已重开");
    });
    expect(w.callsOf("todo", "reopen")).toEqual([{ id: "t-done" }]);
    expect(screen.queryByTestId("task-row-t-done")).toBeNull();
    expect(screen.getByTestId("smart-count-done").textContent).toBe("0");
  });
});

describe("todo panel · Inspector / checklist / RRULE", () => {
  it("未选中时显示空提示；选中后显示详情", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("todo-inspector-empty")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    const inspector = screen.getByTestId("todo-inspector");
    expect(inspector.getAttribute("data-task-id")).toBe("t-today");
    expect((screen.getByTestId("edit-title") as HTMLInputElement).value).toBe("今天要交报告");
    expect((screen.getByTestId("edit-priority") as HTMLSelectElement).value).toBe("2");
    expect(screen.getByTestId("task-row-t-today").getAttribute("data-selected")).toBe("true");
  });

  it("编辑标题/备注/优先级后保存 → todo/update 只含变化字段；无变化不发 RPC", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    fireEvent.click(screen.getByTestId("todo-save"));
    expect(screen.getByTestId("edit-info").textContent).toBe("没有需要保存的修改");
    expect(w.callsOf("todo", "update")).toHaveLength(0);

    fireEvent.change(screen.getByTestId("edit-title"), { target: { value: "今天要交季度报告" } });
    fireEvent.change(screen.getByTestId("edit-notes"), { target: { value: "记得附上数据" } });
    fireEvent.change(screen.getByTestId("edit-priority"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("todo-save"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")).toHaveLength(1);
    });
    expect(w.callsOf("todo", "update")[0]).toEqual({
      id: "t-today",
      patch: { title: "今天要交季度报告", notesMd: "记得附上数据", priority: 3 },
    });
    await waitFor(() => {
      expect(screen.getByTestId("todo-notice").textContent).toBe("已保存");
    });
    expect(screen.getByTestId("task-open-t-today").textContent).toContain("今天要交季度报告");
    expect((screen.getByTestId("edit-notes") as HTMLTextAreaElement).value).toBe("记得附上数据");
  });

  it("标题清空 → 校验错误不调用内核", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    fireEvent.change(screen.getByTestId("edit-title"), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("todo-save"));
    expect(screen.getByTestId("edit-error").textContent).toBe("标题不能为空");
    expect(w.callsOf("todo", "update")).toHaveLength(0);
  });

  it("Inspector 草稿按任务归属：checklist 即时保存（task.updatedAt 变化）不丢未保存的标题编辑", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    fireEvent.change(screen.getByTestId("edit-title"), { target: { value: "未保存的新标题" } });
    fireEvent.change(screen.getByTestId("chk-new-input"), { target: { value: "子项 A" } });
    fireEvent.click(screen.getByTestId("chk-add"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId("chk-text-chk-1").textContent).toBe("子项 A");
    });
    expect((screen.getByTestId("edit-title") as HTMLInputElement).value).toBe("未保存的新标题");
    // 保存时只提交草稿里的变化（标题 + 不会重发 checklist，因为草稿里的 checklist 不在表单范围）
    fireEvent.click(screen.getByTestId("todo-save"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")).toHaveLength(2);
    });
    expect(w.callsOf("todo", "update")[1]).toEqual({
      id: "t-today",
      patch: { title: "未保存的新标题" },
    });
  });

  it("checklist：添加 / 勾选 / 删除都即时走 todo/update patch.checklist", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    expect(screen.getByTestId("checklist-empty")).toBeTruthy();
    fireEvent.change(screen.getByTestId("chk-new-input"), { target: { value: "写摘要" } });
    fireEvent.click(screen.getByTestId("chk-add"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")).toHaveLength(1);
    });
    expect(w.callsOf("todo", "update")[0]).toEqual({
      id: "t-today",
      patch: { checklist: [{ id: "", text: "写摘要", done: false }] },
    });
    await waitFor(() => {
      expect(screen.getByTestId("chk-text-chk-1").textContent).toBe("写摘要");
    });
    expect(screen.getByTestId("task-checklist-t-today").textContent).toBe("子项 0/1");

    fireEvent.click(screen.getByTestId("chk-toggle-chk-1"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")).toHaveLength(2);
    });
    expect(w.callsOf("todo", "update")[1]).toEqual({
      id: "t-today",
      patch: { checklist: [{ id: "chk-1", text: "写摘要", done: true }] },
    });
    await waitFor(() => {
      expect(screen.getByTestId("chk-text-chk-1").closest("li")?.getAttribute("data-done")).toBe(
        "true"
      );
    });

    fireEvent.click(screen.getByTestId("chk-remove-chk-1"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")).toHaveLength(3);
    });
    expect(w.callsOf("todo", "update")[2]).toEqual({ id: "t-today", patch: { checklist: [] } });
    await waitFor(() => {
      expect(screen.getByTestId("checklist-empty")).toBeTruthy();
    });
  });

  it("RRULE 编辑器：每周 + 周一/周三 → 预览 3 期；保存写 patch.rrule；改回不重复清空", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    expect(screen.queryByTestId("rrule-preview")).toBeNull();

    fireEvent.change(screen.getByTestId("rrule-freq"), { target: { value: "WEEKLY" } });
    fireEvent.click(screen.getByTestId("rrule-day-0"));
    fireEvent.click(screen.getByTestId("rrule-day-2"));
    const expected = nextOccurrences(
      "FREQ=WEEKLY;BYDAY=MO,WE",
      Math.max(DUE_TODAY.getTime(), Date.now()),
      3,
      { anchor: DUE_TODAY.toISOString() }
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("rrule-preview-item")).toHaveLength(3);
    });
    const shown = screen.getAllByTestId("rrule-preview-item").map((el) => el.textContent);
    expect(shown).toHaveLength(expected.length);
    expect(screen.getByTestId("rrule-preview").textContent).toContain("FREQ=WEEKLY;BYDAY=MO,WE");

    fireEvent.click(screen.getByTestId("todo-save"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")).toHaveLength(1);
    });
    expect(w.callsOf("todo", "update")[0]).toEqual({
      id: "t-today",
      patch: { rrule: "FREQ=WEEKLY;BYDAY=MO,WE" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("edit-rrule-saved").textContent).toContain(
        "FREQ=WEEKLY;BYDAY=MO,WE"
      );
    });

    // 改回不重复 → patch.rrule = null
    fireEvent.change(screen.getByTestId("rrule-freq"), { target: { value: "none" } });
    fireEvent.click(screen.getByTestId("todo-save"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")).toHaveLength(2);
    });
    expect(w.callsOf("todo", "update")[1]).toEqual({ id: "t-today", patch: { rrule: null } });
  });

  it("RRULE 编辑器：每月 15 日预览、非法输入报错、自定义 RRULE", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    fireEvent.change(screen.getByTestId("rrule-freq"), { target: { value: "MONTHLY" } });
    fireEvent.change(screen.getByTestId("rrule-monthday"), { target: { value: "15" } });
    expect(screen.getAllByTestId("rrule-preview-item")).toHaveLength(3);
    expect(screen.getByTestId("rrule-preview").textContent).toContain("FREQ=MONTHLY;BYMONTHDAY=15");

    fireEvent.change(screen.getByTestId("rrule-interval"), { target: { value: "0" } });
    expect(screen.getByTestId("rrule-error").textContent).toBe("间隔须为 1–999 的整数");
    expect(screen.queryByTestId("rrule-preview")).toBeNull();

    fireEvent.change(screen.getByTestId("rrule-freq"), { target: { value: "custom" } });
    fireEvent.change(screen.getByTestId("rrule-custom"), { target: { value: "FREQ=HOURLY" } });
    expect(screen.getByTestId("rrule-error").textContent).toContain("不是有效的 RRULE");
    // COUNT=3 且锚定在截止日（锚点计为第 1 次）→ 预览只剩 2 期
    fireEvent.change(screen.getByTestId("rrule-custom"), {
      target: { value: "FREQ=DAILY;COUNT=3" },
    });
    expect(screen.getByTestId("rrule-preview").textContent).toContain("FREQ=DAILY;COUNT=3");
    expect(screen.getAllByTestId("rrule-preview-item")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("todo-save"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")[0]).toEqual({
        id: "t-today",
        patch: { rrule: "FREQ=DAILY;COUNT=3" },
      });
    });
  });

  it("关联会话/笔记：保存 links；打开按钮 navigate 到对应面板深链", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    expect((screen.getByTestId("todo-open-session") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("edit-link-session"), { target: { value: "sess-abc" } });
    fireEvent.change(screen.getByTestId("edit-link-note"), { target: { value: "note-9" } });
    fireEvent.click(screen.getByTestId("todo-open-session"));
    fireEvent.click(screen.getByTestId("todo-open-note"));
    expect(w.navigate).toHaveBeenCalledWith("#/chat?conv=sess-abc");
    expect(w.navigate).toHaveBeenCalledWith("#/notes?id=note-9");
    fireEvent.click(screen.getByTestId("todo-save"));
    await waitFor(() => {
      expect(w.callsOf("todo", "update")[0]).toEqual({
        id: "t-today",
        patch: { links: { sessionId: "sess-abc", noteId: "note-9" } },
      });
    });
  });
});

describe("todo panel · 快速添加 / 删除 / 项目", () => {
  it("快速添加「明天 10:00 交报告」→ todo/create 解析出标题与本地到期时间，新任务选中并可见", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("todo-quick-input")).toBeTruthy();
    });
    const parsed = parseQuickAdd("明天 10:00 交报告", new Date());
    fireEvent.change(screen.getByTestId("todo-quick-input"), {
      target: { value: "明天 10:00 交报告" },
    });
    fireEvent.click(screen.getByTestId("todo-quick-submit"));
    await waitFor(() => {
      expect(w.callsOf("todo", "create")).toHaveLength(1);
    });
    expect(w.callsOf("todo", "create")[0]).toEqual({
      input: { title: "交报告", dueAt: parsed.dueAt?.toISOString(), status: "todo" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("task-row-created-1")).toBeTruthy();
    });
    expect(screen.getByTestId("todo-view-title").textContent).toBe("即将到来");
    expect(screen.getByTestId("todo-inspector").getAttribute("data-task-id")).toBe("created-1");
    expect((screen.getByTestId("todo-quick-input") as HTMLInputElement).value).toBe("");
  });

  it("快速添加无日期 → status inbox 并跳到收件箱；空标题 → 错误条（code todo/empty-title）", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("todo-quick-input")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("todo-quick-submit"));
    await waitFor(() => {
      expect(screen.getByTestId("todo-action-error-code").textContent).toBe("todo/empty-title");
    });
    expect(screen.getByTestId("todo-action-error").textContent).toContain("请输入任务标题");
    expect(w.callsOf("todo", "create")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("todo-action-error-dismiss"));
    expect(screen.queryByTestId("todo-action-error")).toBeNull();

    fireEvent.change(screen.getByTestId("todo-quick-input"), { target: { value: "买牛奶" } });
    fireEvent.click(screen.getByTestId("todo-quick-submit"));
    await waitFor(() => {
      expect(w.callsOf("todo", "create")).toHaveLength(1);
    });
    expect(w.callsOf("todo", "create")[0]).toEqual({ input: { title: "买牛奶", status: "inbox" } });
    await waitFor(() => {
      expect(screen.getByTestId("todo-view-title").textContent).toBe("收件箱");
    });
    expect(screen.getByTestId("task-row-created-1")).toBeTruthy();
  });

  it("手选日期覆盖自然语言解析：标题原样、dueAt 为所选本地时间", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("todo-quick-input")).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId("todo-quick-input"), { target: { value: "明天 评审" } });
    fireEvent.change(screen.getByTestId("todo-quick-date"), {
      target: { value: "2027-02-03T08:30" },
    });
    fireEvent.click(screen.getByTestId("todo-quick-submit"));
    await waitFor(() => {
      expect(w.callsOf("todo", "create")).toHaveLength(1);
    });
    expect(w.callsOf("todo", "create")[0]).toEqual({
      input: {
        title: "明天 评审",
        dueAt: new Date(2027, 1, 3, 8, 30, 0, 0).toISOString(),
        status: "todo",
      },
    });
  });

  it("删除任务 → todo/delete {id}；行消失、Inspector 清空", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    fireEvent.click(screen.getByTestId("todo-delete"));
    await waitFor(() => {
      expect(w.callsOf("todo", "delete")).toEqual([{ id: "t-today" }]);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("task-row-t-today")).toBeNull();
    });
    expect(screen.getByTestId("todo-inspector-empty")).toBeTruthy();
    expect(screen.getByTestId("todo-notice").textContent).toBe("任务已删除");
  });

  it("删除失败 → 动作错误条显示错误码与文案", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    w.mock.failNext("todo", "delete", "todo/not-found", "task gone");
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    fireEvent.click(screen.getByTestId("todo-delete"));
    await waitFor(() => {
      expect(screen.getByTestId("todo-action-error-code").textContent).toBe("todo/not-found");
    });
    expect(screen.getByTestId("todo-action-error").textContent).toContain("任务不存在");
    expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
  });

  it("新建/删除项目：todo/createProject {input}、todo/deleteProject {id, options}；删除当前项目视图回到收件箱", async () => {
    const w = createWorld({ projects: [], tasks: [] });
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("projects-empty")).toBeTruthy();
    });
    expect(screen.getByTestId("tags-empty")).toBeTruthy();
    fireEvent.change(screen.getByTestId("project-new-input"), { target: { value: "生活" } });
    fireEvent.click(screen.getByTestId("project-new-add"));
    await waitFor(() => {
      expect(w.callsOf("todo", "createProject")).toEqual([{ input: { name: "生活" } }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("project-proj-1")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("project-proj-1"));
    expect(screen.getByTestId("todo-view-title").textContent).toBe("生活");
    fireEvent.click(screen.getByTestId("project-delete-proj-1"));
    await waitFor(() => {
      expect(w.callsOf("todo", "deleteProject")).toEqual([{ id: "proj-1", options: {} }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("todo-view-title").textContent).toBe("收件箱");
    });
    expect(screen.queryByTestId("project-proj-1")).toBeNull();
    expect(screen.getByTestId("todo-notice").textContent).toBe("项目已删除，任务已移出项目");
  });

  it("刷新按钮重新拉取 todo/list", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeTruthy();
    });
    expect(w.callsOf("todo", "list")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("todo-refresh"));
    await waitFor(() => {
      expect(w.callsOf("todo", "list")).toHaveLength(2);
    });
  });
});

describe("todo panel · 交给 AI 执行", () => {
  it("选中带 AI 的任务 → 自动拉 todo/aiRuns 并显示最近运行与执行会话链接", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("smart-upcoming")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("smart-upcoming"));
    fireEvent.click(screen.getByTestId("task-open-t-ai"));
    await waitFor(() => {
      expect(w.callsOf("todo", "aiRuns")).toEqual([{ id: "t-ai", options: {} }]);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("ai-run-item")).toHaveLength(1);
    });
    expect((screen.getByTestId("ai-instruction") as HTMLTextAreaElement).value).toBe(
      "整理会议纪要"
    );
    expect(screen.getByTestId("ai-schedule").textContent).toBe("已挂载定时任务：sched-1");
    expect(screen.getByTestId("ai-schedule-state").textContent).toContain("active");
    fireEvent.click(screen.getByTestId("ai-run-open-conversation"));
    expect(w.navigate).toHaveBeenCalledWith("#/chat?conv=sess-old");
  });

  it("保存 AI 指令（投递到指定会话）→ todo/setAi wire；立即运行 → todo/runAiNow 并显示结果与跳转", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("smart-upcoming")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("smart-upcoming"));
    fireEvent.click(screen.getByTestId("task-open-t-ai"));
    await waitFor(() => {
      expect(screen.getAllByTestId("ai-run-item")).toHaveLength(1);
    });

    fireEvent.change(screen.getByTestId("ai-instruction"), {
      target: { value: "  把纪要发到群里 " },
    });
    fireEvent.change(screen.getByTestId("ai-delivery"), { target: { value: "session" } });
    fireEvent.change(screen.getByTestId("ai-session"), { target: { value: "sess-target" } });
    fireEvent.click(screen.getByTestId("ai-save"));
    await waitFor(() => {
      expect(w.callsOf("todo", "setAi")).toHaveLength(1);
    });
    expect(w.callsOf("todo", "setAi")[0]).toEqual({
      id: "t-ai",
      ai: { instruction: "把纪要发到群里", delivery: "session", sessionId: "sess-target" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("todo-notice").textContent).toBe("AI 指令已保存");
    });

    fireEvent.click(screen.getByTestId("ai-run"));
    await waitFor(() => {
      expect(w.callsOf("todo", "runAiNow")).toEqual([{ id: "t-ai", options: {} }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("ai-last-run").getAttribute("data-ok")).toBe("true");
    });
    expect(screen.getByTestId("ai-last-run").textContent).toContain("已交给 AI");
    fireEvent.click(screen.getByTestId("ai-open-conversation"));
    expect(w.navigate).toHaveBeenCalledWith("#/chat?conv=sess-ai-new");
    await waitFor(() => {
      expect(screen.getAllByTestId("ai-run-item")).toHaveLength(2);
    });
  });

  it("AI 指令为空点保存 → todo/empty-instruction 错误条；无 AI 指令的任务「立即运行」禁用", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-row-t-today")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("task-open-t-today"));
    expect((screen.getByTestId("ai-run") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("ai-none")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ai-save"));
    await waitFor(() => {
      expect(screen.getByTestId("todo-action-error-code").textContent).toBe(
        "todo/empty-instruction"
      );
    });
    expect(screen.getByTestId("todo-action-error").textContent).toContain("请先填写 AI 指令");
    expect(w.callsOf("todo", "setAi")).toHaveLength(0);
  });

  it("重新挂载 → todo/armAi；清除指令 → todo/setAi ai:null", async () => {
    const w = createWorld();
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("smart-upcoming")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("smart-upcoming"));
    fireEvent.click(screen.getByTestId("task-open-t-ai"));
    await waitFor(() => {
      expect(screen.getAllByTestId("ai-run-item")).toHaveLength(1);
    });
    fireEvent.click(screen.getByTestId("ai-arm"));
    await waitFor(() => {
      expect(w.callsOf("todo", "armAi")).toEqual([{ id: "t-ai", options: {} }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("todo-notice").textContent).toBe("已重新挂载定时任务");
    });
    expect(screen.getByTestId("ai-schedule").textContent).toBe("已挂载定时任务：sched-rearmed");
    fireEvent.click(screen.getByTestId("ai-clear"));
    await waitFor(() => {
      expect(w.callsOf("todo", "setAi")).toEqual([{ id: "t-ai", ai: null }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("ai-none")).toBeTruthy();
    });
  });
});

describe("todo panel · 自动化 tab（workflows）", () => {
  async function openAutomation(opts: WorldOptions = {}): Promise<World> {
    const w = createWorld(opts);
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("todo-tab-automation")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("todo-tab-automation"));
    await waitFor(() => {
      expect(screen.getByTestId("auto-list")).toBeTruthy();
    });
    return w;
  }

  it("工作流列表 + 步骤画布（类型/摘要/when/continueOnError）+ 运行历史渲染", async () => {
    const w = await openAutomation();
    expect(w.callsOf("workflows", "list")).toHaveLength(1);
    expect(screen.queryByTestId("todo-quick-add")).toBeNull();
    expect(screen.getByTestId("auto-wf-wf-1").textContent).toContain("每日日报");
    expect(screen.getByTestId("auto-wf-wf-2").textContent).toContain("手动整理");
    expect(screen.getByTestId("auto-wf-status-wf-2").textContent).toBe("未运行");
    expect(screen.getByTestId("auto-wf-status-wf-1").textContent).toBe("成功");

    expect(screen.getByTestId("auto-trigger").textContent).toContain("定时");
    expect(screen.getByTestId("auto-trigger-summary").textContent).toContain('"daily"');
    expect(screen.getByTestId("auto-description").textContent).toBe("每天早上汇总待办");
    const canvas = screen.getByTestId("auto-canvas");
    expect((screen.getByTestId("auto-name-input") as HTMLInputElement).value).toBe("每日日报");
    expect(canvas.textContent).toContain("每天早上汇总待办");
    expect(screen.getByTestId("auto-step-step-1").textContent).toContain("LLM 转换");
    expect(screen.getByTestId("auto-step-summary-step-1").textContent).toBe("总结未完成任务");
    expect(screen.getByTestId("auto-step-step-2").textContent).toContain("发送通知");
    expect(screen.getByTestId("auto-step-summary-step-2").textContent).toBe("日报 — 已生成");
    expect(screen.getByTestId("auto-step-when-step-2").textContent).toContain(
      "steps.step-1.status == 'succeeded'"
    );
    expect(screen.getByTestId("auto-step-continue-step-3")).toBeTruthy();
    expect(screen.getByTestId("auto-step-summary-step-3").textContent).toBe(
      "POST https://example.com/hook"
    );

    await waitFor(() => {
      expect(w.callsOf("workflows", "runs")).toEqual([
        { workflowId: "wf-1", options: { limit: 20 } },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("auto-run-run-old")).toBeTruthy();
    });
    expect(screen.getByTestId("auto-run-status-run-old").textContent).toBe("成功");
    expect(screen.getByTestId("run-step-output-run-old-step-1").textContent).toBe("要点 1；要点 2");
    expect(screen.getByTestId("auto-runs-total").textContent).toBe("共 1 条");

    // 切换到 wf-2：画布与历史跟着换
    fireEvent.click(screen.getByTestId("auto-wf-wf-2"));
    await waitFor(() => {
      expect(w.callsOf("workflows", "runs")).toHaveLength(2);
    });
    expect(w.callsOf("workflows", "runs")[1]).toEqual({
      workflowId: "wf-2",
      options: { limit: 20 },
    });
    expect(screen.getByTestId("auto-step-only").textContent).toContain("添加待办");
    await waitFor(() => {
      expect(screen.getByTestId("runs-empty")).toBeTruthy();
    });
    expect(screen.getByTestId("auto-enabled-pill").textContent).toBe("已停用");
  });

  it("立即运行 → workflows/run {id, trigger:null}；运行完成后显示结果并刷新历史", async () => {
    const w = await openAutomation();
    await waitFor(() => {
      expect(screen.getByTestId("auto-run-run-old")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("auto-run-now"));
    await waitFor(() => {
      expect(w.callsOf("workflows", "run")).toEqual([{ id: "wf-1", trigger: null }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("auto-last-run")).toBeTruthy();
    });
    expect(screen.getByTestId("auto-last-run").textContent).toContain("run-new-1");
    expect(screen.getByTestId("auto-notice").textContent).toBe("运行完成：run-new-1");
    await waitFor(() => {
      expect(screen.getByTestId("auto-run-run-new-1")).toBeTruthy();
    });
    expect(screen.getByTestId("auto-run-status-run-new-1").textContent).toBe("成功");
  });

  it("启停（setEnabled）、改名（update {id, patch:{name}}）、清空历史（clearRuns {workflowId}）", async () => {
    const w = await openAutomation();
    await waitFor(() => {
      expect(screen.getByTestId("auto-run-run-old")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("auto-toggle-enabled"));
    await waitFor(() => {
      expect(w.callsOf("workflows", "setEnabled")).toEqual([{ id: "wf-1", enabled: false }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("auto-enabled-pill").textContent).toBe("已停用");
    });
    expect(screen.getByTestId("auto-notice").textContent).toBe("已停用「每日日报」");

    fireEvent.change(screen.getByTestId("auto-name-input"), {
      target: { value: "  每日日报（新） " },
    });
    fireEvent.click(screen.getByTestId("auto-rename-save"));
    await waitFor(() => {
      expect(w.callsOf("workflows", "update")).toEqual([
        { id: "wf-1", patch: { name: "每日日报（新）" } },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("auto-notice").textContent).toBe("已保存");
    });
    expect(screen.getByTestId("auto-wf-wf-1").textContent).toContain("每日日报（新）");

    fireEvent.click(screen.getByTestId("auto-clear-runs"));
    await waitFor(() => {
      expect(w.callsOf("workflows", "clearRuns")).toEqual([{ workflowId: "wf-1" }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("runs-empty")).toBeTruthy();
    });
    expect(screen.getByTestId("auto-notice").textContent).toBe("已清空 1 条运行记录");
  });

  it("workflows/run 失败 → 错误码 UI（workflows/schedule-unavailable）；workflows/list 失败 → 错误态可重试", async () => {
    const w = await openAutomation();
    w.mock.failNext(
      "workflows",
      "run",
      "workflows/schedule-unavailable",
      "DSH schedule service is unavailable"
    );
    fireEvent.click(screen.getByTestId("auto-run-now"));
    await waitFor(() => {
      expect(screen.getByTestId("auto-action-error-code").textContent).toBe(
        "workflows/schedule-unavailable"
      );
    });
    expect(screen.getByTestId("auto-action-error").textContent).toContain("定时服务不可用");
    expect((screen.getByTestId("auto-run-now") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("auto-action-error-dismiss"));
    expect(screen.queryByTestId("auto-action-error")).toBeNull();

    cleanup();
    const w2 = createWorld({
      workflowsError: { code: "workflows/store-unavailable", message: "store down" },
    });
    w2.render();
    await waitFor(() => {
      expect(screen.getByTestId("todo-tab-automation")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("todo-tab-automation"));
    await waitFor(() => {
      expect(screen.getByTestId("auto-error")).toBeTruthy();
    });
    expect(screen.getByTestId("auto-error-code").textContent).toBe("workflows/store-unavailable");
    expect(screen.getByTestId("auto-error").textContent).toContain("加载工作流失败");
  });

  it("工作流列表为空 → 空态", async () => {
    await openAutomation({ workflows: [] });
    expect(screen.getByTestId("auto-empty")).toBeTruthy();
    expect(screen.getByTestId("auto-canvas-empty")).toBeTruthy();
  });

  it("运行历史加载失败 → runs-error + 错误码，重试后恢复", async () => {
    const w = await openAutomation();
    await waitFor(() => {
      expect(screen.getByTestId("auto-run-run-old")).toBeTruthy();
    });
    w.mock.failNext("workflows", "runs", "workflows/store-unavailable", "runs store down");
    fireEvent.click(screen.getByTestId("auto-wf-wf-2"));
    await waitFor(() => {
      expect(screen.getByTestId("runs-error-code").textContent).toBe("workflows/store-unavailable");
    });
    fireEvent.click(screen.getByTestId("runs-retry"));
    await waitFor(() => {
      expect(screen.getByTestId("runs-empty")).toBeTruthy();
    });
  });
});

describe("todo panel · 深链与 params 事件", () => {
  it("?tab=automation 初始即自动化 tab；params 事件可在两 tab 间切换", async () => {
    const w = createWorld({ params: "tab=automation" });
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("automation-tab")).toBeTruthy();
    });
    expect(screen.getByTestId("panel-todo").getAttribute("data-tab")).toBe("automation");
    expect(screen.queryByTestId("todo-quick-add")).toBeNull();

    act(() => {
      w.emitParams("");
    });
    await waitFor(() => {
      expect(screen.getByTestId("todo-quick-add")).toBeTruthy();
    });
    act(() => {
      w.emitParams("tab=automation");
    });
    await waitFor(() => {
      expect(screen.getByTestId("automation-tab")).toBeTruthy();
    });
  });

  it("English locale 走分片 en 文案（标题 / 页签）", async () => {
    const w = createWorld({ locale: "en" });
    w.render();
    expect(screen.getByTestId("panel-todo").textContent).toContain("Planner");
    expect(screen.getByTestId("todo-tab-automation").textContent).toBe("Automation");
    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeTruthy();
    });
  });
});

describe("todo panel · 列表虚拟化（W9-fix P2-2）", () => {
  it("1000 条任务只渲染可见窗口内的行（分组标题 + 任务行拍平交 VirtualList），滚动后窗口前移", async () => {
    const many: Task[] = Array.from({ length: 1000 }, (_, i) =>
      mkTask({
        id: `bulk-${i}`,
        title: `批量任务 ${i}`,
        dueAt: DUE_TODAY.toISOString(),
        order: i,
      })
    );
    const w = createWorld({ tasks: many });
    w.render();
    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeTruthy();
    });
    const list = screen.getByTestId("task-list");
    // 1 个分组标题 + 1000 条任务行 = 1001 行进入虚拟列表
    expect(list.getAttribute("data-count")).toBe("1001");
    // 首屏只渲染窗口（fallback 视口 480 / 行高 64 → 8 行 + 6 overscan = 14 行），远小于 1001
    const firstWindow = screen.getAllByTestId(/^virtual-row-/);
    expect(firstWindow.length).toBe(14);
    expect(screen.getByTestId("group-today")).toBeTruthy();
    expect(screen.getAllByTestId(/^task-row-/).length).toBe(13);
    expect(screen.queryByTestId("virtual-row-999")).toBeNull();
    // 底部占位撑起剩余滚动高度
    expect(screen.getByTestId("virtual-spacer-bottom")).toBeTruthy();
    // 滚到深处：窗口前移，渲染的是靠后的任务行（984..1000 = 16 条任务 + 头部已滚出即 17 行）
    fireEvent.scroll(list, { target: { scrollTop: 64 * 990 } });
    await waitFor(() => {
      expect(list.getAttribute("data-visible-start")).toBe("984");
    });
    const later = screen.getAllByTestId(/^virtual-row-/);
    expect(later.length).toBe(17);
    expect(screen.getByTestId("virtual-row-1000")).toBeTruthy();
    expect(screen.queryByTestId("virtual-row-0")).toBeNull();
    expect(screen.getByTestId("virtual-spacer-top")).toBeTruthy();
  });
});
