// panels/knowledge/index.tsx — 知识库面板（W8-E 真实实现）：知识库 / 检索调试 / 会话挂载 三 tab。
// 契约见 src/panels/types.ts（PanelModule / PanelProps）；数据面 = `knowledge` ns（+ `chat` ns 写 conv_kb）：
//   · 知识库：列表/新建/编辑/删除；文档列表/分块预览/重建索引/删除；文件导入（host.dialog.openFile +
//     host.fs.readText → knowledge/indexDocument）与粘贴文本导入；PDF/DOCX 需宿主 extract_document_text /
//     ocr_image（src/host 尚未暴露 → 面板降级提示，见报告「共享文件请求」）。
//   · 检索调试：search（命中分块/分数/打分类型）与 buildContext（注入上下文 ≤8192B 预览）。
//   · 会话挂载：conv_kb（knowledge/sessionKnowledge 读 · chat/setConversationKb 写）。
// 消息分片 src/lib/i18n/v6/knowledge.ts（前缀 panel.knowledge.*）。
import { useMemo, useState, type ReactNode } from "react";
import { SegmentedTabs, type SegmentedTab } from "@/ui/primitives";
import type { PanelProps } from "../types";
import { BasesTab } from "./BasesTab";
import { MountTab } from "./MountTab";
import { SearchTab } from "./SearchTab";
import { createKnowledgeT } from "./i18n";
import css from "./knowledge.module.css";

export type KnowledgeTab = "bases" | "search" | "mount";

const VALID_TABS: readonly KnowledgeTab[] = ["bases", "search", "mount"];

export function tabFromParams(params: URLSearchParams): KnowledgeTab {
  const raw = params.get("tab");
  if (raw === "bases" || raw === "search" || raw === "mount") return raw;
  return "bases";
}

export default function KnowledgePanel(props: PanelProps): ReactNode {
  const t = useMemo(() => createKnowledgeT(props.i18n), [props.i18n]);
  const [tab, setTab] = useState<KnowledgeTab>(() => tabFromParams(props.params));

  const onChange = (next: KnowledgeTab): void => {
    if (!VALID_TABS.includes(next)) return;
    setTab(next);
  };

  const items: [SegmentedTab<KnowledgeTab>, ...SegmentedTab<KnowledgeTab>[]] = [
    {
      value: "bases",
      label: t("panel.knowledge.tab.bases"),
      id: "knowledge-tab-bases",
      panelId: "knowledge-panel-bases",
    },
    {
      value: "search",
      label: t("panel.knowledge.tab.search"),
      id: "knowledge-tab-search",
      panelId: "knowledge-panel-search",
    },
    {
      value: "mount",
      label: t("panel.knowledge.tab.mount"),
      id: "knowledge-tab-mount",
      panelId: "knowledge-panel-mount",
    },
  ];

  return (
    <div className={css.panel} data-panel="knowledge" data-testid="panel-knowledge">
      <header className={css.header}>
        <h2 className={css.title}>{t("panel.knowledge.title")}</h2>
        <p className={css.subtitle}>{t("panel.knowledge.subtitle")}</p>
      </header>

      <SegmentedTabs
        className={css.tabs}
        items={items}
        value={tab}
        onChange={onChange}
        label={t("panel.knowledge.tabsLabel")}
        size="sm"
      />

      <div
        id={`knowledge-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`knowledge-tab-${tab}`}
        className={css.body}
      >
        {tab === "bases" && (
          <BasesTab kernel={props.kernel} host={props.host} navigate={props.navigate} t={t} />
        )}
        {tab === "search" && <SearchTab kernel={props.kernel} navigate={props.navigate} t={t} />}
        {tab === "mount" && <MountTab kernel={props.kernel} t={t} />}
      </div>
    </div>
  );
}
