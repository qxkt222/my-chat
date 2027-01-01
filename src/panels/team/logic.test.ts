// panels/team/logic.test.ts — 代理团队面板纯函数测试（node 环境；W8-D）。
// 覆盖：归一（wire 形状）/ 校验 / 生效预算（镜像 kernel-teams）/ 成员树 / 启动模板 /
// 任务指令（DSH team_task_* 工具参数）/ 轨迹事件派生 / 用量聚合 / 错误分类 / 旧团队迁移形状。
import { describe, expect, it } from "vitest";
import * as logic from "./logic";
import type { DescendantNode, TeamTask } from "./types";

function task(overrides: Partial<TeamTask> = {}): TeamTask {
  return {
    id: "task-1",
    revision: 2,
    subject: "调研竞品",
    description: "给出对比表",
    status: "pending",
    ownerId: null,
    ownerName: null,
    owner: null,
    blockedBy: [],
    writeScopes: [],
    ready: true,
    writeScopeWarnings: [],
    ...overrides,
  };
}

function descendant(overrides: Partial<DescendantNode> = {}): DescendantNode {
  return {
    kind: "child",
    id: "child-1",
    parentId: "root-1",
    depth: 1,
    path: "researcher",
    name: "researcher",
    label: null,
    mode: "continuable",
    activity: "running",
    hasChildren: false,
    reason: null,
    ...overrides,
  };
}

