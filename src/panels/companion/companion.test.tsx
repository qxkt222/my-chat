// @vitest-environment jsdom
// panels/companion/companion.test.tsx — AI 伙伴面板组件/集成测试（W9-E，mock kernel 按真实 wire 形状断言）。
// 覆盖：内核未就绪占位 / 三态（加载 · 就绪 · 错误重试）/ 空态 / 从角色卡创建 / 新建伙伴（含校验）/
// 多伙伴切换 / 发消息（session/create → companion/chatConfig → session/prompt → session/wait → 气泡）/ 既有会话
// （session/events + session/state）/ 错误码 UI 与重试（含 turn/end 失败）/ 情绪·亲密度展示与回合后刷新 /
// 快捷动作 / 心情记录 reply / 健康提示 / 右抽屉（记忆 / 日记 / 心情记录 / 设置 + 主动问候）/ 语音 TTS（内核管道 +
// 宿主回退 + voice-disabled）/ 语音输入降级（whisper 缺失 / 文件转写 / 空转写 / 失败）/ 删除伙伴 / 会话日志缺失自愈。
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { KernelRpcError, type JsonObject, type JsonValue, type KernelInfo } from "@/kernel/types";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import { deferred } from "@/test/helpers";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import CompanionPanel from "./index";
import { companionV6Messages } from "@/lib/i18n/v6/companion";

type Rec = Record<string, unknown>;
const jv = (value: unknown): JsonValue => value as JsonValue;

// ── 测试夹具 ────────────────────────────────────────────────────────────────

function evUser(seq: number, text: string, kind = "user"): unknown {
  return {
    type: "event",
    event: {
      type: "user/message",
      seq,
      time: seq * 10,
      data: {
        id: `u${String(seq)}`,
        role: "user",
        content: [{ type: "text", text }],
        source: { kind },
      },
    },
  };
}

function evAssistant(seq: number, text: string): unknown {
  return {
    type: "event",
    event: {
      type: "assistant/message",
      seq,
      time: seq * 10,
      data: {
        turn: 1,
        step: 1,
        message: { id: `a${String(seq)}`, role: "assistant", content: [{ type: "text", text }] },
      },
    },
  };
}

function evTurnEnd(seq: number, reason: unknown): unknown {
  return {
    type: "event",
    event: { type: "turn/end", seq, time: seq * 10, data: { turn: 1, reason } },
  };
}

function eventSeq(item: unknown): number {
  const ev = (item as { event?: { seq?: unknown } }).event;
  return typeof ev?.seq === "number" ? ev.seq : -1;
}

