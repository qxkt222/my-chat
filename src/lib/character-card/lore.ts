// lib/character-card/lore.ts — 世界书条目的编辑器行格式转换与合并

import type { CharacterBook, LoreEntry } from "@/types";

export { normalizeSecondaryKeys } from "./lore-normalize";

/** 行格式转义:内容里的反斜杠与换行转成 \\ / \n,保证一条条目只占一行 */
function escapeLoreContent(content: string): string {
  return content.replace(/\\/g, "\\\\").replace(/\r\n?/g, "\n").replace(/\n/g, "\\n");
}

/** escapeLoreContent 的逆操作 */
function unescapeLoreContent(content: string): string {
  let out = "";
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === "\\") {
      const next = content[i + 1];
      if (next === "\\") {
        out += "\\";
        i++;
        continue;
      }
      if (next === "n") {
        out += "\n";
        i++;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * 编辑器显示用行格式:`关键词1,关键词2:内容`,每条条目一行。
 * 内容中的换行被转义,避免多行内容在 textarea 里被当成多条(旧实现会因此拆行截断)。
 */
export function loreEntriesToText(entries: LoreEntry[]): string {
  return entries.map((e) => `${e.keys.join(",")}:${escapeLoreContent(e.content)}`).join("\n");
}

/** 解析一行「关键词:内容」;非法/空行返回 null */
function parseLoreLine(line: string): { keys: string[]; content: string } | null {
  const idx = line.indexOf(":");
  if (idx <= 0) return null;
  const keys = line
    .slice(0, idx)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const content = unescapeLoreContent(line.slice(idx + 1)).trim();
  if (keys.length === 0 || !content) return null;
  return { keys, content };
}

/**
 * 按索引把编辑器的行格式文本合并回原条目:
 *  - 未改动的行 → 直接复用**原条目对象**(constant/selective/keyssecondary/position/
 *    probability/regex/... 全部保留,含换行的 content 也原样保留);
 *  - 改动过的行 → 只在原条目上覆盖显示层可编辑的 keys/content;
 *  - 超出原条目数量的行 → 追加为新条目。
 */
export function mergeLoreEntries(original: LoreEntry[], text: string): LoreEntry[] {
  const lines = text.split(/\r?\n/);
  const originalLines = original.map((e) => `${e.keys.join(",")}:${escapeLoreContent(e.content)}`);
  const merged: LoreEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.trim()) continue;
    const base = original[i];
    if (base && line === originalLines[i]) {
      merged.push(base);
      continue;
    }
    const parsed = parseLoreLine(line);
    if (!parsed) continue; // 残缺行(没有可触发关键词/内容)→ 丢弃
    if (base) {
      merged.push({ ...base, keys: parsed.keys, content: parsed.content });
    } else {
      merged.push({
        keys: parsed.keys,
        content: parsed.content,
        insertion_order: merged.length,
        enabled: true,
      });
    }
  }
  return merged;
}

/**
 * 保存内嵌世界书:保留原 book 的 name/description/scan_depth/token_budget,
 * 只合并条目;原卡无 book 且用户新增条目时按旧默认名创建。
 */
export function mergeLoreBook(
  original: CharacterBook | undefined,
  text: string,
  fallbackName: string
): CharacterBook | undefined {
  const entries = mergeLoreEntries(original?.entries ?? [], text);
  if (entries.length === 0) return undefined;
  return {
    ...(original ?? {}),
    name: original?.name ?? fallbackName,
    entries,
  };
}
