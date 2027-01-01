// panels/rss/ErrorBanner.tsx — 阅读面板错误/降级条（错误码 UI：code + 人话 + CTA + 重试）。
import type { ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { PanelNavigate } from "../types";
import type { RssT } from "./i18n";
import * as logic from "./logic";
import css from "./rss.module.css";

export interface ErrorBannerProps {
  error: unknown;
  t: RssT;
  navigate?: PanelNavigate | undefined;
  onRetry?: (() => void) | undefined;
  testId?: string | undefined;
  titleKey?: string | undefined;
}

export function ErrorBanner(props: ErrorBannerProps): ReactNode {
  const { error, t, navigate, onRetry, testId, titleKey } = props;
  const kind = logic.classifyError(error);
  const keys = logic.errorKeysFor(kind);
  const code = logic.extractErrorCode(error);
  const message = logic.errorMessageOf(error);
  const hint = keys.hint !== "" ? t(keys.hint) : "";
  const rootTestId = testId ?? "rss-error";
  const goModels =
    (kind === "llmUnavailable" || kind === "llmFailed" || kind === "translateUnavailable") &&
    navigate !== undefined;
  const goKb = kind === "kbUnavailable" && navigate !== undefined;
  return (
    <div
      className={css.errorBanner}
      role="alert"
      data-testid={rootTestId}
      data-error-kind={kind}
      data-error-code={code}
    >
      <div className={css.errorBannerMain}>
        <strong className={css.errorBannerTitle}>{t(titleKey ?? keys.title)}</strong>
        {hint !== "" && <span className={css.errorBannerHint}>{t(keys.hint)}</span>}
        {kind === "generic" && message !== "" && (
          <span className={css.errorBannerHint}>{t("panel.rss.error.generic", { message })}</span>
        )}
        {code !== "" && (
          <code className={css.errorCode} data-testid={`${rootTestId}-code`}>
            {t("panel.rss.error.code", { code })}
          </code>
        )}
      </div>
      <div className={css.errorBannerActions}>
        {goModels && (
          <Button
            variant="outline"
            size="sm"
            data-testid={`${rootTestId}-go-models`}
            onClick={() => navigate("#/models")}
          >
            {t("panel.rss.error.goModels")}
          </Button>
        )}
        {goKb && (
          <Button
            variant="outline"
            size="sm"
            data-testid={`${rootTestId}-go-kb`}
            onClick={() => navigate("#/knowledge")}
          >
            {t("panel.rss.error.goKnowledge")}
          </Button>
        )}
        {onRetry !== undefined && (
          <Button variant="ghost" size="sm" data-testid={`${rootTestId}-retry`} onClick={onRetry}>
            {t("panel.rss.retry")}
          </Button>
        )}
      </div>
    </div>
  );
}
