// panels/companion/logic.ts — AI 伙伴面板纯函数（W9-E）：wire 归一 / 会话事件 → 消息 / 错误分类 /
// 情绪-亲密度-心情展示辅助 / whisper 状态解析。无 React、无 I/O（api.ts 负责 kernel 调用）。
// 数据面依据：docs/kernel-namespaces.md §companion / §memory / §characters / §4 与 kernel-companion/src/core.ts。

import { KernelRpcError, type JsonObject, type JsonValue } from "@/kernel/types";
import type { TtsOptions } from "@/host/types";
import type {
  CardLite,
  ChatMessage,
  CompanionChatConfig,
  CompanionDiary,
  CompanionEmotion,
  CompanionEvent,
  CompanionHealth,
  CompanionProactive,
  CompanionSettings,
  CompanionView,
  CompanionVoice,
  ErrorKind,
  MemoryHit,
  MemoryView,
  MoodLog,
  ProactiveKind,
  TurnFailure,
  VoiceEngine,
  WaitOutcome,
  WhisperStatusView,
} from "./types";
import { PROACTIVE_KINDS } from "./types";

/** 伙伴会话使用的 agent preset（kernel-companion 只在 preset === "mychat-companion" 时注入）。 */
export const COMPANION_AGENT_PRESET = "mychat-companion";
/** 伙伴记忆的标签前缀：`companion:<id>`（kernel-companion 写入时保证首位）。 */
export const COMPANION_TAG_PREFIX = "companion:";
export function companionTag(companionId: string): string {
  return `${COMPANION_TAG_PREFIX}${companionId}`;
}

/** `session/events` 初始历史页的消息预算。 */
export const HISTORY_PAGE_MESSAGES = 200;
/** `session/wait` 单次轮询等待上限（毫秒）。 */
export const WAIT_TIMEOUT_MS = 5000;

// ── 基础工具 ────────────────────────────────────────────────────────────────

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** 把可选字段的 DTO 归一为纯 JSON 值（丢掉 undefined 字段）。 */
export function toWireValue(input: object): JsonValue {
  return JSON.parse(JSON.stringify(input)) as JsonValue;
}

export function toWireObject(input: object): JsonObject {
  return JSON.parse(JSON.stringify(input)) as JsonObject;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function truncateText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

// ── 错误分类 ────────────────────────────────────────────────────────────────

export function extractErrorCode(err: unknown): string {
  if (err instanceof KernelRpcError) return err.code;
  const rec = asRecord(err);
  return rec !== null && typeof rec["code"] === "string" ? rec["code"] : "";
}

export function errorMessageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  const rec = asRecord(err);
  if (rec !== null && typeof rec["message"] === "string") return rec["message"];
  return "";
}

const MODEL_RE =
  /NO_MODEL|MODEL[-_]UNAVAILABLE|NO[-_]DEFAULT[-_]MODEL|NO[-_]ADAPTER|agent-preset\/no-default|session\/model-unavailable|llm\/no-model/i;
const CREDENTIAL_RE = /NO_CREDENTIAL|MISSING_CREDENTIAL|no-credential|credential|api[-_]?key/i;
const RATE_RE = /rate[-_]?limit|too many requests|\b429\b/i;

/** 错误 → 类别（ErrorBanner 文案分派；顺序：精确码优先，其次模型/凭据/限流模式）。 */
export function classifyError(err: unknown): ErrorKind {
  const code = extractErrorCode(err);
  const message = errorMessageOf(err);
  if (code === "") return "generic";
  if (code.startsWith("kernel/") || code === "permission/denied") return "kernel";
  if (code === "session/not-found") return "sessionMissing";
  if (code === "companion/not-found") return "notFound";
  if (code === "companion/already-exists") return "alreadyExists";
  if (code === "companion/memory-unavailable") return "memoryUnavailable";
  if (
    code === "companion/schedule-unavailable" ||
    code === "companion/schedule-failed" ||
    code === "schedule/input-invalid"
  ) {
    return "scheduleUnavailable";
  }
  if (code.startsWith("host/") || code === "companion/tts-failed") return "hostUnavailable";
  if (code === "companion/invalid-argument" || code === "gateway/arguments-invalid")
    return "invalid";
  if (RATE_RE.test(code) || RATE_RE.test(message)) return "rateLimit";
  if (CREDENTIAL_RE.test(code) || CREDENTIAL_RE.test(message)) return "credential";
  if (MODEL_RE.test(code) || MODEL_RE.test(message)) return "model";
  return "generic";
}

