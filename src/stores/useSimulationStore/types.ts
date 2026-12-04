// stores/useSimulationStore/types.ts — 推演 store 的状态类型（从 useSimulationStore.ts 拆出）
import type { StoreApi } from "zustand";
import type {
  ModelConfig,
  SimPacing,
  SimulationConversation,
  SimStateMode,
  SimStateUpdate,
  SimType,
} from "@/types";

export interface CreateSimOptions {
  type: SimType;
  stateMode: SimStateMode;
  pacing: SimPacing;
  stateUpdate: SimStateUpdate;
  autoRounds: number;
  setup: string;
}

export interface SimulationState {
  conversations: SimulationConversation[];
  activeId: string | null;
  isStreaming: boolean;
  /** 世界状态同步流进行中(状态面板小指示) */
  isSyncing: boolean;
  activeRequestId: string | null;
  /** 自动记忆开关(会话级全局,localStorage) */
  autoSummarize: boolean;
  /** 自动连续推演取消标志(continueRounds 循环检查) */
  cancelRounds: boolean;
  loaded: boolean;

  load: () => Promise<void>;
  create: (opts: CreateSimOptions) => Promise<SimulationConversation>;
  saveConv: (conv: SimulationConversation) => Promise<void>;
  removeConv: (id: string) => Promise<void>;
  setActive: (id: string | null) => void;
  /** 通用会话级 setter:浅合并字段并落盘 */
  patch: (id: string, p: Partial<SimulationConversation>) => Promise<void>;
  addTimelineEntry: (id: string, time: string, event: string) => Promise<void>;
  removeTimelineEntry: (id: string, idx: number) => Promise<void>;
  /** 双记忆槽(26):Author's Note 第二槽 */
  setNote: (id: string, note: string) => Promise<void>;
  /** 钉住区(40):关键承诺/伏笔/关系钉入常驻上下文 */
  setPinned: (id: string, pinned: string) => Promise<void>;
  /** 观察/干预双通道(43):旁观模式切换 */
  setObserverMode: (id: string, on: boolean) => Promise<void>;
  /** 漂移回锚(39):手动产出回锚摘要(并入 conv.anchor) */
  anchorNow: (id: string) => Promise<void>;
  setAutoSummarize: (on: boolean) => void;
  resolveModel: (conv: SimulationConversation) => ModelConfig | undefined;
  /** 推演一轮(回合制一步 / 时间步进 / 自动连续的一轮共用) */
  sendMessage: (content: string) => Promise<void>;
  /** 自动连续推演 N 轮(每轮 sendMessage,可打断);n 省略时取会话的 autoRounds */
  continueRounds: (n?: number) => Promise<void>;
  /** 每轮推演完成后的收尾:记忆卡 + 世界状态同步(按 stateUpdate 策略分派) */
  afterTurn: (convId: string) => Promise<void>;
  /** 时间步进:注入时间跨度,推演该时段事件并更新当前时间 */
  timeStep: (duration: string) => Promise<void>;
  /** 世界状态同步(every 每轮 / lazy 手动或每 N 轮 / 手动按钮):独立流产出 JSON */
  updateStateAndTimeline: (convId: string) => Promise<void>;
  /** 记忆卡:历史超阈值自动摘要合并进 conv.summary */
  summarizeIfNeeded: (convId: string) => Promise<void>;
  cancelGeneration: () => void;
  getActive: () => SimulationConversation | undefined;
}

export type SimulationSet = StoreApi<SimulationState>["setState"];
export type SimulationGet = StoreApi<SimulationState>["getState"];
