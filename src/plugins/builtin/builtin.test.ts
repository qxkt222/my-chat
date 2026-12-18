// plugins/builtin/builtin.test.ts — 19 个内置面板插件清单（panels.json + index.ts）
//
// 钉住契约（docs/plugin-runtime-contract.md §6）：
//   · 19 个 manifest 全部通过 validatePluginManifest；
//   · id 唯一且等于原 19 个 PanelId；shortcut 全表唯一且 8 条与冻结映射一致；
//   · 6 个过渡分组全覆盖，每个面板恰好一组；
//   · 每个内置插件都有 loadPanel（但不实际调用 import，避免把面板整包拖进测试）；
//   · 模块求值即注册 19 个；registerBuiltinPanels() 对 resetRegistry 后可幂等恢复。

import { afterEach, describe, expect, it } from "vitest";
import panelsJson from "./panels.json";
import { BUILTIN_PANEL_IDS, BUILTIN_PLUGINS, registerBuiltinPanels } from "./index";
import { validatePluginManifest } from "../manifest";
import { listPanelPlugins, listPlugins, registerBuiltin, resetRegistry } from "../registry";
import { PLUGIN_ICONS } from "../icons";
import type { PluginManifestV2 } from "../types";

const EXPECTED_IDS = [
  "dashboard",
  "chat",
  "team",
  "translate",
  "draw",
  "roleplay",
  "simulate",
  "search",
  "games",
  "characters",
  "lorebook",
  "knowledge",
  "skills",
  "memory",
  "mcp",
  "plugins",
  "presets",
  "models",
  "settings",
];

const EXPECTED_GROUPS = ["概览", "工作", "创作", "资源", "工具", "系统"];

const EXPECTED_SHORTCUTS: Record<string, string> = {
  "Ctrl+1": "chat",
  "Ctrl+2": "team",
  "Ctrl+3": "translate",
  "Ctrl+4": "draw",
  "Ctrl+5": "roleplay",
  "Ctrl+6": "simulate",
  "Ctrl+7": "models",
  "Ctrl+,": "settings",
};

const EXPECTED_CATEGORIES: Record<string, readonly string[]> = {
  work: [
    "dashboard",
    "chat",
    "team",
    "translate",
    "draw",
    "knowledge",
    "skills",
    "memory",
    "mcp",
    "plugins",
    "presets",
    "models",
    "settings",
  ],
  entertain: ["roleplay", "simulate", "search", "games", "characters", "lorebook"],
};

function validManifests(): PluginManifestV2[] {
  return panelsJson.map((item, index) => {
    const res = validatePluginManifest(item, { registeredPanelIds: EXPECTED_IDS });
    if (!res.ok) throw new Error(`manifest[${index}] 非法：${res.errors.join("；")}`);
    return res.manifest;
  });
}

afterEach(() => {
  if (listPanelPlugins().length !== EXPECTED_IDS.length) {
    resetRegistry();
    registerBuiltinPanels();
  }
});

