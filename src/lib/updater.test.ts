// lib/updater.test.ts — 自动更新配置 / 检查 / 自动检查 / 进度订阅
//
// mock 依赖：ops.checkUpdate、db 设置读写、Toast、i18n、event.listen、diag。

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  checkUpdate: vi.fn(),
  dbGetSetting: vi.fn(),
  dbSaveSetting: vi.fn(),
  showToast: vi.fn(),
  t: vi.fn((key: string, vars?: Record<string, string | number>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key
  ),
  logDiag: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@/lib/ipc/ops", () => ({ checkUpdate: mocks.checkUpdate }));
vi.mock("@/lib/ipc/db", () => ({
  dbGetSetting: mocks.dbGetSetting,
  dbSaveSetting: mocks.dbSaveSetting,
}));
vi.mock("@/lib/ipc/diag", () => ({ logDiag: mocks.logDiag }));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/lib/i18n", () => ({ t: mocks.t }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

import {
  checkForUpdate,
  loadUpdateConfig,
  maybeAutoCheckUpdate,
  saveUpdateConfig,
  subscribeComponentProgress,
  subscribeDownloadProgress,
  subscribeIncrementalProgress,
} from "./updater";

const SHA = "a".repeat(64);

function manifestJson(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    currentVersion: "0.3.0",
    latestVersion: "0.4.0",
    hasUpdate: true,
    notes: "notes",
    url: "https://example.com/my-chat-setup.exe",
    sha256: SHA,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.dbGetSetting.mockResolvedValue("");
  mocks.dbSaveSetting.mockResolvedValue(undefined);
  mocks.checkUpdate.mockResolvedValue(manifestJson());
  mocks.listen.mockResolvedValue(() => undefined);
});

describe("loadUpdateConfig", () => {
  it("默认：空地址 + 不自动检查（读字面量键 update_manifest_url / update_auto_check）", async () => {
    await expect(loadUpdateConfig()).resolves.toEqual({ manifestUrl: "", autoCheck: false });
    expect(mocks.dbGetSetting).toHaveBeenCalledWith("update_manifest_url");
    expect(mocks.dbGetSetting).toHaveBeenCalledWith("update_auto_check");
  });

  it("auto_check=1 → autoCheck true；返回保存的地址", async () => {
    mocks.dbGetSetting.mockImplementation(async (key: string) =>
      key === "update_manifest_url" ? "https://example.com/u.json" : "1"
    );
    await expect(loadUpdateConfig()).resolves.toEqual({
      manifestUrl: "https://example.com/u.json",
      autoCheck: true,
    });
  });

  it("auto_check 为非 1 值（如 0 / true / 乱码）一律视为 false", async () => {
    mocks.dbGetSetting.mockImplementation(async (key: string) =>
      key === "update_auto_check" ? "true" : ""
    );
    await expect(loadUpdateConfig()).resolves.toEqual({ manifestUrl: "", autoCheck: false });
  });

  it("单个键读取抛错时仅该项回落默认值", async () => {
    mocks.dbGetSetting.mockImplementation(async (key: string) => {
      if (key === "update_manifest_url") return "https://example.com/u.json";
      throw new Error("db down");
    });
    await expect(loadUpdateConfig()).resolves.toEqual({
      manifestUrl: "https://example.com/u.json",
      autoCheck: false,
    });
  });
});

describe("saveUpdateConfig", () => {
  it("写 update_manifest_url 与 update_auto_check（1/0），地址去首尾空白", async () => {
    await saveUpdateConfig({ manifestUrl: "  https://example.com/u.json  ", autoCheck: true });
    expect(mocks.dbSaveSetting).toHaveBeenNthCalledWith(
      1,
      "update_manifest_url",
      "https://example.com/u.json"
    );
    expect(mocks.dbSaveSetting).toHaveBeenNthCalledWith(2, "update_auto_check", "1");
  });

  it('autoCheck=false 写 "0"', async () => {
    await saveUpdateConfig({ manifestUrl: "", autoCheck: false });
    expect(mocks.dbSaveSetting).toHaveBeenNthCalledWith(2, "update_auto_check", "0");
  });
});

describe("checkForUpdate", () => {
  it("地址非法直接抛错且不调后端", async () => {
    await expect(checkForUpdate("")).rejects.toThrow("更新地址必须以 http:// 或 https:// 开头");
    await expect(checkForUpdate("ftp://example.com/u.json")).rejects.toThrow(
      "更新地址必须以 http:// 或 https:// 开头"
    );
    expect(mocks.checkUpdate).not.toHaveBeenCalled();
  });

  it("调用 checkUpdate（trim 后地址）并解析结果", async () => {
    const res = await checkForUpdate("  https://example.com/u.json ");
    expect(mocks.checkUpdate).toHaveBeenCalledWith("https://example.com/u.json");
    expect(res).toMatchObject({
      currentVersion: "0.3.0",
      latestVersion: "0.4.0",
      hasUpdate: true,
      notes: "notes",
      url: "https://example.com/my-chat-setup.exe",
      sha256: SHA,
    });
  });

  it("清单 JSON 无效 → 抛错", async () => {
    mocks.checkUpdate.mockResolvedValue("{not json");
    await expect(checkForUpdate("https://example.com/u.json")).rejects.toThrow("更新清单格式无效");
  });

  it("后端命令失败 → 错误透传", async () => {
    mocks.checkUpdate.mockRejectedValue(new Error("network down"));
    await expect(checkForUpdate("https://example.com/u.json")).rejects.toThrow("network down");
  });
});

