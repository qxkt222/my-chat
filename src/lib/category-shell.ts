// lib/category-shell.ts — 分类壳纯函数 + localStorage 持久化（契约 §1）
//
// 只放不依赖 store / React 的纯逻辑，便于 node 环境单测：
//   · 默认 scope 归一、scope 结构校验、有效 scope 解析；
//   · 顶层列表 / 附加条目 / 专用候选 / 导航落点；
//   · localStorage 读写（坏数据当空，写失败静默）。
//
// 分类壳 = 侧栏顶部「工作 | 娱乐」总功能切换 + 每个子功能（面板）的通用程度：
//   global  → 任何总功能顶层都出现；
//   top     → 只挂在 scope.top 指定总功能的顶层；
//   panel   → 只作为 scope.top 下 scope.panel 父面板的附加条目出现。

import type { PluginScope, TopCategory } from "@/plugins/types";

/** 用户覆盖的通用程度：panelId → PluginScope（缺省 = manifest.scope） */
export type ScopeOverrides = Record<string, PluginScope>;

export interface CategoryShellPersist {
  /** 上次停留的总功能 */
  top?: TopCategory;
  /** 用户改过的通用程度 */
  scopes?: ScopeOverrides;
}

export const CATEGORY_SHELL_KEY = "category_shell_v1";

