// plugins/wizard-template.test.ts — 新建插件向导模板纯函数（契约 §6.4）

import { describe, expect, it } from "vitest";
import { validatePluginManifest } from "./manifest";
import { validateUserPluginManifest } from "./user-runtime";
import {
  buildWizardEntry,
  buildWizardManifest,
  sanitizeWizardId,
  validateWizardInput,
  type WizardInput,
} from "./wizard-template";

function makeInput(over: Partial<WizardInput> = {}): WizardInput {
  return {
    id: "my-plugin",
    name: "我的插件",
    description: "",
    category: "work",
    scopeLevel: "top",
    top: "work",
    panel: "",
    withPanel: true,
    withSettingsPage: false,
    withCommand: false,
    withTool: false,
    permissions: [],
    ...over,
  };
}

describe("sanitizeWizardId", () => {
  it("小写 + 非法字符替换为 - + 合并/去首尾 -", () => {
    expect(sanitizeWizardId("My Plugin!!")).toBe("my-plugin");
    expect(sanitizeWizardId("  Hello___World  ")).toBe("hello___world");
    expect(sanitizeWizardId("a---b")).toBe("a-b");
    expect(sanitizeWizardId("--abc--")).toBe("abc");
    expect(sanitizeWizardId("中文名字")).toBe("");
  });

  it("保留 [a-z0-9._-] 并截断到 64", () => {
    expect(sanitizeWizardId("my.plug_in-1")).toBe("my.plug_in-1");
    const long = "a".repeat(80);
    expect(sanitizeWizardId(long)).toHaveLength(64);
    const trailing = `${"a".repeat(63)}-b`;
    expect(sanitizeWizardId(trailing)).toBe("a".repeat(63));
  });
});

describe("validateWizardInput", () => {
  it("合法输入返回空数组", () => {
    expect(validateWizardInput(makeInput())).toEqual([]);
    expect(validateWizardInput(makeInput({ scopeLevel: "global" }))).toEqual([]);
    expect(
      validateWizardInput(makeInput({ scopeLevel: "panel", panel: "chat", top: "work" }))
    ).toEqual([]);
  });

  it("id 非法 / 空 → idInvalid", () => {
    expect(validateWizardInput(makeInput({ id: "" }))).toContain("plugins.wizard.idInvalid");
    expect(validateWizardInput(makeInput({ id: "Bad ID" }))).toContain("plugins.wizard.idInvalid");
    expect(validateWizardInput(makeInput({ id: "-abc" }))).toContain("plugins.wizard.idInvalid");
    expect(validateWizardInput(makeInput({ id: "a".repeat(65) }))).toContain(
      "plugins.wizard.idInvalid"
    );
  });

  it("name 空白 → nameRequired", () => {
    expect(validateWizardInput(makeInput({ name: "   " }))).toEqual([
      "plugins.wizard.nameRequired",
    ]);
  });

  it("name 超过 80 字符 → nameTooLong；80 字符通过", () => {
    expect(validateWizardInput(makeInput({ name: "a".repeat(81) }))).toEqual([
      "plugins.wizard.nameTooLong",
    ]);
    expect(validateWizardInput(makeInput({ name: "a".repeat(80) }))).toEqual([]);
  });

  it("description 超过 500 字符 → descTooLong；500 字符通过", () => {
    expect(validateWizardInput(makeInput({ description: "b".repeat(501) }))).toEqual([
      "plugins.wizard.descTooLong",
    ]);
    expect(validateWizardInput(makeInput({ description: "b".repeat(500) }))).toEqual([]);
  });

  it("scope=panel 未选 panel → panelRequired", () => {
    expect(validateWizardInput(makeInput({ scopeLevel: "panel", panel: "" }))).toEqual([
      "plugins.wizard.panelRequired",
    ]);
    // 多个错误同时返回
    expect(
      validateWizardInput(makeInput({ id: "", name: "", scopeLevel: "panel", panel: "" }))
    ).toEqual([
      "plugins.wizard.idInvalid",
      "plugins.wizard.nameRequired",
      "plugins.wizard.panelRequired",
    ]);
  });
});

