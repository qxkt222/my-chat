// lib/rp-prompt/lorebook.ts — 世界书扫描/命中/预算截断（纯函数）

import type { CharacterBook, Message } from "@/types";
import { compileRegex } from "../regex-cache";
import type { TimedLoreState, LoreCollectResult } from "./types";

const SCAN_DEPTH_DEFAULT = 8; // 默认扫描最近 N 条消息(酒馆 scan_depth 简化)
const CHAR_BUDGET_DEFAULT = 1500; // 默认注入字符上限(酒馆 token_budget 简化)
const RECURSION_MAX = 2; // 递归激活深度上限(防循环)

/** 确定性伪随机:按内容 hash 决定概率注入,同输入同结果(保 DeepSeek 缓存前缀稳定) */
function deterministicHit(text: string, prob: number): boolean {
  if (prob >= 100) return true;
  if (prob <= 0) return false;
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  const v = (h >>> 0) % 100;
  return v < prob;
}

/** 关键词匹配:按 case_sensitive 决定原样/小写包含;支持正则关键词(酒馆 World Info regex) */
function entryMatches(
  keys: string[],
  text: string,
  caseSensitive: boolean,
  regex?: boolean,
  wholeWords?: boolean
): boolean {
  if (regex) {
    // 正则关键词:逐条尝试编译;编译失败回退字面量(防坏规则拖垮整条世界书)
    return keys.some((k) => {
      const t = k.trim();
      if (!t) return false;
      // 编译走共享缓存（SRC-14）：世界书条目 × 关键词在每轮扫描里会被反复请求
      const re = compileRegex(t, caseSensitive ? "" : "i");
      // compileRegex 对坏/超长正则返回 null（不抛）—— 与原 catch 的回退语义一致
      if (!re) return literalMatch(t, text, caseSensitive, wholeWords);
      return re.test(text);
    });
  }
  return keys.some((k) => {
    const t = k.trim();
    return t !== "" && literalMatch(t, text, caseSensitive, wholeWords);
  });
}

/** 字面量匹配(含全词边界;全词匹配只对 ASCII 词生效,中文无词边界退化为包含) */
function literalMatch(
  key: string,
  text: string,
  caseSensitive: boolean,
  wholeWords?: boolean
): boolean {
  if (wholeWords && /^[A-Za-z0-9_]+$/.test(key)) {
    // 词边界匹配:转义关键词避免正则特殊字符,首尾 \b
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${esc}\\b`, caseSensitive ? "" : "i").test(text);
  }
  return caseSensitive ? text.includes(key) : text.toLowerCase().includes(key.toLowerCase());
}

/** 关键词在文本中的出现次数(最小激活计数;全词匹配下按词边界计) */
function countOccurrences(
  key: string,
  text: string,
  caseSensitive: boolean,
  wholeWords?: boolean
): number {
  if (wholeWords && /^[A-Za-z0-9_]+$/.test(key)) {
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${esc}\\b`, caseSensitive ? "g" : "gi");
    return (text.match(re) || []).length;
  }
  const lowerText = text.toLowerCase();
  const lowerKey = key.toLowerCase();
  let count = 0;
  let idx = 0;
  while (idx < lowerText.length) {
    const at = lowerText.indexOf(lowerKey, idx);
    if (at < 0) break;
    count++;
    idx = at + Math.max(1, lowerKey.length);
  }
  return count;
}

interface LoreHit {
  order: number;
  content: string;
}

/**
 * 合并多本世界书,按关键词+常驻过滤,按 insertion_order 排序,截断到字符预算。
 * 支持酒馆高级字段:
 *  - case_sensitive:关键词大小写敏感
 *  - probability:命中后按概率注入(0-100,缺省恒注入)
 *  - recursive:递归激活——命中条目的内容加入扫描文本,连锁拉入其他条目(深度上限)
 *  - scan_depth / token_budget:每本可覆盖默认
 *  - match_whole_words / min_activations:全词匹配 / 最小激活
 *  - sticky / cooldown:定时世界书——sticky 命中后常驻,cooldown 命中后 N 轮不重复
 */
