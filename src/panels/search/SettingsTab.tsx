// panels/search/SettingsTab.tsx — 搜索设置页（W7-C）：17 家服务商一览与当前服务商配置、SearXNG 实例、
// 最大结果数、AI 摘要开关、默认跳转引擎、自定义引擎增删改。草稿本地编辑，点「保存」才经
// searchWeb/saveConfig 落库（明文 patch + 密钥 keys 补丁；已保存密钥永不回显，只显示 configured/masked）。

import { useMemo, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Trash2 } from "lucide-react";
import { Button } from "@/ui/primitives/Button";
import { Input } from "@/ui/primitives/Input";
import { Switch } from "@/ui/primitives/Switch";
import { uiServices } from "@/shell/ui-services";
import { CUSTOM_ENGINES_MAX, type CustomEngine } from "@/lib/websearch/engines";
import { SEARXNG_PASSWORD_PATCH_KEY, providerKeyPatchKey } from "@/lib/websearch/providers";
import {
  SEARCH_DEFAULT_ENGINE,
  buildConfigPatch,
  isValidCustomEngine,
  jumpEngineOptions,
  nextCustomEngineId,
  validateSettingsDraft,
  type KeyState,
  type KeyStates,
  type SearchCatalog,
  type SearchConfigPatch,
  type SearchConfigSnapshot,
  type SearchKeysPatch,
  type SearchProviderInfo,
  type SearchWebConfig,
} from "./model";
import type { SearchT } from "./i18n";
import css from "./SearchPanel.module.css";

export interface SettingsTabProps {
  catalog: SearchCatalog;
  config: SearchWebConfig;
  keys: KeyStates;
  t: SearchT;
  saveSettings: (
    patch: SearchConfigPatch,
    keysPatch?: SearchKeysPatch
  ) => Promise<SearchConfigSnapshot>;
}