describe("归一：预算 / 成员 / 团队", () => {
  it("normalizeBudget 只接受非负数字；token/回合必须为整数；缺省 null", () => {
    expect(logic.normalizeBudget(null)).toEqual({
      maxTokens: null,
      maxTurns: null,
      maxCostUsd: null,
    });
    expect(logic.normalizeBudget({ maxTokens: 50000, maxTurns: 12, maxCostUsd: 1.5 })).toEqual({
      maxTokens: 50000,
      maxTurns: 12,
      maxCostUsd: 1.5,
    });
    expect(logic.normalizeBudget({ maxTokens: 1.5, maxTurns: -1, maxCostUsd: "x" })).toEqual({
      maxTokens: null,
      maxTurns: null,
      maxCostUsd: null,
    });
  });

  it("normalizeAgentTeam 补齐成员缺省值（enabled 默认 true、skills/tools 空数组、budget 全 null）", () => {
    const team = logic.normalizeAgentTeam({
      id: "team-1",
      name: "研究组",
      rootSessionId: "sess-root-1",
      members: [
        { id: "researcher", name: "研究员", preset: "mychat-work", budget: { maxTokens: 50000 } },
        { id: "writer", preset: "chat", enabled: false, budget: { maxTokens: 20000 } },
      ],
      budget: { maxTokens: 60000, maxTurns: 12 },
      launchTemplate: "先拆解任务。",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    expect(team.id).toBe("team-1");
    expect(team.rootPreset).toBe("mychat-work");
    expect(team.rootSessionId).toBe("sess-root-1");
    expect(team.members[0]).toEqual({
      id: "researcher",
      name: "研究员",
      preset: "mychat-work",
      role: "",
      prompt: "",
      enabled: true,
      budget: { maxTokens: 50000, maxTurns: null, maxCostUsd: null },
      skills: [],
      tools: [],
    });
    expect(team.members[1]?.enabled).toBe(false);
  });

  it("normalizeAgentTeams 丢弃无 id 的坏行；normalizePresetRows 同时接受数组与 {presets}", () => {
    expect(
      logic.normalizeAgentTeams([{ id: "a" }, { name: "no-id" }, null, "x"]).map((t) => t.id)
    ).toEqual(["a"]);
    const fromArray = logic.normalizePresetRows([{ id: "mychat-work", name: "工作", order: 1 }]);
    expect(fromArray[0]).toMatchObject({
      id: "mychat-work",
      name: "工作",
      order: 1,
      isDefault: false,
    });
    const fromObject = logic.normalizePresetRows({
      presets: [{ id: "chat", isDefault: false, broken: "bad" }],
    });
    expect(fromObject[0]).toMatchObject({ id: "chat", broken: "bad" });
    expect(logic.presetOptions([]).map((p) => p.id)).toEqual([...logic.KNOWN_PRESETS]);
  });
});

describe("草稿校验 / 团队 id", () => {
  it("validateTeamDraft：非法 id / 重名 / 空名 / 重复成员 id / 非法 preset / 负预算", () => {
    const draft = {
      ...logic.blankTeam("Bad_ID"),
      name: "",
      members: [logic.blankMember(0, "NOT A PRESET")],
    };
    draft.budget.maxTokens = -5;
    const first = draft.members[0];
    if (first === undefined) throw new Error("blankMember expected");
    first.id = "";
    const errors = logic.validateTeamDraft(draft, { existingIds: [], isNew: true });
    expect(errors).toContain("panel.team.teams.validation.id");
    expect(errors).toContain("panel.team.teams.validation.name");
    expect(errors).toContain("panel.team.teams.validation.memberId");
    expect(errors).toContain("panel.team.teams.validation.memberPreset");
    expect(errors).toContain("panel.team.teams.validation.budget");
  });

  it("validateTeamDraft：新建时 id 冲突报错；已存在团队编辑同一 id 不报冲突", () => {
    const draft = { ...logic.blankTeam("team-1"), name: "研究组" };
    draft.members = [logic.blankMember(0, "mychat-work")];
    expect(logic.validateTeamDraft(draft, { existingIds: ["team-1"], isNew: true })).toEqual([
      "panel.team.teams.validation.idExists",
    ]);
    expect(logic.validateTeamDraft(draft, { existingIds: ["team-1"], isNew: false })).toEqual([]);
  });

  it("makeTeamId：名称转 slug，中文名回退 team-<stamp>，冲突自动加序号", () => {
    expect(logic.makeTeamId("Research Crew!", [])).toBe("research-crew");
    expect(logic.makeTeamId("调研小组", [], 1700000000000)).toBe(
      `team-${(1700000000000).toString(36)}`
    );
    expect(logic.makeTeamId("Research Crew!", ["research-crew"])).toBe("research-crew-2");
  });
});

describe("生效预算（镜像 kernel-teams effectiveBudget）", () => {
  it("total = min(团队上限, 启用成员之和)；停用成员不计；null = 不限", () => {
    const effective = logic.effectiveBudget({
      budget: { maxTokens: 1000, maxTurns: 5, maxCostUsd: null },
      members: [
        { enabled: true, budget: { maxTokens: 600, maxTurns: null, maxCostUsd: 2 } },
        { enabled: true, budget: { maxTokens: null, maxTurns: 3, maxCostUsd: null } },
        { enabled: false, budget: { maxTokens: 999, maxTurns: 999, maxCostUsd: 999 } },
      ],
    });
    expect(effective.members).toEqual({ maxTokens: 600, maxTurns: 3, maxCostUsd: 2 });
    expect(effective.total).toEqual({ maxTokens: 600, maxTurns: 3, maxCostUsd: 2 });
  });

  it("团队上限为 null、成员均为 null → total 全 null（不限）", () => {
    const effective = logic.effectiveBudget({
      budget: logic.emptyBudget(),
      members: [{ enabled: true, budget: logic.emptyBudget() }],
    });
    expect(effective.total).toEqual({ maxTokens: null, maxTurns: null, maxCostUsd: null });
  });
});

describe("成员树 / 成员地址", () => {
  const descendants: DescendantNode[] = [
    descendant({ id: "c-1", name: "researcher", depth: 1, activity: "running" }),
    descendant({ id: "c-2", name: "writer", depth: 1, activity: "inactive", mode: "one-shot" }),
    descendant({
      id: "c-3",
      name: "sub",
      depth: 2,
      parentId: "c-1",
      activity: "running",
      mode: "continuable",
    }),
    descendant({
      id: "c-4",
      kind: "diagnostic",
      parentId: "c-2",
      depth: 2,
      reason: "unavailable",
      name: null,
      activity: null,
      mode: null,
    }),
  ];

  it("buildMemberTree：根在最前，后代按 depth/parentId 排列，诊断行保留", () => {
    const nodes = logic.buildMemberTree("root-1", descendants, null);
    expect(nodes.map((n) => n.id)).toEqual(["root-1", "c-1", "c-2", "c-3", "c-4"]);
    expect(nodes[0]).toMatchObject({
      kind: "root",
      depth: 0,
      activity: "running",
      hasChildren: true,
    });
    expect(nodes[3]).toMatchObject({ id: "c-3", depth: 2, parentId: "c-1", mode: "continuable" });
    expect(nodes[4]).toMatchObject({
      kind: "diagnostic",
      activity: "unknown",
      reason: "unavailable",
    });
  });

  it("buildMemberTree：根 activity 可由 session/state 覆盖；无根会话时只列后代", () => {
    const idleRoot = logic.buildMemberTree("root-1", descendants, false);
    expect(idleRoot[0]?.activity).toBe("inactive");
    expect(logic.buildMemberTree("root-1", descendants, true)[0]?.activity).toBe("running");
    expect(logic.buildMemberTree(null, descendants).map((n) => n.kind)).toEqual([
      "child",
      "child",
      "child",
      "diagnostic",
    ]);
  });

  it("addressForMember：根 → session；continuable/one-shot/unknown → subagent 地址；external 退回 session", () => {
    const nodes = logic.buildMemberTree("root-1", [
      ...descendants,
      descendant({ id: "c-5", mode: "external", parentId: "root-1" }),
    ]);
    expect(logic.addressForMember("root-1", "root-1", nodes)).toEqual({
      kind: "session",
      sessionId: "root-1",
    });
    expect(logic.addressForMember("root-1", "c-3", nodes)).toEqual({
      kind: "subagent",
      parentSessionId: "c-1",
      childSessionId: "c-3",
      mode: "continuable",
    });
    expect(logic.addressForMember("root-1", "c-2", nodes)).toEqual({
      kind: "subagent",
      parentSessionId: "root-1",
      childSessionId: "c-2",
      mode: "one-shot",
    });
    expect(logic.addressForMember("root-1", "c-5", nodes)).toEqual({
      kind: "session",
      sessionId: "c-5",
    });
  });
});

describe("启动模板", () => {
  it("renderLaunchTemplate 替换 {{teamName}} / {{members}} / {{goal}}（容忍空白），仅列启用成员", () => {
    const members = logic.formatMemberList([
      { id: "researcher", name: "研究员", preset: "mychat-work", enabled: true },
      { id: "writer", name: "", preset: "chat", enabled: true },
      { id: "off", name: "停用", preset: "chat", enabled: false },
    ]);
    expect(members).toBe("研究员(mychat-work), writer(chat)");
    const out = logic.renderLaunchTemplate(
      "团队「{{ teamName }}」成员：{{members}}；目标：{{goal}}",
      { teamName: "研究组", members, goal: "完成调研" }
    );
    expect(out).toBe("团队「研究组」成员：研究员(mychat-work), writer(chat)；目标：完成调研");
    expect(logic.formatMemberList([])).toBe("—");
  });
});

describe("任务板动作 / 指令（DSH team_task_* 工具参数）", () => {
  it("taskActionsFor 按状态给出合法流转（claim 需 ready 且未认领）", () => {
    expect(logic.taskActionsFor(task({ status: "pending", ready: true }))).toEqual([
      "claim",
      "edit",
      "reassign",
      "delete",
    ]);
    expect(logic.taskActionsFor(task({ status: "pending", ready: false }))).toEqual([
      "edit",
      "reassign",
      "delete",
    ]);
    expect(logic.taskActionsFor(task({ status: "in_progress", ownerId: "c-1" }))).toEqual([
      "complete",
      "release",
      "edit",
      "reassign",
      "delete",
    ]);
    expect(logic.taskActionsFor(task({ status: "completed" }))).toEqual(["reopen", "delete"]);
    expect(logic.taskActionsFor(task({ status: "deleted" }))).toEqual([]);
  });

  it("buildTaskInstruction：create 生成 team_task_create + JSON 参数（含可选 blocked_by/write_scopes）", () => {
    expect(
      logic.buildTaskInstruction("create", null, {
        subject: "调研",
        description: "细节",
        blockedBy: ["task-1"],
        writeScopes: ["src/a"],
      })
    ).toBe(
      'team_task_create {"subject":"调研","description":"细节","blocked_by":["task-1"],"write_scopes":["src/a"]}'
    );
    expect(logic.buildTaskInstruction("create", null, { subject: "A", description: "B" })).toBe(
      'team_task_create {"subject":"A","description":"B"}'
    );
  });

  it("buildTaskInstruction：update 生成 team_task_update，带 task_id + expected_revision + action", () => {
    expect(logic.buildTaskInstruction("claim", task({ id: "task-7", revision: 3 }))).toBe(
      'team_task_update {"task_id":"task-7","expected_revision":3,"action":"claim"}'
    );
    expect(logic.buildTaskInstruction("complete", task())).toBe(
      'team_task_update {"task_id":"task-1","expected_revision":2,"action":"complete"}'
    );
    expect(logic.buildTaskInstruction("reopen", task({ status: "completed" }))).toContain(
      '"action":"reopen"'
    );
    expect(logic.buildTaskInstruction("delete", task())).toContain('"action":"delete"');
    expect(logic.buildTaskInstruction("edit", task(), { subject: "新标题" })).toBe(
      'team_task_update {"task_id":"task-1","expected_revision":2,"action":"edit","subject":"新标题"}'
    );
    expect(logic.buildTaskInstruction("reassign", task(), { owner: "研究员" })).toBe(
      'team_task_update {"task_id":"task-1","expected_revision":2,"action":"reassign","owner":"研究员"}'
    );
  });

  it("normalizeTaskboard 归一 getTaskboard 投影（冷会话 reason / tasks / members / budget）", () => {
    const board = logic.normalizeTaskboard(
      {
        available: false,
        reason: "session-not-live",
        sessionId: "sess-root-1",
        enabled: false,
        teamId: "team-1",
        config: { id: "team-1", name: "研究组" },
        budget: {
          team: { maxTokens: 60000, maxTurns: 12, maxCostUsd: null },
          members: { maxTokens: 50000, maxTurns: null, maxCostUsd: null },
          total: { maxTokens: 50000, maxTurns: 12, maxCostUsd: null },
        },
        taskCount: 1,
        tasks: [
          {
            id: "task-1",
            revision: 1,
            subject: "调研",
            description: "细节",
            status: "pending",
            ownerId: "c-1",
            ownerName: "研究员",
            blockedBy: [],
            writeScopes: ["src/a"],
            ready: true,
            writeScopeWarnings: ["overlap"],
          },
        ],
        members: [
          { kind: "child", id: "c-1", parentId: "sess-root-1", depth: 1, name: "researcher" },
        ],
        memberPresets: [
          { memberId: "researcher", name: "研究员", preset: "mychat-work", enabled: true },
        ],
      },
      "fallback"
    );
    expect(board.available).toBe(false);
    expect(board.reason).toBe("session-not-live");
    expect(board.teamId).toBe("team-1");
    expect(board.budget?.total.maxTokens).toBe(50000);
    expect(board.tasks[0]).toMatchObject({
      id: "task-1",
      ownerName: "研究员",
      ready: true,
      writeScopeWarnings: ["overlap"],
    });
    expect(board.members[0]).toMatchObject({ id: "c-1", name: "researcher", kind: "child" });
    expect(board.memberPresets[0]?.preset).toBe("mychat-work");
    expect(logic.taskboardReasonKey("session-not-live")).toBe(
      "panel.team.runtime.reason.sessionNotLive"
    );
    expect(logic.taskboardReasonKey("agentTeams-unavailable")).toBe(
      "panel.team.runtime.reason.agentTeamsUnavailable"
    );
    expect(logic.taskboardReasonKey("weird")).toBeNull();
  });
});

describe("消息轨迹：会话事件 → 展示行", () => {
  it("user/message（人类来源）→ user 行；非人类来源（注入）压成一行 system 概要", () => {
    const userRows = logic.trajectoryRowsFromEvent({
      type: "user/message",
      seq: 1,
      time: 1000,
      data: { role: "user", content: [{ type: "text", text: "你好" }], source: { kind: "user" } },
    });
    expect(userRows).toHaveLength(1);
    expect(userRows[0]).toMatchObject({
      kind: "user",
      text: "你好",
      seq: 1,
      eventType: "user/message",
    });

    const injected = logic.trajectoryRowsFromEvent({
      type: "user/message",
      seq: 2,
      time: 1001,
      data: {
        role: "user",
        content: [{ type: "text", text: "长期记忆片段" }],
        source: { kind: "mychat-memory", form: "snapshot" },
      },
    });
    expect(injected[0]).toMatchObject({ kind: "system", text: "[mychat-memory] 长期记忆片段" });
  });

  it("assistant/message 拆出 text / reasoning / tool-call 行（工具参数 JSON 化）", () => {
    const rows = logic.trajectoryRowsFromEvent({
      type: "assistant/message",
      seq: 5,
      time: 2000,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "assistant",
          content: [
            { type: "reasoning", text: "先看任务板" },
            { type: "text", text: "好的" },
            {
              type: "tool-call",
              id: "call-1",
              name: "team_task_create",
              arguments: { subject: "x" },
            },
          ],
        },
      },
    });
    expect(rows.map((r) => r.kind)).toEqual(["reasoning", "assistant", "tool-call"]);
    expect(rows[2]).toMatchObject({
      toolName: "team_task_create",
      text: '{"subject":"x"}',
    });
    expect(new Set(rows.map((r) => r.key)).size).toBe(3);
  });

  it("tool/result → tool-result 行（isError 标状态）；team/task 与 turn/end → event 行", () => {
    const ok = logic.trajectoryRowsFromEvent({
      type: "tool/result",
      seq: 6,
      time: 2100,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "tool",
          toolCallId: "call-1",
          content: [{ type: "text", text: "已创建" }],
          isError: false,
        },
      },
    });
    expect(ok[0]).toMatchObject({
      kind: "tool-result",
      status: "ok",
      toolName: "call-1",
      text: "已创建",
    });

    const failed = logic.trajectoryRowsFromEvent({
      type: "tool/result",
      seq: 7,
      time: 2200,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "tool",
          toolCallId: "call-2",
          content: [{ type: "text", text: "boom" }],
          isError: true,
        },
      },
    });
    expect(failed[0]).toMatchObject({ status: "error", text: "boom" });

    const teamTask = logic.trajectoryRowsFromEvent({
      type: "team/task",
      seq: 8,
      time: 2300,
      data: { task: { id: "task-1", status: "in_progress", revision: 2, subject: "调研" } },
    });
    expect(teamTask[0]).toMatchObject({
      kind: "event",
      text: 'team/task task-1 → in_progress · rev 2 · "调研"',
    });

    const turnEnd = logic.trajectoryRowsFromEvent({
      type: "turn/end",
      seq: 9,
      time: 2400,
      data: { turn: 1, reason: { kind: "completed" } },
    });
    expect(turnEnd[0]).toMatchObject({ kind: "event", text: "turn/end · turn 1 · completed" });

    expect(
      logic.trajectoryRowsFromEvent({ type: "request/header", seq: 10, time: 1, data: {} })
    ).toEqual([]);
  });

  it("mergeTrajectoryRows 按 key 去重并按 seq 升序（增量流 + 历史回填不重复）", () => {
    const history = logic.trajectoryRowsFromEvents([
      {
        type: "user/message",
        seq: 1,
        time: 1,
        data: {
          role: "user",
          content: [{ type: "text", text: "第一句" }],
          source: { kind: "user" },
        },
      },
    ]);
    const added = logic.trajectoryRowsFromEvent({
      type: "user/message",
      seq: 3,
      time: 3,
      data: { role: "user", content: [{ type: "text", text: "第三句" }], source: { kind: "user" } },
    });
    const older = logic.trajectoryRowsFromEvent({
      type: "assistant/message",
      seq: 2,
      time: 2,
      data: { message: { content: [{ type: "text", text: "第二句" }] } },
    });
    let merged = logic.mergeTrajectoryRows(history, added);
    merged = logic.mergeTrajectoryRows(merged, older);
    expect(merged.map((r) => r.seq)).toEqual([1, 2, 3]);
    // 重复合并保持引用不变（不必要地重渲染）。
    expect(logic.mergeTrajectoryRows(merged, added)).toBe(merged);
  });
});

