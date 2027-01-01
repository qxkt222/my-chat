// shell/useShellDocumentSync.ts — 壳 → 文档属性同步（主题/空间气质/强调色）。
// bootstrap 的 createThemeApplier 在真实启动时已订阅 store；本 hook 让 ShellLayout 在无 bootstrap 的
// 测试/预览里也保持一致（幂等：两边写同样的 html.dark / body[data-space] / body[data-accent]）。
// 同时首次挂载时读取 localStorage 的「按空间变气质」偏好（bootstrap 未覆盖该字段）。

import { useEffect } from "react";
import { prefersDarkFrom, resolveTheme } from "./domTheme";
import { readSpaceTonePref } from "./prefs";
import { useShellStore, type ShellState } from "./state/shellStore";

/** 把壳态里的主题/空间/强调色/气质写到 document（纯 DOM；测试可直接调用）。 */
export function applyShellDocument(
  state: Pick<ShellState, "theme" | "space" | "accent" | "spaceTone">,
  doc: Document = document,
  win: Window | undefined = typeof window === "undefined" ? undefined : window
): void {
  if (typeof doc === "undefined") return;
  doc.documentElement.classList.toggle(
    "dark",
    resolveTheme(state.theme, prefersDarkFrom(win)) === "dark"
  );
  const space = state.spaceTone ? state.space : "work";
  if (doc.body !== null) doc.body.dataset["space"] = space;
  doc.documentElement.dataset["space"] = space;
  if (doc.body !== null) doc.body.dataset["accent"] = state.accent;
  doc.documentElement.dataset["accent"] = state.accent;
}

/** 在 ShellLayout 挂载期间订阅壳态并同步到 document。 */
export function useShellDocumentSync(): void {
  useEffect(() => {
    if (typeof document === "undefined") return;
    const savedTone = readSpaceTonePref();
    if (savedTone !== null && savedTone !== useShellStore.getState().spaceTone) {
      useShellStore.setState({ spaceTone: savedTone });
    }
    const apply = (s: ShellState): void => {
      applyShellDocument(s);
    };
    apply(useShellStore.getState());
    // 仅需 theme/space/accent/spaceTone 变化；zustand subscribe 在每次 set 都会回调，开销可忽略。
    return useShellStore.subscribe((state, prev) => {
      if (
        state.theme !== prev.theme ||
        state.space !== prev.space ||
        state.accent !== prev.accent ||
        state.spaceTone !== prev.spaceTone
      ) {
        apply(state);
      }
    });
  }, []);
}
