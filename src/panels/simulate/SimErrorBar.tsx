// panels/simulate/SimErrorBar.tsx — 类型化错误条（MISSING_CREDENTIAL / NO_MODEL / RATE_LIMIT / SCHEMA_TOO_NEW …）。
// 展示：本地化标题 + 错误码 + 建议文案 + 可选原始消息；MISSING_CREDENTIAL / NO_MODEL 给「去模型与服务商配置」CTA。

import type { ReactNode } from "react";
import { describeSimError, type SimT } from "./i18n";
import type { SimErrorInfo } from "./types";
import css from "./simulate.module.css";

export interface SimErrorBarProps {
  t: SimT;
  err: SimErrorInfo;
  testId: string;
  onModels: () => void;
  onRetry?: (() => void) | undefined;
  retryDisabled?: boolean | undefined;
}

export function SimErrorBar({
  t,
  err,
  testId,
  onModels,
  onRetry,
  retryDisabled,
}: SimErrorBarProps): ReactNode {
  const view = describeSimError(t, err);
  return (
    <div className={css.errorBar} role="alert" data-testid={testId}>
      <div className={css.errorHead}>
        <strong className={css.errorTitle}>{view.title}</strong>
        {view.code !== "" && (
          <code className={css.errorCode} data-testid={`${testId}-code`}>
            {view.code}
          </code>
        )}
      </div>
      <p className={css.errorHint}>{view.hint}</p>
      {view.detail !== "" && <p className={css.errorDetail}>{view.detail}</p>}
      {(view.ctaModels || onRetry !== undefined) && (
        <div className={css.errorActions}>
          {view.ctaModels && (
            <button
              type="button"
              className={css.button}
              data-testid={`${testId}-models`}
              onClick={onModels}
            >
              {t("panel.simulate.error.goModels")}
            </button>
          )}
          {onRetry !== undefined && (
            <button
              type="button"
              className={css.button}
              data-testid={`${testId}-retry`}
              disabled={retryDisabled === true}
              onClick={onRetry}
            >
              {t("panel.simulate.action.retry")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
