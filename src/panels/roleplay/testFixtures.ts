// panels/roleplay/testFixtures.ts — 角色扮演面板测试夹具（仅供 roleplay 的 *.test.ts(x) 使用）。
// 用 W7-A 的 createMockKernel / createMockHost 搭一个按真实 wire 形状应答的酒馆后端：
//   chat/tavern.*（mychat_tavern 语义：put 去 sessionId、patch 浅合并、缺 → chat/not-found）、
//   characters/list、memory/*、session/*（events / create / prompt / cancel / wait；observeEvent 由用例按需 setStream）。
import type { JsonObject, JsonValue } from "@/kernel/types";
import { KernelRpcError } from "@/kernel/types";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import { isRecord } from "./logic";

export interface EventPageFixture {
  records: Record<string, unknown>[];
  hasMore?: boolean;
  cursor?: number;
}

export interface RoleplayBackendOptions {
  conversations?: Record<string, unknown>[];
  cards?: Record<string, unknown>[];
  personas?: Record<string, unknown>[];
  lorebooks?: Record<string, unknown>[];
  global?: Record<string, unknown>;
  memories?: Record<string, unknown>[];
  events?: Record<string, EventPageFixture>;
  avatarFiles?: Record<string, string | Uint8Array>;
  createdSessionId?: string;
  kernelState?: "starting" | "failed";
}

export interface RoleplayBackend {
  mk: MockKernel;
  host: MockHost;
  conversations: Map<string, Record<string, unknown>>;
  personas: Record<string, unknown>[];
  lorebooks: Record<string, unknown>[];
  global: Record<string, unknown>;
  memories: Record<string, unknown>[];
  eventPages: Map<string, EventPageFixture>;
  patches: Map<string, JsonObject[]>;
  /** 下一次 session/wait 的应答队列（空的则回 idle + 空 records）。 */
  waitQueue: Record<string, unknown>[];
  callsOf: (ns: string, method: string) => JsonObject[];
  patchesOf: (sessionId: string) => JsonObject[];
}

function asJson(value: unknown): JsonValue {
  return value as JsonValue;
}

