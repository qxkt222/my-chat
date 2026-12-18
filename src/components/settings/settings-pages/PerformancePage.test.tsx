// @vitest-environment jsdom
//
// 设置 → 性能诊断页（docs/ops-update-contract.md §2.5）：
//   · 四块渲染（启动耗时 / 包体构成 / 可选组件 / 自动更新）；
//   · 首次挂载 + 刷新并行拉取，单块失败只影响该块；
//   · 组件安装进度/成功/失败；更新配置保存、检查（最新/有更新/失败）、
//     下载进度 + 运行安装包、增量更新进度/成功/失败；
//   · 卸载时取消事件订阅（兼容 sync / async unlisten）。
// perf-report 使用真实纯函数；只 mock IPC / updater 配置与订阅 / Toast。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

type CompProgress = { id: string; percent: number; bytes: number; total: number };
type DlProgress = { percent: number; bytes: number; total: number };
type IncProgress = { done: number; total: number; current: string };

const mocks = vi.hoisted(() => ({
  readLogTail: vi.fn<() => Promise<string>>(),
  bundleBreakdown: vi.fn<() => Promise<string>>(),
  componentsStatus: vi.fn<() => Promise<string>>(),
  getAppVersion: vi.fn<() => Promise<string>>(),
  checkUpdate: vi.fn<(url: string) => Promise<string>>(),
  downloadUpdate: vi.fn<(url: string, dest: string, sha: string) => Promise<string>>(),
  launchInstaller: vi.fn<(path: string) => Promise<void>>(),
  applyIncrementalUpdate: vi.fn<(url: string) => Promise<string>>(),
  installComponent: vi.fn<(id: string, url: string, sha: string) => Promise<string>>(),
  loadUpdateConfig: vi.fn<() => Promise<{ manifestUrl: string; autoCheck: boolean }>>(),
  saveUpdateConfig: vi.fn<(cfg: { manifestUrl: string; autoCheck: boolean }) => Promise<void>>(),
  subscribeComponentProgress: vi.fn<(cb: (p: CompProgress) => void) => () => void>(),
  subscribeDownloadProgress: vi.fn<(cb: (p: DlProgress) => void) => () => void>(),
  subscribeIncrementalProgress: vi.fn<(cb: (p: IncProgress) => void) => () => void>(),
  showToast: vi.fn(),
  unlistenComponent: vi.fn(),
  unlistenDownload: vi.fn(),
  unlistenIncremental: vi.fn(),
  componentCb: null as null | ((p: CompProgress) => void),
  downloadCb: null as null | ((p: DlProgress) => void),
  incrementalCb: null as null | ((p: IncProgress) => void),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(null)),
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("@/lib/ipc/ops", () => ({
  readLogTail: mocks.readLogTail,
  bundleBreakdown: mocks.bundleBreakdown,
  componentsStatus: mocks.componentsStatus,
  getAppVersion: mocks.getAppVersion,
  checkUpdate: mocks.checkUpdate,
  downloadUpdate: mocks.downloadUpdate,
  launchInstaller: mocks.launchInstaller,
  applyIncrementalUpdate: mocks.applyIncrementalUpdate,
  installComponent: mocks.installComponent,
}));
vi.mock("@/lib/updater", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/updater")>();
  return {
    ...actual,
    loadUpdateConfig: mocks.loadUpdateConfig,
    saveUpdateConfig: mocks.saveUpdateConfig,
    subscribeComponentProgress: mocks.subscribeComponentProgress,
    subscribeDownloadProgress: mocks.subscribeDownloadProgress,
    subscribeIncrementalProgress: mocks.subscribeIncrementalProgress,
  };
});
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));

import PerformancePage from "./PerformancePage";

const EMPTY_BUNDLE = JSON.stringify({
  exePath: "",
  exeBytes: 0,
  resources: { totalBytes: 0, items: [] },
  appData: { totalBytes: 0, items: [] },
});

function buildLog(t0 = 1000000, at = 1000800, nav = 300): string {
  const shell = {
    nav_ms: nav,
    page_eval_ms: 10,
    react_mount_ms: 20,
    bootstrap_ms: 150,
    first_frame_ms: 250,
    settings_ms: 90,
    skill_ms: 0,
  };
  return [
    `[1770000000000] [perf] t0 epoch_ms=${t0}`,
    `[1770000000000] [perf] rust_post_build ms=12`,
    `[1770000000000] [perf] rust_setup dirs_ms=1 protection_ms=2 restore_ms=3 setup_total_ms=6`,
    `FRONTEND: [perf] at_ms=${at} shell_ready ${JSON.stringify(shell)}`,
  ].join("\n");
}

