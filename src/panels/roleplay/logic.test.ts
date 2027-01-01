// panels/roleplay/logic.test.ts — 角色扮演面板纯函数单测（归一 / session 事件→消息 / swipe / 群聊 / 心情 /
// 错误分类 / 世界书激活 / 上下文预览 / 分组过滤 / 新建记录）。
import { describe, expect, it } from "vitest";
import type { CharacterCard, Persona } from "@/types";
import {
  buildAddedVariant,
  buildContextPreview,
  buildDeletedVariant,
  buildEventsRequest,
  buildNewConversationRecord,
  buildPromptRequest,
  classifyError,
  coerceCharacterCard,
  conversationMood,
  conversationTitle,
  deriveHistory,
  detectMood,
  displayContent,
  errorDetailText,
  errorKindKey,
  filterConversations,
  greetingFor,
  groupConversations,
  groupSpeakerId,
  isGroupConversation,
  isSoftWaitError,
  mergeEvents,
  metaAfterDelete,
  moodImagePath,
  nextVariantIndex,
  normalizeConversation,
  normalizeConversationList,
  normalizeGlobal,
  normalizeLorebookList,
  normalizeMemoryHits,
  normalizeMemoryList,
  normalizeMessageMeta,
  normalizePersonaList,
  parseEventsPage,
  parseStreamFrame,
  parseWaitResult,
  personaForConversation,
  previewLorebookActivation,
  resolveActiveLorebooks,
  resolveGroupSpeaker,
  sortConversations,
  swipeVariantCount,
  toggleId,
} from "./logic";
import type {
  LorebookRecord,
  MessageMetaMap,
  RpEvent,
  RpMessageView,
  TavernConversation,
  TavernGlobal,
} from "./types";

function card(extra: Partial<CharacterCard> = {}): CharacterCard {
  return {
    id: "c1",
    specVersion: "2",
    name: "艾莉丝",
    description: "森林精灵",
    personality: "温柔",
    scenario: "林间小屋",
    first_mes: "你好，{{user}}，我是{{char}}。",
    mes_example: "",
    creator_notes: "",
    system_prompt: "",
    post_history_instructions: "",
    alternate_greetings: [],
    tags: [],
    creator: "",
    character_version: "",
    avatarPath: "C:/mock/files/characters/avatars/c1.png",
    created_at: "",
    updated_at: "",
    ...extra,
  };
}

function conv(extra: Partial<TavernConversation> = {}): TavernConversation {
  return {
    sessionId: "mc-tavern-old-1",
    id: "old-1",
    character_id: "c1",
    character_name: "艾莉丝",
    persona_id: null,
    title: "",
    model_name: "",
    samplerPresetId: null,
    lorebookIds: [],
    summary: "",
    summary_msg_count: 0,
    note: "",
    note_depth: null,
    note_position: null,
    note_role: null,
    variables: {},
    timedLore: null,
    pinned: "",
    groupCharIds: [],
    activeCharId: null,
    autoRespond: false,
    queueIndex: 0,
    attachments: [],
    created_at: "2025-01-01T00:00:00.000Z",
    updated_at: "2025-01-02T00:00:00.000Z",
    messageMeta: {},
    ...extra,
  };
}

function emptyGlobal(extra: Partial<TavernGlobal> = {}): TavernGlobal {
  return { activePersonaId: null, enabledLorebookIds: [], globalLorebook: null, ...extra };
}

function persona(id: string, name: string, extra: Partial<Persona> = {}): Persona {
  return { id, name, description: "", avatarPath: "", created_at: "", ...extra };
}

function ev(type: string, seq: number, data: unknown): RpEvent {
  return { type, seq, time: 1_700_000_000_000 + seq, data, ignorable: false };
}

function message(extra: Partial<RpMessageView> = {}): RpMessageView {
  return {
    id: "a1",
    role: "assistant",
    content: "第一版",
    variants: null,
    variantIndex: 0,
    translation: null,
    reasoning: null,
    error: null,
    errorKind: null,
    timestamp: null,
    model: null,
    seq: 1,
    ...extra,
  };
}

