// @vitest-environment jsdom
// panels/roleplay/RoleplayPanel.test.tsx — 角色扮演面板组件测试（W8-B）：
// 三态/降级、迁移会话打开与续一轮、swipe 变体、译文、摘要折叠、群聊发言者、
// 选卡/新建/删除会话、上下文查看器、世界书激活预览、记忆面板、Persona、错误码 UI。
// kernel/host 均为 src/test 的 createMockKernel / createMockHost（内存 fake；不发真网络、不写真磁盘）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { JsonObject, JsonValue } from "@/kernel/types";
import { deferred } from "@/test/helpers";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import RoleplayPanel from "./index";
import { isRecord } from "./logic";
import {
  assistantMessageEvent,
  cardFixture,
  conversationFixture,
  createRoleplayBackend,
  eventRecord,
  lorebookFixture,
  metaEvent,
  migratedTavernLog,
  personaFixture,
  userMessageEvent,
  type EventPageFixture,
  type RoleplayBackend,
  type RoleplayBackendOptions,
} from "./testFixtures";

afterEach(cleanup);

const panelEvents: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

const CARDS = [
  cardFixture("c1", "艾莉丝", { first_mes: "你好，{{user}}，我是{{char}}。" }),
  cardFixture("c2", "鲍勃", { first_mes: "我是{{char}}。" }),
];

const MIGRATED = conversationFixture("mc-tavern-old-1", {
  id: "old-1",
  character_id: "c1",
  character_name: "艾莉丝",
  title: "旧酒馆会话",
});

const MIGRATED_EVENTS: Record<string, EventPageFixture> = {
  "mc-tavern-old-1": { records: migratedTavernLog() },
};

function renderPanel(
  backend: RoleplayBackend,
  opts: { params?: string; locale?: "zh-CN" | "en" } = {}
): { navigate: ReturnType<typeof vi.fn> } {
  const navigate = vi.fn();
  const i18n: PanelI18n =
    opts.locale === "en" ? { locale: "en", t: (key) => key } : passthroughI18n;
  const props: PanelProps = {
    panelId: "roleplay",
    params: new URLSearchParams(opts.params ?? ""),
    navigate,
    host: backend.host.host,
    kernel: backend.mk.client,
    i18n,
    events: panelEvents,
  };
  render(<RoleplayPanel {...props} />);
  return { navigate };
}

function mount(
  options: RoleplayBackendOptions = {},
  opts: {
    params?: string;
    locale?: "zh-CN" | "en";
    prepare?: (backend: RoleplayBackend) => void;
  } = {}
): { backend: RoleplayBackend; navigate: ReturnType<typeof vi.fn> } {
  const backend = createRoleplayBackend(options);
  opts.prepare?.(backend);
  const { navigate } = renderPanel(backend, opts);
  return { backend, navigate };
}

async function waitReady(): Promise<void> {
  await screen.findByTestId("rp-sidebar");
}

function inputValue(testId: string): string {
  const el = screen.getByTestId(testId);
  if (el instanceof HTMLTextAreaElement) return el.value;
  if (el instanceof HTMLInputElement) return el.value;
  throw new Error(`${testId} is not an input`);
}

function callRequest(call: JsonObject): Record<string, unknown> {
  const req = call["request"];
  if (!isRecord(req)) throw new Error("call has no request object");
  return req;
}

describe("三态 / 降级", () => {
  it("内核未就绪显示占位不崩；就绪后自动加载", async () => {
    const backend = createRoleplayBackend({
      kernelState: "starting",
      conversations: [MIGRATED],
      cards: CARDS,
      events: MIGRATED_EVENTS,
    });
    renderPanel(backend);
    const gate = await screen.findByTestId("rp-kernel-unavailable");
    expect(gate.getAttribute("data-state")).toBe("connecting");
    expect(screen.queryByTestId("rp-sidebar")).toBeNull();
    expect(backend.mk.calls).toHaveLength(0);

    act(() => {
      backend.mk.setState("ready");
    });
    await waitReady();
    expect(await screen.findByTestId("rp-message-u1")).toBeTruthy();
  });

  it("加载中显示 loading 态；完成后进入主界面", async () => {
    const backend = createRoleplayBackend({ cards: CARDS, events: MIGRATED_EVENTS });
    const gate = deferred<JsonValue>();
    backend.mk.handle("chat", "tavern.listConversations", () => gate.promise);
    renderPanel(backend);
    expect(await screen.findByTestId("rp-loading")).toBeTruthy();
    await act(async () => {
      gate.resolve([MIGRATED] as unknown as JsonValue);
    });
    await waitReady();
    expect(await screen.findByTestId("rp-conv-mc-tavern-old-1")).toBeTruthy();
  });

  it("加载失败（SCHEMA_TOO_NEW）→ 错误态 + 重试恢复", async () => {
    const backend = createRoleplayBackend({
      conversations: [MIGRATED],
      cards: CARDS,
      events: MIGRATED_EVENTS,
    });
    backend.mk.failNext(
      "chat",
      "tavern.listConversations",
      "chat/storage-unavailable",
      "domain could not be opened (tavern): stored version 2 is not accepted by version 1"
    );
    renderPanel(backend);
    const err = await screen.findByTestId("rp-load-error");
    expect(err.getAttribute("data-error-kind")).toBe("SCHEMA_TOO_NEW");
    expect(err.textContent).toContain("SCHEMA_TOO_NEW");
    expect(err.textContent).toContain("stored version 2");

    fireEvent.click(screen.getByTestId("rp-load-retry"));
    await waitReady();
    expect(await screen.findByTestId("rp-conv-mc-tavern-old-1")).toBeTruthy();
  });

  it("没有任何会话时显示空态欢迎与「新对话」入口", async () => {
    const { backend } = mount({ cards: CARDS });
    await waitReady();
    expect(await screen.findByTestId("rp-welcome")).toBeTruthy();
    expect(screen.getByTestId("rp-conv-empty").textContent).toContain("还没有角色扮演会话");
    expect(
      backend.mk.calls.some((c) => c.ns === "chat" && c.method === "tavern.listConversations")
    ).toBe(true);
  });
});

