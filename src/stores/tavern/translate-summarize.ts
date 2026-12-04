// stores/tavern/translate-summarize.ts — 自动摘要 / 翻译 / 模型解析（从 useTavernStore.ts 拆出）
import { logDiag } from "@/lib/tauri";
import { runSummarize, SUMMARIZE_THRESHOLD } from "@/lib/summarize";
import { translateText } from "@/lib/translate";
import { useSettingsStore } from "../useSettingsStore";
import { enqueueConvPatch } from "./runtime";
import type { TavernGet, TavernSet, TavernState } from "./types";
import { nowISO } from "./utils";

export function createTavernTranslateSummarizeActions(
  set: TavernSet,
  get: TavernGet
): Pick<TavernState, "summarizeIfNeeded" | "translateMessage" | "resolveModel"> {
  return {
    summarizeIfNeeded: async (convId) => {
      if (!get().autoSummarize) return;
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv || conv.messages.length === 0) return;
      // 记账式阈值:距上次摘要新增消息数 ≥ N 才总结(修复旧实现每轮重复总结的缺陷)
      const lastCount = conv.summary_msg_count ?? 0;
      if (conv.messages.length - lastCount < SUMMARIZE_THRESHOLD) return;
      const model = get().resolveModel(conv);
      if (!model) return;

      // 已有摘要 + 全部消息 → 合并式总结;无摘要 → 首轮总结
      const transcript = conv.messages
        .map((m) => `${m.role === "user" ? "用户" : "角色"}：\n${m.content.slice(0, 800)}`)
        .join("\n\n---\n\n")
        .slice(0, 9000);
      const sys = conv.summary
        ? "你是对话记忆管理员。下面是已有的对话摘要和新增对话。请把新增内容合并进摘要，保留关键事实、关系、未决问题，输出一份精炼的中文摘要（500 字内），只输出摘要正文，不要任何前后缀。"
        : "你是对话记忆管理员。请把以下对话提炼成精炼的中文摘要（保留关键事实、人物关系、设定、未决问题），500 字内，只输出摘要正文。";

      const result = await runSummarize({
        model,
        systemPrompt: sys,
        userContent: conv.summary
          ? `【已有摘要】\n${conv.summary}\n\n【新增对话】\n${transcript}`
          : transcript,
        label: "tavern-summarize",
      });
      const summary = result.summary;
      // 只有完整结束才落盘：中断时的半截摘要会覆盖掉上一份好摘要
      if (result.complete && summary) {
        // 记账:本次摘要覆盖到的消息数 = 任务开始时的条数。await 期间新到的消息
        // 还没进这份摘要,必须留给下一轮(用完成时的长度会把它们标成「已摘要」)。
        const coveredCount = conv.messages.length;
        await enqueueConvPatch(convId, async () => {
          // await 后按 id 重取最新会话:期间可能追加消息、被另一个后台任务更新
          // 或整个被删除 —— 旧快照整对象回写会把这些更新一并抹掉。
          const latest = get().conversations.find((c) => c.id === convId);
          // 会话已删除:放弃写回,否则 saveConv 会把刚删掉的文件重新创建出来
          if (!latest) return;
          // 只合并本次任务负责的字段(messages/标题等仍用最新状态)
          await get().saveConv({
            ...latest,
            summary,
            summary_msg_count: coveredCount,
            updated_at: nowISO(),
          });
        });
      }
    },

    resolveModel: (conv) => {
      const settingsStore = useSettingsStore.getState();
      // 会话绑定的模型优先(酒馆模式独立选择,不被工作模式绑死),空则回退全局 activeModel
      return (
        settingsStore.models.find((m) => m.name === conv.model_name) ||
        settingsStore.models.find((m) => m.name === settingsStore.activeModel)
      );
    },

    translateMessage: async (convId, msgId) => {
      const conv = get().conversations.find((c) => c.id === convId);
      const msg = conv?.messages.find((m) => m.id === msgId);
      if (!conv || !msg || !msg.content.trim()) return;
      if (get().translatingIds.includes(msgId)) return;

      set((s) => ({ translatingIds: [...s.translatingIds, msgId] }));
      try {
        // 非 AI 引擎:专业翻译服务(Google 免key 默认/DeepL/Libre),不消耗对话模型
        const target = get().translateTargetLang;
        const translated = await translateText(msg.content, target);
        if (!translated) return;
        await enqueueConvPatch(convId, async () => {
          // await 后按 id 重取最新会话:期间的新消息、摘要结果不能被旧快照抹掉
          const latest = get().conversations.find((c) => c.id === convId);
          if (!latest) return; // 会话已删除:放弃写回,不重建文件
          if (!latest.messages.some((m) => m.id === msgId)) return; // 消息已不存在
          // 只合并这条消息的 translation;其余消息(含 await 期间新增的)保持最新
          await get().saveConv({
            ...latest,
            updated_at: nowISO(),
            messages: latest.messages.map((m) =>
              m.id === msgId ? { ...m, translation: translated } : m
            ),
          });
        });
      } catch (e) {
        logDiag(`Tavern translate error: ${String(e)}`);
      } finally {
        set((s) => ({ translatingIds: s.translatingIds.filter((id) => id !== msgId) }));
      }
    },
  };
}
