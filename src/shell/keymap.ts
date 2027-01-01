// shell/keymap.ts — 快捷键表与匹配（FC-14 冻结）：旧 8 条（Ctrl+1..7、Ctrl+,）+ Ctrl+K 冻结；
// 壳键 Ctrl+Shift+F、Alt+1/2、Ctrl+B、Ctrl+N、Ctrl+\\、Ctrl+Shift+L、Ctrl+Alt+1..9；Esc 关浮层。
// 新 8 面板默认不占全局键；用户覆盖存 mychat_shell.keymap（本模块接受 overrides: bindingId → combo）。
// 纯函数（不依赖 React / window）；监听器在 useGlobalKeymap（shell/useGlobalKeymap.ts）。

import builtinPanels from "@/panels/builtin.panels.json";
import type { PanelDefV3 } from "@/panels/types";

export type KeymapAction =
  | "palette.open"
  | "search.open"
  | "space.work"
  | "space.entertain"
  | "sidebar.toggle"
  | "inspector.toggle"
  | "theme.toggle"
  | "panel.new"
  | "panel.navigate"
  | "pinned.navigate"
  | "overlay.close";

export interface KeyBinding {
  /** 稳定 id（用户覆盖与测试用），如 "palette.open"、"panel.chat"、"pinned.1"。 */
  id: string;
  /** 规范化组合串，如 "Ctrl+K"、"Ctrl+Shift+F"、"Ctrl+Alt+1"。 */
  keys: string;
  action: KeymapAction;
  /** panel.navigate 的目标面板 id。 */
  panelId?: string;
  /** pinned.navigate 的槽位（1..9）。 */
  slot?: number;
  /** i18n 描述 key（壳内置键）。 */
  descriptionKey?: string;
}

/** 旧 8 条冻结快捷键（来自 builtin.panels.json 的 shortcut 字段；值永不改）。 */
export const PANEL_SHORTCUTS: Readonly<Record<string, string>> = Object.fromEntries(
  (builtinPanels as unknown as PanelDefV3[])
    .filter((d) => typeof d.shortcut === "string" && d.shortcut !== "")
    .map((d) => [d.id, d.shortcut ?? ""])
);

/** 壳内置键（FC-14 全表）。 */
export const SHELL_KEYBINDINGS: readonly KeyBinding[] = [
  {
    id: "overlay.close",
    keys: "escape",
    action: "overlay.close",
    descriptionKey: "shells.shortcut.closeOverlay",
  },
  {
    id: "palette.open",
    keys: "Ctrl+K",
    action: "palette.open",
    descriptionKey: "shells.command.openPalette",
  },
  {
    id: "search.open",
    keys: "Ctrl+Shift+F",
    action: "search.open",
    descriptionKey: "shells.command.globalSearch",
  },
  {
    id: "space.work",
    keys: "Alt+1",
    action: "space.work",
    descriptionKey: "shells.command.spaceWork",
  },
  {
    id: "space.entertain",
    keys: "Alt+2",
    action: "space.entertain",
    descriptionKey: "shells.command.spaceEntertain",
  },
  {
    id: "sidebar.toggle",
    keys: "Ctrl+B",
    action: "sidebar.toggle",
    descriptionKey: "shells.command.toggleSidebar",
  },
  {
    id: "inspector.toggle",
    keys: "Ctrl+\\",
    action: "inspector.toggle",
    descriptionKey: "shells.command.toggleInspector",
  },
  {
    id: "theme.toggle",
    keys: "Ctrl+Shift+L",
    action: "theme.toggle",
    descriptionKey: "shells.command.toggleTheme",
  },
  { id: "panel.new", keys: "Ctrl+N", action: "panel.new", descriptionKey: "shells.shortcut.new" },
  ...Array.from({ length: 9 }, (_, i): KeyBinding => ({
    id: `pinned.${i + 1}`,
    keys: `Ctrl+Alt+${i + 1}`,
    action: "pinned.navigate",
    slot: i + 1,
    descriptionKey: "shells.shortcut.pinned",
  })),
];