describe("侧栏：分组 / 搜索 / 深链", () => {
  it("按角色分组、群聊单列；搜索过滤与无匹配提示", async () => {
    const groupConv = conversationFixture("mc-tavern-g", {
      character_id: "c1",
      character_name: "艾莉丝、鲍勃",
      groupCharIds: ["c1", "c2"],
      updated_at: "2025-05-01T00:00:00.000Z",
    });
    const convB = conversationFixture("mc-tavern-b", {
      character_id: "c2",
      character_name: "鲍勃",
      title: "城堡探险",
      updated_at: "2025-04-01T00:00:00.000Z",
    });
    const convA = conversationFixture("mc-tavern-a", {
      character_id: "c1",
      character_name: "艾莉丝",
      title: "森林之旅",
      updated_at: "2025-03-01T00:00:00.000Z",
    });
    mount({
      cards: CARDS,
      conversations: [convA, convB, groupConv],
      events: {
        "mc-tavern-g": { records: [] },
        "mc-tavern-b": { records: [] },
        "mc-tavern-a": { records: [] },
      },
    });
    await waitReady();
    expect(screen.getByTestId("rp-group-char:c1")).toBeTruthy();
    expect(screen.getByTestId("rp-group-char:c2")).toBeTruthy();
    expect(
      within(screen.getByTestId("rp-group-group:mc-tavern-g")).getByRole("heading", {
        name: "艾莉丝、鲍勃",
      })
    ).toBeTruthy();
    expect(screen.getByTestId("rp-conv-mc-tavern-g").textContent).toContain("群聊 · 2 人");

    const search = screen.getByTestId("rp-conv-search");
    fireEvent.change(search, { target: { value: "城堡" } });
    expect(screen.queryByTestId("rp-conv-mc-tavern-a")).toBeNull();
    expect(screen.getByTestId("rp-conv-mc-tavern-b")).toBeTruthy();
    fireEvent.change(search, { target: { value: "不存在" } });
    expect(screen.getByTestId("rp-conv-empty").textContent).toContain("没有匹配的会话");
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByTestId("rp-conv-mc-tavern-a")).toBeTruthy();
  });

  it("?session= 深链直接打开指定会话", async () => {
    const other = conversationFixture("mc-tavern-other", {
      character_id: "c2",
      character_name: "鲍勃",
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    mount(
      {
        cards: CARDS,
        conversations: [other, MIGRATED],
        events: { ...MIGRATED_EVENTS, "mc-tavern-other": { records: [] } },
      },
      { params: "session=mc-tavern-old-1" }
    );
    await waitReady();
    await waitFor(() => {
      expect(screen.getByTestId("rp-tavern-view").getAttribute("data-session")).toBe(
        "mc-tavern-old-1"
      );
    });
  });

  it("英文 locale 使用分片 en 文案", async () => {
    mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS }, { locale: "en" });
    await waitReady();
    expect(screen.getByTestId("rp-new-chat").textContent).toBe("New chat");
  });
});

describe("迁移会话：打开历史 + 续一轮", () => {
  it("打开 mc-tavern-* 会话：session/events 读历史，还原消息/角色头/变体/译文", async () => {
    const { backend } = mount({
      cards: CARDS,
      conversations: [MIGRATED],
      events: MIGRATED_EVENTS,
    });
    await waitReady();
    const userRow = await screen.findByTestId("rp-message-u1");
    expect(within(userRow).getByTestId("rp-content-u1").textContent).toBe("你好");
    expect(within(userRow).getByTestId("rp-speaker-u1").textContent).toBe("你");
    const assistantRow = screen.getByTestId("rp-message-a1");
    expect(within(assistantRow).getByTestId("rp-content-a1").textContent).toBe("欢迎来到酒馆");
    expect(within(assistantRow).getByTestId("rp-speaker-a1").textContent).toBe("艾莉丝");
    expect(screen.getByTestId("rp-variant-index-a1").textContent).toBe("1/2");
    expect(screen.getByTestId("rp-translation-a1").textContent).toContain("Welcome to the tavern");
    expect(screen.getByTestId("rp-character-name").textContent).toBe("艾莉丝");

    expect(backend.callsOf("session", "events")).toEqual([
      { request: { address: { kind: "session", sessionId: "mc-tavern-old-1" }, maxMessages: 200 } },
    ]);
    expect(backend.mk.streamCalls).toContainEqual({
      ns: "session",
      method: "observeEvent",
      args: { request: { address: { kind: "session", sessionId: "mc-tavern-old-1" } } },
    });
  });

  it("发送走 session/prompt（preset 会话）→ session/wait 轮询拿到新回合消息", async () => {
    const { backend } = mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS });
    await waitReady();
    await screen.findByTestId("rp-message-a1");

    backend.waitQueue.push({
      reason: "idle",
      state: { cursor: 9 },
      output: {
        records: [
          userMessageEvent(8, "u2", "继续探索"),
          assistantMessageEvent(9, "a2", "森林深处有光"),
          metaEvent(10, { messageId: "a2" }),
        ],
        truncated: false,
      },
    });

    fireEvent.change(screen.getByTestId("rp-input"), { target: { value: "继续探索" } });
    fireEvent.click(screen.getByTestId("rp-send"));

    await waitFor(() => expect(backend.callsOf("session", "prompt")).toHaveLength(1));
    const promptCall = backend.callsOf("session", "prompt")[0];
    if (promptCall === undefined) throw new Error("no prompt call");
    const request = callRequest(promptCall);
    expect(typeof request["requestId"]).toBe("string");
    expect(String(request["requestId"]).startsWith("rp-")).toBe(true);
    expect(request["sessionId"]).toBe("mc-tavern-old-1");
    expect(request["mode"]).toBe("queue");
    expect(request["content"]).toEqual([{ type: "text", text: "继续探索" }]);

    const newAssistant = await screen.findByTestId("rp-message-a2");
    expect(within(newAssistant).getByTestId("rp-content-a2").textContent).toBe("森林深处有光");
    expect(screen.getByTestId("rp-content-u2").textContent).toBe("继续探索");

    expect(backend.callsOf("session", "wait")).toEqual([
      { request: { sessionId: "mc-tavern-old-1", timeoutMs: 5000, afterSeq: 6, maxMessages: 100 } },
    ]);
    await waitFor(() => expect(screen.queryByTestId("rp-typing")).toBeNull());
    expect(inputValue("rp-input")).toBe("");
  });

  it("observeEvent 流实时增量追加 assistant 消息（含 message-meta 变体）", async () => {
    mount(
      { cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS },
      {
        prepare: (backend) => {
          backend.mk.setStream("session", "observeEvent", [
            { type: "ready" },
            {
              type: "event",
              event: {
                type: "assistant/message",
                seq: 30,
                time: 1,
                data: {
                  turn: 2,
                  step: 1,
                  message: {
                    id: "a-live",
                    role: "assistant",
                    content: [{ type: "text", text: "实时回复" }],
                  },
                  stream: [],
                },
              },
            },
            {
              type: "event",
              event: {
                type: "mychat/message-meta",
                seq: 31,
                time: 1,
                data: {
                  v: 1,
                  kind: "tavern",
                  messageId: "a-live",
                  variants: ["实时A", "实时B"],
                  variantIndex: 1,
                },
                ignorable: true,
              },
            },
          ]);
        },
      }
    );
    const row = await screen.findByTestId("rp-message-a-live");
    expect(within(row).getByTestId("rp-content-a-live").textContent).toBe("实时B");
    expect(screen.getByTestId("rp-variant-index-a-live").textContent).toBe("2/2");
  });

  it("Enter 发送、Shift+Enter 不发送；空输入禁用发送按钮", async () => {
    const { backend } = mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    const send = screen.getByTestId("rp-send");
    expect((send as HTMLButtonElement).disabled).toBe(true);

    const input = screen.getByTestId("rp-input");
    fireEvent.change(input, { target: { value: "回车发送" } });
    expect((send as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(backend.callsOf("session", "prompt")).toHaveLength(0);
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(backend.callsOf("session", "prompt")).toHaveLength(1));
    expect(callRequest(backend.callsOf("session", "prompt")[0] ?? {})["content"]).toEqual([
      { type: "text", text: "回车发送" },
    ]);
  });

  it("生成中显示停止按钮；点击取消走 session/cancel", async () => {
    const { backend } = mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    const hold = deferred<JsonValue>();
    backend.mk.handle("session", "wait", () => hold.promise);

    fireEvent.change(screen.getByTestId("rp-input"), { target: { value: "慢慢说" } });
    fireEvent.click(screen.getByTestId("rp-send"));
    const cancel = await screen.findByTestId("rp-cancel");
    expect(screen.queryByTestId("rp-send")).toBeNull();

    fireEvent.click(cancel);
    await waitFor(() =>
      expect(backend.callsOf("session", "cancel")).toEqual([
        { request: { sessionId: "mc-tavern-old-1" } },
      ])
    );
    expect(await screen.findByTestId("rp-send")).toBeTruthy();
    expect(screen.queryByTestId("rp-cancel")).toBeNull();
  });

  it("历史加载失败（session/not-found）显示「会话不存在」并可重试", async () => {
    const { backend } = mount(
      { cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS },
      {
        prepare: (b) => {
          b.mk.failNext(
            "session",
            "events",
            "session/not-found",
            'session "mc-tavern-old-1" not found'
          );
        },
      }
    );
    await waitReady();
    const err = await screen.findByTestId("rp-history-error");
    expect(err.getAttribute("data-error-kind")).toBe("sessionMissing");
    expect(err.textContent).toContain("会话不存在");
    expect(err.textContent).toContain("session/not-found");
    expect(screen.queryByTestId("rp-messages")).toBeNull();

    fireEvent.click(screen.getByTestId("rp-history-retry"));
    expect(await screen.findByTestId("rp-message-u1")).toBeTruthy();
    expect(backend.callsOf("session", "events")).toHaveLength(2);
  });

  it("角色卡缺失：角色头给出提示但不阻断发送", async () => {
    const orphan = conversationFixture("mc-tavern-orphan", {
      character_id: "ghost-card",
      character_name: "",
      title: "孤儿会话",
    });
    const { backend } = mount({
      cards: CARDS,
      conversations: [orphan],
      events: { "mc-tavern-orphan": { records: [] } },
    });
    await waitReady();
    expect(screen.getByTestId("rp-card-missing").textContent).toContain("ghost-card");
    fireEvent.change(screen.getByTestId("rp-input"), { target: { value: "还在吗" } });
    fireEvent.click(screen.getByTestId("rp-send"));
    await waitFor(() => expect(backend.callsOf("session", "prompt")).toHaveLength(1));
  });
});

