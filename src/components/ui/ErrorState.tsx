// components/ui/ErrorState.tsx — 错态（docs/ui-redesign.md §1.4）
//
// role="alert"：错误通常发生在异步动作之后，读屏需要立即播报，而不是等
// 用户 Tab 到这块内容才发现。没有 onRetry 时不渲染重试按钮——给一个点了
// 没反应的按钮比不给更糟。

import type { ReactNode } from "react";
import { AlertCircle } from "lucide-react";
import clsx from "clsx";
import { Button } from "./Button";

export interface ErrorStateProps {
  message: ReactNode;
  onRetry?: () => void;
  /** 重试按钮文案；不传用默认值，需要多语言时由调用方传入 */
  retryLabel?: string;
  className?: string;
}

export function ErrorState({ message, onRetry, retryLabel = "重试", className }: ErrorStateProps) {
  return (
    <div
      role="alert"
      data-testid="ui-error-state"
      className={clsx(
        "flex flex-col items-center justify-center gap-sp-3 px-sp-5 py-sp-6 text-center",
        className
      )}
    >
      <AlertCircle aria-hidden="true" className="h-6 w-6 text-danger" />
      <p className="max-w-[420px] text-fs-13 leading-lh-body text-ink">{message}</p>
      {onRetry !== undefined && (
        <Button size="sm" variant="ghost" onClick={onRetry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
