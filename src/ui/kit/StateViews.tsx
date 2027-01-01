// ui/kit/StateViews.tsx — 空 / 载 / 错 三态基础件（03 §2.4 L2 kit；W7-A 补齐视觉细节）。

import type { CSSProperties, ReactNode } from "react";
import clsx from "clsx";
import css from "./kit.module.css";

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
  testId?: string;
}

/** 空态：标题 + 说明 + 可选 CTA。 */
export function EmptyState(props: EmptyStateProps): ReactNode {
  const { title, description, icon, action, className, testId } = props;
  return (
    <div className={clsx(css.state, className)} data-testid={testId ?? "empty-state"}>
      {icon !== undefined && <div className={css.stateIcon}>{icon}</div>}
      <h3 className={css.stateTitle}>{title}</h3>
      {description !== undefined && <p className={css.stateDesc}>{description}</p>}
      {action !== undefined && <div className={css.stateActions}>{action}</div>}
    </div>
  );
}

export interface ErrorStateProps {
  title: string;
  message?: string;
  code?: string;
  actions?: ReactNode;
  className?: string;
  testId?: string;
}

/** 错误态：标题 + 错误码 + 说明 + 操作。 */
export function ErrorState(props: ErrorStateProps): ReactNode {
  const { title, message, code, actions, className, testId } = props;
  return (
    <div
      className={clsx(css.state, css.error, className)}
      role="alert"
      data-testid={testId ?? "error-state"}
    >
      <h3 className={css.stateTitle}>{title}</h3>
      {code !== undefined && <span className={css.stateCode}>{code}</span>}
      {message !== undefined && <p className={css.stateDesc}>{message}</p>}
      {actions !== undefined && <div className={css.stateActions}>{actions}</div>}
    </div>
  );
}

export interface LoadingStateProps {
  label?: string;
  className?: string;
  testId?: string;
}

/** 加载态。 */
export function LoadingState(props: LoadingStateProps): ReactNode {
  const { label, className, testId } = props;
  return (
    <div
      className={clsx(css.state, className)}
      role="status"
      aria-busy="true"
      data-testid={testId ?? "loading-state"}
    >
      {label !== undefined && <span className={css.stateDesc}>{label}</span>}
    </div>
  );
}

export interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  radius?: string;
  lines?: number;
  className?: string;
}

/** 骨架块（单条或若干行）。 */
export function Skeleton(props: SkeletonProps): ReactNode {
  const { width = "100%", height = 14, radius, lines, className } = props;
  const barStyle = (w: string | number, h: string | number): CSSProperties => ({
    width: w,
    height: h,
    ...(radius === undefined ? {} : { borderRadius: radius }),
  });
  if (lines !== undefined && lines > 1) {
    return (
      <div className={clsx(css.skeletonGroup, className)} aria-hidden="true" data-testid="skeleton">
        {Array.from({ length: lines }, (_, i) => (
          <div
            key={i}
            className={css.skeletonBar}
            style={barStyle(i === lines - 1 ? "60%" : "100%", height)}
          />
        ))}
      </div>
    );
  }
  return (
    <div
      className={clsx(css.skeletonBar, className)}
      style={barStyle(width, height)}
      aria-hidden="true"
      data-testid="skeleton"
    />
  );
}
