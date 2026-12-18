// @vitest-environment jsdom
// plugins/user-runtime.test.ts — user 插件 manifest 校验、目录扫描、注册/激活、重新扫描（契约 §2）
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fs = vi.hoisted(() => ({
  getAppDir: vi.fn<() => Promise<string>>(),
  listDir: vi.fn<(path: string) => Promise<string[]>>(),
  readFile: vi.fn<(path: string) => Promise<string>>(),
  createDir: vi.fn<(path: string) => Promise<void>>(),
}));
const toastMock = vi.hoisted(() => ({ showToast: vi.fn() }));
const diagMock = vi.hoisted(() => ({ logDiag: vi.fn() }));
vi.mock("@/lib/ipc/fs", () => fs);
vi.mock("@/components/ui/Toast", () => toastMock);
vi.mock("@/lib/ipc/diag", () => diagMock);

import {
  __setUserModuleLoaderForTests,
  PLUGINS_DIR_NAME,
  USER_PLUGIN_ENTRY_DEFAULT,
  registerUserPlugins,
  rescanUserPlugins,
  scanUserPlugins,
  unregisterUserPlugins,
  validateUserPluginManifest,
  loadUserModule,
  type UserPluginModule,
  type UserPluginScanEntry,
} from "./user-runtime";
import { getPlugin, listPlugins, registerBuiltin, resetRegistry } from "./registry";
import type { BuiltinPlugin, PluginCommand, PluginManifestV2, PluginTool } from "./types";

const APP_DIR = "C:/app";
const PLUGINS_DIR = "C:/app/plugins";

function manifestObj(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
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

function manifestJson(id: string, over: Record<string, unknown> = {}): string {
  return JSON.stringify(manifestObj(id, over));
}

/** 内存插件目录：dirName → { 文件名: 内容 }。 */
function installTree(tree: Record<string, Record<string, string>>): void {
  fs.getAppDir.mockResolvedValue(APP_DIR);
  fs.createDir.mockResolvedValue(undefined);
  fs.listDir.mockImplementation(async (path) => {
    if (path === PLUGINS_DIR) return Object.keys(tree);
    throw new Error(`目录不存在：${path}`);
  });
  fs.readFile.mockImplementation(async (path) => {
    const prefix = `${PLUGINS_DIR}/`;
    if (!path.startsWith(prefix)) throw new Error(`文件不存在：${path}`);
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash <= 0) throw new Error(`文件不存在：${path}`);
    const dirName = rest.slice(0, slash);
    const fileName = rest.slice(slash + 1);
    const content = tree[dirName]?.[fileName];
    if (content === undefined) throw new Error(`文件不存在：${path}`);
    return content;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRegistry();
  localStorage.clear();
  __setUserModuleLoaderForTests(null);
});

afterEach(() => {
  __setUserModuleLoaderForTests(null);
  resetRegistry();
});

describe("validateUserPluginManifest", () => {
  it("合法 manifest：缺省 entry = index.js", () => {
    const res = validateUserPluginManifest(manifestObj("my-plug"));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.manifest.entry).toBe(USER_PLUGIN_ENTRY_DEFAULT);
      expect(res.manifest.entry).toBe("index.js");
      expect(res.manifest.id).toBe("my-plug");
    }
  });

  it("显式安全 entry（.js / .mjs）通过", () => {
    const a = validateUserPluginManifest(manifestObj("p1", { entry: "main.mjs" }));
    expect(a.ok).toBe(true);
    if (a.ok) expect(a.manifest.entry).toBe("main.mjs");
    const b = validateUserPluginManifest(manifestObj("p2", { entry: "entry.js" }));
    expect(b.ok).toBe(true);
  });

  it("非法 entry 被拒（路径穿越 / 子目录 / 非 js / 空）", () => {
    for (const entry of ["../evil.js", "a/b.js", "index.txt", "", "x".repeat(70) + ".js"]) {
      const res = validateUserPluginManifest(manifestObj("p", { entry }));
      expect(res.ok, entry).toBe(false);
      if (!res.ok) expect(res.errors.join("；")).toContain("entry 必须是安全的 .js 文件名");
    }
  });

  it("manifest 含 commands / tools 数组被拒", () => {
    const withCommands = validateUserPluginManifest(
      manifestObj("p", { commands: [{ id: "c", title: "C" }] })
    );
    expect(withCommands.ok).toBe(false);
    if (!withCommands.ok) {
      expect(withCommands.errors.join("；")).toContain("用户插件 manifest 不得包含 commands/tools");
    }
    const withTools = validateUserPluginManifest(
      manifestObj("p", { tools: [{ name: "t", description: "T" }] })
    );
    expect(withTools.ok).toBe(false);
    if (!withTools.ok) {
      expect(withTools.errors.join("；")).toContain("commands/tools");
    }
  });

  it("panel.shortcut 被拒；无 shortcut 的 panel 正常", () => {
    const bad = validateUserPluginManifest(
      manifestObj("p", { panel: { id: "p", shortcut: "Ctrl+9" } })
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join("；")).toContain("用户插件不支持快捷键");

    const good = validateUserPluginManifest(manifestObj("p", { panel: { id: "p" } }));
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.manifest.panel?.id).toBe("p");
  });

  it("基础校验失败时原样返回 validatePluginManifest 的 errors", () => {
    const res = validateUserPluginManifest({ schemaVersion: 1, id: "p" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.join("；")).toContain("schemaVersion");
  });
});

