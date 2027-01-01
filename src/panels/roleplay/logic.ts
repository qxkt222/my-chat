// panels/roleplay/logic.ts — 角色扮演面板纯函数（W8-B，0.6.0）：wire 归一 / session 事件 → 消息 /
// swipe 变体 / 群聊发言者 / 心情 / 错误分类 / 世界书激活 / 上下文预览拼装。全部无 I/O，便于单测。
import type { CharacterBook, CharacterCard, LoreEntry, Persona } from "@/types";
import type { JsonObject } from "@/kernel/types";
import { buildGroupSystemParts, buildRpSystemParts, collectLorebookText } from "@/lib/rp-prompt";
import { countTokens } from "@/lib/token-counter";
import type {
  TimedLoreState,
  ActiveLorebook,
  ClassifiedError,
  ContextPreview,
  ContextSegment,
  ConversationGroup,
  ErrorKindTag,
  KnownErrorCode,
  LorebookActivation,
  LorebookRecord,
  LorebookSource,
  MemoryHit,
  MemoryView,
  MessageMeta,
  MessageMetaMap,
  MoodState,
  RpEvent,
  RpHistory,
  RpInjectionSummary,
  RpMessageView,
  TavernConversation,
  TavernGlobal,
} from "./types";

// ── 基础守卫 ─────────────────────────────────────────────────────────────────

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// ── wire 归一 ────────────────────────────────────────────────────────────────

function coerceStringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(value)) return out;
  for (const [key, v] of Object.entries(value)) {
    if (key !== "" && typeof v === "string") out[key] = v;
  }
  return out;
}

function coerceCooldownRecord(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isRecord(value)) return out;
  for (const [key, v] of Object.entries(value)) {
    if (key !== "" && typeof v === "number" && Number.isFinite(v)) out[key] = v;
  }
  return out;
}

export function normalizeMessageMeta(raw: unknown): MessageMetaMap {
  const out: MessageMetaMap = {};
  if (!isRecord(raw)) return out;
  for (const [messageId, value] of Object.entries(raw)) {
    if (messageId === "" || !isRecord(value)) continue;
    const meta = coerceMeta(value);
    if (meta !== null) out[messageId] = meta;
  }
  return out;
}

function coerceMeta(raw: Record<string, unknown>): MessageMeta | null {
  const meta: MessageMeta = {};
  if (Array.isArray(raw["variants"])) {
    const variants = strArray(raw["variants"]);
    if (variants.length > 0) meta.variants = variants;
  }
  const index = numOrNull(raw["variantIndex"]);
  if (index !== null) meta.variantIndex = Math.max(0, Math.trunc(index));
  const translation = strOrNull(raw["translation"]);
  if (translation !== null) meta.translation = translation;
  return Object.keys(meta).length > 0 ? meta : null;
}

function coerceAttachments(value: unknown): TavernConversation["attachments"] {
  const out: TavernConversation["attachments"] = [];
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    if (!isRecord(item)) continue;
    const name = str(item["name"]);
    const content = str(item["content"]);
    if (name === "" && content === "") continue;
    const id = str(item["id"]);
    out.push(id === "" ? { name, content } : { id, name, content });
  }
  return out;
}

function coerceTimedLore(value: unknown): TimedLoreState | null {
  if (!isRecord(value)) return null;
  return {
    stickyContents: strArray(value["stickyContents"]),
    cooldownLeft: coerceCooldownRecord(value["cooldownLeft"]),
  };
}

/** 归一一条 `chat/tavern.*Conversation` wire 记录（缺 sessionId/id 视为无效）。 */
export function normalizeConversation(raw: unknown): TavernConversation | null {
  if (!isRecord(raw)) return null;
  const sessionId = str(raw["sessionId"]) !== "" ? str(raw["sessionId"]) : str(raw["id"]);
  if (sessionId === "") return null;
  const id = str(raw["id"]) !== "" ? str(raw["id"]) : sessionId;
  const notePosition = raw["note_position"];
  const noteRole = raw["note_role"];
  return {
    sessionId,
    id,
    character_id: str(raw["character_id"]),
    character_name: str(raw["character_name"]),
    persona_id: strOrNull(raw["persona_id"]),
    title: str(raw["title"]),
    model_name: str(raw["model_name"]),
    samplerPresetId: strOrNull(raw["samplerPresetId"]),
    lorebookIds: strArray(raw["lorebookIds"]),
    summary: str(raw["summary"]),
    summary_msg_count: num(raw["summary_msg_count"], 0),
    note: str(raw["note"]),
    note_depth: numOrNull(raw["note_depth"]),
    note_position: notePosition === "in_chat" || notePosition === "prompt" ? notePosition : null,
    note_role:
      noteRole === "system" || noteRole === "user" || noteRole === "assistant" ? noteRole : null,
    variables: coerceStringRecord(raw["variables"]),
    timedLore: coerceTimedLore(raw["timedLore"]),
    pinned: str(raw["pinned"]),
    groupCharIds: strArray(raw["groupCharIds"]),
    activeCharId: strOrNull(raw["activeCharId"]),
    autoRespond: raw["autoRespond"] === true,
    queueIndex: num(raw["queueIndex"], 0),
    attachments: coerceAttachments(raw["attachments"]),
    created_at: str(raw["created_at"]),
    updated_at: str(raw["updated_at"]),
    messageMeta: normalizeMessageMeta(raw["messageMeta"]),
  };
}

export function normalizeConversationList(raw: unknown): TavernConversation[] {
  if (!Array.isArray(raw)) return [];
  const out: TavernConversation[] = [];
  for (const item of raw) {
    const conv = normalizeConversation(item);
    if (conv !== null) out.push(conv);
  }
  return sortConversations(out);
}

export function coerceBook(raw: unknown): CharacterBook | null {
  if (!isRecord(raw)) return null;
  const entriesRaw = Array.isArray(raw["entries"]) ? raw["entries"] : [];
  const entries: LoreEntry[] = [];
  for (const item of entriesRaw) {
    if (isRecord(item)) entries.push(item as unknown as LoreEntry);
  }
  const book: CharacterBook = { entries };
  if (typeof raw["name"] === "string") book.name = raw["name"];
  if (typeof raw["description"] === "string") book.description = raw["description"];
  if (typeof raw["scan_depth"] === "number") book.scan_depth = raw["scan_depth"];
  if (typeof raw["token_budget"] === "number") book.token_budget = raw["token_budget"];
  return book;
}

