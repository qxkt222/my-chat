// stores/useCategoryShellStore.ts — 分类壳状态（契约 §2）
//
// 状态：当前总功能 top + 用户覆盖 overrides + loaded。
// 数据源：面板 manifest（category / scope）由 @/plugins/registry 取，面板列表顺序
// 以 ROUTES 键序为准（注册顺序）；有效 scope 一律经 resolveEffectiveScope 解析。
// 持久化：localStorage[CATEGORY_SHELL_KEY]，写失败静默。
// 联动：模块级订阅 useNavStore.panel —— 导航到某面板时自动切到它所属总功能
// （global 面板保持当前 top）。init() 之前不响应，避免冷启动阶段乱写。

import { create } from "zustand";
import {
  getDefaultScope,
  isPanelVisibleInTop,
  listTopPanels,
  readCategoryShell,
  resolveEffectiveScope,
  topForPanel,
  validateScope,
  writeCategoryShell,
  CATEGORY_SHELL_KEY,
  type ScopeOverrides,
} from "@/lib/category-shell";
import { listPanelPlugins } from "@/plugins/registry";
import type { PluginScope, TopCategory } from "@/plugins/types";
import { isPanelAvailable, ROUTES } from "@/router/routes";
import { useNavStore } from "@/router/useNavStore";

export interface CategoryShellState {
  /** 当前总功能，默认 "work" */
  top: TopCategory;
  /** 用户覆盖 */
  overrides: ScopeOverrides;
  /** init() 完成 */
  loaded: boolean;
  /** 读 localStorage + 与当前 nav.panel 同步 top */
  init: () => void;
  /** 切换总功能；当前 panel 不可见时导航到该总功能第一个可用顶层面板 */
  setTop: (top: TopCategory) => void;
  /** 校验失败直接返回 false（不写）；写入 overrides + 持久化 + 同步 top 后返回 true */
  setScope: (panelId: string, scope: PluginScope) => boolean;
  /** 删 override（恢复默认 scope）；同步 top 到默认 scope；返回 true */
  resetScope: (panelId: string) => boolean;
  /** 便捷查询（基于 ROUTES + overrides） */
  getEffectiveScope: (panelId: string) => PluginScope;
}

interface PanelManifestMeta {
  id: string;
  category: TopCategory;
  scope: PluginScope | undefined;
}

/**
 * 按 ROUTES 注册顺序列出每个面板的 manifest category / scope。
 * 面板 id 以 panel.id ?? manifest.id 对齐（与 buildRoutes 的 `panel.id ?? plugin.id` 一致）。
 */
function panelManifests(): PanelManifestMeta[] {
  const byId = new Map<string, { category: TopCategory; scope: PluginScope | undefined }>();
  for (const plugin of listPanelPlugins()) {
    const manifest = plugin.manifest;
    const id = manifest.panel?.id ?? manifest.id;
    byId.set(id, { category: manifest.category, scope: manifest.scope });
  }
  const out: PanelManifestMeta[] = [];
  for (const id of Object.keys(ROUTES)) {
    const meta = byId.get(id);
    if (meta === undefined) continue;
    out.push({ id, category: meta.category, scope: meta.scope });
  }
  return out;
}

function allPanelIds(): string[] {
  return Object.keys(ROUTES);
}

function effectiveScopeOf(
  panelId: string,
  overrides: ScopeOverrides,
  panelIds: readonly string[]
): PluginScope {
  const meta = panelManifests().find((p) => p.id === panelId);
  if (meta === undefined) {
    return resolveEffectiveScope(panelId, undefined, "work", overrides, panelIds);
  }
  return resolveEffectiveScope(panelId, meta.scope, meta.category, overrides, panelIds);
}

function effectivePanels(
  overrides: ScopeOverrides,
  panelIds: readonly string[]
): { id: string; category: TopCategory; scope: PluginScope }[] {
  return panelManifests().map((meta) => ({
    id: meta.id,
    category: meta.category,
    scope: resolveEffectiveScope(meta.id, meta.scope, meta.category, overrides, panelIds),
  }));
}

function persist(top: TopCategory, overrides: ScopeOverrides): void {
  writeCategoryShell({ top, scopes: overrides });
}

/**
 * 模块级订阅：panel 变化时，若已 init，则 top 跟随面板的有效 scope
 * （global 保持当前 top；top / panel 切到 scope.top）并持久化。
 */
useNavStore.subscribe((state, prev) => {
  if (state.panel === prev.panel) return;
  const current = useCategoryShellStore.getState();
  if (!current.loaded) return;
  const scope = effectiveScopeOf(state.panel, current.overrides, allPanelIds());
  const top = topForPanel(scope, current.top);
  if (top === current.top) return;
  useCategoryShellStore.setState({ top });
  persist(top, current.overrides);
});

export const useCategoryShellStore = create<CategoryShellState>((set, get) => ({
  top: "work",
  overrides: {},
  loaded: false,

  init: () => {
    const stored = readCategoryShell();
    const overrides = stored.scopes ?? {};
    const panelIds = allPanelIds();
    const navPanel = useNavStore.getState().panel;
    const scope = effectiveScopeOf(navPanel, overrides, panelIds);
    const panelTop = topForPanel(scope, "work");
    // 深链/启动面板属于某个总功能时，以当前面板为准；只有 stored.top 下当前面板仍可见
    // （global 恒可见）才沿用上次停留的 top，避免侧栏与内容/Topbar 不一致。
    const top =
      stored.top !== undefined && isPanelVisibleInTop(scope, stored.top) ? stored.top : panelTop;
    set({ top, overrides, loaded: true });
  },

  setTop: (top) => {
    const overrides = get().overrides;
    set({ top });
    persist(top, overrides);

    const panelIds = allPanelIds();
    const navPanel = useNavStore.getState().panel;
    const scope = effectiveScopeOf(navPanel, overrides, panelIds);
    if (isPanelVisibleInTop(scope, top)) return;

    const first = listTopPanels(effectivePanels(overrides, panelIds), top, isPanelAvailable)[0];
    if (first !== undefined) useNavStore.getState().navigate(first);
  },

  setScope: (panelId, scope) => {
    const panelIds = allPanelIds();
    if (validateScope(scope, panelId, panelIds) !== null) return false;
    const current = get();
    const meta = panelManifests().find((p) => p.id === panelId);
    const normalized = getDefaultScope(scope, meta?.category ?? current.top);
    const overrides: ScopeOverrides = { ...current.overrides, [panelId]: normalized };
    const top = topForPanel(normalized, current.top);
    set({ overrides, top });
    persist(top, overrides);
    return true;
  },

  resetScope: (panelId) => {
    const current = get();
    const overrides: ScopeOverrides = { ...current.overrides };
    delete overrides[panelId];
    const meta = panelManifests().find((p) => p.id === panelId);
    const defaultScope =
      meta === undefined ? undefined : getDefaultScope(meta.scope, meta.category);
    const top = defaultScope === undefined ? current.top : topForPanel(defaultScope, current.top);
    set({ overrides, top });
    persist(top, overrides);
    return true;
  },

  getEffectiveScope: (panelId) => {
    return effectiveScopeOf(panelId, get().overrides, allPanelIds());
  },
}));

/** 测试钩子：清 localStorage 的 CATEGORY_SHELL_KEY 并把 store 状态复原 */
export function __resetCategoryShellForTests(): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(CATEGORY_SHELL_KEY);
  } catch {
    // 存储被禁用时忽略
  }
  useCategoryShellStore.setState({ top: "work", overrides: {}, loaded: false });
}
