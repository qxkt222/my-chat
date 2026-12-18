// components/ui/Breadcrumb.tsx — 面包屑（docs/ui-redesign.md §3.3 / §6）
//
// 中间层优先用真实 <a href="#/...">：支持中键新开与深链，这是「一个导航源」
// 的硬要求；只有调用方明确给 onClick 时才退化成按钮。末项是当前面板，
// 用 aria-current="page" 标出且不可点。

import type { ReactNode } from "react";
import clsx from "clsx";

export interface BreadcrumbItem {
  label: ReactNode;
  /** hash 深链；给了就渲染成 <a> */
  href?: string;
  onClick?: () => void;
}

export interface BreadcrumbProps {
  items: BreadcrumbItem[];
  className?: string;
}

export function Breadcrumb({ items, className }: BreadcrumbProps) {
  return (
    <nav aria-label="面包屑" data-testid="ui-breadcrumb" className={clsx("min-w-0", className)}>
      <ol className="flex items-center gap-sp-2 text-fs-12">
        {items.map((item, i) => {
          const last = i === items.length - 1;
          return (
            <li key={i} className="flex min-w-0 items-center gap-sp-2">
              {i > 0 && (
                <span aria-hidden="true" className="text-ink-mute">
                  /
                </span>
              )}
              {last ? (
                <span aria-current="page" className="truncate font-medium text-ink">
                  {item.label}
                </span>
              ) : item.href !== undefined ? (
                <a
                  href={item.href}
                  className="truncate text-ink-mute transition-colors hover:text-blue-600"
                >
                  {item.label}
                </a>
              ) : item.onClick !== undefined ? (
                <button
                  type="button"
                  onClick={item.onClick}
                  className="truncate text-ink-mute transition-colors hover:text-blue-600"
                >
                  {item.label}
                </button>
              ) : (
                <span className="truncate text-ink-mute">{item.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