describe("错误码 UI（发送 / 记录写入）", () => {
  async function sendWithFailure(code: string, message: string): Promise<HTMLElement> {
    const { backend } = mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    backend.mk.failNext("session", "prompt", code, message);
    fireEvent.change(screen.getByTestId("rp-input"), { target: { value: "再来一句" } });
    fireEvent.click(screen.getByTestId("rp-send"));
    const banner = await screen.findByTestId("rp-send-error");
    expect(inputValue("rp-input")).toBe("再来一句");
    return banner;
  }

  it("MISSING_CREDENTIAL", async () => {
    const banner = await sendWithFailure("MISSING_CREDENTIAL", "No API key configured");
    expect(banner.getAttribute("data-error-kind")).toBe("MISSING_CREDENTIAL");
    expect(banner.textContent).toContain("缺少凭据（MISSING_CREDENTIAL）");
    expect(banner.textContent).toContain("No API key configured");
  });

  it("NO_MODEL", async () => {
    const banner = await sendWithFailure("NO_MODEL", "no default model selected");
    expect(banner.getAttribute("data-error-kind")).toBe("NO_MODEL");
    expect(banner.textContent).toContain("未配置默认模型（NO_MODEL）");
  });

  it("RATE_LIMIT（经消息启发识别）", async () => {
    const banner = await sendWithFailure("gateway/internal", "rate limit exceeded (429)");
    expect(banner.getAttribute("data-error-kind")).toBe("RATE_LIMIT");
    expect(banner.textContent).toContain("请求过于频繁（RATE_LIMIT）");
  });

  it("SCHEMA_TOO_NEW（记录写入失败 → 操作错误横幅）", async () => {
    const { backend } = mount({
      cards: CARDS,
      conversations: [MIGRATED],
      events: MIGRATED_EVENTS,
      personas: [personaFixture("p1", "旅人")],
    });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    backend.mk.failNext(
      "chat",
      "tavern.patchConversation",
      "chat/storage-unavailable",
      "domain could not be opened (tavern): stored version 3 is not accepted by version 1"
    );
    fireEvent.change(screen.getByTestId("rp-persona-select"), { target: { value: "p1" } });
    const banner = await screen.findByTestId("rp-action-error");
    expect(banner.textContent).toContain("SCHEMA_TOO_NEW");
    expect(banner.textContent).toContain("stored version 3");
    fireEvent.click(screen.getByTestId("rp-action-error-dismiss"));
    expect(screen.queryByTestId("rp-action-error")).toBeNull();
  });
});

