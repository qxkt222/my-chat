// games/engine/useGameInput.ts — 容器级键盘输入 hook（契约 §5）
//
// 用法：
//   const { ref, onKeyDown, focus } = useGameInput((key, e) => { ... });
//   <div ref={ref} tabIndex={0} onKeyDown={onKeyDown} className="focus:outline-none">…</div>
//
// 口径：
// - 挂载后自动聚焦容器；focus() 重新聚焦。
// - onKeyDown 先 stopPropagation()，阻止冒泡到 window 触发全局快捷键；
//   不调用 stopImmediatePropagation（不影响弹窗 Esc 栈）。
// - 输入法组合中（isComposing）、纯修饰键单独按下、目标为输入控件
//   （INPUT/TEXTAREA/SELECT/contenteditable）时忽略。
// - 方向键与空格 preventDefault()，避免页面滚动。
// - 传给 onKey 的 key 已归一化（normalizeKey：单字符小写、" " → "Space"）。
// - options.enabled === false 时整个忽略（例如暂停/键位编辑打开时）。

import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { normalizeKey } from "@/games/keymap";

export interface GameInputOptions {
  enabled?: boolean;
}

export interface GameInputResult {
  ref: RefObject<HTMLDivElement | null>;
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  focus: () => void;
}

const PREVENT_DEFAULT_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "];
const MODIFIER_KEYS = ["Shift", "Control", "Alt", "Meta"];

type ComposingKeyboardEvent = KeyboardEvent & { isComposing?: boolean };

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  let el: Element | null =
    typeof Element !== "undefined" && target instanceof Element ? target : null;
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  // 浏览器用 isContentEditable；jsdom 不实现它，按 contenteditable 属性向上兜底
  while (el) {
    const html = el as HTMLElement;
    if (html.isContentEditable === true) return true;
    const attr = el.getAttribute("contenteditable");
    if (attr !== null && attr.toLowerCase() !== "false") return true;
    el = el.parentElement;
  }
  return false;
}

export function useGameInput(
  onKey: (key: string, e: KeyboardEvent) => void,
  options?: GameInputOptions
): GameInputResult {
  const enabled = options?.enabled !== false;
  const ref = useRef<HTMLDivElement | null>(null);

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>): void => {
      if (!enabled) return;
      e.stopPropagation();

      const native = e.nativeEvent as ComposingKeyboardEvent;
      const composing =
        (e as unknown as ComposingKeyboardEvent).isComposing === true ||
        native.isComposing === true;
      if (composing) return;

      if (isEditableTarget(e.target)) return;
      if (MODIFIER_KEYS.includes(e.key)) return;
      if (PREVENT_DEFAULT_KEYS.includes(e.key)) e.preventDefault();

      onKey(normalizeKey(e.key), native);
    },
    [enabled, onKey]
  );

  const focus = useCallback((): void => {
    ref.current?.focus();
  }, []);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  return { ref, onKeyDown, focus };
}
