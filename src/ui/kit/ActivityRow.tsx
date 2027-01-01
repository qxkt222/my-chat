// ui/kit/ActivityRow.tsx — 活动/作业行（后台任务、团队成员、运行中条目）。
// W7-A：补齐状态点（StateDot：running→ongoing / done→done / error→error / idle→idle）与进度条。

import type { ReactNode } from "react";
import clsx from "clsx";
import { StateDot } from "@/ui/primitives";
import css from "./kit.module.css";

export type ActivityStatus = "idle" | "running" | "done" | "error";

export interface ActivityRowProps {
  label: ReactNode;
  detail?: ReactNode;
  active?: boolean;
  /** 运行态（缺省 idle；active 为 true 且未给 status 时视为 running）。 */
  status?: ActivityStatus;
  /** 进度 0..100（提供时显示进度条）。 */
  progress?: number;
  leading?: ReactNode;
  trailing?: ReactNode;
  className?: string;
  testId?: string;
}

const DOT_STATE: Record<ActivityStatus, "idle" | "ongoing" | "done" | "error"> = {
  idle: "idle",
  running: "ongoing",
  done: "done",
  error: "error",
};

export function ActivityRow(props: ActivityRowProps): ReactNode {
  const {
    label,
    detail,
    active = false,
    status,
    progress,
    leading,
    trailing,
    className,
    testId,
  } = props;
  const effective: ActivityStatus = status ?? (active ? "running" : "idle");
  const pct = progress === undefined ? null : Math.max(0, Math.min(100, progress));
  return (
    <div
      className={clsx(css.activityRow, className)}
      data-active={active ? "true" : undefined}
      data-status={effective}
      data-testid={testId ?? "activity-row"}
    >
      {leading}
      <StateDot state={DOT_STATE[effective]} />
      <span className={css.listRowBody}>
        <span className={css.listRowTitle}>{label}</span>
        {detail !== undefined && <span className={css.listRowSub}>{detail}</span>}
        {pct !== null && (
          <span
            className={css.activityProgress}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
            data-testid="activity-progress"
          >
            <span className={css.activityProgressFill} style={{ width: `${pct}%` }} />
          </span>
        )}
      </span>
      {trailing}
    </div>
  );
}
