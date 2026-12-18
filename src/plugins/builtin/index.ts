// plugins/builtin/index.ts — 19 个内置面板插件清单（manifest + lazy loader）+ 注册
//
// 契约见 docs/plugin-runtime-contract.md §2/§3/§6：
//   · manifest 是纯数据（./panels.json），模块里只放 loader 闭包，不 import 任何面板组件；
//   · 模块求值时逐个 validatePluginManifest 并注册；非法直接抛错（测试会断言 19 个全合法）；
//   · registerBuiltinPanels() 幂等：已存在的 id 跳过，resetRegistry 后重调也能恢复 19 个。
//
// scripts/ui-contract.mjs 会按文本读取本文件的 PANEL_LOADERS 表（id → dynamic import）
// 与 panels.json；改格式时同步跑一次 `node scripts/ui-contract.mjs`。

import type { ComponentType } from "react";
import { validatePluginManifest } from "../manifest";
import { getPlugin, registerBuiltin } from "../registry";
import type { BuiltinPlugin } from "../types";
import panelsJson from "./panels.json";

type PanelLoader = () => Promise<{ default: ComponentType }>;

/** 面板 id → 动态 import。仅在 PanelHost 首次渲染该面板（或热开启）时才真正加载。 */
const PANEL_LOADERS: Record<string, PanelLoader> = {
  dashboard: () =>
    import("@/components/panels/DashboardPanel").then((m) => ({ default: m.DashboardPanel })),
  chat: () => import("@/components/chat/ChatView").then((m) => ({ default: m.ChatView })),
  team: () => import("@/workspaces/TeamWorkspace").then((m) => ({ default: m.TeamWorkspace })),
  translate: () =>
    import("@/components/panels/TranslatePanel").then((m) => ({ default: m.TranslatePanel })),
  draw: () => import("@/components/panels/DrawPanel").then((m) => ({ default: m.DrawPanel })),
  roleplay: () =>
    import("@/components/panels/RoleplayPanel").then((m) => ({ default: m.RoleplayPanel })),
  simulate: () =>
    import("@/components/panels/SimulatePanel").then((m) => ({ default: m.SimulatePanel })),
  search: () => import("@/components/panels/SearchPanel").then((m) => ({ default: m.SearchPanel })),
  games: () => import("@/components/panels/GamesPanel").then((m) => ({ default: m.GamesPanel })),
  characters: () =>
    import("@/components/panels/CharactersPanel").then((m) => ({ default: m.CharactersPanel })),
  lorebook: () =>
    import("@/components/panels/LorebookPanel").then((m) => ({ default: m.LorebookPanel })),
  knowledge: () =>
    import("@/components/panels/KnowledgePanel").then((m) => ({ default: m.KnowledgePanel })),
  skills: () => import("@/components/panels/SkillsPanel").then((m) => ({ default: m.SkillsPanel })),
  memory: () => import("@/components/panels/MemoryPanel").then((m) => ({ default: m.MemoryPanel })),
  mcp: () => import("@/components/panels/McpPanel").then((m) => ({ default: m.McpPanel })),
  plugins: () =>
    import("@/components/panels/PluginsPanel").then((m) => ({ default: m.PluginsPanel })),
  presets: () =>
    import("@/components/panels/PresetsPanel").then((m) => ({ default: m.PresetsPanel })),
  models: () => import("@/components/panels/ModelsPanel").then((m) => ({ default: m.ModelsPanel })),
  settings: () =>
    import("@/components/panels/SettingsPanel").then((m) => ({ default: m.SettingsPanel })),
};

const EXPECTED_PANEL_COUNT = 19;

function buildBuiltinPlugins(): BuiltinPlugin[] {
  const usedPanelIds = new Set<string>();
  const usedShortcuts = new Set<string>();
  const out: BuiltinPlugin[] = [];

  for (const raw of panelsJson) {
    const result = validatePluginManifest(raw, { usedPanelIds, usedShortcuts });
    if (!result.ok) {
      throw new Error(`内置插件 manifest 非法（${raw.id}）：${result.errors.join("；")}`);
    }
    const manifest = result.manifest;
    const panel = manifest.panel;
    if (panel === undefined) {
      throw new Error(`内置插件缺少 panel 贡献：${manifest.id}`);
    }
    usedPanelIds.add(panel.id ?? manifest.id);
    if (panel.shortcut !== undefined) usedShortcuts.add(panel.shortcut);

    const loadPanel = PANEL_LOADERS[manifest.id];
    if (loadPanel === undefined) {
      throw new Error(`内置插件缺少 loadPanel：${manifest.id}`);
    }
    out.push({ manifest, loadPanel, source: "builtin" });
  }

  if (out.length !== EXPECTED_PANEL_COUNT) {
    throw new Error(`内置面板插件应为 ${EXPECTED_PANEL_COUNT} 个，实际 ${out.length} 个`);
  }
  return out;
}

export const BUILTIN_PLUGINS: readonly BuiltinPlugin[] = buildBuiltinPlugins();

/** 内置面板 id，顺序与 panels.json（即原 routes.ts 文档顺序）一致。 */
export const BUILTIN_PANEL_IDS: readonly string[] = BUILTIN_PLUGINS.map((p) => p.manifest.id);

/** 幂等注册：已存在的 id 跳过（重复 import / resetRegistry 后再调用都不会抛）。 */
export function registerBuiltinPanels(): void {
  for (const plugin of BUILTIN_PLUGINS) {
    if (getPlugin(plugin.manifest.id) !== undefined) continue;
    registerBuiltin(plugin);
  }
}

registerBuiltinPanels();
