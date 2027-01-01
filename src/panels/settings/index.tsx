// panels/settings/index.tsx — 「设置」面板（W8-G 真实实现）：9 页（03 §1.5 冻结）：
// appearance / generation / kernel / data / voice / shortcuts / extensions / about / reports。
// 数据面只经 PanelProps.kernel（prefs / extTokens / diagnostics / providers / permissionPresets / scripts / mcpPolicy）
// 与 PanelProps.host（app.version / components / voice / migration / backup）；不 fetch / 不 invoke。
// 旧页签别名（performance、app-plugins 等）由壳路由 hashRouter 规范化（SETTINGS_TAB_ALIASES）。
// 消息分片 src/lib/i18n/v6/settings.ts。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { PanelProps } from "../types";
import { AboutPage } from "./AboutPage";
import { AppearancePage } from "./AppearancePage";
import { DataPage } from "./DataPage";
import { ExtensionsPage } from "./ExtensionsPage";
import { GenerationPage } from "./GenerationPage";
import { KernelPage } from "./KernelPage";
import { ReportsPage } from "./ReportsPage";
import { ShortcutsPage } from "./ShortcutsPage";
import { VoicePage } from "./VoicePage";
import { createSettingsT } from "./i18n";
import css from "./settings.module.css";

export type SettingsTabId =
  | "appearance"
  | "generation"
  | "kernel"
  | "data"
  | "voice"
  | "shortcuts"
  | "extensions"
  | "about"
  | "reports";

export const SETTINGS_TABS: readonly SettingsTabId[] = [
  "appearance",
  "generation",
  "kernel",
  "data",
  "voice",
  "shortcuts",
  "extensions",
  "about",
  "reports",
];

export function settingsTabFromParams(params: URLSearchParams): SettingsTabId {
  const raw = params.get("tab");
  if (raw !== null && (SETTINGS_TABS as readonly string[]).includes(raw))
    return raw as SettingsTabId;
  return "appearance";
}

export default function SettingsPanel(props: PanelProps): ReactNode {
  const t = useMemo(() => createSettingsT(props.i18n), [props.i18n]);
  const [tab, setTab] = useState<SettingsTabId>(() => settingsTabFromParams(props.params));

  useEffect(() => {
    const off = props.events.on("params", (next) => {
      setTab(settingsTabFromParams(next));
    });
    return off;
  }, [props.events]);

  return (
    <div className={css.panel} data-panel="settings" data-testid="panel-settings">
      <header className={css.header}>
        <h2 className={css.title}>{t("panel.settings.title")}</h2>
        <p className={css.subtitle}>{t("panel.settings.subtitle")}</p>
      </header>

      <div className={css.layout}>
        <nav
          className={css.nav}
          role="tablist"
          aria-label={t("panel.settings.tabsLabel")}
          data-testid="settings-tabs"
        >
          {SETTINGS_TABS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`settings-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`settings-panel-${id}`}
              data-active={tab === id ? "true" : "false"}
              data-testid={`settings-tab-${id}`}
              className={css.navItem}
              onClick={() => {
                setTab(id);
              }}
            >
              {t(`panel.settings.tab.${id}`)}
            </button>
          ))}
        </nav>

        <div
          className={css.content}
          role="tabpanel"
          id={`settings-panel-${tab}`}
          aria-labelledby={`settings-tab-${tab}`}
          data-testid="settings-content"
          data-tab={tab}
        >
          {tab === "appearance" && <AppearancePage kernel={props.kernel} t={t} />}
          {tab === "generation" && (
            <GenerationPage kernel={props.kernel} t={t} navigate={props.navigate} />
          )}
          {tab === "kernel" && <KernelPage kernel={props.kernel} t={t} />}
          {tab === "data" && (
            <DataPage host={props.host} i18n={props.i18n} t={t} kernel={props.kernel} />
          )}
          {tab === "voice" && <VoicePage host={props.host} t={t} />}
          {tab === "shortcuts" && <ShortcutsPage t={t} />}
          {tab === "extensions" && <ExtensionsPage kernel={props.kernel} t={t} />}
          {tab === "about" && <AboutPage kernel={props.kernel} host={props.host} t={t} />}
          {tab === "reports" && <ReportsPage kernel={props.kernel} t={t} />}
        </div>
      </div>
    </div>
  );
}
