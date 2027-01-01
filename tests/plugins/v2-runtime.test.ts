// tests/plugins/v2-runtime.test.ts — v2 兼容宿主（.mychat-plugin）：manifest 校验 / v2ToV3 / 扫描 / 启用（Blob import 桩）
// / ctx.storage localStorage 读写（R16）/ 权限强制 / KV 补种 / zip 导入导出（lib/zip 限额）。

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { zipFiles } from "@/lib/zip";
import { createMockHost } from "@/test/mockHost";
import {
  validatePluginManifest,
  validateUserPluginManifest,
  PLUGIN_ID_RE,
  USER_PLUGIN_ENTRY_DEFAULT,
} from "@/plugins/v2/manifest";
import { v2ToV3, v2CapabilitiesToV3, v2PanelIdOf } from "@/plugins/v2/adapter";
import { v2StorageKey, buildV2HostContext } from "@/plugins/v2/permissions";
import { seedV2KvFromSnapshot, normalizeKvSnapshot, v2KvLocalStorageKey } from "@/plugins/v2/kv";
import { V2PluginHost, V2_ENABLED_KEY, installWindowPluginRuntime } from "@/plugins/v2/runtime";
import {
  exportUserPluginArchive,
  importUserPluginArchive,
  normalizeZipRoot,
} from "@/plugins/v2/archive";
import type { PluginHostContext, PluginManifestV2, StorageLike } from "@/plugins/v2/types";

const FIXTURES = path.resolve(__dirname, "../fixtures/plugins");
const FILES_ROOT = "C:/mock/com.my-chat/v6/files";

function memoryStorage(
  initial: Record<string, string> = {}
): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map),
  };
}

const VALID_V2 = {
  schemaVersion: 2,
  id: "com.example.demo",
  name: "Demo Plugin",
  version: "1.0.0",
  description: "demo",
  author: "tester",
  icon: "Puzzle",
  category: "work",
  scope: { level: "top", top: "work" },
  panel: { id: "demo-panel", group: "工具", disableable: true },
  permissions: ["notify", "navigate", "storage", "http", "settings"],
  entry: "index.js",
} as const;

function seedHostWithV2(): ReturnType<typeof createMockHost> {
  const host = createMockHost();
  host.setFile(
    `${FILES_ROOT}/plugins/com.example.hello-panel/manifest.json`,
    readFileSync(path.join(FIXTURES, "v2-hello-panel/manifest.json"), "utf8")
  );
  host.setFile(
    `${FILES_ROOT}/plugins/com.example.hello-panel/index.js`,
    readFileSync(path.join(FIXTURES, "v2-hello-panel/index.js"), "utf8")
  );
  return host;
}

describe("v2 manifest 校验（移植旧 manifest.ts）", () => {
  it("夹具 manifest 合法；用户插件附加约束（无 commands/tools、无 shortcut、entry 安全）", () => {
    const raw = JSON.parse(
      readFileSync(path.join(FIXTURES, "v2-hello-panel/manifest.json"), "utf8")
    ) as unknown;
    const res = validateUserPluginManifest(raw, { registeredPanelIds: ["chat", "hello-panel"] });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.manifest.id).toBe("com.example.hello-panel");
      expect(res.manifest.entry).toBe("index.js");
      expect(res.manifest.panel?.id).toBe("hello-panel");
    }
    const base = JSON.parse(
      readFileSync(path.join(FIXTURES, "v2-hello-panel/manifest.json"), "utf8")
    ) as Record<string, unknown>;
    expect(validateUserPluginManifest({ ...base, commands: [] }).ok).toBe(false);
    expect(validateUserPluginManifest({ ...base, tools: [] }).ok).toBe(false);
    expect(
      validateUserPluginManifest({ ...base, panel: { id: "hello-panel", shortcut: "Ctrl+9" } }).ok
    ).toBe(false);
    const badEntry = validateUserPluginManifest({ ...base, entry: "../evil.js" });
    expect(badEntry.ok).toBe(false);
    const noEntry = validateUserPluginManifest({ ...base, entry: undefined });
    expect(noEntry.ok).toBe(true);
    if (noEntry.ok) expect(noEntry.manifest.entry).toBe(USER_PLUGIN_ENTRY_DEFAULT);
  });

  it("SCHEMA_TOO_NEW：schemaVersion 3/4 的旧格式 manifest；其余非法值走 errors", () => {
    const tooNew = validatePluginManifest({ ...VALID_V2, schemaVersion: 3 });
    expect(tooNew.ok).toBe(false);
    if (!tooNew.ok) expect(tooNew.code).toBe("SCHEMA_TOO_NEW");
    const wrong = validatePluginManifest({ ...VALID_V2, schemaVersion: 1 });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.code).toBeUndefined();
    const badId = validatePluginManifest({ ...VALID_V2, id: "-bad" });
    expect(badId.ok).toBe(false);
    const badGroup = validatePluginManifest({ ...VALID_V2, panel: { group: "不存在" } });
    expect(badGroup.ok).toBe(false);
    const badScope = validatePluginManifest({
      ...VALID_V2,
      scope: { level: "panel", top: "work" },
    });
    expect(badScope.ok).toBe(false);
    expect(PLUGIN_ID_RE.test("com.example.demo")).toBe(true);
    expect(PLUGIN_ID_RE.test("com.example.demo")).toBe(true);
    expect(validatePluginManifest("nope").ok).toBe(false);
  });
});

