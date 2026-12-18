// components/ui/IconButton.tsx — 工具栏图标按钮（docs/ui-redesign.md §6）
//
// label 是必填项而不是可选：纯图标按钮没有可见文字，若不强制提供
// aria-label，读屏用户只会听到「按钮」。

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import clsx from "clsx";

export type IconButtonSize = "sm" | "md";

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 图标节点（通常是一个 lucide 图标） */
  icon: ReactNode;
  /** 无障碍名称，同时作为 title 提示 */
  label: string;
  size?: IconButtonSize;
}

const SIZE_CLASS: Record<IconButtonSize, string> = {
  sm: "h-7 w-7",
  md: "h-8 w-8",
};

const BASE_CLASS =
  "inline-flex shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-ink-dim transition-colors " +
  "hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200 " +
  "disabled:pointer-events-none disabled:opacity-50";

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, size = "md", className, type, ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      type={type ?? "button"}
      aria-label={label}
      title={label}
      data-testid="ui-icon-button"
      className={clsx(BASE_CLASS, SIZE_CLASS[size], className)}
      {...rest}
    >
      {icon}
    </button>
  );
});