export function errorTitleKey(kind: ErrorKind): string {
  return `panel.companion.error.title.${kind}`;
}

export function errorHintKey(kind: ErrorKind): string {
  return `panel.companion.error.hint.${kind}`;
}

// ── 归一：伙伴 / 配置 / 设置 / 健康 ──────────────────────────────────────────

const VOICE_ENGINES: readonly VoiceEngine[] = ["sapi", "sherpa", "none"];

export function normalizeVoice(raw: unknown): CompanionVoice {
  const rec = asRecord(raw) ?? {};
  const engineRaw = asString(rec["engine"]);
  const engine: VoiceEngine = (VOICE_ENGINES as readonly string[]).includes(engineRaw)
    ? (engineRaw as VoiceEngine)
    : "sapi";
  const voice: CompanionVoice = {
    engine,
    rate: clamp(asNumber(rec["rate"], 0), -10, 10),
    pitch: clamp(asNumber(rec["pitch"], 0), -10, 10),
    volume: clamp(asNumber(rec["volume"], 100), 0, 100),
  };
  const voiceId = asString(rec["voiceId"]).trim();
  if (voiceId !== "") voice.voiceId = voiceId;
  return voice;
}

export function normalizeEmotion(raw: unknown): CompanionEmotion {
  const rec = asRecord(raw) ?? {};
  return {
    valence: clamp(asNumber(rec["valence"], 0), -1, 1),
    arousal: clamp(asNumber(rec["arousal"], 0.3), 0, 1),
    label: asString(rec["label"]) || "calm",
    updatedAt: asString(rec["updatedAt"]),
  };
}

const LEVEL_LABELS: Record<number, string> = {
  0: "初识",
  1: "熟悉",
  2: "朋友",
  3: "挚友",
  4: "知己",
  5: "羁绊",
};

export function levelForAffinity(affinity: number): number {
  const value = clamp(affinity, 0, 100);
  if (value >= 85) return 5;
  if (value >= 65) return 4;
  if (value >= 45) return 3;
  if (value >= 25) return 2;
  if (value >= 10) return 1;
  return 0;
}

/** `companion.*` 的伙伴记录 → 视图（缺 id/name 视为无效）。 */
export function normalizeCompanionView(raw: unknown): CompanionView | null {
  const rec = asRecord(raw);
  if (rec === null) return null;
  const id = asString(rec["id"]).trim();
  if (id === "") return null;
  const affinity = clamp(asNumber(rec["affinity"], 0), 0, 100);
  const levelRaw = asNumber(rec["level"], Number.NaN);
  const level = Number.isFinite(levelRaw)
    ? clamp(Math.round(levelRaw), 0, 5)
    : levelForAffinity(affinity);
  const view: CompanionView = {
    id,
    name: asString(rec["name"]),
    personaPrompt: asString(rec["personaPrompt"]),
    voice: normalizeVoice(rec["voice"]),
    affinity,
    level,
    levelLabel: asString(rec["levelLabel"]) || LEVEL_LABELS[level] || "初识",
    emotion: normalizeEmotion(rec["emotion"]),
    memoryAutoExtract: asBoolean(rec["memoryAutoExtract"], true),
    proactive: asBoolean(rec["proactive"], true),
    diaryEnabled: asBoolean(rec["diaryEnabled"], true),
    sessionId:
      typeof rec["sessionId"] === "string" && rec["sessionId"].trim() !== ""
        ? rec["sessionId"].trim()
        : null,
    sessionIds: strArray(rec["sessionIds"]),
    createdAt: asString(rec["createdAt"]),
    updatedAt: asString(rec["updatedAt"]),
  };
  const characterId = asString(rec["characterId"]).trim();
  if (characterId !== "") view.characterId = characterId;
  const avatarPath = asString(rec["avatarPath"]).trim();
  if (avatarPath !== "") view.avatarPath = avatarPath;
  const speechStyle = asString(rec["speechStyle"]).trim();
  if (speechStyle !== "") view.speechStyle = speechStyle;
  const greetingStyle = asString(rec["greetingStyle"]).trim();
  if (greetingStyle !== "") view.greetingStyle = greetingStyle;
  const avatars = asRecord(rec["emotionAvatars"]);
  if (avatars !== null) {
    const map: Record<string, string> = {};
    for (const [key, value] of Object.entries(avatars))
      if (typeof value === "string") map[key] = value;
    if (Object.keys(map).length > 0) view.emotionAvatars = map;
  }
  return view;
}

