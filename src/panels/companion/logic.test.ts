// panels/companion/logic.test.ts — 纯函数单测（W9-E）：wire 归一 / 会话事件 → 消息 / 错误分类 / 情绪-亲密度-心情辅助。
import { describe, expect, it } from "vitest";
import { KernelRpcError } from "@/kernel/types";
import * as logic from "./logic";

const rec = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "c1",
  name: "小满",
  personaPrompt: "温柔",
  voice: { engine: "sapi", rate: 1, pitch: 0, volume: 90, voiceId: "Huihui" },
  affinity: 26,
  level: 2,
  levelLabel: "朋友",
  emotion: { valence: 0.65, arousal: 0.55, label: "happy", updatedAt: "t" },
  memoryAutoExtract: true,
  proactive: true,
  diaryEnabled: true,
  sessionId: "s1",
  sessionIds: ["s1"],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  ...over,
});

describe("companion/logic · 归一", () => {
  it("normalizeCompanionView：缺失/坏形状返回 null；合法记录补齐默认并保留可选字段", () => {
    expect(logic.normalizeCompanionView(null)).toBeNull();
    expect(logic.normalizeCompanionView({ name: "无 id" })).toBeNull();
    const view = logic.normalizeCompanionView(rec({ speechStyle: "简短", characterId: "card1" }));
    expect(view).not.toBeNull();
    expect(view?.name).toBe("小满");
    expect(view?.voice).toEqual({
      engine: "sapi",
      rate: 1,
      pitch: 0,
      volume: 90,
      voiceId: "Huihui",
    });
    expect(view?.speechStyle).toBe("简短");
    expect(view?.characterId).toBe("card1");
    expect(view?.emotion.label).toBe("happy");
    expect(view?.sessionId).toBe("s1");

    const sparse = logic.normalizeCompanionView({ id: "c2", name: "阿青" });
    expect(sparse?.voice).toEqual({ engine: "sapi", rate: 0, pitch: 0, volume: 100 });
    expect(sparse?.affinity).toBe(0);
    expect(sparse?.level).toBe(0);
    expect(sparse?.levelLabel).toBe("初识");
    expect(sparse?.emotion).toEqual({ valence: 0, arousal: 0.3, label: "calm", updatedAt: "" });
    expect(sparse?.memoryAutoExtract).toBe(true);
    expect(sparse?.sessionId).toBeNull();
    expect(sparse?.sessionIds).toEqual([]);
  });

  it("normalizeCompanionList / normalizeChatConfig / normalizeSettings / normalizeHealth", () => {
    const list = logic.normalizeCompanionList({ companions: [rec(), { bad: true }], total: 2 });
    expect(list.companions).toHaveLength(1);
    expect(list.total).toBe(1);

    const cfg = logic.normalizeChatConfig({
      companion: rec(),
      agentPreset: "mychat-companion",
      sessionId: "s1",
      greeting: "早上好呀",
      voice: { engine: "none", rate: 0, pitch: 0, volume: 100 },
      memoryAutoExtract: false,
      diaryEnabled: false,
      proactive: false,
      injectionMaxBytes: 8192,
      healthHint: "起来走走",
    });
    expect(cfg.greeting).toBe("早上好呀");
    expect(cfg.voice.engine).toBe("none");
    expect(cfg.memoryAutoExtract).toBe(false);
    expect(cfg.healthHint).toBe("起来走走");
    expect(() => logic.normalizeChatConfig({})).toThrow(logic.CompanionBadResponseError);

    expect(logic.normalizeSettings(null)).toEqual(logic.DEFAULT_COMPANION_SETTINGS);
    expect(
      logic.normalizeSettings({ healthHintsEnabled: false, dailyAffinityCap: 0 })
    ).toMatchObject({
      healthHintsEnabled: false,
      dailyAffinityCap: 0,
      diaryAutoEnabled: true,
    });

    expect(logic.normalizeHealth(null)).toBeNull();
    expect(logic.normalizeHealth({ name: "无 id" })).toBeNull();
    const health = logic.normalizeHealth({
      companionId: "c1",
      name: "小满",
      affinity: 31,
      level: 2,
      levelLabel: "朋友",
      nextThreshold: 45,
      progress: 0.3,
      dailyGained: 2,
      dailyCap: 30,
      capped: false,
      interactionsToday: 3,
      lateNight: false,
      longSession: false,
      healthHint: "别太累啦",
    });
    expect(health?.healthHint).toBe("别太累啦");
    expect(health?.dailyGained).toBe(2);
    expect(health?.emotion.label).toBe("calm");
  });

  it("normalizeDiaries / normalizeMoodLogs / normalizeProactiveList / normalizeMemories / normalizeMemoryHits / normalizeCards", () => {
    const diaries = logic.normalizeDiaries({
      diaries: [
        {
          id: "d1",
          companionId: "c1",
          date: "2026-01-02",
          summaryMd: "# 日记",
          createdAt: "t",
          auto: true,
        },
        { id: "" },
      ],
      total: 2,
    });
    expect(diaries.diaries).toHaveLength(1);
    expect(diaries.diaries[0]?.auto).toBe(true);

    const moods = logic.normalizeMoodLogs({
      moodLogs: [
        {
          id: "m1",
          companionId: "c1",
          date: "2026-01-02",
          label: "很开心",
          score: 9,
          note: "晴",
          createdAt: "t",
        },
      ],
    });
    expect(moods.moodLogs[0]?.score).toBe(2); // clamp 到 -2..2
    expect(moods.moodLogs[0]?.note).toBe("晴");

    const pro = logic.normalizeProactiveList({
      proactive: [
        { id: "p1", companionId: "c1", kind: "morning", text: "早安", enabled: true },
        { id: "p2", companionId: "c1", kind: "weird", text: "?", enabled: false },
      ],
    });
    expect(pro.proactive[0]?.kind).toBe("morning");
    expect(pro.proactive[1]?.kind).toBe("custom");
    expect(pro.proactive[1]?.enabled).toBe(false);

    const memories = logic.normalizeMemories({
      memories: [
        {
          id: "m1",
          content: "喜欢猫",
          tags: ["companion:c1"],
          enabled: true,
          weight: 1,
          hasEmbedding: true,
        },
      ],
      total: 1,
    });
    expect(memories[0]?.tags).toEqual(["companion:c1"]);
    expect(memories[0]?.hasEmbedding).toBe(true);

    const hits = logic.normalizeMemoryHits({
      results: [
        {
          id: "m1",
          content: "喜欢猫",
          tags: [],
          similarity: 0.8,
          score: 0.6,
          weight: 1,
          updatedAt: "t",
        },
      ],
    });
    expect(hits[0]?.similarity).toBe(0.8);

    const cards = logic.normalizeCards([
      { id: "card1", name: "阿青", description: "剑客", personality: "寡言", tags: ["古风"] },
      { name: "无 id" },
      null,
    ]);
    expect(cards).toEqual([
      { id: "card1", name: "阿青", description: "剑客", personality: "寡言", tags: ["古风"] },
    ]);
  });
});

