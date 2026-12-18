// panels/DrawPanel.tsx — 绘图面板。
//
// 工作区（B4 接管）自带标题与引擎切换，外包一层 Panel 会重复表头；因此这里
// 只是并列一个右下角「设置」入口，抽屉里放引擎/地址/默认参数（旧 drawing tab）。
// 探活状态由面板持有：抽屉关闭再打开时测试结果不丢。

import { useState } from "react";
import { Settings } from "lucide-react";
import { useT } from "@/lib/i18n";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { Button } from "@/components/ui/Button";
import { DrawingWorkspace } from "@/workspaces/DrawingWorkspace";
import { DrawingTab } from "@/components/settings/settings-dialog/DrawingTab";
import { PanelDrawer } from "./PanelDrawer";

type DrawProbe = { kind: "ok" | "offline" | "error"; text: string } | null;

export function DrawPanel() {
  const t = useT();
  const s = useSettingsStore();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawProbe, setDrawProbe] = useState<DrawProbe>(null);
  const [drawTesting, setDrawTesting] = useState(false);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-panel="draw">
      <div className="min-h-0 flex-1 overflow-hidden">
        <DrawingWorkspace />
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
        title={t("settings.drawing")}
      >
        <DrawingTab
          s={s}
          drawProbe={drawProbe}
          setDrawProbe={setDrawProbe}
          drawTesting={drawTesting}
          setDrawTesting={setDrawTesting}
        />
      </PanelDrawer>
    </div>
  );
}
