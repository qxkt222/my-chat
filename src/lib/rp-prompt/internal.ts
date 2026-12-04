// lib/rp-prompt/internal.ts — 宏替换内部工具（仅供 rp-prompt 各分部复用，不进 barrel）

/**
 * 替换 {{key}} 宏。
 *
 * T-115:旧实现按 vars 的固定 key 顺序只扫一遍 —— char/user 排在
 * description/personality 之前,所以卡片字段里写的 {{char}}/{{user}}
 * 是在「该宏已经被替换过」之后才插入的,永远保持字面量。
 * 现在迭代到稳定(字段内容可再引用其它宏),并设上限防止
 * `description` 自引用之类坏数据无限膨胀。
 */
const SWAP_VARS_MAX_PASSES = 5;

export function swapVars(text: string, vars: Record<string, string>): string {
  let out = text;
  for (let pass = 0; pass < SWAP_VARS_MAX_PASSES; pass++) {
    let next = out;
    for (const [k, v] of Object.entries(vars)) {
      next = next.split(`{{${k}}}`).join(v);
    }
    if (next === out) return out;
    out = next;
  }
  return out;
}
