// lib/category-shell.test.ts — 分类壳纯函数 + localStorage 容错（契约 §1 / §7）
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CATEGORY_SHELL_KEY,
  getDefaultScope,
  isPanelVisibleInTop,
  listAttachedPanels,
  listSubfeatureCandidates,
  listTopPanels,
  readCategoryShell,
  resolveEffectiveScope,
  topForPanel,
  validateScope,
  writeCategoryShell,
  type CategoryShellPersist,
  type ScopeOverrides,
} from "./category-shell";
import type { PluginScope, TopCategory } from "@/plugins/types";

type PanelSpec = { id: string; category: TopCategory; scope: PluginScope };

/** 19 面板（18 内置 + games）造数，顺序即「注册顺序」：work 13 / entertain 6 */
const ALL_PANELS: readonly PanelSpec[] = (
  [
    ["dashboard", "work"],
    ["chat", "work"],
    ["team", "work"],
    ["translate", "work"],
    ["draw", "work"],
    ["roleplay", "entertain"],
    ["simulate", "entertain"],
    ["search", "entertain"],
    ["characters", "entertain"],
    ["lorebook", "entertain"],
    ["knowledge", "work"],
    ["skills", "work"],
    ["memory", "work"],
    ["mcp", "work"],
    ["plugins", "work"],
    ["presets", "work"],
    ["models", "work"],
    ["settings", "work"],
    ["games", "entertain"],
  ] as const
).map(([id, category]) => ({
  id,
  category,
  scope: { level: "top", top: category } as PluginScope,
}));

