// panels/host/index.ts — 面板宿主公共出口。
export { PanelHost, sidebarGroupsFor, clearPanelLazyCacheForTests } from "./PanelHost";
export type { PanelHostProps } from "./PanelHost";
export { PanelErrorBoundary } from "./PanelErrorBoundary";
export type { PanelErrorBoundaryProps, PanelErrorLabels } from "./PanelErrorBoundary";
export { PanelPlaceholder } from "./PanelPlaceholder";
export { createPanelEventBus } from "./events";
export type { MutablePanelEventBus } from "./events";
