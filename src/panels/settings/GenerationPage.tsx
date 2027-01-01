// panels/settings/GenerationPage.tsx — 生成页：默认主模型/思考强度/输出上限/温度/Top P/停止词（providers/defaults.get|set）；
// 模型包装器与项目指令给出去向说明（无独立内核 API）。
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button, Input } from "@/ui/primitives";
import type { KernelClient } from "@/kernel/types";
import type { PanelNavigate } from "../types";
import { providersDefaultsGet, providersDefaultsSet, providersRoutesList } from "./api";
import {
  buildGenDefaultsRequest,
  classifyError,
  genDraftOf,
  normalizeGenDefaults,
  normalizeRouteOptions,
  type ClassifiedError,
  type GenDraft,
  type GenDefaults,
  type KnownErrorCode,
  type RouteOption,
} from "./logic";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

export interface GenerationPageProps {
  kernel: KernelClient;
  t: SettingsT;
  navigate: PanelNavigate;
}

interface GenData {
  routes: RouteOption[];
  defaults: GenDefaults;
}

const REASONING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export function GenerationPage({ kernel, t, navigate }: GenerationPageProps): ReactNode {
  const load = useCallback(async (): Promise<GenData> => {
    const [routesRaw, defaultsRaw] = await Promise.all([
      providersRoutesList(kernel),
      providersDefaultsGet(kernel),
    ]);
    return {
      routes: normalizeRouteOptions(routesRaw),
      defaults: normalizeGenDefaults(defaultsRaw),
    };
  }, [kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const routes = useMemo(() => loader.data?.routes ?? [], [loader.data]);

  const [draftEdit, setDraftEdit] = useState<GenDraft | null>(null);
  const draft: GenDraft | null =
    draftEdit ?? (loader.data !== null ? genDraftOf(loader.data.defaults) : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [message, setMessage] = useState("");

  const isReadonly = loader.error?.known === "SCHEMA_TOO_NEW" || error?.known === "SCHEMA_TOO_NEW";

  const route = routes.find((r) => r.routeId === (draft?.defaultRoute ?? "")) ?? null;
  const manualModel = route !== null && route.builtin && route.models.length === 0;
  const modelOptions = useMemo(() => {
    const list = route === null ? [] : [...route.models];
    const selected = draft?.defaultModel ?? "";
    if (selected !== "" && !list.includes(selected)) list.push(selected);
    return list;
  }, [route, draft?.defaultModel]);

  const patch = useCallback(
    (p: Partial<GenDraft>): void => {
      if (draft === null) return;
      setDraftEdit({ ...draft, ...p });
    },
    [draft]
  );

  const handleRouteChange = useCallback(
    (routeId: string): void => {
      if (draft === null) return;
      const target = routes.find((r) => r.routeId === routeId) ?? null;
      setDraftEdit({
        ...draft,
        defaultRoute: routeId,
        defaultModel: target !== null && target.models.length > 0 ? (target.models[0] ?? "") : "",
        reasoningEffort: "",
      });
    },
    [draft, routes]
  );

  const handleSave = useCallback((): void => {
    if (draft === null || isReadonly) return;
    setError(null);
    setMessage("");
    if (draft.defaultRoute !== "" && draft.defaultModel.trim() === "") {
      setError({
        code: "providers/invalid-default",
        message: t("panel.settings.generation.model"),
        known: null,
      });
      return;
    }
    setSaving(true);
    void (async () => {
      try {
        await providersDefaultsSet(kernel, buildGenDefaultsRequest(draft));
        setMessage(t("panel.settings.generation.saved"));
        reload();
      } catch (err) {
        setError(classifyError(err));
      } finally {
        setSaving(false);
      }
    })();
  }, [draft, isReadonly, kernel, reload, t]);

  const handleFix = useCallback(
    (known: KnownErrorCode): void => {
      if (known === "MISSING_CREDENTIAL" || known === "NO_MODEL") {
        navigate("#/models?tab=providers");
      }
    },
    [navigate]
  );

  if (loader.loading && loader.data === null) {
    return (
      <div className={css.body} data-testid="settings-page-generation">
        <LoadingBlock t={t} />
      </div>
    );
  }

  const enabledRoutes = routes.filter((r) => r.enabled);

  return (
    <div className={css.body} data-testid="settings-page-generation">
      <p className={css.hint}>{t("panel.settings.generation.desc")}</p>
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {error !== null && <ErrorBanner error={error} t={t} onFix={handleFix} onRetry={reload} />}
      {message !== "" && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="settings-generation-message"
        >
          <span>{message}</span>
        </div>
      )}

      {enabledRoutes.length === 0 && loader.data !== null ? (
        <div className={css.notice} data-kind="info" data-testid="settings-generation-no-routes">
          <span>{t("panel.settings.generation.noRoutes")}</span>
          <Button
            size="sm"
            variant="outline"
            data-testid="settings-generation-go-models"
            onClick={() => {
              navigate("#/models?tab=providers");
            }}
          >
            {t("panel.settings.generation.goModels")}
          </Button>
        </div>
      ) : (
        draft !== null && (
          <section className={css.section} data-testid="settings-generation-form">
            <div className={css.formGrid}>
              <div className={css.field}>
                <label className={css.label} htmlFor="settings-gen-route">
                  {t("panel.settings.generation.route")}
                </label>
                <select
                  id="settings-gen-route"
                  className={css.select}
                  data-testid="settings-gen-route"
                  value={draft.defaultRoute}
                  disabled={isReadonly}
                  onChange={(e) => {
                    handleRouteChange(e.target.value);
                  }}
                >
                  <option value="">{t("panel.settings.generation.reasoningAuto")}</option>
                  {enabledRoutes.map((r) => (
                    <option key={r.routeId} value={r.routeId}>
                      {r.displayName === "" ? r.routeId : `${r.displayName} (${r.routeId})`}
                    </option>
                  ))}
                </select>
              </div>
              <div className={css.field}>
                <label className={css.label} htmlFor="settings-gen-model">
                  {t("panel.settings.generation.model")}
                </label>
                {manualModel ? (
                  <Input
                    id="settings-gen-model"
                    data-testid="settings-gen-model-manual"
                    placeholder={t("panel.settings.generation.modelManual")}
                    value={draft.defaultModel}
                    disabled={isReadonly}
                    onChange={(e) => {
                      patch({ defaultModel: e.target.value });
                    }}
                  />
                ) : (
                  <select
                    id="settings-gen-model"
                    className={css.select}
                    data-testid="settings-gen-model"
                    value={draft.defaultModel}
                    disabled={isReadonly || draft.defaultRoute === ""}
                    onChange={(e) => {
                      patch({ defaultModel: e.target.value, reasoningEffort: "" });
                    }}
                  >
                    <option value="">—</option>
                    {modelOptions.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className={css.field}>
                <label className={css.label} htmlFor="settings-gen-reasoning">
                  {t("panel.settings.generation.reasoning")}
                </label>
                <select
                  id="settings-gen-reasoning"
                  className={css.select}
                  data-testid="settings-gen-reasoning"
                  value={draft.reasoningEffort}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patch({ reasoningEffort: e.target.value });
                  }}
                >
                  <option value="">{t("panel.settings.generation.reasoningAuto")}</option>
                  {REASONING_LEVELS.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
              </div>
              <div className={css.field}>
                <label className={css.label} htmlFor="settings-gen-max-tokens">
                  {t("panel.settings.generation.maxTokens")}
                </label>
                <Input
                  id="settings-gen-max-tokens"
                  data-testid="settings-gen-max-tokens"
                  inputMode="numeric"
                  value={draft.maxTokens}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patch({ maxTokens: e.target.value });
                  }}
                />
              </div>
              <div className={css.field}>
                <label className={css.label} htmlFor="settings-gen-temperature">
                  {t("panel.settings.generation.temperature")}
                </label>
                <Input
                  id="settings-gen-temperature"
                  data-testid="settings-gen-temperature"
                  inputMode="decimal"
                  value={draft.temperature}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patch({ temperature: e.target.value });
                  }}
                />
              </div>
              <div className={css.field}>
                <label className={css.label} htmlFor="settings-gen-top-p">
                  {t("panel.settings.generation.topP")}
                </label>
                <Input
                  id="settings-gen-top-p"
                  data-testid="settings-gen-top-p"
                  inputMode="decimal"
                  value={draft.topP}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patch({ topP: e.target.value });
                  }}
                />
              </div>
              <div className={css.fieldWide}>
                <label className={css.label} htmlFor="settings-gen-stop">
                  {t("panel.settings.generation.stop")}
                </label>
                <Input
                  id="settings-gen-stop"
                  data-testid="settings-gen-stop"
                  value={draft.stop}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patch({ stop: e.target.value });
                  }}
                />
              </div>
            </div>
            <div className={css.actions}>
              <Button
                size="sm"
                variant="primary"
                data-testid="settings-gen-save"
                disabled={isReadonly || saving}
                onClick={handleSave}
              >
                {saving ? t("panel.settings.saving") : t("panel.settings.generation.save")}
              </Button>
            </div>
          </section>
        )
      )}

      <section className={css.section} data-testid="settings-generation-wrappers">
        <h3 className={css.sectionTitle}>{t("panel.settings.generation.wrappersTitle")}</h3>
        <p className={css.hint}>{t("panel.settings.generation.wrappersDesc")}</p>
      </section>
    </div>
  );
}
