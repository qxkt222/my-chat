// components/ui/ActivityRow.tsx — 活动/任务行（docs/ui-redesign.md §6）
//
// status 是语义值而不是颜色：调用方只说「运行中/失败」，由这里决定用哪个
// token，保证工作台、状态栏、团队面板里的同一个状态长得完全一样。

import type { ReactNode } from "react";
import clsx from "clsx";
import { StatusDot, type Tone } from "./Badge";

export type ActivityStatus = "idle" | "running" | "success" | "error";

const STATUS_TONE: Record<ActivityStatus, Tone> = {
  idle: "neutral",
  running: "blue",
  success: "success",
  error: "danger",
};

export interface ActivityRowProps {
  status: ActivityStatus;
  name: ReactNode;
  time?: ReactNode;
  className?: string;
}

export function ActivityRow({ status, name, time, className }: ActivityRowProps) {
  return (
    <div
      data-testid="ui-activity-row"
      className={clsx("flex items-center gap-sp-2 px-sp-3 py-sp-2 text-fs-12 text-ink", className)}
    >
      <StatusDot
        tone={STATUS_TONE[status]}
        pulse={status === "running"}
        label={status === "running" ? "运行中" : undefined}
      />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {time !== undefined && <span className="shrink-0 text-fs-11 text-ink-mute">{time}</span>}
    </div>
  );
}
