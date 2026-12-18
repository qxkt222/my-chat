// plugins/manifest.test.ts — manifest v2 校验规则（契约 §1 末尾）
import { describe, it, expect } from "vitest";
import { validatePluginManifest, PLUGIN_ID_RE } from "./manifest";

function valid(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 2,
    id: "chat",
    name: "Chat",
    version: "1.0.0",
    category: "work",
    ...over,
  };
}

function errorsOf(raw: unknown, opts?: Parameters<typeof validatePluginManifest>[1]): string[] {
  const res = validatePluginManifest(raw, opts);
  expect(res.ok).toBe(false);
  return res.ok ? [] : res.errors;
}

describe("validatePluginManifest — 基础结构", () => {
  it("合法最小 manifest 通过，scope 缺省为 top + category", () => {
    const res = validatePluginManifest(valid());
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.manifest).toEqual({
        schemaVersion: 2,
        id: "chat",
        name: "Chat",
        version: "1.0.0",
        category: "work",
        scope: { level: "top", top: "work" },
      });
    }
  });

  it("非法顶层输入返回错误而非抛异常", () => {
    for (const bad of [null, undefined, "x", 42, [], true]) {
      const res = validatePluginManifest(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.errors.length).toBeGreaterThan(0);
    }
  });

  it("schemaVersion 必须为 2", () => {
    expect(errorsOf(valid({ schemaVersion: 1 })).join()).toContain("schemaVersion");
    expect(errorsOf(valid({ schemaVersion: "2" })).join()).toContain("schemaVersion");
    const missing = valid();
    delete missing["schemaVersion"];
    expect(errorsOf(missing).join()).toContain("schemaVersion");
  });

  it("描述/作者/图标等可选字段类型与长度", () => {
    const longDesc = {
      description: "a".repeat(501),
      author: "a".repeat(101),
      icon: 123,
    };
    const errs = errorsOf(valid(longDesc));
    expect(errs.some((e) => e.includes("description"))).toBe(true);
    expect(errs.some((e) => e.includes("author"))).toBe(true);
    expect(errs.some((e) => e.includes("icon"))).toBe(true);

    const ok = validatePluginManifest(
      valid({ description: "ok", author: "me", icon: "MessageSquare", permissions: ["net"] })
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.manifest.icon).toBe("MessageSquare");
      expect(ok.manifest.permissions).toEqual(["net"]);
    }
  });

  it("permissions 必须是字符串数组", () => {
    expect(errorsOf(valid({ permissions: "net" })).join()).toContain("permissions");
    expect(errorsOf(valid({ permissions: [1] })).join()).toContain("permissions");
  });
});

describe("validatePluginManifest — 必填与长度", () => {
  it("id/name/version 缺失或为空", () => {
    for (const field of ["id", "name", "version"]) {
      const raw = valid();
      delete raw[field];
      expect(errorsOf(raw).some((e) => e.includes(field))).toBe(true);
      expect(errorsOf(valid({ [field]: "" })).some((e) => e.includes(field))).toBe(true);
      expect(errorsOf(valid({ [field]: 5 })).some((e) => e.includes(field))).toBe(true);
    }
  });

  it("name ≤80、version ≤32", () => {
    expect(validatePluginManifest(valid({ name: "n".repeat(80) })).ok).toBe(true);
    expect(errorsOf(valid({ name: "n".repeat(81) })).join()).toContain("name");
    expect(validatePluginManifest(valid({ version: "v".repeat(32) })).ok).toBe(true);
    expect(errorsOf(valid({ version: "v".repeat(33) })).join()).toContain("version");
  });

  it("version 字符集受限：仅字母数字 . _ -，拒绝路径分隔符 / 空白 / 中文", () => {
    for (const ok of ["1.0.0", "v2-beta.1_x", "0.0.0", "a".repeat(32)]) {
      expect(validatePluginManifest(valid({ version: ok })).ok, ok).toBe(true);
    }
    for (const bad of ["x/../../exports/other", "1.0 beta", "1\\0", "版本", "a..b/c"]) {
      const errs = errorsOf(valid({ version: bad })).join();
      expect(errs, bad).toContain("version");
    }
  });

  it("category 只能是 work / entertain", () => {
    expect(validatePluginManifest(valid({ category: "entertain" })).ok).toBe(true);
    expect(errorsOf(valid({ category: "other" })).join()).toContain("category");
    const raw = valid();
    delete raw["category"];
    expect(errorsOf(raw).join()).toContain("category");
  });
});