export function collectLorebookTextWithTimed(
  lorebooks: CharacterBook[],
  recentMessages: Pick<Message, "role" | "content">[],
  currentInput: string,
  timed?: TimedLoreState
): LoreCollectResult {
  // 定时世界书预处理:
  //  1) cooldown 递减一轮(负数钳 0)
  //  2) sticky 常驻条目 → 以 constant 形式并入(无论关键词命中与否,始终在场)
  const cooldownLeft: Record<string, number> = {};
  if (timed) {
    for (const [k, v] of Object.entries(timed.cooldownLeft || {})) {
      const next = v - 1;
      if (next > 0) cooldownLeft[k] = next;
    }
  }
  const merged: CharacterBook[] = [...lorebooks];
  if (timed?.stickyContents?.length) {
    merged.push({
      entries: timed.stickyContents.map((content) => ({
        keys: [],
        content,
        constant: true,
        insertion_order: -1000, // 常驻最前
      })),
    });
  }
  // cooldown 中的条目本轮剔除(在冷却期内)
  const books = merged.map((b) => ({
    ...b,
    entries: b.entries.filter((e) => (cooldownLeft[e.content] ?? 0) <= 0),
  }));

  const hits: LoreHit[] = [];
  const seen = new Set<string>(); // 防同一内容重复注入(递归跨轮)
  const stickyHits: string[] = [];
  const cooldownHits: Record<string, number> = {};

  for (const book of books) {
    const scanDepth = book.scan_depth ?? SCAN_DEPTH_DEFAULT;
    const budget = book.token_budget ?? CHAR_BUDGET_DEFAULT;
    // T-116:scan_depth=0 表示「不扫描历史」。旧写法 slice(-0) 等价 slice(0),
    // 反而扫描**全部**历史 —— 与 0 深度语义完全相反。<=0 时只扫当前输入。
    const scopedMessages = scanDepth > 0 ? recentMessages.slice(-scanDepth) : [];
    // 递归激活:扫描文本随轮次累积(内容触发更多关键词)
    let scanText = [...scopedMessages.map((m) => m.content), currentInput].join("\n");
    let roundHits: LoreHit[] = [];
    const matchedContents = new Set<string>(); // 本轮命中(含常驻)的内容,递归源

    for (const e of book.entries) {
      if (e.enabled === false) continue;
      const constant = e.constant === true;
      // 最小激活计数(酒馆 Min Activations):关键词在扫描文本出现 ≥ N 次才注入;
      // 正则关键词不参与计数(正则已内建匹配语义),常驻条目恒激活
      const minAct = Math.max(1, e.min_activations ?? 1);
      const matched =
        constant ||
        (() => {
          if (e.regex) {
            return entryMatches(
              e.keys || [],
              scanText,
              e.case_sensitive === true,
              true,
              e.match_whole_words === true
            );
          }
          return (e.keys || []).some((k) => {
            const t = k.trim();
            return (
              t !== "" &&
              countOccurrences(
                t,
                scanText,
                e.case_sensitive === true,
                e.match_whole_words === true
              ) >= minAct
            );
          });
        })();
      if (!matched) continue;
      // selective:需要 secondary keys 也命中才注入
      if (!constant && e.selective && e.keyssecondary && e.keyssecondary.length > 0) {
        if (
          !entryMatches(
            e.keyssecondary,
            scanText,
            e.case_sensitive === true,
            e.regex === true,
            e.match_whole_words === true
          )
        )
          continue;
      }
      // probability:命中后按概率注入(确定性 hash,保缓存稳定——酒馆 Probability)
      const prob = e.probability ?? 100;
      const keysText = (e.keys || []).join(",");
      if (!deterministicHit(`${scanText}\u0000${e.content}\u0000${keysText}`, prob)) continue;
      matchedContents.add(e.content);
      if (!seen.has(e.content)) {
        seen.add(e.content);
        roundHits.push({ order: e.insertion_order ?? 0, content: e.content });
        // 定时世界书:命中条目按 sticky/cooldown 标记追踪(供会话持久化)
        if (e.sticky === true) stickyHits.push(e.content);
        if (typeof e.cooldown === "number" && e.cooldown > 0) cooldownHits[e.content] = e.cooldown;
      }
    }

    // 递归激活:命中条目内容成为新的关键词源,最多 RECURSION_MAX 轮
    for (let round = 1; round < RECURSION_MAX && roundHits.length > 0; round++) {
      const prevContents = [...matchedContents];
      if (prevContents.length === 0) break;
      matchedContents.clear();
      const added: LoreHit[] = [];
      for (const e of book.entries) {
        if (e.enabled === false || e.recursive !== true) continue;
        if (seen.has(e.content)) continue;
        const matched = entryMatches(
          e.keys || [],
          prevContents.join("\n"),
          e.case_sensitive === true,
          e.regex === true,
          e.match_whole_words === true
        );
        if (!matched) continue;
        const prob = e.probability ?? 100;
        const keysText = (e.keys || []).join(",");
        if (
          !deterministicHit(`${prevContents.join("\n")}\u0000${e.content}\u0000${keysText}`, prob)
        )
          continue;
        seen.add(e.content);
        matchedContents.add(e.content);
        added.push({ order: e.insertion_order ?? 0, content: e.content });
        if (e.sticky === true) stickyHits.push(e.content);
        if (typeof e.cooldown === "number" && e.cooldown > 0) cooldownHits[e.content] = e.cooldown;
      }
      if (added.length === 0) break;
      roundHits = roundHits.concat(added);
    }

    // 预算截断(每本独立预算,按顺序注入)
    roundHits.sort((a, b) => a.order - b.order);
    let total = 0;
    for (const h of roundHits) {
      if (total + h.content.length > budget) break;
      hits.push(h);
      total += h.content.length;
    }
  }

  return {
    text:
      hits.length === 0
        ? ""
        : `【世界书 / 世界观设定】\n${hits.map((h) => h.content).join("\n\n")}`,
    stickyHits,
    // 递减幸存的旧冷却 ∪ 本轮新命中(新命中覆盖为完整冷却)
    cooldownHits: { ...cooldownLeft, ...cooldownHits },
  };
}

/** 兼容旧签名:只返回文本(不带 timed 追踪) */
export function collectLorebookText(
  lorebooks: CharacterBook[],
  recentMessages: Pick<Message, "role" | "content">[],
  currentInput: string,
  timed?: TimedLoreState
): string {
  return collectLorebookTextWithTimed(lorebooks, recentMessages, currentInput, timed).text;
}
