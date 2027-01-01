// ui/kit/NotificationCenter.tsx — 通知中心浮层（读 shellStore.notifications；打开即标已读）。
// W7-A：逐条移除、清空全部、时间戳、未读指示。

import { useEffect, type ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { Button, Modal } from "@/ui/primitives";
import { useShellStore } from "@/shell/state/shellStore";
import css from "./kit.module.css";

export interface NotificationCenterProps {
  open: boolean;
  onClose: () => void;
}

function formatTime(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function NotificationCenter({ open, onClose }: NotificationCenterProps): ReactNode {
  const t = useT();
  const notifications = useShellStore((s) => s.notifications);
  const markRead = useShellStore((s) => s.markNotificationsRead);
  const dismissNotification = useShellStore((s) => s.dismissNotification);
  const clearNotifications = useShellStore((s) => s.clearNotifications);

  useEffect(() => {
    if (open) markRead();
  }, [open, markRead]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("shells.topbar.notifications")}
      closeLabel={t("shells.palette.close")}
      footer={
        <div className={css.confirmActions}>
          {notifications.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              data-testid="notifications-clear"
              onClick={clearNotifications}
            >
              {t("shells.notifications.clear")}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={onClose}>
            {t("dialog.ok")}
          </Button>
        </div>
      }
    >
      {notifications.length === 0 ? (
        <p className={css.stateDesc} data-testid="notifications-empty">
          {t("shells.notifications.empty")}
        </p>
      ) : (
        <ul className={css.notifList} data-testid="notification-list">
          {notifications.map((n) => (
            <li
              key={n.id}
              className={css.notifItem}
              data-read={n.read ? "true" : "false"}
              data-testid="notification-item"
            >
              <div className={css.notifHead}>
                <p className={css.notifTitle}>{n.title}</p>
                <span className={css.notifTime}>{formatTime(n.createdAt)}</span>
                <button
                  type="button"
                  className={css.notifDismiss}
                  aria-label={t("shells.notifications.dismiss")}
                  data-testid="notification-dismiss"
                  onClick={() => {
                    dismissNotification(n.id);
                  }}
                >
                  ×
                </button>
              </div>
              {n.body !== undefined && <p className={css.notifBody}>{n.body}</p>}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
