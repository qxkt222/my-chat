// components/layout/Sidebar.tsx — 分类壳导航侧栏（docs/category-shell-contract.md §5.1）
//
// 顶部「工作 | 娱乐」总功能切换 + 当前总功能的子功能（面板）列表。
// 每个子功能右侧有 ⚙ 打开「子功能设置」，用于调整通用程度（全通用 / 子通用 / 专用）。
// 专用（scope.level === "panel"）面板不在顶层列表，而是作为父面板的附加条目缩进出现。
//
// 每项是真实 <a href="#/panel">：中键/深链/复制地址都可用；普通左键被
// 拦下后走 useNavStore.navigate，保证内存状态与 hash 同一帧更新。

import { useState, type MouseEvent, type ReactNode } from "react";
import {
  Briefcase,
  Gamepad2,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  type LucideIcon,
} from "lucide-react";
import clsx from "clsx";
import { Badge } from "@/components/ui/Badge";
import { IconButton } from "@/components/ui/IconButton";
import { useT } from "@/lib/i18n";
import { listAttachedPanels, listTopPanels, resolveEffectiveScope } from "@/lib/category-shell";
import type { TopCategory } from "@/plugins/types";
import { buildHash } from "@/router/hashRouter";
import {
  isPanelAvailableWith,
  ROUTES,
  usePanelRuntime,
  type PanelId,
  type RouteDef,
} from "@/router/routes";
import { useNavStore } from "@/router/useNavStore";
import { useCategoryShellStore } from "@/stores/useCategoryShellStore";
import { useTeamStore } from "@/stores/useTeamStore";
import { SubfeatureSettingsDialog } from "./SubfeatureSettingsDialog";

const COLLAPSE_KEY = "sidebar_collapsed";

