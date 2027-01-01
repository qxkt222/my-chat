// panels/team/ErrorNotice.tsx — 面板级错误/降级条（03 §3.4 降级矩阵）。
// MISSING_CREDENTIAL / NO_MODEL → 「去模型与服务商」CTA；RATE_LIMIT → 重试；
// SCHEMA_TOO_NEW → 只读横幅（不提供写操作）；其它错误保留原始 code + message。
import type { ReactNode } from "react";
import { Button } from "@/ui/primitives";
import * as logic from "./logic";
import type { TeamT } from "./i18n";
import type { PanelNavigate } from "../types";
import css from "./team.module.css";

export interface ErrorNoticeProps {
  error: unknown;
  t: TeamT;
  navigate: PanelNavigate;
  onRetry?: (() => void) | undefined;
  testId?: string | undefined;
}

export function ErrorNotice({ error, t, navigate, onRetry, testId }: ErrorNoticeProps): ReactNode {
  const code = logic.extractErrorCode(error);
  const message = logic.errorMessageOf(error);
  const kind = logic.classifyErrorCode(code, message);
  const keys = logic.ERROR_UI_KEYS[kind];
  const readOnly = logic.errorIsReadOnly(kind);
  const hint = keys.hint !== "" ? t(keys.hint) : "";
  return (
    <div
      className={css.notice}
      data-kind={readOnly ? "readonly" : "error"}
      role={readOnly ? "status" : "alert"}
      data-testid={testId ?? "team-error"}
      data-error-kind={kind}
    >
      <div className={css.noticeMain}>
        <strong className={css.noticeTitle}>{t(keys.title)}</strong>
        {hint !== "" && <span className={css.noticeText}>{hint}</span>}
        {kind === "other" && message !== "" && (
          <span className={css.noticeText}>{t("panel.team.error.generic", { message })}</span>
        )}
        {code !== "" && <code className={css.code}>{t("panel.team.error.code", { code })}</code>}
      </div>
      <div className={css.noticeActions}>
        {logic.errorNeedsModelsCta(kind) && (
          <Button
            variant="outline"
            size="sm"
            data-testid="team-error-go-models"
            onClick={() => navigate("#/models")}
          >
            {t("panel.team.error.goModels")}
          </Button>
        )}
        {onRetry !== undefined && !readOnly && (
          <Button variant="ghost" size="sm" data-testid="team-error-retry" onClick={onRetry}>
            {t("panel.team.retry")}
          </Button>
        )}
      </div>
    </div>
  );
}
