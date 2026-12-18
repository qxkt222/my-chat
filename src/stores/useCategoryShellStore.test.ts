// @vitest-environment jsdom
// stores/useCategoryShellStore.test.ts — 分类壳 store（契约 §2 / §7）
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CATEGORY_SHELL_KEY, type ScopeOverrides } from "@/lib/category-shell";
import type { PluginScope, TopCategory } from "@/plugins/types";
import { useNavStore } from "@/router/useNavStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { __resetCategoryShellForTests, useCategoryShellStore } from "./useCategoryShellStore";

const KEY = CATEGORY_SHELL_KEY;

function seedPersisted(top: TopCategory, scopes: ScopeOverrides = {}): void {
  localStorage.setItem(KEY, JSON.stringify({ top, scopes }));
}

function stored(): { top?: TopCategory; scopes?: ScopeOverrides } | null {
  const raw = localStorage.getItem(KEY);
  if (raw === null) return null;
  return JSON.parse(raw) as { top?: TopCategory; scopes?: ScopeOverrides };
}

function seedLoaded(top: TopCategory = "work", scopes: ScopeOverrides = {}): void {
  seedPersisted(top, scopes);
  useCategoryShellStore.getState().init();
}

beforeEach(async () => {
  // 先让上一用例 navigate 留下的异步 hashchange 落地，再彻底复位。
  await new Promise((resolve) => setTimeout(resolve, 0));
  window.localStorage.clear();
  window.history.replaceState(null, "", "#/dashboard");
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  useNavStore.setState({ panel: "dashboard", params: {} });
  __resetCategoryShellForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  __resetCategoryShellForTests();
});

// ── 初始状态 / init ───────────────────────────────────────

describe("初始状态与 getEffectiveScope", () => {
  it("初始状态：top=work、overrides={}、loaded=false；默认有效 scope 来自 manifest", () => {
    const s = useCategoryShellStore.getState();
    expect(s.top).toBe("work");
    expect(s.overrides).toEqual({});
    expect(s.loaded).toBe(false);
    expect(s.getEffectiveScope("dashboard")).toEqual({ level: "top", top: "work" });
    expect(s.getEffectiveScope("roleplay")).toEqual({ level: "top", top: "entertain" });
  });

  it("getEffectiveScope 采用合法 override；非法 override 回退 manifest 默认", () => {
    useCategoryShellStore.setState({
      overrides: {
        chat: { level: "global" },
        search: { level: "panel", top: "entertain", panel: "roleplay" },
        team: { level: "panel", top: "work", panel: "ghost" },
        draw: { level: "panel", top: "work", panel: "draw" },
      },
    });
    const s = useCategoryShellStore.getState();
    expect(s.getEffectiveScope("chat")).toEqual({ level: "global" });
    expect(s.getEffectiveScope("search")).toEqual({
      level: "panel",
      top: "entertain",
      panel: "roleplay",
    });
    expect(s.getEffectiveScope("team")).toEqual({ level: "top", top: "work" });
    expect(s.getEffectiveScope("draw")).toEqual({ level: "top", top: "work" });
  });

  it("未知面板 id 的 getEffectiveScope 不抛：回退默认结构", () => {
    expect(useCategoryShellStore.getState().getEffectiveScope("ghost")).toEqual({
      level: "top",
      top: "work",
    });
  });
});

