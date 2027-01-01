// panels/companion/api.ts — AI 伙伴面板的内核调用面（W9-E）。
// 只经由 PanelProps.kernel（rpc / stream）访问内核，不直接 fetch / invoke / localStorage；不直读域文件。
//   · `companion` ns（docs/kernel-namespaces.md §companion；kernel-companion）：list / get / create / update / delete /
//     setEmotion / addAffinity / chatConfig / moodLog / listMoodLogs / deleteMoodLog / diaryGenerate / listDiaries /
//     deleteDiary / proactiveCreate / listProactive / updateProactive / deleteProactive / ttsSpeak / remember / recall /
//     extractMemory / getSettings / updateSettings / healthStatus；
//   · `memory` ns（§memory；kernel-memory）：list / save / delete（右抽屉记忆的查看 / 编辑 / 删除）；
//   · `characters` ns（§characters）：list（从角色卡创建伙伴）；
//   · DSH 原生 `session` ns（§4）：create / prompt / cancel / wait / events / state / observeEvent（wire args 键 `request`）。
//
// wire 实参形状（W7 验收 P0 教训）：`kernel.rpc(ns, method, args)` 的 args 顶层键必须**恰好**是内核方法形参名
// （见 docs/kernel-namespaces.md 方法表和 sidecar/plugins/kernel-companion/src/index.ts 的形参名）：
// `create(companion)` → `{companion}`；`update(patch)` → `{patch}`；`setEmotion(id, emotion)` → `{id, emotion}`；
// `addAffinity(id, delta, reason)` → `{id, delta, reason}`；`* (request)` → `{request}`；`delete*(id)` → `{id}`；
// `getSettings()` / `list()` → `{}`。不展平、不多包一层。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import {
  asRecord,
  asString,
  buildEventsRequest,
  CompanionBadResponseError,
  normalizeChatConfig,
  normalizeCompanionList,
  normalizeCompanionView,
  normalizeDiaries,
  normalizeHealth,
  normalizeCards,
  normalizeMemories,
  normalizeMemoryHits,
  normalizeMoodLogs,
  normalizeProactiveList,
  normalizeSettings,
  parseEventsPage,
  parseWaitResult,
  toWireObject,
  type EventsRequest,
  type PromptRequest,
} from "./logic";
import type {
  CardLite,
  CompanionChatConfig,
  CompanionDiary,
  CompanionHealth,
  CompanionSettings,
  CompanionView,
  CompanionVoice,
  MemoryHit,
  MemoryView,
  MoodLog,
  ProactiveKind,
  WaitOutcome,
} from "./types";

export { CompanionBadResponseError as CompanionPanelError };

// ── companion ns（mychat_companion 域 + 自动记忆/日记/亲密度管线）─────────────

/** `companion/list`（wire args `[]`）→ `{companions, total}`。 */
export async function listCompanions(
  kernel: KernelClient
): Promise<{ companions: CompanionView[]; total: number }> {
  const raw = await kernel.rpc<unknown>("companion", "list", {});
  return normalizeCompanionList(raw);
}

/** `companion/get`（wire args `['id']`）→ 视图或 null。 */
export async function getCompanion(
  kernel: KernelClient,
  id: string
): Promise<CompanionView | null> {
  const raw = await kernel.rpc<unknown>("companion", "get", { id });
  return normalizeCompanionView(asRecord(raw)?.["companion"]);
}

/** `companion/create`（wire args `['companion']`）→ 新伙伴视图（created:true）。 */
export async function createCompanion(
  kernel: KernelClient,
  companion: JsonObject
): Promise<CompanionView> {
  const raw = await kernel.rpc<unknown>("companion", "create", {
    companion: toWireObject(companion),
  });
  const view = normalizeCompanionView(asRecord(raw)?.["companion"]);
  if (view === null) {
    throw new CompanionBadResponseError(
      "companion/bad-response",
      "companion/create returned no companion"
    );
  }
  return view;
}

/** `companion/update`（wire args `['patch']`，patch 必须带 id）→ 更新后的视图。 */
export async function updateCompanion(
  kernel: KernelClient,
  patch: JsonObject
): Promise<CompanionView> {
  const raw = await kernel.rpc<unknown>("companion", "update", { patch: toWireObject(patch) });
  const view = normalizeCompanionView(asRecord(raw)?.["companion"]);
  if (view === null) {
    throw new CompanionBadResponseError(
      "companion/bad-response",
      "companion/update returned no companion"
    );
  }
  return view;
}