describe("companion/logic · 错误分类", () => {
  it("精确码优先：kernel / session 缺失 / 伙伴不存在 / 已存在 / 记忆·定时·宿主 / 参数", () => {
    expect(logic.classifyError(new KernelRpcError("kernel/starting", "x"))).toBe("kernel");
    expect(logic.classifyError(new KernelRpcError("permission/denied", "x"))).toBe("kernel");
    expect(logic.classifyError(new KernelRpcError("session/not-found", "x"))).toBe(
      "sessionMissing"
    );
    expect(logic.classifyError(new KernelRpcError("companion/not-found", "x"))).toBe("notFound");
    expect(logic.classifyError(new KernelRpcError("companion/already-exists", "x"))).toBe(
      "alreadyExists"
    );
    expect(logic.classifyError(new KernelRpcError("companion/memory-unavailable", "x"))).toBe(
      "memoryUnavailable"
    );
    expect(logic.classifyError(new KernelRpcError("companion/schedule-unavailable", "x"))).toBe(
      "scheduleUnavailable"
    );
    expect(logic.classifyError(new KernelRpcError("schedule/input-invalid", "x"))).toBe(
      "scheduleUnavailable"
    );
    expect(logic.classifyError(new KernelRpcError("host/unavailable", "x"))).toBe(
      "hostUnavailable"
    );
    expect(logic.classifyError(new KernelRpcError("companion/tts-failed", "x"))).toBe(
      "hostUnavailable"
    );
    expect(logic.classifyError(new KernelRpcError("companion/invalid-argument", "x"))).toBe(
      "invalid"
    );
    expect(logic.classifyError(new KernelRpcError("gateway/arguments-invalid", "x"))).toBe(
      "invalid"
    );
  });

  it("模式识别：模型未配置 / 凭据缺失 / 限流 / 未知 → generic；无 code → generic", () => {
    expect(logic.classifyError(new Error("boom"))).toBe("generic");
    expect(logic.classifyError({ code: "agent-preset/no-default", message: "no default" })).toBe(
      "model"
    );
    expect(logic.classifyError({ code: "llm/error", message: "NO_MODEL available" })).toBe("model");
    expect(
      logic.classifyError({ code: "llm/error", message: "MISSING_CREDENTIAL for route" })
    ).toBe("credential");
    expect(logic.classifyError({ code: "llm/error", message: "rate limit exceeded (429)" })).toBe(
      "rateLimit"
    );
    expect(logic.extractErrorCode({ code: "x/y" })).toBe("x/y");
    expect(logic.errorMessageOf(new Error("m"))).toBe("m");
    expect(logic.errorTitleKey("model")).toBe("panel.companion.error.title.model");
    expect(logic.errorHintKey("model")).toBe("panel.companion.error.hint.model");
  });
});

