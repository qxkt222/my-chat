// panels/chat/ErrorBanner.tsx — 类型化错误条（MISSING_CREDENTIAL / NO_MODEL / RATE_LIMIT / SCHEMA_TOO_NEW …）。
// 分类由 logic.classifyError 给出：文案 key、动作（去模型与服务商配置 / 重试 / 无）。
import type { ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { ClassifiedError } from "./types";
import type { ChatT } from "./i18n";
import css from "./chat.module.css";

export interface ErrorBannerProps {
  t: ChatT;
  error: ClassifiedError;
  testId: string;
  onGoModels?: () => void;
  onRetry?: () => void;
  onDismiss?: () => void;
}

export function ErrorBanner(props: ErrorBannerProps): ReactNode {
  const { t, error } = props;
  const showModels = error.action === "models" && props.onGoModels !== undefined;
  const showRetry = error.action === "retry" && props.onRetry !== undefined;
  return (
    <div className={css.banner} data-testid={props.testId} data-error-key={error.key} role="alert">
      <div className={css.bannerBody}>
        <strong className={css.bannerTitle}>{t(error.titleKey)}</strong>
        <span className={css.bannerDesc}>{t(error.descKey)}</span>
        {error.message !== "" && (
          <code className={css.bannerCode} data-testid={`${props.testId}-message`}>
            {error.code !== "" ? `${error.code}: ${error.message}` : error.message}
          </code>
        )}
        {error.code !== "" && error.message === "" && (
          <code className={css.bannerCode} data-testid={`${props.testId}-code`}>
            {t("panel.chat.err.rawCode", { code: error.code })}
          </code>
        )}
      </div>
      <div className={css.bannerActions}>
        {showModels && (
          <Button
            variant="primary"
            size="sm"
            onClick={props.onGoModels}
            data-testid={`${props.testId}-go-models`}
          >
            {t("panel.chat.err.goModels")}
          </Button>
        )}
        {showRetry && (
          <Button
            variant="outline"
            size="sm"
            onClick={props.onRetry}
            data-testid={`${props.testId}-retry`}
          >
            {t("panel.chat.err.retry")}
          </Button>
        )}
        {props.onDismiss !== undefined && (
          <Button
            variant="ghost"
            size="sm"
            onClick={props.onDismiss}
            data-testid={`${props.testId}-dismiss`}
          >
            {t("panel.chat.dismiss")}
          </Button>
        )}
      </div>
    </div>
  );
}
