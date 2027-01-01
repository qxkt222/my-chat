// @vitest-environment jsdom
// panels/team/TeamPanel.test.tsx — 代理团队面板组件测试（W8-D）。
// 覆盖：内核未就绪占位 / 三态 / 新建·编辑·删除团队与成员 / preset 定义查看 / 启动（setEnabled + prompt）/
// 成员树 / 任务板投影与流转指令 / 消息轨迹（历史 + 事件流增量 + inbox + 成员用量）/ 发送与中断 /
// 错误码 UI（MISSING_CREDENTIAL / NO_MODEL / RATE_LIMIT / SCHEMA_TOO_NEW）/ 用量聚合 / 旧团队只读。
// mock 用 createMockKernel + createMockHost，按真实 wire 形状回包（不固化错误形状）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import { createMockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import { deferred } from "@/test/helpers";
import TeamPanel from "./index";
import * as logic from "./logic";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import type { AgentTeam } from "./types";

afterEach(() => {
  cleanup();
});

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

function j<T>(value: T): JsonValue {
  return value as unknown as JsonValue;
}

function renderPanel(
  kernel: KernelClient,
  params = ""
): { navigate: ReturnType<typeof vi.fn>; hostMock: ReturnType<typeof createMockHost> } {
  const navigate = vi.fn();
  const hostMock = createMockHost({});
  const props: PanelProps = {
    panelId: "team",
    params: new URLSearchParams(params),
    navigate,
    host: hostMock.host,
    kernel,
    i18n: passthroughI18n,
    events,
  };
  render(<TeamPanel {...props} />);
  return { navigate, hostMock };
}

// ── 真实 wire 形状的 mock kernel（kernel-teams / DSH 原生 session / subagents / agentTeams） ──

const TEAM_1: AgentTeam = {
  id: "team-1",
  name: "研究组",
  description: "调研竞品",
  rootSessionId: "sess-root-1",
  rootPreset: "mychat-work",
  members: [
    {
      id: "researcher",
      name: "研究员",
      preset: "mychat-work",
      role: "调研",
      prompt: "先列提纲",
      enabled: true,
      budget: { maxTokens: 50000, maxTurns: null, maxCostUsd: null },
      skills: ["写作"],
      tools: ["web_search"],
    },
    {
      id: "writer",
      name: "写手",
      preset: "chat",
      role: "写稿",
      prompt: "",
      enabled: false,
      budget: { maxTokens: 20000, maxTurns: null, maxCostUsd: null },
      skills: [],
      tools: [],
    },
  ],
  budget: { maxTokens: 60000, maxTurns: 12, maxCostUsd: null },
  launchTemplate: "你是「{{teamName}}」的根代理。成员：{{members}}。目标：{{goal}}",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const TASK_1 = {
  id: "task-1",
  revision: 2,
  subject: "调研竞品 A",
  description: "给出对比表",
  status: "pending",
  blockedBy: [],
  writeScopes: ["docs/research"],
  ready: true,
  writeScopeWarnings: [],
};

const TASK_2 = {
  id: "task-2",
  revision: 1,
  subject: "写初稿",
  description: "基于调研结果",
  status: "in_progress",
  ownerId: "c-1",
  ownerName: "researcher",
  blockedBy: ["task-1"],
  writeScopes: ["docs/draft"],
  ready: false,
  writeScopeWarnings: ["write scopes overlap with task-1"],
};

function boardFor(store: Store, rootId: string): Record<string, unknown> {
  if (rootId === "sess-root-1") {
    return {
      available: true,
      reason: null,
      sessionId: rootId,
      enabled: store.enabled.get(rootId) ?? true,
      teamId: "team-1",
      config: store.teams.get("team-1") ?? TEAM_1,
      budget: {
        team: { maxTokens: 60000, maxTurns: 12, maxCostUsd: null },
        members: { maxTokens: 50000, maxTurns: null, maxCostUsd: null },
        total: { maxTokens: 50000, maxTurns: 12, maxCostUsd: null },
      },
      taskCount: 2,
      tasks: [TASK_1, TASK_2],
      members: [
        {
          kind: "child",
          id: "c-1",
          parentId: "sess-root-1",
          depth: 1,
          path: "researcher",
          name: "researcher",
          mode: "continuable",
          activity: "running",
          hasChildren: true,
        },
        {
          kind: "child",
          id: "c-2",
          parentId: "c-1",
          depth: 2,
          path: "researcher/writer",
          name: "writer",
          mode: "one-shot",
          activity: "inactive",
          hasChildren: false,
        },
      ],
      memberPresets: [
        { memberId: "researcher", name: "研究员", preset: "mychat-work", enabled: true },
        { memberId: "writer", name: "写手", preset: "chat", enabled: false },
      ],
    };
  }
  return {
    available: false,
    reason: "session-not-live",
    sessionId: rootId,
    enabled: false,
    teamId: null,
    config: null,
    budget: null,
    taskCount: 0,
    tasks: [],
    members: [],
    memberPresets: [],
  };
}

interface EventStream {
  iterable: (args: JsonObject, signal?: AbortSignal) => AsyncIterable<JsonValue>;
  push: (value: JsonValue) => void;
  close: () => void;
}

function createEventStream(): EventStream {
  const queue: JsonValue[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  const notify = (): void => {
    const w = wake;
    wake = null;
    w?.();
  };
  async function* gen(_args: JsonObject, signal?: AbortSignal): AsyncGenerator<JsonValue> {
    yield { type: "ready" };
    for (;;) {
      if (signal?.aborted === true) return;
      if (queue.length > 0) {
        const next = queue.shift();
        if (next !== undefined) yield next;
        continue;
      }
      if (closed) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
        if (signal !== undefined) {
          if (signal.aborted) {
            wake = null;
            resolve();
            return;
          }
          signal.addEventListener(
            "abort",
            () => {
              if (wake === resolve) wake = null;
              resolve();
            },
            { once: true }
          );
        }
      });
    }
  }
  return {
    iterable: (args, signal) => gen(args, signal),
    push: (value) => {
      queue.push(value);
      notify();
    },
    close: () => {
      closed = true;
      notify();
    },
  };
}

interface Store {
  teams: Map<string, AgentTeam>;
  presets: Array<Record<string, unknown>>;
  legacyTeams: Array<Record<string, unknown>>;
  legacyMessages: Array<Record<string, unknown>>;
  sessions: Array<Record<string, unknown>>;
  states: Map<string, Record<string, unknown>>;
  projections: Map<string, Record<string, unknown>>;
  eventPages: Map<string, Record<string, unknown>>;
  usage: Record<string, unknown>;
  enabled: Map<string, boolean>;
  subagentPrompts: JsonObject[];
  interrupted: string[];
  prompts: JsonObject[];
  createdCount: number;
  stream: EventStream;
}

