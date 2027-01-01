// shell/domTheme.ts — 主题/空间气质/强调色 → 文档属性（纯 DOM 操作，不依赖 store/React，避免循环依赖）。
// 契约：深色仍用 <html>.dark（旧主题开关与 34 游戏依赖它）；空间气质 body[data-space]；强调色 body[data-accent]。
// mc-theme.css 的密度变量按 [data-space] 切换、品牌色按 body[data-accent=…] 覆盖。

export type ThemePreference = "light" | "dark" | "system";
export type AccentPreset = "blue" | "cyan" | "purple" | "orange" | "green";
export type ResolvedTheme = "light" | "dark";
export type SpaceName = "work" | "entertain";

/** 所有强调色预设（顺序即设置页展示顺序；blue 为默认）。 */
export const ACCENT_PRESET_LIST: readonly AccentPreset[] = [
  "blue",
  "cyan",
  "purple",
  "orange",
  "green",
];
export const THEME_PREFERENCE_LIST: readonly ThemePreference[] = ["light", "dark", "system"];

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

export function isAccentPreset(value: unknown): value is AccentPreset {
  return (
    value === "blue" ||
    value === "cyan" ||
    value === "purple" ||
    value === "orange" ||
    value === "green"
  );
}

export function isSpaceName(value: unknown): value is SpaceName {
  return value === "work" || value === "entertain";
}

/** 偏好 + 系统深浅 → 生效主题。 */
export function resolveTheme(pref: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (pref === "dark") return "dark";
  if (pref === "light") return "light";
  return prefersDark ? "dark" : "light";
}

/** 把生效主题写到 <html>.dark（不动 html 的其它 class）。 */
export function applyTheme(doc: Document, resolved: ResolvedTheme): void {
  doc.documentElement.classList.toggle("dark", resolved === "dark");
}

/**
 * 空间气质：body[data-space="work"|"entertain"]（mc-theme.css 的密度变量按它切换）。
 * 关闭「按空间变气质」时调用方传 "work"（始终紧凑）。
 */
export function applySpace(doc: Document, space: SpaceName): void {
  if (doc.body !== null) doc.body.dataset["space"] = space;
  doc.documentElement.dataset["space"] = space;
}

export function applyAccent(doc: Document, accent: AccentPreset): void {
  if (doc.body !== null) doc.body.dataset["accent"] = accent;
  doc.documentElement.dataset["accent"] = accent;
}

export interface ThemeMediaQuery {
  matches: boolean;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
}

export function prefersDarkFrom(win: Window | undefined): boolean {
  if (win === undefined || typeof win.matchMedia !== "function") return false;
  try {
    return win.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}