function createBus(): PanelEventBus {
  const map = new Map<string, Set<(payload: unknown) => void>>();
  return {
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
}

interface CompanionRow {
  id: string;
  name: string;
  characterId?: string;
  personaPrompt: string;
  speechStyle?: string;
  greetingStyle?: string;
  voice: {
    engine: "sapi" | "sherpa" | "none";
    voiceId?: string;
    rate: number;
    pitch: number;
    volume: number;
  };
  affinity: number;
  emotion: { valence: number; arousal: number; label: string; updatedAt: string };
  memoryAutoExtract: boolean;
  proactive: boolean;
  diaryEnabled: boolean;
  sessionId: string | null;
  sessionIds: string[];
  createdAt: string;
  updatedAt: string;
}

const LEVELS: ReadonlyArray<[number, string]> = [
  [85, "羁绊"],
  [65, "知己"],
  [45, "挚友"],
  [25, "朋友"],
  [10, "熟悉"],
  [0, "初识"],
];

function levelOf(affinity: number): { level: number; label: string } {
  const order = [...LEVELS].reverse();
  let level = 0;
  let label = "初识";
  for (let i = 0; i < order.length; i += 1) {
    const entry = order[i];
    if (entry !== undefined && affinity >= entry[0]) {
      level = i;
      label = entry[1];
    }
  }
  return { level, label };
}

function makeCompanion(over: Partial<CompanionRow> = {}, index = 1): CompanionRow {
  return {
    id: over.id ?? `c${String(index)}`,
    name: over.name ?? "小满",
    personaPrompt: over.personaPrompt ?? "温柔的邻家女孩",
    voice: over.voice ?? { engine: "sapi", rate: 0, pitch: 0, volume: 100 },
    affinity: over.affinity ?? 12,
    emotion: over.emotion ?? {
      valence: 0.1,
      arousal: 0.3,
      label: "calm",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    memoryAutoExtract: over.memoryAutoExtract ?? true,
    proactive: over.proactive ?? true,
    diaryEnabled: over.diaryEnabled ?? true,
    sessionId: over.sessionId ?? null,
    sessionIds: over.sessionIds ?? [],
    createdAt: over.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: over.updatedAt ?? "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

function viewOf(row: CompanionRow): Rec {
  const lv = levelOf(row.affinity);
  return { ...row, level: lv.level, levelLabel: lv.label };
}

interface ReplySpec {
  text?: string;
  reason?: unknown;
}

interface WorldOptions {
  companions?: Partial<CompanionRow>[];
  cards?: Rec[];
  sessions?: Record<string, unknown[]>;
  memories?: Rec[];
  diaries?: Rec[];
  moodLogs?: Rec[];
  proactive?: Rec[];
  settings?: Partial<{
    healthHintsEnabled: boolean;
    dailyAffinityCap: number;
    lateNightStartHour: number;
    longSessionTurns: number;
    diaryAutoEnabled: boolean;
    memoryAutoEnabled: boolean;
  }>;
  healthHint?: string;
  greeting?: string;
  params?: string;
  kernelInfo?: Partial<KernelInfo>;
  locale?: PanelI18n["locale"];
  replyQueue?: ReplySpec[];
  replyText?: (text: string) => string;
}

interface World {
  mock: MockKernel;
  host: MockHost;
  navigate: ReturnType<typeof vi.fn>;
  bus: PanelEventBus;
  companions: Map<string, CompanionRow>;
  sessions: Map<string, unknown[]>;
  memories: Rec[];
  diaries: Rec[];
  moodLogs: Rec[];
  proactive: Rec[];
  settings: {
    healthHintsEnabled: boolean;
    dailyAffinityCap: number;
    lateNightStartHour: number;
    longSessionTurns: number;
    diaryAutoEnabled: boolean;
    memoryAutoEnabled: boolean;
  };
  cards: Rec[];
  replyQueue: ReplySpec[];
  pendingReply: Map<string, ReplySpec>;
  ttsCalls: Rec[];
  /** 非 null 时 session/wait 先等该 promise 再处理（模拟进行中的回合，用于测试中断）。 */
  waitGate: Promise<void> | null;
  params: string;
  locale: PanelI18n["locale"];
  healthHint: string;
  greeting: string;
  seq: number;
  callsOf: (ns: string, method: string) => JsonObject[];
  push: (sid: string, item: unknown) => void;
  nextSeq: (sid: string) => number;
  render: () => ReturnType<typeof render>;
}

function createWorld(opts: WorldOptions = {}): World {
  const mock = createMockKernel(opts.kernelInfo === undefined ? {} : { info: opts.kernelInfo });
  const host = createMockHost();
  const navigate = vi.fn();
  const companions = new Map<string, CompanionRow>();
  for (let i = 0; i < (opts.companions ?? []).length; i += 1) {
    const row = makeCompanion(opts.companions?.[i] ?? {}, i + 1);
    companions.set(row.id, row);
  }
  const sessions = new Map<string, unknown[]>();
  for (const [sid, list] of Object.entries(opts.sessions ?? {})) sessions.set(sid, [...list]);
  const memories: Rec[] = (opts.memories ?? []).map((m) => ({ ...m }));
  const diaries: Rec[] = (opts.diaries ?? []).map((d) => ({ ...d }));
  const moodLogs: Rec[] = (opts.moodLogs ?? []).map((m) => ({ ...m }));
  const proactive: Rec[] = (opts.proactive ?? []).map((p) => ({ ...p }));
  const settings = {
    healthHintsEnabled: true,
    dailyAffinityCap: 30,
    lateNightStartHour: 23,
    longSessionTurns: 12,
    diaryAutoEnabled: true,
    memoryAutoEnabled: true,
    ...opts.settings,
  };

  const world: World = {
    mock,
    host,
    navigate,
    bus: createBus(),
    companions,
    sessions,
    memories,
    diaries,
    moodLogs,
    proactive,
    settings,
    cards: (opts.cards ?? []).map((c) => ({ ...c })),
    replyQueue: [...(opts.replyQueue ?? [])],
    pendingReply: new Map<string, ReplySpec>(),
    ttsCalls: [],
    waitGate: null,
    params: opts.params ?? "",
    locale: opts.locale ?? "zh-CN",
    healthHint: opts.healthHint ?? "记得起来走走、喝口水。",
    greeting: opts.greeting ?? "早上好，我是小满。今天也要好好的呀。",
    seq: 0,
    callsOf: (ns, method) =>
      mock.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args),
    push: (sid, item) => {
      const list = sessions.get(sid) ?? [];
      list.push(item);
      sessions.set(sid, list);
    },
    nextSeq: (sid) => {
      let max = 0;
      for (const item of sessions.get(sid) ?? []) {
        const s = eventSeq(item);
        if (s > max) max = s;
      }
      return max + 1;
    },
    render: () => {
      const props: PanelProps = {
        panelId: "companion",
        params: new URLSearchParams(world.params),
        navigate,
        host: host.host,
        kernel: mock.client,
        i18n: { locale: world.locale, t: (key) => key },
        events: world.bus,
      };
      return render(<CompanionPanel {...props} />);
    },
  };

  const getRow = (id: string): CompanionRow => {
    const row = companions.get(id);
    if (row === undefined) throw new KernelRpcError("companion/not-found", `伙伴 ${id} 不存在`);
    return row;
  };

  // ── companion ns（按 kernel-companion 真实返回形状）──
  mock.handle("companion", "list", () =>
    jv({ companions: [...companions.values()].map(viewOf), total: companions.size })
  );
  mock.handle("companion", "get", (args) => {
    const row = companions.get(String(args["id"] ?? ""));
    return jv({ companion: row === undefined ? null : viewOf(row) });
  });
  mock.handle("companion", "create", (args) => {
    const input = (args["companion"] ?? {}) as Rec;
    const characterId = typeof input["characterId"] === "string" ? input["characterId"] : "";
    const card = world.cards.find((c) => c["id"] === characterId);
    let name = typeof input["name"] === "string" ? input["name"].trim() : "";
    let personaPrompt = typeof input["personaPrompt"] === "string" ? input["personaPrompt"] : "";
    if (card !== undefined) {
      if (personaPrompt === "")
        personaPrompt = String(card["personality"] ?? card["description"] ?? "角色卡设定");
      if (name === "") name = String(card["name"] ?? "");
    }
    if (name === "")
      throw new KernelRpcError("companion/invalid-argument", "companion.name 必须是非空字符串");
    world.seq += 1;
    const id = `comp-${String(world.seq)}`;
    const row = makeCompanion(
      {
        id,
        name,
        personaPrompt,
        voice: (input["voice"] as CompanionRow["voice"] | undefined) ?? {
          engine: "sapi",
          rate: 0,
          pitch: 0,
          volume: 100,
        },
        affinity: 0,
        sessionId: null,
        ...(characterId !== "" ? { characterId } : {}),
        ...(typeof input["speechStyle"] === "string" ? { speechStyle: input["speechStyle"] } : {}),
        ...(typeof input["greetingStyle"] === "string"
          ? { greetingStyle: input["greetingStyle"] }
          : {}),
      },
      world.seq + 1
    );
    companions.set(id, row);
    return jv({ companion: viewOf(row), created: true });
  });
  mock.handle("companion", "update", (args) => {
    const patch = (args["patch"] ?? {}) as Rec;
    const row = getRow(String(patch["id"] ?? ""));
    const next: CompanionRow = { ...row };
    if (typeof patch["name"] === "string") next.name = patch["name"];
    if (typeof patch["speechStyle"] === "string") next.speechStyle = patch["speechStyle"];
    if (typeof patch["greetingStyle"] === "string") next.greetingStyle = patch["greetingStyle"];
    if (patch["voice"] !== undefined) next.voice = patch["voice"] as CompanionRow["voice"];
    if (typeof patch["memoryAutoExtract"] === "boolean")
      next.memoryAutoExtract = patch["memoryAutoExtract"];
    if (typeof patch["proactive"] === "boolean") next.proactive = patch["proactive"];
    if (typeof patch["diaryEnabled"] === "boolean") next.diaryEnabled = patch["diaryEnabled"];
    companions.set(row.id, next);
    return jv({ companion: viewOf(next) });
  });
  mock.handle("companion", "delete", (args) => {
    const id = String(args["id"] ?? "");
    const existed = companions.delete(id);
    const before = {
      diaries: world.diaries.length,
      moodLogs: world.moodLogs.length,
      proactive: world.proactive.length,
    };
    world.diaries = world.diaries.filter((d) => d["companionId"] !== id);
    world.moodLogs = world.moodLogs.filter((m) => m["companionId"] !== id);
    world.proactive = world.proactive.filter((p) => p["companionId"] !== id);
    return jv({
      deleted: existed,
      removed: {
        diaries: before.diaries - world.diaries.length,
        moodLogs: before.moodLogs - world.moodLogs.length,
        proactive: before.proactive - world.proactive.length,
        schedules: 0,
      },
    });
  });
  mock.handle("companion", "setEmotion", (args) => {
    const row = getRow(String(args["id"] ?? ""));
    const emo = (args["emotion"] ?? {}) as Rec;
    row.emotion = {
      valence: Number(emo["valence"] ?? row.emotion.valence),
      arousal: Number(emo["arousal"] ?? row.emotion.arousal),
      label: String(emo["label"] ?? row.emotion.label),
      updatedAt: "2026-01-02T00:00:00.000Z",
    };
    return jv({ companion: viewOf(row), emotion: row.emotion });
  });
  mock.handle("companion", "addAffinity", (args) => {
    const row = getRow(String(args["id"] ?? ""));
    row.affinity = Math.max(0, Math.min(100, row.affinity + Number(args["delta"] ?? 0)));
    return jv({
      companion: viewOf(row),
      requested: args["delta"],
      gained: args["delta"],
      capped: false,
      levelUp: false,
      healthHint: world.healthHint,
    });
  });
  mock.handle("companion", "chatConfig", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const row = getRow(String(req["companionId"] ?? ""));
    if (typeof req["sessionId"] === "string" && req["sessionId"] !== "") {
      row.sessionId = req["sessionId"];
      if (!row.sessionIds.includes(req["sessionId"]))
        row.sessionIds = [...row.sessionIds, req["sessionId"]];
    }
    return jv({
      companion: viewOf(row),
      agentPreset: "mychat-companion",
      sessionId: row.sessionId,
      greeting: world.greeting,
      voice: row.voice,
      memoryAutoExtract: row.memoryAutoExtract,
      diaryEnabled: row.diaryEnabled,
      proactive: row.proactive,
      injectionMaxBytes: 8192,
      healthHint: world.settings.healthHintsEnabled ? world.healthHint : null,
    });
  });
  mock.handle("companion", "moodLog", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const row = getRow(String(req["companionId"] ?? ""));
    const score = Math.max(-2, Math.min(2, Number(req["score"] ?? 0)));
    world.seq += 1;
    const mood = {
      id: `mood-${String(world.seq)}`,
      companionId: row.id,
      date: "2026-01-02",
      label: String(req["label"] ?? ""),
      score,
      createdAt: "2026-01-02T09:00:00.000Z",
    };
    world.moodLogs.unshift(mood);
    const reply =
      score >= 2
        ? "看到你今天这么开心，我也跟着高兴起来了！"
        : score <= -2
          ? "抱抱你。难过的时候不用硬撑。"
          : "我在呢。";
    row.emotion =
      score >= 1
        ? { valence: 0.8, arousal: 0.6, label: "happy", updatedAt: "2026-01-02T09:00:00.000Z" }
        : score <= -1
          ? { valence: -0.5, arousal: 0.35, label: "sad", updatedAt: "2026-01-02T09:00:00.000Z" }
          : { valence: 0.15, arousal: 0.3, label: "calm", updatedAt: "2026-01-02T09:00:00.000Z" };
    return jv({ moodLog: mood, reply, companion: viewOf(row) });
  });
  mock.handle("companion", "listMoodLogs", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const cid = typeof req["companionId"] === "string" ? req["companionId"] : "";
    const list = world.moodLogs.filter((m) => cid === "" || m["companionId"] === cid);
    return jv({ moodLogs: list, total: list.length });
  });
  mock.handle("companion", "deleteMoodLog", (args) => {
    const id = String(args["id"] ?? "");
    const before = world.moodLogs.length;
    world.moodLogs = world.moodLogs.filter((m) => m["id"] !== id);
    return jv({ deleted: world.moodLogs.length < before });
  });
  mock.handle("companion", "diaryGenerate", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const row = getRow(String(req["companionId"] ?? ""));
    const date = typeof req["date"] === "string" ? req["date"] : "2026-01-02";
    const id = `diary-${row.id}-${date}`;
    const existing = world.diaries.find((d) => d["id"] === id);
    const diary = {
      id,
      companionId: row.id,
      date,
      summaryMd:
        typeof req["summaryMd"] === "string"
          ? req["summaryMd"]
          : `# ${date} · 和${row.name}的一天\n\n## 聊过的话题\n\n- 今天聊了聊日常。`,
      createdAt: "2026-01-02T22:00:00.000Z",
      auto: req["auto"] === true,
    };
    world.diaries = [diary, ...world.diaries.filter((d) => d["id"] !== id)];
    return jv({ diary, created: existing === undefined });
  });
  mock.handle("companion", "listDiaries", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const cid = typeof req["companionId"] === "string" ? req["companionId"] : "";
    const list = world.diaries.filter((d) => cid === "" || d["companionId"] === cid);
    return jv({ diaries: list, total: list.length });
  });
  mock.handle("companion", "deleteDiary", (args) => {
    const id = String(args["id"] ?? "");
    const before = world.diaries.length;
    world.diaries = world.diaries.filter((d) => d["id"] !== id);
    return jv({ deleted: world.diaries.length < before });
  });
  mock.handle("companion", "proactiveCreate", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const row = getRow(String(req["companionId"] ?? ""));
    world.seq += 1;
    const record = {
      id: `pro-${String(world.seq)}`,
      companionId: row.id,
      scheduleId: `sch-${String(world.seq)}`,
      kind: String(req["kind"] ?? "custom"),
      text: typeof req["text"] === "string" && req["text"] !== "" ? req["text"] : "默认问候语",
      enabled: req["enabled"] !== false,
      title: `问候 · ${row.name}`,
      timing: {
        kind: "daily",
        daily: {
          time: typeof req["time"] === "string" ? req["time"] : "08:00:00",
          time_zone: "UTC",
        },
      },
      sessionId: row.sessionId,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      deliveryCount: 0,
    };
    world.proactive.push(record);
    return jv({ proactive: record, scheduled: true, scheduleId: record.scheduleId });
  });
  mock.handle("companion", "listProactive", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const cid = typeof req["companionId"] === "string" ? req["companionId"] : "";
    const list = world.proactive.filter((p) => cid === "" || p["companionId"] === cid);
    return jv({ proactive: list, total: list.length });
  });
  mock.handle("companion", "updateProactive", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const patch = (req["patch"] ?? {}) as Rec;
    let updated: Rec | null = null;
    world.proactive = world.proactive.map((p) => {
      if (p["id"] !== req["id"]) return p;
      updated = { ...p, ...patch };
      return updated;
    });
    return jv({ proactive: updated, scheduleUpdated: true });
  });
  mock.handle("companion", "deleteProactive", (args) => {
    const id = String(args["id"] ?? "");
    const before = world.proactive.length;
    world.proactive = world.proactive.filter((p) => p["id"] !== id);
    return jv({ deleted: world.proactive.length < before, scheduleRemoved: true });
  });
  mock.handle("companion", "ttsSpeak", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    world.ttsCalls.push(req);
    const row =
      req["companionId"] === undefined ? undefined : companions.get(String(req["companionId"]));
    if (row !== undefined && row.voice.engine === "none") {
      return jv({
        spoken: false,
        engine: "none",
        reason: "voice-disabled",
        params: null,
        companionId: row.id,
      });
    }
    return jv({
      spoken: true,
      engine: "sapi",
      params: {
        text: String(req["text"] ?? ""),
        rate: row?.voice.rate ?? 0,
        volume: row?.voice.volume ?? 100,
      },
      companionId: row?.id ?? null,
    });
  });
  mock.handle("companion", "remember", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    world.seq += 1;
    const tags = [
      `companion:${String(req["companionId"] ?? "")}`,
      ...(Array.isArray(req["tags"]) ? (req["tags"] as string[]) : []),
    ];
    const memory = {
      id: `mem-${String(world.seq)}`,
      content: String(req["content"] ?? ""),
      tags,
      enabled: true,
      weight: 1,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      hasEmbedding: true,
    };
    world.memories.push(memory);
    return jv({ memory, created: true, tags });
  });
  mock.handle("companion", "recall", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const tag = `companion:${String(req["companionId"] ?? "")}`;
    const query = String(req["query"] ?? "");
    const results = world.memories
      .filter(
        (m) =>
          Array.isArray(m["tags"]) &&
          (m["tags"] as string[]).includes(tag) &&
          String(m["content"] ?? "").includes(query)
      )
      .map((m) => ({ ...m, similarity: 0.91, score: 0.8 }));
    return jv({ query, results, total: results.length });
  });
  mock.handle("companion", "extractMemory", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const tag = `companion:${String(req["companionId"] ?? "")}`;
    const content = "喜欢下雨天";
    const dup = world.memories.some(
      (m) =>
        m["content"] === content &&
        Array.isArray(m["tags"]) &&
        (m["tags"] as string[]).includes(tag)
    );
    if (dup) return jv({ candidates: [content], written: [], skipped: [content] });
    world.seq += 1;
    const memory = {
      id: `mem-${String(world.seq)}`,
      content,
      tags: [tag],
      enabled: true,
      weight: 1,
      createdAt: "t",
      updatedAt: "t",
      hasEmbedding: true,
    };
    world.memories.push(memory);
    return jv({ candidates: [content], written: [{ id: memory.id, content }], skipped: [] });
  });
  mock.handle("companion", "getSettings", () => jv({ settings: world.settings }));
  mock.handle("companion", "updateSettings", (args) => {
    const patch = (args["patch"] ?? {}) as Rec;
    world.settings = { ...world.settings, ...(patch as Partial<World["settings"]>) };
    return jv({ settings: world.settings });
  });
  mock.handle("companion", "healthStatus", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const row = getRow(String(req["companionId"] ?? ""));
    const lv = levelOf(row.affinity);
    return jv({
      companionId: row.id,
      name: row.name,
      affinity: row.affinity,
      level: lv.level,
      levelLabel: lv.label,
      nextThreshold: 25,
      progress: 0.2,
      emotion: row.emotion,
      dailyDate: "2026-01-02",
      dailyGained: 2,
      dailyCap: world.settings.dailyAffinityCap,
      capped: false,
      interactionsToday: 3,
      lateNight: false,
      longSession: false,
      healthHint: world.settings.healthHintsEnabled ? world.healthHint : null,
    });
  });

  // ── memory ns ──
  mock.handle("memory", "list", () =>
    jv({ memories: world.memories, total: world.memories.length })
  );
  mock.handle("memory", "save", (args) => {
    const memory = (args["memory"] ?? {}) as Rec;
    const index = world.memories.findIndex((m) => m["id"] === memory["id"]);
    if (index < 0) return jv({ memory: null, created: false });
    const next = { ...world.memories[index], ...memory, updatedAt: "2026-01-03T00:00:00.000Z" };
    world.memories[index] = next;
    return jv({ memory: next, created: false });
  });
  mock.handle("memory", "delete", (args) => {
    const id = String(args["id"] ?? "");
    const before = world.memories.length;
    world.memories = world.memories.filter((m) => m["id"] !== id);
    return jv({ deleted: world.memories.length < before });
  });

  // ── characters ns ──
  mock.handle("characters", "list", () => jv(world.cards));

  // ── DSH 原生 session ns ──
  mock.handle("session", "create", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    world.seq += 1;
    const sid =
      typeof req["sessionId"] === "string" && req["sessionId"] !== ""
        ? req["sessionId"]
        : `sess-${String(world.seq)}`;
    sessions.set(sid, sessions.get(sid) ?? []);
    return jv({ sessionId: sid, agentPreset: String(req["agentPreset"] ?? "") });
  });
  mock.handle("session", "prompt", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const sid = String(req["sessionId"] ?? "");
    if (!sessions.has(sid))
      throw new KernelRpcError("session/not-found", `session "${sid}" not found`);
    const content = Array.isArray(req["content"])
      ? (req["content"] as Array<{ text?: unknown }>).map((p) => String(p.text ?? "")).join("")
      : "";
    world.push(sid, evUser(world.nextSeq(sid), content));
    const spec = world.replyQueue.shift() ?? {};
    world.pendingReply.set(sid, {
      text:
        spec.text ?? (opts.replyText !== undefined ? opts.replyText(content) : `回应：${content}`),
      ...(spec.reason !== undefined ? { reason: spec.reason } : {}),
    });
    return jv({ accepted: true });
  });
  mock.handle("session", "wait", async (args) => {
    if (world.waitGate !== null) await world.waitGate;
    const req = (args["request"] ?? {}) as Rec;
    const sid = String(req["sessionId"] ?? "");
    const afterSeq = Number(req["afterSeq"] ?? -1);
    const pending = world.pendingReply.get(sid);
    if (pending !== undefined) {
      world.pendingReply.delete(sid);
      if (pending.reason !== undefined) {
        world.push(sid, evTurnEnd(world.nextSeq(sid), pending.reason));
        const failed = (pending.reason as { kind?: string }).kind === "error";
        if (!failed) {
          // 自动管线：完好回合后亲密度 +1（受上限约束）
          for (const row of companions.values()) {
            if (row.sessionId === sid || row.sessionIds.includes(sid)) {
              row.affinity = Math.max(0, Math.min(100, row.affinity + 1));
              row.emotion = {
                valence: 0.7,
                arousal: 0.5,
                label: "happy",
                updatedAt: "2026-01-02T00:00:00.000Z",
              };
            }
          }
        }
      } else {
        world.push(sid, evAssistant(world.nextSeq(sid), pending.text ?? ""));
        world.push(sid, evTurnEnd(world.nextSeq(sid), { kind: "completed" }));
        for (const row of companions.values()) {
          if (row.sessionId === sid || row.sessionIds.includes(sid)) {
            row.affinity = Math.max(0, Math.min(100, row.affinity + 1));
            row.emotion = {
              valence: 0.7,
              arousal: 0.5,
              label: "happy",
              updatedAt: "2026-01-02T00:00:00.000Z",
            };
          }
        }
      }
    }
    const records = (sessions.get(sid) ?? []).filter((item) => eventSeq(item) > afterSeq);
    return jv({
      reason: "idle",
      state: { cursor: 0, active: true, running: false, queue: null, pendingInput: [] },
      output: { records, truncated: false },
    });
  });
  mock.handle("session", "cancel", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const sid = String(req["sessionId"] ?? "");
    if (sessions.has(sid)) {
      world.pendingReply.delete(sid);
      world.push(sid, evTurnEnd(world.nextSeq(sid), { kind: "aborted", reason: { kind: "user" } }));
    }
    return jv({ accepted: true });
  });
  mock.handle("session", "events", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const address = (req["address"] ?? {}) as Rec;
    const sid = String(address["sessionId"] ?? "");
    if (!sessions.has(sid))
      throw new KernelRpcError("session/not-found", `session "${sid}" not found`);
    const records = sessions.get(sid) ?? [];
    return jv({ records: [...records], hasMore: false, cursor: records.length });
  });
  mock.handle("session", "state", (args) => {
    const req = (args["request"] ?? {}) as Rec;
    const sid = String(req["sessionId"] ?? "");
    return jv({
      cursor: 0,
      active: sessions.has(sid),
      running: false,
      queue: null,
      pendingInput: [],
    });
  });

  return world;
}

