import type { Message } from "./message";

// ── 推演模式(酒馆子模式,故事推演) ──────────────────────
/** 推演形态:剧情推演(互动叙事)/ 世界沙盒(时间演化)/ 战术行动(数值裁定) */
export type SimType = "story" | "sandbox" | "tactical";
/** 世界状态跟踪:轻状态文本 / 重状态键值表 / 纯叙事不跟踪 */
export type SimStateMode = "text" | "table" | "none";
/** 推演节奏:回合制+可连续 / 时间步进 / 自动连续推演 */
export type SimPacing = "turn" | "time" | "auto";
/** 世界状态更新策略:每轮自动刷 / 惰性(手动或每 N 轮) / 从推演输出内嵌解析 */
export type SimStateUpdate = "every" | "lazy" | "inline";

/** 事件时间线条目(推演大事记,可回看/手动增删) */
export interface TimelineEntry {
  time: string;
  event: string;
  /** 时间线分层(38):event=叙事事件(上时间线) / log=自动状态日志(可折叠) / milestone=里程碑(高亮) */
  kind?: "event" | "log" | "milestone" | undefined;
}

/** 酒馆推演模式会话(独立存储于 %APPDATA%\com.my-chat\simulation\*.json,
 *  与工作模式 sled、酒馆角色扮演 tavern\*.json 完全隔离) */
export interface SimulationConversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: Message[];
  /** 推演形态:剧情推演 / 世界沙盒 / 战术行动 */
  type: SimType;
  /** 世界状态跟踪:轻状态文本 / 重状态表 / 纯叙事 */
  stateMode: SimStateMode;
  /** 推演节奏:回合制 / 时间步进 / 自动连续 */
  pacing: SimPacing;
  /** 世界状态更新策略:每轮 / 惰性 / 内嵌解析 */
  stateUpdate: SimStateUpdate;
  /** 自动连续推演轮数(continueRounds 默认轮数,创建时可调) */
  autoRounds: number;
  /** 世界观 / 背景 / 规则设定(稳定前缀源,推演指令始终携带) */
  setup: string;
  /** 轻状态:当前世界状态文本(可编辑,每轮自动更新) */
  worldState: string;
  /** 重状态:势力 / 人物 / 资源键值表(可编辑) */
  stateTable: Record<string, string>;
  /** 时间线位置(如 "第 3 天" / "1204 年秋") */
  timeLabel: string;
  /** 事件时间线(大事记,倒序展示) */
  timeline: TimelineEntry[];
  /** 会话绑定的模型名(共用工作模式模型配置);空 = 用全局 activeModel */
  model_name?: string | undefined;
  /** 会话绑定的采样器预设 id;空 = 模型参数 ?? 全局默认 */
  samplerPresetId?: string | undefined;
  /** 自动记忆摘要(复用 V0.6 记账式阈值) */
  summary?: string | undefined;
  /** 自动记忆记账:上次摘要时的消息数 */
  summary_msg_count?: number | undefined;
  /** 惰性状态同步记账:距上次同步的推演次数(>=5 自动刷,手动同步归零) */
  stateSyncCount?: number | undefined;
  /** 双记忆槽(26):Author's Note 第二槽——插靠近生成处(当前指令,短程控制) */
  note?: string | undefined;
  /** 钉住区(40):关键承诺/伏笔/人物关系钉入常驻上下文(稳定前缀区,缓存友好) */
  pinned?: string | undefined;
  /** 漂移回锚(39):回锚摘要快照(距上次回锚 N 回合自动产出,可一键回滚) */
  anchor?: string | undefined;
  /** 漂移回锚记账:上次回锚时的消息数 */
  anchor_msg_count?: number | undefined;
  /** 观察/干预双通道(43):沙盒旁观模式——true 时 AI 自主推进,玩家只观察 */
  observerMode?: boolean | undefined;
}