function cloneConfig(config: SearchWebConfig): SearchWebConfig {
  return { ...config, customEngines: config.customEngines.map((e) => ({ ...e })) };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function configuredText(state: KeyState | undefined, t: SearchT): string {
  if (state?.configured !== true) return t("panels.search.settings.keyMissing");
  return state.masked !== undefined && state.masked !== ""
    ? t("panels.search.settings.keyConfigured", { masked: state.masked })
    : t("panels.search.settings.keyConfiguredNoMask");
}

function passwordConfiguredText(state: KeyState | undefined, t: SearchT): string {
  if (state?.configured !== true) return t("panels.search.settings.keyMissing");
  return state.masked !== undefined && state.masked !== ""
    ? t("panels.search.settings.searxngPasswordConfigured", { masked: state.masked })
    : t("panels.search.settings.searxngPasswordConfiguredNoMask");
}

function providerBadge(
  provider: SearchProviderInfo,
  keys: KeyStates,
  t: SearchT
): { text: string; tone: "ok" | "warn" | "muted" } {
  const state = keys[provider.id];
  if (provider.needsKey) {
    return state?.configured === true
      ? { text: configuredText(state, t), tone: "ok" }
      : { text: t("panels.search.settings.keyMissing"), tone: "warn" };
  }
  if (provider.keyOptional) {
    return state?.configured === true
      ? { text: configuredText(state, t), tone: "ok" }
      : { text: t("panels.search.settings.keyOptional"), tone: "muted" };
  }
  if (provider.needsHost) return { text: t("panels.search.settings.needsHost"), tone: "muted" };
  return { text: t("panels.search.settings.keyFree"), tone: "ok" };
}

function providerRequirement(provider: SearchProviderInfo, t: SearchT): string | null {
  if (provider.needsKey) return t("panels.search.settings.keyRequired");
  if (provider.keyOptional) return t("panels.search.settings.keyOptional");
  return null;
}

export function SettingsTab(props: SettingsTabProps): ReactNode {
  const { catalog, config, keys, t, saveSettings } = props;

  const [draft, setDraft] = useState<SearchWebConfig>(() => cloneConfig(config));
  const [maxText, setMaxText] = useState(() => String(config.maxResults));
  const [keyInput, setKeyInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [newName, setNewName] = useState("");
  const [newTemplate, setNewTemplate] = useState("");
  const [customError, setCustomError] = useState("");
  const [maxError, setMaxError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);

  const providerInfo = catalog.providers.find((p) => p.id === draft.provider);
  const showKeyField = providerInfo?.needsKey === true || providerInfo?.keyOptional === true;
  const showSearxng = draft.provider === "searxng";
  const passwordState = keys[SEARXNG_PASSWORD_PATCH_KEY];

  const engineOptions = useMemo(
    () =>
      jumpEngineOptions(catalog.engines, draft.customEngines, {
        general: t("panels.search.engineGroup.general"),
        site: t("panels.search.engineGroup.site"),
        custom: t("panels.search.engineGroup.custom"),
      }),
    [catalog.engines, draft.customEngines, t]
  );

  const selectProvider = (id: string) => {
    setDraft((d) => ({ ...d, provider: id }));
    setKeyInput("");
    setPasswordInput("");
    setSaveError("");
  };

  const addCustomEngine = () => {
    const name = newName.trim();
    const template = newTemplate.trim();
    if (!isValidCustomEngine(name, template) || draft.customEngines.length >= CUSTOM_ENGINES_MAX) {
      setCustomError(t("panels.search.error.customEngineInvalid"));
      return;
    }
    const id = nextCustomEngineId(draft.customEngines);
    setDraft((d) => ({ ...d, customEngines: [...d.customEngines, { id, name, template }] }));
    setNewName("");
    setNewTemplate("");
    setCustomError("");
  };

  const updateCustomEngine = (id: string, patch: Partial<CustomEngine>) => {
    setDraft((d) => ({
      ...d,
      customEngines: d.customEngines.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    }));
    if (customError !== "") setCustomError("");
  };

  const removeCustomEngine = (id: string) => {
    setDraft((d) => ({
      ...d,
      customEngines: d.customEngines.filter((e) => e.id !== id),
      engine: d.engine === id ? SEARCH_DEFAULT_ENGINE : d.engine,
    }));
    if (customError !== "") setCustomError("");
  };

  const applySnapshot = (snapshot: SearchConfigSnapshot) => {
    setDraft(cloneConfig(snapshot.config));
    setMaxText(String(snapshot.config.maxResults));
  };

  const save = () => {
    setSaveError("");
    setMaxError("");
    setCustomError("");
    const checked = validateSettingsDraft(draft, maxText);
    if (!checked.ok) {
      if (checked.field === "maxResults") {
        const message = t("panels.search.error.invalidMaxResults");
        setMaxError(message);
        uiServices.toast("error", message);
      } else if (checked.field === "searxngUrl") {
        const message = t("panels.search.error.invalidSearxngUrl");
        setSaveError(message);
        uiServices.toast("error", message);
      } else {
        const message = t("panels.search.error.customEngineInvalid");
        setCustomError(message);
        uiServices.toast("error", message);
      }
      return;
    }
    const nextDraft: SearchWebConfig = {
      ...draft,
      maxResults: checked.maxResults ?? draft.maxResults,
      searxngUrl: checked.searxngUrl ?? draft.searxngUrl,
      customEngines: checked.customEngines ?? draft.customEngines,
    };
    const patch = buildConfigPatch(config, nextDraft);
    const keysPatch: SearchKeysPatch = {};
    if (showKeyField && keyInput.trim() !== "") {
      keysPatch[providerKeyPatchKey(draft.provider)] = keyInput.trim();
    }
    if (showSearxng && passwordInput !== "") {
      keysPatch[SEARXNG_PASSWORD_PATCH_KEY] = passwordInput;
    }
    const hasPatch = Object.keys(patch).length > 0;
    const hasKeys = Object.keys(keysPatch).length > 0;
    if (!hasPatch && !hasKeys) {
      setDraft(nextDraft);
      uiServices.toast("success", t("panels.search.settings.saved"));
      return;
    }
    setSaving(true);
    saveSettings(patch, hasKeys ? keysPatch : undefined)
      .then((snapshot) => {
        applySnapshot(snapshot);
        setKeyInput("");
        setPasswordInput("");
        uiServices.toast("success", t("panels.search.settings.saved"));
      })
      .catch((e: unknown) => {
        setSaveError(errorText(e));
        uiServices.toast("error", t("panels.search.settings.saveFailed"));
      })
      .finally(() => {
        setSaving(false);
      });
  };

  const clearKey = () => {
    if (providerInfo === undefined) return;
    setSaving(true);
    setSaveError("");
    saveSettings({}, { [providerKeyPatchKey(draft.provider)]: null })
      .then(() => {
        // 仅清除密钥：不覆盖本地草稿（草稿可能正在编辑其它字段/服务商）
        uiServices.toast("success", t("panels.search.settings.saved"));
      })
      .catch((e: unknown) => {
        setSaveError(errorText(e));
        uiServices.toast("error", t("panels.search.settings.saveFailed"));
      })
      .finally(() => {
        setSaving(false);
      });
  };

  const clearPassword = () => {
    setSaving(true);
    setSaveError("");
    saveSettings({}, { [SEARXNG_PASSWORD_PATCH_KEY]: null })
      .then(() => {
        uiServices.toast("success", t("panels.search.settings.saved"));
      })
      .catch((e: unknown) => {
        setSaveError(errorText(e));
        uiServices.toast("error", t("panels.search.settings.saveFailed"));
      })
      .finally(() => {
        setSaving(false);
      });
  };

  return (
    <div className={css.settingsBody} data-testid="search-settings-tab">
      <div className={css.providerListWrap}>
        <div className={css.fieldLabel}>{t("panels.search.settings.providerList")}</div>
        <div
          className={css.providerList}
          data-testid="search-provider-list"
          role="listbox"
          aria-label={t("panels.search.settings.providerList")}
        >
          {catalog.providers.map((provider) => {
            const badge = providerBadge(provider, keys, t);
            const selected = draft.provider === provider.id;
            return (
              <button
                key={provider.id}
                type="button"
                role="option"
                aria-selected={selected}
                data-testid={`search-provider-${provider.id}`}
                className={clsx(css.providerRow, selected && css.providerRowSelected)}
                onClick={() => {
                  selectProvider(provider.id);
                }}
              >
                <span className={css.providerName}>{provider.name}</span>
                <span
                  className={clsx(
                    css.badge,
                    badge.tone === "ok"
                      ? css.badgeOk
                      : badge.tone === "warn"
                        ? css.badgeWarn
                        : css.badgeMuted
                  )}
                >
                  {badge.text}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className={css.formColumn}>
        <label className={css.formField}>
          <span className={css.fieldLabel}>{t("panels.search.settings.currentProvider")}</span>
          <select
            className={css.select}
            aria-label={t("panels.search.settings.currentProvider")}
            data-testid="search-settings-provider"
            value={draft.provider}
            onChange={(event) => {
              selectProvider(event.target.value);
            }}
          >
            {catalog.providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </select>
        </label>

        <div className={css.providerDetail} data-testid="search-provider-detail">
          {providerInfo !== undefined && (
            <div className={css.providerDetailHead}>
              <span className={css.providerDetailName}>
                {providerInfo.name}
                {providerRequirement(providerInfo, t) !== null && (
                  <span className={css.providerReq}> · {providerRequirement(providerInfo, t)}</span>
                )}
              </span>
              {providerInfo.defaultHost !== undefined && (
                <span className={css.metaText}>
                  {t("panels.search.settings.hostDefault", { host: providerInfo.defaultHost })}
                </span>
              )}
            </div>
          )}

          {draft.provider === "duckduckgo" && (
            <p className={css.note} data-testid="search-free-note">
              {t("panels.search.settings.freeNote")}
            </p>
          )}

          {showSearxng && (
            <div className={css.formGrid}>
              <label className={css.formField}>
                <span className={css.fieldLabel}>{t("panels.search.settings.searxngUrl")}</span>
                <Input
                  aria-label={t("panels.search.settings.searxngUrl")}
                  data-testid="search-searxng-url"
                  placeholder={t("panels.search.settings.searxngUrlPlaceholder")}
                  autoComplete="off"
                  value={draft.searxngUrl}
                  onChange={(event) => {
                    setDraft((d) => ({ ...d, searxngUrl: event.target.value }));
                  }}
                />
              </label>
              <label className={css.formField}>
                <span className={css.fieldLabel}>
                  {t("panels.search.settings.searxngUsername")}
                </span>
                <Input
                  aria-label={t("panels.search.settings.searxngUsername")}
                  data-testid="search-searxng-username"
                  autoComplete="off"
                  value={draft.searxngUsername}
                  onChange={(event) => {
                    setDraft((d) => ({ ...d, searxngUsername: event.target.value }));
                  }}
                />
              </label>
              <label className={css.formField}>
                <span className={css.fieldLabel}>
                  {t("panels.search.settings.searxngPassword")}
                </span>
                <Input
                  type="password"
                  aria-label={t("panels.search.settings.searxngPassword")}
                  data-testid="search-searxng-password"
                  autoComplete="off"
                  placeholder={t("panels.search.settings.keyPlaceholder")}
                  value={passwordInput}
                  onChange={(event) => {
                    setPasswordInput(event.target.value);
                  }}
                />
                <span className={css.metaText} data-testid="search-searxng-password-status">
                  {passwordConfiguredText(passwordState, t)}
                </span>
                {passwordState?.configured === true && (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="search-searxng-password-clear"
                    disabled={saving}
                    onClick={clearPassword}
                  >
                    {t("panels.search.settings.clearPassword")}
                  </Button>
                )}
              </label>
              <label className={css.formField}>
                <span className={css.fieldLabel}>{t("panels.search.settings.searxngEngines")}</span>
                <Input
                  aria-label={t("panels.search.settings.searxngEngines")}
                  data-testid="search-searxng-engines"
                  autoComplete="off"
                  value={draft.searxngEngines}
                  onChange={(event) => {
                    setDraft((d) => ({ ...d, searxngEngines: event.target.value }));
                  }}
                />
              </label>
            </div>
          )}

          {showKeyField && providerInfo !== undefined && (
            <div className={css.formField}>
              <label className={css.formField}>
                <span className={css.fieldLabel}>
                  {t("panels.search.settings.apiKey", { provider: providerInfo.name })}
                </span>
                <Input
                  type="password"
                  aria-label={t("panels.search.settings.apiKey", { provider: providerInfo.name })}
                  data-testid="search-api-key"
                  autoComplete="off"
                  placeholder={t("panels.search.settings.keyPlaceholder")}
                  value={keyInput}
                  onChange={(event) => {
                    setKeyInput(event.target.value);
                  }}
                />
              </label>
              <span className={css.metaText} data-testid="search-api-key-status">
                {configuredText(keys[draft.provider], t)}
              </span>
              {providerInfo.keyOptional === true && (
                <span className={css.metaText}>
                  {t("panels.search.settings.firecrawlOptional")}
                </span>
              )}
              {keys[draft.provider]?.configured === true && (
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="search-api-key-clear"
                  disabled={saving}
                  onClick={clearKey}
                >
                  {t("panels.search.settings.clearKey")}
                </Button>
              )}
            </div>
          )}

          {providerInfo !== undefined &&
            !showKeyField &&
            !showSearxng &&
            draft.provider !== "duckduckgo" && (
              <p className={css.note}>{t("panels.search.settings.noKeyNeeded")}</p>
            )}
        </div>

        <label className={css.formField}>
          <span className={css.fieldLabel}>{t("panels.search.settings.maxResults")}</span>
          <Input
            type="number"
            min={1}
            max={50}
            step={1}
            aria-label={t("panels.search.settings.maxResults")}
            data-testid="search-max-results"
            value={maxText}
            onChange={(event) => {
              setMaxText(event.target.value);
              if (maxError !== "") setMaxError("");
            }}
          />
          {maxError !== "" && (
            <span role="alert" className={css.errorText} data-testid="search-max-error">
              {maxError}
            </span>
          )}
        </label>

        <Switch
          checked={draft.aiSummary}
          onChange={(checked) => {
            setDraft((d) => ({ ...d, aiSummary: checked }));
          }}
          label={t("panels.search.settings.aiSummary")}
        />

        <label className={css.formField}>
          <span className={css.fieldLabel}>{t("panels.search.settings.defaultEngine")}</span>
          <select
            className={css.select}
            aria-label={t("panels.search.settings.defaultEngine")}
            data-testid="search-default-engine"
            value={draft.engine}
            onChange={(event) => {
              setDraft((d) => ({ ...d, engine: event.target.value }));
            }}
          >
            {engineOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        <div className={css.customEngines}>
          <span className={css.fieldLabel}>{t("panels.search.settings.customEngines")}</span>
          {draft.customEngines.length > 0 && (
            <ul className={css.customList}>
              {draft.customEngines.map((engine) => (
                <li
                  key={engine.id}
                  data-testid="search-custom-engine-row"
                  className={css.customRow}
                >
                  <Input
                    className={clsx(css.customName)}
                    aria-label={`${t("panels.search.settings.customName")} ${engine.name}`}
                    autoComplete="off"
                    value={engine.name}
                    onChange={(event) => {
                      updateCustomEngine(engine.id, { name: event.target.value });
                    }}
                  />
                  <Input
                    className={clsx(css.customTemplate)}
                    aria-label={`${t("panels.search.settings.customTemplate")} ${engine.name}`}
                    autoComplete="off"
                    value={engine.template}
                    onChange={(event) => {
                      updateCustomEngine(engine.id, { template: event.target.value });
                    }}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Trash2 size={12} aria-hidden="true" />}
                    aria-label={t("panels.search.settings.removeEngine", { name: engine.name })}
                    data-testid="search-custom-remove"
                    onClick={() => {
                      removeCustomEngine(engine.id);
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          <div className={css.customRow}>
            <Input
              className={clsx(css.customName)}
              data-testid="search-custom-new-name"
              aria-label={t("panels.search.settings.customName")}
              placeholder={t("panels.search.settings.customName")}
              autoComplete="off"
              value={newName}
              onChange={(event) => {
                setNewName(event.target.value);
                if (customError !== "") setCustomError("");
              }}
            />
            <Input
              className={clsx(css.customTemplate)}
              data-testid="search-custom-new-template"
              aria-label={t("panels.search.settings.customTemplate")}
              placeholder={t("panels.search.settings.customTemplate")}
              autoComplete="off"
              value={newTemplate}
              onChange={(event) => {
                setNewTemplate(event.target.value);
                if (customError !== "") setCustomError("");
              }}
            />
            <Button
              variant="outline"
              size="sm"
              data-testid="search-custom-add"
              onClick={addCustomEngine}
            >
              {t("panels.search.settings.addEngine")}
            </Button>
          </div>
          {customError !== "" && (
            <p role="alert" data-testid="search-custom-error" className={css.errorText}>
              {customError}
            </p>
          )}
        </div>

        <div className={css.saveRow}>
          <Button variant="primary" data-testid="search-save" disabled={saving} onClick={save}>
            {t("panels.search.settings.save")}
          </Button>
          {saveError !== "" && (
            <span role="alert" data-testid="search-save-error" className={css.errorText}>
              {saveError}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
