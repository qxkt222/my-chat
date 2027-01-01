// panels/presets/index.tsx — 预设面板（W7-E 真实实现）：提示词 / 正则 / 用量 三 tab。
// 旧 4 tab（PresetManager / RegexManager / CacheManager / TavernAssistant）收敛为三 tab：
//   · 提示词 → v6/files/presets/*.json（presets ns 文件方法；旧 PresetManager 语义）
//   · 正则   → mychat_settings.regex_rules（presets/getSetting|putSetting）
//   · 用量   → presets/usage（DSH tokenMeter 投影聚合；替代旧「缓存」页）
//   · 助手 tab 退役（酒馆助手并入 roleplay / companion）。
// 契约见 src/panels/types.ts（PanelModule / PanelProps）；消息分片 src/lib/i18n/v6/presets.ts。
import { useMemo, useState, type ReactNode } from "react";
import { SegmentedTabs, type SegmentedTab } from "@/ui/primitives";
import type { PanelProps } from "../types";
import { PromptTab } from "./PromptTab";
import { RegexTab } from "./RegexTab";
import { UsageTab } from "./UsageTab";
import { createPresetsT } from "./i18n";
import css from "./presets.module.css";

export type PresetsTab = "prompts" | "regex" | "usage";

const VALID_TABS: readonly PresetsTab[] = ["prompts", "regex", "usage"];

export function tabFromParams(params: URLSearchParams): PresetsTab {
  const raw = params.get("tab");
  if (raw === "regex" || raw === "usage" || raw === "prompts") return raw;
  return "prompts";
}

export default function PresetsPanel(props: PanelProps): ReactNode {
  const t = useMemo(() => createPresetsT(props.i18n), [props.i18n]);
  const [tab, setTab] = useState<PresetsTab>(() => tabFromParams(props.params));

  const onChange = (next: PresetsTab): void => {
    if (!VALID_TABS.includes(next)) return;
    setTab(next);
  };

  const items: [SegmentedTab<PresetsTab>, ...SegmentedTab<PresetsTab>[]] = [
    {
      value: "prompts",
      label: t("panel.presets.tab.prompts"),
      id: "presets-tab-prompts",
      panelId: "presets-panel-prompts",
    },
    {
      value: "regex",
      label: t("panel.presets.tab.regex"),
      id: "presets-tab-regex",
      panelId: "presets-panel-regex",
    },
    {
      value: "usage",
      label: t("panel.presets.tab.usage"),
      id: "presets-tab-usage",
      panelId: "presets-panel-usage",
    },
  ];

  return (
    <div className={css.panel} data-panel="presets" data-testid="panel-presets">
      <header className={css.header}>
        <h2 className={css.title}>{t("panel.presets.title")}</h2>
        <p className={css.subtitle}>{t("panel.presets.subtitle")}</p>
      </header>

      <SegmentedTabs
        className={css.tabs}
        items={items}
        value={tab}
        onChange={onChange}
        label={t("panel.presets.tabsLabel")}
        size="sm"
      />

      <div
        id={`presets-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`presets-tab-${tab}`}
        className={css.body}
      >
        {tab === "prompts" && <PromptTab kernel={props.kernel} host={props.host} t={t} />}
        {tab === "regex" && <RegexTab kernel={props.kernel} t={t} />}
        {tab === "usage" && <UsageTab kernel={props.kernel} t={t} />}
      </div>
    </div>
  );
}