/** 全部默认绑定：旧 8 条面板键 + 壳键。 */
export const DEFAULT_KEYBINDINGS: readonly KeyBinding[] = [
  ...(builtinPanels as unknown as PanelDefV3[])
    .filter((d) => typeof d.shortcut === "string" && d.shortcut !== "")
    .map((d): KeyBinding => ({
      id: `panel.${d.id}`,
      keys: d.shortcut ?? "",
      action: "panel.navigate",
      panelId: d.id,
    })),
  ...SHELL_KEYBINDINGS,
];

/** 用户覆盖（bindingId → combo）；`""` 表示解绑。 */
export type KeymapOverrides = Readonly<Record<string, string>>;

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

function isModifier(token: string): token is Modifier {
  const lower = token.toLowerCase();
  return (
    lower === "ctrl" ||
    lower === "control" ||
    lower === "alt" ||
    lower === "shift" ||
    lower === "meta"
  );
}

function canonicalModifier(token: string): Modifier {
  switch (token.toLowerCase()) {
    case "alt":
      return "Alt";
    case "shift":
      return "Shift";
    case "meta":
      return "Meta";
    default:
      return "Ctrl";
  }
}

/** 规范化键名：单字符小写；空格 → "Space"；其余小写（"Escape" → "escape"）。 */
export function normalizeKeyName(key: string): string {
  if (key === " " || key === "Spacebar") return "Space";
  if (key.length === 1) return key.toLowerCase();
  return key.toLowerCase();
}

/**
 * 规范化组合串："shift+ctrl+k" → "Ctrl+Shift+K"；修饰键按 Ctrl→Alt→Shift→Meta 排序；
 * 分隔符是 `+`（末尾的 "+" 键本身也写作 "+"：如 "Ctrl++"）。
 */
export function normalizeCombo(combo: string): string {
  const trimmed = combo.trim();
  if (trimmed === "") return "";
  const parts = trimmed.split("+");
  // "Ctrl++" → ["Ctrl","",""]：最后一个 "+" 是主键
  let key = "";
  let modsRaw: string[];
  if (parts.length >= 2 && parts[parts.length - 1] === "" && parts[parts.length - 2] === "") {
    key = "+";
    modsRaw = parts.slice(0, -2);
  } else {
    key = parts[parts.length - 1] ?? "";
    modsRaw = parts.slice(0, -1);
  }
  const mods = new Set<Modifier>();
  for (const m of modsRaw) {
    if (isModifier(m)) mods.add(canonicalModifier(m));
  }
  const out: string[] = MODIFIER_ORDER.filter((m) => mods.has(m));
  const normalizedKey = normalizeKeyName(key);
  out.push(normalizedKey.length === 1 ? normalizedKey.toUpperCase() : normalizedKey);
  return out.join("+");
}

/** 键盘事件（最小形状，便于测试）→ 规范化组合串。 */
export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
}

export function eventToCombo(event: KeyEventLike): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey === true) parts.push("Meta");
  const key = normalizeKeyName(event.key);
  parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join("+");
}

/** 应用用户覆盖后的有效绑定表（覆盖 "" 解绑）。 */
export function effectiveBindings(overrides: KeymapOverrides = {}): KeyBinding[] {
  const out: KeyBinding[] = [];
  for (const binding of DEFAULT_KEYBINDINGS) {
    if (Object.prototype.hasOwnProperty.call(overrides, binding.id)) {
      const custom = overrides[binding.id];
      if (custom === undefined || custom.trim() === "") continue;
      out.push({ ...binding, keys: normalizeCombo(custom) });
    } else {
      out.push({ ...binding, keys: normalizeCombo(binding.keys) });
    }
  }
  return out;
}

/** 是否可编辑元素（输入框/文本域/下拉/可编辑区）—— 面板级单键快捷键在其中不触发。 */
export function isEditableTarget(target: unknown): boolean {
  if (typeof target !== "object" || target === null) return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return el.isContentEditable === true;
}

export interface ResolveKeyOptions {
  overrides?: KeymapOverrides;
  /** 事件目标（可编辑元素判断）。 */
  target?: unknown;
  bindings?: readonly KeyBinding[];
}

/**
 * 把键盘事件解析为命中的绑定；未命中/输入法组合期间/重复按键返回 null。
 * 规则：可编辑元素中只放行带 Ctrl/Alt/Meta 的组合（避免抢占输入），Ctrl+K/Ctrl+Shift+F 等始终可用。
 */