describe("wire 归一", () => {
  it("normalizeConversation 归一迁移酒馆记录并补默认值", () => {
    const parsed = normalizeConversation({
      sessionId: "mc-tavern-old-1",
      id: "old-1",
      character_id: "c1",
      character_name: "艾莉丝",
      variables: { mood: "calm", bad: 3 },
      timedLore: { stickyContents: ["常驻"], cooldownLeft: { x: 2, y: "bad" } },
      groupCharIds: ["c1", "c2"],
      activeCharId: "c2",
      autoRespond: true,
      queueIndex: 1,
      note_position: "in_chat",
      note_role: "user",
      lorebookIds: ["lb1", 7],
      updated_at: "2025-03-01T00:00:00.000Z",
    });
    expect(parsed).not.toBeNull();
    if (parsed === null) return;
    expect(parsed.sessionId).toBe("mc-tavern-old-1");
    expect(parsed.id).toBe("old-1");
    expect(parsed.variables).toEqual({ mood: "calm" });
    expect(parsed.timedLore).toEqual({ stickyContents: ["常驻"], cooldownLeft: { x: 2 } });
    expect(parsed.groupCharIds).toEqual(["c1", "c2"]);
    expect(parsed.activeCharId).toBe("c2");
    expect(parsed.autoRespond).toBe(true);
    expect(parsed.queueIndex).toBe(1);
    expect(parsed.note_position).toBe("in_chat");
    expect(parsed.note_role).toBe("user");
    expect(parsed.lorebookIds).toEqual(["lb1"]);
    expect(parsed.pinned).toBe("");
    expect(parsed.messageMeta).toEqual({});
    expect(parsed.summary).toBe("");
  });

  it("normalizeConversation 拒绝缺 id 的记录；列表按 updated_at 降序", () => {
    expect(normalizeConversation(null)).toBeNull();
    expect(normalizeConversation({ character_id: "c1" })).toBeNull();
    const list = normalizeConversationList([
      { sessionId: "s-old", updated_at: "2025-01-01T00:00:00.000Z" },
      { sessionId: "s-new", updated_at: "2025-06-01T00:00:00.000Z" },
    ]);
    expect(list.map((c) => c.sessionId)).toEqual(["s-new", "s-old"]);
  });

  it("normalizeGlobal / normalizeLorebookList / normalizePersonaList / normalizeMessageMeta", () => {
    const g = normalizeGlobal({
      activePersonaId: "p1",
      enabledLorebookIds: ["lb1", 2],
      globalLorebook: { name: "主书", entries: [{ keys: ["龙"], content: "龙族设定" }, "bad"] },
    });
    expect(g.activePersonaId).toBe("p1");
    expect(g.enabledLorebookIds).toEqual(["lb1"]);
    expect(g.globalLorebook?.entries).toHaveLength(1);
    expect(normalizeGlobal(undefined)).toEqual({
      activePersonaId: null,
      enabledLorebookIds: [],
      globalLorebook: null,
    });

    const books = normalizeLorebookList([
      { id: "lb1", name: "图书馆", entries: [{ keys: ["书"], content: "内容" }] },
      { name: "缺 id" },
    ]);
    expect(books).toHaveLength(1);
    expect(books[0]?.id).toBe("lb1");

    const personas = normalizePersonaList([
      { id: "p1", name: "旅人", lorebookIds: ["lb1"], lorebookId: "lb2" },
      { name: "x" },
    ]);
    expect(personas).toHaveLength(1);
    expect(personas[0]?.lorebookIds).toEqual(["lb1"]);
    expect(personas[0]?.lorebookId).toBe("lb2");

    const meta = normalizeMessageMeta({
      a1: { variants: ["A", "B"], variantIndex: 1.9, translation: "译" },
      a2: { variants: [] },
      a3: "bad",
      "": { variants: ["x"] },
    });
    expect(meta).toEqual({ a1: { variants: ["A", "B"], variantIndex: 1, translation: "译" } });
  });

  it("normalizeMemoryList / normalizeMemoryHits 解析 memory ns 返回", () => {
    const list = normalizeMemoryList({
      memories: [
        {
          id: "m1",
          content: "喜欢咖啡",
          tags: ["偏好"],
          enabled: true,
          weight: 2,
          hasEmbedding: true,
        },
        { content: "缺 id" },
      ],
      total: 2,
    });
    expect(list).toHaveLength(1);
    expect(list[0]?.weight).toBe(2);
    expect(list[0]?.enabled).toBe(true);
    const hits = normalizeMemoryHits({
      query: "咖啡",
      results: [
        { id: "m1", content: "喜欢咖啡", tags: ["偏好"], weight: 2, similarity: 0.8, score: 0.7 },
      ],
      total: 1,
    });
    expect(hits[0]?.score).toBe(0.7);
    expect(normalizeMemoryHits(null)).toEqual([]);
  });

  it("coerceCharacterCard 保留扩展字段（emotions / character_book / lorebookIds）", () => {
    const parsed = coerceCharacterCard({
      id: "c1",
      name: "艾莉丝",
      extensions: { emotions: { happy: { name: "开心" } } },
      character_book: { name: "内嵌", entries: [{ keys: ["森林"], content: "精灵森林" }] },
      lorebookIds: ["lb1"],
      depth_prompt: { depth: 3, prompt: "深度指令" },
    });
    expect(parsed?.name).toBe("艾莉丝");
    expect(parsed?.lorebookIds).toEqual(["lb1"]);
    expect(parsed?.character_book?.entries).toHaveLength(1);
    expect(parsed?.depth_prompt).toEqual({ depth: 3, prompt: "深度指令" });
    expect(parsed?.alternate_greetings).toEqual([]);
    expect(coerceCharacterCard({ name: "缺 id" })).toBeNull();
  });
});

