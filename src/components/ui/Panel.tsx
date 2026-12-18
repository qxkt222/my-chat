// components/ui/Panel.tsx — 面板外壳（docs/ui-redesign.md §4.4 / §6）
//
// 面板之间有统一的头（标题+副标题+右侧动作）和可滚动主体。统一外壳的意义
// 是让 17 个面板的滚动容器行为一致：头部固定、主体 min-h-0 + overflow-auto，
// 否则 flex 子项默认 min-height:auto，长列表会把整页撑破而不是内部滚动。

import type { ReactNode } from "react";
import clsx from "clsx";

export interface PanelProps {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  bodyClassName?: string;
}

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
}: PanelProps) {
  return (
    <section
      data-testid="ui-panel"
      className={clsx("flex min-h-0 flex-1 flex-col bg-canvas", className)}
    >
      <header className="flex shrink-0 items-start justify-between gap-sp-3 border-b border-line bg-surface px-sp-5 py-sp-3">
        <div className="min-w-0">
          <h2 className="truncate text-fs-18 font-semibold leading-lh-tight text-ink">{title}</h2>
          {subtitle !== undefined && (
            <p className="mt-sp-1 truncate text-fs-12 text-ink-mute">{subtitle}</p>
          )}
        </div>
        {actions !== undefined && (
          <div className="flex shrink-0 items-center gap-sp-2 pt-sp-1">{actions}</div>
        )}
      </header>
      <div className={clsx("min-h-0 flex-1 overflow-auto p-sp-5", bodyClassName)}>{children}</div>
    </section>
  );
}
