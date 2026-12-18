// panels/SettingsPanel.tsx — 设置面板（全屏页）。
//
// 结构（docs/ui-redesign.md §2.1 / §7.8）：
//   左侧二级导航：外观 / 生成 / 数据 / 快捷键 / 关于；
//   顶部搜索：跨子页检索设置项，命中后切页并高亮滚动；
//   深链接： #/settings?tab=appearance。
//
// 保存语义在此处收口：子页通过 onDirtyChange 上报草稿状态，切页前统一确认，
// 不再出现「底部保存只管一半 tab」的旧问题。

import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { ComponentType, LazyExoticComponent, ReactNode } from "react";
import clsx from "clsx";
import { Search, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { ErrorBoundary } from "@/components/layout/ErrorBoundary";
import { Panel } from "@/components/ui/Panel";
import { SearchInput } from "@/components/ui/SearchInput";
import { Badge } from "@/components/ui/Badge";
import { ListRow } from "@/components/ui/ListRow";
import { EmptyState } from "@/components/ui/EmptyState";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { useNavStore } from "@/router/useNavStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import type { BuiltinPlugin } from "@/plugins/types";
import {
  DEFAULT_SETTINGS_TAB,
  findSettingsPagePlugin,
  getSettingsSearchItems,
  getSettingsTabs,
  isSettingsTabId,
  type SettingsTabId,
} from "@/components/settings/settings-pages/settings-index";
import { AppearancePage } from "@/components/settings/settings-pages/AppearancePage";
import { GenerationPage } from "@/components/settings/settings-pages/GenerationPage";
import { DataPage } from "@/components/settings/settings-pages/DataPage";
import { VoicePage } from "@/components/settings/settings-pages/VoicePage";
import { ShortcutsPage } from "@/components/settings/settings-pages/ShortcutsPage";
import { AboutPage } from "@/components/settings/settings-pages/AboutPage";
import { ReportsPage } from "@/components/settings/settings-pages/ReportsPage";
import PerformancePage from "@/components/settings/settings-pages/PerformancePage";
import { AppPluginsSection } from "@/components/plugins/AppPluginsSection";

const HIGHLIGHT_CLASSES = ["ring-2", "ring-blue-500", "rounded-md"] as const;

type SettingsLoader = () => Promise<{ default: ComponentType }>;
const lazySettingsCache = new Map<
  string,
  { loader: SettingsLoader; component: LazyExoticComponent<ComponentType> }
>();

function getLazySettingsPage(
  plugin: BuiltinPlugin
): LazyExoticComponent<ComponentType> | undefined {
  const loader = plugin.loadSettingsPage;
  if (loader === undefined) return undefined;
  const key = plugin.manifest.id;
  const cached = lazySettingsCache.get(key);
  if (cached !== undefined && cached.loader === loader) return cached.component;
  const component = lazy(() => loader());
  lazySettingsCache.set(key, { loader, component });
  return component;
}

/** 插件设置页：React.lazy 动态加载 + 独立 ErrorBoundary / Suspense 兜底（同 PanelHost 模式）。 */
function renderPluginSettingsPage(plugin: BuiltinPlugin, loadingText: string): ReactNode {
  const Lazy = getLazySettingsPage(plugin);
  if (Lazy === undefined) {
    return (
      <div data-testid="settings-plugin-unavailable" className="p-sp-4 text-fs-12 text-ink-mute">
        {plugin.manifest.name}
      </div>
    );
  }
  return (
    <ErrorBoundary>
      <Suspense fallback={<div className="p-sp-4 text-fs-12 text-ink-mute">{loadingText}</div>}>
        <Lazy />
      </Suspense>
    </ErrorBoundary>
  );
}

export function SettingsPanel() {
  const t = useT();
  const paramsTab = useNavStore((s) => s.params.tab);
  const navigate = useNavStore((s) => s.navigate);
  const enabled = usePluginRuntimeStore((s) => s.enabled);
  const status = usePluginRuntimeStore((s) => s.status);
  const runtime = useMemo(() => ({ enabled, status }), [enabled, status]);
  const tabs = useMemo(() => getSettingsTabs(runtime), [runtime]);
  const searchItems = useMemo(() => getSettingsSearchItems(runtime), [runtime]);

  // 子页以地址栏为唯一真相：navigate() 与浏览器前进后退都走同一条路径，
  // 不需要再用 effect 把 params 抄进本地 state。
  const tab: SettingsTabId = isSettingsTabId(paramsTab, runtime) ? paramsTab : DEFAULT_SETTINGS_TAB;
  const [dirty, setDirty] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightId, setHighlightId] = useState<string | null>(null);

  const onDirtyChange = useCallback((value: boolean) => setDirty(value), []);

  // 命中搜索项后：滚动到目标并把高亮圈到它身上，2 秒后自动撤掉。
  useEffect(() => {
    if (!highlightId) return undefined;
    const el = document.getElementById(highlightId);
    if (!el) return undefined;
    el.scrollIntoView?.({ block: "center", behavior: "smooth" });
    el.classList.add(...HIGHLIGHT_CLASSES);
    const timer = window.setTimeout(() => {
      el.classList.remove(...HIGHLIGHT_CLASSES);
      setHighlightId(null);
    }, 2000);
    return () => {
      window.clearTimeout(timer);
      el.classList.remove(...HIGHLIGHT_CLASSES);
    };
  }, [highlightId, tab]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return searchItems.filter((item) => {
      const label = t(item.labelKey).toLowerCase();
      return (
        label.includes(q) ||
        item.id.includes(q) ||
        item.keywords.some((keyword) => keyword.toLowerCase().includes(q))
      );
    });
  }, [query, t, searchItems]);

  /** 离开当前子页前的脏检查；allow 时切页并写回地址栏。 */
  const goTab = async (next: SettingsTabId): Promise<boolean> => {
    if (next === tab) {
      // #/settings（无 tab）也补成规范深链，保证刷新后落到同一子页。
      if (!isSettingsTabId(paramsTab, runtime)) navigate("settings", { tab: next });
      return true;
    }
    if (dirty) {
      const ok = await askConfirm(t("settings.unsavedLeave"));
      if (!ok) return false;
    }
    setDirty(false);
    navigate("settings", { tab: next });
    return true;
  };

  const pickResult = async (id: string, target: SettingsTabId): Promise<void> => {
    const ok = await goTab(target);
    if (!ok) return;
    setQuery("");
    setHighlightId(id);
  };

  const current = tab;
  const pluginPage = findSettingsPagePlugin(current, runtime);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="settings">
      <Panel
        title={t("settings.title")}
        subtitle={t("settings.page.subtitle")}
        actions={dirty ? <Badge tone="warning">{t("settings.dirty")}</Badge> : undefined}
      >
        <div className="mb-sp-4 max-w-[520px]">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder={t("settings.searchPlaceholder")}
            ariaLabel={t("settings.searchPlaceholder")}
            clearLabel={t("settings.cancel")}
          />
          <p className="mt-sp-1 text-fs-11 text-ink-mute">{t("settings.searchHint")}</p>
          {query.trim() !== "" && (
            <div
              data-testid="settings-search-results"
              className="mt-sp-2 overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface"
            >
              {results.length === 0 ? (
                <EmptyState
                  icon={<Search className="h-5 w-5" />}
                  title={t("settings.searchNoResults")}
                />
              ) : (
                <>
                  <div className="border-b border-line px-sp-3 py-sp-2 text-fs-11 text-ink-mute">
                    {t("settings.searchResults", { n: results.length })}
                  </div>
                  <div className="max-h-[220px] overflow-auto">
                    {results.map((item) => (
                      <ListRow
                        key={`${item.tab}:${item.id}:${item.labelKey}`}
                        title={t(item.labelKey)}
                        meta={t(
                          tabs.find((entry) => entry.id === item.tab)?.labelKey ?? item.labelKey
                        )}
                        onClick={() => {
                          void pickResult(item.id, item.tab);
                        }}
                      />
                    ))}
                  </div>
                </>
              )}
              <button
                type="button"
                onClick={() => setQuery("")}
                className="flex w-full items-center justify-center gap-sp-1 border-t border-line py-sp-1 text-fs-11 text-ink-mute hover:bg-surface-2"
              >
                <X className="h-3 w-3" /> {t("settings.cancel")}
              </button>
            </div>
          )}
        </div>

        <div className="flex min-h-0 flex-1 gap-sp-5">
          <nav
            aria-label={t("settings.title")}
            data-testid="settings-subnav"
            className="w-[160px] shrink-0 space-y-sp-1"
          >
            {tabs.map((entry) => {
              const active = entry.id === current;
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    void goTab(entry.id);
                  }}
                  className={clsx(
                    "flex w-full items-center rounded-[var(--radius-sm)] border-l-2 px-sp-3 py-sp-2 text-left text-fs-13 transition-colors",
                    active
                      ? "border-blue-500 bg-blue-50 font-medium text-blue-600"
                      : "border-transparent text-ink-dim hover:bg-surface-2 hover:text-ink"
                  )}
                >
                  {t(entry.labelKey)}
                </button>
              );
            })}
          </nav>

          <div className="min-w-0 flex-1">
            {current === "appearance" && <AppearancePage />}
            {current === "generation" && <GenerationPage onDirtyChange={onDirtyChange} />}
            {current === "data" && <DataPage />}
            {current === "voice" && <VoicePage />}
            {current === "shortcuts" && <ShortcutsPage />}
            {current === "about" && <AboutPage />}
            {current === "app-plugins" && <AppPluginsSection />}
            {current === "reports" && <ReportsPage />}
            {current === "performance" && <PerformancePage />}
            {pluginPage !== undefined && renderPluginSettingsPage(pluginPage, t("app.loading"))}
          </div>
        </div>
      </Panel>
    </div>
  );
}
