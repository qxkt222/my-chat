// ui/kit/ConfirmDialog.tsx — 壳级确认框（ui.confirm / shellStore.requestConfirm 的渲染端）。
// W7-A：确定/取消按钮 testId（confirm-ok / confirm-cancel）；危险操作（danger）主按钮用错误色；Esc/遮罩关闭 = 取消。

import type { ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { Button, Modal } from "@/ui/primitives";
import { useShellStore } from "@/shell/state/shellStore";
import css from "./kit.module.css";

export function ConfirmDialog(): ReactNode {
  const t = useT();
  const confirm = useShellStore((s) => s.confirm);
  const resolveConfirm = useShellStore((s) => s.resolveConfirm);
  if (confirm === null) return null;
  const cancel = (): void => {
    resolveConfirm(false);
  };
  return (
    <Modal
      open
      onClose={cancel}
      title={confirm.title}
      {...(confirm.danger === true ? { tone: "warning" as const } : {})}
      closeLabel={t("shells.confirm.cancel")}
      footer={
        <div className={css.confirmActions}>
          <Button variant="outline" size="sm" data-testid="confirm-cancel" onClick={cancel}>
            {confirm.cancelLabel ?? t("shells.confirm.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className={confirm.danger === true ? css.dangerButton : undefined}
            data-testid="confirm-ok"
            onClick={() => {
              resolveConfirm(true);
            }}
          >
            {confirm.confirmLabel ?? t("shells.confirm.ok")}
          </Button>
        </div>
      }
    >
      {confirm.message !== undefined && (
        <p className={css.confirmMessage} data-testid="confirm-message">
          {confirm.message}
        </p>
      )}
    </Modal>
  );
}
