// shell/Topbar.tsx — 顶栏（48px）：品牌 + 空间拨盘 + 面包屑（空间 › 组 › 面板）+ 搜索入口 + 模型/内核 pill + 通知中心。

import { useState, type ReactNode } from "react";
import { useAppServices } from "@/app/services";
import { useT } from "@/lib/i18n";
import { NotificationCenter } from "@/ui/kit";
import { KernelPill } from "./KernelPill";
import { SpaceDial } from "./SpaceDial";
import { useShellStore } from "./state/shellStore";
import css from "./shell.module.css";

export interface TopbarProps {
  routePanelId: string;
}

export function Topbar({ routePanelId }: TopbarProps): ReactNode {
  const t = useT();
  const { registry, navigate } = useAppServices();
  const space = useShellStore((s) => s.space);
  const openPalette = useShellStore((s) => s.openPalette);
  const notifications = useShellStore((s) => s.notifications);
  const inspectorOpen = useShellStore((s) => s.inspectorOpen);
  const toggleInspector = useShellStore((s) => s.toggleInspector);
  const [notifOpen, setNotifOpen] = useState(false);

  const record = registry.get(routePanelId);
  const def = record?.def;
  const name =
    def === undefined ? routePanelId : def.nameKey !== undefined ? t(def.nameKey) : def.name;
  const unread = notifications.filter((n) => !n.read).length;

  return (
    <header className={css.topbar} data-testid="topbar">
      <button
        type="button"
        className={css.brand}
        onClick={() => {
          navigate("#/dashboard");
        }}
        title={t("nav.brand")}
      >
        <span className={css.brandMark} aria-hidden="true">
          MC
        </span>
        <span>{t("app.title")}</span>
      </button>
      <SpaceDial />
      <nav className={css.crumbs} aria-label={t("nav.brand")} data-testid="breadcrumb">
        <span>{t(`shells.space.${space}`)}</span>
        <span className={css.crumbSep} aria-hidden="true">
          ›
        </span>
        {def !== undefined && def.group !== "overview" && (
          <>
            <span>{t(`group.${def.group}`)}</span>
            <span className={css.crumbSep} aria-hidden="true">
              ›
            </span>
          </>
        )}
        <span className={css.crumbCurrent} data-testid="breadcrumb-panel">
          {name}
        </span>
      </nav>
      <button
        type="button"
        className={css.searchButton}
        onClick={() => {
          openPalette();
        }}
        data-testid="topbar-search"
      >
        {t("shells.topbar.search")}
      </button>
      <div className={css.topbarGroup}>
        <span className={css.chip} data-testid="topbar-model">
          {t("shells.topbar.noModel")}
        </span>
        <button
          type="button"
          className={css.chip}
          data-testid="topbar-inspector"
          aria-pressed={inspectorOpen}
          title={t("shells.inspector.toggle")}
          aria-label={t("shells.inspector.toggle")}
          onClick={toggleInspector}
        >
          {t("shells.inspector.short")}
        </button>
        <KernelPill />
        <button
          type="button"
          className={css.chip}
          onClick={() => {
            setNotifOpen(true);
          }}
          data-testid="topbar-notifications"
          aria-label={t("shells.topbar.notifications")}
        >
          {t("shells.topbar.notifications")}
          {unread > 0 && (
            <span className={css.chipBadge} data-testid="topbar-unread">
              {unread}
            </span>
          )}
        </button>
      </div>
      <NotificationCenter
        open={notifOpen}
        onClose={() => {
          setNotifOpen(false);
        }}
      />
    </header>
  );
}
