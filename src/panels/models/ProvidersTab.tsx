// panels/models/ProvidersTab.tsx — 提供商页：按类别分组的预设卡片（官方/国内/聚合/本地/自定义）、
// 路由编辑（协议/baseURL/模型/compat/上下文/思考强度）、凭据（只显示引用名 + 掩码，绝不显示明文）、
// 连接测试（仅用户触发）、旧模型导入。数据面：providers ns（W5-A；docs/models-contract.md §5）。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button, Checkbox, Input } from "@/ui/primitives";
import type { JsonObject, KernelClient } from "@/kernel/types";
import {
  credentialsDescribe,
  credentialsSet,
  credentialsUnset,
  defaultsSet,
  discoverModels,
  legacyList,
  providersPresets,
  routesDelete,
  routesImportLegacy,
  routesList,
  routesPut,
  testConnection,
} from "./api";
import {
  buildRouteRequest,
  classifyError,
  DEFAULT_PROTOCOLS,
  discoverAsDraftModels,
  draftFromCard,
  emptyRouteDraft,
  findRoute,
  groupProviderCards,
  localLlamaBaseUrl,
  normalizeCatalog,
  normalizeCredential,
  normalizeDiscover,
  normalizeLegacy,
  normalizePutRoute,
  normalizeRoutes,
  normalizeTestResult,
  parseImportSummary,
  probeRequest,
  restartRequired,
  routeForCard,
  routeNeedsCredential,
  routeToDraft,
  THINKING_LEVELS,
  validateRouteDraft,
  type ClassifiedError,
  type LegacyInfo,
  type RouteDraft,
} from "./logic";
import type {
  CredentialInfo,
  KnownErrorCode,
  PresetCard,
  ProviderCatalog,
  RouteRecord,
  TestConnectionResult,
} from "./types";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { ModelsT } from "./i18n";
import css from "./models.module.css";

export interface ProvidersTabProps {
  kernel: KernelClient;
  t: ModelsT;
  /** 外部只读（SCHEMA_TOO_NEW 等）；缺省 false。 */
  readonly?: boolean;
}

interface ProvidersData {
  catalog: ProviderCatalog;
  routes: RouteRecord[];
  templateProviderId: string;
  legacy: LegacyInfo;
}

type TestState =
  | { status: "testing" }
  | { status: "ok"; result: TestConnectionResult }
  | { status: "fail"; result: TestConnectionResult }
  | { status: "error"; error: ClassifiedError };

function joinClass(...parts: Array<string | false | null | undefined>): string {
  return parts.filter((p): p is string => typeof p === "string" && p !== "").join(" ");
}