describe("maybeAutoCheckUpdate", () => {
  it("未开启自动检查 → 不检查、不弹 toast", async () => {
    mocks.dbGetSetting.mockImplementation(async (key: string) =>
      key === "update_manifest_url" ? "https://example.com/u.json" : "0"
    );
    await maybeAutoCheckUpdate();
    expect(mocks.checkUpdate).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("开启但地址非法/为空 → 不检查、不弹 toast、不记诊断", async () => {
    mocks.dbGetSetting.mockImplementation(async (key: string) =>
      key === "update_auto_check" ? "1" : "not-a-url"
    );
    await maybeAutoCheckUpdate();
    expect(mocks.checkUpdate).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(mocks.logDiag).not.toHaveBeenCalled();
  });

  it("有更新 → showToast info，文案取 performance.update.found 并带 version", async () => {
    mocks.dbGetSetting.mockImplementation(async (key: string) =>
      key === "update_auto_check" ? "1" : "https://example.com/u.json"
    );
    await maybeAutoCheckUpdate();
    expect(mocks.checkUpdate).toHaveBeenCalledWith("https://example.com/u.json");
    expect(mocks.t).toHaveBeenCalledWith("performance.update.found", { version: "0.4.0" });
    expect(mocks.showToast).toHaveBeenCalledWith(
      "info",
      'performance.update.found:{"version":"0.4.0"}'
    );
  });

  it("已是最新 → 不弹 toast", async () => {
    mocks.dbGetSetting.mockImplementation(async (key: string) =>
      key === "update_auto_check" ? "1" : "https://example.com/u.json"
    );
    mocks.checkUpdate.mockResolvedValue(manifestJson({ hasUpdate: false, latestVersion: "0.3.0" }));
    await maybeAutoCheckUpdate();
    expect(mocks.checkUpdate).toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("检查失败静默：不抛错、不弹 toast，只记 logDiag", async () => {
    mocks.dbGetSetting.mockImplementation(async (key: string) =>
      key === "update_auto_check" ? "1" : "https://example.com/u.json"
    );
    mocks.checkUpdate.mockRejectedValue(new Error("network down"));
    await expect(maybeAutoCheckUpdate()).resolves.toBeUndefined();
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(mocks.logDiag).toHaveBeenCalledTimes(1);
    expect(String(mocks.logDiag.mock.calls[0]?.[0])).toContain("maybeAutoCheckUpdate failed");
  });
});

describe("进度事件订阅", () => {
  it("subscribeDownloadProgress 监听 update-download-progress 并透传 payload", async () => {
    const cb = vi.fn();
    const unlisten = vi.fn();
    mocks.listen.mockResolvedValue(unlisten);

    const result = await subscribeDownloadProgress(cb);
    expect(mocks.listen).toHaveBeenCalledWith("update-download-progress", expect.any(Function));
    expect(result).toBe(unlisten);

    const handler = mocks.listen.mock.calls[0]?.[1] as (e: { payload: unknown }) => void;
    const payload = { percent: 42, bytes: 420, total: 1000 };
    handler({ payload });
    expect(cb).toHaveBeenCalledWith(payload);
  });

  it("subscribeComponentProgress 监听 component-install-progress", async () => {
    const cb = vi.fn();
    const unlisten = vi.fn();
    mocks.listen.mockResolvedValue(unlisten);

    const result = await subscribeComponentProgress(cb);
    expect(mocks.listen).toHaveBeenCalledWith("component-install-progress", expect.any(Function));
    expect(result).toBe(unlisten);

    const handler = mocks.listen.mock.calls[0]?.[1] as (e: { payload: unknown }) => void;
    const payload = { id: "llama", percent: 10, bytes: 1, total: 10 };
    handler({ payload });
    expect(cb).toHaveBeenCalledWith(payload);
  });

  it("subscribeIncrementalProgress 监听 update-incremental-progress", async () => {
    const cb = vi.fn();
    const unlisten = vi.fn();
    mocks.listen.mockResolvedValue(unlisten);

    const result = await subscribeIncrementalProgress(cb);
    expect(mocks.listen).toHaveBeenCalledWith("update-incremental-progress", expect.any(Function));
    expect(result).toBe(unlisten);

    const handler = mocks.listen.mock.calls[0]?.[1] as (e: { payload: unknown }) => void;
    const payload = { done: 1, total: 3, current: "llama/llama-server.exe" };
    handler({ payload });
    expect(cb).toHaveBeenCalledWith(payload);
  });
});