export function normalizeCompanionList(raw: unknown): {
  companions: CompanionView[];
  total: number;
} {
  const rec = asRecord(raw);
  const list = Array.isArray(rec?.["companions"]) ? (rec["companions"] as unknown[]) : [];
  const companions: CompanionView[] = [];
  for (const item of list) {
    const view = normalizeCompanionView(item);
    if (view !== null) companions.push(view);
  }
  return { companions, total: companions.length };
}

export function normalizeChatConfig(raw: unknown): CompanionChatConfig {
  const rec = asRecord(raw) ?? {};
  const companion = normalizeCompanionView(rec["companion"]);
  if (companion === null) {
    throw new CompanionBadResponseError(
      "companion/bad-response",
      "companion/chatConfig returned no companion"
    );
  }
  return {
    companion,
    agentPreset: asString(rec["agentPreset"]) || COMPANION_AGENT_PRESET,
    sessionId:
      typeof rec["sessionId"] === "string" && rec["sessionId"].trim() !== ""
        ? rec["sessionId"].trim()
        : null,
    greeting: asString(rec["greeting"]),
    voice: normalizeVoice(rec["voice"] ?? companion.voice),
    memoryAutoExtract: asBoolean(rec["memoryAutoExtract"], companion.memoryAutoExtract),
    diaryEnabled: asBoolean(rec["diaryEnabled"], companion.diaryEnabled),
    proactive: asBoolean(rec["proactive"], companion.proactive),
    injectionMaxBytes: asNumber(rec["injectionMaxBytes"], 8192),
    healthHint:
      typeof rec["healthHint"] === "string" && rec["healthHint"] !== "" ? rec["healthHint"] : null,
  };
}

/** 面板内部坏回包错误（网络成功但形状不符）。 */
export class CompanionBadResponseError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "CompanionBadResponseError";
    this.code = code;
  }
}

export const DEFAULT_COMPANION_SETTINGS: CompanionSettings = {
  healthHintsEnabled: true,
  dailyAffinityCap: 30,
  lateNightStartHour: 23,
  longSessionTurns: 12,
  diaryAutoEnabled: true,
  memoryAutoEnabled: true,
};

export function normalizeSettings(raw: unknown): CompanionSettings {
  const rec = asRecord(raw) ?? {};
  return {
    healthHintsEnabled: asBoolean(
      rec["healthHintsEnabled"],
      DEFAULT_COMPANION_SETTINGS.healthHintsEnabled
    ),
    dailyAffinityCap: asNumber(
      rec["dailyAffinityCap"],
      DEFAULT_COMPANION_SETTINGS.dailyAffinityCap
    ),
    lateNightStartHour: asNumber(
      rec["lateNightStartHour"],
      DEFAULT_COMPANION_SETTINGS.lateNightStartHour
    ),
    longSessionTurns: asNumber(
      rec["longSessionTurns"],
      DEFAULT_COMPANION_SETTINGS.longSessionTurns
    ),
    diaryAutoEnabled: asBoolean(
      rec["diaryAutoEnabled"],
      DEFAULT_COMPANION_SETTINGS.diaryAutoEnabled
    ),
    memoryAutoEnabled: asBoolean(
      rec["memoryAutoEnabled"],
      DEFAULT_COMPANION_SETTINGS.memoryAutoEnabled
    ),
  };
}