describe("companion/logic · 会话事件 → 消息", () => {
  const ev = (
    seq: number,
    type: string,
    data: unknown
  ): { type: string; seq: number; time: number; data: unknown } => ({
    type,
    seq,
    time: seq * 10,
    data,
  });

  it("extractMessages：只保留真人 user / 伙伴 assistant；跳过注入快照；schedule → proactive；空文本跳过", () => {
    const messages = logic.extractMessages([
      ev(1, "user/message", {
        id: "u1",
        content: [{ type: "text", text: "你好" }],
        source: { kind: "user" },
      }),
      ev(2, "user/message", {
        id: "inj",
        content: [{ type: "text", text: "【伙伴注入】" }],
        source: { kind: "mychat-companion" },
      }),
      ev(3, "user/message", {
        id: "ctx",
        content: [{ type: "text", text: "runtime" }],
        source: { kind: "runtime-context" },
      }),
      ev(4, "assistant/message", {
        message: {
          id: "a1",
          content: [
            { type: "reasoning", text: "想" },
            { type: "text", text: "你好呀" },
          ],
        },
      }),
      ev(5, "assistant/message", {
        message: { id: "a2", content: [{ type: "text", text: "  " }] },
      }),
      ev(6, "user/message", { id: "sched", content: "到点喝水啦", source: { kind: "schedule" } }),
      ev(7, "turn/end", { turn: 1, reason: { kind: "completed" } }),
    ]);
    expect(messages.map((m) => [m.role, m.kind, m.text])).toEqual([
      ["user", "chat", "你好"],
      ["assistant", "chat", "你好呀"],
      ["proactive", "proactive", "到点喝水啦"],
    ]);
    expect(messages[1]?.id).toBe("a1");
    expect(messages[0]?.time).toBe(10);
  });

  it("parseEventsPage / parseStreamFrame / parseWaitResult / mergeEvents 按 seq 去重合并", () => {
    const page = logic.parseEventsPage({
      records: [
        {
          type: "event",
          event: ev(1, "user/message", { id: "u1", content: "hi", source: { kind: "user" } }),
        },
        {
          type: "event",
          event: ev(2, "assistant/message", { message: { id: "a1", content: "yo" } }),
        },
      ],
      cursor: 2,
    });
    expect(page.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(page.cursor).toBe(2);
    expect(logic.parseStreamFrame({ type: "ready" })).toBeNull();
    expect(logic.parseStreamFrame({ type: "event", event: ev(3, "turn/end", {}) })?.seq).toBe(3);

    const waited = logic.parseWaitResult({
      reason: "idle",
      output: {
        records: [
          { type: "event", event: ev(2, "x", {}) },
          { type: "event", event: ev(3, "y", {}) },
        ],
      },
    });
    expect(waited.reason).toBe("idle");
    expect(waited.events.map((e) => e.seq)).toEqual([2, 3]);

    const merged = logic.mergeEvents(page.events, waited.events);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(logic.mergeEvents(merged, [])).toBe(merged);
    expect(logic.maxSeqOf(merged)).toBe(3);
  });

  it("findTurnFailureAfter：error → {code,message}；aborted → aborted；completed → null；只看 afterSeq 之后", () => {
    const events = [
      ev(1, "turn/end", { reason: { kind: "error", error: { code: "old", message: "old" } } }),
      ev(2, "turn/end", {
        reason: { kind: "error", error: { code: "llm/rate-limit", message: "slow down" } },
      }),
    ];
    expect(logic.findTurnFailureAfter(events, 1)).toEqual({
      code: "llm/rate-limit",
      message: "slow down",
      aborted: false,
    });
    expect(logic.findTurnFailureAfter(events, 2)).toBeNull();
    expect(
      logic.findTurnFailureAfter(
        [ev(3, "turn/end", { reason: { kind: "aborted", reason: { kind: "user" } } })],
        -1
      )
    ).toEqual({ code: "", message: "", aborted: true });
    expect(
      logic.findTurnFailureAfter([ev(4, "turn/end", { reason: { kind: "completed" } })], -1)
    ).toBeNull();
  });

  it("buildPromptRequest / buildEventsRequest / nextRequestId 形状", () => {
    expect(logic.buildPromptRequest("s1", "早安", "r1")).toEqual({
      requestId: "r1",
      sessionId: "s1",
      mode: "queue",
      content: [{ type: "text", text: "早安" }],
    });
    expect(logic.buildEventsRequest("s1")).toEqual({
      address: { kind: "session", sessionId: "s1" },
      maxMessages: 200,
    });
    const id = logic.nextRequestId();
    expect(id).toMatch(/^cmp-/);
    expect(logic.nextRequestId()).not.toBe(id);
  });
});

describe("companion/logic · 展示辅助", () => {
  it("情绪：tone / arousalBand / emoji / 本地化文本（未知标签原样）", () => {
    expect(logic.emotionTone({ valence: 0.65 })).toBe("positive");
    expect(logic.emotionTone({ valence: 0.1 })).toBe("neutral");
    expect(logic.emotionTone({ valence: -0.5 })).toBe("negative");
    expect(logic.arousalBand({ arousal: 0.85 })).toBe("high");
    expect(logic.arousalBand({ arousal: 0.45 })).toBe("mid");
    expect(logic.arousalBand({ arousal: 0.1 })).toBe("low");
    expect(logic.emotionEmoji("happy")).toBe("😊");
    expect(logic.emotionEmoji("unknown-mood")).toBe("🙂");
    expect(logic.emotionLabelKey("Happy")).toBe("panel.companion.emotion.happy");
    expect(logic.emotionLabelKey("nope")).toBeNull();
    expect(logic.emotionText("happy", (k) => k)).toBe("happy"); // 未翻译回退原标签
    expect(logic.emotionText("happy", () => "开心")).toBe("开心");
    expect(logic.emotionText("custom-label", () => "x")).toBe("custom-label");
  });

  it("亲密度：levelForAffinity 阈值 / heartsFor / levelLabelKey / levelText", () => {
    expect([0, 9, 10, 24, 25, 44, 45, 64, 65, 84, 85, 100].map(logic.levelForAffinity)).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5,
    ]);
    expect(logic.heartsFor(0)).toEqual({ filled: 1, text: "♥♡♡♡♡" });
    expect(logic.heartsFor(2)).toEqual({ filled: 3, text: "♥♥♥♡♡" });
    expect(logic.heartsFor(5)).toEqual({ filled: 5, text: "♥♥♥♥♥" });
    expect(logic.levelLabelKey(3)).toBe("panel.companion.level.l3");
    expect(logic.levelText(3, "挚友", (k) => k)).toBe("挚友");
    expect(logic.levelText(3, "fallback", () => "Close friends")).toBe("Close friends");
  });

  it("心情/快捷动作/声线/whisper 状态", () => {
    expect(logic.MOOD_OPTIONS.map((m) => m.score)).toEqual([2, 1, 0, -1, -2]);
    expect(logic.moodOptionFor(5).score).toBe(2);
    expect(logic.moodOptionFor(-9).score).toBe(-2);
    expect(logic.moodOptionFor(0.4)).toMatchObject({
      label: "平静",
      labelKey: "panel.companion.mood.calm",
    });
    expect(logic.QUICK_ACTIONS.map((a) => a.id)).toEqual(["hug", "morning"]);

    expect(logic.voiceOptionsFor(null)).toEqual({});
    expect(
      logic.voiceOptionsFor({ engine: "sapi", rate: 3, pitch: 0, volume: 120, voiceId: " Huihui " })
    ).toEqual({
      rate: 3,
      volume: 100,
      voice: "Huihui",
    });
    expect(logic.parseWhisperStatus({ installed: true, modelPath: "C:/m.bin" })).toEqual({
      present: true,
      path: "C:/m.bin",
    });
    expect(logic.parseWhisperStatus({ model_present: true })).toEqual({ present: true, path: "" });
    expect(logic.parseWhisperStatus(null)).toEqual({ present: false, path: "" });
    expect(logic.parseWhisperStatus("garbage")).toEqual({ present: false, path: "" });
  });
});
