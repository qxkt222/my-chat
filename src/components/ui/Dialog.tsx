// components/ui/Dialog.tsx — 模态对话框（docs/ui-redesign.md §6）
//
// 必须满足的三件事，缺一不可：
//   1. 打开时把焦点送进弹层（否则键盘用户还停在背后的页面上）；
//   2. Tab / Shift+Tab 在弹层内循环（焦点陷阱），不会跑到背后的按钮；
//   3. Esc 关闭 + 关闭后把焦点还给触发元素。
// 用 createPortal 挂到 body：面板里常有 overflow/transform 容器，直接渲染会
// 被裁切或层叠上下文压住。

import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import clsx from "clsx";
import { useEscapeClose } from "@/hooks/useEscapeClose";
import { IconButton } from "./IconButton";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  footer?: ReactNode;
  /** 弹层宽度（px），默认 480 */
  width?: number | string;
  children?: ReactNode;
  className?: string;
  /** 右上角关闭按钮的读屏名称；多语言场景由调用方传入 */
  closeLabel?: string;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

export function Dialog({
  open,
  onClose,
  title,
  footer,
  width = 480,
  children,
  className,
  closeLabel = "关闭",
}: DialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // Esc 走统一层级栈：多层弹层叠加时只有最上层响应
  useEscapeClose(open ? onClose : undefined);

  // 打开时聚焦首个可交互元素，关闭时把焦点还回原处
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    if (panel) {
      const first = panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (first ?? panel).focus();
    }
    return () => {
      previous?.focus();
    };
  }, [open]);

  // 焦点陷阱：Tab 到末尾回到开头，Shift+Tab 到开头跳到末尾
  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) {
      e.preventDefault();
      return;
    }
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-sp-5"
      // 用 mousedown 判断「点的是遮罩本身」：在弹层里按下、拖到外面松开不应误关
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="ui-dialog"
        onKeyDown={handleKeyDown}
        style={{ width, maxWidth: "calc(100vw - 32px)" }}
        className={clsx(
          "flex max-h-[calc(100vh-64px)] flex-col overflow-hidden rounded-[var(--radius-lg)]",
          "border border-line bg-surface text-ink shadow-[var(--shadow-pop)] outline-none",
          className
        )}
      >
        <header className="flex shrink-0 items-center justify-between gap-sp-3 border-b border-line px-sp-4 py-sp-3">
          <h2 id={titleId} className="min-w-0 truncate text-fs-15 font-semibold text-ink">
            {title}
          </h2>
          <IconButton
            icon={<X className="h-4 w-4" />}
            label={closeLabel}
            size="sm"
            onClick={onClose}
          />
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-sp-4 text-fs-13 leading-lh-body text-ink">
          {children}
        </div>
        {footer !== undefined && (
          <footer className="flex shrink-0 items-center justify-end gap-sp-2 border-t border-line px-sp-4 py-sp-3">
            {footer}
          </footer>
        )}
      </div>
    </div>,
    document.body
  );
}
