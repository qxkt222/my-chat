// components/ui/Switch.tsx — 开关（docs/ui-redesign.md §6）
//
// 用 <button role="switch" aria-checked>，而不是 checkbox：开关表达的是
// 「立即生效」，空格/回车都应触发；aria-checked 让读屏播报开/关状态。

import type { ReactNode } from "react";
import clsx from "clsx";

export type SwitchSize = "sm" | "md";

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  /** 没有可见 label 时用它给读屏命名 */
  ariaLabel?: string;
  disabled?: boolean;
  size?: SwitchSize;
  className?: string;
}

const TRACK_SIZE: Record<SwitchSize, string> = {
  sm: "h-4 w-8",
  md: "h-5 w-9",
};

const THUMB_SIZE: Record<SwitchSize, string> = {
  sm: "h-3 w-3",
  md: "h-4 w-4",
};

const THUMB_ON: Record<SwitchSize, string> = {
  sm: "translate-x-4",
  md: "translate-x-4",
};

export function Switch({
  checked,
  onChange,
  label,
  ariaLabel,
  disabled = false,
  size = "md",
  className,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      data-testid="ui-switch"
      className={clsx(
        "inline-flex items-center gap-sp-2 text-fs-13 text-ink",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
    >
      <span
        aria-hidden="true"
        className={clsx(
          "relative inline-flex shrink-0 items-center rounded-full p-0.5 transition-colors",
          TRACK_SIZE[size],
          checked ? "bg-blue-500" : "bg-line-strong"
        )}
      >
        <span
          className={clsx(
            "rounded-full bg-on-accent shadow-[var(--shadow-pop)] transition-transform",
            THUMB_SIZE[size],
            checked ? THUMB_ON[size] : "translate-x-0"
          )}
        />
      </span>
      {label !== undefined && <span>{label}</span>}
    </button>
  );
}