export function normalizeGlobal(raw: unknown): TavernGlobal {
  if (!isRecord(raw))
    return { activePersonaId: null, enabledLorebookIds: [], globalLorebook: null };
  return {
    activePersonaId: strOrNull(raw["activePersonaId"]),
    enabledLorebookIds: strArray(raw["enabledLorebookIds"]),
    globalLorebook: coerceBook(raw["globalLorebook"]),
  };
}

export function normalizeLorebookList(raw: unknown): LorebookRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: LorebookRecord[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === "") continue;
    const book = coerceBook(item);
    if (book === null) continue;
    out.push({ ...book, id });
  }
  return out;
}

export function coercePersona(raw: unknown): Persona | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  const persona: Persona = {
    id,
    name: str(raw["name"]),
    description: str(raw["description"]),
    avatarPath: str(raw["avatarPath"]),
    created_at: str(raw["created_at"]),
  };
  if (Array.isArray(raw["lorebookIds"])) persona.lorebookIds = strArray(raw["lorebookIds"]);
  if (typeof raw["lorebookId"] === "string" && raw["lorebookId"] !== "") {
    persona.lorebookId = raw["lorebookId"];
  }
  return persona;
}

export function normalizePersonaList(raw: unknown): Persona[] {
  if (!Array.isArray(raw)) return [];
  const out: Persona[] = [];
  for (const item of raw) {
    const persona = coercePersona(item);
    if (persona !== null) out.push(persona);
  }
  return out;
}

/** 把 `characters/list` 的任意 JSON 规整为 CharacterCard（保留扩展字段；坏字段丢弃不回显）。 */
export function coerceCharacterCard(raw: unknown): CharacterCard | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  const book = coerceBook(raw["character_book"]);
  const depthRaw = raw["depth_prompt"];
  const depthPrompt =
    isRecord(depthRaw) && typeof depthRaw["prompt"] === "string"
      ? { depth: num(depthRaw["depth"], 4), prompt: depthRaw["prompt"] }
      : undefined;
  const card: CharacterCard = {
    id,
    specVersion: str(raw["specVersion"]),
    name: str(raw["name"]),
    description: str(raw["description"]),
    personality: str(raw["personality"]),
    scenario: str(raw["scenario"]),
    first_mes: str(raw["first_mes"]),
    mes_example: str(raw["mes_example"]),
    creator_notes: str(raw["creator_notes"]),
    system_prompt: str(raw["system_prompt"]),
    post_history_instructions: str(raw["post_history_instructions"]),
    alternate_greetings: strArray(raw["alternate_greetings"]),
    tags: strArray(raw["tags"]),
    creator: str(raw["creator"]),
    character_version: str(raw["character_version"]),
    avatarPath: str(raw["avatarPath"]),
    created_at: str(raw["created_at"]),
    updated_at: str(raw["updated_at"]),
  };
  if (book !== null) card.character_book = book;
  if (depthPrompt !== undefined) card.depth_prompt = depthPrompt;
  if (isRecord(raw["extensions"])) card.extensions = raw["extensions"];
  if (Array.isArray(raw["lorebookIds"])) card.lorebookIds = strArray(raw["lorebookIds"]);
  if (typeof raw["presetId"] === "string" && raw["presetId"] !== "")
    card.presetId = raw["presetId"];
  if (raw["favorite"] === true) card.favorite = true;
  return card;
}

export function normalizeCardList(raw: unknown): CharacterCard[] {
  if (!Array.isArray(raw)) return [];
  const out: CharacterCard[] = [];
  for (const item of raw) {
    const card = coerceCharacterCard(item);
    if (card !== null) out.push(card);
  }
  return out;
}

function coerceMemoryView(raw: unknown): MemoryView | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  return {
    id,
    content: str(raw["content"]),
    tags: strArray(raw["tags"]),
    enabled: raw["enabled"] !== false,
    weight: num(raw["weight"], 1),
    createdAt: str(raw["createdAt"]),
    updatedAt: str(raw["updatedAt"]),
    hasEmbedding: raw["hasEmbedding"] === true,
  };
}

/** `memory/list` → `{memories,total}`。 */
export function normalizeMemoryList(raw: unknown): MemoryView[] {
  const list =
    isRecord(raw) && Array.isArray(raw["memories"])
      ? raw["memories"]
      : Array.isArray(raw)
        ? raw
        : [];
  const out: MemoryView[] = [];
  for (const item of list) {
    const view = coerceMemoryView(item);
    if (view !== null) out.push(view);
  }
  return out;
}

/** `memory/search` → `{query, results, total}`。 */
export function normalizeMemoryHits(raw: unknown): MemoryHit[] {
  if (!isRecord(raw) || !Array.isArray(raw["results"])) return [];
  const out: MemoryHit[] = [];
  for (const item of raw["results"]) {
    if (!isRecord(item)) continue;
    const id = str(item["id"]);
    if (id === "") continue;
    out.push({
      id,
      content: str(item["content"]),
      tags: strArray(item["tags"]),
      weight: num(item["weight"], 1),
      similarity: num(item["similarity"], 0),
      score: num(item["score"], 0),
    });
  }
  return out;
}

function coerceInjection(raw: unknown, seq: number): RpInjectionSummary | null {
  if (!isRecord(raw)) return null;
  const sections = strArray(raw["sections"]);
  return {
    plugin: str(raw["plugin"]),
    kind: str(raw["kind"]),
    bytes: num(raw["bytes"], 0),
    chars: num(raw["chars"], 0),
    hash: str(raw["hash"]),
    sections,
    truncated: raw["truncated"] === true,
    lorebookHits: num(raw["lorebookHits"], 0),
    stickyHits: num(raw["stickyHits"], 0),
    speaker: strOrNull(raw["speaker"]),
    seq,
  };
}

function collectInjections(
  data: Record<string, unknown>,
  seq: number,
  out: RpInjectionSummary[]
): void {
  const list = data["injections"];
  if (!Array.isArray(list)) return;
  for (const item of list) {
    const receipt = coerceInjection(item, seq);
    if (receipt !== null) out.push(receipt);
  }
}

// ── session 事件 ──────────────────────────────────────────────────────────────

function coerceEvent(raw: unknown): RpEvent | null {
  if (!isRecord(raw)) return null;
  const type = raw["type"];
  if (typeof type !== "string" || type === "") return null;
  const seq = raw["seq"];
  if (typeof seq !== "number" || !Number.isFinite(seq)) return null;
  const time = raw["time"];
  return {
    type,
    seq,
    time: typeof time === "number" && Number.isFinite(time) ? time : 0,
    data: raw["data"],
    ignorable: raw["ignorable"] === true,
  };
}