describe("session 事件解析与消息还原", () => {
  function migratedEvents(): RpEvent[] {
    return [
      ev("turn/start", 0, { turn: 1 }),
      ev("step/start", 1, { turn: 1, step: 1 }),
      ev("user/message", 2, {
        id: "u1",
        role: "user",
        content: [{ type: "text", text: "你好" }],
        source: { kind: "user" },
      }),
      ev("assistant/message", 3, {
        turn: 1,
        step: 1,
        message: {
          id: "a1",
          role: "assistant",
          content: [
            { type: "reasoning", text: "想一想" },
            { type: "text", text: "欢迎" },
          ],
          source: { kind: "model", provider: "p", model: "m" },
        },
        stream: [],
      }),
      ev("mychat/message-meta", 4, {
        v: 1,
        kind: "tavern",
        messageId: "a1",
        legacyTimestamp: "2025-01-01T08:00:00.000Z",
        variants: ["欢迎", "另一种开场"],
        variantIndex: 0,
        translation: "Welcome",
        reasoning: "想一想",
      }),
      ev("step/end", 5, { turn: 1, step: 1 }),
      ev("turn/end", 6, { turn: 1, reason: { kind: "completed" } }),
    ];
  }

  it("deriveHistory 还原迁移日志：消息 / 变体 / 译文 / 思考 / 时间戳，忽略控制事件", () => {
    const history = deriveHistory(migratedEvents(), {});
    expect(history.messages).toHaveLength(2);
    expect(history.messages[0]).toMatchObject({ id: "u1", role: "user", content: "你好" });
    const a1 = history.messages[1];
    expect(a1).toMatchObject({ id: "a1", role: "assistant", content: "欢迎", reasoning: "想一想" });
    expect(a1?.variants).toEqual(["欢迎", "另一种开场"]);
    expect(a1?.variantIndex).toBe(0);
    expect(a1?.translation).toBe("Welcome");
    expect(a1?.timestamp).toBe("2025-01-01T08:00:00.000Z");
    expect(a1?.model).toBe("m");
    expect(history.lastSeq).toBe(6);
    expect(history.injections).toEqual([]);
  });

  it("deriveHistory 跳过 kernel-rp 注入 / 记忆快照等非真人 user 消息与 system 消息", () => {
    const events: RpEvent[] = [
      ev("system/message", 0, {
        turn: 1,
        step: 1,
        message: { id: "s0", role: "system", content: [{ type: "text", text: "系统" }] },
      }),
      ev("user/message", 1, {
        id: "inj",
        role: "user",
        content: [{ type: "text", text: "【钉住】伏笔" }],
        source: {
          kind: "mychat-rp",
          injections: [
            {
              plugin: "kernel-rp",
              kind: "rp",
              bytes: 120,
              chars: 40,
              hash: "ab12",
              sections: ["card-prompt", "lorebook"],
              truncated: false,
              lorebookHits: 2,
              stickyHits: 1,
              speaker: "艾莉丝",
            },
          ],
        },
      }),
      ev("user/message", 2, {
        id: "mem",
        role: "user",
        content: [{ type: "text", text: "【长期记忆】" }],
        source: { kind: "mychat-memory" },
      }),
      ev("user/message", 3, {
        id: "u1",
        role: "user",
        content: [{ type: "text", text: "真人说的" }],
        source: { kind: "user" },
      }),
      ev("assistant/message", 4, {
        turn: 1,
        step: 1,
        message: { id: "a1", role: "assistant", content: [{ type: "text", text: "回复" }] },
      }),
    ];
    const history = deriveHistory(events, {});
    expect(history.messages.map((m) => m.id)).toEqual(["u1", "a1"]);
    expect(history.injections).toHaveLength(1);
    expect(history.injections[0]).toMatchObject({
      plugin: "kernel-rp",
      kind: "rp",
      bytes: 120,
      lorebookHits: 2,
      seq: 1,
    });
  });

  it("deriveHistory：记录 messageMeta 覆盖日志变体/译文（并夹取越界下标）；legacyRole=system 的 meta 消息不显示", () => {
    const events: RpEvent[] = [
      ...migratedEvents(),
      ev("mychat/message-meta", 7, { v: 1, kind: "tavern", messageId: "u9", legacyRole: "system" }),
      ev("user/message", 8, {
        id: "u9",
        role: "user",
        content: [{ type: "text", text: "旧系统" }],
        source: { kind: "user" },
      }),
    ];
    const overrides: MessageMetaMap = {
      a1: { variants: ["改写A", "改写B", "改写C"], variantIndex: 99, translation: "新译文" },
    };
    const history = deriveHistory(events, overrides);
    expect(history.messages.map((m) => m.id)).toEqual(["u1", "a1"]);
    const a1 = history.messages[1];
    expect(a1?.variants).toEqual(["改写A", "改写B", "改写C"]);
    expect(a1?.variantIndex).toBe(2);
    expect(a1?.translation).toBe("新译文");
    expect(displayContent(a1 as RpMessageView)).toBe("改写C");
  });

  it("parseEventsPage / parseStreamFrame / parseWaitResult / mergeEvents", () => {
    const page = parseEventsPage({
      records: [
        { type: "event", event: { type: "user/message", seq: 1, time: 5, data: { id: "u1" } } },
        "junk",
        { type: "event", event: { type: "bad" } },
      ],
      hasMore: true,
      cursor: 9,
    });
    expect(page.events).toHaveLength(1);
    expect(page.events[0]).toMatchObject({ type: "user/message", seq: 1, time: 5 });
    expect(page.hasMore).toBe(true);
    expect(page.cursor).toBe(9);

    expect(parseStreamFrame({ type: "ready" })).toBeNull();
    expect(
      parseStreamFrame({ type: "event", event: { type: "turn/end", seq: 7, time: 1, data: {} } })
        ?.seq
    ).toBe(7);

    const wait = parseWaitResult({
      reason: "idle",
      state: {},
      output: {
        records: [
          { type: "event", event: { type: "assistant/message", seq: 3, time: 1, data: {} } },
        ],
        truncated: false,
      },
    });
    expect(wait.reason).toBe("idle");
    expect(wait.events.map((e) => e.seq)).toEqual([3]);
    expect(parseWaitResult(null).reason).toBe("unknown");

    const before = [ev("a", 1, {}), ev("b", 3, {})];
    const merged = mergeEvents(before, [ev("b", 3, { other: true }), ev("c", 2, {})]);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(mergeEvents(before, [ev("dup", 1, {})])).toBe(before);
  });

  it("buildEventsRequest / buildPromptRequest 返回 session 请求载荷（api 层再包成 wire args {request}）", () => {
    expect(buildEventsRequest("s1")).toEqual({
      address: { kind: "session", sessionId: "s1" },
      maxMessages: 200,
    });
    expect(buildEventsRequest("s1", 12)).toEqual({
      address: { kind: "session", sessionId: "s1" },
      maxMessages: 200,
      beforeSeq: 12,
    });
    expect(buildPromptRequest("s1", "继续", "rp-1")).toEqual({
      requestId: "rp-1",
      sessionId: "s1",
      mode: "queue",
      content: [{ type: "text", text: "继续" }],
    });
  });
});