const WORK_ORDER = [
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
const ENTERTAIN_ORDER = ["roleplay", "simulate", "search", "characters", "lorebook", "games"];

const ALL_IDS: readonly string[] = ALL_PANELS.map((p) => p.id);
const alwaysAvailable = (): boolean => true;

function withScope(
  panels: readonly PanelSpec[],
  overrides: Record<string, PluginScope>
): PanelSpec[] {
  return panels.map((p) =>
    overrides[p.id] === undefined ? p : { ...p, scope: overrides[p.id] as PluginScope }
  );
}

/** node 环境下的 localStorage 桩 */
function stubFakeStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  const fake = {
    getItem: vi.fn((key: string): string | null => {
      const v = map.get(key);
      return v === undefined ? null : v;
    }),
    setItem: vi.fn((key: string, value: string): void => {
      map.set(key, value);
    }),
    removeItem: vi.fn((key: string): void => {
      map.delete(key);
    }),
    clear: vi.fn((): void => {
      map.clear();
    }),
    key: vi.fn((): string | null => null),
    length: 0,
  };
  vi.stubGlobal("localStorage", fake);
  return { fake, map };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── 常量与 getDefaultScope ─────────────────────────────────

describe("CATEGORY_SHELL_KEY 与 getDefaultScope", () => {
  it("CATEGORY_SHELL_KEY 为 category_shell_v1", () => {
    expect(CATEGORY_SHELL_KEY).toBe("category_shell_v1");
  });

  it("缺 scope → { level: top, top: category }", () => {
    expect(getDefaultScope(undefined, "work")).toEqual({ level: "top", top: "work" });
    expect(getDefaultScope(undefined, "entertain")).toEqual({
      level: "top",
      top: "entertain",
    });
  });

  it("global 归一：丢掉多余 top / panel 字段", () => {
    const dirty = { level: "global", top: "work", panel: "chat" } as PluginScope;
    expect(getDefaultScope(dirty, "entertain")).toEqual({ level: "global" });
  });

  it("top 归一：只保留 level 与 top", () => {
    const dirty = { level: "top", top: "entertain", panel: "chat" } as PluginScope;
    expect(getDefaultScope(dirty, "work")).toEqual({ level: "top", top: "entertain" });
  });

  it("panel 归一：保留 level / top / panel", () => {
    const scope: PluginScope = { level: "panel", top: "work", panel: "chat" };
    expect(getDefaultScope(scope, "entertain")).toEqual({
      level: "panel",
      top: "work",
      panel: "chat",
    });
  });

  it("非法 manifest scope（未知 level / top 缺失 / 非法 top / panel 缺 panel / 非对象）回退默认", () => {
    expect(getDefaultScope({ level: "bad" } as unknown as PluginScope, "work")).toEqual({
      level: "top",
      top: "work",
    });
    expect(getDefaultScope({ level: "top" }, "entertain")).toEqual({
      level: "top",
      top: "entertain",
    });
    expect(
      getDefaultScope({ level: "top", top: "nope" } as unknown as PluginScope, "work")
    ).toEqual({ level: "top", top: "work" });
    expect(getDefaultScope({ level: "panel", top: "work" }, "entertain")).toEqual({
      level: "top",
      top: "entertain",
    });
    expect(getDefaultScope("bad" as unknown as PluginScope, "work")).toEqual({
      level: "top",
      top: "work",
    });
  });

  it("返回拷贝：修改结果不影响入参", () => {
    const source: PluginScope = { level: "top", top: "work" };
    const out = getDefaultScope(source, "entertain");
    out.top = "entertain";
    expect(source.top).toBe("work");
  });
});

// ── validateScope ─────────────────────────────────────────

describe("validateScope", () => {
  it("global 合法 → null", () => {
    expect(validateScope({ level: "global" }, "chat", ALL_IDS)).toBeNull();
  });

  it("level 非法 → 错误串", () => {
    const err = validateScope({ level: "weird" } as unknown as PluginScope, "chat", ALL_IDS);
    expect(typeof err).toBe("string");
    expect(err).not.toBeNull();
  });

  it("top 级缺 top / top 非法 → 错误串", () => {
    const missing = validateScope({ level: "top" }, "chat", ALL_IDS);
    expect(typeof missing).toBe("string");
    const badTop = validateScope(
      { level: "top", top: "other" } as unknown as PluginScope,
      "chat",
      ALL_IDS
    );
    expect(typeof badTop).toBe("string");
  });

  it("panel 级缺 top → 错误串", () => {
    const err = validateScope({ level: "panel", panel: "roleplay" }, "chat", ALL_IDS);
    expect(typeof err).toBe("string");
  });

  it("panel 级缺 panel / 空串 / 非字符串 → 错误串", () => {
    for (const panel of [undefined, "", 123]) {
      const scope = { level: "panel", top: "work", panel } as unknown as PluginScope;
      const err = validateScope(scope, "chat", ALL_IDS);
      expect(typeof err).toBe("string");
    }
  });

  it("panel 级指向未注册面板 → 错误串且包含面板 id", () => {
    const err = validateScope({ level: "panel", top: "work", panel: "ghost" }, "chat", ALL_IDS);
    expect(typeof err).toBe("string");
    expect(err).toContain("ghost");
  });

  it("panel 级指向自己 → 错误串", () => {
    const err = validateScope({ level: "panel", top: "work", panel: "chat" }, "chat", ALL_IDS);
    expect(typeof err).toBe("string");
  });

  it("合法 top / 合法 panel（指向别的已注册面板）→ null", () => {
    expect(validateScope({ level: "top", top: "entertain" }, "chat", ALL_IDS)).toBeNull();
    expect(
      validateScope({ level: "panel", top: "entertain", panel: "roleplay" }, "chat", ALL_IDS)
    ).toBeNull();
  });

  it("非对象输入 → 错误串（运行时防御）", () => {
    expect(typeof validateScope(null as unknown as PluginScope, "chat", ALL_IDS)).toBe("string");
    expect(typeof validateScope([] as unknown as PluginScope, "chat", ALL_IDS)).toBe("string");
  });
});

// ── resolveEffectiveScope ─────────────────────────────────

describe("resolveEffectiveScope", () => {
  it("无覆盖 → 默认 manifest scope", () => {
    expect(
      resolveEffectiveScope("chat", { level: "top", top: "work" }, "work", {}, ALL_IDS)
    ).toEqual({ level: "top", top: "work" });
  });

  it("manifest 无 scope → 按 category 默认", () => {
    expect(resolveEffectiveScope("games", undefined, "entertain", {}, ALL_IDS)).toEqual({
      level: "top",
      top: "entertain",
    });
  });

  it("合法覆盖 → 归一后的 override（优先于 manifest）", () => {
    const overrides: ScopeOverrides = {
      chat: { level: "global" } as PluginScope,
      search: {
        level: "panel",
        top: "entertain",
        panel: "roleplay",
        extra: 1,
      } as unknown as PluginScope,
    };
    expect(
      resolveEffectiveScope("chat", { level: "top", top: "work" }, "work", overrides, ALL_IDS)
    ).toEqual({ level: "global" });
    expect(
      resolveEffectiveScope(
        "search",
        { level: "top", top: "entertain" },
        "entertain",
        overrides,
        ALL_IDS
      )
    ).toEqual({ level: "panel", top: "entertain", panel: "roleplay" });
  });

  it("非法覆盖（指向未注册面板 / 指向自己 / 未知 level）回退默认", () => {
    const badPanel: ScopeOverrides = {
      chat: { level: "panel", top: "work", panel: "ghost" },
      roleplay: { level: "panel", top: "entertain", panel: "roleplay" },
      team: { level: "bogus" } as unknown as PluginScope,
    };
    expect(
      resolveEffectiveScope("chat", { level: "top", top: "work" }, "work", badPanel, ALL_IDS)
    ).toEqual({ level: "top", top: "work" });
    expect(
      resolveEffectiveScope(
        "roleplay",
        { level: "top", top: "entertain" },
        "entertain",
        badPanel,
        ALL_IDS
      )
    ).toEqual({ level: "top", top: "entertain" });
    expect(
      resolveEffectiveScope("team", { level: "top", top: "work" }, "work", badPanel, ALL_IDS)
    ).toEqual({ level: "top", top: "work" });
  });

  it("覆盖为 global → global（即使 manifest 是 top）", () => {
    expect(
      resolveEffectiveScope(
        "settings",
        { level: "top", top: "work" },
        "work",
        { settings: { level: "global" } },
        ALL_IDS
      )
    ).toEqual({ level: "global" });
  });
});

// ── 列表派生 ───────────────────────────────────────────────

describe("listTopPanels", () => {
  it("默认 scope：work 13 个 / entertain 6 个（含 games）且顺序 = 注册顺序", () => {
    expect(listTopPanels(ALL_PANELS, "work", alwaysAvailable)).toEqual(WORK_ORDER);
    expect(listTopPanels(ALL_PANELS, "entertain", alwaysAvailable)).toEqual(ENTERTAIN_ORDER);
  });

  it("global 面板两边顶层都出现；panel 级不出现", () => {
    const panels = withScope(ALL_PANELS, {
      chat: { level: "global" },
      search: { level: "global" },
      knowledge: { level: "panel", top: "work", panel: "dashboard" },
      lorebook: { level: "panel", top: "entertain", panel: "roleplay" },
    });
    const work = listTopPanels(panels, "work", alwaysAvailable);
    const entertain = listTopPanels(panels, "entertain", alwaysAvailable);

    expect(work).toContain("chat");
    expect(work).toContain("search");
    expect(work).not.toContain("knowledge");
    expect(entertain).toContain("chat");
    expect(entertain).toContain("search");
    expect(entertain).not.toContain("lorebook");
    // 顺序保持传入顺序
    expect(work).toEqual(ALL_PANELS.map((p) => p.id).filter((id) => work.includes(id)));
    expect(entertain).toEqual(ALL_PANELS.map((p) => p.id).filter((id) => entertain.includes(id)));
  });

  it("不可用面板被过滤", () => {
    const disabled = new Set(["chat", "roleplay", "games"]);
    const isAvailable = (id: string): boolean => !disabled.has(id);
    expect(listTopPanels(ALL_PANELS, "work", isAvailable)).toEqual(
      WORK_ORDER.filter((id) => !disabled.has(id))
    );
    expect(listTopPanels(ALL_PANELS, "entertain", isAvailable)).toEqual(
      ENTERTAIN_ORDER.filter((id) => !disabled.has(id))
    );
  });

  it("top 级挂到另一总功能时不在本总功能出现", () => {
    const panels = withScope(ALL_PANELS, { dashboard: { level: "top", top: "entertain" } });
    expect(listTopPanels(panels, "work", alwaysAvailable)).not.toContain("dashboard");
    expect(listTopPanels(panels, "entertain", alwaysAvailable)).toContain("dashboard");
  });
});

describe("listAttachedPanels", () => {
  it("仅匹配 level=panel && top 匹配 && panel=父面板 的可用面板，保持顺序", () => {
    const panels = withScope(ALL_PANELS, {
      translate: { level: "panel", top: "work", panel: "chat" },
      draw: { level: "panel", top: "work", panel: "chat" },
      knowledge: { level: "panel", top: "entertain", panel: "chat" },
      skills: { level: "panel", top: "work", panel: "team" },
      memory: { level: "global" },
      mcp: { level: "top", top: "work" },
    });
    expect(listAttachedPanels(panels, "chat", "work", alwaysAvailable)).toEqual([
      "translate",
      "draw",
    ]);
    expect(listAttachedPanels(panels, "team", "work", alwaysAvailable)).toEqual(["skills"]);
    expect(listAttachedPanels(panels, "chat", "entertain", alwaysAvailable)).toEqual(["knowledge"]);
    expect(listAttachedPanels(panels, "dashboard", "work", alwaysAvailable)).toEqual([]);
  });

  it("不可用的附加面板被过滤", () => {
    const panels = withScope(ALL_PANELS, {
      translate: { level: "panel", top: "work", panel: "chat" },
      draw: { level: "panel", top: "work", panel: "chat" },
    });
    expect(listAttachedPanels(panels, "chat", "work", (id) => id !== "translate")).toEqual([
      "draw",
    ]);
  });

  it("默认 scope（全 top 级）没有附加条目", () => {
    expect(listAttachedPanels(ALL_PANELS, "chat", "work", alwaysAvailable)).toEqual([]);
  });
});

describe("listSubfeatureCandidates", () => {
  it("按 manifest.category 且排除自己，保持传入顺序", () => {
    expect(listSubfeatureCandidates(ALL_PANELS, "entertain", "search")).toEqual(
      ENTERTAIN_ORDER.filter((id) => id !== "search")
    );
    expect(listSubfeatureCandidates(ALL_PANELS, "work", "dashboard")).toEqual(
      WORK_ORDER.filter((id) => id !== "dashboard")
    );
  });

  it("只看 category，不受 scope 覆盖影响", () => {
    const panels = withScope(ALL_PANELS, {
      chat: { level: "global" },
      roleplay: { level: "panel", top: "work", panel: "dashboard" },
    });
    const candidates = listSubfeatureCandidates(panels, "entertain", "games");
    expect(candidates).toContain("roleplay");
    expect(candidates).not.toContain("chat");
    expect(candidates).not.toContain("games");
    expect(candidates).toEqual(ENTERTAIN_ORDER.filter((id) => id !== "games"));
  });

  it("排除的面板不在该总功能时也不额外影响", () => {
    expect(listSubfeatureCandidates(ALL_PANELS, "work", "roleplay")).toEqual(WORK_ORDER);
  });
});

describe("topForPanel 与 isPanelVisibleInTop", () => {
  it("global → currentTop", () => {
    expect(topForPanel({ level: "global" }, "work")).toBe("work");
    expect(topForPanel({ level: "global" }, "entertain")).toBe("entertain");
  });

  it("top / panel → scope.top", () => {
    expect(topForPanel({ level: "top", top: "entertain" }, "work")).toBe("entertain");
    expect(topForPanel({ level: "panel", top: "work", panel: "chat" }, "entertain")).toBe("work");
  });

  it("scope.top 缺失或非法 → currentTop", () => {
    expect(topForPanel({ level: "top" }, "entertain")).toBe("entertain");
    expect(topForPanel({ level: "top", top: "nope" } as unknown as PluginScope, "work")).toBe(
      "work"
    );
  });

  it("isPanelVisibleInTop：global 恒真；top / panel 按 scope.top 判断", () => {
    expect(isPanelVisibleInTop({ level: "global" }, "work")).toBe(true);
    expect(isPanelVisibleInTop({ level: "global" }, "entertain")).toBe(true);
    expect(isPanelVisibleInTop({ level: "top", top: "work" }, "work")).toBe(true);
    expect(isPanelVisibleInTop({ level: "top", top: "work" }, "entertain")).toBe(false);
    expect(
      isPanelVisibleInTop({ level: "panel", top: "entertain", panel: "roleplay" }, "entertain")
    ).toBe(true);
    expect(
      isPanelVisibleInTop({ level: "panel", top: "entertain", panel: "roleplay" }, "work")
    ).toBe(false);
    expect(isPanelVisibleInTop({ level: "top" }, "work")).toBe(false);
  });
});

// ── localStorage 读写 ─────────────────────────────────────

describe("readCategoryShell / writeCategoryShell", () => {
  it("无 localStorage（node 默认）→ read {} / write 静默", () => {
    expect(typeof localStorage).toBe("undefined");
    expect(readCategoryShell()).toEqual({});
    expect(() => writeCategoryShell({ top: "work" })).not.toThrow();
  });

  it("无存储内容 / 空串 → {}", () => {
    stubFakeStorage();
    expect(readCategoryShell()).toEqual({});

    stubFakeStorage({ [CATEGORY_SHELL_KEY]: "" });
    expect(readCategoryShell()).toEqual({});
  });

  it("坏 JSON / 非对象（数组、null、字符串、数字）→ {}", () => {
    for (const raw of ["{bad json", "[]", "null", '"str"', "42"]) {
      stubFakeStorage({ [CATEGORY_SHELL_KEY]: raw });
      expect(readCategoryShell()).toEqual({});
    }
  });

  it("保留合法 top 与合法 scopes；丢弃非法 top、非法条目、非对象 scopes", () => {
    const stored: unknown = {
      top: "entertain",
      scopes: {
        chat: { level: "global", top: "work" },
        dashboard: { level: "top", top: "entertain" },
        search: { level: "panel", top: "entertain", panel: "roleplay" },
        badLevel: { level: "weird" },
        badTop: { level: "top" },
        badPanel: { level: "panel", top: "work" },
        notObject: "global",
        "": { level: "global" },
      },
    };
    stubFakeStorage({ [CATEGORY_SHELL_KEY]: JSON.stringify(stored) });
    expect(readCategoryShell()).toEqual({
      top: "entertain",
      scopes: {
        chat: { level: "global" },
        dashboard: { level: "top", top: "entertain" },
        search: { level: "panel", top: "entertain", panel: "roleplay" },
      },
    });
  });

  it("非法 top 被丢弃（但仍保留合法 scopes）", () => {
    stubFakeStorage({
      [CATEGORY_SHELL_KEY]: JSON.stringify({
        top: "nope",
        scopes: { chat: { level: "global" } },
      }),
    });
    expect(readCategoryShell()).toEqual({ scopes: { chat: { level: "global" } } });
  });

  it("scopes 非对象被丢弃（仍保留合法 top）", () => {
    for (const scopes of [null, "x", [], 3]) {
      stubFakeStorage({
        [CATEGORY_SHELL_KEY]: JSON.stringify({ top: "work", scopes }),
      });
      expect(readCategoryShell()).toEqual({ top: "work" });
    }
  });

  it("read 只做结构校验：panel 级指向未知面板仍保留（交上层 resolve 回退）", () => {
    stubFakeStorage({
      [CATEGORY_SHELL_KEY]: JSON.stringify({
        scopes: { chat: { level: "panel", top: "work", panel: "ghost-panel" } },
      }),
    });
    expect(readCategoryShell()).toEqual({
      scopes: { chat: { level: "panel", top: "work", panel: "ghost-panel" } },
    });
  });

  it("getItem 抛错 → {}（不抛）", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => {
        throw new Error("denied");
      }),
    });
    expect(readCategoryShell()).toEqual({});
  });

  it("write 写 JSON 到 CATEGORY_SHELL_KEY，read 可往返", () => {
    const { fake, map } = stubFakeStorage();
    const data: CategoryShellPersist = {
      top: "entertain",
      scopes: { chat: { level: "global" } },
    };
    writeCategoryShell(data);
    expect(fake.setItem).toHaveBeenCalledWith(CATEGORY_SHELL_KEY, JSON.stringify(data));
    expect(map.get(CATEGORY_SHELL_KEY)).toBe(JSON.stringify(data));
    expect(readCategoryShell()).toEqual(data);
  });

  it("setItem 抛错 → write 静默不抛", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw new Error("quota");
      }),
    });
    expect(() => writeCategoryShell({ top: "work", scopes: {} })).not.toThrow();
  });
});
