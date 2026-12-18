// components/ui/EmptyState.tsx — 空态（docs/ui-redesign.md §1.4：三态齐全）
//
// 空态必须给出「下一步能做什么」。action 是可选插槽：列表为空时通常放
// 「新建」按钮，筛选无结果时留空（因为新建也救不了这次筛选）。

import type { ReactNode } from "react";
import clsx from "clsx";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      role="status"
      data-testid="ui-empty-state"
      className={clsx(
        "flex flex-col items-center justify-center gap-sp-3 px-sp-5 py-sp-6 text-center",
        className
      )}
    >
      {icon !== undefined && <div className="text-ink-mute">{icon}</div>}
      <p className="text-fs-15 font-medium text-ink">{title}</p>
      {description !== undefined && (
        <p className="max-w-[360px] text-fs-12 leading-lh-body text-ink-mute">{description}</p>
      )}
      {action !== undefined && <div className="pt-sp-1">{action}</div>}
    </div>
  );
}