describe("swipe 变体", () => {
  it("切换下标与边界", () => {
    const msg = message({ variants: ["A", "B", "C"], variantIndex: 0 });
    expect(swipeVariantCount(msg)).toBe(3);
    expect(swipeVariantCount(message())).toBe(1);
    expect(nextVariantIndex(msg, -1)).toBeNull();
    expect(nextVariantIndex(msg, 1)).toBe(1);
    expect(nextVariantIndex({ ...msg, variantIndex: 2 }, 1)).toBeNull();
    expect(nextVariantIndex({ ...msg, variantIndex: 2 }, -1)).toBe(1);
    expect(nextVariantIndex(message(), 1)).toBeNull();
  });

  it("displayContent 优先取当前变体；新建变体保留旧版本并选中新版本；空文本拒绝", () => {
    const msg = message({ variants: ["A", "B"], variantIndex: 1 });
    expect(displayContent(msg)).toBe("B");
    expect(displayContent(message())).toBe("第一版");
    expect(buildAddedVariant(msg, "  ")).toBeNull();
    expect(buildAddedVariant(msg, " C ")).toEqual({ variants: ["A", "B", "C"], variantIndex: 2 });
    expect(buildAddedVariant(message(), "新的一版")).toEqual({
      variants: ["第一版", "新的一版"],
      variantIndex: 1,
    });
  });

  it("删除当前版本：至少保留 1 版，下标回退，保留译文", () => {
    const msg = message({ variants: ["A", "B", "C"], variantIndex: 2, translation: "译" });
    expect(buildDeletedVariant(msg)).toEqual({ variants: ["A", "B"], variantIndex: 1 });
    expect(metaAfterDelete(msg)).toEqual({
      variants: ["A", "B"],
      variantIndex: 1,
      translation: "译",
    });
    expect(buildDeletedVariant(message({ variants: ["A"], variantIndex: 0 }))).toBeNull();
    expect(buildDeletedVariant(message())).toBeNull();
    expect(metaAfterDelete(message({ variants: ["A", "B"], variantIndex: 0 }))).toEqual({
      variants: ["B"],
      variantIndex: 0,
    });
  });
});

