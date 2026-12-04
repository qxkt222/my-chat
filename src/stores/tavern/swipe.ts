// stores/tavern/swipe.ts — 滑卡与重放生成新版本（从 useTavernStore.ts 拆出）
import type { CharacterCard } from "@/types";
import { streamChat } from "@/lib/tauri";
import { useCharacterStore } from "../useCharacterStore";
import { useSettingsStore } from "../useSettingsStore";
import { useCacheStatsStore } from "../useCacheStatsStore";
import { buildRpSystemParts, injectAuthorNote, type TimedLoreState } from "@/lib/rp-prompt";
import { budgetFor } from "@/lib/context-budget";
import { maybeWarnBudget } from "@/lib/budget-warning";
import { prepareOutgoingMessages } from "@/lib/outgoing-regex";
import { toModelConfig } from "@/lib/model-config";
import { showToast } from "@/components/ui/Toast";
import { pluginAPI } from "@/plugin/PluginHost";
import { lastAssistantIndex } from "@/lib/message-selectors";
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

export function createTavernSwipeActions(
  set: TavernSet,
  get: TavernGet
): Pick<TavernState, "swipe" | "swipeGenerate"> {
  return {
    swipe: async (msgId, direction) => {
      const conv = get().getActive();
      if (!conv || get().isStreaming) return;
      const idx = conv.messages.findIndex((m) => m.id === msgId);
      if (idx < 0) return;
      const m = conv.messages[idx];
      if (!m || m.role !== "assistant") return;
      const variants = m.variants || [m.content || ""];
      const cur = m.variantIndex ?? 0;
      const next = cur + direction;
      if (next < 0) return; // 左到头停
      if (next >= variants.length) {
        // 右到头 → 生成新版本(仅最后一条 assistant 支持重放)
        if (idx !== lastAssistantIndex(conv.messages)) return;
        await get().swipeGenerate(msgId);
        return;
      }
      // variants 是版本展示真源,content 必须同步为当前版本(T-025):
      // 否则界面显示 B,发送/摘要/翻译读到的还是切换前的 A
      const messages = conv.messages.map((x) =>
        x.id === msgId ? { ...x, variantIndex: next, content: variants[next] ?? x.content } : x
      );
      await get().saveConv({ ...conv, messages, updated_at: nowISO() });
    },

    swipeGenerate: async (msgId) => {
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

      // 重放上下文:该条之前的消息 + 之前的最后一条 user 输入
      const before = conv.messages.slice(0, idx);
      const lastUser = [...before].reverse().find((m) => m.role === "user");
      if (!lastUser) return;

      // 三段式(与 sendMessage 同链):stableSystem 前缀 + 历史 + 世界书/摘要尾部 + 原 user 输入
      // 群聊走 buildGroupReplayParts(全部在场角色 + activeChar/队首);
      // 单聊保持原来的单角色链路。
      const auto = isGroup && conv.autoRespond === true;
      let stableSystem: string;
      let lorebook: string;
      let summaryPart: string;
      let timedLore: TimedLoreState;
      let depthPrompt: { depth: number; prompt: string } | undefined;
      let replyCharName = "";
      if (isGroup) {
        const groupParts = buildGroupReplayParts({
          conv,
          cards: groupCards,
          history: before,
          currentInput: lastUser.content,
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
          recentMessages: before,
          currentInput: lastUser.content,
          summary: conv.summary,
          timed: conv.timedLore,
        });
        stableSystem = parts.stableSystem;
        lorebook = parts.lorebook;
        summaryPart = parts.summary;
        timedLore = mergeTimedLore(conv.timedLore, parts.timedResult);
        depthPrompt = parts.depthPrompt;
      }
      const apiMessages = assembleApiMessages({
        stableSystem,
        pinned: conv.pinned, // 钉住区(40):常驻上下文,重放同样生效
        history: before,
        // 自动/手动群聊沿用 sendGroupMessage 的设定块标题
        lorebook: isGroup && lorebook ? `【世界观设定】\n${lorebook}` : lorebook,
        summary: summaryPart,
        // 数据银行/聊天附件(酒馆 Data Bank):重放同样注入
        attachmentBlock: buildAttachmentBlock(conv),
        userContent: lastUser.content,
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
      // V3 扩展:深度提示词(重放上下文同样生效;注入点固定文本恒定 → 缓存友好)
      if (depthPrompt && before.length >= depthPrompt.depth) {
        const at = Math.min(1 + depthPrompt.depth, apiMessages.length);
        apiMessages.splice(at, 0, {
          role: "system",
          content: `【深度提示词】\n${depthPrompt.prompt}`,
        });
      }

      const sampler = settingsStore.samplerPresets.find((p) => p.id === conv.samplerPresetId);
      const pick = makeSamplerPicker(sampler, model.parameters, settingsStore.defaultParameters);

      // 占位:新版本流式写入该消息,完成后 push 进 variants 指向新版
      const requestId = uuid();
      // T-026：绝不「先清空 content 再落盘」。生成中只在内存里把 content 清空
      // 用于展示流式增量；旧正文仍保存在 variants / asmMsg 快照中，正常完成、
      // 取消或出错时再由 finish 一次性落盘。旧实现这一笔 saveConv({content:""})
      // 在取消时会让磁盘永久留下空正文，而 variants 还是旧文。
      set({
        conversations: get().conversations.map((c) =>
          c.id === conv.id
            ? {
                ...conv,
                timedLore,
                messages: conv.messages.map((m) => (m.id === msgId ? { ...m, content: "" } : m)),
                updated_at: nowISO(),
              }
            : c
        ),
        isStreaming: true,
        activeRequestId: requestId,
      });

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
            // 响应后处理钩子(插件 afterResponse):新版本落盘前应用
            const processed = pluginAPI.executeAfterResponse(acc);
            // 群聊:自动模式按首行【角色名】归属,手动模式固定为当前 activeChar;
            // 单聊保持原来的 model 不变(T-024)
            let content = processed;
            let modelName = m.model;
            if (isGroup) {
              const parsed = auto
                ? parseGroupOwner(
                    processed,
                    groupCards.map((c) => c.name)
                  )
                : null;
              content = parsed?.content ?? processed;
              modelName = parsed?.owner || replyCharName || m.model;
            }
            // 取消得太早/空生成:恢复旧版本,绝不把 content 落成空串 ——
            // MessageBubble 的操作栏依赖非空内容,留空后无法复制/编辑/滑卡。
            const previous = m.variants?.[m.variantIndex ?? 0] ?? asmMsg.content ?? "";
            if (!content) {
              return {
                ...m,
                content: previous,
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
      // T-026:取消路径与正常完成共用同一份收尾(落盘半截正文)
      setActiveGeneration({ convId: conv.id, msgId, finish });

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
            onToken: (d) => {
              acc += d; // finish() 用完整 acc 落盘(variants/插件后处理)
              addTavernStreamDelta(msgId, { content: d });
            },
            onReasoning: () => {
              /* swipe 版本不保留 reasoning 差异 */
            },
            onDone: (cache) => {
              if (cache && cache.hit + cache.miss > 0) {
                useCacheStatsStore.getState().recordCache(model.name, cache.hit, cache.miss);
              }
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
  };
}
