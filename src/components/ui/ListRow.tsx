// components/ui/ListRow.tsx — 资源列表行（docs/ui-redesign.md §6）
//
// 结构固定为 前导 / 标题+meta / 动作。根节点用 div 而不是 button：
// 行内右侧常放「编辑/删除」按钮，button 里嵌 button 是非法 HTML。
// 可点击时补 role/tabIndex/键盘事件，保持键盘可达。

import type { KeyboardEvent, ReactNode } from "react";
import clsx from "clsx";

export interface ListRowProps {
  leading?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  active?: boolean;
  onClick?: () => void;
  className?: string;
}

export function ListRow({
  leading,
  title,
  meta,
  actions,
  active = false,
  onClick,
  className,
}: ListRowProps) {
  const clickable = onClick !== undefined;

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (onClick === undefined) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    }
  };

  return (
    <div
      data-testid="ui-list-row"
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      aria-current={active ? "true" : undefined}
      onClick={onClick}
      onKeyDown={handleKeyDown}
      className={clsx(
        "flex items-center gap-sp-3 border-l-2 px-sp-3 py-sp-2 transition-colors",
        active
          ? "border-blue-500 bg-blue-50 text-blue-600"
          : "border-transparent text-ink hover:bg-surface-2",
        clickable &&
          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200",
        className
      )}
    >
      {leading !== undefined && (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center text-ink-mute">
          {leading}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-fs-13 font-medium">{title}</span>
        {meta !== undefined && (
          <span
            className={clsx(
              "mt-0.5 block truncate text-fs-11",
              active ? "text-blue-600" : "text-ink-mute"
            )}
          >
            {meta}
          </span>
        )}
      </span>
      {actions !== undefined && (
        <span className="flex shrink-0 items-center gap-sp-1" onClick={(e) => e.stopPropagation()}>
          {actions}
        </span>
      )}
    </div>
  );
}
