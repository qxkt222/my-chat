// @vitest-environment jsdom
// games/ui/StandaloneGameView.test.tsx — 独立窗口游戏视图（契约 §8.2 / §8.3）

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { __resetGamesStoreForTests } from "@/stores/useGamesStore";
import type { GameMeta, UserGameEntry, UserGameManifest } from "@/games/types";

const mocks = vi.hoisted(() => ({
  closeCurrentGameWindow: vi.fn(),
  loadUserGameModule: vi.fn(),
  scanUserGames: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock("@/games/window", () => ({ closeCurrentGameWindow: mocks.closeCurrentGameWindow }));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) =>
    vars === undefined ? key : `${key}:${JSON.stringify(vars)}`,
}));
vi.mock("@/lib/ipc/db", () => ({
  dbGetSetting: vi.fn(() => Promise.resolve(null)),
  dbSaveSetting: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/lib/ipc/fs", () => ({
  getAppDir: vi.fn(() => Promise.resolve("/app")),
  listDir: vi.fn(() => Promise.resolve([])),
  readFile: vi.fn(() => Promise.reject(new Error("not found"))),
  createDir: vi.fn(() => Promise.resolve()),
  deleteItem: vi.fn(() => Promise.resolve()),
  pickFile: vi.fn(() => Promise.resolve("")),
  readFileBytes: vi.fn(() => Promise.resolve("")),
  writeFile: vi.fn(() => Promise.resolve()),
  writeFileBytes: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/games/user-games", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/games/user-games")>();
  return {
    ...actual,
    scanUserGames: mocks.scanUserGames,
    loadUserGameModule: mocks.loadUserGameModule,
  };
});

import { StandaloneGameView } from "./StandaloneGameView";
import { installMockCanvas } from "@/games/test-helpers";

function makeUserEntry(): UserGameEntry {
  const manifest: UserGameManifest = {
    schemaVersion: 1,
    id: "my-game",
    name: "My Game",
    description: "Demo",
    entry: "game.js",
  };
  const meta: GameMeta = {
    id: "my-game",
    titleKey: "My Game",
    descKey: "Demo",
    category: "casual",
    controls: {},
    hasScore: false,
    hasSave: false,
    order: 1000,
    width: 0,
    height: 0,
    source: "user",
  };
  return { meta, dir: "/app/games/my-game", entryPath: "/app/games/my-game/game.js", manifest };
}

beforeEach(() => {
  localStorage.clear();
  __resetGamesStoreForTests();
  mocks.closeCurrentGameWindow.mockReset();
  mocks.closeCurrentGameWindow.mockResolvedValue(undefined);
  mocks.loadUserGameModule.mockReset();
  mocks.loadUserGameModule.mockResolvedValue({ mount: vi.fn() });
  mocks.scanUserGames.mockReset();
  mocks.scanUserGames.mockResolvedValue({ games: [], errors: [] });
  mocks.showToast.mockReset();
});

let canvasMock: { restore: () => void } | null = null;

afterEach(() => {
  cleanup();
  canvasMock?.restore();
  canvasMock = null;
});

describe("StandaloneGameView", () => {
  it("内置游戏：渲染 GameShell + 游戏本体；返回调用 closeCurrentGameWindow", async () => {
    canvasMock = installMockCanvas();
    render(<StandaloneGameView gameId="snake" />);
    expect(await screen.findByTestId("game-back")).toBeTruthy();
    expect(document.querySelector('[data-game="snake"]')).not.toBeNull();
    expect(screen.getByTestId("game-shell").getAttribute("data-standalone")).toBe("true");

    fireEvent.click(screen.getByTestId("game-back"));
    expect(mocks.closeCurrentGameWindow).toHaveBeenCalledTimes(1);
  });

  it("未知 id：加载完成后显示 games.loadError", async () => {
    render(<StandaloneGameView gameId="nope" />);
    expect(screen.getByTestId("standalone-missing")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("standalone-missing").textContent).toContain("games.loadError");
    });
  });

  it("用户游戏：从 store 的 userGames 找到并走 UserGameHost", async () => {
    mocks.scanUserGames.mockResolvedValue({ games: [makeUserEntry()], errors: [] });
    render(<StandaloneGameView gameId="my-game" />);
    expect(await screen.findByTestId("user-game-host")).toBeTruthy();
    expect(screen.getByTestId("game-title").textContent).toBe("My Game");
  });
});
