// stores/useChatStore.ts — 工作模式 store 入口
//
// 拆分说明（只搬家，不改行为）：
//   useChatStore/build-messages.ts  发送前的三段式消息组装
//   useChatStore/send.ts            发送一轮（流式、多模型、收尾落库）
//   useChatStore/actions.ts         取消 / 重生成 / 压缩 / 自动记忆 / 开关
//   useChatStore/stream-runtime.ts  流式合帧与收尾等待器（入口注入写入回调）
//   本文件只保留 create() 组装、初始状态与插件消息源注册。
import { create } from "zustand";
import { useConversationStore } from "./useConversationStore";
import { setMessagesProvider } from "@/plugin/PluginHost";
import { WORK_SUMMARIZE_KEY, WORK_TEMP_MODE_KEY } from "./chat/utils";
import { createChatActions } from "./useChatStore/actions";
import { createChatSendActions } from "./useChatStore/send";
import { installChatStreamApplier } from "./useChatStore/stream-runtime";
import { installNewChatShortcut } from "./useChatStore/new-chat-shortcut";
import type { ChatState } from "./useChatStore/types";

// Register messages provider for plugins
setMessagesProvider(() => {
  const conv = useConversationStore.getState().getActive();
  return conv?.messages || [];
});

// Ctrl/Cmd+N 全局生效：任何面板都切回 chat 并新建（见 new-chat-shortcut.ts）。
installNewChatShortcut();

export const useChatStore = create<ChatState>((set, get) => ({
  isStreaming: false,
  streamingContent: {},
  streamingReasoning: {},
  streamErrors: {},
  streamErrorKinds: {},
  activeStreams: [],
  streamMsgMap: {},
  compressingConvIds: [],
  workAutoSummarize: localStorage.getItem(WORK_SUMMARIZE_KEY) === "1",
  workTempMode: localStorage.getItem(WORK_TEMP_MODE_KEY) === "1",

  ...createChatSendActions(set, get),
  ...createChatActions(set, get),
}));

// 流式 token 合帧(rAF):每个 requestId 待刷新的 token 累积,每帧最多一次 set。
// 回调与拆分前一致；没有命中的 stream 时也照常写入（原实现总是返回新对象）。
installChatStreamApplier((batch) => {
  useChatStore.setState((s) => {
    const streamingContent = { ...s.streamingContent };
    const streamingReasoning = { ...s.streamingReasoning };
    for (const [rid, p] of batch) {
      if (p.content) streamingContent[rid] = (streamingContent[rid] || "") + p.content;
      if (p.reasoning) streamingReasoning[rid] = (streamingReasoning[rid] || "") + p.reasoning;
    }
    return { streamingContent, streamingReasoning };
  });
});
