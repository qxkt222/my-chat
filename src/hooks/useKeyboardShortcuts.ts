import { useEffect } from "react";
import { isPanelAvailable, ROUTES, SHORTCUTS, type PanelId } from "@/router/routes";

export interface Shortcut {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  handler: (e: KeyboardEvent) => void;
  description: string;
}

/**
 * 全局快捷键注册。修饰符精确匹配：未要求的修饰键若被按下则不算命中
 * （否则 Ctrl+K 时会误触发所有无 ctrl 的快捷键）。
 */
export function useKeyboardShortcuts(scDefs: Shortcut[]) {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      for (const sc of scDefs) {
        const keyMatch = e.key.toLowerCase() === sc.key.toLowerCase();
        const ctrl = e.ctrlKey || e.metaKey;
        const shift = e.shiftKey;
        const alt = e.altKey;
        const ctrlMatch = sc.ctrl ? ctrl : !ctrl;
        const shiftMatch = sc.shift ? shift : !shift;
        const altMatch = sc.alt ? alt : !alt;
        if (keyMatch && ctrlMatch && shiftMatch && altMatch) {
          e.preventDefault();
          sc.handler(e);
          return;
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [scDefs]);
}

type Navigate = (panel: PanelId, params?: Record<string, string>) => void;
type Translate = (key: string) => string;

/** "Ctrl+Shift+1" → { ctrl, shift, alt, key }。组合串来自 router/routes 的冻结表。 */
function splitCombo(combo: string): {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
} {
  const parts = combo.split("+");
  const key = parts.pop() ?? "";
  return {
    ctrl: parts.includes("Ctrl"),
    shift: parts.includes("Shift"),
    alt: parts.includes("Alt"),
    key,
  };
}

/**
 * Ctrl+1..7 / Ctrl+, → 面板。数据来自 router/routes.SHORTCUTS，避免第二份
 * 清单；返回 Shortcut[] 由 App 并入同一个全局监听器（不另开 listener，
 * 否则两个监听器会抢事件、顺序还不稳定）。
 */
export function buildPanelShortcuts(navigate: Navigate, t: Translate): Shortcut[] {
  return Object.entries(SHORTCUTS).map(([combo, panel]) => {
    const mods = splitCombo(combo);
    return {
      key: mods.key,
      ctrl: mods.ctrl,
      shift: mods.shift,
      alt: mods.alt,
      description: t(ROUTES[panel]?.labelKey ?? panel),
      handler: () => {
        // 面板被停用/加载失败时不触发切换（navigate 本身也有兜底守卫）。
        if (!isPanelAvailable(panel)) return;
        navigate(panel);
      },
    };
  });
}