export function normalizeHealth(raw: unknown): CompanionHealth | null {
  const rec = asRecord(raw);
  if (rec === null) return null;
  const companionId = asString(rec["companionId"]).trim();
  if (companionId === "") return null;
  const affinity = clamp(asNumber(rec["affinity"], 0), 0, 100);
  const level = clamp(Math.round(asNumber(rec["level"], levelForAffinity(affinity))), 0, 5);
  const nextRaw = rec["nextThreshold"];
  return {
    companionId,
    name: asString(rec["name"]),
    affinity,
    level,
    levelLabel: asString(rec["levelLabel"]) || LEVEL_LABELS[level] || "初识",
    nextThreshold: typeof nextRaw === "number" && Number.isFinite(nextRaw) ? nextRaw : null,
    progress: clamp(asNumber(rec["progress"], 0), 0, 1),
    emotion: normalizeEmotion(rec["emotion"]),
    dailyDate: asString(rec["dailyDate"]),
    dailyGained: asNumber(rec["dailyGained"], 0),
    dailyCap: asNumber(rec["dailyCap"], 0),
    capped: rec["capped"] === true,
    interactionsToday: asNumber(rec["interactionsToday"], 0),
    lateNight: rec["lateNight"] === true,
    longSession: rec["longSession"] === true,
    healthHint:
      typeof rec["healthHint"] === "string" && rec["healthHint"] !== "" ? rec["healthHint"] : null,
  };
}

// ── 归一：日记 / 心情 / 主动问候 / 记忆 / 角色卡 ──────────────────────────────

export function normalizeDiaries(raw: unknown): { diaries: CompanionDiary[]; total: number } {
  const rec = asRecord(raw);
  const list = Array.isArray(rec?.["diaries"]) ? (rec["diaries"] as unknown[]) : [];
  const diaries: CompanionDiary[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (r === null) continue;
    const id = asString(r["id"]);
    if (id === "") continue;
    const diary: CompanionDiary = {
      id,
      companionId: asString(r["companionId"]),
      date: asString(r["date"]),
      summaryMd: asString(r["summaryMd"]),
      createdAt: asString(r["createdAt"]),
    };
    const sessionId = asString(r["sessionId"]);
    if (sessionId !== "") diary.sessionId = sessionId;
    const updatedAt = asString(r["updatedAt"]);
    if (updatedAt !== "") diary.updatedAt = updatedAt;
    if (r["auto"] === true) diary.auto = true;
    diaries.push(diary);
  }
  return { diaries, total: asNumber(rec?.["total"], diaries.length) };
}

export function normalizeMoodLogs(raw: unknown): { moodLogs: MoodLog[]; total: number } {
  const rec = asRecord(raw);
  const list = Array.isArray(rec?.["moodLogs"]) ? (rec["moodLogs"] as unknown[]) : [];
  const moodLogs: MoodLog[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (r === null) continue;
    const id = asString(r["id"]);
    if (id === "") continue;
    const mood: MoodLog = {
      id,
      companionId: asString(r["companionId"]),
      date: asString(r["date"]),
      label: asString(r["label"]),
      score: Math.round(clamp(asNumber(r["score"], 0), -2, 2)),
      createdAt: asString(r["createdAt"]),
    };
    const note = asString(r["note"]);
    if (note !== "") mood.note = note;
    moodLogs.push(mood);
  }
  return { moodLogs, total: asNumber(rec?.["total"], moodLogs.length) };
}

function isProactiveKind(value: string): value is ProactiveKind {
  return (PROACTIVE_KINDS as readonly string[]).includes(value);
}

