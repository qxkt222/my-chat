// panels/companion/StageHeader.tsx — 舞台顶栏：标题 + 伙伴切换（多伙伴）+ 亲密度心形等级 + 情绪标签 + 抽屉开关。
import type { ReactNode } from "react";
import clsx from "clsx";
import type { CompanionT } from "./i18n";
import { emotionEmoji, emotionText, emotionTone, heartsFor, levelText } from "./logic";
import type { CompanionController } from "./useCompanion";
import css from "./companion.module.css";

export interface StageHeaderProps {
  c: CompanionController;
  t: CompanionT;
}

export function StageHeader({ c, t }: StageHeaderProps): ReactNode {
  const active = c.activeCompanion;
  const hearts = active === null ? null : heartsFor(active.level);
  return (
    <header className={css.topbar}>
      <div className={css.titleBlock}>
        <h2 className={css.title}>{t("panel.companion.title")}</h2>
        <p className={css.subtitle}>{t("panel.companion.subtitle")}</p>
      </div>
      <div
        className={css.switcher}
        role="tablist"
        aria-label={t("panel.companion.header.switchLabel")}
      >
        {c.companions.map((comp) => {
          const on = comp.id === c.activeId;
          return (
            <button
              key={comp.id}
              type="button"
              role="tab"
              aria-selected={on}
              data-testid={`companion-switch-${comp.id}`}
              className={clsx(css.switchChip, on && css.switchChipActive)}
              onClick={() => {
                c.selectCompanion(comp.id);
              }}
            >
              {comp.name !== "" ? comp.name : comp.id}
            </button>
          );
        })}
        <button
          type="button"
          className={css.addButton}
          data-testid="companion-add"
          onClick={c.openCreate}
        >
          {t("panel.companion.header.add")}
        </button>
      </div>
      {active !== null && hearts !== null && (
        <div className={css.statusGroup}>
          <span
            className={css.affinity}
            data-testid="companion-affinity"
            data-level={active.level}
            data-affinity={active.affinity}
            title={t("panel.companion.affinity.value", { value: active.affinity })}
            aria-label={t("panel.companion.affinity.hearts", { filled: hearts.filled })}
          >
            <span className={css.hearts} aria-hidden="true">
              {hearts.text}
            </span>
            <span data-testid="companion-level-label">
              {levelText(active.level, active.levelLabel, t)}
            </span>
            <span className={css.muted}>{active.affinity}/100</span>
          </span>
          <span
            className={clsx(css.emotionBadge, css[`tone_${emotionTone(active.emotion)}`])}
            data-testid="companion-emotion"
            data-label={active.emotion.label}
            data-valence={String(active.emotion.valence)}
            data-arousal={String(active.emotion.arousal)}
          >
            <span aria-hidden="true">{emotionEmoji(active.emotion.label)}</span>
            <span>{emotionText(active.emotion.label, t)}</span>
          </span>
          <button
            type="button"
            className={css.drawerButton}
            data-testid="companion-drawer-toggle"
            aria-expanded={c.drawerOpen}
            onClick={c.toggleDrawer}
          >
            {c.drawerOpen
              ? t("panel.companion.header.drawerClose")
              : t("panel.companion.header.drawerOpen")}
          </button>
        </div>
      )}
    </header>
  );
}
