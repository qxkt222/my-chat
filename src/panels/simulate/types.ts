// panels/simulate/types.ts — 推演面板的领域类型（W8-C）。
// 会话记录形状 = `mychat_sim.conversations`（旧 simulation/*.json 迁移形状 + kernel-sim 的 *Due 记账字段），
// 读写只经 `chat/sim.*`（docs/kernel-namespaces.md §chat）；消息正文在 DSH 会话日志里（`session/events`）。

export type SimType = "story" | "sandbox" | "tactical";
export type SimStateMode = "text" | "table" | "none";
export type SimPacing = "turn" | "time" | "auto";
export type SimStateUpdate = "every" | "lazy" | "inline";

export type SimTimelineKind = "event" | "log" | "milestone";

/** 时间线条目（与 kernel-sim / 旧 types/simulation.ts 同形）。 */
export interface SimTimelineEntry {
  time: string;
  event: string;
  kind?: SimTimelineKind;
}

/** 归一后的推演会话记录（`chat/sim.*` 返回值恒带 `sessionId`）。 */
export interface SimConversation {
  /** mychat_sim.conversations 的键（迁移会话 = `mc-sim-<legacyId>`；新会话 = `mc-sim-<uuid>`）。 */
  sessionId: string;
  /** 记录内的旧 id（新会话 = sessionId）。 */
  id: string;
  title: string;
  type: SimType;
  stateMode: SimStateMode;
  pacing: SimPacing;
  stateUpdate: SimStateUpdate;
  autoRounds: number;
  setup: string;
  worldState: string;
  stateTable: Record<string, string>;
  timeLabel: string;
  timeline: SimTimelineEntry[];
  summary: string;
  summary_msg_count: number;
  stateSyncCount: number;
  /** kernel-sim `agent/turn-stopping` 置位：every/lazy 策略欠一次状态同步。 */
  stateSyncDue: boolean;
  anchor: string;
  anchor_msg_count: number;
  /** kernel-sim 置位：距上次回锚 ≥ ANCHOR_INTERVAL 条消息。 */
  anchorDue: boolean;
  /** kernel-sim 置位：距上次摘要 ≥ SUMMARIZE_THRESHOLD 条消息。 */
  summaryDue: boolean;
  note: string;
  pinned: string;
  observerMode: boolean;
  /** 归档（只读）：记录上的 additive 标记。 */
  archived: boolean;
  created_at: string;
  updated_at: string;
  model_name: string;
  samplerPresetId: string;
}

/** 新建推演默认配置（`chat/sim.getGlobal.defaults`，旧 localStorage `sim_defaults`）。 */
export interface SimDefaults {
  type: SimType;
  stateMode: SimStateMode;
  pacing: SimPacing;
  stateUpdate: SimStateUpdate;
  autoRounds: number;
  setup: string;
}

/** 展示用消息（从 DSH 会话事件日志提取）。 */
export interface SimMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  interrupted: boolean;
  time: number | null;
}

/** 回合结束事件里的失败信息（turn/end reason）。 */
export interface TurnFailure {
  code: string;
  message: string;
  aborted: boolean;
}

/** 内核 / 传输层错误的归一形态。 */
export interface SimError {
  code: string;
  message: string;
}

export type SimErrorKind =
  | "missing-credential"
  | "no-model"
  | "rate-limit"
  | "schema-too-new"
  | "quota"
  | "context-window"
  | "provider"
  | "not-found"
  | "not-resumable"
  | "archived"
  | "storage"
  | "not-ready"
  | "generic";

export interface SimErrorInfo extends SimError {
  kind: SimErrorKind;
}

/** 一轮推演的阶段。 */
export type SimPhase = "idle" | "prompting" | "waiting" | "cancelling";

/** 面板内联提示（key 走 i18n 分片）。 */
export interface SimNotice {
  kind: "ok" | "info" | "error";
  key: string;
  vars?: Record<string, string | number>;
}

/** 推演配置面板的草稿。 */
export interface SimConfigDraft {
  setup: string;
  stateMode: SimStateMode;
  pacing: SimPacing;
  stateUpdate: SimStateUpdate;
  autoRounds: number;
  pinned: string;
  note: string;
  summary: string;
  anchor: string;
  observerMode: boolean;
}

/** 新建推演弹层的草稿。 */
export interface NewSimDraft {
  type: SimType;
  stateMode: SimStateMode;
  pacing: SimPacing;
  stateUpdate: SimStateUpdate;
  autoRounds: number;
  setup: string;
  saveDefault: boolean;
}
