// lib/ipc/backup.test.ts — WebDAV 双向备份 wrapper 的 IPC 契约
//
// 钉住连接信息随列表/下载一起传给后端（契约只写了名字，但凭据没有别的
// 落盘处），以及「命令不存在」的后端未就绪分类。

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

import {
  BackendUnavailableError,
  isBackendUnavailable,
  webdavDownload,
  webdavList,
} from "./backup";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("webdavList", () => {
  it("传 url/账号/密码并返回远端条目", async () => {
    const items = [{ name: "my-chat-backup-1", size: 2048, modified: "2026-12-06" }];
    mocks.invoke.mockResolvedValue(items);

    await expect(webdavList("https://dav.example.com/b", "alice", "pw")).resolves.toEqual(items);
    expect(mocks.invoke).toHaveBeenCalledWith("webdav_list", {
      url: "https://dav.example.com/b",
      username: "alice",
      password: "pw",
    });
  });

  it("命令未注册 → BackendUnavailableError", async () => {
    mocks.invoke.mockRejectedValue("Command webdav_list not found");
    await expect(webdavList("https://dav.example.com/b", "a", "p")).rejects.toBeInstanceOf(
      BackendUnavailableError
    );
  });
});

describe("webdavDownload", () => {
  it("传 name 与连接信息", async () => {
    mocks.invoke.mockResolvedValue(undefined);
    await webdavDownload("https://dav.example.com/b", "alice", "pw", "my-chat-backup-1");
    expect(mocks.invoke).toHaveBeenCalledWith("webdav_download", {
      url: "https://dav.example.com/b",
      username: "alice",
      password: "pw",
      name: "my-chat-backup-1",
    });
  });

  it("HTTP 错误原样上抛", async () => {
    mocks.invoke.mockRejectedValue(new Error("401 Unauthorized"));
    await expect(webdavDownload("https://x", "a", "p", "n")).rejects.toThrow("401 Unauthorized");
    expect(isBackendUnavailable(new Error("401 Unauthorized"))).toBe(false);
  });
});
