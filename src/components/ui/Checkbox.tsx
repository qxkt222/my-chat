// components/ui/Checkbox.tsx — 勾选框（docs/ui-redesign.md §6）
//
// 视觉框是自绘的，但真正的 <input type="checkbox"> 仍在：它承担键盘操作、
// 读屏角色与表单语义，只是透明地覆盖在视觉框上。自己用 div 画勾选框会让
// 空格键与 role 全部失效。

import { useId, type ReactNode } from "react";
import { Check } from "lucide-react";
import clsx from "clsx";

export interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  id?: string;
  className?: string;
}

export function Checkbox({
  checked,
  onChange,
  label,
  disabled = false,
  id,
  className,
}: CheckboxProps) {
  const autoId = useId();
  const boxId = id ?? autoId;

  return (
    <label
      htmlFor={boxId}
      data-testid="ui-checkbox"
      className={clsx(
        "inline-flex select-none items-center gap-sp-2",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        className
      )}
    >
      <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center">
        <input
          id={boxId}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
        />
        <span
          aria-hidden="true"
          className={clsx(
            "flex h-4 w-4 items-center justify-center rounded-[var(--radius-xs)] border transition-colors",
            "peer-focus-visible:ring-2 peer-focus-visible:ring-blue-200",
            checked ? "border-blue-500 bg-blue-500" : "border-line-strong bg-surface"
          )}
        >
          {checked && <Check className="h-3 w-3 text-on-accent" />}
        </span>
      </span>
      {label !== undefined && <span className="text-fs-13 text-ink">{label}</span>}
    </label>
  );
}
