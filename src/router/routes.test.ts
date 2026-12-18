// router/routes.test.ts — 钉住 panel id / 分组 / 快捷键契约（registry 派生）。
//
// 为什么值得单独测：这些 id 是 B1–B5 的接口，编译器发现不了「少一个面板」
// 或「两个面板抢同一个快捷键」。契约脚本用文本正则，这里用运行时结构再兜一层。
// 面板清单已迁到 src/plugins/builtin/panels.json，本文件同时验证动态可用性语义。

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CATEGORY_ORDER,
  PANEL_TO_VIEW,
  ROUTES,
  SIDEBAR_GROUPS,
  SHORTCUTS,
  VIEW_TO_PANEL,
  getAvailablePanelIds,
  isPanelAvailable,
  isPanelId,
  listPanelsByCategory,
  listPanelsByTopScope,
  resolveFallbackPanel,
  type PanelId,
  type RouteDef,
} from "./routes";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { getPlugin, registerBuiltin, unregisterPlugin } from "@/plugins/registry";
import { searchMessages } from "@/lib/i18n/search";

/** 文档 §2.1 的顺序。 */
const EXPECTED_PANELS: PanelId[] = [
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

function routeOf(id: string): RouteDef {
  const def = ROUTES[id];
  if (def === undefined) throw new Error(`ROUTES 缺少面板 ${id}`);
  return def;
}

beforeEach(() => {
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
});

describe("routes 面板清单", () => {
  it("19 个面板齐全，顺序与文档一致", () => {
    expect(Object.keys(ROUTES)).toEqual(EXPECTED_PANELS);
    expect(EXPECTED_PANELS).toHaveLength(19);
  });

  it("每条路由的 id 与键一致，分组与侧栏表一致", () => {
    const groupOf = new Map<PanelId, string>();
    for (const { group, panels } of SIDEBAR_GROUPS) {
      for (const panel of panels) groupOf.set(panel, group);
    }
    for (const id of EXPECTED_PANELS) {
      const def = routeOf(id);
      expect(def.id).toBe(id);
      expect(def.labelKey.length).toBeGreaterThan(0);
      expect(def.group).toBe(groupOf.get(id));
    }
  });

  it("SIDEBAR_GROUPS 六个分组，每个面板恰好登记一次", () => {
    expect(SIDEBAR_GROUPS.map((g) => g.group)).toEqual([
      "概览",
      "工作",
      "创作",
      "资源",
      "工具",
      "系统",
    ]);
    const flat = SIDEBAR_GROUPS.flatMap((g) => g.panels);
    expect(flat).toHaveLength(EXPECTED_PANELS.length);
    expect(new Set(flat).size).toBe(flat.length);
    expect([...flat].sort()).toEqual([...EXPECTED_PANELS].sort());
  });

  it("isPanelId 只认已登记面板", () => {
    expect(isPanelId("chat")).toBe(true);
    expect(isPanelId("settings")).toBe(true);
    expect(isPanelId("nope")).toBe(false);
    expect(isPanelId("")).toBe(false);
    expect(isPanelId("Chat")).toBe(false);
  });

  it("search 面板 labelKey 用专用 key search.title（不复用 Topbar 的 nav.search）", () => {
    expect(getPlugin("search")?.manifest.panel?.labelKey).toBe("search.title");
    expect(routeOf("search").labelKey).toBe("search.title");
    expect(searchMessages["search.title"]).toEqual({ zh: "搜索", en: "Search" });
  });
});

describe("routes 分类与通用程度", () => {
  const WORK_PANELS: PanelId[] = [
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
  ];
  const ENTERTAIN_PANELS: PanelId[] = [
    "roleplay",
    "simulate",
    "search",
    "games",
    "characters",
    "lorebook",
  ];

  it("每条路由都有 category ∈ {work, entertain}，默认 scope 为 { level: top, top: category }", () => {
    for (const def of Object.values(ROUTES)) {
      expect(["work", "entertain"]).toContain(def.category);
      expect(def.scope).toEqual({ level: "top", top: def.category });
    }
  });

  it("CATEGORY_ORDER 为 [work, entertain]", () => {
    expect(CATEGORY_ORDER).toEqual(["work", "entertain"]);
  });

  it("listPanelsByCategory：work 13 个、entertain 6 个，保持注册顺序", () => {
    expect(listPanelsByCategory("work")).toEqual(WORK_PANELS);
    expect(listPanelsByCategory("work")).toHaveLength(13);
    expect(listPanelsByCategory("entertain")).toEqual(ENTERTAIN_PANELS);
    expect(listPanelsByCategory("entertain")).toHaveLength(6);
  });

  it("listPanelsByTopScope 与默认 category 归类同值", () => {
    expect(listPanelsByTopScope("work")).toEqual(WORK_PANELS);
    expect(listPanelsByTopScope("entertain")).toEqual(ENTERTAIN_PANELS);
  });
});

describe("routes 快捷键", () => {
  it("8 条快捷键都指向合法面板且互不冲突", () => {
    const entries = Object.entries(SHORTCUTS);
    expect(entries).toHaveLength(8);
    const panels = entries.map(([, panel]) => panel);
    expect(new Set(panels).size).toBe(panels.length);
    for (const [combo, panel] of entries) {
      expect(isPanelId(panel), `${combo} → ${panel}`).toBe(true);
    }
  });

  it("RouteDef.shortcut 与 SHORTCUTS 双向对齐", () => {
    for (const [combo, panel] of Object.entries(SHORTCUTS)) {
      expect(routeOf(panel).shortcut).toBe(combo);
    }
    for (const def of Object.values(ROUTES)) {
      if (def.shortcut) expect(SHORTCUTS[def.shortcut]).toBe(def.id);
    }
  });
});

describe("routes 旧视图映射", () => {
  it("PANEL_TO_VIEW 与 RouteDef.legacyView 一致，VIEW_TO_PANEL 是其反函数", () => {
    for (const def of Object.values(ROUTES)) {
      expect(PANEL_TO_VIEW[def.id]).toBe(def.legacyView);
    }
    for (const [panel, view] of Object.entries(PANEL_TO_VIEW)) {
      if (view) expect(VIEW_TO_PANEL[view]).toBe(panel);
    }
  });
});

describe("routes 动态可用性（插件运行时）", () => {
  it("默认全部可用；未注册 id 不可用", () => {
    for (const id of EXPECTED_PANELS) {
      expect(isPanelAvailable(id), id).toBe(true);
    }
    expect(isPanelAvailable("nope")).toBe(false);
    expect(isPanelAvailable("")).toBe(false);
    expect(getAvailablePanelIds()).toEqual(EXPECTED_PANELS);
  });

  it("停用后面板不可用（isPanelId 仍为真），可用列表少一个", () => {
    usePluginRuntimeStore.getState().disable("translate");
    expect(isPanelId("translate")).toBe(true);
    expect(isPanelAvailable("translate")).toBe(false);
    expect(getAvailablePanelIds()).not.toContain("translate");
    expect(getAvailablePanelIds()).toHaveLength(18);
    expect(isPanelAvailable("chat")).toBe(true);
  });

  it("status 为 failed / pending-restart 不可用；idle / loading / active 可用", () => {
    usePluginRuntimeStore.setState({
      status: {
        draw: "failed",
        mcp: "pending-restart",
        knowledge: "loading",
        skills: "active",
      },
    });
    expect(isPanelAvailable("draw")).toBe(false);
    expect(isPanelAvailable("mcp")).toBe(false);
    expect(isPanelAvailable("knowledge")).toBe(true);
    expect(isPanelAvailable("skills")).toBe(true);
    expect(getAvailablePanelIds()).toHaveLength(17);
  });

  it("resolveFallbackPanel：dashboard 优先，不可用时取第一个可用面板", () => {
    expect(resolveFallbackPanel()).toBe("dashboard");
    usePluginRuntimeStore.getState().disable("dashboard");
    expect(resolveFallbackPanel()).toBe("chat");
    usePluginRuntimeStore.getState().disable("chat");
    expect(resolveFallbackPanel()).toBe("team");
  });
});

describe("routes 动态派生（user 面板插件）", () => {
  const USER_ID = "test-user-panel";

  function registerUserPanel(): void {
    registerBuiltin({
      source: "user",
      manifest: {
        schemaVersion: 2,
        id: USER_ID,
        name: "测试用户面板",
        version: "1.0.0",
        category: "entertain",
        scope: { level: "top", top: "entertain" },
        panel: { id: USER_ID },
      },
    });
  }

  afterEach(() => {
    unregisterPlugin(USER_ID);
  });

  it("注册临时 user 面板插件后：ROUTES / isPanelId / SIDEBAR_GROUPS / 可用列表都包含（原地重建）", () => {
    const routesRef = ROUTES;
    const groupsRef = SIDEBAR_GROUPS;
    registerUserPanel();

    // 对象引用保持稳定（消费方无需改 import）
    expect(ROUTES).toBe(routesRef);
    expect(SIDEBAR_GROUPS).toBe(groupsRef);

    const def = ROUTES[USER_ID];
    expect(def).toBeDefined();
    expect(def?.labelKey).toBe("测试用户面板");
    expect(def?.category).toBe("entertain");
    expect(def?.group).toBe("工具");
    expect(def?.scope).toEqual({ level: "top", top: "entertain" });
    expect(isPanelId(USER_ID)).toBe(true);
    expect(SIDEBAR_GROUPS.some((g) => g.panels.includes(USER_ID))).toBe(true);
    expect(getAvailablePanelIds()).toContain(USER_ID);
    // user 插件不允许声明快捷键 → 冻结的 8 条不变
    expect(Object.keys(SHORTCUTS)).toHaveLength(8);
  });

  it("panel.id ≠ plugin.id 时按所属插件 id 查启用表/状态（禁用与失败态生效）", async () => {
    const PLUGIN_ID = "ext-plugin";
    const PANEL_ID = "ext-panel";
    registerBuiltin({
      source: "user",
      manifest: {
        schemaVersion: 2,
        id: PLUGIN_ID,
        name: "Ext 插件",
        version: "1.0.0",
        category: "entertain",
        scope: { level: "top", top: "entertain" },
        panel: { id: PANEL_ID },
      },
    });
    try {
      expect(isPanelId(PANEL_ID)).toBe(true);
      expect(isPanelAvailable(PANEL_ID)).toBe(true);
      expect(getAvailablePanelIds()).toContain(PANEL_ID);

      usePluginRuntimeStore.getState().disable(PLUGIN_ID);
      expect(isPanelAvailable(PANEL_ID)).toBe(false);
      expect(getAvailablePanelIds()).not.toContain(PANEL_ID);

      await usePluginRuntimeStore.getState().enable(PLUGIN_ID);
      expect(isPanelAvailable(PANEL_ID)).toBe(true);

      usePluginRuntimeStore.setState({ status: { [PLUGIN_ID]: "failed" } });
      expect(isPanelAvailable(PANEL_ID)).toBe(false);
      usePluginRuntimeStore.setState({ status: { [PLUGIN_ID]: "pending-restart" } });
      expect(isPanelAvailable(PANEL_ID)).toBe(false);
      usePluginRuntimeStore.setState({ status: { [PLUGIN_ID]: "active" } });
      expect(isPanelAvailable(PANEL_ID)).toBe(true);
    } finally {
      unregisterPlugin(PLUGIN_ID);
    }
    expect(isPanelAvailable(PANEL_ID)).toBe(false);
  });

  it("unregister 后从派生表移除，19 内置恢复原状", () => {
    registerUserPanel();
    expect(isPanelId(USER_ID)).toBe(true);

    expect(unregisterPlugin(USER_ID)).toBe(true);
    expect(ROUTES[USER_ID]).toBeUndefined();
    expect(isPanelId(USER_ID)).toBe(false);
    expect(SIDEBAR_GROUPS.flatMap((g) => g.panels)).not.toContain(USER_ID);
    expect(Object.keys(ROUTES)).toEqual(EXPECTED_PANELS);
    expect(getAvailablePanelIds()).toEqual(EXPECTED_PANELS);
    expect(listPanelsByCategory("entertain")).toEqual([
      "roleplay",
      "simulate",
      "search",
      "games",
      "characters",
      "lorebook",
    ]);
  });
});
