// panels/dashboard/index.tsx — 工作台面板（W7-E 真实实现）。
// widget 注册表（logic.ts：dashboardWidgets / BUILTIN_WIDGETS / registerBuiltinDashboardWidgets）驱动渲染：
// 7 个内置 widget（继续上次 / 运行中任务 / 今日日程 / 最近笔记 / 伙伴问候 / 最近团队 / 快捷新建）+
// 任何经 register() 贡献的自定义 widget（无渲染器时显示通用占位卡）。
// 数据源见 data.ts：session.list · job.list(stream) · schedule.list · notes.list · companion.list ·
// workflows.list/runs · teams.listAgentTeams；各源独立成败、可重试，内核未就绪时顶部降级提示。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import clsx from "clsx";
import { RefreshCw } from "lucide-react";
import { Button } from "@/ui/primitives";
import { EmptyState, LoadingState } from "@/ui/kit";
import type { PanelProps } from "../types";
import { loadDashboardData, type DashboardData } from "./data";
import { dashboardWidgets, pickJobSessions, registerBuiltinDashboardWidgets } from "./logic";
import { WIDGET_RENDERERS, type WidgetContext } from "./widgets";
import { createDashboardT } from "./i18n";
import css from "./dashboard.module.css";

// 内置 widget 在模块加载时登记（幂等）
registerBuiltinDashboardWidgets();

export default function DashboardPanel(props: PanelProps): ReactNode {
  const { kernel, navigate, i18n } = props;
  const t = useMemo(() => createDashboardT(i18n), [i18n]);

  const [data, setData] = useState<DashboardData | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [kernelState, setKernelState] = useState<string>(() => kernel.status().state);
  const seq = useRef(0);
  const [nonce, setNonce] = useState(0);

  /** 用户触发刷新：显示刷新中并重跑加载 effect。 */
  const refresh = useCallback((): void => {
    setRefreshing(true);
    setNonce((n) => n + 1);
  }, []);

  // 挂载与每次 refresh 时并行加载全部数据源（promise 回调里回填，effect 内不直接同步 setState）。
  useEffect(() => {
    let stale = false;
    const mine = ++seq.current;
    loadDashboardData(kernel, (sessions) => pickJobSessions(sessions)).then(
      (next) => {
        if (stale || seq.current !== mine) return;
        setData(next);
        setRefreshing(false);
      },
      () => {
        // loadDashboardData 内部已各源隔离；兜底复位 refreshing
        if (stale || seq.current !== mine) return;
        setRefreshing(false);
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  // 内核状态：降级横幅 + 从非 ready 恢复 ready 时自动重载。
  useEffect(() => {
    let last: string = kernel.status().state;
    const off = kernel.subscribeStatus((status) => {
      const next = status.state;
      if (next === last) return;
      last = next;
      setKernelState(next);
      if (next === "ready") refresh();
    });
    return off;
  }, [kernel, refresh]);

  // widget 注册表变化（插件贡献/移除 widget）时重渲染。
  const subscribeRegistry = useCallback(
    (onChange: () => void) => dashboardWidgets.subscribe(onChange),
    []
  );
  const getRegistryVersion = useCallback(() => dashboardWidgets.version(), []);
  const registryVersion = useSyncExternalStore(
    subscribeRegistry,
    getRegistryVersion,
    getRegistryVersion
  );
  // registryVersion 变化即重新分流注册表（useSyncExternalStore 驱动重渲染）。
  void registryVersion;
  const widgets = dashboardWidgets.list();

  return (
    <div
      className={css.panel}
      data-panel="dashboard"
      data-testid="panel-dashboard"
      data-widgets-version={registryVersion}
    >
      <header className={css.header}>
        <div className={css.headerText}>
          <h2 className={css.title}>{t("panel.dashboard.title")}</h2>
          <p className={css.subtitle}>{t("panel.dashboard.subtitle")}</p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          icon={<RefreshCw size={14} />}
          onClick={refresh}
          disabled={refreshing}
          data-testid="dash-refresh"
        >
          {refreshing ? t("panel.dashboard.refreshing") : t("panel.dashboard.refresh")}
        </Button>
      </header>

      {kernelState !== "ready" && (
        <div className={css.degraded} role="status" data-testid="dash-degraded-banner">
          {t("panel.dashboard.degraded")}
        </div>
      )}

      {data === null ? (
        <LoadingState label={t("panel.dashboard.loading")} testId="dash-loading" />
      ) : (
        <div className={css.grid} data-testid="dash-grid">
          {widgets.map((def) => {
            const renderer = WIDGET_RENDERERS[def.id];
            const ctx: WidgetContext = {
              data,
              t,
              navigate,
              refresh,
              refreshing,
            };
            return (
              <section
                key={def.id}
                className={clsx(css.widget, def.wide === true && css.widgetWide)}
                data-testid={`dash-widget-${def.id}`}
                data-source={def.source}
              >
                <header className={css.widgetHead}>
                  <h3 className={css.widgetTitle}>{t(def.titleKey)}</h3>
                </header>
                <div className={css.widgetBody}>
                  {renderer !== undefined ? (
                    renderer(ctx)
                  ) : (
                    <EmptyState
                      title={t(def.titleKey)}
                      description={t("panel.dashboard.widget.unknownHint")}
                      testId={`dash-unknown-${def.id}`}
                    />
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
