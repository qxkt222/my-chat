// panels/companion/types.ts — AI 伙伴面板 DTO（与 kernel-companion / kernel-memory / DSH session 返回形状对齐；
// docs/kernel-namespaces.md §companion / §memory / §characters / §4）。

export type VoiceEngine = "sapi" | "sherpa" | "none";

export interface CompanionVoice {
  engine: VoiceEngine;
  voiceId?: string;
  rate: number;
  pitch: number;
  volume: number;
}

export interface CompanionEmotion {
  /** -1..1 */
  valence: number;
  /** 0..1 */
  arousal: number;
  label: string;
  updatedAt: string;
}

/** `companion/list|get|create|update|chatConfig` 的伙伴视图（含 `levelLabel`）。 */
export interface CompanionView {
  id: string;
  name: string;
  characterId?: string;
  avatarPath?: string;
  emotionAvatars?: Record<string, string>;
  personaPrompt: string;
  speechStyle?: string;
  voice: CompanionVoice;
  greetingStyle?: string;
  affinity: number;
  level: number;
  levelLabel: string;
  emotion: CompanionEmotion;
  memoryAutoExtract: boolean;
  proactive: boolean;
  diaryEnabled: boolean;
  sessionId: string | null;
  sessionIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** `companion/chatConfig` → 面板引导所需的会话绑定、开场白、声线与注入预算。 */
export interface CompanionChatConfig {
  companion: CompanionView;
  agentPreset: string;
  sessionId: string | null;
  greeting: string;
  voice: CompanionVoice;
  memoryAutoExtract: boolean;
  diaryEnabled: boolean;
  proactive: boolean;
  injectionMaxBytes: number;
  healthHint: string | null;
}

export interface CompanionDiary {
  id: string;
  companionId: string;
  date: string;
  summaryMd: string;
  sessionId?: string;
  createdAt: string;
  updatedAt?: string;
  auto?: boolean;
}

export interface MoodLog {
  id: string;
  companionId: string;
  date: string;
  label: string;
  /** -2..2 */
  score: number;
  note?: string;
  createdAt: string;
}

export type ProactiveKind = "morning" | "night" | "remind" | "anniversary" | "custom";

export const PROACTIVE_KINDS: readonly ProactiveKind[] = [
  "morning",
  "night",
  "anniversary",
  "remind",
  "custom",
];

export interface CompanionProactive {
  id: string;
  companionId: string;
  scheduleId: string;
  kind: ProactiveKind;
  text: string;
  enabled: boolean;
  title?: string;
  timing?: Record<string, unknown>;
  sessionId?: string | null;
  createdAt: string;
  updatedAt: string;
  lastDeliveredAt?: string;
  deliveryCount?: number;
  lastSessionId?: string;
}

export interface CompanionSettings {
  healthHintsEnabled: boolean;
  dailyAffinityCap: number;
  lateNightStartHour: number;
  longSessionTurns: number;
  diaryAutoEnabled: boolean;
  memoryAutoEnabled: boolean;
}

/** `companion/healthStatus` → 今日关系 / 健康使用状态。 */
export interface CompanionHealth {
  companionId: string;
  name: string;
  affinity: number;
  level: number;
  levelLabel: string;
  nextThreshold: number | null;
  progress: number;
  emotion: CompanionEmotion;
  dailyDate: string;
  dailyGained: number;
  dailyCap: number;
  capped: boolean;
  interactionsToday: number;
  lateNight: boolean;
  longSession: boolean;
  healthHint: string | null;
}

/** `memory/list` 的 MemoryView（无 embedding blob）。 */
export interface MemoryView {
  id: string;
  content: string;
  tags: string[];
  enabled: boolean;
  weight: number;
  createdAt: string;
  updatedAt: string;
  hasEmbedding?: boolean;
}

/** `companion/recall` / `memory/search` 的命中项。 */
export interface MemoryHit {
  id: string;
  content: string;
  tags: string[];
  weight: number;
  updatedAt: string;
  similarity: number;
  score: number;
}

/** 角色卡摘要（`characters/list` 归一后只取伙伴面板用到的字段）。 */
export interface CardLite {
  id: string;
  name: string;
  description: string;
  personality: string;
  tags: string[];
}

/** 舞台气泡（来自会话事件 / 开场白 / 心情回应 / 本地待送达）。 */
export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "proactive";
  kind: "chat" | "greeting" | "proactive";
  text: string;
  time: number | null;
}

/** 心情记录后的伙伴回应（本地展示在气泡流末尾；可多条）。 */
export interface MoodReply {
  id: string;
  label: string;
  score: number;
  reply: string;
  at: string;
}

/** 面板错误类别（ErrorBanner 文案分派）。 */
export type ErrorKind =
  | "kernel"
  | "notFound"
  | "alreadyExists"
  | "memoryUnavailable"
  | "scheduleUnavailable"
  | "hostUnavailable"
  | "invalid"
  | "model"
  | "rateLimit"
  | "credential"
  | "sessionMissing"
  | "generic";

/** 面板级提示（info → 状态行；error → ErrorBanner）。 */
export type PanelNotice =
  | { kind: "info"; key: string; vars?: Record<string, string | number> }
  | { kind: "error"; error: unknown; titleKey?: string };

export type DrawerTab = "memory" | "diary" | "mood" | "settings";

export type LoadStatus = "idle" | "loading" | "ready" | "error";

/** DSH 会话事件（`session/events` / `observeEvent` / `wait.output.records` 的共同形状）。 */
export interface CompanionEvent {
  type: string;
  seq: number;
  time: number;
  data: unknown;
}

export interface WaitOutcome {
  reason: string;
  events: CompanionEvent[];
}

export interface TurnFailure {
  code: string;
  message: string;
  aborted: boolean;
}

export interface WhisperStatusView {
  present: boolean;
  path: string;
}