/** 解析 `session/events` 或 `session/wait.output.records` 的 `records` 数组（`{type:'event', event}`）。 */
export function parseEventEntries(raw: unknown): RpEvent[] {
  const out: RpEvent[] = [];
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const inner = item["type"] === "event" ? item["event"] : item;
    const event = coerceEvent(inner);
    if (event !== null) out.push(event);
  }
  return out;
}

export interface EventsPage {
  events: RpEvent[];
  hasMore: boolean;
  cursor: number;
}

export function parseEventsPage(raw: unknown): EventsPage {
  if (!isRecord(raw)) return { events: [], hasMore: false, cursor: -1 };
  const events = parseEventEntries(raw["records"]);
  const cursorRaw = numOrNull(raw["cursor"]);
  const cursor = cursorRaw ?? events.reduce((max, ev) => Math.max(max, ev.seq), -1);
  return { events, hasMore: raw["hasMore"] === true, cursor };
}

/** `session/observeEvent` 帧 → 事件（`ready` 帧等非事件帧返回 null）。 */
export function parseStreamFrame(frame: unknown): RpEvent | null {
  if (!isRecord(frame)) return null;
  if (frame["type"] !== "event") return null;
  return coerceEvent(frame["event"]);
}

export interface WaitOutcome {
  reason: string;
  events: RpEvent[];
}

/** `session/wait` → `{reason:'idle'|'input-required'|'timeout', output:{records}}`。 */
export function parseWaitResult(raw: unknown): WaitOutcome {
  if (!isRecord(raw)) return { reason: "unknown", events: [] };
  const reason = typeof raw["reason"] === "string" ? raw["reason"] : "unknown";
  const output = isRecord(raw["output"]) ? raw["output"] : {};
  return { reason, events: parseEventEntries(output["records"]) };
}

/** 按 seq 去重合并事件（保持升序）；无变化时返回原数组引用。 */
export function mergeEvents(prev: RpEvent[], incoming: readonly RpEvent[]): RpEvent[] {
  if (incoming.length === 0) return prev;
  const bySeq = new Map<number, RpEvent>();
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

/** DSH 消息 content 块的纯文本（text 块拼接）。 */
export function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block["type"] === "text" && typeof block["text"] === "string") parts.push(block["text"]);
  }
  return parts.join("");
}

export function extractReasoning(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block["type"] === "reasoning" && typeof block["text"] === "string")
      parts.push(block["text"]);
  }
  return parts.join("");
}

function timeIso(ms: number): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

interface EventMetaExtra {
  reasoning: string;
  error: string;
  errorKind: string;
  timestamp: string;
  model: string;
  legacyRole: string;
}

function clampVariantIndex(index: number, variants: string[] | null): number {
  if (variants === null || variants.length === 0) return 0;
  const whole = Number.isFinite(index) ? Math.trunc(index) : 0;
  return Math.min(Math.max(0, whole), variants.length - 1);
}

/**
 * 由 session 事件还原可见消息（迁移日志 `mychat/message-meta` + 0.6.0 新回合共用）：
 *   · `user/message`：仅 `source.kind === 'user'` 的真人消息（跳过 mychat-rp 注入 / runtime-context / 记忆快照）；
 *   · `assistant/message`：`data.message.content` 的 text / reasoning 块；
 *   · `mychat/message-meta`：按 `messageId` 合并 variants / variantIndex / translation / reasoning / error 等；
 *   · `overrides`（酒馆会话记录 `messageMeta`）覆盖日志里的变体与译文（面板侧 swipe 写在这里）。
 * 注入回执（source.injections 或 meta.injections）单独收集，供上下文查看器展示。
 */
export function deriveHistory(events: readonly RpEvent[], overrides: MessageMetaMap): RpHistory {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const metaByMsg = new Map<string, MessageMeta>();
  const extraByMsg = new Map<string, EventMetaExtra>();
  const injections: RpInjectionSummary[] = [];
  const raw: RpMessageView[] = [];
  let lastSeq = -1;

  for (const ev of ordered) {
    if (ev.seq > lastSeq) lastSeq = ev.seq;
    const data = isRecord(ev.data) ? ev.data : {};

    if (ev.type === "mychat/message-meta") {
      const messageId = str(data["messageId"]);
      if (messageId !== "") {
        const meta = coerceMeta(data);
        if (meta !== null) metaByMsg.set(messageId, { ...metaByMsg.get(messageId), ...meta });
        const extra: EventMetaExtra = {
          reasoning: str(data["reasoning"]),
          error: str(data["error"]),
          errorKind: str(data["errorKind"]),
          timestamp: str(data["legacyTimestamp"]),
          model: str(data["model"]),
          legacyRole: str(data["legacyRole"]),
        };
        extraByMsg.set(messageId, extra);
      }
      collectInjections(data, ev.seq, injections);
      continue;
    }

    if (ev.type === "user/message") {
      const source = isRecord(data["source"]) ? data["source"] : {};
      const sourceKind = str(source["kind"]);
      collectInjections(source, ev.seq, injections);
      if (sourceKind !== "user") continue;
      const id = str(data["id"]);
      if (id === "") continue;
      raw.push({
        id,
        role: "user",
        content: extractText(data["content"]),
        variants: null,
        variantIndex: 0,
        translation: null,
        reasoning: null,
        error: null,
        errorKind: null,
        timestamp: timeIso(ev.time),
        model: null,
        seq: ev.seq,
      });
      continue;
    }

    if (ev.type === "assistant/message") {
      const message = isRecord(data["message"]) ? data["message"] : null;
      if (message === null) continue;
      const id = str(message["id"]);
      if (id === "") continue;
      const blocks = message["content"];
      const source = isRecord(message["source"]) ? message["source"] : {};
      raw.push({
        id,
        role: "assistant",
        content: extractText(blocks),
        variants: null,
        variantIndex: 0,
        translation: null,
        reasoning: extractReasoning(blocks) || null,
        error: null,
        errorKind: null,
        timestamp: timeIso(ev.time),
        model: str(source["model"]) || null,
        seq: ev.seq,
      });
      continue;
    }
    // system/message、turn/*、step/*、tool/* 等不进酒馆消息流
  }

  const messages: RpMessageView[] = [];
  for (const msg of raw) {
    const logMeta = metaByMsg.get(msg.id);
    const extra = extraByMsg.get(msg.id);
    const override = overrides[msg.id];
    if (
      extra !== undefined &&
      extra.legacyRole !== "" &&
      extra.legacyRole !== "user" &&
      extra.legacyRole !== "assistant"
    ) {
      // 旧 system 消息带 legacyRole:'system'：不显示
      continue;
    }
    const logVariants =
      logMeta?.variants !== undefined && logMeta.variants.length > 0 ? logMeta.variants : null;
    const overrideVariants =
      override?.variants !== undefined && override.variants.length > 0 ? override.variants : null;
    const variants = overrideVariants ?? logVariants;
    const variantIndex = clampVariantIndex(
      override?.variantIndex ?? logMeta?.variantIndex ?? 0,
      variants
    );
    const translation = override?.translation ?? logMeta?.translation ?? null;
    const reasoning =
      msg.reasoning ?? (extra !== undefined && extra.reasoning !== "" ? extra.reasoning : null);
    messages.push({
      ...msg,
      variants,
      variantIndex,
      translation,
      reasoning,
      error: extra !== undefined && extra.error !== "" ? extra.error : null,
      errorKind: extra !== undefined && extra.errorKind !== "" ? extra.errorKind : null,
      timestamp: extra !== undefined && extra.timestamp !== "" ? extra.timestamp : msg.timestamp,
    });
  }

  return { messages, injections, lastSeq };
}

