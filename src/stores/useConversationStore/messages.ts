// stores/useConversationStore/messages.ts — 消息级动作（从 useConversationStore.ts 拆出）
//
// 负责：追加/批量追加、更新正文/思考/错误、书签、删除、压缩替换、摘要、重命名。
// 会话级动作见 ./session.ts；两者都通过参数接收 set/get，不另开 store。
import type { Message } from "@/types";
import {
  dbAddMsg,
  dbBatchAddMessages,
  dbClearMessages,
  dbCreateConv,
  dbDeleteLastAsmMsg,
  dbRenameConv,
  dbUpdateConvSummary,
  dbUpdateMsgContent,
  dbUpdateMsgError,
  dbUpdateMsgReasoning,
  dbSetMsgBookmark,
} from "@/lib/tauri";
import { parseErrorKind } from "@/lib/persist-sanitize";
import { allOf, convWorkMode, nowISO, toMsgDto, withAll } from "./helpers";
import type { ConversationGet, ConversationSet, ConversationState } from "./types";

export function createConversationMessageActions(
  set: ConversationSet,
  get: ConversationGet
): Pick<
  ConversationState,
  | "addMessage"
  | "addMessagesBatch"
  | "updateMessage"
  | "updateMessageReasoning"
  | "updateMessageError"
  | "toggleBookmark"
  | "removeLastAssistantMessage"
  | "removeMessage"
  | "truncateAfter"
  | "replaceMessages"
  | "clearConversation"
  | "rename"
  | "updateSummary"
  | "getActive"