/** `companion/delete`（wire args `['id']`）→ `{deleted, removed}`。 */
export async function deleteCompanion(kernel: KernelClient, id: string): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("companion", "delete", { id });
  return asRecord(raw)?.["deleted"] === true;
}

/** `companion/setEmotion`（wire args `['id','emotion']`）→ 更新后的视图。 */
export async function setCompanionEmotion(
  kernel: KernelClient,
  id: string,
  emotion: JsonObject
): Promise<CompanionView> {
  const raw = await kernel.rpc<unknown>("companion", "setEmotion", { id, emotion });
  const view = normalizeCompanionView(asRecord(raw)?.["companion"]);
  if (view === null) {
    throw new CompanionBadResponseError(
      "companion/bad-response",
      "companion/setEmotion returned no companion"
    );
  }
  return view;
}

/** `companion/addAffinity`（wire args `['id','delta','reason']`）→ 结果（含 levelUp/milestone/healthHint）。 */
export interface AffinityResult {
  companion: CompanionView | null;
  requested: number;
  gained: number;
  capped: boolean;
  capReached: boolean;
  levelBefore: number;
  levelAfter: number;
  levelUp: boolean;
  milestone: string | null;
  healthHint: string | null;
  dailyGained: number;
  dailyCap: number;
  interactionsToday: number;
}

export async function addCompanionAffinity(
  kernel: KernelClient,
  id: string,
  delta: number,
  reason: string
): Promise<AffinityResult> {
  const raw = await kernel.rpc<unknown>("companion", "addAffinity", { id, delta, reason });
  const rec = asRecord(raw) ?? {};
  return {
    companion: normalizeCompanionView(rec["companion"]),
    requested: Number(rec["requested"] ?? 0),
    gained: Number(rec["gained"] ?? 0),
    capped: rec["capped"] === true,
    capReached: rec["capReached"] === true,
    levelBefore: Number(rec["levelBefore"] ?? 0),
    levelAfter: Number(rec["levelAfter"] ?? 0),
    levelUp: rec["levelUp"] === true,
    milestone: typeof rec["milestone"] === "string" ? rec["milestone"] : null,
    healthHint: typeof rec["healthHint"] === "string" ? rec["healthHint"] : null,
    dailyGained: Number(rec["dailyGained"] ?? 0),
    dailyCap: Number(rec["dailyCap"] ?? 0),
    interactionsToday: Number(rec["interactionsToday"] ?? 0),
  };
}

/** `companion/chatConfig`（wire args `['request']`；request={companionId, sessionId?, query?}）。 */
export async function getChatConfig(
  kernel: KernelClient,
  request: { companionId: string; sessionId?: string; query?: string }
): Promise<CompanionChatConfig> {
  const raw = await kernel.rpc<unknown>("companion", "chatConfig", {
    request: toWireObject(request),
  });
  return normalizeChatConfig(raw);
}

/** `companion/moodLog`（wire args `['request']`；request={companionId, label, score?, note?, date?, id?}）。 */
export async function logMood(
  kernel: KernelClient,
  request: { companionId: string; label: string; score?: number; note?: string; date?: string }
): Promise<{ moodLog: MoodLog; reply: string; companion: CompanionView | null }> {
  const raw = await kernel.rpc<unknown>("companion", "moodLog", { request: toWireObject(request) });
  const rec = asRecord(raw) ?? {};
  const moodRaw = asRecord(rec["moodLog"]);
  const moodLog: MoodLog = {
    id: asString(moodRaw?.["id"]),
    companionId: asString(moodRaw?.["companionId"]),
    date: asString(moodRaw?.["date"]),
    label: asString(moodRaw?.["label"]),
    score: Number(moodRaw?.["score"] ?? 0),
    createdAt: asString(moodRaw?.["createdAt"]),
  };
  const note = asString(moodRaw?.["note"]);
  if (note !== "") moodLog.note = note;
  return {
    moodLog,
    reply: asString(rec["reply"]),
    companion: normalizeCompanionView(rec["companion"]),
  };
}

/** `companion/listMoodLogs`（wire args `['request']`；request={companionId?, from?, to?, limit?}）。 */
export async function listMoodLogs(
  kernel: KernelClient,
  request: { companionId?: string; from?: string; to?: string; limit?: number }
): Promise<{ moodLogs: MoodLog[]; total: number }> {
  const raw = await kernel.rpc<unknown>("companion", "listMoodLogs", {
    request: toWireObject(request),
  });
  return normalizeMoodLogs(raw);
}

