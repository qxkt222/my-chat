// shell/useGlobalKeymap.ts — 全局快捷键监听（FC-14）：调 keymap.resolveKeyAction，把命中绑定分派到壳动作。
// Ctrl+1..7 / Ctrl+, 跳面板；Ctrl+K 命令面板；Ctrl+Shift+F 全局搜索（命令面板搜索段）；Alt+1/2 空间；
// Ctrl+B 侧栏；Ctrl+N 面板上下文新建（派发 window CustomEvent "mc:panel-new"，面板可 preventDefault 接管）；
// Ctrl+\\ 检查器；Ctrl+Shift+L 深浅色；Ctrl+Alt+1..9 固定项；Esc 归浮层自行处理。
// 用户覆盖：每次按键经 prefs.loadKeymapOverrides 读取（mychat_shell.keymap，规范键；旧 mc_shell_keymap 兜底）。

import { useEffect } from "react";
import { t } from "@/lib/i18n";
import { resolveKeyAction } from "./keymap";
import { loadKeymapOverrides } from "./prefs";
import { useShellStore } from "./state/shellStore";
import { uiServices } from "./ui-services";

/** 面板上下文「新建」事件名（Ctrl+N；面板在挂载期间监听并可 preventDefault 接管）。 */
export const PANEL_NEW_EVENT = "mc:panel-new";

export interface PanelNewEventDetail {
  panelId: string | null;
}

/** 主题循环：light → dark → system → light。 */
export function cycleThemePreference(): void {
  const store = useShellStore.getState();
  store.setTheme(store.theme === "light" ? "dark" : store.theme === "dark" ? "system" : "light");
}

/** 派发面板上下文「新建」；返回是否被面板接管（preventDefault）。 */
export function dispatchPanelNew(panelId: string | null): boolean {
  if (typeof window === "undefined") return false;
  const event = new CustomEvent<PanelNewEventDetail>(PANEL_NEW_EVENT, {
    detail: { panelId },
    cancelable: true,
  });
  return !window.dispatchEvent(event);
}

/** 分派一个绑定的壳动作（测试可直接调用）。 */
export function dispatchShellBinding(binding: ReturnType<typeof resolveKeyAction>): boolean {
  if (binding === null) return false;
  const store = useShellStore.getState();
  const leaveOverlay = (): void => {
    if (store.paletteOpen) store.closePalette();
  };
  switch (binding.action) {
    case "palette.open":
      store.togglePalette();
      return true;
    case "search.open":
      // Ctrl+Shift+F：命令面板直达搜索段（03 §1.3）。
      store.openPalette({ mode: "search" });
      return true;
    case "space.work":
      store.setSpace("work");
      return true;
    case "space.entertain":
      store.setSpace("entertain");
      return true;
    case "sidebar.toggle":
      store.toggleSidebar();
      return true;
    case "inspector.toggle":
      store.toggleInspector();
      return true;
    case "theme.toggle":
      cycleThemePreference();
      return true;
    case "panel.new": {
      const handled = dispatchPanelNew(store.activePanelId);
      if (!handled) uiServices.toast("info", t("shells.shortcut.newHint"));
      return true;
    }
    case "panel.navigate":
      if (binding.panelId !== undefined) {
        leaveOverlay();
        uiServices.navigate(`#/${binding.panelId}`);
        return true;
      }
      return false;
    case "pinned.navigate": {
      const slot = binding.slot ?? 0;
      const target = store.pinned[slot - 1];
      if (target !== undefined) {
        leaveOverlay();
        uiServices.navigate(`#/${target}`);
        return true;
      }
      return false;
    }
    default:
      return false;
  }
}

/** 在壳根组件里安装全局 keydown 监听（单例；卸载即摘除）。 */
export function useGlobalKeymap(): void {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const binding = resolveKeyAction(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          metaKey: event.metaKey,
          isComposing: event.isComposing,
          repeat: event.repeat,
        },
        { overrides: loadKeymapOverrides(), target: event.target }
      );
      if (binding === null) return;
      // Esc 留给浮层；其余命中绑定阻止浏览器默认行为（如 Ctrl+N 新窗口、Ctrl+B 书签栏）。
      if (dispatchShellBinding(binding)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}
