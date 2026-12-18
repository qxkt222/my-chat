// lib/ipc/history.test.ts — 团队/绘图历史的容错契约
//
// B5-BE 的命令可能尚未就绪：wrapper 必须吞掉错误并返回安全默认值，
// 这样工作区不会因为「历史功能缺席」而崩溃。

import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { teamListMessages, teamSaveMessage } from "./team";
import { drawHistoryDelete, drawHistoryList, drawHistorySave } from "./draw";

beforeEach(() => {
  invokeMock.mockReset();
});

describe("团队历史容错", () => {
  it("命令不存在时 team_list_messages 返回空数组", async () => {
    invokeMock.mockRejectedValue(new Error("command not found"));
    await expect(teamListMessages("t1")).resolves.toEqual([]);
  });

  it("后端返回非数组时也回落为空数组", async () => {
    invokeMock.mockResolvedValue(undefined);
    await expect(teamListMessages("t1")).resolves.toEqual([]);
  });

  it("team_save_message 失败返回 false 而不是抛错", async () => {
    invokeMock.mockRejectedValue(new Error("boom"));
    await expect(teamSaveMessage("t1", "user", "hi", "2026-01-01T00:00:00Z")).resolves.toBe(false);
  });
});

describe("绘图历史容错", () => {
  it("draw_history_list 失败返回空数组", async () => {
    invokeMock.mockRejectedValue(new Error("command not found"));
    await expect(drawHistoryList()).resolves.toEqual([]);
  });

  it("draw_history_save 失败返回 null", async () => {
    invokeMock.mockRejectedValue(new Error("boom"));
    await expect(drawHistorySave(null, "cat", "C:/a.png")).resolves.toBeNull();
  });

  it("draw_history_delete 失败返回 false", async () => {
    invokeMock.mockRejectedValue(new Error("boom"));
    await expect(drawHistoryDelete("h1")).resolves.toBe(false);
  });

  it("draw_history_save 成功时透传后端 id", async () => {
    invokeMock.mockResolvedValue("h1");
    await expect(drawHistorySave(null, "cat", "C:/a.png")).resolves.toBe("h1");
    expect(invokeMock).toHaveBeenCalledWith("draw_history_save", {
      id: null,
      prompt: "cat",
      imagePath: "C:/a.png",
    });
  });
});