describe("消息列表：swipe 变体 / 译文 / 摘要折叠", () => {
  it("swipe ◀/▶ 切换变体：写回 messageMeta 并更新展示", async () => {
    const { backend } = mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS });
    await waitReady();
    await screen.findByTestId("rp-message-a1");

    expect((screen.getByTestId("rp-swipe-prev-a1") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("rp-swipe-next-a1"));
    await waitFor(() => expect(screen.getByTestId("rp-content-a1").textContent).toBe("另一种开场"));
    expect(screen.getByTestId("rp-variant-index-a1").textContent).toBe("2/2");
    expect((screen.getByTestId("rp-swipe-next-a1") as HTMLButtonElement).disabled).toBe(true);

    const patches = backend.patchesOf("mc-tavern-old-1");
    const last = patches[patches.length - 1];
    if (last === undefined) throw new Error("no patch recorded");
    expect(last["messageMeta"]).toEqual({
      a1: {
        variants: ["欢迎来到酒馆", "另一种开场"],
        variantIndex: 1,
        translation: "Welcome to the tavern",
      },
    });

    fireEvent.click(screen.getByTestId("rp-swipe-prev-a1"));
    await waitFor(() =>
      expect(screen.getByTestId("rp-content-a1").textContent).toBe("欢迎来到酒馆")
    );
  });

  it("新建变体：编辑器预填当前正文，保存后追加为新版本并选中", async () => {
    const { backend } = mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS });
    await waitReady();
    await screen.findByTestId("rp-message-a1");

    fireEvent.click(screen.getByTestId("rp-variant-add-a1"));
    const editor = await screen.findByTestId("rp-variant-editor-a1");
    expect(within(editor).getByTestId("rp-variant-input-a1")).toBeTruthy();
    expect(inputValue("rp-variant-input-a1")).toBe("欢迎来到酒馆");
    fireEvent.change(screen.getByTestId("rp-variant-input-a1"), { target: { value: "第三版" } });
    fireEvent.click(screen.getByTestId("rp-variant-save-a1"));

    await waitFor(() => expect(screen.getByTestId("rp-content-a1").textContent).toBe("第三版"));
    expect(screen.getByTestId("rp-variant-index-a1").textContent).toBe("3/3");
    expect(screen.queryByTestId("rp-variant-editor-a1")).toBeNull();
    const last = backend.patchesOf("mc-tavern-old-1").at(-1);
    expect(last?.["messageMeta"]).toMatchObject({
      a1: { variants: ["欢迎来到酒馆", "另一种开场", "第三版"], variantIndex: 2 },
    });
  });

  it("删除当前版本：至少保留 1 版；单版本消息禁用删除", async () => {
    const { backend } = mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    fireEvent.click(screen.getByTestId("rp-swipe-next-a1"));
    await waitFor(() => expect(screen.getByTestId("rp-content-a1").textContent).toBe("另一种开场"));

    fireEvent.click(screen.getByTestId("rp-variant-delete-a1"));
    await waitFor(() =>
      expect(screen.getByTestId("rp-content-a1").textContent).toBe("欢迎来到酒馆")
    );
    expect(screen.getByTestId("rp-variant-index-a1").textContent).toBe("1/1");
    expect((screen.getByTestId("rp-variant-delete-a1") as HTMLButtonElement).disabled).toBe(true);
    const last = backend.patchesOf("mc-tavern-old-1").at(-1);
    expect(last?.["messageMeta"]).toMatchObject({
      a1: { variants: ["欢迎来到酒馆"], variantIndex: 0 },
    });
    // 用户消息没有 swipe 控件
    expect(screen.queryByTestId("rp-swipe-u1")).toBeNull();
  });

  it("译文显示开关切换", async () => {
    mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    expect(screen.getByTestId("rp-translation-a1").textContent).toContain("Welcome to the tavern");
    fireEvent.click(screen.getByTestId("rp-toggle-translation"));
    expect(screen.queryByTestId("rp-translation-a1")).toBeNull();
    fireEvent.click(screen.getByTestId("rp-toggle-translation"));
    expect(screen.getByTestId("rp-translation-a1")).toBeTruthy();
  });

  it("摘要折叠：默认收起，点击展开/收起", async () => {
    const withSummary = conversationFixture("mc-tavern-s", { summary: "前情提要：勇者出发了。" });
    mount({
      cards: CARDS,
      conversations: [withSummary],
      events: { "mc-tavern-s": { records: [] } },
    });
    await waitReady();
    expect(screen.getByTestId("rp-summary")).toBeTruthy();
    expect(screen.queryByTestId("rp-summary-body")).toBeNull();
    fireEvent.click(screen.getByTestId("rp-summary-toggle"));
    expect(screen.getByTestId("rp-summary-body").textContent).toBe("前情提要：勇者出发了。");
    fireEvent.click(screen.getByTestId("rp-summary-toggle"));
    expect(screen.queryByTestId("rp-summary-body")).toBeNull();
  });

  it("思考过程与消息错误单独展示（不影响正文）", async () => {
    const records: Record<string, unknown>[] = [
      userMessageEvent(0, "u1", "你好"),
      assistantMessageEvent(1, "a1", "回复正文", { reasoning: "先想一下" }),
      metaEvent(2, { messageId: "a1", error: "上次生成中断", errorKind: "timeout" }),
    ];
    mount({ cards: CARDS, conversations: [MIGRATED], events: { "mc-tavern-old-1": { records } } });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    expect(screen.getByTestId("rp-reasoning-a1").textContent).toContain("先想一下");
    expect(screen.getByTestId("rp-content-a1").textContent).toBe("回复正文");
    expect(screen.getByTestId("rp-message-error-a1").textContent).toBe("上次生成中断");
  });
});