interface CompOverride {
  installed?: boolean;
  bundled?: boolean;
  path?: string | null;
  bytes?: number;
}

function componentStatus(overrides: Record<string, CompOverride> = {}): string {
  const base = ["llama", "sdcpp", "whisper", "ocr-data"].map((id) => ({
    id,
    installed: false,
    path: null as string | null,
    bytes: 0,
    bundled: false,
  }));
  return JSON.stringify(base.map((row) => ({ ...row, ...(overrides[row.id] ?? {}) })));
}

function updateManifest(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    currentVersion: "0.3.0",
    latestVersion: "0.4.0",
    hasUpdate: true,
    notes: "",
    url: "",
    sha256: "",
    ...over,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function renderLoaded(): Promise<void> {
  render(<PerformancePage />);
  await waitFor(() => {
    expect(screen.queryByText("加载中…")).toBeNull();
  });
  await waitFor(() => {
    expect(mocks.loadUpdateConfig).toHaveBeenCalledTimes(1);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.componentCb = null;
  mocks.downloadCb = null;
  mocks.incrementalCb = null;
  mocks.readLogTail.mockResolvedValue("");
  mocks.bundleBreakdown.mockResolvedValue(EMPTY_BUNDLE);
  mocks.componentsStatus.mockResolvedValue(componentStatus());
  mocks.getAppVersion.mockResolvedValue("0.3.0");
  mocks.checkUpdate.mockResolvedValue(updateManifest({ latestVersion: "0.3.0", hasUpdate: false }));
  mocks.downloadUpdate.mockResolvedValue("/app/updates/update.bin");
  mocks.launchInstaller.mockResolvedValue(undefined);
  mocks.applyIncrementalUpdate.mockResolvedValue(
    JSON.stringify({ updated: [], skipped: [], bytes: 0 })
  );
  mocks.installComponent.mockResolvedValue(componentStatus());
  mocks.loadUpdateConfig.mockResolvedValue({ manifestUrl: "", autoCheck: false });
  mocks.saveUpdateConfig.mockResolvedValue(undefined);
  mocks.subscribeComponentProgress.mockImplementation((cb) => {
    mocks.componentCb = cb;
    return mocks.unlistenComponent;
  });
  mocks.subscribeDownloadProgress.mockImplementation((cb) => {
    mocks.downloadCb = cb;
    return mocks.unlistenDownload;
  });
  mocks.subscribeIncrementalProgress.mockImplementation((cb) => {
    mocks.incrementalCb = cb;
    return mocks.unlistenIncremental;
  });
});

afterEach(cleanup);

describe("PerformancePage — 渲染与刷新", () => {
  it("渲染四块（启动耗时 / 包体构成 / 可选组件 / 自动更新）与刷新按钮", async () => {
    await renderLoaded();

    expect(screen.getByTestId("performance-page")).toBeTruthy();
    expect(screen.getByText("启动耗时")).toBeTruthy();
    expect(screen.getByText("包体构成")).toBeTruthy();
    expect(screen.getByText("可选组件")).toBeTruthy();
    expect(screen.getByText("自动更新")).toBeTruthy();
    expect(screen.getByTestId("performance-refresh")).toBeTruthy();
    for (const id of ["llama", "sdcpp", "whisper", "ocr-data"]) {
      expect(screen.getByTestId(`component-row-${id}`)).toBeTruthy();
    }
  });

  it("首次挂载并行刷新并展示启动耗时 / 包体 / 组件状态 / 版本号", async () => {
    mocks.readLogTail.mockResolvedValue(buildLog());
    mocks.bundleBreakdown.mockResolvedValue(
      JSON.stringify({
        exePath: "C:/app/my-chat.exe",
        exeBytes: 10485760,
        resources: {
          totalBytes: 52428800,
          items: [
            { name: "llama", bytes: 41943040 },
            { name: "sdcpp", bytes: 10485760 },
          ],
        },
        appData: {
          totalBytes: 1048576,
          items: [{ name: "sled_db", bytes: 1048576 }],
        },
      })
    );
    mocks.componentsStatus.mockResolvedValue(
      componentStatus({
        llama: { installed: true, bundled: true, path: "C:/res/llama", bytes: 2097152 },
        whisper: { installed: true, path: "C:/app/components/whisper", bytes: 1024 },
      })
    );
    mocks.getAppVersion.mockResolvedValue("0.9.9");

    await renderLoaded();

    expect(mocks.readLogTail).toHaveBeenCalledWith("chat_errors.log", 262144);

    // 启动耗时
    expect(screen.getByTestId("perf-total-ms").textContent).toBe("800");
    expect(screen.getByTestId("perf-prejs-ms").textContent).toBe("500");
    const startup = screen.getByTestId("perf-startup");
    expect(startup.textContent).toContain("rust_post_build");
    expect(startup.textContent).toContain("setup_total_ms");
    expect(startup.textContent).toContain("page_eval_ms");
    expect(screen.getByTestId("perf-store-settings").textContent).toBe("90");
    // skill_ms 为 0：不展示
    expect(screen.queryByTestId("perf-store-skill")).toBeNull();

    // 包体构成
    const bundle = screen.getByTestId("perf-bundle");
    expect(bundle.textContent).toContain("C:/app/my-chat.exe");
    expect(bundle.textContent).toContain("10.0 MB");
    expect(bundle.textContent).toContain("llama");
    expect(bundle.textContent).toContain("40.0 MB");
    expect(bundle.textContent).toContain("sled_db");
    expect(screen.getByTestId("perf-bundle-total").textContent).toBe("61.0 MB");

    // 组件状态
    const llamaRow = screen.getByTestId("component-row-llama");
    expect(within(llamaRow).getByText("内置")).toBeTruthy();
    expect(within(llamaRow).getByText("2.0 MB")).toBeTruthy();
    const whisperRow = screen.getByTestId("component-row-whisper");
    expect(within(whisperRow).getByText("已安装")).toBeTruthy();
    expect(within(whisperRow).getByText("1.0 KB")).toBeTruthy();
    const sdRow = screen.getByTestId("component-row-sdcpp");
    expect(within(sdRow).getByText("未安装")).toBeTruthy();

    // 版本号
    expect(screen.getByTestId("perf-app-version").textContent).toBe("0.9.9");
  });

  it("启动耗时取日志中最后一个采样；无采样时显示空态，刷新按钮重新拉取", async () => {
    mocks.readLogTail.mockResolvedValue("");
    await renderLoaded();
    expect(screen.getByText("暂无启动采样数据")).toBeTruthy();
    expect(screen.queryByTestId("perf-total-ms")).toBeNull();

    mocks.readLogTail.mockResolvedValue(
      [buildLog(1000000, 1000500, 100), buildLog(2000000, 2001200, 200)].join("\n")
    );
    fireEvent.click(screen.getByTestId("performance-refresh"));

    await waitFor(() => {
      expect(screen.getByTestId("perf-total-ms").textContent).toBe("1200");
    });
    expect(screen.getByTestId("perf-prejs-ms").textContent).toBe("1000");
    expect(mocks.readLogTail).toHaveBeenCalledTimes(2);
  });

  it("部分失败容错：读日志失败只标记启动块失败，其它块正常展示；再次刷新可恢复", async () => {
    mocks.readLogTail.mockRejectedValue(new Error("log gone"));
    mocks.getAppVersion.mockResolvedValue("1.2.3");
    await renderLoaded();

    expect(screen.getByTestId("perf-startup-error").textContent).toBe("加载失败");
    expect(screen.getByTestId("perf-bundle")).toBeTruthy();
    expect(screen.getByTestId("perf-app-version").textContent).toBe("1.2.3");

    // 反过来：日志恢复、包体失败
    mocks.readLogTail.mockResolvedValue(buildLog());
    mocks.bundleBreakdown.mockRejectedValue(new Error("bundle fail"));
    fireEvent.click(screen.getByTestId("performance-refresh"));
    await waitFor(() => {
      expect(screen.getByTestId("perf-total-ms").textContent).toBe("800");
    });
    expect(screen.queryByTestId("perf-startup-error")).toBeNull();
    expect(screen.getByTestId("perf-bundle-error").textContent).toBe("加载失败");
  });
});

describe("PerformancePage — 可选组件", () => {
  it("组件安装成功：显示进度、禁用按钮、刷新状态并弹成功 toast", async () => {
    await renderLoaded();
    const install = deferred<string>();
    mocks.installComponent.mockReturnValue(install.promise);

    fireEvent.click(screen.getByTestId("component-install-llama"));
    await waitFor(() => expect(mocks.installComponent).toHaveBeenCalledTimes(1));
    expect(mocks.installComponent).toHaveBeenCalledWith(
      "llama",
      "https://github.com/ggml-org/llama.cpp/releases/download/b12600/llama-b12600-bin-win-cpu-x64.zip",
      ""
    );
    expect((screen.getByTestId("component-install-llama") as HTMLButtonElement).disabled).toBe(
      true
    );

    act(() => {
      mocks.componentCb?.({ id: "llama", percent: 50, bytes: 50, total: 100 });
    });
    expect(screen.getByTestId("component-progress-llama").textContent).toBe("50%");

    install.resolve(componentStatus({ llama: { installed: true, bytes: 2048 } }));
    await waitFor(() => {
      expect(within(screen.getByTestId("component-row-llama")).getByText("已安装")).toBeTruthy();
    });
    expect(mocks.showToast).toHaveBeenCalledWith("success", "组件「llama.cpp 推理运行时」安装成功");
    expect((screen.getByTestId("component-install-llama") as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it("组件安装失败：弹错误 toast 且按钮恢复可用", async () => {
    await renderLoaded();
    mocks.installComponent.mockRejectedValue(new Error("boom"));

    fireEvent.click(screen.getByTestId("component-install-sdcpp"));
    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("error", expect.stringContaining("boom"));
    });
    expect(mocks.showToast).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("stable-diffusion.cpp 绘图运行时")
    );
    expect((screen.getByTestId("component-install-sdcpp") as HTMLButtonElement).disabled).toBe(
      false
    );
    expect(screen.queryByTestId("component-progress-sdcpp")).toBeNull();
  });

  it("可修改 URL 与 SHA-256 后安装：installComponent 收到自定义值", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByTestId("component-url-whisper"), {
      target: { value: "https://example.com/whisper.zip" },
    });
    fireEvent.change(screen.getByTestId("component-sha-whisper"), {
      target: { value: "abc123" },
    });
    fireEvent.click(screen.getByTestId("component-install-whisper"));

    await waitFor(() =>
      expect(mocks.installComponent).toHaveBeenCalledWith(
        "whisper",
        "https://example.com/whisper.zip",
        "abc123"
      )
    );
  });
});

describe("PerformancePage — 自动更新配置与检查", () => {
  it("加载并保存更新配置（manifest URL + 自动检查开关）", async () => {
    mocks.loadUpdateConfig.mockResolvedValue({
      manifestUrl: "https://example.com/manifest.json",
      autoCheck: true,
    });
    await renderLoaded();

    const urlInput = (await screen.findByDisplayValue(
      "https://example.com/manifest.json"
    )) as HTMLInputElement;
    const sw = screen.getByRole("switch", { name: "启动时自动检查" });
    expect(sw.getAttribute("aria-checked")).toBe("true");

    fireEvent.change(urlInput, { target: { value: "https://cdn.example.com/update.json" } });
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByTestId("perf-update-save"));
    await waitFor(() =>
      expect(mocks.saveUpdateConfig).toHaveBeenCalledWith({
        manifestUrl: "https://cdn.example.com/update.json",
        autoCheck: false,
      })
    );
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith("success", "已保存"));
  });

  it("检查更新：已是最新版本", async () => {
    mocks.loadUpdateConfig.mockResolvedValue({
      manifestUrl: "https://example.com/manifest.json",
      autoCheck: false,
    });
    await renderLoaded();
    await screen.findByDisplayValue("https://example.com/manifest.json");
    mocks.checkUpdate.mockResolvedValue(
      updateManifest({ latestVersion: "0.3.0", hasUpdate: false })
    );

    fireEvent.click(screen.getByTestId("perf-update-check"));
    const result = await screen.findByTestId("update-result");
    expect(mocks.checkUpdate).toHaveBeenCalledWith("https://example.com/manifest.json");
    expect(result.textContent).toBe("已是最新版本");
    expect(screen.queryByTestId("perf-update-download")).toBeNull();
  });

  it("检查更新：URL 非法时 toast checkFailed 且不调用后端", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByTestId("perf-update-manifest-url"), {
      target: { value: "ftp://bad.example.com/manifest.json" },
    });
    fireEvent.click(screen.getByTestId("perf-update-check"));

    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", expect.stringContaining("检查更新失败"))
    );
    expect(mocks.checkUpdate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("update-result")).toBeNull();
  });

  it("检查更新失败：toast 带错误信息", async () => {
    mocks.loadUpdateConfig.mockResolvedValue({
      manifestUrl: "https://example.com/manifest.json",
      autoCheck: false,
    });
    await renderLoaded();
    await screen.findByDisplayValue("https://example.com/manifest.json");
    mocks.checkUpdate.mockRejectedValue(new Error("network down"));

    fireEvent.click(screen.getByTestId("perf-update-check"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", expect.stringContaining("network down"))
    );
    expect(mocks.showToast).toHaveBeenCalledWith("error", expect.stringContaining("检查更新失败"));
    expect(screen.queryByTestId("update-result")).toBeNull();
  });
});

