// stores/useConversationStore.ts — 会话 store 入口
//
// 拆分说明（只搬家，不改行为）：
//   useConversationStore/helpers.ts  纯工具（id/时间戳/过滤/DTO）
//   useConversationStore/session.ts  加载·子模式·会话 CRUD·标签栏·收藏归档
//   useConversationStore/messages.ts 消息增删改·摘要·重命名
//   本文件只保留 create() 组装与初始状态；公开名称（useConversationStore / convWorkMode）不变。
import { create } from "zustand";
import { readActive, readWorkSubMode } from "./useConversationStore/helpers";
import { createConversationMessageActions } from "./useConversationStore/messages";
import { createConversationSessionActions } from "./useConversationStore/session";
import type { ConversationState } from "./useConversationStore/types";

// 公开函数（名称与拆分前完全一致）
export { convWorkMode } from "./useConversationStore/helpers";

export const useConversationStore = create<ConversationState>((set, get) => ({
  allConversations: [],
  conversations: [],
  workSubMode: readWorkSubMode(),
  activeByMode: { chat: readActive("chat"), work: readActive("work") },
  tabsByMode: { chat: [], work: [] },
  activeId: null,
  tabIds: [],
  loaded: false,

  ...createConversationSessionActions(set, get),
  ...createConversationMessageActions(set, get),

  // Favorites & Archive (stored in localStorage)
  favorites: JSON.parse(localStorage.getItem("fav_convs") || "[]") as string[],
  archived: JSON.parse(localStorage.getItem("arc_convs") || "[]") as string[],
}));
