// panels/settings/shared.tsx — 设置面板内部的小组件：异步加载 hook、分类错误条、加载态。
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
import { classifyError, type ClassifiedError, type KnownErrorCode } from "./logic";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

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
    title: "panel.settings.error.missingCredential.title",
    desc: "panel.settings.error.missingCredential.desc",
    cta: "panel.settings.error.missingCredential.cta",
  },
  NO_MODEL: {
    title: "panel.settings.error.noModel.title",
    desc: "panel.settings.error.noModel.desc",
    cta: "panel.settings.error.noModel.cta",
  },
  RATE_LIMIT: {
    title: "panel.settings.error.rateLimit.title",
    desc: "panel.settings.error.rateLimit.desc",
    cta: "panel.settings.error.rateLimit.cta",
  },
  SCHEMA_TOO_NEW: {
    title: "panel.settings.error.schemaTooNew.title",
    desc: "panel.settings.error.schemaTooNew.desc",
    cta: "",
  },
};

export interface ErrorBannerProps {
  error: ClassifiedError;
  t: SettingsT;
  onRetry?: () => void;
  /** 已知错误码 CTA：MISSING_CREDENTIAL / NO_MODEL → navigate("#/models")；RATE_LIMIT → onRetry。 */
  onFix?: (known: KnownErrorCode) => void;
}

export function ErrorBanner({ error, t, onRetry, onFix }: ErrorBannerProps): ReactNode {
  const known = error.known;
  if (known === "SCHEMA_TOO_NEW") {
    return (
      <div
        className={css.notice}
        data-kind="warn"
        role="status"
        data-testid="settings-error-readonly"
        data-code={error.code}
      >
        <span>
          <strong>{t(KNOWN_KEYS.SCHEMA_TOO_NEW.title)}</strong> —{" "}
          {t(KNOWN_KEYS.SCHEMA_TOO_NEW.desc)}
        </span>
      </div>
    );
  }
  if (known !== null) {
    const keys = KNOWN_KEYS[known];
    const isRetry = known === "RATE_LIMIT";
    return (
      <div
        className={css.notice}
        data-kind="error"
        role="alert"
        data-testid="settings-error"
        data-code={known}
      >
        <span>
          <strong>{t(keys.title)}</strong> — {t(keys.desc)}
          {error.message !== "" && error.message !== error.code ? (
            <span className={css.hint}> ({error.message})</span>
          ) : null}
        </span>
        {isRetry && onRetry !== undefined ? (
          <Button size="sm" variant="outline" data-testid="settings-error-cta" onClick={onRetry}>
            {t(keys.cta)}
          </Button>
        ) : null}
        {!isRetry && onFix !== undefined ? (
          <Button
            size="sm"
            variant="outline"
            data-testid="settings-error-cta"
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
      data-testid="settings-error"
      data-code={error.code}
    >
      <span>
        {t("panel.settings.error.title")}：{error.message}
        {error.code !== "" ? <span className={css.hint}> [{error.code}]</span> : null}
      </span>
      {onRetry !== undefined && (
        <Button size="sm" variant="outline" data-testid="settings-error-retry" onClick={onRetry}>
          {t("panel.settings.error.retry")}
        </Button>
      )}
    </div>
  );
}

export function LoadingBlock({ t }: { t: SettingsT }): ReactNode {
  return <LoadingState label={t("panel.settings.loading")} testId="settings-loading" />;
}
