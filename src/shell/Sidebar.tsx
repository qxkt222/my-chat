// shell/Sidebar.tsx — 侧栏（232px，可折为 56px 图标轨）：固定(Pinned) 伪组 + 当前空间的非空分组 + 底部设置/折叠。
// 分组与顺序来自 registry（builtin.panels.json）：仅渲染当前空间内有成员的分组（17 工作 / 10 娱乐）。

import { useSyncExternalStore, type ReactNode } from "react";
import { Search, Settings } from "lucide-react";
import { useAppServices } from "@/app/services";
import { useT } from "@/lib/i18n";
import { buildSidebarGroups } from "@/panels/registry";
import type { RegisteredPanel } from "@/panels/types";
import { ListRow } from "@/ui/kit";
import { resolvePanelIcon } from "./panelIcons";
import { useShellStore } from "./state/shellStore";
import css from "./shell.module.css";

export interface SidebarProps {
  routePanelId: string;
}

export function Sidebar({ routePanelId }: SidebarProps): ReactNode {
  const t = useT();
  const { registry, navigate } = useAppServices();
  useSyncExternalStore(registry.subscribe, registry.version, registry.version);
  const space = useShellStore((s) => s.space);
  const collapsed = useShellStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useShellStore((s) => s.toggleSidebar);
  const pinned = useShellStore((s) => s.pinned);

  const groups = buildSidebarGroups(registry, space);
  const pinnedPanels = pinned
    .map((id) => registry.get(id))
    .filter((r): r is RegisteredPanel => r !== undefined && r.status !== "disabled");

  const renderPanel = (record: RegisteredPanel): ReactNode => {
    const { def } = record;
    const Icon = resolvePanelIcon(def.icon);
    const label = def.nameKey !== undefined ? t(def.nameKey) : def.name;
    return (
      <ListRow
        key={def.id}
        title={collapsed ? "" : label}
        titleAttr={label}
        leading={
          <span className={css.navIcon} aria-hidden="true">
            <Icon size={16} />
          </span>
        }
        trailing={
          collapsed || def.shortcut === undefined ? undefined : (
            <span className={css.shortcutHint}>{def.shortcut}</span>
          )
        }
        active={routePanelId === def.id}
        onClick={() => {
          navigate(`#/${def.id}`);
        }}
        testId={`nav-${def.id}`}
      />
    );
  };

  return (
    <aside
      className={collapsed ? `${css.sidebar} ${css.sidebarCollapsed}` : css.sidebar}
      data-testid="sidebar"
      data-collapsed={collapsed ? "true" : "false"}
      aria-label={t("shells.sidebar.label")}
    >
      <div className={css.sidebarScroll}>
        {pinnedPanels.length > 0 && (
          <div className={css.group} data-testid="sidebar-pinned">
            {!collapsed && <div className={css.groupTitle}>{t("shells.sidebar.pinned")}</div>}
            {pinnedPanels.map(renderPanel)}
          </div>
        )}
        {groups.map(({ group, panels }) => (
          <div key={group} className={css.group} data-testid={`sidebar-group-${group}`}>
            {!collapsed && <div className={css.groupTitle}>{t(`group.${group}`)}</div>}
            {panels.map(renderPanel)}
          </div>
        ))}
      </div>
      <div className={css.sidebarFooter}>
        <ListRow
          title={collapsed ? "" : t("shells.sidebar.palette")}
          titleAttr={t("shells.command.openPalette")}
          leading={
            <span className={css.navIcon} aria-hidden="true">
              <Search size={16} />
            </span>
          }
          trailing={collapsed ? undefined : <span className={css.shortcutHint}>Ctrl+K</span>}
          onClick={() => {
            useShellStore.getState().openPalette();
          }}
          testId="sidebar-palette"
        />
        <ListRow
          title={collapsed ? "" : t("settings.title")}
          titleAttr={t("settings.title")}
          leading={
            <span className={css.navIcon} aria-hidden="true">
              <Settings size={16} />
            </span>
          }
          active={routePanelId === "settings"}
          onClick={() => {
            navigate("#/settings");
          }}
          testId="nav-settings-footer"
        />
        <ListRow
          title={collapsed ? "" : t("shells.sidebar.collapse")}
          titleAttr={collapsed ? t("shells.sidebar.expand") : t("shells.sidebar.collapse")}
          onClick={toggleSidebar}
          testId="sidebar-toggle"
        />
      </div>
    </aside>
  );
}
