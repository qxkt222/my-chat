// @vitest-environment jsdom

// stores/useTeamStore.test.ts — 团队工作区状态
//
// 重点钉住事件翻译：`team-stream` 的每一类事件落到界面状态后的形状。
// 编排逻辑在 Rust，这里只保证「事件来了不会串台、不会丢、不会重复」。

import { describe, it, expect, vi, beforeEach } from "vitest";

const ipc = vi.hoisted(() => ({
  teamList: vi.fn(async (): Promise<unknown[]> => []),
  teamSave: vi.fn(async (_team: unknown): Promise<void> => undefined),
  teamGet: vi.fn(async (_id: string): Promise<unknown> => null),
  teamDelete: vi.fn(async (_id: string): Promise<void> => undefined),
  teamRun: vi.fn(async (_req: unknown): Promise<void> => undefined),
  teamPromote: vi.fn(async (_teamId: string, _workerId: string): Promise<void> => undefined),
  teamDismissPersist: vi.fn(async (_teamId: string, _workerId: string): Promise<void> => undefined),
}));

const chat = vi.hoisted(() => ({ cancelChat: vi.fn() }));

vi.mock("@/lib/tauri", () => ipc);
vi.mock("@/lib/ipc/chat-stream", () => chat);
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (): Promise<() => void> => () => undefined),
}));

import { useTeamStore } from "./useTeamStore";
import { t } from "@/lib/i18n";

function idle() {
  useTeamStore.setState({
    teams: [],
    activeTeamId: "t1",
    messages: [],
    running: false,
    requestId: null,
    proposals: [],
    error: null,
    loaded: true,
  });
}

/** 发一轮，拿到当前的 request_id —— 事件都按它过滤。 */
async function beginRun(text = "hi"): Promise<string> {
  await useTeamStore.getState().send(text);
  const rid = useTeamStore.getState().requestId;
  if (!rid) throw new Error("send 后应当有 request_id");
  return rid;
}

beforeEach(() => {
  vi.clearAllMocks();
  idle();
});

describe("useTeamStore.send", () => {
  it("追加用户消息并进入运行态", async () => {
    const rid = await beginRun("查一下 X");

    const s = useTeamStore.getState();
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]?.role).toBe("user");
    expect(s.messages[0]?.text).toBe("查一下 X");
    expect(s.running).toBe(true);
    expect(rid).toBeTruthy();
    expect(ipc.teamRun).toHaveBeenCalledWith(
      expect.objectContaining({ team_id: "t1", message: "查一下 X", request_id: rid })
    );
  });

  it("运行中重复发送被忽略", async () => {
    await beginRun("第一次");
    await useTeamStore.getState().send("第二次");
    expect(ipc.teamRun).toHaveBeenCalledTimes(1);
  });

  it("没有选中团队时不发送", async () => {
    useTeamStore.setState({ activeTeamId: null });
    await useTeamStore.getState().send("hi");
    expect(ipc.teamRun).not.toHaveBeenCalled();
  });

  it("后端报错时退出运行态并记录错误", async () => {
    ipc.teamRun.mockRejectedValueOnce(new Error("boom"));
    await useTeamStore.getState().send("hi");

    const s = useTeamStore.getState();
    expect(s.running).toBe(false);
    expect(s.requestId).toBeNull();
    expect(s.error).toContain("boom");
  });
});