describe("buildWizardManifest", () => {
  it("最小形态：schemaVersion 2 / version 1.0.0 / entry index.js / scope top / panel {group}", () => {
    const manifest = buildWizardManifest(makeInput());
    expect(manifest).toEqual({
      schemaVersion: 2,
      id: "my-plugin",
      name: "我的插件",
      version: "1.0.0",
      category: "work",
      scope: { level: "top", top: "work" },
      panel: { group: "工具" },
      entry: "index.js",
    });
    // 不写 commands / tools / labelKey / undefined 键
    expect("commands" in manifest).toBe(false);
    expect("tools" in manifest).toBe(false);
    expect("settingsPage" in manifest).toBe(false);
    expect("permissions" in manifest).toBe(false);
    expect("description" in manifest).toBe(false);
    expect(manifest.panel?.labelKey).toBeUndefined();
    expect(Object.values(manifest).includes(undefined)).toBe(false);
  });

  it("scope=global 不带 top/panel；panel/settingsPage/description/permissions 按开关生成", () => {
    const manifest = buildWizardManifest(
      makeInput({
        id: "Global.Plugin",
        description: "  描述  ",
        category: "entertain",
        scopeLevel: "global",
        withPanel: false,
        withSettingsPage: true,
        permissions: ["notify", "http", "notify"],
      })
    );
    expect(manifest.id).toBe("global.plugin");
    expect(manifest.description).toBe("描述");
    expect(manifest.scope).toEqual({ level: "global" });
    expect(manifest.panel).toBeUndefined();
    expect(manifest.settingsPage).toEqual({});
    expect(manifest.permissions).toEqual(["notify", "http"]);
    expect(manifest.category).toBe("entertain");
  });

  it("scope=panel 带 top 与 panel", () => {
    const manifest = buildWizardManifest(
      makeInput({ scopeLevel: "panel", top: "entertain", panel: "chat", withPanel: false })
    );
    expect(manifest.scope).toEqual({ level: "panel", top: "entertain", panel: "chat" });
  });

  it("生成的 manifest 能通过 validatePluginManifest 与 validateUserPluginManifest", () => {
    const manifests = [
      buildWizardManifest(makeInput()),
      buildWizardManifest(
        makeInput({
          id: "full-plugin",
          description: "full",
          scopeLevel: "global",
          withSettingsPage: true,
          permissions: ["notify", "navigate", "storage", "http", "settings"],
        })
      ),
      buildWizardManifest(
        makeInput({ id: "panel-plugin", scopeLevel: "panel", top: "work", panel: "chat" })
      ),
      buildWizardManifest(makeInput({ id: "bare", withPanel: false })),
    ];
    for (const manifest of manifests) {
      const base = validatePluginManifest(manifest);
      expect(base.ok, JSON.stringify(base)).toBe(true);
      const user = validateUserPluginManifest(manifest);
      expect(user.ok, JSON.stringify(user)).toBe(true);
    }
  });
});

describe("buildWizardEntry", () => {
  it("始终含 rt 绑定；最小开关只生成 rt 注释 + 绑定", () => {
    const entry = buildWizardEntry(
      makeInput({ withPanel: false, withSettingsPage: false, withCommand: false, withTool: false })
    );
    expect(entry).toContain("const rt = window.__MYCHAT_PLUGIN_RUNTIME__;");
    expect(entry).not.toContain("export async function loadPanel");
    expect(entry).not.toContain("loadSettingsPage");
    expect(entry).not.toContain("export const commands");
    expect(entry).not.toContain("export const tools");
  });

  it("withPanel 生成 loadPanel（用 h 渲染 div，含名称）", () => {
    const entry = buildWizardEntry(makeInput({ withPanel: true }));
    expect(entry).toContain("export async function loadPanel()");
    expect(entry).toContain("const { React, h } = window.__MYCHAT_PLUGIN_RUNTIME__;");
    expect(entry).toContain('h("div", { style: { padding: 16 } }, "我的插件")');
    expect(entry).toContain("return { default: Panel };");
  });

  it("withSettingsPage / withCommand / withTool 分别生成对应导出", () => {
    const entry = buildWizardEntry(
      makeInput({ withSettingsPage: true, withCommand: true, withTool: true, withPanel: false })
    );
    expect(entry).toContain("export async function loadSettingsPage()");
    expect(entry).toContain("export const commands = [");
    expect(entry).toContain('id: "hello"');
    expect(entry).toContain('ctx.notify("Hello from 我的插件")');
    expect(entry).toContain("export const tools = [");
    expect(entry).toContain('name: "echo"');
    expect(entry).toContain("async execute(args)");
    expect(entry).toContain('return String((args && args.text) || "");');
  });

  it("名称含引号/反斜杠/换行时被转义，生成语法仍合法", () => {
    const nasty = 'Evil "quote" \\ back\nline';
    const entry = buildWizardEntry(
      makeInput({ name: nasty, withPanel: true, withCommand: true, withSettingsPage: true })
    );
    // 字面量里不应出现裸换行导致的断行：名称转义后为 \" 与 \\ 与 \n
    expect(entry).toContain('\\"quote\\"');
    expect(entry).toContain("\\\\ back");
    expect(entry).toContain("\\nline");
    // 去掉 export 关键字后作为函数体编译，验证语法合法
    const body = entry.replace(/\bexport\s+/g, "");
    expect(() => new Function("window", body)).not.toThrow();
  });

  it("普通名称生成的入口也能通过语法编译", () => {
    const entry = buildWizardEntry(
      makeInput({
        name: "My Plugin",
        withPanel: true,
        withSettingsPage: true,
        withCommand: true,
        withTool: true,
      })
    );
    const body = entry.replace(/\bexport\s+/g, "");
    expect(() => new Function("window", body)).not.toThrow();
  });

  it("名称含 U+2028/U+2029 时注释被清洗，生成入口仍可通过语法解析", () => {
    const nasty = "Line\u2028Sep\u2029Para";
    const entry = buildWizardEntry(
      makeInput({
        name: nasty,
        withPanel: true,
        withSettingsPage: true,
        withCommand: true,
      })
    );
    // 首行注释不含裸行终止符，名称被替换为空格
    const firstLine = entry.split("\n")[0] ?? "";
    expect(firstLine).toContain("Line Sep Para — 由 MyChat 新建插件向导生成");
    expect(firstLine).not.toContain("\u2028");
    expect(firstLine).not.toContain("\u2029");
    const body = entry.replace(/\bexport\s+/g, "");
    expect(() => new Function("window", body)).not.toThrow();
  });
});
