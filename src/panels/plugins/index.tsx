// panels/plugins/index.tsx — 插件中心面板（W8-H 真实实现）：5 个 tab（已安装 / 市场 / 旧格式 / 脚本 / 开发者）。
// 数据面：`plugins` ns（docs/plugin-v3-contract.md）、`market` ns（docs/plugin-market-contract.md）、
// `scripts` ns（docs/script-contract.md）、宿主 `host.fs`（v6/files/plugins|games|exports、v6/reports）。
// 插件运行时：src/plugins/**（v3 sandbox iframe 宿主 / v2 兼容 / .mychat-game 兼容）、src/legacy-plugins/**（v1 解释器）。
// 契约见 src/panels/types.ts（PanelModule / PanelProps）；消息分片 src/lib/i18n/v6/plugins.ts（panel.plugins.*）。

import { useMemo, useState, type ReactNode } from "react";
import { SegmentedTabs, type SegmentedTab } from "@/ui/primitives";
import { createAuditTrail } from "@/plugins/v3/audit";
import type { PanelProps } from "../types";
import { DeveloperTab } from "./DeveloperTab";
import { InstalledTab } from "./InstalledTab";
import { LegacyTab } from "./LegacyTab";
import { MarketTab } from "./MarketTab";
import { ScriptsTab } from "./ScriptsTab";
import { createPluginsT } from "./i18n";
import css from "./plugins.module.css";

export type PluginsTab = "installed" | "market" | "legacy" | "scripts" | "developer";

const VALID_TABS: readonly PluginsTab[] = ["installed", "market", "legacy", "scripts", "developer"];

/** `?tab=` 解析：旧深链别名 `app-plugins` → installed（FC-13）。 */
export function tabFromParams(params: URLSearchParams): PluginsTab {
  const raw = params.get("tab");
  if (raw === "app-plugins" || raw === "installed") return "installed";
  if (raw === "market" || raw === "legacy" || raw === "scripts" || raw === "developer") return raw;
  return "installed";
}

export default function PluginsPanel(props: PanelProps): ReactNode {
  const t = useMemo(() => createPluginsT(props.i18n), [props.i18n]);
  const [tab, setTab] = useState<PluginsTab>(() => tabFromParams(props.params));
  // 前端插件审计轨迹（v3 沙箱越权 + v2 启停）；面板实例持有一份，跨 tab 共享（开发者页可读）。
  const [audit] = useState(() => createAuditTrail());

  const onChange = (next: PluginsTab): void => {
    if (!VALID_TABS.includes(next)) return;
    setTab(next);
  };

  const items: [SegmentedTab<PluginsTab>, ...SegmentedTab<PluginsTab>[]] = [
    {
      value: "installed",
      label: t("panel.plugins.tab.installed"),
      id: "plugins-tab-installed",
      panelId: "plugins-panel-installed",
    },
    {
      value: "market",
      label: t("panel.plugins.tab.market"),
      id: "plugins-tab-market",
      panelId: "plugins-panel-market",
    },
    {
      value: "legacy",
      label: t("panel.plugins.tab.legacy"),
      id: "plugins-tab-legacy",
      panelId: "plugins-panel-legacy",
    },
    {
      value: "scripts",
      label: t("panel.plugins.tab.scripts"),
      id: "plugins-tab-scripts",
      panelId: "plugins-panel-scripts",
    },
    {
      value: "developer",
      label: t("panel.plugins.tab.developer"),
      id: "plugins-tab-developer",
      panelId: "plugins-panel-developer",
    },
  ];

  return (
    <div className={css.panel} data-panel="plugins" data-testid="panel-plugins">
      <header className={css.header}>
        <h2 className={css.title}>{t("panel.plugins.title")}</h2>
        <p className={css.subtitle}>{t("panel.plugins.subtitle")}</p>
      </header>

      <SegmentedTabs
        className={css.tabs}
        items={items}
        value={tab}
        onChange={onChange}
        label={t("panel.plugins.tabsLabel")}
        size="sm"
      />

      <div
        id={`plugins-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`plugins-tab-${tab}`}
        className={css.body}
      >
        {tab === "installed" && (
          <InstalledTab kernel={props.kernel} host={props.host} t={t} audit={audit} />
        )}
        {tab === "market" && <MarketTab kernel={props.kernel} host={props.host} t={t} />}
        {tab === "legacy" && (
          <LegacyTab
            kernel={props.kernel}
            host={props.host}
            t={t}
            audit={audit}
            navigate={props.navigate}
          />
        )}
        {tab === "scripts" && <ScriptsTab kernel={props.kernel} t={t} />}
        {tab === "developer" && (
          <DeveloperTab
            kernel={props.kernel}
            host={props.host}
            t={t}
            audit={audit}
            navigate={props.navigate}
          />
        )}
      </div>
    </div>
  );
}
