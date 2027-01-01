// panels/memory/DegradeView.tsx — 记忆面板的降级视图（内核未就绪 / 记忆存储不可用 / 数据由更新版本写入）。
// 文案键：panel.memory.degrade.*（src/lib/i18n/v6/memory.ts）。
import type { ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { MemoryT } from "./i18n";
import type { DegradeKind } from "./types";
import css from "./memory.module.css";

export interface MemoryDegradeViewProps {
  kind: Exclude<DegradeKind, null>;
  t: MemoryT;
  onRetry?: () => void;
  /** data-testid（缺省 `memory-degrade-<kind>`）。 */
  testId?: string;
}

export function MemoryDegradeView(props: MemoryDegradeViewProps): ReactNode {
  const { kind, t, onRetry } = props;
  const testId = props.testId ?? `memory-degrade-${kind}`;
  const titleKey =
    kind === "kernel"
      ? "panel.memory.degrade.kernel.title"
      : kind === "store"
        ? "panel.memory.degrade.store.title"
        : "panel.memory.degrade.schemaTooNew.title";
  const descKey =
    kind === "kernel"
      ? "panel.memory.degrade.kernel.desc"
      : kind === "store"
        ? "panel.memory.degrade.store.desc"
        : "panel.memory.degrade.schemaTooNew.desc";
  return (
    <div
      className={css.degrade}
      data-testid={testId}
      data-degrade={kind}
      role="status"
      aria-label={t(titleKey)}
    >
      <strong className={css.degradeTitle}>{t(titleKey)}</strong>
      <p className={css.degradeDesc}>{t(descKey)}</p>
      {onRetry !== undefined && kind !== "schemaTooNew" ? (
        <div className={css.degradeActions}>
          <Button size="sm" variant="outline" data-testid={`${testId}-retry`} onClick={onRetry}>
            {t("panel.memory.retry")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
