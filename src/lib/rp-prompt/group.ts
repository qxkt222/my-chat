// lib/rp-prompt/group.ts — 群聊多角色提示词组装

import type { CharacterCard, CharacterBook, Persona, Message } from "@/types";
import { collectLorebookTextWithTimed } from "./lorebook";
import { swapVars } from "./internal";
import type { TimedLoreState, LoreCollectResult } from "./types";

/**
 * 群聊多角色三段式拆分(缓存友好):角色定义(名/描述/性格/场景,不含内嵌书)进 stableSystem,
 * 全局+启用独立+各角色内嵌书合并进 lorebook 尾部,摘要尾部。
 */
export function buildGroupSystemParts(ctx: {
  cards: CharacterCard[];
  persona?: Persona | null | undefined;
  personaName?: string | undefined;
  lorebooks: CharacterBook[];
  recentMessages: Pick<Message, "role" | "content">[];
  currentInput: string;
  summary?: string | undefined;
  timed?: TimedLoreState | undefined;
  /** 群聊队列:这轮轮到谁发言(角色名),提示 AI 不要抢话 */
  queueCharName?: string | undefined;
}): { stableSystem: string; lorebook: string; summary: string; timedResult: LoreCollectResult } {
  const { cards, persona, personaName, lorebooks, recentMessages, currentInput, summary } = ctx;
  const user = personaName || persona?.name || "User";

  // roleDefs 只含稳定字段;各角色内嵌书(随对话变)合并进 lorebook 尾部
  const roleDefs = cards
    .map((c) =>
      [`### ${c.name}`, `描述: ${c.description}`, `性格: ${c.personality}`, `场景: ${c.scenario}`]
        .filter(Boolean)
        .join("\n")
    )
    .join("\n\n");

  const ownBooks = cards.map((c) => c.character_book).filter((b): b is CharacterBook => !!b);
  const loreResult = collectLorebookTextWithTimed(
    [...lorebooks, ...ownBooks],
    recentMessages,
    currentInput,
    ctx.timed
  );
  const lorebook = loreResult.text;
  const personaBlock = persona?.description
    ? `【我的身份】\nYou are ${persona.name}. ${persona.description}`
    : "";

  const stable = [
    "这是群聊角色扮演场景。以下是所有在场角色:",
    "",
    roleDefs,
    "",
    personaBlock,
    "",
    "规则:",
    "1. 每次回复由【一个】角色发出,保持该角色的身份与口吻。",
    "2. 回复必须以 `【角色名】` 开头(角色名取自上面的角色列表),然后才是内容。",
    "3. 必要时可描写动作/神态,但不要替其他角色或 {{user}} 说话。",
    `4. 你是 ${user} 的对话对象。`,
    ...(ctx.queueCharName ? [`5. 这一轮轮到 ${ctx.queueCharName} 发言,其他角色不要抢话。`] : []),
  ]
    .filter(Boolean)
    .join("\n");

  return {
    stableSystem: swapVars(stable, { user, char: cards[0]?.name || "角色" }),
    lorebook,
    summary: summary?.trim() || "",
    timedResult: loreResult,
  };
}

/**
 * 群聊多角色 systemPrompt(酒馆群聊;向后兼容单字符串,三段拼回)。
 */
export function buildGroupSystemPrompt(ctx: Parameters<typeof buildGroupSystemParts>[0]): string {
  const { stableSystem, lorebook, summary } = buildGroupSystemParts(ctx);
  let rp = stableSystem;
  if (lorebook) {
    // T-114:collectLorebookTextWithTimed 产出的文本**已经自带**
    // `【世界书 / 世界观设定】` 标题;群聊这里再包一层会出现双层标题。
    // 已有头则直接拼,只有无头文本(如外部直接传入)才补标题。
    const hasHeader = lorebook.startsWith("【世界书") || lorebook.startsWith("【世界观设定】");
    rp = hasHeader ? `${rp}\n\n${lorebook}` : `${rp}\n\n【世界观设定】\n${lorebook}`;
  }
  if (summary) rp = `${rp}\n\n【对话摘要】\n${summary}`;
  return rp;
}
