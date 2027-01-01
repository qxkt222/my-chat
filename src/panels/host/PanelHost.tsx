// panels/host/PanelHost.tsx — 面板宿主（03 §3.4）：懒加载（loaders.ts）+ Suspense 骨架 + 每面板独立 ErrorBoundary
// + 能力收窄（按 def.capabilities 收窄 host / kernel）+ 生命周期状态机（idle → loading → active | failed）。
// 依赖全部经 props 注入（registry/kernel/host/i18n/navigate），便于用 mock kernel/host 做契约测试；
// 壳（ShellLayout）负责从上下文组装这些 props。

import {
  Suspense,
  createElement,
  lazy,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from "react";
import { narrowHostApi, type PanelCapabilities } from "@/host/narrow";
import type { PanelHostApi } from "@/host/types";
import { narrowKernelClient } from "@/kernel/narrow";
import type { KernelClient } from "@/kernel/types";
import { buildSidebarGroups, toPanelError } from "../registry";
import type {
  PanelError,
  PanelI18n,
  RegisteredPanel,
  PanelLoader,
  PanelModule,
  PanelNavigate,
  PanelProps,
  PanelRegistry,
} from "../types";
import { createPanelEventBus, type MutablePanelEventBus } from "./events";
import { PanelErrorBoundary } from "./PanelErrorBoundary";
import { PanelLoadError } from "./errors";
import css from "./PanelHost.module.css";

export interface PanelHostProps {
  panelId: string;
  params: URLSearchParams;
  navigate: PanelNavigate;
  registry: PanelRegistry;
  /** 完整内核 client（未收窄；PanelHost 按面板能力收窄后传给面板）。 */
  kernel: KernelClient;
  /** 完整宿主桥（未收窄；PanelHost 按面板能力收窄后传给面板）。 */
  host: PanelHostApi;
  i18n: PanelI18n;
  /** 诊断上报（可选；W3-C 仅回调，报告落盘归 W7-A/W8-G）。 */
  onErrorReport?: (panelId: string, error: PanelError) => void;
  /** 事件总线工厂（测试可注入）。 */
  createEvents?: () => MutablePanelEventBus;
}

type PanelComponent = ComponentType<PanelProps>;
type LazyPanel = LazyExoticComponent<PanelComponent>;

interface LazyCacheEntry {
  attempt: number;
  loader: PanelLoader;
  lazy: LazyPanel;
}

/** 模块级 lazy 缓存：同一 panelId + 同一 loader 身份 + 同一 attempt 复用同一 lazy 组件。 */
const lazyCache = new Map<string, LazyCacheEntry>();

export function clearPanelLazyCacheForTests(): void {
  lazyCache.clear();
}

function getLazyPanel(
  panelId: string,
  loader: PanelLoader,
  attempt: number,
  onLoadFailure: (err: unknown) => void
): LazyPanel {
  const cached = lazyCache.get(panelId);
  if (cached !== undefined && cached.loader === loader && cached.attempt === attempt)
    return cached.lazy;
  const lazyComponent = lazy(async () => {
    try {
      const mod: unknown = await loader();
      const candidate = (mod as Partial<PanelModule> | null | undefined)?.default;
      if (typeof candidate !== "function") {
        throw new Error(`panel "${panelId}" module has no default component export`);
      }
      return { default: candidate };
    } catch (err) {
      onLoadFailure(err);
      throw new PanelLoadError(err);
    }
  });
  lazyCache.set(panelId, { attempt, loader, lazy: lazyComponent });
  return lazyComponent;
}

/** 首屏 ≤300ms 不闪 loading（延迟显示骨架文案）。 */
function DelayedLoading({ label }: { label: string }): ReactNode {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setVisible(true);
    }, 300);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <div className={css.loading} data-testid="panel-loading" aria-busy="true">
      {visible ? label : ""}
    </div>
  );
}

/** 面板运行时桥：挂载 → active + activate 事件；卸载 → idle + deactivate 事件。 */
function PanelRuntimeBridge({
  registry,
  panelId,
  events,
  children,
}: {
  registry: PanelRegistry;
  panelId: string;
  events: MutablePanelEventBus;
  children: ReactNode;
}): ReactNode {
  useEffect(() => {
    const rec = registry.get(panelId);
    if (rec !== undefined && rec.status !== "disabled") {
      if (rec.status !== "loading") registry.setStatus(panelId, "loading");
      registry.setStatus(panelId, "active");
    }
    events.emit("activate", undefined);
    return () => {
      const cur = registry.get(panelId);
      if (cur !== undefined && (cur.status === "active" || cur.status === "loading")) {
        registry.setStatus(panelId, "idle");
      }
      events.emit("deactivate", undefined);
    };
  }, [registry, panelId, events]);
  return <>{children}</>;
}

/** 面板能力集合：内置（builtin）视为全量；插件取 def.capabilities。 */
function resolveCapabilities(record: RegisteredPanel | undefined): PanelCapabilities {
  if (record === undefined) return [];
  if (record.builtin) return "builtin";
  const caps = record.def.capabilities ?? [];
  return caps.includes("builtin") ? "builtin" : [...caps];
}

