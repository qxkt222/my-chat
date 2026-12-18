// games/keymap.ts — 键位模型（契约 docs/games-contract.md §4）
//
// 纯函数：键名归一、默认键位 + 用户覆盖合并、按键 → 动作解析、展示标签。
// 归一化规则：
//   - " " → "Space"
//   - 单字符 → 小写（"P" → "p"，"1" → "1"）
//   - 其余原样（"ArrowUp" / "Enter" / "Escape" / "Shift" …）

/** 单个动作最多允许的键位数 */
export const MAX_KEYS_PER_ACTION = 4;

/** 展示用标签表（其余键原样显示） */
const KEY_LABELS: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Enter: "Enter",
  Escape: "Esc",
};

/** 归一化单个键名。 */
export function normalizeKey(key: string): string {
  if (key === " ") return "Space";
  if (key.length === 1) return key.toLowerCase();
  return key;
}

/** 逐个归一、去重、去空、上限 4 个（保序，保留首次出现）。 */
export function normalizeKeys(keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of keys) {
    if (typeof raw !== "string") continue;
    const normalized = normalizeKey(raw);
    if (!normalized) continue;
    if (out.includes(normalized)) continue;
    out.push(normalized);
    if (out.length >= MAX_KEYS_PER_ACTION) break;
  }
  return out;
}

/**
 * 合并默认键位与用户覆盖（返回新对象，不修改入参）。
 * - 结果只包含 controls 已声明的动作；overrides 中多余的动作被忽略。
 * - 覆盖存在且归一化后非空 → 整体替代该动作默认键位；否则用默认键位。
 * - 所有键位都经过归一化。
 */
export function mergeKeymap(
  controls: Record<string, string[]>,
  overrides?: Record<string, string[]>
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [action, defaultKeys] of Object.entries(controls)) {
    const override = overrides?.[action];
    const normalizedOverride = Array.isArray(override) ? normalizeKeys(override) : [];
    if (normalizedOverride.length > 0) {
      out[action] = normalizedOverride;
    } else {
      out[action] = normalizeKeys(Array.isArray(defaultKeys) ? defaultKeys : []);
    }
  }
  return out;
}

/** 归一化 key 匹配第一个动作；无匹配返回 null。 */
export function resolveAction(keymap: Record<string, string[]>, key: string): string | null {
  const normalized = normalizeKey(key);
  if (!normalized) return null;
  for (const [action, keys] of Object.entries(keymap)) {
    if (!Array.isArray(keys)) continue;
    for (const k of keys) {
      if (normalizeKey(k) === normalized) return action;
    }
  }
  return null;
}

/** 展示用标签：方向键用箭头，Escape → Esc，其余原样。 */
export function formatKeyLabel(key: string): string {
  return KEY_LABELS[key] ?? key;
}
