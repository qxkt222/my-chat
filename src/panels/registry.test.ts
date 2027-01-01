// src/panels/registry.test.ts — 面板契约测试（registry 状态机 / 内置清单 27+8 / 分组 / 回退）。
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PANEL_ID,
  EXPECTED_BUILTIN_PANEL_COUNT,
  buildSidebarGroups,
  countPanelsInSpace,
  createPanelRegistry,
  defaultRegistry,
  isPanelAvailable,
  registerBuiltinPanels,
  resolveFallbackPanel,
  toPanelError,
  validatePanelDef,
} from "./registry";
import { BUILTIN_PANEL_IDS, PANEL_LOADERS } from "./loaders";
import builtinPanels from "./builtin.panels.json";
import {
  GROUP_IDS,
  PANEL_STATUS_TRANSITIONS,
  canTransitionPanelStatus,
  type PanelDefV3,
  type PanelModule,
  type PanelProps,
} from "./types";

const NEW_EIGHT = ["notes", "todo", "code", "rss", "music", "video", "gallery", "companion"];
const OLD_NINETEEN = [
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
  "roleplay",
  "simulate",
  "search",
  "games",
  "characters",
  "lorebook",
];

function testDef(patch: Partial<PanelDefV3> & { id: string }): PanelDefV3 {
  return {
    schemaVersion: 3,
    name: patch.id,
    version: "0.6.0",
    space: "work",
    scope: { level: "top", top: "work" },
    group: "tools",
    ...patch,
  };
}

function stubModule(): PanelModule {
  const Component = (_props: PanelProps) => null;
  return { default: Component };
}