export function normalizeProactiveList(raw: unknown): {
  proactive: CompanionProactive[];
  total: number;
} {
  const rec = asRecord(raw);
  const list = Array.isArray(rec?.["proactive"]) ? (rec["proactive"] as unknown[]) : [];
  const proactive: CompanionProactive[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (r === null) continue;
    const id = asString(r["id"]);
    if (id === "") continue;
    const kindRaw = asString(r["kind"]);
    const record: CompanionProactive = {
      id,
      companionId: asString(r["companionId"]),
      scheduleId: asString(r["scheduleId"]),
      kind: isProactiveKind(kindRaw) ? kindRaw : "custom",
      text: asString(r["text"]),
      enabled: r["enabled"] !== false,
      createdAt: asString(r["createdAt"]),
      updatedAt: asString(r["updatedAt"]),
    };
    const title = asString(r["title"]);
    if (title !== "") record.title = title;
    if (typeof r["deliveryCount"] === "number") record.deliveryCount = r["deliveryCount"];
    const lastDeliveredAt = asString(r["lastDeliveredAt"]);
    if (lastDeliveredAt !== "") record.lastDeliveredAt = lastDeliveredAt;
    proactive.push(record);
  }
  return { proactive, total: asNumber(rec?.["total"], proactive.length) };
}

export function normalizeMemories(raw: unknown): MemoryView[] {
  const rec = asRecord(raw);
  const list = Array.isArray(rec?.["memories"]) ? (rec["memories"] as unknown[]) : [];
  const out: MemoryView[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (r === null) continue;
    const id = asString(r["id"]);
    if (id === "") continue;
    out.push({
      id,
      content: asString(r["content"]),
      tags: strArray(r["tags"]),
      enabled: r["enabled"] !== false,
      weight: asNumber(r["weight"], 1),
      createdAt: asString(r["createdAt"]),
      updatedAt: asString(r["updatedAt"]),
      hasEmbedding: r["hasEmbedding"] === true,
    });
  }
  return out;
}

export function normalizeMemoryHits(raw: unknown): MemoryHit[] {
  const rec = asRecord(raw);
  const list = Array.isArray(rec?.["results"]) ? (rec["results"] as unknown[]) : [];
  const out: MemoryHit[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (r === null) continue;
    const id = asString(r["id"]);
    if (id === "") continue;
    out.push({
      id,
      content: asString(r["content"]),
      tags: strArray(r["tags"]),
      weight: asNumber(r["weight"], 1),
      updatedAt: asString(r["updatedAt"]),
      similarity: asNumber(r["similarity"], 0),
      score: asNumber(r["score"], 0),
    });
  }
  return out;
}

export function normalizeCards(raw: unknown): CardLite[] {
  if (!Array.isArray(raw)) return [];
  const out: CardLite[] = [];
  for (const item of raw) {
    const r = asRecord(item);
    if (r === null) continue;
    const id = asString(r["id"]).trim();
    if (id === "") continue;
    out.push({
      id,
      name: asString(r["name"]),
      description: asString(r["description"]),
      personality: asString(r["personality"]),
      tags: strArray(r["tags"]),
    });
  }
  return out;
}

// ── 会话事件 → 消息 ──────────────────────────────────────────────────────────

function coerceEvent(raw: unknown): CompanionEvent | null {
  const rec = asRecord(raw);
  if (rec === null) return null;
  const type = rec["type"];
  if (typeof type !== "string" || type === "") return null;
  const seq = rec["seq"];
  const time = rec["time"];
  return {
    type,
    seq: typeof seq === "number" && Number.isFinite(seq) ? seq : -1,
    time: typeof time === "number" && Number.isFinite(time) ? time : 0,
    data: rec["data"],
  };
}

/** 事件条目（`{type:'event', event}` 或事件本身）→ CompanionEvent[]。 */
export function parseEventEntries(raw: unknown): CompanionEvent[] {
  const out: CompanionEvent[] = [];
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    const rec = asRecord(item);
    if (rec === null) continue;
    const inner = rec["type"] === "event" ? rec["event"] : rec;
    const event = coerceEvent(inner);
    if (event !== null && event.seq >= 0) out.push(event);
  }
  return out;
}