describe("v2ToV3 适配", () => {
  it("category→space、中文组→组 id、panel.id→id、permissions→capabilities、legacy.v2Id、丢 legacyView", () => {
    const manifest: PluginManifestV2 = {
      schemaVersion: 2,
      id: "com.example.demo",
      name: "Demo Plugin",
      version: "1.0.0",
      category: "entertain",
      scope: { level: "top", top: "entertain" },
      panel: { id: "demo-panel", group: "创作", legacyView: "drawing", disableable: false },
      permissions: ["notify", "navigate", "storage", "http", "settings", "unknown-perm"],
      icon: "Puzzle",
    };
    const def = v2ToV3(manifest);
    expect(def.schemaVersion).toBe(3);
    expect(def.id).toBe("demo-panel");
    expect(def.source).toBe("user");
    expect(def.space).toBe("entertain");
    expect(def.group).toBe("create");
    expect(def.disableable).toBe(false);
    expect(def.icon).toBe("Puzzle");
    expect(def.legacy).toEqual({ v2Id: "com.example.demo" });
    expect(def.capabilities).toEqual([
      "ui:notify",
      "ui:navigate",
      "storage:kv",
      "net:fetch",
      "settings:kv",
    ]);
    // T7：v2 不获任何 kernel:* 能力
    expect((def.capabilities ?? []).some((c) => c.startsWith("kernel:"))).toBe(false);
    expect(JSON.stringify(def)).not.toContain("legacyView");
    expect(v2PanelIdOf(manifest)).toBe("demo-panel");
    expect(v2PanelIdOf({ ...manifest, panel: undefined })).toBe("com.example.demo");
  });

  it("六个中文组映射到 8 组 id；缺省「工具」→ tools", () => {
    expect(v2CapabilitiesToV3(["notify", "notify", "nope"])).toEqual(["ui:notify"]);
    const groups = ["概览", "工作", "创作", "资源", "工具", "系统"] as const;
    const mapped = groups.map(
      (g) =>
        v2ToV3({
          schemaVersion: 2,
          id: "com.example.g",
          name: "g",
          version: "1.0.0",
          category: "work",
          scope: { level: "top", top: "work" },
          panel: { group: g },
        }).group
    );
    expect(mapped).toEqual(["overview", "work", "create", "resource", "tools", "system"]);
    expect(
      v2ToV3({
        schemaVersion: 2,
        id: "com.example.g",
        name: "g",
        version: "1.0.0",
        category: "work",
        scope: { level: "top", top: "work" },
        panel: {},
      }).group
    ).toBe("tools");
  });
});

