// app/services.tsx — 应用级服务上下文（内核运行时、宿主桥、注册表、导航、i18n）。
// 壳组件（src/shell/**）与 App 只从此处取服务；测试可用 mock 服务 Provider 包裹组件。

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { PanelHostApi } from "@/host/types";
import type { KernelRuntime } from "@/kernel/client";
import { deriveKernelStatus } from "@/kernel/status";
import type { KernelInfo, KernelStatus } from "@/kernel/types";
import type { PanelError, PanelI18n, PanelNavigate, PanelRegistry } from "@/panels/types";

export interface AppServices {
  runtime: KernelRuntime;
  /** builtin 全量宿主桥（不含 secrets；面板用时再按能力收窄）。 */
  host: PanelHostApi;
  registry: PanelRegistry;
  navigate: PanelNavigate;
  i18n: PanelI18n;
  /** 面板错误诊断上报（W3-C：默认仅 console.warn；W7-A/W8-G 接诊断域/报告文件）。 */
  onErrorReport?: (panelId: string, error: PanelError) => void;
}

export const AppServicesContext = createContext<AppServices | null>(null);

export function AppServicesProvider({
  services,
  children,
}: {
  services: AppServices;
  children: ReactNode;
}): ReactNode {
  return <AppServicesContext.Provider value={services}>{children}</AppServicesContext.Provider>;
}

export function useAppServices(): AppServices {
  const services = useContext(AppServicesContext);
  if (services === null) {
    throw new Error("useAppServices must be used inside <AppServicesProvider>");
  }
  return services;
}

/** 订阅内核网关快照（KernelInfo：starting/ready/restarting/failed）。 */
export function useKernelInfo(runtime: KernelRuntime): KernelInfo {
  const { gateway } = runtime;
  return useSyncExternalStore(gateway.subscribe, gateway.getSnapshot, gateway.getSnapshot);
}

/** 由网关快照 + 延迟推导对 UI 可见的 KernelStatus。 */
export function useKernelStatus(runtime: KernelRuntime): KernelStatus {
  const info = useKernelInfo(runtime);
  return deriveKernelStatus(info, runtime.gateway.getLatency());
}

export { AppServicesProvider as ServicesProvider };
