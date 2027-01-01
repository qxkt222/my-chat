// panels/models/index.tsx — 「模型与服务商」面板（W8-G 真实实现）：
// 5 页签：提供商（卡片 + 路由编辑 + 凭据掩码 + 连接测试 + 旧模型导入） / 模型（默认主模型/思考强度/上限/采样） /
// 辅助模型（4 个槽） / 本地运行时（llama/sd/whisper/OCR，经 runtimes ns + DSH llm 原生） / 重试与超时。
// 数据面只经 PanelProps.kernel（providers / runtimes / llm 原生）；文件选择/组件下载经 PanelProps.host；不 fetch / 不 invoke。
// 契约：docs/models-contract.md、docs/kernel-namespaces.md §providers/§runtimes/§4；消息分片 src/lib/i18n/v6/models.ts。
import { useMemo, useState, type ReactNode } from "react";
import { SegmentedTabs, type SegmentedTab } from "@/ui/primitives";
import type { PanelProps } from "../types";
import { AuxiliaryTab } from "./AuxiliaryTab";
import { ModelsTab } from "./ModelsTab";
import { ProvidersTab } from "./ProvidersTab";
import { RetryTab } from "./RetryTab";
import { RuntimeTab } from "./RuntimeTab";
import { createModelsT } from "./i18n";
import css from "./models.module.css";

export type ModelsTabId = "providers" | "models" | "auxiliary" | "runtime" | "retry";

const VALID_TABS: readonly ModelsTabId[] = ["providers", "models", "auxiliary", "runtime", "retry"];

export function modelsTabFromParams(params: URLSearchParams): ModelsTabId {
  const raw = params.get("tab");
  if (raw !== null && (VALID_TABS as readonly string[]).includes(raw)) return raw as ModelsTabId;
  return "providers";
}

export default function ModelsPanel(props: PanelProps): ReactNode {
  const t = useMemo(() => createModelsT(props.i18n), [props.i18n]);
  const [tab, setTab] = useState<ModelsTabId>(() => modelsTabFromParams(props.params));

  const onChange = (next: ModelsTabId): void => {
    if (!VALID_TABS.includes(next)) return;
    setTab(next);
  };

  const items: [SegmentedTab<ModelsTabId>, ...SegmentedTab<ModelsTabId>[]] = [
    {
      value: "providers",
      label: t("panel.models.tab.providers"),
      id: "models-tab-pill-providers",
      panelId: "models-panel-providers",
    },
    {
      value: "models",
      label: t("panel.models.tab.models"),
      id: "models-tab-pill-models",
      panelId: "models-panel-models",
    },
    {
      value: "auxiliary",
      label: t("panel.models.tab.auxiliary"),
      id: "models-tab-pill-auxiliary",
      panelId: "models-panel-auxiliary",
    },
    {
      value: "runtime",
      label: t("panel.models.tab.runtime"),
      id: "models-tab-pill-runtime",
      panelId: "models-panel-runtime",
    },
    {
      value: "retry",
      label: t("panel.models.tab.retry"),
      id: "models-tab-pill-retry",
      panelId: "models-panel-retry",
    },
  ];

  return (
    <div className={css.panel} data-panel="models" data-testid="panel-models">
      <header className={css.header}>
        <h2 className={css.title}>{t("panel.models.title")}</h2>
        <p className={css.subtitle}>{t("panel.models.subtitle")}</p>
      </header>

      <SegmentedTabs
        className={css.tabs}
        items={items}
        value={tab}
        onChange={onChange}
        label={t("panel.models.tabsLabel")}
        size="sm"
      />

      <div
        id={`models-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`models-tab-pill-${tab}`}
        className={css.body}
      >
        {tab === "providers" && <ProvidersTab kernel={props.kernel} t={t} />}
        {tab === "models" && <ModelsTab kernel={props.kernel} t={t} />}
        {tab === "auxiliary" && <AuxiliaryTab kernel={props.kernel} t={t} />}
        {tab === "runtime" && <RuntimeTab kernel={props.kernel} host={props.host} t={t} />}
        {tab === "retry" && <RetryTab kernel={props.kernel} t={t} />}
      </div>
    </div>
  );
}

export const keepAlive = false;
