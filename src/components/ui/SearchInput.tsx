// components/ui/SearchInput.tsx — 带清除按钮的搜索框（docs/ui-redesign.md §6）
//
// 受控组件：value 由调用方持有，清除只是 onChange("")。这样搜索状态可以
// 进入 URL/store，面板重挂时不丢输入。

import { Search, X } from "lucide-react";
import clsx from "clsx";

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  /** 输入框的读屏名称；不传时退回 placeholder */
  ariaLabel?: string;
  /** 清除按钮的读屏名称 */
  clearLabel?: string;
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  className,
  ariaLabel,
  clearLabel = "清除",
}: SearchInputProps) {
  return (
    <div className={clsx("relative", className)} data-testid="ui-search-input">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-sp-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-mute"
      />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        className={clsx(
          "h-8 w-full rounded-[var(--radius-sm)] border border-line bg-surface pl-sp-6 pr-sp-6",
          "text-fs-13 text-ink placeholder:text-ink-mute transition-colors",
          "focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
        )}
      />
      {value.length > 0 && (
        <button
          type="button"
          aria-label={clearLabel}
          onClick={() => onChange("")}
          className={clsx(
            "absolute right-sp-1 top-1/2 -translate-y-1/2 rounded-[var(--radius-xs)] p-sp-1",
            "text-ink-mute transition-colors hover:bg-surface-2 hover:text-ink",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
          )}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