describe("appendEvent", () => {
  it("manager_message 追加一条经理消息", async () => {
    const rid = await beginRun();
    useTeamStore.getState().appendEvent({ request_id: rid, kind: "manager_message", text: "好的" });

    const msgs = useTeamStore.getState().messages;
    expect(msgs).toHaveLength(2);
    expect(msgs[1]?.role).toBe("manager");
    expect(msgs[1]?.text).toBe("好的");
  });

  it("空白的 manager_message 不产生空气泡", async () => {
    const rid = await beginRun();
    useTeamStore.getState().appendEvent({ request_id: rid, kind: "manager_message", text: "  " });
    expect(useTeamStore.getState().messages).toHaveLength(1);
  });

  it("worker_start 挂到最后一条经理消息下", async () => {
    const rid = await beginRun();
    useTeamStore
      .getState()
      .appendEvent({ request_id: rid, kind: "manager_message", text: "派活了" });
    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "worker_start",
      worker_id: "w1",
      name: "研究员",
      task: "查 X",
    });

    const last = useTeamStore.getState().messages.at(-1);
    expect(last?.workers).toHaveLength(1);
    expect(last?.workers?.[0]).toMatchObject({
      workerId: "w1",
      name: "研究员",
      phase: "running",
    });
  });

  it("没有经理消息时 worker_start 会补一条承载消息", async () => {
    const rid = await beginRun();
    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "worker_start",
      worker_id: "w1",
      name: "研究员",
      task: "查 X",
    });

    const last = useTeamStore.getState().messages.at(-1);
    expect(last?.role).toBe("manager");
    expect(last?.text).toBe("");
    expect(last?.workers).toHaveLength(1);
  });

  it("worker_done 把运行中的记录更新为完成", async () => {
    const rid = await beginRun();
    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "worker_start",
      worker_id: "w1",
      name: "研究员",
      task: "查 X",
    });
    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "worker_done",
      worker_id: "w1",
      status: { kind: "success" },
      summary: "找到了",
      steps: 3,
      stop_reason: "completed",
      tokens: 1200,
    });

    const rec = useTeamStore.getState().messages.at(-1)?.workers?.[0];
    expect(rec).toMatchObject({
      phase: "done",
      summary: "找到了",
      steps: 3,
      tokens: 1200,
    });
    expect(rec?.status?.kind).toBe("success");
  });

  it("persist_proposal 去重", async () => {
    const rid = await beginRun();
    const ev = {
      request_id: rid,
      kind: "persist_proposal" as const,
      worker_id: "w1",
      reason: "好用",
    };
    useTeamStore.getState().appendEvent(ev);
    useTeamStore.getState().appendEvent(ev);

    expect(useTeamStore.getState().proposals).toHaveLength(1);
  });

  it("done 退出运行态", async () => {
    const rid = await beginRun();
    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "done",
      stop_reason: "completed",
      text: "完事",
    });

    const s = useTeamStore.getState();
    expect(s.running).toBe(false);
    expect(s.requestId).toBeNull();
  });

  it("error 事件退出运行态并记录原因", async () => {
    const rid = await beginRun();
    useTeamStore.getState().appendEvent({ request_id: rid, kind: "error", message: "模型挂了" });

    const s = useTeamStore.getState();
    expect(s.running).toBe(false);
    expect(s.error).toBe("模型挂了");
  });

  it("其他 request_id 的迟到事件一律忽略", async () => {
    await beginRun();
    useTeamStore.getState().appendEvent({
      request_id: "some-old-request",
      kind: "manager_message",
      text: "上一轮的残留",
    });

    expect(useTeamStore.getState().messages).toHaveLength(1);
    expect(useTeamStore.getState().running).toBe(true);
  });
});

