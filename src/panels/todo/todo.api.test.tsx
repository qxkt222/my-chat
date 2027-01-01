// @vitest-environment jsdom
// panels/todo/todo.api.test.tsx — todo / workflows 内核调用面测试（W9-B）：
// 逐端点断言 wire args 顶层键（与 docs/kernel-namespaces.md §5 todo/workflows 表逐字对齐：单参 options/input 包裹、
// {id, patch}、{id, options}、{id, trigger}、{workflowId, options} …），以及坏响应/容错解析。

import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue } from "@/kernel/types";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import * as api from "./api";

const jv = (value: unknown): JsonValue => value as JsonValue;

function rawTask(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "task-1",
    title: "任务",
    notesMd: "",
    checklist: [],
    dueAt: null,
    tz: "UTC",
    remindBeforeMin: null,
    rrule: null,
    priority: 0,
    status: "todo",
    tags: [],
    projectId: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    completedAt: null,
    order: 1,
    ...over,
  };
}

function rawWorkflow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "wf-1",
    name: "日报",
    description: "",
    enabled: true,
    trigger: { kind: "manual" },
    steps: [{ id: "step-1", type: "notify", config: { title: "t", body: "b" } }],
    createdAt: 1,
    updatedAt: 2,
    ...over,
  };
}

function rawRun(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "run-1",
    workflowId: "wf-1",
    workflowName: "日报",
    trigger: { kind: "manual", at: 100 },
    status: "succeeded",
    startedAt: 100,
    finishedAt: 250,
    steps: [
      {
        stepId: "step-1",
        status: "succeeded",
        output: "ok — done",
        startedAt: 100,
        finishedAt: 200,
      },
    ],
    ...over,
  };
}

function lastCall(mock: MockKernel, ns: string, method: string): JsonObject {
  const found = [...mock.calls].reverse().find((c) => c.ns === ns && c.method === method);
  if (found === undefined) throw new Error(`no call recorded for ${ns}/${method}`);
  return found.args;
}

