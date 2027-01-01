// panels/models/RetryTab.tsx — 重试与超时页：按路由编辑 retryPolicy{maxRetries,retryableCodes,initialDelayMs,
// maxDelayMs,jitterRatio} 与 streamIdleTimeoutMs（默认 300000）。保存走 providers/routes.put（其余字段由内核沿用现存记录）。
import { useCallback, useState, type ReactNode } from "react";
import { Button, Input } from "@/ui/primitives";
import type { JsonObject, KernelClient } from "@/kernel/types";
import { routesList, routesPut } from "./api";
import {
  classifyError,
  findRoute,
  normalizeRoutes,
  retryDraftToPolicy,
  type ClassifiedError,
  type RetryDraft,
} from "./logic";
import type { KnownErrorCode, RouteRecord } from "./types";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { ModelsT } from "./i18n";
import css from "./models.module.css";

export interface RetryTabProps {
  kernel: KernelClient;
  t: ModelsT;
  readonly?: boolean;
}

interface RetryForm extends RetryDraft {
  streamIdleTimeoutMs: string;
}

function formOf(route: RouteRecord | undefined): RetryForm {
  const rp = route?.retryPolicy ?? {};
  return {
    maxRetries: rp.maxRetries === undefined ? "" : String(rp.maxRetries),
    retryableCodes: Array.isArray(rp.retryableCodes) ? rp.retryableCodes.join(", ") : "",
    initialDelayMs: rp.initialDelayMs === undefined ? "" : String(rp.initialDelayMs),
    maxDelayMs: rp.maxDelayMs === undefined ? "" : String(rp.maxDelayMs),
    jitterRatio: rp.jitterRatio === undefined ? "" : String(rp.jitterRatio),
    streamIdleTimeoutMs:
      route?.streamIdleTimeoutMs === undefined ? "" : String(route.streamIdleTimeoutMs),
  };
}

function parseTimeout(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function RetryTab({ kernel, t, readonly = false }: RetryTabProps): ReactNode {
  const load = useCallback(async (): Promise<RouteRecord[]> => {
    return normalizeRoutes(await routesList(kernel)).routes;
  }, [kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const routes = loader.data ?? [];

  const [routeIdEdit, setRouteIdEdit] = useState<string | null>(null);
  const [formEdit, setFormEdit] = useState<RetryForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [message, setMessage] = useState("");

  const routeId = routeIdEdit ?? routes[0]?.routeId ?? "";
  const form: RetryForm = formEdit ?? formOf(findRoute(routes, routeId === "" ? null : routeId));

  const isReadonly =
    readonly || loader.error?.known === "SCHEMA_TOO_NEW" || error?.known === "SCHEMA_TOO_NEW";

  const patch = useCallback(
    (p: Partial<RetryForm>): void => {
      setFormEdit({ ...form, ...p });
    },
    [form]
  );

  const handleRouteChange = useCallback((nextId: string): void => {
    setRouteIdEdit(nextId);
    setFormEdit(null);
    setError(null);
    setMessage("");
  }, []);

  const handleSave = useCallback((): void => {
    if (isReadonly || routeId === "") return;
    setError(null);
    setMessage("");
    const policy = retryDraftToPolicy(form);
    const timeout = parseTimeout(form.streamIdleTimeoutMs);
    if (policy === undefined && timeout === undefined) {
      setError({
        code: "providers/invalid-route",
        message: t("panel.models.retry.empty"),
        known: null,
      });
      return;
    }
    const request: JsonObject = { routeId };
    if (policy !== undefined) request["retryPolicy"] = policy as unknown as JsonObject;
    if (timeout !== undefined) request["streamIdleTimeoutMs"] = timeout;
    setSaving(true);
    void (async () => {
      try {
        await routesPut(kernel, request);
        setMessage(t("panel.models.retry.saved"));
        reload();
      } catch (err) {
        setError(classifyError(err));
      } finally {
        setSaving(false);
      }
    })();
  }, [form, isReadonly, kernel, reload, routeId, t]);

  const handleFix = useCallback((_known: KnownErrorCode): void => undefined, []);

  if (loader.loading && loader.data === null) {
    return (
      <div className={css.body} data-testid="models-tab-retry">
        <LoadingBlock t={t} />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="models-tab-retry">
      <p className={css.hint}>{t("panel.models.retry.desc")}</p>
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {error !== null && <ErrorBanner error={error} t={t} onFix={handleFix} />}
      {message !== "" && (
        <div className={css.notice} data-kind="ok" role="status" data-testid="models-retry-message">
          <span>{message}</span>
        </div>
      )}

      {routes.length === 0 && loader.data !== null ? (
        <div className={css.notice} data-kind="info" data-testid="models-retry-no-routes">
          <span>{t("panel.models.retry.noRoutes")}</span>
        </div>
      ) : (
        <section className={css.section} data-testid="models-retry-form">
          <div className={css.formGrid}>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-retry-route">
                {t("panel.models.retry.route")}
              </label>
              <select
                id="models-retry-route"
                className={css.select}
                data-testid="models-retry-route"
                value={routeId}
                disabled={isReadonly}
                onChange={(e) => {
                  handleRouteChange(e.target.value);
                }}
              >
                {routes.map((r) => (
                  <option key={r.routeId} value={r.routeId}>
                    {r.displayName === "" ? r.routeId : `${r.displayName} (${r.routeId})`}
                  </option>
                ))}
              </select>
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-retry-max">
                {t("panel.models.retry.maxRetries")}
              </label>
              <Input
                id="models-retry-max"
                data-testid="models-retry-max"
                inputMode="numeric"
                value={form.maxRetries}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ maxRetries: e.target.value });
                }}
              />
            </div>
            <div className={css.fieldWide}>
              <label className={css.label} htmlFor="models-retry-codes">
                {t("panel.models.retry.retryableCodes")}
              </label>
              <Input
                id="models-retry-codes"
                data-testid="models-retry-codes"
                placeholder="RATE_LIMIT, TIMEOUT, SERVER"
                value={form.retryableCodes}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ retryableCodes: e.target.value });
                }}
              />
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-retry-initial">
                {t("panel.models.retry.initialDelayMs")}
              </label>
              <Input
                id="models-retry-initial"
                data-testid="models-retry-initial"
                inputMode="numeric"
                value={form.initialDelayMs}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ initialDelayMs: e.target.value });
                }}
              />
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-retry-max-delay">
                {t("panel.models.retry.maxDelayMs")}
              </label>
              <Input
                id="models-retry-max-delay"
                data-testid="models-retry-max-delay"
                inputMode="numeric"
                value={form.maxDelayMs}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ maxDelayMs: e.target.value });
                }}
              />
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-retry-jitter">
                {t("panel.models.retry.jitterRatio")}
              </label>
              <Input
                id="models-retry-jitter"
                data-testid="models-retry-jitter"
                inputMode="decimal"
                value={form.jitterRatio}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ jitterRatio: e.target.value });
                }}
              />
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-retry-idle">
                {t("panel.models.retry.streamIdleTimeoutMs")}
              </label>
              <Input
                id="models-retry-idle"
                data-testid="models-retry-idle"
                inputMode="numeric"
                value={form.streamIdleTimeoutMs}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ streamIdleTimeoutMs: e.target.value });
                }}
              />
            </div>
          </div>
          <p className={css.hint}>{t("panel.models.retry.hint")}</p>
          <div className={css.actions}>
            <Button
              size="sm"
              variant="primary"
              data-testid="models-retry-save"
              disabled={isReadonly || saving}
              onClick={handleSave}
            >
              {saving ? t("panel.models.saving") : t("panel.models.retry.save")}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