/** `session/events` → `{events, cursor}`（records 数组）。 */
export function parseEventsPage(raw: unknown): { events: CompanionEvent[]; cursor: number } {
  const rec = asRecord(raw);
  const events = parseEventEntries(rec?.["records"]);
  const cursorRaw = rec?.["cursor"];
  const cursor =
    typeof cursorRaw === "number" && Number.isFinite(cursorRaw) ? cursorRaw : maxSeqOf(events);
  return { events, cursor };
}

/** `session/observeEvent` 帧 → 事件（`ready` 等非事件帧返回 null）。 */
export function parseStreamFrame(frame: unknown): CompanionEvent | null {
  const rec = asRecord(frame);
  if (rec === null || rec["type"] !== "event") return null;
  const event = coerceEvent(rec["event"]);
  return event !== null && event.seq >= 0 ? event : null;
}

/** `session/wait` → `{reason, events}`（output.records 中本轮新增的事件）。 */
export function parseWaitResult(raw: unknown): WaitOutcome {
  const rec = asRecord(raw);
  if (rec === null) return { reason: "unknown", events: [] };
  const reason = asString(rec["reason"]) || "unknown";
  const output = asRecord(rec["output"]) ?? {};
  return { reason, events: parseEventEntries(output["records"]) };
}

/** 按 seq 去重合并事件（保持升序）；无变化时返回原数组引用。 */
export function mergeEvents(
  prev: CompanionEvent[],
  incoming: readonly CompanionEvent[]
): CompanionEvent[] {
  if (incoming.length === 0) return prev;
  const bySeq = new Map<number, CompanionEvent>();
  for (const ev of prev) bySeq.set(ev.seq, ev);
  let changed = false;
  for (const ev of incoming) {
    if (bySeq.has(ev.seq)) continue;
    bySeq.set(ev.seq, ev);
    changed = true;
  }
  if (!changed) return prev;
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

export function maxSeqOf(events: readonly CompanionEvent[]): number {
  let max = -1;
  for (const ev of events) if (ev.seq > max) max = ev.seq;
  return max;
}

/** DSH 消息 content 块的纯文本（text 块拼接）。 */
export function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    const rec = asRecord(block);
    if (rec === null) continue;
    if (rec["type"] === "text" && typeof rec["text"] === "string") parts.push(rec["text"]);
  }
  return parts.join("");
}

/**
 * 由会话事件还原舞台气泡：
 *   · `user/message`：仅 `source.kind === 'user' | undefined` 的真人消息（跳过 mychat-companion 注入快照 /
 *     runtime-context / 知识或记忆快照）；`source.kind === 'schedule'` 记为主动问候气泡（role proactive）；
 *   · `assistant/message`：`data.message.content` 的 text 块 → 伙伴气泡；空文本跳过；
 *   · 其余事件忽略。
 */
export function extractMessages(events: readonly CompanionEvent[]): ChatMessage[] {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const out: ChatMessage[] = [];
  for (const ev of ordered) {
    const data = asRecord(ev.data);
    if (data === null) continue;
    if (ev.type === "user/message") {
      const source = asRecord(data["source"]) ?? {};
      const kind = asString(source["kind"]);
      const text = extractText(data["content"]);
      if (text.trim() === "") continue;
      if (kind === "schedule") {
        out.push({
          id: asString(data["id"]) || `proactive-${String(ev.seq)}`,
          role: "proactive",
          kind: "proactive",
          text,
          time: ev.time > 0 ? ev.time : null,
        });
        continue;
      }
      if (kind !== "" && kind !== "user") continue;
      out.push({
        id: asString(data["id"]) || `user-${String(ev.seq)}`,
        role: "user",
        kind: "chat",
        text,
        time: ev.time > 0 ? ev.time : null,
      });
    } else if (ev.type === "assistant/message") {
      const message = asRecord(data["message"]);
      if (message === null) continue;
      const text = extractText(message["content"]);
      if (text.trim() === "") continue;
      out.push({
        id: asString(message["id"]) || `assistant-${String(ev.seq)}`,
        role: "assistant",
        kind: "chat",
        text,
        time: ev.time > 0 ? ev.time : null,
      });
    }
  }
  return out;
}

