// components/ui/Button.tsx — 统一按钮（docs/ui-redesign.md §6）
//
// 为什么不再让各面板自己拼 className：旧代码里按钮的 padding/圆角/悬停色
// 有十几种写法，深色下还会露出写死的白底。这里把四种语义、两档尺寸收成
// 一份，颜色一律来自 tokens.css（.dark 里自动换值），组件里不出现色值。

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import clsx from "clsx";

export type ButtonVariant = "primary" | "ghost" | "danger" | "accent";
export type ButtonSize = "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** 加载中：显示转圈、aria-busy，并禁用点击（避免重复提交） */
  loading?: boolean;
  /** 文字左侧图标；loading 时被转圈替换 */
  icon?: ReactNode;
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: "border border-transparent bg-blue-500 text-on-accent hover:bg-blue-600",
  ghost: "border border-line bg-transparent text-ink-dim hover:bg-surface-2 hover:text-ink",
  danger: "border border-transparent bg-danger text-on-accent hover:opacity-90",
  accent: "border border-blue-200 bg-blue-50 text-blue-600 hover:bg-blue-100",
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: "h-7 gap-sp-1 px-sp-2 text-fs-12",
  md: "h-8 gap-sp-2 px-sp-3 text-fs-13",
};

const BASE_CLASS =
  "inline-flex items-center justify-center rounded-[var(--radius-sm)] font-medium transition-colors " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200 " +
  "disabled:pointer-events-none disabled:opacity-50";

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "primary",
    size = "md",
    loading = false,
    icon,
    className,
    disabled,
    children,
    type,
    ...rest
  },
  ref
) {
  return (
    <button
      ref={ref}
      // 默认 type=button：按钮常放在表单里，忘记写会让回车变成提交
      type={type ?? "button"}
      disabled={disabled ?? loading}
      aria-busy={loading ? true : undefined}
      data-testid="ui-button"
      className={clsx(BASE_CLASS, VARIANT_CLASS[variant], SIZE_CLASS[size], className)}
      {...rest}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      ) : (
        icon
      )}
      {children !== undefined && <span className="truncate">{children}</span>}
    </button>
  );
});
