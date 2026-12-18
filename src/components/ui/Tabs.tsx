// components/ui/Tabs.tsx — 分段切换（docs/ui-redesign.md §6）
//
// 语义按 WAI-ARIA tabs 写：容器 role=tablist、每项 role=tab + aria-selected。
// 这里不实现 tabpanel 的 aria-controls/aria-labelledby——面板由调用方渲染，
// 组件只负责「选中项」这一件事，避免偷偷接管内容区。

import type { ReactNode } from "react";
import clsx from "clsx";

export interface TabItem {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (value: string) => void;
  /** tablist 的读屏名称，例如「设置分区」 */
  ariaLabel?: string;
  className?: string;
}

export function Tabs({ items, value, onChange, ariaLabel, className }: TabsProps) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      data-testid="ui-tabs"
      className={clsx(
        "inline-flex items-center gap-sp-1 rounded-[var(--radius-md)] bg-surface-2 p-sp-1",
        className
      )}
    >
      {items.map((item) => {
        const selected = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={selected}
            disabled={item.disabled}
            onClick={() => onChange(item.value)}
            className={clsx(
              "inline-flex items-center gap-sp-1 rounded-[var(--radius-sm)] px-sp-3 py-sp-1",
              "text-fs-12 font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200",
              "disabled:cursor-not-allowed disabled:opacity-50",
              selected ? "bg-surface text-blue-600" : "text-ink-dim hover:text-ink"
            )}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
