// stores/useAppModeStore.test.ts — 双模式 store：加载、失败回退、切换与失败保持原值
import { describe, it, expect, vi, beforeEach } from "vitest";

const tauri = vi.hoisted(() => ({
  getAppMode: vi.fn<() => Promise<"normal" | "plugin">>(),
  setAppMode: vi.fn<(mode: "normal" | "plugin") => Promise<void>>(),
}));

vi.mock("@/lib/tauri", () => tauri);

import { useAppModeStore } from "./useAppModeStore";

beforeEach(() => {
  tauri.getAppMode.mockReset();
  tauri.setAppMode.mockReset();
  useAppModeStore.setState({ mode: "normal", loaded: false });
});

describe("useAppModeStore", () => {
  it("初始状态：mode=normal、loaded=false", () => {
    const s = useAppModeStore.getState();
    expect(s.mode).toBe("normal");
    expect(s.loaded).toBe(false);
  });

  it("load() 成功：采用后端读取的 mode 并置 loaded=true", async () => {
    tauri.getAppMode.mockResolvedValue("plugin");

    await useAppModeStore.getState().load();

    expect(tauri.getAppMode).toHaveBeenCalledTimes(1);
    expect(useAppModeStore.getState().mode).toBe("plugin");
    expect(useAppModeStore.getState().loaded).toBe(true);
  });

  it("load() 失败：静默保持 normal 并置 loaded=true", async () => {
    tauri.getAppMode.mockRejectedValue(new Error("ipc down"));

    await expect(useAppModeStore.getState().load()).resolves.toBeUndefined();

    expect(useAppModeStore.getState().mode).toBe("normal");
    expect(useAppModeStore.getState().loaded).toBe(true);
  });

  it("load() 失败时即使此前为 plugin 也回退到 normal", async () => {
    useAppModeStore.setState({ mode: "plugin" });
    tauri.getAppMode.mockRejectedValue(new Error("ipc down"));

    await useAppModeStore.getState().load();

    expect(useAppModeStore.getState().mode).toBe("normal");
    expect(useAppModeStore.getState().loaded).toBe(true);
  });

  it("setMode() 成功：调用 setAppMode 并更新 state", async () => {
    tauri.setAppMode.mockResolvedValue(undefined);

    await useAppModeStore.getState().setMode("plugin");

    expect(tauri.setAppMode).toHaveBeenCalledWith("plugin");
    expect(useAppModeStore.getState().mode).toBe("plugin");
  });

  it("setMode() 失败：抛错并保持原值", async () => {
    useAppModeStore.setState({ mode: "normal" });
    tauri.setAppMode.mockRejectedValue(new Error("保护程序：只读保护状态"));

    await expect(useAppModeStore.getState().setMode("plugin")).rejects.toThrow(
      "保护程序：只读保护状态"
    );
    expect(useAppModeStore.getState().mode).toBe("normal");
  });
});
