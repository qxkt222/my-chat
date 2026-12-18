// components/ui/Input.tsx — 统一单行输入框（docs/ui-redesign.md §6）
//
// invalid 与 hint 是一对：只把边框染红不给原因，用户不知道错在哪，
// 所以 hint 会通过 aria-describedby 挂到输入框上，读屏也能读到。

import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";
import clsx from "clsx";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
  hint?: ReactNode;
}

const BASE_CLASS =
  "w-full rounded-[var(--radius-sm)] border bg-surface px-sp-2 py-sp-1 text-fs-13 text-ink " +
  "placeholder:text-ink-mute transition-colors focus:outline-none focus:ring-2 " +
  "disabled:cursor-not-allowed disabled:opacity-50";

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { invalid = false, hint, className, id, ...rest },
  ref
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hintId = hint !== undefined ? `${inputId}-hint` : undefined;

  return (
    <div className="flex flex-col gap-sp-1" data-testid="ui-input">
      <input
        ref={ref}
        id={inputId}
        aria-invalid={invalid || undefined}
        aria-describedby={hintId}
        className={clsx(
          BASE_CLASS,
          invalid
            ? "border-danger focus:border-danger focus:ring-danger-bg"
            : "border-line focus:border-blue-500 focus:ring-blue-100",
          className
        )}
        {...rest}
      />
      {hint !== undefined && (
        <span id={hintId} className={clsx("text-fs-11", invalid ? "text-danger" : "text-ink-mute")}>
          {hint}
        </span>
      )}
    </div>
  );
});