function isTopCategory(value: unknown): value is TopCategory {
  return value === "work" || value === "entertain";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 结构归一：合法则返回只含必要字段的拷贝（global 不带 top/panel；top 只带 top；
 * panel 带 top+panel），非法返回 null。不做 panelIds 校验（调用方另行校验）。
 */
function normalizeScope(raw: unknown): PluginScope | null {
  if (!isPlainRecord(raw)) return null;
  const level = raw["level"];
  if (level === "global") return { level: "global" };
  if (level !== "top" && level !== "panel") return null;
  const top = raw["top"];
  if (!isTopCategory(top)) return null;
  if (level === "top") return { level: "top", top };
  const panel = raw["panel"];
  if (typeof panel !== "string" || panel.length === 0) return null;
  return { level: "panel", top, panel };
}

/** 默认 scope 归一：缺 scope 时 { level: "top", top: category }；合法 scope 归一后拷贝返回 */
export function getDefaultScope(
  manifestScope: PluginScope | undefined,
  category: TopCategory
): PluginScope {
  return normalizeScope(manifestScope) ?? { level: "top", top: category };
}

/**
 * 校验 scope 结构（格式合法 + panel 级指向已注册面板且不能是自己）；
 * 通过返回 null，不合法返回中文错误串。
 */
export function validateScope(
  scope: PluginScope,
  panelId: string,
  panelIds: readonly string[]
): string | null {
  const raw: unknown = scope;
  if (!isPlainRecord(raw)) return "通用程度必须是对象";
  const level = raw["level"];
  if (level !== "global" && level !== "top" && level !== "panel") {
    return "通用程度 level 必须是 global / top / panel 之一";
  }
  if (level === "global") return null;

  if (!isTopCategory(raw["top"])) {
    return "所属总功能必须是 work / entertain 之一";
  }
  if (level === "top") return null;

  const panel = raw["panel"];
  if (typeof panel !== "string" || panel.length === 0) {
    return "专用必须指定所属子功能（非空字符串）";
  }
  if (panel === panelId) return "所属子功能不能是当前面板自己";
  if (!panelIds.includes(panel)) return `所属子功能未注册：${panel}`;
  return null;
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** 读 localStorage：坏 JSON / 非对象 / 非法项静默丢弃；不校验 panelIds（read 不知道面板表） */
export function readCategoryShell(): CategoryShellPersist {
  const store = storage();
  if (store === null) return {};
  try {
    const raw = store.getItem(CATEGORY_SHELL_KEY);
    if (raw === null || raw === "") return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return {};

    const out: CategoryShellPersist = {};
    const top = parsed["top"];
    if (isTopCategory(top)) out.top = top;

    const scopesRaw = parsed["scopes"];
    if (isPlainRecord(scopesRaw)) {
      const scopes: ScopeOverrides = {};
      for (const [panelId, rawScope] of Object.entries(scopesRaw)) {
        if (panelId.length === 0) continue;
        const normalized = normalizeScope(rawScope);
        if (normalized !== null) scopes[panelId] = normalized;
      }
      out.scopes = scopes;
    }
    return out;
  } catch {
    return {};
  }
}

/** 写 localStorage（JSON）；失败静默 */
export function writeCategoryShell(data: CategoryShellPersist): void {
  const store = storage();
  if (store === null) return;
  try {
    store.setItem(CATEGORY_SHELL_KEY, JSON.stringify(data));
  } catch {
    // 私密模式 / 配额不足：忽略，内存状态仍然生效
  }
}

/** 有效 scope：override 合法（validateScope 通过）则用 override，否则默认 */
export function resolveEffectiveScope(
  panelId: string,
  manifestScope: PluginScope | undefined,
  category: TopCategory,
  overrides: ScopeOverrides,
  panelIds: readonly string[]
): PluginScope {
  const override = Object.prototype.hasOwnProperty.call(overrides, panelId)
    ? overrides[panelId]
    : undefined;
  if (override !== undefined && validateScope(override, panelId, panelIds) === null) {
    return getDefaultScope(override, category);
  }
  return getDefaultScope(manifestScope, category);
}

/** 某总功能顶层列表：global 或 (top === 该总功能)；保持传入顺序、已过滤不可用 */
export function listTopPanels(
  panels: readonly { id: string; category: TopCategory; scope: PluginScope }[],
  top: TopCategory,
  isAvailable: (id: string) => boolean
): string[] {
  const out: string[] = [];
  for (const panel of panels) {
    if (!isAvailable(panel.id)) continue;
    const visible =
      panel.scope.level === "global" || (panel.scope.level === "top" && panel.scope.top === top);
    if (visible) out.push(panel.id);
  }
  return out;
}

/** 附加到某父面板的专用面板：level === "panel" && top 匹配 && panel === parentId && 可用 */
export function listAttachedPanels(
  panels: readonly { id: string; category: TopCategory; scope: PluginScope }[],
  parentId: string,
  top: TopCategory,
  isAvailable: (id: string) => boolean
): string[] {
  const out: string[] = [];
  for (const panel of panels) {
    if (!isAvailable(panel.id)) continue;
    const attached =
      panel.scope.level === "panel" && panel.scope.top === top && panel.scope.panel === parentId;
    if (attached) out.push(panel.id);
  }
  return out;
}

/** 专用可选的「该总功能下的子功能」= manifest.category === top 且 id !== excludeId（保持传入顺序） */
export function listSubfeatureCandidates(
  panels: readonly { id: string; category: TopCategory }[],
  top: TopCategory,
  excludeId: string
): string[] {
  const out: string[] = [];
  for (const panel of panels) {
    if (panel.category === top && panel.id !== excludeId) out.push(panel.id);
  }
  return out;
}

/** 导航到 panel 时应切到的总功能：global → 保持 currentTop；否则 scope.top 合法则取之 */
export function topForPanel(scope: PluginScope, currentTop: TopCategory): TopCategory {
  if (scope.level === "global") return currentTop;
  if (isTopCategory(scope.top)) return scope.top;
  return currentTop;
}

/**
 * 当前面板在 top 下是否可见：global 恒真；top / panel → scope.top === top。
 * （附加条目是否渲染由父面板是否在顶层列表决定，见 Sidebar / listAttachedPanels。）
 */
export function isPanelVisibleInTop(scope: PluginScope, top: TopCategory): boolean {
  if (scope.level === "global") return true;
  return (scope.level === "top" || scope.level === "panel") && scope.top === top;
}
