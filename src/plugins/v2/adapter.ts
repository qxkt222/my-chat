// plugins/v2/adapter.ts — v2 `.mychat-plugin` manifest → 新壳 PanelDefV3 适配（03 §5.3 / 04-waves W8-H「v2ToV3」）。
//
// 映射（冻结）：
//   · category → space；panel.group 中文 6 组 → 8 组 id（概览→overview 工作→work 创作→create 资源→resource 工具→tools 系统→system），缺省 tools；
//   · panel.id（缺省 plugin.id）→ id；manifest.name → name；version → version；source 'user'；
//   · permissions → capabilities：notify→ui:notify, navigate→ui:navigate, storage→storage:kv,
//     http→net:fetch, settings→settings:kv（FC-03 映射表）；**不授予任何 kernel:* 能力**（T7）；
//   · legacyView 丢弃（新壳无旧视图）；panel.labelKey → nameKey（沿用旧 key）；shortcut 丢弃（用户插件不支持快捷键）；
//   · legacy.v2Id 记原 plugin id（面板回查 v2 运行时）。

import type { GroupId, PanelDefV3, Space } from "@/panels/types";
import { V2_PERMISSION_MAP } from "../v3/permissions";
import type { PluginManifestV2 } from "./types";

export const V2_GROUP_TO_GROUP_ID: Readonly<Record<string, GroupId>> = {
  概览: "overview",
  工作: "work",
  创作: "create",
  资源: "resource",
  工具: "tools",
  系统: "system",
};

/** v2 的 panel.id（缺省 plugin.id）。 */
export function v2PanelIdOf(manifest: Pick<PluginManifestV2, "id" | "panel">): string {
  return manifest.panel?.id ?? manifest.id;
}

/** v2 权限名数组 → v3 能力令牌（未知权限名忽略；不产生 kernel:* 令牌）。 */
export function v2CapabilitiesToV3(permissions: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const perm of permissions ?? []) {
    const mapped = V2_PERMISSION_MAP[perm];
    if (mapped !== undefined && !out.includes(mapped)) out.push(mapped);
  }
  return out;
}

/** 是否有可注册的面板贡献（带 loadPanel 的 v2 插件）。 */
export function v2HasPanel(manifest: Pick<PluginManifestV2, "panel">): boolean {
  return manifest.panel !== undefined;
}

/**
 * v2 manifest → PanelDefV3（仅面板贡献；纯命令/工具插件由调用方跳过）。
 * 注意：`capabilities` 传给壳的 `narrowKernelClient` 时不含任何 `kernel:*` → v2 插件在新壳拿不到内核命名空间（T7）。
 */
export function v2ToV3(manifest: PluginManifestV2): PanelDefV3 {
  const space: Space = manifest.category;
  const scope =
    manifest.scope.level === "global"
      ? { level: "global" as const }
      : manifest.scope.level === "top"
        ? { level: "top" as const, top: manifest.scope.top ?? space }
        : {
            level: "panel" as const,
            ...(manifest.scope.top !== undefined ? { top: manifest.scope.top } : {}),
            ...(manifest.scope.panel !== undefined ? { panel: manifest.scope.panel } : {}),
          };
  const group = V2_GROUP_TO_GROUP_ID[manifest.panel?.group ?? "工具"] ?? "tools";
  const def: PanelDefV3 = {
    schemaVersion: 3,
    id: v2PanelIdOf(manifest),
    name: manifest.name,
    version: manifest.version,
    source: "user",
    space,
    scope,
    group,
    order: 1000,
    capabilities: v2CapabilitiesToV3(manifest.permissions),
    disableable: manifest.panel?.disableable ?? true,
    legacy: { v2Id: manifest.id },
  };
  if (manifest.panel?.labelKey !== undefined) def.nameKey = manifest.panel.labelKey;
  if (manifest.icon !== undefined) def.icon = manifest.icon;
  return def;
}