describe("init", () => {
  it("空存储：loaded=true、top 取当前 nav.panel 所属总功能（dashboard → work）", () => {
    useCategoryShellStore.getState().init();
    const s = useCategoryShellStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.top).toBe("work");
    expect(s.overrides).toEqual({});
  });

  it("空存储且当前 panel 为娱乐面板 → top=entertain", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    useCategoryShellStore.getState().init();
    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(useCategoryShellStore.getState().loaded).toBe(true);
  });

  it("恢复 localStorage 里的 top 与 overrides（当前面板在 stored.top 下可见时沿用 stored.top）", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    seedPersisted("entertain", { chat: { level: "global" } });
    useCategoryShellStore.getState().init();
    const s = useCategoryShellStore.getState();
    expect(s.top).toBe("entertain");
    expect(s.overrides).toEqual({ chat: { level: "global" } });
    expect(s.loaded).toBe(true);
  });

  it("P3-16：stored.top=entertain 但当前 nav.panel=chat（工作面板）→ top=work", () => {
    useNavStore.setState({ panel: "chat", params: {} });
    seedPersisted("entertain", {});
    useCategoryShellStore.getState().init();
    expect(useCategoryShellStore.getState().top).toBe("work");
  });

  it("P3-16：stored.top=entertain 且当前 nav.panel=roleplay（娱乐面板）→ top=entertain", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    seedPersisted("entertain", {});
    useCategoryShellStore.getState().init();
    expect(useCategoryShellStore.getState().top).toBe("entertain");
  });

  it("P3-16：当前面板是全通用（global）→ 沿用 stored.top；无 stored.top 时回退 work", () => {
    useNavStore.setState({ panel: "dashboard", params: {} });
    seedPersisted("entertain", { dashboard: { level: "global" } });
    useCategoryShellStore.getState().init();
    expect(useCategoryShellStore.getState().top).toBe("entertain");

    __resetCategoryShellForTests();
    useNavStore.setState({ panel: "dashboard", params: {} });
    localStorage.setItem(KEY, JSON.stringify({ scopes: { dashboard: { level: "global" } } }));
    useCategoryShellStore.getState().init();
    expect(useCategoryShellStore.getState().top).toBe("work");
  });

  it("无 stored.top 时按 overrides 解析当前 panel 的总功能", () => {
    // dashboard 默认 work；覆盖为 entertain 后 init 应落到 entertain
    localStorage.setItem(
      KEY,
      JSON.stringify({
        scopes: { dashboard: { level: "panel", top: "entertain", panel: "roleplay" } },
      })
    );
    useCategoryShellStore.getState().init();
    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(useCategoryShellStore.getState().overrides).toEqual({
      dashboard: { level: "panel", top: "entertain", panel: "roleplay" },
    });
  });

  it("幂等：重复调用安全，重新读 localStorage 得到一致状态", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    seedPersisted("entertain", { search: { level: "global" } });
    useCategoryShellStore.getState().init();
    useCategoryShellStore.getState().init();
    const s = useCategoryShellStore.getState();
    expect(s.top).toBe("entertain");
    expect(s.overrides).toEqual({ search: { level: "global" } });
    expect(s.loaded).toBe(true);
    expect(stored()).toEqual({ top: "entertain", scopes: { search: { level: "global" } } });
  });
});

// ── setTop ────────────────────────────────────────────────

describe("setTop", () => {
  it("切总功能并写 localStorage（保留 overrides）", () => {
    seedPersisted("work", { chat: { level: "global" } });
    useNavStore.setState({ panel: "translate", params: {} });
    useCategoryShellStore.getState().init();
    expect(useCategoryShellStore.getState().top).toBe("work");

    // translate 在当前 top(work) 可见，切到 entertain 后不可见 → 会导航到 roleplay
    useCategoryShellStore.getState().setTop("entertain");

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(stored()).toEqual({ top: "entertain", scopes: { chat: { level: "global" } } });
  });

  it("当前 panel 在新总功能不可见 → 导航到该总功能第一个可用顶层面板", () => {
    seedLoaded("work");
    expect(useNavStore.getState().panel).toBe("dashboard");

    useCategoryShellStore.getState().setTop("entertain");

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(useNavStore.getState().panel).toBe("roleplay");
    expect(stored()?.top).toBe("entertain");
  });

  it("第一个顶层面板被停用时跳到下一个可用面板", () => {
    seedLoaded("work");
    usePluginRuntimeStore.setState({ enabled: { roleplay: false } });

    useCategoryShellStore.getState().setTop("entertain");

    expect(useNavStore.getState().panel).toBe("simulate");
    expect(useCategoryShellStore.getState().top).toBe("entertain");
  });

  it("当前 panel 为全通用覆盖 → 在新总功能仍可见，不导航", () => {
    seedPersisted("work", { dashboard: { level: "global" } });
    useCategoryShellStore.getState().init();
    expect(useNavStore.getState().panel).toBe("dashboard");

    useCategoryShellStore.getState().setTop("entertain");

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(useNavStore.getState().panel).toBe("dashboard");
  });

  it("当前 panel 本就属于新总功能 → 不导航", () => {
    seedPersisted("entertain");
    useNavStore.setState({ panel: "roleplay", params: {} });
    useCategoryShellStore.getState().init();
    expect(useCategoryShellStore.getState().top).toBe("entertain");

    useCategoryShellStore.getState().setTop("entertain");

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(useNavStore.getState().panel).toBe("roleplay");
  });

  it("新总功能没有任何可用面板 → 只切 top，不导航", () => {
    seedLoaded("work");
    usePluginRuntimeStore.setState({
      enabled: {
        roleplay: false,
        simulate: false,
        search: false,
        games: false,
        characters: false,
        lorebook: false,
      },
    });

    useCategoryShellStore.getState().setTop("entertain");

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(useNavStore.getState().panel).toBe("dashboard");
    expect(stored()?.top).toBe("entertain");
  });
});