// ── 变体（swipe）────────────────────────────────────────────────────────────

export function displayContent(msg: RpMessageView): string {
  if (msg.variants !== null && msg.variants.length > 0) {
    const current = msg.variants[msg.variantIndex];
    if (current !== undefined) return current;
  }
  return msg.content;
}

export function swipeVariantCount(msg: RpMessageView): number {
  return msg.variants !== null && msg.variants.length > 0 ? msg.variants.length : 1;
}

/** ◀/▶ 切换：返回新下标；位于边界或无变体时返回 null（不写盘）。 */
export function nextVariantIndex(msg: RpMessageView, dir: -1 | 1): number | null {
  if (msg.variants === null || msg.variants.length <= 1) return null;
  const next = msg.variantIndex + dir;
  if (next < 0 || next >= msg.variants.length) return null;
  return next;
}

/** 新建变体：在当前版本之后追加一版（旧版本全部保留，新版本成为当前）。 */
export function buildAddedVariant(msg: RpMessageView, text: string): MessageMeta | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const base =
    msg.variants !== null && msg.variants.length > 0 ? [...msg.variants] : [displayContent(msg)];
  base.push(trimmed);
  return { variants: base, variantIndex: base.length - 1 };
}

/** 删除当前版本（至少保留 1 版；返回删除后的变体与新下标）。 */
export function buildDeletedVariant(msg: RpMessageView): MessageMeta | null {
  if (msg.variants === null || msg.variants.length < 2) return null;
  const next = msg.variants.filter((_, index) => index !== msg.variantIndex);
  if (next.length === 0) return null;
  return { variants: next, variantIndex: Math.min(msg.variantIndex, next.length - 1) };
}

/** 删除当前版本后的 `messageMeta` 覆盖（保留译文；至少剩 1 版，无变体可删时返回 null）。 */
export function metaAfterDelete(msg: RpMessageView): MessageMeta | null {
  const deleted = buildDeletedVariant(msg);
  if (deleted === null) return null;
  const meta: MessageMeta = {};
  if (deleted.variants !== undefined) meta.variants = deleted.variants;
  if (deleted.variantIndex !== undefined) meta.variantIndex = deleted.variantIndex;
  if (msg.translation !== null) meta.translation = msg.translation;
  return meta;
}

// ── 群聊 ──────────────────────────────────────────────────────────────────────

export function isGroupConversation(conv: Pick<TavernConversation, "groupCharIds">): boolean {
  return conv.groupCharIds.length >= 2;
}

export function groupMemberCards(
  conv: TavernConversation,
  cards: readonly CharacterCard[]
): CharacterCard[] {
  const out: CharacterCard[] = [];
  for (const id of conv.groupCharIds) {
    const card = cards.find((c) => c.id === id);
    if (card !== undefined) out.push(card);
  }
  return out;
}

export function groupMemberNames(
  conv: TavernConversation,
  cards: readonly CharacterCard[]
): string[] {
  const names: string[] = [];
  for (const id of conv.groupCharIds) {
    const card = cards.find((c) => c.id === id);
    if (card !== undefined && card.name !== "") names.push(card.name);
  }
  return names;
}

/** 当前发言者 id：自动模式按 queueIndex 轮转；手动模式 = activeCharId（不在群内则首位）。 */
export function groupSpeakerId(conv: TavernConversation): string | null {
  const ids = conv.groupCharIds;
  if (ids.length === 0) return null;
  if (conv.autoRespond) {
    const len = ids.length;
    const index = ((Math.trunc(conv.queueIndex) % len) + len) % len;
    return ids[index] ?? null;
  }
  if (conv.activeCharId !== null && ids.includes(conv.activeCharId)) return conv.activeCharId;
  return ids[0] ?? null;
}

export interface GroupSpeakerResolution {
  speakerId: string | null;
  name: string | null;
  /** 去掉 `【角色名】` 前缀后的正文。 */
  text: string;
}

/** 解析群聊 assistant 消息的发言角色：meta/source.model=角色名 → 正文 `【角色名】` 前缀 → 模型名兜底。 */
export function resolveGroupSpeaker(
  msg: RpMessageView,
  conv: TavernConversation,
  cards: readonly CharacterCard[]
): GroupSpeakerResolution {
  const text = displayContent(msg);
  const members = groupMemberCards(conv, cards);
  if (msg.model !== null && msg.model !== "") {
    const byModel = members.find((c) => c.name === msg.model);
    if (byModel !== undefined) return { speakerId: byModel.id, name: byModel.name, text };
  }
  const match = /^【([^】\n]{1,40})】\s*/.exec(text);
  if (match !== null) {
    const name = match[1] ?? "";
    const byPrefix = members.find((c) => c.name === name);
    if (byPrefix !== undefined) {
      return { speakerId: byPrefix.id, name: byPrefix.name, text: text.slice(match[0].length) };
    }
  }
  return { speakerId: null, name: msg.model !== null && msg.model !== "" ? msg.model : null, text };
}

// ── 心情（角色表情：extensions.emotions）────────────────────────────────────

