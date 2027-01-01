// panels/host/PanelPlaceholder.tsx — 27 个占位面板共用的「三态空壳」内容（W3-C）。
// 说明：加载态/错误态由 PanelHost（Suspense + PanelErrorBoundary）提供；本组件只呈现占位空态，
// 展示路由、空间、分组、参数，证明 PanelProps 契约链路（panelId/params/navigate/host/kernel/i18n/events）
// 已接通。真实面板 owner（W7/W8/W9）用各自实现替换 src/panels/<id>/index.tsx。

import type { ReactNode } from "react";
import { defaultRegistry } from "../registry";
import type { PanelProps } from "../types";
import css from "./PanelHost.module.css";

export function PanelPlaceholder(props: PanelProps): ReactNode {
  const { panelId, params, i18n } = props;
  const def = defaultRegistry.get(panelId)?.def;
  const nameKey = def?.nameKey;
  const name = nameKey !== undefined ? i18n.t(nameKey) : (def?.name ?? panelId);
  const paramText = params.toString();
  const space = def?.space ?? "work";
  const group = def?.group ?? "tools";
  return (
    <section className={css.placeholder} data-testid={`panel-${panelId}`} data-panel-id={panelId}>
      <div className={css.placeholderHeader}>
        <h1 className={css.placeholderTitle}>{i18n.t("panels.placeholder.title", { name })}</h1>
        <span className={css.badge} data-testid="panel-placeholder-badge">
          {i18n.t("panels.placeholder.badge")}
        </span>
      </div>
      <p className={css.placeholderDesc}>{i18n.t("panels.placeholder.desc")}</p>
      <dl className={css.meta}>
        <dt>{i18n.t("panels.placeholder.route")}</dt>
        <dd data-testid="panel-placeholder-route">
          {`#/${panelId}${paramText === "" ? "" : `?${paramText}`}`}
        </dd>
        <dt>{i18n.t("panels.placeholder.space")}</dt>
        <dd>{i18n.t(`shells.space.${space}`)}</dd>
        <dt>{i18n.t("panels.placeholder.group")}</dt>
        <dd>{i18n.t(`group.${group}`)}</dd>
        <dt>{i18n.t("panels.placeholder.params")}</dt>
        <dd data-testid="panel-placeholder-params">
          {paramText === "" ? i18n.t("panels.placeholder.none") : paramText}
        </dd>
      </dl>
    </section>
  );
}
