// app/command-palette/rank.ts — 命令面板「输入即混合排序」（03 §1.3）的纯函数打分。
// 设计目标：可预测、无随机、对中英文同样有效；空查询保持 provider 原顺序。
//
// 打分（取各字段最高分；0 = 不匹配）：
//   标题完全相等 100 ｜ 标题前缀 90 ｜ 关键词/标题词段前缀 75 ｜ 标题包含 65
//   关键词包含 45 ｜ 副标题包含 25 ｜ id 包含 15
// 同分按段顺序（jump → search → command）再按原始顺序（稳定排序）。

export type RankSection = "jump" | "search" | "command" | string;

export interface RankablePaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  keywords?: readonly string[];
  section: RankSection;
}

const SECTION_ORDER: Readonly<Record<string, number>> = {
  jump: 0,
  search: 1,
  command: 2,
};

function sectionRank(section: string): number {
  return SECTION_ORDER[section] ?? 3;
}

function normalized(value: string): string {
  return value.trim().toLowerCase();
}

/** 词段前缀：按空白/中点/斜杠/连字符/括号切分后的任一段以前缀开头。 */
function segmentStartsWith(haystack: string, needle: string): boolean {
  if (needle === "") return false;
  const parts = haystack.split(/[\s·•›/\\|,，、()（）[\]【】-]+/);
  for (const part of parts) {
    if (part !== "" && part.startsWith(needle)) return true;
  }
  return false;
}

/** 单条目的匹配分（0 = 不匹配；空查询返回 1 = 全部匹配且同分）。 */
export function scorePaletteItem(item: RankablePaletteItem, query: string): number {
  const q = normalized(query);
  if (q === "") return 1;
  const title = normalized(item.title);
  let best = 0;
  if (title === q) best = Math.max(best, 100);
  else if (title.startsWith(q)) best = Math.max(best, 90);
  else if (segmentStartsWith(title, q)) best = Math.max(best, 75);
  else if (title.includes(q)) best = Math.max(best, 65);

  for (const raw of item.keywords ?? []) {
    const kw = normalized(raw);
    if (kw === "") continue;
    if (kw === q) best = Math.max(best, 85);
    else if (kw.startsWith(q)) best = Math.max(best, 75);
    else if (kw.includes(q)) best = Math.max(best, 45);
  }

  if (item.subtitle !== undefined) {
    const sub = normalized(item.subtitle);
    if (segmentStartsWith(sub, q)) best = Math.max(best, 40);
    else if (sub.includes(q)) best = Math.max(best, 25);
  }
  if (item.id.toLowerCase().includes(q) && q.length >= 2) best = Math.max(best, 15);
  return best;
}

export interface RankOptions {
  /** 限制只在这些段里排序（前缀模式使用）；缺省不限。 */
  sections?: readonly RankSection[];
}

/** 过滤并稳定排序（分高在前 → 段序 → 原序）。 */
export function rankPaletteItems<T extends RankablePaletteItem>(
  items: readonly T[],
  query: string,
  opts: RankOptions = {}
): T[] {
  const allowed = opts.sections === undefined ? null : new Set(opts.sections);
  // 空查询：不重排，保持 provider 原顺序（仅按 sections 过滤）。
  if (normalized(query) === "") {
    return items.filter((item) => allowed === null || allowed.has(item.section));
  }
  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    if (allowed !== null && !allowed.has(item.section)) return;
    const score = scorePaletteItem(item, query);
    if (score > 0) scored.push({ item, score, index });
  });
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const sa = sectionRank(a.item.section);
    const sb = sectionRank(b.item.section);
    if (sa !== sb) return sa - sb;
    return a.index - b.index;
  });
  return scored.map((s) => s.item);
}

/** 三段混排：按段顺序分组（跳转 → 搜索 → 命令），组内保持传入顺序。 */
export function groupBySection<T extends RankablePaletteItem>(
  items: readonly T[]
): { section: string; items: T[] }[] {
  const out: { section: string; items: T[] }[] = [];
  for (const item of items) {
    const last = out[out.length - 1];
    if (last !== undefined && last.section === item.section) last.items.push(item);
    else out.push({ section: item.section, items: [item] });
  }
  return out;
}