describe("群聊", () => {
  const GROUP = conversationFixture("mc-tavern-g", {
    character_id: "c1",
    character_name: "艾莉丝、鲍勃",
    title: "👥 艾莉丝、鲍勃",
    groupCharIds: ["c1", "c2"],
    activeCharId: "c2",
    autoRespond: false,
    queueIndex: 1,
  });

  it("成员列表 / 当前发言者 / 手动切换发言者 / 自动轮流开关", async () => {
    const { backend } = mount({
      cards: CARDS,
      conversations: [GROUP],
      events: { "mc-tavern-g": { records: [] } },
    });
    await waitReady();
    expect(screen.getByTestId("rp-member-c1").textContent).toBe("艾莉丝");
    expect(screen.getByTestId("rp-member-c2").getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("rp-member-c1").getAttribute("data-active")).toBe("false");
    expect(screen.getByTestId("rp-current-speaker").textContent).toContain("鲍勃");
    expect(screen.getByTestId("rp-group-count").textContent).toContain("群聊 2 人");

    const select = screen.getByTestId("rp-group-speaker-select");
    fireEvent.change(select, { target: { value: "c1" } });
    await waitFor(() =>
      expect(screen.getByTestId("rp-current-speaker").textContent).toContain("艾莉丝")
    );
    expect(backend.patchesOf("mc-tavern-g").at(-1)).toMatchObject({ activeCharId: "c1" });

    fireEvent.click(screen.getByTestId("rp-group-auto"));
    await waitFor(() =>
      expect((screen.getByTestId("rp-group-speaker-select") as HTMLSelectElement).disabled).toBe(
        true
      )
    );
    expect(backend.patchesOf("mc-tavern-g").at(-1)).toMatchObject({
      autoRespond: true,
      queueIndex: 0,
    });
    // 自动模式 queueIndex=0 → 首位成员发言
    expect(screen.getByTestId("rp-current-speaker").textContent).toContain("艾莉丝");
  });

  it("自动轮流模式按 queueIndex 决定当前发言者", async () => {
    const auto = { ...GROUP, autoRespond: true, queueIndex: 1 };
    mount({ cards: CARDS, conversations: [auto], events: { "mc-tavern-g": { records: [] } } });
    await waitReady();
    expect(screen.getByTestId("rp-current-speaker").textContent).toContain("鲍勃");
    expect((screen.getByTestId("rp-group-speaker-select") as HTMLSelectElement).disabled).toBe(
      true
    );
  });

  it("群聊消息按 source.model（迁移）或【角色名】前缀归属发言者", async () => {
    const records: Record<string, unknown>[] = [
      userMessageEvent(0, "u1", "大家好"),
      assistantMessageEvent(1, "a1", "哈哈", { model: "鲍勃" }),
      assistantMessageEvent(2, "a2", "【艾莉丝】你好呀"),
    ];
    mount({
      cards: CARDS,
      conversations: [GROUP],
      events: { "mc-tavern-g": { records } },
    });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    expect(screen.getByTestId("rp-speaker-a1").textContent).toBe("鲍勃");
    expect(screen.getByTestId("rp-content-a1").textContent).toBe("哈哈");
    expect(screen.getByTestId("rp-speaker-a2").textContent).toBe("艾莉丝");
    expect(screen.getByTestId("rp-content-a2").textContent).toBe("你好呀");
  });
});