describe("V2PluginHost：扫描 / 启用（Blob import 桩）/ ctx.storage localStorage / 权限强制", () => {
  it("扫描：读取用户插件、跳过 v3 目录（plugin.json）、坏目录进 errors 不中断", async () => {
    const host = seedHostWithV2();
    host.setFile(
      `${FILES_ROOT}/plugins/com.example.notes-reader/plugin.json`,
      '{"schemaVersion":3}'
    );
    host.setFile(`${FILES_ROOT}/plugins/broken/manifest.json`, "{not json");
    host.setFile(`${FILES_ROOT}/plugins/.staging/x/manifest.json`, "{}");
    const v2 = new V2PluginHost({
      fs: host.host.fs,
      pluginsDir: `${FILES_ROOT}/plugins`,
      storage: memoryStorage(),
    });
    const res = await v2.scan();
    expect(res.entries.map((e) => e.id)).toEqual(["com.example.hello-panel"]);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain("broken: manifest.json 解析失败");
    expect(v2.list().map((r) => r.manifest.id)).toEqual(["com.example.hello-panel"]);
    // user 插件默认停用
    expect(v2.isEnabled("com.example.hello-panel")).toBe(false);
    expect(v2.panelDefs()).toEqual([]);
  });

  it("扫描（W8 验收 P2-1）：plugins 根目录混入 plugin_state.json 等普通文件时静默忽略、不产生红条错误", async () => {
    const host = seedHostWithV2();
    // kernel-plugins 在 <filesRoot>/plugins/ 写的状态文件（不是 v2 插件目录）
    host.setFile(
      `${FILES_ROOT}/plugins/plugin_state.json`,
      JSON.stringify({ version: 1, plugins: {} })
    );
    host.setFile(`${FILES_ROOT}/plugins/install.tmp`, "partial");
    host.setFile(`${FILES_ROOT}/plugins/.trash-20270101.tmp`, "x");
    host.setFile(`${FILES_ROOT}/plugins/.DS_Store`, "x");
    host.setFile(`${FILES_ROOT}/plugins/README.txt`, "notes");
    host.setFile(
      `${FILES_ROOT}/plugins/com.example.notes-reader/plugin.json`,
      '{"schemaVersion":3}'
    );
    host.setFile(`${FILES_ROOT}/plugins/.staging/com.example.x/manifest.json`, "{}");
    const v2 = new V2PluginHost({
      fs: host.host.fs,
      pluginsDir: `${FILES_ROOT}/plugins`,
      storage: memoryStorage(),
    });
    const res = await v2.scan();
    expect(res.entries.map((e) => e.id)).toEqual(["com.example.hello-panel"]);
    expect(res.errors).toEqual([]);
    expect(v2.lastScanErrors()).toEqual([]);
    expect(v2.list().map((r) => r.manifest.id)).toEqual(["com.example.hello-panel"]);
    // 普通文件不产生任何记录
    expect(v2.get("plugin_state.json")).toBeUndefined();
  });

  it("扫描（无 stat 的极简 fs 回退）：路径本身可按文件读出 → 普通文件忽略；目录缺 manifest 仍报错", async () => {
    const manifest = readFileSync(path.join(FIXTURES, "v2-hello-panel/manifest.json"), "utf8");
    const index = readFileSync(path.join(FIXTURES, "v2-hello-panel/index.js"), "utf8");
    const files = new Map<string, string>([
      [`${FILES_ROOT}/plugins/plugin_state.json`, '{"version":1}'],
      [`${FILES_ROOT}/plugins/com.example.hello-panel/manifest.json`, manifest],
      [`${FILES_ROOT}/plugins/com.example.hello-panel/index.js`, index],
      [`${FILES_ROOT}/plugins/broken/.keep`, ""],
    ]);
    const fsNoStat = {
      list: async (dir: string): Promise<string[]> => {
        const prefix = `${dir}/`;
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          names.add(rest.split("/")[0] ?? "");
        }
        return [...names].sort();
      },
      readText: async (p: string): Promise<string> => {
        const hit = files.get(p);
        if (hit === undefined) throw new Error("ENOENT");
        return hit;
      },
    };
    const v2 = new V2PluginHost({
      fs: fsNoStat,
      pluginsDir: `${FILES_ROOT}/plugins`,
      storage: memoryStorage(),
    });
    const res = await v2.scan();
    expect(res.entries.map((e) => e.id)).toEqual(["com.example.hello-panel"]);
    expect(res.errors).toEqual(["broken: 缺少 manifest.json"]);
  });

  it("启用：加载入口模块 → activate(ctx) → ctx.storage 写 localStorage 同名键；settings 走适配器；notify 记录", async () => {
    const host = seedHostWithV2();
    const storage = memoryStorage();
    const notified: string[] = [];
    const settingsCalls: Array<[string, string]> = [];
    const loads: string[] = [];
    const v2 = new V2PluginHost({
      fs: host.host.fs,
      pluginsDir: `${FILES_ROOT}/plugins`,
      storage,
      hostDeps: {
        notify: (m) => notified.push(m),
        settings: {
          get: async () => "",
          set: async (key, value) => {
            settingsCalls.push([key, value]);
          },
        },
      },
      loadModule: async (input) => {
        loads.push(input.entryPath);
        return {
          loadPanel: () => ({ default: () => null }),
          commands: [{ id: "greet", title: "Greet", run: () => undefined }],
          activate: async (ctx: PluginHostContext) => {
            ctx.storage.set("lastNote", "hello from v2 fixture");
            ctx.storage.set("counter", "1");
            expect(ctx.storage.get("lastNote")).toBe("hello from v2 fixture");
            ctx.notify("Hello Panel activated");
            await ctx.settings.set("greeting", "hi");
          },
        };
      },
    });
    const result = await v2.enable("com.example.hello-panel");
    expect(result.ok).toBe(true);
    expect(loads).toEqual([`${FILES_ROOT}/plugins/com.example.hello-panel/index.js`]);
    // R16：v2 运行时以 localStorage 同名键为准
    expect(storage.getItem("app_plugin_storage_v1:com.example.hello-panel:lastNote")).toBe(
      "hello from v2 fixture"
    );
    expect(storage.getItem(v2StorageKey("com.example.hello-panel", "counter"))).toBe("1");
    expect(settingsCalls).toEqual([["plugin_setting:com.example.hello-panel:greeting", "hi"]]);
    expect(notified).toEqual(["Hello Panel activated"]);
    // 启用表持久化
    expect(JSON.parse(storage.getItem(V2_ENABLED_KEY) ?? "{}")).toEqual({
      "com.example.hello-panel": true,
    });
    const record = v2.get("com.example.hello-panel");
    expect(record?.status).toBe("active");
    expect(record?.commands?.map((c) => c.id)).toEqual(["greet"]);
    expect(record?.loadPanel).toBeDefined();
    // 面板定义可用（v2ToV3）
    const defs = v2.panelDefs();
    expect(defs).toHaveLength(1);
    expect(defs[0]?.id).toBe("hello-panel");
    expect(defs[0]?.capabilities).toEqual([
      "ui:notify",
      "ui:navigate",
      "storage:kv",
      "settings:kv",
    ]);
  });

  it("停用：清启用表、状态 idle、panelDefs 不再包含；新实例从 localStorage 读回启用表", async () => {
    const host = seedHostWithV2();
    const storage = memoryStorage();
    const mk = (): V2PluginHost =>
      new V2PluginHost({
        fs: host.host.fs,
        pluginsDir: `${FILES_ROOT}/plugins`,
        storage,
        loadModule: async () => ({ loadPanel: () => ({ default: () => null }) }),
      });
    const a = mk();
    expect((await a.enable("com.example.hello-panel")).ok).toBe(true);
    expect(a.panelDefs()).toHaveLength(1);
    a.disable("com.example.hello-panel");
    expect(a.isEnabled("com.example.hello-panel")).toBe(false);
    expect(a.get("com.example.hello-panel")?.status).toBe("idle");
    expect(a.panelDefs()).toEqual([]);
    const b = mk();
    await b.scan();
    expect(b.isEnabled("com.example.hello-panel")).toBe(false);
  });

  it("激活失败（模块抛错）→ status failed + error；启用表不写入", async () => {
    const host = seedHostWithV2();
    const storage = memoryStorage();
    const v2 = new V2PluginHost({
      fs: host.host.fs,
      pluginsDir: `${FILES_ROOT}/plugins`,
      storage,
      loadModule: async () => ({
        activate: () => {
          throw new Error("boom during activate");
        },
      }),
    });
    const res = await v2.enable("com.example.hello-panel");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("boom during activate");
    expect(v2.get("com.example.hello-panel")?.status).toBe("failed");
    expect(storage.getItem(V2_ENABLED_KEY)).toBeNull();
  });

  it("权限强制（enforce=true）：未声明 storage 调用 ctx.storage 抛「未声明权限：storage」", async () => {
    const host = createMockHost();
    host.setFile(
      `${FILES_ROOT}/plugins/com.example.nostorage/manifest.json`,
      JSON.stringify({
        schemaVersion: 2,
        id: "com.example.nostorage",
        name: "No Storage",
        version: "1.0.0",
        category: "work",
        scope: { level: "top", top: "work" },
        permissions: ["notify"],
        entry: "index.js",
      })
    );
    host.setFile(`${FILES_ROOT}/plugins/com.example.nostorage/index.js`, "export default {}");
    const v2 = new V2PluginHost({
      fs: host.host.fs,
      pluginsDir: `${FILES_ROOT}/plugins`,
      storage: memoryStorage(),
      loadModule: async () => ({
        activate: (ctx: PluginHostContext) => {
          ctx.storage.get("k");
        },
      }),
    });
    const res = await v2.enable("com.example.nostorage");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("未声明权限：storage");
    // 直接构造上下文同样强制
    const ctx = buildV2HostContext(
      { id: "com.example.nostorage", permissions: ["notify"] },
      { storage: memoryStorage() },
      { enforce: true }
    );
    expect(() => ctx.storage.set("k", "v")).toThrow("未声明权限：storage");
    await expect(ctx.http.fetch("https://example.com")).rejects.toThrow("未声明权限：http");
    // 非 https 被拒（已声明 http）
    const ctx2 = buildV2HostContext(
      { id: "com.example.net", permissions: ["http"] },
      {},
      { enforce: true }
    );
    await expect(ctx2.http.fetch("http://example.com")).rejects.toThrow("仅允许 https");
    // notify 未声明 → throw
    expect(() => ctx.notify("x")).not.toThrow();
  });

  it("installWindowPluginRuntime：设置 window.__MYCHAT_PLUGIN_RUNTIME__ = {React, h}", () => {
    const g = globalThis as unknown as { window?: Record<string, unknown> };
    const hadWindow = "window" in g;
    const prev = g.window;
    g.window = {};
    try {
      const fakeReact = { createElement: () => null };
      installWindowPluginRuntime({ React: fakeReact, h: fakeReact.createElement });
      const win = g.window as { __MYCHAT_PLUGIN_RUNTIME__?: { React: unknown; h: unknown } };
      expect(win.__MYCHAT_PLUGIN_RUNTIME__?.React).toBe(fakeReact);
      expect(win.__MYCHAT_PLUGIN_RUNTIME__?.h).toBe(fakeReact.createElement);
    } finally {
      if (hadWindow) g.window = prev;
      else delete g.window;
    }
  });
});

