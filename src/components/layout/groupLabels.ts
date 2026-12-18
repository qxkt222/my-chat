// components/layout/groupLabels.ts — 侧栏六个分组的标题文案 key。
//
// 为什么单独放一份：Sidebar 要渲染组标题，Topbar 的面包屑也要显示组名。
// 若两处各写一份映射，新增/改名一个分组时必有一处漏改，而 TypeScript 的
// Record<PanelGroup, string> 会在分组类型变化时同时点出两处。

import type { PanelGroup } from "@/router/routes";

export const GROUP_LABEL_KEY: Record<PanelGroup, string> = {
  概览: "nav.group.overview",
  工作: "nav.group.work",
  创作: "nav.group.create",
  资源: "nav.group.resources",
  工具: "nav.group.tools",
  系统: "nav.group.system",
};
