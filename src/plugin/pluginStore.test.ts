// @vitest-environment jsdom
// plugin/pluginStore.test.ts — 安装 / 启停持久化 / 卸载（localStorage 兜底路径）
//
// 后端 plugin_* 命令尚未就绪：这里把 IPC 全部 mock 成 reject，验证 store 的
// 兜底行为——安装不丢、启停可恢复、卸载不因后端不可用而复活。

import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/lib/ipc/plugin", () => ({
  pluginList: vi.fn(async () => {
    throw new Error("backend unavailable");
  }),
  pluginSave: vi.fn(async () => {
    throw new Error("backend unavailable");
  }),
  pluginDelete: vi.fn(async () => {
    throw new Error("backend unavailable");
  }),
}));

import { usePluginStore } from "@/stores/usePluginStore";
import { pluginAPI } from "@/plugin/PluginHost";
import { validatePluginManifest } from "./schema";
import { MAX_PLUGIN_BYTES } from "./install";

const ID = "test.demo";

function manifestJson(overrides: Record<string, unknown> = {}): string {
  const result = validatePluginManifest({
    schemaVersion: 1,
    id: ID,
    name: "Demo",
    version: "1.0.0",
    description: "demo plugin",
    author: "tester",
    commands: [{ name: "hello", template: "hi {{args}}" }],
    ...overrides,
  });
  if (!result.ok) throw new Error(result.errors.join("\n"));
  return JSON.stringify(result.value);
}

function cachedRecords(): Array<Record<string, unknown>> {
  const raw = localStorage.getItem("plugin_records_v1");
  return raw ? (JSON.parse(raw) as Array<Record<string, unknown>>) : [];
}

beforeEach(() => {
  localStorage.clear();
  for (const plugin of pluginAPI.listPlugins()) {
    if (plugin.declarative) pluginAPI.remove(plugin.manifest.id);
    else if (plugin.enabled) pluginAPI.deactivate(plugin.manifest.id);
  }
  usePluginStore.setState({
    plugins: [],
    records: [],
    storage: "detecting",
    loading: false,
    lastError: null,
  });
});

describe("installJson", () => {
  it("安装合法插件：注册到 Host、写入本地缓存、默认停用", async () => {
    const result = await usePluginStore.getState().installJson(manifestJson());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.replaced).toBe(false);

    const record = usePluginStore.getState().records.find((r) => r.id === ID);
    expect(record?.enabled).toBe(false);
    expect(pluginAPI.getPlugin(ID)).toBeDefined();
    expect(pluginAPI.getPlugin(ID)?.enabled).toBe(false);
    expect(usePluginStore.getState().plugins.some((p) => p.manifest.id === ID)).toBe(true);
    expect(cachedRecords()).toHaveLength(1);
  });

  it("非法 JSON 返回逐条错误，不注册", async () => {
    const result = await usePluginStore.getState().installJson('{"schemaVersion":2}');
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(pluginAPI.getPlugin(ID)).toBeUndefined();
  });

  it("超过大小上限的文本直接拒绝", async () => {
    const result = await usePluginStore.getState().installJson("x".repeat(MAX_PLUGIN_BYTES + 1));
    expect(result.ok).toBe(false);
    expect(result.errors.join("")).toContain("上限");
  });

  it("拒绝与内置插件同 id 的清单", async () => {
    const result = await usePluginStore
      .getState()
      .installJson(manifestJson({ id: "builtin-translator" }));
    expect(result.ok).toBe(false);
    expect(result.errors.join("")).toContain("内置插件冲突");
  });

  it("重复安装同一 id 视为更新，并保留启停状态", async () => {
    await usePluginStore.getState().installJson(manifestJson());
    usePluginStore.getState().toggle(ID);
    expect(pluginAPI.getPlugin(ID)?.enabled).toBe(true);

    const result = await usePluginStore.getState().installJson(manifestJson({ version: "2.0.0" }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.replaced).toBe(true);

    const records = usePluginStore.getState().records.filter((r) => r.id === ID);
    expect(records).toHaveLength(1);
    expect(records[0]?.version).toBe("2.0.0");
    expect(records[0]?.enabled).toBe(true);
    expect(pluginAPI.getPlugin(ID)?.enabled).toBe(true);
  });
});

describe("installUrl", () => {
  it("非 https URL 被拒绝且不触发 fetch", async () => {
    const fetchSpy = vi.fn();
    const original = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const result = await usePluginStore.getState().installUrl("http://example.com/p.json");
      expect(result.ok).toBe(false);
      expect(result.errors.join("")).toContain("https");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("启停持久化", () => {
  it("toggle 同时写入 plugin_enabled 与记录 enabled，load() 可恢复", async () => {
    await usePluginStore.getState().installJson(manifestJson());
    usePluginStore.getState().toggle(ID);

    expect(JSON.parse(localStorage.getItem("plugin_enabled") ?? "[]")).toContain(ID);
    expect(cachedRecords()[0]?.["enabled"]).toBe(true);

    // 模拟重启：内存里先关掉，再走同步 load()
    pluginAPI.deactivate(ID);
    usePluginStore.setState({ plugins: [] });
    usePluginStore.getState().load();

    expect(pluginAPI.getPlugin(ID)?.enabled).toBe(true);
  });

  it("只有记录 enabled=true（旧启动没写 plugin_enabled）时也能恢复", async () => {
    await usePluginStore.getState().installJson(manifestJson());
    usePluginStore.getState().toggle(ID);
    localStorage.removeItem("plugin_enabled");

    pluginAPI.deactivate(ID);
    usePluginStore.getState().load();

    expect(pluginAPI.getPlugin(ID)?.enabled).toBe(true);
  });

  it("toggle 后的插件能执行声明式命令", async () => {
    await usePluginStore.getState().installJson(manifestJson());
    usePluginStore.getState().toggle(ID);

    await expect(pluginAPI.executeCommand("hello", "world")).resolves.toBe("hi world");
  });
});

describe("卸载", () => {
  it("从 Host 与缓存移除；后端删除失败时写墓碑，避免 refresh 复活", async () => {
    await usePluginStore.getState().installJson(manifestJson());
    usePluginStore.getState().toggle(ID);

    await usePluginStore.getState().remove(ID);

    expect(pluginAPI.getPlugin(ID)).toBeUndefined();
    expect(usePluginStore.getState().records.find((r) => r.id === ID)).toBeUndefined();
    expect(cachedRecords()).toEqual([]);
    expect(JSON.parse(localStorage.getItem("plugin_enabled") ?? "[]")).not.toContain(ID);
    expect(JSON.parse(localStorage.getItem("plugin_deleted_ids_v1") ?? "[]")).toContain(ID);
  });

  it("重新安装同一 id 会清除墓碑", async () => {
    await usePluginStore.getState().installJson(manifestJson());
    await usePluginStore.getState().remove(ID);
    await usePluginStore.getState().installJson(manifestJson());

    expect(JSON.parse(localStorage.getItem("plugin_deleted_ids_v1") ?? "[]")).not.toContain(ID);
    expect(usePluginStore.getState().records.find((r) => r.id === ID)).toBeDefined();
  });

  it("内置插件不可卸载", async () => {
    await usePluginStore.getState().remove("builtin-translator");
    expect(pluginAPI.getPlugin("builtin-translator")).toBeDefined();
    expect(usePluginStore.getState().lastError).toContain("内置插件");
  });
});
