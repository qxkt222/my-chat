// app/index.ts — 启动层公共出口。
export { App, default } from "./App";
export type { AppProps } from "./App";
export { bootstrapApp } from "./bootstrap";
export type { BootstrapOptions, BootstrappedApp } from "./bootstrap";
export { RootErrorBoundary } from "./ErrorBoundary";
export { AppServicesProvider, useAppServices, useKernelInfo, useKernelStatus } from "./services";
export type { AppServices } from "./services";
export {
  DEFAULT_PANEL_ID as ROUTER_DEFAULT_PANEL_ID,
  ROUTE_ALIASES,
  SETTINGS_TAB_ALIASES,
  LEGACY_SETTINGS_TABS,
  NEW_SETTINGS_TABS,
  buildHash,
  normalizeTargetHash,
  navigateHash,
  parseHash,
  parseParams,
  resolveRoute,
  serializeParams,
  subscribeHash,
} from "./router/hashRouter";
export type { HashLocation, RouteLocation, RouteResolveOptions } from "./router/hashRouter";
