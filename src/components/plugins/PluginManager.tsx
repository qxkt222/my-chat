// components/plugins/PluginManager.tsx — 设置弹窗里的插件页
//
// 与「工具 → 插件」面板共用同一份内容组件，避免两套列表/安装/卸载逻辑漂移。
// 旧实现只支持启停，没有安装、卸载与能力明细；现在统一由 PluginsPanelBody 提供。

import { PluginsPanelBody } from "./PluginsPanelBody";

export function PluginManager() {
  return <PluginsPanelBody />;
}
