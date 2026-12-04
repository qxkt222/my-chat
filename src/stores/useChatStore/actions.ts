// stores/useChatStore/actions.ts — 取消 / 重生成 / 压缩 / 自动记忆（从 useChatStore.ts 拆出）
import type { Message } from "@/types";
import { cancelChat } from "@/lib/tauri";
import { runSummarize, SUMMARIZE_THRESHOLD } from "@/lib/summarize";
import { showToast } from "@/components/ui/Toast";
import { t } from "@/lib/i18n";
import { useConversationStore } from "../useConversationStore";
import { useSettingsStore } from "../useSettingsStore";
import { useTaskStore } from "../useTaskStore";
import { msgId, WORK_SUMMARIZE_KEY, WORK_TEMP_MODE_KEY } from "../chat/utils";
import { flushPendingStreams, settleStream } from "./stream-runtime";
import type { ChatGet, ChatSet, ChatState } from "./types";

export function createChatActions(
  set: ChatSet,
  get: ChatGet
): Pick<
  ChatState,
  | "cancelGeneration"
  | "regenerate"
  | "compressContext"
  | "summarizeIfNeeded"
  | "setWorkAutoSummarize"
  | "setWorkTempMode"
> {
  return {
    cancelGeneration: (requestId?: string) => {
      const { activeStreams } = get();
      const convStore = useConversationStore.getState();
      const targets = requestId ? [requestId] : activeStreams;
      for (const id of targets) {
        cancelChat(id);
        // 合帧补偿:取消前先 flush 挂起帧(否则取消时已生成但未刷新的内容会丢)
        flushPendingStreams();
        // P1-1 补偿：流式期间没写盘，取消时把已生成内容落盘一次
        const pair = Object.entries(get().streamMsgMap).find(([, v]) => v.requestId === id);
        const asmId = pair?.[0];
        const entry = pair?.[1];
        const cur = get().streamingContent[id] || "";
        const err = get().streamErrors[id] || "";
        const errKind = get().streamErrorKinds[id] || "";
        const pending: Promise<void>[] = [];
        if (asmId && entry && cur) pending.push(convStore.updateMessage(entry.convId, asmId, cur));
        if (asmId && entry && err)
          pending.push(convStore.updateMessageError(entry.convId, asmId, err, errKind));
        // T-021: 取消路径不依赖迟到的 done 事件 —— 主动放行等待中的 sendMessage，
        // 否则「取消后 done 丢失」会让发送 Promise 永远挂着。顺序同样保持
        // 「先落库、再 resolve」：等待上面两笔写库完成后再放行。
        void Promise.allSettled(pending).then(() => settleStream(id, ""));
        // Drop the listener immediately so no further tokens arrive
        set((s) => {
          const streamingContent = { ...s.streamingContent };
          delete streamingContent[id];
          const streamingReasoning = { ...s.streamingReasoning };
          delete streamingReasoning[id];
          const streamErrors = { ...s.streamErrors };
          delete streamErrors[id];
          const streamErrorKinds = { ...s.streamErrorKinds };
          delete streamErrorKinds[id];
          const streamMsgMap = { ...s.streamMsgMap };
          if (asmId) delete streamMsgMap[asmId];
          return {
            streamingContent,
            streamingReasoning,
            streamErrors,
            streamErrorKinds,
            streamMsgMap,
            activeStreams: s.activeStreams.filter((x) => x !== id),
            isStreaming: s.activeStreams.filter((x) => x !== id).length > 0,
          };
        });
      }
    },

    regenerate: async (msgId) => {
      // T-020: 流式期间点重试会删掉正在流式的占位消息并再开一条流
      // → 并发双流、双倍 API 消耗。入口直接拒绝。
      if (get().isStreaming) return;

      const convStore = useConversationStore.getState();
      const conv = convStore.getActive();
      if (!conv) return;
      if (get().compressingConvIds.includes(conv.id)) return;

      // 目标：指定气泡（旧气泡重试）或最后一轮的全部 assistant（旧行为）。
      let userMsg: Message | undefined;
      let trailingAssistants: Message[] = [];
      if (msgId) {
        const idx = conv.messages.findIndex((m) => m.id === msgId);
        const target = idx >= 0 ? conv.messages[idx] : undefined;
        if (!target || target.role !== "assistant") return;
        for (let i = idx - 1; i >= 0; i--) {
          const m = conv.messages[i];
          if (m?.role === "user") {
            userMsg = m;
            break;
          }
        }
        if (!userMsg) return;
      } else {
        let lastUserIdx = -1;
        for (let i = conv.messages.length - 1; i >= 0; i--) {
          if (conv.messages[i]?.role === "user") {
            lastUserIdx = i;
            break;
          }
        }
        if (lastUserIdx < 0) return;
        const picked = conv.messages[lastUserIdx];
        if (!picked) return;
        userMsg = picked;
        trailingAssistants = conv.messages
          .slice(lastUserIdx + 1)
          .filter((m) => m.role === "assistant");
        if (trailingAssistants.length === 0) return;
      }
      if (!userMsg) return;

      // T-020: 先解析模型再删消息——模型为空（被删/未选）时不得静默丢上一条回复。
      // 指定气泡优先用它自己的模型（对比模式逐路处理），回退当前模型。
      const settingsStore = useSettingsStore.getState();
      const targetModelName = msgId
        ? conv.messages.find((m) => m.id === msgId)?.model || settingsStore.activeModel
        : settingsStore.activeModel;
      const model =
        settingsStore.models.find((m) => m.name === targetModelName) ??
        (targetModelName !== settingsStore.activeModel
          ? settingsStore.models.find((m) => m.name === settingsStore.activeModel)
          : undefined);
      if (!model) return;

      // 行业标准(regenerate = replay the last turn):user 消息保留不动,
      // 只删除并替换目标 assistant 回复(s)。
      if (msgId) {
        await convStore.removeMessage(conv.id, msgId);
      } else {
        for (let i = 0; i < trailingAssistants.length; i++) {
          await convStore.removeLastAssistantMessage(conv.id);
        }
      }

      // skipUserAppend:不新增重复的 user 消息
      await get().sendMessage(userMsg.content, [model], conv.system_prompt, undefined, {
        skipUserAppend: true,
      });
    },

    compressContext: async () => {
      const convStore = useConversationStore.getState();
      const conv = convStore.getActive();
      if (!conv || conv.messages.length === 0) return;
      // 压缩完成后会以摘要替换历史；流式中的占位消息不能被清掉。
      if (get().isStreaming) return;
      const convId = conv.id;
      if (get().compressingConvIds.includes(convId)) return;
      const settingsStore = useSettingsStore.getState();
      const model = settingsStore.models.find((m) => m.name === settingsStore.activeModel);
      if (!model) return;

      // Ask the current model to summarize the whole conversation
      const transcript = conv.messages
        .map(
          (m) =>
            `${m.role === "user" ? "用户" : "AI"}${m.model ? `(${m.model})` : ""}：\n${m.content.slice(0, 1500)}`
        )
        .join("\n\n---\n\n")
        .slice(0, 12000);

      const sys =
        "你是对话总结器。请把以下对话提炼成精炼的中文摘要（保留关键事实、结论、用户偏好、未决问题），300字以内，只输出摘要正文。";

      // T-019: 压缩期间置忙碌标志（输入框禁用、sendMessage/regenerate 拒绝）。
      // baselineCount 是压缩期间「可被摘要替换」的消息数基线。
      const baselineCount = conv.messages.length;
      set((s) => ({ compressingConvIds: [...s.compressingConvIds, convId] }));
      try {
        showToast("info", t("chat.compressing"));

        // Raw streaming call — does NOT touch the conversation (no user/assistant msgs added)。
        // 只有流完整结束才允许用它替换历史：中断时的半截摘要会永久丢上下文。
        const result = await runSummarize({
          model,
          systemPrompt: sys,
          userContent: transcript,
          label: "work-compress",
        });
        const summary = result.summary;
        if (!result.complete || !summary) {
          showToast("error", t("chat.compressFailed"));
          return;
        }

        // Replace history with a system summary. 基线校验在 replaceMessages 内：
        // 压缩期间新增的消息合并保留；期间消息被删则放弃替换 (T-019)。
        const now = new Date().toISOString();
        const replaced = await convStore.replaceMessages(
          convId,
          [
            {
              id: msgId(),
              role: "system",
              content: `【此前对话摘要】\n${summary}`,
              timestamp: now,
            },
          ],
          baselineCount
        );
        if (!replaced) {
          showToast("error", t("chat.compressFailed"));
          return;
        }
        showToast("success", t("chat.compressSuccess"));
      } finally {
        set((s) => ({
          compressingConvIds: s.compressingConvIds.filter((id) => id !== convId),
        }));
      }
    },

    setWorkAutoSummarize: (on) => {
      localStorage.setItem(WORK_SUMMARIZE_KEY, on ? "1" : "0");
      set({ workAutoSummarize: on });
    },

    setWorkTempMode: (on) => {
      localStorage.setItem(WORK_TEMP_MODE_KEY, on ? "1" : "0");
      set({ workTempMode: on });
    },

    summarizeIfNeeded: async (convId) => {
      // 记忆卡(工作模式自动记忆,对齐酒馆 Summarize):历史超阈值 → 用当前模型
      // 总结并合并进 conv.summary(经 Rust 持久化,重启保留)。与手动"压缩上下文"
      // 的区别:不删消息、只维护滚动摘要,注入消息尾部(缓存友好)。
      if (!get().workAutoSummarize || get().workTempMode) return;
      const convStore = useConversationStore.getState();
      // 必须查全量列表：`conversations` 只是当前子模式的可见视图，用户可能在一个
      // 会话流式途中切到另一个子模式，此时会话仍在 allConversations 但不在可见列表。
      // 全量列表为空时回退可见列表（兼容测试/旧调用方注入方式）。
      const conv =
        convStore.allConversations.find((c) => c.id === convId) ??
        convStore.conversations.find((c) => c.id === convId);
      if (!conv || conv.messages.length === 0) return;
      const settingsStore = useSettingsStore.getState();
      const model = settingsStore.models.find((m) => m.name === settingsStore.activeModel);
      if (!model) return;
      // 记账式阈值:距上次摘要新增消息数 ≥ N 才总结(不随清空/压缩漂移)
      const lastCount = conv.summary_msg_count ?? 0;
      if (conv.messages.length - lastCount < SUMMARIZE_THRESHOLD) return;

      // 后台任务队列(20):摘要走独立任务跑,不阻塞发送链路;侧栏「任务」面板可见进度
      const taskStore = useTaskStore.getState();
      await taskStore.enqueue("自动记忆摘要", async (report) => {
        // 同上：后台任务期间用户可能已切子模式，按全量列表找
        const cs = useConversationStore.getState();
        const cur =
          cs.allConversations.find((c) => c.id === convId) ??
          cs.conversations.find((c) => c.id === convId);
        if (!cur || cur.messages.length === 0) return "";
        // 已有摘要 + 全部消息 → 合并式总结;无摘要 → 首轮总结
        const transcript = cur.messages
          .map(
            (m) =>
              `${m.role === "user" ? "用户" : "AI"}${m.model ? `(${m.model})` : ""}：\n${m.content.slice(0, 800)}`
          )
          .join("\n\n---\n\n")
          .slice(0, 9000);
        const sys = cur.summary
          ? "你是对话记忆管理员。下面是已有的对话摘要和新增对话。请把新增内容合并进摘要，保留关键事实、结论、用户偏好、未决问题，输出一份精炼的中文摘要（500 字内），只输出摘要正文，不要任何前后缀。"
          : "你是对话记忆管理员。请把以下对话提炼成精炼的中文摘要（保留关键事实、结论、用户偏好、未决问题），500 字内，只输出摘要正文。";

        const result = await runSummarize({
          model,
          systemPrompt: sys,
          userContent: cur.summary
            ? `【已有摘要】\n${cur.summary}\n\n【新增对话】\n${transcript}`
            : transcript,
          label: "work-summarize",
          onProgress: (chars) => report(Math.min(90, 10 + chars)), // 进度:流式长度近似
        });
        const summary = result.summary;
        // 只有完整结束才落盘：中断时的半截摘要会覆盖掉上一份好摘要
        if (result.complete && summary) {
          // 记账:记住总结时的消息数(阈值判定用),摘要持久化
          await useConversationStore.getState().updateSummary(convId, summary, cur.messages.length);
        }
        report(100);
        return result.complete && summary ? `已更新摘要(${summary.length} 字)` : "摘要为空";
      });
    },
  };
}
