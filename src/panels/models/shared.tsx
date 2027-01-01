// panels/models/shared.tsx — 模型面板内部的小组件：异步加载 hook、分类错误条（MISSING_CREDENTIAL / NO_MODEL /
// RATE_LIMIT / SCHEMA_TOO_NEW / 通用）、空态与加载态。
import {
  useCallback,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Button } from "@/ui/primitives";
import { LoadingState } from "@/ui/kit";
import { classifyError, type ClassifiedError } from "./logic";
import type { KnownErrorCode } from "./types";
import type { ModelsT } from "./i18n";
import css from "./models.module.css";

export interface LoaderState<T> {
  data: T | null;
  error: ClassifiedError | null;
  loading: boolean;
  reload: () => void;
  setData: Dispatch<SetStateAction<T | null>>;
}

/** 极简异步加载：load 必须是稳定引用（useCallback）；reload() 重跑。 */
export function useLoader<T>(load: () => Promise<T>): LoaderState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    load().then(
      (value) => {
        if (cancelled) return;
        setData(value);
        setError(null);
        setLoading(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        setError(classifyError(err));
        setLoading(false);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [load, tick]);

  const reload = useCallback((): void => {
    setLoading(true);
    setError(null);
    setTick((n) => n + 1);
  }, []);

  return { data, error, loading, reload, setData };
}

const KNOWN_KEYS: Record<KnownErrorCode, { title: string; desc: string; cta: string }> = {
  MISSING_CREDENTIAL: {
    title: "panel.models.error.missingCredential.title",
    desc: "panel.models.error.missingCredential.desc",
    cta: "panel.models.error.missingCredential.cta",
  },
  NO_MODEL: {
    title: "panel.models.error.noModel.title",
    desc: "panel.models.error.noModel.desc",
    cta: "panel.models.error.noModel.cta",
  },
  RATE_LIMIT: {
    title: "panel.models.error.rateLimit.title",
    desc: "panel.models.error.rateLimit.desc",
    cta: "panel.models.error.rateLimit.cta",
  },
  SCHEMA_TOO_NEW: {
    title: "panel.models.error.schemaTooNew.title",
    desc: "panel.models.error.schemaTooNew.desc",
    cta: "",
  },
};

export interface ErrorBannerProps {
  error: ClassifiedError;
  t: ModelsT;
  onRetry?: () => void;
  /** 已知错误码的 CTA（MISSING_CREDENTIAL → 配置密钥；NO_MODEL → 设置默认模型）。 */
  onFix?: (known: KnownErrorCode) => void;
}

/** 分类错误条：已知错误码给标题/说明/CTA；SCHEMA_TOO_NEW 为只读横幅；其余显示原始 message。 */
export function ErrorBanner({ error, t, onRetry, onFix }: ErrorBannerProps): ReactNode {
  if (error.known === "SCHEMA_TOO_NEW") {
    return (
      <div
        className={css.notice}
        data-kind="warn"
        role="status"
        data-testid="models-error-readonly"
        data-code={error.code}
      >
        <span>
          <strong>{t(KNOWN_KEYS.SCHEMA_TOO_NEW.title)}</strong> —{" "}
          {t(KNOWN_KEYS.SCHEMA_TOO_NEW.desc)}
        </span>
      </div>
    );
  }
  const known = error.known;
  if (known !== null) {
    const keys = KNOWN_KEYS[known];
    const isRetry = known === "RATE_LIMIT";
    return (
      <div
        className={css.notice}
        data-kind="error"
        role="alert"
        data-testid="models-error"
        data-code={error.known}
      >
        <span>
          <strong>{t(keys.title)}</strong> — {t(keys.desc)}
          {error.message !== "" && error.message !== error.code ? (
            <span className={css.hint}> ({error.message})</span>
          ) : null}
        </span>
        {isRetry && onRetry !== undefined ? (
          <Button size="sm" variant="outline" data-testid="models-error-cta" onClick={onRetry}>
            {t(keys.cta)}
          </Button>
        ) : null}
        {!isRetry && onFix !== undefined ? (
          <Button
            size="sm"
            variant="outline"
            data-testid="models-error-cta"
            onClick={() => {
              onFix(known);
            }}
          >
            {t(keys.cta)}
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <div
      className={css.notice}
      data-kind="error"
      role="alert"
      data-testid="models-error"
      data-code={error.code}
    >
      <span>
        {t("panel.models.error.title")}：{error.message}
        {error.code !== "" ? <span className={css.hint}> [{error.code}]</span> : null}
      </span>
      {onRetry !== undefined && (
        <Button size="sm" variant="outline" data-testid="models-error-retry" onClick={onRetry}>
          {t("panel.models.error.retry")}
        </Button>
      )}
    </div>
  );
}

export function LoadingBlock({ t }: { t: ModelsT }): ReactNode {
  return <LoadingState label={t("panel.models.loading")} testId="models-loading" />;
}