describe("R16 KV 补种（域快照 → localStorage，缺键才写）", () => {
  it("seedV2KvFromSnapshot：只写缺失键、不覆盖已有值、忽略非法行、pluginIds 过滤", () => {
    const storage = memoryStorage({ "app_plugin_storage_v1:com.example.a:keep": "user-value" });
    const snapshot: unknown[] = [
      { pluginId: "com.example.a", key: "keep", ns: "storage", value: "old-snapshot" },
      { pluginId: "com.example.a", key: "fresh", ns: "storage", value: "seeded" },
      { pluginId: "com.example.a", key: "settingKey", ns: "settings", value: "s" },
      { pluginId: "com.example.b", key: "other", ns: "storage", value: "x" },
      { pluginId: "com.example.bad", key: "k", ns: "weird", value: "x" },
      "not-a-record",
    ];
    const res = seedV2KvFromSnapshot(snapshot, { storage, pluginIds: ["com.example.a"] });
    expect(res.seeded.sort()).toEqual([
      "app_plugin_storage_v1:com.example.a:fresh",
      "plugin_setting:com.example.a:settingKey",
    ]);
    expect(res.skipped).toBe(1);
    expect(res.invalid).toBe(2);
    expect(storage.getItem("app_plugin_storage_v1:com.example.a:keep")).toBe("user-value");
    expect(storage.getItem("app_plugin_storage_v1:com.example.b:other")).toBeNull();
    expect(v2KvLocalStorageKey({ pluginId: "p", key: "k", ns: "settings" })).toBe(
      "plugin_setting:p:k"
    );
    expect(normalizeKvSnapshot(snapshot).records).toHaveLength(4);
  });
});

