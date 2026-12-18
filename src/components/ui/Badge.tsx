// components/ui/Badge.tsx — 徽标与状态点（docs/ui-redesign.md §6）
//
// tone 收敛成五档语义色，不允许面板传十六进制：同一层级的「成功」在
// 深色/浅色下必须是同一个概念色，否则侧栏和面板之间会出现两种绿。

import type { ReactNode } from "react";
import clsx from "clsx";

export type Tone = "neutral" | "blue" | "success" | "warning" | "danger";

const BADGE_TONE: Record<Tone, string> = {
  neutral: "border-line bg-surface-2 text-ink-dim",
  blue: "border-transparent bg-blue-50 text-blue-600",
  success: "border-transparent bg-success-bg text-success",
  warning: "border-transparent bg-warning-bg text-warning",
  danger: "border-transparent bg-danger-bg text-danger",
};

const DOT_TONE: Record<Tone, string> = {
  neutral: "bg-ink-mute",
  blue: "bg-blue-500",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
};

export interface BadgeProps {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}

export function Badge({ tone = "neutral", children, className }: BadgeProps) {
  return (
    <span
      data-testid="ui-badge"
      className={clsx(
        "inline-flex items-center gap-sp-1 rounded-[var(--radius-sm)] border px-sp-2 py-[1px]",
        "text-fs-11 font-medium leading-lh-tight",
        BADGE_TONE[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

export interface StatusDotProps {
  tone?: Tone;
  /** 给读屏用的状态文字；纯装饰时省略 */
  label?: string | undefined;
  /** 运行中可加呼吸动画 */
  pulse?: boolean;
  className?: string;
}

export function StatusDot({ tone = "neutral", label, pulse = false, className }: StatusDotProps) {
  return (
    <span
      data-testid="ui-status-dot"
      role={label !== undefined ? "img" : undefined}
      aria-label={label}
      className={clsx(
        "inline-block h-2 w-2 shrink-0 rounded-full",
        DOT_TONE[tone],
        pulse && "animate-pulse",
        className
      )}
    />
  );
}
