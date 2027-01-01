// panels/skills/NativeCatalogView.tsx — DSH 原生 `skills` 只读目录（skills/list）：
// 可用时展示原生技能；不可用（无会话 / RPC 失败 / 内核无此端点）时优雅降级提示仅显示 skillStore。
import type { ReactNode } from "react";
import { ArrowLeft, Sparkles } from "lucide-react";
import { Button, Tag } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import type { SkillsController } from "./useSkills";
import css from "./skills.module.css";

export function NativeCatalogView({ c }: { c: SkillsController }): ReactNode {
  const { t, native } = c;

  if (native === null) {
    return (
      <div className={css.stateBox} data-testid="skills-native-loading" role="status">
        <p className={css.hint}>{t("panel.skills.native.loading")}</p>
      </div>
    );
  }

  if (native.status === "unavailable") {
    return (
      <div className={css.degradeBox} data-testid="skills-native-unavailable" role="status">
        <h2 className={css.stateTitle}>{t("panel.skills.native.unavailable")}</h2>
        {native.reasonCode === "no-session" ? (
          <p className={css.hint} data-testid="skills-native-no-session">
            {t("panel.skills.native.noSession")}
          </p>
        ) : native.reason !== "" ? (
          <p className={css.hint} data-testid="skills-native-reason">
            {t("panel.skills.native.unavailableReason", { message: native.reason })}
          </p>
        ) : null}
        <div>
          <Button
            variant="outline"
            size="sm"
            icon={<ArrowLeft aria-hidden="true" />}
            onClick={() => {
              c.setTab("store");
            }}
            data-testid="skills-native-back"
          >
            {t("panel.skills.native.backToStore")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={css.native} data-testid="skills-native-catalog">
      <div className={css.nativeHead}>
        <div>
          <h2 className={css.sectionTitle}>{t("panel.skills.native.title")}</h2>
          <p className={css.hint}>{t("panel.skills.native.hint")}</p>
        </div>
        <span className={css.count} data-testid="skills-native-count">
          {t("panel.skills.native.count", { n: native.skills.length })}
        </span>
      </div>

      {native.skills.length === 0 ? (
        <EmptyState
          icon={<Sparkles aria-hidden="true" />}
          title={t("panel.skills.native.empty")}
          description={t("panel.skills.native.emptyHint")}
          testId="skills-native-empty"
        />
      ) : (
        <ul className={css.list}>
          {native.skills.map((skill) => (
            <li
              key={skill.name}
              className={css.nativeRow}
              data-testid={`skills-native-row-${skill.name}`}
            >
              <div className={css.rowTitleLine}>
                <code className={css.nativeName}>/{skill.name}</code>
                {skill.modelInvocable ? (
                  <Tag tone="info">{t("panel.skills.native.modelInvocable")}</Tag>
                ) : null}
              </div>
              <p className={css.rowSub}>{skill.description}</p>
              {skill.whenToUse !== null && skill.whenToUse !== "" ? (
                <p className={css.hint}>
                  {t("panel.skills.native.whenToUse", { text: skill.whenToUse })}
                </p>
              ) : null}
              {skill.path !== null && skill.path !== "" ? (
                <p className={css.monoSmall}>
                  {t("panel.skills.native.path", { path: skill.path })}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