describe("scanUserPlugins", () => {
  it("正常扫描：跳过 . 开头项，按 id 排序，收集 entryPath", async () => {
    installTree({
      zeta: { "manifest.json": manifestJson("zeta"), "index.js": "export default 1;" },
      alpha: {
        "manifest.json": manifestJson("alpha", { entry: "main.mjs" }),
        "main.mjs": "export default 2;",
      },
      ".hidden": { "manifest.json": manifestJson("hidden"), "index.js": "x" },
    });

    const { entries, errors } = await scanUserPlugins();
    expect(errors).toEqual([]);
    expect(entries.map((e) => e.id)).toEqual(["alpha", "zeta"]);
    expect(entries[0]).toMatchObject({
      id: "alpha",
      dir: `${PLUGINS_DIR}/alpha`,
      entryPath: `${PLUGINS_DIR}/alpha/main.mjs`,
    });
    expect(entries[1]).toMatchObject({
      id: "zeta",
      entryPath: `${PLUGINS_DIR}/zeta/index.js`,
    });
    expect(PLUGINS_DIR_NAME).toBe("plugins");
  });

  it("坏 manifest / 校验失败 / 缺入口 / 入口空 / 入口超限 → 入 errors，不影响其它", async () => {
    installTree({
      ok: { "manifest.json": manifestJson("ok"), "index.js": "export default 1;" },
      "bad-json": { "manifest.json": "{oops", "index.js": "x" },
      "bad-manifest": { "manifest.json": manifestJson("bad-manifest", { schemaVersion: 9 }) },
      "no-entry": { "manifest.json": manifestJson("no-entry") },
      "empty-entry": { "manifest.json": manifestJson("empty-entry"), "index.js": "" },
      "big-entry": {
        "manifest.json": manifestJson("big-entry"),
        "index.js": "x".repeat(512_001),
      },
    });

    const { entries, errors } = await scanUserPlugins();
    expect(entries.map((e) => e.id)).toEqual(["ok"]);
    expect(errors).toHaveLength(5);
    const joined = errors.join("\n");
    expect(joined).toContain("bad-json: manifest.json 解析失败");
    expect(joined).toContain("bad-manifest: ");
    expect(joined).toContain("no-entry: ");
    expect(joined).toContain("empty-entry: ");
    expect(joined).toContain("big-entry: ");
  });

  it("插件目录不存在：先 createDir 再 listDir", async () => {
    fs.getAppDir.mockResolvedValue(APP_DIR);
    fs.createDir.mockResolvedValue(undefined);
    fs.listDir.mockRejectedValueOnce(new Error("目录不存在")).mockResolvedValueOnce(["p1"]);
    fs.readFile.mockImplementation(async (path) => {
      if (path.endsWith("manifest.json")) return manifestJson("p1");
      return "export default 1;";
    });

    const { entries, errors } = await scanUserPlugins();
    expect(fs.createDir).toHaveBeenCalledWith(PLUGINS_DIR);
    expect(entries.map((e) => e.id)).toEqual(["p1"]);
    expect(errors).toEqual([]);
  });

  it("目录不存在且 createDir 也失败 → 返回错误列表", async () => {
    fs.getAppDir.mockResolvedValue(APP_DIR);
    fs.listDir.mockRejectedValue(new Error("目录不存在"));
    fs.createDir.mockRejectedValue(new Error("正常模式下拒绝写入插件目录"));

    const { entries, errors } = await scanUserPlugins();
    expect(entries).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("正常模式下拒绝写入插件目录");
  });

  it("getAppDir 失败 → 返回错误列表", async () => {
    fs.getAppDir.mockRejectedValue(new Error("ipc down"));
    const { entries, errors } = await scanUserPlugins();
    expect(entries).toEqual([]);
    expect(errors[0]).toContain("ipc down");
  });

  it("累积 usedPanelIds：重复 panel.id 的后者报错", async () => {
    installTree({
      a: { "manifest.json": manifestJson("a", { panel: { id: "dup" } }), "index.js": "x" },
      b: { "manifest.json": manifestJson("b", { panel: { id: "dup" } }), "index.js": "x" },
    });
    const { entries, errors } = await scanUserPlugins();
    expect(entries.map((e) => e.id)).toEqual(["a"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("b:");
    expect(errors[0]).toContain("已被占用");
  });

  it("拒绝与内置插件 id / panel.id 冲突的 user 目录，内置不受影响", async () => {
    registerBuiltin({
      manifest: manifestObj("chat", { panel: { id: "chat" } }) as unknown as PluginManifestV2,
      source: "builtin",
    });
    registerBuiltin({
      manifest: manifestObj("settings", {
        panel: { id: "settings" },
      }) as unknown as PluginManifestV2,
      source: "builtin",
    });
    installTree({
      chat: { "manifest.json": manifestJson("chat"), "index.js": "x" },
      settings: { "manifest.json": manifestJson("settings"), "index.js": "x" },
      "panel-chat": {
        "manifest.json": manifestJson("panel-chat", { panel: { id: "chat" } }),
        "index.js": "x",
      },
      "panel-settings": {
        "manifest.json": manifestJson("panel-settings", { panel: { id: "settings" } }),
        "index.js": "x",
      },
      good: { "manifest.json": manifestJson("good"), "index.js": "x" },
    });

    const { entries, errors } = await scanUserPlugins();
    expect(entries.map((e) => e.id)).toEqual(["good"]);
    expect(errors).toHaveLength(4);
    const joined = errors.join("\n");
    expect(joined).toContain("chat: ");
    expect(joined).toContain("settings: ");
    expect(joined).toContain("panel-chat: ");
    expect(joined).toContain("panel-settings: ");
    expect(joined).toContain("冲突");
    expect(getPlugin("chat")?.source).toBe("builtin");
    expect(getPlugin("settings")?.source).toBe("builtin");
  });

  it("registeredPanelIds 传入后，scope.level=panel 可指向已注册面板；不传则校验失败", async () => {
    installTree({
      p: {
        "manifest.json": manifestJson("p", {
          scope: { level: "panel", top: "work", panel: "chat" },
        }),
        "index.js": "x",
      },
    });
    const without = await scanUserPlugins();
    expect(without.entries).toEqual([]);
    expect(without.errors).toHaveLength(1);

    const withIds = await scanUserPlugins({ registeredPanelIds: ["chat"] });
    expect(withIds.errors).toEqual([]);
    expect(withIds.entries.map((e) => e.id)).toEqual(["p"]);
  });
});

describe("loadUserModule", () => {
  it("测试 loader 注入生效；传 null 恢复默认", async () => {
    const mod: UserPluginModule = { commands: [] };
    const loader = vi.fn(async () => mod);
    __setUserModuleLoaderForTests(loader);
    await expect(loadUserModule("C:/app/plugins/a/index.js")).resolves.toBe(mod);
    expect(loader).toHaveBeenCalledWith("C:/app/plugins/a/index.js");

    __setUserModuleLoaderForTests(null);
    fs.readFile.mockResolvedValueOnce("");
    await expect(loadUserModule("C:/app/plugins/a/index.js")).rejects.toThrow(/为空/);
  });

  it("默认路径：入口为空 / 超过 512KB 抛错（不触达动态 import）", async () => {
    fs.readFile.mockResolvedValueOnce("x".repeat(512_001));
    await expect(loadUserModule("C:/app/plugins/a/index.js")).rejects.toThrow(/512KB/);
  });
});

function entryOf(
  id: string,
  manifestOver: Partial<PluginManifestV2> = {},
  dir = `${PLUGINS_DIR}/${id}`
): UserPluginScanEntry {
  return {
    id,
    dir,
    manifest: {
      schemaVersion: 2,
      id,
      name: id,
      version: "1.0.0",
      category: "work",
      scope: { level: "top", top: "work" },
      ...manifestOver,
      entry: "index.js",
    },
    entryPath: `${dir}/index.js`,
  };
}

function cmd(id: string): PluginCommand {
  return { id, title: id, run: () => undefined };
}

function tool(name: string): PluginTool {
  return { name, description: name, parameters: {}, execute: async () => "" };
}

describe("registerUserPlugins / activate", () => {
  it("注册为 source=user，覆盖同 source=user 的同 id；manifest 剥离 commands/tools", () => {
    registerUserPlugins([entryOf("u1")]);
    const previous = getPlugin("u1");
    const entry = entryOf("u1", {
      commands: [cmd("from-manifest")],
      tools: [tool("from-manifest")],
    });
    const res = registerUserPlugins([entry]);
    expect(res).toEqual({ registered: ["u1"], skipped: [] });
    const plugin = getPlugin("u1");
    expect(plugin).toBeDefined();
    expect(plugin).not.toBe(previous);
    expect(plugin?.source).toBe("user");
    expect(plugin?.manifest.commands).toBeUndefined();
    expect(plugin?.manifest.tools).toBeUndefined();
    expect(plugin?.activate).toBeTypeOf("function");
    expect(listPlugins().filter((p) => p.manifest.id === "u1")).toHaveLength(1);
  });

  it("已有同 id 内置（含无 source）时跳过：不 replace、不覆盖 builtin", () => {
    const builtin = {
      manifest: manifestObj("chat") as unknown as PluginManifestV2,
      loadPanel: vi.fn(),
    };
    registerBuiltin(builtin);
    const res = registerUserPlugins([entryOf("chat")]);
    expect(res).toEqual({ registered: [], skipped: ["chat"] });
    const plugin = getPlugin("chat");
    expect(plugin).toBe(builtin);
    expect(plugin?.source).toBeUndefined();
    expect(plugin?.loadPanel).toBe(builtin.loadPanel);
    expect(plugin?.activate).toBeUndefined();
  });

  it("activate 过滤形状非法的 commands/tools 并记诊断；全部非法视为空数组", async () => {
    __setUserModuleLoaderForTests(async () => ({
      commands: [
        cmd("ok"),
        { id: "bad", title: "缺 run" },
        "not-object",
      ] as unknown as PluginCommand[],
      tools: [
        tool("ok-tool"),
        { name: "bad", description: "缺 execute" },
      ] as unknown as PluginTool[],
    }));
    registerUserPlugins([entryOf("u-filter")]);
    const plugin = getPlugin("u-filter") as BuiltinPlugin;
    await plugin.activate?.();
    expect(plugin.commands?.map((c) => c.id)).toEqual(["ok"]);
    expect(plugin.tools?.map((t) => t.name)).toEqual(["ok-tool"]);
    expect(diagMock.logDiag).toHaveBeenCalled();

    diagMock.logDiag.mockClear();
    __setUserModuleLoaderForTests(async () => ({
      commands: "not-an-array" as unknown as PluginCommand[],
      tools: [1] as unknown as PluginTool[],
    }));
    registerUserPlugins([entryOf("u-filter-2")]);
    const plugin2 = getPlugin("u-filter-2") as BuiltinPlugin;
    await plugin2.activate?.();
    expect(plugin2.commands).toEqual([]);
    expect(plugin2.tools).toEqual([]);
    expect(diagMock.logDiag).toHaveBeenCalled();
  });

  it("activate：加载模块，规范化 loader（裸组件 / {default}），填充 commands/tools，调模块 activate(ctx)", async () => {
    const PanelComp = () => null;
    const SettingsComp = () => null;
    const commands = [cmd("hello")];
    const tools = [tool("echo")];
    const mod: UserPluginModule = {
      loadPanel: vi.fn(() => PanelComp),
      loadSettingsPage: vi.fn(async () => ({ default: SettingsComp })),
      commands,
      tools,
      activate: vi.fn(),
    };
    const loader = vi.fn(async () => mod);
    __setUserModuleLoaderForTests(loader);
    registerUserPlugins([entryOf("u-act")]);

    const plugin = getPlugin("u-act") as BuiltinPlugin;
    await plugin.activate?.();

    expect(loader).toHaveBeenCalledWith(`${PLUGINS_DIR}/u-act/index.js`);
    expect(plugin.commands).toBe(commands);
    expect(plugin.tools).toBe(tools);
    await expect(plugin.loadPanel?.()).resolves.toEqual({ default: PanelComp });
    await expect(plugin.loadSettingsPage?.()).resolves.toEqual({ default: SettingsComp });
    expect(mod.activate).toHaveBeenCalledTimes(1);
    const ctx = (mod.activate as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(ctx).toMatchObject({
      notify: expect.any(Function) as unknown,
      navigate: expect.any(Function) as unknown,
      storage: expect.any(Object) as unknown,
      http: expect.any(Object) as unknown,
      settings: expect.any(Object) as unknown,
    });
  });

  it("activate 强制权限：未声明 notify 时模块 activate 调 ctx.notify 抛错；声明后通过", async () => {
    const denied: UserPluginModule = {
      activate: (ctx) => {
        ctx.notify("hi");
      },
    };
    __setUserModuleLoaderForTests(async () => denied);
    registerUserPlugins([entryOf("u-denied")]);
    const deniedPlugin = getPlugin("u-denied") as BuiltinPlugin;
    await expect(deniedPlugin.activate?.()).rejects.toThrow("插件「u-denied」未声明权限：notify");
    expect(toastMock.showToast).not.toHaveBeenCalled();

    __setUserModuleLoaderForTests(async () => denied);
    registerUserPlugins([entryOf("u-allowed", { permissions: ["notify"] })]);
    const allowedPlugin = getPlugin("u-allowed") as BuiltinPlugin;
    await expect(allowedPlugin.activate?.()).resolves.toBeUndefined();
    expect(toastMock.showToast).toHaveBeenCalledWith("info", "hi");
  });

  it("loader 抛出 → activate reject（错误向上传递）", async () => {
    __setUserModuleLoaderForTests(async () => {
      throw new Error("入口语法错误");
    });
    registerUserPlugins([entryOf("u-bad")]);
    const plugin = getPlugin("u-bad") as BuiltinPlugin;
    await expect(plugin.activate?.()).rejects.toThrow("入口语法错误");
  });

  it("unregisterUserPlugins 只移除 user 插件，保留内置", () => {
    registerBuiltin({ manifest: manifestObj("builtin-x") as unknown as PluginManifestV2 });
    registerUserPlugins([entryOf("u1"), entryOf("u2")]);
    expect(
      listPlugins()
        .map((p) => p.manifest.id)
        .sort()
    ).toEqual(["builtin-x", "u1", "u2"]);

    unregisterUserPlugins();
    expect(listPlugins().map((p) => p.manifest.id)).toEqual(["builtin-x"]);
    expect(getPlugin("u1")).toBeUndefined();
    expect(getPlugin("u2")).toBeUndefined();
  });
});

describe("rescanUserPlugins", () => {
  it("反注册旧 user 插件 → 重新扫描 → 注册新集合，返回 count/errors", async () => {
    installTree({
      a: { "manifest.json": manifestJson("a"), "index.js": "x" },
      b: { "manifest.json": manifestJson("b"), "index.js": "x" },
    });
    registerBuiltin({ manifest: manifestObj("builtin-b") as unknown as PluginManifestV2 });
    const first = await rescanUserPlugins();
    expect(first).toEqual({ count: 2, errors: [] });
    expect(
      listPlugins()
        .map((p) => p.manifest.id)
        .sort()
    ).toEqual(["a", "b", "builtin-b"]);

    installTree({
      b: { "manifest.json": manifestJson("b"), "index.js": "x" },
      c: { "manifest.json": manifestJson("c"), "index.js": "x" },
      broken: { "manifest.json": "{oops", "index.js": "x" },
    });
    const second = await rescanUserPlugins();
    expect(second.count).toBe(2);
    expect(second.errors).toHaveLength(1);
    expect(second.errors[0]).toContain("broken: ");
    expect(
      listPlugins()
        .map((p) => p.manifest.id)
        .sort()
    ).toEqual(["b", "builtin-b", "c"]);
    expect(getPlugin("a")).toBeUndefined();
  });
});