describe("validatePluginManifest — id 正则", () => {
  it("接受合法 id", () => {
    expect(PLUGIN_ID_RE.test("chat")).toBe(true);
    expect(PLUGIN_ID_RE.test("My.Plugin_1-ok")).toBe(true);
    expect(PLUGIN_ID_RE.test("a".repeat(64))).toBe(true);
    expect(validatePluginManifest(valid({ id: "My.Plugin_1-ok" })).ok).toBe(true);
  });

  it("拒绝非法 id", () => {
    for (const bad of ["-lead", ".lead", "_lead", "has space", "a/b", "中文", "a".repeat(65)]) {
      expect(PLUGIN_ID_RE.test(bad)).toBe(false);
      expect(errorsOf(valid({ id: bad })).some((e) => e.includes("id"))).toBe(true);
    }
  });
});

describe("validatePluginManifest — scope 约束", () => {
  it("global 不需要 top/panel", () => {
    const res = validatePluginManifest(valid({ scope: { level: "global" } }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.manifest.scope).toEqual({ level: "global" });
  });

  it("top 必须有合法 top", () => {
    expect(validatePluginManifest(valid({ scope: { level: "top", top: "entertain" } })).ok).toBe(
      true
    );
    expect(errorsOf(valid({ scope: { level: "top" } })).join()).toContain("scope.top");
    expect(errorsOf(valid({ scope: { level: "top", top: "bogus" } })).join()).toContain(
      "scope.top"
    );
  });

  it("panel 必须有 top + panel", () => {
    expect(errorsOf(valid({ scope: { level: "panel" } })).join()).toContain("scope.top");
    expect(errorsOf(valid({ scope: { level: "panel", top: "work" } })).join()).toContain(
      "scope.panel"
    );
    expect(errorsOf(valid({ scope: { level: "panel", top: "work", panel: "" } })).join()).toContain(
      "scope.panel"
    );
  });

  it("panel 指向已注册面板（传入集合时校验）", () => {
    const manifest = valid({ scope: { level: "panel", top: "work", panel: "chat" } });
    expect(validatePluginManifest(manifest, { registeredPanelIds: ["chat", "dashboard"] }).ok).toBe(
      true
    );
    const errs = errorsOf(manifest, { registeredPanelIds: ["dashboard"] });
    expect(errs.join()).toContain("scope.panel");
    // 未传集合时只做非空字符串检查
    expect(validatePluginManifest(manifest).ok).toBe(true);
  });

  it("scope 非法对象 / 非法 level", () => {
    expect(errorsOf(valid({ scope: "top" })).join()).toContain("scope");
    expect(errorsOf(valid({ scope: { level: "weird" } })).join()).toContain("scope.level");
    expect(errorsOf(valid({ scope: [] })).join()).toContain("scope");
  });
});

describe("validatePluginManifest — panel 贡献", () => {
  it("合法 panel 字段被保留", () => {
    const res = validatePluginManifest(
      valid({
        panel: {
          id: "chat",
          labelKey: "nav.chat",
          group: "工作",
          shortcut: "Ctrl+1",
          legacyView: "chat",
        },
      })
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.manifest.panel).toEqual({
        id: "chat",
        labelKey: "nav.chat",
        group: "工作",
        shortcut: "Ctrl+1",
        legacyView: "chat",
      });
    }
  });

  it("panel 非法字段类型/枚举值报错", () => {
    expect(errorsOf(valid({ panel: "x" })).join()).toContain("panel");
    expect(errorsOf(valid({ panel: { id: "" } })).join()).toContain("panel.id");
    expect(errorsOf(valid({ panel: { id: 3 } })).join()).toContain("panel.id");
    expect(errorsOf(valid({ panel: { labelKey: "" } })).join()).toContain("panel.labelKey");
    expect(errorsOf(valid({ panel: { group: "其他" } })).join()).toContain("panel.group");
    expect(errorsOf(valid({ panel: { shortcut: "" } })).join()).toContain("panel.shortcut");
    expect(errorsOf(valid({ panel: { legacyView: "other" } })).join()).toContain(
      "panel.legacyView"
    );
  });

  it("panel.shortcut 唯一性（传 usedShortcuts 时校验）", () => {
    const manifest = valid({ panel: { id: "chat", shortcut: "Ctrl+1" } });
    expect(validatePluginManifest(manifest).ok).toBe(true);
    expect(validatePluginManifest(manifest, { usedShortcuts: ["Ctrl+1"] }).ok).toBe(false);
    expect(validatePluginManifest(manifest, { usedShortcuts: ["Ctrl+2"] }).ok).toBe(true);
  });

  it("panel.disableable 可选布尔值：保留 true/false，非布尔报错", () => {
    for (const value of [true, false]) {
      const res = validatePluginManifest(valid({ panel: { id: "settings", disableable: value } }));
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.manifest.panel?.disableable).toBe(value);
    }
    expect(errorsOf(valid({ panel: { disableable: "no" } })).join()).toContain("panel.disableable");
    expect(errorsOf(valid({ panel: { disableable: 0 } })).join()).toContain("panel.disableable");
  });

  it("panel.id 唯一性（传 usedPanelIds 时校验，缺省用 plugin.id）", () => {
    const withId = valid({ id: "chat", panel: { id: "chat-panel" } });
    expect(validatePluginManifest(withId, { usedPanelIds: ["chat-panel"] }).ok).toBe(false);
    expect(validatePluginManifest(withId, { usedPanelIds: ["other"] }).ok).toBe(true);

    const defaultId = valid({ id: "chat", panel: {} });
    expect(validatePluginManifest(defaultId, { usedPanelIds: ["chat"] }).ok).toBe(false);
    expect(validatePluginManifest(defaultId, { usedPanelIds: ["dashboard"] }).ok).toBe(true);
  });
});