/** 事件中 `seq > afterSeq` 的最后一条 `turn/end` 的失败信息（正常结束 → null）。 */
export function findTurnFailureAfter(
  events: readonly CompanionEvent[],
  afterSeq: number
): TurnFailure | null {
  let lastSeq = afterSeq;
  let last: CompanionEvent | null = null;
  for (const ev of events) {
    if (ev.type !== "turn/end") continue;
    if (ev.seq <= afterSeq) continue;
    if (last === null || ev.seq > lastSeq) {
      lastSeq = ev.seq;
      last = ev;
    }
  }
  if (last === null) return null;
  const data = asRecord(last.data);
  const reason = asRecord(data?.["reason"]);
  if (reason === null) return null;
  const kind = asString(reason["kind"]);
  if (kind === "error") {
    const err = asRecord(reason["error"]) ?? {};
    return { code: asString(err["code"]), message: asString(err["message"]), aborted: false };
  }
  if (kind === "aborted") return { code: "", message: "", aborted: true };
  return null;
}

export interface PromptRequest {
  requestId: string;
  sessionId: string;
  mode: "queue";
  content: Array<{ type: "text"; text: string }>;
}

export function buildPromptRequest(
  sessionId: string,
  text: string,
  requestId: string
): PromptRequest {
  return {
    requestId,
    sessionId,
    mode: "queue",
    content: [{ type: "text", text }],
  };
}

export interface EventsRequest {
  address: { kind: "session"; sessionId: string };
  maxMessages: number;
}

export function buildEventsRequest(sessionId: string): EventsRequest {
  return {
    address: { kind: "session", sessionId },
    maxMessages: HISTORY_PAGE_MESSAGES,
  };
}

