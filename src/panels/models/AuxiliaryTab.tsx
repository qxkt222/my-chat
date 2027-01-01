// panels/models/AuxiliaryTab.tsx — 辅助模型页：4 个任务槽（会话标题 / 翻译 / 时间线报告 / 自动审查）
// 各选「自动 / 跟随主模型 / 指定路由与模型」；读 auxiliary.get，写 auxiliary.set / auxiliary.clear。
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { JsonObject, KernelClient } from "@/kernel/types";
import { auxiliaryClear, auxiliaryGet, auxiliarySet, routesList } from "./api";
import {
  buildAuxRequest,
  classifyError,
  findRoute,
  modelIdsOf,
  normalizeAuxiliary,
  normalizeRoutes,
  type ClassifiedError,
} from "./logic";
import type { AuxiliaryMode, AuxiliaryState, KnownErrorCode, RouteRecord } from "./types";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { ModelsT } from "./i18n";
import css from "./models.module.css";

export interface AuxiliaryTabProps {
  kernel: KernelClient;
  t: ModelsT;
  readonly?: boolean;
}

interface AuxData {
  state: AuxiliaryState;
  routes: RouteRecord[];
}

interface SlotForm {
  mode: AuxiliaryMode;
  routeId: string;
  model: string;
  reasoningEffort: string;
}

function formOf(state: AuxiliaryState, slot: string): SlotForm {
  const rec = state.slots[slot];
  return {
    mode: rec?.mode ?? "auto",
    routeId: rec?.routeId ?? "",
    model: rec?.model ?? "",
    reasoningEffort: rec?.reasoningEffort ?? "",
  };
}

