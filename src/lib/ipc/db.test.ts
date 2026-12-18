// lib/ipc/db.test.ts — 设置批量读取命令的 IPC 契约
//
// 钉住 get_settings_batch 的命令名与参数键 keys（Rust: get_settings_batch(keys: Vec<String>)），
// 以及返回的 Record<string, string> 原样透传。

import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { dbGetSetting, dbGetSettings, dbSaveSetting } from "./db";

beforeEach(() => {
  invokeMock.mockReset();
});

describe("dbGetSettings", () => {
  it("调用 get_settings_batch 并传 keys 数组", async () => {
    invokeMock.mockResolvedValue({});
    await dbGetSettings(["active_model", "draw_engine"]);
    expect(invokeMock).toHaveBeenCalledWith("get_settings_batch", {
      keys: ["active_model", "draw_engine"],
    });
  });

  it("返回值原样透传（缺失键为空串）", async () => {
    const result = { active_model: "m1", unknown_key: "" };
    invokeMock.mockResolvedValue(result);
    await expect(dbGetSettings(["active_model", "unknown_key"])).resolves.toEqual(result);
  });

  it("命令失败时把错误透传给调用方", async () => {
    invokeMock.mockRejectedValue(new Error("settings batch failed"));
    await expect(dbGetSettings(["active_model"])).rejects.toThrow("settings batch failed");
  });
});

describe("单键设置读写命令保持不变", () => {
  it("dbGetSetting 调 get_setting 传 key", async () => {
    invokeMock.mockResolvedValue("v");
    await expect(dbGetSetting("update_manifest_url")).resolves.toBe("v");
    expect(invokeMock).toHaveBeenCalledWith("get_setting", { key: "update_manifest_url" });
  });

  it("dbSaveSetting 调 save_setting 传 key / value", async () => {
    invokeMock.mockResolvedValue(undefined);
    await dbSaveSetting("update_auto_check", "1");
    expect(invokeMock).toHaveBeenCalledWith("save_setting", {
      key: "update_auto_check",
      value: "1",
    });
  });
});
