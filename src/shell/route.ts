// shell/route.ts — 把 hash 路由（app/router/hashRouter）与当前注册表/回退策略接起来（壳唯一读地址栏的地方）。

import { resolveRoute, type RouteLocation } from "@/app/router/hashRouter";
import { isPanelAvailable, resolveFallbackPanel } from "@/panels/registry";
import type { PanelRegistry } from "@/panels/types";

/** 兼容旧调用：面板可用性 = 已注册 + 状态可用。 */
export function resolveCurrentRoute(
  registry: PanelRegistry,
  rawHash: string = typeof window === "undefined" ? "" : window.location.hash
): RouteLocation {
  const fallback = resolveFallbackPanel(registry);
  const resolved = resolveRoute(rawHash, {
    isKnown: (id) => registry.get(id) !== undefined,
    isAvailable: (id) => isPanelAvailable(registry, id),
    fallback,
    spaceOf: (id) => registry.get(id)?.def.space,
  });
  if (rawHash === "" || rawHash === "#" || rawHash === "#/") {
    // 空 hash = 进入默认落点（dashboard 不可用时取第一个可用面板），按回退处理。
    return { ...resolved, redirected: resolved.panelId !== "dashboard" };
  }
  return resolved;
}