describe("群聊", () => {
  const cards = [card({ id: "c1", name: "艾莉丝" }), card({ id: "c2", name: "鲍勃" })];

  it("isGroupConversation / groupSpeakerId（手动 activeCharId、自动 queueIndex 取模）", () => {
    expect(isGroupConversation(conv())).toBe(false);
    const group = conv({ groupCharIds: ["c1", "c2"] });
    expect(isGroupConversation(group)).toBe(true);
    expect(groupSpeakerId(group)).toBe("c1");
    expect(groupSpeakerId({ ...group, activeCharId: "c2" })).toBe("c2");
    expect(groupSpeakerId({ ...group, activeCharId: "ghost" })).toBe("c1");
    expect(groupSpeakerId({ ...group, autoRespond: true, queueIndex: 1 })).toBe("c2");
    expect(groupSpeakerId({ ...group, autoRespond: true, queueIndex: 3 })).toBe("c2");
    expect(groupSpeakerId({ ...group, autoRespond: true, queueIndex: -1 })).toBe("c2");
    expect(groupSpeakerId(conv({ groupCharIds: [] }))).toBeNull();
  });

  it("resolveGroupSpeaker：迁移 model=角色名 → 【角色名】前缀剥离 → 模型名兜底", () => {
    const group = conv({ groupCharIds: ["c1", "c2"], character_name: "艾莉丝、鲍勃" });
    const migrated = resolveGroupSpeaker(message({ model: "鲍勃", content: "哈哈" }), group, cards);
    expect(migrated).toEqual({ speakerId: "c2", name: "鲍勃", text: "哈哈" });
    const prefixed = resolveGroupSpeaker(message({ content: "【艾莉丝】你好呀" }), group, cards);
    expect(prefixed).toEqual({ speakerId: "c1", name: "艾莉丝", text: "你好呀" });
    const fallback = resolveGroupSpeaker(
      message({ model: "神秘模型", content: "嗯" }),
      group,
      cards
    );
    expect(fallback).toEqual({ speakerId: null, name: "神秘模型", text: "嗯" });
    const unknown = resolveGroupSpeaker(message({ content: "嗯" }), group, cards);
    expect(unknown.name).toBeNull();
  });
});

describe("心情（角色表情）", () => {
  const emoCard = card({
    extensions: {
      emotions: {
        happy: { name: "开心" },
        sad: { name: "难过" },
        custom: { name: "自定义" },
      },
    },
  });

  it("detectMood 按情绪键名/关键词命中，无情绪配置返回 null", () => {
    expect(detectMood("今天真开心！", emoCard)).toEqual({ key: "happy", label: "开心" });
    expect(detectMood("I am happy now", emoCard)?.key).toBe("happy");
    expect(detectMood("难过地低下头", emoCard)).toEqual({ key: "sad", label: "难过" });
    expect(detectMood("播放 happy 音乐", card())).toBeNull();
    expect(detectMood("", emoCard)).toBeNull();
    expect(detectMood("平淡的话", card({ extensions: {} }))).toBeNull();
  });

  it("moodImagePath 指向 avatars/emotions/<cardId>/<key>.png；无头像或无情绪返回 null", () => {
    expect(moodImagePath(emoCard, "happy")).toBe(
      "C:/mock/files/characters/avatars/emotions/c1/happy.png"
    );
    expect(moodImagePath(emoCard, "unknown")).toBeNull();
    expect(moodImagePath(card({ avatarPath: "" }), "happy")).toBeNull();
  });

  it("conversationMood 取最后一条 assistant（群聊按发言者角色卡）", () => {
    const messages = [message({ id: "a1", content: "难过", variants: null })];
    expect(conversationMood(conv(), [emoCard], messages).mood).toEqual({
      key: "sad",
      label: "难过",
    });
    const group = conv({ groupCharIds: ["c1", "c2"] });
    const cards = [emoCard, card({ id: "c2", name: "鲍勃" })];
    const mood = conversationMood(group, cards, [
      message({ id: "a2", model: "鲍勃", content: "开心！" }),
    ]);
    expect(mood.card?.id).toBe("c2");
    expect(mood.mood).toBeNull();
    expect(conversationMood(conv(), [emoCard], []).mood).toBeNull();
  });
});