describe("worker_tool 工具日志", () => {
  /** 起一个子体，默认带后端 run_id。 */
  function startWorker(rid: string) {
    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "worker_start",
      worker_id: "w1",
      run_id: "run-1",
      name: "研究员",
      task: "查 X",
    });
  }

  function lastRun() {
    return useTeamStore.getState().messages.at(-1)?.workers?.at(-1);
  }

  it("worker_start 沿用后端 run_id，不再前端生成", async () => {
    const rid = await beginRun();
    startWorker(rid);
    expect(lastRun()?.runId).toBe("run-1");
  });

  it("start 追加一条未完成日志，且不把 run 标成 done", async () => {
    const rid = await beginRun();
    startWorker(rid);

    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "worker_tool",
      worker_id: "w1",
      run_id: "run-1",
      phase: "start",
      tool: "search",
      args_preview: '{"q":"x"}',
    });

    const rec = lastRun();
    expect(rec?.tools).toHaveLength(1);
    expect(rec?.tools?.[0]).toMatchObject({
      tool: "search",
      argsPreview: '{"q":"x"}',
      startedAt: expect.any(Number),
    });
    expect(rec?.tools?.[0]?.ok).toBeUndefined();
    // 工具日志是旁路，不代表子体结束
    expect(rec?.phase).toBe("running");
  });

  it("end 回填最后一条同工具未完成日志，但不结束 run", async () => {
    const rid = await beginRun();
    startWorker(rid);
    const base = {
      request_id: rid,
      kind: "worker_tool" as const,
      worker_id: "w1",
      run_id: "run-1",
      tool: "search",
    };
    useTeamStore.getState().appendEvent({ ...base, phase: "start", args_preview: "q" });
    useTeamStore.getState().appendEvent({
      ...base,
      phase: "end",
      result_preview: "找到了",
      duration_ms: 123,
      ok: true,
    });

    const rec = lastRun();
    expect(rec?.tools).toHaveLength(1);
    expect(rec?.tools?.[0]).toMatchObject({
      argsPreview: "q",
      resultPreview: "找到了",
      durationMs: 123,
      ok: true,
    });
    expect(rec?.phase).toBe("running");
  });

  it("同名工具两次调用：end 回填最近一条未完成的", async () => {
    const rid = await beginRun();
    startWorker(rid);
    const base = {
      request_id: rid,
      kind: "worker_tool" as const,
      worker_id: "w1",
      run_id: "run-1",
      tool: "search",
    };
    useTeamStore.getState().appendEvent({ ...base, phase: "start", args_preview: "first" });
    useTeamStore.getState().appendEvent({ ...base, phase: "start", args_preview: "second" });
    useTeamStore.getState().appendEvent({
      ...base,
      phase: "end",
      result_preview: "第二次结果",
      duration_ms: 50,
      ok: true,
    });

    const tools = lastRun()?.tools;
    expect(tools).toHaveLength(2);
    // 第一条仍挂起，第二条被回填
    expect(tools?.[0]).toMatchObject({ argsPreview: "first" });
    expect(tools?.[0]?.ok).toBeUndefined();
    expect(tools?.[1]).toMatchObject({
      argsPreview: "second",
      resultPreview: "第二次结果",
      ok: true,
    });
  });

  it("乱序：end 先到不崩，随后的 start/end 正常配对", async () => {
    const rid = await beginRun();
    startWorker(rid);
    const base = {
      request_id: rid,
      kind: "worker_tool" as const,
      worker_id: "w1",
      run_id: "run-1",
      tool: "search",
    };

    expect(() =>
      useTeamStore.getState().appendEvent({
        ...base,
        phase: "end",
        result_preview: "迟到的结果",
        ok: true,
      })
    ).not.toThrow();
    expect(lastRun()?.tools ?? []).toHaveLength(0);

    useTeamStore.getState().appendEvent({ ...base, phase: "start", args_preview: "q" });
    useTeamStore.getState().appendEvent({ ...base, phase: "end", duration_ms: 10, ok: true });
    expect(lastRun()?.tools?.[0]).toMatchObject({ durationMs: 10, ok: true });
  });

  it("run_id 对不上时按 worker_id 兜底（旧后端兼容）", async () => {
    const rid = await beginRun();
    // 不带 run_id，模拟旧后端：前端自己生成 runId
    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "worker_start",
      worker_id: "w1",
      name: "研究员",
      task: "查 X",
    });

    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "worker_tool",
      worker_id: "w1",
      run_id: "backend-only-run",
      phase: "start",
      tool: "fetch",
    });

    expect(lastRun()?.tools?.[0]?.tool).toBe("fetch");
  });

  it("找不到对应 run 时静默忽略", async () => {
    const rid = await beginRun();
    expect(() =>
      useTeamStore.getState().appendEvent({
        request_id: rid,
        kind: "worker_tool",
        worker_id: "ghost",
        run_id: "nope",
        phase: "start",
        tool: "search",
      })
    ).not.toThrow();
    // 没有 run 承载日志时不该凭空造消息
    expect(useTeamStore.getState().messages).toHaveLength(1);
  });
});

describe("切换 / 删除团队清运行态", () => {
  it("setActive 取消当前运行并清空运行态", async () => {
    const rid = await beginRun();

    useTeamStore.getState().setActive("t2");

    expect(chat.cancelChat).toHaveBeenCalledWith(rid);
    const s = useTeamStore.getState();
    expect(s.activeTeamId).toBe("t2");
    expect(s.running).toBe(false);
    expect(s.requestId).toBeNull();
    expect(s.messages).toHaveLength(0);
  });

  it("setActive 后上一轮的迟到事件不再污染新团队", async () => {
    const rid = await beginRun();
    useTeamStore.getState().setActive("t2");

    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "manager_message",
      text: "上一轮的迟到消息",
    });

    expect(useTeamStore.getState().messages).toHaveLength(0);
  });

  it("remove 取消当前运行并清空运行态", async () => {
    const rid = await beginRun();

    await useTeamStore.getState().remove("t1");

    expect(chat.cancelChat).toHaveBeenCalledWith(rid);
    const s = useTeamStore.getState();
    expect(s.running).toBe(false);
    expect(s.requestId).toBeNull();
  });
});