describe("panels.json — 19 个内置面板 manifest", () => {
  it("恰好 19 条，全部通过 validatePluginManifest", () => {
    expect(panelsJson).toHaveLength(19);
    const errors: string[] = [];
    panelsJson.forEach((item, index) => {
      const res = validatePluginManifest(item, { registeredPanelIds: EXPECTED_IDS });
      if (!res.ok) errors.push(`[${index}] ${res.errors.join("；")}`);
    });
    expect(errors).toEqual([]);
  });

  it("id 唯一，且恰好等于原 19 个 PanelId（顺序即文档顺序）", () => {
    const manifests = validManifests();
    const ids = manifests.map((m) => m.id);
    expect(new Set(ids).size).toBe(19);
    expect(ids).toEqual(EXPECTED_IDS);
    expect(BUILTIN_PANEL_IDS).toEqual(EXPECTED_IDS);
  });

  it("逐条累积校验：panel.id 与 shortcut 全表唯一", () => {
    const usedPanelIds = new Set<string>();
    const usedShortcuts = new Set<string>();
    for (const item of panelsJson) {
      const res = validatePluginManifest(item, { usedPanelIds, usedShortcuts });
      expect(res.ok, `重复面板/快捷键：${item.id}`).toBe(true);
      if (!res.ok) continue;
      const panel = res.manifest.panel;
      expect(panel).toBeDefined();
      if (panel === undefined) continue;
      usedPanelIds.add(panel.id ?? res.manifest.id);
      if (panel.shortcut !== undefined) usedShortcuts.add(panel.shortcut);
    }
    expect(usedPanelIds.size).toBe(19);
    expect(usedShortcuts.size).toBe(8);
  });

  it("shortcut 8 条与冻结映射一致（Ctrl+1..7、Ctrl+,）", () => {
    const manifests = validManifests();
    const actual = new Map<string, string>();
    for (const m of manifests) {
      const combo = m.panel?.shortcut;
      if (combo === undefined) continue;
      expect(actual.has(combo), `快捷键重复：${combo}`).toBe(false);
      actual.set(combo, m.id);
    }
    expect(actual).toEqual(new Map(Object.entries(EXPECTED_SHORTCUTS)));
  });

  it("6 个分组全部出现，每个面板恰好一组，组内数量与原侧栏一致", () => {
    const manifests = validManifests();
    const counts = new Map<string, number>(EXPECTED_GROUPS.map((g) => [g, 0]));
    for (const m of manifests) {
      const group = m.panel?.group;
      expect(group, `${m.id} 缺 group`).toBeDefined();
      expect(EXPECTED_GROUPS).toContain(group);
      if (group !== undefined) counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    expect(Object.fromEntries(counts)).toEqual({
      概览: 1,
      工作: 4,
      创作: 4,
      资源: 5,
      工具: 3,
      系统: 2,
    });
    for (const g of EXPECTED_GROUPS) {
      expect(counts.get(g), `分组「${g}」为空`).toBeGreaterThan(0);
    }
  });

  it("category / scope 按契约 §6：内置 19 面板 scope = { level: top, top: category }", () => {
    const manifests = validManifests();
    for (const m of manifests) {
      const expectedCategory = Object.keys(EXPECTED_CATEGORIES).find((c) =>
        EXPECTED_CATEGORIES[c]?.includes(m.id)
      );
      expect(expectedCategory, `${m.id} 未归类`).toBeDefined();
      expect(m.category).toBe(expectedCategory);
      expect(m.scope).toEqual({ level: "top", top: expectedCategory });
      expect(m.schemaVersion).toBe(2);
      expect(m.version).toBe("1.0.0");
    }
  });

  it("labelKey 非空，icon 都能在 icons.ts 的 PLUGIN_ICONS 里找到", () => {
    const manifests = validManifests();
    for (const m of manifests) {
      expect(m.panel?.labelKey?.length ?? 0).toBeGreaterThan(0);
      expect(m.icon).toBeDefined();
      expect(Object.prototype.hasOwnProperty.call(PLUGIN_ICONS, m.icon ?? "")).toBe(true);
    }
  });
});

describe("builtin/index.ts — loader 与注册", () => {
  it("每个内置插件都配了 loadPanel 函数（模块求值不调用 import）", () => {
    expect(BUILTIN_PLUGINS).toHaveLength(19);
    for (const plugin of BUILTIN_PLUGINS) {
      expect(typeof plugin.loadPanel).toBe("function");
      expect(plugin.manifest.panel).toBeDefined();
      expect(plugin.source).toBe("builtin");
    }
    // 每个面板各自独立的 loader 闭包
    expect(new Set(BUILTIN_PLUGINS.map((p) => p.loadPanel)).size).toBe(19);
  });

  it("模块求值即注册 19 个面板插件，id 顺序 = 旧顺序", () => {
    const panels = listPanelPlugins();
    expect(panels).toHaveLength(19);
    expect(panels.map((p) => p.manifest.id)).toEqual(EXPECTED_IDS);
    expect(listPlugins()).toHaveLength(19);
  });

  it("registerBuiltin 注册全部 19 个后 listPanelPlugins().length === 19", () => {
    resetRegistry();
    expect(listPlugins()).toHaveLength(0);
    for (const plugin of BUILTIN_PLUGINS) registerBuiltin(plugin);
    expect(listPanelPlugins()).toHaveLength(19);
    const panelIds = new Set(listPanelPlugins().map((p) => p.manifest.panel?.id ?? p.manifest.id));
    expect(panelIds.size).toBe(19);
  });

  it("resetRegistry 后再 load（registerBuiltinPanels）幂等恢复 19 个，不抛错", () => {
    resetRegistry();
    expect(listPlugins()).toHaveLength(0);

    expect(() => registerBuiltinPanels()).not.toThrow();
    expect(listPanelPlugins()).toHaveLength(19);

    // 重复调用不再 registerBuiltin（否则 registry 会抛 id 重复）
    expect(() => registerBuiltinPanels()).not.toThrow();
    expect(listPanelPlugins()).toHaveLength(19);
    expect(BUILTIN_PLUGINS.every((p) => p.loadPanel !== undefined)).toBe(true);
  });

  it("已注册同名插件时 registerBuiltinPanels 跳过，不覆盖", () => {
    const first = BUILTIN_PLUGINS[0];
    if (first === undefined) throw new Error("缺少内置插件");
    const custom = { ...first, manifest: { ...first.manifest } };
    resetRegistry();
    registerBuiltin(custom);
    registerBuiltinPanels();
    expect(listPanelPlugins()).toHaveLength(19);
    expect(listPanelPlugins()[0]).toBe(custom);
  });
});
