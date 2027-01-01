// panels/knowledge/DegradeView.tsx — 知识库面板的降级视图（内核未就绪 / 嵌入凭据缺失 / 数据由更新版本写入）。
// 文案键：panel.knowledge.degrade.*（src/lib/i18n/v6/knowledge.ts）。
import type { ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { PanelNavigate } from "../types";
import type { KnowledgeT } from "./i18n";
import type { DegradeKind } from "./types";
import css from "./knowledge.module.css";

export interface DegradeViewProps {
  kind: Exclude<DegradeKind, null>;
  t: KnowledgeT;
  navigate?: PanelNavigate;
  onRetry?: () => void;
  /** data-testid（缺省 `knowledge-degrade-<kind>`）。 */
  testId?: string;
}

export function DegradeView(props: DegradeViewProps): ReactNode {
  const { kind, t, navigate, onRetry } = props;
  const testId = props.testId ?? `knowledge-degrade-${kind}`;
  const titleKey =
    kind === "kernel"
      ? "panel.knowledge.degrade.kernel.title"
      : kind === "credential"
        ? "panel.knowledge.degrade.credential.title"
        : "panel.knowledge.degrade.schemaTooNew.title";
  const descKey =
    kind === "kernel"
      ? "panel.knowledge.degrade.kernel.desc"
      : kind === "credential"
        ? "panel.knowledge.degrade.credential.desc"
        : "panel.knowledge.degrade.schemaTooNew.desc";
  const showAction = kind === "credential" && navigate !== undefined;
  const showRetry = kind === "kernel" && onRetry !== undefined;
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
      {showAction || showRetry ? (
        <div className={css.degradeActions}>
          {showAction && navigate !== undefined ? (
            <Button
              size="sm"
              variant="primary"
              data-testid={`${testId}-action`}
              onClick={() => {
                navigate("#/models");
              }}
            >
              {t("panel.knowledge.degrade.credential.action")}
            </Button>
          ) : null}
          {showRetry && onRetry !== undefined ? (
            <Button size="sm" variant="outline" data-testid={`${testId}-retry`} onClick={onRetry}>
              {t("panel.knowledge.retry")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