describe("PerformancePage — 下载与安装", () => {
  const MANIFEST_URL = "https://example.com/manifest.json";
  const DOWNLOAD_URL = "https://example.com/releases/My-Chat_0.4.0_x64-setup.exe";
  const SHA = "a".repeat(64);

  async function loadWithUrl(): Promise<void> {
    mocks.loadUpdateConfig.mockResolvedValue({ manifestUrl: MANIFEST_URL, autoCheck: false });
    await renderLoaded();
    await screen.findByDisplayValue(MANIFEST_URL);
  }

  it("发现更新 → 下载（进度）→ 运行安装包", async () => {
    await loadWithUrl();
    mocks.checkUpdate.mockResolvedValue(
      JSON.stringify({
        currentVersion: "0.3.0",
        latestVersion: "0.4.0",
        hasUpdate: true,
        notes: "- 修复若干问题\n- 提升启动速度",
        url: DOWNLOAD_URL,
        sha256: SHA,
        files: [
          {
            path: "components/llama/x.bin",
            sha256: "b".repeat(64),
            url: "https://example.com/x.bin",
          },
        ],
      })
    );

    fireEvent.click(screen.getByTestId("perf-update-check"));
    const result = await screen.findByTestId("update-result");
    expect(result.textContent).toBe("发现新版本 0.4.0");
    expect(screen.getByTestId("update-notes").textContent).toContain("修复若干问题");
    expect(screen.getByTestId("update-notes").textContent).toContain("\n");

    const dl = deferred<string>();
    mocks.downloadUpdate.mockReturnValue(dl.promise);
    fireEvent.click(screen.getByTestId("perf-update-download"));

    await waitFor(() => expect(mocks.downloadUpdate).toHaveBeenCalledTimes(1));
    expect(mocks.downloadUpdate).toHaveBeenCalledWith(
      DOWNLOAD_URL,
      "My-Chat_0.4.0_x64-setup.exe",
      SHA
    );

    act(() => {
      mocks.downloadCb?.({ percent: 42, bytes: 42, total: 100 });
    });
    expect(screen.getByTestId("update-download-progress").textContent).toContain("42%");

    dl.resolve("/app/updates/My-Chat_0.4.0_x64-setup.exe");
    const installBtn = await screen.findByTestId("perf-update-install");
    expect(screen.getByTestId("update-downloaded").textContent).toContain(
      "/app/updates/My-Chat_0.4.0_x64-setup.exe"
    );

    fireEvent.click(installBtn);
    await waitFor(() =>
      expect(mocks.launchInstaller).toHaveBeenCalledWith("/app/updates/My-Chat_0.4.0_x64-setup.exe")
    );
  });

  it("下载地址末段非法时回退 update-<版本>.bin", async () => {
    await loadWithUrl();
    mocks.checkUpdate.mockResolvedValue(
      updateManifest({
        latestVersion: "0.5.0",
        hasUpdate: true,
        url: "https://example.com/downloads/",
        sha256: "c".repeat(64),
      })
    );
    mocks.downloadUpdate.mockResolvedValue("/app/updates/update-0.5.0.bin");

    fireEvent.click(screen.getByTestId("perf-update-check"));
    await screen.findByTestId("perf-update-download");
    fireEvent.click(screen.getByTestId("perf-update-download"));

    await waitFor(() =>
      expect(mocks.downloadUpdate).toHaveBeenCalledWith(
        "https://example.com/downloads/",
        "update-0.5.0.bin",
        "c".repeat(64)
      )
    );
  });

  it("下载失败：toast downloadFailed 且不显示运行安装包按钮", async () => {
    await loadWithUrl();
    mocks.checkUpdate.mockResolvedValue(
      updateManifest({
        hasUpdate: true,
        url: "https://example.com/My.exe",
        sha256: SHA,
      })
    );
    mocks.downloadUpdate.mockRejectedValue(new Error("disk full"));

    fireEvent.click(screen.getByTestId("perf-update-check"));
    await screen.findByTestId("perf-update-download");
    fireEvent.click(screen.getByTestId("perf-update-download"));

    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", expect.stringContaining("disk full"))
    );
    expect(mocks.showToast).toHaveBeenCalledWith("error", expect.stringContaining("下载失败"));
    expect(screen.queryByTestId("perf-update-install")).toBeNull();
  });

  it("运行安装包失败：toast installFailed", async () => {
    await loadWithUrl();
    mocks.checkUpdate.mockResolvedValue(
      updateManifest({
        hasUpdate: true,
        url: "https://example.com/My.exe",
        sha256: SHA,
      })
    );
    mocks.downloadUpdate.mockResolvedValue("/app/updates/My.exe");
    mocks.launchInstaller.mockRejectedValue(new Error("access denied"));

    fireEvent.click(screen.getByTestId("perf-update-check"));
    await screen.findByTestId("perf-update-download");
    fireEvent.click(screen.getByTestId("perf-update-download"));
    const installBtn = await screen.findByTestId("perf-update-install");
    fireEvent.click(installBtn);

    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("access denied")
      )
    );
    expect(mocks.showToast).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("启动安装包失败")
    );
  });
});