describe("会话状态 / 投影 / 事件页 归一", () => {
  it("normalizeSessionRows 接受 {items}（session/list 返回形状），过滤无 sessionId 的行", () => {
    const rows = logic.normalizeSessionRows({
      items: [
        {
          sessionId: "s-1",
          updatedAt: 100,
          origin: "subagent",
          parentSessionId: "root-1",
          running: true,
          blank: false,
          projections: { values: { agentPreset: "mychat-work", title: "调研" } },
        },
        { sessionId: "" },
        { updatedAt: 1 },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sessionId: "s-1",
      origin: "subagent",
      parentSessionId: "root-1",
      running: true,
      agentPreset: "mychat-work",
      title: "调研",
    });
  });

  it("normalizeSessionState 归一 queue（收件箱）与 pendingInput", () => {
    const state = logic.normalizeSessionState({
      cursor: 12,
      active: true,
      running: true,
      queue: [
        { id: "q-1", placement: "queued", rpcId: "r1", content: [{ type: "text", text: "继续" }] },
        { id: "q-2", placement: "steering", content: [{ type: "text", text: "插话" }] },
      ],
      pendingInput: ["approval", "question"],
    });
    expect(state.cursor).toBe(12);
    expect(state.running).toBe(true);
    expect(state.queue.map((q) => [q.id, q.placement, q.text])).toEqual([
      ["q-1", "queued", "继续"],
      ["q-2", "steering", "插话"],
    ]);
    expect(state.pendingInput).toEqual(["approval", "question"]);
    expect(logic.normalizeSessionState(null)).toEqual({
      cursor: 0,
      active: false,
      running: false,
      queue: [],
      pendingInput: [],
    });
  });

  it("normalizeSessionProjection 读取 tokenUsage / contextPressure（dsh-token-meter 投影）", () => {
    const p = logic.normalizeSessionProjection({
      kind: "sequenced",
      asOfSeq: 42,
      values: {
        tokenUsage: {
          uncachedInputTokens: 1200,
          outputTokens: 300,
          cacheReadTokens: 800,
          cacheWriteTokens: 0,
        },
        contextPressure: { contextWindow: 128000, pressureTokens: 2000, projectedTokens: 2300 },
        agentPreset: "mychat-work",
        title: "调研",
      },
    });
    expect(p).toMatchObject({
      kind: "sequenced",
      asOfSeq: 42,
      agentPreset: "mychat-work",
      title: "调研",
    });
    expect(p?.tokenUsage).toEqual({
      uncachedInputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 800,
      cacheWriteTokens: 0,
    });
    expect(p?.contextPressure).toEqual({
      contextWindow: 128000,
      pressureTokens: 2000,
      projectedTokens: 2300,
    });
    expect(logic.normalizeSessionProjection(null)).toBeNull();
  });

  it("normalizeEventsPage / normalizeObserveFrame 解析历史页与增量帧", () => {
    const page = logic.normalizeEventsPage({
      cursor: 7,
      hasMore: true,
      records: [
        { type: "event", event: { type: "user/message", seq: 1, time: 10, data: { content: [] } } },
        { type: "bogus" },
      ],
    });
    expect(page.cursor).toBe(7);
    expect(page.hasMore).toBe(true);
    expect(page.records).toHaveLength(1);
    expect(page.records[0]?.type).toBe("user/message");

    expect(logic.normalizeObserveFrame({ type: "ready" })).toEqual({ ready: true });
    const frame = logic.normalizeObserveFrame({
      type: "event",
      event: { type: "assistant/message", seq: 2, time: 11, data: {} },
    });
    expect(frame !== null && "event" in frame ? frame.event.seq : -1).toBe(2);
    expect(logic.normalizeObserveFrame({ type: "other" })).toBeNull();
  });
});

describe("旧团队（mychat_teams 迁移数据，只读）", () => {
  it("normalizeLegacyTeam 兼容 v0.5.0 TeamConfig 迁移形状（snake_case + workers[].budget.tokens）", () => {
    const team = logic.normalizeLegacyTeam({
      id: "legacy-1",
      name: "旧团队",
      manager: { model: "m", system_prompt: "s", temperature: 0.7 },
      workers: [
        { id: "w1", budget: { tokens: 100 } },
        {
          id: "w2",
          name: "写手",
          description: "负责写作",
          system_prompt: "你是写手",
          model: "m2",
          skills: ["写作"],
          mcp_tools: ["search/web"],
          can_talk_to: ["w1"],
          budget: { max_tokens: 2000, max_steps: 5, timeout_secs: 60 },
          persistent: true,
          enabled: false,
        },
      ],
      created_at: "2025-12-01T00:00:00.000Z",
      updated_at: "2025-12-02T00:00:00.000Z",
    });
    expect(team).not.toBeNull();
    expect(team?.manager).toEqual({ model: "m", systemPrompt: "s", temperature: 0.7 });
    expect(team?.workers[0]).toMatchObject({
      id: "w1",
      name: "w1",
      enabled: true,
      persistent: false,
      budget: { tokens: 100, maxTokens: null, maxSteps: null, timeoutSecs: null },
    });
    expect(team?.workers[1]).toMatchObject({
      id: "w2",
      name: "写手",
      skills: ["写作"],
      mcpTools: ["search/web"],
      persistent: true,
      enabled: false,
      budget: { tokens: null, maxTokens: 2000, maxSteps: 5, timeoutSecs: 60 },
    });
    const worker0 = team?.workers[0];
    const worker1 = team?.workers[1];
    if (worker0 === undefined || worker1 === undefined) throw new Error("workers expected");
    expect(logic.legacyBudgetText(worker1)).toBe("max_tokens 2000 · max_steps 5 · timeout 60s");
    expect(logic.legacyBudgetText(worker0)).toBe("tokens 100");
  });

  it("normalizeLegacyMessages 归一并按 seq 升序；缺 content 的行丢弃", () => {
    const messages = logic.normalizeLegacyMessages([
      { teamId: "legacy-1", seq: 2, role: "worker", content: "第二条", createdAt: "c2" },
      { teamId: "legacy-1", seq: 1, role: "manager", content: "第一条", createdAt: "c1" },
      { teamId: "legacy-1", seq: 3, role: "x" },
    ]);
    expect(messages.map((m) => [m.seq, m.role, m.content])).toEqual([
      [1, "manager", "第一条"],
      [2, "worker", "第二条"],
    ]);
    expect(logic.normalizeLegacyTeams([{ id: "" }, null, { id: "a" }]).map((x) => x.id)).toEqual([
      "a",
    ]);
  });
});

describe("用量聚合 / 格式化", () => {
  const report = logic.normalizeUsageReport({
    generatedAt: "2026-01-01T00:00:00.000Z",
    sessions: 3,
    totals: {
      uncachedInputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
      totalTokens: 4,
    },
    cacheHitRate: 0.25,
    sessionList: [
      {
        sessionId: "s-root",
        agentPreset: "mychat-work",
        totals: {
          uncachedInputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 30,
          cacheWriteTokens: 40,
        },
        totalTokens: 190,
        cacheHitRate: 0.2,
        pressureTokens: 2000,
        contextWindow: 128000,
      },
      {
        sessionId: "s-child",
        agentPreset: "mychat-work",
        totals: {
          uncachedInputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        totalTokens: 15,
        cacheHitRate: 0,
        pressureTokens: null,
        contextWindow: null,
      },
      {
        sessionId: "s-other",
        agentPreset: "chat",
        totals: {
          uncachedInputTokens: 999,
          outputTokens: 999,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        totalTokens: 1998,
        cacheHitRate: 0,
        pressureTokens: 1,
        contextWindow: 1,
      },
    ],
  });

  it("aggregateTeamUsage 只统计团队会话（根 + 成员子代理）并求和 / 算缓存命中率", () => {
    const summary = logic.aggregateTeamUsage(report, ["s-root", "s-child"]);
    expect(summary.rows.map((r) => r.sessionId)).toEqual(["s-root", "s-child"]);
    expect(summary.totals).toEqual({
      uncachedInputTokens: 110,
      outputTokens: 25,
      cacheReadTokens: 30,
      cacheWriteTokens: 40,
      totalTokens: 205,
    });
    expect(summary.cacheHitRate).toBe(0.2143);
    expect(summary.pressureTokens).toBe(2000);
    expect(summary.contextWindow).toBe(128000);
    expect(logic.aggregateTeamUsage(report, []).rows).toEqual([]);
  });

  it("budgetRatio / formatTokenCount / formatPercent / formatClock", () => {
    expect(logic.budgetRatio(150, 100)).toBe(1.5);
    expect(logic.budgetRatio(150, null)).toBeNull();
    expect(logic.budgetRatio(150, 0)).toBeNull();
    expect(logic.formatTokenCount(999)).toBe("999");
    expect(logic.formatTokenCount(1000)).toBe("1.0k");
    expect(logic.formatTokenCount(15000)).toBe("15k");
    expect(logic.formatTokenCount(1_500_000)).toBe("1.50M");
    expect(logic.formatBudgetValue(null)).toBe("—");
    expect(logic.formatPercent(0.5)).toBe("50%");
    expect(logic.formatPercent(null)).toBe("—");
    expect(logic.formatClock(1000)).toBe("00:00:01");
    expect(logic.formatClock(null)).toBe("");
  });

  it("parseNullableNumber / parseNullableInt / splitList / joinList", () => {
    expect(logic.parseNullableNumber("")).toEqual({ ok: true, value: null });
    expect(logic.parseNullableNumber("1.5")).toEqual({ ok: true, value: 1.5 });
    expect(logic.parseNullableNumber("-1").ok).toBe(false);
    expect(logic.parseNullableInt("3")).toEqual({ ok: true, value: 3 });
    expect(logic.parseNullableInt("3.2").ok).toBe(false);
    expect(logic.splitList("a, b，c\nd, a")).toEqual(["a", "b", "c", "d"]);
    expect(logic.joinList(["a", "b"])).toBe("a, b");
  });
});

describe("错误分类（降级矩阵）", () => {
  it("MISSING_CREDENTIAL / NO_MODEL / RATE_LIMIT / SCHEMA_TOO_NEW / 内核未就绪 / 其它", () => {
    expect(logic.classifyErrorCode("MISSING_CREDENTIAL", "no key")).toBe("missing-credential");
    expect(logic.classifyErrorCode("providers/failed", "MISSING_CREDENTIAL: no credential")).toBe(
      "missing-credential"
    );
    expect(logic.classifyErrorCode("NO_MODEL", "")).toBe("no-model");
    expect(
      logic.classifyErrorCode("subagent/MODEL_UNAVAILABLE", "provider does not list model")
    ).toBe("no-model");
    expect(logic.classifyErrorCode("RATE_LIMIT", "slow down")).toBe("rate-limit");
    expect(logic.classifyErrorCode("upstream", "rate-limit exceeded")).toBe("rate-limit");
    expect(logic.classifyErrorCode("SCHEMA_TOO_NEW", "")).toBe("schema-too-new");
    expect(logic.classifyErrorCode("kernel/starting", "kernel is starting")).toBe(
      "kernel-not-ready"
    );
    expect(logic.classifyErrorCode("teams/invalid-preset", "bad preset")).toBe("other");
  });

  it("extractErrorCode / errorMessageOf 读取 Error.code 与普通对象；errorNeedsModelsCta / errorIsReadOnly", () => {
    const err = Object.assign(new Error("缺少凭据"), { code: "MISSING_CREDENTIAL" });
    expect(logic.extractErrorCode(err)).toBe("MISSING_CREDENTIAL");
    expect(logic.errorMessageOf(err)).toBe("缺少凭据");
    expect(logic.extractErrorCode({ code: "NO_MODEL", message: "没有模型" })).toBe("NO_MODEL");
    expect(logic.errorMessageOf({ message: "没有模型" })).toBe("没有模型");
    expect(logic.errorNeedsModelsCta("missing-credential")).toBe(true);
    expect(logic.errorNeedsModelsCta("no-model")).toBe(true);
    expect(logic.errorNeedsModelsCta("rate-limit")).toBe(false);
    expect(logic.errorIsReadOnly("schema-too-new")).toBe(true);
    expect(logic.errorIsReadOnly("other")).toBe(false);
    expect(logic.ERROR_UI_KEYS["rate-limit"]).toEqual({
      title: "panel.team.error.rateLimit",
      hint: "panel.team.error.rateLimitHint",
    });
  });
});
