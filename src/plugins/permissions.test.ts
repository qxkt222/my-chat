// @vitest-environment jsdom
// plugins/permissions.test.ts — 权限词表、宿主 ctx 能力与 enforce 行为（契约 §3）
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toastMock = vi.hoisted(() => ({ showToast: vi.fn() }));
const dbMock = vi.hoisted(() => ({
  dbGetSetting: vi.fn<(key: string) => Promise<string>>(),
  dbSaveSetting: vi.fn<(key: string, value: string) => Promise<void>>(),
}));
vi.mock("@/components/ui/Toast", () => toastMock);
vi.mock("@/lib/ipc/db", () => dbMock);

import {
  PLUGIN_PERMISSIONS,
  PERMISSION_LABEL_KEY,
  buildPluginHostContext,
  hasPermission,
  isPluginPermission,
  missingPermissions,
  type PluginPermission,
} from "./permissions";
import { useNavStore } from "@/router/useNavStore";
import type { PluginManifestV2 } from "./types";

function manifest(id: string, permissions?: string[]): PluginManifestV2 {
  return {
    schemaVersion: 2,
    id,
    name: id,
    version: "1.0.0",
    category: "work",
    scope: { level: "top", top: "work" },
    ...(permissions !== undefined ? { permissions } : {}),
  };
}

const ALL_PERMS: string[] = [...PLUGIN_PERMISSIONS];
const enc = new TextEncoder();

let navigateMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  navigateMock = vi.fn();
  useNavStore.setState({ navigate: navigateMock as never });
  dbMock.dbGetSetting.mockResolvedValue("");
  dbMock.dbSaveSetting.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("权限词表与判定", () => {
  it("PLUGIN_PERMISSIONS 词表与 isPluginPermission", () => {
    expect(PLUGIN_PERMISSIONS).toEqual(["notify", "navigate", "storage", "http", "settings"]);
    for (const p of PLUGIN_PERMISSIONS) expect(isPluginPermission(p)).toBe(true);
    expect(isPluginPermission("fs:read")).toBe(false);
    expect(isPluginPermission("")).toBe(false);
  });

  it("hasPermission / missingPermissions 按 manifest.permissions 判定", () => {
    const m = manifest("p", ["notify", "storage"]);
    expect(hasPermission(m, "notify")).toBe(true);
    expect(hasPermission(m, "http")).toBe(false);
    expect(hasPermission(manifest("none"), "notify")).toBe(false);
    expect(missingPermissions(m, "http")).toBe(true);
    expect(missingPermissions(m, "storage")).toBe(false);
  });

  it("PERMISSION_LABEL_KEY 覆盖全部权限词", () => {
    for (const p of PLUGIN_PERMISSIONS) {
      expect(PERMISSION_LABEL_KEY[p]).toBe(`plugins.permission.${p}`);
    }
  });
});

