// stores/useSdStore.test.ts — 内置 stable-diffusion.cpp 的启动/停止与引擎切换
//
// 关键行为：start 成功后必须把绘图设置切到 sdwebui 并指向新端口，否则用户
// 看到「服务已启动」但出图仍打到旧地址。三条错误分支（无模型 / 无二进制 /
// 启动抛错）也要各自给出可读原因，不能静默。

import { describe, it, expect, vi, beforeEach } from "vitest";

const ipc = vi.hoisted(() => ({
  bundledRuntimes: vi.fn(
    async (): Promise<{ llamaServer: string | null; sdServer: string | null }> => ({
      llamaServer: null,
      sdServer: null,
    })
  ),
  dbGetSetting: vi.fn(async (_key: string): Promise<string | null> => null),
  dbSaveSetting: vi.fn(async (_key: string, _value: string): Promise<void> => undefined),
  sdStart: vi.fn(),
  sdStop: vi.fn(async (): Promise<void> => undefined),
  sdStatus: vi.fn(
    async (): Promise<{ running: boolean; port?: number; pid?: number; error?: string }> => ({
      running: false,
    })
  ),
}));

const settings = vi.hoisted(() => ({
  setDrawConfig: vi.fn(async (_patch: unknown): Promise<void> => undefined),
}));

vi.mock("@/lib/tauri", () => ipc);
vi.mock("@/stores/useSettingsStore", () => ({
  useSettingsStore: { getState: () => settings },
}));

import { useSdStore } from "./useSdStore";

const MODEL = "D:\\models\\animagine.safetensors";
const BUNDLED = "C:\\app\\resources\\sdcpp\\sd-server.exe";
const PORT = 17860;

function idle() {
  useSdStore.setState({
    serverPath: "",
    modelPath: "",
    port: null,
    bundledServer: null,
    status: { running: false },
    starting: false,
    loaded: false,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  ipc.dbGetSetting.mockResolvedValue(null);
  ipc.sdStatus.mockResolvedValue({ running: false });
  ipc.sdStart.mockResolvedValue({ running: true, port: PORT });
  idle();
});

describe("useSdStore.load / detectBundled", () => {
  it("从设置键恢复路径与端口", async () => {
    ipc.dbGetSetting.mockImplementation(async (key: string) => {
      if (key === "sd_server_path") return BUNDLED;
      if (key === "sd_model_path") return MODEL;
      if (key === "sd_port") return "17860";
      return null;
    });

    await useSdStore.getState().load();

    const s = useSdStore.getState();
    expect(s.serverPath).toBe(BUNDLED);
    expect(s.modelPath).toBe(MODEL);
    expect(s.port).toBe(PORT);
    expect(s.loaded).toBe(true);
  });

  it("端口不是数字时回退 null", async () => {
    ipc.dbGetSetting.mockImplementation(async (key: string) => (key === "sd_port" ? "abc" : null));

    await useSdStore.getState().load();

    expect(useSdStore.getState().port).toBeNull();
  });

  it("detectBundled 拿到内置二进制路径", async () => {
    ipc.bundledRuntimes.mockResolvedValue({ llamaServer: null, sdServer: BUNDLED });

    await useSdStore.getState().detectBundled();

    expect(useSdStore.getState().bundledServer).toBe(BUNDLED);
  });

  it("detectBundled 抛错时置 null 而不是崩", async () => {
    ipc.bundledRuntimes.mockRejectedValue(new Error("boom"));

    await expect(useSdStore.getState().detectBundled()).resolves.toBeUndefined();

    expect(useSdStore.getState().bundledServer).toBeNull();
  });
});

describe("useSdStore.start", () => {
  it("未选模型 → 报错且不调后端", async () => {
    useSdStore.setState({ bundledServer: BUNDLED });

    await useSdStore.getState().start();

    expect(ipc.sdStart).not.toHaveBeenCalled();
    expect(useSdStore.getState().status.error).toContain("模型文件");
  });

  it("既无自定义路径也无内置二进制 → 报错", async () => {
    useSdStore.setState({ modelPath: MODEL, bundledServer: null });

    await useSdStore.getState().start();

    expect(ipc.sdStart).not.toHaveBeenCalled();
    expect(useSdStore.getState().status.error).toContain("sd-server");
  });

  it("成功启动 → 切到 sdwebui 引擎并指向新端口", async () => {
    useSdStore.setState({ modelPath: MODEL, bundledServer: BUNDLED });

    await useSdStore.getState().start();

    expect(ipc.sdStart).toHaveBeenCalledWith({
      modelPath: MODEL,
      serverPath: BUNDLED,
      port: null,
    });
    expect(useSdStore.getState().status).toEqual({ running: true, port: PORT });
    expect(useSdStore.getState().starting).toBe(false);
    expect(settings.setDrawConfig).toHaveBeenCalledWith({
      engine: "sdwebui",
      baseUrl: `http://127.0.0.1:${PORT}`,
    });
  });

  it("自定义 serverPath 优先于内置", async () => {
    useSdStore.setState({
      modelPath: MODEL,
      serverPath: "D:\\custom\\sd-server.exe",
      bundledServer: BUNDLED,
    });

    await useSdStore.getState().start();

    expect(ipc.sdStart).toHaveBeenCalledWith(
      expect.objectContaining({ serverPath: "D:\\custom\\sd-server.exe" })
    );
  });

  it("后端抛错 → 状态记 error 且不复位 starting", async () => {
    useSdStore.setState({ modelPath: MODEL, bundledServer: BUNDLED });
    ipc.sdStart.mockRejectedValue(new Error("port busy"));

    await useSdStore.getState().start();

    const s = useSdStore.getState();
    expect(s.status.running).toBe(false);
    expect(s.status.error).toContain("port busy");
    expect(s.starting).toBe(false);
    expect(settings.setDrawConfig).not.toHaveBeenCalled();
  });

  it("启动中重复点击直接返回", async () => {
    useSdStore.setState({ modelPath: MODEL, bundledServer: BUNDLED, starting: true });

    await useSdStore.getState().start();

    expect(ipc.sdStart).not.toHaveBeenCalled();
  });
});

describe("useSdStore.stop / refreshStatus", () => {
  it("stop 清空运行状态", async () => {
    useSdStore.setState({ status: { running: true, port: PORT } });

    await useSdStore.getState().stop();

    expect(ipc.sdStop).toHaveBeenCalledTimes(1);
    expect(useSdStore.getState().status).toEqual({ running: false });
  });

  it("stop 抛错时记录原因", async () => {
    ipc.sdStop.mockRejectedValue(new Error("no process"));

    await useSdStore.getState().stop();

    expect(useSdStore.getState().status.error).toContain("no process");
    expect(useSdStore.getState().starting).toBe(false);
  });

  it("refreshStatus 拉取最新状态", async () => {
    ipc.sdStatus.mockResolvedValue({ running: true, port: PORT });

    await useSdStore.getState().refreshStatus();

    expect(useSdStore.getState().status).toEqual({ running: true, port: PORT });
  });
});