describe("PerformancePage — 增量更新", () => {
  it("增量更新：显示进度、成功后 toast updated/skipped 数量", async () => {
    mocks.loadUpdateConfig.mockResolvedValue({
      manifestUrl: "https://example.com/manifest.json",
      autoCheck: false,
    });
    await renderLoaded();
    await screen.findByDisplayValue("https://example.com/manifest.json");
    const inc = deferred<string>();
    mocks.applyIncrementalUpdate.mockReturnValue(inc.promise);

    fireEvent.click(screen.getByTestId("perf-update-incremental"));
    await waitFor(() =>
      expect(mocks.applyIncrementalUpdate).toHaveBeenCalledWith("https://example.com/manifest.json")
    );

    act(() => {
      mocks.incrementalCb?.({
        done: 1,
        total: 3,
        current: "components/llama/ggml-cpu-x64.dll",
      });
    });
    const progress = screen.getByTestId("update-incremental-progress");
    expect(progress.textContent).toContain("1/3");
    expect(progress.textContent).toContain("components/llama/ggml-cpu-x64.dll");

    inc.resolve(JSON.stringify({ updated: ["a", "b"], skipped: ["c"], bytes: 5 }));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("success", "增量更新完成：更新 2 个，跳过 1 个")
    );
  });

  it("增量更新失败：toast incrementalFailed", async () => {
    mocks.loadUpdateConfig.mockResolvedValue({
      manifestUrl: "https://example.com/manifest.json",
      autoCheck: false,
    });
    await renderLoaded();
    await screen.findByDisplayValue("https://example.com/manifest.json");
    mocks.applyIncrementalUpdate.mockRejectedValue(new Error("manifest has no files"));

    fireEvent.click(screen.getByTestId("perf-update-incremental"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("manifest has no files")
      )
    );
    expect(mocks.showToast).toHaveBeenCalledWith("error", expect.stringContaining("增量更新失败"));
  });
});

describe("PerformancePage — 事件订阅清理", () => {
  it("卸载时调用三个进度订阅的 unlisten", async () => {
    const { unmount } = render(<PerformancePage />);
    await waitFor(() => expect(mocks.subscribeComponentProgress).toHaveBeenCalledTimes(1));
    expect(mocks.subscribeDownloadProgress).toHaveBeenCalledTimes(1);
    expect(mocks.subscribeIncrementalProgress).toHaveBeenCalledTimes(1);

    unmount();
    expect(mocks.unlistenComponent).toHaveBeenCalledTimes(1);
    expect(mocks.unlistenDownload).toHaveBeenCalledTimes(1);
    expect(mocks.unlistenIncremental).toHaveBeenCalledTimes(1);
  });

  it("异步 unlisten 返回值在卸载后仍被调用", async () => {
    mocks.subscribeComponentProgress.mockImplementationOnce(() => {
      return Promise.resolve(mocks.unlistenComponent) as unknown as () => void;
    });
    const { unmount } = render(<PerformancePage />);
    await waitFor(() => expect(mocks.subscribeComponentProgress).toHaveBeenCalledTimes(1));

    unmount();
    await waitFor(() => expect(mocks.unlistenComponent).toHaveBeenCalledTimes(1));
  });
});