const EMOTION_KEYWORDS: Record<string, string[]> = {
  happy: ["开心", "高兴", "愉快", "欢笑", "笑", "happy", "joy", "laugh", "grin", "smile", "cheer"],
  sad: ["难过", "伤心", "悲伤", "哭泣", "哭", "泪", "sad", "cry", "tears", "sob", "weep"],
  angry: ["生气", "愤怒", "恼火", "怒", "angry", "mad", "furious", "rage", "growl", "annoyed"],
  surprised: ["惊讶", "吃惊", "震惊", "surprised", "shock", "startled", "gasp", "wow"],
  shy: ["害羞", "脸红", "羞涩", "shy", "blush", "embarrassed"],
  love: ["喜欢", "爱", "love", "affection", "fond"],
  scared: ["害怕", "恐惧", "惊恐", "scared", "fear", "terrified", "afraid", "tremble"],
  neutral: ["平静", "淡然", "neutral", "calm", "relaxed"],
};

export interface EmotionDef {
  key: string;
  label: string;
}

/** 角色卡声明的情绪表（`extensions.emotions`；label 取 `name`，缺省用 key）。 */
export function cardEmotions(card: CharacterCard | null): EmotionDef[] {
  if (card === null) return [];
  const extensions = card.extensions;
  if (extensions === undefined) return [];
  const emotions = extensions["emotions"];
  if (!isRecord(emotions)) return [];
  const out: EmotionDef[] = [];
  for (const [key, value] of Object.entries(emotions)) {
    if (key === "" || !isRecord(value)) continue;
    const name = typeof value["name"] === "string" && value["name"] !== "" ? value["name"] : key;
    out.push({ key, label: name });
  }
  return out;
}

/** 按回复正文命中情绪（关键词中英；优先情绪键名本身包含）。 */
export function detectMood(content: string, card: CharacterCard | null): MoodState | null {
  if (card === null || content.trim() === "") return null;
  const defs = cardEmotions(card);
  if (defs.length === 0) return null;
  const lower = content.toLowerCase();
  for (const def of defs) {
    const keyLower = def.key.toLowerCase();
    if (keyLower.length > 2 && lower.includes(keyLower)) return { key: def.key, label: def.label };
    const keywords = EMOTION_KEYWORDS[keyLower] ?? [];
    for (const kw of keywords) {
      if (lower.includes(kw.toLowerCase())) return { key: def.key, label: def.label };
    }
  }
  return null;
}

/** 表情图路径：`<avatars>/emotions/<cardId>/<emotionKey>.png`（无头像路径时 null）。 */
export function moodImagePath(card: CharacterCard, emotionKey: string): string | null {
  const avatar = card.avatarPath;
  if (avatar === "") return null;
  const dir = avatar.replace(/[\\/][^\\/]+$/, "");
  if (dir === "" || dir === avatar) return null;
  const defs = cardEmotions(card);
  if (!defs.some((d) => d.key === emotionKey)) return null;
  return `${dir}/emotions/${card.id}/${emotionKey}.png`;
}

// ── 错误分类 ─────────────────────────────────────────────────────────────────

const KERNEL_LOCAL_CODES = new Set([
  "kernel/not-ready",
  "kernel/starting",
  "kernel/unauthorized",
  "kernel/forbidden",
  "kernel/not-found",
  "kernel/unsupported-media",
  "kernel/http-error",
  "kernel/bad-envelope",
  "kernel/rpc-id-mismatch",
  "kernel/aborted",
  "kernel/timeout",
  "kernel/mux-closed",
  "kernel/transport",
]);

export function extractError(err: unknown): { code: string; message: string } {
  if (isRecord(err)) {
    const code = typeof err["code"] === "string" ? err["code"] : "";
    const message = typeof err["message"] === "string" ? err["message"] : "";
    if (code !== "" || message !== "") return { code, message: message !== "" ? message : code };
  }
  if (err instanceof Error) return { code: "", message: err.message };
  if (typeof err === "string") return { code: "", message: err };
  return { code: "", message: "unknown error" };
}

function detectKnownCode(code: string, message: string): KnownErrorCode | null {
  const upper = code.toUpperCase();
  const text = `${code} ${message}`;
  if (
    /SCHEMA[-_]?TOO[-_]?NEW|VERSION[-_]MISMATCH/.test(upper) ||
    /version-mismatch|stored version .* is not accepted|schema.*too new|newer version|数据由更新版本/i.test(
      text
    )
  ) {
    return "SCHEMA_TOO_NEW";
  }
  if (
    /MISSING_CREDENTIAL|INVALID_CREDENTIAL|NO_CREDENTIAL_STORE/.test(upper) ||
    /credential\//.test(code) ||
    /provider-credentials-unavailable|credential|api key|unauthorized|\b401\b|未配置.*(密钥|凭据|key)/i.test(
      text
    )
  ) {
    return "MISSING_CREDENTIAL";
  }
  if (
    /NO_MODEL|MODEL[-_]UNAVAILABLE|NO[-_]DEFAULT[-_]MODEL|NO[-_]ADAPTER/.test(upper) ||
    /agent-preset\/no-default|session\/model-unavailable|llm\/no-model/.test(code) ||
    /no (default )?model|no adapter registered|model .*not (found|available|configured|selected)|未配置.*模型|未选择模型/i.test(
      text
    )
  ) {
    return "NO_MODEL";
  }
  if (
    /RATE[-_]?LIMIT|TOO_MANY_REQUESTS/.test(upper) ||
    /rate.?limit|too many requests|\b429\b|请求过于频繁/i.test(text)
  ) {
    return "RATE_LIMIT";
  }
  return null;
}

export function classifyError(err: unknown): ClassifiedError {
  const { code, message } = extractError(err);
  const known = detectKnownCode(code, message);
  let kind: ErrorKindTag = "unknown";
  if (known !== null) kind = known;
  else if (code === "session/not-found") kind = "sessionMissing";
  else if (KERNEL_LOCAL_CODES.has(code) || code.startsWith("kernel/")) kind = "kernel";
  return { code, message, kind, known };
}

// ── 世界书激活 / 上下文预览 ──────────────────────────────────────────────────

export function personaLorebookIds(persona: Persona | null): string[] {
  if (persona === null) return [];
  const ids: string[] = [];
  if (Array.isArray(persona.lorebookIds)) {
    for (const id of persona.lorebookIds) if (id !== "") ids.push(id);
  }
  if (typeof persona.lorebookId === "string" && persona.lorebookId !== "")
    ids.push(persona.lorebookId);
  return ids;
}

export function personaForConversation(
  conv: TavernConversation,
  personas: readonly Persona[],
  global: TavernGlobal
): Persona | null {
  if (conv.persona_id !== null && conv.persona_id !== "") {
    const bound = personas.find((p) => p.id === conv.persona_id);
    if (bound !== undefined) return bound;
  }
  if (global.activePersonaId !== null && global.activePersonaId !== "") {
    const active = personas.find((p) => p.id === global.activePersonaId);
    if (active !== undefined) return active;
  }
  return null;
}