> {
  return {
    addMessage: async (convId, msg) => {
      // seq: monotonic per-conversation insertion order — timestamps alone are
      // not enough (a 一问多答 turn creates N assistant messages in the same
      // millisecond, so restart would scramble their order).
      const initial = allOf(get()).find((c) => c.id === convId);
      const seq = (initial ? Math.max(0, ...initial.messages.map((m) => m.seq ?? 0)) : 0) + 1;
      await dbAddMsg(toMsgDto(msg, convId, seq));
      // T-018: 重新读取 await 之后的最新会话。整条 dbCreateConv 是覆盖写，
      // 若这里拿 await 前的旧快照，后台摘要在此期间落盘的 summary 会被清空。
      const conv = allOf(get()).find((c) => c.id === convId);
      if (!conv) return;
      const wasEmpty = conv.messages.length === 0;
      const stored = { ...msg, seq };
      const title = wasEmpty && msg.role === "user" ? msg.content.slice(0, 50) : conv.title;
      const updatedAt = nowISO();
      await dbCreateConv({
        id: conv.id,
        title,
        model_name: conv.model_name || "",
        system_prompt: conv.system_prompt || "",
        created_at: conv.created_at,
        updated_at: updatedAt,
        character_id: conv.character_id || "",
        persona_id: conv.persona_id || "",
        // Rust create_conv 是全量 insert：必须带原 work_mode、摘要与记账数，
        // 否则磁盘上的摘要会被 #[serde(default)] 写成 ""/0 (T-018)。
        summary: conv.summary || "",
        summary_msg_count: conv.summary_msg_count ?? 0,
        work_mode: convWorkMode(conv),
      });
      // T-035: 不可变更新 —— conversations 与 conv.messages 都必须是新引用，
      // 否则 ChatView 的 messages→rows 全链 useMemo 依赖不变，界面看不到新消息。
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId
            ? { ...c, title, updated_at: updatedAt, messages: [...c.messages, stored] }
            : c
        );
        return withAll(s, all);
      });
    },

    addMessagesBatch: async (convId, msgs) => {
      const conv = allOf(get()).find((c) => c.id === convId);
      const base = conv ? Math.max(0, ...conv.messages.map((m) => m.seq ?? 0)) : 0;
      const updated = msgs.map((m, i) => ({ ...m, seq: base + i + 1 }));
      const updatedAt = nowISO();
      await dbBatchAddMessages(
        convId,
        updated.map((m, i) => toMsgDto(m, convId, base + i + 1)),
        conv?.title || "New Chat",
        updatedAt
      );
      if (!conv) return;
      // 重新读取 await 之后的最新会话：避免并发写入（流式占位/摘要）被旧快照覆盖。
      const cur = allOf(get()).find((c) => c.id === convId);
      if (!cur) return;
      const wasEmpty = cur.messages.length === 0;
      const firstUser = updated.find((m) => m.role === "user");
      const title = wasEmpty && firstUser ? firstUser.content.slice(0, 50) : cur.title;
      // T-035: 不可变更新 —— 新 conv 对象 + 新 messages 数组（旧数组不 push）。
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId
            ? { ...c, title, updated_at: updatedAt, messages: [...c.messages, ...updated] }
            : c
        );
        return withAll(s, all);
      });
    },

    updateMessage: async (convId, msgId, content) => {
      await dbUpdateMsgContent(msgId, convId, content);
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId
            ? {
                ...c,
                updated_at: nowISO(),
                messages: c.messages.map((m) => (m.id === msgId ? { ...m, content } : m)),
              }
            : c
        );
        return withAll(s, all);
      });
    },

    updateMessageReasoning: async (convId, msgId, reasoning) => {
      await dbUpdateMsgReasoning(msgId, convId, reasoning);
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId
            ? {
                ...c,
                updated_at: nowISO(),
                messages: c.messages.map((m) => (m.id === msgId ? { ...m, reasoning } : m)),
              }
            : c
        );
        return withAll(s, all);
      });
    },

    updateMessageError: async (convId, msgId, error, errorKind = "") => {
      await dbUpdateMsgError(msgId, convId, error, errorKind);
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId
            ? {
                ...c,
                updated_at: nowISO(),
                messages: c.messages.map((m) =>
                  m.id === msgId ? { ...m, error, errorKind: parseErrorKind(errorKind) } : m
                ),
              }
            : c
        );
        return withAll(s, all);
      });
    },

    /** 消息书签:切换单条消息书签状态(长会话快速跳回) */
    toggleBookmark: async (convId, msgId) => {
      const conv = allOf(get()).find((c) => c.id === convId);
      const msg = conv?.messages.find((m) => m.id === msgId);
      if (!conv || !msg) return;
      const next = !msg.bookmarked;
      await dbSetMsgBookmark(msgId, convId, next);
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId
            ? {
                ...c,
                messages: c.messages.map((m) => (m.id === msgId ? { ...m, bookmarked: next } : m)),
              }
            : c
        );
        return withAll(s, all);
      });
    },

    removeLastAssistantMessage: async (convId) => {
      await dbDeleteLastAsmMsg(convId);
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId
            ? {
                ...c,
                messages: c.messages.filter(
                  (m, i, arr) => !(m.role === "assistant" && i === arr.length - 1)
                ),
              }
            : c
        );
        return withAll(s, all);
      });
    },

    removeMessage: async (convId, msgId) => {
      const conv = allOf(get()).find((c) => c.id === convId);
      if (!conv) return;
      const idx = conv.messages.findIndex((m) => m.id === msgId);
      if (idx < 0) return;
      const remaining = conv.messages.filter((m) => m.id !== msgId);

      // 尾部 assistant 用现成增量 IPC；其余位置没有 delete-by-id 命令，
      // 只能清空后重写剩余消息（调用前 regenerate 已保证没有在途流）。
      if (idx === conv.messages.length - 1 && conv.messages[idx]?.role === "assistant") {
        await dbDeleteLastAsmMsg(convId);
      } else {
        await dbClearMessages(convId);
        if (remaining.length > 0) {
          await dbBatchAddMessages(
            convId,
            remaining.map((m, i) => toMsgDto(m, convId, i + 1)),
            conv.title,
            nowISO()
          );
          // batch 在空会话上会用首条 user 重置标题；恢复用户设定/原标题
          await dbRenameConv(convId, conv.title, nowISO());
        } else {
          await dbRenameConv(convId, conv.title, nowISO());
        }
      }

      const updated = remaining.map((m, i) => ({ ...m, seq: i + 1 }));
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId ? { ...c, updated_at: nowISO(), messages: updated } : c
        );
        return withAll(s, all);
      });
    },

    /** 编辑重发：只保留到目标消息为止，后面的回合整体丢弃（用户改了问题，
     *  后续回答不再成立）。没有 delete-range 命令，沿用 removeMessage 的
     *  清空 + 批量重写策略，并在重写后恢复原标题。 */
    truncateAfter: async (convId, msgId) => {
      const conv = allOf(get()).find((c) => c.id === convId);
      if (!conv) return;
      const idx = conv.messages.findIndex((m) => m.id === msgId);
      if (idx < 0) return;
      if (idx === conv.messages.length - 1) return; // 已是最后一条，无需截断

      const kept = conv.messages.slice(0, idx + 1).map((m, i) => ({ ...m, seq: i + 1 }));
      const now = nowISO();
      await dbClearMessages(convId);
      await dbBatchAddMessages(
        convId,
        kept.map((m, i) => toMsgDto(m, convId, i + 1)),
        conv.title,
        now
      );
      // batch 会用首条 user 重写标题：恢复用户设定/原标题
      await dbRenameConv(convId, conv.title, now);

      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId ? { ...c, updated_at: now, messages: kept } : c
        );
        return withAll(s, all);
      });
    },

    replaceMessages: async (convId, seed, expectedCount) => {
      const current = allOf(get()).find((c) => c.id === convId);
      const currentMessages = current?.messages ?? [];
      let preserved: Message[] = [];
      if (expectedCount !== undefined) {
        // 压缩期间消息变少（被删/清空）：不能拿摘要覆盖幸存的对话，放弃替换
        if (currentMessages.length < expectedCount) return false;
        // 压缩期间新增的消息既不能丢，也不能被当成摘要的一部分：
        // 基线之后的消息原样保留在摘要种子后面 (T-019)
        if (currentMessages.length > expectedCount) {
          preserved = currentMessages.slice(expectedCount);
        }
      }
      await dbClearMessages(convId);
      const updated = [...seed, ...preserved].map((m, i) => ({ ...m, seq: i + 1 }));
      if (updated.length > 0) {
        await dbBatchAddMessages(
          convId,
          updated.map((m, i) => toMsgDto(m, convId, i + 1)),
          "New Chat",
          nowISO()
        );
      }
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId
            ? {
                ...c,
                updated_at: nowISO(),
                messages: updated,
              }
            : c
        );
        return withAll(s, all);
      });
      return true;
    },

    clearConversation: async (convId) => {
      await dbClearMessages(convId);
      const now = nowISO();
      await dbRenameConv(convId, "New Chat", now);
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId
            ? {
                ...c,
                updated_at: now,
                messages: [],
                title: "New Chat",
              }
            : c
        );
        return withAll(s, all);
      });
    },

    rename: async (id, title) => {
      const conv = allOf(get()).find((c) => c.id === id);
      if (!conv) return;
      conv.title = title;
      conv.updated_at = nowISO();
      await dbRenameConv(id, title, conv.updated_at);
      set((s) => withAll(s, allOf(s)));
    },

    updateSummary: async (convId, summary, summaryMsgCount) => {
      const now = nowISO();
      await dbUpdateConvSummary(convId, summary, summaryMsgCount, now);
      set((s) => {
        const all = allOf(s).map((c) =>
          c.id === convId ? { ...c, summary, summary_msg_count: summaryMsgCount } : c
        );
        return withAll(s, all);
      });
    },

    getActive: () => allOf(get()).find((c) => c.id === get().activeId),
  };
}