describe("错误分类", () => {
  it("四类已知错误码（code 直给或消息启发）", () => {
    expect(classifyError({ code: "MISSING_CREDENTIAL", message: "no key" })).toMatchObject({
      kind: "MISSING_CREDENTIAL",
      known: "MISSING_CREDENTIAL",
    });
    expect(classifyError(new Error("401 Unauthorized: invalid api key"))).toMatchObject({
      kind: "MISSING_CREDENTIAL",
    });
    expect(classifyError({ code: "NO_MODEL", message: "x" })).toMatchObject({ kind: "NO_MODEL" });
    expect(classifyError({ code: "agent-preset/no-default", message: "no default" })).toMatchObject(
      { kind: "NO_MODEL" }
    );
    expect(
      classifyError({
        code: "NO_ADAPTER",
        message: 'no adapter registered for provider "mc-deepseek-b99ac4"',
      })
    ).toMatchObject({
      kind: "NO_MODEL",
      known: "NO_MODEL",
    });
    expect(
      classifyError({ code: "llm/no-adapter", message: 'no adapter registered for provider "x"' })
    ).toMatchObject({
      kind: "NO_MODEL",
    });
    expect(classifyError({ code: "RATE_LIMIT", message: "x" })).toMatchObject({
      kind: "RATE_LIMIT",
    });
    expect(
      classifyError({ code: "gateway/internal", message: "HTTP 429 too many requests" })
    ).toMatchObject({ kind: "RATE_LIMIT" });
    expect(classifyError({ code: "SCHEMA_TOO_NEW", message: "x" })).toMatchObject({
      kind: "SCHEMA_TOO_NEW",
    });
    expect(
      classifyError({
        code: "chat/storage-unavailable",
        message:
          "domain could not be opened (tavern): stored version 2 is not accepted by version 1",
      })
    ).toMatchObject({ kind: "SCHEMA_TOO_NEW" });
  });

  it("session/not-found → sessionMissing；kernel/* → kernel；其余 generic", () => {
    expect(
      classifyError({ code: "session/not-found", message: "session not found" })
    ).toMatchObject({ kind: "sessionMissing", known: null });
    expect(classifyError({ code: "kernel/starting", message: "kernel is starting" })).toMatchObject(
      { kind: "kernel" }
    );
    expect(classifyError({ code: "mock/not-found", message: "x" })).toMatchObject({
      kind: "unknown",
    });
    expect(classifyError("plain failure")).toMatchObject({
      kind: "unknown",
      message: "plain failure",
    });
    expect(classifyError(undefined)).toMatchObject({ message: "unknown error" });
  });

  it("errorKindKey / errorDetailText / isSoftWaitError", () => {
    expect(errorKindKey("MISSING_CREDENTIAL")).toBe("panel.roleplay.error.MISSING_CREDENTIAL");
    expect(errorKindKey("NO_MODEL")).toBe("panel.roleplay.error.NO_MODEL");
    expect(errorKindKey("RATE_LIMIT")).toBe("panel.roleplay.error.RATE_LIMIT");
    expect(errorKindKey("SCHEMA_TOO_NEW")).toBe("panel.roleplay.error.SCHEMA_TOO_NEW");
    expect(errorKindKey("sessionMissing")).toBe("panel.roleplay.error.sessionMissing");
    expect(errorKindKey("kernel")).toBe("panel.roleplay.error.kernel");
    expect(errorKindKey("unknown")).toBe("panel.roleplay.error.generic");
    expect(errorDetailText({ code: "E1", message: "boom", kind: "unknown", known: null })).toBe(
      "E1: boom"
    );
    expect(errorDetailText({ code: "E1", message: "E1", kind: "unknown", known: null })).toBe("E1");
    expect(errorDetailText({ code: "", message: "boom", kind: "unknown", known: null })).toBe(
      "boom"
    );
    expect(isSoftWaitError(classifyError({ code: "session/wait-timeout", message: "x" }))).toBe(
      true
    );
    expect(isSoftWaitError(classifyError({ code: "session/not-found", message: "x" }))).toBe(false);
  });
});