// ── DOM 辅助 ────────────────────────────────────────────────────────────────

function textOf(testId: string): string {
  return screen.getByTestId(testId).textContent ?? "";
}

function click(testId: string): void {
  fireEvent.click(screen.getByTestId(testId));
}

function change(testId: string, value: string): void {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

function inputValue(testId: string): string {
  return (screen.getByTestId(testId) as HTMLInputElement | HTMLTextAreaElement).value;
}

async function openDrawerTab(tab: "memory" | "diary" | "mood" | "settings"): Promise<void> {
  if (screen.queryByTestId("companion-drawer") === null) click("companion-drawer-toggle");
  await screen.findByTestId("companion-drawer");
  click(`companion-tab-${tab}`);
  await waitFor(() => {
    expect(screen.getByTestId("companion-drawer-panel").getAttribute("data-tab")).toBe(tab);
  });
}

/** 等到舞台就绪（chatConfig 返回、气泡流与输入区渲染）。 */
async function stageReady(): Promise<void> {
  await screen.findByTestId("companion-composer");
  await screen.findByTestId("companion-messages");
}

/** 切换开关（Switch 以 aria-label 命名；按 wrapper testid 定位内部 role=switch）。 */
function toggleSwitch(wrapperTestId: string): void {
  const wrapper = screen.getByTestId(wrapperTestId);
  const sw = within(wrapper).getByRole("switch");
  fireEvent.click(sw);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// ── 1. 内核未就绪 / 启动 / 空态 ───────────────────────────────────────────────

describe("companion · 内核占位与启动加载", () => {
  it("内核未就绪：显示降级占位、不发任何 RPC；恢复 ready 后自动加载伙伴并进入舞台", async () => {
    const world = createWorld({
      kernelInfo: { state: "starting" },
      companions: [{ id: "c1", name: "小满" }],
    });
    world.render();
    expect(screen.getByTestId("companion-kernel-not-ready")).toBeTruthy();
    expect(textOf("companion-kernel-not-ready")).toContain("内核暂未就绪");
    expect(world.mock.calls).toHaveLength(0);

    act(() => {
      world.mock.setState("ready");
    });
    await stageReady();
    expect(world.callsOf("companion", "list")[0]).toEqual({});
    expect(world.callsOf("companion", "getSettings")[0]).toEqual({});
    expect(world.callsOf("characters", "list")[0]).toEqual({});
    // chatConfig 绑会话：wire args 顶层键恰好 request
    const cfgArgs = world.callsOf("companion", "chatConfig")[0];
    expect(Object.keys(cfgArgs ?? {})).toEqual(["request"]);
    expect(cfgArgs?.["request"]).toEqual({ companionId: "c1" });
    expect(world.callsOf("companion", "healthStatus")[0]).toEqual({
      request: { companionId: "c1" },
    });
    expect(textOf("companion-name")).toBe("小满");
    // 尚未绑定会话：展示本地开场白气泡（不写入日志）
    expect(textOf("companion-bubble-greeting")).toContain(world.greeting);
  });

  it("启动失败：错误条显示错误码 + 重试成功", async () => {
    const world = createWorld({ companions: [{ id: "c1", name: "小满" }] });
    world.mock.failNext("companion", "list", "companion/storage-unavailable", "域打不开");
    world.render();
    const err = await screen.findByTestId("companion-boot-error");
    expect(err.getAttribute("data-error-code")).toBe("companion/storage-unavailable");
    expect(textOf("companion-boot-error-code")).toContain("companion/storage-unavailable");
    click("companion-boot-error-retry");
    await stageReady();
    expect(textOf("companion-name")).toBe("小满");
  });

  it("空态：无伙伴 → 「认识一位新伙伴」+ 角色卡列表；无角色卡时可跳转角色卡面板", async () => {
    const world = createWorld({
      companions: [],
      cards: [
        { id: "card1", name: "阿青", description: "沉默寡言的剑客", personality: "寡言", tags: [] },
      ],
    });
    world.render();
    const empty = await screen.findByTestId("companion-empty");
    expect(empty.textContent).toContain("认识一位新伙伴");
    expect(textOf("companion-card-option-card1")).toContain("阿青");
    expect(world.callsOf("companion", "chatConfig")).toHaveLength(0);
    cleanup();

    const world2 = createWorld({ companions: [], cards: [] });
    world2.render();
    await screen.findByTestId("companion-empty");
    // 无角色卡时默认落在「新建伙伴」；切到「从角色卡选择」可见去角色卡面板入口
    click("companion-create-mode-card");
    click("companion-create-go-characters");
    expect(world2.navigate).toHaveBeenCalledWith("#/characters");
  });

  it("深链 ?id= 优先选中指定伙伴（chatConfig 用该 id）", async () => {
    const world = createWorld({
      companions: [
        { id: "c1", name: "小满" },
        { id: "c2", name: "阿青" },
      ],
      params: "id=c2",
    });
    world.render();
    await stageReady();
    expect(textOf("companion-name")).toBe("阿青");
    const cfg = world.callsOf("companion", "chatConfig");
    expect(cfg[0]?.["request"]).toEqual({ companionId: "c2" });
  });
});

// ── 2. 创建伙伴 ──────────────────────────────────────────────────────────────

describe("companion · 创建伙伴", () => {
  it("从角色卡创建：companion/create wire 形状 {companion:{characterId,name}} → 新伙伴成为当前并进入舞台", async () => {
    const world = createWorld({
      companions: [],
      cards: [
        {
          id: "card1",
          name: "阿青",
          description: "沉默寡言的剑客",
          personality: "寡言、守诺",
          tags: [],
        },
        { id: "card2", name: "小夭", description: "爱笑的药师", personality: "活泼", tags: [] },
      ],
    });
    world.render();
    await screen.findByTestId("companion-empty");
    click("companion-card-pick-card1");
    expect(textOf("companion-card-selected")).toContain("阿青");
    click("companion-card-create");
    await waitFor(() => {
      expect(world.callsOf("companion", "create")).toHaveLength(1);
    });
    const createArgs = world.callsOf("companion", "create")[0];
    expect(Object.keys(createArgs ?? {})).toEqual(["companion"]);
    expect(createArgs?.["companion"]).toEqual({ characterId: "card1", name: "阿青" });

    await stageReady();
    expect(textOf("companion-name")).toBe("阿青");
    const cfg = world.callsOf("companion", "chatConfig");
    expect(cfg[cfg.length - 1]?.["request"]).toEqual({ companionId: "comp-1" });
    expect(screen.queryByTestId("companion-empty")).toBeNull();
  });

  it("新建伙伴：空名字被拦截；填全字段后 companion/create 携带名字/头像/人设/风格/口头禅/声线", async () => {
    const world = createWorld({ companions: [] });
    world.render();
    await screen.findByTestId("companion-empty");
    // 无角色卡 → 默认进入「新建伙伴」
    expect(screen.getByTestId("companion-create-new-pane")).toBeTruthy();
    click("companion-new-submit");
    expect(textOf("companion-new-error")).toContain("请先填写伙伴的名字");
    expect(world.callsOf("companion", "create")).toHaveLength(0);

    change("companion-new-name", "小满");
    change("companion-new-avatar", "v6/files/companions/xiaoman.png");
    change("companion-new-persona", "温柔的邻家女孩，喜欢傍晚散步");
    change("companion-new-speech", "简短、温柔、爱用语气词");
    change("companion-new-greeting", "今天也要好好的呀");
    fireEvent.change(screen.getByTestId("companion-new-engine"), { target: { value: "sapi" } });
    change("companion-new-voiceid", "Huihui");
    change("companion-new-rate", "2");
    click("companion-new-submit");

    await waitFor(() => {
      expect(world.callsOf("companion", "create")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "create")[0]).toEqual({
      companion: {
        name: "小满",
        voice: { engine: "sapi", rate: 2, pitch: 0, volume: 100, voiceId: "Huihui" },
        personaPrompt: "温柔的邻家女孩，喜欢傍晚散步",
        speechStyle: "简短、温柔、爱用语气词",
        greetingStyle: "今天也要好好的呀",
        avatarPath: "v6/files/companions/xiaoman.png",
      },
    });
    await stageReady();
    expect(textOf("companion-name")).toBe("小满");
  });

  it("创建失败：弹层内显示错误码（不关闭弹层）", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满" }],
      cards: [{ id: "card1", name: "阿青" }],
    });
    world.render();
    await stageReady();
    click("companion-add");
    await screen.findByTestId("companion-create-dialog");
    click("companion-card-pick-card1");
    world.mock.failNext("companion", "create", "companion/already-exists", "dup");
    click("companion-card-create");
    const err = await screen.findByTestId("companion-create-error");
    expect(err.getAttribute("data-error-code")).toBe("companion/already-exists");
    expect(screen.getByTestId("companion-create-dialog")).toBeTruthy();
    click("companion-create-close");
    expect(screen.queryByTestId("companion-create-dialog")).toBeNull();
  });
});

