// panels/PresetsPanel.tsx — 预设面板。
//
// 旧设置弹窗的 presets / regex / cache / assistant 四个 tab 合并成四个子 tab。
// 四个管理器由 B3/B4 接管，这里只负责分区与切换，不改它们的内部实现。

import { useState } from "react";
import { useT } from "@/lib/i18n";
import { Panel } from "@/components/ui/Panel";
import { Tabs } from "@/components/ui/Tabs";
import { PresetManager } from "@/components/settings/PresetManager";
import { RegexManager } from "@/components/settings/RegexManager";
import { CacheManager } from "@/components/settings/CacheManager";
import { TavernAssistant } from "@/components/settings/TavernAssistant";

type PresetsTab = "presets" | "regex" | "cache" | "assistant";

export function PresetsPanel() {
  const t = useT();
  const [tab, setTab] = useState<PresetsTab>("presets");

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="presets">
      <Panel title={t("settings.presets")} subtitle={t("settings.panel.presetsTabs")}>
        <div className="mb-sp-4">
          <Tabs
            ariaLabel={t("settings.panel.presetsTabs")}
            value={tab}
            onChange={(value) => {
              if (value === "regex" || value === "cache" || value === "assistant") setTab(value);
              else setTab("presets");
            }}
            items={[
              { value: "presets", label: t("settings.presets") },
              { value: "regex", label: t("settings.regex") },
              { value: "cache", label: t("settings.cache") },
              { value: "assistant", label: t("settings.assistant") },
            ]}
          />
        </div>
        {tab === "presets" && <PresetManager />}
        {tab === "regex" && <RegexManager />}
        {tab === "cache" && <CacheManager />}
        {tab === "assistant" && <TavernAssistant />}
      </Panel>
    </div>
  );
}
