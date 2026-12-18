// @vitest-environment jsdom
// components/panels/GamesPanel.test.tsx — 小游戏面板（契约 docs/games-contract.md §8.2）

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GameMeta, UserGameEntry, UserGameManifest } from "@/games/types";

const mocks = vi.hoisted(() => ({
  pickFile: vi.fn<(filterName?: string, filterExts?: string[]) => Promise<string>>(),
  openGameWindow: vi.fn<(gameId: string, title: string) => Promise<void>>(),
  closeCurrentGameWindow: vi.fn<() => Promise<void>>(),
  showToast: vi.fn<(type: string, message: string) => void>(),
  askConfirm: vi.fn<(message: string) => Promise<boolean>>(),
  importGameZip:
    vi.fn<
      (
        sourcePath: string,
        opts?: { builtinIds?: readonly string[] }
      ) => Promise<{ ok: true; id: string } | { ok: false; error: string }>
    >(),
  scanUserGames: vi.fn<
    (opts?: { builtinIds?: readonly string[] }) => Promise<{
      games: UserGameEntry[];
      errors: string[];
    }>
  >(),
  dbGetSetting: vi.fn<(key: string) => Promise<string | null>>(),
  dbSaveSetting: vi.fn<(key: string, value: string) => Promise<void>>(),
  getAppDir: vi.fn<() => Promise<string>>(),
  listDir: vi.fn<(path: string) => Promise<string[]>>(),
  readFile: vi.fn<(path: string) => Promise<string>>(),
  createDir: vi.fn<(path: string) => Promise<void>>(),
  deleteItem: vi.fn<(path: string) => Promise<void>>(),
  readFileBytes: vi.fn<(path: string) => Promise<string>>(),
  writeFile: vi.fn<(path: string, content: string) => Promise<void>>(),
  writeFileBytes: vi.fn<(path: string, data: string) => Promise<void>>(),
  exportGameArchive:
    vi.fn<(id: string) => Promise<{ ok: true; path: string } | { ok: false; error: string }>>(),
}));

vi.mock("@/games/builtin", async () => {
  const { createElement } = await import("react");
  const FakeSnake = () => createElement("div", { "data-game": "snake" });
  const meta: GameMeta = {
    id: "snake",
    titleKey: "games.snake.title",
    descKey: "games.snake.desc",
    category: "arcade",
    controls: { restart: ["r"] },
    hasScore: true,
    hasSave: false,
    order: 10,
    width: 0,
    height: 0,
    source: "builtin",
  };
  return { BUILTIN_GAMES: [{ meta, Component: FakeSnake }] };
});

vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string) => key,
  t: (key: string) => key,
}));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/games/window", () => ({
  openGameWindow: mocks.openGameWindow,
  closeCurrentGameWindow: mocks.closeCurrentGameWindow,
}));
vi.mock("@/components/ui/ConfirmDialog", () => ({ askConfirm: mocks.askConfirm }));
vi.mock("@/lib/ipc/db", () => ({
  dbGetSetting: mocks.dbGetSetting,
  dbSaveSetting: mocks.dbSaveSetting,
}));
vi.mock("@/lib/ipc/fs", () => ({
  getAppDir: mocks.getAppDir,
  listDir: mocks.listDir,
  readFile: mocks.readFile,
  createDir: mocks.createDir,
  deleteItem: mocks.deleteItem,
  readFileBytes: mocks.readFileBytes,
  writeFile: mocks.writeFile,
  writeFileBytes: mocks.writeFileBytes,
  pickFile: mocks.pickFile,
}));
vi.mock("@/games/user-games", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/games/user-games")>();
  return {
    ...actual,
    importGameZip: mocks.importGameZip,
    scanUserGames: mocks.scanUserGames,
    exportGameArchive: mocks.exportGameArchive,
  };
});

import { GamesPanel } from "./GamesPanel";
import { useGamesStore, __resetGamesStoreForTests } from "@/stores/useGamesStore";
import { useNavStore } from "@/router/useNavStore";

function makeUserEntry(): UserGameEntry {
  const manifest: UserGameManifest = {
    schemaVersion: 1,
    id: "my-game",
    name: "My Game",
    description: "Demo game",
    entry: "game.js",
  };
  return {
    meta: {
      id: "my-game",
      titleKey: "My Game",
      descKey: "Demo game",
      category: "casual",
      controls: {},
      hasScore: false,
      hasSave: false,
      order: 1000,
      width: 0,
      height: 0,
      source: "user",
    },
    dir: "/app/games/my-game",
    entryPath: "/app/games/my-game/game.js",
    manifest,
  };
}

