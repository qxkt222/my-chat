// stores/useChatStore/send.ts — 发送一轮消息（从 useChatStore.ts 拆出）
//
// 消息组装在 ./build-messages.ts；流式合帧/收尾等待器在 ./stream-runtime.ts。
import type { ChatRequest, Message, ModelConfig } from "@/types";
import { classifyError, logDiag, streamChat } from "@/lib/tauri";
import { budgetFor } from "@/lib/context-budget";
import { prepareOutgoingMessages } from "@/lib/outgoing-regex";
import { toModelConfig } from "@/lib/model-config";
import { maybeWarnBudget } from "@/lib/budget-warning";
import { showToast } from "@/components/ui/Toast";
import { t } from "@/lib/i18n";
import { useConversationStore } from "../useConversationStore";
import { useSettingsStore } from "../useSettingsStore";
import { useAdapterStore } from "../useAdapterStore";
import { useCacheStatsStore } from "../useCacheStatsStore";
import { pluginAPI } from "@/plugin/PluginHost";
import { msgId, nowISO } from "../chat/utils";
import { buildChatMessages } from "./build-messages";
import {
  addChatStreamDelta,
  flushPendingStreams,
  registerStreamSettler,
  settleStream,
} from "./stream-runtime";
import type { ChatGet, ChatSet, ChatState } from "./types";