export function AuxiliaryTab({ kernel, t, readonly = false }: AuxiliaryTabProps): ReactNode {
  const load = useCallback(async (): Promise<AuxData> => {
    const [auxRaw, routesRaw] = await Promise.all([auxiliaryGet(kernel), routesList(kernel)]);
    return { state: normalizeAuxiliary(auxRaw), routes: normalizeRoutes(routesRaw).routes };
  }, [kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const routes = loader.data?.routes ?? [];

  const [formsEdit, setFormsEdit] = useState<Record<string, SlotForm> | null>(null);
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [message, setMessage] = useState("");

  const data = loader.data;
  const forms: Record<string, SlotForm> = useMemo(() => {
    const base: Record<string, SlotForm> = {};
    if (data !== null) {
      for (const slot of data.state.slotNames) base[slot] = formOf(data.state, slot);
    }
    return formsEdit === null ? base : { ...base, ...formsEdit };
  }, [data, formsEdit]);

  const isReadonly =
    readonly || loader.error?.known === "SCHEMA_TOO_NEW" || error?.known === "SCHEMA_TOO_NEW";

  const clearEdit = useCallback((slot: string): void => {
    setFormsEdit((prev) => {
      if (prev === null) return prev;
      const next = { ...prev };
      delete next[slot];
      return next;
    });
  }, []);

  const patchForm = useCallback(
    (slot: string, patch: Partial<SlotForm>): void => {
      const current = forms[slot] ?? { mode: "auto", routeId: "", model: "", reasoningEffort: "" };
      setFormsEdit((prev) => ({ ...(prev ?? {}), [slot]: { ...current, ...patch } }));
    },
    [forms]
  );

  const handleSave = useCallback(
    (slot: string): void => {
      if (isReadonly) return;
      const form = forms[slot] ?? { mode: "auto", routeId: "", model: "", reasoningEffort: "" };
      setError(null);
      setMessage("");
      if (form.mode === "specific" && (form.routeId === "" || form.model === "")) {
        setError({
          code: "providers/invalid-auxiliary",
          message: t("panel.models.aux.specificIncomplete"),
          known: null,
        });
        return;
      }
      const request: JsonObject = buildAuxRequest(
        slot,
        form.mode,
        form.routeId,
        form.model,
        form.reasoningEffort
      );
      setBusySlot(slot);
      void (async () => {
        try {
          await auxiliarySet(kernel, request);
          clearEdit(slot);
          setMessage(t("panel.models.savedRestart"));
          reload();
        } catch (err) {
          setError(classifyError(err));
        } finally {
          setBusySlot(null);
        }
      })();
    },
    [clearEdit, forms, isReadonly, kernel, reload, t]
  );

  const handleClear = useCallback(
    (slot: string): void => {
      if (isReadonly) return;
      setError(null);
      setMessage("");
      setBusySlot(slot);
      void (async () => {
        try {
          await auxiliaryClear(kernel, slot);
          clearEdit(slot);
          setMessage(t("panel.models.aux.cleared", { slot: t(`panel.models.aux.slot.${slot}`) }));
          reload();
        } catch (err) {
          setError(classifyError(err));
        } finally {
          setBusySlot(null);
        }
      })();
    },
    [clearEdit, isReadonly, kernel, reload, t]
  );

  const handleFix = useCallback((_known: KnownErrorCode): void => undefined, []);

  if (loader.loading && loader.data === null) {
    return (
      <div className={css.body} data-testid="models-tab-auxiliary">
        <LoadingBlock t={t} />
      </div>
    );
  }

  const slotNames = loader.data?.state.slotNames ?? [];

  return (
    <div className={css.body} data-testid="models-tab-auxiliary">
      <p className={css.hint}>{t("panel.models.aux.desc")}</p>
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {error !== null && <ErrorBanner error={error} t={t} onFix={handleFix} />}
      {message !== "" && (
        <div className={css.notice} data-kind="ok" role="status" data-testid="models-aux-message">
          <span>{message}</span>
        </div>
      )}

      {slotNames.map((slot) => {
        const form = forms[slot] ?? { mode: "auto", routeId: "", model: "", reasoningEffort: "" };
        const route = findRoute(routes, form.routeId === "" ? null : form.routeId);
        const modelIds = modelIdsOf(route);
        const busy = busySlot === slot;
        return (
          <section key={slot} className={css.section} data-testid={`models-aux-slot-${slot}`}>
            <h3 className={css.sectionTitle}>{t(`panel.models.aux.slot.${slot}`)}</h3>
            <div className={css.formGrid}>
              <div className={css.field}>
                <label className={css.label} htmlFor={`models-aux-mode-${slot}`}>
                  {t("panel.models.aux.mode.auto")} / {t("panel.models.aux.mode.primary")} /{" "}
                  {t("panel.models.aux.mode.specific")}
                </label>
                <select
                  id={`models-aux-mode-${slot}`}
                  className={css.select}
                  data-testid={`models-aux-mode-${slot}`}
                  value={form.mode}
                  disabled={isReadonly}
                  onChange={(e) => {
                    patchForm(slot, { mode: e.target.value as AuxiliaryMode });
                  }}
                >
                  <option value="auto">{t("panel.models.aux.mode.auto")}</option>
                  <option value="primary">{t("panel.models.aux.mode.primary")}</option>
                  <option value="specific">{t("panel.models.aux.mode.specific")}</option>
                </select>
              </div>
              {form.mode === "specific" && (
                <>
                  <div className={css.field}>
                    <label className={css.label} htmlFor={`models-aux-route-${slot}`}>
                      {t("panel.models.aux.route")}
                    </label>
                    <select
                      id={`models-aux-route-${slot}`}
                      className={css.select}
                      data-testid={`models-aux-route-${slot}`}
                      value={form.routeId}
                      disabled={isReadonly}
                      onChange={(e) => {
                        const ids = modelIdsOf(
                          findRoute(routes, e.target.value === "" ? null : e.target.value)
                        );
                        patchForm(slot, { routeId: e.target.value, model: ids[0] ?? "" });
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
                    <label className={css.label} htmlFor={`models-aux-model-${slot}`}>
                      {t("panel.models.aux.model")}
                    </label>
                    <select
                      id={`models-aux-model-${slot}`}
                      className={css.select}
                      data-testid={`models-aux-model-${slot}`}
                      value={form.model}
                      disabled={isReadonly || form.routeId === ""}
                      onChange={(e) => {
                        patchForm(slot, { model: e.target.value });
                      }}
                    >
                      <option value="">{t("panel.models.models.needModel")}</option>
                      {modelIds.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}
            </div>
            <div className={css.actions}>
              <Button
                size="sm"
                variant="primary"
                data-testid={`models-aux-save-${slot}`}
                disabled={isReadonly || busy}
                onClick={() => {
                  handleSave(slot);
                }}
              >
                {busy ? t("panel.models.saving") : t("panel.models.aux.saveSlot")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid={`models-aux-clear-${slot}`}
                disabled={isReadonly || busy}
                onClick={() => {
                  handleClear(slot);
                }}
              >
                {t("panel.models.aux.clearSlot")}
              </Button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