/** `companion/deleteMoodLog`（wire args `['id']`）→ `{deleted}`。 */
export async function deleteMoodLog(kernel: KernelClient, id: string): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("companion", "deleteMoodLog", { id });
  return asRecord(raw)?.["deleted"] === true;
}

/** `companion/diaryGenerate`（wire args `['request']`；request={companionId, date?, summaryMd?, sessionId?, auto?}）。 */
export async function generateDiary(
  kernel: KernelClient,
  request: {
    companionId: string;
    date?: string;
    summaryMd?: string;
    sessionId?: string;
    auto?: boolean;
  }
): Promise<{ diary: CompanionDiary; created: boolean }> {
  const raw = await kernel.rpc<unknown>("companion", "diaryGenerate", {
    request: toWireObject(request),
  });
  const rec = asRecord(raw) ?? {};
  const diary = normalizeDiaries({ diaries: rec["diary"] === undefined ? [] : [rec["diary"]] })
    .diaries[0];
  if (diary === undefined) {
    throw new CompanionBadResponseError(
      "companion/bad-response",
      "companion/diaryGenerate returned no diary"
    );
  }
  return { diary, created: rec["created"] === true };
}

/** `companion/listDiaries`（wire args `['request']`；request={companionId?, from?, to?, limit?}）。 */
export async function listDiaries(
  kernel: KernelClient,
  request: { companionId?: string; from?: string; to?: string; limit?: number }
): Promise<{ diaries: CompanionDiary[]; total: number }> {
  const raw = await kernel.rpc<unknown>("companion", "listDiaries", {
    request: toWireObject(request),
  });
  return normalizeDiaries(raw);
}

/** `companion/deleteDiary`（wire args `['id']`）→ `{deleted}`。 */
export async function deleteDiary(kernel: KernelClient, id: string): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("companion", "deleteDiary", { id });
  return asRecord(raw)?.["deleted"] === true;
}

/** `companion/proactiveCreate`（wire args `['request']`；request={companionId, kind, text?, title?, time?, timeZone?, timing?, enabled?, sessionId?}）。 */
export async function createProactive(
  kernel: KernelClient,
  request: {
    companionId: string;
    kind: ProactiveKind;
    text?: string;
    title?: string;
    time?: string;
    timeZone?: string;
    enabled?: boolean;
    sessionId?: string;
  }
): Promise<{ scheduleId: string; scheduled: boolean }> {
  const raw = await kernel.rpc<unknown>("companion", "proactiveCreate", {
    request: toWireObject(request),
  });
  const rec = asRecord(raw) ?? {};
  return { scheduleId: asString(rec["scheduleId"]), scheduled: rec["scheduled"] === true };
}

/** `companion/listProactive`（wire args `['request']`；request={companionId?}）。 */
export async function listProactive(
  kernel: KernelClient,
  request: { companionId?: string }
): Promise<{ proactive: ReturnType<typeof normalizeProactiveList>["proactive"]; total: number }> {
  const raw = await kernel.rpc<unknown>("companion", "listProactive", {
    request: toWireObject(request),
  });
  return normalizeProactiveList(raw);
}

/** `companion/updateProactive`（wire args `['request']`；request={id, patch:{kind?, text?, title?, timing?|time?|timeZone?, enabled?, sessionId?}}）。 */
export async function updateProactive(
  kernel: KernelClient,
  request: { id: string; patch: JsonObject }
): Promise<{ scheduleUpdated: boolean }> {
  const raw = await kernel.rpc<unknown>("companion", "updateProactive", {
    request: toWireObject(request),
  });
  return { scheduleUpdated: asRecord(raw)?.["scheduleUpdated"] === true };
}

/** `companion/deleteProactive`（wire args `['id']`）→ `{deleted, scheduleRemoved}`。 */
export async function deleteProactive(
  kernel: KernelClient,
  id: string
): Promise<{ deleted: boolean; scheduleRemoved: boolean }> {
  const raw = await kernel.rpc<unknown>("companion", "deleteProactive", { id });
  const rec = asRecord(raw) ?? {};
  return { deleted: rec["deleted"] === true, scheduleRemoved: rec["scheduleRemoved"] === true };
}

/** `companion/ttsSpeak`（wire args `['request']`；request={companionId?, text, rate?, volume?, voice?}）。 */
export interface TtsResult {
  spoken: boolean;
  engine: string;
  reason: string;
  companionId: string | null;
}

