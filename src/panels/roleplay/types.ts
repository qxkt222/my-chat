// panels/roleplay/types.ts — 角色扮演面板数据模型（W8-B，0.6.0）。
// 真相源：docs/kernel-namespaces.md §chat（chat/tavern.*，mychat_tavern 域）、§characters、§memory；
// 迁移记录形状见 design/02-data-migration.md §4.11（酒馆会话记录原样去 messages，正文进 DSH session 日志）。
import type { CharacterBook, CharacterCard, Persona } from "@/types";

export type RoleplayT = (key: string, vars?: Record<string, string | number>) => string;

/** 面板级消息变体覆盖（swipe / 译文）：持久化在酒馆会话记录 `messageMeta`（passthrough 字段）。 */
export interface MessageMeta {
  variants?: string[];
  variantIndex?: number;
  translation?: string;
}
export type MessageMetaMap = Record<string, MessageMeta>;

export interface RpAttachment {
  id?: string;
  name: string;
  content: string;
}

/** 定时世界书状态（kernel-rp 读取/回写）。 */
export interface TimedLoreState {
  stickyContents: string[];
  cooldownLeft: Record<string, number>;
}

/** 归一后的酒馆会话（`chat/tavern.*Conversation` 的 wire 返回 + 迁移记录字段）。 */
export interface TavernConversation {
  sessionId: string;
  id: string;
  character_id: string;
  character_name: string;
  persona_id: string | null;
  title: string;
  model_name: string;
  samplerPresetId: string | null;
  lorebookIds: string[];
  summary: string;
  summary_msg_count: number;
  note: string;
  note_depth: number | null;
  note_position: "in_chat" | "prompt" | null;
  note_role: "system" | "user" | "assistant" | null;
  variables: Record<string, string>;
  timedLore: TimedLoreState | null;
  pinned: string;
  groupCharIds: string[];
  activeCharId: string | null;
  autoRespond: boolean;
  queueIndex: number;
  attachments: RpAttachment[];
  created_at: string;
  updated_at: string;
  messageMeta: MessageMetaMap;
}

/** `mychat_tavern` 全局（chat/tavern.getGlobal）。 */
export interface TavernGlobal {
  activePersonaId: string | null;
  enabledLorebookIds: string[];
  globalLorebook: CharacterBook | null;
}

export interface LorebookRecord extends CharacterBook {
  id: string;
}

export interface MemoryView {
  id: string;
  content: string;
  tags: string[];
  enabled: boolean;
  weight: number;
  createdAt: string;
  updatedAt: string;
  hasEmbedding: boolean;
}

export interface MemoryHit {
  id: string;
  content: string;
  tags: string[];
  weight: number;
  similarity: number;
  score: number;
}

/** 从 DSH session 事件还原出的可见消息（迁移日志 + 0.6.0 新回合共用）。 */
export interface RpMessageView {
  id: string;
  role: "user" | "assistant";
  /** 日志中的当前正文（变体切换时用 `displayContent` 取有效文本）。 */
  content: string;
  variants: string[] | null;
  variantIndex: number;
  translation: string | null;
  reasoning: string | null;
  error: string | null;
  errorKind: string | null;
  timestamp: string | null;
  /** 迁移群聊的 `source.model` = 角色名；新回合为模型名。 */
  model: string | null;
  seq: number | null;
}

/** kernel-rp 注入回执（`mychat/message-meta.injections[]` 或注入消息 `source.injections[]`）。 */
export interface RpInjectionReceipt {
  plugin: string;
  kind: string;
  bytes: number;
  chars: number;
  hash: string;
  sections: string[];
  truncated: boolean;
  lorebookHits: number;
  stickyHits: number;
  speaker: string | null;
}

export interface RpInjectionSummary extends RpInjectionReceipt {
  seq: number;
}

/** 归一后的 session 事件（`session/events`、`session/wait`、`observeEvent` 帧）。 */
export interface RpEvent {
  type: string;
  seq: number;
  time: number;
  data: unknown;
  ignorable: boolean;
}

export type KnownErrorCode = "MISSING_CREDENTIAL" | "NO_MODEL" | "RATE_LIMIT" | "SCHEMA_TOO_NEW";
export type ErrorKindTag = KnownErrorCode | "sessionMissing" | "kernel" | "unknown";

export interface ClassifiedError {
  code: string;
  message: string;
  kind: ErrorKindTag;
  known: KnownErrorCode | null;
}

export interface MoodState {
  key: string;
  label: string;
}

export type LorebookSource = "global" | "enabled" | "persona" | "conversation" | "card";

export interface ActiveLorebook {
  id: string;
  name: string;
  book: CharacterBook;
  sources: LorebookSource[];
}

export interface ContextSegment {
  key: "stable" | "lorebook" | "summary" | "depth";
  text: string;
  tokens: number;
}

/** 世界书激活预览的一行（候选书；`text` 为按当前历史与输入的关键词命中预估）。 */
export interface LorebookActivation {
  id: string;
  name: string;
  sources: LorebookSource[];
  entries: number;
  enabledEntries: number;
  text: string;
  tokens: number;
  active: boolean;
}

/** `deriveHistory` 的产物：可见消息 + 注入回执 + 最大 seq。 */
export interface RpHistory {
  messages: RpMessageView[];
  injections: RpInjectionSummary[];
  lastSeq: number;
}

export interface ContextPreview {
  mode: "single" | "group" | "none";
  segments: ContextSegment[];
  totalTokens: number;
  lorebookIds: string[];
  dynamic: {
    pinnedChars: number;
    noteChars: number;
    variableCount: number;
    attachmentCount: number;
  };
}

export interface ConversationGroup {
  key: string;
  title: string;
  cardId: string | null;
  conversations: TavernConversation[];
}

export interface CardLookup {
  byId: (id: string) => CharacterCard | null;
  nameOf: (id: string) => string | null;
  /** 用户视角的 active persona：会话绑定优先，回退全局 activePersonaId。 */
  personaFor: (
    conv: TavernConversation,
    personas: Persona[],
    global: TavernGlobal
  ) => Persona | null;
}
