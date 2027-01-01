// ui/kit/ToastHost.tsx — 壳级 toast 宿主（读 shellStore.toasts；ui.toast 的结果在这里渲染）。
// W7-A：每条可关闭（× 按钮 → dismissToast）；aria-live 区域；按 kind 着色（error/warning/success）。

import type { ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { useShellStore } from "@/shell/state/shellStore";
import css from "./kit.module.css";

export function ToastHost(): ReactNode {
  const t = useT();
  const toasts = useShellStore((s) => s.toasts);
  const dismissToast = useShellStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className={css.overlayLayer} data-testid="toast-host" aria-live="polite">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={css.toast}
          data-kind={toast.kind}
          role={toast.kind === "error" ? "alert" : "status"}
          data-testid="toast-item"
        >
          <span className={css.toastDot} aria-hidden="true" />
          <span className={css.toastMessage}>{toast.message}</span>
          <button
            type="button"
            className={css.toastClose}
            aria-label={t("shells.toast.dismiss")}
            data-testid="toast-dismiss"
            onClick={() => {
              dismissToast(toast.id);
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