/** 不可用占位（未注册 / 停用 / pending-restart）。 */
function UnavailablePanel({ label }: { label: string }): ReactNode {
  return (
    <div className={css.unavailable} data-testid="panel-unavailable">
      {label}
    </div>
  );
}

export function PanelHost(props: PanelHostProps): ReactNode {
  const { panelId, params, navigate, registry, kernel, host, i18n, onErrorReport, createEvents } =
    props;
  // 订阅注册表版本：状态机变化（failed/disabled/active…）触发重渲染。
  useSyncExternalStore(registry.subscribe, registry.version, registry.version);
  const [attempt, setAttempt] = useState(0);
  const [events] = useState<MutablePanelEventBus>(() => (createEvents ?? createPanelEventBus)());

  const record = registry.get(panelId);
  // 可渲染：已注册且未被停用/待重启；failed 状态仍进入渲染（错误边界展示错误卡，重试走 attempt++）。
  const renderable =
    record !== undefined && record.status !== "disabled" && record.status !== "pending-restart";
  const caps: PanelCapabilities = resolveCapabilities(record);
  const panelHost = narrowHostApi(host, caps);
  const panelKernel = narrowKernelClient(kernel, caps);

  // 查询参数变化 → params 事件
  const paramsKey = params.toString();
  useEffect(() => {
    events.emit("params", params);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在查询串变化时派发（params 对象每渲染新建）
  }, [events, paramsKey]);

  const handleLoadFailure = useCallback(
    (err: unknown) => {
      const error = toPanelError(err, "PANEL_LOAD_FAILED");
      registry.setStatus(panelId, "failed", error);
      onErrorReport?.(panelId, error);
    },
    [registry, panelId, onErrorReport]
  );

  const panelName =
    record === undefined
      ? panelId
      : record.def.nameKey !== undefined
        ? i18n.t(record.def.nameKey)
        : record.def.name;

  const onRetry = useCallback(() => {
    registry.setStatus(panelId, "loading");
    setAttempt((n) => n + 1);
  }, [registry, panelId]);

  const disableable = record?.def.disableable !== false;
  const onDisable = useCallback(() => {
    if (!disableable) return;
    registry.setStatus(panelId, "disabled");
  }, [registry, panelId, disableable]);

  const onBackToDashboard = useCallback(() => {
    navigate("#/dashboard");
  }, [navigate]);

  if (record === undefined || !renderable) {
    const label =
      record?.status === "disabled"
        ? i18n.t("panels.disabled")
        : record?.status === "pending-restart"
          ? i18n.t("panels.pendingRestart")
          : i18n.t("panels.unavailable");
    return (
      <div className={css.root} data-testid="panel-host" data-panel-id={panelId}>
        <div className={css.slot}>
          <UnavailablePanel label={label} />
        </div>
      </div>
    );
  }

  let Loaded: PanelComponent | null = null;
  let LazyLoaded: LazyPanel | null = null;
  if (record.module !== undefined) Loaded = record.module.default;
  else if (record.loader !== undefined) {
    LazyLoaded = getLazyPanel(panelId, record.loader, attempt, handleLoadFailure);
  }

  const panelProps: PanelProps = {
    panelId,
    params,
    navigate,
    host: panelHost,
    kernel: panelKernel,
    i18n,
    events,
  };

  const labels = {
    title: i18n.t("panels.error.title"),
    code: i18n.t("panels.error.code"),
    retry: i18n.t("panels.error.retry"),
    disable: i18n.t("panels.error.disable"),
    backToDashboard: i18n.t("panels.error.backToDashboard"),
    copy: i18n.t("panels.error.copy"),
    copied: i18n.t("shells.error.copied"),
  };

  return (
    <div className={css.root} data-testid="panel-host" data-panel-id={panelId}>
      <div className={css.slot}>
        <PanelErrorBoundary
          key={panelId}
          panelId={panelId}
          panelName={panelName}
          disableable={record.def.disableable !== false}
          labels={labels}
          resetKey={attempt}
          onError={(error) => {
            registry.setStatus(panelId, "failed", error);
            onErrorReport?.(panelId, error);
          }}
          onRetry={onRetry}
          onDisable={onDisable}
          onBackToDashboard={onBackToDashboard}
        >
          <PanelRuntimeBridge registry={registry} panelId={panelId} events={events}>
            <Suspense fallback={<DelayedLoading label={i18n.t("panels.loading")} />}>
              {Loaded !== null ? (
                createElement(Loaded, panelProps)
              ) : LazyLoaded !== null ? (
                createElement(LazyLoaded, panelProps)
              ) : (
                <UnavailablePanel label={i18n.t("panels.unavailable")} />
              )}
            </Suspense>
          </PanelRuntimeBridge>
        </PanelErrorBoundary>
      </div>
    </div>
  );
}

/** 侧栏分组（供壳直接调用；用当前注册表与空间）。 */
export function sidebarGroupsFor(registry: PanelRegistry, space: "work" | "entertain") {
  return buildSidebarGroups(registry, space);
}