describe("enforce：未声明权限抛错 vs 已声明通过", () => {
  it("未声明权限：各能力调用均抛「未声明权限：<perm>」", async () => {
    const ctx = buildPluginHostContext(manifest("locked"), { enforce: true });
    expect(() => ctx.notify("hi")).toThrow("插件「locked」未声明权限：notify");
    expect(() => ctx.navigate("chat")).toThrow("插件「locked」未声明权限：navigate");
    expect(() => ctx.storage.get("k")).toThrow("插件「locked」未声明权限：storage");
    expect(() => ctx.storage.set("k", "v")).toThrow("插件「locked」未声明权限：storage");
    expect(() => ctx.storage.remove("k")).toThrow("插件「locked」未声明权限：storage");
    await expect(ctx.http.fetch("https://example.com")).rejects.toThrow(
      "插件「locked」未声明权限：http"
    );
    await expect(ctx.settings.get("k")).rejects.toThrow("插件「locked」未声明权限：settings");
    await expect(ctx.settings.set("k", "v")).rejects.toThrow("插件「locked」未声明权限：settings");
    expect(toastMock.showToast).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("enforce 缺省 false：未声明权限也能用", () => {
    const ctx = buildPluginHostContext(manifest("builtin-like"));
    expect(() => ctx.notify("hi")).not.toThrow();
    expect(toastMock.showToast).toHaveBeenCalledWith("info", "hi");
    expect(() => ctx.storage.set("k", "v")).not.toThrow();
  });

  it("声明全部权限后各能力放行", async () => {
    const fetchMock = vi.fn(async () => ({
      status: 200,
      type: "basic",
      text: async () => "ok",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = buildPluginHostContext(manifest("full", ALL_PERMS), { enforce: true });
    expect(() => ctx.notify("hello")).not.toThrow();
    expect(toastMock.showToast).toHaveBeenCalledWith("info", "hello");
    ctx.navigate("chat");
    expect(navigateMock).toHaveBeenCalledWith("chat");
    ctx.storage.set("k", "v");
    expect(ctx.storage.get("k")).toBe("v");
    await expect(ctx.http.fetch("https://example.com")).resolves.toEqual({
      status: 200,
      text: "ok",
    });
    dbMock.dbGetSetting.mockResolvedValueOnce("saved");
    await expect(ctx.settings.get("k")).resolves.toBe("saved");
    await expect(ctx.settings.set("k", "v")).resolves.toBeUndefined();
  });
});

describe("notify / navigate", () => {
  it("notify 走 showToast('info', msg)", () => {
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    ctx.notify("消息");
    expect(toastMock.showToast).toHaveBeenCalledWith("info", "消息");
  });

  it("navigate 只对已注册面板调用 useNavStore.navigate，未注册忽略", () => {
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    ctx.navigate("chat");
    expect(navigateMock).toHaveBeenCalledWith("chat");
    navigateMock.mockClear();
    ctx.navigate("not-a-panel");
    ctx.navigate("");
    expect(navigateMock).not.toHaveBeenCalled();
  });
});

describe("storage", () => {
  it("按 pluginId 命名空间读写删（app_plugin_storage_v1:<id>:<key>）", () => {
    const ctx = buildPluginHostContext(manifest("plug-a", ALL_PERMS), { enforce: true });
    expect(ctx.storage.get("token")).toBeNull();
    ctx.storage.set("token", "abc");
    expect(localStorage.getItem("app_plugin_storage_v1:plug-a:token")).toBe("abc");
    expect(ctx.storage.get("token")).toBe("abc");

    // 其它插件读不到
    const other = buildPluginHostContext(manifest("plug-b", ALL_PERMS), { enforce: true });
    expect(other.storage.get("token")).toBeNull();

    ctx.storage.remove("token");
    expect(ctx.storage.get("token")).toBeNull();
    expect(localStorage.getItem("app_plugin_storage_v1:plug-a:token")).toBeNull();
  });

  it("非法 key 抛错（空 / 含冒号 / 超长 / 非法字符）", () => {
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    for (const bad of ["", "a:b", "a/b", "a b", "中文", "x".repeat(65)]) {
      expect(() => ctx.storage.get(bad), bad).toThrow(/key 非法/);
      expect(() => ctx.storage.set(bad, "v"), bad).toThrow(/key 非法/);
      expect(() => ctx.storage.remove(bad), bad).toThrow(/key 非法/);
    }
  });

  it("值必须为字符串且 ≤64KB", () => {
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    expect(() => ctx.storage.set("k", 123 as unknown as string)).toThrow(/字符串/);
    expect(() => ctx.storage.set("k", "x".repeat(64 * 1024 + 1))).toThrow(/64KB/);
    expect(() => ctx.storage.set("k", "x".repeat(64 * 1024))).not.toThrow();
  });
});

describe("http.fetch", () => {
  it("非 https 拒绝", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    await expect(ctx.http.fetch("http://example.com")).rejects.toThrow(
      "插件 HTTP 请求仅允许 https"
    );
    await expect(ctx.http.fetch("file:///etc/passwd")).rejects.toThrow(/仅允许 https/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("成功：透传 method/headers/body，redirect=manual，返回 { status, text }", async () => {
    const fetchMock = vi.fn(async () => ({
      status: 201,
      type: "basic",
      text: async () => "created",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    const res = await ctx.http.fetch("https://api.example.com/x", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"a":1}',
    });
    expect(res).toEqual({ status: 201, text: "created" });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.com/x",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"a":1}',
        redirect: "manual",
      })
    );
  });

  it("3xx 与 opaqueredirect 均拒绝（不跟随重定向）", async () => {
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ status: 302, type: "basic", text: async () => "" }))
    );
    await expect(ctx.http.fetch("https://example.com")).rejects.toThrow(
      "插件 HTTP 请求不允许重定向"
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ status: 0, type: "opaqueredirect", text: async () => "" }))
    );
    await expect(ctx.http.fetch("https://example.com")).rejects.toThrow(/不允许重定向/);
  });

  it("响应文本截断到 1,000,000 字符（无 body 时回退 res.text() 截断）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ status: 200, type: "basic", text: async () => "x".repeat(1_000_050) }))
    );
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    const res = await ctx.http.fetch("https://example.com/big");
    expect(res.text).toHaveLength(1_000_000);
  });

  it("流式读取 body：按 UTF-8 解码拼接（跨块的多字节字符不乱码）", async () => {
    const payload = enc.encode("你好世界-abc-插件");
    // 故意在多字节字符中间切块
    const chunks = [payload.subarray(0, 2), payload.subarray(2, 7), payload.subarray(7)];
    let index = 0;
    const cancel = vi.fn(async () => undefined);
    const releaseLock = vi.fn();
    const reader = {
      read: vi.fn(async () =>
        index < chunks.length
          ? { done: false, value: chunks[index++] }
          : { done: true, value: undefined }
      ),
      cancel,
      releaseLock,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        status: 200,
        type: "basic",
        body: { getReader: () => reader },
        text: async () => {
          throw new Error("不应在流式路径调用 text()");
        },
      }))
    );
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    const res = await ctx.http.fetch("https://example.com/stream");
    expect(res).toEqual({ status: 200, text: "你好世界-abc-插件" });
    expect(cancel).not.toHaveBeenCalled();
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });

  it("流式读取超限：累计到 1,000,000 字符后 cancel 并停止读取", async () => {
    const chunk = enc.encode("x".repeat(300_000));
    let readCount = 0;
    const cancel = vi.fn(async () => undefined);
    const reader = {
      read: vi.fn(async () => {
        readCount += 1;
        return { done: false, value: chunk } as { done: boolean; value?: Uint8Array };
      }),
      cancel,
      releaseLock: vi.fn(),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        status: 200,
        type: "basic",
        body: { getReader: () => reader },
      }))
    );
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    const res = await ctx.http.fetch("https://example.com/huge");
    expect(res.text).toHaveLength(1_000_000);
    expect(res.text).toBe("x".repeat(1_000_000));
    expect(cancel).toHaveBeenCalledTimes(1);
    // 4 块 × 300,000 = 1,200,000 > 1,000,000：第 4 块触发截断即停止
    expect(readCount).toBe(4);
  });

  it("流式读取中途超时 abort：转为超时错误", async () => {
    vi.useFakeTimers();
    let rejectRead: (err: unknown) => void = () => {};
    const reader = {
      read: vi.fn(
        () =>
          new Promise<{ done: boolean; value?: Uint8Array }>((_resolve, reject) => {
            rejectRead = reject;
          })
      ),
      cancel: vi.fn(async () => undefined),
      releaseLock: vi.fn(),
    };
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener("abort", () => {
        rejectRead(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
      return Promise.resolve({
        status: 200,
        type: "basic",
        body: { getReader: () => reader },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    const pending = ctx.http.fetch("https://example.com/slow-stream");
    const assertion = expect(pending).rejects.toThrow(/超时/);
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });

  it("网络错误转为可读 Error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    await expect(ctx.http.fetch("https://example.com")).rejects.toThrow(
      "插件 HTTP 请求失败：Failed to fetch"
    );
  });

  it("15 秒超时：abort 并抛超时错误", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        })
    );
    vi.stubGlobal("fetch", fetchMock);
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    const pending = ctx.http.fetch("https://example.com/slow");
    const assertion = expect(pending).rejects.toThrow(/超时/);
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });
});

