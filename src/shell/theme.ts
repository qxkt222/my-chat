// shell/theme.ts — 主题（light/dark/system → html.dark）、空间气质（body[data-space]）、强调色（body[data-accent]）。
// 深色契约不变：仍用 .dark class（挂 <html>，旧主题开关与 34 游戏依赖它）；DSH token 的暗色在 html.dark body 下重绑。
// 纯 DOM 原语在 ./domTheme（store 也可引用而无循环）；本文件补「跟随系统」监听与 spaceTone 偏好（W7-A）。

import {
  applyAccent,
  applySpace,
  applyTheme,
  resolveTheme,
  type AccentPreset,
  type SpaceName,
  type ThemeMediaQuery,
  type ThemePreference,
} from "./domTheme";
import { useShellStore } from "./state/shellStore";

export {
  applyAccent,
  applySpace,
  applyTheme,
  isAccentPreset,
  isSpaceName,
  isThemePreference,
  prefersDarkFrom,
  resolveTheme,
} from "./domTheme";
export type {
  AccentPreset,
  ResolvedTheme,
  SpaceName,
  ThemeMediaQuery,
  ThemePreference,
} from "./domTheme";

export interface ThemeSyncPrefs {
  theme: ThemePreference;
  space: SpaceName;
  accent: AccentPreset;
  /** 是否按空间切换气质（工作=紧凑 / 娱乐=宽松）。缺省读壳 store 的 spaceTone。 */
  spaceTone?: boolean;
}

/**
 * 主题控制器：把 (theme, space, accent, spaceTone) 应用到文档；system 时跟随 prefers-color-scheme。
 * 返回 { sync(prefs), dispose() }；不直接依赖 React（由 app 的壳控制器订阅 store 后调用 sync，
 * ShellLayout 的 useShellDocumentSync 在无 bootstrap 的测试/预览里也做同样的同步）。
 */
export function createThemeApplier(
  doc: Document,
  win: Window | undefined
): {
  sync(prefs: ThemeSyncPrefs): void;
  dispose(): void;
} {
  let current: ThemeSyncPrefs = { theme: "system", space: "work", accent: "blue" };
  let mq: ThemeMediaQuery | null = null;
  const onChange = (): void => {
    applyTheme(doc, resolveTheme(current.theme, mq?.matches === true));
  };
  const ensureMedia = (): void => {
    if (mq !== null || win === undefined || typeof win.matchMedia !== "function") return;
    try {
      mq = win.matchMedia("(prefers-color-scheme: dark)") as ThemeMediaQuery;
      mq.addEventListener?.("change", onChange);
    } catch {
      mq = null;
    }
  };
  const effectiveSpace = (prefs: ThemeSyncPrefs): SpaceName => {
    const follow = prefs.spaceTone ?? useShellStore.getState().spaceTone;
    return follow ? prefs.space : "work";
  };
  return {
    sync(prefs) {
      current = prefs;
      ensureMedia();
      applyTheme(doc, resolveTheme(prefs.theme, mq?.matches === true));
      applySpace(doc, effectiveSpace(prefs));
      applyAccent(doc, prefs.accent);
    },
    dispose() {
      mq?.removeEventListener?.("change", onChange);
      mq = null;
    },
  };
}
