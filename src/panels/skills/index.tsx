// panels/skills/index.tsx — 技能面板（W8-F 真实实现；PanelModule 默认导出 PanelProps 组件）。
// 两个页签：
//   · 技能库：skillStore ns CRUD（列表 / 搜索 / 新建 / 编辑 / 删除 / 对话模式开关 / 重新生成投影）+
//     工具白名单映射（toolAllowlist）+ 旧字段适配（legacy：model/temperature/tools_json/memory_tags/lite_enabled）+
//     SKILL.md 预览（与内核投影一致）+ 调用预览；
//   · DSH 原生目录：DSH `skills/list` 只读（取现有会话）；不可用时优雅降级为仅显示 skillStore。
// 内核调用一律经 props.kernel（kernel.rpc），不 fetch、不 invoke；文案分片 src/lib/i18n/v6/skills.ts。
import type { ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Button, SegmentedTabs, type SegmentedTab } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import type { PanelProps } from "../types";
import { NativeCatalogView } from "./NativeCatalogView";
import { SkillDetail } from "./SkillDetail";
import { SkillEditor } from "./SkillEditor";
import { SkillList } from "./SkillList";
import { describeSkillError, isSchemaTooNew } from "./logic";
import { useSkills, type SkillsTab } from "./useSkills";
import css from "./skills.module.css";

export default function SkillsPanel(props: PanelProps): ReactNode {
  const c = useSkills(props);
  const { t } = c;

  const tabs: [SegmentedTab<SkillsTab>, ...SegmentedTab<SkillsTab>[]] = [
    {
      value: "store",
      label: t("panel.skills.tab.store"),
      id: "skills-tab-store",
      panelId: "skills-panel-store",
    },
    {
      value: "native",
      label: t("panel.skills.tab.native"),
      id: "skills-tab-native",
      panelId: "skills-panel-native",
    },
  ];

  const bootErrorIsSchema = c.boot.error !== null && isSchemaTooNew(c.boot.error.code);

  return (
    <section
      className={css.root}
      data-testid="panel-skills"
      data-panel-id="skills"
      data-kernel-state={c.kernelState}
    >
      <header className={css.header}>
        <div className={css.heading}>
          <h1 className={css.title}>{t("panel.skills.title")}</h1>
          <p className={css.subtitle}>{t("panel.skills.subtitle")}</p>
        </div>
        <div className={css.headerActions}>
          {c.kernelState === "degraded" ? (
            <span className={css.warnChip} data-testid="skills-kernel-degraded" role="status">
              {t("panel.skills.kernel.degraded")}
            </span>
          ) : null}
          {c.kernelUsable ? (
            <Button
              variant="outline"
              size="sm"
              icon={<RefreshCw aria-hidden="true" />}
              onClick={c.refresh}
              disabled={c.boot.state === "loading"}
              data-testid="skills-refresh"
            >
              {t("panel.skills.refresh")}
            </Button>
          ) : null}
        </div>
      </header>

      {!c.kernelUsable ? (
        <div className={css.stateBox} data-testid="skills-degraded" role="status">
          <h2 className={css.stateTitle}>
            {c.kernelState === "down"
              ? t("panel.skills.kernel.down")
              : t("panel.skills.kernel.connecting")}
          </h2>
          <p className={css.hint}>{t("panel.skills.kernel.retryHint")}</p>
          <div>
            <Button variant="outline" onClick={c.retryKernel} data-testid="skills-retry-kernel">
              {t("panel.skills.kernel.retry")}
            </Button>
          </div>
        </div>
      ) : c.boot.state === "loading" ? (
        <div className={css.stateBox} data-testid="skills-loading" role="status" aria-busy="true">
          <p className={css.hint}>{t("panel.skills.loading")}</p>
        </div>
      ) : c.boot.state === "error" ? (
        <div className={css.stateBox} data-testid="skills-boot-error" role="alert">
          <h2 className={css.stateTitle}>
            {bootErrorIsSchema ? t("panel.skills.schemaTooNew") : t("panel.skills.loadFailed")}
          </h2>
          {c.boot.error !== null && c.boot.error.code !== "" ? (
            <code className={css.errorCode} data-testid="skills-boot-error-code">
              {c.boot.error.code}
            </code>
          ) : null}
          {c.boot.error !== null ? (
            <p className={css.errorDetail} data-testid="skills-boot-error-message">
              {describeSkillError(t, c.boot.error)}
            </p>
          ) : null}
          <div>
            <Button variant="outline" onClick={c.refresh} data-testid="skills-boot-retry">
              {t("panel.skills.retry")}
            </Button>
          </div>
        </div>
      ) : (
        <div className={css.body}>
          {c.readOnly ? (
            <div className={css.readOnlyBanner} role="alert" data-testid="skills-readonly">
              {t("panel.skills.schemaTooNew")}
            </div>
          ) : null}

          <SegmentedTabs
            className={css.tabs}
            items={tabs}
            value={c.tab}
            onChange={c.setTab}
            label={t("panel.skills.tabsLabel")}
            size="sm"
          />

          {c.notice !== null ? (
            <div
              className={css.notice}
              data-kind={c.notice.kind}
              role={c.notice.kind === "error" ? "alert" : "status"}
              data-testid="skills-notice"
            >
              {c.notice.text}
            </div>
          ) : null}

          {c.tab === "store" ? (
            <div
              id="skills-panel-store"
              role="tabpanel"
              aria-labelledby="skills-tab-store"
              className={css.tabBody}
            >
              {c.projection !== null && !c.projection.available ? (
                <p className={css.infoLine} data-testid="skills-projection-unavailable">
                  {t("panel.skills.projectionUnavailable")}
                </p>
              ) : c.projection !== null && c.projection.lastError !== null ? (
                <p className={css.infoLine} data-testid="skills-projection-error">
                  {t("panel.skills.projectionLastError", { message: c.projection.lastError })}
                </p>
              ) : null}

              <div className={css.split}>
                <SkillList c={c} />
                <section className={css.main}>
                  {c.editor !== null ? (
                    <SkillEditor c={c} />
                  ) : c.selectedId !== null ? (
                    c.detailSkill !== null ? (
                      <SkillDetail c={c} skill={c.detailSkill} />
                    ) : (
                      <div
                        className={css.stateBox}
                        data-testid="skill-detail-loading"
                        role="status"
                      >
                        <p className={css.hint}>{t("panel.skills.loading")}</p>
                      </div>
                    )
                  ) : (
                    <EmptyState
                      title={t("panel.skills.selectHint")}
                      description={t("panel.skills.selectHintDesc")}
                      testId="skills-select-hint"
                    />
                  )}
                </section>
              </div>
            </div>
          ) : (
            <div
              id="skills-panel-native"
              role="tabpanel"
              aria-labelledby="skills-tab-native"
              className={css.tabBody}
            >
              <NativeCatalogView c={c} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
