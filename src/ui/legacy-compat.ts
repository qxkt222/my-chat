// ui/legacy-compat.ts — 旧 @/components/ui/{Button,Toast} 的同名兼容包装（03 §2.4；34 款内置游戏用）。
// 用途：src/games/** 等尚未重写的旧组件不改调用点即可渲染：
//   · Button：旧 API（variant: primary|ghost|danger|accent、size: sm|md、loading、icon、className）→ primitives.Button；
//     danger/accent 变体用本目录 legacy-compat.module.css 补色（token）；loading 显示转圈并禁用；
//   · showToast(type, message) / ToastContainer：旧 toast 调用 → 壳的 ui 面（shellStore.toasts + ToastHost）。
// W7-B 接线 games 时把 `@/components/ui/Button` / `@/components/ui/Toast` 改从本文件导入；本文件不 import src/games。
// 注：文件按 FREEZE §2.1 固定为 .ts（非 .tsx），因此这里用 createElement 而非 JSX。

import { createElement, forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Button as PrimitiveButton } from "@/ui/primitives";
import { ToastHost } from "@/ui/kit/ToastHost";
import { uiServices } from "@/shell/ui-services";
import type { ToastKind } from "@/shell/state/shellStore";
import css from "./legacy-compat.module.css";

export type LegacyButtonVariant = "primary" | "ghost" | "danger" | "accent";
export type LegacyButtonSize = "sm" | "md";
/** 旧类型别名（与旧 components/ui/Button.tsx 导出名兼容）。 */
export type ButtonVariant = LegacyButtonVariant;
export type ButtonSize = LegacyButtonSize;

export interface LegacyButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: LegacyButtonVariant;
  size?: LegacyButtonSize;
  /** 加载中：禁用点击、aria-busy，并以转圈替换左侧图标。 */
  loading?: boolean;
  /** 文字左侧图标；loading 时被转圈替换。 */
  icon?: ReactNode;
}

export type ButtonProps = LegacyButtonProps;

const VARIANT_CLASS: Record<LegacyButtonVariant, string | undefined> = {
  primary: undefined,
  ghost: undefined,
  danger: css.danger,
  accent: css.accent,
};

function mapVariant(variant: LegacyButtonVariant): "primary" | "ghost" | "outline" {
  switch (variant) {
    case "primary":
      return "primary";
    case "ghost":
      return "ghost";
    case "danger":
      return "primary";
    case "accent":
      return "outline";
  }
}

/** 旧 Button 的同名兼容包装（保持旧 data-testid="ui-button" 默认值，便于旧测试选择器）。 */
export const Button = forwardRef<HTMLButtonElement, LegacyButtonProps>(function Button(
  {
    variant = "primary",
    size = "md",
    loading = false,
    icon,
    disabled,
    children,
    type,
    className,
    ...rest
  },
  ref
) {
  const extra: Record<string, unknown> = { ...rest };
  if (extra["data-testid"] === undefined) extra["data-testid"] = "ui-button";
  const variantClass = VARIANT_CLASS[variant];
  const mergedClass = [variantClass, className]
    .filter((c) => c !== undefined && c !== "")
    .join(" ");
  return createElement(
    PrimitiveButton,
    {
      ...extra,
      ref,
      variant: mapVariant(variant),
      size,
      icon: loading ? createElement("span", { className: css.spinner, "aria-hidden": true }) : icon,
      disabled: disabled === true || loading,
      "aria-busy": loading ? true : undefined,
      type: type ?? "button",
      ...(mergedClass === "" ? {} : { className: mergedClass }),
    },
    children === undefined
      ? undefined
      : createElement("span", { className: css.truncate }, children)
  );
});

/** 旧 showToast(type, message) → 壳 toast（自动消失；error 6s、其余 3s）。 */
export function showToast(type: ToastKind, message: string): string {
  return uiServices.toast(type, message);
}

/** 旧 ToastContainer 的替代：渲染壳级 toast 宿主。 */
export const ToastContainer = ToastHost;

/** 旧 Toast 别名（部分旧代码按 Toast 导入容器）。 */
export const Toast = ToastHost;
