// stores/useSimulationStore.ts — 推演 store 入口
//
// 拆分说明（只搬家，不改行为）：
//   useSimulationStore/conv.ts   加载·会话 CRUD·时间线·双记忆槽·回锚
//   useSimulationStore/send.ts   推演一轮与取消
//   useSimulationStore/after.ts  回合收尾·状态同步·自动记忆
//   useSimulationStore/runtime.ts 流式合帧单例（入口注入写入回调）
//   本文件只保留 create() 组装与初始状态；公开名称（useSimulationStore / CreateSimOptions）不变。
import { create } from "zustand";
import type { Message, SimulationConversation } from "@/types";
import { applyStreamDeltas } from "@/lib/stream-batcher";
import { createSimulationAfterActions } from "./useSimulationStore/after";
import { createSimulationConvActions } from "./useSimulationStore/conv";
import { AUTO_SUMMARIZE_KEY } from "./useSimulationStore/constants";
import { installSimulationStreamApplier } from "./useSimulationStore/runtime";
import { createSimulationSendActions } from "./useSimulationStore/send";
import type { SimulationState } from "./useSimulationStore/types";

// 公开类型（名称与拆分前完全一致）
export type { CreateSimOptions } from "./useSimulationStore/types";

export const useSimulationStore = create<SimulationState>((set, get) => ({
  conversations: [],
  activeId: null,
  isStreaming: false,
  isSyncing: false,
  activeRequestId: null,
  autoSummarize: localStorage.getItem(AUTO_SUMMARIZE_KEY) === "1",
  cancelRounds: false,
  loaded: false,

  ...createSimulationConvActions(set, get),
  ...createSimulationSendActions(set, get),
  ...createSimulationAfterActions(set, get),
}));

// 流式 token 合帧(rAF):key = assistant 消息 id(审计 SRC-03)
// 回调与拆分前一致：把一批增量应用到 conversations，没有命中时返回原 state。
installSimulationStreamApplier((batch) => {
  useSimulationStore.setState((s) => {
    const res = applyStreamDeltas<SimulationConversation, Message>(s.conversations, batch);
    return res.changed ? { conversations: res.conversations } : s;
  });
});
