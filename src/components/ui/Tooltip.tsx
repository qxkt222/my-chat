// components/ui/Tooltip.tsx — 轻量提示（docs/ui-redesign.md §6）
//
// 不用 title 属性：title 的显示延迟不可控、深色下样式游离，也无法被键盘
// 用户可靠触发。这里在 hover / focus-within 时渲染一个 role=tooltip 的气泡，
// 纯展示、不拦截鼠标（pointer-events-none）。
// 为什么用 state 而不是纯 CSS：纯 CSS 的 group-hover 在测试里无法断言，
// 用 state 也让「失焦即隐藏」的行为明确。

import { useState, type ReactNode } from "react";
import clsx from "clsx";

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Tooltip({ content, children, className }: TooltipProps) {
  const [open, setOpen] = useState(false);

  return (
    <span
      data-testid="ui-tooltip"
      className={clsx("relative inline-flex", className)}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open && (
        <span
          role="tooltip"
          className={clsx(
            "pointer-events-none absolute left-1/2 top-full z-[70] mt-sp-1 -translate-x-1/2",
            "whitespace-nowrap rounded-[var(--radius-sm)] bg-ink px-sp-2 py-sp-1",
            "text-fs-11 leading-lh-tight text-surface shadow-[var(--shadow-pop)]"
          )}
        >
          {content}
        </span>
      )}
    </span>
  );
}