export interface ActiveLorebookArgs {
  global: TavernGlobal;
  records: readonly LorebookRecord[];
  persona: Persona | null;
  conv: TavernConversation;
  cards: readonly CharacterCard[];
}

export function conversationMemberIds(conv: TavernConversation): string[] {
  if (isGroupConversation(conv)) return [...conv.groupCharIds];
  return conv.character_id !== "" ? [conv.character_id] : [];
}

/**
 * 合并会话实际生效的世界书（对齐 kernel-rp collectLorebooks）：
 * 主世界书 + 全局启用(enabledLorebookIds) + Persona 绑定 + 会话绑定(lorebookIds) + 角色卡绑定(lorebookIds / character_book)。
 */
export function resolveActiveLorebooks(args: ActiveLorebookArgs): ActiveLorebook[] {
  const out: ActiveLorebook[] = [];
  const index = new Map<string, ActiveLorebook>();
  const add = (entry: ActiveLorebook): void => {
    const existing = index.get(entry.id);
    if (existing === undefined) {
      index.set(entry.id, entry);
      out.push(entry);
      return;
    }
    for (const source of entry.sources) {
      if (!existing.sources.includes(source)) existing.sources.push(source);
    }
  };

  if (args.global.globalLorebook !== null) {
    add({
      id: "__main__",
      name: args.global.globalLorebook.name ?? "",
      book: args.global.globalLorebook,
      sources: ["global"],
    });
  }
  const enabled = new Set(args.global.enabledLorebookIds);
  const personaIds = new Set(personaLorebookIds(args.persona));
  const convIds = new Set(args.conv.lorebookIds);
  const members = args.cards.filter((c) => conversationMemberIds(args.conv).includes(c.id));
  const cardIds = new Set<string>();
  for (const card of members) for (const id of card.lorebookIds ?? []) cardIds.add(id);

  for (const record of args.records) {
    const sources: LorebookSource[] = [];
    if (enabled.has(record.id)) sources.push("enabled");
    if (personaIds.has(record.id)) sources.push("persona");
    if (convIds.has(record.id)) sources.push("conversation");
    if (cardIds.has(record.id)) sources.push("card");
    if (sources.length === 0) continue;
    add({ id: record.id, name: record.name ?? record.id, book: record, sources });
  }
  for (const card of members) {
    if (card.character_book === undefined) continue;
    add({
      id: `card:${card.id}`,
      name: card.character_book.name ?? card.name,
      book: card.character_book,
      sources: ["card"],
    });
  }
  return out;
}

export interface LorebookActivationArgs {
  global: TavernGlobal;
  records: readonly LorebookRecord[];
  persona: Persona | null;
  conv: TavernConversation;
  cards: readonly CharacterCard[];
  messages: readonly RpMessageView[];
  currentInput: string;
}

export interface LorebookActivationRow extends LorebookActivation {
  enabledEntries: number;
}

function enabledEntryCount(book: CharacterBook): number {
  return book.entries.filter((entry) => entry.enabled !== false).length;
}

/** 世界书激活预览：候选书全部列出，激活的书按当前历史+输入做关键词命中预览（`collectLorebookText`）。 */
export function previewLorebookActivation(args: LorebookActivationArgs): LorebookActivationRow[] {
  const active = resolveActiveLorebooks({
    global: args.global,
    records: args.records,
    persona: args.persona,
    conv: args.conv,
    cards: args.cards,
  });
  const activeById = new Map(active.map((entry) => [entry.id, entry]));
  const recent = args.messages.map((m) => ({ role: m.role, content: displayContent(m) }));
  const rows: LorebookActivationRow[] = [];

  const mainBook = args.global.globalLorebook;
  if (mainBook !== null) {
    const text = collectLorebookText([mainBook], recent, args.currentInput);
    rows.push({
      id: "__main__",
      name: mainBook.name ?? "",
      sources: ["global"],
      entries: mainBook.entries.length,
      enabledEntries: enabledEntryCount(mainBook),
      text,
      tokens: countTokens(text),
      active: true,
    });
  }
  for (const record of args.records) {
    const hit = activeById.get(record.id);
    const text =
      hit !== undefined ? collectLorebookText([hit.book], recent, args.currentInput) : "";
    rows.push({
      id: record.id,
      name: record.name ?? record.id,
      sources: hit?.sources ?? [],
      entries: record.entries.length,
      enabledEntries: enabledEntryCount(record),
      text,
      tokens: countTokens(text),
      active: hit !== undefined,
    });
  }
  for (const card of args.cards) {
    if (!conversationMemberIds(args.conv).includes(card.id)) continue;
    const book = card.character_book;
    if (book === undefined) continue;
    const id = `card:${card.id}`;
    const hit = activeById.get(id);
    const text =
      hit !== undefined ? collectLorebookText([hit.book], recent, args.currentInput) : "";
    rows.push({
      id,
      name: book.name ?? card.name,
      sources: hit?.sources ?? [],
      entries: book.entries.length,
      enabledEntries: enabledEntryCount(book),
      text,
      tokens: countTokens(text),
      active: hit !== undefined,
    });
  }
  return rows;
}

function toSegments(
  stable: string,
  lorebook: string,
  summary: string,
  depth: { depth: number; prompt: string } | undefined
): ContextSegment[] {
  const segments: ContextSegment[] = [
    { key: "stable", text: stable, tokens: countTokens(stable) },
    { key: "lorebook", text: lorebook, tokens: countTokens(lorebook) },
    { key: "summary", text: summary, tokens: countTokens(summary) },
  ];
  if (depth !== undefined) {
    segments.push({ key: "depth", text: depth.prompt, tokens: countTokens(depth.prompt) });
  }
  return segments;
}

export interface ContextPreviewArgs {
  conv: TavernConversation;
  cards: readonly CharacterCard[];
  personas: readonly Persona[];
  global: TavernGlobal;
  records: readonly LorebookRecord[];
  messages: readonly RpMessageView[];
  currentInput: string;
}

/**
 * 上下文查看器：用 `@/lib/rp-prompt` 纯函数对当前会话做本地 prompt 拼装预估
 * （stable / lorebook / summary / depth 四段 + token 数），并汇总动态注入项。
 * 真实注入由 kernel-rp 在 `agent/pre-step` 完成，以注入回执（`injections`）为准。
 */