let requestCounter = 0;
export function nextRequestId(): string {
  requestCounter += 1;
  return `cmp-${Date.now().toString(36)}-${requestCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// ── 展示辅助：情绪 / 亲密度 / 心情 / 快捷动作 / 声线 ─────────────────────────

const EMOTION_EMOJI: Record<string, string> = {
  calm: "😌",
  neutral: "🙂",
  happy: "😊",
  excited: "🤩",
  affectionate: "🥰",
  shy: "😳",
  grateful: "🙏",
  sad: "😢",
  worried: "😟",
  lonely: "😔",
  tired: "😪",
  angry: "😠",
};

export function isKnownEmotion(label: string): boolean {
  return Object.prototype.hasOwnProperty.call(EMOTION_EMOJI, label.toLowerCase());
}

export function emotionEmoji(label: string): string {
  return EMOTION_EMOJI[label.toLowerCase()] ?? "🙂";
}

export type EmotionTone = "positive" | "neutral" | "negative";
export type ArousalBand = "high" | "mid" | "low";

/** 情绪色环基调：valence > 0.25 正向 / < -0.25 负向 / 其余平稳。 */
export function emotionTone(emotion: Pick<CompanionEmotion, "valence">): EmotionTone {
  if (emotion.valence > 0.25) return "positive";
  if (emotion.valence < -0.25) return "negative";
  return "neutral";
}

/** 情绪色环强度带：arousal ≥ 0.6 高 / ≤ 0.3 低 / 其余中。 */
export function arousalBand(emotion: Pick<CompanionEmotion, "arousal">): ArousalBand {
  if (emotion.arousal >= 0.6) return "high";
  if (emotion.arousal <= 0.3) return "low";
  return "mid";
}

export function emotionToneKey(tone: EmotionTone): string {
  return `panel.companion.emotion.tone.${tone}`;
}

export function emotionLabelKey(label: string): string | null {
  return isKnownEmotion(label) ? `panel.companion.emotion.${label.toLowerCase()}` : null;
}

export function levelLabelKey(level: number): string {
  return `panel.companion.level.l${String(clamp(Math.round(level), 0, 5))}`;
}

/** 引擎 → i18n key。 */
export function engineLabelKey(engine: VoiceEngine): string {
  return `panel.companion.settings.engine.${engine}`;
}

/** 情绪标签的本地化展示（未知标签原样返回）。 */
export function emotionText(label: string, t: (key: string) => string): string {
  const key = emotionLabelKey(label);
  if (key === null) return label;
  const text = t(key);
  return text === key ? label : text;
}

/** 亲密度等级名的本地化展示（分片缺失时退回内核的 levelLabel）。 */
export function levelText(level: number, fallback: string, t: (key: string) => string): string {
  const key = levelLabelKey(level);
  const text = t(key);
  return text === key ? fallback : text;
}

/** 心形等级：level 0..5 → 点亮 1..5 颗心。 */
export function heartsFor(level: number): { filled: number; text: string } {
  const filled = clamp(Math.round(level) + 1, 1, 5);
  return { filled, text: `${"♥".repeat(filled)}${"♡".repeat(5 - filled)}` };
}

export interface MoodOption {
  score: number;
  emoji: string;
  /** 写入 MoodLog.label 的 zh 文案（kernel 按 score 判分；label 仅作展示）。 */
  label: string;
  labelKey: string;
}

export const MOOD_OPTIONS: readonly MoodOption[] = [
  { score: 2, emoji: "😄", label: "很开心", labelKey: "panel.companion.mood.veryHappy" },
  { score: 1, emoji: "🙂", label: "还不错", labelKey: "panel.companion.mood.happy" },
  { score: 0, emoji: "😐", label: "平静", labelKey: "panel.companion.mood.calm" },
  { score: -1, emoji: "😔", label: "有点低落", labelKey: "panel.companion.mood.low" },
  { score: -2, emoji: "😢", label: "很难过", labelKey: "panel.companion.mood.sad" },
];

export function moodOptionFor(score: number): MoodOption {
  const rounded = Math.round(clamp(score, -2, 2));
  const fallback: MoodOption = {
    score: 0,
    emoji: "😐",
    label: "平静",
    labelKey: "panel.companion.mood.calm",
  };
  return MOOD_OPTIONS.find((m) => m.score === rounded) ?? fallback;
}

export interface QuickAction {
  id: "hug" | "morning";
  labelKey: string;
  textKey: string;
}

export const QUICK_ACTIONS: readonly QuickAction[] = [
  { id: "hug", labelKey: "panel.companion.quick.hug", textKey: "panel.companion.quick.hugText" },
  {
    id: "morning",
    labelKey: "panel.companion.quick.morning",
    textKey: "panel.companion.quick.morningText",
  },
];

export function proactiveKindLabelKey(kind: ProactiveKind): string {
  return `panel.companion.settings.proactiveKind.${kind}`;
}

/** 声线 → 宿主 `host.voice.ttsSpeak` 选项（SAPI fallback）。 */
export function voiceOptionsFor(voice: CompanionVoice | null | undefined): TtsOptions {
  if (voice === null || voice === undefined) return {};
  const opts: TtsOptions = {};
  if (Number.isFinite(voice.rate)) opts.rate = clamp(Math.round(voice.rate), -10, 10);
  if (Number.isFinite(voice.volume)) opts.volume = clamp(Math.round(voice.volume), 0, 100);
  if (typeof voice.voiceId === "string" && voice.voiceId.trim() !== "")
    opts.voice = voice.voiceId.trim();
  return opts;
}

/** whisper 状态（host.components.whisperStatus 原始读数）→ {present, path}。 */
export function parseWhisperStatus(raw: unknown): WhisperStatusView {
  const r = asRecord(raw) ?? {};
  const path = asString(r["modelPath"]) || asString(r["model_path"]);
  return {
    present: r["modelPresent"] === true || r["model_present"] === true || r["installed"] === true,
    path,
  };
}

/** 本地日期 `YYYY-MM-DD`（moodLog/diary 默认日期展示用）。 */
export function localDateString(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
