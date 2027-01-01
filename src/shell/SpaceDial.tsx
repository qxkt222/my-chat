// shell/SpaceDial.tsx — 空间拨盘（工作 | 娱乐；决定侧栏分组集合与默认气质，03 §1.2）。
// 气质：工作 = 紧凑（行高 34 / 间距 8），娱乐 = 宽松（行高 40 / 间距 12 / 大圆角卡片）；
// 旁边的开关「按空间变气质」关闭后始终紧凑（03 §1.1 可在设置里关闭）。实际 CSS 变量切换在 mc-theme.css。

import type { ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { SegmentedControl } from "@/ui/primitives";
import { useShellStore } from "./state/shellStore";
import css from "./shell.module.css";

export function SpaceDial(): ReactNode {
  const t = useT();
  const space = useShellStore((s) => s.space);
  const setSpace = useShellStore((s) => s.setSpace);
  const spaceTone = useShellStore((s) => s.spaceTone);
  const setSpaceTone = useShellStore((s) => s.setSpaceTone);
  return (
    <div
      className={css.topbarGroup}
      data-testid="space-dial"
      data-space-tone={spaceTone ? "on" : "off"}
    >
      <SegmentedControl
        id="mc-space"
        label={t("shells.space.label")}
        value={space}
        options={[
          { value: "work", label: t("shells.space.work") },
          { value: "entertain", label: t("shells.space.entertain") },
        ]}
        onChange={setSpace}
      />
      <button
        type="button"
        className={css.chip}
        data-testid="space-tone-toggle"
        aria-pressed={spaceTone}
        title={t("shells.space.tone.hint")}
        aria-label={t("shells.space.tone.label")}
        onClick={() => {
          setSpaceTone(!spaceTone);
        }}
      >
        {spaceTone ? t("shells.space.tone.on") : t("shells.space.tone.off")}
      </button>
    </div>
  );
}
