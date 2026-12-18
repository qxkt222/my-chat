// panels/CharactersPanel.tsx — characters 面板。
//
// 资源/工具类面板统一为「面板外壳 + 既有管理器」。管理器自带 CRUD 与确认；
// 资源面板的列表/详情改造由 B3 接管，这里只负责把它挂到导航上。

import { useT } from "@/lib/i18n";
import { Panel } from "@/components/ui/Panel";
import { CharacterManager } from "@/components/characters/CharacterManager";

export function CharactersPanel() {
  const t = useT();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="characters">
      <Panel title={t("char.title")}>
        <CharacterManager />
      </Panel>
    </div>
  );
}
