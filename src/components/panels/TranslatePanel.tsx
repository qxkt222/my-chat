// panels/TranslatePanel.tsx — 翻译面板。
//
// 工作区（B4 接管）自身已经是完整面板，这里不再加一层 Panel 头，只在右下角
// 提供一个「设置」入口，把旧弹窗的 translate tab 收进右侧抽屉。

import { useState } from "react";
import { Settings } from "lucide-react";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/Button";
import { TranslationWorkspace } from "@/workspaces/TranslationWorkspace";
import { TranslateManager } from "@/components/settings/TranslateManager";
import { PanelDrawer } from "./PanelDrawer";

export function TranslatePanel() {
  const t = useT();
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-panel="translate">
      <div className="min-h-0 flex-1 overflow-hidden">
        <TranslationWorkspace />
      </div>
      <Button
        variant="accent"
        size="sm"
        icon={<Settings className="h-3.5 w-3.5" />}
        className="absolute bottom-sp-4 right-sp-4 shadow-[var(--shadow-pop)]"
        onClick={() => setSettingsOpen(true)}
      >
        {t("settings.panel.openSettings")}
      </Button>
      <PanelDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title={t("settings.translate")}
      >
        <TranslateManager />
      </PanelDrawer>
    </div>
  );
}