describe("builtin.panels.json（FC-01）", () => {
  const defs = builtinPanels as unknown as PanelDefV3[];

  it("恰好 27 条且每条 schemaVersion=3 / version=0.6.0 / source=builtin", () => {
    expect(defs).toHaveLength(EXPECTED_BUILTIN_PANEL_COUNT);
    for (const def of defs) {
      expect(def.schemaVersion).toBe(3);
      expect(def.version).toBe("0.6.0");
      expect(def.source).toBe("builtin");
    }
  });

  it("旧 19 id 冻结 + 新 8 保留字全在，且 27 个 id 唯一", () => {
    const ids = defs.map((d) => d.id);
    expect(new Set(ids).size).toBe(27);
    for (const id of [...OLD_NINETEEN, ...NEW_EIGHT]) expect(ids).toContain(id);
    expect([...ids].sort()).toEqual([...BUILTIN_PANEL_IDS].sort());
  });

  it("loaders 键集合 = 清单 id 集合（全等），每个 loader 是函数", () => {
    expect(Object.keys(PANEL_LOADERS)).toHaveLength(27);
    expect(Object.keys(PANEL_LOADERS).sort()).toEqual(defs.map((d) => d.id).sort());
    for (const loader of Object.values(PANEL_LOADERS)) expect(typeof loader).toBe("function");
  });

  it("8 个分组 id 固定，且清单只用这 8 组", () => {
    expect(GROUP_IDS).toEqual([
      "overview",
      "work",
      "productivity",
      "create",
      "play",
      "resource",
      "tools",
      "system",
    ]);
    for (const def of defs) expect(GROUP_IDS).toContain(def.group);
  });

  it("旧 19 的 space/group/快捷键与 0.5.0 一致；新 8 组落在 productivity/play", () => {
    const byId = new Map(defs.map((d) => [d.id, d]));
    const oldSpace: Record<string, string> = {
      dashboard: "work",
      chat: "work",
      team: "work",
      translate: "work",
      draw: "work",
      knowledge: "work",
      skills: "work",
      memory: "work",
      mcp: "work",
      plugins: "work",
      presets: "work",
      models: "work",
      settings: "work",
      roleplay: "entertain",
      simulate: "entertain",
      search: "entertain",
      games: "entertain",
      characters: "entertain",
      lorebook: "entertain",
    };
    for (const [id, space] of Object.entries(oldSpace)) expect(byId.get(id)?.space).toBe(space);
    for (const id of ["notes", "todo", "code", "rss"])
      expect(byId.get(id)?.group).toBe("productivity");
    for (const id of ["music", "video", "gallery", "companion"])
      expect(byId.get(id)?.group).toBe("play");
  });

  it("快捷键唯一且只属于旧 8 条冻结组合", () => {
    const shortcuts = defs.filter((d) => d.shortcut !== undefined).map((d) => d.shortcut);
    expect(shortcuts).toEqual([
      "Ctrl+1",
      "Ctrl+2",
      "Ctrl+3",
      "Ctrl+4",
      "Ctrl+7",
      "Ctrl+,",
      "Ctrl+5",
      "Ctrl+6",
    ]);
    expect(new Set(shortcuts).size).toBe(shortcuts.length);
    const byId = new Map(defs.map((d) => [d.id, d]));
    expect(byId.get("chat")?.shortcut).toBe("Ctrl+1");
    expect(byId.get("team")?.shortcut).toBe("Ctrl+2");
    expect(byId.get("translate")?.shortcut).toBe("Ctrl+3");
    expect(byId.get("draw")?.shortcut).toBe("Ctrl+4");
    expect(byId.get("roleplay")?.shortcut).toBe("Ctrl+5");
    expect(byId.get("simulate")?.shortcut).toBe("Ctrl+6");
    expect(byId.get("models")?.shortcut).toBe("Ctrl+7");
    expect(byId.get("settings")?.shortcut).toBe("Ctrl+,");
    // 新 8 面板默认不占全局键（FC-14）
    for (const id of NEW_EIGHT) expect(byId.get(id)?.shortcut).toBeUndefined();
  });

  it("settings 不可停用（防自锁）；games 为独立窗口；全部内置=builtin 能力", () => {
    const byId = new Map(defs.map((d) => [d.id, d]));
    expect(byId.get("settings")?.disableable).toBe(false);
    expect(byId.get("games")?.window?.mode).toBe("standalone");
    for (const def of defs) {
      expect(def.capabilities).toContain("builtin");
      expect(def.disableable).toBe(def.id !== "settings");
      expect(def.scope).toEqual({ level: "top", top: def.space });
      expect(def.window?.mode).toBe(def.id === "games" ? "standalone" : "main");
    }
  });

  it("defaultRegistry 已注册 27 条并进入 idle；工作 17 / 娱乐 10", () => {
    expect(defaultRegistry.list({ includeDisabled: true })).toHaveLength(27);
    expect(countPanelsInSpace(defaultRegistry, "work")).toBe(17);
    expect(countPanelsInSpace(defaultRegistry, "entertain")).toBe(10);
    expect(defaultRegistry.get("chat")?.status).toBe("idle");
    expect(defaultRegistry.get("dashboard")?.loader).toBe(PANEL_LOADERS.dashboard);
  });

  it("用户面板不可占用内置 id（register 重复即抛）", () => {
    const reg = createPanelRegistry();
    registerBuiltinPanels(reg);
    expect(() => reg.register(testDef({ id: "chat" }))).toThrow(/already registered/);
  });
});

