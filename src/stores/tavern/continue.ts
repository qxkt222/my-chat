// stores/tavern/continue.ts — 继续生成与编辑正文（从 useTavernStore.ts 拆出）
import type { CharacterCard } from "@/types";
import { streamChat } from "@/lib/tauri";
import { useCharacterStore } from "../useCharacterStore";
import { useSettingsStore } from "../useSettingsStore";
import { buildRpSystemParts, injectAuthorNote, type TimedLoreState } from "@/lib/rp-prompt";
import { budgetFor, shrinkMessages } from "@/lib/context-budget";
import { maybeWarnBudget } from "@/lib/budget-warning";
import { toModelConfig } from "@/lib/model-config";
import { showToast } from "@/components/ui/Toast";
import { parseGroupOwner } from "./group-owner";
import { buildGroupReplayParts } from "./group-replay";
import { buildAttachmentBlock, mergeTimedLore, resolveConversationVars } from "./prompt";
import { assembleApiMessages, collectLorebooks, makeSamplerPicker } from "./assembly";
import {
  addTavernStreamDelta,
  flushTavernStreams,
  getActiveGeneration,
  setActiveGeneration,
} from "./runtime";
import type { TavernGet, TavernSet, TavernState } from "./types";
import { nowISO, uuid } from "./utils";