function requestOf(args: JsonObject): Record<string, unknown> {
  return isRecord(args["request"]) ? args["request"] : {};
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createRoleplayBackend(options: RoleplayBackendOptions = {}): RoleplayBackend {
  const mk = createMockKernel(
    options.kernelState === undefined ? {} : { info: { state: options.kernelState } }
  );
  const host = createMockHost(
    options.avatarFiles === undefined ? {} : { files: options.avatarFiles }
  );

  const conversations = new Map<string, Record<string, unknown>>();
  for (const conv of options.conversations ?? []) {
    const sid = typeof conv["sessionId"] === "string" ? conv["sessionId"] : "";
    if (sid === "") continue;
    const copy = { ...conv };
    if (typeof copy["id"] !== "string" || copy["id"] === "") copy["id"] = sid;
    conversations.set(sid, copy);
  }
  const personas: Record<string, unknown>[] = (options.personas ?? []).map((p) => ({ ...p }));
  const lorebooks: Record<string, unknown>[] = (options.lorebooks ?? []).map((l) => ({ ...l }));
  const globalRow: Record<string, unknown> = {
    schemaVersion: 1,
    activePersonaId: null,
    enabledLorebookIds: [],
    globalLorebook: null,
    ...(options.global ?? {}),
  };
  const memories: Record<string, unknown>[] = (options.memories ?? []).map((m) => ({ ...m }));
  const eventPages = new Map<string, EventPageFixture>(Object.entries(options.events ?? {}));
  const patches = new Map<string, JsonObject[]>();
  const waitQueue: Record<string, unknown>[] = [];
  const createdBase = options.createdSessionId ?? "session-new-1";
  let createdCount = 0;
  let memorySeq = 0;

  const recordPatch = (sessionId: string, patch: JsonObject): void => {
    const list = patches.get(sessionId) ?? [];
    list.push(clone(patch));
    patches.set(sessionId, list);
  };

  // ── chat/tavern.*（mychat_tavern）────────────────────────────────────────
  mk.handle("chat", "tavern.listConversations", () =>
    asJson(
      [...conversations.values()].map((c) => ({
        ...c,
        sessionId: String(c["sessionId"] ?? c["id"] ?? ""),
      }))
    )
  );
  mk.handle("chat", "tavern.getConversation", (args) => {
    const sid = typeof args["sessionId"] === "string" ? args["sessionId"] : "";
    const found = conversations.get(sid);
    return asJson(found === undefined ? null : { ...found, sessionId: sid });
  });
  mk.handle("chat", "tavern.putConversation", (args) => {
    const raw = args["record"];
    if (!isRecord(raw)) throw new KernelRpcError("chat/invalid-argument", "record required");
    const sid = typeof raw["sessionId"] === "string" ? raw["sessionId"] : "";
    if (sid === "") throw new KernelRpcError("chat/invalid-argument", "record.sessionId 必填");
    const stored: Record<string, unknown> = { ...raw };
    delete stored["sessionId"];
    if (typeof stored["id"] !== "string" || stored["id"] === "") stored["id"] = sid;
    conversations.set(sid, stored);
    return asJson({ ...stored, sessionId: sid });
  });
  mk.handle("chat", "tavern.patchConversation", (args) => {
    const sid = typeof args["sessionId"] === "string" ? args["sessionId"] : "";
    const patch = isRecord(args["patch"]) ? (args["patch"] as JsonObject) : {};
    const existing = conversations.get(sid);
    if (existing === undefined)
      throw new KernelRpcError("chat/not-found", `tavern 会话不存在：${sid}`);
    recordPatch(sid, patch);
    const merged: Record<string, unknown> = { ...existing, ...patch, id: existing["id"] };
    delete merged["sessionId"];
    conversations.set(sid, merged);
    return asJson({ ...merged, sessionId: sid });
  });
  mk.handle("chat", "tavern.deleteConversation", (args) => {
    const sid = typeof args["sessionId"] === "string" ? args["sessionId"] : "";
    return asJson({ deleted: conversations.delete(sid) });
  });
  mk.handle("chat", "tavern.listLorebooks", () => asJson(lorebooks.map((l) => ({ ...l }))));
  mk.handle("chat", "tavern.getGlobal", () => asJson({ ...globalRow }));
  mk.handle("chat", "tavern.patchGlobal", (args) => {
    const patch = isRecord(args["patch"]) ? args["patch"] : {};
    Object.assign(globalRow, patch, { schemaVersion: 1 });
    return asJson({ ...globalRow });
  });
  mk.handle("chat", "tavern.listPersonas", () => asJson(personas.map((p) => ({ ...p }))));
  mk.handle("chat", "tavern.putPersona", (args) => {
    const raw = args["record"];
    if (!isRecord(raw) || typeof raw["id"] !== "string" || raw["id"] === "") {
      throw new KernelRpcError("chat/invalid-argument", "record.id 必填");
    }
    const index = personas.findIndex((p) => p["id"] === raw["id"]);
    const next = index >= 0 ? { ...personas[index], ...raw, id: raw["id"] } : { ...raw };
    if (index >= 0) personas[index] = next;
    else personas.push(next);
    return asJson(next);
  });
  mk.handle("chat", "tavern.deletePersona", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const index = personas.findIndex((p) => p["id"] === id);
    if (index >= 0) personas.splice(index, 1);
    return asJson({ deleted: index >= 0 });
  });

  // ── characters ns ────────────────────────────────────────────────────────
  mk.handle("characters", "list", () => asJson((options.cards ?? []).map((c) => ({ ...c }))));

  // ── memory ns ────────────────────────────────────────────────────────────
  mk.handle("memory", "list", () =>
    asJson({ memories: memories.map((m) => ({ ...m })), total: memories.length })
  );
  mk.handle("memory", "search", (args) => {
    const query = typeof args["query"] === "string" ? args["query"] : "";
    const results = memories
      .filter((m) => JSON.stringify(m).toLowerCase().includes(query.toLowerCase()))
      .map((m) => ({
        id: m["id"],
        content: m["content"],
        tags: m["tags"] ?? [],
        weight: m["weight"] ?? 1,
        updatedAt: m["updatedAt"] ?? "",
        similarity: 0.75,
        score: 0.6,
      }));
    return asJson({ query, results, total: results.length });
  });
  mk.handle("memory", "save", (args) => {
    const raw = args["memory"];
    if (!isRecord(raw)) throw new KernelRpcError("memory/invalid-argument", "memory required");
    const content = typeof raw["content"] === "string" ? raw["content"] : "";
    if (content === "") throw new KernelRpcError("memory/invalid-argument", "content required");
    const tags = Array.isArray(raw["tags"])
      ? raw["tags"].filter((t): t is string => typeof t === "string")
      : [];
    const weight = typeof raw["weight"] === "number" ? raw["weight"] : 1;
    const enabled = raw["enabled"] !== false;
    const existing =
      typeof raw["id"] === "string" ? memories.find((m) => m["id"] === raw["id"]) : undefined;
    if (existing !== undefined) {
      Object.assign(existing, { content, tags, weight, enabled });
      return asJson({ memory: { ...existing }, created: false });
    }
    memorySeq += 1;
    const created = {
      id: `mem-new-${memorySeq}`,
      content,
      tags,
      enabled,
      weight,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      hasEmbedding: true,
    };
    memories.unshift(created);
    return asJson({ memory: { ...created }, created: true });
  });
  mk.handle("memory", "delete", (args) => {
    const id = typeof args["id"] === "string" ? args["id"] : "";
    const index = memories.findIndex((m) => m["id"] === id);
    if (index >= 0) memories.splice(index, 1);
    return asJson({ deleted: index >= 0 });
  });

  // ── session ns（DSH 原生）────────────────────────────────────────────────
  mk.handle("session", "events", (args) => {
    const request = requestOf(args);
    const address = isRecord(request["address"]) ? request["address"] : {};
    const sid = typeof address["sessionId"] === "string" ? address["sessionId"] : "";
    const page = eventPages.get(sid);
    if (page === undefined) return asJson({ records: [], cursor: -1, hasMore: false });
    const records = page.records.map((r) => ({ ...r }));
    const cursor =
      page.cursor ??
      records.reduce((max, r) => {
        const ev = isRecord(r["event"]) ? r["event"] : {};
        return typeof ev["seq"] === "number" && ev["seq"] > max ? ev["seq"] : max;
      }, -1);
    return asJson({ records, cursor, hasMore: page.hasMore === true });
  });
  mk.handle("session", "create", (args) => {
    const request = requestOf(args);
    createdCount += 1;
    const sessionId = createdCount === 1 ? createdBase : `${createdBase}-${createdCount}`;
    return asJson({
      sessionId,
      agentPreset: typeof request["agentPreset"] === "string" ? request["agentPreset"] : "",
    });
  });
  mk.handle("session", "prompt", () => asJson({ accepted: true }));
  mk.handle("session", "cancel", () => asJson({ accepted: true }));
  mk.handle("session", "wait", () => {
    const next = waitQueue.shift();
    if (next !== undefined) return asJson(next);
    return asJson({
      reason: "idle",
      state: { cursor: 0, active: true, running: false, queue: null, pendingInput: [] },
      output: { records: [], truncated: false },
    });
  });

  return {
    mk,
    host,
    conversations,
    personas,
    lorebooks,
    global: globalRow,
    memories,
    eventPages,
    patches,
    waitQueue,
    callsOf: (ns, method) =>
      mk.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args),
    patchesOf: (sessionId) => patches.get(sessionId) ?? [],
  };
}

