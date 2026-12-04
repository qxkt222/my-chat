// lib/character-card/export.ts — 角色卡导出(JSON / PNG)

import type { CharacterCard } from "@/types";

import { base64FromBytes, base64ToBytes } from "./png";
import { MAGIC_V2 } from "./shared";

/** 组装导出用 V2 JSON(带 spec 包裹,酒馆可直接导入) */
export function toExportJson(
  card: Pick<
    CharacterCard,
    | "name"
    | "description"
    | "personality"
    | "scenario"
    | "first_mes"
    | "mes_example"
    | "creator_notes"
    | "system_prompt"
    | "post_history_instructions"
    | "alternate_greetings"
    | "tags"
    | "creator"
    | "character_version"
    | "character_book"
  >
): string {
  const data: Record<string, unknown> = {
    name: card.name,
    description: card.description,
    personality: card.personality,
    scenario: card.scenario,
    first_mes: card.first_mes,
    mes_example: card.mes_example,
    creator_notes: card.creator_notes,
    system_prompt: card.system_prompt,
    post_history_instructions: card.post_history_instructions,
    alternate_greetings: card.alternate_greetings,
    tags: card.tags,
    creator: card.creator,
    character_version: card.character_version,
    extensions: (card as { extensions?: Record<string, unknown> }).extensions || {},
  };
  // V3 扩展:深度提示词(depth_prompt)透传导出(酒馆可读)
  const dp = (card as { depth_prompt?: { depth: number; prompt: string } }).depth_prompt;
  if (dp?.prompt?.trim()) {
    data.depth_prompt = { depth: Math.max(0, Math.floor(dp.depth)), prompt: dp.prompt.trim() };
  }
  if (card.character_book && card.character_book.entries.length > 0) {
    data.character_book = {
      name: card.character_book.name || "Character Lore",
      description: card.character_book.description || "",
      scan_depth: card.character_book.scan_depth ?? 10,
      token_budget: card.character_book.token_budget ?? 1024,
      recursive_scanning: false,
      extensions: {},
      entries: card.character_book.entries.map((e, i) => ({
        id: i + 1,
        keys: e.keys,
        key: e.keys[0] || "",
        // 酒馆 V2 规范字段是 secondary_keys(数组);内部仍叫 keyssecondary
        secondary_keys: e.keyssecondary || [],
        comment: e.comment || "",
        content: e.content,
        constant: !!e.constant,
        selective: !!e.selective,
        insertion_order: e.insertion_order ?? 0,
        enabled: e.enabled !== false,
        position: e.position || "before_char",
        // 导入时特意保留的高级字段:导出必须反向映射,否则往返即丢(见 T-030)
        case_sensitive: e.case_sensitive,
        probability: e.probability,
        recursive: e.recursive,
        regex: e.regex,
        match_whole_words: e.match_whole_words,
        min_activations: e.min_activations,
        sticky: e.sticky,
        cooldown: e.cooldown,
        extensions: {},
      })),
    };
  }
  return JSON.stringify({ spec: MAGIC_V2, spec_version: "2.0", data }, null, 2);
}

/** 组装导出用 PNG(头像原图 + 魔数 + JSON);无头像时返回 null(应导出 JSON) */
export function buildExportPng(avatarBase64: string, json: string): string {
  const avatarBytes = base64ToBytes(avatarBase64);
  const magic = new TextEncoder().encode(MAGIC_V2);
  const jsonBytes = new TextEncoder().encode(json);
  const out = new Uint8Array(avatarBytes.length + magic.length + jsonBytes.length);
  out.set(avatarBytes, 0);
  out.set(magic, avatarBytes.length);
  out.set(jsonBytes, avatarBytes.length + magic.length);
  return base64FromBytes(out);
}
