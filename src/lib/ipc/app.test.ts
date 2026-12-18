// lib/ipc/app.test.ts — restart_app / 双模式 / 保护状态 的 IPC 契约
//
// 钉住命令名与参数键名：契约要求 get_app_mode/set_app_mode/protection_status
// 与 Rust main.rs 注册的命令及签名一致（mode: String）。

import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { getAppMode, protectionStatus, restartApp, setAppMode } from "./app";

beforeEach(() => {
  invokeMock.mockReset();
});

describe("restartApp", () => {
  it("调用 restart_app 且不传参数", async () => {
    invokeMock.mockResolvedValue(undefined);

    await expect(restartApp()).resolves.toBeUndefined();
    expect(invokeMock).toHaveBeenCalledWith("restart_app");
  });

  it("命令失败时把错误透传给调用方", async () => {
    invokeMock.mockRejectedValue(new Error("restart failed"));

    await expect(restartApp()).rejects.toThrow("restart failed");
  });
});

describe("getAppMode", () => {
  it('调用 get_app_mode 且返回 "plugin"', async () => {
    invokeMock.mockResolvedValue("plugin");

    await expect(getAppMode()).resolves.toBe("plugin");
    expect(invokeMock).toHaveBeenCalledWith("get_app_mode");
  });

  it('返回 "normal" 原样透传', async () => {
    invokeMock.mockResolvedValue("normal");

    await expect(getAppMode()).resolves.toBe("normal");
  });

  it.each(["PLUGIN", "tavern", "", null, undefined, 123])(
    "非法返回值 %s 一律归一为 normal",
    async (raw) => {
      invokeMock.mockResolvedValue(raw);

      await expect(getAppMode()).resolves.toBe("normal");
    }
  );

  it("命令失败时把错误透传给调用方", async () => {
    invokeMock.mockRejectedValue(new Error("mode read failed"));

    await expect(getAppMode()).rejects.toThrow("mode read failed");
  });
});

describe("setAppMode", () => {
  it("以 { mode } 参数调用 set_app_mode（plugin）", async () => {
    invokeMock.mockResolvedValue(undefined);

    await expect(setAppMode("plugin")).resolves.toBeUndefined();
    expect(invokeMock).toHaveBeenCalledWith("set_app_mode", { mode: "plugin" });
  });

  it("以 { mode } 参数调用 set_app_mode（normal）", async () => {
    invokeMock.mockResolvedValue(undefined);

    await setAppMode("normal");
    expect(invokeMock).toHaveBeenCalledWith("set_app_mode", { mode: "normal" });
  });

  it("命令失败（如只读保护态拒绝）时把错误透传给调用方", async () => {
    invokeMock.mockRejectedValue(new Error("保护程序：只读保护状态"));

    await expect(setAppMode("plugin")).rejects.toThrow("保护程序：只读保护状态");
  });
});

describe("protectionStatus", () => {
  it("调用 protection_status 并返回原始字符串", async () => {
    const raw = JSON.stringify({ checked_at: 1, ok: true, readonly: false, violations: [] });
    invokeMock.mockResolvedValue(raw);

    await expect(protectionStatus()).resolves.toBe(raw);
    expect(invokeMock).toHaveBeenCalledWith("protection_status");
  });

  it("命令失败时把错误透传给调用方", async () => {
    invokeMock.mockRejectedValue(new Error("status failed"));

    await expect(protectionStatus()).rejects.toThrow("status failed");
  });
});
