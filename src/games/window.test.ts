// games/window.test.ts — 独立游戏窗口打开/关闭（契约 §8.4；0.6.0 W7-B：经宿主桥 host.window.openSecondary / closeSelf）
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  showToast: vi.fn<(type: string, message: string) => void>(),
  t: vi.fn(
    (key: string, vars?: Record<string, string | number>) => `${key}|${JSON.stringify(vars ?? {})}`
  ),
}));

vi.mock("@/ui/legacy-compat", () => ({ showToast: mocks.showToast }));
vi.mock("@/lib/i18n", () => ({ t: mocks.t }));

import { closeCurrentGameWindow, gameWindowHash, gameWindowLabel, openGameWindow } from "./window";
import type { OpenSecondaryOptions } from "@/host/types";

function makeHost() {
  const openSecondary = vi.fn<(opts: OpenSecondaryOptions) => Promise<void>>(() =>
    Promise.resolve()
  );
  const closeSelf = vi.fn<() => Promise<void>>(() => Promise.resolve());
  return { openSecondary, closeSelf };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("gameWindowHash / gameWindowLabel", () => {
  it("hash 为 #/games?play=<id>&standalone=1，label 为 game-<id>", () => {
    expect(gameWindowHash("snake")).toBe("#/games?play=snake&standalone=1");
    expect(gameWindowLabel("snake")).toBe("game-snake");
    expect(gameWindowHash("a b")).toBe("#/games?play=a%20b&standalone=1");
  });
});

describe("openGameWindow", () => {
  it("经 host.window.openSecondary 打开 game-<id> 窗口，参数符合契约，不 toast", async () => {
    const host = makeHost();
    await openGameWindow(host, "snake", "贪吃蛇");

    expect(host.openSecondary).toHaveBeenCalledTimes(1);
    expect(host.openSecondary).toHaveBeenCalledWith({
      label: "game-snake",
      hash: "#/games?play=snake&standalone=1",
      width: 960,
      height: 720,
      title: "贪吃蛇 · My Chat",
    });
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("非法 gameId（大写/路径字符/空）被拒：不调用宿主，toast 错误文案，不抛", async () => {
    for (const bad of ["", "Snake", "../x", "a/b", "a b", "-lead"]) {
      const host = makeHost();
      await expect(openGameWindow(host, bad, "T")).resolves.toBeUndefined();
      expect(host.openSecondary).not.toHaveBeenCalled();
      expect(mocks.showToast).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("games.openWindowFailed")
      );
      mocks.showToast.mockClear();
    }
  });

  it("32 字符 id 合法；超出 32 字符被拒", async () => {
    const okHost = makeHost();
    await openGameWindow(okHost, "a".repeat(32), "T");
    expect(okHost.openSecondary).toHaveBeenCalledTimes(1);

    const badHost = makeHost();
    await openGameWindow(badHost, "a".repeat(33), "T");
    expect(badHost.openSecondary).not.toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledTimes(1);
  });

  it("宿主 openSecondary 失败：toast 错误文案（含原因），不抛", async () => {
    const host = makeHost();
    host.openSecondary.mockRejectedValue(new Error("window boom"));
    await expect(openGameWindow(host, "snake", "贪吃蛇")).resolves.toBeUndefined();
    expect(mocks.showToast).toHaveBeenCalledTimes(1);
    const [kind, message] = mocks.showToast.mock.calls[0] as [string, string];
    expect(kind).toBe("error");
    expect(message).toContain("games.openWindowFailed");
    expect(message).toContain("window boom");
  });
});

describe("closeCurrentGameWindow", () => {
  it("调用 host.closeSelf()", async () => {
    const host = makeHost();
    await closeCurrentGameWindow(host);
    expect(host.closeSelf).toHaveBeenCalledTimes(1);
  });

  it("关闭失败静默：不 toast、不抛", async () => {
    const host = makeHost();
    host.closeSelf.mockRejectedValue(new Error("gone"));
    await expect(closeCurrentGameWindow(host)).resolves.toBeUndefined();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });
});
