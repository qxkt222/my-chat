// stores/useChatStore/build-messages.ts — 发送前消息组装（从 useChatStore.ts 拆出）
//
// 三段式组装：stableSystem 前缀 + 历史 + 世界书/摘要/知识库等可变尾部 + 当前输入。
// 纯组装，不碰 store 写入；角色数据从 useCharacterStore 读取（与拆分前同一调用点）。
import type { Conversation, Message } from "@/types";
import { buildRpSystemParts } from "@/lib/rp-prompt";
import { useCharacterStore } from "../useCharacterStore";
import { assembleRpMessages } from "../chat/rp-messages";
import { collectLorebooks } from "../tavern/assembly";

export function buildChatMessages(args: {
  conv: Conversation | undefined;
  systemPrompt: string | undefined;
  processedContent: string;
  knowledgeContext: string | undefined;
  skipUserAppend: boolean | undefined;
}): Pick<Message, "role" | "content">[] {
  const { conv, systemPrompt, processedContent, knowledgeContext, skipUserAppend } = args;
  const messages: Pick<Message, "role" | "content">[] = [];

  // RP 会话(带角色卡):三段式组装(DeepSeek 缓存优化核心——stableSystem 前缀恒定,
  // 世界书/摘要尾部可变,只尾部变 → 前缀持续命中)
  if (conv?.character_id) {
    const charStore = useCharacterStore.getState();
    const card = charStore.characters.find((c) => c.id === conv.character_id);
    if (card) {
      const persona =
        charStore.personas.find((p) => p.id === conv.persona_id) ||
        charStore.getActivePersona() ||
        null;
      // 世界书四源合并复用酒馆那份实现（同一套优先级，不再各写一遍）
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
        baseSystemPrompt: systemPrompt,
        lorebooks: books,
        recentMessages: conv.messages,
        currentInput: processedContent,
        summary: conv.summary,
      });
      // 三段式组装（含深度提示词注入位置）抽到 ./chat/rp-messages.ts，那边有测试守着
      messages.push(
        ...assembleRpMessages({
          stableSystem: parts.stableSystem,
          history: conv.messages,
          lorebook: parts.lorebook,
          summary: parts.summary,
          depthPrompt: parts.depthPrompt,
        })
      );
    } else {
      // 角色卡被删,回退普通逻辑
      if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
      for (const m of conv.messages) {
        if (m.role !== "system") messages.push({ role: m.role, content: m.content });
      }
    }
  } else {
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }
    for (const m of conv?.messages || []) {
      if (m.role !== "system") {
        messages.push({ role: m.role, content: m.content });
      }
    }
  }

  // 当前轮用户输入：必须在历史之后、变量尾段（知识库/摘要）之前。
  // 之前这里漏掉了这一条 —— messages 只从 conv.messages（旧历史）组装，
  // 导致工作模式每轮发给模型的内容里没有用户刚输入的那句话。
  // 用 processedContent（插件 beforeSend 之后），不是原始 content。
  // skipUserAppend（重新生成）：历史末尾已经有这条 user 消息，不能再追加。
  if (!skipUserAppend) {
    messages.push({ role: "user", content: processedContent });
  }

  // Knowledge context goes LAST (variable tail, does not invalidate the prefix)
  if (knowledgeContext) {
    messages.push({ role: "system", content: `Reference Knowledge:\n${knowledgeContext}` });
  }

  // 记忆卡(工作模式自动记忆):自动摘要注入消息尾部(变量尾,不动 stableSystem 前缀
  // → 缓存友好)。RP 会话的摘要已在三段式内注入,这里只处理普通会话。
  if (!conv?.character_id && conv?.summary) {
    messages.push({ role: "system", content: `【对话摘要】\n${conv.summary}` });
  }

  return messages;
}
