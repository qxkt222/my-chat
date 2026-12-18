// plugins/registry.test.ts — 内置插件注册表
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  registerBuiltin,
  unregisterPlugin,
  resetRegistry,
  subscribeRegistry,
  getRegistryVersion,
  listPlugins,
  getPlugin,
  listPanelPlugins,
  listSettingsPagePlugins,
  listCommands,
  listTools,
  findPanelOwner,
} from "./registry";
import type { BuiltinPlugin, PluginManifestV2, PluginCommand, PluginTool } from "./types";

const Dummy = () => null;

function manifest(id: string, over: Partial<PluginManifestV2> = {}): PluginManifestV2 {
  return {
    schemaVersion: 2,
    id,
    name: id,
    version: "1.0.0",
    category: "work",
    scope: { level: "top", top: "work" },
    ...over,
  };
}

function plugin(id: string, over: Partial<PluginManifestV2> = {}): BuiltinPlugin {
  return { manifest: manifest(id, over) };
}

beforeEach(() => {
  resetRegistry();
});

describe("registry 注册与查询", () => {
  it("registerBuiltin 后可 list / get", () => {
    const p = plugin("chat");
    registerBuiltin(p);
    expect(listPlugins()).toEqual([p]);
    expect(getPlugin("chat")).toBe(p);
    expect(getPlugin("missing")).toBeUndefined();
  });

  it("重复 id 默认抛错，replace 覆盖，resetRegistry 清空", () => {
    const a = plugin("chat", { name: "A" });
    const b = plugin("chat", { name: "B" });
    registerBuiltin(a);
    expect(() => registerBuiltin(b)).toThrow(/chat/);
    expect(getPlugin("chat")).toBe(a);

    registerBuiltin(b, { replace: true });
    expect(getPlugin("chat")).toBe(b);
    expect(listPlugins()).toHaveLength(1);

    resetRegistry();
    expect(listPlugins()).toEqual([]);
    expect(getPlugin("chat")).toBeUndefined();
  });
});

describe("registry 派生查询", () => {
  const cmdA: PluginCommand = { id: "a", title: "A", run: () => undefined };
  const cmdB: PluginCommand = { id: "b", title: "B", run: () => undefined };
  const toolX: PluginTool = {
    name: "x",
    description: "X",
    parameters: {},
    execute: async () => "",
  };

  it("listPanelPlugins / listSettingsPagePlugins 按贡献过滤", () => {
    const panelOnly = plugin("chat", { panel: { id: "chat" } });
    const settingsOnly = plugin("general", { settingsPage: { id: "general" } });
    const both = plugin("settings", {
      panel: { id: "settings" },
      settingsPage: { id: "settings-page" },
    });
    const bare = plugin("bare");
    [panelOnly, settingsOnly, both, bare].forEach((p) => registerBuiltin(p));

    expect(listPanelPlugins().map((p) => p.manifest.id)).toEqual(["chat", "settings"]);
    expect(listSettingsPagePlugins().map((p) => p.manifest.id)).toEqual(["general", "settings"]);
  });

  it("listCommands / listTools 展平并带 pluginId", () => {
    registerBuiltin(plugin("chat", { commands: [cmdA, cmdB] }));
    registerBuiltin(plugin("tools", { tools: [toolX] }));
    registerBuiltin(plugin("empty"));

    expect(listCommands()).toEqual([
      { pluginId: "chat", command: cmdA },
      { pluginId: "chat", command: cmdB },
    ]);
    expect(listTools()).toEqual([{ pluginId: "tools", tool: toolX }]);
  });

  it("findPanelOwner 支持 panel.id 缺省 = plugin.id", () => {
    const chat = plugin("chat", { panel: { id: "chat-main" } });
    const draw = plugin("draw", { panel: {} });
    const noPanel = plugin("misc");
    [chat, draw, noPanel].forEach((p) => registerBuiltin(p));

    expect(findPanelOwner("chat-main")).toBe(chat);
    expect(findPanelOwner("draw")).toBe(draw);
    expect(findPanelOwner("misc")).toBeUndefined();
    expect(findPanelOwner("nope")).toBeUndefined();
  });

  it("loader 函数只是被保存，不会被提前调用", () => {
    const loadPanel = vi.fn(async () => ({ default: Dummy }));
    registerBuiltin({ manifest: manifest("chat", { panel: { id: "chat" } }), loadPanel });
    expect(loadPanel).not.toHaveBeenCalled();
    expect(getPlugin("chat")?.loadPanel).toBe(loadPanel);
  });
});

