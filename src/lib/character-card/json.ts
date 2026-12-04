// lib/character-card/json.ts — JSON 角色卡(V1/V2/V3)解析

import type { CharacterCard } from "@/types";

import { normalizeLoreEntry } from "./lore-normalize";
import { MAGIC_V2, MAGIC_V3 } from "./shared";

function emptyCard(): Omit<CharacterCard, "id" | "created_at" | "updated_at"> {
  return {
    specVersion: "",
    name: "",
    description: "",
    personality: "",
    scenario: "",
    first_mes: "",
    mes_example: "",
    creator_notes: "",
    system_prompt: "",
    post_history_instructions: "",
    alternate_greetings: [],
    tags: [],
    creator: "",
    character_version: "",
    character_book: undefined,
    extensions: undefined,
    depth_prompt: undefined,
    avatarPath: "",
  };
}

/**
 * T-118:判断根对象是否是**独立世界书**而非角色卡。
 * 独立世界书形如 `{ name?, scan_depth?, entries: [...] }`(或 entries 字典),
 * 根上没有 description/personality/scenario/first_mes 等角色字段。
 * 旧实现会让它落进 V1 分支 → 生成一张空名角色卡并落盘。
 */
function looksLikeLorebookObject(obj: Record<string, unknown>): boolean {
  const entries = obj.entries;
  const hasEntries = Array.isArray(entries) || (!!entries && typeof entries === "object");
  if (!hasEntries) return false;
  const rpFields = ["description", "personality", "scenario", "first_mes", "mes_example"];
  return !rpFields.some((k) => typeof obj[k] === "string" && (obj[k] as string).trim() !== "");
}

/** 从 V2/V3 的 data 或 V1 扁平对象构造统一卡片数据 */
function cardFromData(
  data: Record<string, unknown>
): Omit<CharacterCard, "id" | "created_at" | "updated_at"> {
  const card = emptyCard();
  card.name = String(data.name ?? "");
  card.description = String(data.description ?? "");
  card.personality = String(data.personality ?? "");
  card.scenario = String(data.scenario ?? "");
  card.first_mes = String(data.first_mes ?? "");
  card.mes_example = String(data.mes_example ?? "");
  card.creator_notes = String(data.creator_notes ?? "");
  card.system_prompt = String(data.system_prompt ?? "");
  card.post_history_instructions = String(data.post_history_instructions ?? "");
  card.alternate_greetings = Array.isArray(data.alternate_greetings)
    ? (data.alternate_greetings as unknown[]).map(String)
    : [];
  card.tags = Array.isArray(data.tags) ? (data.tags as unknown[]).map(String) : [];
  card.creator = String(data.creator ?? "");
  card.character_version = String(data.character_version ?? "");
  // 酒馆扩展数据(含 emotions 表情配置)原样保留
  if (data.extensions && typeof data.extensions === "object") {
    card.extensions = data.extensions as Record<string, unknown>;
  }
  // V3 扩展:深度提示词(depth_prompt)——{depth, prompt},对话到第 depth 条消息时注入
  if (data.depth_prompt && typeof data.depth_prompt === "object") {
    const dp = data.depth_prompt as Record<string, unknown>;
    const prompt = dp.prompt ? String(dp.prompt) : "";
    if (prompt.trim()) {
      card.depth_prompt = {
        depth: typeof dp.depth === "number" ? Math.max(0, Math.floor(dp.depth)) : 0,
        prompt,
      };
    }
  }
  if (data.character_book && typeof data.character_book === "object") {
    const cb = data.character_book as Record<string, unknown>;
    const entries = Array.isArray(cb.entries)
      ? (cb.entries as Record<string, unknown>[])
          .filter((e) => e && typeof e === "object")
          .map(normalizeLoreEntry)
          .sort((a, b) => (a.insertion_order ?? 0) - (b.insertion_order ?? 0))
      : [];
    card.character_book = {
      name: cb.name ? String(cb.name) : undefined,
      description: cb.description ? String(cb.description) : undefined,
      scan_depth: typeof cb.scan_depth === "number" ? cb.scan_depth : undefined,
      token_budget: typeof cb.token_budget === "number" ? cb.token_budget : undefined,
      entries,
    };
  }
  return card;
}

/** 解析 JSON 文本为卡片数据(不抛错,失败返回 null) */
export function parseCharacterJson(
  json: string
): Omit<CharacterCard, "id" | "created_at" | "updated_at"> | null {
  try {
    const parsed: unknown = JSON.parse(json);
    // ⚠️ 必须先是普通对象。数组/字符串/数字一律不是角色卡。
    //    2026-09-25 实测事故：酒馆「正则脚本套件」是一个 JSON **数组**，
    //    旧代码直接对数组取 data.name/data.description（全部 undefined → String 成空串），
    //    cardFromData 于是「成功地」造出一张**空白角色卡**，
    //    导入时就被报成「这是角色卡」，把用户引到完全错误的 tab。
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.spec === MAGIC_V2 || obj.spec === MAGIC_V3) {
      const data = obj.data as Record<string, unknown>;
      if (!data || typeof data !== "object" || Array.isArray(data)) return null;
      const card = cardFromData(data);
      card.specVersion = obj.spec === MAGIC_V3 ? "3" : "2";
      return card;
    }
    // T-118:独立世界书(根级 entries)不是角色卡 —— 明确拒绝,而不是造空卡。
    if (looksLikeLorebookObject(obj)) return null;
    // V1 扁平(或带 spec 但无 data 的容错):至少要有 name 或 description,
    // 否则任意 JSON 对象(设置、配置、世界书片段…)都会被当成空白角色卡导入。
    const v1Name = typeof obj.name === "string" ? obj.name.trim() : "";
    const v1Description = typeof obj.description === "string" ? obj.description.trim() : "";
    if (!v1Name && !v1Description) return null;
    const card = cardFromData(obj);
    card.specVersion = obj.spec ? String(obj.spec) : "";
    return card;
  } catch {
    return null;
  }
}
