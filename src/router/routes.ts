// router/routes.ts — 面板导航清单，由插件注册表派生（可原地重建）。
//
// 真相源：src/plugins/builtin/panels.json（内置面板）+ user 插件 manifest。
// 本文件只做派生：ROUTES / SIDEBAR_GROUPS / SHORTCUTS / PANEL_TO_VIEW / VIEW_TO_PANEL
// 由 rebuildRoutes() 按当前注册表原地重填，并订阅 registry 变更（注册/反注册 user 面板后
// 自动重建）；「动态可用性」（插件开关、加载失败）由 usePluginRuntimeStore 决定，
// 组件订阅 usePanelRuntime() 后按可用性过滤。
//
// 注意：scripts/ui-contract.mjs 校验 panels.json + plugins/builtin/index.ts，
// 改动清单/加载表格式时请同步跑一次 `node scripts/ui-contract.mjs`。

import { useSyncExternalStore } from "react";
import type { LucideIcon } from "lucide-react";
import { resolvePluginIcon } from "@/plugins/icons";
import "@/plugins/builtin";
import {
  findPanelOwner,
  getRegistryVersion,
  listPanelPlugins,
  subscribeRegistry,
} from "@/plugins/registry";
import type { PluginScope, PluginStatus, TopCategory } from "@/plugins/types";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";

/** 面板 id：来自已注册的面板插件（panel.id 缺省 = plugin.id）。内置面板沿用旧 id。 */
export type PanelId = string;

/** 侧栏六个分组，顺序即展示顺序。 */
export type PanelGroup = "概览" | "工作" | "创作" | "资源" | "工具" | "系统";

/**
 * 旧 useViewStore 的视图集合。
 * 只用于过渡适配层：调用点迁移完后，这个类型和适配层一起删除。
 */
export type ViewMode = "chat" | "translation" | "drawing" | "team";

export interface RouteDef {
  id: PanelId;
  /** i18n key；不要直接写中文，侧栏/命令面板/状态栏共用同一份文案。 */
  labelKey: string;
  group: PanelGroup;
  /** 总功能归属（分类壳唯一数据源，来自 manifest.category）。 */
  category: TopCategory;
  /** 默认通用程度（分类壳唯一数据源，来自 manifest.scope 归一）。 */
  scope: PluginScope;
  icon: LucideIcon;
  /** 展示用快捷键字符串，如 "Ctrl+1"；实际监听由 useKeyboardShortcuts 负责。 */
  shortcut?: string;
  /** 旧壳里的等价视图；只有四个工作面板有。 */
  legacyView?: ViewMode;
}

const GROUP_ORDER: readonly PanelGroup[] = ["概览", "工作", "创作", "资源", "工具", "系统"];

/**
 * 默认 scope 归一（本地实现，避免 routes ↔ category-shell 循环依赖）：
 * global → { level: "global" }；top → { level: "top", top }；
 * panel → { level: "panel", top, panel }；缺省/残缺回退 { level: "top", top: category }。
 */
function normalizeRouteScope(scope: PluginScope | undefined, category: TopCategory): PluginScope {
  if (scope === undefined) return { level: "top", top: category };
  if (scope.level === "global") return { level: "global" };
  const top = scope.top ?? category;
  if (scope.level === "panel") {
    if (typeof scope.panel === "string" && scope.panel.length > 0) {
      return { level: "panel", top, panel: scope.panel };
    }
    return { level: "top", top };
  }
  return { level: "top", top };
}

function buildRoutes(): Record<PanelId, RouteDef> {
  const routes: Record<PanelId, RouteDef> = {};
  for (const plugin of listPanelPlugins()) {
    const panel = plugin.manifest.panel;
    if (panel === undefined) continue;
    const category: TopCategory = plugin.manifest.category;
    const def: RouteDef = {
      id: panel.id ?? plugin.manifest.id,
      labelKey: panel.labelKey ?? plugin.manifest.name,
      group: panel.group ?? "工具",
      category: plugin.manifest.category,
      scope: normalizeRouteScope(plugin.manifest.scope, category),
      icon: resolvePluginIcon(plugin.manifest.icon),
    };
    if (panel.shortcut !== undefined) def.shortcut = panel.shortcut;
    if (panel.legacyView !== undefined) def.legacyView = panel.legacyView;
    routes[def.id] = def;
  }
  return routes;
}

/** 可原地重建的派生表（导出对象引用保持稳定，消费方无需改 import）。 */
export const ROUTES: Record<PanelId, RouteDef> = {};

/** 分类壳总功能展示顺序（工作 → 娱乐）。 */
export const CATEGORY_ORDER: readonly TopCategory[] = ["work", "entertain"];

/** 按 manifest.category 列出面板（注册顺序）。 */
export function listPanelsByCategory(category: TopCategory): PanelId[] {
  return Object.values(ROUTES)
    .filter((def) => def.category === category)
    .map((def) => def.id);
}

/** 默认 scope 挂在指定总功能的顶层面板（manifest.category === top 且默认 scope 为该 top，注册顺序）。 */
export function listPanelsByTopScope(top: TopCategory): PanelId[] {
  return Object.values(ROUTES)
    .filter((def) => def.category === top && def.scope.level === "top" && def.scope.top === top)
    .map((def) => def.id);
}