export function createTavernContinueActions(
  set: TavernSet,
  get: TavernGet
): Pick<TavernState, "continueMessage" | "editMessage"> {
  return {
    continueMessage: async (msgId) => {
      // 继续生成(酒馆 Continue):以上一条 assistant 消息的当前内容作为前缀,
      // 重新调模型续写,完成后把新内容 push 进 variants(可回看原版)。
      const conv = get().getActive();
      if (!conv || get().isStreaming) return;
      const charStore = useCharacterStore.getState();
      // 群聊分支(T-024):与 sendGroupMessage 同一套群聊 prompt,不再固定取单卡
      const isGroup = (conv.groupCharIds?.length || 0) >= 2;
      const groupCards = isGroup
        ? (conv.groupCharIds || [])
            .map((id) => charStore.characters.find((c) => c.id === id))
            .filter((c): c is CharacterCard => !!c)
        : [];
      if (isGroup && groupCards.length < 2) return;
      const card = isGroup
        ? undefined
        : charStore.characters.find((c) => c.id === conv.character_id);
      const settingsStore = useSettingsStore.getState();
      const model = get().resolveModel(conv);
      if (!model) {
        showToast("error", "未配置模型:请在设置 → 模型 中添加模型,或在会话顶栏选择。");
        return;
      }
      const idx = conv.messages.findIndex((m) => m.id === msgId);
      if (idx < 0) return;
      const asmMsg = conv.messages[idx];
      if (!asmMsg || asmMsg.role !== "assistant") return;
      // 继续 = 把该条当前版本作为前缀,续写其后(variants 为真源,旧数据 content 兜底)
      const prefix = asmMsg.variants?.[asmMsg.variantIndex ?? 0] ?? asmMsg.content ?? "";

      const auto = isGroup && conv.autoRespond === true;
      let stableSystem: string;
      let lorebook: string;
      let summaryPart: string;
      let timedLore: TimedLoreState;
      let replyCharName = "";
      if (isGroup) {
        const groupParts = buildGroupReplayParts({
          conv,
          cards: groupCards,
          history: conv.messages.slice(0, idx + 1),
          currentInput: "",
        });
        stableSystem = groupParts.stableSystem;
        lorebook = groupParts.lorebook;
        summaryPart = groupParts.summary;
        timedLore = groupParts.timedLore;
        replyCharName = groupParts.replyCharName;
      } else {
        if (!card) return;
        const persona =
          charStore.personas.find((p) => p.id === conv.persona_id) ||
          charStore.getActivePersona() ||
          null;
        const books = collectLorebooks({
          globalLorebook: charStore.globalLorebook,
          card,
          enabledIds: charStore.enabledLorebookIds,
          personaIds: persona?.lorebookIds || [],
          convIds: conv.lorebookIds || [],
          byId: charStore.lorebooks,
        });
        const parts = buildRpSystemParts({
          card,
          persona,
          preset: charStore.presets,
          lorebooks: books,
          recentMessages: conv.messages.slice(0, idx),
          currentInput: "",
          summary: conv.summary,
          timed: conv.timedLore,
        });
        stableSystem = parts.stableSystem;
        lorebook = parts.lorebook;
        summaryPart = parts.summary;
        timedLore = mergeTimedLore(conv.timedLore, parts.timedResult);
      }
      const apiMessages = assembleApiMessages({
        stableSystem,
        pinned: conv.pinned,
        history: conv.messages.slice(0, idx + 1),
        lorebook: isGroup && lorebook ? `【世界观设定】\n${lorebook}` : lorebook,
        summary: summaryPart,
        // 数据银行/聊天附件(酒馆 Data Bank):续写同样注入
        attachmentBlock: buildAttachmentBlock(conv),
        // 明确要求续写:以原回复结尾为起点继续
        userContent: "(请从最后一句继续刚才的回复,保持语气与视角,直接续写不要解释)",
      });
      // 双记忆槽(26)+ 作者注四维(酒馆 note:depth/position/role)
      if (conv.note?.trim()) {
        const withNote = injectAuthorNote(apiMessages, {
          text: conv.note,
          depth: conv.note_depth,
          position: conv.note_position,
          role: conv.note_role,
        });
        apiMessages.length = 0;
        apiMessages.push(...withNote);
      }

      const sampler = settingsStore.samplerPresets.find((p) => p.id === conv.samplerPresetId);
      const pick = makeSamplerPicker(sampler, model.parameters, settingsStore.defaultParameters);

      const requestId = uuid();
      const updated = {
        ...conv,
        timedLore,
        messages: conv.messages.map((m) => (m.id === msgId ? { ...m, content: prefix } : m)),
        updated_at: nowISO(),
      };
      set({
        conversations: get().conversations.map((c) => (c.id === conv.id ? updated : c)),
        isStreaming: true,
        activeRequestId: requestId,
      });
      await get().saveConv(updated);

      let acc = "";
      let finished = false;
      const finish = async (errText?: string) => {
        if (finished) return;
        finished = true;
        if (getActiveGeneration()?.msgId === msgId) setActiveGeneration(null);
        // 收尾前先落出挂起帧:finish 读的是 store 里的最终内容/acc,且不能让
        // 未刷新的增量在收尾之后才 apply(会重复拼接)
        flushTavernStreams();
        const cur = get().conversations.find((c) => c.id === conv.id);
        if (cur) {
          const messages = cur.messages.map((m) => {
            if (m.id !== msgId) return m;
            const full = prefix + acc;
            // 群聊:自动模式仍按首行【角色名】归属,手动模式固定当前 activeChar(T-024)
            let content = full;
            let modelName = m.model;
            if (isGroup) {
              const parsed = auto
                ? parseGroupOwner(
                    full,
                    groupCards.map((c) => c.name)
                  )
                : null;
              content = parsed?.content ?? full;
              modelName = parsed?.owner || replyCharName || m.model;
            }
            // 取消得太早(还没有任何续写 token):保留原回复,不追加重复版本
            const previous = m.variants?.[m.variantIndex ?? 0] ?? asmMsg.content ?? "";
            if (content === previous) {
              return {
                ...m,
                error: errText || m.error,
                ...(isGroup ? { model: modelName } : {}),
              };
            }
            // variants 与 content 同步(T-025)
            const variants = [...(m.variants || [asmMsg.content || ""]), content];
            return {
              ...m,
              content,
              variants,
              variantIndex: variants.length - 1,
              error: errText || m.error,
              ...(isGroup ? { model: modelName } : {}),
            };
          });
          await get().saveConv({ ...cur, messages, updated_at: nowISO() });
        }
        set({ isStreaming: false, activeRequestId: null });
      };
      // T-026:取消路径与正常完成共用同一份收尾(落盘半截续写)
      setActiveGeneration({ convId: conv.id, msgId, finish });

      try {
        // ⚠️ 续写保持历史行为：只做预算收缩，不跑出站正则（改动会改变对外行为）。
        // 其余三条酒馆发送链路已统一走 prepareOutgoingMessages。
        const budgetResult = shrinkMessages(
          resolveConversationVars(apiMessages, conv),
          budgetFor(model, settingsStore.budgetConfig),
          { mode: settingsStore.budgetConfig.mode, summary: conv.summary }
        );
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
            stopping_strings:
              settingsStore.stoppingStrings.length > 0 ? settingsStore.stoppingStrings : null,
          },
          requestId,
          {
            onToken: (d) => {
              acc += d; // finish() 用 prefix + acc 落盘
              // 续写开始时消息内容已置为 prefix → 增量追加即可
              addTavernStreamDelta(msgId, { content: d });
            },
            onReasoning: () => {
              /* 继续不保留 reasoning 差异 */
            },
            onDone: () => {
              void finish();
            },
            onError: (e) => {
              void finish(typeof e === "string" ? e : String(e ?? ""));
            },
          }
        );
      } catch (e) {
        void finish(String(e ?? ""));
      }
    },

    editMessage: async (msgId, content) => {
      // 编辑正文:variants 是版本展示真源(T-025)。旧实现只写 content,
      // 而 MessageBubble 渲染 variants[variantIndex] → 编辑后界面毫无变化。
      // 这里把新内容同时写回当前版本,其余历史版本保持不变。
      const conv = get().getActive();
      if (!conv) return;
      const messages = conv.messages.map((m) => {
        if (m.id !== msgId) return m;
        if (!m.variants || m.variants.length === 0) return { ...m, content };
        const idx = Math.min(Math.max(m.variantIndex ?? 0, 0), m.variants.length - 1);
        const variants = m.variants.map((v, i) => (i === idx ? content : v));
        return { ...m, content, variants, variantIndex: idx };
      });
      await get().saveConv({ ...conv, messages, updated_at: nowISO() });
    },
  };
}