describe("世界书 / 上下文预览", () => {
  const records: LorebookRecord[] = [
    { id: "lb1", name: "图书馆", entries: [{ keys: ["森林"], content: "精灵森林在北方" }] },
    { id: "lb2", name: "未启用", entries: [{ keys: ["森林"], content: "不应命中" }] },
  ];
  const persona1 = persona("p1", "旅人", { lorebookIds: ["lb2"] });

  it("resolveActiveLorebooks 合并来源并去重（主书 / 全局启用 / Persona / 会话 / 角色卡）", () => {
    const cards = [
      card({
        character_book: { name: "内嵌书", entries: [] },
        lorebookIds: ["lb1"],
      }),
    ];
    const c = conv({ lorebookIds: ["lb1"] });
    const active = resolveActiveLorebooks({
      global: emptyGlobal({
        globalLorebook: { name: "主书", entries: [] },
        enabledLorebookIds: ["lb1"],
      }),
      records,
      persona: persona1,
      conv: c,
      cards,
    });
    expect(active.map((a) => a.id)).toEqual(["__main__", "lb1", "lb2", "card:c1"]);
    expect(active[1]?.sources).toEqual(["enabled", "conversation", "card"]);
    expect(active[2]?.sources).toEqual(["persona"]);
  });

  it("personaForConversation：会话绑定优先，回退全局 activePersonaId", () => {
    expect(
      personaForConversation(
        conv({ persona_id: "p1" }),
        [persona1],
        emptyGlobal({ activePersonaId: "p2" })
      )?.id
    ).toBe("p1");
    expect(
      personaForConversation(
        conv({ persona_id: null }),
        [persona1],
        emptyGlobal({ activePersonaId: "p1" })
      )?.id
    ).toBe("p1");
    expect(
      personaForConversation(
        conv({ persona_id: "ghost" }),
        [persona1],
        emptyGlobal({ activePersonaId: null })
      )
    ).toBeNull();
  });

  it("previewLorebookActivation：激活书按输入命中；未激活书无文本", () => {
    const rows = previewLorebookActivation({
      global: emptyGlobal({ enabledLorebookIds: ["lb1"] }),
      records,
      persona: null,
      conv: conv(),
      cards: [card()],
      messages: [message({ role: "user", content: "我们去森林吧" })],
      currentInput: "出发",
    });
    expect(rows.map((r) => r.id)).toEqual(["lb1", "lb2"]);
    expect(rows[0]).toMatchObject({ active: true, sources: ["enabled"], entries: 1 });
    expect(rows[0]?.text).toContain("精灵森林在北方");
    expect(rows[1]).toMatchObject({ active: false, text: "", tokens: 0 });
  });

  it("buildContextPreview 单聊：三段 + 深度提示 + 动态注入项统计", () => {
    const preview = buildContextPreview({
      conv: conv({
        summary: "前情提要",
        pinned: "伏笔A",
        note: "作者注内容",
        variables: { a: "1", b: "2" },
        attachments: [{ name: "设定", content: "内容" }],
      }),
      cards: [card({ depth_prompt: { depth: 2, prompt: "深度提示内容" }, lorebookIds: ["lb1"] })],
      personas: [],
      global: emptyGlobal({ enabledLorebookIds: ["lb1"] }),
      records,
      messages: [message({ role: "user", content: "森林里有什么" })],
      currentInput: "继续探索",
    });
    expect(preview.mode).toBe("single");
    expect(preview.segments.map((s) => s.key)).toEqual(["stable", "lorebook", "summary", "depth"]);
    expect(preview.segments[0]?.text).toContain("艾莉丝");
    expect(preview.segments[1]?.text).toContain("精灵森林在北方");
    expect(preview.segments[2]?.text).toContain("前情提要");
    expect(preview.segments[3]?.text).toBe("深度提示内容");
    expect(preview.totalTokens).toBe(preview.segments.reduce((sum, s) => sum + s.tokens, 0));
    expect(preview.lorebookIds).toEqual(["lb1"]);
    expect(preview.dynamic).toEqual({
      pinnedChars: 3,
      noteChars: 5,
      variableCount: 2,
      attachmentCount: 1,
    });
  });

  it("buildContextPreview 群聊：列出全部成员并带当前发言者；缺卡 → none", () => {
    const group = conv({ groupCharIds: ["c1", "c2"], activeCharId: "c2" });
    const cards = [card(), card({ id: "c2", name: "鲍勃" })];
    const preview = buildContextPreview({
      conv: group,
      cards,
      personas: [],
      global: emptyGlobal(),
      records: [],
      messages: [],
      currentInput: "",
    });
    expect(preview.mode).toBe("group");
    expect(preview.segments[0]?.text).toContain("艾莉丝");
    expect(preview.segments[0]?.text).toContain("鲍勃");
    expect(preview.segments[0]?.text).toContain("这一轮轮到 鲍勃 发言");
    const none = buildContextPreview({
      conv: conv({ character_id: "ghost" }),
      cards,
      personas: [],
      global: emptyGlobal(),
      records: [],
      messages: [],
      currentInput: "",
    });
    expect(none.mode).toBe("none");
    expect(none.segments).toEqual([]);
  });
});