describe("validatePluginManifest — settingsPage", () => {
  it("合法 settingsPage 与 searchItems 被保留", () => {
    const res = validatePluginManifest(
      valid({
        settingsPage: {
          id: "chat-settings",
          labelKey: "settings.chat",
          searchItems: [{ id: "s1", labelKey: "settings.a", keywords: ["k"] }],
        },
      })
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.manifest.settingsPage?.searchItems?.[0]).toEqual({
        id: "s1",
        labelKey: "settings.a",
        keywords: ["k"],
      });
    }
  });

  it("非法 settingsPage 结构报错", () => {
    expect(errorsOf(valid({ settingsPage: [] })).join()).toContain("settingsPage");
    expect(errorsOf(valid({ settingsPage: { id: "" } })).join()).toContain("settingsPage.id");
    expect(errorsOf(valid({ settingsPage: { searchItems: "x" } })).join()).toContain("searchItems");
    expect(errorsOf(valid({ settingsPage: { searchItems: ["x"] } })).join()).toContain(
      "searchItems[0]"
    );
    expect(errorsOf(valid({ settingsPage: { searchItems: [{ id: "a" }] } })).join()).toContain(
      "searchItems[0].labelKey"
    );
    expect(
      errorsOf(
        valid({ settingsPage: { searchItems: [{ id: "a", labelKey: "b", keywords: [1] }] } })
      ).join()
    ).toContain("keywords");
  });

  it("settingsPage.id：显式 id 合法；缺省 = plugin.id 也须合法（宽松规则：非空、无空白、≤64）", () => {
    expect(validatePluginManifest(valid({ settingsPage: { id: "chat-settings" } })).ok).toBe(true);
    // 缺省 = plugin.id
    expect(validatePluginManifest(valid({ settingsPage: {} })).ok).toBe(true);
    const longId = "a".repeat(65);
    expect(errorsOf(valid({ settingsPage: { id: longId } })).join()).toContain("settingsPage.id");
    expect(errorsOf(valid({ settingsPage: { id: "bad id" } })).join()).toContain("settingsPage.id");
    // 缺省回退到非法 plugin.id 时同样报错
    expect(errorsOf(valid({ id: "bad id", settingsPage: {} })).join()).toContain("settingsPage.id");
  });
});

