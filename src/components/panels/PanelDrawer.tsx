// panels/PanelDrawer.tsx — 面板内右侧设置抽屉。
//
// 翻译/绘图面板把「设置」从独立 tab 收进抽屉：主工作区保持可用，设置按需滑出。
// Esc 走统一层级栈（useEscapeClose），打开嵌套对话框时不会一次性关两层。

import type { ReactNode } from "react";
import { X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { IconButton } from "@/components/ui/IconButton";
import { useEscapeClose } from "@/hooks/useEscapeClose";

export interface PanelDrawerProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
}

export function PanelDrawer({ open, onClose, title, children }: PanelDrawerProps) {
  const t = useT();
  useEscapeClose(open ? onClose : undefined);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-scrim"
      onClick={onClose}
      data-testid="panel-drawer-overlay"
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : t("settings.panel.settingsDrawer")}
        data-testid="panel-drawer"
        className="flex h-full w-[460px] max-w-[92vw] flex-col border-l border-line bg-surface shadow-[var(--shadow-pop)]"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-sp-3 border-b border-line px-sp-4 py-sp-3">
          <h2 className="truncate text-fs-15 font-semibold text-ink">{title}</h2>
          <IconButton
            icon={<X className="h-4 w-4" />}
            label={t("settings.panel.closeDrawer")}
            onClick={onClose}
          />
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-sp-4">{children}</div>
      </aside>
    </div>
  );
}