describe("todo api · wire 形状（逐端点）", () => {
  it("todo/list：单参 options 包裹 { options }；缺省 {}；解析 { tasks, total } 并跳过坏条目", async () => {
    const mock = createMockKernel();
    mock.handle("todo", "list", () => jv({ tasks: [rawTask(), { id: "" }, "garbage"], total: 1 }));
    const res = await api.listTasks(mock.client);
    expect(lastCall(mock, "todo", "list")).toEqual({ options: {} });
    expect(res.tasks.map((t) => t.id)).toEqual(["task-1"]);
    expect(res.total).toBe(1);

    mock.handle("todo", "list", () => jv({ tasks: [], total: 0 }));
    await api.listTasks(mock.client, { hideDone: true, status: ["todo", "doing"] });
    expect(lastCall(mock, "todo", "list")).toEqual({
      options: { hideDone: true, status: ["todo", "doing"] },
    });
  });

  it("todo/get|reopen|delete：{ id }；todo/create：{ input }（保留 null、丢 undefined）", async () => {
    const mock = createMockKernel();
    mock.handle("todo", "get", () => jv({ task: rawTask() }));
    mock.handle("todo", "reopen", () => jv({ task: rawTask({ status: "todo" }) }));
    mock.handle("todo", "delete", () => jv({ deleted: true }));
    mock.handle("todo", "create", () => jv({ task: rawTask({ id: "task-2", title: "买牛奶" }) }));
    expect((await api.getTask(mock.client, "task-1")).id).toBe("task-1");
    expect(lastCall(mock, "todo", "get")).toEqual({ id: "task-1" });
    await api.reopenTask(mock.client, "task-1");
    expect(lastCall(mock, "todo", "reopen")).toEqual({ id: "task-1" });
    expect(await api.deleteTask(mock.client, "task-1")).toBe(true);
    expect(lastCall(mock, "todo", "delete")).toEqual({ id: "task-1" });
    const created = await api.createTask(mock.client, {
      title: "买牛奶",
      status: "inbox",
      priority: 2,
    });
    expect(created.title).toBe("买牛奶");
    expect(lastCall(mock, "todo", "create")).toEqual({
      input: { title: "买牛奶", status: "inbox", priority: 2 },
    });
    // toWireValue：undefined 字段被丢弃、null 保留（dueAt/rrule/ai=null 表示清空）
    expect(api.toWireValue({ a: 1, b: undefined, c: null })).toEqual({ a: 1, c: null });
    const dropped = api.toWireValue({ a: 1, b: undefined });
    expect(
      typeof dropped === "object" && dropped !== null && !Array.isArray(dropped)
        ? Object.keys(dropped)
        : []
    ).toEqual(["a"]);
  });

  it("todo/update|move|reschedule：{ id, patch } / { id, options } / { id, dueAt, options }", async () => {
    const mock = createMockKernel();
    mock.handle("todo", "update", () => jv({ task: rawTask({ title: "新标题" }) }));
    mock.handle("todo", "move", () => jv({ task: rawTask({ projectId: "p1" }) }));
    mock.handle("todo", "reschedule", () =>
      jv({ task: rawTask({ dueAt: "2027-02-01T00:00:00.000Z" }) })
    );
    await api.updateTask(mock.client, "task-1", { title: "新标题", priority: 3 });
    expect(lastCall(mock, "todo", "update")).toEqual({
      id: "task-1",
      patch: { title: "新标题", priority: 3 },
    });
    await api.moveTask(mock.client, "task-1", { projectId: "p1" });
    expect(lastCall(mock, "todo", "move")).toEqual({ id: "task-1", options: { projectId: "p1" } });
    await api.rescheduleTask(mock.client, "task-1", "2027-02-01T00:00:00.000Z", {
      rrule: "FREQ=DAILY",
    });
    expect(lastCall(mock, "todo", "reschedule")).toEqual({
      id: "task-1",
      dueAt: "2027-02-01T00:00:00.000Z",
      options: { rrule: "FREQ=DAILY" },
    });
  });

  it("todo/complete：{ id, options } → { task, nextTask, alreadyDone }；todo/bad-response 兜底", async () => {
    const mock = createMockKernel();
    mock.handle("todo", "complete", () =>
      jv({
        task: rawTask({ status: "done", completedAt: "2027-01-02T00:00:00.000Z" }),
        nextTask: rawTask({ id: "task-next", dueAt: "2027-01-03T00:00:00.000Z" }),
      })
    );
    const res = await api.completeTask(mock.client, "task-1");
    expect(lastCall(mock, "todo", "complete")).toEqual({ id: "task-1", options: {} });
    expect(res.task.status).toBe("done");
    expect(res.nextTask?.id).toBe("task-next");
    expect(res.alreadyDone).toBe(false);

    mock.handle("todo", "list", () => jv({ nope: true }));
    await expect(api.listTasks(mock.client)).rejects.toMatchObject({ code: "todo/bad-response" });
    mock.handle("todo", "get", () => jv({}));
    await expect(api.getTask(mock.client, "x")).rejects.toMatchObject({
      code: "todo/bad-response",
    });
  });

  it("todo/setAi|armAi|runAiNow|aiRuns：{ id, ai } 与 { id, options }", async () => {
    const mock = createMockKernel();
    mock.handle("todo", "setAi", (args) =>
      jv({ task: rawTask({ ai: args["ai"] === null ? undefined : args["ai"] }) })
    );
    mock.handle("todo", "armAi", () =>
      jv({
        task: rawTask({ ai: { instruction: "x", scheduleId: "sched-2" } }),
        ok: true,
        scheduleId: "sched-2",
        error: null,
      })
    );
    mock.handle("todo", "runAiNow", () =>
      jv({
        ok: true,
        task: rawTask(),
        run: {
          at: "2027-01-02T00:00:00.000Z",
          scheduleId: "sched-1",
          ok: true,
          conversationId: "sess-1",
          code: null,
        },
        scheduleId: "sched-1",
      })
    );
    mock.handle("todo", "aiRuns", () =>
      jv({
        task: rawTask(),
        available: true,
        scheduleId: "sched-1",
        runs: [{ at: "2027-01-02T00:00:00.000Z", ok: true, conversationId: "sess-1" }],
        schedule: {
          id: "sched-1",
          title: "t",
          kind: "at",
          status: "active",
          scheduledAt: "2027-01-03T00:00:00.000Z",
        },
        deliveries: [],
        nextAt: "2027-01-03T00:00:00.000Z",
      })
    );
    await api.setTaskAi(mock.client, "task-1", { instruction: "整理纪要" });
    expect(lastCall(mock, "todo", "setAi")).toEqual({
      id: "task-1",
      ai: { instruction: "整理纪要" },
    });
    await api.setTaskAi(mock.client, "task-1", null);
    expect(lastCall(mock, "todo", "setAi")).toEqual({ id: "task-1", ai: null });
    const armed = await api.armTaskAi(mock.client, "task-1");
    expect(lastCall(mock, "todo", "armAi")).toEqual({ id: "task-1", options: {} });
    expect(armed).toMatchObject({ ok: true, scheduleId: "sched-2", error: null });
    const ran = await api.runTaskAiNow(mock.client, "task-1");
    expect(lastCall(mock, "todo", "runAiNow")).toEqual({ id: "task-1", options: {} });
    expect(ran.ok).toBe(true);
    expect(ran.run.conversationId).toBe("sess-1");
    const aiRuns = await api.getTaskAiRuns(mock.client, "task-1");
    expect(lastCall(mock, "todo", "aiRuns")).toEqual({ id: "task-1", options: {} });
    expect(aiRuns.runs).toHaveLength(1);
    expect(aiRuns.schedule?.status).toBe("active");
    expect(aiRuns.nextAt).toBe("2027-01-03T00:00:00.000Z");
  });

  it("todo/listProjects|createProject|deleteProject/stats 面：零参 {}、{ input }、{ id, options }", async () => {
    const mock = createMockKernel();
    mock.handle("todo", "listProjects", () =>
      jv({ projects: [{ id: "p1", name: "工作", order: 1 }] })
    );
    mock.handle("todo", "createProject", (args) =>
      jv({ project: { id: "p2", name: (args["input"] as { name?: string }).name ?? "", order: 2 } })
    );
    mock.handle("todo", "deleteProject", () =>
      jv({ deleted: true, movedTasks: 2, deletedTasks: 0 })
    );
    expect(await api.listProjects(mock.client)).toEqual([
      { id: "p1", name: "工作", color: null, order: 1, createdAt: "", updatedAt: "" },
    ]);
    expect(lastCall(mock, "todo", "listProjects")).toEqual({});
    const created = await api.createProject(mock.client, { name: "生活" });
    expect(lastCall(mock, "todo", "createProject")).toEqual({ input: { name: "生活" } });
    expect(created).toMatchObject({ id: "p2", name: "生活" });
    const del = await api.deleteProject(mock.client, "p2");
    expect(lastCall(mock, "todo", "deleteProject")).toEqual({ id: "p2", options: {} });
    expect(del).toEqual({ deleted: true, movedTasks: 2, deletedTasks: 0 });
  });

  it("workflows/list|get|update|setEnabled|cancel|clearRuns：wire args 逐字对齐", async () => {
    const mock = createMockKernel();
    mock.handle("workflows", "list", () =>
      jv({ workflows: [rawWorkflow(), { id: "" }], total: 1 })
    );
    mock.handle("workflows", "get", () => jv({ workflow: rawWorkflow() }));
    mock.handle("workflows", "update", (args) =>
      jv({ workflow: rawWorkflow({ name: (args["patch"] as { name?: string }).name ?? "" }) })
    );
    mock.handle("workflows", "setEnabled", (args) =>
      jv({ workflow: rawWorkflow({ enabled: args["enabled"] === true }) })
    );
    mock.handle("workflows", "cancel", () => jv({ cancelled: true }));
    mock.handle("workflows", "clearRuns", () => jv({ cleared: 3 }));
    const list = await api.listWorkflows(mock.client);
    expect(lastCall(mock, "workflows", "list")).toEqual({});
    expect(list.workflows).toHaveLength(1);
    expect(list.workflows[0]?.steps[0]).toMatchObject({ id: "step-1", type: "notify" });
    await api.getWorkflow(mock.client, "wf-1");
    expect(lastCall(mock, "workflows", "get")).toEqual({ id: "wf-1" });
    const renamed = await api.updateWorkflow(mock.client, "wf-1", { name: "新名字" });
    expect(lastCall(mock, "workflows", "update")).toEqual({
      id: "wf-1",
      patch: { name: "新名字" },
    });
    expect(renamed.name).toBe("新名字");
    const disabled = await api.setWorkflowEnabled(mock.client, "wf-1", false);
    expect(lastCall(mock, "workflows", "setEnabled")).toEqual({ id: "wf-1", enabled: false });
    expect(disabled.enabled).toBe(false);
    expect(await api.cancelWorkflowRun(mock.client, "run-9")).toEqual({ cancelled: true });
    expect(lastCall(mock, "workflows", "cancel")).toEqual({ runId: "run-9" });
    expect(await api.clearWorkflowRuns(mock.client, "wf-1")).toBe(3);
    expect(lastCall(mock, "workflows", "clearRuns")).toEqual({ workflowId: "wf-1" });
  });

  it("workflows/run|runs：{ id, trigger }（Run 直返）与 { workflowId, options }", async () => {
    const mock = createMockKernel();
    mock.handle("workflows", "run", () =>
      jv(
        rawRun({
          id: "run-2",
          status: "failed",
          steps: [{ stepId: "step-1", status: "failed", error: "workflows/step-disabled: nope" }],
        })
      )
    );
    mock.handle("workflows", "runs", () => jv({ runs: [rawRun(), { nope: 1 }], total: 2 }));
    const run = await api.runWorkflow(mock.client, "wf-1", null);
    expect(lastCall(mock, "workflows", "run")).toEqual({ id: "wf-1", trigger: null });
    expect(run).toMatchObject({
      id: "run-2",
      status: "failed",
      triggerKind: "manual",
      startedAt: 100,
      finishedAt: 250,
    });
    expect(run.steps[0]).toMatchObject({
      stepId: "step-1",
      status: "failed",
      error: "workflows/step-disabled: nope",
    });
    const runs = await api.listWorkflowRuns(mock.client, "wf-1", { limit: 20 });
    expect(lastCall(mock, "workflows", "runs")).toEqual({
      workflowId: "wf-1",
      options: { limit: 20 },
    });
    expect(runs.runs.map((r) => r.id)).toEqual(["run-1"]);
    expect(runs.total).toBe(2);
  });

  it("parser 容错：runAiNow 缺 run 字段用兜底；workflows/run 缺 run.id → todo/bad-response", async () => {
    const mock = createMockKernel();
    mock.handle("todo", "runAiNow", () =>
      jv({
        ok: false,
        task: rawTask({ updatedAt: "2027-01-05T00:00:00.000Z" }),
        scheduleId: null,
        error: "schedule service unavailable",
      })
    );
    const res = await api.runTaskAiNow(mock.client, "task-1");
    expect(res.ok).toBe(false);
    expect(res.run).toMatchObject({
      ok: false,
      code: "schedule service unavailable",
      at: "2027-01-05T00:00:00.000Z",
    });
    expect(res.error).toBe("schedule service unavailable");

    mock.handle("workflows", "run", () => jv({ nope: true }));
    await expect(api.runWorkflow(mock.client, "wf-1", null)).rejects.toMatchObject({
      code: "todo/bad-response",
    });
    mock.handle("workflows", "list", () => jv({}));
    await expect(api.listWorkflows(mock.client)).rejects.toMatchObject({
      code: "todo/bad-response",
    });
    mock.handle("workflows", "runs", () => jv({ runs: "no" }));
    await expect(api.listWorkflowRuns(mock.client, "wf-1")).rejects.toMatchObject({
      code: "todo/bad-response",
    });
  });
});
