// stores/tavern/send.ts — 单聊发送与取消（从 useTavernStore.ts 拆出）
import type { Message } from "@/types";
import { cancelChat, logDiag, streamChat } from "@/lib/tauri";
import { useCharacterStore } from "../useCharacterStore";
import { useSettingsStore } from "../useSettingsStore";
import { useCacheStatsStore } from "../useCacheStatsStore";
import { buildRpSystemParts, injectAuthorNote } from "@/lib/rp-prompt";
import { budgetFor } from "@/lib/context-budget";
import { maybeWarnBudget } from "@/lib/budget-warning";
import { prepareOutgoingMessages } from "@/lib/outgoing-regex";
import { toModelConfig } from "@/lib/model-config";
import { showToast } from "@/components/ui/Toast";
import { pluginAPI } from "@/plugin/PluginHost";
import { AUTOSWIPE_MIN_LEN } from "./constants";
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

export function createTavernSendActions(
  set: TavernSet,
  get: TavernGet
): Pick<TavernState, "sendMessage" | "cancelGeneration"> {
  return {
    sendMessage: async (content) => {
      const conv = get().getActive();
      if (!conv || get().isStreaming || !content.trim()) return;
      // 群聊分叉:群聊走 sendGroupMessage(手动/自动两种模式)
      if (conv.groupCharIds && conv.groupCharIds.length >= 2) {
        return get().sendGroupMessage(content);
      }
      const charStore = useCharacterStore.getState();
      const card = charStore.characters.find((c) => c.id === conv.character_id);
      if (!card) return;
      const settingsStore = useSettingsStore.getState();
      const model = get().resolveModel(conv);
      if (!model) {
        // 无模型时静默退出 → 明确提示(此前用户发消息没反应,且不知原因)
        showToast("error", "未配置模型:请在设置 → 模型 中添加模型,或在会话顶栏选择。");
        return;
      }

      const persona =
        charStore.personas.find((p) => p.id === conv.persona_id) ||
        charStore.getActivePersona() ||
        null;

      // RP system_prompt:角色卡 + Persona + 预设 + 世界书(复用 rp-prompt 组装)
      // 世界书合并(酒馆四类来源):主(恒) + 全局启用的独立书 + 角色内嵌 + Persona 多选 + 会话绑定
      const books = collectLorebooks({
        globalLorebook: charStore.globalLorebook,
        card,
        enabledIds: charStore.enabledLorebookIds,
        personaIds: persona?.lorebookIds || [],
        convIds: conv.lorebookIds || [],
        byId: charStore.lorebooks,
      });
      // 三段式(DeepSeek 缓存核心):stableSystem 前缀恒定,世界书/摘要尾部可变
      const parts = buildRpSystemParts({
        card,
        persona,
        preset: charStore.presets,
        lorebooks: books,
        recentMessages: conv.messages,
        currentInput: content,
        summary: conv.summary,
        timed: conv.timedLore,
      });
      // 定时世界书:更新会话 sticky/cooldown 状态(不落盘,下次 saveConv 带出)
      const timedLore = mergeTimedLore(conv.timedLore, parts.timedResult);

      // 采样器回退链细节见 ./tavern/assembly.ts（会话预设 → 模型参数 → 全局默认 → 不发送）
      const sampler = settingsStore.samplerPresets.find((p) => p.id === conv.samplerPresetId);
      const pick = makeSamplerPicker(sampler, model.parameters, settingsStore.defaultParameters);

      // API messages 三段式:system(stable) 前缀 + 历史 + 世界书/摘要尾部 + user 最后
      // （顺序细节抽到 ./tavern/assembly.ts，那边有钉住顺序的回归测试守着）
      const apiMessages = assembleApiMessages({
        stableSystem: parts.stableSystem,
        // 钉住区(40):关键承诺/伏笔/人物关系钉入稳定前缀区(缓存友好,永远在场)
        pinned: conv.pinned,
        history: conv.messages,
        lorebook: parts.lorebook,
        summary: parts.summary,
        // 数据银行/聊天附件(酒馆 Data Bank):注入可变尾部,缓存友好
        attachmentBlock: buildAttachmentBlock(conv),
        userContent: content,
      });
      // 双记忆槽(26)+ 作者注四维(酒馆 note:depth/position/role)——按配置注入;
      // position="in_chat" 在历史第 N 条后插入,role 决定消息角色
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
      // V3 扩展:深度提示词(对话到第 depth 条消息时注入;注入点固定文本恒定 → 缓存友好)
      if (parts.depthPrompt && conv.messages.length >= parts.depthPrompt.depth) {
        const at = Math.min(1 + parts.depthPrompt.depth, apiMessages.length);
        apiMessages.splice(at, 0, {
          role: "system",
          content: `【深度提示词】\n${parts.depthPrompt.prompt}`,
        });
      }

      // 新建 user + assistant 占位
      const userMsg: Message = { id: uuid(), role: "user", content, timestamp: nowISO() };
      const asmMsg: Message = {
        id: uuid(),
        role: "assistant",
        content: "",
        timestamp: nowISO(),
        model: card.name,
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
            // Swipe:首次生成的最终内容存进 variants[0](可左右切换/生成新版本)
            // 响应后处理钩子(插件 afterResponse):落盘前应用
            const content = pluginAPI.executeAfterResponse(m.content || "");
            return {
              ...m,
              // variants 与 content 同步(T-025):插件后处理改写的正文也要落进 content,
              // 否则界面(variants)与发送上下文(content)再次分叉
              content,
              error: errText || m.error,
              variants: m.variants || [content],
              variantIndex: m.variantIndex ?? 0,
            };
          });
          const final = { ...cur, messages: msgs, updated_at: nowISO() };
          await get().saveConv(final);
        }
        set({ isStreaming: false, activeRequestId: null });
      };
      // T-026:取消路径与正常完成共用同一份收尾(落盘已生成正文/思考)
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
            // 停止字符串(酒馆 Stopping Strings):全局配置,非空才发送
            stopping_strings:
              settingsStore.stoppingStrings.length > 0 ? settingsStore.stoppingStrings : null,
          },
          requestId,
          {
            onToken: (delta) => {
              // 只进待写缓冲,rAF 帧内一次 set(审计 SRC-03)
              addTavernStreamDelta(asmMsg.id, { content: delta });
            },
            onReasoning: (d) => {
              addTavernStreamDelta(asmMsg.id, { reasoning: d });
            },
            onDone: (cache) => {
              // DeepSeek 缓存诊断:记录命中率(验证三段式优化)
              if (cache && cache.hit + cache.miss > 0) {
                useCacheStatsStore.getState().recordCache(model.name, cache.hit, cache.miss);
              }
              void finish().then(() => {
                // 自动翻译:开启时对刚完成的 AI 回复自动出译文
                if (get().autoTranslate) {
                  void get().translateMessage(conv.id, asmMsg.id);
                }
                // 自动摘要(酒馆 Summarize):历史超阈值自动总结
                if (get().autoSummarize) {
                  void get().summarizeIfNeeded(conv.id);
                }
                // 自动滑卡(酒馆 Auto-Swipe):回复太短 → 自动重放生成新版本
                if (get().autoSwipe) {
                  const cur = get().conversations.find((c) => c.id === conv.id);
                  const m = cur?.messages.find((x) => x.id === asmMsg.id);
                  if (m && m.content && !m.error && m.content.trim().length < AUTOSWIPE_MIN_LEN) {
                    void get().swipeGenerate(asmMsg.id);
                  }
                }
              });
            },
            onError: (e) => {
              logDiag(`Tavern chat error: ${String(e)}`);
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
      if (!isStreaming) return;
      if (activeRequestId) {
        // 先发取消请求。cancelChat 会保留 handler 一个短窗口,让 Rust 取消路径
        // 补发的 done 仍能到达 onDone(T-026);这里不依赖那次 done。
        cancelChat(activeRequestId);
      }
      // 合帧补偿:先把已生成但未刷新的 token 应用到 store,收尾才能读到
      flushTavernStreams();
      const gen = getActiveGeneration();
      if (gen) {
        // 与正常完成共用同一份 finish:flush → 已生成正文/思考写回消息 → saveConv。
        // 磁盘上不再是空 content;内容为空时 finish 会恢复旧版本(variants)。
        void gen.finish().catch((e: unknown) => {
          logDiag(`Tavern cancel persist error (${gen.convId}): ${String(e)}`);
        });
      } else {
        set({ isStreaming: false, activeRequestId: null });
      }
    },
  };
}
