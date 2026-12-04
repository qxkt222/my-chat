// stores/tavern/group-replay.ts — 群聊重试/继续的上下文组装（从 useTavernStore.ts 拆出）
import type { CharacterCard, Message, TavernConversation } from "@/types";
import { buildGroupSystemParts, type TimedLoreState } from "@/lib/rp-prompt";
import { useCharacterStore } from "../useCharacterStore";
import { collectLorebooks } from "./assembly";
import { mergeTimedLore } from "./prompt";

/**
 * 群聊重试/继续的上下文组装(T-024)。
 *
 * 群聊里点重试/继续此前固定取 conv.character_id 的单卡 + buildRpSystemParts,
 * 结果 prompt 里没有其他在场角色,上下文与发言角色都是错的。这里与
 * sendGroupMessage 的群聊分支对齐:所有在场角色由 buildGroupSystemParts 汇总,
 * 发言者手动模式取 activeCharId、自动模式取说话队列队首。单聊不走这里,
 * 仍保留各自的单角色链路。
 */
export function buildGroupReplayParts(args: {
  conv: TavernConversation;
  cards: CharacterCard[];
  history: Message[];
  currentInput: string;
}): {
  stableSystem: string;
  lorebook: string;
  summary: string;
  replyCharName: string;
  timedLore: TimedLoreState;
} {
  const charStore = useCharacterStore.getState();
  const persona =
    charStore.personas.find((p) => p.id === args.conv.persona_id) ||
    charStore.getActivePersona() ||
    null;
  // 与 sendGroupMessage 的群聊分支一致:角色级世界书合并;各卡内嵌书由
  // buildGroupSystemParts 自己收集,这里不重复塞单卡内嵌书
  const books = collectLorebooks({
    globalLorebook: charStore.globalLorebook,
    card: {
      character_book: undefined,
      lorebookIds: args.cards.flatMap((c) => c.lorebookIds || []),
    },
    enabledIds: charStore.enabledLorebookIds,
    personaIds: persona?.lorebookIds || [],
    convIds: args.conv.lorebookIds || [],
    byId: charStore.lorebooks,
  });
  const auto = args.conv.autoRespond === true;
  const queueIdx = args.conv.queueIndex ?? 0;
  const queueChar = args.cards[queueIdx % args.cards.length];
  const activeCard = args.cards.find((c) => c.id === args.conv.activeCharId) || args.cards[0];
  const speaker = auto ? queueChar : activeCard;
  const parts = buildGroupSystemParts({
    cards: args.cards,
    persona,
    personaName: persona?.name,
    lorebooks: books,
    recentMessages: args.history,
    currentInput: args.currentInput,
    summary: args.conv.summary,
    timed: args.conv.timedLore,
    queueCharName: speaker?.name,
  });
  return {
    stableSystem: parts.stableSystem,
    lorebook: parts.lorebook,
    summary: parts.summary,
    replyCharName: speaker?.name || "",
    timedLore: mergeTimedLore(args.conv.timedLore, parts.timedResult),
  };
}