function seedStore(overrides: Partial<Store> = {}): Store {
  const stream = createEventStream();
  return {
    teams: new Map([["team-1", TEAM_1]]),
    presets: [
      { id: "mychat-work", name: "通用工作", order: 1 },
      { id: "chat", name: "轻量纯聊", order: 2 },
    ],
    legacyTeams: [
      {
        id: "legacy-1",
        name: "旧团队",
        manager: { model: "m", system_prompt: "你是经理", temperature: 0.7 },
        workers: [
          {
            id: "w1",
            name: "研究员",
            description: "负责调研",
            system_prompt: "你是研究员",
            model: "m2",
            skills: ["写作"],
            mcp_tools: ["search/web"],
            budget: { tokens: 100 },
            persistent: true,
            enabled: true,
          },
        ],
        created_at: "2025-12-01T00:00:00.000Z",
        updated_at: "2025-12-02T00:00:00.000Z",
      },
    ],
    legacyMessages: [
      { teamId: "legacy-1", seq: 1, role: "manager", content: "第一条", createdAt: "c1" },
      { teamId: "legacy-1", seq: 2, role: "worker", content: "第二条", createdAt: "c2" },
    ],
    sessions: [
      {
        sessionId: "sess-root-1",
        updatedAt: 100,
        running: true,
        blank: false,
        projections: { values: { title: "根会话", agentPreset: "mychat-work" } },
      },
      { sessionId: "sess-other", updatedAt: 90, running: false, blank: false },
      {
        sessionId: "sub-hidden",
        updatedAt: 80,
        origin: "subagent",
        parentSessionId: "sess-root-1",
      },
    ],
    states: new Map<string, Record<string, unknown>>([
      ["sess-root-1", { cursor: 5, active: true, running: true, queue: null, pendingInput: [] }],
      [
        "c-1",
        {
          cursor: 9,
          active: true,
          running: true,
          queue: [
            { id: "q-1", placement: "queued", content: [{ type: "text", text: "等根代理下一步" }] },
          ],
          pendingInput: ["approval"],
        },
      ],
    ]),
    projections: new Map<string, Record<string, unknown>>([
      [
        "sess-root-1",
        {
          kind: "sequenced",
          asOfSeq: 5,
          values: {
            tokenUsage: {
              uncachedInputTokens: 1000,
              outputTokens: 200,
              cacheReadTokens: 4000,
              cacheWriteTokens: 100,
            },
            contextPressure: { contextWindow: 128000, pressureTokens: 3000, projectedTokens: 3200 },
          },
        },
      ],
      [
        "c-1",
        {
          kind: "sequenced",
          asOfSeq: 9,
          values: {
            tokenUsage: {
              uncachedInputTokens: 500,
              outputTokens: 100,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            },
          },
        },
      ],
    ]),
    eventPages: new Map<string, Record<string, unknown>>([
      [
        "sess-root-1",
        {
          cursor: 2,
          hasMore: false,
          records: [
            {
              type: "event",
              event: {
                type: "user/message",
                seq: 1,
                time: 1000,
                data: {
                  role: "user",
                  content: [{ type: "text", text: "开始调研" }],
                  source: { kind: "user" },
                },
              },
            },
            {
              type: "event",
              event: {
                type: "assistant/message",
                seq: 2,
                time: 1100,
                data: {
                  turn: 1,
                  step: 1,
                  message: {
                    role: "assistant",
                    content: [
                      { type: "text", text: "好的，我来拆分任务" },
                      {
                        type: "tool-call",
                        id: "call-1",
                        name: "team_task_create",
                        arguments: { subject: "调研A" },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      ],
      [
        "c-1",
        {
          cursor: 1,
          hasMore: true,
          records: [
            {
              type: "event",
              event: {
                type: "user/message",
                seq: 1,
                time: 1200,
                data: {
                  role: "user",
                  content: [{ type: "text", text: "子代理收到任务" }],
                  source: { kind: "user" },
                },
              },
            },
          ],
        },
      ],
    ]),
    usage: {
      generatedAt: "2026-01-01T00:00:00.000Z",
      sessions: 3,
      totals: {
        uncachedInputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 1,
        cacheWriteTokens: 1,
        totalTokens: 4,
      },
      cacheHitRate: 0.5,
      sessionList: [
        {
          sessionId: "sess-root-1",
          agentPreset: "mychat-work",
          totals: {
            uncachedInputTokens: 1000,
            outputTokens: 200,
            cacheReadTokens: 4000,
            cacheWriteTokens: 100,
          },
          totalTokens: 5300,
          cacheHitRate: 0.8,
          pressureTokens: 3000,
          contextWindow: 128000,
        },
        {
          sessionId: "c-1",
          agentPreset: "mychat-work",
          totals: {
            uncachedInputTokens: 500,
            outputTokens: 100,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
          totalTokens: 600,
          cacheHitRate: 0,
          pressureTokens: null,
          contextWindow: null,
        },
        {
          sessionId: "sess-other",
          agentPreset: "chat",
          totals: {
            uncachedInputTokens: 999,
            outputTokens: 999,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
          totalTokens: 1998,
          cacheHitRate: 0,
          pressureTokens: null,
          contextWindow: null,
        },
      ],
    },
    enabled: new Map<string, boolean>(),
    subagentPrompts: [],
    interrupted: [],
    prompts: [],
    createdCount: 0,
    stream,
    ...overrides,
  };
}

function memberIdOfAddress(address: unknown): string {
  if (typeof address !== "object" || address === null) return "";
  const a = address as Record<string, unknown>;
  if (a["kind"] === "subagent") return String(a["childSessionId"] ?? "");
  return String(a["sessionId"] ?? "");
}

function installHandlers(mock: MockKernel, store: Store): void {
  mock.handle("teams", "listAgentTeams", () => j(Array.from(store.teams.values())));
  mock.handle("teams", "getAgentTeam", (args) =>
    j(store.teams.get(String(args["teamId"])) ?? null)
  );
  mock.handle("teams", "putAgentTeam", (args) => {
    const raw = args["team"] as unknown as AgentTeam;
    const existing = store.teams.get(raw.id);
    const saved: AgentTeam = {
      ...raw,
      createdAt: existing?.createdAt ?? "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-03T00:00:00.000Z",
    };
    store.teams.set(saved.id, saved);
    return j(saved);
  });
  mock.handle("teams", "deleteAgentTeam", (args) =>
    j({ deleted: store.teams.delete(String(args["teamId"])) })
  );
  mock.handle("teams", "listPresets", () => j(store.presets));
  mock.handle("teams", "getTaskboard", (args) => j(boardFor(store, String(args["rootSessionId"]))));
  mock.handle("teams", "listLegacyTeams", () => j(store.legacyTeams));
  mock.handle("teams", "getLegacyTeam", (args) =>
    j(store.legacyTeams.find((t) => t["id"] === args["teamId"]) ?? null)
  );
  mock.handle("teams", "listLegacyMessages", (args) =>
    j(store.legacyMessages.filter((m) => m["teamId"] === args["teamId"]))
  );
  mock.handle("presets", "usage", () => j(store.usage));
  mock.handle("agentPresets", "list", () =>
    j({ presets: store.presets.map((p) => ({ ...p, isDefault: p["id"] === "mychat-work" })) })
  );
  mock.handle("agentPresets", "read", (args) =>
    j({
      agentPreset: String(args["agentPreset"]),
      content: `# preset ${String(args["agentPreset"])}\n- insert: plugin-a`,
      name: "通用工作",
    })
  );
  mock.handle("agentTeams", "setEnabled", (args) => {
    store.enabled.set(String(args["agentId"]), args["enabled"] === true);
    return j(null);
  });
  mock.handle("subagents", "interruptByUser", (args) => {
    store.interrupted.push(String(args["childSessionId"]));
    return j({ accepted: true });
  });
  mock.handle("subagents", "prompt", (args) => {
    const request = args["request"] as JsonObject;
    store.subagentPrompts.push(request);
    return j({ messageId: `msg-${store.subagentPrompts.length}` });
  });
  mock.handle("subagents", "selectModelByUser", (args) => {
    const request = args["request"] as JsonObject;
    return j({ selected: { provider: request["provider"], model: request["model"] } });
  });
  mock.handle("session", "list", () => j({ items: store.sessions }));
  mock.handle("session", "create", (args) => {
    const request = args["request"] as JsonObject;
    store.createdCount += 1;
    const sid = `sess-new-${store.createdCount}`;
    store.sessions.push({ sessionId: sid, updatedAt: 200, running: true, blank: true });
    store.enabled.set(sid, false);
    return j({ sessionId: sid, agentPreset: request["agentPreset"] ?? null });
  });
  mock.handle("session", "prompt", (args) => {
    store.prompts.push(args["request"] as JsonObject);
    return j({ accepted: true });
  });
  mock.handle("session", "state", (args) => {
    const request = args["request"] as JsonObject;
    const sid = String(request["sessionId"] ?? "");
    return j(
      store.states.get(sid) ?? {
        cursor: 0,
        active: false,
        running: false,
        queue: null,
        pendingInput: [],
      }
    );
  });
  mock.handle("session", "projections", (args) => {
    const request = args["request"] as JsonObject;
    const sid = String(request["sessionId"] ?? "");
    return j(store.projections.get(sid) ?? null);
  });
  mock.handle("session", "events", (args) => {
    const request = args["request"] as JsonObject;
    const memberId = memberIdOfAddress(request["address"]);
    return j(store.eventPages.get(memberId) ?? { cursor: 0, hasMore: false, records: [] });
  });
  mock.setStream("session", "observeEvent", (args, signal) => store.stream.iterable(args, signal));
}

function boot(
  overrides: Partial<Store> = {},
  kernelOptions?: { state?: "starting" }
): {
  store: Store;
  mock: MockKernel;
} {
  // installHandlers 在 mock 创建后才注册；先建 store + mock，再安装。
  const store = seedStore(overrides);
  const mock = createMockKernel(
    kernelOptions?.state === "starting" ? { info: { state: "starting" } } : {}
  );
  installHandlers(mock, store);
  return { store, mock };
}

const firstMember = TEAM_1.members[0];
if (firstMember === undefined) throw new Error("TEAM_1 seed must have a member");

function callsOf(mock: MockKernel, ns: string, method: string): JsonObject[] {
  return mock.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args);
}

describe("内核就绪 / 三态", () => {
  it("内核未就绪（starting）显示占位不崩；就绪后自动加载真实 UI", async () => {
    const { mock } = boot({}, { state: "starting" });
    renderPanel(mock.client);
    expect(screen.getByTestId("team-kernel-not-ready")).toBeTruthy();
    expect(screen.queryByTestId("team-teams-tab")).toBeNull();

    mock.setState("ready");
    await screen.findByTestId("team-teams-tab");
    await screen.findByTestId("team-list-item-team-1");
    expect(screen.getByTestId("panel-team")).toBeTruthy();
  });

  it("团队列表加载态：listAgentTeams 未返回时显示 loading，返回后显示列表", async () => {
    const { mock } = boot();
    const gate = deferred<void>();
    mock.handle("teams", "listAgentTeams", async () => {
      await gate.promise;
      return j([TEAM_1]);
    });
    renderPanel(mock.client);
    expect(screen.getByTestId("team-teams-loading")).toBeTruthy();
    gate.resolve();
    await screen.findByTestId("team-list-item-team-1");
    expect(screen.queryByTestId("team-teams-loading")).toBeNull();
  });

  it("MISSING_CREDENTIAL 错误 → 凭据错误条 + 「去模型与服务商」CTA 导航 #/models；重试成功", async () => {
    const { mock } = boot();
    mock.failNext("teams", "listAgentTeams", "MISSING_CREDENTIAL", "no credential for route");
    const { navigate } = renderPanel(mock.client);
    const notice = await screen.findByTestId("team-data-error");
    expect(notice.getAttribute("data-error-kind")).toBe("missing-credential");
    fireEvent.click(screen.getByTestId("team-error-go-models"));
    expect(navigate).toHaveBeenCalledWith("#/models");
    fireEvent.click(screen.getByTestId("team-error-retry"));
    await screen.findByTestId("team-list-item-team-1");
  });

  it("RATE_LIMIT / SCHEMA_TOO_NEW 分类：限流给重试；schema 过新为只读横幅（无重试）", async () => {
    const { mock } = boot();
    mock.failNext("teams", "listAgentTeams", "RATE_LIMIT", "slow down");
    renderPanel(mock.client);
    const rate = await screen.findByTestId("team-data-error");
    expect(rate.getAttribute("data-error-kind")).toBe("rate-limit");
    expect(within(rate).getByTestId("team-error-retry")).toBeTruthy();
    expect(within(rate).queryByTestId("team-error-go-models")).toBeNull();
    cleanup();

    const second = boot();
    second.mock.failNext("teams", "listAgentTeams", "SCHEMA_TOO_NEW", "written by 0.7.0");
    renderPanel(second.mock.client);
    const schema = await screen.findByTestId("team-data-error");
    expect(schema.getAttribute("data-error-kind")).toBe("schema-too-new");
    expect(schema.getAttribute("role")).toBe("status");
    expect(within(schema).queryByTestId("team-error-retry")).toBeNull();
  });

  it("空态：没有团队时显示空状态与新建入口", async () => {
    const { mock } = boot({ teams: new Map() });
    renderPanel(mock.client);
    await screen.findByTestId("team-teams-empty");
    expect(screen.getByTestId("team-teams-count").textContent).toContain("0");
  });
});

describe("团队页：新建 / 编辑 / 校验 / 删除 / preset 定义", () => {
  it("新建团队：填 id/名称/根 preset/启动模板，添加成员并保存 → putAgentTeam 收到完整团队", async () => {
    const { mock, store } = boot({ teams: new Map() });
    renderPanel(mock.client);
    await screen.findByTestId("team-teams-empty");
    fireEvent.click(screen.getByTestId("team-new"));
    const idInput = screen.getByTestId("team-id-input") as HTMLInputElement;
    expect(idInput.value).toMatch(/^team-/);
    fireEvent.change(idInput, { target: { value: "crew-1" } });
    fireEvent.change(screen.getByTestId("team-name-input"), { target: { value: "调研小组" } });
    fireEvent.change(screen.getByTestId("team-root-preset"), { target: { value: "chat" } });
    fireEvent.change(screen.getByTestId("team-launch-template"), {
      target: { value: "开始：{{goal}}" },
    });
    fireEvent.change(screen.getByTestId("team-budget-tokens"), { target: { value: "80000" } });
    fireEvent.change(screen.getByTestId("team-budget-turns"), { target: { value: "20" } });

    fireEvent.click(screen.getByTestId("team-add-member"));
    fireEvent.change(screen.getByTestId("team-member-id-0"), { target: { value: "researcher" } });
    fireEvent.change(screen.getByTestId("team-member-name-0"), { target: { value: "研究员" } });
    fireEvent.change(screen.getByTestId("team-member-preset-0"), {
      target: { value: "mychat-work" },
    });
    fireEvent.change(screen.getByTestId("team-member-prompt-0"), { target: { value: "先调研" } });
    fireEvent.change(screen.getByTestId("team-member-skills-0"), {
      target: { value: "写作, 检索" },
    });
    fireEvent.change(screen.getByTestId("team-member-tools-0"), {
      target: { value: "web_search" },
    });
    fireEvent.change(screen.getByTestId("team-member-0-tokens"), { target: { value: "30000" } });

    fireEvent.click(screen.getByTestId("team-save"));
    await waitFor(() => expect(callsOf(mock, "teams", "putAgentTeam")).toHaveLength(1));
    const payload = callsOf(mock, "teams", "putAgentTeam")[0]?.["team"] as unknown as AgentTeam;
    expect(payload).toMatchObject({
      id: "crew-1",
      name: "调研小组",
      rootPreset: "chat",
      rootSessionId: null,
      launchTemplate: "开始：{{goal}}",
      budget: { maxTokens: 80000, maxTurns: 20, maxCostUsd: null },
    });
    expect(payload.members).toEqual([
      {
        id: "researcher",
        name: "研究员",
        preset: "mychat-work",
        role: "",
        prompt: "先调研",
        enabled: true,
        budget: { maxTokens: 30000, maxTurns: null, maxCostUsd: null },
        skills: ["写作", "检索"],
        tools: ["web_search"],
      },
    ]);
    expect(store.teams.has("crew-1")).toBe(true);
    await screen.findByTestId("team-save-notice");
    expect(screen.getByTestId("team-list-item-crew-1")).toBeTruthy();
  });

  it("校验：名称为空时不发 putAgentTeam 并显示表单错误；修正后保存成功", async () => {
    const { mock } = boot({ teams: new Map() });
    renderPanel(mock.client);
    await screen.findByTestId("team-teams-empty");
    fireEvent.click(screen.getByTestId("team-new"));
    fireEvent.click(screen.getByTestId("team-save"));
    const errors = await screen.findByTestId("team-form-errors");
    expect(errors.textContent).toContain("团队名称不能为空");
    expect(callsOf(mock, "teams", "putAgentTeam")).toHaveLength(0);

    fireEvent.change(screen.getByTestId("team-name-input"), { target: { value: "调研小组" } });
    fireEvent.click(screen.getByTestId("team-save"));
    await waitFor(() => expect(callsOf(mock, "teams", "putAgentTeam")).toHaveLength(1));
  });

  it("编辑已有团队：成员提示词/preset/预算改动进入草稿（显示未保存标记与生效预算）；放弃修改复原", async () => {
    const { mock } = boot();
    renderPanel(mock.client, "?team=team-1");
    await screen.findByTestId("team-editor");
    // 生效预算：min(团队 60000, 启用成员 50000) → Token 50k
    expect(screen.getByTestId("team-effective-budget").textContent).toContain("50k");
    expect(screen.getByTestId("team-effective-budget").textContent).toContain("12");
    expect(screen.queryByTestId("team-dirty")).toBeNull();

    fireEvent.change(screen.getByTestId("team-member-prompt-0"), {
      target: { value: "新的提示词" },
    });
    fireEvent.change(screen.getByTestId("team-member-skills-0"), {
      target: { value: "写作, 检索" },
    });
    fireEvent.change(screen.getByTestId("team-member-preset-0"), { target: { value: "chat" } });
    fireEvent.change(screen.getByTestId("team-member-0-cost"), { target: { value: "1.5" } });
    expect(screen.getByTestId("team-dirty")).toBeTruthy();

    fireEvent.click(screen.getByTestId("team-save"));
    await waitFor(() => expect(callsOf(mock, "teams", "putAgentTeam")).toHaveLength(1));
    const saved = callsOf(mock, "teams", "putAgentTeam")[0]?.["team"] as unknown as AgentTeam;
    expect(saved.members[0]).toMatchObject({
      id: "researcher",
      prompt: "新的提示词",
      preset: "chat",
      skills: ["写作", "检索"],
      budget: { maxTokens: 50000, maxTurns: null, maxCostUsd: 1.5 },
    });
    await screen.findByTestId("team-save-notice");
  });

  it("放弃修改：改动被丢弃，恢复已保存值且不发请求", async () => {
    const { mock } = boot();
    renderPanel(mock.client, "?team=team-1");
    await screen.findByTestId("team-editor");
    fireEvent.change(screen.getByTestId("team-name-input"), { target: { value: "改过的名字" } });
    expect((screen.getByTestId("team-name-input") as HTMLInputElement).value).toBe("改过的名字");
    fireEvent.click(screen.getByTestId("team-reset"));
    expect((screen.getByTestId("team-name-input") as HTMLInputElement).value).toBe("研究组");
    expect(screen.queryByTestId("team-dirty")).toBeNull();
    expect(callsOf(mock, "teams", "putAgentTeam")).toHaveLength(0);
  });

  it("删除团队需二次确认；确认后调 deleteAgentTeam({teamId}) 并从列表移除", async () => {
    const { mock } = boot();
    renderPanel(mock.client, "?team=team-1");
    await screen.findByTestId("team-editor");
    fireEvent.click(screen.getByTestId("team-delete"));
    const box = await screen.findByTestId("team-delete-confirm-box");
    expect(box.textContent).toContain("研究组");
    fireEvent.click(screen.getByTestId("team-delete-confirm"));
    await waitFor(() =>
      expect(callsOf(mock, "teams", "deleteAgentTeam")).toEqual([{ teamId: "team-1" }])
    );
    await waitFor(() => expect(screen.queryByTestId("team-list-item-team-1")).toBeNull());
    await screen.findByTestId("team-teams-empty");
  });

  it("查看 preset 定义（agentPresets/read {agentPreset}）：展示只读 YAML；失败显示错误", async () => {
    const { mock } = boot();
    renderPanel(mock.client, "?team=team-1");
    await screen.findByTestId("team-editor");
    fireEvent.click(screen.getByTestId("team-member-preset-view-0"));
    await screen.findByTestId("team-preset-doc-content");
    expect(callsOf(mock, "agentPresets", "read")).toEqual([{ agentPreset: "mychat-work" }]);
    expect(screen.getByTestId("team-preset-doc-content").textContent).toContain(
      "# preset mychat-work"
    );

    mock.failNext("agentPresets", "read", "agent-preset/not-found", "Unknown agent preset");
    fireEvent.click(screen.getByTestId("team-member-preset-view-1"));
    await screen.findByTestId("team-preset-doc-error");
    expect(callsOf(mock, "agentPresets", "read")[1]).toEqual({ agentPreset: "chat" });
  });

  it("根会话下拉来自 session/list（过滤 subagent 会话）并写回 rootSessionId", async () => {
    const { mock } = boot({
      teams: new Map([["team-1", { ...TEAM_1, rootSessionId: null }]]),
    });
    renderPanel(mock.client, "?team=team-1");
    await screen.findByTestId("team-editor");
    await waitFor(() =>
      expect(screen.getByTestId("team-root-session").querySelectorAll("option").length).toBe(3)
    );
    const options = Array.from(
      screen.getByTestId("team-root-session").querySelectorAll("option")
    ).map((o) => o.getAttribute("value"));
    expect(options).toEqual(["", "sess-root-1", "sess-other"]);
    expect(callsOf(mock, "session", "list")).toEqual([{ _request: {} }]);
    fireEvent.change(screen.getByTestId("team-root-session"), { target: { value: "sess-other" } });
    fireEvent.click(screen.getByTestId("team-save"));
    await waitFor(() => expect(callsOf(mock, "teams", "putAgentTeam")).toHaveLength(1));
    const saved = callsOf(mock, "teams", "putAgentTeam")[0]?.["team"] as unknown as AgentTeam;
    expect(saved.rootSessionId).toBe("sess-other");
  });

  it("无成员团队：成员区显示空态；team 参数指向不存在的团队时显示空态（不崩）", async () => {
    const { mock } = boot({
      teams: new Map([
        ["team-empty", { ...TEAM_1, id: "team-empty", name: "空团队", members: [] }],
      ]),
    });
    renderPanel(mock.client, "?team=team-empty");
    await screen.findByTestId("team-editor");
    await screen.findByTestId("team-members-empty");
    expect(screen.queryByTestId("team-member-0")).toBeNull();
    cleanup();

    const second = boot();
    renderPanel(second.mock.client, "?team=no-such-team");
    await screen.findByTestId("team-editor-empty");
    expect(screen.queryByTestId("team-editor")).toBeNull();
  });

  it("旧团队数量提示：listLegacyTeams 非空时显示提示文案", async () => {
    const { mock } = boot();
    renderPanel(mock.client, "?team=team-1");
    await screen.findByTestId("team-editor");
    await waitFor(() => expect(screen.getByTestId("team-legacy-count").textContent).toContain("1"));
  });
});

describe("运行台：启动 / 停用 / 成员树 / 任务板", () => {
  it("未选团队时运行台显示选择团队的占位", async () => {
    const { mock } = boot();
    renderPanel(mock.client, "?tab=runtime");
    await screen.findByTestId("team-runtime-pick-team");
  });

  it("team 参数指向不存在的团队时运行台显示选择团队占位（不发 getTaskboard）", async () => {
    const { mock } = boot();
    renderPanel(mock.client, "?tab=runtime&team=ghost");
    await screen.findByTestId("team-runtime-pick-team");
    expect(callsOf(mock, "teams", "getTaskboard")).toHaveLength(0);
  });

  it("启动（已有根会话）：agentTeams/setEnabled{agentId,enabled:true} → session/prompt 发送渲染后的启动指令", async () => {
    const { mock, store } = boot();
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-runtime-header");
    await screen.findByTestId("team-member-node-sess-root-1");

    // 启动指令预览（模板占位符已渲染；停用成员不列出）。
    const preview = screen.getByTestId("team-launch-preview-text").textContent ?? "";
    expect(preview).toContain("你是「研究组」的根代理");
    expect(preview).toContain("研究员(mychat-work)");
    expect(preview).not.toContain("写手(chat)");

    fireEvent.change(screen.getByTestId("team-launch-goal"), { target: { value: "完成竞品调研" } });
    expect(screen.getByTestId("team-launch-preview-text").textContent).toContain(
      "目标：完成竞品调研"
    );

    fireEvent.click(screen.getByTestId("team-launch"));
    await screen.findByTestId("team-launch-notice");
    expect(callsOf(mock, "session", "create")).toHaveLength(0);
    expect(callsOf(mock, "agentTeams", "setEnabled")).toEqual([
      { agentId: "sess-root-1", enabled: true },
    ]);
    const prompts = callsOf(mock, "session", "prompt");
    expect(prompts).toHaveLength(1);
    const request = prompts[0]?.["request"] as JsonObject;
    expect(Object.keys(prompts[0] ?? {})).toEqual(["request"]);
    expect(request["sessionId"]).toBe("sess-root-1");
    expect(request["mode"]).toBe("queue");
    expect(String(request["requestId"])).toMatch(/^team-launch-/);
    const content = request["content"] as Array<{ type: string; text: string }>;
    expect(content[0]?.text).toContain("完成竞品调研");
    expect(content[0]?.text).toContain("研究员(mychat-work)");
    expect(store.enabled.get("sess-root-1")).toBe(true);
    // setEnabled 先于 prompt。
    const enableIdx = mock.calls.findIndex(
      (c) => c.ns === "agentTeams" && c.method === "setEnabled"
    );
    const promptIdx = mock.calls.findIndex((c) => c.ns === "session" && c.method === "prompt");
    expect(enableIdx).toBeGreaterThanOrEqual(0);
    expect(promptIdx).toBeGreaterThan(enableIdx);
  });

  it("启动（未绑定根会话）：session/create{request:{agentPreset}} → 保存 rootSessionId → setEnabled → prompt 到新会话", async () => {
    const { mock } = boot({
      teams: new Map([["team-1", { ...TEAM_1, rootSessionId: null }]]),
    });
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-runtime-no-root");
    fireEvent.click(screen.getByTestId("team-launch"));
    const notice = await screen.findByTestId("team-launch-notice");
    expect(notice.textContent).toContain("sess-new-1");

    expect(callsOf(mock, "session", "create")).toEqual([
      { request: { agentPreset: "mychat-work" } },
    ]);
    const put = callsOf(mock, "teams", "putAgentTeam")[0]?.["team"] as unknown as AgentTeam;
    expect(put.rootSessionId).toBe("sess-new-1");
    expect(callsOf(mock, "agentTeams", "setEnabled")).toEqual([
      { agentId: "sess-new-1", enabled: true },
    ]);
    const prompt = callsOf(mock, "session", "prompt")[0]?.["request"] as JsonObject;
    expect(prompt["sessionId"]).toBe("sess-new-1");
    await screen.findByTestId("team-root-session-label");
    expect(screen.getByTestId("team-root-session-label").textContent).toContain("sess-new-1");
  });

  it("启动失败（MISSING_CREDENTIAL）显示错误条并可跳转模型页", async () => {
    const { mock } = boot();
    mock.failNext("agentTeams", "setEnabled", "MISSING_CREDENTIAL", "no credential for route");
    const { navigate } = renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-launch");
    fireEvent.click(screen.getByTestId("team-launch"));
    const err = await screen.findByTestId("team-launch-error");
    expect(err.getAttribute("data-error-kind")).toBe("missing-credential");
    expect(callsOf(mock, "session", "prompt")).toHaveLength(0);
    fireEvent.click(within(err).getByTestId("team-error-go-models"));
    expect(navigate).toHaveBeenCalledWith("#/models");
  });

  it("停用团队模式：agentTeams/setEnabled{agentId,enabled:false} 并刷新任务板", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-enabled-state");
    await waitFor(() =>
      expect(screen.getByTestId("team-enabled-state").getAttribute("data-enabled")).toBe("true")
    );
    fireEvent.click(screen.getByTestId("team-stop"));
    await screen.findByTestId("team-launch-notice");
    expect(callsOf(mock, "agentTeams", "setEnabled")).toEqual([
      { agentId: "sess-root-1", enabled: false },
    ]);
    await waitFor(() =>
      expect(screen.getByTestId("team-enabled-state").getAttribute("data-enabled")).toBe("false")
    );
  });

  it("成员树：根 + spawn/fork 后代（层级/activity/mode）与诊断行，实时状态来自 session/state", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-member-tree");
    await screen.findByTestId("team-member-node-c-1");
    await waitFor(() =>
      expect(screen.getByTestId("team-member-node-sess-root-1").getAttribute("data-activity")).toBe(
        "running"
      )
    );
    const root = screen.getByTestId("team-member-node-sess-root-1");
    expect(root.getAttribute("data-kind")).toBe("root");
    expect(root.getAttribute("data-activity")).toBe("running");
    expect(root.textContent).toContain("根（Lead）");
    const child1 = screen.getByTestId("team-member-node-c-1");
    expect(child1.getAttribute("data-depth")).toBe("1");
    expect(child1.getAttribute("data-activity")).toBe("running");
    expect(child1.textContent).toContain("researcher");
    expect(child1.textContent).toContain("可续聊");
    const child2 = screen.getByTestId("team-member-node-c-2");
    expect(child2.getAttribute("data-depth")).toBe("2");
    expect(child2.getAttribute("data-activity")).toBe("inactive");
    expect(child2.textContent).toContain("一次性");
    expect(screen.getByTestId("team-member-count").textContent).toContain("2");

    // 诊断行（补一个诊断成员 → 重新拉取后出现）。
    store.states.set("c-1", {
      cursor: 9,
      active: false,
      running: false,
      queue: null,
      pendingInput: [],
    });
    fireEvent.click(screen.getByTestId("team-runtime-refresh"));
    await waitFor(() => expect(callsOf(mock, "teams", "getTaskboard").length).toBeGreaterThan(1));
  });

  it("任务板：渲染任务（状态/修订/就绪/负责人/阻塞/写入范围/警告）与动作按钮", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-task-task-1");
    const t1 = screen.getByTestId("team-task-task-1");
    expect(t1.textContent).toContain("调研竞品 A");
    expect(t1.textContent).toContain("待认领");
    expect(t1.textContent).toContain("修订 2");
    expect(t1.textContent).toContain("就绪");
    expect(t1.textContent).toContain("未分配");
    expect(t1.textContent).toContain("docs/research");
    expect(screen.getByTestId("task-action-task-1-claim")).toBeTruthy();
    expect(screen.getByTestId("task-action-task-1-edit")).toBeTruthy();

    const t2 = screen.getByTestId("team-task-task-2");
    expect(t2.textContent).toContain("进行中");
    expect(t2.textContent).toContain("负责人：researcher");
    expect(t2.textContent).toContain("前置：task-1");
    expect(t2.textContent).toContain("write scopes overlap with task-1");
    expect(screen.getByTestId("task-action-task-2-complete")).toBeTruthy();
    expect(screen.getByTestId("task-action-task-2-release")).toBeTruthy();
    expect(screen.queryByTestId("task-action-task-2-claim")).toBeNull();
    expect(screen.getByTestId("team-task-official-tools").textContent).toContain(
      "team_task_update"
    );
  });

  it("任务板流转（认领）：点 claim 把 team_task_update 精确指令经 session/prompt 发给根代理", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("task-action-task-1-claim");
    fireEvent.click(screen.getByTestId("task-action-task-1-claim"));
    const sent = await screen.findByTestId("team-task-sent-instruction");
    expect(sent.textContent).toBe(
      'team_task_update {"task_id":"task-1","expected_revision":2,"action":"claim"}'
    );
    const prompts = callsOf(mock, "session", "prompt");
    expect(prompts).toHaveLength(1);
    const request = prompts[0]?.["request"] as JsonObject;
    expect(request["sessionId"]).toBe("sess-root-1");
    const content = request["content"] as Array<{ text: string }>;
    expect(content[0]?.text).toBe(
      'team_task_update {"task_id":"task-1","expected_revision":2,"action":"claim"}'
    );
    expect(String(request["requestId"])).toMatch(/^team-task-/);
  });

  it("任务板流转（完成/重开/删除）与新建任务：生成对应 team_task_* 指令", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("task-action-task-2-complete");
    fireEvent.click(screen.getByTestId("task-action-task-2-complete"));
    await waitFor(() => expect(callsOf(mock, "session", "prompt")).toHaveLength(1));
    expect(
      (
        (callsOf(mock, "session", "prompt")[0]?.["request"] as JsonObject)["content"] as Array<{
          text: string;
        }>
      )[0]?.text
    ).toBe('team_task_update {"task_id":"task-2","expected_revision":1,"action":"complete"}');

    // 新建任务：空标题/说明被拦截；填好后发 team_task_create。
    fireEvent.click(screen.getByTestId("team-task-create-toggle"));
    fireEvent.click(screen.getByTestId("team-task-create-submit"));
    await screen.findByTestId("team-task-create-error");
    fireEvent.change(screen.getByTestId("team-task-create-subject"), {
      target: { value: "整理结论" },
    });
    fireEvent.change(screen.getByTestId("team-task-create-description"), {
      target: { value: "输出最终报告" },
    });
    fireEvent.change(screen.getByTestId("team-task-create-blocked-by"), {
      target: { value: "task-1, task-2" },
    });
    fireEvent.change(screen.getByTestId("team-task-create-write-scopes"), {
      target: { value: "docs/final" },
    });
    fireEvent.click(screen.getByTestId("team-task-create-submit"));
    await waitFor(() => expect(callsOf(mock, "session", "prompt")).toHaveLength(2));
    expect(
      (
        (callsOf(mock, "session", "prompt")[1]?.["request"] as JsonObject)["content"] as Array<{
          text: string;
        }>
      )[0]?.text
    ).toBe(
      'team_task_create {"subject":"整理结论","description":"输出最终报告","blocked_by":["task-1","task-2"],"write_scopes":["docs/final"]}'
    );
  });

  it("任务板流转（改标题 / 改派）：行内表单校验并发送 edit / reassign 指令", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("task-action-task-1-edit");
    fireEvent.click(screen.getByTestId("task-action-task-1-edit"));
    const input = await screen.findByTestId("task-pending-input-task-1");
    expect((input as HTMLInputElement).value).toBe("调研竞品 A");
    fireEvent.change(input, { target: { value: "调研竞品 A/B/C" } });
    fireEvent.click(screen.getByTestId("task-pending-confirm-task-1"));
    await waitFor(() => expect(callsOf(mock, "session", "prompt")).toHaveLength(1));
    expect(
      (
        (callsOf(mock, "session", "prompt")[0]?.["request"] as JsonObject)["content"] as Array<{
          text: string;
        }>
      )[0]?.text
    ).toBe(
      'team_task_update {"task_id":"task-1","expected_revision":2,"action":"edit","subject":"调研竞品 A/B/C"}'
    );

    fireEvent.click(screen.getByTestId("task-action-task-1-reassign"));
    fireEvent.click(await screen.findByTestId("task-pending-confirm-task-1"));
    await screen.findByTestId("task-pending-error-task-1");
    fireEvent.change(screen.getByTestId("task-pending-input-task-1"), {
      target: { value: "researcher" },
    });
    fireEvent.click(screen.getByTestId("task-pending-confirm-task-1"));
    await waitFor(() => expect(callsOf(mock, "session", "prompt")).toHaveLength(2));
    expect(
      (
        (callsOf(mock, "session", "prompt")[1]?.["request"] as JsonObject)["content"] as Array<{
          text: string;
        }>
      )[0]?.text
    ).toBe(
      'team_task_update {"task_id":"task-1","expected_revision":2,"action":"reassign","owner":"researcher"}'
    );
  });

  it("任务板不可用（冷会话 reason:'session-not-live'）与团队模式未启用时：显示原因 + 动作禁用", async () => {
    const board = {
      ...boardFor(seedStore(), "sess-root-1"),
      available: false,
      reason: "session-not-live",
      enabled: false,
      tasks: [],
      taskCount: 0,
      members: [],
    };
    const { mock } = boot({
      teams: new Map([["team-cold", { ...TEAM_1, id: "team-cold", rootSessionId: "sess-cold" }]]),
    });
    mock.handle("teams", "getTaskboard", () => j(board));
    renderPanel(mock.client, "?tab=runtime&team=team-cold");
    const unavailable = await screen.findByTestId("team-board-unavailable");
    expect(unavailable.textContent).toContain("根会话未在运行");
    expect(screen.getByTestId("team-task-disabled-hint")).toBeTruthy();
    await screen.findByTestId("team-task-empty");
  });

  it("任务指令发送失败（RATE_LIMIT）显示错误条与错误码", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("task-action-task-1-claim");
    mock.failNext("session", "prompt", "RATE_LIMIT", "too many requests");
    fireEvent.click(screen.getByTestId("task-action-task-1-claim"));
    const err = await screen.findByTestId("team-task-send-error");
    expect(err.getAttribute("data-error-kind")).toBe("rate-limit");
    expect(err.textContent).toContain("RATE_LIMIT");
  });
});

describe("运行台：消息轨迹 / inbox / 发送与中断 / 成员用量", () => {
  it("根成员轨迹：session/events 历史 + session/observeEvent 增量（ready → streaming，事件逐条追加）", async () => {
    const { mock, stream } = (() => {
      const built = boot();
      built.store.enabled.set("sess-root-1", true);
      return { mock: built.mock, stream: built.store.stream };
    })();
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-trajectory");
    await waitFor(() => expect(screen.getAllByTestId("trajectory-row")).toHaveLength(3));
    const rows = screen.getAllByTestId("trajectory-row");
    expect(rows.map((r) => r.getAttribute("data-kind"))).toEqual([
      "user",
      "assistant",
      "tool-call",
    ]);
    expect(rows[0]?.textContent).toContain("开始调研");
    expect(rows[2]?.getAttribute("data-tool")).toBe("team_task_create");
    expect(callsOf(mock, "session", "events")[0]).toEqual({
      request: { address: { kind: "session", sessionId: "sess-root-1" }, maxMessages: 100 },
    });
    expect(mock.streamCalls[0]).toMatchObject({
      ns: "session",
      method: "observeEvent",
      args: { request: { address: { kind: "session", sessionId: "sess-root-1" } } },
    });

    // ready 帧后进入 streaming。
    await waitFor(() =>
      expect(screen.getByTestId("team-trajectory-stream").getAttribute("data-state")).toBe(
        "streaming"
      )
    );

    // 增量事件：一条 assistant 文本 + 一条 team/task 事件 → 行数 3 → 5（不重拉历史）。
    stream.push({
      type: "event",
      event: {
        type: "assistant/message",
        seq: 3,
        time: 1300,
        data: {
          turn: 1,
          step: 2,
          message: { role: "assistant", content: [{ type: "text", text: "任务已创建" }] },
        },
      },
    });
    stream.push({
      type: "event",
      event: {
        type: "team/task",
        seq: 4,
        time: 1400,
        data: { task: { id: "task-9", status: "pending", revision: 1, subject: "新任务" } },
      },
    });
    await waitFor(() => expect(screen.getAllByTestId("trajectory-row")).toHaveLength(5));
    const after = screen.getAllByTestId("trajectory-row");
    expect(after[3]?.textContent).toContain("任务已创建");
    expect(after[4]?.textContent).toContain("team/task task-9 → pending");
    // 同一事件重复推送不产生重复行。
    stream.push({
      type: "event",
      event: {
        type: "team/task",
        seq: 4,
        time: 1400,
        data: { task: { id: "task-9", status: "pending", revision: 1, subject: "新任务" } },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getAllByTestId("trajectory-row")).toHaveLength(5);
    expect(callsOf(mock, "session", "events")).toHaveLength(1);
  });

  it("根成员：显示成员用量（session/projections tokenUsage / contextPressure），根会话不显示 subagents 收件箱发送区", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-member-usage");
    await waitFor(() =>
      expect(screen.getByTestId("team-member-usage").textContent).toContain("1.0k")
    );
    expect(callsOf(mock, "session", "projections")).toEqual([
      { request: { sessionId: "sess-root-1" } },
    ]);
    expect(screen.getByTestId("team-member-pressure").textContent).toContain("3.2k");
    expect(screen.getByTestId("team-member-pressure").textContent).toContain("128k");
    expect(screen.getByTestId("team-trajectory-root-hint")).toBeTruthy();
    expect(screen.queryByTestId("team-trajectory-send")).toBeNull();
    expect(screen.getByTestId("team-inbox-empty")).toBeTruthy();
  });

  it("切换到子代理成员：地址用 subagent{parentSessionId,childSessionId,mode}；inbox 队列 + pendingInput 展示", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-member-select-c-1");
    fireEvent.click(screen.getByTestId("team-member-select-c-1"));
    await screen.findByTestId("team-trajectory");
    await waitFor(() =>
      expect(screen.getByTestId("team-trajectory-member").textContent).toBe("c-1")
    );
    const eventsCall = callsOf(mock, "session", "events").at(-1);
    expect(eventsCall).toEqual({
      request: {
        address: {
          kind: "subagent",
          parentSessionId: "sess-root-1",
          childSessionId: "c-1",
          mode: "continuable",
        },
        maxMessages: 100,
      },
    });
    expect(mock.streamCalls.at(-1)?.args).toEqual({
      request: {
        address: {
          kind: "subagent",
          parentSessionId: "sess-root-1",
          childSessionId: "c-1",
          mode: "continuable",
        },
      },
    });
    // 历史 1 行 + hasMore 提示。
    await waitFor(() => expect(screen.getAllByTestId("trajectory-row")).toHaveLength(1));
    expect(screen.getByTestId("team-trajectory-has-more")).toBeTruthy();
    // inbox 队列与 pendingInput。
    const inboxItem = await screen.findByTestId("team-inbox-item");
    expect(inboxItem.textContent).toContain("等根代理下一步");
    expect(screen.getByTestId("team-pending-input").textContent).toContain("approval");
    expect(screen.getByTestId("team-trajectory-state").getAttribute("data-running")).toBe("true");
  });

  it("向子代理成员发送消息（subagents/prompt {request}，delivery 可选）并显示回执", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-member-select-c-1");
    fireEvent.click(screen.getByTestId("team-member-select-c-1"));
    const textarea = await screen.findByTestId("team-trajectory-message");
    fireEvent.change(textarea, { target: { value: "请补充数据来源" } });
    fireEvent.change(screen.getByTestId("team-trajectory-delivery"), {
      target: { value: "steer" },
    });
    expect((screen.getByTestId("team-trajectory-send") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("team-trajectory-send"));
    const notice = await screen.findByTestId("team-trajectory-notice");
    expect(notice.textContent).toContain("msg-1");
    const calls = callsOf(mock, "subagents", "prompt");
    expect(calls).toHaveLength(1);
    const request = calls[0]?.["request"] as JsonObject;
    expect(request).toMatchObject({
      childSessionId: "c-1",
      delivery: "steer",
      content: [{ type: "text", text: "请补充数据来源" }],
    });
    expect(String(request["requestId"])).toMatch(/^team-msg-/);
    expect((textarea as HTMLTextAreaElement).value).toBe("");
  });

  it("中断子代理成员（subagents/interruptByUser {childSessionId}）并显示回执", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-member-select-c-1");
    fireEvent.click(screen.getByTestId("team-member-select-c-1"));
    await screen.findByTestId("team-trajectory-interrupt");
    fireEvent.click(screen.getByTestId("team-trajectory-interrupt"));
    await screen.findByTestId("team-trajectory-notice");
    expect(callsOf(mock, "subagents", "interruptByUser")).toEqual([{ childSessionId: "c-1" }]);
    expect(store.interrupted).toEqual(["c-1"]);
  });

  it("切换成员模型（subagents/selectModelByUser {request:{childSessionId,provider,model}}）：空值校验 + 成功回执", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-member-select-c-1");
    fireEvent.click(screen.getByTestId("team-member-select-c-1"));
    await screen.findByTestId("team-member-model-apply");
    // 空值校验：不发请求。
    fireEvent.click(screen.getByTestId("team-member-model-apply"));
    await screen.findByTestId("team-member-model-error");
    expect(callsOf(mock, "subagents", "selectModelByUser")).toHaveLength(0);

    fireEvent.change(screen.getByTestId("team-member-model-provider"), {
      target: { value: "deepseek-official" },
    });
    fireEvent.change(screen.getByTestId("team-member-model-id"), {
      target: { value: "deepseek-chat" },
    });
    fireEvent.click(screen.getByTestId("team-member-model-apply"));
    const notice = await screen.findByTestId("team-trajectory-notice");
    expect(notice.textContent).toContain("deepseek-official/deepseek-chat");
    expect(callsOf(mock, "subagents", "selectModelByUser")).toEqual([
      {
        request: {
          childSessionId: "c-1",
          provider: "deepseek-official",
          model: "deepseek-chat",
        },
      },
    ]);
  });

  it("发送到成员 inbox 失败（NO_MODEL）显示错误条 + 去模型页 CTA", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    const { navigate } = renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-member-select-c-1");
    fireEvent.click(screen.getByTestId("team-member-select-c-1"));
    fireEvent.change(await screen.findByTestId("team-trajectory-message"), {
      target: { value: "hi" },
    });
    mock.failNext("subagents", "prompt", "NO_MODEL", "no model");
    fireEvent.click(screen.getByTestId("team-trajectory-send"));
    const err = await screen.findByTestId("team-trajectory-send-error");
    expect(err.getAttribute("data-error-kind")).toBe("no-model");
    fireEvent.click(within(err).getByTestId("team-error-go-models"));
    expect(navigate).toHaveBeenCalledWith("#/models");
  });

  it("会话日志读取失败显示错误条，可重试重拉", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    mock.failNext("session", "events", "gateway/internal", "log read failed");
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    const err = await screen.findByTestId("team-trajectory-error");
    expect(err.textContent).toContain("gateway/internal");
    fireEvent.click(within(err).getByTestId("team-error-retry"));
    await waitFor(() => expect(screen.getAllByTestId("trajectory-row")).toHaveLength(3));
    expect(callsOf(mock, "session", "events")).toHaveLength(2);
  });
});

