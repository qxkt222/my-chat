// @vitest-environment jsdom
//
// DataManager 的 WebDAV 双向备份 UI 契约：
//   1. 连接测试走 webdav_list，成功后渲染远端文件；
//   2. 从远端恢复前必须 askConfirm，取消时不调 webdav_download；
//   3. 后端命令不存在 → 显示「后端未就绪」，组件不崩、不无限加载；
//   4. 未填地址/账号 → 提示并拒绝发请求；
//   5. 账号密码只在会话内保留（不调用任何持久化 API）。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  createBackup: vi.fn(),
  deleteBackup: vi.fn(),
  listBackups: vi.fn(),
  restoreBackup: vi.fn(),
  webdavUpload: vi.fn(),
  webdavList: vi.fn(),
  webdavDownload: vi.fn(),
  showToast: vi.fn(),
  askConfirm: vi.fn(),
  writeStoredBackupDir: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({
  createBackup: mocks.createBackup,
  deleteBackup: mocks.deleteBackup,
  listBackups: mocks.listBackups,
  restoreBackup: mocks.restoreBackup,
  webdavUpload: mocks.webdavUpload,
  webdavList: mocks.webdavList,
  webdavDownload: mocks.webdavDownload,
  isBackendUnavailable: (err: unknown) =>
    err instanceof Error && /not found|__TAURI_INTERNALS__/.test(err.message),
}));

vi.mock("@/lib/prefs", () => ({
  readStoredBackupDir: () => "",
  writeStoredBackupDir: mocks.writeStoredBackupDir,
}));

vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));

vi.mock("@/components/ui/ConfirmDialog", () => ({ askConfirm: mocks.askConfirm }));

import { DataManager } from "./DataManager";
import { useAppConfigStore } from "@/stores/useAppConfigStore";

const URL_PLACEHOLDER = /WebDAV 地址/;

function fillCredentials(url = "https://dav.example.com/backup", user = "alice", pass = "secret") {
  fireEvent.change(screen.getByPlaceholderText(URL_PLACEHOLDER), { target: { value: url } });
  fireEvent.change(screen.getByPlaceholderText("账号"), { target: { value: user } });
  fireEvent.change(screen.getByPlaceholderText("密码"), { target: { value: pass } });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppConfigStore.setState({ locale: "zh" });
  mocks.listBackups.mockResolvedValue([]);
  mocks.webdavList.mockResolvedValue([]);
  mocks.webdavDownload.mockResolvedValue(undefined);
  mocks.webdavUpload.mockResolvedValue(undefined);
  mocks.askConfirm.mockResolvedValue(true);
});

afterEach(cleanup);

describe("DataManager — WebDAV 连接测试与远端列表", () => {
  it("连接测试调用 webdav_list，并渲染远端文件", async () => {
    mocks.webdavList.mockResolvedValue([
      { name: "my-chat-backup-20261206", size: 2 * 1024 * 1024, modified: "2026-12-06 10:00" },
    ]);
    render(<DataManager />);
    fillCredentials();

    fireEvent.click(screen.getByRole("button", { name: "连接测试" }));

    await waitFor(() => {
      expect(mocks.webdavList).toHaveBeenCalledWith(
        "https://dav.example.com/backup",
        "alice",
        "secret"
      );
    });
    expect(await screen.findByText("my-chat-backup-20261206")).toBeTruthy();
    expect(mocks.showToast).toHaveBeenCalledWith("success", expect.stringContaining("连接成功"));
  });

  it("未填写地址或账号时拒绝发请求并提示", async () => {
    render(<DataManager />);
    // 会话内保留可能带上次输入，这里显式清空
    fillCredentials("", "", "");

    fireEvent.click(screen.getByRole("button", { name: "连接测试" }));

    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("error", "请先填写 WebDAV 地址与账号");
    });
    expect(mocks.webdavList).not.toHaveBeenCalled();
  });

  it("账号密码提示明确说明不会保存", () => {
    render(<DataManager />);
    expect(screen.getByText(/不会保存到磁盘/)).toBeTruthy();
  });
});

describe("DataManager — 从远端恢复", () => {
  it("确认后调用 webdav_download(name)，提示重启后生效", async () => {
    mocks.webdavList.mockResolvedValue([
      { name: "my-chat-backup-a", size: 1024, modified: "2026-12-06" },
    ]);
    render(<DataManager />);
    fillCredentials();
    fireEvent.click(screen.getByRole("button", { name: "刷新远端列表" }));

    const restore = await screen.findByRole("button", { name: "恢复到本地" });
    fireEvent.click(restore);

    await waitFor(() => {
      expect(mocks.askConfirm).toHaveBeenCalledWith(expect.stringContaining("覆盖本地数据"));
      expect(mocks.webdavDownload).toHaveBeenCalledWith(
        "https://dav.example.com/backup",
        "alice",
        "secret",
        "my-chat-backup-a"
      );
    });
    expect(mocks.showToast).toHaveBeenCalledWith(
      "success",
      expect.stringContaining("重启应用后生效")
    );
  });

  it("取消确认时不下载", async () => {
    mocks.askConfirm.mockResolvedValue(false);
    mocks.webdavList.mockResolvedValue([
      { name: "my-chat-backup-b", size: 1024, modified: "2026-12-06" },
    ]);
    render(<DataManager />);
    fillCredentials();
    fireEvent.click(screen.getByRole("button", { name: "刷新远端列表" }));

    fireEvent.click(await screen.findByRole("button", { name: "恢复到本地" }));

    await waitFor(() => expect(mocks.askConfirm).toHaveBeenCalled());
    expect(mocks.webdavDownload).not.toHaveBeenCalled();
  });
});

describe("DataManager — 后端未就绪", () => {
  it("命令不存在时显示「后端未就绪」且不崩溃", async () => {
    mocks.webdavList.mockRejectedValue(new Error("Command webdav_list not found"));
    render(<DataManager />);
    fillCredentials();

    fireEvent.click(screen.getByRole("button", { name: "连接测试" }));

    expect(await screen.findByText("后端未就绪")).toBeTruthy();
    expect(screen.getByText(/后端未就绪：当前版本没有 WebDAV/)).toBeTruthy();
    expect(mocks.showToast).toHaveBeenCalledWith("error", expect.stringContaining("后端未就绪"));
    // 测试按钮仍可用，允许用户在后端就绪后重试
    expect(screen.getByRole("button", { name: "连接测试" }).hasAttribute("disabled")).toBe(false);
  });

  it("普通错误显示内联错误而非「后端未就绪」", async () => {
    mocks.webdavList.mockRejectedValue(new Error("401 Unauthorized"));
    render(<DataManager />);
    fillCredentials();

    fireEvent.click(screen.getByRole("button", { name: "连接测试" }));

    expect(await screen.findByText("401 Unauthorized")).toBeTruthy();
    expect(screen.queryByText("后端未就绪")).toBeNull();
  });
});