describe("worker 运行记录按 runId 精确匹配", () => {
  it("同一子体第二轮再派时 done 只更新本轮卡片，不碰上一轮遗留的 running", async () => {
    // 第一轮：w1 起来了但它的 done 丢了，卡片停在 running
    const rid1 = await beginRun("第一轮");
    useTeamStore.getState().appendEvent({
      request_id: rid1,
      kind: "worker_start",
      worker_id: "w1",
      name: "研究员",
      task: "查 X",
    });
    useTeamStore.getState().appendEvent({
      request_id: rid1,
      kind: "done",
      stop_reason: "completed",
      text: "",
    });

    // 第二轮：同一个 w1 再次被派，正常完成
    const rid2 = await beginRun("第二轮");
    useTeamStore.getState().appendEvent({
      request_id: rid2,
      kind: "worker_start",
      worker_id: "w1",
      name: "研究员",
      task: "再查一次",
    });
    useTeamStore.getState().appendEvent({
      request_id: rid2,
      kind: "worker_done",
      worker_id: "w1",
      status: { kind: "success" },
      summary: "第二轮结果",
      steps: 2,
      stop_reason: "completed",
      tokens: 300,
    });

    const recs = useTeamStore
      .getState()
      .messages.flatMap((m) => m.workers ?? [])
      .filter((w) => w.workerId === "w1");
    expect(recs).toHaveLength(2);
    // 两轮是不同的 runId，done 只该落到第二个
    expect(recs[0]?.runId).not.toBe(recs[1]?.runId);
    expect(recs[0]?.phase).toBe("running");
    expect(recs[1]?.phase).toBe("done");
    expect(recs[1]?.summary).toBe("第二轮结果");
  });
});

describe("done 的中止原因对用户可见", () => {
  it.each([
    ["max_steps", "team.stoppedByStepLimit"],
    ["token_budget", "team.stoppedByBudget"],
    ["deadline", "team.stoppedByTimeout"],
    ["loop_capped", "team.stoppedByLoop"],
  ] as const)("%s 追加一条 system 提示", async (reason, key) => {
    const rid = await beginRun();

    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "done",
      stop_reason: reason,
      text: "",
    });

    const last = useTeamStore.getState().messages.at(-1);
    expect(last?.role).toBe("system");
    expect(last?.text).toBe(t(key));
    expect(useTeamStore.getState().running).toBe(false);
  });

  it("completed 不追加 system 提示", async () => {
    const rid = await beginRun();
    const before = useTeamStore.getState().messages.length;

    useTeamStore.getState().appendEvent({
      request_id: rid,
      kind: "done",
      stop_reason: "completed",
      text: "正常完成",
    });

    const msgs = useTeamStore.getState().messages;
    expect(msgs).toHaveLength(before);
    expect(msgs.some((m) => m.role === "system")).toBe(false);
  });
});

describe("send 组装 history", () => {
  it("过滤空的经理占位与 system 提示", async () => {
    useTeamStore.setState({
      messages: [
        { id: "u1", role: "user", text: "你好", createdAt: 0 },
        // 经理只调工具不说话时产生的空占位 —— 会让部分服务 400
        { id: "m1", role: "manager", text: "   ", createdAt: 0 },
        { id: "m2", role: "manager", text: "派活了", createdAt: 0 },
        { id: "s1", role: "system", text: "已达步数上限", createdAt: 0 },
      ],
    });

    await useTeamStore.getState().send("新问题");

    const req = ipc.teamRun.mock.calls.at(-1)?.[0] as {
      history: Array<{ role: string; content: string }>;
    };
    expect(req.history).toEqual([
      { role: "user", content: "你好" },
      { role: "assistant", content: "派活了" },
    ]);
  });
});

describe("promote / dismiss", () => {
  it("promote 调后端并从待办里移除", async () => {
    useTeamStore.setState({ proposals: [{ workerId: "w1", reason: "r" }] });
    await useTeamStore.getState().promote("w1");

    expect(ipc.teamPromote).toHaveBeenCalledWith("t1", "w1");
    expect(useTeamStore.getState().proposals).toHaveLength(0);
  });

  it("dismiss 调后端并从待办里移除", async () => {
    useTeamStore.setState({ proposals: [{ workerId: "w1", reason: "r" }] });
    await useTeamStore.getState().dismissProposal("w1");

    expect(ipc.teamDismissPersist).toHaveBeenCalledWith("t1", "w1");
    expect(useTeamStore.getState().proposals).toHaveLength(0);
  });
});

describe("团队容器", () => {
  it("createTeam 保存并切到新团队", async () => {
    await useTeamStore.getState().createTeam("我的团队");

    const s = useTeamStore.getState();
    expect(ipc.teamSave).toHaveBeenCalledTimes(1);
    expect(s.teams).toHaveLength(1);
    expect(s.teams[0]?.name).toBe("我的团队");
    expect(s.activeTeamId).toBe(s.teams[0]?.id);
  });

  it("remove 删掉当前团队后回落到第一个", async () => {
    useTeamStore.setState({
      teams: [{ id: "a", name: "A" } as never, { id: "b", name: "B" } as never],
      activeTeamId: "a",
      messages: [{ id: "m", role: "user", text: "x", createdAt: 0 }],
    });

    await useTeamStore.getState().remove("a");

    const s = useTeamStore.getState();
    expect(s.teams.map((t) => t.id)).toEqual(["b"]);
    expect(s.activeTeamId).toBe("b");
    expect(s.messages).toHaveLength(0);
  });
});