export async function ttsSpeak(
  kernel: KernelClient,
  request: { companionId?: string; text: string; rate?: number; volume?: number; voice?: string }
): Promise<TtsResult> {
  const raw = await kernel.rpc<unknown>("companion", "ttsSpeak", {
    request: toWireObject(request),
  });
  const rec = asRecord(raw) ?? {};
  const companionId = asString(rec["companionId"]);
  return {
    spoken: rec["spoken"] === true,
    engine: asString(rec["engine"]),
    reason: asString(rec["reason"]),
    companionId: companionId === "" ? null : companionId,
  };
}

/** `companion/remember`（wire args `['request']`；request={companionId, content, tags?}）→ 写入的记忆。 */
export async function remember(
  kernel: KernelClient,
  request: { companionId: string; content: string; tags?: string[] }
): Promise<{ memory: MemoryView | null; created: boolean; tags: string[] }> {
  const raw = await kernel.rpc<unknown>("companion", "remember", {
    request: toWireObject(request),
  });
  const rec = asRecord(raw) ?? {};
  const memories = normalizeMemories({
    memories: rec["memory"] === undefined || rec["memory"] === null ? [] : [rec["memory"]],
  });
  return {
    memory: memories[0] ?? null,
    created: rec["created"] === true,
    tags: Array.isArray(rec["tags"])
      ? (rec["tags"] as unknown[]).filter((t): t is string => typeof t === "string")
      : [],
  };
}

/** `companion/recall`（wire args `['request']`；request={companionId, query, topK?, allCompanions?}）→ 命中记忆。 */
export async function recall(
  kernel: KernelClient,
  request: { companionId: string; query: string; topK?: number; allCompanions?: boolean }
): Promise<{ query: string; results: MemoryHit[]; total: number }> {
  const raw = await kernel.rpc<unknown>("companion", "recall", { request: toWireObject(request) });
  const results = normalizeMemoryHits(raw);
  const rec = asRecord(raw) ?? {};
  return { query: asString(rec["query"]), results, total: Number(rec["total"] ?? results.length) };
}

/** `companion/extractMemory`（wire args `['request']`；request={companionId, text?, sessionId?, date?}）。 */
export async function extractMemory(
  kernel: KernelClient,
  request: { companionId: string; text?: string; sessionId?: string; date?: string }
): Promise<{
  candidates: string[];
  written: Array<{ id: string; content: string }>;
  skipped: string[];
}> {
  const raw = await kernel.rpc<unknown>("companion", "extractMemory", {
    request: toWireObject(request),
  });
  const rec = asRecord(raw) ?? {};
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const written = Array.isArray(rec["written"])
    ? (rec["written"] as unknown[]).flatMap((x) => {
        const r = asRecord(x);
        return r === null ? [] : [{ id: asString(r["id"]), content: asString(r["content"]) }];
      })
    : [];
  return { candidates: strings(rec["candidates"]), written, skipped: strings(rec["skipped"]) };
}

/** `companion/getSettings`（wire args `[]`）→ 全局陪伴设置。 */
export async function getSettings(kernel: KernelClient): Promise<CompanionSettings> {
  const raw = await kernel.rpc<unknown>("companion", "getSettings", {});
  return normalizeSettings(asRecord(raw)?.["settings"]);
}

/** `companion/updateSettings`（wire args `['patch']`）→ 更新后的全局设置。 */
export async function updateSettings(
  kernel: KernelClient,
  patch: JsonObject
): Promise<CompanionSettings> {
  const raw = await kernel.rpc<unknown>("companion", "updateSettings", { patch });
  return normalizeSettings(asRecord(raw)?.["settings"]);
}

/** `companion/healthStatus`（wire args `['request']`；request={companionId}）→ 今日关系/健康状态。 */
export async function getHealthStatus(
  kernel: KernelClient,
  request: { companionId: string }
): Promise<CompanionHealth | null> {
  const raw = await kernel.rpc<unknown>("companion", "healthStatus", {
    request: toWireObject(request),
  });
  return normalizeHealth(raw);
}

// ── memory ns（§memory；右抽屉记忆的查看 / 编辑 / 删除）──────────────────────

/** `memory/list`（wire args `[]`）→ 全部记忆视图。 */
export async function listMemories(kernel: KernelClient): Promise<MemoryView[]> {
  const raw = await kernel.rpc<unknown>("memory", "list", {});
  return normalizeMemories(raw);
}