describe("registry 反注册 / 版本 / 订阅", () => {
  it("unregisterPlugin 存在返回 true 并移除，不存在返回 false", () => {
    const p = plugin("chat");
    registerBuiltin(p);
    expect(unregisterPlugin("chat")).toBe(true);
    expect(getPlugin("chat")).toBeUndefined();
    expect(listPlugins()).toEqual([]);
    expect(unregisterPlugin("chat")).toBe(false);
    expect(unregisterPlugin("ghost")).toBe(false);
  });

  it("版本号随 registerBuiltin / unregisterPlugin / resetRegistry 递增", () => {
    const v0 = getRegistryVersion();
    registerBuiltin(plugin("a"));
    const v1 = getRegistryVersion();
    expect(v1).toBeGreaterThan(v0);

    registerBuiltin(plugin("a", { name: "A2" }), { replace: true });
    const v2 = getRegistryVersion();
    expect(v2).toBeGreaterThan(v1);

    unregisterPlugin("a");
    const v3 = getRegistryVersion();
    expect(v3).toBeGreaterThan(v2);

    resetRegistry();
    expect(getRegistryVersion()).toBeGreaterThan(v3);
  });

  it("subscribeRegistry 在每次变更时回调，退订后不再回调", () => {
    const seen: number[] = [];
    const unsubscribe = subscribeRegistry(() => {
      seen.push(getRegistryVersion());
    });
    registerBuiltin(plugin("a"));
    registerBuiltin(plugin("b"));
    unregisterPlugin("a");
    expect(seen).toHaveLength(3);

    unsubscribe();
    registerBuiltin(plugin("c"));
    resetRegistry();
    expect(seen).toHaveLength(3);
  });

  it("多个订阅者都会被通知，退订一个不影响其它", () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = subscribeRegistry(a);
    const offB = subscribeRegistry(b);
    registerBuiltin(plugin("x"));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    offA();
    registerBuiltin(plugin("y"));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);

    offB();
    offB(); // 重复退订安全
    registerBuiltin(plugin("z"));
    expect(b).toHaveBeenCalledTimes(2);
  });

  it("listCommands / listTools 优先运行时字段，其次回退 manifest", () => {
    const manifestCmd: PluginCommand = { id: "m", title: "M", run: () => undefined };
    const runtimeCmd: PluginCommand = { id: "r", title: "R", run: () => undefined };
    const manifestTool: PluginTool = {
      name: "mt",
      description: "MT",
      parameters: {},
      execute: async () => "",
    };
    const runtimeTool: PluginTool = {
      name: "rt",
      description: "RT",
      parameters: {},
      execute: async () => "",
    };
    registerBuiltin({
      manifest: manifest("m-only", { commands: [manifestCmd], tools: [manifestTool] }),
    });
    const runtimePlugin: BuiltinPlugin = {
      manifest: manifest("runtime", { commands: [manifestCmd], tools: [manifestTool] }),
      commands: [runtimeCmd],
      tools: [runtimeTool],
    };
    registerBuiltin(runtimePlugin);

    expect(listCommands()).toEqual([
      { pluginId: "m-only", command: manifestCmd },
      { pluginId: "runtime", command: runtimeCmd },
    ]);
    expect(listTools()).toEqual([
      { pluginId: "m-only", tool: manifestTool },
      { pluginId: "runtime", tool: runtimeTool },
    ]);
  });

  it("运行时字段为空数组时覆盖 manifest（不回退）", () => {
    registerBuiltin({
      manifest: manifest("empty-runtime", {
        commands: [{ id: "m", title: "M", run: () => undefined }],
      }),
      commands: [],
    });
    expect(listCommands()).toEqual([]);
  });

  it("resetRegistry 后版本变化且订阅者收到通知", () => {
    registerBuiltin(plugin("a"));
    const spy = vi.fn();
    const off = subscribeRegistry(spy);
    const before = getRegistryVersion();
    resetRegistry();
    expect(getRegistryVersion()).toBeGreaterThan(before);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(listPlugins()).toEqual([]);
    off();
  });
});
