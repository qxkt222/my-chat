// panels/SimulatePanel.tsx — 推演面板。
//
// 旧「酒馆 → 推演」现在是独立面板；配置区（旧 simulate tab 的玩法说明）收进
// 右侧抽屉，主区保持推演工作区可用。SimulationView / SimulationSettings 由 B4 接管。

import { useState } from "react";
import { Dices } from "lucide-react";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/Button";
import { SimulationView } from "@/components/simulation/SimulationView";
import { SimulationSettings } from "@/components/settings/SimulationSettings";
import { useNavStore } from "@/router/useNavStore";
import { PanelDrawer } from "./PanelDrawer";

export function SimulatePanel() {
  const t = useT();
  const navigate = useNavStore((s) => s.navigate);
  const [configOpen, setConfigOpen] = useState(false);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-panel="simulate">
      <div className="flex min-h-0 flex-1 flex-col">
        <SimulationView onOpenSettings={() => navigate("settings")} />
      </div>
      <Button
        variant="accent"
        size="sm"
        icon={<Dices className="h-3.5 w-3.5" />}
        className="absolute bottom-sp-4 right-sp-4 shadow-[var(--shadow-pop)]"
        onClick={() => setConfigOpen(true)}
      >
        {t("settings.panel.simulateConfig")}
      </Button>
      <PanelDrawer
        open={configOpen}
        onClose={() => setConfigOpen(false)}
        title={t("settings.simulate")}
      >
        <p className="mb-sp-3 text-fs-12 text-ink-mute">{t("settings.panel.simulateConfigHint")}</p>
        <SimulationSettings />
      </PanelDrawer>
    </div>
  );
}