describe("PanelRegistry 状态机（FC-02）", () => {
  it("registered → idle → loading → active → pending-restart；非法转移被拒绝", () => {
    const reg = createPanelRegistry();
    const dispose = reg.register(testDef({ id: "demo", source: "builtin" }), stubModule());
    expect(reg.get("demo")?.status).toBe("registered");

    reg.setStatus("demo", "idle");
    expect(reg.get("demo")?.status).toBe("idle");
    // idle → active 非法（必须经 loading）
    reg.setStatus("demo", "active");
    expect(reg.get("demo")?.status).toBe("idle");

    reg.setStatus("demo", "loading");
    reg.setStatus("demo", "active");
    expect(reg.get("demo")?.status).toBe("active");

    reg.setStatus("demo", "pending-restart");
    expect(reg.get("demo")?.status).toBe("pending-restart");
    expect(isPanelAvailable(reg, "demo")).toBe(false);

    reg.setStatus("demo", "loading");
    reg.setStatus("demo", "active");
    expect(isPanelAvailable(reg, "demo")).toBe(true);

    dispose();
    expect(reg.get("demo")).toBeUndefined();
  });

  it("loading → failed（带 detail）→ failed → loading（重试）→ active", () => {
    const reg = createPanelRegistry();
    reg.register(testDef({ id: "pp" }), stubModule());
    reg.setStatus("pp", "idle");
    reg.setStatus("pp", "loading");
    reg.setStatus("pp", "failed", { code: "PANEL_LOAD_FAILED", message: "chunk missing" });
    expect(reg.get("pp")?.status).toBe("failed");
    expect(reg.get("pp")?.detail?.code).toBe("PANEL_LOAD_FAILED");
    expect(isPanelAvailable(reg, "pp")).toBe(false);

    reg.setStatus("pp", "loading");
    expect(reg.get("pp")?.status).toBe("loading");
    expect(reg.get("pp")?.detail).toBeUndefined();
    reg.setStatus("pp", "active");
    expect(reg.get("pp")?.status).toBe("active");
  });

  it("disabled 面板从 list 隐藏（includeDisabled 时才列出）且不可用；可重新启用回 idle", () => {
    const reg = createPanelRegistry();
    reg.register(testDef({ id: "xx", group: "play", space: "entertain" }), stubModule());
    reg.setStatus("xx", "idle");
    reg.setStatus("xx", "disabled");
    expect(reg.list()).toHaveLength(0);
    expect(reg.list({ includeDisabled: true })).toHaveLength(1);
    expect(isPanelAvailable(reg, "xx")).toBe(false);
    expect(isPanelAvailable(reg, "xx", { xx: false })).toBe(false);
    reg.setStatus("xx", "idle");
    expect(isPanelAvailable(reg, "xx")).toBe(true);
    // 显式 enabled=false 覆盖状态
    expect(isPanelAvailable(reg, "xx", { xx: false })).toBe(false);
  });

  it("转移表覆盖全部 7 个状态，且未注册 id 的 setStatus 为 no-op", () => {
    for (const status of [
      "registered",
      "idle",
      "loading",
      "active",
      "failed",
      "disabled",
      "pending-restart",
    ] as const) {
      expect(PANEL_STATUS_TRANSITIONS[status]).toContain(status);
      expect(canTransitionPanelStatus(status, status)).toBe(true);
    }
    const reg = createPanelRegistry();
    expect(() => {
      reg.setStatus("nope", "active");
    }).not.toThrow();
  });

  it("register/update/remove 触发 subscribe 且 version 递增", () => {
    const reg = createPanelRegistry();
    const seen: number[] = [];
    const off = reg.subscribe(() => {
      seen.push(reg.version());
    });
    const dispose = reg.register(testDef({ id: "aa", order: 10 }), stubModule());
    reg.update("aa", { order: 5, name: "A2" });
    expect(reg.get("aa")?.def.order).toBe(5);
    expect(reg.get("aa")?.def.name).toBe("A2");
    expect(reg.get("aa")?.def.id).toBe("aa");
    dispose();
    off();
    expect(seen.length).toBe(3);
    expect(seen[2]).toBeGreaterThan(seen[0] ?? 0);
  });

  it("list 按组顺序 → order → 注册顺序排序，并支持 space/group 过滤", () => {
    const reg = createPanelRegistry();
    reg.register(testDef({ id: "tools-b", group: "tools", order: 20 }), stubModule());
    reg.register(testDef({ id: "tools-a", group: "tools", order: 10 }), stubModule());
    reg.register(testDef({ id: "overview-a", group: "overview", order: 99 }), stubModule());
    reg.register(
      testDef({
        id: "play-a",
        group: "play",
        space: "entertain",
        scope: { level: "top", top: "entertain" },
      }),
      stubModule()
    );
    expect(reg.list().map((r) => r.def.id)).toEqual(["overview-a", "play-a", "tools-a", "tools-b"]);
    expect(reg.list({ space: "entertain" }).map((r) => r.def.id)).toEqual(["play-a"]);
    expect(reg.list({ group: "tools" }).map((r) => r.def.id)).toEqual(["tools-a", "tools-b"]);
  });

  it("validatePanelDef 拒绝非法 id / schemaVersion / space / group / shortcut", () => {
    expect(validatePanelDef(testDef({ id: "Bad_ID" })).ok).toBe(false);
    expect(validatePanelDef({ ...testDef({ id: "ok" }), schemaVersion: 2 }).ok).toBe(false);
    expect(validatePanelDef({ ...testDef({ id: "ok" }), space: "other" }).ok).toBe(false);
    expect(validatePanelDef({ ...testDef({ id: "ok" }), group: "misc" }).ok).toBe(false);
    expect(validatePanelDef({ ...testDef({ id: "ok" }), shortcut: "K" }).ok).toBe(false);
    expect(validatePanelDef(testDef({ id: "ok" })).ok).toBe(true);
  });

  it("toPanelError 规格化 Error 与未知值", () => {
    const fromError = toPanelError(new Error("boom"), "PANEL_RENDER_ERROR");
    expect(fromError.code).toBe("PANEL_RENDER_ERROR");
    expect(fromError.message).toBe("boom");
    expect(fromError.stack).toContain("boom");
    expect(toPanelError("plain")).toEqual({ code: "PANEL_RUNTIME_ERROR", message: "plain" });
  });
});

