// panels/settings/AppearancePage.tsx — 外观页：主题/强调色/字号/界面语言/按空间变气质/侧栏折叠。
// 读 prefs/getShell（mychat_shell），保存 prefs/patchShell {patch:{appearance,layout}} 并立即应用到壳。
import { useCallback, useState, type ReactNode } from "react";
import { Button, Switch } from "@/ui/primitives";
import type { KernelClient } from "@/kernel/types";
import { setLocale } from "@/lib/i18n";
import { useShellStore } from "@/shell/state/shellStore";
import { prefsGetShell, prefsPatchShell } from "./api";
import {
  ACCENTS,
  appearanceDraftOf,
  buildAppearancePatch,
  classifyError,
  FONT_SIZES,
  normalizeShellPrefs,
  THEMES,
  type AppearanceDraft,
  type ClassifiedError,
  type KnownErrorCode,
} from "./logic";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

export interface AppearancePageProps {
  kernel: KernelClient;
  t: SettingsT;
}

export function AppearancePage({ kernel, t }: AppearancePageProps): ReactNode {
  const load = useCallback(async () => normalizeShellPrefs(await prefsGetShell(kernel)), [kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const [draftEdit, setDraftEdit] = useState<AppearanceDraft | null>(null);
  const draft: AppearanceDraft | null =
    draftEdit ?? (loader.data !== null ? appearanceDraftOf(loader.data) : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [message, setMessage] = useState("");
  const spaceTone = useShellStore((s) => s.spaceTone);

  const isReadonly = loader.error?.known === "SCHEMA_TOO_NEW" || error?.known === "SCHEMA_TOO_NEW";

  const patch = useCallback(
    (p: Partial<AppearanceDraft>): void => {
      if (draft === null) return;
      setDraftEdit({ ...draft, ...p });
    },
    [draft]
  );

  const handleSave = useCallback((): void => {
    if (draft === null || isReadonly) return;
    setError(null);
    setMessage("");
    setSaving(true);
    void (async () => {
      try {
        const raw = await prefsPatchShell(kernel, buildAppearancePatch(draft));
        const saved = appearanceDraftOf(normalizeShellPrefs(raw));
        setDraftEdit(saved);
        const store = useShellStore.getState();
        store.setTheme(saved.theme);
        store.setAccent(saved.accent);
        store.setSidebarCollapsed(saved.sidebarCollapsed);
        setLocale(saved.locale);
        setMessage(t("panel.settings.appearance.saved"));
      } catch (err) {
        setError(classifyError(err));
      } finally {
        setSaving(false);
      }
    })();
  }, [draft, isReadonly, kernel, t]);

  const handleFix = useCallback((_known: KnownErrorCode): void => undefined, []);

  if (loader.loading && loader.data === null) {
    return (
      <div className={css.body} data-testid="settings-page-appearance">
        <LoadingBlock t={t} />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="settings-page-appearance">
      <p className={css.hint}>{t("panel.settings.appearance.desc")}</p>
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {error !== null && <ErrorBanner error={error} t={t} onFix={handleFix} />}
      {message !== "" && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="settings-appearance-message"
        >
          <span>{message}</span>
        </div>
      )}

      {draft !== null && (
        <section className={css.section} data-testid="settings-appearance-form">
          <div className={css.formGrid}>
            <div className={css.field}>
              <label className={css.label} htmlFor="settings-appearance-theme">
                {t("panel.settings.appearance.theme")}
              </label>
              <select
                id="settings-appearance-theme"
                className={css.select}
                data-testid="settings-appearance-theme"
                value={draft.theme}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ theme: e.target.value as AppearanceDraft["theme"] });
                }}
              >
                {THEMES.map((v) => (
                  <option key={v} value={v}>
                    {t(`panel.settings.appearance.theme.${v}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="settings-appearance-accent">
                {t("panel.settings.appearance.accent")}
              </label>
              <select
                id="settings-appearance-accent"
                className={css.select}
                data-testid="settings-appearance-accent"
                value={draft.accent}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ accent: e.target.value as AppearanceDraft["accent"] });
                }}
              >
                {ACCENTS.map((v) => (
                  <option key={v} value={v}>
                    {t(`panel.settings.appearance.accent.${v}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="settings-appearance-font">
                {t("panel.settings.appearance.fontSize")}
              </label>
              <select
                id="settings-appearance-font"
                className={css.select}
                data-testid="settings-appearance-font"
                value={draft.fontSize}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ fontSize: e.target.value as AppearanceDraft["fontSize"] });
                }}
              >
                {FONT_SIZES.map((v) => (
                  <option key={v} value={v}>
                    {t(`panel.settings.appearance.fontSize.${v}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className={css.field}>
              <label className={css.label} htmlFor="settings-appearance-locale">
                {t("panel.settings.appearance.locale")}
              </label>
              <select
                id="settings-appearance-locale"
                className={css.select}
                data-testid="settings-appearance-locale"
                value={draft.locale}
                disabled={isReadonly}
                onChange={(e) => {
                  patch({ locale: e.target.value as AppearanceDraft["locale"] });
                }}
              >
                <option value="zh">{t("panel.settings.appearance.locale.zh")}</option>
                <option value="en">{t("panel.settings.appearance.locale.en")}</option>
              </select>
            </div>
          </div>
          <div className={css.row}>
            <Switch
              checked={draft.sidebarCollapsed}
              disabled={isReadonly}
              label={t("panel.settings.appearance.sidebarCollapsed")}
              onChange={(next) => {
                patch({ sidebarCollapsed: next });
              }}
            />
            <span className={css.text}>{t("panel.settings.appearance.sidebarCollapsed")}</span>
          </div>
          <div className={css.row}>
            <Switch
              checked={spaceTone}
              label={t("panel.settings.appearance.spaceTone")}
              onChange={(next) => {
                useShellStore.getState().setSpaceTone(next);
              }}
            />
            <span className={css.text}>{t("panel.settings.appearance.spaceTone")}</span>
            <span className={css.hint}>{t("panel.settings.appearance.spaceToneDesc")}</span>
          </div>
          <div className={css.actions}>
            <Button
              size="sm"
              variant="primary"
              data-testid="settings-appearance-save"
              disabled={isReadonly || saving}
              onClick={handleSave}
            >
              {saving ? t("panel.settings.saving") : t("panel.settings.appearance.save")}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