describe("预算与用量（tokenMeter 聚合）", () => {
  it("团队会话汇总：只统计根 + 成员会话；展示上限/已用/剩余/缓存命中与明细表", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-usage-metrics");
    await waitFor(() =>
      expect(screen.getByTestId("team-usage-spent").textContent).toContain(
        logic.formatTokenCount(5900)
      )
    );
    expect(callsOf(mock, "presets", "usage")).toEqual([{}]);
    expect(screen.getByTestId("team-usage-budget").textContent).toContain("50k");
    expect(screen.getByTestId("team-usage-remaining").textContent).toContain(
      logic.formatTokenCount(44100)
    );
    expect(screen.getByTestId("team-usage-sessions").textContent).toContain("2");
    expect(screen.getByTestId("team-usage-cache-hit").textContent).toContain("73%");
    expect(screen.getByTestId("team-usage-table")).toBeTruthy();
    expect(screen.queryByTestId("team-usage-row-sess-other")).toBeNull();
    expect(screen.getByTestId("team-usage-row-sess-root-1")).toBeTruthy();
    expect(screen.queryByTestId("team-usage-over-budget")).toBeNull();
  });

  it("超出预算上限时显示 overBudget 标记", async () => {
    const { mock, store } = boot({
      teams: new Map([
        [
          "team-1",
          {
            ...TEAM_1,
            budget: { maxTokens: 1000, maxTurns: null, maxCostUsd: null },
            members: [
              {
                ...firstMember,
                budget: { maxTokens: 1000, maxTurns: null, maxCostUsd: null },
              },
            ],
          },
        ],
      ]),
    });
    store.enabled.set("sess-root-1", true);
    mock.handle("teams", "getTaskboard", () =>
      j({
        ...boardFor(store, "sess-root-1"),
        budget: {
          team: { maxTokens: 1000, maxTurns: null, maxCostUsd: null },
          members: { maxTokens: 1000, maxTurns: null, maxCostUsd: null },
          total: { maxTokens: 1000, maxTurns: null, maxCostUsd: null },
        },
      })
    );
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-usage-metrics");
    const over = await screen.findByTestId("team-usage-over-budget");
    expect(over.textContent).toContain("超出预算");
    expect(screen.getByTestId("team-usage-bar").getAttribute("data-over")).toBe("true");
    expect(screen.getByTestId("team-usage-remaining").textContent).toContain("0");
  });

  it("用量加载失败显示错误态；重试后恢复", async () => {
    const { mock, store } = boot();
    store.enabled.set("sess-root-1", true);
    mock.failNext("presets", "usage", "kernel/timeout", "timed out");
    renderPanel(mock.client, "?tab=runtime&team=team-1");
    await screen.findByTestId("team-usage-error");
    expect(screen.getByTestId("team-usage-error").textContent).toContain("kernel/timeout");
    fireEvent.click(screen.getByTestId("team-usage-retry"));
    await screen.findByTestId("team-usage-metrics");
  });
});

