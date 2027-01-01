// panels/settings/DataPage.tsx — 「数据与迁移」页：与迁移首启向导共用同一组件（src/app/onboarding/MigrationWizard）：
// 读 <v6>/migration/report.json 摘要、监听 migration://progress、重试(v6_run)/回看(v6_verify)/回滚(v6_rollback)。
// 浏览器存储条目由 app/onboarding/storage 读取后注入（面板代码自身不直接访问 localStorage）。
import { useCallback, type ReactNode } from "react";
import type { PanelHostApi } from "@/host/types";
import type { KernelClient } from "@/kernel/types";
import { MigrationWizard } from "@/app/onboarding/MigrationWizard";
import { reloadProvidersAfterMigration } from "@/app/onboarding/providers-reload";
import type { MigrationPhase } from "@/app/onboarding/report";
import { createOnboardingT } from "@/app/onboarding/i18n";
import { collectLocalStorageEntries } from "@/app/onboarding/storage";
import type { PanelI18n } from "../types";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

export interface DataPageProps {
  host: PanelHostApi;
  i18n: PanelI18n;
  t: SettingsT;
  /** 迁移完成（phase=complete）时经内核 RPC 重载 providers 域（W8-fix2；缺省不触发）。 */
  kernel?: KernelClient;
}

export function DataPage({ host, i18n, t, kernel }: DataPageProps): ReactNode {
  const onboardingT = createOnboardingT(i18n);
  // 设置页里跑完迁移（v6_run → v6_verify）后同一会话内重载 providers 域（域从磁盘重开 → 自动导入 +
  // configChanged → 计划内重启 gen2）；已导入/无旧模型时幂等空操作。失败不阻塞页面（console.warn）。
  const handlePhaseChange = useCallback(
    (phase: MigrationPhase | null): void => {
      if (phase !== "complete" || kernel === undefined) return;
      void reloadProvidersAfterMigration(kernel).catch((err: unknown) => {
        console.warn(
          "[settings] providers reload after migration failed:",
          err instanceof Error ? err.message : String(err)
        );
      });
    },
    [kernel]
  );
  return (
    <div className={css.body} data-testid="settings-page-data">
      <p className={css.hint}>{t("panel.settings.data.desc")}</p>
      <section className={css.section} data-testid="settings-data-migration">
        <h3 className={css.sectionTitle}>{onboardingT("app.onboarding.settingsIntro")}</h3>
        <MigrationWizard
          host={host}
          t={onboardingT}
          variant="settings"
          collectStorage={collectLocalStorageEntries}
          onPhaseChange={handlePhaseChange}
        />
      </section>
      <section className={css.section} data-testid="settings-data-backup">
        <h3 className={css.sectionTitle}>{t("panel.settings.data.title")}</h3>
        <p className={css.hint}>{t("panel.settings.data.backupNote")}</p>
      </section>
    </div>
  );
}
