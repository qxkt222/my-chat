// panels/companion/ErrorBanner.tsx — 错误条（错误码 UI：code + 人话 + 提示 + 重试）。
// 分类：kernel 未就绪 / 伙伴不存在 / 记忆·定时·宿主管道不可用 / 未配置模型 / 限流 / 凭据 / 参数 / 通用。
import type { ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { CompanionT } from "./i18n";
import {
  classifyError,
  errorHintKey,
  errorMessageOf,
  errorTitleKey,
  extractErrorCode,
} from "./logic";
import type { PanelNotice } from "./types";
import css from "./companion.module.css";

export interface ErrorBannerProps {
  error: unknown;
  t: CompanionT;
  /** 标题覆盖（如「发送失败」）；缺省按错误类别取 title。 */
  titleKey?: string | undefined;
  onRetry?: (() => void) | undefined;
  testId?: string | undefined;
}

export function ErrorBanner(props: ErrorBannerProps): ReactNode {
  const { error, t, titleKey, onRetry, testId } = props;
  const kind = classifyError(error);
  const code = extractErrorCode(error);
  const message = errorMessageOf(error);
  const hint = t(errorHintKey(kind));
  const rootTestId = testId ?? "companion-error";
  return (
    <div
      className={css.errorBanner}
      role="alert"
      data-testid={rootTestId}
      data-error-kind={kind}
      data-error-code={code}
    >
      <div className={css.errorMain}>
        <strong className={css.errorTitle}>{t(titleKey ?? errorTitleKey(kind))}</strong>
        {hint !== "" && <span className={css.errorHint}>{hint}</span>}
        {kind === "generic" && message !== "" && (
          <span className={css.errorHint}>{t("panel.companion.error.generic", { message })}</span>
        )}
        {code !== "" && (
          <code className={css.errorCode} data-testid={`${rootTestId}-code`}>
            {t("panel.companion.error.code", { code })}
          </code>
        )}
      </div>
      {onRetry !== undefined && (
        <Button variant="ghost" size="sm" data-testid={`${rootTestId}-retry`} onClick={onRetry}>
          {t("panel.companion.retry")}
        </Button>
      )}
    </div>
  );
}

export interface NoticeViewProps {
  notice: PanelNotice;
  t: CompanionT;
  testId: string;
}

/** 面板级提示：info → 状态行；error → ErrorBanner（同一 testId）。 */
export function NoticeView({ notice, t, testId }: NoticeViewProps): ReactNode {
  if (notice.kind === "error") {
    return <ErrorBanner error={notice.error} t={t} titleKey={notice.titleKey} testId={testId} />;
  }
  const text = t(notice.key, notice.vars);
  if (text === "") return null;
  return (
    <div className={css.noticeLine} role="status" data-testid={testId} data-kind="info">
      {text}
    </div>
  );
}