/** 只认 "1"：手改/旧版本残留的其它值一律当作展开；存储被禁用时也按展开处理。 */
function readCollapsed(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

interface TopOption {
  top: TopCategory;
  testId: string;
  labelKey: string;
  Icon: LucideIcon;
}

const TOP_OPTIONS: readonly TopOption[] = [
  { top: "work", testId: "sidebar-top-work", labelKey: "category.work", Icon: Briefcase },
  {
    top: "entertain",
    testId: "sidebar-top-entertain",
    labelKey: "category.entertain",
    Icon: Gamepad2,
  },
];

export function Sidebar() {
  const t = useT();
  const panel = useNavStore((s) => s.panel);
  const navigate = useNavStore((s) => s.navigate);
  // 团队运行中：store 目前只有布尔量，徽标按「运行中 1 个」显示。
  // MCP 暂无连接状态 store —— 宁可不显示，也不编一个假数字。
  const teamRunning = useTeamStore((s) => s.running);
  // 订阅运行时状态：停用/加载失败的面板立刻从侧栏消失。
  const runtime = usePanelRuntime();
  const overrides = useCategoryShellStore((s) => s.overrides);
  const top = useCategoryShellStore((s) => s.top);
  const setTop = useCategoryShellStore((s) => s.setTop);

  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [settingsPanelId, setSettingsPanelId] = useState<string | null>(null);

  const allIds = Object.keys(ROUTES);
  const navPanels = Object.values(ROUTES).map((route) => ({
    id: route.id,
    category: route.category,
    scope: resolveEffectiveScope(route.id, route.scope, route.category, overrides, allIds),
  }));
  const isAvail = (id: string): boolean => isPanelAvailableWith(id, runtime);
  const topIds = listTopPanels(navPanels, top, isAvail);

  const toggleCollapsed = () => {
    const next = !collapsed;
    try {
      localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
    } catch {
      // 存储被禁用 / 配额不足：仅内存态生效
    }
    setCollapsed(next);
  };

  const handleClick = (e: MouseEvent<HTMLAnchorElement>, next: PanelId) => {
    // 留给浏览器：中键/组合键 = 新标签页或新窗口，别抢走。
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(next);
  };

  const badgeFor = (id: PanelId): number | undefined =>
    id === "team" && teamRunning ? 1 : undefined;

  const openSettings = (id: PanelId) => {
    setSettingsPanelId(id);
  };

  return (
    <aside
      data-testid="app-sidebar"
      data-collapsed={collapsed ? "true" : "false"}
      className={clsx(
        "flex shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-150",
        collapsed ? "w-[var(--sidebar-w-collapsed)]" : "w-[var(--sidebar-w)]"
      )}
    >
      <div
        className={clsx(
          "shrink-0 border-b border-line",
          collapsed ? "flex flex-col items-center gap-sp-1 p-sp-2" : "p-sp-2"
        )}
      >
        <div
          role="tablist"
          aria-label={t("category.topSwitchAria")}
          data-testid="sidebar-top-switch"
          className={clsx(collapsed ? "flex flex-col gap-sp-1" : "flex gap-sp-1")}
        >
          {TOP_OPTIONS.map(({ top: optionTop, testId, labelKey, Icon }) => {
            const selected = top === optionTop;
            const label = t(labelKey);
            return (
              <button
                key={optionTop}
                type="button"
                role="tab"
                data-testid={testId}
                aria-selected={selected}
                aria-label={collapsed ? label : undefined}
                title={collapsed ? label : undefined}
                onClick={() => setTop(optionTop)}
                className={clsx(
                  "flex items-center justify-center gap-sp-1 rounded-[var(--radius-sm)] text-fs-12 transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200",
                  collapsed ? "h-8 w-8" : "h-8 flex-1 px-sp-2",
                  selected
                    ? "bg-blue-50 font-medium text-blue-600"
                    : "text-ink-dim hover:bg-surface-2 hover:text-ink"
                )}
              >
                {collapsed ? (
                  <Icon aria-hidden="true" className="h-4 w-4" />
                ) : (
                  <span className="truncate">{label}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <nav
        aria-label={t("category.navLabel")}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-sp-2"
      >
        {topIds.length === 0 ? (
          <div data-testid="sidebar-empty" className="px-sp-3 py-sp-2 text-fs-12 text-ink-mute">
            {t("category.empty")}
          </div>
        ) : (
          <ul className="space-y-0.5">
            {topIds.map((id) => {
              const route = ROUTES[id];
              if (route === undefined) return null;
              const attached = listAttachedPanels(navPanels, id, top, isAvail);
              const showAttached =
                attached.length > 0 && (id === panel || attached.includes(panel));
              return (
                <NavItem
                  key={id}
                  id={id}
                  route={route}
                  collapsed={collapsed}
                  panel={panel}
                  badge={badgeFor(id)}
                  onClick={handleClick}
                  onOpenSettings={openSettings}
                >
                  {showAttached && (
                    <ul data-testid={`attached-${id}`} className="mt-0.5 space-y-0.5">
                      {attached.map((childId) => {
                        const childRoute = ROUTES[childId];
                        if (childRoute === undefined) return null;
                        return (
                          <NavItem
                            key={childId}
                            id={childId}
                            route={childRoute}
                            collapsed={collapsed}
                            panel={panel}
                            badge={badgeFor(childId)}
                            attached
                            onClick={handleClick}
                            onOpenSettings={openSettings}
                          />
                        );
                      })}
                    </ul>
                  )}
                </NavItem>
              );
            })}
          </ul>
        )}
      </nav>

      <div className="shrink-0 border-t border-line p-sp-2">
        <IconButton
          size="sm"
          className={collapsed ? "mx-auto" : undefined}
          icon={
            collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )
          }
          label={t(collapsed ? "nav.expand" : "nav.collapse")}
          onClick={toggleCollapsed}
        />
      </div>

      <SubfeatureSettingsDialog
        panelId={settingsPanelId}
        onClose={() => setSettingsPanelId(null)}
      />
    </aside>
  );
}

interface NavItemProps {
  id: PanelId;
  route: RouteDef;
  collapsed: boolean;
  panel: PanelId;
  badge: number | undefined;
  attached?: boolean;
  onClick: (e: MouseEvent<HTMLAnchorElement>, next: PanelId) => void;
  onOpenSettings: (id: PanelId) => void;
  children?: ReactNode;
}

function NavItem({
  id,
  route,
  collapsed,
  panel,
  badge,
  attached = false,
  onClick,
  onOpenSettings,
  children,
}: NavItemProps) {
  const t = useT();
  const Icon = route.icon;
  const active = id === panel;
  const label = t(route.labelKey);
  const settingsLabel = t("category.settingsFor", { name: label });

  return (
    <li
      data-attached={attached ? "true" : undefined}
      className={clsx(attached && !collapsed && "pl-sp-3")}
    >
      <div className="group relative">
        <a
          href={buildHash(id)}
          data-panel={id}
          data-active={active ? "true" : "false"}
          aria-current={active ? "page" : undefined}
          title={collapsed ? label : undefined}
          onClick={(e) => onClick(e, id)}
          className={clsx(
            "group relative mx-sp-1 flex items-center gap-sp-2 rounded-[var(--radius-sm)] border-l-2 py-sp-1.5 text-fs-13 transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200",
            collapsed ? "justify-center px-0" : "pl-sp-2 pr-sp-6",
            active
              ? "border-blue-500 bg-blue-50 font-medium text-blue-600"
              : "border-transparent text-ink-dim hover:bg-surface-2 hover:text-ink"
          )}
        >
          <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
          {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
          {!collapsed && badge !== undefined && <Badge tone="blue">{badge}</Badge>}
          {collapsed && badge !== undefined && (
            <span
              aria-hidden="true"
              className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-blue-500"
            />
          )}
        </a>
        {!collapsed && (
          <button
            type="button"
            data-testid={`subfeature-settings-${id}`}
            aria-label={settingsLabel}
            title={settingsLabel}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onOpenSettings(id);
            }}
            className={clsx(
              "absolute right-sp-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center",
              "rounded-[var(--radius-xs)] text-ink-mute transition-opacity",
              "hover:bg-surface-2 hover:text-ink focus-visible:opacity-100 focus-visible:outline-none",
              "focus-visible:ring-2 focus-visible:ring-blue-200",
              active || attached
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            )}
          >
            <Settings aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {children}
    </li>
  );
}