export function buildContextPreview(args: ContextPreviewArgs): ContextPreview {
  const { conv, cards, personas, global, records, messages, currentInput } = args;
  const persona = personaForConversation(conv, personas, global);
  const active = resolveActiveLorebooks({ global, records, persona, conv, cards });
  const recent = messages.map((m) => ({ role: m.role, content: displayContent(m) }));
  const summary = conv.summary;
  const timed = conv.timedLore ?? undefined;
  const dynamic = {
    pinnedChars: conv.pinned.length,
    noteChars: conv.note.length,
    variableCount: Object.keys(conv.variables).length,
    attachmentCount: conv.attachments.length,
  };
  const lorebookIds = active.map((entry) => entry.id);
  const finish = (mode: ContextPreview["mode"], segments: ContextSegment[]): ContextPreview => ({
    mode,
    segments,
    totalTokens: segments.reduce((sum, seg) => sum + seg.tokens, 0),
    lorebookIds,
    dynamic,
  });

  if (isGroupConversation(conv)) {
    const memberCards = groupMemberCards(conv, cards);
    if (memberCards.length === 0) return finish("none", []);
    // buildGroupSystemParts 自己会把各角色内嵌书并入 lorebook，这里只传独立世界书
    const lorebooks = active
      .filter((entry) => !entry.id.startsWith("card:"))
      .map((entry) => entry.book);
    const speakerId = groupSpeakerId(conv);
    const speakerCard = memberCards.find((c) => c.id === speakerId);
    const parts = buildGroupSystemParts({
      cards: memberCards,
      persona,
      personaName: persona?.name,
      lorebooks,
      recentMessages: recent,
      currentInput,
      summary,
      timed,
      queueCharName: speakerCard?.name,
    });
    return finish(
      "group",
      toSegments(parts.stableSystem, parts.lorebook, parts.summary, undefined)
    );
  }

  const card = cards.find((c) => c.id === conv.character_id);
  if (card === undefined) return finish("none", []);
  const parts = buildRpSystemParts({
    card,
    persona,
    preset: null,
    baseSystemPrompt: "",
    lorebooks: active.map((entry) => entry.book),
    recentMessages: recent,
    currentInput,
    summary,
    timed,
  });
  return finish(
    "single",
    toSegments(parts.stableSystem, parts.lorebook, parts.summary, parts.depthPrompt)
  );
}

// ── 侧栏分组 / 过滤 ──────────────────────────────────────────────────────────

export function sortConversations(convs: readonly TavernConversation[]): TavernConversation[] {
  return [...convs].sort((a, b) => {
    if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1;
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    if (a.sessionId !== b.sessionId) return a.sessionId < b.sessionId ? -1 : 1;
    return 0;
  });
}

export function conversationTitle(
  conv: TavernConversation,
  cards: readonly CharacterCard[]
): string {
  if (conv.title.trim() !== "") return conv.title;
  if (isGroupConversation(conv)) {
    const names = groupMemberNames(conv, cards);
    if (names.length > 0) return names.join("、");
    return conv.character_name !== "" ? conv.character_name : conv.sessionId;
  }
  const card = cards.find((c) => c.id === conv.character_id);
  if (card !== undefined && card.name !== "") return card.name;
  if (conv.character_name !== "") return conv.character_name;
  return conv.character_id !== "" ? conv.character_id : conv.sessionId;
}

export function conversationCharacterName(
  conv: TavernConversation,
  cards: readonly CharacterCard[]
): string {
  if (isGroupConversation(conv)) {
    const names = groupMemberNames(conv, cards);
    if (names.length > 0) return names.join("、");
    return conv.character_name !== "" ? conv.character_name : conv.sessionId;
  }
  const card = cards.find((c) => c.id === conv.character_id);
  if (card !== undefined && card.name !== "") return card.name;
  if (conv.character_name !== "") return conv.character_name;
  return conv.character_id !== "" ? conv.character_id : conv.sessionId;
}

/** 侧栏按角色分组（群聊单独成组；保持传入顺序）。 */
export function groupConversations(
  convs: readonly TavernConversation[],
  cards: readonly CharacterCard[],
  unknownLabel: string
): ConversationGroup[] {
  const groups = new Map<string, ConversationGroup>();
  for (const conv of convs) {
    const group = isGroupConversation(conv);
    const key = group
      ? `group:${conv.sessionId}`
      : conv.character_id !== ""
        ? `char:${conv.character_id}`
        : `none:${conv.sessionId}`;
    let entry = groups.get(key);
    if (entry === undefined) {
      const card = group ? undefined : cards.find((c) => c.id === conv.character_id);
      const title = group
        ? conv.character_name !== ""
          ? conv.character_name
          : groupMemberNames(conv, cards).join("、") || unknownLabel
        : card?.name !== undefined && card.name !== ""
          ? card.name
          : conv.character_name !== ""
            ? conv.character_name
            : conv.character_id !== ""
              ? conv.character_id
              : unknownLabel;
      entry = {
        key,
        title,
        cardId: group ? null : conv.character_id !== "" ? conv.character_id : null,
        conversations: [],
      };
      groups.set(key, entry);
    }
    entry.conversations.push(conv);
  }
  return [...groups.values()];
}

export function filterConversations(
  convs: readonly TavernConversation[],
  cards: readonly CharacterCard[],
  query: string
): TavernConversation[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [...convs];
  return convs.filter((conv) => {
    const haystacks = [
      conversationTitle(conv, cards),
      conv.character_name,
      conv.character_id,
      conv.sessionId,
      ...groupMemberNames(conv, cards),
    ];
    return haystacks.some((text) => text.toLowerCase().includes(q));
  });
}

/** 新建会话写入 `mychat_tavern.conversations` 的记录（`chat/tavern.putConversation` 的 record）。 */
export function buildNewConversationRecord(input: {
  sessionId: string;
  cardIds: readonly string[];
  cards: readonly CharacterCard[];
  personaId: string | null;
  now: string;
}): JsonObject {
  const picked = input.cardIds
    .map((id) => input.cards.find((c) => c.id === id))
    .filter((c): c is CharacterCard => c !== undefined);
  const first = picked[0];
  const group = input.cardIds.length >= 2;
  const names = picked.map((c) => c.name || c.id);
  const joined = names.join("、");
  const characterName = group ? joined : first !== undefined ? first.name || first.id : "";
  return {
    sessionId: input.sessionId,
    id: input.sessionId,
    character_id: first !== undefined ? first.id : (input.cardIds[0] ?? ""),
    character_name: characterName,
    persona_id: input.personaId,
    model_name: "",
    samplerPresetId: null,
    lorebookIds: [],
    summary: "",
    summary_msg_count: 0,
    note: "",
    note_depth: null,
    note_position: "prompt",
    note_role: "system",
    variables: {},
    timedLore: { stickyContents: [], cooldownLeft: {} },
    pinned: "",
    groupCharIds: group ? [...input.cardIds] : [],
    activeCharId: group ? (input.cardIds[0] ?? null) : first !== undefined ? first.id : null,
    autoRespond: false,
    queueIndex: 0,
    attachments: [],
    title: group ? `👥 ${joined}` : characterName,
    created_at: input.now,
    updated_at: input.now,
    messageMeta: {},
  };
}