/** 非法 hash 的落点。dashboard 是新壳的默认页，也最安全。 */
export const DEFAULT_PANEL: PanelId = "dashboard";

const PANEL_ID_SET = new Set<string>();

/** 是否已注册的面板 id（不含启用/加载状态；可用性用 isPanelAvailable 判断）。 */
export function isPanelId(value: string): value is PanelId {
  return PANEL_ID_SET.has(value);
}

/** 侧栏分组。每个面板必须恰好出现一次（组顺序固定，组内顺序即注册顺序）。 */
export const SIDEBAR_GROUPS: { group: PanelGroup; panels: PanelId[] }[] = [];

/**
 * Ctrl+1..7 与 Ctrl+, 的冻结映射，由各面板 manifest 的 panel.shortcut 派生。
 * 这里只提供数据；全局监听交给 useKeyboardShortcuts，避免两个监听器抢事件。
 */
export const SHORTCUTS: Record<string, PanelId> = {};

/** panel → 旧 ViewMode。与 ROUTES[..].legacyView 保持一致（有测试钉住）。 */
export const PANEL_TO_VIEW: Partial<Record<PanelId, ViewMode>> = {};

/** 旧 ViewMode → panel，供 useViewStore 适配层写回 navigate()。 */
export const VIEW_TO_PANEL = {} as Record<ViewMode, PanelId>;

/** 清空对象自身键（保持对象引用不变）。 */
function clearRecord(record: object): void {
  for (const key of Object.keys(record)) {
    delete (record as Record<string, unknown>)[key];
  }
}

/** 按当前注册表原地重填全部派生表；registry 变更时由 subscribeRegistry 触发。 */
export function rebuildRoutes(): void {
  const next = buildRoutes();
  clearRecord(ROUTES);
  Object.assign(ROUTES, next);

  PANEL_ID_SET.clear();
  for (const id of Object.keys(ROUTES)) PANEL_ID_SET.add(id);

  const groups = GROUP_ORDER.map((group) => ({
    group,
    panels: Object.values(ROUTES)
      .filter((def) => def.group === group)
      .map((def) => def.id),
  }));
  SIDEBAR_GROUPS.splice(0, SIDEBAR_GROUPS.length, ...groups);

  clearRecord(SHORTCUTS);
  for (const def of Object.values(ROUTES)) {
    if (def.shortcut !== undefined) SHORTCUTS[def.shortcut] = def.id;
  }

  clearRecord(PANEL_TO_VIEW);
  for (const def of Object.values(ROUTES)) {
    if (def.legacyView !== undefined) PANEL_TO_VIEW[def.id] = def.legacyView;
  }

  clearRecord(VIEW_TO_PANEL);
  for (const [panel, view] of Object.entries(PANEL_TO_VIEW)) {
    if (view !== undefined) VIEW_TO_PANEL[view] = panel;
  }
}

rebuildRoutes();
subscribeRegistry(rebuildRoutes);

/** 运行时切片：组件用 usePanelRuntime() 订阅，非 React 路径用 isPanelAvailable() 快照。 */
export interface PanelRuntimeState {
  enabled: Record<string, boolean>;
  status: Record<string, PluginStatus>;
}

/**
 * 订阅注册表版本：user 插件注册/反注册/重置后触发组件重渲染（派生表已原地重建）。
 */
export function useRegistryVersion(): number {
  return useSyncExternalStore(subscribeRegistry, getRegistryVersion, getRegistryVersion);
}

/**
 * 纯函数：面板是否可用 = 已注册 + enabled !== false + status 不是 failed / pending-restart。
 * loading / idle / active 均视为可用（idle 允许首屏渲染前按启用表直接渲染）。
 * 启用表/状态按「所属插件 id」记录（panel.id 可 ≠ plugin.id），故先经 findPanelOwner
 * 解析 owner；找不到 owner 时回退按 panelId 查询（保持旧语义）。
 */
export function isPanelAvailableWith(id: string, runtime: PanelRuntimeState): boolean {
  if (!isPanelId(id)) return false;
  const owner = findPanelOwner(id);
  const key = owner?.manifest.id ?? id;
  if (runtime.enabled[key] === false) return false;
  const status = runtime.status[key] ?? "idle";
  return status !== "failed" && status !== "pending-restart";
}

/** 用当前 store 快照判断可用性（nav/hash 守卫等非 React 路径）。 */
export function isPanelAvailable(id: string): boolean {
  return isPanelAvailableWith(id, usePluginRuntimeStore.getState());
}

/** 订阅启用表与状态（以及注册表版本）；开关/加载失败/注册变更后组件重渲染。 */
export function usePanelRuntime(): PanelRuntimeState {
  useRegistryVersion();
  const enabled = usePluginRuntimeStore((s) => s.enabled);
  const status = usePluginRuntimeStore((s) => s.status);
  return { enabled, status };
}

/** 当前可用面板 id（按注册顺序）。 */
export function getAvailablePanelIds(): PanelId[] {
  return Object.keys(ROUTES).filter((id) => isPanelAvailable(id));
}

/** 回退落点：dashboard 可用则 dashboard，否则第一个可用面板；全不可用时仍返回 dashboard。 */
export function resolveFallbackPanel(): PanelId {
  return Object.keys(ROUTES).find((id) => isPanelAvailable(id)) ?? DEFAULT_PANEL;
}