describe("侧栏分组 / 标题 / 排序 / 过滤", () => {
  const cards = [card(), card({ id: "c2", name: "鲍勃" })];
  const a = conv({ sessionId: "s1", character_id: "c1", updated_at: "2025-03-01T00:00:00.000Z" });
  const b = conv({
    sessionId: "s2",
    character_id: "c2",
    updated_at: "2025-05-01T00:00:00.000Z",
    title: "鲍勃的冒险",
  });
  const g = conv({
    sessionId: "s3",
    groupCharIds: ["c1", "c2"],
    character_name: "艾莉丝、鲍勃",
    updated_at: "2025-04-01T00:00:00.000Z",
  });

  it("conversationTitle：title 优先，否则角色卡名 / 群成员名 / sessionId", () => {
    expect(conversationTitle(a, cards)).toBe("艾莉丝");
    expect(conversationTitle(b, cards)).toBe("鲍勃的冒险");
    expect(conversationTitle(g, cards)).toBe("艾莉丝、鲍勃");
    expect(
      conversationTitle(conv({ sessionId: "s9", character_id: "ghost", character_name: "" }), cards)
    ).toBe("ghost");
    expect(
      conversationTitle(conv({ sessionId: "s9", character_id: "", character_name: "" }), cards)
    ).toBe("s9");
  });

  it("groupConversations：按角色分组，群聊单独成组", () => {
    const groups = groupConversations(sortConversations([a, b, g]), cards, "未知");
    expect(groups.map((x) => x.key)).toEqual(["char:c2", "group:s3", "char:c1"]);
    expect(groups[0]?.title).toBe("鲍勃");
    expect(groups[1]?.cardId).toBeNull();
    expect(groups[2]?.conversations.map((c) => c.sessionId)).toEqual(["s1"]);
  });

  it("filterConversations：按标题 / 角色名 / sessionId 过滤；空查询全量", () => {
    expect(filterConversations([a, b, g], cards, "")).toHaveLength(3);
    expect(filterConversations([a, b, g], cards, "冒险").map((c) => c.sessionId)).toEqual(["s2"]);
    expect(filterConversations([a, b, g], cards, "鲍勃").map((c) => c.sessionId)).toEqual([
      "s2",
      "s3",
    ]);
    expect(filterConversations([a, b, g], cards, "s1").map((c) => c.sessionId)).toEqual(["s1"]);
    expect(filterConversations([a, b, g], cards, "不存在")).toEqual([]);
  });

  it("toggleId 去重追加 / 移除", () => {
    expect(toggleId(["a", "b"], "c", true)).toEqual(["a", "b", "c"]);
    expect(toggleId(["a", "b"], "a", true)).toEqual(["b", "a"]);
    expect(toggleId(["a", "b"], "a", false)).toEqual(["b"]);
  });
});

describe("新建会话记录 / 开场白", () => {
  const cards = [
    card({ first_mes: "你好，{{user}}，我是{{char}}。" }),
    card({ id: "c2", name: "鲍勃", first_mes: "我是{{char}}。" }),
  ];

  it("buildNewConversationRecord 单聊字段完整", () => {
    const record = buildNewConversationRecord({
      sessionId: "session-new-1",
      cardIds: ["c1"],
      cards,
      personaId: "p1",
      now: "2026-01-01T00:00:00.000Z",
    });
    expect(record).toMatchObject({
      sessionId: "session-new-1",
      id: "session-new-1",
      character_id: "c1",
      character_name: "艾莉丝",
      persona_id: "p1",
      groupCharIds: [],
      activeCharId: "c1",
      autoRespond: false,
      queueIndex: 0,
      title: "艾莉丝",
      variables: {},
      lorebookIds: [],
      summary: "",
      messageMeta: {},
      created_at: "2026-01-01T00:00:00.000Z",
    });
    expect(record["messages"]).toBeUndefined();
  });

  it("buildNewConversationRecord 群聊：成员列表 / 首个发言者 / 标题", () => {
    const record = buildNewConversationRecord({
      sessionId: "session-new-2",
      cardIds: ["c1", "c2"],
      cards,
      personaId: null,
      now: "2026-01-01T00:00:00.000Z",
    });
    expect(record["groupCharIds"]).toEqual(["c1", "c2"]);
    expect(record["activeCharId"]).toBe("c1");
    expect(record["character_id"]).toBe("c1");
    expect(record["character_name"]).toBe("艾莉丝、鲍勃");
    expect(record["title"]).toBe("👥 艾莉丝、鲍勃");
    expect(record["autoRespond"]).toBe(false);
  });

  it("greetingFor 替换 {{user}}/{{char}}；无 first_mes 返回 null", () => {
    expect(greetingFor(conv(), cards, persona("p1", "旅人"))).toBe("你好，旅人，我是艾莉丝。");
    expect(greetingFor(conv(), cards, null)).toBe("你好，User，我是艾莉丝。");
    const silent = card({ id: "c3", name: "沉默", first_mes: "" });
    expect(
      greetingFor(conv({ character_id: "c3" }), [...cards, silent], persona("p1", "旅人"))
    ).toBeNull();
    expect(greetingFor(conv({ character_id: "ghost" }), cards, persona("p1", "旅人"))).toBeNull();
    expect(greetingFor(conv({ groupCharIds: ["c1", "c2"] }), cards, persona("p1", "旅人"))).toBe(
      "你好，旅人，我是艾莉丝。\n\n我是鲍勃。"
    );
  });
});
