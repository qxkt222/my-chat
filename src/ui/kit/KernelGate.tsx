// ui/kit/KernelGate.tsx — 依赖内核的面板降级占位（03 §3.4 降级矩阵；W7-A）。
// 用法：面板根组件包一层 <KernelGate>{...真实 UI...}</KernelGate>：
//   · 内核 ready / degraded → 直接渲染 children；
//   · connecting（starting/restarting）或 down（failed）→ 渲染「内核暂不可用」占位（不抛错、不崩），
//     提供重试按钮；内核恢复后自动重渲染真实内容（订阅 runtime.gateway 快照）。
// 无 AppServices 上下文（单测/故事）时直接渲染 children，不拦截。
// 同时导出 useKernelReady()（布尔；供面板在更细粒度上判断，如禁用某个按钮）。

import { useContext, type ReactNode } from "react";
import { AppServicesContext, useKernelStatus } from "@/app/services";
import { useT } from "@/lib/i18n";
import { Button } from "@/ui/primitives";
import type { KernelRuntime } from "@/kernel/client";
import css from "./kit.module.css";

export interface KernelGateProps {
  children: ReactNode;
  /** 覆盖默认占位（完全自定义时用）。 */
  fallback?: ReactNode;
  testId?: string;
}

function KernelGateInner({
  runtime,
  children,
  fallback,
  testId,
}: KernelGateProps & { runtime: KernelRuntime }): ReactNode {
  const t = useT();
  const status = useKernelStatus(runtime);
  if (status.state === "ready" || status.state === "degraded") return <>{children}</>;
  if (fallback !== undefined) return <>{fallback}</>;
  const key =
    status.state === "down" ? "kit.kernel.unavailable.failed" : "kit.kernel.unavailable.starting";
  return (
    <div
      className={css.kernelGate}
      data-testid={testId ?? "kernel-unavailable"}
      data-state={status.state}
      role="status"
    >
      <h3 className={css.stateTitle}>{t("kit.kernel.unavailable.title")}</h3>
      <p className={css.stateDesc}>{t(key)}</p>
      <p className={css.stateDesc}>{t("kit.kernel.unavailable.desc")}</p>
      <div className={css.stateActions}>
        <Button
          variant="outline"
          size="sm"
          data-testid="kernel-unavailable-retry"
          onClick={() => {
            void runtime.restart("ui-retry").catch(() => undefined);
          }}
        >
          {t("kit.kernel.unavailable.retry")}
        </Button>
      </div>
    </div>
  );
}

/** 内核就绪门：未就绪时显示占位；恢复后自动放行 children。 */
export function KernelGate(props: KernelGateProps): ReactNode {
  const services = useContext(AppServicesContext);
  if (services === null) return <>{props.children}</>;
  return <KernelGateInner {...props} runtime={services.runtime} />;
}