/** 生成一次 prompt 的 requestId（`SessionRequestId`：幂等去重用）。 */
let requestCounter = 0;
export function nextRequestId(): string {
  requestCounter += 1;
  return `rp-${Date.now().toString(36)}-${requestCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 初始历史页的消息预算（`session/events.request.maxMessages`）。 */
export const HISTORY_PAGE_MESSAGES = 200;

/** `session/events` 的 request 载荷（api.listSessionEvents 负责包成 wire args `{request}`）。 */
export function buildEventsRequest(sessionId: string, beforeSeq?: number): JsonObject {
  const request: Record<string, number | string | Record<string, string>> = {
    address: { kind: "session", sessionId },
    maxMessages: HISTORY_PAGE_MESSAGES,
  };
  if (beforeSeq !== undefined) request["beforeSeq"] = beforeSeq;
  return request;
}

/** 把 `session/prompt` 请求体（wire args 键 `request`）。 */
export function buildPromptRequest(sessionId: string, text: string, requestId: string): JsonObject {
  return {
    requestId,
    sessionId,
    mode: "queue",
    content: [{ type: "text", text }],
  };
}

// ── 心情 / 开场白辅助 ────────────────────────────────────────────────────────

export function lastAssistantMessage(messages: readonly RpMessageView[]): RpMessageView | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const msg = messages[index];
    if (msg !== undefined && msg.role === "assistant") return msg;
  }
  return null;
}

/** 会话心情：取最后一条 assistant 回复，按发言角色卡的情绪表命中。 */
export function conversationMood(
  conv: TavernConversation,
  cards: readonly CharacterCard[],
  messages: readonly RpMessageView[]
): { mood: MoodState | null; card: CharacterCard | null } {
  const last = lastAssistantMessage(messages);
  if (last === null) return { mood: null, card: null };
  const text = displayContent(last);
  if (isGroupConversation(conv)) {
    const resolved = resolveGroupSpeaker(last, conv, cards);
    const card =
      resolved.speakerId !== null ? (cards.find((c) => c.id === resolved.speakerId) ?? null) : null;
    return { mood: detectMood(text, card), card };
  }
  const card = cards.find((c) => c.id === conv.character_id) ?? null;
  return { mood: detectMood(text, card), card };
}

/** `{{char}}` / `{{user}}` 宏替换（开场白展示用）。 */
export function applyGreetingMacros(text: string, charName: string, userName: string): string {
  return text
    .split("{{char}}")
    .join(charName)
    .split("{{Char}}")
    .join(charName)
    .split("{{user}}")
    .join(userName)
    .split("{{User}}")
    .join(userName);
}

/**
 * 开场白（first_mes）：仅用于「会话尚无任何消息」时的本地展示。
 * 说明：DSH `session` Remote 没有追加/种子事件的方法，新建会话的首条 greeting 不进日志与模型上下文
 * （迁移会话的开场白本就在日志里）；真实注入仍由 kernel-rp 按角色卡字段完成。
 */
export function greetingFor(
  conv: TavernConversation,
  cards: readonly CharacterCard[],
  persona: Persona | null
): string | null {
  const userName = persona !== null && persona.name !== "" ? persona.name : "User";
  if (isGroupConversation(conv)) {
    const parts: string[] = [];
    for (const card of groupMemberCards(conv, cards)) {
      if (card.first_mes.trim() === "") continue;
      parts.push(
        applyGreetingMacros(card.first_mes, card.name !== "" ? card.name : card.id, userName)
      );
    }
    return parts.length > 0 ? parts.join("\n\n") : null;
  }
  const card = cards.find((c) => c.id === conv.character_id);
  if (card === undefined || card.first_mes.trim() === "") return null;
  return applyGreetingMacros(card.first_mes, card.name !== "" ? card.name : card.id, userName);
}

// ── 错误文案 key ─────────────────────────────────────────────────────────────

/** 错误类别 → i18n key（`panel.roleplay.error.*`）。 */
export function errorKindKey(kind: ErrorKindTag): string {
  switch (kind) {
    case "MISSING_CREDENTIAL":
      return "panel.roleplay.error.MISSING_CREDENTIAL";
    case "NO_MODEL":
      return "panel.roleplay.error.NO_MODEL";
    case "RATE_LIMIT":
      return "panel.roleplay.error.RATE_LIMIT";
    case "SCHEMA_TOO_NEW":
      return "panel.roleplay.error.SCHEMA_TOO_NEW";
    case "sessionMissing":
      return "panel.roleplay.error.sessionMissing";
    case "kernel":
      return "panel.roleplay.error.kernel";
    default:
      return "panel.roleplay.error.generic";
  }
}

/** 错误明细行：`CODE: message`（无 code 时只显示 message）。 */
export function errorDetailText(err: ClassifiedError): string {
  if (err.code !== "" && err.message !== "" && err.message !== err.code)
    return `${err.code}: ${err.message}`;
  if (err.code !== "") return err.code;
  return err.message;
}

const SOFT_WAIT_CODES = new Set([
  "session/wait-timeout",
  "session/observation-ended",
  "kernel/aborted",
  "gateway/cancelled",
]);

/** `session/wait` 的轮询等待超时/观察结束不算回合失败（继续下一轮或静默收尾）。 */
export function isSoftWaitError(err: ClassifiedError): boolean {
  return err.kind === "unknown" && SOFT_WAIT_CODES.has(err.code);
}

/** 切换列表里的一个 id（on=true 追加去重，false 移除）。 */
export function toggleId(current: readonly string[], id: string, on: boolean): string[] {
  const without = current.filter((item) => item !== id);
  return on ? [...without, id] : without;
}

/** 会话级世界书绑定切换（`chat/tavern.patchConversation` 的 `lorebookIds`）。 */
export function toggleConversationLorebook(
  conv: TavernConversation,
  id: string,
  on: boolean
): string[] {
  return toggleId(conv.lorebookIds, id, on);
}