describe("侧栏分组与回退（路由别名/回退 dashboard）", () => {
  it("工作空间 = 6 个非空组（17 面板，含空组不渲染）；娱乐空间 = 3 组（10 面板）", () => {
    const work = buildSidebarGroups(defaultRegistry, "work");
    expect(work.map((g) => g.group)).toEqual([
      "overview",
      "work",
      "productivity",
      "resource",
      "tools",
      "system",
    ]);
    expect(work.reduce((n, g) => n + g.panels.length, 0)).toBe(17);
    const entertain = buildSidebarGroups(defaultRegistry, "entertain");
    expect(entertain.map((g) => g.group)).toEqual(["create", "play", "resource"]);
    expect(entertain.reduce((n, g) => n + g.panels.length, 0)).toBe(10);
  });

  it("dashboard 可用 → 回退 dashboard；dashboard 不可用 → 第一个可用面板", () => {
    const reg = createPanelRegistry();
    reg.register(testDef({ id: "chat", group: "work", order: 10 }), stubModule());
    reg.register(testDef({ id: "team", group: "work", order: 20 }), stubModule());
    for (const id of ["chat", "team"]) reg.setStatus(id, "idle");
    expect(resolveFallbackPanel(reg)).toBe("chat");
    reg.setStatus("team", "idle");
    const reg2 = createPanelRegistry();
    reg2.register(testDef({ id: "dashboard", group: "overview" }), stubModule());
    reg2.register(testDef({ id: "chat", group: "work" }), stubModule());
    reg2.setStatus("dashboard", "idle");
    reg2.setStatus("chat", "idle");
    expect(resolveFallbackPanel(reg2)).toBe("dashboard");
    reg2.setStatus("dashboard", "disabled");
    expect(resolveFallbackPanel(reg2)).toBe("chat");
    expect(DEFAULT_PANEL_ID).toBe("dashboard");
  });

  it("默认注册表里 dashboard 是回退落点；disabled 组内面板不出现在侧栏", () => {
    const reg = createPanelRegistry();
    registerBuiltinPanels(reg);
    expect(resolveFallbackPanel(reg)).toBe("dashboard");
    reg.setStatus("notes", "disabled");
    const productivity = buildSidebarGroups(reg, "work").find((g) => g.group === "productivity");
    expect(productivity?.panels.map((p) => p.def.id)).toEqual(["todo", "code", "rss"]);
  });
});
