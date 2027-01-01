// app/onboarding/OnboardingGate.tsx — 首启迁移向导的接线点（由 src/app/App.tsx 置于主窗口壳之上）。
// 判定：decideOnboarding(host)（state.json 快速路径 → v6_preflight）→ 仅当「旧根存在且 v6 迁移未 complete」时显示遮罩。
// 无状态注入 / 预检失败（非 Tauri 环境、浏览器预览、全新安装）时返回 null，不阻塞正常启动。
// onSettled：bootstrap 在「需要迁移」时延后了 runtime.start()；向导迁移完成或用户关闭遮罩后调用它启动内核（幂等）。
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { getLocaleTag, t as globalT, useLocale } from "@/lib/i18n";
import type { PanelHostApi } from "@/host/types";
import { createOnboardingT } from "./i18n";
import { MigrationWizard } from "./MigrationWizard";
import { collectLocalStorageEntries } from "./storage";
import { decideOnboarding } from "./gate";
import type { MigrationInventory, MigrationPhase } from "./report";
import css from "./onboarding.module.css";

export interface OnboardingGateProps {
  host: PanelHostApi;
  /** 内核启动（bootstrap 在需迁移时延后 start；向导完成/跳过后调用；幂等）。 */
  onSettled?: (() => void) | undefined;
  /**
   * 迁移完成（phase=complete）回调（W8-fix2）：同一会话内让内核 providers 域从磁盘重载
   * （`providers/reload` → 自动导入 + 计划内重启 → 下一代 ready）。幂等；失败不阻塞进入应用。
   */
  onMigrationComplete?: (() => void) | undefined;
}

export function OnboardingGate({
  host,
  onSettled,
  onMigrationComplete,
}: OnboardingGateProps): ReactNode {
  // 订阅语言：切语言时重渲染，翻译器按当前 locale 重建。
  useLocale();
  const t = createOnboardingT({ t: globalT, locale: getLocaleTag() });
  // result.host !== host 视为仍在检查（不渲染任何东西，避免闪烁）；inv === null = 无需迁移 / 预检不可用。
  const [result, setResult] = useState<{
    host: PanelHostApi;
    inv: MigrationInventory | null;
  } | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    decideOnboarding(host).then(
      (decision) => {
        if (cancelled) return;
        setResult({ host, inv: decision.needs ? decision.inventory : null });
        // 无需迁移（或判定为不可用）：确保内核已启动（bootstrap 已启动时为幂等空操作）。
        if (!decision.needs) onSettled?.();
      },
      () => {
        if (cancelled) return;
        setResult({ host, inv: null });
        onSettled?.();
      }
    );
    return () => {
      cancelled = true;
    };
  }, [host, onSettled]);

  const handlePhaseChange = useCallback(
    (phase: MigrationPhase | null): void => {
      if (phase !== "complete") return;
      // 迁移已写盘：先触发 providers 域重载（gen1 自动导入 → configChanged → 计划内重启 gen2），
      // 再确保内核已启动（幂等；Rust 监管器通常早已在跑）。
      onMigrationComplete?.();
      onSettled?.();
    },
    [onMigrationComplete, onSettled]
  );

  if (dismissed || result === null || result.host !== host || result.inv === null) return null;

  return (
    <div
      className={css.overlay}
      data-testid="onboarding-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t("app.onboarding.title")}
    >
      <div className={css.overlayCard}>
        <MigrationWizard
          host={host}
          t={t}
          variant="onboarding"
          collectStorage={collectLocalStorageEntries}
          onPhaseChange={handlePhaseChange}
          onClose={() => {
            setDismissed(true);
            onSettled?.();
          }}
        />
      </div>
    </div>
  );
}
