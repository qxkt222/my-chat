// panels/models/ModelsTab.tsx — 模型页：默认主模型（路由 + 模型选择器）、思考强度、输出上限、
// 温度/Top P/停止词；「我的模型」列表可一键设为主模型。数据面：providers/defaults.get|set + providers/routes.list。
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button, Input } from "@/ui/primitives";
import type { KernelClient } from "@/kernel/types";
import { defaultsGet, defaultsSet, routesList } from "./api";
import {
  buildDefaultsRequest,
  classifyError,
  defaultsToDraft,
  findRoute,
  modelIdsOf,
  normalizeDefaults,
  normalizeRoutes,
  reasoningUnsupported,
  restartRequired,
  supportedReasoningLevels,
  type ClassifiedError,
  type DefaultsDraft,
} from "./logic";
import type { DefaultsRecord, KnownErrorCode, RouteRecord } from "./types";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { ModelsT } from "./i18n";
import css from "./models.module.css";

export interface ModelsTabProps {
  kernel: KernelClient;
  t: ModelsT;
  readonly?: boolean;
}

interface ModelsData {
  routes: RouteRecord[];
  defaults: DefaultsRecord;
}

export function ModelsTab({ kernel, t, readonly = false }: ModelsTabProps): ReactNode {
  const load = useCallback(async (): Promise<ModelsData> => {
    const [routesRaw, defaultsRaw] = await Promise.all([routesList(kernel), defaultsGet(kernel)]);
    return { routes: normalizeRoutes(routesRaw).routes, defaults: normalizeDefaults(defaultsRaw) };
  }, [kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const routes = useMemo(() => loader.data?.routes ?? [], [loader.data]);

  const [draftEdit, setDraftEdit] = useState<DefaultsDraft | null>(null);
  const draft: DefaultsDraft | null =
    draftEdit ?? (loader.data !== null ? defaultsToDraft(loader.data.defaults) : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [message, setMessage] = useState("");

  const isReadonly =
    readonly || loader.error?.known === "SCHEMA_TOO_NEW" || error?.known === "SCHEMA_TOO_NEW";

  const route = findRoute(routes, draft?.defaultRoute ?? null);
  const models = useMemo(() => modelIdsOf(route), [route]);
  const manualModel = route !== undefined && route.builtin && models.length === 0;
  const levels = supportedReasoningLevels(route, draft?.defaultModel ?? null);
  const noReasoning = reasoningUnsupported(route, draft?.defaultModel ?? null);

  const patch = useCallback(
    (next: Partial<DefaultsDraft>): void => {
      if (draft === null) return;
      setDraftEdit({ ...draft, ...next });
    },
    [draft]
  );

  const handleRouteChange = useCallback(
    (routeId: string): void => {
      if (draft === null) return;
      const target = findRoute(routes, routeId);
      const ids = modelIdsOf(target);
      const firstModel = ids[0] ?? "";
      setDraftEdit({
        ...draft,
        defaultRoute: routeId,
        defaultModel: firstModel,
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
        message: t("panel.models.models.needModel"),
        known: null,
      });
      return;
    }
    const request = buildDefaultsRequest(draft);
    setSaving(true);
    void (async () => {
      try {
        const raw = await defaultsSet(kernel, request);
        setMessage(t(restartRequired(raw) ? "panel.models.savedRestart" : "panel.models.saved"));
        reload();
      } catch (err) {
        setError(classifyError(err));
      } finally {
        setSaving(false);
      }
    })();
  }, [draft, isReadonly, kernel, reload, t]);

  const handleUse = useCallback(
    (routeId: string, modelId: string): void => {
      if (draft === null) return;
      setDraftEdit({ ...draft, defaultRoute: routeId, defaultModel: modelId, reasoningEffort: "" });
      setMessage("");
    },
    [draft]
  );

  const handleFix = useCallback((_known: KnownErrorCode): void => {
    // 本页即默认模型所在页：CTA 仅提示用户在当前表单保存。
  }, []);

  const modelOptions = useMemo(() => {
    const list = [...models];
    const selected = draft?.defaultModel ?? "";
    if (selected !== "" && !list.includes(selected)) list.push(selected);
    return list;
  }, [models, draft?.defaultModel]);

  if (loader.loading && loader.data === null) {
    return (
      <div className={css.body} data-testid="models-tab-models">
        <LoadingBlock t={t} />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="models-tab-models">
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {error !== null && <ErrorBanner error={error} t={t} onFix={handleFix} />}
      {message !== "" && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="models-models-message"
        >
          <span>{message}</span>
        </div>
      )}

      {routes.length === 0 && loader.data !== null && (
        <div className={css.notice} data-kind="info" data-testid="models-no-routes">
          <span>{t("panel.models.retry.noRoutes")}</span>
        </div>
      )}

      {draft !== null && (
        <section className={css.section} data-testid="models-default-section">
          <h3 className={css.sectionTitle}>{t("panel.models.models.currentTitle")}</h3>
          <p className={css.hint} data-testid="models-current-default">
            {draft.defaultRoute === "" || draft.defaultModel === ""
              ? t("panel.models.models.noDefault")
              : `${draft.defaultRoute} / ${draft.defaultModel}`}
          </p>
          <div className={css.formGrid}>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-default-route">
                {t("panel.models.models.route")}
              </label>
              <select
                id="models-default-route"
                className={css.select}
                data-testid="models-default-route"
                value={draft.defaultRoute}
                disabled={isReadonly}
                onChange={(e) => {
                  handleRouteChange(e.target.value);
                }}
              >
                <option value="">{t("panel.models.editor.none")}</option>
                {routes
                  .filter((r) => r.enabled)
                  .map((r) => (
                    <option key={r.routeId} value={r.routeId}>
                      {r.displayName === "" ? r.routeId : `${r.displayName} (${r.routeId})`}
                    </option>
                  ))}
              </select>
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-default-model">
                {t("panel.models.models.model")}
              </label>
              {manualModel ? (
                <Input
                  id="models-default-model"
                  data-testid="models-default-model-manual"
                  placeholder={t("panel.models.models.modelManual")}
                  value={draft.defaultModel}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patch({ defaultModel: e.target.value });
                  }}
                />
              ) : (
                <select
                  id="models-default-model"
                  className={css.select}
                  data-testid="models-default-model"
                  value={draft.defaultModel}
                  disabled={isReadonly || draft.defaultRoute === ""}
                  onChange={(e) => {
                    patch({ defaultModel: e.target.value, reasoningEffort: "" });
                  }}
                >
                  <option value="">{t("panel.models.models.pickRouteFirst")}</option>
                  {modelOptions.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-default-reasoning">
                {t("panel.models.models.reasoning")}
              </label>
              <select
                id="models-default-reasoning"
                className={css.select}
                data-testid="models-default-reasoning"
                value={draft.reasoningEffort}
                disabled={isReadonly || levels.length === 0}
                onChange={(e) => {
                  patch({ reasoningEffort: e.target.value });
                }}
              >
                <option value="">{t("panel.models.models.reasoningAuto")}</option>
                {levels.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
              {noReasoning && (
                <span className={css.hint} data-testid="models-reasoning-unsupported">
                  {t("panel.models.models.reasoningUnsupported")}
                </span>
              )}
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-default-max-tokens">
                {t("panel.models.models.maxTokens")}
              </label>
              <Input
                id="models-default-max-tokens"
                data-testid="models-default-max-tokens"
                inputMode="numeric"
                value={draft.maxTokens}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ maxTokens: e.target.value });
                }}
              />
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-default-temperature">
                {t("panel.models.models.temperature")}
              </label>
              <Input
                id="models-default-temperature"
                data-testid="models-default-temperature"
                inputMode="decimal"
                value={draft.temperature}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ temperature: e.target.value });
                }}
              />
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-default-top-p">
                {t("panel.models.models.topP")}
              </label>
              <Input
                id="models-default-top-p"
                data-testid="models-default-top-p"
                inputMode="decimal"
                value={draft.topP}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ topP: e.target.value });
                }}
              />
            </div>
            <div className={css.fieldWide}>
              <label className={css.label} htmlFor="models-default-stop">
                {t("panel.models.models.stop")}
              </label>
              <Input
                id="models-default-stop"
                data-testid="models-default-stop"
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
              data-testid="models-default-save"
              disabled={isReadonly || saving}
              onClick={handleSave}
            >
              {saving ? t("panel.models.saving") : t("panel.models.models.saveDefault")}
            </Button>
          </div>
          <p className={css.hint}>{t("panel.models.models.wrappersNote")}</p>
        </section>
      )}

      <section className={css.section} data-testid="models-my-models">
        <h3 className={css.sectionTitle}>{t("panel.models.models.myModels")}</h3>
        {routes.length === 0 ? (
          <p className={css.hint}>{t("panel.models.retry.noRoutes")}</p>
        ) : (
          <ul className={css.list}>
            {routes
              .filter((r) => r.enabled)
              .flatMap((r) => {
                const ids = modelIdsOf(r);
                const rows =
                  ids.length > 0
                    ? ids.map((id) => ({
                        key: `${r.routeId}::${id}`,
                        routeId: r.routeId,
                        routeName: r.displayName || r.routeId,
                        modelId: id,
                      }))
                    : [
                        {
                          key: `${r.routeId}::`,
                          routeId: r.routeId,
                          routeName: r.displayName || r.routeId,
                          modelId: "",
                        },
                      ];
                return rows;
              })
              .map((row) => (
                <li
                  key={row.key}
                  className={css.listItem}
                  data-testid={`models-mine-${row.routeId}-${row.modelId}`}
                >
                  <span className={css.listMain}>
                    <span className={css.text}>{row.routeName}</span>
                    <span className={css.hint}>
                      {row.modelId === "" ? t("panel.models.models.builtinCatalog") : row.modelId}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid={`models-use-${row.routeId}-${row.modelId}`}
                    disabled={isReadonly || row.modelId === ""}
                    onClick={() => {
                      handleUse(row.routeId, row.modelId);
                    }}
                  >
                    {t("panel.models.models.use")}
                  </Button>
                </li>
              ))}
          </ul>
        )}
      </section>
    </div>
  );
}