describe("settings", () => {
  it("get/set 使用物理键 plugin_setting:<pluginId>:<key>", async () => {
    dbMock.dbGetSetting.mockResolvedValueOnce("stored");
    const ctx = buildPluginHostContext(manifest("plug-a", ALL_PERMS), { enforce: true });
    await expect(ctx.settings.get("theme")).resolves.toBe("stored");
    expect(dbMock.dbGetSetting).toHaveBeenCalledWith("plugin_setting:plug-a:theme");

    await ctx.settings.set("theme", "dark");
    expect(dbMock.dbSaveSetting).toHaveBeenCalledWith("plugin_setting:plug-a:theme", "dark");
  });

  it("下划线不再造成跨插件撞键：a/b_c 与 a_b/c 物理键不同", async () => {
    const a = buildPluginHostContext(manifest("a", ALL_PERMS), { enforce: true });
    const ab = buildPluginHostContext(manifest("a_b", ALL_PERMS), { enforce: true });
    await a.settings.set("b_c", "va");
    await ab.settings.set("c", "vb");
    expect(dbMock.dbSaveSetting).toHaveBeenNthCalledWith(1, "plugin_setting:a:b_c", "va");
    expect(dbMock.dbSaveSetting).toHaveBeenNthCalledWith(2, "plugin_setting:a_b:c", "vb");
  });

  it("非法 key 抛错；值必须为字符串", async () => {
    const ctx = buildPluginHostContext(manifest("p", ALL_PERMS), { enforce: true });
    await expect(ctx.settings.get("a:b")).rejects.toThrow(/key 非法/);
    await expect(ctx.settings.set("", "v")).rejects.toThrow(/key 非法/);
    await expect(ctx.settings.set("k", 1 as unknown as string)).rejects.toThrow(/字符串/);
    expect(dbMock.dbGetSetting).not.toHaveBeenCalled();
    expect(dbMock.dbSaveSetting).not.toHaveBeenCalled();
  });
});

// 类型层面的占位保证：PluginPermission 与词表一致
const _typeCheck: PluginPermission = "notify";
void _typeCheck;
