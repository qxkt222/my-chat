// plugins/plugin-archive.test.ts — .mychat-plugin zip 导入导出（契约 §5.1）
//
// 用内存文件系统 mock @/lib/ipc/fs：listDir 目录存在才返回；文件路径 listDir 抛错
// （与 Rust list_dir 行为一致）。zipFiles/unzip 走真实实现，验证 roundtrip。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fs = vi.hoisted(() => ({
  getAppDir: vi.fn<() => Promise<string>>(),
  listDir: vi.fn<(path: string) => Promise<string[]>>(),
  readFileBytes: vi.fn<(path: string) => Promise<string>>(),
  writeFileBytes: vi.fn<(path: string, data: string) => Promise<void>>(),
  createDir: vi.fn<(path: string) => Promise<void>>(),
  deleteItem: vi.fn<(path: string) => Promise<void>>(),
}));
vi.mock("@/lib/ipc/fs", () => fs);

import { unzip, zipFiles, type ZipEntryInput } from "@/lib/zip";
import { registerBuiltinPanels } from "./builtin";
import { exportUserPlugin, importUserPluginZip } from "./plugin-archive";
import { getPlugin, registerBuiltin, resetRegistry } from "./registry";
import type { BuiltinPlugin, PluginManifestV2 } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();

function encodeBase64(data: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < data.length; i += 0x8000) {
    binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// ── 内存文件系统 ─────────────────────────────────────────

let files: Map<string, Uint8Array>;
let dirs: Map<string, Set<string>>;
let deleted: string[];

function parentOf(p: string): string {
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

function nameOf(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}

function ensureDirChain(path: string): void {
  let cur = path;
  for (;;) {
    if (!dirs.has(cur)) dirs.set(cur, new Set());
    const parent = parentOf(cur);
    if (parent === cur) break;
    const set = dirs.get(parent) ?? new Set<string>();
    set.add(nameOf(cur));
    dirs.set(parent, set);
    cur = parent;
  }
}

function memAddFile(path: string, data: Uint8Array): void {
  files.set(path, data);
  const parent = parentOf(path);
  ensureDirChain(parent);
  dirs.get(parent)?.add(nameOf(path));
}

function memAddDir(path: string): void {
  ensureDirChain(path);
}

function memText(path: string, text: string): void {
  memAddFile(path, enc.encode(text));
}

function installMemFs(): void {
  fs.getAppDir.mockResolvedValue("/app");
  fs.listDir.mockImplementation(async (path) => {
    const set = dirs.get(path);
    if (!set) throw new Error(`List dir error: ${path}`);
    return [...set];
  });
  fs.readFileBytes.mockImplementation(async (path) => {
    const data = files.get(path);
    if (!data) throw new Error(`File not found: ${path}`);
    return encodeBase64(data);
  });
  fs.writeFileBytes.mockImplementation(async (path, b64) => {
    memAddFile(path, decodeBase64(b64));
  });
  fs.createDir.mockImplementation(async (path) => {
    memAddDir(path);
  });
  fs.deleteItem.mockImplementation(async (path) => {
    deleted.push(path);
    for (const key of [...files.keys()]) {
      if (key === path || key.startsWith(`${path}/`)) files.delete(key);
    }
    for (const key of [...dirs.keys()]) {
      if (key === path || key.startsWith(`${path}/`)) dirs.delete(key);
    }
    const parent = parentOf(path);
    dirs.get(parent)?.delete(nameOf(path));
  });
}

// ── 测试数据 ─────────────────────────────────────────────

function manifestObj(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 2,
    id,
    name: `Plugin ${id}`,
    version: "1.0.0",
    category: "work",
    scope: { level: "top", top: "work" },
    ...over,
  };
}

function manifestText(id: string, over: Record<string, unknown> = {}): string {
  return JSON.stringify(manifestObj(id, over), null, 2);
}

function registerUserPlugin(id: string, version = "1.0.0"): void {
  const manifest: PluginManifestV2 = {
    schemaVersion: 2,
    id,
    name: `Plugin ${id}`,
    version,
    category: "work",
    scope: { level: "top", top: "work" },
    panel: { group: "工具" },
  };
  const plugin: BuiltinPlugin = { source: "user", manifest };
  registerBuiltin(plugin, { replace: true });
}

function zipEntry(name: string, text: string): ZipEntryInput {
  return { name, data: enc.encode(text) };
}

async function makeZip(entries: ZipEntryInput[]): Promise<Uint8Array> {
  return zipFiles(entries, { deflate: true });
}

const VALID_ENTRY = `export async function loadPanel() { return { default: () => null }; }\n`;

beforeEach(() => {
  vi.clearAllMocks();
  files = new Map();
  dirs = new Map();
  deleted = [];
  resetRegistry();
  registerBuiltinPanels();
  installMemFs();
  memAddDir("/app/plugins");
  memAddDir("/app/exports");
});

afterEach(() => {
  resetRegistry();
});

// ── 导出 ─────────────────────────────────────────────────

describe("exportUserPlugin", () => {
  it("导出 user 插件：zip 字节可解出原文件，路径为 <appDir>/exports/<id>-<version>.mychat-plugin", async () => {
    registerUserPlugin("my-plugin", "1.0.0");
    memText("/app/plugins/my-plugin/manifest.json", manifestText("my-plugin"));
    memText("/app/plugins/my-plugin/index.js", VALID_ENTRY);
    memText("/app/plugins/my-plugin/assets/logo.txt", "hello asset");

    const res = await exportUserPlugin("my-plugin");
    expect(res).toEqual({ ok: true, path: "/app/exports/my-plugin-1.0.0.mychat-plugin" });

    const written = files.get("/app/exports/my-plugin-1.0.0.mychat-plugin");
    expect(written).toBeTruthy();
    const unzipped = await unzip(written as Uint8Array);
    expect([...unzipped.keys()].sort()).toEqual(["assets/logo.txt", "index.js", "manifest.json"]);
    expect(dec.decode(unzipped.get("manifest.json"))).toBe(manifestText("my-plugin"));
    expect(dec.decode(unzipped.get("index.js"))).toBe(VALID_ENTRY);
    expect(dec.decode(unzipped.get("assets/logo.txt"))).toBe("hello asset");
  });

  it("非 user 插件（builtin / 不存在）拒绝导出", async () => {
    await expect(exportUserPlugin("chat")).resolves.toEqual({
      ok: false,
      error: "仅支持导出用户插件",
    });
    await expect(exportUserPlugin("no-such")).resolves.toEqual({
      ok: false,
      error: "仅支持导出用户插件",
    });
  });

  it("源目录 listDir 失败时返回错误", async () => {
    registerUserPlugin("broken");
    const res = await exportUserPlugin("broken");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("List dir error");
  });

  it("version 非法（含 / 与 ..）回退 0.0.0：导出路径仍在 exports 下且不写出其它目录", async () => {
    registerUserPlugin("trav", "x/../../exports/other");
    memText("/app/plugins/trav/manifest.json", manifestText("trav"));
    memText("/app/plugins/trav/index.js", VALID_ENTRY);

    const res = await exportUserPlugin("trav");
    expect(res).toEqual({ ok: true, path: "/app/exports/trav-0.0.0.mychat-plugin" });
    if (res.ok) {
      expect(res.path.startsWith("/app/exports/")).toBe(true);
      expect(res.path).not.toContain("..");
    }
    expect(files.has("/app/exports/other.mychat-plugin")).toBe(false);
    expect(files.has("/app/exports/trav-0.0.0.mychat-plugin")).toBe(true);
  });

  it("大写 / 长 id（符合 PLUGIN_ID_RE）可正常导出", async () => {
    const longId = "Long_" + "x".repeat(40);
    for (const id of ["Bad_Id", longId]) {
      registerUserPlugin(id);
      memText(`/app/plugins/${id}/manifest.json`, manifestText(id));
      memText(`/app/plugins/${id}/index.js`, VALID_ENTRY);
      const res = await exportUserPlugin(id);
      expect(res, id).toEqual({ ok: true, path: `/app/exports/${id}-1.0.0.mychat-plugin` });
      expect(files.has(`/app/exports/${id}-1.0.0.mychat-plugin`)).toBe(true);
    }
  });

  it("id 含路径分隔符 / .. 时拒绝导出", async () => {
    for (const badId of ["bad/id", "a/../b", "bad\\id"]) {
      registerUserPlugin(badId);
      const res = await exportUserPlugin(badId);
      expect(res, badId).toEqual({ ok: false, error: "插件 id 非法，无法导出" });
    }
    expect([...files.keys()].some((k) => k.startsWith("/app/exports/"))).toBe(false);
  });
});

// ── 导入 ─────────────────────────────────────────────────

describe("importUserPluginZip", () => {
  it("roundtrip：真实 zip → 导入写入 <appDir>/plugins/<id>/（含 assets），返回 id", async () => {
    const zip = await makeZip([
      zipEntry("manifest.json", manifestText("round-plugin", { description: "demo" })),
      zipEntry("index.js", VALID_ENTRY),
      zipEntry("assets/icon.txt", "icon-bytes"),
    ]);
    memAddFile("/tmp/pkg.mychat-plugin", zip);

    const res = await importUserPluginZip("/tmp/pkg.mychat-plugin");
    expect(res).toEqual({ ok: true, id: "round-plugin" });
    expect(
      dec.decode(files.get("/app/plugins/round-plugin/manifest.json") ?? new Uint8Array())
    ).toBe(manifestText("round-plugin", { description: "demo" }));
    expect(dec.decode(files.get("/app/plugins/round-plugin/index.js") ?? new Uint8Array())).toBe(
      VALID_ENTRY
    );
    expect(
      dec.decode(files.get("/app/plugins/round-plugin/assets/icon.txt") ?? new Uint8Array())
    ).toBe("icon-bytes");
    expect(fs.createDir).toHaveBeenCalledWith("/app/plugins/round-plugin");
    // 只以 <appDir>/plugins/<id> 调用 createDir；不再尝试创建 plugins 根
    // （保护程序规则 0 永远拒绝创建 <app_data>/plugins 根）。
    expect(fs.createDir).toHaveBeenCalledTimes(1);
    expect(fs.createDir).not.toHaveBeenCalledWith("/app/plugins");
  });

  it("唯一顶层目录包裹（pkg/...）时剥前缀导入", async () => {
    const zip = await makeZip([
      zipEntry("pkg/manifest.json", manifestText("wrapped")),
      zipEntry("pkg/index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/wrapped.mychat-plugin", zip);

    const res = await importUserPluginZip("/tmp/wrapped.mychat-plugin");
    expect(res).toEqual({ ok: true, id: "wrapped" });
    expect(files.has("/app/plugins/wrapped/index.js")).toBe(true);
  });

  it("缺 manifest.json 报错", async () => {
    const zip = await makeZip([zipEntry("index.js", VALID_ENTRY)]);
    memAddFile("/tmp/nomani.mychat-plugin", zip);
    const res = await importUserPluginZip("/tmp/nomani.mychat-plugin");
    expect(res).toEqual({ ok: false, error: "压缩包缺少 manifest.json" });
  });

  it("manifest.json 坏 JSON 报错", async () => {
    const zip = await makeZip([
      zipEntry("manifest.json", "{ not json"),
      zipEntry("index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/badjson.mychat-plugin", zip);
    const res = await importUserPluginZip("/tmp/badjson.mychat-plugin");
    expect(res).toEqual({ ok: false, error: "manifest.json 不是合法 JSON" });
  });

  it("manifest 校验失败：拼接 errors", async () => {
    const zip = await makeZip([
      zipEntry("manifest.json", manifestText("bad-schema", { schemaVersion: 1 })),
      zipEntry("index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/badschema.mychat-plugin", zip);
    const res = await importUserPluginZip("/tmp/badschema.mychat-plugin");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("schemaVersion 必须为 2");
  });

  it("user manifest 含 commands 时拒绝（错误拼接入口 JS 导出提示）", async () => {
    const zip = await makeZip([
      zipEntry(
        "manifest.json",
        manifestText("has-commands", { commands: [{ id: "x", title: "X" }] })
      ),
      zipEntry("index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/hascommands.mychat-plugin", zip);
    const res = await importUserPluginZip("/tmp/hascommands.mychat-plugin");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("不得包含 commands/tools");
  });

  it("缺少入口文件报错", async () => {
    const zip = await makeZip([
      zipEntry("manifest.json", manifestText("no-entry", { entry: "main.js" })),
      zipEntry("index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/noentry.mychat-plugin", zip);
    const res = await importUserPluginZip("/tmp/noentry.mychat-plugin");
    expect(res).toEqual({ ok: false, error: "压缩包缺少入口文件：main.js" });
  });

  it("id 与内置插件冲突时拒绝", async () => {
    const zip = await makeZip([
      zipEntry("manifest.json", manifestText("chat")),
      zipEntry("index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/builtin.mychat-plugin", zip);
    const res = await importUserPluginZip("/tmp/builtin.mychat-plugin");
    expect(res).toEqual({ ok: false, error: "与内置插件 id 冲突" });
    expect(getPlugin("chat")?.source).toBe("builtin");
  });

  it("panel.id 命中内置面板（chat / settings）时拒绝", async () => {
    for (const panelId of ["chat", "settings"]) {
      const zip = await makeZip([
        zipEntry("manifest.json", manifestText("evil", { panel: { id: panelId } })),
        zipEntry("index.js", VALID_ENTRY),
      ]);
      memAddFile(`/tmp/panel-${panelId}.mychat-plugin`, zip);
      const res = await importUserPluginZip(`/tmp/panel-${panelId}.mychat-plugin`);
      expect(res, panelId).toEqual({ ok: false, error: "插件 panel.id 与内置面板冲突" });
      expect(files.has("/app/plugins/evil/manifest.json")).toBe(false);
    }
  });

  it("panel.id 与已存在的其它 user 插件面板冲突时拒绝", async () => {
    registerUserPlugin("owner");
    const zip = await makeZip([
      zipEntry("manifest.json", manifestText("intruder", { panel: { id: "owner" } })),
      zipEntry("index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/intruder.mychat-plugin", zip);
    await expect(importUserPluginZip("/tmp/intruder.mychat-plugin")).resolves.toEqual({
      ok: false,
      error: "插件 panel.id 与已存在面板冲突：owner",
    });
  });

  it("id 已存在（已注册 user 插件或目录存在）时拒绝", async () => {
    const zip = await makeZip([
      zipEntry("manifest.json", manifestText("dup")),
      zipEntry("index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/dup.mychat-plugin", zip);

    // 已注册 user 插件
    registerUserPlugin("dup");
    await expect(importUserPluginZip("/tmp/dup.mychat-plugin")).resolves.toEqual({
      ok: false,
      error: "插件 dup 已存在，请先删除",
    });

    // 未注册但目录已存在
    resetRegistry();
    registerBuiltinPanels();
    memAddDir("/app/plugins/dup");
    await expect(importUserPluginZip("/tmp/dup.mychat-plugin")).resolves.toEqual({
      ok: false,
      error: "插件 dup 已存在，请先删除",
    });
  });

  it("已存在目录时按大小写不敏感比较（已有 Foo 目录 → 导入 foo 拒绝）", async () => {
    const zip = await makeZip([
      zipEntry("manifest.json", manifestText("foo")),
      zipEntry("index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/foo.mychat-plugin", zip);
    memAddDir("/app/plugins/Foo");
    await expect(importUserPluginZip("/tmp/foo.mychat-plugin")).resolves.toEqual({
      ok: false,
      error: "插件 foo 已存在，请先删除",
    });
    expect(files.has("/app/plugins/foo/manifest.json")).toBe(false);
  });

  it("包内出现不允许的路径条目时拒绝", async () => {
    const zip = await makeZip([
      zipEntry("manifest.json", manifestText("evil")),
      zipEntry("index.js", VALID_ENTRY),
      zipEntry("other/file.txt", "nope"),
    ]);
    memAddFile("/tmp/evil.mychat-plugin", zip);
    const res = await importUserPluginZip("/tmp/evil.mychat-plugin");
    expect(res).toEqual({ ok: false, error: "压缩包含不允许的路径：other/file.txt" });
    expect(files.has("/app/plugins/evil/manifest.json")).toBe(false);
  });

  it("写盘失败透传错误文本并 deleteItem 兜底清理", async () => {
    const zip = await makeZip([
      zipEntry("manifest.json", manifestText("fail-plugin")),
      zipEntry("index.js", VALID_ENTRY),
    ]);
    memAddFile("/tmp/fail.mychat-plugin", zip);
    fs.writeFileBytes.mockRejectedValueOnce(new Error("正常模式下拒绝写入插件目录"));

    const res = await importUserPluginZip("/tmp/fail.mychat-plugin");
    expect(res).toEqual({ ok: false, error: "正常模式下拒绝写入插件目录" });
    expect(fs.deleteItem).toHaveBeenCalledWith("/app/plugins/fail-plugin");
  });

  it("坏 zip 字节（unzip 失败）返回错误", async () => {
    memText("/tmp/garbage.mychat-plugin", "not a zip");
    const res = await importUserPluginZip("/tmp/garbage.mychat-plugin");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("zip");
  });
});