beforeEach(() => {
  localStorage.clear();
  __resetGamesStoreForTests();
  useNavStore.setState({ panel: "games", params: {} });
  vi.clearAllMocks();
  mocks.pickFile.mockResolvedValue("");
  mocks.openGameWindow.mockResolvedValue(undefined);
  mocks.closeCurrentGameWindow.mockResolvedValue(undefined);
  mocks.showToast.mockReset();
  mocks.askConfirm.mockResolvedValue(false);
  mocks.importGameZip.mockResolvedValue({ ok: true, id: "my-game" });
  mocks.scanUserGames.mockResolvedValue({ games: [], errors: [] });
  mocks.dbGetSetting.mockResolvedValue(null);
  mocks.dbSaveSetting.mockResolvedValue(undefined);
  mocks.getAppDir.mockResolvedValue("/app");
  mocks.listDir.mockResolvedValue([]);
  mocks.readFile.mockRejectedValue(new Error("not found"));
  mocks.createDir.mockResolvedValue(undefined);
  mocks.deleteItem.mockResolvedValue(undefined);
  mocks.readFileBytes.mockResolvedValue("");
  mocks.writeFile.mockResolvedValue(undefined);
  mocks.writeFileBytes.mockResolvedValue(undefined);
  mocks.exportGameArchive.mockResolvedValue({
    ok: true,
    path: "/app/exports/my-game.mychat-game",
  });
});

afterEach(() => {
  cleanup();
  useNavStore.setState({ panel: "dashboard", params: {} });
});

describe("GamesPanel 列表", () => {
  it("渲染内置游戏卡片与自定义游戏空态", async () => {
    render(<GamesPanel />);
    const card = await screen.findByTestId("game-card-snake");
    expect(card.textContent).toContain("games.snake.title");
    expect(card.textContent).toContain("games.snake.desc");
    expect(screen.getByTestId("game-play-snake").textContent).toBe("games.start");
    expect(screen.getByTestId("games-import")).toBeTruthy();
    expect(screen.getByTestId("games-window-mode")).toBeTruthy();
    expect(screen.getByTestId("games-user-empty").textContent).toBe("games.userEmpty");
    expect(screen.getByTestId("ui-panel")).toBeTruthy();
  });

  it("inline 模式点开始进入 GameShell，点返回回到列表", async () => {
    render(<GamesPanel />);
    fireEvent.click(await screen.findByTestId("game-play-snake"));
    expect(await screen.findByTestId("game-back")).toBeTruthy();
    expect(document.querySelector('[data-game="snake"]')).not.toBeNull();
    expect(screen.queryByTestId("game-card-snake")).toBeNull();

    fireEvent.click(screen.getByTestId("game-back"));
    expect(await screen.findByTestId("game-card-snake")).toBeTruthy();
    expect(screen.queryByTestId("game-back")).toBeNull();
  });

  it("window 模式点开始调用 openGameWindow，不进入内嵌视图", async () => {
    render(<GamesPanel />);
    await screen.findByTestId("game-card-snake");
    fireEvent.change(screen.getByTestId("games-window-mode"), { target: { value: "window" } });
    await waitFor(() => expect(useGamesStore.getState().windowMode).toBe("window"));
    expect(mocks.dbSaveSetting).toHaveBeenCalledWith("games_window_mode", "window");

    fireEvent.click(screen.getByTestId("game-play-snake"));
    await waitFor(() => {
      expect(mocks.openGameWindow).toHaveBeenCalledWith("snake", "games.snake.title");
    });
    expect(screen.queryByTestId("game-back")).toBeNull();
  });
});

describe("GamesPanel 导入", () => {
  it("选择文件 → importGame → 成功 toast", async () => {
    mocks.pickFile.mockResolvedValue("/tmp/demo.mychat-game");
    render(<GamesPanel />);
    await screen.findByTestId("game-card-snake");
    fireEvent.click(screen.getByTestId("games-import"));
    await waitFor(() => {
      expect(mocks.pickFile).toHaveBeenCalledWith("游戏包", ["mychat-game", "zip"]);
    });
    await waitFor(() => {
      expect(mocks.importGameZip).toHaveBeenCalledWith("/tmp/demo.mychat-game", {
        builtinIds: ["snake"],
      });
    });
    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("success", "games.importSuccess");
    });
  });

  it("导入失败 toast error；取消选择不导入", async () => {
    mocks.pickFile.mockResolvedValue("/tmp/bad.zip");
    mocks.importGameZip.mockResolvedValue({ ok: false, error: "bad zip" });
    render(<GamesPanel />);
    await screen.findByTestId("game-card-snake");
    fireEvent.click(screen.getByTestId("games-import"));
    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("error", "games.importFailed");
    });

    vi.clearAllMocks();
    mocks.pickFile.mockResolvedValue("");
    mocks.showToast.mockReset();
    fireEvent.click(screen.getByTestId("games-import"));
    await waitFor(() => expect(mocks.pickFile).toHaveBeenCalled());
    expect(mocks.importGameZip).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });
});

