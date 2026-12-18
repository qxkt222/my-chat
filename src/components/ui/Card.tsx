// components/ui/Card.tsx — 白卡片与分区卡片（docs/ui-redesign.md §6）
//
// 两者结构相同，差别只在层级：Card 用于普通内容块，SectionCard 用在面板里
// 再切一块「设置区/列表区」，边框更重一档，让用户一眼看出分节。

import type { ReactNode } from "react";
import clsx from "clsx";

export interface CardProps {
  title?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  bodyClassName?: string;
}

interface ShellProps extends CardProps {
  testId: string;
  emphasis: boolean;
}

function CardShell({
  title,
  actions,
  children,
  className,
  bodyClassName,
  testId,
  emphasis,
}: ShellProps) {
  // 没有标题也没有动作时不画表头，否则会多出一条空的分隔线
  const hasHead = title !== undefined || actions !== undefined;

  return (
    <section
      data-testid={testId}
      className={clsx(
        "overflow-hidden rounded-[var(--radius-lg)] border bg-surface",
        emphasis ? "border-line-strong" : "border-line",
        className
      )}
    >
      {hasHead && (
        <header
          className={clsx(
            "flex items-center justify-between gap-sp-3 border-b border-line px-sp-4 py-sp-3",
            emphasis && "bg-surface-2"
          )}
        >
          {title !== undefined && (
            <h3 className="min-w-0 truncate text-fs-13 font-semibold text-ink">{title}</h3>
          )}
          {actions !== undefined && (
            <div className="flex shrink-0 items-center gap-sp-2">{actions}</div>
          )}
        </header>
      )}
      <div className={clsx("p-sp-4 text-fs-13 text-ink", bodyClassName)}>{children}</div>
    </section>
  );
}

export function Card(props: CardProps) {
  return <CardShell {...props} testId="ui-card" emphasis={false} />;
}

export function SectionCard(props: CardProps) {
  return <CardShell {...props} testId="ui-section-card" emphasis />;
}
