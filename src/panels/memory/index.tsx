// panels/memory/index.tsx — 记忆面板（W8-E 真实实现）：记忆库 / 检索预览 / 记忆图谱 三 tab。
// 契约见 src/panels/types.ts（PanelModule / PanelProps）；数据面 = `memory` ns（@mychat/kernel-memory）：
//   · 记忆库：记忆 CRUD、标签/权重/启用开关、标签筛选、持久化来源显示（DSH 存储域 mychat_memory · memories 表）；
//   · 检索预览：memory/search（命中、相似度、得分 = 余弦 × 新鲜度 × 重要度）；
//   · 记忆图谱：只读复用 src/lib/memory-graph.ts 的 extractGraph（不改），环形布局 SVG。
// 消息分片 src/lib/i18n/v6/memory.ts（前缀 panel.memory.*）。
import { useMemo, useState, type ReactNode } from "react";
import { SegmentedTabs, type SegmentedTab } from "@/ui/primitives";
import type { PanelProps } from "../types";
import { MemoryGraphTab } from "./MemoryGraphTab";
import { MemoryListTab } from "./MemoryListTab";
import { MemorySearchTab } from "./MemorySearchTab";
import { createMemoryT } from "./i18n";
import css from "./memory.module.css";

export type MemoryTab = "list" | "search" | "graph";

const VALID_TABS: readonly MemoryTab[] = ["list", "search", "graph"];

export function tabFromParams(params: URLSearchParams): MemoryTab {
  const raw = params.get("tab");
  if (raw === "list" || raw === "search" || raw === "graph") return raw;
  return "list";
}

export default function MemoryPanel(props: PanelProps): ReactNode {
  const t = useMemo(() => createMemoryT(props.i18n), [props.i18n]);
  const [tab, setTab] = useState<MemoryTab>(() => tabFromParams(props.params));

  const onChange = (next: MemoryTab): void => {
    if (!VALID_TABS.includes(next)) return;
    setTab(next);
  };

  const items: [SegmentedTab<MemoryTab>, ...SegmentedTab<MemoryTab>[]] = [
    {
      value: "list",
      label: t("panel.memory.tab.list"),
      id: "memory-tab-list",
      panelId: "memory-panel-list",
    },
    {
      value: "search",
      label: t("panel.memory.tab.search"),
      id: "memory-tab-search",
      panelId: "memory-panel-search",
    },
    {
      value: "graph",
      label: t("panel.memory.tab.graph"),
      id: "memory-tab-graph",
      panelId: "memory-panel-graph",
    },
  ];

  return (
    <div className={css.panel} data-panel="memory" data-testid="panel-memory">
      <header className={css.header}>
        <h2 className={css.title}>{t("panel.memory.title")}</h2>
        <p className={css.subtitle}>{t("panel.memory.subtitle")}</p>
      </header>

      <SegmentedTabs
        className={css.tabs}
        items={items}
        value={tab}
        onChange={onChange}
        label={t("panel.memory.tabsLabel")}
        size="sm"
      />

      <div
        id={`memory-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`memory-tab-${tab}`}
        className={css.body}
      >
        {tab === "list" && <MemoryListTab kernel={props.kernel} t={t} />}
        {tab === "search" && <MemorySearchTab kernel={props.kernel} t={t} />}
        {tab === "graph" && <MemoryGraphTab kernel={props.kernel} t={t} />}
      </div>
    </div>
  );
}