// ── 3. 多伙伴切换 / 情绪与亲密度展示 ─────────────────────────────────────────

describe("companion · 切换与状态展示", () => {
  it("多伙伴切换：点第二个伙伴 → chatConfig 用新 id 重新绑定并显示其名字与情绪", async () => {
    const world = createWorld({
      companions: [
        {
          id: "c1",
          name: "小满",
          affinity: 30,
          emotion: { valence: 0.65, arousal: 0.55, label: "happy", updatedAt: "t" },
        },
        {
          id: "c2",
          name: "阿青",
          affinity: 5,
          emotion: { valence: -0.5, arousal: 0.3, label: "sad", updatedAt: "t" },
        },
      ],
    });
    world.render();
    await stageReady();
    expect(textOf("companion-name")).toBe("小满");
    expect(screen.getByTestId("companion-switch-c1").getAttribute("aria-selected")).toBe("true");
    click("companion-switch-c2");
    await waitFor(() => {
      expect(textOf("companion-name")).toBe("阿青");
    });
    const cfg = world.callsOf("companion", "chatConfig");
    expect(cfg[cfg.length - 1]?.["request"]).toEqual({ companionId: "c2" });
    expect(screen.getByTestId("companion-switch-c2").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("companion-emotion").getAttribute("data-label")).toBe("sad");
    expect(textOf("companion-emotion")).toContain("难过");
  });

  it("情绪 / 亲密度展示：心形等级、levelLabel、valence/arousal 色环基调与情绪徽标", async () => {
    const world = createWorld({
      companions: [
        {
          id: "c1",
          name: "小满",
          affinity: 30,
          emotion: { valence: 0.65, arousal: 0.55, label: "happy", updatedAt: "t" },
        },
      ],
    });
    world.render();
    await stageReady();
    const aff = screen.getByTestId("companion-affinity");
    expect(aff.getAttribute("data-level")).toBe("2");
    expect(aff.getAttribute("data-affinity")).toBe("30");
    expect(textOf("companion-affinity")).toContain("♥♥♥♡♡");
    expect(textOf("companion-level-label")).toBe("朋友");
    expect(textOf("companion-affinity")).toContain("30/100");

    const emo = screen.getByTestId("companion-emotion");
    expect(emo.getAttribute("data-label")).toBe("happy");
    expect(emo.getAttribute("data-valence")).toBe("0.65");
    expect(emo.getAttribute("data-arousal")).toBe("0.55");
    expect(textOf("companion-emotion")).toContain("开心");

    const avatar = screen.getByTestId("companion-avatar");
    expect(avatar.getAttribute("data-tone")).toBe("positive");
    expect(avatar.getAttribute("data-arousal")).toBe("mid");
    expect(avatar.getAttribute("data-label")).toBe("happy");
    expect(textOf("companion-emotion-badge")).toBe("😊");
    expect(textOf("companion-name")).toBe("小满");
  });
});