describe("validatePluginManifest — commands / tools", () => {
  it("合法 commands（函数成员不校验）", () => {
    const run = () => undefined;
    const res = validatePluginManifest(
      valid({
        commands: [{ id: "new-chat", title: "新建会话", keywords: ["new"], run }],
      })
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.manifest.commands).toHaveLength(1);
      expect(res.manifest.commands?.[0]?.run).toBe(run);
    }
  });

  it("commands 结构错误", () => {
    expect(errorsOf(valid({ commands: {} })).join()).toContain("commands");
    expect(errorsOf(valid({ commands: ["x"] })).join()).toContain("commands[0]");
    expect(errorsOf(valid({ commands: [{ id: "" }] })).join()).toContain("commands[0].id");
    expect(errorsOf(valid({ commands: [{ id: "a" }] })).join()).toContain("commands[0].title");
    expect(
      errorsOf(valid({ commands: [{ id: "a", title: "t", keywords: "k" }] })).join()
    ).toContain("commands[0].keywords");
  });

  it("commands[].id 插件内唯一且非空（宽松：无空白、≤64）", () => {
    const run = () => undefined;
    const dup = errorsOf(
      valid({
        commands: [
          { id: "go", title: "A", run },
          { id: "go", title: "B", run },
        ],
      })
    ).join();
    expect(dup).toContain("commands[1].id");
    expect(dup).toContain("go");
    expect(
      validatePluginManifest(
        valid({
          commands: [
            { id: "a", title: "A", run },
            { id: "b", title: "B", run },
          ],
        })
      ).ok
    ).toBe(true);
    expect(
      errorsOf(valid({ commands: [{ id: "a".repeat(65), title: "A", run }] })).join()
    ).toContain("commands[0].id");
    expect(errorsOf(valid({ commands: [{ id: "has space", title: "A", run }] })).join()).toContain(
      "commands[0].id"
    );
  });

  it("合法 tools（execute / parameters 不校验）", () => {
    const execute = async () => "ok";
    const res = validatePluginManifest(
      valid({ tools: [{ name: "search", description: "search docs", execute }] })
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.manifest.tools?.[0]?.name).toBe("search");
      expect(res.manifest.tools?.[0]?.execute).toBe(execute);
    }
  });

  it("tools 结构错误", () => {
    expect(errorsOf(valid({ tools: "x" })).join()).toContain("tools");
    expect(errorsOf(valid({ tools: [1] })).join()).toContain("tools[0]");
    expect(errorsOf(valid({ tools: [{ name: "a" }] })).join()).toContain("tools[0].description");
    expect(errorsOf(valid({ tools: [{ name: "", description: "d" }] })).join()).toContain(
      "tools[0].name"
    );
  });

  it("tools[].name 插件内唯一且非空（宽松：无空白、≤64）", () => {
    const execute = async () => "ok";
    const dup = errorsOf(
      valid({
        tools: [
          { name: "search", description: "a", execute },
          { name: "search", description: "b", execute },
        ],
      })
    ).join();
    expect(dup).toContain("tools[1].name");
    expect(dup).toContain("search");
    expect(
      validatePluginManifest(
        valid({
          tools: [
            { name: "search", description: "a", execute },
            { name: "fetch", description: "b", execute },
          ],
        })
      ).ok
    ).toBe(true);
    expect(
      errorsOf(valid({ tools: [{ name: "a".repeat(65), description: "d", execute }] })).join()
    ).toContain("tools[0].name");
    expect(
      errorsOf(valid({ tools: [{ name: "has space", description: "d", execute }] })).join()
    ).toContain("tools[0].name");
  });
});

describe("validatePluginManifest — 多错误累积", () => {
  it("一次返回全部错误", () => {
    const errs = errorsOf({ schemaVersion: 1, id: "-bad", name: "", version: 2, category: "x" });
    expect(errs.length).toBeGreaterThanOrEqual(5);
  });
});
