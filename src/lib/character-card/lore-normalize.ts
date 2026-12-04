// lib/character-card/lore-normalize.ts — 世界书条目字段归一(模块内部使用)

import type { LoreEntry } from "@/types";

/**
 * 次级关键词别名归一:
 *  - 酒馆 V2 character_book 规范字段是 `secondary_keys`(数组);
 *  - 部分世界书/旧导出用 `keysecondary`(本仓旧版导出还写成过逗号分隔字符串)。
 * 内部字段始终是 `keyssecondary`(已落盘数据无需迁移)。
 */
export function normalizeSecondaryKeys(e: Record<string, unknown>): string[] | undefined {
  const raw = e.keyssecondary ?? e.secondary_keys ?? e.keysecondary;
  if (Array.isArray(raw)) {
    const keys = raw.map(String).filter(Boolean);
    return keys.length > 0 ? keys : undefined;
  }
  if (typeof raw === "string") {
    const keys = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return keys.length > 0 ? keys : undefined;
  }
  return undefined;
}

/** 归一化 character_book:entry.key(单数,部分旧卡)→ keys 数组;补全高级字段映射 */
export function normalizeLoreEntry(e: Record<string, unknown>): LoreEntry {
  const keysRaw = (e.keys as unknown[] | undefined) ?? (e.key ? [e.key] : []);
  return {
    keys: (Array.isArray(keysRaw) ? keysRaw : []).map(String),
    keyssecondary: normalizeSecondaryKeys(e),
    content: String(e.content ?? ""),
    constant: e.constant === true,
    selective: e.selective === true,
    insertion_order: typeof e.insertion_order === "number" ? e.insertion_order : 0,
    position: e.position ? String(e.position) : "before_char",
    enabled: e.enabled !== false,
    comment: e.comment ? String(e.comment) : "",
    // 修复导入丢字段:酒馆高级字段此前被丢弃
    case_sensitive: e.case_sensitive === true ? true : undefined,
    probability: typeof e.probability === "number" ? e.probability : undefined,
    recursive: e.recursive === true ? true : undefined,
    regex: e.regex === true ? true : undefined,
    match_whole_words: e.match_whole_words === true ? true : undefined,
    min_activations: typeof e.min_activations === "number" ? e.min_activations : undefined,
    // T-121:定时世界书字段导出/再导入时必须往返保住
    sticky: e.sticky === true ? true : undefined,
    cooldown: typeof e.cooldown === "number" ? e.cooldown : undefined,
  };
}
