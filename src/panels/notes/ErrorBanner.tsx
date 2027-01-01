// panels/notes/ErrorBanner.tsx — 笔记面板错误条/降级条（错误码 UI：code + 人话 + CTA + 重试）。
// 分类：kernel 未就绪 / 未配置辅助模型（llm-unavailable → 去模型与服务商）/ llm-failed / not-found / 通用。
import type { ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { PanelNavigate } from "../types";
import type { NotesT } from "./i18n";
import * as logic from "./logic";
import css from "./notes.module.css";

export interface ErrorBannerProps {
  error: unknown;
  t: NotesT;
  navigate?: PanelNavigate | undefined;
  onRetry?: (() => void) | undefined;
  testId?: string | undefined;
  /** 标题覆盖（如 "保存失败"）。 */
  titleKey?: string | undefined;
}

export function ErrorBanner(props: ErrorBannerProps): ReactNode {
  const { error, t, navigate, onRetry, testId, titleKey } = props;
  const kind = logic.classifyError(error);
  const keys = logic.errorKeysFor(kind);
  const code = logic.extractErrorCode(error);
  const message = logic.errorMessageOf(error);
  const hint = keys.hint !== "" ? t(keys.hint) : "";
  const rootTestId = testId ?? "notes-error";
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
        {hint !== "" && <span className={css.errorBannerHint}>{hint}</span>}
        {kind === "generic" && message !== "" && (
          <span className={css.errorBannerHint}>{t("panel.notes.error.generic", { message })}</span>
        )}
        {code !== "" && (
          <code className={css.errorCode} data-testid={`${rootTestId}-code`}>
            {t("panel.notes.error.code", { code })}
          </code>
        )}
      </div>
      <div className={css.errorBannerActions}>
        {kind === "llmUnavailable" && navigate !== undefined && (
          <Button
            variant="outline"
            size="sm"
            data-testid={`${rootTestId}-go-models`}
            onClick={() => navigate("#/models")}
          >
            {t("panel.notes.error.goModels")}
          </Button>
        )}
        {onRetry !== undefined && (
          <Button variant="ghost" size="sm" data-testid={`${rootTestId}-retry`} onClick={onRetry}>
            {t("panel.notes.retry")}
          </Button>
        )}
      </div>
    </div>
  );
}
