// panels/RoleplayPanel.tsx — 角色扮演面板。
//
// 旧「酒馆 → RP」的入口现在是独立面板；TavernView（B4 接管）仍要求
// onOpenSettings，这里把它接到设置面板（全屏页），不再弹旧弹窗。

import { TavernView } from "@/components/tavern/TavernView";
import { useNavStore } from "@/router/useNavStore";

export function RoleplayPanel() {
  const navigate = useNavStore((s) => s.navigate);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="roleplay">
      <TavernView onOpenSettings={() => navigate("settings")} />
    </div>
  );
}