// ── 4. 对话回合 ──────────────────────────────────────────────────────────────

describe("companion · 发消息与回合", () => {
  it("新会话：session/create(mychat-companion) → companion/chatConfig 绑会话 → session/prompt → session/wait → 气泡与回合后刷新", async () => {
    const world = createWorld({ companions: [{ id: "c1", name: "小满", affinity: 12 }] });
    world.render();
    await stageReady();
    expect(world.callsOf("session", "create")).toHaveLength(0);

    change("companion-input", "今天有点累");
    expect(inputValue("companion-input")).toBe("今天有点累");
    click("companion-send");

    await screen.findByTestId("companion-bubble-assistant");
    // session/create
    const createArgs = world.callsOf("session", "create")[0];
    expect(Object.keys(createArgs ?? {})).toEqual(["request"]);
    expect(createArgs?.["request"]).toEqual({ agentPreset: "mychat-companion" });
    const sid = "sess-1";
    // chatConfig 重新绑定会话：{request:{companionId, sessionId}}
    const cfg = world.callsOf("companion", "chatConfig");
    expect(cfg[cfg.length - 1]?.["request"]).toEqual({ companionId: "c1", sessionId: sid });
    // session/prompt
    const promptArgs = world.callsOf("session", "prompt")[0];
    expect(Object.keys(promptArgs ?? {})).toEqual(["request"]);
    const promptReq = promptArgs?.["request"] as Rec;
    expect(promptReq["sessionId"]).toBe(sid);
    expect(promptReq["mode"]).toBe("queue");
    expect(promptReq["content"]).toEqual([{ type: "text", text: "今天有点累" }]);
    expect(String(promptReq["requestId"])).toMatch(/^cmp-/);
    // session/wait 轮询
    expect(world.callsOf("session", "wait").length).toBeGreaterThanOrEqual(1);
    expect((world.callsOf("session", "wait")[0]?.["request"] as Rec)["sessionId"]).toBe(sid);
    // 气泡：用户 + 伙伴回复（开场白消失）
    const userBubbles = screen.getAllByTestId("companion-bubble-user");
    expect(userBubbles.some((b) => (b.textContent ?? "").includes("今天有点累"))).toBe(true);
    expect(textOf("companion-bubble-assistant")).toContain("回应：今天有点累");
    expect(screen.queryByTestId("companion-bubble-greeting")).toBeNull();
    // 输入框已清空、回到空闲
    expect(inputValue("companion-input")).toBe("");
    expect(screen.queryByTestId("companion-typing")).toBeNull();

    // 回合后刷新：亲密度 12 → 13（内核自动管线 +1），情绪镜像为 happy
    await waitFor(() => {
      expect(screen.getByTestId("companion-affinity").getAttribute("data-affinity")).toBe("13");
    });
    expect(world.callsOf("companion", "get").length).toBeGreaterThanOrEqual(1);
    expect(world.callsOf("companion", "healthStatus").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("companion-emotion").getAttribute("data-label")).toBe("happy");
  });

  it("既有会话：读取 session/events + session/state 渲染历史；发送直接 prompt（不再 create）", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满", sessionId: "s-old", sessionIds: ["s-old"] }],
      sessions: {
        "s-old": [
          evUser(1, "昨天说的那本书"),
          evAssistant(2, "记得，是《小王子》"),
          evTurnEnd(3, { kind: "completed" }),
        ],
      },
    });
    world.render();
    await stageReady();
    await waitFor(() => {
      expect(screen.getAllByTestId("companion-bubble-user").length).toBe(1);
    });
    expect(textOf("companion-bubble-user")).toContain("昨天说的那本书");
    expect(textOf("companion-bubble-assistant")).toContain("记得，是《小王子》");
    const eventsArgs = world.callsOf("session", "events")[0];
    expect(eventsArgs).toEqual({
      request: { address: { kind: "session", sessionId: "s-old" }, maxMessages: 200 },
    });
    expect(world.callsOf("session", "state")[0]).toEqual({ request: { sessionId: "s-old" } });

    change("companion-input", "再讲一遍");
    click("companion-send");
    await waitFor(() => {
      expect(world.callsOf("session", "prompt")).toHaveLength(1);
    });
    expect(world.callsOf("session", "create")).toHaveLength(0);
    expect((world.callsOf("session", "prompt")[0]?.["request"] as Rec)["sessionId"]).toBe("s-old");
    await waitFor(() => {
      expect(screen.getAllByTestId("companion-bubble-assistant").length).toBe(2);
    });
  });

  it("遇错重试：prompt 失败（模型未配置）→ 错误条显示错误码与提示 → 点重试成功并出回复", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满", sessionId: "s1", sessionIds: ["s1"] }],
      sessions: { s1: [] },
    });
    world.mock.failNext("session", "prompt", "agent-preset/no-default", "no default model");
    world.render();
    await stageReady();
    change("companion-input", "在吗");
    click("companion-send");
    const err = await screen.findByTestId("companion-send-error");
    expect(err.getAttribute("data-error-code")).toBe("agent-preset/no-default");
    expect(err.getAttribute("data-error-kind")).toBe("model");
    expect(textOf("companion-send-error-code")).toContain("agent-preset/no-default");
    // 错误态下仍显示已送达的用户气泡文本（pending 清空）
    expect(screen.queryByTestId("companion-typing")).toBeNull();
    click("companion-send-error-retry");
    await screen.findByTestId("companion-bubble-assistant");
    expect(textOf("companion-bubble-assistant")).toContain("回应：在吗");
    expect(screen.queryByTestId("companion-send-error")).toBeNull();
    expect(world.callsOf("session", "prompt")).toHaveLength(2);
  });

  it("回合失败：turn/end error → 错误条显示错误码（rate-limit 类别）；取消中止 → 显示已停止", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满", sessionId: "s1", sessionIds: ["s1"] }],
      sessions: { s1: [] },
      replyQueue: [
        {
          reason: {
            kind: "error",
            error: { code: "llm/rate-limit", message: "too many requests" },
          },
        },
      ],
    });
    world.render();
    await stageReady();
    change("companion-input", "讲个故事");
    click("companion-send");
    const err = await screen.findByTestId("companion-send-error");
    expect(err.getAttribute("data-error-code")).toBe("llm/rate-limit");
    expect(err.getAttribute("data-error-kind")).toBe("rateLimit");
    expect(textOf("companion-send-error")).toContain("回复失败");
    cleanup();

    const world2 = createWorld({
      companions: [{ id: "c1", name: "小满", sessionId: "s1", sessionIds: ["s1"] }],
      sessions: { s1: [] },
      replyQueue: [{ reason: { kind: "aborted", reason: { kind: "user" } } }],
    });
    world2.render();
    await stageReady();
    change("companion-input", "算了");
    click("companion-send");
    await screen.findByTestId("companion-cancelled");
    expect(textOf("companion-cancelled")).toContain("已停止");
    expect(screen.queryByTestId("companion-send-error")).toBeNull();
  });

  it("会话日志缺失自愈：原会话 session/not-found → 仍显示开场白与提示；发送时新建会话并重绑", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满", sessionId: "s-gone", sessionIds: ["s-gone"] }],
      sessions: {},
    });
    world.render();
    await stageReady();
    await screen.findByTestId("companion-bubble-greeting");
    await screen.findByTestId("companion-session-missing");
    expect(textOf("companion-session-missing")).toContain("新会话");

    change("companion-input", "重新开始");
    click("companion-send");
    await screen.findByTestId("companion-bubble-assistant");
    const createArgs = world.callsOf("session", "create")[0];
    expect(createArgs?.["request"]).toEqual({ agentPreset: "mychat-companion" });
    const cfg = world.callsOf("companion", "chatConfig");
    expect(cfg[cfg.length - 1]?.["request"]).toEqual({ companionId: "c1", sessionId: "sess-1" });
    expect((world.callsOf("session", "prompt")[0]?.["request"] as Rec)["sessionId"]).toBe("sess-1");
    expect(textOf("companion-bubble-assistant")).toContain("回应：重新开始");
  });

  it("快捷动作：「抱抱」「早安」= 发送预设消息（session/prompt content 文本）", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满", sessionId: "s1", sessionIds: ["s1"] }],
      sessions: { s1: [] },
    });
    world.render();
    await stageReady();
    click("companion-quick-hug");
    await screen.findByTestId("companion-bubble-assistant");
    expect(
      (
        (world.callsOf("session", "prompt")[0]?.["request"] as Rec)["content"] as Array<{
          text: string;
        }>
      )[0]?.text
    ).toBe("抱抱");
    await waitFor(() => expect(screen.queryByTestId("companion-typing")).toBeNull());
    click("companion-quick-morning");
    await waitFor(() => {
      expect(world.callsOf("session", "prompt")).toHaveLength(2);
    });
    expect(
      (
        (world.callsOf("session", "prompt")[1]?.["request"] as Rec)["content"] as Array<{
          text: string;
        }>
      )[0]?.text
    ).toBe("早安");
  });

  it("中断：回合进行中点「停止」→ session/cancel {request:{sessionId}} → 显示已停止，不再轮询", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满", sessionId: "s1", sessionIds: ["s1"] }],
      sessions: { s1: [] },
    });
    world.render();
    await stageReady();
    const gate = deferred<void>();
    world.waitGate = gate.promise;
    change("companion-input", "讲个很长的故事");
    click("companion-send");
    await waitFor(() => {
      expect(world.callsOf("session", "wait")).toHaveLength(1);
    });
    expect(screen.getByTestId("companion-typing")).toBeTruthy();
    expect(screen.getByTestId("companion-cancel")).toBeTruthy();
    click("companion-cancel");
    await waitFor(() => {
      expect(world.callsOf("session", "cancel")).toHaveLength(1);
    });
    expect(world.callsOf("session", "cancel")[0]).toEqual({ request: { sessionId: "s1" } });
    // 放行挂起的 wait：轮询循环发现已请求取消 → 收尾并展示已停止
    gate.resolve();
    await screen.findByTestId("companion-cancelled");
    expect(textOf("companion-cancelled")).toContain("已停止");
    expect(screen.queryByTestId("companion-typing")).toBeNull();
    expect(screen.queryByTestId("companion-send-error")).toBeNull();
  });

  it("自动朗读：打开「自动朗读回复」后，回合完成自动 companion/ttsSpeak 朗读最新伙伴回复", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满", sessionId: "s1", sessionIds: ["s1"] }],
      sessions: { s1: [] },
    });
    world.render();
    await stageReady();
    fireEvent.click(screen.getByRole("switch", { name: "自动朗读回复" }));
    change("companion-input", "读给我听");
    click("companion-send");
    await screen.findByTestId("companion-bubble-assistant");
    await waitFor(() => {
      expect(world.callsOf("companion", "ttsSpeak")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "ttsSpeak")[0]).toEqual({
      request: { companionId: "c1", text: "回应：读给我听" },
    });
    await waitFor(() => {
      expect(textOf("companion-voice-notice")).toContain("正在朗读");
    });
  });
});