describe("GamesPanel 自定义游戏", () => {
  it("确认后删除用户游戏并 toast 成功", async () => {
    mocks.askConfirm.mockResolvedValue(true);
    render(<GamesPanel />);
    await screen.findByTestId("game-card-snake");
    await waitFor(() => expect(useGamesStore.getState().loaded).toBe(true));
    act(() => {
      useGamesStore.setState({ userGames: [makeUserEntry()] });
    });
    const row = await screen.findByTestId("user-game-my-game");
    expect(row.textContent).toContain("My Game");
    expect(row.textContent).toContain("games.userBadge");

    fireEvent.click(screen.getByTestId("user-game-delete-my-game"));
    await waitFor(() => {
      expect(mocks.askConfirm).toHaveBeenCalledWith("games.deleteConfirm");
    });
    await waitFor(() => {
      expect(mocks.deleteItem).toHaveBeenCalledWith("/app/games/my-game");
    });
    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("success", "games.deleted");
    });
    await waitFor(() => {
      expect(screen.queryByTestId("user-game-my-game")).toBeNull();
    });
  });

  it("取消删除不调用 removeUserGame", async () => {
    mocks.askConfirm.mockResolvedValue(false);
    render(<GamesPanel />);
    await screen.findByTestId("game-card-snake");
    await waitFor(() => expect(useGamesStore.getState().loaded).toBe(true));
    act(() => {
      useGamesStore.setState({ userGames: [makeUserEntry()] });
    });
    fireEvent.click(await screen.findByTestId("user-game-delete-my-game"));
    await waitFor(() => expect(mocks.askConfirm).toHaveBeenCalled());
    expect(mocks.deleteItem).not.toHaveBeenCalled();
    expect(screen.getByTestId("user-game-my-game")).toBeTruthy();
  });

  it("导出用户游戏：成功 toast exportSuccess", async () => {
    render(<GamesPanel />);
    await screen.findByTestId("game-card-snake");
    await waitFor(() => expect(useGamesStore.getState().loaded).toBe(true));
    act(() => {
      useGamesStore.setState({ userGames: [makeUserEntry()] });
    });

    fireEvent.click(await screen.findByTestId("user-game-export-my-game"));
    await waitFor(() => expect(mocks.exportGameArchive).toHaveBeenCalledWith("my-game"));
    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("success", "games.exportSuccess");
    });
  });

  it("导出用户游戏失败：toast exportFailed", async () => {
    mocks.exportGameArchive.mockResolvedValue({ ok: false, error: "游戏不存在" });
    render(<GamesPanel />);
    await screen.findByTestId("game-card-snake");
    await waitFor(() => expect(useGamesStore.getState().loaded).toBe(true));
    act(() => {
      useGamesStore.setState({ userGames: [makeUserEntry()] });
    });

    fireEvent.click(await screen.findByTestId("user-game-export-my-game"));
    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("error", "games.exportFailed");
    });
  });

  it("展示扫描错误列表", async () => {
    render(<GamesPanel />);
    await screen.findByTestId("game-card-snake");
    await waitFor(() => expect(useGamesStore.getState().loaded).toBe(true));
    act(() => {
      useGamesStore.setState({ userErrors: ["broken: manifest 非法"] });
    });
    const errors = await screen.findByTestId("games-user-errors");
    expect(errors.textContent).toContain("games.scanErrors");
    expect(errors.textContent).toContain("broken: manifest 非法");
  });
});

describe("GamesPanel standalone", () => {
  it("params.standalone=1 时不渲染列表而渲染 StandaloneGameView", async () => {
    useNavStore.setState({ panel: "games", params: { standalone: "1", play: "snake" } });
    render(<GamesPanel />);
    expect(await screen.findByTestId("game-back")).toBeTruthy();
    expect(document.querySelector('[data-game="snake"]')).not.toBeNull();
    expect(screen.queryByTestId("ui-panel")).toBeNull();
    expect(screen.queryByTestId("game-card-snake")).toBeNull();

    fireEvent.click(screen.getByTestId("game-back"));
    expect(mocks.closeCurrentGameWindow).toHaveBeenCalledTimes(1);
  });
});
