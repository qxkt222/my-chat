// app/App.tsx — 新壳根组件：RootErrorBoundary → AppServicesProvider → 主窗口 ShellLayout / 次级窗口 SecondaryWindowHost。
// 路由与窗口种类判定：currentWindowLabel()（Tauri 窗口 label；非 Tauri 环境 = main）。

import { useCallback, useState, type ReactNode } from "react";
import { useLocale } from "@/lib/i18n";
import { resolveCurrentRoute } from "@/shell/route";
import {
  classifyWindowLabel,
  currentWindowLabel,
  SecondaryWindowHost,
} from "@/shell/SecondaryWindowHost";
import { ShellLayout } from "@/shell/ShellLayout";
import { OnboardingGate, reloadProvidersAfterMigration } from "@/app/onboarding";
import type { RouteLocation } from "@/app/router/hashRouter";
import { bootstrapApp, type BootstrapOptions, type BootstrappedApp } from "./bootstrap";
import { RootErrorBoundary } from "./ErrorBoundary";
import { AppServicesProvider, type AppServices } from "./services";

export interface AppProps {
  /** 已启动的服务（main.tsx 传入 bootstrapApp() 的结果）；缺省在组件内启动（测试不推荐）。 */
  boot?: BootstrappedApp;
  services?: AppServices;
  bootstrapOptions?: BootstrapOptions;
  /** 测试注入初始路由与窗口 label。 */
  initialRoute?: RouteLocation;
  windowLabel?: string | null;
}

export function App(props: AppProps): ReactNode {
  const { boot, services, bootstrapOptions, initialRoute, windowLabel } = props;
  // 订阅语言：切语言时根组件重渲染（useT 的消费组件各自订阅，这里保证 App 层也是响应式的）。
  useLocale();
  const [fallbackBoot] = useState<BootstrappedApp | null>(() =>
    services === undefined && boot === undefined ? bootstrapApp(bootstrapOptions ?? {}) : null
  );
  const resolved = services ?? boot?.services ?? fallbackBoot?.services;
  const runtime = resolved?.runtime;
  // 迁移完成（同一会话内，不重启应用）：让 providers 域从磁盘重载 → 自动导入 + 计划内重启（gen2）。
  // 失败不阻塞进入应用（console.warn；内核状态 pill 仍呈现重启/失败态）。
  const handleMigrationComplete = useCallback((): void => {
    if (runtime === undefined) return;
    void reloadProvidersAfterMigration(runtime.client).catch((err: unknown) => {
      console.warn(
        "[onboarding] providers reload after migration failed:",
        err instanceof Error ? err.message : String(err)
      );
    });
  }, [runtime]);
  if (resolved === undefined) return null;
  // 迁移期内核延后启动：bootstrap 在需迁移时不自动 start；向导完成/跳过后经此回调启动（幂等）。
  const startKernel = boot?.startKernel ?? fallbackBoot?.startKernel;
  const label = windowLabel !== undefined ? windowLabel : currentWindowLabel();
  const kind = classifyWindowLabel(label);
  return (
    <RootErrorBoundary>
      <AppServicesProvider services={resolved}>
        {kind === "main" ? (
          <>
            <ShellLayout {...(initialRoute === undefined ? {} : { initialRoute })} />
            <OnboardingGate
              host={resolved.host}
              onSettled={startKernel}
              onMigrationComplete={handleMigrationComplete}
            />
          </>
        ) : (
          <SecondaryWindowHost
            label={label}
            route={initialRoute ?? resolveCurrentRoute(resolved.registry)}
          />
        )}
      </AppServicesProvider>
    </RootErrorBoundary>
  );
}

export default App;