/** `memory/save`（wire args `['memory']`；memory={id?, content, tags?, enabled?, weight?, createdAt?}）→ 更新后的记忆。 */
export async function saveMemory(
  kernel: KernelClient,
  memory: JsonObject
): Promise<MemoryView | null> {
  const raw = await kernel.rpc<unknown>("memory", "save", { memory });
  const rec = asRecord(raw) ?? {};
  const list = normalizeMemories({
    memories: rec["memory"] === undefined || rec["memory"] === null ? [] : [rec["memory"]],
  });
  return list[0] ?? null;
}

/** `memory/delete`（wire args `['id']`）→ `{deleted}`。 */
export async function deleteMemory(kernel: KernelClient, id: string): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("memory", "delete", { id });
  return asRecord(raw)?.["deleted"] === true;
}

// ── characters ns（§characters；从角色卡创建伙伴）────────────────────────────

/** `characters/list`（wire args `[]`）→ 角色卡摘要数组。 */
export async function listCharacters(kernel: KernelClient): Promise<CardLite[]> {
  const raw = await kernel.rpc<unknown>("characters", "list", {});
  return normalizeCards(raw);
}

// ── DSH 原生 session ns（§4；wire args 顶层键 = 形参名 `request`）─────────────

export interface SessionCreatePayload {
  agentPreset: string;
  sessionId?: string;
}

export interface SessionCreateResult {
  sessionId: string;
  agentPreset: string;
}

/** `session/create(request)` → `{sessionId, agentPreset}`（wire args `{request}`）。 */
export async function createSession(
  kernel: KernelClient,
  payload: SessionCreatePayload
): Promise<SessionCreateResult> {
  const raw = await kernel.rpc<unknown>("session", "create", { request: toWireObject(payload) });
  const rec = asRecord(raw);
  const sessionId = asString(rec?.["sessionId"]);
  if (sessionId === "") {
    throw new CompanionBadResponseError(
      "session/bad-response",
      "session/create returned no sessionId"
    );
  }
  return { sessionId, agentPreset: asString(rec?.["agentPreset"]) };
}

/** `session/prompt(request)`（wire args `{request}`；request={requestId, sessionId, mode, content}）。 */
export async function promptSession(kernel: KernelClient, request: PromptRequest): Promise<void> {
  await kernel.rpc<unknown>("session", "prompt", { request: toWireObject(request) });
}

/** `session/cancel(request)`（wire args `{request}`；request={sessionId}）。 */
export async function cancelSession(kernel: KernelClient, sessionId: string): Promise<void> {
  await kernel.rpc<unknown>("session", "cancel", { request: { sessionId } });
}

/** `session/wait(request)`（wire args `{request}`；request={sessionId, timeoutMs, afterSeq, maxMessages}）。 */
export async function waitSession(
  kernel: KernelClient,
  request: { sessionId: string; timeoutMs: number; afterSeq: number; maxMessages: number }
): Promise<WaitOutcome> {
  const raw = await kernel.rpc<unknown>("session", "wait", { request: toWireObject(request) });
  return parseWaitResult(raw);
}

/** `session/events(request)`（wire args `{request}`；request={address:{kind:'session',sessionId}, maxMessages}）→ 历史事件页。 */
export async function getSessionEvents(
  kernel: KernelClient,
  sessionId: string
): Promise<{
  events: ReturnType<typeof parseEventsPage>["events"];
  records: unknown[];
  cursor: number;
}> {
  const request: EventsRequest = buildEventsRequest(sessionId);
  const raw = await kernel.rpc<unknown>("session", "events", { request: toWireObject(request) });
  const page = parseEventsPage(raw);
  const records = asRecord(raw)?.["records"];
  return {
    events: page.events,
    records: Array.isArray(records) ? records : [],
    cursor: page.cursor,
  };
}

/** `session/state(request)`（wire args `{request}`；request={sessionId}）→ 运行态（running）。 */
export async function getSessionState(
  kernel: KernelClient,
  sessionId: string
): Promise<{ running: boolean }> {
  const raw = await kernel.rpc<unknown>("session", "state", { request: { sessionId } });
  const rec = asRecord(raw);
  return { running: rec?.["running"] === true };
}

/** `session/observeEvent(request, signal)`（mux 流；wire args `{request:{address}}`）→ 实时帧。 */
export function observeSessionEvents(
  kernel: KernelClient,
  sessionId: string,
  signal: AbortSignal
): AsyncIterable<JsonValue> {
  return kernel.stream(
    "session",
    "observeEvent",
    { request: { address: { kind: "session", sessionId } } },
    { signal }
  );
}

/** 记录会话态（voice 映射用；保留给面板展示）。 */
export type { CompanionVoice };
