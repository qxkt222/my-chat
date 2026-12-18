// components/ui/LoadingState.tsx — 载态与骨架屏（docs/ui-redesign.md §6）
//
// 载态分两种：已知内容形状时用 Skeleton（减少布局跳动），形状不确定或
// 动作很短时用 LoadingState（一行转圈 + 文案）。aria-live=polite 让读屏
// 在加载结束时自然过渡，而不是抢断当前播报。

import clsx from "clsx";

export interface LoadingStateProps {
  message?: string;
  className?: string;
}

export function LoadingState({ message, className }: LoadingStateProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={message ?? "加载中"}
      data-testid="ui-loading-state"
      className={clsx(
        "flex items-center justify-center gap-sp-2 py-sp-5 text-fs-12 text-ink-mute",
        className
      )}
    >
      <span
        aria-hidden="true"
        className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-200 border-t-blue-500"
      />
      {message !== undefined && <span>{message}</span>}
    </div>
  );
}

export interface SkeletonProps {
  /** 占位行数，默认 3 */
  rows?: number;
  className?: string;
}

export function Skeleton({ rows = 3, className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      data-testid="ui-skeleton"
      className={clsx("flex flex-col gap-sp-2", className)}
    >
      {Array.from({ length: Math.max(0, rows) }, (_, i) => (
        <div
          key={i}
          data-testid="ui-skeleton-row"
          className="h-4 animate-pulse rounded-[var(--radius-sm)] bg-surface-2"
        />
      ))}
    </div>
  );
}
