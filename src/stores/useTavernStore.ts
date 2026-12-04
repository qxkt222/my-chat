// stores/useTavernStore.ts — 酒馆 store 入口
//
// 拆分说明（只搬家，不改行为）：
//   tavern/session.ts             加载·会话 CRUD·绑定项·软重置·开关·变量附件
//   tavern/send.ts                单聊发送与取消
//   tavern/group-send.ts          群聊发送
//   tavern/swipe.ts               滑卡与重放生成新版本
//   tavern/continue.ts            继续生成与编辑正文
//   tavern/translate-summarize.ts 自动摘要 / 翻译 / 模型解析
//   tavern/group-replay.ts        群聊重试/继续的上下文组装
//   tavern/runtime.ts             流式合帧 / 在途生成登记 / 后台写回队列
//   本文件只保留 create() 组装与初始状态；公开名称（useTavernStore）不变。
import { create } from "zustand";
import type { Message, TavernConversation } from "@/types";
import { applyStreamDeltas } from "@/lib/stream-batcher";
import { AUTO_KEY, AUTOSWIPE_KEY, SUMMARIZE_KEY, TARGET_KEY } from "./tavern/constants";
import { createTavernContinueActions } from "./tavern/continue";
import { createTavernGroupSendActions } from "./tavern/group-send";
import { installTavernStreamApplier } from "./tavern/runtime";
import { createTavernSendActions } from "./tavern/send";
import { createTavernSessionActions } from "./tavern/session";
import { createTavernSwipeActions } from "./tavern/swipe";
import { createTavernTranslateSummarizeActions } from "./tavern/translate-summarize";
import type { TavernState } from "./tavern/types";

export const useTavernStore = create<TavernState>((set, get) => ({
  conversations: [],
  activeId: null,
  isStreaming: false,
  activeRequestId: null,
  translateTargetLang: localStorage.getItem(TARGET_KEY) || "中文",
  autoTranslate: localStorage.getItem(AUTO_KEY) === "1",
  autoSummarize: localStorage.getItem(SUMMARIZE_KEY) === "1",
  autoSwipe: localStorage.getItem(AUTOSWIPE_KEY) === "1",
  translatingIds: [],
  loaded: false,

  ...createTavernSessionActions(set, get),
  ...createTavernSendActions(set, get),
  ...createTavernGroupSendActions(set, get),
  ...createTavernSwipeActions(set, get),
  ...createTavernContinueActions(set, get),
  ...createTavernTranslateSummarizeActions(set, get),
}));

// 流式 token 合帧(rAF):key = assistant 消息 id。
// 回调与拆分前一致：没有命中的消息时返回原 state，避免空通知。
installTavernStreamApplier((batch) => {
  useTavernStore.setState((s) => {
    const res = applyStreamDeltas<TavernConversation, Message>(s.conversations, batch);
    return res.changed ? { conversations: res.conversations } : s;
  });
});