// ── setScope / resetScope ─────────────────────────────────

describe("setScope", () => {
  it("校验失败（指向自己 / 未知面板 / top 缺失 / 未知 level）→ 不写 state、不写 localStorage、不改 top", () => {
    seedLoaded("work");
    const bad: PluginScope[] = [
      { level: "panel", top: "work", panel: "chat" },
      { level: "panel", top: "work", panel: "ghost" },
      { level: "top" },
      { level: "weird" } as unknown as PluginScope,
    ];
    for (const scope of bad) {
      expect(useCategoryShellStore.getState().setScope("chat", scope)).toBe(false);
    }
    expect(useCategoryShellStore.getState().overrides).toEqual({});
    expect(useCategoryShellStore.getState().top).toBe("work");
    // init 读过空存储后不会再写；setScope 全部被拒 → 存储里仍是 seed 的原值
    expect(stored()).toEqual({ top: "work", scopes: {} });
  });

  it("合法 global：归一后写入 overrides + 持久化，top 保持当前值", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    seedLoaded("entertain");

    const ok = useCategoryShellStore
      .getState()
      .setScope("chat", { level: "global", top: "work", panel: "x" } as PluginScope);
    expect(ok).toBe(true);

    expect(useCategoryShellStore.getState().overrides).toEqual({
      chat: { level: "global" },
    });
    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(stored()).toEqual({
      top: "entertain",
      scopes: { chat: { level: "global" } },
    });
  });

  it("合法 top 级：写入 overrides 并把 top 同步到新 scope 的总功能", () => {
    seedLoaded("work");

    useCategoryShellStore.getState().setScope("chat", { level: "top", top: "entertain" });

    expect(useCategoryShellStore.getState().overrides).toEqual({
      chat: { level: "top", top: "entertain" },
    });
    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(stored()).toEqual({
      top: "entertain",
      scopes: { chat: { level: "top", top: "entertain" } },
    });
  });

  it("合法 panel 级：写入 overrides 并把 top 同步到 scope.top", () => {
    seedLoaded("work");

    useCategoryShellStore
      .getState()
      .setScope("search", { level: "panel", top: "entertain", panel: "roleplay" });

    expect(useCategoryShellStore.getState().overrides).toEqual({
      search: { level: "panel", top: "entertain", panel: "roleplay" },
    });
    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(stored()).toEqual({
      top: "entertain",
      scopes: { search: { level: "panel", top: "entertain", panel: "roleplay" } },
    });
  });

  it("多次 setScope 累加覆盖，互不丢失", () => {
    seedLoaded("work");
    useCategoryShellStore.getState().setScope("chat", { level: "global" });
    useCategoryShellStore.getState().setScope("team", { level: "global" });

    expect(useCategoryShellStore.getState().overrides).toEqual({
      chat: { level: "global" },
      team: { level: "global" },
    });
    expect(useCategoryShellStore.getState().top).toBe("work");
    expect(stored()).toEqual({
      top: "work",
      scopes: { chat: { level: "global" }, team: { level: "global" } },
    });
  });

  it("P3-12：setScope 校验失败返回 false、成功返回 true；resetScope 返回 true", () => {
    seedLoaded("work");
    expect(
      useCategoryShellStore
        .getState()
        .setScope("chat", { level: "panel", top: "work", panel: "chat" })
    ).toBe(false);
    expect(useCategoryShellStore.getState().setScope("chat", { level: "global" })).toBe(true);
    expect(useCategoryShellStore.getState().resetScope("chat")).toBe(true);
  });
});