export function resolveKeyAction(
  event: KeyEventLike,
  opts: ResolveKeyOptions = {}
): KeyBinding | null {
  if (event.isComposing === true) return null;
  if (event.repeat === true) return null;
  const combo = eventToCombo(event);
  if (combo === "escape") return null; // Esc 由浮层各自处理（overlay.close 不是全局监听）
  const bindings = opts.bindings ?? effectiveBindings(opts.overrides);
  const hit = bindings.find((b) => b.keys === combo);
  if (hit === undefined) return null;
  const editable = isEditableTarget(opts.target);
  const hasCommandModifier = event.ctrlKey || event.altKey || event.metaKey === true;
  if (editable && !hasCommandModifier) return null;
  return hit;
}

/** 全表（含说明 key）展示用：设置 › 快捷键页读取。 */
export function describeBindings(overrides: KeymapOverrides = {}): KeyBinding[] {
  return effectiveBindings(overrides);
}

/** 组合串是否为可绑定的按键：必须有非修饰主键；且带 Ctrl/Alt/Meta，或为 F1..F12。 */
export function isValidCombo(combo: string): boolean {
  const normalized = normalizeCombo(combo);
  if (normalized === "") return false;
  const key = normalized.endsWith("++") ? "+" : (normalized.split("+").pop() ?? "");
  if (key === "") return false;
  if (isModifier(key)) return false; // 只按了修饰键（如 "Ctrl+Shift"）
  const mods = normalized
    .slice(0, Math.max(0, normalized.length - key.length - 1))
    .split("+")
    .filter((m) => m !== "");
  // 必须带 Ctrl / Alt / Meta 之一（仅 Shift 不算全局快捷键）；或 F1..F12 单键。
  if (mods.some((m) => m === "Ctrl" || m === "Alt" || m === "Meta")) return true;
  return mods.length === 0 && /^f([1-9]|1[0-2])$/i.test(key);
}

/** 重复绑定（规范化组合串 → 绑定 id 列表；只管出现 ≥2 次的组合）。 */
export function findKeymapConflicts(overrides: KeymapOverrides = {}): KeymapConflict[] {
  const byCombo = new Map<string, string[]>();
  for (const binding of effectiveBindings(overrides)) {
    const list = byCombo.get(binding.keys) ?? [];
    list.push(binding.id);
    byCombo.set(binding.keys, list);
  }
  const out: KeymapConflict[] = [];
  for (const [keys, ids] of byCombo) {
    if (ids.length > 1) out.push({ keys, ids });
  }
  return out;
}

export interface KeymapConflict {
  keys: string;
  ids: string[];
}

export interface KeymapEditResult {
  ok: boolean;
  /** 成功时 = 新覆盖表；失败时 = 原覆盖表（未改动）。 */
  overrides: KeymapOverrides;
  error?: "unknown-binding" | "invalid-combo" | "conflict";
  /** 冲突的其它绑定 id（error = "conflict" 时）。 */
  conflictWith?: string[];
}

/**
 * 校验并应用一个用户覆盖（设置 › 快捷键页与 uiServices.setKeyBinding 用）。
 *   · combo 为空串 → 解绑该键；
 *   · 非法组合 / 与其它有效绑定撞车 → 拒绝且不改动；
 *   · 成功 → 返回规范化后的覆盖表（未持久化；调用方用 prefs.saveKeymapOverrides 写盘）。
 */
export function editKeymapOverride(
  overrides: KeymapOverrides,
  bindingId: string,
  combo: string
): KeymapEditResult {
  const known = DEFAULT_KEYBINDINGS.some((b) => b.id === bindingId);
  if (!known) return { ok: false, overrides, error: "unknown-binding" };
  const trimmed = combo.trim();
  if (trimmed === "") {
    return { ok: true, overrides: { ...overrides, [bindingId]: "" } };
  }
  if (!isValidCombo(trimmed)) return { ok: false, overrides, error: "invalid-combo" };
  const normalized = normalizeCombo(trimmed);
  const candidate: KeymapOverrides = { ...overrides, [bindingId]: normalized };
  const conflictWith = effectiveBindings(candidate)
    .filter((b) => b.id !== bindingId && b.keys === normalized)
    .map((b) => b.id);
  if (conflictWith.length > 0) {
    return { ok: false, overrides, error: "conflict", conflictWith };
  }
  return { ok: true, overrides: candidate };
}
