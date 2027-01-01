// shell/Inspector.tsx — 右侧停靠检查器（壳给面板的第三个 slot；面板经 ui.inspector.set 注入内容，03 §1.2）。

import type { ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { useShellStore } from "./state/shellStore";
import css from "./shell.module.css";

export function Inspector(): ReactNode {
  const t = useT();
  const open = useShellStore((s) => s.inspectorOpen);
  const slot = useShellStore((s) => s.inspectorSlot);
  const setOpen = useShellStore((s) => s.setInspectorOpen);
  if (!open) return null;
  return (
    <aside
      className={css.inspector}
      data-testid="inspector"
      aria-label={t("shells.inspector.title")}
    >
      <div className={css.inspectorHeader}>
        <h2 className={css.inspectorTitle}>{slot?.title ?? t("shells.inspector.title")}</h2>
        <button
          type="button"
          className={css.chip}
          onClick={() => {
            setOpen(false);
          }}
          aria-label={t("shells.inspector.close")}
          data-testid="inspector-close"
        >
          ×
        </button>
      </div>
      <div className={css.inspectorBody} data-testid="inspector-body">
        {slot === null ? (
          <p className={css.inspectorEmpty}>{t("shells.inspector.empty")}</p>
        ) : (
          slot.node
        )}
      </div>
    </aside>
  );
}
