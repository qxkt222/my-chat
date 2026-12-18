// router/PanelHost.tsx — 按 nav store 的面板 id 从内置插件注册表取 lazy 组件渲染。
//
// 设计约束：
//   1. 不再维护静态面板映射：面板 → loader 的唯一来源是 src/plugins/builtin 注册进
//      registry 的 BuiltinPlugin.loadPanel；未注册/被停用/加载失败都不渲染真实面板；
//   2. 每个面板独立 ErrorBoundary，一个面板崩掉不拖垮壳；React.lazy + Suspense，
//      避免首屏把聊天/markdown/绘图整包拉下来；
//   3. lazy 组件按面板 id + loader 身份缓存（模块级 Map），同一 loader 返回同一 lazy
//      组件实例（不会因外壳重渲染反复重建）；loader 被替换时自动重建（契约 §1.1）。

import { lazy, Suspense } from "react";
import type { ComponentType, LazyExoticComponent, ReactNode } from "react";
import { ErrorBoundary } from "@/components/layout/ErrorBoundary";
import { useT } from "@/lib/i18n";
import { writeReport } from "@/lib/reports";
import { findPanelOwner } from "@/plugins/registry";
import { usePluginRuntimeStore, type PluginLoadFailure } from "@/stores/usePluginRuntimeStore";
import {
  isPanelAvailableWith,
  usePanelRuntime,
  type PanelId,
  type PanelRuntimeState,
} from "./routes";
import { useNavStore } from "./useNavStore";

type LazyPanel = LazyExoticComponent<ComponentType>;
type PanelLoader = () => Promise<{ default: ComponentType }>;

/** 模块级缓存：同一面板 id + 同一 loader 身份返回同一个 lazy 组件；loader 变化时重建。 */
const lazyPanelCache = new Map<string, { loader: PanelLoader; lazy: LazyPanel }>();

function loadFailureOf(err: unknown): PluginLoadFailure {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  return stack !== undefined ? { stage: "import", message, stack } : { stage: "import", message };
}

function getLazyPanel(panelId: string): LazyPanel | null {
  const owner = findPanelOwner(panelId);
  const loader = owner?.loadPanel;
  if (owner === undefined || loader === undefined) return null;
  const cached = lazyPanelCache.get(panelId);
  if (cached !== undefined && cached.loader === loader) return cached.lazy;
  const pluginId = owner.manifest.id;
  const lazyComponent = lazy(async () => {
    try {
      return await loader();
    } catch (err) {
      // 冷加载（chunk import）失败：写 plugin-load-error 报告并标 failed，ErrorBoundary 照旧接住。
      const failure = loadFailureOf(err);
      try {
        await writeReport("plugin-load-error", pluginId, {
          phase: "cold",
          stage: failure.stage,
          message: failure.message,
          ...(failure.stack !== undefined ? { stack: failure.stack } : {}),
        });
      } catch {
        // 报告写入自身失败不掩盖原始加载错误
      }
      try {
        usePluginRuntimeStore.getState().markLoadFailed(pluginId, failure);
      } catch {
        // store 标记失败同样不掩盖原始加载错误
      }
      throw err;
    }
  });
  lazyPanelCache.set(panelId, { loader, lazy: lazyComponent });
  return lazyComponent;
}

/** 未注册 / 被停用 / 加载失败时的兜底占位，避免白屏。 */
function UnavailablePanelPlaceholder() {
  return (
    <div data-testid="panel-unavailable" className="p-sp-6 text-fs-13 text-ink-mute">
      （面板不可用）
    </div>
  );
}

/** 每个分支单独包边界：A 面板渲染崩溃时不会被 B 面板的 key 复用。 */
function PanelBoundary({ panel, children }: { panel: PanelId; children: ReactNode }) {
  return <ErrorBoundary key={panel}>{children}</ErrorBoundary>;
}

function renderPanel(panelId: PanelId, runtime: PanelRuntimeState): ReactNode {
  const Lazy = isPanelAvailableWith(panelId, runtime) ? getLazyPanel(panelId) : null;
  if (Lazy === null) {
    return (
      <PanelBoundary panel={panelId}>
        <UnavailablePanelPlaceholder />
      </PanelBoundary>
    );
  }
  return (
    <PanelBoundary panel={panelId}>
      <Lazy />
    </PanelBoundary>
  );
}

export function PanelHost() {
  const t = useT();
  const panel = useNavStore((s) => s.panel);
  // 订阅启用表 / 状态：停用或热开启失败后面板立刻重算可用性。
  const runtime = usePanelRuntime();

  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
          {t("app.loading")}
        </div>
      }
    >
      {renderPanel(panel, runtime)}
    </Suspense>
  );
}