// ── 5. 健康提示 / 心情 ──────────────────────────────────────────────────────

describe("companion · 健康提示与心情记录", () => {
  it("健康提示：显示 healthHint 与今日亲密度；在设置里关闭「健康提示开关」→ updateSettings 后提示消失", async () => {
    const world = createWorld({ companions: [{ id: "c1", name: "小满" }] });
    world.render();
    await stageReady();
    const hint = await screen.findByTestId("companion-health-hint");
    expect(hint.textContent).toContain("记得起来走走");
    expect(textOf("companion-daily")).toContain("今日亲密度 +2/30");
    expect(textOf("companion-daily")).toContain("今日互动 3 次");

    await openDrawerTab("settings");
    toggleSwitch("companion-setting-health");
    await waitFor(() => {
      expect(world.callsOf("companion", "updateSettings")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "updateSettings")[0]).toEqual({
      patch: { healthHintsEnabled: false },
    });
    await waitFor(() => {
      expect(screen.queryByTestId("companion-health-hint")).toBeNull();
    });
  });

  it("心情记录：点「很开心」→ companion/moodLog wire → reply 气泡显示 + 伙伴情绪镜像；心情 tab 列出并可删除", async () => {
    const world = createWorld({ companions: [{ id: "c1", name: "小满" }] });
    world.render();
    await stageReady();
    click("companion-mood-2");
    const moodBubble = await screen.findByTestId("companion-bubble-mood");
    expect(moodBubble.textContent).toContain("心情回应");
    expect(moodBubble.textContent).toContain("看到你今天这么开心");
    expect(world.callsOf("companion", "moodLog")[0]).toEqual({
      request: { companionId: "c1", label: "很开心", score: 2 },
    });
    // 伙伴情绪镜像 → 正向
    await waitFor(() => {
      expect(screen.getByTestId("companion-emotion").getAttribute("data-label")).toBe("happy");
    });
    expect(screen.getByTestId("companion-avatar").getAttribute("data-tone")).toBe("positive");

    await openDrawerTab("mood");
    await waitFor(() => {
      expect(screen.getAllByTestId(/^companion-moodlog-item-/).length).toBe(1);
    });
    expect(world.callsOf("companion", "listMoodLogs")[0]).toEqual({
      request: { companionId: "c1", limit: 50 },
    });
    const item = screen.getAllByTestId(/^companion-moodlog-item-/)[0];
    expect(item?.textContent).toContain("很开心");
    expect(item?.textContent).toContain("+2");
    const delBtn = within(item as HTMLElement).getByTestId(/^companion-moodlog-delete-/);
    fireEvent.click(delBtn);
    await waitFor(() => {
      expect(world.callsOf("companion", "deleteMoodLog")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "deleteMoodLog")[0]).toEqual({ id: "mood-1" });
    await waitFor(() => {
      expect(screen.queryAllByTestId(/^companion-moodlog-item-/)).toHaveLength(0);
    });
    expect(textOf("companion-notice")).toContain("心情记录已删除");
  });
});

// ── 6. 右抽屉：记忆 / 日记 ──────────────────────────────────────────────────

describe("companion · 右抽屉（记忆 / 日记）", () => {
  it("记忆：memory/list 只展示 companion:<id> 标签；remember / memory.save / memory.delete / recall / extractMemory 全部按 wire 形状调用", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满" }],
      memories: [
        {
          id: "m1",
          content: "喜欢喝乌龙茶",
          tags: ["companion:c1"],
          enabled: true,
          weight: 1,
          hasEmbedding: true,
        },
        {
          id: "m2",
          content: "别人的记忆",
          tags: ["companion:other"],
          enabled: true,
          weight: 1,
          hasEmbedding: true,
        },
      ],
    });
    world.render();
    await stageReady();
    await openDrawerTab("memory");
    await waitFor(() => {
      expect(screen.queryByTestId("companion-memory-item-m1")).not.toBeNull();
    });
    expect(world.callsOf("memory", "list")[0]).toEqual({});
    expect(screen.queryByTestId("companion-memory-item-m2")).toBeNull();
    expect(textOf("companion-memory-item-m1")).toContain("喜欢喝乌龙茶");

    // 新增
    change("companion-memory-input", "喜欢猫");
    click("companion-memory-add");
    await waitFor(() => {
      expect(world.callsOf("companion", "remember")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "remember")[0]).toEqual({
      request: { companionId: "c1", content: "喜欢猫" },
    });
    await waitFor(() => {
      expect(textOf("companion-memory-list")).toContain("喜欢猫");
    });
    expect(textOf("companion-notice")).toContain("已记住");

    // 编辑 → memory/save {memory:{id, content, tags, enabled, weight}}
    const added = world.memories.find((m) => m["content"] === "喜欢猫");
    const addedId = String(added?.["id"]);
    click(`companion-memory-edit-${addedId}`);
    change(`companion-memory-edit-input-${addedId}`, "很喜欢猫");
    click(`companion-memory-save-${addedId}`);
    await waitFor(() => {
      expect(world.callsOf("memory", "save")).toHaveLength(1);
    });
    expect(world.callsOf("memory", "save")[0]).toEqual({
      memory: {
        id: addedId,
        content: "很喜欢猫",
        tags: ["companion:c1"],
        enabled: true,
        weight: 1,
      },
    });
    await waitFor(() => {
      expect(textOf("companion-memory-list")).toContain("很喜欢猫");
    });

    // 检索 → companion/recall
    change("companion-memory-search", "茶");
    fireEvent.submit(
      screen.getByTestId("companion-memory-recall").closest("form") as HTMLFormElement
    );
    await waitFor(() => {
      expect(world.callsOf("companion", "recall")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "recall")[0]).toEqual({
      request: { companionId: "c1", query: "茶", topK: 10 },
    });
    const hit = await screen.findByTestId("companion-memory-hit-m1");
    expect(hit.textContent).toContain("喜欢喝乌龙茶");
    expect(hit.textContent).toContain("相似度 0.91");
    click("companion-memory-recall-clear");
    await screen.findByTestId("companion-memory-list");

    // 提取 → companion/extractMemory
    click("companion-memory-extract");
    await waitFor(() => {
      expect(world.callsOf("companion", "extractMemory")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "extractMemory")[0]).toEqual({
      request: { companionId: "c1" },
    });
    await waitFor(() => {
      expect(textOf("companion-notice")).toContain("已写入 1 条记忆");
    });

    // 删除 → memory/delete {id}
    const target = world.memories.find((m) => m["content"] === "喜欢喝乌龙茶");
    const targetId = String(target?.["id"]);
    click(`companion-memory-delete-${targetId}`);
    await waitFor(() => {
      expect(world.callsOf("memory", "delete")).toHaveLength(1);
    });
    expect(world.callsOf("memory", "delete")[0]).toEqual({ id: targetId });
    await waitFor(() => {
      expect(screen.queryByTestId(`companion-memory-item-${targetId}`)).toBeNull();
    });
  });

  it("记忆：空态；检索无结果提示；记忆服务不可用 → 错误码 UI + 重试", async () => {
    const world = createWorld({ companions: [{ id: "c1", name: "小满" }], memories: [] });
    world.render();
    await stageReady();
    await openDrawerTab("memory");
    await screen.findByTestId("companion-memory-empty");
    change("companion-memory-search", "不存在");
    fireEvent.submit(
      screen.getByTestId("companion-memory-recall").closest("form") as HTMLFormElement
    );
    await waitFor(() => {
      expect(textOf("companion-notice")).toContain("没有检索到相关记忆");
    });
    cleanup();

    const world2 = createWorld({ companions: [{ id: "c1", name: "小满" }], memories: [] });
    world2.mock.failNext("memory", "list", "memory/store-unavailable", "store down");
    world2.render();
    await stageReady();
    await openDrawerTab("memory");
    const err = await screen.findByTestId("companion-memory-error");
    expect(err.getAttribute("data-error-code")).toBe("memory/store-unavailable");
    click("companion-memory-error-retry");
    await screen.findByTestId("companion-memory-empty");
  });

  it("日记：listDiaries / diaryGenerate / deleteDiary 按 wire 形状调用并刷新列表", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满" }],
      diaries: [
        {
          id: "diary-c1-2026-01-01",
          companionId: "c1",
          date: "2026-01-01",
          summaryMd: "# 2026-01-01 · 旧日记",
          createdAt: "t",
          auto: true,
        },
      ],
    });
    world.render();
    await stageReady();
    await openDrawerTab("diary");
    const old = await screen.findByTestId("companion-diary-item-diary-c1-2026-01-01");
    expect(old.textContent).toContain("旧日记");
    expect(old.textContent).toContain("自动");
    expect(world.callsOf("companion", "listDiaries")[0]).toEqual({
      request: { companionId: "c1", limit: 30 },
    });

    click("companion-diary-generate");
    await waitFor(() => {
      expect(world.callsOf("companion", "diaryGenerate")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "diaryGenerate")[0]).toEqual({
      request: { companionId: "c1" },
    });
    const today = await screen.findByTestId("companion-diary-item-diary-c1-2026-01-02");
    expect(today.textContent).toContain("今天聊了聊日常");
    expect(textOf("companion-notice")).toContain("今日日记已生成");

    click("companion-diary-delete-diary-c1-2026-01-01");
    await waitFor(() => {
      expect(world.callsOf("companion", "deleteDiary")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "deleteDiary")[0]).toEqual({ id: "diary-c1-2026-01-01" });
    await waitFor(() => {
      expect(screen.queryByTestId("companion-diary-item-diary-c1-2026-01-01")).toBeNull();
    });
  });
});

// ── 7. 右抽屉：设置 / 主动问候 / 删除伙伴 ───────────────────────────────────

describe("companion · 设置与主动问候", () => {
  it("设置：资料与声线保存（companion/update 的 patch）；伙伴开关（proactive / memoryAutoExtract）与全局开关（memoryAutoEnabled）", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满", speechStyle: "温柔", greetingStyle: "你好呀" }],
    });
    world.render();
    await stageReady();
    await openDrawerTab("settings");
    await screen.findByTestId("companion-settings-panel");

    change("companion-setting-name", "小满满");
    change("companion-setting-speech", "简短");
    change("companion-setting-greeting", "今天也要好好的");
    click("companion-setting-profile-save");
    await waitFor(() => {
      expect(world.callsOf("companion", "update")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "update")[0]).toEqual({
      patch: { id: "c1", name: "小满满", speechStyle: "简短", greetingStyle: "今天也要好好的" },
    });
    await waitFor(() => {
      expect(textOf("companion-notice")).toContain("设置已保存");
    });
    // 顶栏与舞台同步显示新名字
    expect(screen.getByTestId("companion-switch-c1").textContent).toBe("小满满");
    expect(textOf("companion-name")).toBe("小满满");

    // 声线保存 → voice 对象（保留 pitch，clamp rate/volume）
    fireEvent.change(screen.getByTestId("companion-setting-engine"), { target: { value: "sapi" } });
    change("companion-setting-voiceid", "Yaoyao");
    change("companion-setting-rate", "3");
    change("companion-setting-volume", "80");
    click("companion-setting-voice-save");
    await waitFor(() => {
      expect(world.callsOf("companion", "update")).toHaveLength(2);
    });
    expect(world.callsOf("companion", "update")[1]).toEqual({
      patch: {
        id: "c1",
        voice: { engine: "sapi", rate: 3, pitch: 0, volume: 80, voiceId: "Yaoyao" },
      },
    });

    // 伙伴级开关
    toggleSwitch("companion-setting-proactive");
    await waitFor(() => {
      expect(world.callsOf("companion", "update")).toHaveLength(3);
    });
    expect(world.callsOf("companion", "update")[2]).toEqual({
      patch: { id: "c1", proactive: false },
    });
    await waitFor(() => {
      expect(world.companions.get("c1")?.proactive).toBe(false);
    });
    // 等第一次 update 的 busy 结束（ProfileForm 的 setBusy(false) after finally）
    toggleSwitch("companion-setting-memory-extract");
    await waitFor(() => {
      expect(world.callsOf("companion", "update")).toHaveLength(4);
    });
    expect(world.callsOf("companion", "update")[3]).toEqual({
      patch: { id: "c1", memoryAutoExtract: false },
    });

    // 全局开关 → companion/updateSettings
    toggleSwitch("companion-setting-memory-auto");
    await waitFor(() => {
      expect(world.callsOf("companion", "updateSettings")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "updateSettings")[0]).toEqual({
      patch: { memoryAutoEnabled: false },
    });
    await waitFor(() => {
      expect(world.settings.memoryAutoEnabled).toBe(false);
    });
    toggleSwitch("companion-setting-diary-auto");
    await waitFor(() => {
      expect(world.callsOf("companion", "updateSettings")).toHaveLength(2);
    });
    expect(world.callsOf("companion", "updateSettings")[1]).toEqual({
      patch: { diaryAutoEnabled: false },
    });
  });

  it("主动问候：remind 缺时间被拦截；填时间后 proactiveCreate wire → 列表显示 → 停用 updateProactive → 删除 deleteProactive；定时服务不可用显示错误码", async () => {
    const world = createWorld({
      companions: [{ id: "c1", name: "小满", sessionId: "s1", sessionIds: ["s1"] }],
      sessions: { s1: [] },
    });
    world.render();
    await stageReady();
    await openDrawerTab("settings");
    await screen.findByTestId("companion-proactive-empty");

    fireEvent.change(screen.getByTestId("companion-proactive-kind"), {
      target: { value: "remind" },
    });
    change("companion-proactive-text", "起来喝口水");
    click("companion-proactive-create");
    await waitFor(() => {
      expect(textOf("companion-notice")).toContain("需要填写时间");
    });
    expect(world.callsOf("companion", "proactiveCreate")).toHaveLength(0);

    change("companion-proactive-time", "09:30");
    click("companion-proactive-create");
    await waitFor(() => {
      expect(world.callsOf("companion", "proactiveCreate")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "proactiveCreate")[0]).toEqual({
      request: { companionId: "c1", kind: "remind", text: "起来喝口水", time: "09:30" },
    });
    const item = await screen.findByTestId("companion-proactive-item-pro-1");
    expect(item.textContent).toContain("起来喝口水");
    expect(item.getAttribute("data-enabled")).toBe("true");
    expect(textOf("companion-notice")).toContain("主动问候已创建");

    click("companion-proactive-toggle-pro-1");
    await waitFor(() => {
      expect(world.callsOf("companion", "updateProactive")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "updateProactive")[0]).toEqual({
      request: { id: "pro-1", patch: { enabled: false } },
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("companion-proactive-item-pro-1").getAttribute("data-enabled")
      ).toBe("false");
    });

    // 再建一条并触发 schedule-unavailable → 错误条显示错误码
    world.mock.failNext(
      "companion",
      "proactiveCreate",
      "companion/schedule-unavailable",
      "schedule 服务缺失"
    );
    change("companion-proactive-text", "记得开会");
    change("companion-proactive-time", "10:00");
    click("companion-proactive-create");
    await waitFor(() => {
      expect(screen.getByTestId("companion-notice").getAttribute("data-error-code")).toBe(
        "companion/schedule-unavailable"
      );
    });
    expect(textOf("companion-notice")).toContain("定时服务不可用");
    await waitFor(() =>
      expect(screen.getByTestId("companion-proactive-create").hasAttribute("disabled")).toBe(false)
    );

    click("companion-proactive-delete-pro-1");
    await waitFor(() => {
      expect(world.callsOf("companion", "deleteProactive")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "deleteProactive")[0]).toEqual({ id: "pro-1" });
    await waitFor(() => {
      expect(screen.queryByTestId("companion-proactive-item-pro-1")).toBeNull();
    });
    expect(textOf("companion-notice")).toContain("主动问候已删除");
  });

  it("删除伙伴：二次确认 → companion/delete {id}；最后一位被删后回到空态", async () => {
    const world = createWorld({ companions: [{ id: "c1", name: "小满" }] });
    world.render();
    await stageReady();
    await openDrawerTab("settings");
    click("companion-delete");
    await screen.findByTestId("companion-delete-confirm");
    click("companion-delete-confirm");
    await waitFor(() => {
      expect(world.callsOf("companion", "delete")).toHaveLength(1);
    });
    expect(world.callsOf("companion", "delete")[0]).toEqual({ id: "c1" });
    await screen.findByTestId("companion-empty");
    expect(screen.queryByTestId("companion-drawer")).toBeNull();
  });

  it("删除伙伴（多伙伴）：删掉当前伙伴后自动切到剩余伙伴", async () => {
    const world = createWorld({
      companions: [
        { id: "c1", name: "小满" },
        { id: "c2", name: "阿青" },
      ],
    });
    world.render();
    await stageReady();
    await openDrawerTab("settings");
    click("companion-delete");
    await screen.findByTestId("companion-delete-confirm");
    click("companion-delete-confirm");
    await waitFor(() => {
      expect(textOf("companion-name")).toBe("阿青");
    });
    // 切换后的 getChatConfig 由 passive effect 发起（companion-name 由 companions 派生，提交时即更新），
    // 用 waitFor 等最后一个 chatConfig 调用落到 c2，避免“先看到名字、调用尚未发出”的竞态。
    await waitFor(() => {
      const cfg = world.callsOf("companion", "chatConfig");
      expect(cfg[cfg.length - 1]?.["request"]).toEqual({ companionId: "c2" });
    });
    expect(screen.queryByTestId("companion-switch-c1")).toBeNull();
  });
});

// ── 8. 语音 ──────────────────────────────────────────────────────────────────

describe("companion · 语音（TTS 朗读 / 语音输入降级）", () => {
  it("TTS：点伙伴气泡「朗读」→ companion/ttsSpeak {request:{companionId,text}} → 状态行；voice-disabled 提示", async () => {
    const world = createWorld({ companions: [{ id: "c1", name: "小满" }] });
    world.render();
    await stageReady();
    click("companion-speak-greeting");
    await waitFor(() => {
      expect(textOf("companion-voice-notice")).toContain("正在朗读");
    });
    expect(world.callsOf("companion", "ttsSpeak")[0]).toEqual({
      request: { companionId: "c1", text: world.greeting },
    });
    expect(world.ttsCalls).toHaveLength(1);
    cleanup();

    const world2 = createWorld({
      companions: [
        { id: "c1", name: "小满", voice: { engine: "none", rate: 0, pitch: 0, volume: 100 } },
      ],
    });
    world2.render();
    await stageReady();
    click("companion-speak-greeting");
    await waitFor(() => {
      expect(textOf("companion-voice-notice")).toContain("伙伴声线已关闭");
    });
  });

  it("TTS 回退：companion/ttsSpeak 失败（host/unavailable）→ 改走 host.voice.ttsSpeak(text, {rate, volume, voice})", async () => {
    const world = createWorld({
      companions: [
        {
          id: "c1",
          name: "小满",
          voice: { engine: "sapi", voiceId: "Huihui", rate: 2, pitch: 0, volume: 80 },
        },
      ],
    });
    world.mock.failNext("companion", "ttsSpeak", "host/unavailable", "pipe missing");
    world.render();
    await stageReady();
    click("companion-speak-greeting");
    await waitFor(() => {
      expect(world.host.ttss).toHaveLength(1);
    });
    expect(world.host.ttss[0]?.text).toBe(world.greeting);
    expect(world.host.ttss[0]?.opts).toEqual({ rate: 2, volume: 80, voice: "Huihui" });
    expect(textOf("companion-voice-notice")).toContain("宿主 SAPI 朗读");
  });

  it("语音输入降级：whisper 模型缺失时提示去「设置 → 语音」下载（不调用转写/文件选择）", async () => {
    const world = createWorld({ companions: [{ id: "c1", name: "小满" }] });
    const openFile = vi.fn(async () => "C:/audio/x.wav");
    const transcribe = vi.fn(async () => "不会被调用");
    world.host.host.components.whisperStatus = async () => ({ installed: false });
    world.host.host.dialog.openFile = openFile;
    world.host.host.components.transcribe = transcribe;
    world.render();
    await stageReady();
    fireEvent.click(screen.getByTestId("companion-voice"));
    await waitFor(() => {
      expect(textOf("companion-voice-notice")).toContain("whisper 模型");
    });
    expect(openFile).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
    expect(inputValue("companion-input")).toBe("");
  });

  it("语音输入降级（续）：whisper 就绪 → 选音频文件 → host.components.transcribe(path) → 填入输入框；空结果与失败分别提示", async () => {
    const world = createWorld({ companions: [{ id: "c1", name: "小满" }] });
    const transcribe = vi.fn(async (_path: string) => "今天天气不错，出去走走吧");
    world.host.host.components.whisperStatus = async () => ({
      installed: true,
      modelPath: "C:/models/ggml-base.bin",
    });
    world.host.host.dialog.openFile = async () => "C:/audio/hi.wav";
    world.host.host.components.transcribe = transcribe;
    world.render();
    await stageReady();
    fireEvent.click(screen.getByTestId("companion-voice"));
    await waitFor(() => {
      expect(inputValue("companion-input")).toBe("今天天气不错，出去走走吧");
    });
    expect(transcribe).toHaveBeenCalledWith("C:/audio/hi.wav");
    expect(textOf("companion-voice-notice")).toContain("已转写为文字");

    // 空转写
    world.host.host.components.transcribe = async () => "   ";
    fireEvent.click(screen.getByTestId("companion-voice"));
    await waitFor(() => {
      expect(textOf("companion-voice-notice")).toContain("没有识别到语音内容");
    });
    // 追加式填入：原文本保留
    expect(inputValue("companion-input")).toBe("今天天气不错，出去走走吧");

    // 转写失败 → 错误条显示错误码
    world.host.host.components.transcribe = async () => {
      throw new Error("whisper crashed");
    };
    fireEvent.click(screen.getByTestId("companion-voice"));
    await waitFor(() => {
      expect(textOf("companion-voice-notice")).toContain("语音操作失败");
    });

    // 取消选择文件 → 不转写、不填输入框、无提示
    world.host.host.components.transcribe = transcribe;
    world.host.host.dialog.openFile = async () => "";
    transcribe.mockClear();
    fireEvent.click(screen.getByTestId("companion-voice"));
    await waitFor(() => {
      expect(screen.getByTestId("companion-voice").hasAttribute("disabled")).toBe(false);
    });
    expect(transcribe).not.toHaveBeenCalled();
    expect(inputValue("companion-input")).toBe("今天天气不错，出去走走吧");
    expect(screen.queryByTestId("companion-voice-notice")).toBeNull();
  });
});

// ── 9. i18n 分片完整性 ──────────────────────────────────────────────────────

describe("companion · i18n 分片", () => {
  it("所有 key 前缀为 panel.companion.*，zh 非空且都有 en；关键文案存在", () => {
    const keys = Object.keys(companionV6Messages);
    expect(keys.length).toBeGreaterThan(150);
    for (const key of keys) {
      expect(key.startsWith("panel.companion.")).toBe(true);
      const entry = companionV6Messages[key];
      expect(entry?.["zh"], key).toBeTypeOf("string");
      expect(entry?.["en"], key).toBeTypeOf("string");
      expect((entry?.["zh"] ?? "").length, key).toBeGreaterThan(0);
    }
    for (const required of [
      "panel.companion.empty.title",
      "panel.companion.quick.hug",
      "panel.companion.mood.veryHappy",
      "panel.companion.drawer.tab.memory",
      "panel.companion.settings.voiceSave",
      "panel.companion.settings.proactiveCreate",
    ]) {
      expect(companionV6Messages[required], required).toBeDefined();
    }
  });
});
