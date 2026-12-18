// components/layout/Topbar.tsx — 新壳顶栏（docs/ui-redesign.md §4.1）
//
// 52px 白底：品牌 · 面包屑 · 全局搜索 · 模型 · 运行中 · 主题 · 设置。
// 设置不再是弹窗：齿轮只做 navigate("settings")，由 PanelHost 渲染整页。
//
// 模型选择逻辑在 lib/model-picker.ts，与 Alt+←/→ 快捷键共用同一套
// 缓存/持久化，不在顶栏里再抄一份。

import { useMemo } from "react";
import { Monitor, Moon, RefreshCw, Search, Settings, Sun, type LucideIcon } from "lucide-react";
import clsx from "clsx";
import { Breadcrumb } from "@/components/ui/Breadcrumb";
import { Badge, StatusDot } from "@/components/ui/Badge";
import { IconButton } from "@/components/ui/IconButton";
import { Select } from "@/components/ui/Select";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { showToast } from "@/components/ui/Toast";
import { useModelPicker } from "@/lib/model-picker";
import { useT } from "@/lib/i18n";
import { listTopPanels, resolveEffectiveScope } from "@/lib/category-shell";
import type { AppMode } from "@/lib/ipc/app";
import {
  DEFAULT_PANEL,
  isPanelAvailableWith,
  resolveFallbackPanel,
  ROUTES,
  usePanelRuntime,
  type PanelId,
} from "@/router/routes";
import { buildHash } from "@/router/hashRouter";
import { useNavStore } from "@/router/useNavStore";
import { useAppModeStore } from "@/stores/useAppModeStore";
import { useCategoryShellStore } from "@/stores/useCategoryShellStore";
import { useThemeStore } from "@/stores/useThemeStore";
import type { ThemeMode } from "@/types";
import { useRunningTasks } from "./useRunningTasks";

interface Props {
  /** 打开全局搜索（Ctrl+K 命令面板） */
  onOpenSearch: () => void;
}

const THEME_ORDER: readonly ThemeMode[] = ["light", "dark", "system"];

/** 只有这三个面板的对话依赖模型选择；其余面板不占顶栏空间。 */
const MODEL_PANELS: ReadonlySet<PanelId> = new Set<PanelId>(["chat", "team", "roleplay"]);

