// components/ui/Select.tsx — 统一下拉选择（docs/ui-redesign.md §6）
//
// 为什么包一层原生 <select>：原生控件在 WebView2 里的键盘/读屏行为最稳，
// 只覆写外观（隐藏原生箭头 + 自绘 chevron），不自己实现弹层。

import { forwardRef, type SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
import clsx from "clsx";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  "value" | "onChange" | "size"
> {
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
}

const BASE_CLASS =
  "w-full appearance-none rounded-[var(--radius-sm)] border border-line bg-surface py-sp-1 pl-sp-2 pr-sp-6 " +
  "text-fs-13 text-ink transition-colors focus:border-blue-500 focus:outline-none focus:ring-2 " +
  "focus:ring-blue-100 disabled:cursor-not-allowed disabled:opacity-50";

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { options, value, onChange, className, ...rest },
  ref
) {
  return (
    <div className="relative" data-testid="ui-select">
      <select
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={clsx(BASE_CLASS, className)}
        {...rest}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value} disabled={opt.disabled}>
            {opt.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-sp-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-mute"
      />
    </div>
  );
});
