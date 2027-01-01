// shell/prefs.ts — 壳偏好的 localStorage 兼容层（权威存储是 mychat_shell 域，W5-E kernel-prefs）。
// 读取顺序（R17）：mychat_shell（待接线）→ 旧 localStorage 键（theme/accentHue/fontSize/locale/nav_panel/
// sidebar_collapsed/chat_convlist_collapsed/category_shell_v1）→ 默认值。只读不删旧键（R20）。
//
// W7-A：快捷键用户覆盖的规范名 = `mychat_shell.keymap`（FC-14；mychat_shell 记录字段 keymap 的本地镜像），
// 同时兼容 W3-C 过渡键 `mc_shell_keymap`（读时后者兜底；写时只写规范键）。「按空间变气质」存 `mc_shell_space_tone`。
// 本模块只依赖 domTheme（不 import store/theme），store 可安全地反向 import 这里的键名。

import {
  isAccentPreset,
  isThemePreference,
  type AccentPreset,
  type ThemePreference,
} from "./domTheme";
import { normalizeLocale, type Locale } from "@/lib/i18n";

export interface ShellPrefsSnapshot {
  theme: ThemePreference;
  accent: AccentPreset;
  locale: Locale;
  sidebarCollapsed: boolean;
  pinned: string[];
  recent: string[];
  /** 是否按空间切换气质（工作=紧凑 / 娱乐=宽松）；缺省 true。 */
  spaceTone: boolean;
}

export const SHELL_PREF_KEYS = {
  theme: "theme",
  accent: "accent",
  accentHue: "accentHue",
  locale: "locale",
  sidebarCollapsed: "sidebar_collapsed",
  pinned: "mc_shell_pinned",
  recent: "mc_shell_recent",
  /** 快捷键用户覆盖（FC-14 规范键名：mychat_shell.keymap；本地镜像）。 */
  keymap: "mychat_shell.keymap",
  /** W3-C 过渡键（历史数据只读兼容）。 */
  keymapLegacy: "mc_shell_keymap",
  spaceTone: "mc_shell_space_tone",
  space: "mc_shell_space",
} as const;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function safeStorage(): StorageLike | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function parseJsonArray(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** 读取「按空间变气质」偏好（未存过返回 null，由调用方保持当前值/默认 true）。 */
export function readSpaceTonePref(storage: StorageLike | null = safeStorage()): boolean | null {
  if (storage === null) return null;
  try {
    const raw = storage.getItem(SHELL_PREF_KEYS.spaceTone);
    if (raw === null) return null;
    return raw !== "0" && raw !== "false";
  } catch {
    return null;
  }
}

/** accentHue（旧 0..360 旋转主色）→ 强调色预设（蓝/青/紫/橙/绿）。 */
export function accentFromHue(hue: number | null): AccentPreset {
  if (hue === null || !Number.isFinite(hue)) return "blue";
  const h = ((hue % 360) + 360) % 360;
  if (h >= 160 && h < 215) return "cyan";
  if (h >= 215 && h < 300) return "blue";
  if (h >= 300 && h < 350) return "purple";
  if (h >= 350 || h < 30) return "orange";
  if (h >= 30 && h < 160) return "green";
  return "blue";
}

export function loadShellPrefs(storage: StorageLike | null = safeStorage()): ShellPrefsSnapshot {
  const defaults: ShellPrefsSnapshot = {
    theme: "system",
    accent: "blue",
    locale: "zh",
    sidebarCollapsed: false,
    pinned: [],
    recent: [],
    spaceTone: true,
  };
  if (storage === null) return defaults;
  const read = (key: string): string | null => {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  };
  const rawTheme = read(SHELL_PREF_KEYS.theme);
  const theme: ThemePreference = isThemePreference(rawTheme) ? rawTheme : defaults.theme;
  const rawAccent = read(SHELL_PREF_KEYS.accent);
  let accent: AccentPreset = defaults.accent;
  if (isAccentPreset(rawAccent)) accent = rawAccent;
  else {
    const rawHue = read(SHELL_PREF_KEYS.accentHue);
    if (rawHue !== null) accent = accentFromHue(Number(rawHue));
  }
  const locale = normalizeLocale(read(SHELL_PREF_KEYS.locale));
  const collapsed =
    read(SHELL_PREF_KEYS.sidebarCollapsed) === "1" ||
    read(SHELL_PREF_KEYS.sidebarCollapsed) === "true";
  const rawTone = read(SHELL_PREF_KEYS.spaceTone);
  const spaceTone = rawTone !== "0" && rawTone !== "false";
  return {
    theme,
    accent,
    locale,
    sidebarCollapsed: collapsed,
    pinned: parseJsonArray(read(SHELL_PREF_KEYS.pinned)),
    recent: parseJsonArray(read(SHELL_PREF_KEYS.recent)),
    spaceTone,
  };
}

export function saveShellPref<K extends keyof typeof SHELL_PREF_KEYS>(
  key: K,
  value: string,
  storage: StorageLike | null = safeStorage()
): void {
  if (storage === null) return;
  try {
    storage.setItem(SHELL_PREF_KEYS[key], value);
  } catch {
    // 配额/禁用：静默降级
  }
}

function parseKeymapJson(raw: string | null): Record<string, string> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * 读取快捷键用户覆盖（bindingId → combo；"" = 解绑）。
 * 规范键 `mychat_shell.keymap` 优先；不存在时回退 W3-C 过渡键 `mc_shell_keymap`。
 */
export function loadKeymapOverrides(
  storage: StorageLike | null = safeStorage()
): Record<string, string> {
  if (storage === null) return {};
  try {
    const canonical = parseKeymapJson(storage.getItem(SHELL_PREF_KEYS.keymap));
    if (canonical !== null) return canonical;
    const legacy = parseKeymapJson(storage.getItem(SHELL_PREF_KEYS.keymapLegacy));
    return legacy ?? {};
  } catch {
    return {};
  }
}

/** 保存快捷键用户覆盖到规范键 `mychat_shell.keymap`（FC-14）。 */
export function saveKeymapOverrides(
  overrides: Readonly<Record<string, string>>,
  storage: StorageLike | null = safeStorage()
): void {
  if (storage === null) return;
  try {
    storage.setItem(SHELL_PREF_KEYS.keymap, JSON.stringify(overrides));
  } catch {
    // 配额/禁用：静默降级
  }
}

/** 清理一个覆盖（写回删去该 id 后的表；空表写 `{}`）。 */
export function clearKeymapOverride(
  id: string,
  storage: StorageLike | null = safeStorage()
): Record<string, string> {
  const next = { ...loadKeymapOverrides(storage) };
  delete next[id];
  saveKeymapOverrides(next, storage);
  return next;
}

export {
  ACCENT_PRESET_LIST as ACCENT_PRESETS,
  THEME_PREFERENCE_LIST as THEME_PREFERENCES,
} from "./domTheme";