export function Topbar({ onOpenSearch }: Props) {
  const t = useT();
  const panel = useNavStore((s) => s.panel);
  const navigate = useNavStore((s) => s.navigate);
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const running = useRunningTasks();
  const mode = useAppModeStore((s) => s.mode);
  // 订阅运行时状态：该总功能首面板被停用时面包屑总功能链接改指第一个可用面板。
  const runtime = usePanelRuntime();
  const overrides = useCategoryShellStore((s) => s.overrides);

  const route = ROUTES[panel];
  const crumbRoute = route ?? ROUTES[DEFAULT_PANEL];

  const crumbs = useMemo(() => {
    if (crumbRoute === undefined) return [];
    const allIds = Object.keys(ROUTES);
    const scope = resolveEffectiveScope(
      crumbRoute.id,
      crumbRoute.scope,
      crumbRoute.category,
      overrides,
      allIds
    );
    // global 面板保持自身的 manifest.category 作为面包屑总功能；top/panel 取 scope.top。
    const crumbTop =
      scope.level === "global" ? crumbRoute.category : (scope.top ?? crumbRoute.category);
    const navPanels = Object.values(ROUTES).map((r) => ({
      id: r.id,
      category: r.category,
      scope: resolveEffectiveScope(r.id, r.scope, r.category, overrides, allIds),
    }));
    const firstTopPanel =
      listTopPanels(navPanels, crumbTop, (id) => isPanelAvailableWith(id, runtime))[0] ??
      resolveFallbackPanel();
    const items: { label: string; href?: string }[] = [
      {
        label: t(crumbTop === "work" ? "category.work" : "category.entertain"),
        href: buildHash(firstTopPanel),
      },
    ];
    if (scope.level === "panel" && scope.panel !== undefined) {
      const parent = ROUTES[scope.panel];
      if (parent !== undefined) items.push({ label: t(parent.labelKey) });
    }
    items.push({ label: t(crumbRoute.labelKey) });
    return items;
  }, [t, crumbRoute, runtime, overrides]);

  const ThemeIcon: LucideIcon = theme === "dark" ? Moon : theme === "light" ? Sun : Monitor;
  const cycleTheme = () => {
    const next = THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length];
    if (next) setTheme(next);
  };

  // 双模式切换：二次确认 → setMode（Rust 落盘）；成功/失败 toast 提示。
  const toggleAppMode = async () => {
    const next: AppMode = mode === "plugin" ? "normal" : "plugin";
    const confirmed = await askConfirm(
      next === "plugin" ? t("appMode.confirmToPlugin") : t("appMode.confirmToNormal")
    );
    if (!confirmed) return;
    try {
      await useAppModeStore.getState().setMode(next);
      const label = next === "plugin" ? t("appMode.plugin") : t("appMode.normal");
      showToast("success", t("appMode.switched", { mode: label }));
    } catch (err) {
      showToast(
        "error",
        t("appMode.switchFailed", { error: err instanceof Error ? err.message : String(err) })
      );
    }
  };

  return (
    <header className="flex h-[var(--topbar-h)] shrink-0 items-center gap-sp-2 border-b border-line bg-surface px-sp-3">
      {/* 品牌：点击回工作台 */}
      <a
        href={buildHash(DEFAULT_PANEL)}
        aria-label={t("nav.brand")}
        title={t("nav.brand")}
        className="flex shrink-0 items-center gap-sp-2 text-fs-13 font-semibold text-ink"
      >
        <img
          src="/app-logo.png"
          alt=""
          aria-hidden="true"
          className="h-4 w-4 shrink-0 rounded-[var(--radius-xs)] object-cover"
        />
        <span className="hidden sm:inline">{t("app.title")}</span>
      </a>

      <span aria-hidden="true" className="h-5 w-px shrink-0 bg-line" />

      <Breadcrumb items={crumbs} className="min-w-0 max-w-[240px] shrink" />

      {/* 全局搜索：点击与 Ctrl+K 等价 */}
      <div className="flex min-w-[120px] flex-1 justify-center px-sp-2">
        <button
          type="button"
          onClick={onOpenSearch}
          data-testid="topbar-search"
          className={clsx(
            "flex h-7 w-full max-w-[360px] items-center gap-sp-2 rounded-[var(--radius-sm)] border border-line",
            "bg-surface-2 px-sp-2 text-fs-12 text-ink-mute transition-colors",
            "hover:border-line-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
          )}
        >
          <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 truncate text-left">{t("nav.search")}</span>
          <kbd className="shrink-0 rounded-[var(--radius-xs)] border border-line bg-surface px-sp-1 text-fs-11 text-ink-mute">
            Ctrl+K
          </kbd>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-sp-1">
        {MODEL_PANELS.has(panel) && <ModelPicker />}

        {/* 全局模式徽标/切换：插件模式用醒目告警色 */}
        <button
          type="button"
          data-testid="topbar-app-mode"
          data-mode={mode}
          title={t("appMode.switchHint")}
          aria-label={t("appMode.switchHint")}
          onClick={() => {
            void toggleAppMode();
          }}
          className={clsx(
            "flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] border px-sp-2 text-fs-12 transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200",
            mode === "plugin"
              ? "border-warning bg-warning-bg font-medium text-warning"
              : "border-line bg-surface-2 text-ink-dim hover:border-line-strong hover:text-ink"
          )}
        >
          <span
            aria-hidden="true"
            className={clsx(
              "h-1.5 w-1.5 rounded-full",
              mode === "plugin" ? "bg-warning" : "bg-ink-mute"
            )}
          />
          {mode === "plugin" ? t("appMode.plugin") : t("appMode.normal")}
        </button>

        {running.length > 0 && (
          <span data-testid="topbar-running" className="ml-sp-1 flex items-center">
            <Badge tone="blue">
              <StatusDot tone="blue" pulse label={t("nav.running")} />
              {t("nav.running")}
            </Badge>
          </span>
        )}

        <IconButton
          icon={<ThemeIcon className="h-4 w-4" />}
          label={
            theme === "dark"
              ? t("theme.dark")
              : theme === "light"
                ? t("theme.light")
                : t("theme.system")
          }
          onClick={cycleTheme}
        />
        <IconButton
          icon={<Settings className="h-4 w-4" />}
          label={t("settings.title")}
          onClick={() => navigate("settings")}
        />
      </div>
    </header>
  );
}

/** 模型选择：服务商 + 子模型 + 拉取。只在对话型面板挂载。 */
function ModelPicker() {
  const t = useT();
  const picker = useModelPicker();

  const providerOptions = [
    { value: "", label: t("no.model") },
    ...picker.models.map((m) => ({ value: m.name, label: m.name })),
  ];
  const subModelOptions = picker.subModels.map((m) => ({ value: m, label: m }));

  return (
    <div data-testid="topbar-model-picker" className="flex items-center gap-sp-1">
      <div className="w-[120px]">
        <Select
          aria-label={t("header.providerHint")}
          value={picker.activeModel}
          onChange={picker.selectProvider}
          options={providerOptions}
        />
      </div>
      {picker.activeModel && (
        <div className="w-[140px]">
          <Select
            aria-label={t("header.subModelHint")}
            value={picker.subModel}
            onChange={picker.selectSubModel}
            options={subModelOptions}
          />
        </div>
      )}
      {picker.activeModel && (
        <IconButton
          size="sm"
          icon={<RefreshCw className={clsx("h-3.5 w-3.5", picker.fetching && "animate-spin")} />}
          label={t("header.fetchModels")}
          disabled={picker.fetching}
          onClick={() => {
            void picker.refresh();
          }}
        />
      )}
    </div>
  );
}
