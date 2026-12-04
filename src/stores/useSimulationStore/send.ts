// stores/useSimulationStore/send.ts — 推演一轮与取消（从 useSimulationStore.ts 拆出）
import type { Message } from "@/types";
import { cancelChat, logDiag, memSearch, streamChat } from "@/lib/tauri";
import { useSettingsStore } from "../useSettingsStore";
import { buildSimSystemParts } from "@/lib/sim-prompt";
import { budgetFor } from "@/lib/context-budget";
import { prepareOutgoingMessages } from "@/lib/outgoing-regex";
import { toModelConfig } from "@/lib/model-config";
import { maybeWarnBudget } from "@/lib/budget-warning";
import { addSimStreamDelta, flushSimStreams } from "./runtime";
import type { SimulationGet, SimulationSet, SimulationState } from "./types";
import { nowISO, uuid } from "./utils";

export function createSimulationSendActions(
  set: SimulationSet,
  get: SimulationGet
): Pick<SimulationState, "sendMessage" | "cancelGeneration"> {
  return {
    sendMessage: async (content) => {
      const conv = get().getActive();
      if (!conv || get().isStreaming || !content.trim()) return;
      const settingsStore = useSettingsStore.getState();
      const model = get().resolveModel(conv);
      if (!model) return;

      const userMsg: Message = { id: uuid(), role: "user", content, timestamp: nowISO() };
      const asmMsg: Message = {
        id: uuid(),
        role: "assistant",
        content: "",
        timestamp: nowISO(),
        model: model.model || model.name,
      };
      const requestId = uuid();
      const updated = {
        ...conv,
        messages: [...conv.messages, userMsg, asmMsg],
        updated_at: nowISO(),
      };
      // T-089:先占位再 await。isStreaming/activeRequestId 若在 memSearch/saveConv
      // 之后才置位,两次快速触发都能通过上面的守卫各起一条流,而 activeRequestId
      // 只记后者,cancelGeneration 只能停掉其中一条。置位后第二次调用在此直接返回。
      set({
        conversations: get().conversations.map((c) => (c.id === conv.id ? updated : c)),
        isStreaming: true,
        activeRequestId: requestId,
      });

      let finished = false;
      const finish = async (errText?: string) => {
        if (finished) return;
        finished = true;
        // 收尾前落出挂起帧(finish 读 store 里的最终内容,且避免收尾后重复追加)
        flushSimStreams();
        const cur = get().conversations.find((c) => c.id === conv.id);
        if (cur) {
          const msgs = cur.messages.map((m) =>
            m.id === asmMsg.id ? { ...m, error: errText || m.error } : m
          );
          try {
            await get().saveConv({ ...cur, messages: msgs, updated_at: nowISO() });
          } catch {
            /* 落盘失败也不能把 isStreaming 永久卡在 true */
          }
        }
        // 只清理属于本请求的状态:取消后用户可能已发起新请求,不能让旧流迟到的
        // done 把新请求的 isStreaming/activeRequestId 清掉(T-089)。
        if (get().activeRequestId === requestId) {
          set({ isStreaming: false, activeRequestId: null });
        }
      };

      try {
        await get().saveConv(updated);
      } catch (e) {
        void finish(String(e ?? ""));
        return;
      }
      // 保存期间用户点了停止:不再发起流式请求
      if (get().activeRequestId !== requestId) return;

      // 三段式(推演模式):stableSystem(类型指令+设定+节奏+钉住+回锚)恒定前缀 +
      // 状态先于文本(35,TextWorld/MUD 架构):stateBlock 移到历史【前】——
      // AI 先看到当前局面再推演,因果一致;history 中段;note 靠近生成处;user 最后
      const parts = buildSimSystemParts({
        conv,
        recentMessages: conv.messages,
      });
      const apiMessages: Pick<Message, "role" | "content">[] = [
        { role: "system", content: parts.stableSystem },
        // 状态先于文本:当前时间+世界状态在历史之前(TextWorld:先改状态再生成文本)
        ...(parts.stateBlock ? [{ role: "system" as const, content: parts.stateBlock }] : []),
        ...conv.messages.map((m) => ({ role: m.role, content: m.content })),
      ];
      if (parts.summary)
        apiMessages.push({ role: "system", content: `【对话摘要】\n${parts.summary}` });
      // 向量记忆注入(27/41):用当前输入召回高相关记忆,注入尾部(变尾,缓存友好;
      // 与摘要互补——摘要管主线,向量管细节)
      try {
        const hits = await memSearch(content, 2);
        const memText = hits
          .filter((h) => h.score > 0.12)
          .map((h) => h.content)
          .join("\n");
        if (memText) {
          apiMessages.push({ role: "system", content: `【相关记忆】\n${memText}` });
        }
      } catch {
        /* 记忆检索失败静默 */
      }
      // 检索期间被取消:流还没起,不要再把本轮发给模型
      if (get().activeRequestId !== requestId) return;
      apiMessages.push({ role: "user", content });
      // 双记忆槽(26):Author's Note 插靠近生成处(短程控制当前推演指令)
      if (conv.note?.trim()) {
        apiMessages.push({ role: "system", content: `【作者注】\n${conv.note.trim()}` });
      }

      // 采样器(会话预设优先,回退模型参数/全局默认)
      const sampler = settingsStore.samplerPresets.find((p) => p.id === conv.samplerPresetId);
      const pick = (
        k:
          | "temperature"
          | "top_p"
          | "top_k"
          | "repetition_penalty"
          | "frequency_penalty"
          | "presence_penalty"
          | "min_p"
          | "mirostat"
          | "mirostat_tau"
          | "mirostat_eta"
          | "dry_multiplier"
          | "dry_base"
          | "dry_allowed_length"
          | "dry_penalty_last_n"
      ): number | null => {
        if (sampler && sampler[k] != null) return sampler[k] as number;
        if (model.parameters && model.parameters[k] != null) return model.parameters[k] as number;
        const d = settingsStore.defaultParameters[k];
        return d != null ? d : null;
      };

      try {
        // 发送前准备(三条链路共用):预算收缩(自动模式,历史超限整段替换为摘要,
        // 保缓存前缀) → 出站正则清理(placement=2,只作用于待发副本)
        const budgetResult = prepareOutgoingMessages(apiMessages, {
          budget: budgetFor(model, settingsStore.budgetConfig),
          mode: settingsStore.budgetConfig.mode,
          summary: conv.summary,
          regexRules: settingsStore.regexRules,
        });
        // 接近/超出预算时主动提醒(只弹 Toast,不影响发送)
        maybeWarnBudget(conv.id, budgetResult.total, budgetResult.budget);
        const finalMessages = budgetResult.messages;
        await streamChat(
          {
            model_config: toModelConfig(model),
            messages: finalMessages,
            temperature: pick("temperature") ?? 0.7,
            max_tokens:
              model.parameters?.max_tokens ?? settingsStore.defaultParameters.max_tokens ?? null,
            top_p: pick("top_p"),
            top_k: pick("top_k"),
            repetition_penalty: pick("repetition_penalty"),
            frequency_penalty: pick("frequency_penalty"),
            presence_penalty: pick("presence_penalty"),
            min_p: pick("min_p"),
            mirostat: pick("mirostat"),
            mirostat_tau: pick("mirostat_tau"),
            mirostat_eta: pick("mirostat_eta"),
            dry_multiplier: pick("dry_multiplier"),
            dry_base: pick("dry_base"),
            dry_allowed_length: pick("dry_allowed_length"),
            dry_penalty_last_n: pick("dry_penalty_last_n"),
            thinking_enabled: settingsStore.thinkingEnabled,
            reasoning_effort: settingsStore.reasoningEffort,
          },
          requestId,
          {
            onToken: (delta) => {
              addSimStreamDelta(asmMsg.id, { content: delta });
            },
            onReasoning: (d) => {
              addSimStreamDelta(asmMsg.id, { reasoning: d });
            },
            onDone: () => {
              void finish().then(() => {
                void get().afterTurn(conv.id);
              });
            },
            onError: (e) => {
              logDiag(`Simulation chat error: ${String(e)}`);
              void finish(typeof e === "string" ? e : String(e ?? ""));
            },
          }
        );
      } catch (e) {
        void finish(String(e ?? ""));
      }
    },

    cancelGeneration: () => {
      const { isStreaming, activeRequestId } = get();
      if (isStreaming && activeRequestId) {
        cancelChat(activeRequestId); // Rust 侧中止流
      }
      flushSimStreams(); // 取消前落出已生成但未刷新的 token
      set({ isStreaming: false, activeRequestId: null, cancelRounds: true });
    },
  };
}