describe("旧团队页（迁移数据只读展示）", () => {
  it("列出 mychat_teams 迁移来的旧团队；选中后展示经理 / 子智能体（含预算/技能/MCP 工具）与消息记录", async () => {
    const { mock } = boot();
    renderPanel(mock.client, "?tab=legacy");
    await screen.findByTestId("team-legacy-list");
    expect(screen.getByTestId("team-legacy-select-hint")).toBeTruthy();
    fireEvent.click(screen.getByTestId("team-legacy-item-legacy-1"));
    await screen.findByTestId("team-legacy-detail");
    expect(callsOf(mock, "teams", "getLegacyTeam")).toEqual([{ teamId: "legacy-1" }]);
    expect(callsOf(mock, "teams", "listLegacyMessages")).toEqual([{ teamId: "legacy-1" }]);
    const manager = screen.getByTestId("team-legacy-manager");
    expect(manager.textContent).toContain("你是经理");
    expect(manager.textContent).toContain("0.7");
    const worker = screen.getByTestId("team-legacy-worker-w1");
    expect(worker.textContent).toContain("研究员");
    expect(worker.textContent).toContain("tokens 100");
    expect(worker.textContent).toContain("写作");
    expect(worker.textContent).toContain("search/web");
    expect(worker.textContent).toContain("常驻");
    const messages = screen.getAllByTestId("team-legacy-message");
    expect(messages).toHaveLength(2);
    expect(messages[0]?.textContent).toContain("第一条");
    expect(messages[1]?.textContent).toContain("第二条");
    // 面板不提供任何写操作（只读）。
    expect(screen.queryByTestId("team-legacy-save")).toBeNull();
  });

  it("没有旧团队时显示空态；旧团队列表加载失败可重试", async () => {
    const { mock } = boot({ legacyTeams: [] });
    renderPanel(mock.client, "?tab=legacy");
    await screen.findByTestId("team-legacy-empty");
    cleanup();

    const second = boot();
    second.mock.failNext("teams", "listLegacyTeams", "kernel/starting", "kernel is starting");
    renderPanel(second.mock.client, "?tab=legacy");
    const err = await screen.findByTestId("team-legacy-error");
    expect(err.textContent).toContain("kernel/starting");
    fireEvent.click(screen.getByTestId("team-legacy-retry"));
    await screen.findByTestId("team-legacy-list");
  });
});