describe(".mychat-plugin 归档导入导出（lib/zip 限额 ≤5MB / ≤200 文件 / 单文件 ≤2MB）", () => {
  const zipBytes = (): Uint8Array =>
    new Uint8Array(readFileSync(path.join(FIXTURES, "zips/v2-hello-panel.mychat-plugin")));

  it("导入夹具 zip → 落盘 <filesRoot>/plugins/<id>/；导出 → <filesRoot>/exports/<id>-<version>.mychat-plugin；再导入往返", async () => {
    const host = createMockHost();
    host.setFile("/picked/v2-hello-panel.mychat-plugin", zipBytes());
    const res = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/v2-hello-panel.mychat-plugin"
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.id).toBe("com.example.hello-panel");
    expect(res.files).toBe(2);
    expect(
      host.getFile(`${FILES_ROOT}/plugins/com.example.hello-panel/manifest.json`)
    ).toBeDefined();
    expect(host.getFile(`${FILES_ROOT}/plugins/com.example.hello-panel/index.js`)).toBeDefined();

    const exported = await exportUserPluginArchive(host.host.fs, FILES_ROOT, {
      id: "com.example.hello-panel",
      version: "1.0.0",
      source: "user",
    });
    expect(exported.ok).toBe(true);
    const exportPath = exported.ok ? exported.path : "";
    expect(exportPath).toBe(`${FILES_ROOT}/exports/com.example.hello-panel-1.0.0.mychat-plugin`);
    const exportedBytes = host.getFile(exportPath);
    expect(exportedBytes).toBeDefined();

    // 往返：新宿主导入导出的 zip
    const host2 = createMockHost();
    host2.setFile("/picked/roundtrip.mychat-plugin", exportedBytes as Uint8Array);
    const again = await importUserPluginArchive(
      host2.host.fs,
      FILES_ROOT,
      "/picked/roundtrip.mychat-plugin"
    );
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.id).toBe("com.example.hello-panel");
  });

  it("拒绝：与内置面板 id 冲突 / 已存在 / SCHEMA_TOO_NEW / 缺 manifest / 非 zip", async () => {
    const host = createMockHost();
    host.setFile("/picked/v2.mychat-plugin", zipBytes());
    const withExisting = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/v2.mychat-plugin",
      {
        existingPluginIds: ["com.example.hello-panel"],
      }
    );
    expect(withExisting.ok).toBe(false);
    if (!withExisting.ok) expect(withExisting.code).toBe("EXISTS");

    // 与内置面板 id 冲突（id = dashboard）
    const enc = new TextEncoder();
    const builtinManifest = JSON.stringify({
      schemaVersion: 2,
      id: "dashboard",
      name: "Fake Dashboard",
      version: "1.0.0",
      category: "work",
      scope: { level: "top", top: "work" },
      permissions: [],
      entry: "index.js",
    });
    const conflictZip = await zipFiles([
      { name: "manifest.json", data: enc.encode(builtinManifest) },
      { name: "index.js", data: enc.encode("export default {}") },
    ]);
    host.setFile("/picked/conflict.mychat-plugin", conflictZip);
    const conflict = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/conflict.mychat-plugin"
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.code).toBe("EXISTS");

    // SCHEMA_TOO_NEW：manifest.schemaVersion = 3
    const tooNewManifest = JSON.stringify({
      schemaVersion: 3,
      id: "com.example.future",
      name: "Future",
      version: "1.0.0",
      category: "work",
      scope: { level: "top", top: "work" },
      permissions: [],
      entry: "index.js",
    });
    const tooNewZip = await zipFiles([
      { name: "manifest.json", data: enc.encode(tooNewManifest) },
      { name: "index.js", data: enc.encode("export default {}") },
    ]);
    host.setFile("/picked/future.mychat-plugin", tooNewZip);
    const tooNew = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/future.mychat-plugin"
    );
    expect(tooNew.ok).toBe(false);
    if (!tooNew.ok) expect(tooNew.code).toBe("SCHEMA_TOO_NEW");

    // 非 zip / 缺 manifest / 含不允许路径
    host.setFile("/picked/notzip.mychat-plugin", enc.encode("plain text"));
    const notZip = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/notzip.mychat-plugin"
    );
    expect(notZip.ok).toBe(false);
    const noManifestZip = await zipFiles([{ name: "index.js", data: enc.encode("x") }]);
    host.setFile("/picked/nomani.mychat-plugin", noManifestZip);
    const noManifest = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/nomani.mychat-plugin"
    );
    expect(noManifest.ok).toBe(false);
    const evilPathZip = await zipFiles([
      {
        name: "manifest.json",
        data: enc.encode(JSON.stringify({ ...JSON.parse(builtinManifest), id: "com.example.ok" })),
      },
      { name: "index.js", data: enc.encode("x") },
      { name: "lib/hidden.js", data: enc.encode("x") },
    ]);
    host.setFile("/picked/evilpath.mychat-plugin", evilPathZip);
    const evilPath = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/evilpath.mychat-plugin"
    );
    expect(evilPath.ok).toBe(false);
    if (!evilPath.ok) expect(evilPath.error).toContain("不允许的路径");
  });

  it("zip 超限：单文件 >2MB 被拒；条目数 >200 被拒；总量 >5MB 被拒", async () => {
    const enc = new TextEncoder();
    const manifest = enc.encode(
      JSON.stringify({
        schemaVersion: 2,
        id: "com.example.big",
        name: "Big",
        version: "1.0.0",
        category: "work",
        scope: { level: "top", top: "work" },
        permissions: [],
        entry: "index.js",
      })
    );
    const bigFile = new Uint8Array(2 * 1024 * 1024 + 10).fill(65);
    const single = await zipFiles([
      { name: "manifest.json", data: manifest },
      { name: "index.js", data: bigFile },
    ]);
    const host = createMockHost();
    host.setFile("/picked/single.mychat-plugin", single);
    const r1 = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/single.mychat-plugin"
    );
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.code).toBe("ZIP_TOO_LARGE");

    const many: { name: string; data: Uint8Array }[] = [
      { name: "manifest.json", data: manifest },
      { name: "index.js", data: enc.encode("x") },
    ];
    for (let i = 0; i < 205; i += 1) many.push({ name: `assets/f${i}.txt`, data: enc.encode("x") });
    const manyZip = await zipFiles(many);
    host.setFile("/picked/many.mychat-plugin", manyZip);
    const r2 = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/many.mychat-plugin"
    );
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.code).toBe("ZIP_TOO_LARGE");

    const chunk = new Uint8Array(1.9 * 1024 * 1024).fill(66);
    const totalZip = await zipFiles([
      { name: "manifest.json", data: manifest },
      { name: "index.js", data: enc.encode("x") },
      { name: "assets/a.bin", data: chunk },
      { name: "assets/b.bin", data: chunk },
      { name: "assets/c.bin", data: chunk },
    ]);
    host.setFile("/picked/total.mychat-plugin", totalZip);
    const r3 = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/total.mychat-plugin"
    );
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.code).toBe("ZIP_TOO_LARGE");
  });

  it("normalizeZipRoot：根层 manifest 直接使用；唯一顶层目录剥前缀；多顶层拒绝", () => {
    const m = new Map<string, Uint8Array>([
      ["manifest.json", new Uint8Array([1])],
      ["index.js", new Uint8Array([2])],
    ]);
    expect(normalizeZipRoot(m)?.has("index.js")).toBe(true);
    const wrapped = new Map<string, Uint8Array>([
      ["pkg/manifest.json", new Uint8Array([1])],
      ["pkg/index.js", new Uint8Array([2])],
    ]);
    const stripped = normalizeZipRoot(wrapped);
    expect(stripped?.has("manifest.json")).toBe(true);
    expect(stripped?.has("index.js")).toBe(true);
    const multi = new Map<string, Uint8Array>([
      ["a/manifest.json", new Uint8Array([1])],
      ["b/index.js", new Uint8Array([2])],
    ]);
    expect(normalizeZipRoot(multi)).toBeNull();
  });
});
