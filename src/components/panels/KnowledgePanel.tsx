// panels/KnowledgePanel.tsx — knowledge 面板。
//
// 资源/工具类面板统一为「面板外壳 + 既有管理器」。管理器自带 CRUD 与确认；
// 资源面板的列表/详情改造由 B3 接管，这里只负责把它挂到导航上。

import { useT } from "@/lib/i18n";
import { Panel } from "@/components/ui/Panel";
import { KnowledgeManager } from "@/components/knowledge/KnowledgeManager";

export function KnowledgePanel() {
  const t = useT();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="knowledge">
      <Panel title={t("kb.title")}>
        <KnowledgeManager />
      </Panel>
    </div>
  );
}
