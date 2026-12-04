// lib/rp-prompt/build.ts — 单角色三段式提示词组装

import { assembleRoster } from "../preset-roster";
import { collectLorebookTextWithTimed } from "./lorebook";
import { swapVars } from "./internal";
import type { LoreCollectResult, RpContext } from "./types";

/**
 * 三段式拆分(DeepSeek 缓存优化核心):
 *  - stableSystem:模板({{lorebook}}/{{summary}} 先置空)+ persona + post_history + baseSystemPrompt —— 完全稳定
 *  - lorebook:世界书命中(可变尾部)
 *  - summary:对话摘要(可变尾部)
 * 发送链路把三段拼成 messages:system(stable) 在前、lorebook/summary 尾部、user 最后,
 * 保证「前缀恒定、只尾部变」→ 长对话 DeepSeek 前缀缓存持续命中(80-90%+)。
 */
export function buildRpSystemParts(ctx: RpContext): {
  stableSystem: string;
  lorebook: string;
  summary: string;
  /** V3 扩展:深度提示词(对话到第 depth 条消息时注入;未到深度/未配置时为 undefined) */
  depthPrompt?: { depth: number; prompt: string } | undefined;
  /** 定时世界书追踪(sticky 命中/cooldown 命中),供调用方持久化到会话 */
  timedResult: LoreCollectResult;
} {
  const {
    card,
    persona,
    preset,
    baseSystemPrompt,
    lorebooks,
    recentMessages,
    currentInput,
    timed,
  } = ctx;

  const user = persona?.name || "User";
  const char = card.name || "Character";
  const personaBlock =
    persona && persona.description
      ? `【我的身份】\nYou are ${persona.name}. ${persona.description}`
      : "";

  const vars: Record<string, string> = {
    char,
    user,
    description: card.description,
    personality: card.personality,
    scenario: card.scenario,
    mes_example: card.mes_example,
    first_mes: card.first_mes,
    system_prompt: baseSystemPrompt || "",
    persona: personaBlock,
    lorebook: "",
    summary: "",
    time: new Date().toLocaleString("zh-CN"),
  };

  let template = "";
  if (card.system_prompt?.trim()) {
    // 角色卡自己的提示词恒定最高优先 —— 「角色只管自己的提示词与世界书」
    // （开发者 2026-09-25 确认的设计边界）
    template = card.system_prompt;
  } else {
    // 名册路径：数组形态 → 取所有已启用条目按 order 拼装（一条都没启用就是空串）
    const rosterText = Array.isArray(preset) ? assembleRoster(preset) : "";
    // 回退路径：单套预设（数组形态下它已被名册取代，不再参与）
    const singleText = Array.isArray(preset) ? "" : (preset?.template ?? "");
    template =
      rosterText.trim() ||
      singleText ||
      "你扮演 {{char}}。{{description}} {{personality}} {{scenario}} 与 {{user}} 对话,保持角色。";
  }

  let stable = swapVars(template, vars);

  // persona 块:模板里有 {{persona}} 就用,否则追加尾部
  if (personaBlock && !/\{\{persona\}\}/.test(template)) {
    stable = `${stable}\n\n${personaBlock}`;
  }

  // post_history_instructions:放在 system 尾部(酒馆习惯),仅角色卡有值时拼
  if (card.post_history_instructions?.trim()) {
    stable = `${stable}\n\n${swapVars(card.post_history_instructions, vars)}`;
  }

  // 合并会话原有 system_prompt(若模板未用 {{system_prompt}} 且内容存在)
  if (baseSystemPrompt?.trim() && !/\{\{system_prompt\}\}/.test(template)) {
    stable = `${stable}\n\n${baseSystemPrompt}`;
  }

  const loreResult = collectLorebookTextWithTimed(lorebooks, recentMessages, currentInput, timed);

  return {
    stableSystem: stable,
    lorebook: loreResult.text,
    summary: ctx.summary?.trim() || "",
    timedResult: loreResult,
    // V3 扩展:深度提示词(对话到第 depth 条消息时注入,文本恒定 → 缓存友好)
    depthPrompt: card.depth_prompt?.prompt?.trim()
      ? {
          depth: Math.max(0, Math.floor(card.depth_prompt.depth)),
          prompt: swapVars(card.depth_prompt.prompt, vars),
        }
      : undefined,
  };
}

/**
 * 组装角色扮演 system_prompt(向后兼容:三段拼成单个字符串)。
 * 优先级:角色自定义 system_prompt > 选中预设模板 > 兜底模板。
 */
export function buildRpSystemPrompt(ctx: RpContext): string {
  const { stableSystem, lorebook, summary, depthPrompt } = buildRpSystemParts(ctx);
  let rp = stableSystem;
  if (depthPrompt) {
    rp = `${rp}\n\n【深度提示词】\n${depthPrompt.prompt}`;
  }
  if (lorebook) {
    rp = `${rp}\n\n${lorebook}`;
  }
  if (summary) {
    rp = `${rp}\n\n【对话摘要】\n${summary}`;
  }
  return rp;
}