describe("选卡对话框 / 新建 / 删除会话", () => {
  it("新对话：选卡 → session/create（mychat-tavern）→ chat/tavern.putConversation → 开场白本地展示", async () => {
    const { backend, navigate } = mount({ cards: CARDS });
    await waitReady();
    fireEvent.click(screen.getByTestId("rp-welcome-new"));
    const picker = await screen.findByTestId("rp-card-picker");
    expect(picker.getAttribute("data-mode")).toBe("single");
    expect(within(picker).getByTestId("rp-card-option-c1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("rp-card-pick-c1"));

    await waitFor(() =>
      expect(backend.callsOf("session", "create")).toEqual([
        { request: { agentPreset: "mychat-tavern" } },
      ])
    );
    const putCalls = backend.callsOf("chat", "tavern.putConversation");
    expect(putCalls).toHaveLength(1);
    const record = putCalls[0]?.["record"];
    if (!isRecord(record)) throw new Error("record missing");
    expect(record["sessionId"]).toBe("session-new-1");
    expect(record["character_id"]).toBe("c1");
    expect(record["character_name"]).toBe("艾莉丝");
    expect(record["groupCharIds"]).toEqual([]);
    expect(record["messageMeta"]).toEqual({});

    await waitFor(() =>
      expect(screen.getByTestId("rp-tavern-view").getAttribute("data-session")).toBe(
        "session-new-1"
      )
    );
    expect(screen.queryByTestId("rp-card-picker")).toBeNull();
    const greeting = await screen.findByTestId("rp-greeting");
    expect(greeting.textContent).toContain("你好，User，我是艾莉丝。");
    expect(screen.getByTestId("rp-conv-session-new-1")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("新建群聊：至少 2 张卡，记录含 groupCharIds/activeCharId/title", async () => {
    const { backend } = mount({ cards: CARDS });
    await waitReady();
    fireEvent.click(screen.getByTestId("rp-new-group"));
    const confirm = screen.getByTestId("rp-card-confirm");
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("rp-card-check-c1"));
    expect((screen.getByTestId("rp-card-confirm") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("rp-card-check-c2"));
    expect((screen.getByTestId("rp-card-confirm") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("rp-card-confirm"));

    await waitFor(() => expect(backend.callsOf("chat", "tavern.putConversation")).toHaveLength(1));
    const record = backend.callsOf("chat", "tavern.putConversation")[0]?.["record"];
    if (!isRecord(record)) throw new Error("record missing");
    expect(record["groupCharIds"]).toEqual(["c1", "c2"]);
    expect(record["activeCharId"]).toBe("c1");
    expect(record["autoRespond"]).toBe(false);
    expect(record["title"]).toBe("👥 艾莉丝、鲍勃");
    await waitFor(() => expect(screen.getByTestId("rp-group-bar")).toBeTruthy());
    const greeting = await screen.findByTestId("rp-greeting");
    expect(greeting.textContent).toContain("艾莉丝");
    expect(greeting.textContent).toContain("鲍勃");
  });

  it("没有角色卡时选卡对话框引导去「角色卡」面板", async () => {
    const { navigate } = mount({ cards: [] });
    await waitReady();
    fireEvent.click(screen.getByTestId("rp-welcome-new"));
    expect(await screen.findByTestId("rp-card-picker-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("rp-card-picker-goto"));
    expect(navigate).toHaveBeenCalledWith("#/characters");
  });

  it("新建会话失败（session/create NO_MODEL）→ 操作错误横幅，不写记录", async () => {
    const { backend } = mount({ cards: CARDS });
    await waitReady();
    backend.mk.failNext("session", "create", "NO_MODEL", "no model configured");
    fireEvent.click(screen.getByTestId("rp-welcome-new"));
    fireEvent.click(await screen.findByTestId("rp-card-pick-c1"));
    const banner = await screen.findByTestId("rp-action-error");
    expect(banner.textContent).toContain("未配置默认模型（NO_MODEL）");
    expect(backend.callsOf("chat", "tavern.putConversation")).toHaveLength(0);
    expect(screen.getByTestId("rp-welcome")).toBeTruthy();
  });

  it("删除会话走 chat/tavern.deleteConversation，并自动切到下一个会话", async () => {
    const second = conversationFixture("mc-tavern-2", {
      character_id: "c2",
      character_name: "鲍勃",
      title: "鲍勃的会话",
      updated_at: "2025-06-01T00:00:00.000Z",
    });
    const { backend } = mount({
      cards: CARDS,
      conversations: [MIGRATED, second],
      events: { ...MIGRATED_EVENTS, "mc-tavern-2": { records: [] } },
    });
    await waitReady();
    await waitFor(() =>
      expect(screen.getByTestId("rp-tavern-view").getAttribute("data-session")).toBe("mc-tavern-2")
    );
    fireEvent.click(screen.getByTestId("rp-conv-delete-mc-tavern-2"));
    await waitFor(() =>
      expect(backend.callsOf("chat", "tavern.deleteConversation")).toEqual([
        { sessionId: "mc-tavern-2" },
      ])
    );
    await waitFor(() => expect(screen.queryByTestId("rp-conv-mc-tavern-2")).toBeNull());
    await waitFor(() =>
      expect(screen.getByTestId("rp-tavern-view").getAttribute("data-session")).toBe(
        "mc-tavern-old-1"
      )
    );
    expect(await screen.findByTestId("rp-message-u1")).toBeTruthy();
  });
});

describe("上下文查看器", () => {
  it("展示分段预估 / 动态注入项 / kernel-rp 注入回执，并随输入命中世界书", async () => {
    const records: Record<string, unknown>[] = [
      eventRecord("turn/start", 0, { turn: 1 }),
      userMessageEvent(1, "u0", "开场"),
      eventRecord("user/message", 2, {
        id: "inj",
        role: "user",
        content: [{ type: "text", text: "【钉住】伏笔" }],
        source: {
          kind: "mychat-rp",
          injections: [
            {
              plugin: "kernel-rp",
              kind: "rp",
              bytes: 321,
              chars: 60,
              hash: "h1",
              sections: ["card-prompt", "lorebook"],
              truncated: true,
              lorebookHits: 2,
              stickyHits: 1,
              speaker: "艾莉丝",
            },
          ],
        },
      }),
      assistantMessageEvent(3, "a1", "你好"),
    ];
    const conv = conversationFixture("mc-tavern-old-1", {
      summary: "前情提要",
      pinned: "伏笔",
      variables: { a: "1" },
      attachments: [{ id: "att1", name: "设定", content: "内容" }],
    });
    mount({
      cards: CARDS,
      conversations: [conv],
      lorebooks: [
        lorebookFixture("lb1", "图书馆", [{ keys: ["森林"], content: "精灵森林在北方" }]),
      ],
      global: { enabledLorebookIds: ["lb1"] },
      events: { "mc-tavern-old-1": { records } },
    });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    fireEvent.change(screen.getByTestId("rp-input"), { target: { value: "我们去森林" } });
    fireEvent.click(screen.getByTestId("rp-open-context"));

    const viewer = await screen.findByTestId("rp-context-viewer");
    expect(within(viewer).getByTestId("rp-context-meta").textContent).toContain("单角色");
    expect(within(viewer).getByTestId("rp-context-seg-stable").textContent).toContain("艾莉丝");
    expect(within(viewer).getByTestId("rp-context-seg-lorebook").textContent).toContain(
      "精灵森林在北方"
    );
    expect(within(viewer).getByTestId("rp-context-seg-summary").textContent).toContain("前情提要");
    expect(within(viewer).getByTestId("rp-context-dyn-lorebooks").textContent).toContain("1");
    expect(within(viewer).getByTestId("rp-context-dyn-pinned").textContent).toContain("2");
    expect(within(viewer).getByTestId("rp-context-dyn-variables").textContent).toContain("1");
    expect(within(viewer).getByTestId("rp-context-dyn-attachments").textContent).toContain("1");
    const injection = within(viewer).getByTestId("rp-injection-0");
    expect(injection.textContent).toContain("kernel-rp");
    expect(injection.textContent).toContain("321B");
    expect(injection.textContent).toContain("世界书命中 2");
    expect(injection.textContent).toContain("已截断");
    expect(within(viewer).getByTestId("rp-context-disclaimer").textContent).toContain("kernel-rp");

    fireEvent.click(within(viewer).getByTestId("rp-context-close"));
    expect(screen.queryByTestId("rp-context-viewer")).toBeNull();
  });

  it("会话记忆槽：编辑钉住/作者注/摘要、增删变量与附件走 chat/tavern.patchConversation", async () => {
    const conv = conversationFixture("mc-tavern-old-1", {
      pinned: "旧伏笔",
      note: "旧作者注",
      summary: "旧摘要",
      variables: { mood: "calm" },
      attachments: [{ id: "att-old", name: "旧附件", content: "旧内容" }],
      timedLore: { stickyContents: ["常驻条目"], cooldownLeft: { c1: 2 } },
    });
    const { backend } = mount({
      cards: CARDS,
      conversations: [conv],
      events: { "mc-tavern-old-1": { records: [] } },
    });
    await waitReady();
    fireEvent.click(screen.getByTestId("rp-open-context"));
    const viewer = await screen.findByTestId("rp-context-viewer");
    const slots = within(viewer).getByTestId("rp-slots");
    expect(within(slots).getByTestId("rp-slot-var-mood").textContent).toContain("mood=calm");
    expect(within(slots).getByTestId("rp-slot-att-att-old").textContent).toContain("旧附件");
    expect(within(slots).getByTestId("rp-slot-timedlore").textContent).toContain("常驻 1 条");
    expect(within(slots).getByTestId("rp-slot-timedlore").textContent).toContain("冷却中 1 条");

    fireEvent.change(within(slots).getByTestId("rp-slot-pinned"), { target: { value: "新伏笔" } });
    fireEvent.click(within(slots).getByTestId("rp-slot-pinned-save"));
    await waitFor(() =>
      expect(backend.patchesOf("mc-tavern-old-1").at(-1)).toMatchObject({ pinned: "新伏笔" })
    );

    fireEvent.change(within(slots).getByTestId("rp-slot-note"), { target: { value: "新作者注" } });
    fireEvent.click(within(slots).getByTestId("rp-slot-note-save"));
    await waitFor(() =>
      expect(backend.patchesOf("mc-tavern-old-1").at(-1)).toMatchObject({ note: "新作者注" })
    );

    fireEvent.change(within(slots).getByTestId("rp-slot-summary"), { target: { value: "新摘要" } });
    fireEvent.click(within(slots).getByTestId("rp-slot-summary-save"));
    await waitFor(() =>
      expect(backend.patchesOf("mc-tavern-old-1").at(-1)).toMatchObject({ summary: "新摘要" })
    );

    fireEvent.change(within(slots).getByTestId("rp-slot-var-key"), { target: { value: "place" } });
    fireEvent.change(within(slots).getByTestId("rp-slot-var-value"), { target: { value: "森林" } });
    fireEvent.click(within(slots).getByTestId("rp-slot-var-add"));
    await waitFor(() =>
      expect(backend.patchesOf("mc-tavern-old-1").at(-1)).toMatchObject({
        variables: { mood: "calm", place: "森林" },
      })
    );
    await waitFor(() => expect(within(slots).getByTestId("rp-slot-var-place")).toBeTruthy());

    fireEvent.click(within(slots).getByTestId("rp-slot-var-delete-mood"));
    await waitFor(() =>
      expect(backend.patchesOf("mc-tavern-old-1").at(-1)).toMatchObject({
        variables: { place: "森林" },
      })
    );

    fireEvent.change(within(slots).getByTestId("rp-slot-att-name"), {
      target: { value: "新附件" },
    });
    fireEvent.change(within(slots).getByTestId("rp-slot-att-content"), {
      target: { value: "新内容" },
    });
    fireEvent.click(within(slots).getByTestId("rp-slot-att-add"));
    await waitFor(() => {
      const last = backend.patchesOf("mc-tavern-old-1").at(-1);
      const attachments = isRecord(last) ? last["attachments"] : undefined;
      expect(Array.isArray(attachments)).toBe(true);
      expect(attachments).toHaveLength(2);
    });

    fireEvent.click(within(slots).getByTestId("rp-slot-att-delete-att-old"));
    await waitFor(() => {
      const last = backend.patchesOf("mc-tavern-old-1").at(-1);
      const attachments = isRecord(last) ? last["attachments"] : undefined;
      expect(Array.isArray(attachments) && attachments.length === 1).toBe(true);
    });
  });
});

describe("世界书激活预览", () => {
  it("列出候选书与来源、命中预览；可切换全局启用与本会话绑定", async () => {
    const { backend } = mount({
      cards: CARDS,
      conversations: [MIGRATED],
      lorebooks: [
        lorebookFixture("lb1", "图书馆", [
          { keys: ["森林"], content: "精灵森林在北方" },
          { keys: ["海"], content: "海洋设定" },
        ]),
        lorebookFixture("lb2", "未启用书", [{ keys: ["森林"], content: "不会命中的内容" }]),
      ],
      global: {
        enabledLorebookIds: ["lb1"],
        globalLorebook: {
          name: "主世界书",
          entries: [{ keys: ["常"], content: "常驻设定", constant: true }],
        },
      },
      events: MIGRATED_EVENTS,
    });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    fireEvent.change(screen.getByTestId("rp-input"), { target: { value: "去森林" } });
    fireEvent.click(screen.getByTestId("rp-open-lorebook"));

    const row1 = await screen.findByTestId("rp-lorebook-row-lb1");
    expect(row1.getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("rp-lorebook-state-lb1").textContent).toBe("已激活");
    expect(screen.getByTestId("rp-lorebook-sources-lb1").textContent).toContain("全局启用");
    expect(screen.getByTestId("rp-lorebook-counts-lb1").textContent).toContain("2/2");
    expect(screen.getByTestId("rp-lorebook-hit-lb1").textContent).toContain("精灵森林在北方");
    expect(screen.getByTestId("rp-lorebook-row-__main__").getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("rp-lorebook-sources-__main__").textContent).toContain("主世界书");
    expect(screen.getByTestId("rp-lorebook-row-lb2").getAttribute("data-active")).toBe("false");
    expect(screen.getByTestId("rp-lorebook-state-lb2").textContent).toBe("未激活");

    fireEvent.click(screen.getByTestId("rp-lorebook-global-lb1"));
    await waitFor(() =>
      expect(backend.callsOf("chat", "tavern.patchGlobal").at(-1)).toEqual({
        patch: { enabledLorebookIds: [] },
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId("rp-lorebook-state-lb1").textContent).toBe("未激活")
    );

    fireEvent.click(screen.getByTestId("rp-lorebook-conv-lb2"));
    await waitFor(() =>
      expect(screen.getByTestId("rp-lorebook-state-lb2").textContent).toBe("已激活")
    );
    expect(backend.patchesOf("mc-tavern-old-1").at(-1)).toMatchObject({ lorebookIds: ["lb2"] });
    expect(screen.getByTestId("rp-lorebook-sources-lb2").textContent).toContain("本会话");
    expect(screen.getByTestId("rp-lorebook-hit-lb2").textContent).toContain("不会命中的内容");

    fireEvent.click(screen.getByTestId("rp-lorebook-close"));
    expect(screen.queryByTestId("rp-lorebook-preview")).toBeNull();
  });
});

describe("记忆面板（memory ns）", () => {
  const MEMORIES = [
    {
      id: "m1",
      content: "喜欢咖啡",
      tags: ["偏好"],
      enabled: true,
      weight: 2,
      createdAt: "",
      updatedAt: "",
      hasEmbedding: true,
    },
    {
      id: "m2",
      content: "怕黑",
      tags: [],
      enabled: false,
      weight: 1,
      createdAt: "",
      updatedAt: "",
      hasEmbedding: true,
    },
  ];

  it("列表 / 检索 / 写入 / 删除", async () => {
    const { backend } = mount({
      cards: CARDS,
      conversations: [MIGRATED],
      events: MIGRATED_EVENTS,
      memories: MEMORIES,
    });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    fireEvent.click(screen.getByTestId("rp-open-memory"));
    const panel = await screen.findByTestId("rp-memory-panel");
    await waitFor(() => expect(within(panel).getByTestId("rp-memory-item-m1")).toBeTruthy());
    expect(within(panel).getByTestId("rp-memory-item-m2").textContent).toContain("已停用");
    expect(backend.callsOf("memory", "list").length).toBeGreaterThanOrEqual(1);

    fireEvent.change(within(panel).getByTestId("rp-memory-query"), { target: { value: "咖啡" } });
    fireEvent.click(within(panel).getByTestId("rp-memory-search"));
    expect(await within(panel).findByTestId("rp-memory-hit-m1")).toBeTruthy();
    expect(backend.callsOf("memory", "search")).toEqual([{ query: "咖啡", options: { topK: 10 } }]);
    expect(within(panel).getByTestId("rp-memory-hit-m1").textContent).toContain("0.600");
    expect(within(panel).queryByTestId("rp-memory-hit-m2")).toBeNull();

    fireEvent.change(within(panel).getByTestId("rp-memory-content"), {
      target: { value: "喜欢猫" },
    });
    fireEvent.change(within(panel).getByTestId("rp-memory-tags"), {
      target: { value: "偏好, 宠物" },
    });
    fireEvent.change(within(panel).getByTestId("rp-memory-weight"), { target: { value: "2" } });
    fireEvent.click(within(panel).getByTestId("rp-memory-add"));
    await waitFor(() =>
      expect(backend.callsOf("memory", "save")).toEqual([
        { memory: { content: "喜欢猫", tags: ["偏好", "宠物"], weight: 2 } },
      ])
    );
    expect(await within(panel).findByTestId("rp-memory-item-mem-new-1")).toBeTruthy();

    fireEvent.click(within(panel).getByTestId("rp-memory-delete-m1"));
    await waitFor(() => expect(backend.callsOf("memory", "delete")).toEqual([{ id: "m1" }]));
    await waitFor(() => expect(within(panel).queryByTestId("rp-memory-item-m1")).toBeNull());
  });

  it("检索失败显示分类错误（RATE_LIMIT）", async () => {
    const { backend } = mount({
      cards: CARDS,
      conversations: [MIGRATED],
      events: MIGRATED_EVENTS,
      memories: MEMORIES,
    });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    fireEvent.click(screen.getByTestId("rp-open-memory"));
    const panel = await screen.findByTestId("rp-memory-panel");
    await waitFor(() => expect(within(panel).getByTestId("rp-memory-item-m1")).toBeTruthy());
    backend.mk.failNext("memory", "search", "RATE_LIMIT", "too many requests");
    fireEvent.change(within(panel).getByTestId("rp-memory-query"), { target: { value: "咖啡" } });
    fireEvent.click(within(panel).getByTestId("rp-memory-search"));
    const err = await within(panel).findByTestId("rp-memory-error");
    expect(err.textContent).toContain("RATE_LIMIT");
  });
});

describe("Persona", () => {
  it("Persona 对话框：设为全局激活 / 新建 / 删除", async () => {
    const { backend } = mount({
      cards: CARDS,
      conversations: [MIGRATED],
      events: MIGRATED_EVENTS,
      personas: [
        personaFixture("p1", "旅人"),
        personaFixture("p2", "旅人二", { description: "第二身份" }),
      ],
      global: { activePersonaId: "p1" },
    });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    expect(screen.getByTestId("rp-active-persona").textContent).toContain("旅人");

    fireEvent.click(screen.getByTestId("rp-open-persona"));
    const dialog = await screen.findByTestId("rp-persona-dialog");
    expect(within(dialog).getByTestId("rp-persona-active-p1")).toBeTruthy();
    expect(
      (within(dialog).getByTestId("rp-persona-activate-p1") as HTMLButtonElement).disabled
    ).toBe(true);

    fireEvent.click(within(dialog).getByTestId("rp-persona-activate-p2"));
    await waitFor(() => expect(within(dialog).getByTestId("rp-persona-active-p2")).toBeTruthy());
    expect(backend.callsOf("chat", "tavern.patchGlobal").at(-1)).toEqual({
      patch: { activePersonaId: "p2" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("rp-active-persona").textContent).toContain("旅人二")
    );

    fireEvent.click(within(dialog).getByTestId("rp-persona-new"));
    fireEvent.change(within(dialog).getByTestId("rp-persona-name"), {
      target: { value: "新身份" },
    });
    fireEvent.change(within(dialog).getByTestId("rp-persona-desc"), {
      target: { value: "新描述" },
    });
    fireEvent.click(within(dialog).getByTestId("rp-persona-save"));
    await waitFor(() => expect(backend.callsOf("chat", "tavern.putPersona")).toHaveLength(1));
    const saved = backend.callsOf("chat", "tavern.putPersona")[0]?.["record"];
    if (!isRecord(saved)) throw new Error("persona record missing");
    expect(saved["name"]).toBe("新身份");
    expect(saved["description"]).toBe("新描述");
    expect(typeof saved["id"]).toBe("string");
    expect(await within(dialog).findByText("新身份")).toBeTruthy();

    fireEvent.click(within(dialog).getByTestId("rp-persona-delete-p1"));
    await waitFor(() =>
      expect(backend.callsOf("chat", "tavern.deletePersona")).toEqual([{ id: "p1" }])
    );
    await waitFor(() => expect(within(dialog).queryByTestId("rp-persona-item-p1")).toBeNull());
  });

  it("会话级 Persona 绑定：patchConversation persona_id，{{user}} 显示名跟随", async () => {
    const { backend } = mount({
      cards: CARDS,
      conversations: [MIGRATED],
      events: MIGRATED_EVENTS,
      personas: [personaFixture("p1", "旅人"), personaFixture("p2", "旅人二")],
    });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    expect(screen.getByTestId("rp-speaker-u1").textContent).toBe("你");

    fireEvent.change(screen.getByTestId("rp-persona-select"), { target: { value: "p2" } });
    await waitFor(() => expect(screen.getByTestId("rp-speaker-u1").textContent).toBe("旅人二"));
    expect(backend.patchesOf("mc-tavern-old-1").at(-1)).toMatchObject({ persona_id: "p2" });
    expect((screen.getByTestId("rp-persona-select") as HTMLSelectElement).value).toBe("p2");
  });
});

describe("角色头（头像 / 心情）", () => {
  it("按最后一条回复情绪命中角色卡表情并展示心情标签；头像读取失败时回退首字母占位", async () => {
    const cards = [
      cardFixture("c1", "艾莉丝", {
        first_mes: "你好",
        avatarPath: "C:/mock/files/characters/avatars/c1.png",
        extensions: { emotions: { happy: { name: "开心" } } },
      }),
    ];
    const records: Record<string, unknown>[] = [
      userMessageEvent(0, "u1", "今天怎么样"),
      assistantMessageEvent(1, "a1", "我今天真开心！"),
    ];
    mount({
      cards,
      conversations: [MIGRATED],
      events: { "mc-tavern-old-1": { records } },
      avatarFiles: { "C:/mock/files/characters/avatars/c1.png": new Uint8Array([1, 2, 3]) },
    });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    expect(await screen.findByTestId("rp-mood")).toBeTruthy();
    expect(screen.getByTestId("rp-mood").textContent).toContain("开心");
    // 表情图不存在 → 回退角色头像 data URL
    await waitFor(() => {
      const img = screen.getByTestId("rp-avatar").querySelector("img");
      expect(img?.getAttribute("src")).toBe("data:image/png;base64,AQID");
    });
  });

  it("无情绪配置时不显示心情；无头像文件显示首字母占位", async () => {
    mount({ cards: CARDS, conversations: [MIGRATED], events: MIGRATED_EVENTS });
    await waitReady();
    await screen.findByTestId("rp-message-a1");
    expect(screen.queryByTestId("rp-mood")).toBeNull();
    expect(screen.getByTestId("rp-avatar").querySelector("img")).toBeNull();
    expect(screen.getByTestId("rp-avatar").textContent).toBe("艾");
  });
});