describe("resetScope", () => {
  it("删 override、恢复默认 scope，并把 top 同步到默认 scope 的总功能", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    seedLoaded("entertain", { chat: { level: "global" } });
    expect(useCategoryShellStore.getState().top).toBe("entertain");

    useCategoryShellStore.getState().resetScope("chat");

    expect(useCategoryShellStore.getState().overrides).toEqual({});
    expect(useCategoryShellStore.getState().top).toBe("work");
    expect(stored()).toEqual({ top: "work", scopes: {} });
  });

  it("无 override 时也按默认 scope 同步 top（chat 默认 work）", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    seedLoaded("entertain");
    useCategoryShellStore.getState().resetScope("chat");
    expect(useCategoryShellStore.getState().top).toBe("work");
    expect(useCategoryShellStore.getState().overrides).toEqual({});
  });

  it("默认 scope 仍在当前 top 时保持 top；删一条不影响其它 override", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    seedLoaded("entertain", {
      chat: { level: "global" },
      search: { level: "top", top: "work" },
      draw: { level: "top", top: "work" },
    });

    // search 默认 scope 是 { level: "top", top: "entertain" } → 删 override 后 top 仍是 entertain
    useCategoryShellStore.getState().resetScope("search");

    expect(useCategoryShellStore.getState().overrides).toEqual({
      chat: { level: "global" },
      draw: { level: "top", top: "work" },
    });
    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(stored()).toEqual({
      top: "entertain",
      scopes: { chat: { level: "global" }, draw: { level: "top", top: "work" } },
    });
  });
});

// ── useNavStore 订阅联动 ───────────────────────────────────

describe("useNavStore 订阅联动", () => {
  it("init 后 navigate 到娱乐面板自动切 top 并持久化", () => {
    seedLoaded("work");
    expect(useCategoryShellStore.getState().top).toBe("work");

    useNavStore.getState().navigate("roleplay");

    expect(useNavStore.getState().panel).toBe("roleplay");
    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(stored()).toEqual({ top: "entertain", scopes: {} });
  });

  it("导航到 global 覆盖面板保持当前 top", () => {
    seedPersisted("entertain", { dashboard: { level: "global" } });
    useNavStore.setState({ panel: "roleplay", params: {} });
    useCategoryShellStore.getState().init();
    expect(useCategoryShellStore.getState().top).toBe("entertain");

    useNavStore.getState().navigate("dashboard");

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(stored()?.top).toBe("entertain");
  });

  it("直接 setState 改 panel（深链 / 命令面板路径）也会切 top 并持久化", () => {
    seedLoaded("work");

    useNavStore.setState({ panel: "search", params: {} });

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(stored()).toEqual({ top: "entertain", scopes: {} });
  });

  it("navigate 切 top 时保留已有 overrides", () => {
    seedLoaded("work", { chat: { level: "global" } });

    useNavStore.getState().navigate("roleplay");

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(useCategoryShellStore.getState().overrides).toEqual({
      chat: { level: "global" },
    });
    expect(stored()).toEqual({ top: "entertain", scopes: { chat: { level: "global" } } });
  });

  it("loaded=false 时 navigate 不改 top、不写存储", () => {
    expect(useCategoryShellStore.getState().loaded).toBe(false);

    useNavStore.setState({ panel: "roleplay", params: {} });

    expect(useCategoryShellStore.getState().top).toBe("work");
    expect(useCategoryShellStore.getState().loaded).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("面板属于当前 top 时导航不改 top，也不重复写 localStorage", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    seedLoaded("entertain");
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    useNavStore.setState({ panel: "simulate", params: {} });

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    const writesToKey = setItem.mock.calls.filter(([key]) => key === KEY);
    expect(writesToKey).toHaveLength(0);
    setItem.mockRestore();
  });
});

// ── 测试钩子 ──────────────────────────────────────────────

describe("__resetCategoryShellForTests", () => {
  it("清 localStorage 的 CATEGORY_SHELL_KEY 并复原状态", () => {
    seedLoaded("entertain", { chat: { level: "global" } });
    localStorage.setItem("other_key", "keep");
    expect(useCategoryShellStore.getState().loaded).toBe(true);

    __resetCategoryShellForTests();

    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem("other_key")).toBe("keep");
    const s = useCategoryShellStore.getState();
    expect(s.top).toBe("work");
    expect(s.overrides).toEqual({});
    expect(s.loaded).toBe(false);
  });
});
