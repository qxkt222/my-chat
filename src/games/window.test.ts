// games/window.test.ts — 独立游戏窗口打开/聚焦/关闭（契约 §8.4）
import { beforeEach, describe, it, expect, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const constructed: Array<{ label: string; options: Record<string, unknown> }> = [];
  const getByLabel = vi.fn<(label: string) => Promise<unknown>>();
  const windowEvent = { emit: "created" as "created" | "error", errorPayload: "window boom" };
  class MockWebviewWindow {
    static getByLabel = getByLabel;
    once = vi.fn((event: string, handler: (e: unknown) => void) => {
      if (windowEvent.emit === "created" && event === "tauri://created") {
        queueMicrotask(() => handler({ event, payload: null }));
      } else if (windowEvent.emit === "error" && event === "tauri://error") {
        queueMicrotask(() => handler({ event, payload: windowEvent.errorPayload }));
      }
      return Promise.resolve(() => undefined);
    });
    constructor(label: string, options: Record<string, unknown>) {
      constructed.push({ label, options });
    }
  }
  const close = vi.fn<() => Promise<void>>();
  const getCurrentWindow = vi.fn(() => ({ close }));
  const logDiag = vi.fn<(message: string) => void>();
  const showToast = vi.fn<(type: string, message: string) => void>();
  const t = vi.fn(
    (key: string, vars?: Record<string, string | number>) => `${key}|${JSON.stringify(vars ?? {})}`
  );
  return {
    constructed,
    getByLabel,
    MockWebviewWindow,
    windowEvent,
    close,
    getCurrentWindow,
    logDiag,
    showToast,
    t,
  };
});

vi.mock("@tauri-apps/api/webviewWindow", () => ({ WebviewWindow: mocks.MockWebviewWindow }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: mocks.getCurrentWindow }));
vi.mock("@/lib/tauri", () => ({ logDiag: mocks.logDiag }));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/lib/i18n", () => ({ t: mocks.t }));

import { closeCurrentGameWindow, openGameWindow } from "./window";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.constructed.length = 0;
  mocks.windowEvent.emit = "created";
  mocks.windowEvent.errorPayload = "window boom";
  mocks.getByLabel.mockResolvedValue(null);
  mocks.close.mockResolvedValue(undefined);
  mocks.getCurrentWindow.mockImplementation(() => ({ close: mocks.close }));
});

describe("openGameWindow", () => {
  it("同 label 窗口不存在时新建 WebviewWindow，参数符合契约", async () => {
    await openGameWindow("snake", "贪吃蛇");

    expect(mocks.getByLabel).toHaveBeenCalledWith("game-snake");
    expect(mocks.constructed).toHaveLength(1);
    expect(mocks.constructed[0]).toEqual({
      label: "game-snake",
      options: {
        url: "/#/games?play=snake&standalone=1",
        title: "贪吃蛇 · My Chat",
        width: 960,
        height: 720,
        minWidth: 480,
        minHeight: 360,
        resizable: true,
        center: true,
      },
    });
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(mocks.logDiag).not.toHaveBeenCalled();
  });

  it("窗口已存在时只 setFocus，不再新建", async () => {
    const setFocus = vi.fn().mockResolvedValue(undefined);
    mocks.getByLabel.mockResolvedValue({ setFocus });

    await openGameWindow("g2048", "2048");

    expect(mocks.getByLabel).toHaveBeenCalledWith("game-g2048");
    expect(setFocus).toHaveBeenCalledTimes(1);
    expect(mocks.constructed).toHaveLength(0);
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("非法 gameId（路径字符/大写）被拒：不新建窗口，toast + logDiag", async () => {
    await openGameWindow("../evil", "Evil");

    expect(mocks.getByLabel).not.toHaveBeenCalled();
    expect(mocks.constructed).toHaveLength(0);
    expect(mocks.logDiag).toHaveBeenCalledWith(expect.stringContaining("openGameWindow failed:"));
    expect(mocks.showToast).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("invalid game id")
    );
    expect(mocks.t).toHaveBeenCalledWith("games.openWindowFailed", {
      error: expect.stringContaining("invalid game id"),
    });
  });

  it("getByLabel 失败时 toast 错误文案并 logDiag，不抛", async () => {
    mocks.getByLabel.mockRejectedValue(new Error("ipc down"));

    await expect(openGameWindow("snake", "贪吃蛇")).resolves.toBeUndefined();

    expect(mocks.constructed).toHaveLength(0);
    expect(mocks.logDiag).toHaveBeenCalledWith("openGameWindow failed: ipc down");
    expect(mocks.showToast).toHaveBeenCalledWith(
      "error",
      'games.openWindowFailed|{"error":"ipc down"}'
    );
  });

  it("新建窗口触发 tauri://error 事件时 toast 错误文案并 logDiag，不抛", async () => {
    mocks.windowEvent.emit = "error";
    mocks.windowEvent.errorPayload = "webview create denied";

    await expect(openGameWindow("snake", "贪吃蛇")).resolves.toBeUndefined();

    expect(mocks.constructed).toHaveLength(1);
    expect(mocks.logDiag).toHaveBeenCalledWith("openGameWindow failed: webview create denied");
    expect(mocks.showToast).toHaveBeenCalledWith(
      "error",
      'games.openWindowFailed|{"error":"webview create denied"}'
    );
  });

  it("标题含 · 以外的字符也按「标题 · My Chat」拼接，gameId 做 URL 编码", async () => {
    await openGameWindow("g-1", "My Game");
    expect(mocks.constructed[0]?.label).toBe("game-g-1");
    expect(mocks.constructed[0]?.options["url"]).toBe("/#/games?play=g-1&standalone=1");
    expect(mocks.constructed[0]?.options["title"]).toBe("My Game · My Chat");
  });
});

describe("closeCurrentGameWindow", () => {
  it("调用 getCurrentWindow().close()", async () => {
    await closeCurrentGameWindow();
    expect(mocks.getCurrentWindow).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.logDiag).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("关闭失败只 logDiag，不 toast、不抛", async () => {
    mocks.close.mockRejectedValue(new Error("close boom"));
    await expect(closeCurrentGameWindow()).resolves.toBeUndefined();
    expect(mocks.logDiag).toHaveBeenCalledWith("closeCurrentGameWindow failed: close boom");
    expect(mocks.showToast).not.toHaveBeenCalled();
  });
});
