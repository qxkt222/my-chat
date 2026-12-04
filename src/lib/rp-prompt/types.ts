// lib/rp-prompt/types.ts — 角色扮演提示词组装用到的公开类型

import type { CharacterCard, CharacterBook, Persona, PromptPreset, Message } from "@/types";

export interface RpContext {
  card: CharacterCard;
  persona?: Persona | null | undefined;
  /** 提示词模板来源，两种形态：
   *   · PromptPreset      —— 单套预设（角色卡绑定的那一套，回退用）
   *   · PromptPreset[]    —— **全局条目名册**（2026-09-25 起的主路径）：
   *                          取其所有 enabled===true 的条目按 order 拼起来；
   *                          一条都没启用时返回空串，于是自动回退到下面的单套形态。
   *  单个对象会被当成「只有这一条且已启用」，便于旧调用点与单测不改。 */
  preset?: PromptPreset | PromptPreset[] | null | undefined;
  /** 会话原有 system_prompt(技能/会话自定义) */
  baseSystemPrompt?: string | undefined;
  /** 全局世界书 + 角色内嵌书 + Persona 绑定的世界书(已合并) */
  lorebooks: CharacterBook[];
  /** 最近消息(世界书关键词扫描源)+ 当前输入 */
  recentMessages: Pick<Message, "role" | "content">[];
  currentInput: string;
  /** 对话摘要(酒馆 Summarize:注入以保记忆) */
  summary?: string | undefined;
  /** 定时世界书状态(酒馆 Timed WI:sticky 常驻 + cooldown 冷却) */
  timed?: TimedLoreState | undefined;
}

/** 定时世界书状态(酒馆 Timed WI):sticky 内容常驻 + cooldown 剩余轮数 */
export interface TimedLoreState {
  stickyContents: string[];
  cooldownLeft: Record<string, number>;
}

/** collectLorebookText 的返回(含命中追踪,供调用方更新 timed 状态) */
export interface LoreCollectResult {
  text: string;
  /** 本轮命中且带 sticky 的条目内容(加入常驻列表) */
  stickyHits: string[];
  /** 本轮命中且带 cooldown 的条目内容 → 冷却轮数 */
  cooldownHits: Record<string, number>;
}
