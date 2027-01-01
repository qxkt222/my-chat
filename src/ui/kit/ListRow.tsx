// ui/kit/ListRow.tsx — 通用列表行（侧栏/命令面板/通知共用；可点击时为 button）。

import type { ReactNode } from "react";
import clsx from "clsx";
import css from "./kit.module.css";

export interface ListRowProps {
  title: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  active?: boolean;
  selected?: boolean;
  onClick?: () => void;
  className?: string;
  testId?: string;
  titleAttr?: string;
}

export function ListRow(props: ListRowProps): ReactNode {
  const {
    title,
    subtitle,
    leading,
    trailing,
    active = false,
    selected = false,
    onClick,
    className,
    testId,
    titleAttr,
  } = props;
  const body = (
    <>
      {leading !== undefined && <span className={css.listRowLeading}>{leading}</span>}
      <span className={css.listRowBody}>
        <span className={css.listRowTitle}>{title}</span>
        {subtitle !== undefined && <span className={css.listRowSub}>{subtitle}</span>}
      </span>
      {trailing !== undefined && <span className={css.listRowTrailing}>{trailing}</span>}
    </>
  );
  if (onClick !== undefined) {
    return (
      <button
        type="button"
        className={clsx(css.listRow, className)}
        data-active={active ? "true" : undefined}
        aria-selected={selected}
        onClick={onClick}
        data-testid={testId}
        title={titleAttr}
      >
        {body}
      </button>
    );
  }
  return (
    <div
      className={clsx(css.listRow, className)}
      data-active={active ? "true" : undefined}
      aria-selected={selected}
      data-testid={testId}
      title={titleAttr}
    >
      {body}
    </div>
  );
}
