// components/ui/Textarea.tsx — 统一多行输入框（docs/ui-redesign.md §6）
// 与 Input 共用同一套边框/焦点环规则，避免两种输入框在深色下长得不一样。

import { forwardRef, useId, type ReactNode, type TextareaHTMLAttributes } from "react";
import clsx from "clsx";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
  hint?: ReactNode;
}

const BASE_CLASS =
  "min-h-[72px] w-full resize-y rounded-[var(--radius-sm)] border bg-surface px-sp-2 py-sp-1 " +
  "text-fs-13 text-ink placeholder:text-ink-mute transition-colors focus:outline-none focus:ring-2 " +
  "disabled:cursor-not-allowed disabled:opacity-50";

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { invalid = false, hint, className, id, ...rest },
  ref
) {
  const autoId = useId();
  const textareaId = id ?? autoId;
  const hintId = hint !== undefined ? `${textareaId}-hint` : undefined;

  return (
    <div className="flex flex-col gap-sp-1" data-testid="ui-textarea">
      <textarea
        ref={ref}
        id={textareaId}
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
