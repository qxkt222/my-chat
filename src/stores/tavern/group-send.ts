// stores/tavern/group-send.ts — 群聊发送（从 useTavernStore.ts 拆出）
import type { Message } from "@/types";
import { logDiag, streamChat } from "@/lib/tauri";
import { useCharacterStore } from "../useCharacterStore";
import { useSettingsStore } from "../useSettingsStore";
import { useCacheStatsStore } from "../useCacheStatsStore";
import {
  buildGroupSystemParts,
  buildRpSystemParts,
  injectAuthorNote,
  type TimedLoreState,
} from "@/lib/rp-prompt";
import { budgetFor } from "@/lib/context-budget";
import { maybeWarnBudget } from "@/lib/budget-warning";
import { prepareOutgoingMessages } from "@/lib/outgoing-regex";
import { toModelConfig } from "@/lib/model-config";
import { showToast } from "@/components/ui/Toast";
import { pluginAPI } from "@/plugin/PluginHost";
import { parseGroupOwner } from "./group-owner";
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

export function createTavernGroupSendActions(
  set: TavernSet,
  get: TavernGet
): Pick<TavernState, "sendGroupMessage"> {
  return {
    sendGroupMessage: async (content) => {
      const conv = get().getActive();
      if (!conv || get().isStreaming || !content.trim()) return;
      const charStore = useCharacterStore.getState();
      const cards = (conv.groupCharIds || [])
        .map((id) => charStore.characters.find((c) => c.id === id))
        .filter((c): c is NonNullable<typeof c> => !!c);
      if (cards.length < 2) return;
      const settingsStore = useSettingsStore.getState();
      const model = get().resolveModel(conv);
      if (!model) {
        showToast("error", "未配置模型:请在设置 → 模型 中添加模型,或在会话顶栏选择。");
        return;
      }
      if (cards.length < 2) return;

      const persona =
        charStore.personas.find((p) => p.id === conv.persona_id) ||
        charStore.getActivePersona() ||
        null;
      // 群聊:各角色卡绑定的独立世界书一并合并(角色级);不注入单个角色的内嵌书
      const books = collectLorebooks({
        globalLorebook: charStore.globalLorebook,
        card: {
          character_book: undefined,
          lorebookIds: cards.flatMap((c) => c.lorebookIds || []),
        },
        enabledIds: charStore.enabledLorebookIds,
        personaIds: persona?.lorebookIds || [],
        convIds: conv.lorebookIds || [],
        byId: charStore.lorebooks,
      });

      // 手动模式:activeCharId 角色回复;自动模式:AI 自选角色
      const auto = conv.autoRespond === true;
      let stableSystem: string;
      let lorebook: string;
      let summaryPart: string;
      let replyCharName: string;
      // V3 扩展:深度提示词(仅手动单角色模式,自动模式多角色不注入)
      let depthPrompt: { depth: number; prompt: string } | undefined;
      let timedLore: TimedLoreState | undefined = conv.timedLore;
      let queueNextIdx = conv.queueIndex ?? 0;
      if (auto) {
        // 群聊说话队列:自动模式下按 groupCharIds 顺序轮转,指定这轮发言者
        const queueIdx = conv.queueIndex ?? 0;
        const queueChar = cards[queueIdx % cards.length];
        const parts = buildGroupSystemParts({
          cards,
          persona,
          personaName: persona?.name,
          lorebooks: books,
          recentMessages: conv.messages,
          currentInput: content,
          summary: conv.summary,
          timed: conv.timedLore,
          queueCharName: queueChar?.name,
        });
        stableSystem = parts.stableSystem;
        lorebook = parts.lorebook;
        summaryPart = parts.summary;
        replyCharName = ""; // 完成后解析首行【角色名】
        timedLore = mergeTimedLore(conv.timedLore, parts.timedResult);
        // 预推进队列(发言后轮到下一位;归属解析失败也按此推进)
        queueNextIdx = (queueIdx + 1) % Math.max(1, cards.length);
      } else {
        const activeCard = cards.find((c) => c.id === conv.activeCharId) || cards[0];
        if (!activeCard) return;
        const parts = buildRpSystemParts({
          card: activeCard,
          persona,
          preset: charStore.presets,
          lorebooks: collectLorebooks({
            globalLorebook: charStore.globalLorebook,
            card: {
              character_book: activeCard.character_book,
              lorebookIds: cards.flatMap((c) => c.lorebookIds || []),
            },
            enabledIds: charStore.enabledLorebookIds,
            personaIds: persona?.lorebookIds || [],
            convIds: conv.lorebookIds || [],
            byId: charStore.lorebooks,
          }),
          recentMessages: conv.messages,
          currentInput: content,
          summary: conv.summary,
          timed: conv.timedLore,
        });
        stableSystem = parts.stableSystem;
        lorebook = parts.lorebook;
        summaryPart = parts.summary;
        replyCharName = activeCard.name;
        // V3 扩展:手动群聊(单角色回复)同样支持深度提示词
        depthPrompt = parts.depthPrompt;
        timedLore = mergeTimedLore(conv.timedLore, parts.timedResult);
      }

      const sampler = settingsStore.samplerPresets.find((p) => p.id === conv.samplerPresetId);
      const pick = makeSamplerPicker(sampler, model.parameters, settingsStore.defaultParameters);

      // 三段式(DeepSeek 缓存核心):stableSystem 前缀 + 历史 + 世界书/摘要尾部 + user 最后
      const apiMessages = assembleApiMessages({
        stableSystem,
        pinned: conv.pinned, // 钉住区(40):常驻上下文,群聊同样生效
        history: conv.messages,
        // 自动模式的设定块自带标题,手动模式沿用原文
        lorebook: auto && lorebook ? `【世界观设定】\n${lorebook}` : lorebook,
        summary: summaryPart,
        // 数据银行/聊天附件(酒馆 Data Bank):群聊同样注入
        attachmentBlock: buildAttachmentBlock(conv),
        userContent: content,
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
      // V3 扩展:深度提示词(手动群聊单角色模式;注入点固定文本恒定 → 缓存友好)
      if (depthPrompt && conv.messages.length >= depthPrompt.depth) {
        const at = Math.min(1 + depthPrompt.depth, apiMessages.length);
        apiMessages.splice(at, 0, {
          role: "system",
          content: `【深度提示词】\n${depthPrompt.prompt}`,
        });
      }

      const userMsg: Message = { id: uuid(), role: "user", content, timestamp: nowISO() };
      const asmMsg: Message = {
        id: uuid(),
        role: "assistant",
        content: "",
        timestamp: nowISO(),
        model: replyCharName,
      };
      const requestId = uuid();
      const updated = {
        ...conv,
        timedLore,
        messages: [...conv.messages, userMsg, asmMsg],
        updated_at: nowISO(),
      };
      set({
        conversations: get().conversations.map((c) => (c.id === conv.id ? updated : c)),
        isStreaming: true,
        activeRequestId: requestId,
      });
      await get().saveConv(updated);

      let finished = false;
      const finish = async (errText?: string) => {
        if (finished) return;
        finished = true;
        if (getActiveGeneration()?.msgId === asmMsg.id) setActiveGeneration(null);
        // 收尾前先落出挂起帧:finish 读的是 store 里的最终内容/acc,且不能让
        // 未刷新的增量在收尾之后才 apply(会重复拼接)
        flushTavernStreams();
        const cur = get().conversations.find((c) => c.id === conv.id);
        if (cur) {
          const msgs = cur.messages.map((m) => {
            if (m.id !== asmMsg.id) return m;
            // 自动模式:鲁棒解析归属角色(多格式+模糊匹配;失败智能回退)。
            // 纯响应后处理,不碰三段式前缀 → 零缓存影响。
            // 响应后处理钩子(插件 afterResponse):落盘前应用
            let final = {
              ...m,
              content: pluginAPI.executeAfterResponse(m.content),
              error: errText || m.error,
            };
            if (auto) {
              const parsed = parseGroupOwner(
                m.content,
                cards.map((c) => c.name)
              );
              if (parsed) {
                final.model = parsed.owner;
                final.content = parsed.content;
              } else {
                // 回退:优先 activeCharId;其次上一条 assistant 的角色(连话);再 cards[0]
                const prevOwner = [...cur.messages]
                  .slice(0, cur.messages.indexOf(m))
                  .reverse()
                  .find(
                    (x) =>
                      x.role === "assistant" && x.model && cards.some((c) => c.name === x.model)
                  )?.model;
                final.model =
                  cards.find((c) => c.id === conv.activeCharId)?.name ||
                  prevOwner ||
                  cards[0]?.name ||
                  "角色";
              }
            }
            return final;
          });
          await get().saveConv({
            ...cur,
            // 群聊说话队列:自动模式完成后推进到下一位
            ...(auto ? { queueIndex: queueNextIdx } : {}),
            messages: msgs,
            updated_at: nowISO(),
          });
        }
        set({ isStreaming: false, activeRequestId: null });
      };
      // T-026:取消路径与正常完成共用同一份收尾(落盘半截群聊回复)
      setActiveGeneration({ convId: conv.id, msgId: asmMsg.id, finish });

      try {
        // 发送前准备(三条链路共用):预算收缩(自动模式,历史超限整段替换为摘要)
        // → 出站正则清理（placement=2 的「只改提示词」脚本，剥掉 internal_states /
        // GFX 块 / IMG_PROMPT / 思考块）。
        // ⚠️ 只作用于这份待发副本，绝不回写 conv.messages（界面显示不受影响）。
        const shrunk = prepareOutgoingMessages(resolveConversationVars(apiMessages, conv), {
          budget: budgetFor(model, settingsStore.budgetConfig),
          mode: settingsStore.budgetConfig.mode,
          summary: conv.summary,
          regexRules: settingsStore.regexRules,
        });
        // 接近/超出预算时主动提醒(只弹 Toast,不影响发送)
        maybeWarnBudget(conv.id, shrunk.total, shrunk.budget);
        const finalMessages = shrunk.messages;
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
            onToken: (delta) => {
              addTavernStreamDelta(asmMsg.id, { content: delta });
            },
            onReasoning: (d) => {
              addTavernStreamDelta(asmMsg.id, { reasoning: d });
            },
            onDone: (cache) => {
              if (cache && cache.hit + cache.miss > 0) {
                useCacheStatsStore.getState().recordCache(model.name, cache.hit, cache.miss);
              }
              void finish().then(() => {
                if (get().autoTranslate) void get().translateMessage(conv.id, asmMsg.id);
                if (get().autoSummarize) void get().summarizeIfNeeded(conv.id);
              });
            },
            onError: (e) => {
              logDiag(`Tavern group chat error: ${String(e)}`);
              void finish(typeof e === "string" ? e : String(e ?? ""));
            },
          }
        );
      } catch (e) {
        void finish(String(e ?? ""));
      }
    },
  };
}