export function ProvidersTab({ kernel, t, readonly = false }: ProvidersTabProps): ReactNode {
  const load = useCallback(async (): Promise<ProvidersData> => {
    const [presetsRaw, routesRaw, legacyRaw] = await Promise.all([
      providersPresets(kernel),
      routesList(kernel),
      legacyList(kernel),
    ]);
    const snapshot = normalizeRoutes(routesRaw);
    return {
      catalog: normalizeCatalog(presetsRaw),
      routes: snapshot.routes,
      templateProviderId: snapshot.templateProviderId,
      legacy: normalizeLegacy(legacyRaw),
    };
  }, [kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const routes = useMemo(() => loader.data?.routes ?? [], [loader.data]);
  const catalog = loader.data?.catalog ?? null;
  const legacy = loader.data?.legacy ?? null;
  const groups = useMemo(() => (catalog === null ? [] : groupProviderCards(catalog)), [catalog]);

  const [credStates, setCredStates] = useState<Record<string, CredentialInfo>>({});
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RouteDraft | null>(null);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [cred, setCred] = useState<CredentialInfo | null>(null);
  const [credError, setCredError] = useState<ClassifiedError | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [credBusy, setCredBusy] = useState(false);
  const [credMessage, setCredMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoverMessage, setDiscoverMessage] = useState("");
  const [importing, setImporting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [actionError, setActionError] = useState<ClassifiedError | null>(null);
  const [actionMessage, setActionMessage] = useState("");
  const [testStates, setTestStates] = useState<Record<string, TestState>>({});

  const isReadonly =
    readonly ||
    loader.error?.known === "SCHEMA_TOO_NEW" ||
    actionError?.known === "SCHEMA_TOO_NEW" ||
    credError?.known === "SCHEMA_TOO_NEW";

  const describeCred = useCallback(
    async (routeId: string): Promise<void> => {
      setCredError(null);
      try {
        const info = normalizeCredential(await credentialsDescribe(kernel, routeId));
        setCred(info);
        setCredStates((prev) => ({ ...prev, [routeId]: info }));
      } catch (err) {
        setCred(null);
        setCredError(classifyError(err));
      }
    },
    [kernel]
  );

  // 卡片上的凭据状态（只显示后端给的掩码；绝不请求/显示明文）。
  useEffect(() => {
    if (routes.length === 0) return;
    let cancelled = false;
    const targets = routes.filter((r) => routeNeedsCredential(r));
    if (targets.length === 0) return;
    void Promise.all(
      targets.map(async (r): Promise<readonly [string, CredentialInfo] | null> => {
        try {
          return [
            r.routeId,
            normalizeCredential(await credentialsDescribe(kernel, r.routeId)),
          ] as const;
        } catch {
          return null;
        }
      })
    ).then((entries) => {
      if (cancelled) return;
      const map: Record<string, CredentialInfo> = {};
      for (const entry of entries) {
        if (entry !== null) map[entry[0]] = entry[1];
      }
      setCredStates(map);
    });
    return () => {
      cancelled = true;
    };
  }, [routes, kernel]);

  const resetEditorMessages = useCallback((): void => {
    setKeyInput("");
    setCred(null);
    setCredError(null);
    setCredMessage("");
    setDiscoverMessage("");
    setConfirmingDelete(false);
    setActionError(null);
    setActionMessage("");
  }, []);

  const openRoute = useCallback(
    (route: RouteRecord): void => {
      setSelectedRouteId(route.routeId);
      setDraft(routeToDraft(route));
      setIsNewDraft(false);
      resetEditorMessages();
      if (routeNeedsCredential(route)) void describeCred(route.routeId);
    },
    [describeCred, resetEditorMessages]
  );

  const openCard = useCallback(
    (card: PresetCard): void => {
      const existing = routeForCard(routes, card);
      if (existing !== undefined) {
        openRoute(existing);
        return;
      }
      const next = draftFromCard(card);
      if (next.baseURL === "" && card.routeId === "local-llama") {
        next.baseURL = localLlamaBaseUrl(8143);
      }
      setSelectedRouteId(null);
      setDraft(next);
      setIsNewDraft(true);
      resetEditorMessages();
    },
    [openRoute, resetEditorMessages, routes]
  );

  const openCustom = useCallback((): void => {
    setSelectedRouteId(null);
    setDraft(emptyRouteDraft());
    setIsNewDraft(true);
    resetEditorMessages();
  }, [resetEditorMessages]);

  const patchDraft = useCallback((patch: Partial<RouteDraft>): void => {
    setDraft((prev) => (prev === null ? prev : { ...prev, ...patch }));
  }, []);
  const patchCompat = useCallback((patch: Partial<RouteDraft["compat"]>): void => {
    setDraft((prev) => (prev === null ? prev : { ...prev, compat: { ...prev.compat, ...patch } }));
  }, []);
  const patchModel = useCallback(
    (index: number, patch: Partial<RouteDraft["models"][number]>): void => {
      setDraft((prev) =>
        prev === null
          ? prev
          : { ...prev, models: prev.models.map((m, i) => (i === index ? { ...m, ...patch } : m)) }
      );
    },
    []
  );
  const addModelRow = useCallback((): void => {
    setDraft((prev) =>
      prev === null
        ? prev
        : { ...prev, models: [...prev.models, { id: "", contextWindow: "", maxTokens: "" }] }
    );
  }, []);
  const removeModelRow = useCallback((index: number): void => {
    setDraft((prev) =>
      prev === null ? prev : { ...prev, models: prev.models.filter((_, i) => i !== index) }
    );
  }, []);

  const handleSave = useCallback((): void => {
    if (draft === null || isReadonly) return;
    setActionError(null);
    setActionMessage("");
    const validation = validateRouteDraft(draft);
    if (!validation.ok) {
      setActionError({
        code: "providers/form-invalid",
        message: t("panel.models.editor.invalid", { fields: validation.errors.join(", ") }),
        known: null,
      });
      return;
    }
    const request = buildRouteRequest(draft);
    setSaving(true);
    void (async () => {
      try {
        const raw = await routesPut(kernel, request);
        const saved = normalizePutRoute(raw);
        setActionMessage(
          t(restartRequired(raw) ? "panel.models.savedRestart" : "panel.models.saved")
        );
        reload();
        if (saved !== null) {
          setSelectedRouteId(saved.routeId);
          setDraft(routeToDraft(saved));
          setIsNewDraft(false);
          if (routeNeedsCredential(saved)) await describeCred(saved.routeId);
        }
      } catch (err) {
        setActionError(classifyError(err));
      } finally {
        setSaving(false);
      }
    })();
  }, [describeCred, draft, isReadonly, kernel, reload, t]);

  const handleDelete = useCallback((): void => {
    setConfirmingDelete(false);
    if (selectedRouteId === null || isNewDraft || isReadonly) return;
    const routeId = selectedRouteId;
    setActionError(null);
    void (async () => {
      try {
        await routesDelete(kernel, routeId);
        setSelectedRouteId(null);
        setDraft(null);
        setCred(null);
        setCredError(null);
        setKeyInput("");
        setActionMessage(t("panel.models.providers.deleteDone", { route: routeId }));
        reload();
      } catch (err) {
        setActionError(classifyError(err));
      }
    })();
  }, [isNewDraft, isReadonly, kernel, reload, selectedRouteId, t]);

  const handleSetDefault = useCallback((): void => {
    if (draft === null || isReadonly) return;
    setActionError(null);
    if (selectedRouteId === null || isNewDraft) {
      setActionError({
        code: "providers/route-not-saved",
        message: t("panel.models.editor.saveFirstForDefault"),
        known: null,
      });
      return;
    }
    const first = draft.models.find((m) => m.id.trim() !== "");
    if (first === undefined) {
      setActionError({
        code: "providers/invalid-default",
        message: t("panel.models.editor.noModelToDefault"),
        known: null,
      });
      return;
    }
    const routeId = selectedRouteId;
    const model = first.id.trim();
    void (async () => {
      try {
        await defaultsSet(kernel, { defaultRoute: routeId, defaultModel: model });
        setActionMessage(t("panel.models.editor.defaultSet", { route: routeId, model }));
      } catch (err) {
        setActionError(classifyError(err));
      }
    })();
  }, [draft, isNewDraft, isReadonly, kernel, selectedRouteId, t]);

  const handleTest = useCallback(
    (targetRouteId: string | null): void => {
      let request: JsonObject;
      let key: string;
      if (targetRouteId !== null) {
        request = { routeId: targetRouteId };
        key = targetRouteId;
      } else if (draft !== null && !isNewDraft && selectedRouteId !== null) {
        // 编辑器里的已保存路由：按 routeId 探活（内核用存储路由补全 provider/baseURL/api）。
        request = { routeId: selectedRouteId };
        key = "draft";
      } else if (draft !== null) {
        // 未保存草稿：按 provider + baseURL + api 探活（test-before-save）。
        request = probeRequest(null, draft);
        key = "draft";
      } else {
        return;
      }
      setTestStates((prev) => ({ ...prev, [key]: { status: "testing" } }));
      void (async () => {
        try {
          const result = normalizeTestResult(await testConnection(kernel, request));
          setTestStates((prev) => ({
            ...prev,
            [key]: result.ok ? { status: "ok", result } : { status: "fail", result },
          }));
        } catch (err) {
          setTestStates((prev) => ({
            ...prev,
            [key]: { status: "error", error: classifyError(err) },
          }));
        }
      })();
    },
    [draft, isNewDraft, kernel, selectedRouteId]
  );

  const handleDiscover = useCallback((): void => {
    if (draft === null || isReadonly) return;
    const savedId = isNewDraft ? null : selectedRouteId;
    const request = probeRequest(savedId, draft);
    setDiscovering(true);
    setDiscoverMessage("");
    setActionError(null);
    void (async () => {
      try {
        const found = normalizeDiscover(await discoverModels(kernel, request));
        setDraft((prev) => {
          if (prev === null) return prev;
          const merged = discoverAsDraftModels(prev.models, found);
          return { ...prev, models: merged };
        });
        setDiscoverMessage(
          found.length === 0
            ? t("panel.models.editor.discoverEmpty")
            : t("panel.models.editor.discoverResult", { count: found.length })
        );
      } catch (err) {
        setActionError(classifyError(err));
      } finally {
        setDiscovering(false);
      }
    })();
  }, [draft, isNewDraft, isReadonly, kernel, selectedRouteId, t]);

  const handleImportLegacy = useCallback((): void => {
    if (isReadonly) return;
    setImporting(true);
    setActionError(null);
    setActionMessage("");
    void (async () => {
      try {
        const raw = await routesImportLegacy(kernel, {});
        const sum = parseImportSummary(raw) ?? { created: 0, updated: 0, skipped: 0 };
        setActionMessage(t("panel.models.providers.importResult", sum));
        reload();
      } catch (err) {
        setActionError(classifyError(err));
      } finally {
        setImporting(false);
      }
    })();
  }, [isReadonly, kernel, reload, t]);

  const handleSaveKey = useCallback((): void => {
    if (selectedRouteId === null || isReadonly || credBusy) return;
    const value = keyInput.trim();
    if (value === "") {
      setCredError({
        code: "providers/invalid-argument",
        message: t("panel.models.cred.needKey"),
        known: null,
      });
      return;
    }
    const routeId = selectedRouteId;
    setCredBusy(true);
    setCredError(null);
    setCredMessage("");
    void (async () => {
      try {
        await credentialsSet(kernel, routeId, value);
        // 明文立即从组件状态清除，此后只显示后端返回的掩码。
        setKeyInput("");
        setCredMessage(t("panel.models.cred.saved"));
        await describeCred(routeId);
      } catch (err) {
        setCredError(classifyError(err));
      } finally {
        setCredBusy(false);
      }
    })();
  }, [credBusy, describeCred, isReadonly, kernel, keyInput, selectedRouteId, t]);

  const handleClearKey = useCallback((): void => {
    if (selectedRouteId === null || isReadonly || credBusy) return;
    const routeId = selectedRouteId;
    setCredBusy(true);
    setCredError(null);
    setCredMessage("");
    void (async () => {
      try {
        await credentialsUnset(kernel, routeId);
        setKeyInput("");
        setCredMessage(t("panel.models.cred.cleared"));
        await describeCred(routeId);
      } catch (err) {
        setCredError(classifyError(err));
      } finally {
        setCredBusy(false);
      }
    })();
  }, [credBusy, describeCred, isReadonly, kernel, selectedRouteId, t]);

  const handleFix = useCallback(
    (known: KnownErrorCode): void => {
      if (known === "MISSING_CREDENTIAL") setCredMessage(t("panel.models.cred.required"));
    },
    [t]
  );

  const renderTestState = (key: string, targetRouteId: string | null): ReactNode => {
    const state = testStates[key];
    if (state === undefined) return null;
    if (state.status === "testing") {
      return (
        <p className={css.hint} data-testid={`models-test-${key}`}>
          {t("panel.models.providers.testing")}
        </p>
      );
    }
    if (state.status === "error") {
      return <ErrorBanner error={state.error} t={t} onRetry={() => handleTest(targetRouteId)} />;
    }
    if (state.status === "ok") {
      return (
        <div className={css.notice} data-kind="ok" data-testid={`models-test-${key}`}>
          <span>
            {t("panel.models.providers.testOk", {
              ms: state.result.latencyMs,
              count: state.result.models.length,
            })}
          </span>
        </div>
      );
    }
    const failure = state.result.error;
    if (failure !== undefined) {
      const classified = classifyError({ code: failure.code, message: failure.message });
      if (classified.known !== null) {
        return (
          <ErrorBanner
            error={classified}
            t={t}
            onFix={handleFix}
            onRetry={() => handleTest(targetRouteId)}
          />
        );
      }
      return (
        <div
          className={css.notice}
          data-kind="error"
          role="alert"
          data-testid={`models-test-${key}`}
        >
          <span>
            {t("panel.models.providers.testFail", {
              message: `${failure.message}${failure.code !== "" ? ` [${failure.code}]` : ""}`,
            })}
          </span>
        </div>
      );
    }
    return (
      <div className={css.notice} data-kind="error" role="alert" data-testid={`models-test-${key}`}>
        <span>{t("panel.models.providers.testFail", { message: "" })}</span>
      </div>
    );
  };

  if (loader.loading && loader.data === null) {
    return (
      <div className={css.body} data-testid="models-tab-providers">
        <LoadingBlock t={t} />
      </div>
    );
  }

  const protocols = catalog?.protocols ?? [...DEFAULT_PROTOCOLS];
  const selectedRoute = findRoute(routes, selectedRouteId);
  const legacyCount = legacy === null ? 0 : legacy.adapters.length + legacy.models.length;

  return (
    <div className={css.body} data-testid="models-tab-providers">
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {actionError !== null && <ErrorBanner error={actionError} t={t} onFix={handleFix} />}
      {credError !== null && (
        <div className={css.notice} data-kind="error" role="alert" data-testid="models-cred-banner">
          <span>
            {credError.message !== ""
              ? credError.message
              : t("panel.models.error.actionFailed", { message: credError.code })}
          </span>
        </div>
      )}
      {actionMessage !== "" && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="models-action-message"
        >
          <span>{actionMessage}</span>
        </div>
      )}

      <div className={css.toolbar}>
        <Button size="sm" variant="outline" data-testid="models-providers-refresh" onClick={reload}>
          {t("panel.models.refresh")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-testid="models-import-legacy"
          disabled={isReadonly || importing}
          onClick={handleImportLegacy}
        >
          {importing
            ? t("panel.models.providers.importing")
            : t("panel.models.providers.importLegacy")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-testid="models-new-custom"
          disabled={isReadonly}
          onClick={openCustom}
        >
          {t("panel.models.providers.createCustom")}
        </Button>
      </div>

      {groups.map((group) => (
        <section
          key={group.category}
          className={css.section}
          data-testid={`models-group-${group.category}`}
        >
          <h3 className={css.sectionTitle}>
            {t(`panel.models.providers.group.${group.category}`)}
          </h3>
          <div className={css.grid}>
            {group.cards.map((card) => {
              const route = routeForCard(routes, card);
              const info = route === undefined ? undefined : credStates[route.routeId];
              const active =
                (route !== undefined && selectedRouteId === route.routeId) ||
                (route === undefined && isNewDraft && draft !== null && draft.presetId === card.id);
              return (
                <article
                  key={card.id}
                  className={joinClass(css.card, active && css.cardActive)}
                  data-testid={`provider-card-${card.id}`}
                  data-route-id={card.routeId}
                >
                  <div className={css.cardHead}>
                    <h4 className={css.cardName}>{card.name}</h4>
                    <span
                      className={css.badge}
                      data-tone={route === undefined ? undefined : route.enabled ? "ok" : "warn"}
                    >
                      {route === undefined
                        ? t("panel.models.providers.noRoute")
                        : route.enabled
                          ? t("panel.models.providers.enabled")
                          : t("panel.models.providers.disabled")}
                    </span>
                  </div>
                  <p className={css.cardMeta}>
                    {card.api ?? card.apiHint ?? t("panel.models.providers.apiAuto")} ·{" "}
                    {card.baseURL ?? "—"}
                  </p>
                  {card.routeId === "local-llama" && <p className={css.cardMeta}>{card.notes}</p>}
                  {!card.verified && (
                    <span className={css.badge} data-tone="warn">
                      {t("panel.models.providers.unverified")}
                    </span>
                  )}
                  <div className={css.cardRow}>
                    {card.credentialRef === null ? (
                      <span className={css.badge}>{t("panel.models.cred.localNone")}</span>
                    ) : info !== undefined ? (
                      <span
                        className={css.badge}
                        data-tone={info.configured ? "ok" : "warn"}
                        data-testid={`provider-cred-${card.id}`}
                      >
                        {info.configured
                          ? t("panel.models.cred.masked", { masked: info.masked ?? "••••" })
                          : t("panel.models.providers.unconfigured")}
                      </span>
                    ) : (
                      <span className={css.badge}>
                        {route === undefined
                          ? t("panel.models.providers.unconfigured")
                          : t("panel.models.cred.unconfigured")}
                      </span>
                    )}
                  </div>
                  <div className={css.cardRow}>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid={`provider-open-${card.id}`}
                      onClick={() => {
                        openCard(card);
                      }}
                    >
                      {t("panel.models.providers.open")}
                    </Button>
                    {route !== undefined && (
                      <Button
                        size="sm"
                        variant="ghost"
                        data-testid={`provider-test-${card.id}`}
                        disabled={testStates[route.routeId]?.status === "testing"}
                        onClick={() => {
                          handleTest(route.routeId);
                        }}
                      >
                        {testStates[route.routeId]?.status === "testing"
                          ? t("panel.models.providers.testing")
                          : t("panel.models.providers.quickTest")}
                      </Button>
                    )}
                  </div>
                  {route !== undefined && renderTestState(route.routeId, route.routeId)}
                </article>
              );
            })}
          </div>
        </section>
      ))}

      {legacy !== null && (
        <section className={css.section} data-testid="models-legacy">
          <h3 className={css.sectionTitle}>{t("panel.models.providers.legacyTitle")}</h3>
          {legacyCount === 0 ? (
            <p className={css.hint}>{t("panel.models.providers.legacyEmpty")}</p>
          ) : (
            <>
              <p className={css.text}>
                {t("panel.models.providers.legacyAdapters", { n: legacy.adapters.length })} ·{" "}
                {t("panel.models.providers.legacyModels", { n: legacy.models.length })}
              </p>
              <ul className={css.list}>
                {legacy.adapters.slice(0, 5).map((a) => (
                  <li key={a.adapterId} className={css.listItem}>
                    <span className={css.listMain}>
                      <span className={css.text}>{a.name}</span>
                      <span className={joinClass(css.hint, css.mono)}>{a.credentialRef}</span>
                    </span>
                    {a.needsReview && (
                      <span className={css.badge} data-tone="warn">
                        {t("panel.models.providers.unverified")}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {draft !== null && (
        <section className={css.editor} data-testid="models-editor">
          <h3 className={css.sectionTitle}>
            {t("panel.models.editor.title", {
              route: draft.routeId === "" ? draft.displayName : draft.routeId,
            })}
          </h3>
          <p className={css.hint}>{t("panel.models.providers.routeEditorHint")}</p>
          <div className={css.formGrid}>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-route-id">
                {t("panel.models.editor.routeId")}
              </label>
              <Input
                id="models-route-id"
                data-testid="models-route-id"
                value={draft.routeId}
                disabled={!isNewDraft || isReadonly}
                onChange={(e) => {
                  patchDraft({ routeId: e.target.value });
                }}
              />
              <span className={css.hint}>{t("panel.models.editor.routeIdHint")}</span>
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-display-name">
                {t("panel.models.editor.displayName")}
              </label>
              <Input
                id="models-display-name"
                data-testid="models-display-name"
                value={draft.displayName}
                disabled={isReadonly}
                onChange={(e) => {
                  patchDraft({ displayName: e.target.value });
                }}
              />
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-api">
                {t("panel.models.editor.api")}
              </label>
              <select
                id="models-api"
                className={css.select}
                data-testid="models-api"
                value={draft.api}
                disabled={isReadonly}
                onChange={(e) => {
                  patchDraft({ api: e.target.value });
                }}
              >
                {draft.builtin && <option value="">{t("panel.models.editor.apiCatalog")}</option>}
                {protocols.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-base-url">
                {t("panel.models.editor.baseURL")}
              </label>
              <Input
                id="models-base-url"
                data-testid="models-base-url"
                value={draft.baseURL}
                disabled={isReadonly}
                onChange={(e) => {
                  patchDraft({ baseURL: e.target.value });
                }}
              />
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-cred-ref">
                {t("panel.models.editor.credentialRef")}
              </label>
              <Input
                id="models-cred-ref"
                data-testid="models-credential-ref"
                value={draft.credentialRef}
                disabled={isReadonly || draft.credentialRef !== ""}
                onChange={(e) => {
                  patchDraft({ credentialRef: e.target.value });
                }}
              />
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="models-reasoning-effort">
                {t("panel.models.editor.reasoningEffort")}
              </label>
              <select
                id="models-reasoning-effort"
                className={css.select}
                data-testid="models-reasoning-effort"
                value={draft.reasoningEffort}
                disabled={isReadonly}
                onChange={(e) => {
                  patchDraft({ reasoningEffort: e.target.value });
                }}
              >
                <option value="">{t("panel.models.editor.none")}</option>
                {THINKING_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
            </div>
            <div className={css.fieldWide}>
              <Checkbox
                checked={draft.enabled}
                disabled={isReadonly}
                label={t("panel.models.editor.enabled")}
                onChange={(next) => {
                  patchDraft({ enabled: next });
                }}
              />
            </div>
          </div>

          <div className={css.details}>
            <h4 className={css.sectionTitle}>{t("panel.models.editor.models")}</h4>
            {draft.models.length === 0 && (
              <p className={css.hint} data-testid="models-no-models">
                {t("panel.models.editor.noModels")}
              </p>
            )}
            {draft.models.map((m, index) => (
              <div key={index} className={css.modelRow} data-testid={`models-model-row-${index}`}>
                <Input
                  aria-label={t("panel.models.editor.modelId")}
                  placeholder={t("panel.models.editor.modelId")}
                  data-testid={`models-model-id-${index}`}
                  value={m.id}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patchModel(index, { id: e.target.value });
                  }}
                />
                <Input
                  aria-label={t("panel.models.editor.contextWindow")}
                  placeholder={t("panel.models.editor.contextWindow")}
                  data-testid={`models-model-ctx-${index}`}
                  value={m.contextWindow}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patchModel(index, { contextWindow: e.target.value });
                  }}
                />
                <Input
                  aria-label={t("panel.models.editor.maxTokens")}
                  placeholder={t("panel.models.editor.maxTokens")}
                  data-testid={`models-model-max-${index}`}
                  value={m.maxTokens}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patchModel(index, { maxTokens: e.target.value });
                  }}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={`models-model-remove-${index}`}
                  disabled={isReadonly}
                  onClick={() => {
                    removeModelRow(index);
                  }}
                >
                  {t("panel.models.remove")}
                </Button>
              </div>
            ))}
            <div className={css.actions}>
              <Button
                size="sm"
                variant="outline"
                data-testid="models-add-model"
                disabled={isReadonly}
                onClick={addModelRow}
              >
                {t("panel.models.editor.addModel")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid="models-discover"
                disabled={isReadonly || discovering}
                onClick={handleDiscover}
              >
                {discovering
                  ? t("panel.models.editor.discovering")
                  : t("panel.models.editor.discover")}
              </Button>
              {discoverMessage !== "" && (
                <span className={css.hint} data-testid="models-discover-message">
                  {discoverMessage}
                </span>
              )}
            </div>
          </div>

          <details className={css.details}>
            <summary className={css.summary}>{t("panel.models.editor.advanced")}</summary>
            <div className={css.compatGrid}>
              <Checkbox
                checked={draft.compat.supportsDeveloperRole}
                disabled={isReadonly}
                label={t("panel.models.editor.compat.supportsDeveloperRole")}
                onChange={(next) => {
                  patchCompat({ supportsDeveloperRole: next });
                }}
              />
              <Checkbox
                checked={draft.compat.supportsReasoningEffort}
                disabled={isReadonly}
                label={t("panel.models.editor.compat.supportsReasoningEffort")}
                onChange={(next) => {
                  patchCompat({ supportsReasoningEffort: next });
                }}
              />
              <Input
                aria-label={t("panel.models.editor.compat.thinkingFormat")}
                placeholder={t("panel.models.editor.compat.thinkingFormat")}
                data-testid="models-compat-thinking-format"
                value={draft.compat.thinkingFormat}
                disabled={isReadonly}
                onChange={(e) => {
                  patchCompat({ thinkingFormat: e.target.value });
                }}
              />
              <Input
                aria-label={t("panel.models.editor.compat.maxTokensField")}
                placeholder={t("panel.models.editor.compat.maxTokensField")}
                data-testid="models-compat-max-tokens-field"
                value={draft.compat.maxTokensField}
                disabled={isReadonly}
                onChange={(e) => {
                  patchCompat({ maxTokensField: e.target.value });
                }}
              />
              <Input
                aria-label={t("panel.models.editor.compat.thinkingTokenBudgetField")}
                placeholder={t("panel.models.editor.compat.thinkingTokenBudgetField")}
                data-testid="models-compat-thinking-budget-field"
                value={draft.compat.thinkingTokenBudgetField}
                disabled={isReadonly}
                onChange={(e) => {
                  patchCompat({ thinkingTokenBudgetField: e.target.value });
                }}
              />
              <Input
                aria-label={t("panel.models.editor.defaultContextWindow")}
                placeholder={t("panel.models.editor.defaultContextWindow")}
                data-testid="models-default-context-window"
                value={draft.defaultContextWindow}
                disabled={isReadonly}
                onChange={(e) => {
                  patchDraft({ defaultContextWindow: e.target.value });
                }}
              />
              <Input
                aria-label={t("panel.models.editor.defaultMaxTokens")}
                placeholder={t("panel.models.editor.defaultMaxTokens")}
                data-testid="models-default-max-tokens"
                value={draft.defaultMaxTokens}
                disabled={isReadonly}
                onChange={(e) => {
                  patchDraft({ defaultMaxTokens: e.target.value });
                }}
              />
            </div>
          </details>

          <section className={css.section} data-testid="models-cred-section">
            <h4 className={css.sectionTitle}>{t("panel.models.cred.title")}</h4>
            <p className={css.text}>
              {t("panel.models.cred.ref")}：
              <span className={joinClass(css.mono)} data-testid="models-cred-ref">
                {cred?.ref ?? (draft.credentialRef === "" ? "—" : draft.credentialRef)}
              </span>
            </p>
            <p className={css.text}>
              {t("panel.models.cred.status")}：
              {cred !== null ? (
                <span
                  className={css.badge}
                  data-tone={cred.configured ? "ok" : "warn"}
                  data-testid="models-cred-status"
                >
                  {cred.configured
                    ? t("panel.models.cred.masked", { masked: cred.masked ?? "••••" })
                    : t("panel.models.cred.unconfigured")}
                </span>
              ) : (
                <span className={css.badge} data-testid="models-cred-status">
                  {t("panel.models.cred.unconfigured")}
                </span>
              )}
            </p>
            {selectedRoute !== undefined &&
              routeNeedsCredential(selectedRoute) &&
              cred !== null &&
              !cred.configured && (
                <div className={css.notice} data-kind="warn" data-testid="models-cred-required">
                  <span>{t("panel.models.cred.required")}</span>
                </div>
              )}
            {selectedRoute === undefined || isNewDraft ? (
              <p className={css.hint} data-testid="models-cred-save-first">
                {t("panel.models.cred.saveFirst")}
              </p>
            ) : (
              <div className={css.row}>
                <Input
                  type="password"
                  autoComplete="off"
                  aria-label={t("panel.models.cred.placeholder")}
                  placeholder={t("panel.models.cred.placeholder")}
                  data-testid="models-cred-input"
                  value={keyInput}
                  disabled={isReadonly || credBusy || (cred !== null && !cred.writable)}
                  onChange={(e) => {
                    setKeyInput(e.target.value);
                  }}
                />
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="models-cred-save"
                  disabled={isReadonly || credBusy || (cred !== null && !cred.writable)}
                  onClick={handleSaveKey}
                >
                  {t("panel.models.cred.saveKey")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="models-cred-clear"
                  disabled={isReadonly || credBusy || cred?.configured !== true}
                  onClick={handleClearKey}
                >
                  {t("panel.models.cred.clearKey")}
                </Button>
              </div>
            )}
            {credMessage !== "" && (
              <p className={css.hint} data-testid="models-cred-message">
                {credMessage}
              </p>
            )}
            <p className={css.hint}>{t("panel.models.cred.hint")}</p>
          </section>

          <div className={css.actions}>
            <Button
              size="sm"
              variant="primary"
              data-testid="models-route-save"
              disabled={isReadonly || saving}
              onClick={handleSave}
            >
              {saving ? t("panel.models.saving") : t("panel.models.editor.saveRoute")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              data-testid="models-route-test"
              disabled={testStates["draft"]?.status === "testing"}
              onClick={() => {
                handleTest(null);
              }}
            >
              {t("panel.models.editor.test")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              data-testid="models-route-default"
              disabled={isReadonly}
              onClick={handleSetDefault}
            >
              {t("panel.models.editor.setDefault")}
            </Button>
            {!isNewDraft && selectedRouteId !== null && (
              <Button
                size="sm"
                variant="ghost"
                data-testid="models-route-delete"
                disabled={isReadonly}
                onClick={() => {
                  setConfirmingDelete(true);
                }}
              >
                {t("panel.models.editor.deleteRoute")}
              </Button>
            )}
          </div>
          {confirmingDelete && (
            <div
              className={css.notice}
              data-kind="warn"
              role="alertdialog"
              data-testid="models-delete-confirm"
            >
              <span>{t("panel.models.editor.deleteConfirm", { route: draft.routeId })}</span>
              <span className={css.row}>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="models-route-delete-confirm"
                  onClick={handleDelete}
                >
                  {t("panel.models.delete")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="models-route-delete-cancel"
                  onClick={() => {
                    setConfirmingDelete(false);
                  }}
                >
                  {t("panel.models.cancel")}
                </Button>
              </span>
            </div>
          )}
          {renderTestState("draft", null)}
        </section>
      )}
    </div>
  );
}
