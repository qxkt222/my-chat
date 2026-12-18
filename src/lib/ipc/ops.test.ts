// lib/ipc/ops.test.ts — 性能/安装类命令 wrapper 的 IPC 契约
//
// 钉住命令名与参数键名（camelCase），必须与 docs/ops-update-contract.md §1
// 的 Rust 签名及 scripts/audit.mjs 的参数对账一致。

import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import {
  applyIncrementalUpdate,
  bundleBreakdown,
  checkUpdate,
  componentsStatus,
  downloadUpdate,
  ensureOcrData,
  getAppVersion,
  installComponent,
  launchInstaller,
  readLogTail,
} from "./ops";

beforeEach(() => {
  invokeMock.mockReset();
});

describe("getAppVersion", () => {
  it("调用 get_app_version 且不传参数，返回版本字符串", async () => {
    invokeMock.mockResolvedValue("0.4.0");
    await expect(getAppVersion()).resolves.toBe("0.4.0");
    expect(invokeMock).toHaveBeenCalledWith("get_app_version");
  });

  it("命令失败时透传错误", async () => {
    invokeMock.mockRejectedValue(new Error("boom"));
    await expect(getAppVersion()).rejects.toThrow("boom");
  });
});

describe("readLogTail", () => {
  it("传 file 与 maxBytes（camelCase）", async () => {
    invokeMock.mockResolvedValue("[1] line");
    await expect(readLogTail("chat_errors.log", 65536)).resolves.toBe("[1] line");
    expect(invokeMock).toHaveBeenCalledWith("read_log_tail", {
      file: "chat_errors.log",
      maxBytes: 65536,
    });
  });

  it("省略 maxBytes 时键值为 undefined（由 Rust 侧取默认）", async () => {
    invokeMock.mockResolvedValue("");
    await expect(readLogTail("chat_errors.log")).resolves.toBe("");
    expect(invokeMock).toHaveBeenCalledWith("read_log_tail", {
      file: "chat_errors.log",
      maxBytes: undefined,
    });
  });
});

describe("无参查询命令", () => {
  it("bundleBreakdown 调 bundle_breakdown 无参", async () => {
    invokeMock.mockResolvedValue('{"exeBytes":1}');
    await expect(bundleBreakdown()).resolves.toBe('{"exeBytes":1}');
    expect(invokeMock).toHaveBeenCalledWith("bundle_breakdown");
  });

  it("componentsStatus 调 components_status 无参", async () => {
    invokeMock.mockResolvedValue("[]");
    await expect(componentsStatus()).resolves.toBe("[]");
    expect(invokeMock).toHaveBeenCalledWith("components_status");
  });

  it("ensureOcrData 调 ensure_ocr_data 无参", async () => {
    invokeMock.mockResolvedValue("C:\\data\\components\\tessdata");
    await expect(ensureOcrData()).resolves.toBe("C:\\data\\components\\tessdata");
    expect(invokeMock).toHaveBeenCalledWith("ensure_ocr_data");
  });
});

describe("更新命令参数键名", () => {
  it("checkUpdate 传 manifestUrl", async () => {
    invokeMock.mockResolvedValue("{}");
    await checkUpdate("https://example.com/update.json");
    expect(invokeMock).toHaveBeenCalledWith("check_update", {
      manifestUrl: "https://example.com/update.json",
    });
  });

  it("downloadUpdate 传 url / dest / expectedSha256", async () => {
    invokeMock.mockResolvedValue("C:/app/updates/setup.exe");
    await expect(
      downloadUpdate("https://example.com/setup.exe", "setup.exe", "ab".repeat(32))
    ).resolves.toBe("C:/app/updates/setup.exe");
    expect(invokeMock).toHaveBeenCalledWith("download_update", {
      url: "https://example.com/setup.exe",
      dest: "setup.exe",
      expectedSha256: "ab".repeat(32),
    });
  });

  it("launchInstaller 传 path，resolve 为 undefined", async () => {
    invokeMock.mockResolvedValue("ok");
    await expect(launchInstaller("C:/app/updates/setup.exe")).resolves.toBeUndefined();
    expect(invokeMock).toHaveBeenCalledWith("launch_installer", {
      path: "C:/app/updates/setup.exe",
    });
  });

  it("applyIncrementalUpdate 传 manifestUrl", async () => {
    invokeMock.mockResolvedValue('{"updated":[],"skipped":[],"bytes":0}');
    await applyIncrementalUpdate("https://example.com/update.json");
    expect(invokeMock).toHaveBeenCalledWith("apply_incremental_update", {
      manifestUrl: "https://example.com/update.json",
    });
  });

  it("installComponent 传 id / url / sha256", async () => {
    invokeMock.mockResolvedValue("[]");
    await installComponent("llama", "https://example.com/llama.zip", "cd".repeat(32));
    expect(invokeMock).toHaveBeenCalledWith("install_component", {
      id: "llama",
      url: "https://example.com/llama.zip",
      sha256: "cd".repeat(32),
    });
  });
});