export function createChatSendActions(set: ChatSet, get: ChatGet): Pick<ChatState, "sendMessage"> {
  return {
    sendMessage: async (content, models, systemPrompt, knowledgeContext, opts) => {
      const convStore = useConversationStore.getState();
      const settingsStore = useSettingsStore.getState();
      // T-034: 调用方可钉死目标会话（ChatInput 在预处理开始时就传入）。
      // 缺省仍取「当前」activeId，保持旧调用方行为不变。
      let convId = opts?.convId ?? convStore.activeId;

      // T-019: 压缩上下文期间该会话禁止发送——压缩完成后会以摘要替换历史，
      // 期间发出的回合会被一并清掉；直接拒绝并提示，而不是静默排队。
      if (convId && get().compressingConvIds.includes(convId)) {
        showToast("info", t("chat.compressing"));
        return "";
      }

      if (!convId) {
        const conv = await convStore.create();
        convId = conv.id;
      }

      // Run plugin hooks: beforeSend
      const processedContent = pluginAPI.executeBeforeSend(content);

      const userMsg: Message = {
        id: msgId(),
        role: "user",
        content: processedContent,
        timestamp: nowISO(),
      };

      // Build messages array with cache-friendly ordering (DeepSeek prompt cache):
      // stable prefix first (system prompt + history), variable tail last
      // (new user message + knowledge context). Keeping the knowledge context at
      // the END means only the tail changes between turns → prefix stays cached.
      // T-034: 组装历史必须用「钉住的会话」，不能用 getActive()——预处理期间
      // 用户切走后 activeId 已指向别的会话，历史会拼错。
      const liveConvStore = useConversationStore.getState();
      const conv = opts?.convId
        ? (liveConvStore.allConversations.find((c) => c.id === convId) ??
          liveConvStore.conversations.find((c) => c.id === convId))
        : liveConvStore.getActive();
      const messages = buildChatMessages({
        conv,
        systemPrompt,
        processedContent,
        knowledgeContext,
        skipUserAppend: opts?.skipUserAppend,
      });

      // One assistant placeholder + one stream per model (一问多答, Cherry-style)
      const streams: {
        requestId: string;
        msgId: string;
        modelName: string;
        modelConfig: ModelConfig;
      }[] = [];
      const assistantMsgs: Message[] = [];
      for (const m of models) {
        const assistantMsg: Message = {
          id: msgId(),
          role: "assistant",
          content: "",
          timestamp: nowISO(),
          model: m.model || m.name,
        };
        assistantMsgs.push(assistantMsg);
        streams.push({
          requestId: msgId(),
          msgId: assistantMsg.id,
          modelName: m.name,
          modelConfig: m as ModelConfig,
        });
      }

      // P1 热路径批量化：用户消息 + N 条 assistant 占位一次 IPC 写库
      // （原实现 2+2N 次 dbAddMsg/dbCreateConv 往返 → 1 次 batch_add_messages）
      // skipUserAppend(重新生成)：user 消息已在历史中，只追加 assistant 占位
      await convStore.addMessagesBatch(
        convId,
        opts?.skipUserAppend ? assistantMsgs : [userMsg, ...assistantMsgs]
      );

      set((s) => ({
        isStreaming: true,
        activeStreams: [...s.activeStreams, ...streams.map((x) => x.requestId)],
        streamingContent: {
          ...s.streamingContent,
          ...Object.fromEntries(streams.map((x) => [x.requestId, ""])),
        },
        streamingReasoning: {
          ...s.streamingReasoning,
          ...Object.fromEntries(streams.map((x) => [x.requestId, ""])),
        },
        streamErrors: {
          ...s.streamErrors,
          ...Object.fromEntries(streams.map((x) => [x.requestId, ""])),
        },
        streamErrorKinds: {
          ...s.streamErrorKinds,
          ...Object.fromEntries(streams.map((x) => [x.requestId, ""])),
        },
        streamMsgMap: {
          ...s.streamMsgMap,
          ...Object.fromEntries(
            streams.map((x) => [x.msgId, { requestId: x.requestId, convId: convId as string }])
          ),
        },
      }));

      // T-021: 每条流注册一个收尾等待器 —— finish() 在最终正文写入会话 store
      // 之后才 resolve 它；sendMessage 等全部收尾完成再返回，prompt 链因此不会
      // 在「正文还没落库」时读到空占位。
      const completions = streams.map(
        ({ requestId }) =>
          new Promise<string>((resolve) => {
            registerStreamSettler(requestId, resolve);
          })
      );

      // Run all streams concurrently
      await Promise.all(
        streams.map(({ requestId, msgId: asmId, modelName, modelConfig }) => {
          // F2 per-model 参数：模型自带参数优先，无则回退全局默认
          const temperature =
            modelConfig.parameters?.temperature ??
            settingsStore.defaultParameters.temperature ??
            0.7;
          const maxTokens =
            modelConfig.parameters?.max_tokens ??
            settingsStore.defaultParameters.max_tokens ??
            null;

          // 发送前准备(三条链路共用):预算收缩(自动模式,历史超限整段替换为摘要,
          // 保三段式前缀稳定) → 出站正则清理(placement=2,只作用于待发副本)。
          // 手动模式只统计不砍。
          const settings = useSettingsStore.getState();
          const shrunk = prepareOutgoingMessages(messages, {
            budget: budgetFor(modelConfig, settings.budgetConfig),
            mode: settings.budgetConfig.mode,
            summary: conv?.summary,
            regexRules: settings.regexRules,
          });
          // 接近/超出预算时主动提醒(只弹 Toast,不影响发送)
          maybeWarnBudget(convId, shrunk.total, shrunk.budget);
          const finalMessages = shrunk.messages;
          const request: ChatRequest = {
            model_config: toModelConfig(modelConfig),
            messages: finalMessages,
            temperature,
            max_tokens: maxTokens,
            // 采样器(酒馆 API 响应配置):模型参数优先,回退全局默认
            top_p: modelConfig.parameters?.top_p ?? settingsStore.defaultParameters.top_p ?? null,
            top_k: modelConfig.parameters?.top_k ?? settingsStore.defaultParameters.top_k ?? null,
            repetition_penalty:
              modelConfig.parameters?.repetition_penalty ??
              settingsStore.defaultParameters.repetition_penalty ??
              null,
            frequency_penalty:
              modelConfig.parameters?.frequency_penalty ??
              settingsStore.defaultParameters.frequency_penalty ??
              null,
            presence_penalty:
              modelConfig.parameters?.presence_penalty ??
              settingsStore.defaultParameters.presence_penalty ??
              null,
            min_p: modelConfig.parameters?.min_p ?? settingsStore.defaultParameters.min_p ?? null,
            mirostat:
              modelConfig.parameters?.mirostat ?? settingsStore.defaultParameters.mirostat ?? null,
            mirostat_tau:
              modelConfig.parameters?.mirostat_tau ??
              settingsStore.defaultParameters.mirostat_tau ??
              null,
            mirostat_eta:
              modelConfig.parameters?.mirostat_eta ??
              settingsStore.defaultParameters.mirostat_eta ??
              null,
            dry_multiplier:
              modelConfig.parameters?.dry_multiplier ??
              settingsStore.defaultParameters.dry_multiplier ??
              null,
            dry_base:
              modelConfig.parameters?.dry_base ?? settingsStore.defaultParameters.dry_base ?? null,
            dry_allowed_length:
              modelConfig.parameters?.dry_allowed_length ??
              settingsStore.defaultParameters.dry_allowed_length ??
              null,
            dry_penalty_last_n:
              modelConfig.parameters?.dry_penalty_last_n ??
              settingsStore.defaultParameters.dry_penalty_last_n ??
              null,
            system_prompt: systemPrompt,
            knowledge_context: knowledgeContext,
            thinking_enabled: settingsStore.thinkingEnabled,
            reasoning_effort: settingsStore.reasoningEffort,
            // 停止字符串(酒馆 Stopping Strings):全局配置,非空才发送
            stopping_strings:
              settingsStore.stoppingStrings.length > 0 ? settingsStore.stoppingStrings : null,
            // Attach the active custom API template (adapter subsystem) if one is selected
            template: useAdapterStore.getState().getActive() || undefined,
          };

          // P1-1: 流式期间不调 updateMessage（不重写 conversations 数组、不落盘），
          // 气泡直接读 streamingContent；仅完成/取消时一次性落盘。
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            // 合帧补偿:先 flush 挂起帧,再读最终值(否则最后一批 token 丢失)
            flushPendingStreams();
            // Capture final values BEFORE removing them from the maps —
            // the final flush below would otherwise read undefined.
            const finalContent = get().streamingContent[requestId] || "";
            const finalReasoning = get().streamingReasoning[requestId] || "";
            const finalError = get().streamErrors[requestId] || "";
            const finalErrorKind = get().streamErrorKinds[requestId] || "";
            const entry = get().streamMsgMap[asmId];

            // T-021: 先把最终正文落库，再从流式状态移除 —— 顺序反过来时，
            // 「清空流式覆盖」与「updateMessage 的 set」之间气泡会闪成空占位，
            // 且 sendMessage 会在正文可读之前 resolve。
            const persist = (async (): Promise<string> => {
              if (!entry) return "";
              let out = "";
              if (finalContent) {
                // 响应后处理钩子(插件 afterResponse):落盘前应用
                const processed = pluginAPI.executeAfterResponse(finalContent);
                out = processed;
                await convStore.updateMessage(entry.convId, asmId, processed);
              }
              if (finalReasoning)
                await convStore.updateMessageReasoning(entry.convId, asmId, finalReasoning);
              // F4 + 错误命名化: 分类与内容分离落盘——失败不污染消息正文
              if (finalError)
                await convStore.updateMessageError(entry.convId, asmId, finalError, finalErrorKind);
              return out;
            })();

            const cleanup = () => {
              set((s) => {
                const activeStreams = s.activeStreams.filter((id) => id !== requestId);
                const streamingContent = { ...s.streamingContent };
                delete streamingContent[requestId];
                const streamingReasoning = { ...s.streamingReasoning };
                delete streamingReasoning[requestId];
                const streamErrors = { ...s.streamErrors };
                delete streamErrors[requestId];
                const streamErrorKinds = { ...s.streamErrorKinds };
                delete streamErrorKinds[requestId];
                const streamMsgMap = { ...s.streamMsgMap };
                delete streamMsgMap[asmId];
                return {
                  activeStreams,
                  streamingContent,
                  streamingReasoning,
                  streamErrors,
                  streamErrorKinds,
                  streamMsgMap,
                  isStreaming: activeStreams.length > 0,
                };
              });
            };

            // 落库成功/失败都要清理流式状态并放行等待者（不能把 UI 卡在流式中）
            void persist.then(
              (text) => {
                cleanup();
                settleStream(requestId, text);
              },
              () => {
                cleanup();
                settleStream(requestId, "");
              }
            );
          };

          return streamChat(request, requestId, {
            // 流式 token 合帧(rAF):每个 token 直接 set 会在高 token 速率下触发
            // 每帧多次重渲染(React 18 自动批处理跨异步边界有限)。合帧后每帧最多
            // 一次 set → 流式渲染节奏与屏幕刷新对齐,CPU 峰值下降。
            onToken: (delta) => {
              addChatStreamDelta(requestId, { content: delta });
            },
            onReasoning: (delta) => {
              // 与 onToken 同一 rAF 合帧(思考 token 与正文 token 交错到达,合并刷新)
              addChatStreamDelta(requestId, { reasoning: delta });
            },
            onDone: (cache) => {
              // DeepSeek 缓存命中率:全部记录进诊断面板(设置→缓存);
              // toast 只在命中率偏低(<50%)时提示——高命中是常态,每条都弹是噪音
              if (cache && cache.hit + cache.miss > 0) {
                const pct = Math.round((cache.hit / (cache.hit + cache.miss)) * 100);
                useCacheStatsStore.getState().recordCache(modelConfig.name, cache.hit, cache.miss);
                if (pct < 50) {
                  showToast(
                    "info",
                    t("chat.cacheHit", { pct, hit: cache.hit, total: cache.hit + cache.miss })
                  );
                }
              }
              finish();
            },
            onError: (err) => {
              logDiag(`Chat error (${modelName}): ${String(err)}`);
              const raw = typeof err === "string" ? err : String(err ?? "");
              const classified = classifyError(raw);
              const short = (raw || t("chat.unknownError")).slice(0, 300);
              // F4 + 错误命名化: 分类结果写进 streamErrors（差异化横幅渲染），不拼进正文
              set((s) => ({
                streamErrors: { ...s.streamErrors, [requestId]: short },
                streamErrorKinds: { ...s.streamErrorKinds, [requestId]: classified.kind },
              }));
              finish();
              showToast("error", t("chat.requestFailedToast", { name: modelName }));
            },
          });
        })
      );

      // T-021: 等到所有流把最终正文写进会话 store 才算完成。
      const finalTexts = await Promise.all(completions);
      // 多模型对比没有唯一正文：取最后一个有内容的流（prompt 链只发单模型）。
      const finalText = [...finalTexts].reverse().find((text) => text) ?? "";

      // 记忆卡(工作模式自动记忆):回合完成,检查是否需要自动摘要(记账式阈值,只跑一次)。
      // 临时会话(免记忆)不触发。
      if (!get().workTempMode) {
        void get().summarizeIfNeeded(convId);
      }
      return finalText;
    },
  };
}