// ── 记录 / 事件构造器（形状对齐 kernel-chat / kernel-migrate / DSH session）────────

export function cardFixture(
  id: string,
  name: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id,
    specVersion: "2",
    name,
    description: "",
    personality: "",
    scenario: "",
    first_mes: "",
    mes_example: "",
    creator_notes: "",
    system_prompt: "",
    post_history_instructions: "",
    alternate_greetings: [],
    tags: [],
    creator: "",
    character_version: "",
    avatarPath: "",
    created_at: "2025-01-01T00:00:00.000Z",
    updated_at: "2025-01-01T00:00:00.000Z",
    ...extra,
  };
}

export function conversationFixture(
  sessionId: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    sessionId,
    id: sessionId,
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
    ...extra,
  };
}

export function personaFixture(
  id: string,
  name: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id,
    name,
    description: "",
    avatarPath: "",
    created_at: "2025-01-01T00:00:00.000Z",
    ...extra,
  };
}

export function lorebookFixture(
  id: string,
  name: string,
  entries: Record<string, unknown>[],
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return { id, name, entries, ...extra };
}

export function eventRecord(
  type: string,
  seq: number,
  data: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return { type: "event", event: { type, seq, time: 1_700_000_000_000 + seq, data, ...extra } };
}

export function userMessageEvent(
  seq: number,
  id: string,
  text: string,
  source: Record<string, unknown> = { kind: "user" }
): Record<string, unknown> {
  return eventRecord("user/message", seq, {
    id,
    role: "user",
    content: [{ type: "text", text }],
    source,
  });
}

export function assistantMessageEvent(
  seq: number,
  id: string,
  text: string,
  opts: { reasoning?: string; model?: string } = {}
): Record<string, unknown> {
  const content: Record<string, unknown>[] = [];
  if (opts.reasoning !== undefined) content.push({ type: "reasoning", text: opts.reasoning });
  content.push({ type: "text", text });
  return eventRecord("assistant/message", seq, {
    turn: 1,
    step: 1,
    message: {
      id,
      role: "assistant",
      content,
      source: { kind: "model", provider: "stub-route", model: opts.model ?? "stub-model" },
    },
    stream: [],
  });
}

export function metaEvent(seq: number, data: Record<string, unknown>): Record<string, unknown> {
  return eventRecord(
    "mychat/message-meta",
    seq,
    { v: 1, kind: "tavern", ...data },
    { ignorable: true }
  );
}

/** 迁移来的旧酒馆会话日志（mc-tavern-*）：user/message + assistant/message + mychat/message-meta（变体/译文）。 */
export function migratedTavernLog(): Record<string, unknown>[] {
  return [
    eventRecord("turn/start", 0, { turn: 1 }),
    eventRecord("step/start", 1, { turn: 1, step: 1 }),
    userMessageEvent(2, "u1", "你好"),
    assistantMessageEvent(3, "a1", "欢迎来到酒馆"),
    metaEvent(4, {
      messageId: "a1",
      legacyTimestamp: "2025-01-01T08:00:00.000Z",
      variants: ["欢迎来到酒馆", "另一种开场"],
      variantIndex: 0,
      translation: "Welcome to the tavern",
    }),
    eventRecord("step/end", 5, { turn: 1, step: 1 }),
    eventRecord("turn/end", 6, { turn: 1, reason: { kind: "completed" } }),
  ];
}
